import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { MemoryLimiter, TokenIssuer, migrate, openSqlite, type Sql } from '../services/shared/src/index.ts';
import { AccountService, MIGRATIONS_DIR, MockMailSender, MockPaymentGateway, addMonthKst, trialEnd, trialSql } from '../services/account/src/index.ts';
import { MemberInfo } from '../services/account/src/member-info.ts';
import { SmsPassProvider } from '../services/account/src/pass-sms.ts';
import { Clock, D, edKey } from './services-kit.ts';

const FROM = Date.UTC(2026, 10, 1);
const PHONE = '01012345678';

describe('회원 정보(ADR-108)', () => {
  let clock: Clock;
  let db: Sql;
  let sent: string[];
  let svc: AccountService;
  const ciKey = randomBytes(32);
  const key = randomBytes(32);
  const service = (from: number | null) =>
    new AccountService({
      db,
      mail: new MockMailSender(),
      payments: new MockPaymentGateway(),
      tokens: new TokenIssuer('k1', edKey().priv),
      pass: { provider: new SmsPassProvider({ signupsToday: async () => 0, sms: { send: async (_to, text) => void sent.push(text) }, limiter: new MemoryLimiter(clock.now), ciKey, now: clock.now }), ciKey },
      ...(from === null ? {} : { member: new MemberInfo({ key, from }) }),
      publicOrigin: 'https://account.test.invalid',
      billingReturnUrl: 'https://app.test.invalid/done',
      now: clock.now,
    });
  beforeEach(async () => {
    clock = new Clock();
    db = openSqlite();
    sent = [];
    await migrate(db, 'account', MIGRATIONS_DIR);
    svc = service(FROM);
  });
  afterEach(() => db.close());

  const field = (html: string, name: string) => new RegExp(`name="${name}" value="([^"]*)"`).exec(html.slice(html.lastIndexOf('<form')))![1]!;
  const check = async (phone: string, name: string | null, tag?: string) => {
    const s = await svc.startPass(tag);
    const txn = s.url.slice(s.url.lastIndexOf('/') + 1);
    const page = await svc.passPage(txn, 'n', s.windowKey);
    const next = await svc.passReturn({ txn, step: 'send', phone, ...(name === null ? {} : { name }) }, 'n', s.windowKey);
    if (!next.html.includes('name="code"')) return { page: page.html, next: next.html, passId: s.passId };
    const code = /인증번호 ([0-9]{6})/.exec(sent.at(-1)!)![1]!;
    const f = Object.fromEntries(['phone', 'st', 'exp'].map((k) => [k, field(next.html, k)]));
    const r = await svc.passReturn({ txn, step: 'verify', code, ...f, ...(name === null ? {} : { name: field(next.html, 'name') }) }, 'n', s.windowKey);
    assert.equal(r.status, 200);
    return { page: page.html, next: next.html, passId: s.passId };
  };
  const join = async (phone = PHONE, name: string | null = '김영수') => svc.redeemPass((await check(phone, name)).passId);
  const rows = async (t: string) => db.all<Record<string, unknown>>(`SELECT * FROM ${t}`);
  const leave = async (id: string) => {
    await db.run('UPDATE accounts SET delete_after = $2 WHERE id = $1', [id, clock.now()]);
    await svc.sweep();
  };

  it('켜기 전에는 묻지도 남기지도 않는다', async () => {
    for (const from of [null, clock.now() + D]) {
      svc = service(from);
      const phone = from === null ? PHONE : '01055556666';
      const c = await check(phone, null);
      assert.ok(!c.page.includes('name="name"') && !c.page.includes('동의'));
      const { accountId } = await svc.redeemPass(c.passId);
      assert.equal(await svc.collectsBusiness(accountId), false);
      await svc.addBusiness(accountId, '1234500001');
      assert.equal(await svc.contactOf(accountId), null);
      await leave(accountId);
    }
    for (const t of ['member_info', 'member_businesses', 'payer_archive', 'left_phones', 'accounts']) assert.deepEqual(await rows(t), [], t);
  });

  it('이름과 번호를 동의받아 남기되 번호는 암호화하고, 이름이 없으면 문자를 보내지 않는다', async () => {
    assert.match((await check(PHONE, '')).next, /이름을 확인해 주세요/);
    assert.equal(sent.length, 0);
    const { accountId } = await join();
    assert.deepEqual(await svc.contactOf(accountId), { name: '김영수', phone: PHONE });
    const sealed = (await rows('member_info'))[0]!.phone_sealed as Buffer;
    assert.ok(!Buffer.from(sealed).includes(PHONE));
    assert.deepEqual((await rows('consents')).map((r) => r.version), ['member-info-1']);
    assert.deepEqual(await rows('pass_checks').then((r) => r.filter((x) => x.phone_sealed !== null)), []);
  });

  it('이미 있던 회원은 게시 30일 뒤부터 모은다', async () => {
    svc = service(null);
    const { accountId } = await join(PHONE, null);
    svc = service(clock.now() + D);
    clock.advance(2 * D);
    await join();
    assert.equal(await svc.contactOf(accountId), null);
    clock.advance(30 * D);
    await join();
    assert.deepEqual(await svc.contactOf(accountId), { name: '김영수', phone: PHONE });
  });

  it('탈퇴 뒤 같은 번호로 다시 가입하면 체험이 처음 가입한 날부터이고, 1년이 지나면 새로 준다', async () => {
    const joined = clock.now();
    const first = (await join()).accountId;
    clock.advance(40 * D);
    await leave(first);
    const again = (await join()).accountId;
    assert.notEqual(again, first);
    assert.equal((await svc.entitlement(again)).state, 'none');
    assert.equal(Number((await db.one<{ trial_until: number }>('SELECT trial_until FROM accounts WHERE id = $1', [again]))!.trial_until), trialEnd(joined));
    await db.run('DELETE FROM accounts');
    clock.advance(366 * D);
    assert.equal((await svc.entitlement((await join()).accountId)).state, 'trial');
  });

  it('떠나면 모두 지우고, 결제한 회원 것만 마지막 결제 5년까지 따로 둔다', async () => {
    const paid = (await join()).accountId;
    const free = (await join('01055556666', '이순자')).accountId;
    for (const id of [paid, free]) await svc.addBusiness(id, '1234500001');
    const at = clock.now();
    await db.run("INSERT INTO payments (order_id, account_id, mode, amount, at, status) VALUES ('o1', $1, 'live', 19900, $2, 'paid'), ('o2', $3, 'test', 19900, $2, 'paid')", [paid, at, free]);
    clock.advance(D);
    await leave(paid);
    await leave(free);
    assert.deepEqual([await rows('member_info'), await rows('member_businesses')], [[], []]);
    const kept = await rows('payer_archive');
    assert.deepEqual(kept.map((r) => [r.account_id, r.name, r.reg_nos, Number(r.until)]), [[paid, '김영수', '1234500001', new Date(at).setUTCFullYear(2031)]]);
    assert.equal(svc.openPhone(paid, kept[0]!.phone_sealed as Buffer), PHONE);
    clock.t = Number(kept[0]!.until);
    await svc.sweep();
    assert.deepEqual([await rows('payer_archive'), await rows('left_phones')], [[], []]);
  });

  it('번호를 바꾸면 새 번호로 같은 계정에 들어오고, 옛 번호는 체험을 새로 받지 못한다', async () => {
    const me = await join();
    const next = '01099998888';
    await svc.changePhone(me.accountId, (await check(next, '김영수')).passId);
    await assert.rejects(svc.session(`Bearer ${me.session}`), /unauthorized/);
    assert.deepEqual(await svc.contactOf(me.accountId), { name: '김영수', phone: next });
    assert.equal((await join(next)).accountId, me.accountId);
    clock.advance(40 * D);
    const old = await join();
    assert.notEqual(old.accountId, me.accountId);
    assert.equal((await svc.entitlement(old.accountId)).state, 'none');
    await db.run("INSERT INTO devices (device_id, account_id, role, platform, name, sx, vx, registered_at, state) VALUES ('d', $1, 'desktop', 'windows', 'PC', 'x', 'v', 1, 'active')", [old.accountId]);
    await assert.rejects(svc.changePhone(me.accountId, (await check(PHONE, '김영수')).passId), /phone_taken/);
  });

  it('SQL로 센 체험 끝은 trialEnd와 같다(말일 포함)', async () => {
    const times = Array.from({ length: 1500 }, (_, i) => Date.UTC(2026, 0, 1, 14, 59, 59, 999) + Math.floor(i / 2) * D + (i % 2));
    for (const [i, t] of times.entries()) await db.run("INSERT INTO accounts (id, email, status, created_at) VALUES ($1, NULL, 'active', $2)", [String(i), t]);
    for (const r of await db.all<{ created_at: number; t: number }>(`SELECT a.created_at, ${trialSql(db.dialect)} AS t FROM accounts a`)) assert.equal(Number(r.t), addMonthKst(Number(r.created_at)));
  });
});
