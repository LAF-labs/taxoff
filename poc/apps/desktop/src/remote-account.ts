import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { retryingOnWindows } from '@sax/platform';
import path from 'node:path';
import { b64, DeviceTokenCache, deviceAuthHeaders, fromB64, type DesktopKeys } from '@sax/remote';
import { seatDeviceId } from './pc-seat.ts';
import type { AccountClient, DeviceAuth, ServerDevice } from './remote-ports.ts';

export const GATEWAY_SCOPES: readonly string[] = Object.freeze(['gateway']);

/** 2: 기기 목록을 계정 서비스가 정한다(ADR-080 결정 4). 1(AIK 인증서와 기기 목록)은 읽지 않아 PASS로 다시 등록한다. */
const FILE_VERSION = 2;

export interface RemoteIdentity {
  v: 2;
  accountId: string;
  deviceId: string;
  Sd: string;
  Vd: string;
  enrolledAt: number;
  /** 마지막으로 받은 계정 기기 목록의 활성 PC와 폰 수. 발급 잠금과 화면에 쓴다. */
  desktops: number;
  phones: number;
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

const count = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0 && (n as number) <= 64;

export function checkIdentity(v: unknown): RemoteIdentity | null {
  const i = v as Partial<RemoteIdentity> | null;
  if (!i || typeof i !== 'object' || i.v !== FILE_VERSION) return null;
  if (typeof i.accountId !== 'string' || !ACCOUNT_ID.test(i.accountId) || typeof i.deviceId !== 'string' || !UUID4.test(i.deviceId)) return null;
  if (!key32(i.Sd) || !key32(i.Vd) || !Number.isSafeInteger(i.enrolledAt) || !count(i.desktops) || !count(i.phones)) return null;
  return i as RemoteIdentity;
}

interface PendingEnroll {
  accountId: string;
  deviceId: string;
  Sd: string;
  Vd: string;
}

export class RemoteIdentityFile {
  readonly file: string;
  readonly pendingFile: string;
  constructor(dir: string) {
    this.file = path.join(dir, 'remote-identity.json');
    this.pendingFile = path.join(dir, 'remote-enroll-pending.json');
  }
  async load(): Promise<RemoteIdentity | null> {
    let raw: string;
    try {
      raw = await fs.readFile(this.file, 'utf8');
    } catch {
      return null;
    }
    try {
      return checkIdentity(JSON.parse(raw));
    } catch {
      return null;
    }
  }
  async save(i: RemoteIdentity): Promise<void> {
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(i), { mode: 0o600 });
    await retryingOnWindows(() => fs.rename(tmp, this.file));
  }
  async clear(): Promise<void> {
    await fs.rm(this.file, { force: true });
  }
  async loadPending(): Promise<PendingEnroll | null> {
    try {
      const p = JSON.parse(await fs.readFile(this.pendingFile, 'utf8')) as Partial<PendingEnroll> | null;
      return p && typeof p.accountId === 'string' && typeof p.deviceId === 'string' && UUID4.test(p.deviceId) && typeof p.Sd === 'string' && typeof p.Vd === 'string' ? (p as PendingEnroll) : null;
    } catch {
      return null;
    }
  }
  async savePending(p: PendingEnroll): Promise<void> {
    const tmp = `${this.pendingFile}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(p), { mode: 0o600 });
    await fs.rename(tmp, this.pendingFile);
  }
  async clearPending(): Promise<void> {
    await fs.rm(this.pendingFile, { force: true });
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
  seat?: () => Promise<string | null>;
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
    const id = await this.#o.identity.load();
    if (id) {
      try {
        const k = await this.#o.keys();
        if (b64(k.noise.publicKey) === id.Sd && b64(k.vd.publicKey) === id.Vd) this.#id = id;
        else this.#log('main.account_identity', { result: 'key_mismatch' });
      } catch (e) {
        this.#log('main.account_identity', { result: codeOf(e) });
      }
    }
    return this.view();
  }

  view(): AccountView {
    const pairable = this.#o.pairing === false ? { pairable: false as const } : {};
    if (!this.#o.client) return { step: 'unavailable', error: null, phones: 0, ...pairable };
    if (this.#id && this.#o.passed?.() !== false) return { step: 'signed_in', error: null, phones: this.#id.phones, ...pairable };
    if (this.#working) return { step: 'working', error: null, phones: 0, ...pairable };
    return { step: 'signed_out', error: this.#error, phones: 0, ...pairable };
  }

  get identity(): RemoteIdentity | null {
    return this.#id;
  }

  /**
   * 방금 PASS로 확인한 세션으로 이 PC를 계정 기기 목록에 넣는다(ADR-080 결정 1, 4). 세션은 등록에만 쓰고 버린다.
   * 금고가 묶인 기기 번호(bound)가 있으면 그 번호로 다시 등록한다. 서버가 그 번호·기기 키를 받아 주지 않을 때만 새 번호로 등록한다.
   * keep이면 세션을 PC 열기에 쓰도록 남긴다(결정 5).
   */
  async signIn(session: string, accountId: string, bound: string | null = null, keep = false): Promise<AccountView> {
    const client = this.#need();
    this.#error = null;
    await this.#run(async () => {
      try {
        const id = await this.#enroll(client, session, accountId, bound).catch((e: unknown) => {
          if (!bound || keep || codeOf(e) !== 'request.param_rejected') throw e;
          return this.#enroll(client, session, accountId, null);
        });
        this.#id = id;
        this.#log('main.account_enroll', { result: 'ok' });
      } finally {
        if (!keep) await client.logout(session).catch(() => {});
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

  async #enroll(client: AccountClient, session: string, accountId: string, bound: string | null): Promise<RemoteIdentity> {
    const k = await this.#o.keys();
    const Sd = b64(k.noise.publicKey);
    const Vd = b64(k.vd.publicKey);
    const prev = await this.#o.identity.loadPending();
    const resumed = prev && prev.accountId === accountId && prev.Sd === Sd && prev.Vd === Vd ? prev.deviceId : null;
    const seat = (bound ?? resumed) ? null : await this.#o.seat?.();
    const deviceId = bound ?? resumed ?? (seat ? seatDeviceId(seat, accountId) : randomUUID());
    await this.#o.identity.savePending({ accountId, deviceId, Sd, Vd });
    try {
      await client.enrollDesktop(session, { deviceId, platform: this.#o.platform, name: this.#o.deviceName.slice(0, 40), Sx: Sd, Vx: Vd });
    } catch (e) {
      if (codeOf(e) === 'request.param_rejected') await this.#o.identity.clearPending();
      throw e;
    }
    const id: RemoteIdentity = { v: 2, accountId, deviceId, Sd, Vd, enrolledAt: this.#now(), desktops: 1, phones: 0 };
    await this.#o.identity.save(id);
    await this.#o.identity.clearPending();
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
    this.#cache = new DeviceTokenCache(async () => this.#client.deviceToken(this.#id.deviceId, (await this.#keys()).vd, undefined, await model()), now);
    this.#gwCache = new DeviceTokenCache(async () => {
      const t = await this.#client.deviceToken(this.#id.deviceId, (await this.#keys()).vd, GATEWAY_SCOPES);
      if (t.scopes.length !== GATEWAY_SCOPES.length || t.scopes.some((s, i) => s !== GATEWAY_SCOPES[i])) throw Object.assign(new Error('scope'), { code: 'account.scope_unavailable' });
      return t;
    }, now);
  }

  get accountId(): string {
    return this.#id.accountId;
  }
  get desktops(): number {
    return this.#id.desktops;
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

  async deletion(): Promise<{ deleteAfter: number | null }> {
    return this.#retry(() => this.#client.accountDeletion(this.auth));
  }
  async requestDelete(): Promise<{ deleteAfter: number }> {
    return this.#retry(() => this.#client.requestAccountDelete(this.auth));
  }
  async cancelDelete(): Promise<void> {
    return this.#retry(() => this.#client.cancelAccountDelete(this.auth));
  }
  async changePhone(passId: string): Promise<void> {
    return this.#retry(() => this.#client.changePhone(this.auth, passId));
  }
  async tellBusiness(regNo: string): Promise<void> {
    if (await this.#retry(() => this.#client.wantsBusiness(this.auth))) await this.#client.putBusiness(this.auth, regNo);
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

  /** 계정 기기 목록에서 활성 PC와 폰 수를 적는다. */
  async setCounts(rows: readonly ServerDevice[]): Promise<void> {
    const n = (role: ServerDevice['role']) => rows.filter((d) => d.role === role && d.state === 'active').length;
    const desktops = n('desktop');
    const phones = n('mobile');
    if (desktops === this.#id.desktops && phones === this.#id.phones) return;
    this.#id = { ...this.#id, desktops, phones };
    await this.#file.save(this.#id);
    this.#onChange(this.#id);
  }
}
