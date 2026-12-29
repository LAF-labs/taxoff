import { randomUUID } from 'node:crypto';
import { MERGED, MS, PLAN, addMonthKst, trialSql, type AccountService } from '@sax/svc-account';
import type { SpendCap } from '@sax/svc-gateway';
import { fail, kstDay, type Param, type Sql } from '@sax/svc-shared';
import { homeAi, memberAi, monthByMember } from './ai-cost.ts';
import type { OperatorAct } from './auth.ts';

export type MemberState = 'trial' | 'paid' | 'failed' | 'promo' | 'ended' | 'deleted';
export type Act = 'login' | 'refund' | 'refund_failed' | 'promo' | 'cancel' | 'delete' | 'restore' | 'add' | 'name' | 'phone' | 'phone_view' | 'phone_find' | 'view' | 'operator_removed' | OperatorAct;

interface Row {
  id: string;
  name: string | null;
  phone_sealed: Buffer | null;
  created_at: number;
  delete_after: number | null;
  promo_until: number | null;
  sub: string | null;
  renew_at: number | null;
  next_charge_at: number | null;
  free: number;
  state: MemberState;
  seen_at: number | null;
}

export interface Member {
  id: string;
  name: string;
  /** 가운데를 가린 번호 */
  phone: string | null;
  state: MemberState;
  /** 상태 옆에 적을 날짜와 그 뜻 */
  when: { kind: 'charge' | 'retry' | 'end' | 'leave'; at: number } | null;
  seenAt: number | null;
}

/** 회원과 지금 상태. $1은 지금 시각이다. */
const membersSql = (dialect: Sql['dialect']) => `(SELECT b.*,
  CASE WHEN b.status <> 'active' THEN 'deleted'
    WHEN b.delete_after IS NOT NULL THEN 'ended'
    WHEN b.sub = 'past_due' THEN 'failed'
    WHEN b.promo_until > $1 THEN 'promo'
    WHEN b.sub = 'active' AND b.renew_at IS NOT NULL AND b.free <= $1 THEN 'paid'
    WHEN b.sub IN ('canceled', 'pending') AND b.renew_at > $1 AND b.renew_at >= b.free THEN 'paid'
    WHEN b.free > $1 THEN 'trial'
    ELSE 'ended' END AS state,
  (SELECT MAX(d.last_seen_at) FROM devices d WHERE d.account_id = b.id) AS seen_at
  FROM (SELECT t.*, CASE WHEN t.promo_until > t.trial THEN t.promo_until ELSE t.trial END AS free
    FROM (SELECT a.id, a.status, a.created_at, a.delete_after, a.promo_until, i.name, i.phone_sealed, s.status AS sub, s.renew_at, s.next_charge_at, ${trialSql(dialect)} AS trial
      FROM accounts a LEFT JOIN subscriptions s ON s.account_id = a.id LEFT JOIN member_info i ON i.account_id = a.id
      WHERE a.pass_ci_hmac IS NULL OR a.pass_ci_hmac NOT LIKE '${MERGED}%') t) b) m`;

const SOON = `m.state = 'trial' AND (m.sub IS NULL OR m.sub <> 'active' OR m.renew_at IS NULL) AND m.free - ${3 * MS.D} <= $1`;
const PAGE = 100;
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
export const labelOf = (id: string, name: string | null): string => name ?? `회원 ${id.slice(0, 4).toUpperCase()}`;
const masked = (phone: string): string => `${phone.slice(0, 3)}-••••-${phone.slice(-4)}`;

function whenOf(r: Row): Member['when'] {
  const renew = num(r.renew_at);
  if (r.state === 'deleted') return null;
  if (r.delete_after !== null) return { kind: 'leave', at: Number(r.delete_after) };
  if (r.state === 'failed') return r.next_charge_at === null ? null : { kind: 'retry', at: Number(r.next_charge_at) };
  if (r.state === 'promo') return { kind: 'end', at: Number(r.promo_until) };
  if (r.sub === 'active' && renew !== null) return { kind: 'charge', at: renew };
  if (r.state === 'paid') return { kind: 'end', at: renew! };
  if (r.state === 'trial') return { kind: 'end', at: Number(r.free) };
  return { kind: 'end', at: Math.max(Number(r.free), r.sub === 'canceled' && renew !== null ? renew : 0) };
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
  private readonly spendCap: SpendCap;
  private readonly now: () => number;
  private readonly from: string;

  constructor(o: { svc: AccountService; gateway: Sql; spendCap: SpendCap }) {
    this.svc = o.svc;
    this.db = o.svc.db;
    this.gateway = o.gateway;
    this.spendCap = o.spendCap;
    this.now = o.svc.now;
    this.from = membersSql(o.svc.db.dialect);
  }

  async log(q: Sql, by: string, act: Act, accountId: string | null, val: number | null = null, target: string | null = null): Promise<void> {
    await q.run('INSERT INTO admin_log (id, at, name, account_id, act, val, target) VALUES ($1, $2, $3, $4, $5, $6, $7)', [randomUUID(), this.now(), by, accountId, act, val, target]);
  }

  async operatorRemoved(name: string): Promise<void> {
    await this.log(this.db, name, 'operator_removed', null);
  }

  async signedIn(by: string): Promise<void> {
    await this.log(this.db, by, 'login', null);
  }

  private memberOf(r: Row): Member {
    const phone = this.svc.openPhone(r.id, r.phone_sealed);
    return { id: r.id, name: labelOf(r.id, r.name), phone: phone && masked(phone), state: r.state, when: whenOf(r), seenAt: num(r.seen_at) };
  }

  private async counts(where: string, params: Param[]): Promise<{ by: Record<MemberState, number>; soon: number }> {
    const by = { trial: 0, paid: 0, failed: 0, promo: 0, ended: 0, deleted: 0 };
    let soon = 0;
    for (const r of await this.db.all<{ state: MemberState; n: number; soon: number }>(`SELECT m.state, COUNT(*) AS n, SUM(CASE WHEN ${SOON} THEN 1 ELSE 0 END) AS soon FROM ${this.from} WHERE ${where} GROUP BY m.state`, params)) {
      by[r.state] = Number(r.n);
      soon += Number(r.soon);
    }
    return { by, soon };
  }

  async home(): Promise<Record<string, unknown>> {
    const now = this.now();
    const { by, soon } = await this.counts('TRUE', [now]);
    const days = Array.from({ length: 30 }, (_, i) => kstDay(now - (29 - i) * MS.D));
    const joined = new Map(
      (await this.db.all<{ d: number; n: number }>(`SELECT (m.created_at + ${9 * MS.H}) / ${MS.D} AS d, COUNT(*) AS n FROM ${this.from} WHERE m.state <> 'deleted' AND m.created_at >= $2 GROUP BY 1`, [now, Date.parse(`${days[0]}T00:00:00+09:00`)])).map((r) => [new Date(Number(r.d) * MS.D).toISOString().slice(0, 10), Number(r.n)]),
    );
    const month = await this.payments(kstDay(now).slice(0, 7));
    return {
      members: by.trial + by.paid + by.failed + by.promo + by.ended,
      trial: by.trial,
      ended: by.ended,
      paid: by.paid + by.failed,
      promo: by.promo,
      month: { amount: month.paid, count: month.count },
      joined: days.map((d) => ({ day: d, n: joined.get(d) ?? 0 })),
      failed: by.failed,
      endingSoon: soon,
      ai: await homeAi(this.gateway, now, this.spendCap, async (ids) => (await this.byIds<Row>(`SELECT m.id, m.name, m.state FROM ${this.from} WHERE m.state <> 'deleted' AND m.id IN`, [now], ids)).map((r) => ({ id: r.id, name: labelOf(r.id, r.name), trial: r.state === 'trial' }))),
    };
  }

  private async byIds<T>(select: string, params: Param[], ids: string[]): Promise<T[]> {
    return ids.length ? this.db.all<T>(`${select} (${ids.map((_, i) => `$${params.length + i + 1}`).join(', ')})`, [...params, ...ids]) : [];
  }

  /** 친 글로 찾는 조건($2). 휴대폰 번호, 사업자번호, 이름 차례로 본다. */
  private find(q: string): { where: string; params: Param[]; phone: boolean } {
    if (!q) return { where: 'TRUE', params: [], phone: false };
    const ci = this.svc.phoneIdOf(q);
    if (ci) return { where: 'm.id = (SELECT id FROM accounts WHERE pass_ci_hmac = $2)', params: [ci], phone: true };
    const no = q.replace(/[\s-]/g, '');
    if (/^[1-9][0-9]{9}$/.test(no)) return { where: 'EXISTS (SELECT 1 FROM member_businesses b WHERE b.account_id = m.id AND b.reg_no = $2)', params: [no], phone: false };
    return { where: "LOWER(COALESCE(m.name, '회원 ' || UPPER(SUBSTR(m.id, 1, 4)))) LIKE $2 ESCAPE '!'", params: [`%${q.toLowerCase().replace(/[!%_]/g, '!$&')}%`], phone: false };
  }

  async members(by: string, o: { q: string; state: MemberState | 'soon' | null; offset: number }): Promise<Record<string, unknown>> {
    const now = this.now();
    const q = o.q.trim();
    const f = this.find(q);
    const n = await this.counts(f.where, [now, ...f.params]);
    const all = n.by.trial + n.by.paid + n.by.failed + n.by.promo + n.by.ended;
    const state = o.state === 'soon' ? SOON : o.state ? `m.state = '${o.state}'` : q ? 'TRUE' : "m.state <> 'deleted'";
    const k = f.params.length + 2;
    const rows = await this.db.all<Row>(`SELECT m.* FROM ${this.from} WHERE ${f.where} AND ${state} ORDER BY m.created_at DESC, m.id LIMIT $${k} OFFSET $${k + 1}`, [now, ...f.params, PAGE, o.offset]);
    if (f.phone && o.offset === 0) await this.log(this.db, by, 'phone_find', rows[0]?.id ?? null);
    const businesses = await this.byIds<{ account_id: string; reg_no: string }>('SELECT account_id, reg_no FROM member_businesses WHERE account_id IN', [], rows.map((r) => r.id));
    const ai = await monthByMember(this.gateway, now);
    return {
      counts: { all, ...n.by },
      total: o.state === 'soon' ? n.soon : o.state ? n.by[o.state] : q ? all + n.by.deleted : all,
      rows: rows.map((r) => ({ ...this.memberOf(r), businesses: businesses.filter((b) => b.account_id === r.id).map((b) => b.reg_no), aiUsd: ai.get(r.id) ?? 0 })),
    };
  }

  async member(by: string, id: string): Promise<Record<string, unknown>> {
    const row = await this.db.one<Row>(`SELECT m.* FROM ${this.from} WHERE m.id = $2`, [this.now(), id]);
    if (!row) return fail('request.not_found');
    await this.log(this.db, by, 'view', id);
    const businesses = await this.db.all<{ reg_no: string; others: number }>('SELECT b.reg_no, (SELECT COUNT(*) FROM member_businesses o WHERE o.reg_no = b.reg_no AND o.account_id <> b.account_id) AS others FROM member_businesses b WHERE b.account_id = $1 ORDER BY b.added_at, b.reg_no', [id]);
    const devices = await this.db.all<{ name: string; state: string }>("SELECT name, state FROM devices WHERE account_id = $1 AND state IN ('active', 'suspended') ORDER BY registered_at", [id]);
    return {
      ...this.memberOf(row),
      named: row.name !== null,
      businesses: businesses.map((b) => ({ no: b.reg_no, others: Number(b.others) })),
      joinedAt: Number(row.created_at),
      nextCharge: (row.sub === 'active' || row.sub === 'past_due') && row.renew_at !== null ? { at: Number(row.renew_at), amount: PLAN.amountKrw } : null,
      devices: devices.map((d) => d.name),
      ...(await memberAi(this.gateway, this.now(), id)),
      payments: await this.payRows('p.account_id = $2', [id]),
    };
  }

  private async payRows(where: string, params: Array<string | number>): Promise<Payment[]> {
    const mode = this.svc.billingMode;
    if (!mode) return [];
    const rows = await this.db.all<{ order_id: string; account_id: string; amount: number; at: number; status: Payment['status']; refund_amount: number | null; payment_key: string | null; who: string | null }>(
      `SELECT p.order_id, p.account_id, p.amount, p.at, p.status, p.refund_amount, p.payment_key, COALESCE(i.name, x.name) AS who FROM payments p LEFT JOIN member_info i ON i.account_id = p.account_id LEFT JOIN payer_archive x ON x.account_id = p.account_id WHERE p.mode = $1 AND p.status <> 'charging' AND ${where} ORDER BY p.at DESC, p.order_id`,
      [mode, ...params],
    );
    return rows.map((r) => ({ id: r.order_id, accountId: r.account_id, name: labelOf(r.account_id, r.who), amount: Number(r.amount), at: Number(r.at), status: r.status, refund: num(r.refund_amount), refundable: r.status === 'paid' && r.payment_key !== null }));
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

  /** 프로모션 끝(그날 끝까지). 답을 못 받은 결제가 있으면 먼저 그 답부터 받는다. */
  async promo(by: string, id: string, until: number): Promise<void> {
    this.checkPromo(until);
    if (!(await this.svc.settleCharges(id))) fail('account.charge_running');
    await this.db.tx(async (q) => {
      const a = await q.one<{ status: string }>(`SELECT status FROM accounts WHERE id = $1${q.forUpdate}`, [id]);
      if (a?.status !== 'active') fail('request.not_found');
      if (!(await this.svc.setPromo(q, id, until))) fail('account.charge_running');
      await this.log(q, by, 'promo', id, until);
    });
  }

  private checkPromo(until: number): void {
    const now = this.now();
    if (until <= now || until > now + 3 * 366 * MS.D) fail('request.param_rejected');
  }

  async rename(by: string, id: string, name: string): Promise<void> {
    await this.db.tx(async (q) => {
      if (!(await q.one('SELECT 1 FROM accounts WHERE id = $1', [id]))) fail('request.not_found');
      await q.run('INSERT INTO member_info (account_id, name) VALUES ($1, $2) ON CONFLICT (account_id) DO UPDATE SET name = excluded.name', [id, name.trim() || null]);
      await this.log(q, by, 'name', id);
    });
  }

  async showPhone(by: string, id: string): Promise<{ phone: string }> {
    const row = await this.db.one<{ phone_sealed: Buffer | null }>('SELECT phone_sealed FROM member_info WHERE account_id = $1', [id]);
    const phone = this.svc.openPhone(id, row?.phone_sealed ?? null);
    if (!phone) return fail('request.not_found');
    await this.log(this.db, by, 'phone_view', id);
    return { phone };
  }

  async changePhone(by: string, id: string, typed: string): Promise<void> {
    const ci = this.svc.phoneIdOf(typed);
    if (!ci) return fail('request.param_rejected');
    await this.db.tx(async (q) => {
      if ((await this.svc.movePhone(q, id, ci, typed.replace(/[\s-]/g, ''))) === 'taken') fail('account.phone_taken');
      await this.log(q, by, 'phone', id);
    });
  }

  async add(by: string, o: { phone: string; name: string; until: number | null }): Promise<{ id: string; created: boolean }> {
    const ci = this.svc.phoneIdOf(o.phone);
    if (!ci) return fail('request.param_rejected');
    if (o.until !== null) this.checkPromo(o.until);
    return this.db.tx(async (q) => {
      const { id, created } = await this.svc.openAccount(q, ci, null);
      if (!created) return { id, created };
      await this.svc.saveMember(q, id, { name: o.name.trim() });
      await this.log(q, by, 'add', id);
      if (o.until !== null) {
        await this.svc.setPromo(q, id, o.until);
        await this.log(q, by, 'promo', id, o.until);
      }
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

  /** 바꾼 일만 보인다. 회원을 본 기록과 운영자를 뺀 기록은 표에만 남는다. */
  async history(offset: number): Promise<Record<string, unknown>> {
    const rows = await this.db.all<{ at: number; name: string; account_id: string | null; act: Act; val: number | null; target: string | null; who: string | null }>(
      "SELECT l.at, l.name, l.account_id, l.act, l.val, l.target, i.name AS who FROM admin_log l LEFT JOIN member_info i ON i.account_id = l.account_id WHERE l.act NOT IN ('view', 'phone_find', 'operator_removed') ORDER BY l.at DESC, l.id LIMIT $1 OFFSET $2",
      [PAGE + 1, offset],
    );
    return { more: rows.length > PAGE, rows: rows.slice(0, PAGE).map((r) => ({ at: Number(r.at), by: r.name, member: r.account_id && labelOf(r.account_id, r.who), act: r.act, val: num(r.val), target: r.act === 'operator_email' ? null : r.target })) };
  }
}
