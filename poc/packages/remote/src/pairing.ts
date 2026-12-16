
import { b64, concat, equal, fromB64, readU64be, u64be, utf8 } from './bytes.ts';
import { decodeCbor, encodeCbor } from './cbor.ts';
import { Channel } from './channel.ts';
import { CTX } from './contexts.ts';
import { hkdfSha256, randomBytes } from './crypto.ts';
import { signKv, verifyKv } from './devlist.ts';
import type { PairOkBody } from './envelope.ts';
import { encodeHs, KIND, parseFrame, Transport } from './frame.ts';
import type { DesktopKeys, NoiseStatic } from './keys.ts';
import { Handshake } from './noise.ts';
import { decodeQr, encodeQr, QR_TTL_SEC, type PairIntent } from './qr.ts';
import { hasControl } from './acctclaim.ts';
import { attachQueue, nextFrame, type Link } from './relay.ts';
import { ulid } from './ulid.ts';

export const SAS_MAX_TRIES = 3;
export const HS_TIMEOUT_MS = 30_000;
/** 서류 열람 범위 기본값(D07 remote_devices.doc_scope_json, ADR-029). */
export const DEFAULT_DOC_SCOPE = { slots: ['business'] as ('business' | 'personal')[], docTypes: '*' as const };

export function pairPrologue(roomId: Uint8Array, relayHost: string, exp: number): Uint8Array {
  const host = utf8(relayHost);
  return concat(utf8(CTX.pair), roomId, Uint8Array.of(host.length), host, u64be(exp));
}

/** SAS = HKDF(h, "SAX-SAS-v1") mod 10^6, 6자리(앞자리 0 유지). */
export function deriveSas(h: Uint8Array): string {
  const x = readU64be(hkdfSha256(h, CTX.sas, 8), 0);
  return (x % 1_000_000n).toString().padStart(6, '0');
}

/** 폰이 msg3에 싣는 자기 정보. 푸시 토큰은 넣지 않는다(§4.2 4단계). */
export interface PhoneHello {
  deviceId: string;
  name: string;
  platform: 'ios' | 'android';
  Vm: Uint8Array;
  Km: Uint8Array;
}

function encodePhoneHello(p: PhoneHello): Uint8Array {
  return encodeCbor({ deviceId: p.deviceId, name: p.name.slice(0, 40), platform: p.platform, Vm: p.Vm, Km: p.Km });
}
function decodePhoneHello(b: Uint8Array): PhoneHello | null {
  try {
    const m = decodeCbor(b, { maxBytes: 512 }) as Record<string, unknown>;
    const k32 = (x: unknown): x is Uint8Array => x instanceof Uint8Array && x.length === 32;
    if (typeof m.deviceId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(m.deviceId)) return null;
    if (typeof m.name !== 'string' || m.name.length > 40) return null;
    if (m.platform !== 'ios' && m.platform !== 'android') return null;
    if (!k32(m.Vm) || !k32(m.Km)) return null;
    return { deviceId: m.deviceId, name: m.name, platform: m.platform, Vm: m.Vm, Km: m.Km };
  } catch {
    return null;
  }
}

const hsBody = (f: Uint8Array | null): Uint8Array | null => {
  const p = f ? parseFrame(f) : null;
  return p && p.kind === KIND.HS ? p.body : null;
};

export type DesktopPairState = 'idle' | 'waiting_phone' | 'awaiting_sas' | 'paired' | 'failed';
export type DesktopRunEnd = 'awaiting_sas' | 'no_phone' | 'failed';

export interface DesktopPairingOptions {
  keys: DesktopKeys;
  /** 계정 서비스 기기 목록의 이 PC 번호와 계정(ADR-080 결정 4). 폰은 첫 기기 토큰 뒤 GET /v1/devices로 둘을 확인한다. */
  deviceId: string;
  accountId: string;
  relayHost: string;
  intent?: PairIntent;
  now?: () => number;
  enrollPhone: (p: { deviceId: string; platform: 'ios' | 'android'; name: string; Sm: Uint8Array; Vm: Uint8Array; roomId: Uint8Array }) => Promise<void>;
  desktopName?: string;
  registerMailbox: (mbxId: Uint8Array, tokRead: Uint8Array, tokWrite: Uint8Array, peer: string) => Promise<void>;
  mbxEpoch?: number;
}

export interface DesktopPairResult {
  pairId: string;
  phone: PhoneHello & { Sm: Uint8Array; registeredAt: number };
  mbxId: Uint8Array;
  tokRead: Uint8Array;
  tokWrite: Uint8Array;
  mbxEpoch: number;
  docScope: typeof DEFAULT_DOC_SCOPE;
  channel: Channel;
}

export class DesktopPairing {
  state: DesktopPairState = 'idle';
  readonly roomId = randomBytes(16);
  #ps = randomBytes(32);
  #o: DesktopPairingOptions;
  #exp = 0;
  #hs: Handshake | null = null;
  #link: Link | null = null;
  #phone: (PhoneHello & { Sm: Uint8Array }) | null = null;
  #sas: string | null = null;
  #tries = 0;
  #now: () => number;
  #onState: ((s: DesktopPairState) => void)[] = [];

  constructor(o: DesktopPairingOptions) {
    this.#o = o;
    this.#now = o.now ?? Date.now;
  }

  onState(cb: (s: DesktopPairState) => void): void {
    this.#onState.push(cb);
  }
  #set(s: DesktopPairState) {
    this.state = s;
    for (const cb of this.#onState) cb(s);
  }

  offer(): { qr: string; exp: number } {
    if (this.state !== 'idle') throw new Error('pairing: already started');
    this.#exp = Math.floor(this.#now() / 1000) + QR_TTL_SEC;
    const qr = encodeQr({ intent: this.#o.intent ?? 'pair', relayHost: this.#o.relayHost, roomId: this.roomId, desktopStatic: this.#o.keys.noise.publicKey, psk: this.#ps, exp: this.#exp });
    this.#set('waiting_phone');
    return { qr, exp: this.#exp };
  }

  get expired(): boolean {
    return this.#now() / 1000 > this.#exp;
  }

  async run(link: Link): Promise<DesktopRunEnd> {
    if (this.state !== 'waiting_phone') throw new Error('pairing: not waiting');
    this.#link = link;
    attachQueue(link);
    try {
      const hs = new Handshake({
        pattern: 'XX', psks: [0], initiator: false, ctx: CTX.pair, s: this.#o.keys.noise, psk: [this.#ps],
        prologue: pairPrologue(this.roomId, this.#o.relayHost, this.#exp),
      });
      this.#hs = hs;
      const f1 = await nextFrame(link, this.#exp * 1000 - this.#now());
      if (!f1 && !link.closed) return this.#end('no_phone');
      const m1 = hsBody(f1);
      if (!m1 || this.expired) return this.#end('failed');
      await hs.readMessage(m1);
      link.send(encodeHs(await hs.writeMessage(encodeCbor({ name: 'PC' }))));
      const m3 = hsBody(await nextFrame(link, HS_TIMEOUT_MS));
      if (!m3 || this.expired) return this.#end('failed');
      const hello = decodePhoneHello(await hs.readMessage(m3));
      const Sm = hs.remoteStatic;
      if (!hello || !Sm) return this.#end('failed');
      this.#phone = { ...hello, Sm };
      this.#sas = deriveSas(hs.handshakeHash);
      this.#set('awaiting_sas');
      return 'awaiting_sas';
    } catch {
      return this.#end('failed');
    }
  }

  #end(e: Exclude<DesktopRunEnd, 'awaiting_sas'>): DesktopRunEnd {
    this.#fail();
    return e;
  }

  #fail(): void {
    this.#ps.fill(0);
    this.#link?.close();
    this.#set('failed');
  }

  get phoneName(): string | null {
    return this.#phone?.name ?? null;
  }

  async submitSas(code: string): Promise<{ ok: true; result: DesktopPairResult } | { ok: false; triesLeft: number }> {
    if (this.state !== 'awaiting_sas' || !this.#hs || !this.#phone || !this.#sas) throw new Error('pairing: not awaiting sas');
    if (this.expired) {
      this.#fail();
      return { ok: false, triesLeft: 0 };
    }
    const good = /^\d{6}$/.test(code) && equal(utf8(code), utf8(this.#sas));
    if (!good) {
      this.#tries++;
      const left = SAS_MAX_TRIES - this.#tries;
      if (left <= 0) this.#fail();
      return { ok: false, triesLeft: Math.max(0, left) };
    }
    const phone = this.#phone;
    try {
      await this.#o.enrollPhone({ deviceId: phone.deviceId, platform: phone.platform, name: phone.name, Sm: phone.Sm, Vm: phone.Vm, roomId: this.roomId });
      const now = this.#now();
      const mbxId = randomBytes(32), tokRead = randomBytes(32), tokWrite = randomBytes(32);
      await this.#o.registerMailbox(mbxId, tokRead, tokWrite, phone.deviceId);
      const kvPub = this.#o.keys.kvPublic();
      const mbxEpoch = this.#o.mbxEpoch ?? 0;
      const body: PairOkBody = {
        deviceId: this.#o.deviceId, Vd: b64(this.#o.keys.vd.publicKey), accountId: this.#o.accountId, kvPub: b64(kvPub), kvSig: await signKv(this.#o.keys.vd, kvPub),
        mbxId: b64(mbxId), tokRead: b64(tokRead), tokWrite: b64(tokWrite), mbxEpoch,
        ...(this.#o.desktopName ? { desktopName: this.#o.desktopName.slice(0, 40) } : {}),
      };
      const pairId = ulid(now);
      const channel = new Channel(this.#link!, new Transport(this.#hs.split()), { pairId, me: 'desktop', now: this.#now });
      channel.send('pair.ok', body, { ttl: 120 });
      this.#ps.fill(0);
      this.#set('paired');
      return {
        ok: true,
        result: { pairId, phone: { ...phone, registeredAt: now }, mbxId, tokRead, tokWrite, mbxEpoch, docScope: { ...DEFAULT_DOC_SCOPE, slots: [...DEFAULT_DOC_SCOPE.slots] }, channel },
      };
    } catch {
      this.#fail();
      return { ok: false, triesLeft: 0 };
    }
  }

  cancel(): void {
    if (this.state !== 'paired') this.#fail();
  }
}

/** remote_devices.doc_scope_json 값. 개인 프로필이 없으면 personal은 고를 수 없다(8단계). */
export function docScopeJson(scope: { business: boolean; personal: boolean }, hasPersonalProfile: boolean): string {
  const slots: string[] = [];
  if (scope.business) slots.push('business');
  if (scope.personal && hasPersonalProfile) slots.push('personal');
  return JSON.stringify({ slots, docTypes: '*' });
}

export type MobilePairState = 'idle' | 'scanned' | 'handshaking' | 'show_sas' | 'paired' | 'failed';
export type MobilePairFailure =
  | 'qr_invalid' | 'qr_expired' | 'relay_not_allowed' | 'handshake' | 'pair_ok_invalid' | 'timeout';

export interface PhoneKeys {
  noise: NoiseStatic;
  vmPub: Uint8Array;
  kmPub: Uint8Array;
  deviceId: string;
  name: string;
  platform: 'ios' | 'android';
}

export interface MobilePairingOptions {
  keys: PhoneKeys;
  relayAllowlist: readonly string[];
  now?: () => number;
  pairOkTimeoutMs?: number;
}

/**
 * 저장 전 확인 화면(설계 #120). accountId는 PC가 알린 계정이다. 폰은 첫 기기 토큰의 계정과 GET /v1/devices로 확인한다(ADR-080 결정 4).
 * desktopName은 PC가 스스로 알린 이름이라 "PC가 알려 준 이름"으로 참고 표시만 한다.
 */
export interface PairIdentity {
  accountId: string;
  desktopName: string | null;
}

const readDesktopName = (v: unknown): string | null => {
  const t = typeof v === 'string' ? v.trim() : '';
  return t.length >= 1 && t.length <= 40 && !hasControl(t) ? t : null;
};

export interface MobilePairResult {
  pairId: string;
  desktopStatic: Uint8Array;
  desktopVd: Uint8Array;
  desktopDeviceId: string;
  kvPub: Uint8Array;
  mbxId: string;
  tokRead: string;
  tokWrite: string;
  mbxEpoch: number;
  relayHost: string;
  identity: PairIdentity;
  channel: Channel;
}

export class MobilePairing {
  state: MobilePairState = 'idle';
  failure: MobilePairFailure | null = null;
  sas: string | null = null;
  #o: MobilePairingOptions;
  #now: () => number;
  #qr: ReturnType<typeof decodeQr> = null;
  #desktop: { deviceId: string; Vd: Uint8Array } | null = null;
  #onState: ((s: MobilePairState) => void)[] = [];

  constructor(o: MobilePairingOptions) {
    this.#o = o;
    this.#now = o.now ?? Date.now;
  }
  onState(cb: (s: MobilePairState) => void): void {
    this.#onState.push(cb);
  }
  #set(s: MobilePairState) {
    this.state = s;
    for (const cb of this.#onState) cb(s);
  }
  #fail(f: MobilePairFailure): false {
    this.failure = f;
    this.#set('failed');
    return false;
  }

  scan(text: string): boolean {
    if (this.state !== 'idle' && this.state !== 'scanned' && this.state !== 'failed') throw new Error('pairing: busy');
    this.failure = null;
    this.sas = null;
    this.#qr = null;
    this.#desktop = null;
    const q = decodeQr(text);
    if (!q || q.intent !== 'pair') return this.#fail('qr_invalid');
    if (this.#now() / 1000 > q.exp) return this.#fail('qr_expired');
    if (!this.#o.relayAllowlist.includes(q.relayHost)) return this.#fail('relay_not_allowed');
    this.#qr = q;
    this.#set('scanned');
    return true;
  }

  get roomId(): Uint8Array {
    if (!this.#qr) throw new Error('pairing: not scanned');
    return this.#qr.roomId;
  }

  get relayHost(): string {
    if (!this.#qr) throw new Error('pairing: not scanned');
    return this.#qr.relayHost;
  }

  async run(link: Link): Promise<MobilePairResult | null> {
    if (this.state !== 'scanned' || !this.#qr) throw new Error('pairing: not scanned');
    const q = this.#qr;
    const k = this.#o.keys;
    attachQueue(link);
    this.#set('handshaking');
    try {
      const hs = new Handshake({
        pattern: 'XX', psks: [0], initiator: true, ctx: CTX.pair, s: k.noise, psk: [q.psk],
        rs: q.desktopStatic,
        prologue: pairPrologue(q.roomId, q.relayHost, q.exp),
      });
      q.psk.fill(0);
      link.send(encodeHs(await hs.writeMessage()));
      const f2 = await nextFrame(link, HS_TIMEOUT_MS);
      const p2 = f2 ? parseFrame(f2) : null;
      if (!p2 || p2.kind !== KIND.HS) return this.#fail('timeout') || null;
      await hs.readMessage(p2.body);
      link.send(encodeHs(await hs.writeMessage(encodePhoneHello({ deviceId: k.deviceId, name: k.name, platform: k.platform, Vm: k.vmPub, Km: k.kmPub }))));
      this.sas = deriveSas(hs.handshakeHash);
      const channel = new Channel(link, new Transport(hs.split()), { me: 'mobile', now: this.#now });
      this.#set('show_sas');
      return await this.#awaitPairOk(link, channel, q.relayHost);
    } catch {
      link.close();
      return this.#fail('handshake') || null;
    }
  }

  async #awaitPairOk(link: Link, channel: Channel, relayHost: string): Promise<MobilePairResult | null> {
    const env = await channel.recv(this.#o.pairOkTimeoutMs ?? 180_000);
    if (!env) {
      link.close();
      return this.#fail('timeout') || null;
    }
    if (env.type !== 'pair.ok') {
      link.close();
      return this.#fail('pair_ok_invalid') || null;
    }
    const b = env.body as PairOkBody;
    const r = this.#checkPairOk(b);
    if (r !== true) {
      link.close();
      return this.#fail(r) || null;
    }
    this.#set('paired');
    return {
      pairId: env.pairId, desktopStatic: this.#qr!.desktopStatic, desktopVd: this.#desktop!.Vd, desktopDeviceId: this.#desktop!.deviceId, kvPub: fromB64Strict(b.kvPub),
      mbxId: b.mbxId, tokRead: b.tokRead, tokWrite: b.tokWrite, mbxEpoch: b.mbxEpoch, relayHost, identity: { accountId: b.accountId, desktopName: readDesktopName(b.desktopName) }, channel,
    };
  }

  #checkPairOk(b: PairOkBody): true | MobilePairFailure {
    let vd: Uint8Array;
    try {
      vd = fromB64Strict(b.Vd);
      if (!verifyKv(vd, fromB64Strict(b.kvPub), b.kvSig)) return 'pair_ok_invalid';
    } catch {
      return 'pair_ok_invalid';
    }
    if (vd.length !== 32 || typeof b.deviceId !== 'string' || !UUID4.test(b.deviceId) || typeof b.accountId !== 'string' || !ACCOUNT_ID.test(b.accountId)) return 'pair_ok_invalid';
    this.#desktop = { deviceId: b.deviceId, Vd: vd };
    return true;
  }
}

const fromB64Strict = (s: string) => fromB64(s);
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
