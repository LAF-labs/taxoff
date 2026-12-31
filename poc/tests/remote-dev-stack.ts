import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import { requestDeviceToken, softNoiseStatic, softSigner, VD_PURPOSES, x25519Public, type DesktopKeys, type HttpJson } from '@sax/remote';
import { CLOUD_ORIGIN, cloudRequestCheck } from '@sax/net';
import { AccountService, accountRouter, MIGRATIONS_DIR, MockMailSender, MockPaymentGateway } from '../services/account/src/index.ts';
import { MockPassProvider } from '../services/account/src/pass.ts';
import { createServer, ed25519RawPublic, Logger, listen, migrate, openSqlite, TokenIssuer, TokenVerifier } from '../services/shared/src/index.ts';
import type { AccountClient } from '../apps/desktop/src/remote-ports.ts';
import { APP_INSTALL, Clock, edKey, internalAuth } from './services-kit.ts';

export const ORIGIN = 'https://account.test.invalid';

export interface DevStack {
  clock: Clock;
  mail: MockMailSender;
  svc: AccountService;
  server: Server;
  base: string;
  rooms: FakeRooms;
  client: AccountClient & { calls: string[] };
  http: HttpJson;
  close(): void;
}

const err = (status: number, body: unknown) => {
  const e = (body as { error?: unknown } | null)?.error;
  return Object.assign(new Error(`http ${status}`), { code: typeof e === 'string' ? e : `http.${status}` });
};

export class FakeRooms {
  readonly opened = new Map<string, { owner: string; used: boolean }>();
  open(roomId: string, owner: string) {
    this.opened.set(roomId, { owner, used: false });
  }
  async redeem(roomId: string, desktopDeviceId: string): Promise<'ok' | 'used' | 'unavailable'> {
    const r = this.opened.get(roomId);
    if (!r || r.owner !== desktopDeviceId) return 'unavailable';
    if (r.used) return 'used';
    r.used = true;
    return 'ok';
  }
}

export async function startDevStack(): Promise<DevStack> {
  const clock = new Clock();
  const db = openSqlite();
  await migrate(db, 'account', MIGRATIONS_DIR);
  const mail = new MockMailSender();
  const signKey = edKey().priv;
  const rooms = new FakeRooms();
  const svc = new AccountService({
    db,
    mail,
    payments: new MockPaymentGateway(),
    tokens: new TokenIssuer('k1', signKey),
    publicOrigin: ORIGIN,
    billingReturnUrl: 'https://app.test.invalid/billing/done',
    pass: { provider: new MockPassProvider(), ciKey: randomBytes(32) },
    pairing: rooms,
    now: clock.now,
  });
  const router = accountRouter({ svc, verifier: new TokenVerifier({ k1: ed25519RawPublic(signKey) }), publicOrigin: ORIGIN, internal: internalAuth() });
  const server = createServer(router, { logger: new Logger('account', (l) => process.env.SAX_DEVSTACK_LOG && console.error(l), clock.now) });
  const base = await listen(server);
  const http: HttpJson = async (req) => {
    const res = await fetch(req.url.replace(ORIGIN, base), { method: req.method, headers: req.headers, body: req.body });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const calls: string[] = [];
  const call = async (method: string, path: string, headers: Record<string, string>, body?: unknown) => {
    if (typeof cloudRequestCheck(method, CLOUD_ORIGIN + path) !== 'object') throw Object.assign(new Error('net.path_not_allowed'), { code: 'net.path_not_allowed' });
    calls.push(`${method} ${path}`);
    const r = await http({ method, url: ORIGIN + path, headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.status >= 300) throw err(r.status, r.body);
    return r.body as Record<string, unknown>;
  };
  const bearer = (s: string) => ({ authorization: `Bearer ${s}` });
  const client: AccountClient & { calls: string[] } = {
    calls,
    logout: async (s) => void (await call('POST', '/v1/auth/logout', bearer(s))),
    startPass: async (install) => (await call('POST', '/v1/pass/start', {}, { tag: install })) as never,
    redeemPass: async (passId) => (await call('POST', '/v1/pass/redeem', {}, { passId })) as never,
    putPassShare: async (auth, sp, install) => void (await call('PUT', '/v1/unlock-pass/share', await auth('PUT', ORIGIN + '/v1/unlock-pass/share'), { sp, tag: install })),
    deletePassShare: async (auth) => void (await call('DELETE', '/v1/unlock-pass/share', await auth('DELETE', ORIGIN + '/v1/unlock-pass/share'))),
    releasePass: async (auth, x) => (await call('POST', '/v1/unlock-pass/release', await auth('POST', ORIGIN + '/v1/unlock-pass/release'), x)) as never,
    enrollDesktop: async (s, b) => void (await call('POST', '/v1/devices/enroll', bearer(s), { ...b, role: 'desktop' })),
    deviceToken: async (deviceId, dpop, scopes) => {
      calls.push(scopes ? `POST /v1/device-tokens ${scopes.join(',')}` : 'POST /v1/device-tokens');
      const h: HttpJson = scopes ? (req) => http({ ...req, body: JSON.stringify({ ...(JSON.parse(req.body!) as object), scopes: [...scopes] }) }) : http;
      return requestDeviceToken(h, ORIGIN, deviceId, dpop, clock.now());
    },
    enrollPhone: async (auth, b) => void (await call('POST', '/v1/devices/enroll', await auth('POST', ORIGIN + '/v1/devices/enroll'), b)),
    billing: async (auth) => ({
      ...((await call('GET', '/v1/billing/subscription', await auth('GET', ORIGIN + '/v1/billing/subscription'))) as never),
    }),
    billingCheckout: async (auth) => (await call('POST', '/v1/billing/checkout', await auth('POST', ORIGIN + '/v1/billing/checkout'))) as { checkoutUrl: string },
    billingCancel: async (auth) => void (await call('POST', '/v1/billing/cancel', await auth('POST', ORIGIN + '/v1/billing/cancel'))),
    billingRefund: async (auth) => (await call('POST', '/v1/billing/refund', await auth('POST', ORIGIN + '/v1/billing/refund'))) as { amountKrw: number },
    accountDeletion: async (auth) => (await call('GET', '/v1/account/deletion', await auth('GET', ORIGIN + '/v1/account/deletion'))) as { deleteAfter: number | null },
    requestAccountDelete: async (auth) => (await call('POST', '/v1/account/delete-request', await auth('POST', ORIGIN + '/v1/account/delete-request'), {})) as { deleteAfter: number },
    cancelAccountDelete: async (auth) => void (await call('POST', '/v1/account/delete-cancel', await auth('POST', ORIGIN + '/v1/account/delete-cancel'), {})),
    changePhone: async (auth, passId) => void (await call('POST', '/v1/account/phone', await auth('POST', ORIGIN + '/v1/account/phone'), { passId })),
    wantsBusiness: async (auth) => ((await call('GET', '/v1/account/business', await auth('GET', ORIGIN + '/v1/account/business'))) as { collect: boolean }).collect,
    putBusiness: async (auth, regNo) => void (await call('PUT', '/v1/account/business', await auth('PUT', ORIGIN + '/v1/account/business'), { regNo })),
  };
  return { clock, mail, svc, server, base, rooms, client, http, close: () => server.close() };
}

export function softDesktopKeys(seed = randomBytes(32)): DesktopKeys {
  const part = (i: number) => {
    const b = new Uint8Array(seed);
    b[0] = (b[0]! + i) & 0xff;
    return b;
  };
  const kv = part(4);
  return {
    noise: softNoiseStatic(part(1)),
    vd: softSigner(part(2), VD_PURPOSES),
    kvPublic: () => x25519Public(kv),
  };
}

/** 모의 PASS 확인을 끝내고 받은 한 번용 세션 */
export async function passLogin(svc: AccountService, who: string, install = APP_INSTALL): Promise<{ session: string; accountId: string }> {
  const st = await svc.startPass(install);
  await svc.passReturn({ txn: st.url.slice(st.url.lastIndexOf('/') + 1), name: who }, 'n'.repeat(22), st.windowKey);
  return svc.redeemPass(st.passId);
}
