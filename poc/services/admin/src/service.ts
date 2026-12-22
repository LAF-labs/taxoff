import { randomUUID } from 'node:crypto';
import { BILLING, MS, PLAN, addMonthKst, freeUntil, trialEnd, type AccountService } from '@sax/svc-account';
import { fail, kstDay, kstMonth, type Sql } from '@sax/svc-shared';

export type MemberState = 'trial' | 'paid' | 'failed' | 'promo' | 'ended' | 'deleted';
export type Act = 'login' | 'refund' | 'refund_failed' | 'promo' | 'cancel' | 'delete' | 'restore' | 'add' | 'name';

interface Row {
  id: string;
  status: string;
  created_at: number;
  delete_after: number | null;
  promo_until: number | null;
  admin_name: string | null;
  sub: string | null;
  renew_at: number | null;
  next_charge_at: number | null;
  seen_at: number | null;
}

export interface Member {
  id: string;
  name: string;
  state: MemberState;
  /** 상태 옆에 적을 날짜와 그 뜻 */
  when: { kind: 'charge' | 'retry' | 'end' | 'leave'; at: number } | null;
  seenAt: number | null;
}

const MEMBERS = `SELECT a.id, a.status, a.created_at, a.delete_after, a.promo_until, a.admin_name, s.status AS sub, s.renew_at, s.next_charge_at,
  (SELECT MAX(d.last_seen_at) FROM devices d WHERE d.account_id = a.id) AS seen_at
  FROM accounts a LEFT JOIN subscriptions s ON s.account_id = a.id`;

const PAGE = 100;
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
export const labelOf = (id: string, name: string | null): string => name ?? `회원 ${id.slice(0, 4).toUpperCase()}`;

function memberOf(r: Row, now: number): Member {
  const renew = num(r.renew_at);
  const free = freeUntil(r);
  const m = (state: MemberState, when: Member['when']): Member => ({ id: r.id, name: labelOf(r.id, r.admin_name), state, when, seenAt: num(r.seen_at) });
  if (r.status !== 'active') return m('deleted', null);
  if (r.delete_after !== null) return m('ended', { kind: 'leave', at: Number(r.delete_after) });
  if (r.sub === 'past_due') return m('failed', r.next_charge_at === null ? null : { kind: 'retry', at: Number(r.next_charge_at) });
  if (num(r.promo_until) !== null && Number(r.promo_until) > now) return m('promo', { kind: 'end', at: Number(r.promo_until) });
  if (r.sub === 'active' && renew !== null) return m(free > now ? 'trial' : 'paid', { kind: 'charge', at: renew });
  if (r.sub === 'canceled' && renew !== null && renew > now && renew >= free) return m('paid', { kind: 'end', at: renew });
  if (free > now) return m('trial', { kind: 'end', at: free });
  return m('ended', { kind: 'end', at: Math.max(free, r.sub === 'canceled' && renew !== null ? renew : 0) });
}

export interface Payment {
  id: string;
  accountId: string;
  name: string;
  amount: number;
  at: number;
  status: 'paid' | 'failed' | 'refunding' | 'refunded';
  refund: number | null;
  refundable: boolean;
}

/** 백오피스가 하는 일(ADR-102). 바꾸는 일은 모두 같은 트랜잭션에서 admin_log에 남는다. */
export class AdminService {
  private readonly svc: AccountService;
  private readonly db: Sql;
  private readonly gateway: Sql;
  private readonly dailyCapUsd: number;
  private readonly now: () => number;

  constructor(o: { svc: AccountService; gateway: Sql; dailyCapUsd: number }) {
    this.svc = o.svc;
    this.db = o.svc.db;
    this.gateway = o.gateway;
    this.dailyCapUsd = o.dailyCapUsd;
    this.now = o.svc.now;
  }

  async log(q: Sql, by: string, act: Act, accountId: string | null, val: number | null = null): Promise<void> {
    await q.run('INSERT INTO admin_log (id, at, name, account_id, act, val) VALUES ($1, $2, $3, $4, $5, $6)', [randomUUID(), this.now(), by, accountId, act, val]);
  }

  async signedIn(by: string): Promise<void> {
    await this.log(this.db, by, 'login', null);
  }

  private async all(): Promise<Array<{ row: Row; m: Member }>> {
    const now = this.now();
    return (await this.db.all<Row>(`${MEMBERS} ORDER BY a.created_at DESC, a.id`)).map((row) => ({ row, m: memberOf(row, now) }));
  }

  async home(): Promise<Record<string, unknown>> {
    const now = this.now();
    const all = (await this.all()).filter((x) => x.m.state !== 'deleted');
    const days = Array.from({ length: 30 }, (_, i) => kstDay(now - (29 - i) * MS.D));
    const joined = new Map(days.map((d) => [d, 0]));
    for (const { row } of all) {
      const d = kstDay(Number(row.created_at));
      if (joined.has(d)) joined.set(d, joined.get(d)! + 1);
    }
    const n = (s: MemberState) => all.filter((x) => x.m.state === s).length;
    const month = await this.payments(kstDay(now).slice(0, 7));
    const spend = await this.gateway.one<{ c: number }>('SELECT cost_micro_usd AS c FROM spend_daily WHERE day = $1', [kstDay(now)]);
    return {
      members: all.length,
      trial: n('trial'),
      ended: n('ended'),
      paid: n('paid') + n('failed'),
      promo: n('promo'),
      month: { amount: month.paid, count: month.count },
      joined: days.map((d) => ({ day: d, n: joined.get(d)! })),
      failed: n('failed'),
      endingSoon: all.filter((x) => endingSoon(x.m, now)).length,
      ai: { usd: Number(spend?.c ?? 0) / 1e6, capUsd: this.dailyCapUsd },
    };
  }

  async members(o: { q: string; state: MemberState | 'soon' | null; offset: number }): Promise<Record<string, unknown>> {
    const now = this.now();
    let all = await this.all();
    const q = o.q.trim();
    if (q) {
      const ci = this.svc.phoneIdOf(q);
      const byPhone = ci ? await this.db.one<{ id: string }>('SELECT id FROM accounts WHERE pass_ci_hmac = $1', [ci]) : null;
      const low = q.toLowerCase();
      all = ci ? all.filter((x) => x.m.id === byPhone?.id) : all.filter((x) => x.m.name.toLowerCase().includes(low));
    }
    const counts: Record<string, number> = { all: all.filter((x) => x.m.state !== 'deleted').length, trial: 0, paid: 0, failed: 0, promo: 0, ended: 0, deleted: 0 };
    for (const x of all) counts[x.m.state]!++;
    const hit = all.filter((x) => (o.state === 'soon' ? endingSoon(x.m, now) : o.state ? x.m.state === o.state : q || x.m.state !== 'deleted'));
    return { counts, total: hit.length, rows: hit.slice(o.offset, o.offset + PAGE).map((x) => x.m) };
  }

  async member(id: string): Promise<Record<string, unknown>> {
    const row = await this.db.one<Row>(`${MEMBERS} WHERE a.id = $1`, [id]);
    if (!row) return fail('request.not_found');
    const devices = await this.db.all<{ name: string; state: string }>("SELECT name, state FROM devices WHERE account_id = $1 AND state IN ('active', 'suspended') ORDER BY registered_at", [id]);
    const usage = await this.gateway.one<{ c: number }>('SELECT cost_micro_usd AS c FROM usage_monthly WHERE account_id = $1 AND month = $2', [id, kstMonth(this.now())]);
    return {
      ...memberOf(row, this.now()),
      named: row.admin_name !== null,
      joinedAt: Number(row.created_at),
      nextCharge: (row.sub === 'active' || row.sub === 'past_due') && row.renew_at !== null ? { at: Number(row.renew_at), amount: PLAN.amountKrw } : null,
      devices: devices.map((d) => d.name),
      aiUsd: Number(usage?.c ?? 0) / 1e6,
      payments: await this.payRows('p.account_id = $2', [id]),
    };
  }

  private async payRows(where: string, params: Array<string | number>): Promise<Payment[]> {
    const mode = this.svc.billingMode;
    if (!mode) return [];
    const rows = await this.db.all<{ order_id: string; account_id: string; amount: number; at: number; status: Payment['status']; refund_amount: number | null; payment_key: string | null; admin_name: string | null }>(
      `SELECT p.order_id, p.account_id, p.amount, p.at, p.status, p.refund_amount, p.payment_key, a.admin_name FROM payments p LEFT JOIN accounts a ON a.id = p.account_id WHERE p.mode = $1 AND ${where} ORDER BY p.at DESC, p.order_id`,
      [mode, ...params],
    );
    return rows.map((r) => ({ id: r.order_id, accountId: r.account_id, name: labelOf(r.account_id, r.admin_name), amount: Number(r.amount), at: Number(r.at), status: r.status, refund: num(r.refund_amount), refundable: r.status === 'paid' && r.payment_key !== null }));
  }

  /** 한 달(KST)의 결제. 환불 합계는 그 달 결제 가운데 돌려준 돈이라 목록과 맞는다. */
  async payments(month: string): Promise<{ month: string; test: boolean; paid: number; count: number; refunded: number; refundCount: number; rows: Payment[] }> {
    const from = Date.parse(`${month}-01T00:00:00+09:00`);
    const rows = await this.payRows('p.at >= $2 AND p.at < $3', [from, addMonthKst(from)]);
    const ok = rows.filter((r) => r.status !== 'failed');
    const back = rows.filter((r) => r.status === 'refunded');
    const sum = (xs: Payment[], f: (p: Payment) => number) => xs.reduce((a, p) => a + f(p), 0);
    return { month, test: this.svc.billingMode !== 'live', paid: sum(ok, (p) => p.amount), count: ok.length, refunded: sum(back, (p) => p.refund ?? 0), refundCount: back.length, rows };
  }

  async refund(by: string, orderId: string): Promise<{ state: 'refunded' | 'refunding' }> {
    const pay = await this.db.one<{ account_id: string; amount: number }>('SELECT account_id, amount FROM payments WHERE order_id = $1', [orderId]);
    if (!pay) return fail('request.not_found');
    try {
      const r = await this.svc.refundPayment(orderId, { reason: '운영자 환불', within: (q, amount) => this.log(q, by, 'refund', pay.account_id, amount) });
      return { state: r.state };
    } catch (e) {
      if ((e as { code?: unknown }).code === 'account.refund_failed') await this.log(this.db, by, 'refund_failed', pay.account_id, Number(pay.amount));
      throw e;
    }
  }

  /** 프로모션 끝(그날 끝까지). 카드가 등록된 구독은 다음 결제를 그 뒤로 미루고, 이미 낸 기간은 줄이지 않는다. */
  async promo(by: string, id: string, until: number, q0: Sql = this.db): Promise<void> {
    const now = this.now();
    if (until <= now || until > now + 3 * 366 * MS.D) fail('request.param_rejected');
    await q0.tx(async (q) => {
      const a = await q.one<{ created_at: number; promo_until: number | null; status: string }>(`SELECT created_at, promo_until, status FROM accounts WHERE id = $1${q.forUpdate}`, [id]);
      if (!a || a.status !== 'active') return fail('request.not_found');
      const s = await q.one<{ status: string; renew_at: number | null; next_charge_at: number | null; last_paid_at: number | null }>(`SELECT status, renew_at, next_charge_at, last_paid_at FROM subscriptions WHERE account_id = $1${q.forUpdate}`, [id]);
      if (s && s.renew_at !== null && (s.status === 'active' || s.status === 'past_due')) {
        const renew = Number(s.renew_at);
        if (renew <= now && s.next_charge_at !== null && Number(s.next_charge_at) > now && Number(s.next_charge_at) <= now + BILLING.chargeLeaseMs) fail('account.charge_running');
        const pushed = a.promo_until !== null && renew === Number(a.promo_until) + 1;
        const owed = pushed ? Math.max(trialEnd(Number(a.created_at)), s.last_paid_at === null ? 0 : addMonthKst(Number(s.last_paid_at))) : renew;
        await q.run("UPDATE subscriptions SET status = 'active', renew_at = $2, charge_attempts = 0, next_charge_at = NULL WHERE account_id = $1", [id, Math.max(owed, until + 1)]);
      }
      await q.run('UPDATE accounts SET promo_until = $2 WHERE id = $1', [id, until]);
      await this.log(q, by, 'promo', id, until);
    });
  }

  async rename(by: string, id: string, name: string): Promise<void> {
    await this.db.tx(async (q) => {
      if (!(await q.run('UPDATE accounts SET admin_name = $2 WHERE id = $1', [id, name.trim() || null]))) fail('request.not_found');
      await this.log(q, by, 'name', id);
    });
  }

  async add(by: string, o: { phone: string; name: string; until: number | null }): Promise<{ id: string; created: boolean }> {
    const ci = this.svc.phoneIdOf(o.phone);
    if (!ci) return fail('request.param_rejected');
    return this.db.tx(async (q) => {
      const id = randomUUID();
      const n = await q.run("INSERT INTO accounts (id, email, status, created_at, pass_ci_hmac, admin_name) VALUES ($1, NULL, 'active', $2, $3, $4) ON CONFLICT (pass_ci_hmac) DO NOTHING", [id, this.now(), ci, o.name.trim() || null]);
      if (!n) return { id: (await q.one<{ id: string }>('SELECT id FROM accounts WHERE pass_ci_hmac = $1', [ci]))!.id, created: false };
      await this.log(q, by, 'add', id);
      if (o.until !== null) await this.promo(by, id, o.until, q);
      return { id, created: true };
    });
  }

  async cancel(by: string, id: string): Promise<void> {
    await this.svc.cancelSubscription({ accountId: id }, (q) => this.log(q, by, 'cancel', id));
  }

  /** 막고 숨긴다. 행은 지우지 않는다. 구독은 끝나고 빌링키는 지운다. */
  async remove(by: string, id: string): Promise<void> {
    await this.db.tx(async (q) => {
      if (!(await q.run("UPDATE accounts SET status = 'frozen' WHERE id = $1 AND status = 'active'", [id]))) return fail('request.not_found');
      await q.run("UPDATE subscriptions SET status = 'canceled', billing_key_sealed = NULL, next_charge_at = NULL WHERE account_id = $1", [id]);
      await q.run('DELETE FROM sessions WHERE account_id = $1', [id]);
      await this.log(q, by, 'delete', id);
    });
  }

  async restore(by: string, id: string): Promise<void> {
    await this.db.tx(async (q) => {
      if (!(await q.run("UPDATE accounts SET status = 'active' WHERE id = $1 AND status = 'frozen'", [id]))) return fail('request.not_found');
      await this.log(q, by, 'restore', id);
    });
  }

  async history(offset: number): Promise<Record<string, unknown>> {
    const rows = await this.db.all<{ at: number; name: string; account_id: string | null; act: Act; val: number | null; admin_name: string | null }>(
      'SELECT l.at, l.name, l.account_id, l.act, l.val, a.admin_name FROM admin_log l LEFT JOIN accounts a ON a.id = l.account_id ORDER BY l.at DESC, l.id LIMIT $1 OFFSET $2',
      [PAGE + 1, offset],
    );
    return { more: rows.length > PAGE, rows: rows.slice(0, PAGE).map((r) => ({ at: Number(r.at), by: r.name, member: r.account_id && labelOf(r.account_id, r.admin_name), act: r.act, val: num(r.val) })) };
  }
}

const endingSoon = (m: Member, now: number) => m.state === 'trial' && m.when?.kind === 'end' && m.when.at <= now + 3 * MS.D;
