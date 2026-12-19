import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import { Logger, TokenIssuer, TokenVerifier, createServer, ed25519RawPublic, listen, migrate, openSqlite, type DeviceDirectory, type Sql } from '../services/shared/src/index.ts';
import { AccountService, MIGRATIONS_DIR, MockMailSender, MockPaymentGateway, accountRouter, type DeviceStopHook, type PairingRooms } from '../services/account/src/index.ts';
import { MockPassProvider } from '../services/account/src/pass.ts';
import { APP_INSTALL, Clock, client, device, dpop, edKey, internalAuth, type Device } from './services-kit.ts';

export const ACCOUNT_ORIGIN = 'https://account.test.invalid';

export interface Stack {
  clock: Clock;
  db: Sql;
  mail: MockMailSender;
  svc: AccountService;
  server: Server;
  req: ReturnType<typeof client>;
  verifier: TokenVerifier;
  directory: DeviceDirectory;
  stopped: string[];
  hooks: DeviceStopHook[];
  pairing: { impl: PairingRooms | null };
  close(): void;
}

export async function accountStack(clock = new Clock()): Promise<Stack> {
  const db = openSqlite();
  await migrate(db, 'account', MIGRATIONS_DIR);
  const mail = new MockMailSender();
  const signKey = edKey().priv;
  const stopped: string[] = [];
  const hooks: DeviceStopHook[] = [{ stopped: async (id) => void stopped.push(id) }];
  const pairing: Stack['pairing'] = { impl: null };
  const svc = new AccountService({
    db,
    mail,
    payments: new MockPaymentGateway(),
    tokens: new TokenIssuer('k1', signKey),
    publicOrigin: ACCOUNT_ORIGIN,
    billingReturnUrl: 'https://app.test.invalid/done',
    stopHooks: hooks,
    pass: { provider: new MockPassProvider(), ciKey: randomBytes(32) },
    pairing: { redeem: (roomId, dev) => (pairing.impl ? pairing.impl.redeem(roomId, dev) : Promise.resolve('unavailable' as const)) },
    now: clock.now,
  });
  const verifier = new TokenVerifier({ k1: ed25519RawPublic(signKey) });
  const server = createServer(accountRouter({ svc, verifier, publicOrigin: ACCOUNT_ORIGIN, internal: internalAuth() }), { logger: new Logger('account', () => undefined, clock.now) });
  const req = client(await listen(server));
  return { clock, db, mail, svc, server, req, verifier, directory: { get: (id) => svc.deviceRecord(id) }, stopped, hooks, pairing, close: () => server.close() };
}

export interface Signed {
  d: Device;
  accountId: string;
  session: string;
  token(): Promise<string>;
  headers(method: string, origin: string, path: string, token: string): Record<string, string>;
}

/** 모의 PASS로 로그인한다. 같은 이름(who)이면 같은 계정이다(ADR-080 결정 1). */
export async function passLogin(s: { svc: AccountService }, who: string, install: string | null = APP_INSTALL): Promise<{ session: string; accountId: string }> {
  const r = await s.svc.redeemPass(await passChecked(s.svc, who, install));
  // 알림 메일을 보려고 이메일 모양이면 옛 판 계정처럼 이메일을 붙인다(PASS 계정에는 이메일이 없다)
  if (who.includes('@')) await s.svc.db.run('UPDATE accounts SET email = $1 WHERE id = $2', [who.toLowerCase(), r.accountId]);
  return { session: r.session, accountId: r.accountId };
}

/** 모의 PASS 확인을 끝낸 passId(아직 쓰지 않음) */
export async function passChecked(svc: AccountService, who: string, install: string | null = APP_INSTALL): Promise<string> {
  const name = who.replace(/[^A-Za-z0-9]/g, '').slice(0, 20);
  const st = await svc.startPass(install ?? undefined);
  const txn = st.url.slice(st.url.lastIndexOf('/') + 1);
  const done = await svc.passReturn({ txn, name }, 'n'.repeat(22), st.windowKey);
  assert.equal(done.status, 200);
  return st.passId;
}

export async function login(s: Stack, who: string): Promise<string> {
  return (await passLogin(s, who)).session;
}

/** PASS 세션으로 PC를 기기 목록에 넣는다(서버가 정하는 기기 목록) */
export async function signedDesktop(s: Stack, who: string): Promise<Signed> {
  const { session, accountId } = await passLogin(s, who);
  const d = device('desktop', s.clock.now());
  const r = await s.req('POST', '/v1/devices/enroll', { headers: { authorization: `Bearer ${session}` }, body: { deviceId: d.id, role: 'desktop', platform: 'windows', name: 'PC', Sx: d.S.b64, Vx: d.V.b64 } });
  assert.equal(r.status, 201, r.text);
  return {
    d,
    accountId,
    session,
    token: () => deviceToken(s, d),
    headers: (method, origin, path, token) => ({ authorization: `DPoP ${token}`, dpop: dpop(method, origin + path, token, d.V, s.clock.now()) }),
  };
}

export async function deviceToken(s: Stack, d: Device, scopes?: string[]): Promise<string> {
  const t = await s.req('POST', '/v1/device-tokens', { headers: { dpop: dpop('POST', ACCOUNT_ORIGIN + '/v1/device-tokens', d.id, d.V, s.clock.now()) }, body: { deviceId: d.id, ...(scopes ? { scopes } : {}) } });
  assert.equal(t.status, 200, t.text);
  return t.json.token as string;
}

/** PC가 QR로 맺은 폰을 넣는다(릴레이 방 한 번 쓰기, 바로 활성) */
export async function signedPhone(s: Stack, pc: Signed): Promise<{ d: Device; token(): Promise<string>; headers: Signed['headers'] }> {
  const phone = device('mobile', s.clock.now());
  const prev = s.pairing.impl;
  s.pairing.impl = { redeem: async () => 'ok' };
  try {
    const t = await pc.token();
    const en = await s.req('POST', '/v1/devices/enroll', {
      headers: pc.headers('POST', ACCOUNT_ORIGIN, '/v1/devices/enroll', t),
      body: { deviceId: phone.id, role: 'mobile', platform: 'ios', name: '폰', Sx: phone.S.b64, Vx: phone.V.b64, roomId: 'r'.repeat(22) },
    });
    assert.equal(en.status, 201, en.text);
  } finally {
    s.pairing.impl = prev;
  }
  return {
    d: phone,
    token: () => deviceToken(s, phone),
    headers: (method, origin, path, token) => ({ authorization: `DPoP ${token}`, dpop: dpop(method, origin + path, token, phone.V, s.clock.now()) }),
  };
}
