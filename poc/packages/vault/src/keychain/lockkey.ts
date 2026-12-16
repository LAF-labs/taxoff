import { createHash, hkdfSync, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { EventLog } from '@sax/platform';
import { hpkeOpenBase, x25519FromSeed } from '../crypto/ops.ts';
import { open, seal, type KeychainBackend } from './backend.ts';

/**
 * PC 잠금 열쇠(LK)와 그 사본들(ADR-080 결정 2, 3, 5).
 *
 * LK는 PC마다 하나인 32바이트 값이고, 열려 있는 동안만 금고 메모리에 있다. 디스크에는 사본(봉인문)만 있다.
 * - PIN 사본: scrypt(PIN)과 기기 결박(KekWrapper)이 함께 있어야 풀린다.
 * - PASS 사본: 서버가 가진 조각(Sp)과 기기 결박이 함께 있어야 풀린다. 서버 혼자 풀리는 사본은 없다.
 *
 * 처음 만든 LK는 PIN 사본이 생길 때까지 기기 결박만으로 풀리는 첫 사본(lk/device)을 둔다. 그동안은 잠그지 않는다(열 길이 없다).
 * 예전 판의 사본(폰, 복구 코드, 생체인식)은 처음 열 때 지운다. 예전 판의 이메일 사본은 서버가 그 조각을 PASS 조각으로 옮겨 두므로(결정 9)
 * PASS로 한 번 열 수 있고, PASS 사본이 생기면 지운다.
 */

export const LK_BYTES = 32;
export const UNLOCK_PASS_INFO = 'SAX-unlock-pass-v1';
/** 서버가 PASS 확인 뒤 Sp를 봉인해 줄 때의 HPKE info(services/account UNLOCK_PASS_INFO와 같다). */
export const UNLOCK_PASS_SEAL_INFO = 'SAX-unlock-pass-seal-v1';
export const unlockPassSealAad = (pcDeviceId: string, txPub: Uint8Array): Uint8Array => sha256(enc.encode(UNLOCK_PASS_SEAL_INFO), Uint8Array.of(0), enc.encode(pcDeviceId), Uint8Array.of(0), txPub);
/** PIN 6자리(ADR-080 결정 2). 5번 틀리면 PASS로만 연다. */
export const PIN_RE = /^[0-9]{6}$/;
export const PIN_WRONG_MAX = 5;
/** Electron(BoringSSL)에 argon2가 없어 scrypt를 쓴다. 128MiB, 한 번에 약 0.5초(2026-12-01 Electron 45 리눅스 실측 564ms). */
export const PIN_SCRYPT = { N: 1 << 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 } as const;
const PIN_BODY_AT = 17;
const PIN_COPY_V1 = 0x01;

export type UnlockScope = 'screen' | 'remote';
export type UnlockVia = 'device' | 'pin' | 'pass';

const ITEM_META = 'lk/meta';
const ITEM_DEVICE = 'lk/device';
const ITEM_PIN = 'lk/pin';
const ITEM_PIN_WRONG = 'lk/pin-wrong';
const ITEM_PASS = 'lk/pass';
const ITEM_PASS_NEXT = 'lk/pass-next';
const ITEM_IDLE = 'lk/idle';
const RETIRED_EMAIL = 'lk/email';
const RETIRED_EMAIL_NEXT = 'lk/email-next';
const RETIRED_RECOVERY = 'lk/recovery';
const RETIRED_LOCAL = 'lk/local';
const retiredPhone = (id: string) => `lk/phone/${id}`;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const enc = new TextEncoder();
const cat = (...xs: Uint8Array[]) => new Uint8Array(Buffer.concat(xs));
const sha256 = (...xs: Uint8Array[]) => new Uint8Array(createHash('sha256').update(cat(...xs)).digest());

export type UnlockFail = 'no_copy' | 'unknown_request' | 'wrong' | 'pin_blocked';
export type UnlockResult = { ok: true; via: UnlockVia; scope: UnlockScope } | { ok: false; reason: UnlockFail; pinLeft?: number };

interface Meta {
  v: 1;
  /** 사본을 묶는 이 PC의 계정 기기 번호. 계정에 연결한 뒤 setIdentity로 적는다. */
  pc?: string;
  /** 예전 판이 적은 폰 사본 목록. dropRetired가 지운다. */
  phones?: string[];
  retiredDropped?: boolean;
}

export interface LockKeyOptions {
  backend: KeychainBackend;
  log: EventLog;
  now?: () => number;
}

export interface LockKeyState {
  exists: boolean;
  open: boolean;
  pin: boolean;
  /** PIN을 더 틀릴 수 있는 횟수. 0이면 PASS로만 연다. */
  pinLeft: number;
  pass: boolean;
  pc: string | null;
  /** 사본이 하나라도 있어 잠글 수 있다(첫 사본만 있으면 false). */
  guarded: boolean;
}

export class LockKeyStore {
  private readonly b: KeychainBackend;
  private readonly log: EventLog;
  private lk: Uint8Array | null = null;
  private scope: UnlockScope = 'screen';

  private guardedNow = false;

  constructor(o: LockKeyOptions) {
    this.b = o.backend;
    this.log = o.log;
  }

  /** 잠글 수 있는지(첫 사본 말고 다른 사본이 있다). 마지막으로 state()를 읽은 값이다. */
  get guarded(): boolean {
    return this.guardedNow;
  }

  get isOpen(): boolean {
    return this.lk !== null;
  }

  /** 열려 있을 때 무엇으로 열렸는지. */
  get openScope(): UnlockScope | null {
    return this.lk ? this.scope : null;
  }

  private async meta(): Promise<Meta> {
    return (await this.metaOrNull()) ?? { v: 1 };
  }

  private async metaOrNull(): Promise<Meta | null> {
    const raw = await this.b.items.get(ITEM_META);
    if (!raw) return null;
    const m = JSON.parse(Buffer.from(raw).toString('utf8')) as Meta;
    if (m?.v !== 1 || (m.phones !== undefined && (!Array.isArray(m.phones) || !m.phones.every((p) => typeof p === 'string' && ID_RE.test(p))))) throw new Error('vault.item_corrupt');
    if (m.pc !== undefined && (typeof m.pc !== 'string' || !ID_RE.test(m.pc))) throw new Error('vault.item_corrupt');
    return m;
  }

  private async saveMeta(m: Meta): Promise<void> {
    const out: Meta = { v: 1, ...(m.pc ? { pc: m.pc } : {}), ...(m.phones?.length ? { phones: m.phones } : {}), ...(m.retiredDropped ? { retiredDropped: true } : {}) };
    await this.b.items.set(ITEM_META, enc.encode(JSON.stringify(out)));
  }

  async state(): Promise<LockKeyState> {
    const m = await this.metaOrNull();
    const pin = !!(await this.b.items.get(ITEM_PIN));
    const pass = !!(await this.b.items.get(ITEM_PASS));
    const device = !!(await this.b.items.get(ITEM_DEVICE));
    this.guardedNow = pin || (!device && pass);
    return {
      exists: m !== null,
      open: this.isOpen,
      pin,
      pinLeft: pin ? PIN_WRONG_MAX - (await this.pinWrong()) : 0,
      pass,
      pc: m?.pc ?? null,
      guarded: this.guardedNow,
    };
  }

  /** LK를 처음 만든다. 만든 직후는 열려 있고, 다른 사본이 생길 때까지 첫 사본(기기 결박)으로 다시 연다. */
  async create(): Promise<void> {
    if (await this.b.items.get(ITEM_META)) throw new Error('lock_key_exists');
    const lk = new Uint8Array(randomBytes(LK_BYTES));
    await this.b.items.set(ITEM_DEVICE, await this.b.wrapper.wrap(lk, 'lk|device'));
    await this.saveMeta({ v: 1 });
    this.lk = lk;
    this.scope = 'screen';
    this.guardedNow = false;
    this.log.event('vault.lock_key_created');
  }

  /** 다른 사본이 없을 때만 있는 첫 사본으로 연다. */
  async openDevice(): Promise<UnlockResult> {
    const blob = await this.b.items.get(ITEM_DEVICE);
    if (!blob) return { ok: false, reason: 'no_copy' };
    let lk: Uint8Array;
    try {
      lk = await this.b.wrapper.unwrap(blob, 'lk|device');
    } catch {
      this.log.event('vault.unlock_failed', { via: 'device' });
      return { ok: false, reason: 'wrong' };
    }
    if (lk.length !== LK_BYTES) return { ok: false, reason: 'wrong' };
    return this.opened(lk, 'device', 'screen');
  }

  private async copyAdded(kind: 'pin' | 'pass'): Promise<void> {
    if (kind === 'pin') {
      this.guardedNow = true;
      await this.dropDevice();
    }
    this.log.event('vault.lock_copy_added', { kind });
  }

  private async dropDevice(): Promise<void> {
    if (await this.b.items.delete(ITEM_DEVICE)) this.log.event('vault.lock_copy_removed', { kind: 'device' });
  }

  /** 사본을 지운 뒤, 남은 사본이 없고 열려 있으면 첫 사본을 다시 둔다(다음에 열 길이 없어지지 않게). */
  private async copyRemoved(kind: 'pin' | 'pass'): Promise<void> {
    this.log.event('vault.lock_copy_removed', { kind });
    await this.ensureDevice();
  }

  /** 열려 있을 때 첫 사본을 PIN 사본에 맞춘다: PIN 사본이 있으면 첫 사본은 없고, 없으면 첫 사본으로 조용히 열리게 둔다. PASS 사본만으로는 잠그지 않는다. */
  async ensureDevice(): Promise<void> {
    if (!this.lk) return;
    if (await this.b.items.get(ITEM_PIN)) return this.dropDevice();
    if (await this.b.items.get(ITEM_DEVICE)) return;
    await this.b.items.set(ITEM_DEVICE, await this.b.wrapper.wrap(this.lk, 'lk|device'));
    this.guardedNow = false;
    this.log.event('vault.lock_copy_added', { kind: 'device' });
  }

  /** 예전 판의 폰, 이메일, 복구 코드, 생체인식 사본을 지운다(ADR-080 결정 9). 열 길이가 없어진 사본이다. */
  async dropRetired(): Promise<void> {
    const m = await this.meta();
    if (m.retiredDropped) return;
    const names = [...(m.phones ?? []).map(retiredPhone), RETIRED_EMAIL, RETIRED_EMAIL_NEXT, RETIRED_RECOVERY, RETIRED_LOCAL];
    let n = 0;
    for (const name of names) if (await this.b.items.delete(name)) n++;
    await this.saveMeta({ ...m, phones: [], retiredDropped: true });
    if (n) this.log.event('vault.lock_copy_removed', { kind: 'retired', n });
  }

  /**
   * 사본을 묶을 이 PC의 계정 기기 번호를 적는다. 처음 적는 값이 고정된다.
   * 다른 값이 오면(이 PC를 계정에 새로 연결함) 옛 값에 묶인 PASS 사본을 지우고 새 값을 적는다. 열려 있을 때만 된다.
   */
  async setIdentity(pcDeviceId: string): Promise<'same' | 'set' | 'replaced'> {
    if (!ID_RE.test(pcDeviceId)) throw new Error('bad_params');
    const m = await this.meta();
    if (m.pc === pcDeviceId) return 'same';
    this.need();
    const had = m.pc !== undefined;
    if (had) for (const n of [ITEM_PASS, ITEM_PASS_NEXT]) await this.b.items.delete(n);
    await this.saveMeta({ ...m, pc: pcDeviceId });
    if (had) await this.copyRemoved('pass');
    this.log.event('vault.lock_identity', { result: had ? 'replaced' : 'set' });
    return had ? 'replaced' : 'set';
  }

  private async identity(): Promise<string> {
    const m = await this.meta();
    if (!m.pc) throw new Error('no_identity');
    return m.pc;
  }

  /** 잠근다: LK를 지운다. 첫 사본만 있으면 잠그지 않는다(다시 열 길이가 그것뿐이다). */
  async lock(): Promise<boolean> {
    if (!this.lk) return true;
    if (!(await this.state()).guarded) {
      this.log.event('vault.lock_refused', { why: 'no_copy' });
      return false;
    }
    this.wipe();
    return true;
  }

  /** 조건 없이 메모리의 LK를 지운다(프로세스 종료, 세션 잠금). */
  wipe(): void {
    this.lk?.fill(0);
    this.lk = null;
  }

  private need(): Uint8Array {
    if (!this.lk) throw new Error('vault_locked');
    return this.lk;
  }

  private opened(lk: Uint8Array, via: UnlockVia, scope: UnlockScope): UnlockResult {
    if (this.lk && this.lk.length === lk.length && timingSafeEqual(this.lk, lk)) lk.fill(0);
    else {
      this.lk?.fill(0);
      this.lk = lk;
    }
    this.scope = scope;
    this.log.event('vault.unlocked', { via, scope });
    return { ok: true, via, scope };
  }

  /* 슬롯 KEK: LK로 한 번, 기기 결박으로 한 번 더 감싼다. 디스크만으로도 LK만으로도 풀리지 않는다. */

  async wrapKek(kek: Uint8Array, slot: string): Promise<Uint8Array> {
    return this.b.wrapper.wrap(seal(this.need(), kek, `kek-lk|${slot}`), `lk|${slot}`);
  }

  async unwrapKek(blob: Uint8Array, slot: string): Promise<Uint8Array> {
    const lk = this.need();
    const inner = await this.b.wrapper.unwrap(blob, `lk|${slot}`);
    return open(lk, inner, `kek-lk|${slot}`);
  }

  /* PIN 사본(ADR-080 결정 2): scrypt(PIN)으로 봉인하고 그 위를 기기 결박으로 감싼다. PIN과 그 해시는 이 PC 밖으로 나가지 않는다. */

  private pinKey(pin: string, salt: Uint8Array): Promise<Uint8Array> {
    return new Promise((resolve, reject) => scrypt(Buffer.from(pin, 'utf8'), salt, 32, PIN_SCRYPT, (e, k) => (e ? reject(e) : resolve(new Uint8Array(k)))));
  }

  private async pinWrong(): Promise<number> {
    const raw = await this.b.items.get(ITEM_PIN_WRONG);
    const n = raw?.length === 1 ? raw[0]! : 0;
    return Math.min(n, PIN_WRONG_MAX);
  }

  private async setPinWrong(n: number): Promise<void> {
    if (n === 0) await this.b.items.delete(ITEM_PIN_WRONG);
    else await this.b.items.set(ITEM_PIN_WRONG, Uint8Array.of(Math.min(n, PIN_WRONG_MAX)));
  }

  async idleMin(): Promise<number | null> {
    const raw = await this.b.items.get(ITEM_IDLE);
    return raw?.length === 1 ? raw[0]! : null;
  }

  async setIdleMin(min: number): Promise<void> {
    await this.b.items.set(ITEM_IDLE, Uint8Array.of(min));
  }

  /** PIN을 만들거나 바꾼다. 열려 있을 때만 된다. 틀린 횟수는 0이 된다. */
  async setPin(pin: string): Promise<void> {
    if (!PIN_RE.test(pin)) throw new Error('bad_pin');
    const salt = new Uint8Array(randomBytes(PIN_BODY_AT - 1));
    const k = await this.pinKey(pin, salt);
    try {
      const inner = await this.b.wrapper.wrap(seal(k, this.need(), 'lk-pin'), 'lk|pin');
      await this.b.items.set(ITEM_PIN, cat(Uint8Array.of(PIN_COPY_V1), salt, inner));
    } finally {
      k.fill(0);
    }
    await this.setPinWrong(0);
    await this.copyAdded('pin');
  }

  private pinQueue: Promise<unknown> = Promise.resolve();

  /**
   * PIN으로 연다. 맞혀 보기는 한 번에 하나씩이고, 틀린 횟수는 확인 전에 먼저 올려 키체인에 남긴다(앱을 끄고 다시 켜도 이어 센다).
   * 5번째 틀리면 PIN을 막는다. 그 뒤로는 PASS(unlockPassSealed)로만 연다.
   */
  unlockPin(pin: string): Promise<UnlockResult> {
    const run = this.pinQueue.then(() => this.tryPin(pin));
    this.pinQueue = run.catch(() => undefined);
    return run;
  }

  private async tryPin(pin: string): Promise<UnlockResult> {
    const raw = await this.b.items.get(ITEM_PIN);
    if (!raw) return { ok: false, reason: 'no_copy' };
    if (raw.length <= PIN_BODY_AT || raw[0] !== PIN_COPY_V1) throw new Error('vault.item_corrupt');
    const wrong = await this.pinWrong();
    if (wrong >= PIN_WRONG_MAX) return { ok: false, reason: 'pin_blocked', pinLeft: 0 };
    if (!PIN_RE.test(pin)) return { ok: false, reason: 'wrong', pinLeft: PIN_WRONG_MAX - wrong };
    let sealed: Uint8Array | null = null;
    try {
      sealed = await this.b.wrapper.unwrap(raw.subarray(PIN_BODY_AT), 'lk|pin');
    } catch (e) {
      if ((e as Error).message !== 'vault.item_corrupt') throw e;
    }
    await this.setPinWrong(wrong + 1);
    const k = await this.pinKey(pin, raw.subarray(1, PIN_BODY_AT));
    let lk: Uint8Array;
    try {
      if (!sealed) throw new Error('vault.item_corrupt');
      lk = open(k, sealed, 'lk-pin');
    } catch {
      const left = PIN_WRONG_MAX - (wrong + 1);
      this.log.event('vault.unlock_failed', { via: 'pin' });
      if (left === 0) this.log.event('vault.pin_blocked');
      return { ok: false, reason: left === 0 ? 'pin_blocked' : 'wrong', pinLeft: left };
    } finally {
      k.fill(0);
    }
    if (lk.length !== LK_BYTES) return { ok: false, reason: 'wrong', pinLeft: PIN_WRONG_MAX - (wrong + 1) };
    await this.setPinWrong(0);
    return this.opened(lk, 'pin', 'screen');
  }

  /* PASS 사본(ADR-080 결정 5): 서버가 가진 조각 Sp로 봉인하고 그 위를 기기 결박으로 감싼다. Sp는 금고에 남기지 않는다. */

  private async passKey(sp: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(hkdfSync('sha256', sp, enc.encode(await this.identity()), UNLOCK_PASS_INFO, 32));
  }

  /** 새 조각으로 다음 사본을 만든다. 돌려준 Sp는 서버에 맡기고 버린다. 서버가 받은 뒤 commitPass(Sp)가 쓰던 사본과 바꾼다. */
  preparePass(): Promise<Uint8Array> {
    return this.preparePassFor(() => this.need());
  }

  private async preparePassFor(lk: () => Uint8Array): Promise<Uint8Array> {
    const sp = new Uint8Array(randomBytes(32));
    const k = await this.passKey(sp);
    try {
      await this.b.items.set(ITEM_PASS_NEXT, await this.b.wrapper.wrap(seal(k, lk(), 'lk-pass'), 'lk|pass'));
    } finally {
      k.fill(0);
    }
    return sp;
  }

  /** 서버가 받았다고 답한 조각 Sp로 만든 다음 사본만 쓰던 사본과 바꾼다. 그 사이 다른 조각의 사본으로 바뀌었으면 바꾸지 않는다. */
  async commitPass(sp: Uint8Array): Promise<boolean> {
    const next = await this.b.items.get(ITEM_PASS_NEXT);
    if (!next) return false;
    const sealed = await this.b.wrapper.unwrap(next, 'lk|pass');
    const k = await this.passKey(sp);
    try {
      open(k, sealed, 'lk-pass').fill(0);
    } catch {
      return false;
    } finally {
      k.fill(0);
    }
    return this.promoteNext(next);
  }

  private async promoteNext(next: Uint8Array): Promise<boolean> {
    await this.b.items.set(ITEM_PASS, next);
    await this.b.items.delete(ITEM_PASS_NEXT);
    await this.copyAdded('pass');
    return true;
  }

  private passTx: ReturnType<typeof x25519FromSeed> | null = null;

  /** PASS로 열기를 시작한다: 서버가 Sp를 봉인할 한 번용 공개키(Tx)를 돌려준다. */
  passBegin(): Uint8Array {
    const seed = new Uint8Array(randomBytes(32));
    this.passTx = x25519FromSeed(seed);
    seed.fill(0);
    return this.passTx.pub;
  }

  /**
   * 서버가 Tx로 봉인해 준 Sp로 연다. 열리면 PIN 틀린 횟수를 지우고, 조각을 새로 만들어 돌려준다(다시 맡긴다).
   * PIN은 그대로 두고, 부른 쪽이 새 PIN을 만들게 한다.
   */
  async unlockPassSealed(encap: Uint8Array, ct: Uint8Array): Promise<UnlockResult & { nextShare?: Uint8Array }> {
    const tx = this.passTx;
    if (!tx) return { ok: false, reason: 'unknown_request' };
    this.passTx = null;
    const current = await this.b.items.get(ITEM_PASS);
    const next = await this.b.items.get(ITEM_PASS_NEXT);
    if (!current && !next) return { ok: false, reason: 'no_copy' };
    let sp: Uint8Array;
    try {
      sp = hpkeOpenBase(tx.priv, tx.pub, encap, enc.encode(UNLOCK_PASS_SEAL_INFO), unlockPassSealAad(await this.identity(), tx.pub), ct);
    } catch {
      this.log.event('vault.unlock_failed', { via: 'pass' });
      return { ok: false, reason: 'wrong' };
    }
    let lk: Uint8Array | null = null;
    let fromNext = false;
    const k = await this.passKey(sp);
    try {
      for (const blob of [current, next]) {
        if (!blob || lk) continue;
        try {
          lk = open(k, await this.b.wrapper.unwrap(blob, 'lk|pass'), 'lk-pass');
          fromNext = blob === next;
        } catch {
          lk = null;
        }
      }
    } finally {
      k.fill(0);
      sp.fill(0);
    }
    if (!lk || lk.length !== LK_BYTES) {
      this.log.event('vault.unlock_failed', { via: 'pass' });
      return { ok: false, reason: 'wrong' };
    }
    let nextShare: Uint8Array;
    try {
      if (fromNext && next) await this.promoteNext(next);
      await this.setPinWrong(0);
      nextShare = await this.preparePassFor(() => lk!);
    } catch (e) {
      lk.fill(0);
      throw e;
    }
    return { ...this.opened(lk, 'pass', 'screen'), nextShare };
  }
}
