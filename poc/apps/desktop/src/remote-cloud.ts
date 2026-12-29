import { CLOUD_ORIGIN, CLOUD_WS_HOST, EgressError, type CloudMethod, type Egress } from '@sax/net';
import type { AccountClient, AccountLogin, CloudPorts, DeviceAuth, RelayHttpClient, ServerDevice } from './remote-ports.ts';
import {
  b64url,
  relayOrigin,
  relayQueue,
  requestDeviceToken,
  type HttpJson,
  type WebSocketLike,
} from '@sax/remote';

export type { AccountClient, CloudPorts, DeviceAuth, RelayHttpClient } from './remote-ports.ts';

interface CloudPortsOptions {
  egress: Egress;
  env: 'prod' | 'dev';
  dev?: { accountOrigin: string; relayHost: string };
}

class CloudPortError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = 'CloudPortError';
    this.code = code;
  }
}

/** 계정 서버가 DPoP 시각을 받아 주는 폭(services/shared token.ts DPOP_SKEW_SEC). */
const DPOP_SKEW_MS = 60_000;

const CODE = /^[a-z_]+\.[a-z_]+$/;
const serverCode = (body: unknown): string => {
  const e = (body as { error?: unknown } | null)?.error;
  return typeof e === 'string' && CODE.test(e) ? e : 'server.unknown';
};
const shape = (): never => {
  throw new CloudPortError('response.shape');
};
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const B64_KEY32 = /^[A-Za-z0-9+/]{43}=$/;
const str = (v: unknown, max = 4096): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const int = (v: unknown): v is number => Number.isSafeInteger(v);
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const REFRESH_TOKEN = /^sxa1\.[A-Za-z0-9_-]{43}$/;
const refreshOk = (v: unknown): v is string => typeof v === 'string' && REFRESH_TOKEN.test(v);

function login(b: unknown): AccountLogin {
  if (!isObj(b) || !str(b.session, 512) || !int(b.expiresInSec)) shape();
  const r = b as { session: string; expiresInSec: number; refreshToken?: unknown; refreshExpiresInSec?: unknown };
  if (r.refreshToken === undefined) return { session: r.session, expiresInSec: r.expiresInSec };
  if (!refreshOk(r.refreshToken) || !int(r.refreshExpiresInSec)) shape();
  return { session: r.session, expiresInSec: r.expiresInSec, refreshToken: r.refreshToken as string, refreshExpiresInSec: r.refreshExpiresInSec as number };
}

const PASS_PAGE = /^\/v1\/pass\/page\/[A-Za-z0-9_-]{43}$/;
const PASS_WINDOW_KEY = /^[0-9a-f]{64}$/;
const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISSUE_LOCK_ID = /^[A-Za-z0-9_-]{22,64}$/;
const DEV_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1):[0-9]{1,5}$/;
const DEV_HOST = /^(localhost|127\.0\.0\.1):[0-9]{1,5}$/;

export function cloudPorts(o: CloudPortsOptions): CloudPorts {
  const dev = o.env === 'dev';
  if (dev && (!o.dev || !DEV_ORIGIN.test(o.dev.accountOrigin) || !DEV_HOST.test(o.dev.relayHost))) throw new CloudPortError('config.cloud_dev');
  if (!dev && o.dev) throw new CloudPortError('config.cloud_dev');
  const accountOrigin = dev ? o.dev!.accountOrigin : CLOUD_ORIGIN;
  const relayHttpOrigin = dev ? relayOrigin(o.dev!.relayHost, true) : CLOUD_ORIGIN;
  const relayHost = dev ? o.dev!.relayHost : CLOUD_WS_HOST;

  async function call(method: CloudMethod, url: string, ok: readonly number[], x: { headers?: Record<string, string>; body?: unknown } = {}): Promise<unknown> {
    let r;
    try {
      r = await o.egress.cloud({ method, url, headers: x.headers, body: x.body === undefined ? undefined : JSON.stringify(x.body) });
    } catch (e) {
      throw new CloudPortError(e instanceof EgressError ? `net.${e.code}` : 'net.network');
    }
    if (!ok.includes(r.status)) throw new CloudPortError(serverCode(r.json));
    return r.json;
  }
  const bearer = (session: string) => {
    if (!str(session, 512)) throw new CloudPortError('account.unauthorized');
    return { authorization: `Bearer ${session}` };
  };
  const authed = async (auth: DeviceAuth, method: CloudMethod, url: string): Promise<Record<string, string>> => ({ ...(await auth(method, url)) });
  const sealedShare = async (auth: DeviceAuth, url: string, body: Record<string, string>): Promise<{ enc: string; ct: string }> => {
    const b = await call('POST', url, [200], { headers: await authed(auth, 'POST', url), body });
    if (!isObj(b) || !str(b.enc, 44) || !B64_KEY32.test(b.enc) || !str(b.ct, 64) || !/^[A-Za-z0-9+/]{64}$/.test(b.ct)) shape();
    const r = b as { enc: string; ct: string };
    return { enc: r.enc, ct: r.ct };
  };
  const bytes = (b: Uint8Array, n: number) => {
    if (!(b instanceof Uint8Array) || b.length !== n) throw new CloudPortError('request.param_rejected');
    return b64url(b);
  };

  const cloudJson = async (req: Parameters<HttpJson>[0]): Promise<{ status: number; body: unknown; serverTime?: number }> => {
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => k.toLowerCase() !== 'content-type'));
    try {
      const r = await o.egress.cloud({ method: req.method as CloudMethod, url: req.url, headers, body: req.body });
      return { status: r.status, body: r.json, serverTime: r.serverTime };
    } catch (e) {
      throw new CloudPortError(e instanceof EgressError ? `net.${e.code}` : 'net.network');
    }
  };

  const httpJson: HttpJson = async (req) => {
    const { status, body } = await cloudJson(req);
    return { status, body };
  };

  const serverDevices = (b: unknown): ServerDevice[] => {
    if (!isObj(b) || !Array.isArray(b.devices) || b.devices.length > 64) shape();
    return ((b as { devices: unknown[] }).devices).map((d): ServerDevice => {
      if (!isObj(d) || !str(d.deviceId, 36) || !str(d.name, 40) || !str(d.Sx, 64) || !str(d.Vx, 64) || !int(d.registeredAt)) shape();
      const x = d as Record<string, unknown>;
      if (x.role !== 'desktop' && x.role !== 'mobile') shape();
      if (!['windows', 'macos', 'ios', 'android'].includes(x.platform as string) || !['pending', 'active', 'suspended', 'revoked'].includes(x.state as string)) shape();
      if (!(x.deleteAfter === null || x.deleteAfter === undefined || int(x.deleteAfter))) shape();
      if (!(x.lastSeenAt === null || x.lastSeenAt === undefined || int(x.lastSeenAt))) shape();
      return { deviceId: x.deviceId as string, role: x.role as ServerDevice['role'], platform: x.platform as ServerDevice['platform'], name: x.name as string, state: x.state as ServerDevice['state'], registeredAt: x.registeredAt as number, Sx: x.Sx as string, Vx: x.Vx as string, deleteAfter: (x.deleteAfter as number | null | undefined) ?? null, lastSeenAt: (x.lastSeenAt as number | null | undefined) ?? null };
    });
  };
  const account: AccountClient = {
    async logout(session) {
      await call('POST', `${accountOrigin}/v1/auth/logout`, [200, 204], { headers: bearer(session), body: {} });
    },
    async enrollDesktop(session, x) {
      const b = await call('POST', `${accountOrigin}/v1/devices/enroll`, [200, 201], { headers: bearer(session), body: { deviceId: x.deviceId, role: 'desktop', platform: x.platform, name: x.name, Sx: x.Sx, Vx: x.Vx } });
      if (!isObj(b) || b.state !== 'active') shape();
    },
    async deviceToken(deviceId, dpop, scopes, model) {
      let clockOk = false;
      const post: HttpJson = async (req) => {
        const r = await cloudJson(req);
        clockOk = r.serverTime !== undefined && Math.abs(r.serverTime - Date.now()) < DPOP_SKEW_MS;
        return r;
      };
      try {
        const extra = { ...(scopes ? { scopes: [...scopes] } : {}), ...(model ? { model: model.slice(0, 40) } : {}) };
        const http: HttpJson = Object.keys(extra).length ? (req) => post({ ...req, body: JSON.stringify({ ...(JSON.parse(req.body!) as object), ...extra }) }) : post;
        return await requestDeviceToken(http, accountOrigin, deviceId, dpop);
      } catch (e) {
        const code = (e as { code?: unknown }).code;
        if (code === 'account.dpop_invalid' && clockOk) throw new CloudPortError('account.device_key_replaced');
        throw new CloudPortError(typeof code === 'string' && (CODE.test(code) || code === 'response.shape') ? code : 'server.unknown');
      }
    },
    async billing(auth) {
      const su = `${accountOrigin}/v1/billing/subscription`;
      const sr = await call('GET', su, [200], { headers: await authed(auth, 'GET', su) });
      const s = (isObj(sr) ? sr : {}) as Record<string, unknown>;
      const e = (isObj(s.entitlement) ? s.entitlement : {}) as Record<string, unknown>;
      if (!['trial', 'paid', 'none'].includes(e.state as string) || !(e.until === null || int(e.until))) shape();
      if (!(s.subscription === null || isObj(s.subscription))) shape();
      const sub = s.subscription as Record<string, unknown> | null;
      if (sub && (!['pending', 'active', 'past_due', 'canceled'].includes(sub.status as string) || !(sub.renewAt === null || int(sub.renewAt)) || !int(sub.amountKrw))) shape();
      const rf = sub && isObj(sub.refund) ? (sub.refund as Record<string, unknown>) : null;
      if (rf && (!int(rf.refundableUntil) || !int(rf.amountKrw))) shape();
      return {
        entitlement: { state: e.state as 'trial' | 'paid' | 'none', until: e.until as number | null, ...(typeof e.ask === 'boolean' ? { ask: e.ask } : {}) },
        subscription: sub ? { status: sub.status as 'pending' | 'active' | 'past_due' | 'canceled', renewAt: sub.renewAt as number | null, amountKrw: sub.amountKrw as number, refund: rf ? { refundableUntil: rf.refundableUntil as number, amountKrw: rf.amountKrw as number, state: rf.state === 'refunding' || rf.state === 'refused' ? rf.state : null } : null } : null,
      };
    },
    async billingCheckout(auth) {
      const url = `${accountOrigin}/v1/billing/checkout`;
      const b = (await call('POST', url, [200], { headers: await authed(auth, 'POST', url), body: {} })) as Record<string, unknown> | null;
      if (!isObj(b) || !str(b.checkoutUrl, 512) || !(b.checkoutUrl as string).startsWith(`${accountOrigin}/v1/billing/card?ref=`)) shape();
      return { checkoutUrl: (b as Record<string, unknown>).checkoutUrl as string };
    },
    async billingCancel(auth) {
      const url = `${accountOrigin}/v1/billing/cancel`;
      await call('POST', url, [204], { headers: await authed(auth, 'POST', url), body: {} });
    },
    async billingRefund(auth) {
      const url = `${accountOrigin}/v1/billing/refund`;
      const b = (await call('POST', url, [200, 202], { headers: await authed(auth, 'POST', url), body: {} })) as Record<string, unknown> | null;
      if (!isObj(b) || !int(b.amountKrw)) shape();
      return { amountKrw: (b as Record<string, unknown>).amountKrw as number };
    },
    async enrollPhone(auth, x) {
      const url = `${accountOrigin}/v1/devices/enroll`;
      await call('POST', url, [200, 201], { headers: await authed(auth, 'POST', url), body: { deviceId: x.deviceId, role: x.role, platform: x.platform, name: x.name, Sx: x.Sx, Vx: x.Vx, roomId: x.roomId } });
    },
    async devices(auth) {
      const url = `${accountOrigin}/v1/devices`;
      return serverDevices(await call('GET', url, [200], { headers: await authed(auth, 'GET', url) }));
    },
    async startPass(install) {
      const b = await call('POST', `${accountOrigin}/v1/pass/start`, [200], { body: { tag: install } });
      if (!isObj(b) || !str(b.passId, 64) || !str(b.url, 256) || !int(b.expiresInSec) || !str(b.windowKey, 64)) shape();
      const r = b as { passId: string; url: string; expiresInSec: number; windowKey: string };
      if (!r.url.startsWith(accountOrigin) || !PASS_PAGE.test(r.url.slice(accountOrigin.length)) || !PASS_WINDOW_KEY.test(r.windowKey)) shape();
      return { passId: r.passId, url: r.url, expiresInSec: r.expiresInSec, windowKey: r.windowKey };
    },
    async redeemPass(passId) {
      const b = await call('POST', `${accountOrigin}/v1/pass/redeem`, [200], { body: { passId } });
      const r = login(b);
      const x = b as { accountId?: unknown; created?: unknown };
      if (typeof x.accountId !== 'string' || !ACCOUNT_ID.test(x.accountId) || typeof x.created !== 'boolean') shape();
      return { session: r.session, accountId: x.accountId as string, created: x.created as boolean };
    },
    async putPassShare(auth, sp, install) {
      const url = `${accountOrigin}/v1/unlock-pass/share`;
      await call('PUT', url, [204], { headers: await authed(auth, 'PUT', url), body: { sp, tag: install } });
    },
    async deletePassShare(auth) {
      const url = `${accountOrigin}/v1/unlock-pass/share`;
      await call('DELETE', url, [204], { headers: await authed(auth, 'DELETE', url) });
    },
    async releasePass(auth, x) {
      return sealedShare(auth, `${accountOrigin}/v1/unlock-pass/release`, { session: x.session, Tx: x.Tx });
    },
    async issueLock(auth) {
      const url = `${accountOrigin}/v1/issue-lock`;
      const b = await call('GET', url, [200], { headers: await authed(auth, 'GET', url) });
      if (!isObj(b) || typeof b.held !== 'boolean' || typeof b.mine !== 'boolean' || !(b.deviceId === null || typeof b.deviceId === 'string') || !(b.expiresAt === null || int(b.expiresAt))) shape();
      const r = b as { held: boolean; deviceId: string | null; expiresAt: number | null; mine: boolean };
      return { held: r.held, deviceId: r.deviceId, expiresAt: r.expiresAt, mine: r.mine };
    },
    async acquireIssueLock(auth) {
      const url = `${accountOrigin}/v1/issue-lock/acquire`;
      const b = await call('POST', url, [200], { headers: await authed(auth, 'POST', url), body: {} });
      if (!isObj(b) || typeof b.lockId !== 'string' || !ISSUE_LOCK_ID.test(b.lockId) || !int(b.expiresAt)) shape();
      const r = b as { lockId: string; expiresAt: number };
      return { lockId: r.lockId, expiresAt: r.expiresAt };
    },
    async renewIssueLock(auth, lockId) {
      const url = `${accountOrigin}/v1/issue-lock/renew`;
      const b = await call('POST', url, [200], { headers: await authed(auth, 'POST', url), body: { lockId } });
      if (!isObj(b) || !int(b.expiresAt)) shape();
      return { expiresAt: (b as { expiresAt: number }).expiresAt };
    },
    async releaseIssueLock(auth, lockId) {
      const url = `${accountOrigin}/v1/issue-lock/release`;
      await call('POST', url, [204], { headers: await authed(auth, 'POST', url), body: { lockId } });
    },
    async wakePhone(auth, deviceId, kind) {
      if (!UUID4.test(deviceId) || (kind !== 'approve' && kind !== 'update')) throw new CloudPortError('request.param_rejected');
      const url = `${accountOrigin}/v1/wake`;
      const b = await call('POST', url, [202], { headers: await authed(auth, 'POST', url), body: { deviceId, kind } });
      if (!isObj(b) || typeof b.sent !== 'boolean') shape();
      return { sent: (b as { sent: boolean }).sent };
    },
    async sendInvoiceMail(auth, m) {
      if (!(m.pdf instanceof Uint8Array) || !m.pdf.length) throw new CloudPortError('request.param_rejected');
      const url = `${accountOrigin}/v1/invoice-mail`;
      const body = { to: m.to, ...(m.supplierEmail ? { supplierEmail: m.supplierEmail } : {}), supplierName: m.supplierName, buyerName: m.buyerName, approvalNo: m.approvalNo, issueDate: m.issueDate, total: m.total, pdf: Buffer.from(m.pdf).toString('base64') };
      const b = await call('POST', url, [202], { headers: await authed(auth, 'POST', url), body });
      if (!isObj(b) || b.sent !== true) shape();
    },
    async sendFeedback(auth, m) {
      const url = `${accountOrigin}/v1/feedback`;
      const body = { appVersion: m.appVersion, note: m.note, ...(m.shot ? { shot: Buffer.from(m.shot).toString('base64') } : {}), ...(m.logs ? { logs: m.logs } : {}) };
      const b = await call('POST', url, [202], { headers: await authed(auth, 'POST', url), body });
      if (!isObj(b) || b.sent !== true) shape();
    },
    async stopDevice(auth, deviceId) {
      if (!UUID4.test(deviceId)) throw new CloudPortError('request.param_rejected');
      const url = `${accountOrigin}/v1/devices/${deviceId}/stop`;
      const b = await call('POST', url, [202], { headers: await authed(auth, 'POST', url), body: {} });
      if (!isObj(b) || !int(b.deleteAfter)) shape();
      return { deleteAfter: (b as { deleteAfter: number }).deleteAfter };
    },
    async leaveDevice(auth) {
      const url = `${accountOrigin}/v1/devices/self/leave`;
      await call('POST', url, [204], { headers: await authed(auth, 'POST', url), body: {} });
    },
    async accountDeletion(auth) {
      const url = `${accountOrigin}/v1/account/deletion`;
      const b = await call('GET', url, [200], { headers: await authed(auth, 'GET', url) });
      if (!isObj(b) || !(b.deleteAfter === null || int(b.deleteAfter))) shape();
      return { deleteAfter: (b as { deleteAfter: number | null }).deleteAfter };
    },
    async requestAccountDelete(auth) {
      const url = `${accountOrigin}/v1/account/delete-request`;
      const b = await call('POST', url, [202], { headers: await authed(auth, 'POST', url), body: {} });
      if (!isObj(b) || !int(b.deleteAfter)) shape();
      return { deleteAfter: (b as { deleteAfter: number }).deleteAfter };
    },
    async cancelAccountDelete(auth) {
      const url = `${accountOrigin}/v1/account/delete-cancel`;
      await call('POST', url, [204], { headers: await authed(auth, 'POST', url), body: {} });
    },
    async changePhone(auth, passId) {
      const url = `${accountOrigin}/v1/account/phone`;
      await call('POST', url, [204], { headers: await authed(auth, 'POST', url), body: { passId } });
    },
    async wantsBusiness(auth) {
      const url = `${accountOrigin}/v1/account/business`;
      const b = await call('GET', url, [200], { headers: await authed(auth, 'GET', url) });
      if (!isObj(b) || typeof b.collect !== 'boolean') shape();
      return (b as { collect: boolean }).collect;
    },
    async putBusiness(auth, regNo) {
      const url = `${accountOrigin}/v1/account/business`;
      await call('PUT', url, [204], { headers: await authed(auth, 'PUT', url), body: { regNo } });
    },
  };

  const relay: RelayHttpClient = {
    async createRoom(auth, roomId) {
      const url = `${relayHttpOrigin}/v1/rooms`;
      const id = bytes(roomId, 16);
      const b = await call('POST', url, [201], { headers: await authed(auth, 'POST', url), body: { roomId: id } });
      if (!isObj(b) || !int(b.expiresAt)) shape();
      return { expiresAt: (b as { expiresAt: number }).expiresAt };
    },
    async registerMailbox(auth, mbxId, tokRead, tokWrite, peer) {
      const url = `${relayHttpOrigin}/v1/mailboxes`;
      const body = { mbxId: bytes(mbxId, 32), tokRead: bytes(tokRead, 32), tokWrite: bytes(tokWrite, 32), ...(peer ? { peer } : {}) };
      await call('POST', url, [201], { headers: await authed(auth, 'POST', url), body });
    },
    async deleteMailbox(auth, mbxId, tokWrite, peer) {
      const url = `${relayHttpOrigin}/v1/mailboxes/${bytes(mbxId, 32)}`;
      await call('DELETE', url, [204], { headers: { ...(await authed(auth, 'DELETE', url)), 'x-mbx-write': bytes(tokWrite, 32), ...(peer ? { 'x-mbx-peer': peer } : {}) } });
    },
  };

  return {
    account,
    relay,
    relayHost,
    accountOrigin,
    insecureLocal: dev,
    mailboxQueue(mbxId, tok, auth) {
      return relayQueue({ http: httpJson, origin: relayHttpOrigin, mbxId, tok, deviceAuth: (htm, htu) => auth(htm, htu) });
    },
    openSocket(url, headers) {
      try {
        return o.egress.openCloudSocket(url, headers) as unknown as WebSocketLike;
      } catch (e) {
        throw new CloudPortError(e instanceof EgressError ? `net.${e.code}` : 'net.network');
      }
    },
  };
}
