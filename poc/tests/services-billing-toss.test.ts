import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { InternalClient, Logger, TokenIssuer, TokenVerifier, createServer, ed25519RawPublic, listen, migrate, openSqlite, type Sql } from '../services/shared/src/index.ts';
import { AccountService, type AccountDeps, BILLING, MIGRATIONS_DIR, MockBillingGateway, MockMailSender, TossPaymentGateway, accountRouter, addMonthKst, buildAccount, tossEndpointAllowed, type LookupResult, type UsedDays } from '../services/account/src/index.ts';
import { kstDateLabel } from '../services/account/src/pg-toss.ts';
import { Clock, D, H, client, edKey, internalAuth } from './services-kit.ts';
import { MockPassProvider, type PassProvider } from '../services/account/src/pass.ts';
import { SmsPassProvider, reviewLoginHash } from '../services/account/src/pass-sms.ts';
import { SolapiSms } from '../services/account/src/sms-solapi.ts';
import { MemberInfo } from '../services/account/src/member-info.ts';
import { MemoryLimiter } from '../services/shared/src/limits.ts';
import { passChecked } from './services-stack.ts';

const ORIGIN = 'https://account.test.invalid';

interface Env {
  clock: Clock;
  db: Sql;
  mail: MockMailSender;
  pg: MockBillingGateway;
  svc: AccountService;
  server: Server;
  url: string;
  req: ReturnType<typeof client>;
  events: string[];
  flush: () => Promise<void>;
}

async function start(o: { pass?: PassProvider; usedDays?: UsedDays; deps?: Partial<AccountDeps> } = {}): Promise<Env> {
  const clock = new Clock();
  const db = openSqlite();
  await migrate(db, 'account', MIGRATIONS_DIR);
  const mail = new MockMailSender();
  const pg = new MockBillingGateway(ORIGIN);
  const signKey = edKey().priv;
  const events: string[] = [];
  const deferred: Array<() => Promise<void>> = [];
  const svc = new AccountService({
    db,
    mail,
    payments: pg,
    billingKeySealKey: randomBytes(32),
    usedDays: o.usedDays,
    tokens: new TokenIssuer('k1', signKey),
    pass: { provider: o.pass ?? new MockPassProvider(), ciKey: randomBytes(32) },
    publicOrigin: ORIGIN,
    billingReturnUrl: 'https://app.test.invalid/billing/done',
    onEvent: (n) => void events.push(n),
    defer: (t) => void deferred.push(t),
    now: clock.now,
    ...o.deps,
  });
  const router = accountRouter({ svc, verifier: new TokenVerifier({ k1: ed25519RawPublic(signKey) }), publicOrigin: ORIGIN, internal: internalAuth() });
  const server = createServer(router, { logger: new Logger('account', () => undefined, clock.now) });
  const url = await listen(server);
  return { clock, db, mail, pg, svc, server, url, req: client(url), events, flush: async () => { while (deferred.length) await deferred.shift()!(); } };
}

const bearer = (s: string) => ({ authorization: `Bearer ${s}` });

async function login(e: Env, email: string, o: { trial?: boolean } = {}): Promise<string> {
  const v = await e.req('POST', '/v1/pass/redeem', { body: { passId: await passChecked(e.svc, email) } });
  const { accountId } = await e.svc.session(`Bearer ${v.json.session as string}`);
  await e.db.run('UPDATE accounts SET email = $1 WHERE id = $2', [email, accountId]);
  if (!o.trial) await e.db.run('UPDATE accounts SET created_at = $2 WHERE email = $1 AND created_at > $2', [email, e.clock.now() - 40 * D]);
  return v.json.session as string;
}

async function subscribe(e: Env, s: string, authKey = 'auth_ok'): Promise<{ ref: string; done: Awaited<ReturnType<Env['req']>> }> {
  const c = await e.req('POST', '/v1/billing/checkout', { headers: bearer(s) });
  assert.equal(c.status, 200, c.text);
  const url = new URL(c.json.checkoutUrl as string);
  assert.equal(url.origin + url.pathname, `${ORIGIN}/v1/billing/card`);
  const ref = url.searchParams.get('ref')!;
  const page = await e.req('GET', `/v1/billing/card?ref=${ref}`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type')!, /^text\/html/);
  assert.match(page.headers.get('content-security-policy')!, /default-src 'none'/);
  assert.ok(page.text.includes(`data-success="${ORIGIN}/v1/billing/card/success"`));
  const done = await e.req('GET', `/v1/billing/card/success?customerKey=${ref}&authKey=${authKey}`);
  return { ref, done };
}

const sub = async (e: Env, s: string) => (await e.req('GET', '/v1/billing/subscription', { headers: bearer(s) })).json.subscription as Record<string, unknown>;
const st = async (e: Env, ref: string) => {
  const r = await e.db.one<{ status: string; renew_at: number | null }>('SELECT status, renew_at FROM subscriptions WHERE pg_customer_ref = $1', [ref]);
  return { status: r!.status, renewAt: r!.renew_at === null ? null : Number(r!.renew_at) };
};

describe('카드 정기결제(빌링키 PG)', () => {
  let e: Env;
  beforeEach(async () => (e = await start()));
  afterEach(() => e.server.close());

  it('카드 등록 → 첫 달 19,900원 청구 → active, 한 달 뒤 갱신일. 빌링키는 봉인 저장(평문 없음)', async () => {
    const s = await login(e, 'toss@example.com');
    const t0 = e.clock.now();
    const { ref, done } = await subscribe(e, s);
    assert.equal(done.status, 200, done.text);
    assert.ok(done.text.includes('구독을 시작했어요'));
    assert.ok(done.text.includes('https://app.test.invalid/billing/done'));
    assert.deepEqual((await sub(e, s)), { plan: 'standard', status: 'active', renewAt: addMonthKst(t0), amountKrw: 19900, period: 'month', refund: { amountKrw: 19900, refundableUntil: t0 + 7 * D } });
    assert.equal(e.pg.charges.length, 1);
    assert.equal(e.pg.charges[0]!.amountKrw, 19900);
    assert.deepEqual((await e.req('GET', '/v1/me', { headers: bearer(s) })).json.consents, ['terms-2026-12-21']);
    assert.equal(e.pg.charges[0]!.customerKey, ref);
    assert.match(e.pg.charges[0]!.orderId, /^[A-Za-z0-9_-]{6,64}$/);
    const row = await e.db.one<{ billing_key_sealed: Buffer }>('SELECT billing_key_sealed FROM subscriptions WHERE pg_customer_ref = $1', [ref]);
    assert.ok(!Buffer.from(row!.billing_key_sealed).toString('latin1').includes('bk_'));
    const again = await e.req('GET', `/v1/billing/card/success?customerKey=${ref}&authKey=auth_ok`);
    assert.ok(again.text.includes('구독 중이에요'));
    assert.equal(e.pg.charges.length, 1);
    assert.equal((await e.req('GET', `/v1/billing/card?ref=${ref}`)).status, 404);

    e.clock.advance(20 * D);
    assert.deepEqual(await e.svc.chargeDue(), { paid: 0, declined: 0, uncertain: 0 });
    e.clock.t = addMonthKst(t0) + H;
    assert.deepEqual(await e.svc.chargeDue(), { paid: 1, declined: 0, uncertain: 0 });
    assert.equal((await st(e, ref)).renewAt, addMonthKst(addMonthKst(t0)));
    assert.deepEqual(await e.svc.chargeDue(), { paid: 0, declined: 0, uncertain: 0 });
    assert.equal(e.pg.charges.length, 2);
    assert.notEqual(e.pg.charges[0]!.orderId, e.pg.charges[1]!.orderId);

    await e.svc.cancelSubscription({ accountId: (await e.db.one<{ account_id: string }>('SELECT account_id FROM subscriptions WHERE pg_customer_ref = $1', [ref]))!.account_id });
    const after = await st(e, ref);
    assert.deepEqual([after.status, after.renewAt], ['canceled', addMonthKst(addMonthKst(t0))]);
    e.clock.advance(40 * D);
    assert.deepEqual(await e.svc.chargeDue(), { paid: 0, declined: 0, uncertain: 0 });
    const r = await e.db.one<{ billing_key_sealed: Buffer | null }>('SELECT billing_key_sealed FROM subscriptions WHERE pg_customer_ref = $1', [ref]);
    assert.equal(r!.billing_key_sealed, null);
  });

  const settle = async (...answers: LookupResult[]) => {
    e.clock.advance(BILLING.chargeLeaseMs + 1);
    e.pg.nextLookup.push(...answers);
    await e.svc.runCharges(Infinity);
  };

  it('결과를 모르면(네트워크·5xx) 주문번호로 물어 끝낸다: 답을 알기 전에는 다시 청구하지 않는다. 토스에 없는 주문이면 같은 주문번호를 새 멱등키로, 된 결제면 그대로', async () => {
    const s = await login(e, 'uncertain@example.com');
    e.pg.next.push({ ok: false, uncertain: true, code: 'FAILED_INTERNAL_SYSTEM_PROCESSING' });
    const { ref, done } = await subscribe(e, s);
    assert.equal(done.status, 202);
    assert.equal((await st(e, ref)).status, 'pending');
    assert.equal((await sub(e, s)).checking, true);
    await e.svc.runCharges(Infinity);
    await settle({ state: 'uncertain', code: 'network' });
    await settle({ state: 'none' });
    assert.equal(e.pg.charges.length, 1);
    await settle();
    assert.equal((await st(e, ref)).status, 'active');
    assert.ok(!('checking' in (await sub(e, s))));
    assert.deepEqual([new Set(e.pg.charges.map((c) => c.orderId)).size, new Set(e.pg.charges.map((c) => c.idempotencyKey)).size], [1, 2]);

    const due = (await st(e, ref)).renewAt as number;
    e.clock.t = due + 1;
    e.pg.next.push({ ok: false, uncertain: true, code: 'FAILED_INTERNAL_SYSTEM_PROCESSING' });
    await e.svc.runCharges(Infinity);
    await settle({ state: 'paid', paymentKey: 'pay_despite_500' });
    await settle();
    assert.equal(e.pg.charges.length, 3);
    assert.deepEqual(await st(e, ref), { status: 'active', renewAt: addMonthKst(due) });
  });

  it('답을 못 받은 청구가 거절이었으면 거절로 다룬다: 첫 결제는 그 카드로 다시 청구하지 않고, 갱신은 past_due로 하루 뒤 새 주문번호', async () => {
    const first = await login(e, 'lostfirst@example.com');
    e.pg.next.push({ ok: false, uncertain: true, code: 'network' });
    const { ref } = await subscribe(e, first);
    await settle({ state: 'declined', code: 'ABORTED' });
    e.clock.advance(2 * D);
    await e.svc.runCharges(Infinity);
    assert.deepEqual([(await st(e, ref)).status, e.pg.charges.length], ['pending', 1]);

    const { ref: ref2 } = await subscribe(e, await login(e, 'lostrenewal@example.com'));
    e.clock.t = ((await st(e, ref2)).renewAt as number) + 1;
    e.pg.next.push({ ok: false, uncertain: true, code: 'network' });
    await e.svc.runCharges(Infinity);
    await settle({ state: 'declined', code: 'ABORTED' });
    assert.equal((await st(e, ref2)).status, 'past_due');
    await settle();
    assert.equal(e.pg.charges.length, 3);
    e.clock.advance(BILLING.retryAfterMs);
    await e.svc.runCharges(Infinity);
    assert.equal((await st(e, ref2)).status, 'active');
    assert.notEqual(e.pg.charges[2]!.orderId, e.pg.charges[3]!.orderId);

    e.clock.t = ((await st(e, ref2)).renewAt as number) + 1;
    e.pg.next.push(...['LIMIT', 'LIMIT', 'network'].map((code) => ({ ok: false as const, uncertain: code === 'network', code })));
    for (let i = 0; i < 3; i++, e.clock.advance(BILLING.retryAfterMs)) await e.svc.runCharges(Infinity);
    e.pg.nextLookup.push({ state: 'declined', code: 'ABORTED' });
    assert.equal((await e.svc.billingCardPage(ref2, 'n')).status, 404);
    assert.equal((await st(e, ref2)).status, 'canceled');
  });

  it('답을 못 받은 결제는 해지한 뒤에도 주문번호로 물어 기록에 남기고 환불할 수 있다', async () => {
    const s = await login(e, 'lost@example.com');
    const { accountId } = await e.svc.session(`Bearer ${s}`);
    const { ref } = await subscribe(e, s);
    const due = (await st(e, ref)).renewAt as number;
    e.clock.t = due + 1;
    e.pg.next.push({ ok: false, uncertain: true, code: 'network' });
    assert.equal((await e.svc.chargeDue()).uncertain, 1);
    const orderId = e.pg.charges.at(-1)!.orderId;
    await e.svc.cancelSubscription({ accountId });
    await e.svc.runCharges(Infinity);
    assert.deepEqual(e.pg.lookups, [], '아직 답을 기다리는 동안에는 묻지 않는다');
    e.clock.advance(BILLING.chargeLeaseMs + 1);
    e.pg.nextLookup.push({ state: 'uncertain', code: 'network' });
    await e.svc.runCharges(Infinity);
    e.pg.nextLookup.push({ state: 'paid', paymentKey: 'pay_late' });
    await e.svc.runCharges(Infinity);
    assert.deepEqual(e.pg.lookups, [orderId, orderId]);
    assert.deepEqual([(await st(e, ref)).status, (await st(e, ref)).renewAt], ['canceled', addMonthKst(due)]);
    assert.deepEqual(await e.svc.refundPayment(orderId, { reason: '시험' }), { amountKrw: 19900, state: 'refunded' });
  });

  it('첫 결제의 답을 모르는 동안 카드를 다시 등록해도 청구하지 않고, 됐으면 그 결제로 구독을 시작한다', async () => {
    const s = await login(e, 'twice@example.com');
    const t0 = e.clock.now();
    e.pg.next.push({ ok: false, uncertain: true, code: 'network' });
    const { ref } = await subscribe(e, s);
    const again = () => e.req('GET', `/v1/billing/card/success?customerKey=${ref}&authKey=auth_2`);
    e.clock.advance(60_000);
    assert.deepEqual([(await again()).status, (await e.req('GET', `/v1/billing/card?ref=${ref}`)).status], [202, 202]);
    e.clock.advance(20 * 60_000);
    e.pg.nextLookup.push({ state: 'uncertain', code: 'network' }, { state: 'paid', paymentKey: 'pay_first' });
    assert.equal((await again()).status, 202);
    assert.ok((await again()).text.includes('구독 중이에요'));
    assert.deepEqual(await st(e, ref), { status: 'active', renewAt: addMonthKst(t0) });
    assert.equal(e.pg.charges.length, 1);
  });

  it('첫 결제가 안 된 것으로 밝혀지면 새 카드로 한 번만 청구한다. 카드를 넣는 사이 다시 청구가 나갔으면 기다린다', async () => {
    const s = await login(e, 'none@example.com');
    e.pg.next.push({ ok: false, uncertain: true, code: 'network' });
    const { ref } = await subscribe(e, s);
    e.clock.advance(20 * 60_000);
    const issue = e.pg.billing.issueBillingKey;
    e.pg.billing.issueBillingKey = async (o) => {
      e.pg.next.push({ ok: false, uncertain: true, code: 'network' });
      await e.svc.chargeDue();
      return issue(o);
    };
    const again = () => e.req('GET', `/v1/billing/card/success?customerKey=${ref}&authKey=auth_2`);
    assert.equal((await again()).status, 202);
    assert.equal(new Set(e.pg.charges.map((c) => c.orderId)).size, 1);
    e.pg.billing.issueBillingKey = issue;
    e.clock.advance(20 * 60_000);
    assert.ok((await again()).text.includes('구독을 시작했어요'));
    assert.deepEqual((await e.db.all<{ status: string }>('SELECT status FROM payments ORDER BY status')).map((p) => p.status), ['failed', 'paid']);
  });

  it('시험 키 때 답을 못 받은 청구는 실결제로 바꾼 뒤의 구독과 프로모션을 막지 않는다', async () => {
    const s = await login(e, 'mode@example.com');
    const { accountId } = await e.svc.session(`Bearer ${s}`);
    e.pg.next.push({ ok: false, uncertain: true, code: 'network' });
    await subscribe(e, s);
    await e.svc.cancelSubscription({ accountId });
    Object.assign(e.pg.billing, { mode: 'live' });
    assert.equal(await e.db.tx((q) => e.svc.setPromo(q, accountId, e.clock.now() + 1)), true);
    e.clock.advance(60_000);
    const { ref, done } = await subscribe(e, s);
    assert.ok(done.text.includes('구독을 시작했어요'), done.text);
    assert.equal((await st(e, ref)).status, 'active');
    assert.deepEqual((await e.db.all<{ mode: string; status: string }>('SELECT mode, status FROM payments ORDER BY mode')).map((p) => [p.mode, p.status]), [['live', 'paid'], ['test', 'charging']]);
    await e.svc.refundSubscription({ accountId });
    assert.deepEqual(await st(e, ref), { status: 'canceled', renewAt: e.clock.now() });
  });

  it('해지하고 다시 구독하면 이미 낸 기간이 끝난 뒤에 청구한다. 답을 못 받은 갱신 결제도 같다', async () => {
    const s = await login(e, 'back@example.com');
    const { accountId } = await e.svc.session(`Bearer ${s}`);
    const { ref } = await subscribe(e, s);
    const due = (await st(e, ref)).renewAt as number;
    await e.svc.cancelSubscription({ accountId });
    const second = await subscribe(e, s);
    assert.ok(second.done.text.includes(`${kstDateLabel(due).slice(6)}부터 매월 19,900원이 결제돼요.`), second.done.text);
    assert.deepEqual(await st(e, second.ref), { status: 'active', renewAt: due });
    assert.equal(e.pg.charges.length, 1);

    e.clock.t = due + 1;
    e.pg.next.push({ ok: false, uncertain: true, code: 'network' });
    assert.equal((await e.svc.chargeDue()).uncertain, 1);
    await e.svc.cancelSubscription({ accountId });
    const { checkoutUrl } = await e.svc.checkout({ accountId });
    const third = new URL(checkoutUrl).searchParams.get('ref')!;
    const card = () => e.req('GET', `/v1/billing/card/success?customerKey=${third}&authKey=auth_3`);
    assert.equal((await card()).status, 202);
    e.clock.advance(20 * 60_000);
    e.pg.nextLookup.push({ state: 'paid', paymentKey: 'pay_renewal' });
    assert.ok((await card()).text.includes('카드를 등록했어요'));
    assert.deepEqual(await st(e, third), { status: 'active', renewAt: addMonthKst(due) });
    assert.equal(e.pg.charges.length, 2);
    e.clock.t = addMonthKst(due) + 1;
    assert.equal((await e.svc.chargeDue()).paid, 1);
  });

  it('첫 결제 거절: 빌링키를 지우고 자동 재시도하지 않는다. 다른 카드로 다시 등록하면 새 주문번호', async () => {
    const s = await login(e, 'declined@example.com');
    e.pg.next.push({ ok: false, uncertain: false, code: 'REJECT_CARD_COMPANY' });
    const { ref, done } = await subscribe(e, s);
    assert.equal(done.status, 402);
    assert.equal((await st(e, ref)).status, 'pending');
    const n = e.pg.charges.length;
    e.clock.advance(2 * D);
    await e.svc.chargeDue();
    assert.equal(e.pg.charges.length, n);
    const declinedOrder = e.pg.charges.at(-1)!.orderId;
    const again = await e.req('GET', `/v1/billing/card/success?customerKey=${ref}&authKey=auth_2`);
    assert.equal(again.status, 200);
    assert.notEqual(e.pg.charges.at(-1)!.orderId, declinedOrder);
    assert.equal((await st(e, ref)).status, 'active');
  });

  it('갱신 실패: past_due → 하루 뒤 재시도, 세 번 실패하면 해지', async () => {
    const s = await login(e, 'pastdue@example.com');
    const { ref } = await subscribe(e, s);
    const due = (await st(e, ref)).renewAt as number;
    e.clock.t = due + 1;
    for (let i = 0; i < 3; i++) e.pg.next.push({ ok: false, uncertain: false, code: 'EXCEED_MAX_AMOUNT' });
    assert.equal((await e.svc.chargeDue()).declined, 1);
    assert.equal((await st(e, ref)).status, 'past_due');
    await e.svc.chargeDue();
    assert.equal(e.pg.charges.filter((c) => c.customerKey === ref).length, 2);
    e.clock.advance(BILLING.retryAfterMs + 1);
    await e.svc.chargeDue();
    e.clock.advance(BILLING.retryAfterMs + 1);
    await e.svc.chargeDue();
    assert.equal((await st(e, ref)).status, 'canceled');
    assert.ok(e.events.includes('account.billing_canceled_after_failures'));
    assert.equal(e.pg.charges.filter((c) => c.customerKey === ref).length, 4);
  });

  it('연체 중 새 카드 등록은 밀린 기간을 바로 청구해 active', async () => {
    const s = await login(e, 'recard@example.com');
    const { ref } = await subscribe(e, s);
    const due = (await st(e, ref)).renewAt as number;
    e.clock.t = due + 1;
    e.pg.next.push({ ok: false, uncertain: false, code: 'INVALID_CARD_EXPIRATION' });
    await e.svc.chargeDue();
    assert.equal((await st(e, ref)).status, 'past_due');
    const declinedOrder = e.pg.charges.at(-1)!.orderId;
    const s2 = await login(e, 'recard@example.com');
    const { done } = await subscribe(e, s2, 'auth_new');
    assert.equal(done.status, 200);
    assert.deepEqual([(await st(e, ref)).status, (await st(e, ref)).renewAt], ['active', addMonthKst(due)]);
    assert.notEqual(e.pg.charges.at(-1)!.orderId, declinedOrder);
  });

  it('창·돌아옴 입력 검증: 모르는 참조·잘못된 authKey·발급 실패는 고정 문구, 실패 코드는 이벤트 이름에만', async () => {
    assert.equal((await e.req('GET', '/v1/billing/card?ref=cus_nope')).status, 404);
    assert.equal((await e.req('GET', '/v1/billing/card/success?customerKey=cus_nope&authKey=x')).status, 400);
    const s = await login(e, 'bad@example.com');
    const { done } = await subscribe(e, s, 'bad');
    assert.equal(done.status, 400);
    const f = await e.req('GET', '/v1/billing/card/fail?code=PAY_PROCESS_CANCELED&message=%3Cscript%3E');
    assert.ok(f.text.includes('카드 등록을 취소했어요'));
    assert.ok(!f.text.includes('<script>'));
    assert.ok(e.events.includes('account.billing_card_fail.PAY_PROCESS_CANCELED'));
    assert.equal((await e.req('POST', '/v1/billing/webhook', { raw: '{}' })).json.error, 'account.billing_signature_invalid');
  });
});

describe('청약철회 환불·유료 기능 권리(체험 1달)', () => {
  let e: Env;
  let usedDays: UsedDays;
  beforeEach(async () => {
    usedDays = async () => 0;
    e = await start({ usedDays: (id, since) => usedDays(id, since) });
  });
  afterEach(() => e.server.close());

  const accountOf = async (ref: string) => (await e.db.one<{ account_id: string }>('SELECT account_id FROM subscriptions WHERE pg_customer_ref = $1', [ref]))!.account_id;
  const session = async (ref: string) => ({ accountId: await accountOf(ref) });

  it('탈퇴 요청: 구독을 끝내고 저장한 빌링키를 바로 지운다(행 삭제는 7일 유예 뒤), 그 뒤 청구 없음', async () => {
    const s = await login(e, 'leave@example.com');
    const { ref } = await subscribe(e, s);
    const n = e.pg.charges.length;
    assert.equal((await e.req('POST', '/v1/account/delete-request', { headers: bearer(s) })).status, 202);
    const r = await e.db.one<{ status: string; billing_key_sealed: Buffer | null }>('SELECT status, billing_key_sealed FROM subscriptions WHERE pg_customer_ref = $1', [ref]);
    assert.deepEqual([r!.status, r!.billing_key_sealed], ['canceled', null]);
    e.clock.advance(40 * D);
    await e.svc.chargeDue();
    assert.equal(e.pg.charges.length, n);
  });

  it('탈퇴 요청이 중간에 끊기면 아무것도 바뀌지 않고, 다시 누르면 구독까지 끝난다', async () => {
    const { ref } = await subscribe(e, await login(e, 'cut@example.com'));
    const { accountId } = await session(ref);
    await e.db.run("CREATE TRIGGER cut BEFORE UPDATE ON subscriptions BEGIN SELECT RAISE(ABORT, 'cut'); END");
    await assert.rejects(e.svc.requestAccountDelete(accountId));
    assert.equal((await e.svc.accountDeletion(accountId)).deleteAfter, null);
    await e.db.run('DROP TRIGGER cut');
    await e.svc.requestAccountDelete(accountId);
    assert.equal((await st(e, ref)).status, 'canceled');
  });

  it('탈퇴를 기다리는 동안 다시 구독하면 탈퇴를 거둔다: 체험이 끝났으면 첫 결제가 됐을 때, 남았으면 카드를 등록했을 때', async () => {
    for (const trial of [false, true]) {
      const s = await login(e, `back${trial}@example.com`, { trial });
      const { accountId } = await e.svc.session(`Bearer ${s}`);
      await e.svc.requestAccountDelete(accountId);
      e.clock.advance(60_000);
      const { ref } = await subscribe(e, s);
      assert.equal((await e.svc.accountDeletion(accountId)).deleteAfter, null);
      e.clock.advance(8 * D);
      await e.svc.sweep();
      assert.equal((await st(e, ref)).status, 'active');
    }
    assert.equal(e.pg.charges.length, 1);
  });

  it('첫 결제가 거절되거나 답을 모르거나, 나가 있던 갱신 결제가 됐다고 밝혀진 것으로는 탈퇴를 거두지 않는다. 첫 결제를 다시 보내거나 답을 기다리는 동안에는 계정을 지우지 않는다', async () => {
    const leaving = async (email: string) => {
      const s = await login(e, email);
      const { accountId } = await e.svc.session(`Bearer ${s}`);
      return { s, accountId, after: () => e.svc.accountDeletion(accountId).then((r) => r.deleteAfter) };
    };
    const refused = await leaving('refused@example.com');
    const at = (await e.svc.requestAccountDelete(refused.accountId)).deleteAfter;
    e.clock.advance(60_000);
    e.pg.next.push({ ok: false, uncertain: false, code: 'REJECT_CARD_COMPANY' });
    await subscribe(e, refused.s);
    assert.equal(await refused.after(), at);

    const renewing = await leaving('renewing@example.com');
    const { ref } = await subscribe(e, renewing.s);
    e.clock.t = (await st(e, ref)).renewAt! + 1;
    e.pg.cancel = async () => {
      e.clock.advance(1000);
      e.pg.next.push({ ok: false, uncertain: true, code: 'network' });
      await e.svc.chargeDue();
    };
    const left = (await e.svc.requestAccountDelete(renewing.accountId)).deleteAfter;
    e.pg.cancel = async () => {};
    e.clock.advance(BILLING.chargeLeaseMs + 1);
    e.pg.nextLookup.push({ state: 'paid', paymentKey: 'pay_renewal' });
    await e.svc.runCharges(Infinity);
    assert.equal(await renewing.after(), left);

    const waiting = async (email: string) => {
      const w = await leaving(email);
      const due = (await e.svc.requestAccountDelete(w.accountId)).deleteAfter;
      e.clock.t = due - 1;
      e.pg.next.push({ ok: false, uncertain: true, code: 'network' });
      const { ref } = await subscribe(e, await login(e, email));
      assert.equal(await w.after(), due);
      e.clock.advance(H);
      return { ...w, state: async () => [await w.after(), (await st(e, ref)).status] };
    };
    const lost = await waiting('lost@example.com');
    await e.svc.settleCharges();
    await e.svc.sweep();
    await e.svc.runCharges(Infinity);
    assert.deepEqual(await lost.state(), [null, 'active']);

    const stopped = await waiting('stopped@example.com');
    await e.svc.cancelSubscription({ accountId: stopped.accountId });
    await e.svc.sweep();
    e.pg.nextLookup.push({ state: 'paid', paymentKey: 'pay_stopped' });
    await e.svc.runCharges(Infinity);
    await e.svc.sweep();
    assert.deepEqual(await stopped.state(), [null, 'canceled']);
    assert.deepEqual(await e.db.all("SELECT email FROM accounts WHERE email IN ('refused@example.com', 'renewing@example.com')"), []);
  });

  it('카드를 등록하는 순간에 준 프로모션도 첫 결제를 그 뒤로 미룬다', async () => {
    const s = await login(e, 'promo-now@example.com');
    const { accountId } = await e.svc.session(`Bearer ${s}`);
    const until = e.clock.now() + 60 * D;
    const tx = e.db.tx.bind(e.db);
    let promo = 0;
    e.db.tx = async (fn) => {
      if (!promo && (await e.db.one("SELECT 1 FROM subscriptions WHERE account_id = $1 AND status = 'pending'", [accountId])) && ++promo) await tx((q) => e.svc.setPromo(q, accountId, until));
      return tx(fn);
    };
    const { ref } = await subscribe(e, s);
    assert.equal(e.pg.charges.length, 0);
    assert.deepEqual(await st(e, ref), { status: 'active', renewAt: until });
  });

  it('결제 당일 철회는 전액, 구독은 바로 끝나고 접수 메일. 같은 결제를 두 번 환불하지 않는다', async () => {
    const s = await login(e, 'refund@example.com');
    const { ref } = await subscribe(e, s);
    const sub0 = (await e.req('GET', '/v1/billing/subscription', { headers: bearer(s) })).json.subscription as { refund: { amountKrw: number; refundableUntil: number } };
    assert.equal(sub0.refund.amountKrw, 19900);
    assert.equal(sub0.refund.refundableUntil, e.clock.now() + 7 * D);
    const r = await e.req('POST', '/v1/billing/refund', { headers: bearer(s) });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.amountKrw, 19900);
    assert.equal(e.pg.refunds.length, 1);
    assert.equal(e.pg.refunds[0]!.paymentKey, `pay_${e.pg.charges[0]!.orderId}`);
    assert.deepEqual(await st(e, ref), { status: 'canceled', renewAt: e.clock.now() });
    assert.equal((await e.req('POST', '/v1/billing/refund', { headers: bearer(s) })).json.error, 'account.refund_unavailable');
    await e.flush();
    await e.svc.drainNotices();
    assert.ok(e.mail.outbox.some((m) => m.to === 'refund@example.com' && m.kind === 'subscription_refunded'));
  });

  it('쓰지 않았으면 며칠이 지나도 전액, 썼으면 쓴 날만큼만 빼고, 7일이 지나면 철회할 수 없다', async () => {
    const s = await login(e, 'unused@example.com');
    const { ref } = await subscribe(e, s);
    e.clock.advance(6 * D);
    assert.deepEqual(await e.svc.refundSubscription(await session(ref)), { amountKrw: 19900, state: 'refunded' });

    const s2 = await login(e, 'prorate@example.com');
    const paidAt = e.clock.now();
    const { ref: ref2 } = await subscribe(e, s2);
    const periodDays = Math.round(((await st(e, ref2)).renewAt! - paidAt) / D);
    const asked: Array<[string, number]> = [];
    usedDays = async (id, since) => (asked.push([id, since]), 2);
    e.clock.advance(5 * D);
    assert.equal((await e.svc.refundSubscription(await session(ref2))).amountKrw, 19900 - Math.ceil((19900 * 2) / periodDays));
    assert.deepEqual(asked, [[await accountOf(ref2), paidAt]]);

    const s3 = await login(e, 'late@example.com');
    const { ref: ref3 } = await subscribe(e, s3);
    e.clock.advance(7 * D);
    await assert.rejects(e.svc.refundSubscription(await session(ref3)), /account.refund_unavailable/);
  });

  it('답을 못 받은 환불은 돌려줬는지 먼저 묻고, 아니면 5분이 지난 뒤 새 멱등키로 다시 청한다. 그사이 더 써도 금액은 처음 정한 그대로다', async () => {
    const s = await login(e, 'unsure@example.com');
    const paidAt = e.clock.now();
    const { ref } = await subscribe(e, s);
    e.clock.advance(3 * D);
    e.pg.nextRefund.push({ ok: false, uncertain: true, code: 'network' });
    const r = await e.req('POST', '/v1/billing/refund', { headers: bearer(await login(e, 'unsure@example.com')) });
    assert.deepEqual([r.status, r.json], [202, { amountKrw: 19900 }]);
    assert.equal((await st(e, ref)).status, 'active');
    usedDays = async () => 1;
    assert.deepEqual((await e.svc.subscription(await session(ref)))!.refund, { refundableUntil: paidAt + 7 * D, amountKrw: 19900, state: 'refunding' });
    const press = async () => (await e.svc.refundSubscription(await session(ref))).state;
    assert.equal(await press(), 'refunding');
    e.clock.advance(BILLING.refundLeaseMs);
    e.pg.nextRefunded.push(null);
    assert.equal(await press(), 'refunding');
    assert.equal(e.pg.refunds.length, 1);
    assert.equal(await press(), 'refunded');
    const [first, second] = e.pg.refunds;
    assert.equal(second!.amountKrw, 19900);
    assert.notEqual(second!.idempotencyKey, first!.idempotencyKey);
  });

  it('토스가 오류로 답하고도 돌려준 환불은 다시 보내지 않고 끝낸다', async () => {
    const { ref } = await subscribe(e, await login(e, 'done@example.com'));
    e.pg.nextRefund.push({ ok: false, uncertain: true, code: 'FAILED_INTERNAL_SYSTEM_PROCESSING' });
    assert.equal((await e.svc.refundSubscription(await session(ref))).state, 'refunding');
    e.clock.advance(20 * D);
    e.pg.nextRefunded.push(true);
    await e.svc.sweep();
    assert.equal(e.pg.refunds.length, 1);
    assert.equal((await st(e, ref)).status, 'canceled');
  });

  it('다시 청한 환불이 거절돼도 이미 돌려준 것이면 끝내고, 그것도 모르면 확인 중으로 둔다', async () => {
    const { ref } = await subscribe(e, await login(e, 'crossed@example.com'));
    const press = async () => (await e.svc.refundSubscription(await session(ref))).state;
    const refused = { ok: false, uncertain: false, code: 'NOT_CANCELABLE_AMOUNT' } as const;
    e.pg.nextRefund.push({ ok: false, uncertain: true, code: 'network' }, refused, refused);
    assert.equal(await press(), 'refunding');
    e.clock.advance(BILLING.refundLeaseMs);
    e.pg.nextRefunded.push(false, null);
    assert.equal(await press(), 'refunding');
    e.clock.advance(BILLING.refundLeaseMs);
    e.pg.nextRefunded.push(false, true);
    assert.equal(await press(), 'refunded');
    assert.equal(e.pg.refunds.length, 3);
  });

  it('거절된 환불은 알려 주고, 처음 7일이 지나도 한 주 더 다시 청할 수 있다', async () => {
    const { ref } = await subscribe(e, await login(e, 'refused@example.com'));
    const press = async () => e.svc.refundSubscription(await session(ref));
    e.clock.advance(6 * D);
    e.pg.nextRefund.push({ ok: false, uncertain: false, code: 'NOT_CANCELABLE_PAYMENT' });
    await assert.rejects(press(), /account.refund_failed/);
    assert.equal((await st(e, ref)).status, 'active');
    e.clock.advance(7 * D);
    assert.equal(((await e.svc.subscription(await session(ref)))!.refund as { state: string }).state, 'refused');
    e.pg.nextRefund.push({ ok: false, uncertain: false, code: 'NOT_CANCELABLE_PAYMENT' });
    await assert.rejects(press(), /account.refund_failed/);
    e.clock.advance(D);
    await assert.rejects(press(), /account.refund_unavailable/);
  });

  it('마지막 결제의 환불을 확인하는 동안에만 갱신을 청구하지 않는다. 먼저 나간 갱신이 됐으면 그 달은 쓸 수 있다', async () => {
    const setup = async (email: string) => {
      const { ref } = await subscribe(e, await login(e, email));
      e.clock.t = (await st(e, ref)).renewAt! + 1;
      return { ref, orderId: e.pg.charges.at(-1)!.orderId };
    };
    const a = await setup('operator@example.com');
    e.pg.nextRefund.push({ ok: false, uncertain: true, code: 'network' });
    await e.svc.refundPayment(a.orderId, { reason: '운영자 환불' });
    await e.svc.runCharges(Infinity);
    assert.equal(e.pg.charges.length, 1);
    e.clock.advance(BILLING.refundLeaseMs);
    await e.svc.sweep();
    e.clock.advance(D);
    await e.svc.runCharges(Infinity);
    assert.deepEqual([(await st(e, a.ref)).status, e.pg.charges.length], ['canceled', 1]);

    const b = await setup('crossing@example.com');
    const due = e.clock.now() - 1;
    e.pg.next.push({ ok: false, uncertain: true, code: 'network' });
    await e.svc.runCharges(Infinity);
    await e.svc.refundPayment(b.orderId, { reason: '운영자 환불' });
    e.clock.advance(BILLING.chargeLeaseMs);
    e.pg.nextLookup.push({ state: 'paid', paymentKey: 'pay_next' });
    await e.svc.runCharges(Infinity);
    assert.deepEqual(await st(e, b.ref), { status: 'canceled', renewAt: addMonthKst(due) });

    const c = await setup('older@example.com');
    await e.svc.runCharges(Infinity);
    e.pg.nextRefund.push({ ok: false, uncertain: true, code: 'network' });
    await e.svc.refundPayment(c.orderId, { reason: '운영자 환불' });
    const next = (await st(e, c.ref)).renewAt!;
    e.clock.t = next + 1;
    await e.svc.runCharges(Infinity);
    assert.deepEqual(await st(e, c.ref), { status: 'active', renewAt: addMonthKst(next) });
  });

  it('체험 중 첫 구독: 오늘은 결제 없음, 체험 끝나는 날 첫 결제, 체험 중 해지하면 결제 없음', async () => {
    const s = await login(e, 'trialsub@example.com', { trial: true });
    const t0 = e.clock.now();
    const trialEnd = addMonthKst(t0);
    const c = await e.req('POST', '/v1/billing/checkout', { headers: bearer(s) });
    const ref = new URL(c.json.checkoutUrl as string).searchParams.get('ref')!;
    const page = await e.req('GET', `/v1/billing/card?ref=${ref}`);
    assert.ok(page.text.includes(`data-trial="${trialEnd}"`));
    const done = await e.req('GET', `/v1/billing/card/success?customerKey=${ref}&authKey=auth_ok`);
    assert.equal(done.status, 200);
    assert.ok(done.text.includes('카드를 등록했어요'));
    assert.equal(e.pg.charges.length, 0);
    assert.deepEqual(await st(e, ref), { status: 'active', renewAt: trialEnd });
    assert.deepEqual((await e.req('GET', '/v1/me', { headers: bearer(s) })).json.consents, ['terms-2026-12-21']);
    e.clock.t = trialEnd + H;
    assert.equal((await e.svc.chargeDue()).paid, 1);
    assert.equal(e.pg.charges[0]!.amountKrw, 19900);
    assert.deepEqual(await st(e, ref), { status: 'active', renewAt: addMonthKst(trialEnd) });
    const r = await e.svc.refundSubscription({ accountId: (await e.db.one<{ account_id: string }>('SELECT account_id FROM subscriptions WHERE pg_customer_ref = $1', [ref]))!.account_id });
    assert.equal(r.amountKrw, 19900);

    const s2 = await login(e, 'trialcancel@example.com', { trial: true });
    const c2 = await e.req('POST', '/v1/billing/checkout', { headers: bearer(s2) });
    const ref2 = new URL(c2.json.checkoutUrl as string).searchParams.get('ref')!;
    await e.req('GET', `/v1/billing/card/success?customerKey=${ref2}&authKey=auth_ok`);
    assert.equal((await e.req('POST', '/v1/billing/cancel', { headers: bearer(s2) })).status, 204);
    e.clock.advance(60 * D);
    await e.svc.chargeDue();
    assert.equal(e.pg.charges.filter((x) => x.customerKey === ref2).length, 0);
  });

  it('권리: 가입 뒤 1달 체험 → 끝나면 none, 구독하면 paid(갱신일까지), 해지해도 갱신일까지 paid', async () => {
    const s = await login(e, 'ent@example.com', { trial: true });
    const t0 = e.clock.now();
    const ent = await e.req('GET', '/v1/billing/entitlement', { headers: bearer(s) });
    assert.deepEqual(ent.json, { state: 'trial', until: addMonthKst(t0), trialMonths: 1 });
    assert.deepEqual((await e.req('GET', '/v1/me', { headers: bearer(s) })).json.entitlement, { state: 'trial', until: addMonthKst(t0) });
    e.clock.t = addMonthKst(t0);
    const s2 = await login(e, 'ent@example.com', { trial: true });
    assert.equal((await e.req('GET', '/v1/billing/entitlement', { headers: bearer(s2) })).json.state, 'none');
    const { ref } = await subscribe(e, s2);
    const renew = (await st(e, ref)).renewAt!;
    assert.deepEqual(await e.svc.entitlement(await accountOf(ref)), { state: 'paid', until: renew });
    await e.svc.cancelSubscription(await session(ref));
    assert.deepEqual(await e.svc.entitlement(await accountOf(ref)), { state: 'paid', until: renew });
    e.clock.t = renew + 1;
    assert.equal((await e.svc.entitlement(await accountOf(ref))).state, 'none');
    await e.flush();
    await e.svc.drainNotices();
    assert.ok(e.mail.outbox.some((m) => m.to === 'ent@example.com' && m.kind === 'subscription_canceled'));
  });

  it('갱신 결제 실패는 알림 메일, 유예(3일) 안에서는 계속 쓸 수 있고 세 번 실패하면 끝 메일', async () => {
    const s = await login(e, 'fail@example.com');
    const { ref } = await subscribe(e, s);
    const renew = (await st(e, ref)).renewAt!;
    e.clock.t = renew + 1;
    for (let i = 0; i < 3; i++) e.pg.next.push({ ok: false, uncertain: false, code: 'REJECT_CARD_COMPANY' });
    await e.svc.chargeDue();
    assert.equal((await e.svc.entitlement(await accountOf(ref))).state, 'paid');
    e.clock.advance(D + 1);
    await e.svc.chargeDue();
    e.clock.advance(D + 1);
    await e.svc.chargeDue();
    await e.flush();
    await e.svc.drainNotices();
    const kinds = e.mail.outbox.filter((m) => m.to === 'fail@example.com').map((m) => m.kind);
    assert.deepEqual(kinds.filter((k) => k === 'payment_failed').length, 2);
    assert.ok(kinds.includes('subscription_ended'));
  });
});

describe('무료가 끝나기 7일 전부터 묻는다(ADR-109)', () => {
  let e: Env;
  let sms: string[];
  const member = new MemberInfo({ key: randomBytes(32), from: 0 });
  beforeEach(async () => {
    sms = [];
    e = await start({ deps: { member, askBeforeFreeEnds: true, sms: { send: async (to, text) => void sms.push(`${to} ${text}`) } } });
  });
  afterEach(() => e.server.close());

  const join = async (email: string) => {
    const s = await login(e, email, { trial: true });
    const id = (await e.svc.session(`Bearer ${s}`)).accountId;
    await e.db.run('INSERT INTO member_info (account_id, phone_sealed) VALUES ($1, $2) ON CONFLICT (account_id) DO UPDATE SET phone_sealed = excluded.phone_sealed', [id, member.seal(id, '01012345678')]);
    return { s, id };
  };
  const again = (email: string) => login(e, email, { trial: true });
  const ask = async (s: string) => (await e.req('GET', '/v1/billing/entitlement', { headers: bearer(s) })).json.ask;
  const tick = async () => {
    await e.svc.runCharges();
    await e.svc.noticeFreeEnding();
    await e.flush();
    await e.svc.drainNotices();
  };

  it('무료 중에는 카드를 받지 않고, 7일 전에 문자 한 번, 등록한 카드는 무료가 끝나는 날 처음 청구한다', async () => {
    const { s, id } = await join('ask@example.com');
    const end = addMonthKst(e.clock.now());
    assert.equal(await ask(s), false);
    const c = await e.req('POST', '/v1/billing/checkout', { headers: bearer(s) });
    const ref = new URL(c.json.checkoutUrl as string).searchParams.get('ref')!;
    for (const path of [`/v1/billing/card?ref=${ref}`, `/v1/billing/card/success?customerKey=${ref}&authKey=auth_ok`]) assert.match((await e.req('GET', path)).text, /카드는 2026년 12월 3일부터 등록할 수 있어요/);
    assert.equal((await st(e, ref)).status, 'pending');
    await tick();
    assert.deepEqual(sms, []);

    e.clock.t = end - 7 * D - 1;
    await tick();
    assert.deepEqual(sms, []);
    e.clock.t = end - 7 * D + 12 * H;
    await tick();
    assert.deepEqual(sms, [], '밤에는 보내지 않는다');
    e.clock.t = end - 6 * D;
    await tick();
    await tick();
    assert.deepEqual(sms, ['01012345678 [택스오프] 무료가 12월 10일에 끝나요. PC 앱에서 [계속 쓰기]를 누르면 월 19,900원이에요.']);

    const s2 = await again('ask@example.com');
    assert.equal(await ask(s2), true);
    const { ref: r2, done } = await subscribe(e, s2);
    assert.equal(done.status, 200, done.text);
    assert.equal(await ask(s2), false);
    assert.equal(e.pg.charges.length, 0);
    e.clock.t = end;
    await tick();
    await tick();
    assert.equal(e.pg.charges.length, 1);
    assert.deepEqual(await st(e, r2), { status: 'active', renewAt: addMonthKst(end) });
    assert.equal((await e.svc.entitlement(id)).state, 'paid');
    assert.equal(sms.length, 1);
  });

  it('카드가 없으면 그날 멈추고, 뒤에 등록하면 바로 청구한다', async () => {
    const { id } = await join('stop@example.com');
    e.clock.t = addMonthKst(e.clock.now());
    assert.equal((await e.svc.entitlement(id)).state, 'none');
    e.clock.advance(3 * D);
    const s = await again('stop@example.com');
    assert.equal(await ask(s), true);
    await tick();
    assert.deepEqual(sms, []);
    await subscribe(e, s);
    assert.equal(e.pg.charges.length, 1);
    assert.equal((await e.svc.entitlement(id)).state, 'paid');
  });

  it('결제 실패와 구독 끝은 메일 대신 문자로, 밤에 난 실패는 아침 9시에 보낸다. 그사이 구독이 끝났으면 실패 문자는 뺀다', async () => {
    const { s } = await join('smsfail@example.com');
    await e.db.run('UPDATE accounts SET created_at = created_at - $1', [40 * D]);
    const { ref } = await subscribe(e, s);
    await tick();
    const renew = (await st(e, ref)).renewAt!;
    e.clock.t = renew + 13 * H;
    for (let i = 0; i < 3; i++) e.pg.next.push({ ok: false, uncertain: false, code: 'REJECT_CARD_COMPANY' });
    await tick();
    assert.deepEqual(sms, []);
    e.clock.t = renew + D;
    await tick();
    assert.deepEqual(sms, ['01012345678 [택스오프] 카드 결제가 안 됐어요. 오늘 다시 결제해요. 카드는 PC 앱 설정 > 계정에서 바꿔요.']);
    e.clock.t = renew + D + 13 * H;
    await tick();
    e.clock.t = renew + 2 * D + 13 * H;
    await tick();
    assert.equal((await st(e, ref)).status, 'canceled');
    e.clock.t = renew + 3 * D;
    await tick();
    assert.equal(sms.length, 2);
    assert.equal(sms.at(-1), '01012345678 [택스오프] 카드 결제가 안 돼서 구독이 끝났어요. PC 앱에서 [계속 쓰기]를 누르면 다시 써요.');
    assert.ok(!e.mail.outbox.some((m) => m.kind === 'payment_failed' || m.kind === 'subscription_ended'));
  });

  it('솔라피가 받았는지 모르는 문자는 다시 보내지 않고, 거절된 문자만 다시 보낸다', async () => {
    let calls = 0;
    let answer: () => Response = () => { throw new TypeError('timeout'); };
    const relay = new InternalClient({ base: 'https://relay.test', key: randomBytes(32), fetchFn: async () => (calls++, answer()) });
    const solapi = new SolapiSms({ apiKey: 'A'.repeat(16), apiSecret: 'b'.repeat(32), sender: '0212345678', relay });
    e.server.close();
    e = await start({ deps: { member, askBeforeFreeEnds: true, sms: solapi } });
    const { id } = await join('lost@example.com');
    const queue = async () => {
      calls = 0;
      await e.db.run('UPDATE accounts SET free_notice_until = NULL WHERE id = $1', [id]);
      for (let i = 0; i < 6; i++) {
        await tick();
        e.clock.t += 10 * 60_000;
      }
      return calls;
    };
    e.clock.t = addMonthKst(e.clock.now()) - 6 * D;
    assert.equal(await queue(), 1);
    answer = () => Response.json({ status: 200, body: { failedMessageList: [{}] } });
    assert.ok((await queue()) > 1);
  });

  it('31일에 시작하면 2월은 말일, 3월은 다시 31일에 결제하고 카드 창도 31일로 받는다', async () => {
    await join('last@example.com');
    const at = (m: number, d: number) => Date.UTC(2027, m - 1, d, 1) - 9 * H;
    await e.db.run('UPDATE accounts SET created_at = created_at - $1', [40 * D]);
    e.clock.t = at(1, 31);
    const { ref } = await subscribe(e, await again('last@example.com'));
    for (const next of [at(2, 28), at(3, 31), at(4, 30), at(5, 31)]) {
      assert.deepEqual(await st(e, ref), { status: 'active', renewAt: next });
      e.clock.t = next;
      if (next === at(4, 30)) {
        e.pg.next.push({ ok: false, uncertain: false, code: 'REJECT_CARD_COMPANY' });
        await tick();
        let day: number | undefined;
        e.pg.billing.cardPage = (o) => ((day = o.start?.billDay), '');
        await e.req('GET', `/v1/billing/card?ref=${ref}`);
        assert.equal(day, 31);
        e.clock.t = next + D;
      }
      await tick();
    }
  });
});

describe('한 달 뒤(KST 달력)', () => {
  it('말일 보정·연말', () => {
    const kst = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d, 1) - 9 * H;
    assert.equal(addMonthKst(kst(2026, 1, 31)), kst(2026, 2, 28));
    assert.equal(addMonthKst(kst(2028, 1, 31)), kst(2028, 2, 29));
    assert.equal(addMonthKst(kst(2026, 12, 15)), kst(2027, 1, 15));
    const t = Date.UTC(2026, 10, 30, 16);
    assert.equal(addMonthKst(t), Date.UTC(2026, 11, 31, 16));
  });
});

describe('토스페이먼츠 어댑터(가짜 fetch)', () => {
  const CK = 'test_ck_D5GePWvyJnrK0W0k6q8gLzN97Eoq';
  const SK = 'test_sk_zXLkKEypNArWmo50nX3lmeaxYG5R';
  const calls: Array<{ url: string; init: RequestInit }> = [];
  let reply: () => Response = () => new Response('{}', { status: 200 });
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return reply();
  }) as unknown as typeof fetch;
  const toss = () => new TossPaymentGateway({ clientKey: CK, secretKey: SK, publicOrigin: ORIGIN, fetchFn });

  it('키 검사: 형식·종류(결제위젯 키 거부)·테스트/라이브 섞임', () => {
    assert.throws(() => new TossPaymentGateway({ clientKey: '', secretKey: SK, publicOrigin: ORIGIN }), /config_TOSS_CLIENT_KEY/);
    assert.throws(() => new TossPaymentGateway({ clientKey: CK, secretKey: 'live_sk_zXLkKEypNArWmo50nX3lmeaxYG5R', publicOrigin: ORIGIN }), /config_TOSS_KEY_MODE/);
    assert.throws(() => new TossPaymentGateway({ clientKey: 'test_gck_D5GePWvyJnrK0W0k6q8gLzN97Eoq', secretKey: 'test_gsk_zXLkKEypNArWmo50nX3lmeaxYG5R', publicOrigin: ORIGIN }), /config_TOSS_KEY_KIND/);
    assert.equal(toss().mode, 'test');
  });

  it('허용 목록: 토스 API의 빌링과 결제 취소, 조회만. 조회 주소에는 보내지 않는다', () => {
    assert.ok(tossEndpointAllowed('https://api.tosspayments.com/v1/billing/authorizations/issue'));
    assert.ok(tossEndpointAllowed('https://api.tosspayments.com/v1/billing/abc_DEF-123='));
    assert.ok(!tossEndpointAllowed('https://api.tosspayments.com/v1/payments/confirm'));
    assert.deepEqual((['GET', 'POST'] as const).map((m) => tossEndpointAllowed('https://api.tosspayments.com/v1/payments/pay_1', m)), [true, false]);
    assert.deepEqual((['GET', 'POST'] as const).map((m) => tossEndpointAllowed('https://api.tosspayments.com/v1/payments/pay_1/cancel', m)), [false, true]);
    assert.ok(!tossEndpointAllowed('https://evil.example/v1/billing/x'));
    assert.ok(!tossEndpointAllowed('https://api.tosspayments.com/v1/billing/x?y=1'));
  });

  it('빌링키 발급: Basic 인증(시크릿 키:), 본문 authKey·customerKey만, 리디렉션 따르지 않음', async () => {
    reply = () => Response.json({ billingKey: 'bk_123', customerKey: 'cus_aaaaaaaaaaaaaaaaaaaaaaaa' });
    calls.length = 0;
    const r = await toss().billing.issueBillingKey({ authKey: 'ak', customerKey: 'cus_aaaaaaaaaaaaaaaaaaaaaaaa' });
    assert.deepEqual(r, { billingKey: 'bk_123' });
    assert.equal(calls[0]!.url, 'https://api.tosspayments.com/v1/billing/authorizations/issue');
    const h = calls[0]!.init.headers as Record<string, string>;
    assert.equal(h.authorization, `Basic ${Buffer.from(`${SK}:`).toString('base64')}`);
    assert.equal(calls[0]!.init.redirect, 'manual');
    assert.deepEqual(JSON.parse(calls[0]!.init.body as string), { authKey: 'ak', customerKey: 'cus_aaaaaaaaaaaaaaaaaaaaaaaa' });
    reply = () => Response.json({ billingKey: 'bk_123', customerKey: 'cus_other' });
    assert.equal(await toss().billing.issueBillingKey({ authKey: 'ak', customerKey: 'cus_aaaaaaaaaaaaaaaaaaaaaaaa' }), null);
  });

  it('청구: 멱등 키, DONE·금액 일치만 성공, 5xx·처리 중·중복 주문번호·네트워크는 결과 모름, 카드 사유는 거절', async () => {
    const o = { billingKey: 'bk_1', customerKey: 'cus_x', orderId: 'order-1', idempotencyKey: 'order-1-try', amountKrw: 19900, orderName: '구독' };
    calls.length = 0;
    reply = () => Response.json({ status: 'DONE', orderId: 'order-1', totalAmount: 19900 });
    assert.deepEqual(await toss().billing.charge(o), { ok: true });
    assert.equal(calls[0]!.url, 'https://api.tosspayments.com/v1/billing/bk_1');
    assert.equal((calls[0]!.init.headers as Record<string, string>)['idempotency-key'], 'order-1-try');
    assert.deepEqual(JSON.parse(calls[0]!.init.body as string), { customerKey: 'cus_x', amount: 19900, orderId: 'order-1', orderName: '구독' });
    reply = () => Response.json({ status: 'DONE', orderId: 'order-1', totalAmount: 100 });
    assert.equal((await toss().billing.charge(o)).ok, false);
    reply = () => Response.json({ code: 'FAILED_INTERNAL_SYSTEM_PROCESSING' }, { status: 500 });
    assert.deepEqual(await toss().billing.charge(o), { ok: false, uncertain: true, code: 'FAILED_INTERNAL_SYSTEM_PROCESSING' });
    reply = () => Response.json({ code: 'IDEMPOTENT_REQUEST_PROCESSING' }, { status: 409 });
    assert.equal((await toss().billing.charge(o) as { uncertain: boolean }).uncertain, true);
    reply = () => Response.json({ code: 'DUPLICATED_ORDER_ID' }, { status: 400 });
    assert.equal((await toss().billing.charge(o) as { uncertain: boolean }).uncertain, true);
    reply = () => Response.json({ code: 'REJECT_CARD_COMPANY', message: '카드사 거절' }, { status: 400 });
    assert.deepEqual(await toss().billing.charge(o), { ok: false, uncertain: false, code: 'REJECT_CARD_COMPANY' });
    reply = () => Response.json({ code: 'UNAUTHORIZED_KEY' }, { status: 401 });
    assert.equal((await toss().billing.charge(o) as { uncertain: boolean }).uncertain, true);
    reply = () => {
      throw new Error('timeout');
    };
    assert.deepEqual(await toss().billing.charge(o), { ok: false, uncertain: true, code: 'network' });
  });

  it('까닭이 없는 답(끊긴 본문, HTML)은 청구도 환불도 거절이 아니라 결과 모름이고, 처음 보는 코드라도 있으면 거절이다', async () => {
    const charge = () => toss().billing.charge({ billingKey: 'bk_1', customerKey: 'cus_x', orderId: 'order-1', idempotencyKey: 'order-1-try', amountKrw: 19900, orderName: '구독' });
    const refund = () => toss().billing.refund({ paymentKey: 'pay_1', amountKrw: 19900, reason: '시험', idempotencyKey: 'refund-1' });
    for (const answer of [() => new Response(new ReadableStream({ start: (c) => c.error(new Error('cut')) })), () => new Response('<html></html>', { status: 403 })]) {
      reply = answer;
      for (const ask of [charge, refund]) assert.deepEqual(await ask(), { ok: false, uncertain: true, code: 'unknown' });
    }
    for (const [given, code] of [['NOT_CANCELABLE_AMOUNT', 'NOT_CANCELABLE_AMOUNT'], ['NOT_SUPPORTED_3DS_CARD', 'NOT_SUPPORTED_3DS_CARD'], ['한도 초과', 'unlisted']]) {
      reply = () => Response.json({ code: given }, { status: 403 });
      for (const ask of [charge, refund]) assert.deepEqual(await ask(), { ok: false, uncertain: false, code });
    }
  });

  it('주문 조회: 된 결제, 거절되거나 취소된 결제, 없는 주문만 확실한 답이고, 나머지는 모른다고 한다', async () => {
    const ask = () => toss().billing.lookup({ orderId: 'order-1', amountKrw: 19900 });
    calls.length = 0;
    reply = () => Response.json({ status: 'DONE', orderId: 'order-1', totalAmount: 19900, paymentKey: 'pk_1' });
    assert.deepEqual(await ask(), { state: 'paid', paymentKey: 'pk_1' });
    assert.equal(calls[0]!.url, 'https://api.tosspayments.com/v1/payments/orders/order-1');
    assert.deepEqual([calls[0]!.init.method, calls[0]!.init.body], ['GET', undefined]);
    reply = () => Response.json({ code: 'NOT_FOUND_PAYMENT' }, { status: 404 });
    assert.deepEqual(await ask(), { state: 'none' });
    reply = () => Response.json({ status: 'ABORTED', orderId: 'order-1' });
    assert.deepEqual(await ask(), { state: 'declined', code: 'ABORTED' });
    for (const [body, status] of [[{ code: 'NOT_FOUND' }, 404], [{ code: 'UNAUTHORIZED_KEY' }, 401], [{ status: 'IN_PROGRESS', orderId: 'order-1' }, 200], [{ status: 'DONE', orderId: 'order-1', totalAmount: 1, paymentKey: 'pk_1' }, 200]] as const) {
      reply = () => Response.json(body, { status });
      assert.equal((await ask()).state, 'uncertain', JSON.stringify(body));
    }
  });

  it('환불 조회: 취소 이력에 그 금액이 있으면 돌려준 것이고, 토스에 없는 결제면 아니고, 이력이 남은 금액과 맞지 않거나 다른 결제면 모른다고 한다', async () => {
    const ask = () => toss().billing.refunded({ paymentKey: 'pay_1', amountKrw: 9000 });
    const payment = (balanceAmount: number, ...back: number[]) => ({ paymentKey: 'pay_1', totalAmount: 19900, balanceAmount, cancels: back.length ? back.map((cancelAmount) => ({ cancelAmount, cancelStatus: 'DONE' })) : null });
    calls.length = 0;
    reply = () => Response.json(payment(900, 10000, 9000));
    assert.equal(await ask(), true);
    assert.deepEqual([calls[0]!.url, calls[0]!.init.method], ['https://api.tosspayments.com/v1/payments/pay_1', 'GET']);
    for (const [body, status] of [[payment(19900), 200], [payment(9900, 10000), 200], [{ code: 'NOT_FOUND_PAYMENT' }, 404]] as const) {
      reply = () => Response.json(body, { status });
      assert.equal(await ask(), false, JSON.stringify(body));
    }
    for (const [body, status] of [[{ code: 'NOT_FOUND' }, 404], [{ code: 'FAILED_INTERNAL_SYSTEM_PROCESSING' }, 500], [{ ...payment(10900, 9000), paymentKey: 'pay_2' }, 200], [payment(10900), 200], [{ paymentKey: 'pay_1' }, 200]] as const) {
      reply = () => Response.json(body, { status });
      assert.equal(await ask(), null, JSON.stringify(body));
    }
  });

  it('카드 등록 창: 토스 SDK·customerKey·돌아올 주소, 값은 스크립트 안 JSON으로만(태그 깨기 불가)', () => {
    const html = toss().billing.cardPage({ customerKey: 'cus_</script>', successUrl: `${ORIGIN}/v1/billing/card/success`, failUrl: `${ORIGIN}/v1/billing/card/fail`, amountKrw: 19900, nonce: 'n1' });
    assert.ok(html.includes('https://js.tosspayments.com/v2/standard'));
    assert.ok(html.includes('requestBillingAuth'));
    assert.ok(html.includes(CK));
    assert.ok(!html.includes(SK));
    assert.ok(!html.includes('cus_</script>'));
    assert.ok(html.includes('매월 19,900원 (부가세 포함)'));
    const trial = toss().billing.cardPage({ customerKey: 'cus_x', successUrl: 's', failUrl: 'f', amountKrw: 19900, nonce: 'n1', trialEndsAt: Date.UTC(2026, 11, 9, 15) });
    for (const w of ['오늘은 결제되지 않아요', '2026년 12월 10일', '카드 등록하기(오늘 결제 없음)', '체험 중 해지하면 결제가 없어요']) assert.ok(trial.includes(w), w);
    for (const w of ['자동 갱신', '해지', '청약철회', '결제 실패', 'https://tax.laf-co.com/terms', 'https://tax.laf-co.com/privacy', 'id="go" type="button" disabled']) assert.ok(html.includes(w), w);
  });

  it('기동 설정: PG_PROVIDER=toss는 TOSS 키 둘과 BILLING_KEY_SEAL_KEY(다른 비밀과 다른 값)가 있어야 한다', async () => {
    const hex = () => randomBytes(32).toString('hex');
    const base = { SAX_SQLITE_FILE: ':memory:', TOKEN_SIGNING_SEED: hex(), LIMIT_ID_KEY: hex(), INTERNAL_CALL_KEY: hex(), ACCOUNT_PUBLIC_ORIGIN: ORIGIN, BILLING_RETURN_URL: 'https://app.test.invalid/done', MAIL_PROVIDER: 'mock', PG_PROVIDER: 'toss' };
    await assert.rejects(buildAccount({ ...base, TOSS_CLIENT_KEY: CK, TOSS_SECRET_KEY: SK }), /config_BILLING_KEY_SEAL_KEY/);
    await assert.rejects(buildAccount({ ...base, TOSS_CLIENT_KEY: CK, TOSS_SECRET_KEY: SK, BILLING_KEY_SEAL_KEY: base.LIMIT_ID_KEY }), /config_BILLING_KEY_SEAL_KEY/);
    await assert.rejects(buildAccount({ ...base, BILLING_KEY_SEAL_KEY: hex() }), /config_TOSS_CLIENT_KEY/);
    await assert.rejects(buildAccount({ ...base, PG_PROVIDER: 'nicepay' }), /config_provider/);
    const b = await buildAccount({ ...base, TOSS_CLIENT_KEY: CK, TOSS_SECRET_KEY: SK, BILLING_KEY_SEAL_KEY: hex() });
    await b.db.close();
  });
});

describe('요금 페이지 구독(웹)', () => {
  let e: Env;
  const sent: string[] = [];
  const smsPass = (reviewLogin?: string) => new SmsPassProvider({ signupsToday: async () => 0, sms: { send: async (_to, text) => void sent.push(text) }, limiter: new MemoryLimiter(Date.now), ciKey: randomBytes(32), ...(reviewLogin ? { reviewLogin } : {}) });
  beforeEach(async () => {
    e = await start({ pass: smsPass() });
  });
  afterEach(() => e.server.close());

  it('사이트 가입: 창 키는 HttpOnly 쿠키로만, 그 쿠키 없이는 문자도 확인도 못 한다. 확인하면 가입·동의 기록·카드 등록까지 한 세션으로', async () => {
    const ws = await e.req('POST', '/v1/pass/start-web');
    assert.equal(ws.status, 200);
    assert.deepEqual(Object.keys(ws.json).sort(), ['expiresInSec', 'passId', 'txn']);
    const cookie = ws.headers.get('set-cookie')!;
    assert.match(cookie, /^sax_pass_window=[0-9a-f]{64}; Path=\/v1\/pass\/; Max-Age=600; HttpOnly; SameSite=Strict; Secure$/);
    const jar = { cookie: cookie.split(';')[0]! };
    const txn = ws.json.txn as string;
    const sendNo = await e.req('POST', '/v1/pass/web/send', { body: { txn, phone: '010-1234-5678' } });
    assert.equal(sendNo.json.error, 'account.unauthorized');
    assert.equal(sent.length, 0);
    assert.deepEqual((await e.req('POST', '/v1/pass/web/send', { headers: jar, body: { txn, phone: '010-12' } })).json, { warn: '휴대폰 번호를 확인해 주세요' });
    const got = await e.req('POST', '/v1/pass/web/send', { headers: jar, body: { txn, phone: '010-1234-5678' } });
    assert.equal(got.json.phone, '01012345678');
    const code = /인증번호 ([0-9]{6})/.exec(sent.at(-1)!)![1]!;
    const f = { txn, phone: '01012345678', st: got.json.st, exp: got.json.exp };
    assert.equal((await e.req('POST', '/v1/pass/web/verify', { body: { ...f, code } })).json.error, 'account.unauthorized');
    assert.deepEqual((await e.req('POST', '/v1/pass/web/verify', { headers: jar, body: { ...f, code: code === '000000' ? '111111' : '000000' } })).json, { warn: '인증번호가 달라요', again: false });
    assert.equal((await e.req('POST', '/v1/pass/redeem', { body: { passId: ws.json.passId } })).json.error, 'account.pass_pending');
    assert.deepEqual((await e.req('POST', '/v1/pass/web/verify', { headers: jar, body: { ...f, code } })).json, {});
    assert.equal((await e.req('POST', '/v1/pass/web/verify', { headers: jar, body: { ...f, code } })).json.error, 'account.unauthorized');
    const v = await e.req('POST', '/v1/pass/redeem', { body: { passId: ws.json.passId } });
    assert.equal(v.status, 200);
    assert.equal(v.json.created, true);
    const s = v.json.session as string;
    for (const version of ['terms-2026-12-21', 'privacy-2026-12-21']) assert.equal((await e.req('POST', '/v1/consents', { headers: bearer(s), body: { version } })).status, 204);
    const { ref, done } = await subscribe(e, s);
    assert.equal(done.status, 200);
    assert.equal(e.pg.charges.length, 0);
    assert.equal((await st(e, ref)).status, 'active');
    assert.deepEqual((await e.req('GET', '/v1/me', { headers: bearer(s) })).json.consents, ['privacy-2026-12-21', 'terms-2026-12-21']);
    const again = await e.req('POST', '/v1/billing/checkout', { headers: bearer(s) });
    assert.deepEqual([again.status, again.json], [400, { error: 'request.param_rejected' }]);
  });

  const webPass = async () => {
    const ws = await e.req('POST', '/v1/pass/start-web');
    return { jar: { cookie: ws.headers.get('set-cookie')!.split(';')[0]! }, txn: ws.json.txn as string, passId: ws.json.passId as string };
  };
  const byPhone = async (phone: string) => {
    const w = await webPass();
    const got = await e.req('POST', '/v1/pass/web/send', { headers: w.jar, body: { txn: w.txn, phone } });
    await e.req('POST', '/v1/pass/web/verify', { headers: w.jar, body: { txn: w.txn, phone: got.json.phone, st: got.json.st, exp: got.json.exp, code: /인증번호 ([0-9]{6})/.exec(sent.at(-1)!)![1]! } });
    return w.passId;
  };

  it('사이트 로그인: 가입하지 않은 번호는 계정을 만들지 않고 404, 가입한 번호는 같은 계정으로', async () => {
    const no = await e.req('POST', '/v1/pass/redeem', { body: { passId: await byPhone('010-1234-5678'), login: true } });
    assert.deepEqual([no.status, no.json], [404, { error: 'request.not_found' }]);
    assert.equal(await e.db.one('SELECT 1 FROM accounts'), undefined);
    const up = await e.req('POST', '/v1/pass/redeem', { body: { passId: await byPhone('010-1234-5678') } });
    const back = await e.req('POST', '/v1/pass/redeem', { body: { passId: await byPhone('01012345678'), login: true } });
    assert.deepEqual([back.status, back.json.accountId, back.json.created], [200, up.json.accountId, false]);
  });

  it('심사용 아이디: 값이 없으면 404, 있으면 맞는 아이디와 비밀번호만 늘 같은 계정 하나로. 그 PC에 맡긴 옛 계정은 그대로', async () => {
    const off = await webPass();
    assert.equal((await e.req('POST', '/v1/pass/web/id', { headers: off.jar, body: { txn: off.txn, id: 'review', password: 'right-one' } })).status, 404);
    assert.ok(!(await e.req('GET', `/v1/pass/page/${off.txn}`, { headers: off.jar })).text.includes('name="password"'));
    e.server.close();
    e = await start({ pass: smsPass(reviewLoginHash('review', 'right-one')) });
    const app = await e.req('POST', '/v1/pass/start', { body: { tag: randomBytes(32).toString('base64') } });
    const { tag_hash } = (await e.db.one<{ tag_hash: string }>('SELECT tag_hash FROM pass_checks'))!;
    await e.db.run("INSERT INTO accounts (id, status, created_at, pass_ci_hmac, pass_at) VALUES ('owner', 'active', 1, 'mock-id', 1)");
    await e.db.run("INSERT INTO devices (device_id, account_id, role, platform, name, sx, vx, registered_at, state) VALUES ('pc', 'owner', 'desktop', 'windows', 'PC', 'x', 'v', 1, 'active')");
    await e.db.run("INSERT INTO unlock_pass_shares (device_id, account_id, sp, set_at, tag_hash) VALUES ('pc', 'owner', 'sp', 1, $1)", [tag_hash]);
    const jar = { cookie: `sax_pass_window=${app.json.windowKey as string}` };
    const txn = (app.json.url as string).split('/').at(-1)!;
    const form = (password: string) => fetch(`${e.url}/v1/pass/return`, { method: 'POST', headers: { ...jar, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ txn, step: 'id', id: 'review', password }) }).then((r) => r.text());
    assert.match(await form('wrong'), /아이디나 비밀번호가 달라요/);
    await form('right-one');
    const inApp = await e.req('POST', '/v1/pass/redeem', { body: { passId: app.json.passId } });
    assert.equal(inApp.json.created, true);
    assert.equal((await e.db.one<{ pass_ci_hmac: string }>("SELECT pass_ci_hmac FROM accounts WHERE id = 'owner'"))!.pass_ci_hmac, 'mock-id');
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const w = await webPass();
      const id = (headers: Record<string, string>, password: string, name = 'review') => e.req('POST', '/v1/pass/web/id', { headers, body: { txn: w.txn, id: name, password } });
      assert.equal((await id({}, 'right-one')).json.error, 'account.unauthorized');
      for (const [password, name] of [['wrong', 'review'], ['right-one', 'other'], ['eview\u0000right-one', 'r']] as const) assert.deepEqual((await id(w.jar, password, name)).json, { warn: '아이디나 비밀번호가 달라요' });
      assert.equal((await e.req('POST', '/v1/pass/redeem', { body: { passId: w.passId } })).json.error, 'account.pass_pending');
      assert.deepEqual((await id(w.jar, 'right-one')).json, {});
      ids.push((await e.req('POST', '/v1/pass/redeem', { body: { passId: w.passId } })).json.accountId as string);
    }
    assert.deepEqual(ids, [inApp.json.accountId, inApp.json.accountId]);
  });
});
