import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LIMITS_MIGRATIONS_DIR, Logger, MemoryLimiter, functionEntry, listen, migrate, openSqlite, sha256hex } from '../services/shared/src/index.ts';
import { MIGRATIONS_DIR as ACCOUNT_MIGRATIONS, MockBillingGateway, addMonthKst, trialEnd } from '../services/account/src/index.ts';
import { SmsPassProvider } from '../services/account/src/pass-sms.ts';
import { MIGRATIONS_DIR as GATEWAY_MIGRATIONS } from '../services/gateway/src/index.ts';
import { ADMIN, AdminAuth, buildAdmin } from '../services/admin/src/index.ts';
import { D, client, type Res } from './services-kit.ts';

const ORIGIN = 'https://tax.test.invalid';
const hex = () => randomBytes(32).toString('hex');
const invite = 'i'.repeat(43);
const PW = 'correct horse 배터리';

describe('백오피스 API(ADR-102)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sax-admin-'));
  const pg = new MockBillingGateway(ORIGIN);
  let a: Awaited<ReturnType<typeof buildAdmin>>;
  let server: http.Server;
  let req: ReturnType<typeof client>;
  let auth: Record<string, string>;
  let ip = 1;

  const from = (extra: Record<string, string> = {}) => ({ origin: ORIGIN, 'x-forwarded-for': `10.0.0.${ip}`, ...extra });
  const post = (p: string, body: unknown = {}, headers: Record<string, string> = auth): Promise<Res> => req('POST', `/api/admin?__p=/admin/api${p}`, { body, headers });
  const session = (r: Res) => from({ cookie: r.headers.get('set-cookie')!.split(';')[0]!, 'x-admin-tab': r.json.tab as string });
  const until = (days: number) => new Date(Date.now() + 9 * 3600_000 + days * D).toISOString().slice(0, 10);
  const one = <T>(sql: string, p: Array<string | number> = []) => a.account.db.one<T>(sql, p);
  let n = 10000000;
  const member = async (body: Record<string, unknown> = {}) => {
    const phone = `010${n++}`;
    const r = await post('/members/add', { phone, name: '', until: null, ...body });
    assert.equal(r.status, 200, r.text);
    return { id: r.json.id as string, phone };
  };
  const paying = async (paidAt = Date.now() - D) => {
    const m = await member();
    const key = `pay_${randomUUID()}`;
    await a.account.db.run('UPDATE accounts SET created_at = $2 WHERE id = $1', [m.id, Date.now() - 60 * D]);
    await a.account.db.run("INSERT INTO subscriptions (account_id, plan, period, status, renew_at, pg_customer_ref, last_payment_key, last_paid_at, last_paid_amount) VALUES ($1, 'standard', 'month', 'active', $2, $3, $4, $5, 19900)", [m.id, addMonthKst(paidAt), `cus_${m.id}`, key, paidAt]);
    await a.account.db.run("INSERT INTO payments (order_id, account_id, mode, payment_key, amount, at, status) VALUES ($1, $2, 'test', $3, 19900, $4, 'paid')", [`o-${m.id}`, m.id, key, paidAt]);
    return { ...m, order: `o-${m.id}` };
  };

  before(async () => {
    for (const [name, mig] of [['account', ACCOUNT_MIGRATIONS], ['gateway', GATEWAY_MIGRATIONS]] as const) {
      const db = openSqlite(path.join(dir, `${name}.db`));
      await migrate(db, name, mig);
      await migrate(db, 'limits', LIMITS_MIGRATIONS_DIR);
      await db.close();
    }
    const ciKey = hex();
    a = await buildAdmin(
      {
        ACCOUNT__SAX_SQLITE_FILE: path.join(dir, 'account.db'),
        GATEWAY__SAX_SQLITE_FILE: path.join(dir, 'gateway.db'),
        ACCOUNT__TOKEN_SIGNING_SEED: hex(),
        ACCOUNT__INTERNAL_CALL_KEY: hex(),
        ACCOUNT__LIMIT_ID_KEY: hex(),
        ACCOUNT__PASS_CI_KEY: ciKey,
        ACCOUNT__BILLING_KEY_SEAL_KEY: hex(),
        ACCOUNT__ACCOUNT_PUBLIC_ORIGIN: ORIGIN,
        ACCOUNT__BILLING_RETURN_URL: `${ORIGIN}/done`,
        ACCOUNT__MAIL_PROVIDER: 'mock',
        ACCOUNT__TRUST_PROXY: '1',
        ACCOUNT__MEMBER_INFO_FROM: '2020-01-01',
        ACCOUNT__MEMBER_INFO_KEY: hex(),
        ADMIN__INVITES: JSON.stringify([
          { name: 'ceo@example.com', hash: sha256hex(invite), exp: Date.now() + D },
          { name: '늦음', hash: sha256hex('x'.repeat(43)), exp: Date.now() - 1 },
        ]),
      },
      { logger: new Logger('admin', () => undefined), payments: pg, pass: new SmsPassProvider({ signupsToday: async () => 0, sms: { send: async () => undefined }, limiter: new MemoryLimiter(), ciKey: Buffer.from(ciKey, 'hex') }) },
    );
    const entry = functionEntry({ build: async () => a.listener });
    server = http.createServer((q, r) => void entry(q, r));
    req = client(await listen(server));
  });
  after(async () => {
    server.close();
    await a.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('초대 링크는 한 번만, 비밀번호는 해시로만 남는다', async () => {
    const h = from();
    assert.equal((await post('/invite', { token: 'x'.repeat(43) }, h)).status, 401);
    assert.deepEqual((await post('/invite', { token: invite }, h)).json, { name: 'ceo@example.com' });
    assert.equal((await post('/password', { token: invite, pw: 'short' }, h)).status, 400);
    const r = await post('/password', { token: invite, pw: PW }, h);
    assert.equal(r.status, 200, r.text);
    const c = r.headers.get('set-cookie')!;
    for (const flag of ['__Secure-', 'HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/admin/api']) assert.ok(c.includes(flag), flag);
    assert.equal((await post('/password', { token: invite, pw: PW }, h)).status, 401);
    auth = session(r);
    const u = await one<Record<string, unknown>>('SELECT * FROM admin_users');
    assert.ok(!JSON.stringify(u).includes(PW));
  });

  it('로그인과 초대 말고는 쿠키, 창 토큰, 출처가 하나라도 없으면 모두 401', async () => {
    const paths = [...fs.readFileSync(path.join(import.meta.dirname, '../services/admin/src/app.ts'), 'utf8').matchAll(/ (?:open|add)\('([^']+)'/g)].map((m) => m[1]!.replace(':id', 'x')).filter((p) => !['/login', '/invite', '/password'].includes(p));
    assert.ok(paths.length >= 13, paths.join());
    for (const p of paths)
      for (const drop of ['cookie', 'x-admin-tab', 'origin']) {
        const h = { ...auth };
        delete h[drop];
        assert.equal((await post(p, {}, h)).status, 401, `${p} ${drop}`);
      }
    assert.equal((await post('/home', {}, { ...auth, origin: 'https://evil.test.invalid' })).status, 401);
    assert.equal((await post('/home')).status, 200);
  });

  it('틀린 비밀번호는 정한 횟수 뒤에 잠기고, 다른 주소로 바꿔도 그 이름은 잠겨 있다', async () => {
    ip = 2;
    for (let i = 0; i < ADMIN.triesPer; i++) assert.equal((await post('/login', { name: 'ceo@example.com', pw: 'nope' }, from())).status, 401);
    assert.equal((await post('/login', { name: 'ceo@example.com', pw: PW }, from())).status, 429);
    ip = 3;
    assert.equal((await post('/login', { name: 'ceo@example.com', pw: PW }, from())).status, 429);
    await a.account.db.run('DELETE FROM lim_windows');
    const ok = await post('/login', { name: 'ceo@example.com', pw: PW }, from());
    assert.equal(ok.status, 200, ok.text);
    const mine = session(ok);
    assert.equal((await post('/logout', {}, mine)).status, 200);
    assert.equal((await post('/home', {}, mine)).status, 401);
    await a.account.db.run('UPDATE admin_sessions SET expires_at = $1', [Date.now() - 1]);
    assert.equal((await post('/home')).status, 401);
    auth = session(await post('/login', { name: 'ceo@example.com', pw: PW }, from()));
  });

  it('회원 추가는 번호를 남기지 않고, 친 번호로 찾는다', async () => {
    const m = await member({ name: '한빛상사' });
    const row = await one<Record<string, unknown>>('SELECT * FROM accounts WHERE id = $1', [m.id]);
    assert.ok(!JSON.stringify(row).includes(m.phone.slice(3)));
    const again = await post('/members/add', { phone: m.phone, name: '다른 이름', until: null });
    assert.deepEqual(again.json, { id: m.id, created: false });
    for (const q of [m.phone, `${m.phone.slice(0, 3)}-${m.phone.slice(3, 7)}-${m.phone.slice(7)}`, '한빛']) {
      const r = await post('/members', { q, state: null, offset: 0 });
      assert.deepEqual((r.json.rows as Array<{ id: string }>).map((x) => x.id), [m.id], q);
    }
    assert.equal((await post('/members/add', { phone: '02-123-4567', name: '', until: null })).status, 400);
  });

  it('번호는 가려서 보이고, [보기]는 기록에 남고, 사업자번호로 여러 회원을 찾는다', async () => {
    const [m, other] = [await member({ name: '100%상회' }), await member()];
    const { svc, db } = a.account;
    await svc.saveMember(db, m.id, { phone: m.phone });
    for (const x of [m, other]) await svc.addBusiness(x.id, '1234500001');
    await svc.addBusiness(m.id, '1234500002');
    const ids = async (q: string) => ((await post('/members', { q, state: null, offset: 0 })).json.rows as Array<{ id: string }>).map((x) => x.id).sort();
    assert.deepEqual(await ids('123-45-00001'), [m.id, other.id].sort());
    assert.deepEqual(await ids('0%상'), [m.id]);
    assert.deepEqual(await ids('%'), [m.id]);
    assert.deepEqual(await ids(`회원 ${other.id.slice(0, 4)}`), [other.id]);
    const row = ((await post('/members', { q: m.phone, state: null, offset: 0 })).json.rows as Array<Record<string, unknown>>)[0]!;
    assert.deepEqual([row.phone, row.businesses], [`010-••••-${m.phone.slice(-4)}`, ['1234500001', '1234500002']]);
    const d = await post(`/member/${m.id}`);
    assert.ok(!d.text.includes(m.phone));
    assert.deepEqual(d.json.businesses, [{ no: '1234500001', others: 1 }, { no: '1234500002', others: 0 }]);
    assert.deepEqual((await post(`/member/${m.id}/phone/show`)).json, { phone: m.phone });
    assert.equal((await post(`/member/${other.id}/phone/show`)).status, 404);
    const acts = (await db.all<{ act: string }>('SELECT act FROM admin_log WHERE account_id = $1', [m.id])).map((r) => r.act);
    assert.ok(acts.includes('phone_view') && acts.includes('phone_find'));
  });

  it('번호를 바꿔도 같은 계정이고, 다른 회원이 쓰는 번호로는 못 바꾼다', async () => {
    const m = await paying();
    const used = await paying();
    await a.account.svc.saveMember(a.account.db, m.id, { phone: m.phone });
    assert.equal((await post(`/member/${m.id}/phone`, { phone: used.phone })).json.error, 'account.phone_taken');
    const next = `010${n++}`;
    assert.equal((await post(`/member/${m.id}/phone`, { phone: next })).status, 200);
    const found = async (q: string) => ((await post('/members', { q, state: null, offset: 0 })).json.rows as Array<{ id: string; phone: string; state: string }>).map((x) => [x.id, x.phone, x.state]);
    assert.deepEqual(await found(next), [[m.id, `010-••••-${next.slice(-4)}`, 'paid']]);
    assert.deepEqual(await found(m.phone), []);
    const added = (await post('/members/add', { phone: `010${n++}`, name: '새 회원', until: null })).json.id as string;
    assert.equal((await post(`/member/${added}/phone`, { phone: `010${n++}` })).status, 200);
    assert.equal((await post(`/member/${added}/phone/show`)).status, 404);
    assert.deepEqual(await a.account.db.all('SELECT version FROM consents WHERE account_id = $1', [added]), []);
  });

  it('목록은 100명씩 이어지고 수는 모두 센 값이다', async () => {
    for (let i = 0; i < 120; i++) await a.account.db.run("INSERT INTO accounts (id, email, status, created_at) VALUES ($1, NULL, 'active', 1)", [randomUUID()]);
    const page = async (offset: number) => (await post('/members', { q: '', state: 'ended', offset })).json as { total: number; counts: { ended: number }; rows: Array<{ id: string }> };
    const [x, y] = [await page(0), await page(100)];
    assert.deepEqual([x.rows.length, x.total, y.rows.length], [100, x.counts.ended, x.total - 100]);
    assert.equal(new Set([...x.rows, ...y.rows].map((r) => r.id)).size, x.total);
    await a.account.db.run('DELETE FROM accounts WHERE created_at = 1');
  });

  it('환불은 동시에 두 번 눌러도 한 번, 모르면 돌려줬는지 묻고, 거절이면 돈이 그대로고 기록에 남는다', async () => {
    const m = await paying();
    const [x, y] = await Promise.all([post(`/payment/${m.order}/refund`), post(`/payment/${m.order}/refund`)]);
    assert.deepEqual([x.status, y.status], [200, 200]);
    assert.equal(new Set(pg.refunds.map((r) => r.idempotencyKey)).size, 1);
    assert.equal((await one<{ status: string }>('SELECT status FROM subscriptions WHERE account_id = $1', [m.id]))!.status, 'canceled');
    const logged = async (id: string) => (await a.account.db.all<{ act: string; name: string }>("SELECT act, name FROM admin_log WHERE account_id = $1 AND act LIKE 'refund%' ORDER BY at", [id])).map((r) => `${r.name} ${r.act}`);
    assert.deepEqual(await logged(m.id), ['ceo@example.com refund']);

    const u = await paying();
    pg.refunds.length = 0;
    pg.nextRefund.push({ ok: false, uncertain: true, code: 'network' });
    assert.deepEqual((await post(`/payment/${u.order}/refund`)).json, { state: 'refunding' });
    assert.deepEqual((await post(`/payment/${u.order}/refund`)).json, { state: 'refunding' });
    pg.nextRefunded.push(true);
    assert.deepEqual((await post(`/payment/${u.order}/refund`)).json, { state: 'refunded' });
    assert.equal(pg.refunds.length, 1);
    assert.deepEqual(await logged(u.id), ['ceo@example.com refund']);

    const f = await paying();
    pg.nextRefund.push({ ok: false, uncertain: false, code: 'NOT_CANCELABLE_PAYMENT' });
    assert.equal((await post(`/payment/${f.order}/refund`)).json.error, 'account.refund_failed');
    assert.deepEqual({ ...(await one('SELECT status, refund_amount FROM payments WHERE order_id = $1', [f.order])) }, { status: 'paid', refund_amount: null });
    assert.equal((await one<{ status: string }>('SELECT status FROM subscriptions WHERE account_id = $1', [f.id]))!.status, 'active');
    assert.deepEqual((await logged(f.id)).sort(), ['ceo@example.com refund', 'ceo@example.com refund_failed']);
  });

  it('프로모션은 다음 결제를 미루고, 줄여도 이미 낸 기간은 그대로다', async () => {
    const m = await paying();
    const renew = async () => Number((await one<{ renew_at: number }>('SELECT renew_at FROM subscriptions WHERE account_id = $1', [m.id]))!.renew_at);
    const paidTo = await renew();
    assert.equal((await post(`/member/${m.id}/promo`, { until: until(90) })).status, 200);
    const end = Date.parse(`${until(90)}T00:00:00+09:00`) + D;
    assert.equal(await renew(), end);
    const d = (await post(`/member/${m.id}`)).json;
    assert.deepEqual([d.state, (d.nextCharge as { at: number }).at], ['promo', end]);
    assert.equal((await post(`/member/${m.id}/promo`, { until: until(0) })).status, 200);
    assert.equal(await renew(), paidTo);
    assert.equal((await post(`/member/${m.id}/promo`, { until: until(-1) })).status, 400);
    assert.equal((await post(`/member/${m.id}/promo`, {})).status, 400);

    const t = await member({ until: until(200) });
    assert.deepEqual(await a.account.svc.entitlement(t.id), { state: 'trial', until: Date.parse(`${until(200)}T00:00:00+09:00`) + D - 1 });
  });

  it('답을 못 받은 결제가 있으면 그 답부터 받고 프로모션을 준다. 첫 결제도 같다', async () => {
    const late = Date.now() - 60 * 60_000;
    for (const [status, answer] of [['active', 'paid'], ['pending', 'none']] as const) {
      const m = await member();
      const period = Date.now() - 2 * 60 * 60_000;
      const order = `${m.id}-${period.toString(36)}-0-abcd1234`;
      await a.account.db.run('UPDATE accounts SET created_at = $2 WHERE id = $1', [m.id, Date.now() - 60 * D]);
      await a.account.db.run("INSERT INTO subscriptions (account_id, plan, status, period, renew_at, pg_customer_ref, billing_key_sealed, next_charge_at) VALUES ($1, 'standard', $2, 'month', $3, $4, $5, $6)", [m.id, status, period, `cus_${m.id}`, randomBytes(40), late]);
      const wait = async (at: number) => a.account.db.run("INSERT INTO payments (order_id, account_id, mode, amount, at, status) VALUES ($1, $2, 'test', 19900, $3, 'charging') ON CONFLICT (order_id) DO UPDATE SET at = $3", [order, m.id, at]);
      await wait(Date.now());
      assert.equal((await post(`/member/${m.id}/promo`, { until: until(90) })).json.error, 'account.charge_running');
      await wait(late);
      pg.nextLookup.push(answer === 'paid' ? { state: 'paid', paymentKey: `pay_${m.id}` } : { state: 'none' });
      assert.equal((await post(`/member/${m.id}/promo`, { until: until(90) })).status, 200);
      const end = Date.parse(`${until(90)}T00:00:00+09:00`) + D;
      assert.deepEqual({ ...(await one('SELECT status, renew_at FROM subscriptions WHERE account_id = $1', [m.id])) }, { status: 'active', renew_at: end });
      assert.equal((await one<{ status: string }>('SELECT status FROM payments WHERE order_id = $1', [order]))!.status, answer === 'paid' ? 'paid' : 'failed');
    }
  });

  it('이미 쓰던 사장님을 번호로 추가해도, 그 PC에서 번호를 확인하면 쓰던 계정에 이름과 프로모션이 붙는다', async () => {
    const tag = hex();
    const old = randomUUID();
    const dev = randomUUID();
    await a.account.db.run("INSERT INTO accounts (id, email, status, created_at, pass_ci_hmac, pass_at) VALUES ($1, NULL, 'active', $2, 'name-only', $2)", [old, Date.now() - 60 * D]);
    await a.account.db.run("INSERT INTO devices (device_id, account_id, role, platform, name, sx, vx, registered_at, state) VALUES ($1, $2, 'desktop', 'windows', '사무실 PC', 'x', 'v', $3, 'active')", [dev, old, Date.now()]);
    await a.account.db.run('INSERT INTO unlock_pass_shares (device_id, account_id, sp, set_at, tag_hash) VALUES ($1, $2, $3, $4, $5)', [dev, old, 'sp', Date.now(), tag]);
    const m = await member({ name: '옛날상회', until: until(90) });
    const before = (await post('/members', { q: '', state: null, offset: 0 })).json.total as number;
    const pass = async (t: string | null) => {
      const id = hex();
      await a.account.db.run('INSERT INTO pass_checks (id_hash, txn, ci_hmac, tag_hash, verified_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6)', [sha256hex(id), hex(), a.account.svc.phoneIdOf(m.phone)!.slice(6), t, Date.now(), Date.now() + D]);
      return a.account.svc.redeemPass(id);
    };
    const r = await pass(tag);
    assert.deepEqual([r.accountId, r.created], [old, false]);
    assert.equal((await pass(null)).accountId, old, '다음부터는 번호만으로도 같은 계정');
    const found = (await post('/members', { q: m.phone, state: null, offset: 0 })).json.rows as Array<{ id: string; name: string; state: string }>;
    assert.deepEqual(found.map((x) => [x.id, x.name, x.state]), [[old, '옛날상회', 'promo']]);
    assert.equal((await post('/members', { q: '', state: null, offset: 0 })).json.total, before - 1);
    assert.equal((await post(`/member/${m.id}`)).status, 404);
    assert.ok(await one('SELECT 1 FROM accounts WHERE id = $1', [m.id]), '행은 남는다');

    const fresh = await member({ until: until(30) });
    m.phone = fresh.phone;
    assert.equal((await pass(hex())).accountId, fresh.id, '옛 계정이 없으면 추가한 계정으로 들어온다');
  });

  it('삭제는 막고 숨기기만 하고 되돌릴 수 있다', async () => {
    const m = await paying();
    await a.account.db.run("INSERT INTO sessions (token_hash, account_id, auth_method, created_at, auth_at, expires_at) VALUES ($1, $2, 'pass', $3, $3, $4)", [hex(), m.id, Date.now(), Date.now() + D]);
    assert.equal((await post(`/member/${m.id}/delete`)).status, 200);
    assert.equal((await post(`/member/${m.id}/delete`)).status, 404);
    assert.equal(await one('SELECT 1 FROM sessions WHERE account_id = $1', [m.id]), undefined);
    const list = async (state: string | null) => ((await post('/members', { q: '', state, offset: 0 })).json.rows as Array<{ id: string }>).some((x) => x.id === m.id);
    assert.deepEqual([await list(null), await list('deleted')], [false, true]);
    assert.equal((await post(`/member/${m.id}/restore`)).status, 200);
    assert.equal(await list(null), true);
    const row = await one<{ created_at: number }>('SELECT created_at FROM accounts WHERE id = $1', [m.id]);
    assert.ok(trialEnd(Number(row!.created_at)) < Date.now());
  });

  it('회원을 본 일은 기록 표에 남고 [기록] 화면에는 바꾼 일만 보인다', async () => {
    const m = await member();
    assert.equal((await post(`/member/${m.id}`)).status, 200);
    assert.deepEqual({ ...(await one("SELECT name, act FROM admin_log WHERE account_id = $1 AND act = 'view'", [m.id])) }, { name: 'ceo@example.com', act: 'view' });
    assert.ok(!((await post('/log', { offset: 0 })).json.rows as Array<{ act: string }>).some((r) => r.act === 'view'));
  });

  it('뺀 운영자는 로그인이 끊기고 비밀번호와 옛 초대가 듣지 않는다. 뒤에 새로 초대하면 다시 들어온다', async () => {
    const now = Date.now();
    const entry = (token: string, exp: number, remove?: true) => ({ name: '직원', hash: sha256hex(token), exp, ...(remove ? { remove } : {}) });
    const old = entry('a'.repeat(43), now + D);
    const spare = entry('b'.repeat(43), now + D);
    const gone = entry('c'.repeat(43), now + 60_000 + D, true);
    const back = entry('d'.repeat(43), now + 180_000 + D);
    let t = now;
    const at = (invites: Array<ReturnType<typeof entry>>) => new AdminAuth({ db: a.account.db, limits: a.account.limits, invites, now: () => t, log: async () => undefined });
    const first = at([old, spare]);
    const s = await first.setPassword('a'.repeat(43), PW, '10.9.0.1');
    const cookie = `__Secure-sax_admin=${s.token}`;
    assert.equal((await first.check(cookie, s.tab)).name, '직원');
    t = now + 120_000;
    const second = at([gone]);
    await assert.rejects(second.inviteName('c'.repeat(43), '10.9.0.1'));
    assert.deepEqual([await second.applyRemovals(), await second.applyRemovals()], [['직원'], []]);
    assert.equal(await second.inviteName('c'.repeat(43), '10.9.0.1'), '직원');
    await assert.rejects(second.setPassword('c'.repeat(43), PW, '10.9.0.1'));
    await assert.rejects(first.check(cookie, s.tab));
    await assert.rejects(first.login('직원', PW, '10.9.0.1'));
    await assert.rejects(first.setPassword('b'.repeat(43), PW, '10.9.0.1'));
    t = now + 200_000;
    await at([back]).setPassword('d'.repeat(43), PW, '10.9.0.2');
    assert.deepEqual(await second.applyRemovals(), []);
    assert.equal((await first.login('직원', PW, '10.9.0.2')).name, '직원');
  });

  it('대시보드 수와 이번 달 합계는 목록과 같다', async () => {
    const home = (await post('/home')).json as { members: number; trial: number; ended: number; paid: number; promo: number; month: { amount: number; count: number } };
    assert.equal(home.members, home.trial + home.ended + home.paid + home.promo);
    const month = until(0).slice(0, 7);
    const pay = (await post('/payments', { month })).json as { paid: number; count: number; refunded: number; test: boolean; rows: Array<{ amount: number; status: string; refund: number | null }> };
    assert.deepEqual(home.month, { amount: pay.paid, count: pay.count });
    assert.equal(pay.paid, pay.rows.filter((r) => r.status !== 'failed').reduce((s, r) => s + r.amount, 0));
    assert.equal(pay.refunded, pay.rows.filter((r) => r.status === 'refunded').reduce((s, r) => s + r.refund!, 0));
    assert.equal(pay.test, true);
  });
});
