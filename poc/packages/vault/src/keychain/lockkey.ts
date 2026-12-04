import { createCipheriv, createDecipheriv, createECDH, createHash, createHmac, hkdfSync, randomBytes, scrypt } from 'node:crypto';
import type { EventLog } from '@sax/platform';
import { hpkeOpenBase, x25519FromSeed } from '../crypto/ops.ts';
import { open, seal, type HelloPrompt, type KeychainBackend } from './backend.ts';

/**
 * PC 잠금 열쇠(LK)와 그 사본들(ADR-080 결정 2, 3, 5).
 *
 * LK는 PC마다 하나인 32바이트 값이고, 열려 있는 동안만 금고 메모리에 있다. 디스크에는 사본(봉인문)만 있다.
 * - 이 PC 사본: Touch ID나 Windows Hello(HelloProvider)로만 풀린다.
 * - PIN 사본: scrypt(PIN)과 기기 결박(KekWrapper)이 함께 있어야 풀린다.
 * - PASS 사본: 서버가 가진 조각(Sp)과 기기 결박이 함께 있어야 풀린다. 서버 혼자 풀리는 사본은 없다.
 *
 * 처음 만든 LK는 이 PC 사본이나 PIN 사본이 생길 때까지 기기 결박만으로 풀리는 첫 사본(lk/device)을 둔다. 그동안은 잠그지 않는다(열 길이 없다).
 * 예전 판의 사본(폰, 복구 코드)은 처음 열 때 지운다. 예전 판의 이메일 사본은 서버가 그 조각을 PASS 조각으로 옮겨 두므로(결정 9)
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
/** 예전 판 이메일 사본의 키 info(ADR-061 결정 7). 옮겨 가기에서 한 번만 연다. */
const RETIRED_EMAIL_INFO = 'SAX-unlock-email-v1';

export type UnlockScope = 'screen' | 'remote';
export type UnlockVia = 'local' | 'device' | 'pin' | 'pass';

const ITEM_META = 'lk/meta';
const ITEM_LOCAL = 'lk/local';
const ITEM_DEVICE = 'lk/device';
const ITEM_PIN = 'lk/pin';
const ITEM_PIN_WRONG = 'lk/pin-wrong';
const ITEM_PASS = 'lk/pass';
const ITEM_PASS_NEXT = 'lk/pass-next';
const RETIRED_EMAIL = 'lk/email';
const RETIRED_EMAIL_NEXT = 'lk/email-next';
const RETIRED_RECOVERY = 'lk/recovery';
const retiredPhone = (id: string) => `lk/phone/${id}`;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const enc = new TextEncoder();
const cat = (...xs: Uint8Array[]) => new Uint8Array(Buffer.concat(xs));
const sha256 = (...xs: Uint8Array[]) => new Uint8Array(createHash('sha256').update(cat(...xs)).digest());
const i2osp = (n: number, len: number) => {
  const b = new Uint8Array(len);
  for (let i = len - 1; i >= 0; i--, n = Math.floor(n / 256)) b[i] = n & 0xff;
  return b;
};
const P256_POINT = 65;

/* RFC 9180 Base 모드, DHKEM(P-256, HKDF-SHA256) 0x0010, HKDF-SHA256 0x0001, AES-256-GCM 0x0002, seq 0. */
const KEM_SUITE = cat(enc.encode('KEM'), i2osp(0x0010, 2));
const HPKE_SUITE = cat(enc.encode('HPKE'), i2osp(0x0010, 2), i2osp(0x0001, 2), i2osp(0x0002, 2));
const EMPTY = new Uint8Array(0);
const extract = (salt: Uint8Array, ikm: Uint8Array) => new Uint8Array(createHmac('sha256', salt).update(ikm).digest());
function expand(prk: Uint8Array, info: Uint8Array, len: number): Uint8Array {
  const out: Buffer[] = [];
  let t: Buffer = Buffer.alloc(0);
  for (let i = 1; out.length * 32 < len; i++) {
    t = createHmac('sha256', prk).update(Buffer.concat([t, info, Buffer.from([i])])).digest();
    out.push(t);
  }
  return new Uint8Array(Buffer.concat(out).subarray(0, len));
}
const labeledExtract = (suite: Uint8Array, salt: Uint8Array, label: string, ikm: Uint8Array) => extract(salt, cat(enc.encode('HPKE-v1'), suite, enc.encode(label), ikm));
const labeledExpand = (suite: Uint8Array, prk: Uint8Array, label: string, info: Uint8Array, len: number) =>
  expand(prk, cat(i2osp(len, 2), enc.encode('HPKE-v1'), suite, enc.encode(label), info), len);

/** ECDH 결과 Z(x좌표 32B)에서 봉인 키와 논스를 뽑는다. Z는 덮지 않는다(부른 쪽 것). */
function p256HpkeKeys(z: Uint8Array, encap: Uint8Array, pkR: Uint8Array, info: Uint8Array): { key: Uint8Array; nonce: Uint8Array } {
  const eaePrk = labeledExtract(KEM_SUITE, EMPTY, 'eae_prk', z);
  const shared = labeledExpand(KEM_SUITE, eaePrk, 'shared_secret', cat(encap, pkR), 32);
  const pskIdHash = labeledExtract(HPKE_SUITE, EMPTY, 'psk_id_hash', EMPTY);
  const infoHash = labeledExtract(HPKE_SUITE, EMPTY, 'info_hash', info);
  const ctx = cat(Uint8Array.of(0), pskIdHash, infoHash);
  const secret = labeledExtract(HPKE_SUITE, shared, 'secret', EMPTY);
  try {
    return { key: labeledExpand(HPKE_SUITE, secret, 'key', ctx, 32), nonce: labeledExpand(HPKE_SUITE, secret, 'base_nonce', ctx, 12) };
  } finally {
    for (const b of [eaePrk, shared, secret]) b.fill(0);
  }
}

function gcmSeal(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, pt: Uint8Array): Uint8Array {
  const c = createCipheriv('aes-256-gcm', key, nonce);
  c.setAAD(aad);
  return new Uint8Array(Buffer.concat([c.update(pt), c.final(), c.getAuthTag()]));
}

function gcmOpen(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, ct: Uint8Array): Uint8Array {
  if (ct.length < 16) throw new Error('open_failed');
  const b = Buffer.from(ct);
  const d = createDecipheriv('aes-256-gcm', key, nonce);
  d.setAAD(aad);
  d.setAuthTag(b.subarray(b.length - 16));
  try {
    return new Uint8Array(Buffer.concat([d.update(b.subarray(0, b.length - 16)), d.final()]));
  } catch {
    throw new Error('open_failed');
  }
}

/** 압축하지 않은 P-256 점(0x04 ‖ X ‖ Y)인지, 곡선 위에 있는지 본다. */
function assertP256Point(pub: Uint8Array): void {
  if (!(pub instanceof Uint8Array) || pub.length !== P256_POINT || pub[0] !== 4) throw new Error('bad_point');
  try {
    const probe = createECDH('prime256v1');
    probe.generateKeys();
    probe.computeSecret(pub);
  } catch {
    throw new Error('bad_point');
  }
}

/** 받는 공개키로 단발 봉인한다. enc는 임시 공개키 E다(Touch ID 사본, touchid.ts). */
export function p256HpkeSeal(pkR: Uint8Array, info: Uint8Array, aad: Uint8Array, pt: Uint8Array): { enc: Uint8Array; ct: Uint8Array } {
  assertP256Point(pkR);
  const e = createECDH('prime256v1');
  const encap = new Uint8Array(e.generateKeys());
  const z = new Uint8Array(e.computeSecret(pkR));
  const { key, nonce } = p256HpkeKeys(z, encap, pkR, info);
  try {
    return { enc: encap, ct: gcmSeal(key, nonce, aad, pt) };
  } finally {
    key.fill(0);
    z.fill(0);
  }
}

/** 보안칩이 돌려준 Z = ECDH(개인키, E)로 연다. 받는 쪽 개인키는 보안칩 밖으로 나오지 않는다. */
export function p256HpkeOpenWithZ(z: Uint8Array, pkR: Uint8Array, encap: Uint8Array, info: Uint8Array, aad: Uint8Array, ct: Uint8Array): Uint8Array {
  if (z.length !== 32) throw new Error('open_failed');
  const { key, nonce } = p256HpkeKeys(z, encap, pkR, info);
  try {
    return gcmOpen(key, nonce, aad, ct);
  } finally {
    key.fill(0);
  }
}


export type UnlockFail = 'no_copy' | 'cancelled' | 'unavailable' | 'unknown_request' | 'wrong' | 'pin_blocked';
export type UnlockResult = { ok: true; via: UnlockVia; scope: UnlockScope } | { ok: false; reason: UnlockFail; pinLeft?: number };

interface Meta {
  v: 1;
  /** 사본을 묶는 이 PC의 계정 기기 번호. 계정에 연결한 뒤 setIdentity로 적는다. */
  pc?: string;
  /** 설정에서 이 PC 생체인식을 껐다. */
  localOff?: boolean;
  /** 예전 판이 적은 폰 사본 목록. dropRetired가 지운다. */
  phones?: string[];
}

export interface LockKeyOptions {
  backend: KeychainBackend;
  log: EventLog;
  now?: () => number;
}

export interface LockKeyState {
  exists: boolean;
  open: boolean;
  local: boolean;
  localOff: boolean;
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
    const raw = await this.b.items.get(ITEM_META);
    if (!raw) return { v: 1 };
    const m = JSON.parse(Buffer.from(raw).toString('utf8')) as Meta;
    if (m?.v !== 1 || (m.phones !== undefined && (!Array.isArray(m.phones) || !m.phones.every((p) => typeof p === 'string' && ID_RE.test(p))))) throw new Error('vault.item_corrupt');
    if (m.pc !== undefined && (typeof m.pc !== 'string' || !ID_RE.test(m.pc))) throw new Error('vault.item_corrupt');
    return m;
  }

  private async saveMeta(m: Meta): Promise<void> {
    const out: Meta = { v: 1, ...(m.pc ? { pc: m.pc } : {}), ...(m.localOff ? { localOff: true } : {}), ...(m.phones?.length ? { phones: m.phones } : {}) };
    await this.b.items.set(ITEM_META, enc.encode(JSON.stringify(out)));
  }

  async state(): Promise<LockKeyState> {
    const raw = await this.b.items.get(ITEM_META);
    const m = raw ? await this.meta() : null;
    const local = !!(await this.b.items.get(ITEM_LOCAL));
    const pin = !!(await this.b.items.get(ITEM_PIN));
    const pass = !!(await this.b.items.get(ITEM_PASS));
    const device = !!(await this.b.items.get(ITEM_DEVICE));
    const retiredEmail = !!(await this.b.items.get(RETIRED_EMAIL));
    this.guardedNow = local || pin || (!device && (pass || retiredEmail));
    return {
      exists: m !== null,
      open: this.isOpen,
      local,
      localOff: m?.localOff === true,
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

  private async copyAdded(kind: 'local' | 'pin' | 'pass'): Promise<void> {
    if (kind === 'local' || kind === 'pin') {
      this.guardedNow = true;
      if (await this.b.items.delete(ITEM_DEVICE)) this.log.event('vault.lock_copy_removed', { kind: 'device' });
    }
    this.log.event('vault.lock_copy_added', { kind });
  }

  /** 사본을 지운 뒤, 남은 사본이 없고 열려 있으면 첫 사본을 다시 둔다(다음에 열 길이 없어지지 않게). */
  private async copyRemoved(kind: 'local' | 'pin' | 'pass'): Promise<void> {
    this.log.event('vault.lock_copy_removed', { kind });
    await this.ensureDevice();
  }

  /** 이 PC 생체인식 사본도 PIN 사본도 없으면 첫 사본으로 조용히 열리게 둔다. PASS 사본만으로는 잠그지 않는다. */
  async ensureDevice(): Promise<void> {
    if (!this.lk || (await this.b.items.get(ITEM_LOCAL)) || (await this.b.items.get(ITEM_PIN)) || (await this.b.items.get(ITEM_DEVICE))) return;
    await this.b.items.set(ITEM_DEVICE, await this.b.wrapper.wrap(this.lk, 'lk|device'));
    this.guardedNow = false;
    this.log.event('vault.lock_copy_added', { kind: 'device' });
  }

  /** 예전 판의 폰 사본과 복구 코드 사본을 지운다(ADR-080 결정 9). 열 길이가 없어진 사본이다. */
  async dropRetired(): Promise<void> {
    const m = await this.meta();
    const names = [...(m.phones ?? []).map(retiredPhone), RETIRED_RECOVERY];
    let n = 0;
    for (const name of names) if (await this.b.items.delete(name)) n++;
    if (m.phones) await this.saveMeta({ ...m, phones: [] });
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
    if (had) for (const n of [ITEM_PASS, ITEM_PASS_NEXT, RETIRED_EMAIL, RETIRED_EMAIL_NEXT]) await this.b.items.delete(n);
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
    this.lk?.fill(0);
    this.lk = lk;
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

  /* 이 PC 사본(Touch ID, Windows Hello) */

  async localAvailable(): Promise<boolean> {
    return this.b.hello.available().catch(() => false);
  }

  /** 이 PC 생체인식 사본을 켜고 끈다. 끈 것은 기억해서 ensureLocal이 다시 만들지 않는다. */
  async setLocal(on: boolean): Promise<void> {
    const lk = this.need();
    const m = await this.meta();
    if (!on) {
      if (await this.b.items.delete(ITEM_LOCAL)) await this.copyRemoved('local');
      if (!m.localOff) await this.saveMeta({ ...m, localOff: true });
      return;
    }
    if (!(await this.localAvailable())) throw new Error('vault.hello_unavailable');
    await this.b.items.set(ITEM_LOCAL, await this.b.hello.wrap(lk, 'lk'));
    if (m.localOff) await this.saveMeta({ ...m, localOff: false });
    await this.copyAdded('local');
  }

  /** 열려 있고, 끄지 않았고, 이 PC 생체인식을 쓸 수 있는데 사본이 없으면 만든다(첫 실행, 덮개를 연 뒤). */
  async ensureLocal(): Promise<boolean> {
    if (!this.lk) return false;
    const s = await this.state();
    if (s.local || s.localOff || !(await this.localAvailable())) return false;
    await this.setLocal(true);
    return true;
  }

  async unlockLocal(prompt: HelloPrompt): Promise<UnlockResult> {
    const blob = await this.b.items.get(ITEM_LOCAL);
    if (!blob) return { ok: false, reason: 'no_copy' };
    if (!(await this.localAvailable())) return { ok: false, reason: 'unavailable' };
    const lk = await this.b.hello.unwrap(blob, 'lk', prompt).catch(() => null);
    if (!lk || lk.length !== LK_BYTES) return { ok: false, reason: 'cancelled' };
    return this.opened(lk, 'local', 'screen');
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

  /** PIN을 만들거나 바꾼다. 열려 있을 때만 된다. 틀린 횟수는 0이 된다. */
  async setPin(pin: string): Promise<void> {
    if (!PIN_RE.test(pin)) throw new Error('bad_pin');
    const lk = this.need();
    const salt = new Uint8Array(randomBytes(PIN_BODY_AT - 1));
    const k = await this.pinKey(pin, salt);
    try {
      const inner = await this.b.wrapper.wrap(seal(k, lk, 'lk-pin'), 'lk|pin');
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
    await this.setPinWrong(wrong + 1);
    const k = await this.pinKey(pin, raw.subarray(1, PIN_BODY_AT));
    let lk: Uint8Array;
    try {
      lk = open(k, await this.b.wrapper.unwrap(raw.subarray(PIN_BODY_AT), 'lk|pin'), 'lk-pin');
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

  /** 새 조각으로 다음 사본을 만든다. 돌려준 Sp는 서버에 맡기고 버린다. 서버가 받은 뒤 commitPass가 쓰던 사본과 바꾼다. */
  preparePass(): Promise<Uint8Array> {
    return this.preparePassFor(this.need());
  }

  private async preparePassFor(lk: Uint8Array): Promise<Uint8Array> {
    const sp = new Uint8Array(randomBytes(32));
    const k = await this.passKey(sp);
    try {
      await this.b.items.set(ITEM_PASS_NEXT, await this.b.wrapper.wrap(seal(k, lk, 'lk-pass'), 'lk|pass'));
    } finally {
      k.fill(0);
    }
    return sp;
  }

  async commitPass(): Promise<boolean> {
    const next = await this.b.items.get(ITEM_PASS_NEXT);
    if (!next) return false;
    await this.b.items.set(ITEM_PASS, next);
    await this.b.items.delete(ITEM_PASS_NEXT);
    for (const n of [RETIRED_EMAIL, RETIRED_EMAIL_NEXT]) if (await this.b.items.delete(n)) this.log.event('vault.lock_copy_removed', { kind: 'email' });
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

  /** 예전 판 이메일 사본을 같은 조각으로 연다(옮겨 가기, 결정 9). 서버가 이메일 조각을 PASS 조각으로 옮겨 둔다. */
  private async openRetiredEmail(sp: Uint8Array, blob: Uint8Array): Promise<Uint8Array> {
    const k = new Uint8Array(hkdfSync('sha256', sp, enc.encode(await this.identity()), RETIRED_EMAIL_INFO, 32));
    try {
      return open(k, await this.b.wrapper.unwrap(blob, 'lk|email'), 'lk-email');
    } finally {
      k.fill(0);
    }
  }

  /**
   * 서버가 Tx로 봉인해 준 Sp로 연다. 열리면 PIN 틀린 횟수를 지우고, 조각을 새로 만들어 돌려준다(다시 맡긴다).
   * PIN은 그대로 두고, 부른 쪽이 새 PIN을 만들게 한다. PASS 사본이 아직 없는 예전 판 PC는 이메일 사본으로 연다.
   */
  async unlockPassSealed(encap: Uint8Array, ct: Uint8Array): Promise<UnlockResult & { nextShare?: Uint8Array }> {
    const tx = this.passTx;
    if (!tx) return { ok: false, reason: 'unknown_request' };
    this.passTx = null;
    const current = await this.b.items.get(ITEM_PASS);
    const next = await this.b.items.get(ITEM_PASS_NEXT);
    const retired = [await this.b.items.get(RETIRED_EMAIL), await this.b.items.get(RETIRED_EMAIL_NEXT)];
    if (!current && !next && !retired.some(Boolean)) return { ok: false, reason: 'no_copy' };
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
      for (const blob of retired) {
        if (!blob || lk) continue;
        lk = await this.openRetiredEmail(sp, blob).catch(() => null);
        if (lk) this.log.event('vault.lock_migrated', { from: 'email' });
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
      if (fromNext) await this.commitPass();
      await this.setPinWrong(0);
      nextShare = await this.preparePassFor(lk);
    } catch (e) {
      lk.fill(0);
      throw e;
    }
    return { ...this.opened(lk, 'pass', 'screen'), nextShare };
  }
}
