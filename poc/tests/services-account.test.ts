import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import {
  FORBIDDEN_COLUMN,
  Logger,
  PROPOSED_D16,
  TokenIssuer,
  TokenVerifier,
  createServer,
  ed25519RawPublic,
  jcs,
  listen,
  looksSensitive,
  migrate,
  openSqlite,
  schemaColumns,
  signInternalCall,
  type Sql,
} from '../services/shared/src/index.ts';
import { ACCOUNT_VISIBILITY, AccountService, MIGRATIONS_DIR, MockMailSender, MockPaymentGateway, accountRouter } from '../services/account/src/index.ts';
import { DEVICE, ISSUE_LOCK } from '../services/account/src/constants.ts';
import { MockPassProvider } from '../services/account/src/pass.ts';
import { passLogin } from './services-stack.ts';
import { Clock, D, H, SoftPasskey, client, device, dpop, edKey, internalAuth, internalHeaders, type Device } from './services-kit.ts';

const ORIGIN = 'https://account.test.invalid';
const RP = { rpId: 'account.test.invalid', origins: [ORIGIN] };

interface Env {
  clock: Clock;
  db: Sql;
  mail: MockMailSender;
  pg: MockPaymentGateway;
  svc: AccountService;
  server: Server;
  req: ReturnType<typeof client>;
  logs: string[];
  stopped: string[];
  events: string[];
  verifyKey: Uint8Array;
}

async function start(): Promise<Env> {
  const clock = new Clock();
  const db = openSqlite();
  await migrate(db, 'account', MIGRATIONS_DIR);
  const mail = new MockMailSender();
  const pg = new MockPaymentGateway();
  const signKey = edKey().priv;
  const stopped: string[] = [];
  const events: string[] = [];
  const svc = new AccountService({
    db,
    mail,
    payments: pg,
    tokens: new TokenIssuer('k1', signKey),
    pass: { provider: new MockPassProvider(), ciKey: randomBytes(32) },
    pairing: { redeem: async () => 'ok' },
    rp: RP,
    publicOrigin: ORIGIN,
    billingReturnUrl: 'https://app.test.invalid/billing/done',
    stopHooks: [{ stopped: async (id) => void stopped.push(id) }],
    onEvent: (n) => void events.push(n),
    now: clock.now,
  });
  const logs: string[] = [];
  const router = accountRouter({ svc, verifier: new TokenVerifier({ k1: ed25519RawPublic(signKey) }), publicOrigin: ORIGIN, internal: internalAuth() });
  const server = createServer(router, { logger: new Logger('account', (l) => logs.push(l), clock.now) });
  const base = await listen(server);
  return { clock, db, mail, pg, svc, server, req: client(base), logs, stopped, events, verifyKey: ed25519RawPublic(signKey) };
}

const bearer = (s: string) => ({ authorization: `Bearer ${s}` });

/** 모의 PASS로 로그인한다. 알림 메일을 보려고 옛 판 계정처럼 이메일을 붙인다 */
async function login(e: Env, email: string): Promise<string> {
  const { session, accountId } = await passLogin(e, email);
  await e.db.run('UPDATE accounts SET email = $1 WHERE id = $2', [email.toLowerCase(), accountId]);
  return session;
}

const tokenReq = (e: Env, d: Device, body: Record<string, unknown> = {}, key = d.V) =>
  e.req('POST', '/v1/device-tokens', { headers: { dpop: dpop('POST', ORIGIN + '/v1/device-tokens', d.id, key, e.clock.now()) }, body: { deviceId: d.id, ...body } });

function caller(e: Env, d: Device) {
  return async (m: string, p: string, body?: unknown) => {
    const t = await tokenReq(e, d);
    assert.equal(t.status, 200, t.text);
    const tok = t.json.token as string;
    return e.req(m, p, { headers: { authorization: `DPoP ${tok}`, dpop: dpop(m, ORIGIN + p.split('?')[0], tok, d.V, e.clock.now()) }, body });
  };
}

async function desktop(e: Env, session: string): Promise<{ d: Device; token: () => Promise<string>; call: (m: string, p: string, body?: unknown) => ReturnType<Env['req']> }> {
  const d = device('desktop', e.clock.now());
  const r = await e.req('POST', '/v1/devices/enroll', { headers: bearer(session), body: { deviceId: d.id, role: 'desktop', platform: 'windows', name: '사무실 PC', Sx: d.S.b64, Vx: d.V.b64 } });
  assert.equal(r.status, 201, r.text);
  const token = async () => {
    const t = await tokenReq(e, d);
    assert.equal(t.status, 200, t.text);
    return t.json.token as string;
  };
  return { d, token, call: caller(e, d) };
}

async function fleet(e: Env, email: string, phones = 2): Promise<{ s: string; pc: Awaited<ReturnType<typeof desktop>>; d2: Device; ps: Device[]; state: (id: string) => Promise<Record<string, unknown>> }> {
  const s = await login(e, email);
  const pc = await desktop(e, s);
  e.clock.advance(60_000);
  const d2 = device('desktop', e.clock.now());
  const ps = Array.from({ length: phones }, () => device('mobile', e.clock.now()));
  assert.equal((await e.req('POST', '/v1/devices/enroll', { headers: bearer(s), body: { deviceId: d2.id, role: 'desktop', platform: 'macos', name: '집 PC', Sx: d2.S.b64, Vx: d2.V.b64 } })).status, 201);
  for (const p of ps) assert.equal((await pc.call('POST', '/v1/devices/enroll', { deviceId: p.id, role: 'mobile', platform: 'ios', name: '폰', Sx: p.S.b64, Vx: p.V.b64, roomId: 'r'.repeat(22) })).status, 201);
  const state = async (id: string) => ((await pc.call('GET', '/v1/devices')).json.devices as Array<Record<string, unknown>>).find((x) => x.deviceId === id)!;
  return { s, pc, d2, ps, state };
}

describe('M4-5 계정: 세션', () => {
  let e: Env;
  beforeEach(async () => (e = await start()));
  afterEach(() => e.server.close());

  it('세션 없는·위조 세션·기기 토큰은 계정 세션 API에서 거부', async () => {
    assert.equal((await e.req('GET', '/v1/me')).json.error, 'account.unauthorized');
    assert.equal((await e.req('GET', '/v1/me', { headers: bearer('sxs1.' + 'A'.repeat(43)) })).json.error, 'account.unauthorized');
    assert.equal((await e.req('GET', '/v1/me', { headers: { authorization: 'DPoP sxd1.x.y' } })).json.error, 'account.unauthorized');
    const s = await login(e, 'e@example.com');
    e.clock.advance(H - 1);
    assert.equal((await e.req('GET', '/v1/me', { headers: bearer(s) })).status, 200);
    e.clock.advance(1);
    assert.equal((await e.req('GET', '/v1/me', { headers: bearer(s) })).json.error, 'account.unauthorized', '세션 1시간(ADR-038 (f))');
  });
});

describe('M4-5 계정: 데스크톱 루프백 + PKCE(RFC 8252, 디바이스 플로우 없음)', () => {
  let e: Env;
  before(async () => (e = await start()));
  after(() => e.server.close());

  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(16).toString('base64url');

  it('루프백 IP 주소만 받는다(localhost·https·외부 호스트 거부)', async () => {
    const s = await login(e, 'pkce@example.com');
    for (const uri of ['http://localhost:51234/cb', 'https://127.0.0.1:51234/cb', 'http://evil.example/cb', 'http://127.0.0.1:80/cb', 'http://127.0.0.1.evil.example:5000/cb']) {
      const r = await e.req('POST', '/v1/oauth/authorize', { headers: bearer(s), body: { client_id: 'sax-desktop', redirect_uri: uri, code_challenge: challenge, code_challenge_method: 'S256', state } });
      assert.equal(r.json.error, 'account.redirect_not_loopback', uri);
    }
    const plain = await e.req('POST', '/v1/oauth/authorize', { headers: bearer(s), body: { client_id: 'sax-desktop', redirect_uri: 'http://127.0.0.1:51234/cb', code_challenge: challenge, code_challenge_method: 'plain', state } });
    assert.equal(plain.status, 400);
  });

  it('인가 코드는 검증자·주소가 맞아야 하고 1회용이다', async () => {
    const s = await login(e, 'pkce2@example.com');
    const a = await e.req('POST', '/v1/oauth/authorize', { headers: bearer(s), body: { client_id: 'sax-desktop', redirect_uri: 'http://127.0.0.1:51234/cb', code_challenge: challenge, code_challenge_method: 'S256', state } });
    assert.equal(a.status, 200);
    const u = new URL(a.json.redirect as string);
    assert.equal(u.origin, 'http://127.0.0.1:51234');
    assert.equal(u.searchParams.get('state'), state);
    const code = u.searchParams.get('code')!;
    const wrong = await e.req('POST', '/v1/oauth/token', { body: { grant_type: 'authorization_code', code, code_verifier: randomBytes(32).toString('base64url'), redirect_uri: 'http://127.0.0.1:51234/cb', client_id: 'sax-desktop' } });
    assert.equal(wrong.json.error, 'account.pkce_invalid');
    const again = await e.req('POST', '/v1/oauth/token', { body: { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: 'http://127.0.0.1:51234/cb', client_id: 'sax-desktop' } });
    assert.equal(again.json.error, 'account.pkce_invalid');

    const b = await e.req('POST', '/v1/oauth/authorize', { headers: bearer(s), body: { client_id: 'sax-desktop', redirect_uri: 'http://[::1]:51234/cb', code_challenge: challenge, code_challenge_method: 'S256', state } });
    const code2 = new URL(b.json.redirect as string).searchParams.get('code')!;
    const otherUri = await e.req('POST', '/v1/oauth/token', { body: { grant_type: 'authorization_code', code: code2, code_verifier: verifier, redirect_uri: 'http://[::1]:51235/cb', client_id: 'sax-desktop' } });
    assert.equal(otherUri.json.error, 'account.pkce_invalid');

    const c = await e.req('POST', '/v1/oauth/authorize', { headers: bearer(s), body: { client_id: 'sax-desktop', redirect_uri: 'http://127.0.0.1:51234/cb', code_challenge: challenge, code_challenge_method: 'S256', state } });
    const code3 = new URL(c.json.redirect as string).searchParams.get('code')!;
    e.clock.advance(61_000);
    assert.equal((await e.req('POST', '/v1/oauth/token', { body: { grant_type: 'authorization_code', code: code3, code_verifier: verifier, redirect_uri: 'http://127.0.0.1:51234/cb', client_id: 'sax-desktop' } })).json.error, 'account.pkce_invalid');

    const d = await e.req('POST', '/v1/oauth/authorize', { headers: bearer(s), body: { client_id: 'sax-desktop', redirect_uri: 'http://127.0.0.1:51234/cb', code_challenge: challenge, code_challenge_method: 'S256', state } });
    const code4 = new URL(d.json.redirect as string).searchParams.get('code')!;
    const ok = await e.req('POST', '/v1/oauth/token', { body: { grant_type: 'authorization_code', code: code4, code_verifier: verifier, redirect_uri: 'http://127.0.0.1:51234/cb', client_id: 'sax-desktop' } });
    assert.equal(ok.status, 200);
    assert.equal((await e.req('GET', '/v1/me', { headers: bearer(ok.json.session as string) })).json.email, 'pkce2@example.com');
  });
});

describe('M4-5 계정: 패스키(WebAuthn)', () => {
  let e: Env;
  before(async () => (e = await start()));
  after(() => e.server.close());

  it('등록(attestation none, UV) → 로그인, 카운터 되감기·다른 origin·UV 없음·챌린지 재사용 거부', async () => {
    const s = await login(e, 'pk@example.com');
    const pk = new SoftPasskey(RP.rpId, ORIGIN);
    const opt = await e.req('POST', '/v1/passkeys/options', { headers: bearer(s) });
    assert.equal(opt.json.attestation, 'none');
    const reg = await e.req('POST', '/v1/passkeys', { headers: bearer(s), body: pk.register(opt.json.challenge as string) });
    assert.equal(reg.status, 201, reg.text);
    assert.equal((await e.req('POST', '/v1/passkeys', { headers: bearer(s), body: pk.register(opt.json.challenge as string) })).json.error, 'account.passkey_invalid');

    const lo = await e.req('POST', '/v1/auth/passkey/options');
    const ok = await e.req('POST', '/v1/auth/passkey/verify', { body: pk.assert(lo.json.challenge as string) });
    assert.equal(ok.status, 200, ok.text);
    assert.equal((await e.req('GET', '/v1/me', { headers: bearer(ok.json.session as string) })).json.authMethod, 'passkey');

    const lo2 = await e.req('POST', '/v1/auth/passkey/options');
    assert.equal((await e.req('POST', '/v1/auth/passkey/verify', { body: pk.assert(lo2.json.challenge as string, { keepCount: true }) })).json.error, 'account.passkey_invalid');
    const lo3 = await e.req('POST', '/v1/auth/passkey/options');
    assert.equal((await e.req('POST', '/v1/auth/passkey/verify', { body: pk.assert(lo3.json.challenge as string, { origin: 'https://evil.example' }) })).json.error, 'account.passkey_invalid');
    const lo4 = await e.req('POST', '/v1/auth/passkey/options');
    assert.equal((await e.req('POST', '/v1/auth/passkey/verify', { body: pk.assert(lo4.json.challenge as string, { flags: 0x01 }) })).json.error, 'account.passkey_invalid');
    assert.equal((await e.req('POST', '/v1/auth/passkey/verify', { body: pk.assert(lo.json.challenge as string) })).json.error, 'account.passkey_invalid');
    const lo5 = await e.req('POST', '/v1/auth/passkey/options');
    e.clock.advance(5 * 60_000 + 1);
    assert.equal((await e.req('POST', '/v1/auth/passkey/verify', { body: pk.assert(lo5.json.challenge as string) })).json.error, 'account.passkey_invalid');
  });
});

describe('M4-5 계정: 서버가 정하는 기기 목록과 기기 범위 토큰(ADR-080 결정 4)', () => {
  let e: Env;
  beforeEach(async () => (e = await start()));
  afterEach(() => e.server.close());

  it('기기 토큰 범위 축소(ADR-040 결정 1): 부분집합만, 빈 배열·모르는 범위·중복·역할 밖은 400, 발급 기록에 역할·범위(ID 없음)', async () => {
    const s = await login(e, 'scope@example.com');
    const { d } = await desktop(e, s);
    const htu = ORIGIN + '/v1/device-tokens';
    const ask = (scopes: unknown) => tokenReq(e, d, { scopes });
    e.events.length = 0;
    const g = await ask(['gateway']);
    assert.equal(g.status, 200, g.text);
    assert.deepEqual(g.json.scopes, ['gateway']);
    const v = new TokenVerifier({ k1: e.verifyKey }).verify(g.json.token as string, e.clock.now(), 'account.unauthorized');
    assert.deepEqual(v.scp, ['gateway']);
    assert.deepEqual((await ask(['devlist', 'gateway'])).json.scopes, ['gateway', 'devlist']);
    assert.deepEqual((await ask(['share', 'acct_op', 'devlist', 'slots', 'wake', 'relay', 'gateway'])).json.scopes, ['gateway', 'relay', 'wake', 'slots', 'devlist', 'acct_op', 'share']);
    for (const bad of [[], ['gateway', 'gateway'], ['admin'], 'gateway', [1], ['push']]) assert.equal((await ask(bad)).json.error, 'request.param_rejected', JSON.stringify(bad));
    assert.deepEqual(e.events, ['account.device_token_issued.desktop.gateway', 'account.device_token_issued.desktop.gateway-devlist', 'account.device_token_issued.desktop.all']);
    const all = await tokenReq(e, d);
    assert.deepEqual(all.json.scopes, ['gateway', 'relay', 'wake', 'slots', 'devlist', 'acct_op', 'share']);
    assert.equal(e.events.at(-1), 'account.device_token_issued.desktop.all');
    for (const ev of e.events) assert.ok(!looksSensitive(ev) && !ev.includes(d.id), ev);
  });

  it('30일 추가 한도(ADR-048): PC는 5번째까지 받고 6번째는 account.device_churn_limit', async () => {
    assert.equal(DEVICE.churnDesktop, 5);
    const s = await login(e, 'churn@example.com');
    const enroll = (p: Device) => e.req('POST', '/v1/devices/enroll', { headers: bearer(s), body: { deviceId: p.id, role: 'desktop', platform: 'windows', name: 'PC', Sx: p.S.b64, Vx: p.V.b64 } });
    for (let i = 0; i < DEVICE.churnDesktop; i++) {
      const d = device('desktop', 0);
      assert.equal((await enroll(d)).status, 201);
      await e.db.run("UPDATE devices SET state = 'revoked' WHERE device_id = $1", [d.id]);
    }
    assert.equal((await enroll(device('desktop', 0))).json.error, 'account.device_churn_limit');
  });

  it('기기별 발급 한도는 검증을 통과한 요청만 센다(device_id만 아는 남이 한도를 태우지 못한다)', async () => {
    const s = await login(e, 'burn@example.com');
    const { d } = await desktop(e, s);
    const now = e.clock.now();
    const attacker = edKey();
    for (let i = 0; i < 70; i++) assert.equal((await tokenReq(e, d, {}, attacker)).json.error, 'account.dpop_invalid');
    for (let i = 0; i < 60; i++) assert.equal((await tokenReq(e, d)).status, 200);
    assert.equal((await tokenReq(e, d)).status, 429);
  });

  it('기기 토큰: 모델 이름을 알리면 기기 이름이 바뀌고 마지막 접속이 적힌다(10분 안에는 다시 쓰지 않는다, 2026-11-19 대표)', async () => {
    const { pc, s, ps } = await fleet(e, 'seen@example.com', 1);
    const p1 = ps[0]!;
    const tok = (model?: string) => tokenReq(e, p1, model ? { model } : {});
    const row = async () => ((await e.req('GET', '/v1/devices', { headers: bearer(s) })).json.devices as Array<Record<string, unknown>>).find((d) => d.deviceId === p1.id)!;
    assert.equal((await row()).lastSeenAt, null);
    const t0 = e.clock.now();
    assert.equal((await tok('iPhone 16 Pro\u0007')).status, 200);
    assert.equal((await row()).name, 'iPhone 16 Pro');
    assert.equal((await row()).lastSeenAt, t0);
    e.clock.advance(60_000);
    assert.equal((await tok()).status, 200);
    assert.equal((await row()).lastSeenAt, t0, '10분 안에는 시각을 다시 쓰지 않는다');
    assert.equal((await row()).name, 'iPhone 16 Pro', '모델을 안 알리면 이름은 그대로');
    e.clock.advance(11 * 60_000);
    assert.equal((await tok()).status, 200);
    assert.equal((await row()).lastSeenAt, e.clock.now());
    assert.equal((await tok('x'.repeat(41))).status, 400);
  });
});

describe('M4-5 계정: 긴급 정지·삭제 유예', () => {
  let e: Env;
  beforeEach(async () => (e = await start()));
  afterEach(() => e.server.close());

  it('계정 웹 긴급 정지: 폰 토큰이 즉시 막히고(정지 훅), 재활성화는 같은 계정의 활성 PC만', async () => {
    const s = await login(e, 'stop@example.com');
    const pc = await desktop(e, s);
    const phone = device('mobile', 0);
    assert.equal((await pc.call('POST', '/v1/devices/enroll', { deviceId: phone.id, role: 'mobile', platform: 'ios', name: '폰', Sx: phone.S.b64, Vx: phone.V.b64, roomId: 'r'.repeat(22) })).status, 201);
    assert.equal((await e.req('POST', `/v1/devices/${phone.id}/suspend`, { headers: bearer(s) })).status, 204);
    assert.deepEqual(e.stopped, [phone.id]);
    assert.ok(e.mail.outbox.some((m) => m.kind === 'device_suspended'));
    assert.equal((await tokenReq(e, phone)).json.error, 'account.device_suspended');
    assert.equal((await e.req('POST', `/v1/devices/${phone.id}/reactivate`, { headers: bearer(s) })).json.error, 'account.unauthorized');
    const other = await desktop(e, await login(e, 'stop-other@example.com'));
    assert.equal((await other.call('POST', `/v1/devices/${phone.id}/reactivate`)).json.error, 'account.device_not_found');
    assert.equal((await pc.call('POST', `/v1/devices/${phone.id}/reactivate`)).status, 204);
    assert.equal((await tokenReq(e, phone)).status, 200);
  });

  it('스스로 나가기(ADR-048 결정 6): 폰이 기기 토큰으로 나가면 바로 폐기·정지 훅·자리 비움, PC는 따로 할 일이 없다', async () => {
    const { s, pc, d2, ps, state } = await fleet(e, 'leave@example.com', 3);
    const [p1, p2, p3] = ps as [Device, Device, Device];
    const phone = caller(e, p1);
    const seen = (await phone('GET', '/v1/devices')).json.devices as Array<Record<string, unknown>>;
    assert.equal(seen.length, 5);
    assert.equal((await phone('POST', '/v1/devices/self/leave')).status, 204);
    assert.equal((await state(p1.id)).state, 'revoked');
    assert.deepEqual(e.stopped, [p1.id]);
    assert.ok(e.mail.outbox.some((m) => m.kind === 'device_revoked'));
    assert.equal((await tokenReq(e, p1)).json.error, 'account.device_suspended');
  });

  it('스스로 나가기: PC도 나갈 수 있지만 마지막 남은 활성 PC는 account.last_desktop', async () => {
    const { pc, d2, state } = await fleet(e, 'leave2@example.com', 1);
    const call2 = caller(e, d2);
    assert.equal((await call2('POST', '/v1/devices/self/leave')).status, 204);
    assert.equal((await state(d2.id)).state, 'revoked');
    const last = await pc.call('POST', '/v1/devices/self/leave');
    assert.equal(last.status, 409);
    assert.equal(last.json.error, 'account.last_desktop');
    assert.equal((await state(pc.d.id)).state, 'active');
  });

  it('폰에서 다른 기기 정지(ADR-048 결정 6): 바로 정지 + 7일 뒤 폐기 예약 + 알림, PC가 되돌리면 예약도 취소', async () => {
    const { pc, d2, ps, state } = await fleet(e, 'halt@example.com', 2);
    const [p1, p2] = ps as [Device, Device];
    const phone = caller(e, p1);
    assert.equal(((await phone('GET', '/v1/devices')).json.devices as unknown[]).length, 4);
    const r = await phone('POST', `/v1/devices/${p2.id}/stop`);
    assert.equal(r.status, 202, r.text);
    assert.equal(r.json.deleteAfter, e.clock.now() + 7 * D);
    assert.equal((await state(p2.id)).state, 'suspended');
    assert.deepEqual(e.stopped, [p2.id]);
    assert.ok(e.mail.outbox.some((m) => m.kind === 'device_suspended'));
    assert.equal((await phone('POST', `/v1/devices/${p1.id}/stop`)).json.error, 'request.param_rejected');
    assert.equal((await phone('POST', `/v1/devices/${device('mobile', 0).id}/stop`)).json.error, 'account.device_not_found');
    assert.equal((await pc.call('POST', `/v1/devices/${p2.id}/reactivate`)).status, 204);
    assert.equal((await state(p2.id)).state, 'active');
    assert.equal((await state(p2.id)).deleteAfter, null);
    assert.equal((await phone('POST', `/v1/devices/${d2.id}/stop`)).status, 202);
    assert.equal((await state(d2.id)).state, 'suspended');
    const last = await phone('POST', `/v1/devices/${pc.d.id}/stop`);
    assert.equal(last.status, 409);
    assert.equal(last.json.error, 'account.last_desktop');
    assert.equal((await state(pc.d.id)).state, 'active');
    e.clock.advance(8 * D);
    await e.svc.sweep();
    assert.equal((await state(d2.id)).state, 'revoked');
  });

  it('다른 기기 정지는 요청 기기당 하루 5번까지', async () => {
    const { pc, ps } = await fleet(e, 'halt2@example.com', 2);
    const phone = caller(e, ps[0]!);
    for (let i = 0; i < DEVICE.stopsPerDeviceDay; i++) assert.equal((await phone('POST', `/v1/devices/${ps[1]!.id}/stop`)).status, 202);
    assert.equal((await phone('POST', `/v1/devices/${ps[1]!.id}/stop`)).status, 429);
  });

  it('세금계산서 PDF 메일(대표 11-24): 데스크톱만, PDF가 아니면 거절, 받은 값만 메일로 넘기고 PDF는 저장하지 않는다', async () => {
    const { pc, ps } = await fleet(e, 'invmail@example.com', 1);
    const phone = caller(e, ps[0]!);
    const pdf = Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64');
    const body = { to: 'tax@buyer.example', supplierEmail: 'ceo@me.example', supplierName: '가나다컴퍼니', buyerName: 'A상사', approvalNo: '20261123-41000012-00000123', issueDate: '2026-11-23', total: 3_300_000, pdf };
    const before = e.mail.invoices.length;
    const ok = await pc.call('POST', '/v1/invoice-mail', body);
    assert.deepEqual([ok.status, ok.json], [202, { sent: true }], ok.text);
    const m = e.mail.invoices.at(-1)!;
    assert.equal(e.mail.invoices.length, before + 1);
    assert.deepEqual({ ...m, pdf: Buffer.from(m.pdf).toString('base64') }, { ...body, supplierEmail: 'ceo@me.example' });
    assert.equal((await phone('POST', '/v1/invoice-mail', body)).json.error, 'account.scope_denied');
    assert.equal((await pc.call('POST', '/v1/invoice-mail', { ...body, pdf: Buffer.from('<html>').toString('base64') })).json.error, 'request.param_rejected');
    assert.equal((await pc.call('POST', '/v1/invoice-mail', { ...body, to: 'a@b.example\r\nBcc: x@y.example' })).json.error, 'request.param_rejected');
    assert.equal((await pc.call('POST', '/v1/invoice-mail', { ...body, approvalNo: 'x' })).json.error, 'request.param_rejected');
    assert.equal(e.mail.invoices.length, before + 1);
    const tables = (await e.db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")).map((r) => r.name);
    assert.ok(!tables.some((n) => /invoice|mail_out/.test(n)), '메일 내용을 남기는 표가 없다');
  });

  it('발급 잠금(ADR-048 결정 7): 계정당 한 PC만 잡는다, 90초 뒤 풀린다, 갱신·놓기는 내가 잡은 값으로만, 폰은 못 잡는다', async () => {
    const { pc, d2, ps } = await fleet(e, 'lock@example.com', 1);
    const pc2 = caller(e, d2);
    const phone = caller(e, ps[0]!);
    const rows = async () => Number((await e.db.one<{ n: number }>('SELECT COUNT(*) AS n FROM issue_locks'))!.n);
    assert.deepEqual((await pc.call('GET', '/v1/issue-lock')).json, { held: false, deviceId: null, expiresAt: null, mine: false });
    const a = await pc.call('POST', '/v1/issue-lock/acquire');
    assert.equal(a.status, 200, a.text);
    assert.match(a.json.lockId, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(a.json.expiresAt, e.clock.now() + ISSUE_LOCK.ttlMs);
    const id1 = a.json.lockId as string;
    const b = await pc2('POST', '/v1/issue-lock/acquire');
    assert.deepEqual([b.status, b.json], [409, { error: 'account.issue_locked' }]);
    assert.deepEqual((await pc2('GET', '/v1/issue-lock')).json, { held: true, deviceId: pc.d.id, expiresAt: a.json.expiresAt, mine: false });
    assert.equal((await pc.call('GET', '/v1/issue-lock')).json.mine, true);
    assert.equal((await pc2('POST', '/v1/issue-lock/renew', { lockId: id1 })).json.error, 'account.issue_lock_lost');
    assert.equal((await pc2('POST', '/v1/issue-lock/release', { lockId: id1 })).status, 204);
    assert.equal((await pc.call('GET', '/v1/issue-lock')).json.held, true);
    assert.equal((await pc.call('POST', '/v1/issue-lock/renew', { lockId: 'x'.repeat(43) })).json.error, 'account.issue_lock_lost');
    assert.equal((await pc.call('POST', '/v1/issue-lock/renew', {})).json.error, 'request.param_rejected');
    e.clock.advance(30_000);
    assert.deepEqual((await pc.call('POST', '/v1/issue-lock/renew', { lockId: id1 })).json, { expiresAt: e.clock.now() + ISSUE_LOCK.ttlMs });
    e.clock.advance(ISSUE_LOCK.ttlMs);
    assert.equal((await pc.call('POST', '/v1/issue-lock/renew', { lockId: id1 })).json.error, 'account.issue_lock_lost');
    const c = await pc2('POST', '/v1/issue-lock/acquire');
    assert.equal(c.status, 200);
    assert.notEqual(c.json.lockId, id1);
    assert.equal((await pc.call('POST', '/v1/issue-lock/acquire')).json.error, 'account.issue_locked');
    assert.equal((await pc2('POST', '/v1/issue-lock/release', { lockId: c.json.lockId })).status, 204);
    assert.equal(await rows(), 0);
    const d = await pc.call('POST', '/v1/issue-lock/acquire');
    const f = await pc.call('POST', '/v1/issue-lock/acquire');
    assert.notEqual(f.json.lockId, d.json.lockId);
    assert.equal((await pc.call('POST', '/v1/issue-lock/renew', { lockId: d.json.lockId })).json.error, 'account.issue_lock_lost');
    e.clock.advance(ISSUE_LOCK.ttlMs + 1);
    await e.svc.sweep();
    assert.equal(await rows(), 0);
    assert.equal((await phone('POST', '/v1/issue-lock/acquire')).json.error, 'account.scope_denied');
    assert.equal((await phone('GET', '/v1/issue-lock')).json.error, 'account.scope_denied');
  });

  it('발급 잠금: 잡고 있던 PC가 끊기거나 정지되면 잠금도 바로 풀린다', async () => {
    const { s, pc, d2, ps } = await fleet(e, 'lock2@example.com', 1);
    const pc2 = caller(e, d2);
    assert.equal((await pc2('POST', '/v1/issue-lock/acquire')).status, 200);
    assert.equal((await e.req('POST', `/v1/devices/${d2.id}/suspend`, { headers: bearer(s) })).status, 204);
    assert.equal((await pc.call('GET', '/v1/issue-lock')).json.held, false);
    assert.equal((await pc.call('POST', '/v1/issue-lock/acquire')).status, 200);
    const other = await desktop(e, await login(e, 'lock3@example.com'));
    assert.equal((await other.call('POST', '/v1/issue-lock/acquire')).status, 200);
    assert.ok(ps.length === 1);
  });

  it('데스크톱이 정지되면 그 데스크톱의 기존 토큰도 즉시 거부된다', async () => {
    const s = await login(e, 'stop2@example.com');
    const pc = await desktop(e, s);
    const t = await pc.token();
    await e.req('POST', `/v1/devices/${pc.d.id}/suspend`, { headers: bearer(s) });
    const r = await e.req('POST', '/v1/slots', { headers: { authorization: `DPoP ${t}`, dpop: dpop('POST', ORIGIN + '/v1/slots', t, pc.d.V, e.clock.now()) } });
    assert.equal(r.json.error, 'account.device_suspended');
  });

  it('계정 세션 삭제 요청은 7일 유예 + 알림 + 취소 가능', async () => {
    let s = await login(e, 'del@example.com');
    const pc = await desktop(e, s);
    const r = await e.req('POST', `/v1/devices/${pc.d.id}/delete-request`, { headers: bearer(s) });
    assert.equal(r.status, 202);
    assert.equal(r.json.deleteAfter, e.clock.now() + 7 * D);
    assert.ok(e.mail.outbox.some((m) => m.kind === 'device_delete_pending'));
    assert.equal((await e.req('POST', `/v1/devices/${pc.d.id}/delete-cancel`, { headers: bearer(s) })).status, 204);
    e.clock.advance(8 * D);
    await e.svc.sweep();
    assert.deepEqual(e.stopped, []);
    s = await login(e, 'del@example.com');
    await e.req('POST', `/v1/devices/${pc.d.id}/delete-request`, { headers: bearer(s) });
    e.clock.advance(7 * D - 1);
    await e.svc.sweep();
    assert.deepEqual(e.stopped, []);
    e.clock.advance(1);
    await e.svc.sweep();
    assert.deepEqual(e.stopped, [pc.d.id]);
  });
});

describe('M4-5 계정: 프로필 슬롯·사업자 HMAC 재바인딩 90일(B-28)', () => {
  let e: Env;
  before(async () => (e = await start()));
  after(() => e.server.close());

  it('슬롯 2개 상한, 바인딩·재바인딩 90일, 삭제로 우회 불가', async () => {
    const s = await login(e, 'slot@example.com');
    const pc = await desktop(e, s);
    const a = (await pc.call('POST', '/v1/slots')).json.slotToken as string;
    const b = (await pc.call('POST', '/v1/slots')).json.slotToken as string;
    assert.equal((await pc.call('POST', '/v1/slots')).json.error, 'account.slot_limit');
    const h1 = randomBytes(16).toString('hex');
    const h2 = randomBytes(16).toString('hex');
    assert.equal((await pc.call('PUT', `/v1/slots/${a}/biz`, { bizHmac: '1234567890' })).json.error, 'request.param_rejected');
    assert.deepEqual((await pc.call('PUT', `/v1/slots/${a}/biz`, { bizHmac: h1 })).json, { changed: true });
    assert.deepEqual((await pc.call('PUT', `/v1/slots/${a}/biz`, { bizHmac: h1 })).json, { changed: false });
    const tooSoon = await pc.call('PUT', `/v1/slots/${a}/biz`, { bizHmac: h2 });
    assert.equal(tooSoon.json.error, 'account.rebind_too_soon');
    e.clock.advance(90 * D);
    assert.deepEqual((await pc.call('PUT', `/v1/slots/${a}/biz`, { bizHmac: h2 })).json, { changed: true });
    e.clock.advance(91 * D);
    assert.equal((await pc.call('DELETE', `/v1/slots/${a}`)).status, 204);
    assert.equal((await pc.call('PUT', `/v1/slots/${b}/biz`, { bizHmac: h2 })).json.error, 'account.rebind_too_soon');
    const s2 = await login(e, 'slot@example.com');
    const slots = await e.req('GET', '/v1/slots', { headers: bearer(s2) });
    assert.equal(slots.status, 200, slots.text);
    assert.deepEqual(slots.json.slots, [{ slotToken: b, bound: false }]);
    assert.equal((await pc.call('PUT', `/v1/slots/nonexistent/biz`, { bizHmac: h2 })).json.error, 'account.slot_not_found');
    const me = await e.req('GET', '/v1/me', { headers: bearer(s2) });
    assert.equal(me.json.hasBizProfile, false);
    assert.equal(me.json.slotsUsed, 1);
  });
});

describe('M4-5 계정: 구독(19,900원 한 플랜, 모의 PG)', () => {
  let e: Env;
  before(async () => (e = await start()));
  after(() => e.server.close());

  it('결제 창 → 서명된 웹훅으로 활성, 서명 틀린 웹훅 거부, 해지', async () => {
    const s = await login(e, 'pay@example.com');
    const t0 = e.clock.now();
    const c = await e.req('POST', '/v1/billing/checkout', { headers: bearer(s) });
    assert.equal(c.status, 200);
    assert.equal(e.pg.checkouts[0]!.amountKrw, 19900);
    const ref = e.pg.checkouts[0]!.pgCustomerRef;
    assert.ok(!ref.includes('pay@example.com'));
    const event = JSON.stringify({ type: 'subscription.activated', pgCustomerRef: ref, renewAt: t0 + 30 * D, at: t0 + 1 });
    assert.equal((await e.req('POST', '/v1/billing/webhook', { raw: event, headers: { 'x-mock-pg-signature': '0'.repeat(64) } })).json.error, 'account.billing_signature_invalid');
    const noAt = JSON.stringify({ type: 'subscription.activated', pgCustomerRef: ref, renewAt: t0 + 30 * D });
    assert.equal((await e.req('POST', '/v1/billing/webhook', { raw: noAt, headers: { 'x-mock-pg-signature': e.pg.sign(Buffer.from(noAt)) } })).json.error, 'account.billing_signature_invalid');
    assert.equal((await e.req('POST', '/v1/billing/webhook', { raw: event, headers: { 'x-mock-pg-signature': e.pg.sign(Buffer.from(event)) } })).status, 200);
    const sub = await e.req('GET', '/v1/billing/subscription', { headers: bearer(s) });
    assert.deepEqual(sub.json.subscription, { plan: 'standard', status: 'active', renewAt: t0 + 30 * D, amountKrw: 19900, period: 'month' });
    assert.equal((await e.req('POST', '/v1/billing/checkout', { headers: bearer(s) })).status, 400);
    const unknown = JSON.stringify({ type: 'payment.failed', pgCustomerRef: 'cus_unknown', at: t0 });
    assert.equal((await e.req('POST', '/v1/billing/webhook', { raw: unknown, headers: { 'x-mock-pg-signature': e.pg.sign(Buffer.from(unknown)) } })).status, 200);
    assert.equal((await e.req('POST', '/v1/billing/cancel', { headers: bearer(s) })).status, 204);
    assert.deepEqual(e.pg.canceled, [ref]);
    assert.equal((await e.req('POST', '/v1/consents', { headers: bearer(s), body: { version: 'privacy-2026.11' } })).status, 204);
    assert.deepEqual((await e.req('GET', '/v1/me', { headers: bearer(s) })).json.consents, ['privacy-2026.11']);
  });

  it('탈퇴: 7일 유예, 구독 바로 해지·알림 메일, 유예 중 취소, 유예 끝나면 계정 삭제(처리방침 3항·약관 제15조)', async () => {
    const s = await login(e, 'bye@example.com');
    const pc = await desktop(e, s);
    const t0 = e.clock.now();
    await e.req('POST', '/v1/billing/checkout', { headers: bearer(s) });
    const ref = e.pg.checkouts.at(-1)!.pgCustomerRef;
    const act = JSON.stringify({ type: 'subscription.activated', pgCustomerRef: ref, renewAt: t0 + 30 * D, at: t0 + 1 });
    await e.req('POST', '/v1/billing/webhook', { raw: act, headers: { 'x-mock-pg-signature': e.pg.sign(Buffer.from(act)) } });
    assert.equal((await e.req('POST', '/v1/account/delete-cancel', { headers: bearer(s) })).json.error, 'account.not_pending');
    const r = await e.req('POST', '/v1/account/delete-request', { headers: bearer(s) });
    assert.equal(r.status, 202);
    assert.equal(r.json.deleteAfter, t0 + 7 * D);
    assert.ok(e.pg.canceled.includes(ref), '다음 결제가 없게 구독을 바로 해지');
    assert.ok(e.mail.outbox.some((m) => m.to === 'bye@example.com' && m.kind === 'account_delete_pending'));
    assert.equal((await e.req('POST', '/v1/account/delete-request', { headers: bearer(s) })).json.deleteAfter, t0 + 7 * D);
    assert.equal((await e.req('GET', '/v1/me', { headers: bearer(s) })).json.deleteAfter, t0 + 7 * D);
    assert.deepEqual((await e.req('GET', '/v1/account/deletion', { headers: bearer(s) })).json, { deleteAfter: t0 + 7 * D });
    assert.equal((await e.req('POST', '/v1/account/delete-cancel', { headers: bearer(s) })).status, 204);
    assert.equal((await e.req('GET', '/v1/me', { headers: bearer(s) })).json.deleteAfter, null);
    assert.equal((await pc.call('POST', '/v1/account/delete-request')).status, 202);
    assert.equal((await pc.call('GET', '/v1/account/deletion')).json.deleteAfter, e.clock.now() + 7 * D);
    e.clock.advance(7 * D - 60_000);
    const left = async () => Number((await e.db.one<{ n: number }>("SELECT COUNT(*) AS n FROM accounts WHERE email = 'bye@example.com'"))?.n ?? 0);
    await e.svc.sweep();
    assert.equal(await left(), 1, '유예 중에는 남는다');
    e.clock.advance(2 * 60_000);
    await e.svc.sweep();
    assert.equal(await left(), 0, '유예가 끝나면 계정이 없다');
    assert.ok(e.stopped.includes(pc.d.id), '기기 정지 훅(릴레이·푸시)');
    assert.ok(e.events.includes('account.deleted'));
  });

  it('웹훅 순서는 PG 이벤트 시각: 늦은·재전송 이벤트 무시, 결제 실패 뒤 같은 기간 재결제는 active, 해지는 끝 상태', async () => {
    const s = await login(e, 'order@example.com');
    const t0 = e.clock.now();
    const hook = (o: object) => {
      const raw = JSON.stringify(o);
      return e.req('POST', '/v1/billing/webhook', { raw, headers: { 'x-mock-pg-signature': e.pg.sign(Buffer.from(raw)) } });
    };
    const status = async () => (await e.req('GET', '/v1/billing/subscription', { headers: bearer(s) })).json.subscription as Record<string, unknown>;
    const [a, b] = await Promise.all([e.req('POST', '/v1/billing/checkout', { headers: bearer(s) }), e.req('POST', '/v1/billing/checkout', { headers: bearer(s) })]);
    assert.equal(a.json.checkoutUrl, b.json.checkoutUrl);
    const ref = e.pg.checkouts.at(-1)!.pgCustomerRef;
    await hook({ type: 'subscription.activated', pgCustomerRef: ref, renewAt: t0 + 30 * D, at: t0 + 10 });
    await hook({ type: 'payment.failed', pgCustomerRef: ref, at: t0 + 20 });
    assert.equal((await status()).status, 'past_due');
    await hook({ type: 'subscription.activated', pgCustomerRef: ref, renewAt: t0 + 30 * D, at: t0 + 10 });
    assert.equal((await status()).status, 'past_due');
    await hook({ type: 'subscription.renewed', pgCustomerRef: ref, renewAt: t0 + 30 * D, at: t0 + 30 });
    assert.deepEqual([(await status()).status, (await status()).renewAt], ['active', t0 + 30 * D]);
    await hook({ type: 'payment.failed', pgCustomerRef: ref, at: t0 + 25 });
    assert.equal((await status()).status, 'active');
    assert.equal((await e.req('POST', '/v1/billing/cancel', { headers: bearer(s) })).status, 204);
    for (const ev of [
      { type: 'subscription.renewed', pgCustomerRef: ref, renewAt: t0 + 60 * D, at: t0 + 99 },
      { type: 'subscription.activated', pgCustomerRef: ref, renewAt: t0 + 30 * D, at: t0 + 100 },
      { type: 'payment.failed', pgCustomerRef: ref, at: t0 + 101 },
    ])
      await hook(ev);
    assert.equal((await status()).status, 'canceled');
    const [c1, c2] = await Promise.all([e.req('POST', '/v1/billing/checkout', { headers: bearer(s) }), e.req('POST', '/v1/billing/checkout', { headers: bearer(s) })]);
    assert.equal(c1.json.checkoutUrl, c2.json.checkoutUrl);
    const ref2 = e.pg.checkouts.at(-1)!.pgCustomerRef;
    assert.notEqual(ref2, ref);
    await hook({ type: 'subscription.activated', pgCustomerRef: ref, renewAt: t0 + 30 * D, at: t0 + 200 });
    assert.equal((await status()).status, 'pending');
    await hook({ type: 'subscription.activated', pgCustomerRef: ref2, renewAt: t0 + 30 * D, at: t0 + 201 });
    assert.equal((await status()).status, 'active');
    await hook({ type: 'subscription.canceled', pgCustomerRef: ref, at: t0 + 300 });
    assert.equal((await status()).status, 'active');
  });
});

describe('유료 기능 권리(체험 1달): 체험이 끝나고 구독이 없으면 게이트웨이 범위 토큰을 주지 않는다', () => {
  let e: Env;
  before(async () => (e = await start()));
  after(() => e.server.close());

  it('체험 중 전체 범위 → 체험 뒤 게이트웨이만 빠짐, 게이트웨이만 요청하면 402, 구독하면 다시', async () => {
    const s = await login(e, 'gate@example.com');
    const { d, call } = await desktop(e, s);
    assert.equal((await call('GET', '/v1/billing/entitlement')).json.state, 'trial');
    assert.equal((await call('GET', '/v1/billing/subscription')).json.subscription, null);
    const tok = async (scopes?: string[]) => tokenReq(e, d, scopes ? { scopes } : {});
    assert.ok(((await tok()).json.scopes as string[]).includes('gateway'));
    const phone = device('mobile', e.clock.now());
    assert.equal((await call('POST', '/v1/devices/enroll', { deviceId: phone.id, role: 'mobile', platform: 'ios', name: '폰', Sx: phone.S.b64, Vx: phone.V.b64, roomId: 'r'.repeat(22) })).status, 201);
    const ptok = async (scopes?: string[]) => tokenReq(e, phone, scopes ? { scopes } : {});
    const trialTok = await ptok();
    assert.deepEqual(trialTok.json.scopes, ['relay', 'push', 'chat', 'devices', 'share']);
    assert.equal(JSON.parse(Buffer.from((trialTok.json.token as string).split('.')[1]!, 'base64url').toString('utf8')).tier, 'trial');
    e.clock.advance(32 * D);
    const t = await tok();
    assert.equal(t.status, 200);
    assert.ok(!(t.json.scopes as string[]).includes('gateway'));
    assert.ok((t.json.scopes as string[]).includes('relay'));
    const g = await tok(['gateway']);
    assert.deepEqual([g.status, g.json.error], [402, 'account.subscription_required']);
    const pt = await ptok();
    assert.deepEqual(pt.json.scopes, ['relay', 'push', 'devices', 'share']);
    const pg = await ptok(['chat']);
    assert.deepEqual([pg.status, pg.json.error], [402, 'account.subscription_required']);
    const s2 = await login(e, 'gate@example.com');
    await e.req('POST', '/v1/billing/checkout', { headers: bearer(s2) });
    const ref = e.pg.checkouts.at(-1)!.pgCustomerRef;
    const raw = JSON.stringify({ type: 'subscription.activated', pgCustomerRef: ref, renewAt: e.clock.now() + 30 * D, at: e.clock.now() });
    await e.req('POST', '/v1/billing/webhook', { raw, headers: { 'x-mock-pg-signature': e.pg.sign(Buffer.from(raw)) } });
    assert.equal((await tok(['gateway'])).status, 200);
    assert.equal((await call('GET', '/v1/billing/entitlement')).json.state, 'paid');
    assert.equal((await ptok(['chat'])).status, 200);
    assert.equal((await call('POST', '/v1/billing/cancel')).status, 204);
  });
});

describe('M4-5 계정: 내부 API·로그·저장 컬럼(D09 §1.1)', () => {
  let e: Env;
  before(async () => (e = await start()));
  after(() => e.server.close());

  it('내부 기기 상태 API는 INTERNAL_CALL_KEY 서명이 있어야 한다(옛 Internal 비밀·다른 키 서명은 401)', async () => {
    const s = await login(e, 'int@example.com');
    const pc = await desktop(e, s);
    const dev = `/internal/v1/devices/${pc.d.id}`;
    const sus = `${dev}/auto-suspend`;
    assert.equal((await e.req('GET', dev)).status, 401);
    assert.equal((await e.req('GET', dev, { headers: { authorization: 'Internal wrong' } })).status, 401);
    assert.equal((await e.req('GET', dev, { headers: { authorization: signInternalCall(randomBytes(32), 'GET', dev) } })).status, 401);
    const r = await e.req('GET', dev, { headers: internalHeaders('GET', dev) });
    assert.equal(r.json.state, 'active');
    assert.equal(r.json.role, 'desktop');
    assert.equal((await e.req('POST', sus)).status, 401);
    const a = await e.req('POST', sus, { headers: internalHeaders('POST', sus) });
    assert.deepEqual(a.json, { suspended: true });
    assert.deepEqual(e.stopped, [pc.d.id]);
    assert.ok(e.mail.outbox.some((m) => m.kind === 'device_auto_suspended'));
    assert.deepEqual((await e.req('POST', sus, { headers: internalHeaders('POST', sus) })).json, { suspended: false });
    assert.equal((await e.req('GET', dev, { headers: internalHeaders('GET', dev) })).json.state, 'suspended');
  });

  it('접근 로그는 고정 필드·라우트 패턴뿐이고 이메일·IP·토큰·기기 ID가 없다', async () => {
    assert.ok(e.logs.length > 5);
    for (const line of e.logs) {
      const o = JSON.parse(line) as Record<string, unknown>;
      assert.deepEqual(Object.keys(o).filter((k) => !['t', 'svc', 'm', 'route', 'status', 'code', 'bytesIn', 'bytesOut', 'ms', 'aid'].includes(k)), []);
      assert.ok(!looksSensitive(line), line);
      assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-4/.test(line), line);
    }
    assert.ok(e.logs.some((l) => l.includes('"route":"/internal/v1/devices/:id"')));
  });

  it('마이그레이션의 저장 컬럼 = 가시성 표(README·PR 본문), 금지 컬럼 없음', () => {
    const cols = schemaColumns(MIGRATIONS_DIR);
    assert.deepEqual(Object.keys(cols).sort(), Object.keys(ACCOUNT_VISIBILITY).sort());
    for (const [t, cs] of Object.entries(cols)) {
      assert.deepEqual([...cs].sort(), Object.keys(ACCOUNT_VISIBILITY[t]!).sort(), t);
      for (const c of cs) assert.ok(!FORBIDDEN_COLUMN.test(c), `${t}.${c}`);
    }
  });

  it('D16 추가 제안 코드는 형식 <영역>.<코드>', () => {
    for (const c of PROPOSED_D16) assert.match(c, /^[a-z_]+\.[a-z_]+$/);
  });
});
