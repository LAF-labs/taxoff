import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  b64,
  certNotAfter,
  DeviceTokenCache,
  deviceAuthHeaders,
  fromB64,
  initialDeviceList,
  issueCert,
  jcsBytes,
  verifyAcctClaim,
  verifyCert,
  verifyDeviceList,
  type DesktopKeys,
  type DeviceListJson,
  type SignedCert,
} from '@sax/remote';
import type { AccountClient, DeviceAuth } from './remote-ports.ts';

export const GATEWAY_SCOPES: readonly string[] = Object.freeze(['gateway']);

export const CERT_RENEW_MS = 14 * 86_400_000;
const FILE_VERSION = 1;

export interface RemoteIdentity {
  v: 1;
  accountId: string;
  deviceId: string;
  aikPub: string;
  Sd: string;
  Vd: string;
  cert: SignedCert;
  deviceList: DeviceListJson;
  enrolledAt: number;
}

const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const key32 = (s: unknown) => {
  try {
    return typeof s === 'string' && fromB64(s).length === 32;
  } catch {
    return false;
  }
};

export function checkIdentity(v: unknown, now = Date.now()): RemoteIdentity | null {
  const i = v as Partial<RemoteIdentity> | null;
  if (!i || typeof i !== 'object' || i.v !== FILE_VERSION) return null;
  if (typeof i.accountId !== 'string' || !ACCOUNT_ID.test(i.accountId) || typeof i.deviceId !== 'string' || !UUID4.test(i.deviceId)) return null;
  if (!key32(i.aikPub) || !key32(i.Sd) || !key32(i.Vd) || !Number.isSafeInteger(i.enrolledAt) || !i.cert || !i.deviceList) return null;
  const aik = fromB64(i.aikPub!);
  const c = verifyCert(i.cert, aik, Math.min(now, i.cert.cert?.not_after - 1));
  if (!c || c.device_id !== i.deviceId || c.role !== 'desktop' || b64(c.Sx) !== i.Sd || b64(c.Vx) !== i.Vd) return null;
  const l = verifyDeviceList(i.deviceList, aik);
  if (!l.ok || !l.devices.some((d) => d.deviceId === i.deviceId && d.role === 'desktop')) return null;
  return i as RemoteIdentity;
}

export class RemoteIdentityFile {
  readonly file: string;
  constructor(dir: string) {
    this.file = path.join(dir, 'remote-identity.json');
  }
  async load(now = Date.now()): Promise<RemoteIdentity | null> {
    let raw: string;
    try {
      raw = await fs.readFile(this.file, 'utf8');
    } catch {
      return null;
    }
    try {
      return checkIdentity(JSON.parse(raw), now);
    } catch {
      return null;
    }
  }
  async save(i: RemoteIdentity): Promise<void> {
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(i), { mode: 0o600 });
    await fs.rename(tmp, this.file);
  }
  async clear(): Promise<void> {
    await fs.rm(this.file, { force: true });
  }
}

export interface AccountView {
  step: 'unavailable' | 'signed_out' | 'working' | 'signed_in';
  error: string | null;
  phones: number;
  pairable?: false;
}

interface DesktopAccountOptions {
  client: AccountClient | null;
  keys: () => Promise<DesktopKeys>;
  identity: RemoteIdentityFile;
  platform: 'windows' | 'macos';
  deviceName: string;
  model?: () => Promise<string | undefined>;
  pairing?: boolean;
  /** 이 PC 주인을 PASS로 확인했다. 예전 판에서 이메일로 들어온 PC는 아니다(ADR-080 결정 9): 기기는 그대로 두고 로그인 전으로 보인다. */
  passed?: () => boolean;
  now?: () => number;
  log?: (name: string, data: Record<string, string | number>) => void;
}

const codeOf = (e: unknown): string => {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === 'string' && /^[a-z_]+\.[a-z_]+$/.test(c) ? c : 'account.failed';
};

export class DesktopAccount {
  #o: DesktopAccountOptions;
  #now: () => number;
  #log: NonNullable<DesktopAccountOptions['log']>;
  #id: RemoteIdentity | null = null;
  #working = false;
  #error: string | null = null;
  #device: DeviceSession | null = null;

  constructor(o: DesktopAccountOptions) {
    this.#o = o;
    this.#now = o.now ?? Date.now;
    this.#log = o.log ?? (() => {});
  }

  async init(): Promise<AccountView> {
    const id = await this.#o.identity.load(this.#now());
    if (id) {
      try {
        const k = await this.#o.keys();
        if (b64(k.aik.publicKey) === id.aikPub && b64(k.noise.publicKey) === id.Sd && b64(k.vd.publicKey) === id.Vd) this.#id = id;
        else this.#log('main.account_identity', { result: 'key_mismatch' });
      } catch (e) {
        this.#log('main.account_identity', { result: codeOf(e) });
      }
    }
    return this.view();
  }

  view(): AccountView {
    if (!this.#o.client) return { step: 'unavailable', error: null, phones: 0 };
    if (this.#id && this.#o.passed?.() !== false) return { step: 'signed_in', error: null, phones: this.#id.deviceList.entries.filter((e) => e.entry.role === 'mobile').length, ...(this.#o.pairing === false ? { pairable: false as const } : {}) };
    if (this.#working) return { step: 'working', error: null, phones: 0 };
    return { step: 'signed_out', error: this.#error, phones: 0 };
  }

  get identity(): RemoteIdentity | null {
    return this.#id;
  }

  /** PASS로 확인한 계정에 이 PC를 등록한다(ADR-080 결정 1, 4). 세션은 등록에만 쓰고 버린다. */
  async signIn(session: string, accountId: string): Promise<AccountView> {
    const client = this.#need();
    this.#error = null;
    await this.#run(async () => {
      try {
        const id = await this.#enroll(client, session, accountId);
        if (id) {
          this.#id = id;
          this.#log('main.account_enroll', { result: 'ok' });
        }
      } finally {
        await client.logout(session).catch(() => {});
      }
    }, 'main.account_enroll');
    return this.view();
  }

  async signOut(): Promise<AccountView> {
    if (this.#working) throw new Error('busy');
    this.#device?.clearToken();
    this.#device?.clearGatewayToken();
    this.#device = null;
    this.#id = null;
    this.#error = null;
    await this.#o.identity.clear();
    this.#log('main.account_signout', { result: 'ok' });
    return this.view();
  }

  device(): DeviceSession | null {
    if (!this.#id || !this.#o.client) return null;
    if (!this.#device) this.#device = new DeviceSession(this.#o.client, this.#o.keys, this.#o.identity, this.#id, this.#now, (id) => (this.#id = id), this.#o.model);
    return this.#device;
  }

  #need(): AccountClient {
    if (!this.#o.client) throw new Error('account_unavailable');
    if (this.#id) throw new Error('account_signed_in');
    if (this.#working) throw new Error('busy');
    return this.#o.client;
  }

  async #run(f: () => Promise<void>, logName: string): Promise<void> {
    this.#working = true;
    try {
      await f();
    } catch (e) {
      this.#error = codeOf(e);
      this.#log(logName, { result: this.#error });
    } finally {
      this.#working = false;
    }
  }

  async #enroll(client: AccountClient, session: string, accountId: string): Promise<RemoteIdentity> {
    const k = await this.#o.keys();
    const now = this.#now();
    const aikPub = b64(k.aik.publicKey);
    const Sd = b64(k.noise.publicKey);
    const Vd = b64(k.vd.publicKey);
    const cur = await client.deviceList(session);
    let deviceId: string;
    let list: DeviceListJson;
    if (cur.aikPub) {
      const mine = cur.aikPub === aikPub && cur.deviceList && verifyDeviceList(cur.deviceList, k.aik.publicKey).ok ? cur.deviceList.entries.find((e) => e.entry.role === 'desktop' && e.entry.Sx === Sd && e.entry.Vx === Vd) : undefined;
      if (!mine || !cur.deviceList) throw Object.assign(new Error('pinned'), { code: 'account.aik_already_pinned' });
      deviceId = mine.entry.device_id;
      list = cur.deviceList;
    } else {
      deviceId = randomUUID();
      list = await initialDeviceList(k.aik, { deviceId, role: 'desktop', noisePub: k.noise.publicKey, signPub: k.vd.publicKey, registeredAt: now });
      const r = await client.pinFirstDesktop(session, { aikPub, deviceList: list, platform: this.#o.platform, name: this.#o.deviceName.slice(0, 40) });
      if (r.deviceId !== deviceId) throw Object.assign(new Error('device'), { code: 'account.bad_response' });
    }
    const cert = await issueCert(k.aik, { device_id: deviceId, role: 'desktop', Sx: k.noise.publicKey, Vx: k.vd.publicKey, not_after: certNotAfter(now) });
    const id: RemoteIdentity = { v: 1, accountId, deviceId, aikPub, Sd, Vd, cert, deviceList: list, enrolledAt: now };
    await this.#o.identity.save(id);
    return id;
  }
}

export class DeviceSession {
  #client: AccountClient;
  #keys: () => Promise<DesktopKeys>;
  #file: RemoteIdentityFile;
  #id: RemoteIdentity;
  #now: () => number;
  #cache: DeviceTokenCache;
  #gwCache: DeviceTokenCache;
  #gwInflight: Promise<string> | null = null;
  #onChange: (id: RemoteIdentity) => void;

  constructor(client: AccountClient, keys: () => Promise<DesktopKeys>, file: RemoteIdentityFile, id: RemoteIdentity, now: () => number, onChange: (id: RemoteIdentity) => void = () => {}, model: () => Promise<string | undefined> = async () => undefined) {
    this.#onChange = onChange;
    this.#client = client;
    this.#keys = keys;
    this.#file = file;
    this.#id = id;
    this.#now = now;
    this.#cache = new DeviceTokenCache(async () => this.#client.deviceToken(await this.#cert(), (await this.#keys()).vd, undefined, await model()), now);
    this.#gwCache = new DeviceTokenCache(async () => {
      const t = await this.#client.deviceToken(await this.#cert(), (await this.#keys()).vd, GATEWAY_SCOPES);
      if (t.scopes.length !== GATEWAY_SCOPES.length || t.scopes.some((s, i) => s !== GATEWAY_SCOPES[i])) throw Object.assign(new Error('scope'), { code: 'account.scope_unavailable' });
      return t;
    }, now);
  }

  get deviceList(): DeviceListJson {
    return this.#id.deviceList;
  }
  get aikPub(): string {
    return this.#id.aikPub;
  }

  get deviceId(): string {
    return this.#id.deviceId;
  }

  readonly auth: DeviceAuth = async (htm, htu) => deviceAuthHeaders(await this.#cache.token(), (await this.#keys()).vd, htm, htu, this.#now());

  clearToken(): void {
    this.#cache.clear();
  }

  async gatewayAuth(htm: 'POST', htu: string): Promise<Record<string, string>> {
    const p = (this.#gwInflight ??= this.#gwCache.token().finally(() => (this.#gwInflight = null)));
    return deviceAuthHeaders(await p, (await this.#keys()).vd, htm, htu, this.#now());
  }

  clearGatewayToken(): void {
    this.#gwCache.clear();
  }

  async acctClaimField(): Promise<string> {
    const sc = await this.#client.acctClaim(this.auth);
    if (!sc || typeof sc !== 'object' || sc.claim?.aik_pub !== this.#id.aikPub) throw Object.assign(new Error('claim'), { code: 'account.bad_response' });
    const field = b64(jcsBytes(sc));
    const shape = verifyAcctClaim(field, { accountKeys: [], aikPub: fromB64(this.#id.aikPub), now: this.#now() });
    if (!shape.ok && shape.reason === 'shape') throw Object.assign(new Error('claim'), { code: 'account.bad_response' });
    return field;
  }

  async deletion(): Promise<{ deleteAfter: number | null }> {
    return this.#retry(() => this.#client.accountDeletion(this.auth));
  }
  async requestDelete(): Promise<{ deleteAfter: number }> {
    return this.#retry(() => this.#client.requestAccountDelete(this.auth));
  }
  async cancelDelete(): Promise<void> {
    return this.#retry(() => this.#client.cancelAccountDelete(this.auth));
  }
  async #retry<T>(f: () => Promise<T>): Promise<T> {
    try {
      return await f();
    } catch (e) {
      if ((e as { code?: unknown }).code !== 'account.unauthorized') throw e;
      this.clearToken();
      return f();
    }
  }

  async setDeviceList(list: DeviceListJson): Promise<void> {
    this.#id = { ...this.#id, deviceList: list };
    await this.#file.save(this.#id);
    this.#onChange(this.#id);
  }

  async #cert(): Promise<SignedCert> {
    const now = this.#now();
    if (this.#id.cert.cert.not_after - CERT_RENEW_MS > now) return this.#id.cert;
    const k = await this.#keys();
    const cert = await issueCert(k.aik, { device_id: this.#id.deviceId, role: 'desktop', Sx: k.noise.publicKey, Vx: k.vd.publicKey, not_after: certNotAfter(now) });
    this.#id = { ...this.#id, cert };
    await this.#file.save(this.#id);
    this.#onChange(this.#id);
    return cert;
  }
}
