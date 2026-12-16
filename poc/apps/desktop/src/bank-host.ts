import { randomBytes } from 'node:crypto';
import { BANK_ROLES, parseBankStatement, parseHometaxIssueList, sniffFormat, type BankMapping, type BankParse } from '@sax/docparse';
import type { SheetOutput } from '@sax/docparse/sandbox';
import { BANK_CONSENT_VERSION, type BANK_SHELL_METHODS } from './bank-ipc.ts';
import { bigWon } from '@sax/remote';
import type { BoardCard, BoardItem } from './board.ts';
import type { ParamsOf } from './ipc.ts';
import type { InvoiceBook } from './agent-chat.ts';
import type { VatDue } from '@sax/engine';

export type EngineRpc = (method: string, params?: Record<string, unknown>) => Promise<unknown>;
export type PickKind = 'statement' | 'invoices';

interface BankHostPorts {
  rpc: EngineRpc;
  profileId: () => Promise<string | null>;
  pick: (kind: PickKind) => Promise<Uint8Array | null>;
  readSheet: (bytes: Uint8Array) => Promise<SheetOutput>;
  log: (name: string, data?: Record<string, string | number | boolean>) => void;
  now?: () => number;
}

const PENDING_MS = 5 * 60_000;

function preview(token: string, r: BankParse, accounts: Array<{ id: string; last4: string }>) {
  return {
    token,
    ok: r.rows.length > 0,
    headers: r.headers,
    mapping: r.mapping?.columns ?? {},
    sample: r.sample,
    rows: r.rows.length,
    skipped: r.skipped,
    period: r.period,
    totals: r.totals,
    bankHint: r.bankHint,
    accountLast4: r.accountLast4,
    suggestedAccountId: (r.accountLast4 && accounts.find((a) => a.last4 === r.accountLast4)?.id) || (accounts.length === 1 ? accounts[0]!.id : null),
    warnings: r.warnings,
  };
}

const extOf = (bytes: Uint8Array): string => {
  const f = sniffFormat(bytes);
  return 'format' in f && (f.format === 'xlsx' || f.format === 'xls' || f.format === 'csv' || f.format === 'html') ? f.format : 'bin';
};

export class BankHost {
  private readonly ports: BankHostPorts;
  private pending: { token: string; at: number; bytes: Uint8Array; out: SheetOutput; signature: string | null; ext: string } | null = null;

  constructor(ports: BankHostPorts) {
    this.ports = ports;
  }

  private now(): number {
    return this.ports.now?.() ?? Date.now();
  }

  private async pid(): Promise<string> {
    const id = await this.ports.profileId();
    if (!id) throw new Error('profile_not_found');
    return id;
  }

  async call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    return (await this.ports.rpc(method, { profileId: await this.pid(), ...params })) as T;
  }

  private drop(): void {
    if (this.pending) this.pending.bytes.fill(0);
    this.pending = null;
  }

  private async read(bytes: Uint8Array): Promise<SheetOutput> {
    const f = sniffFormat(bytes);
    if (!('format' in f) || f.format === 'pdf' || f.format === 'jpeg' || f.format === 'png') throw new Error('unsupported_format');
    return this.ports.readSheet(bytes);
  }

  async pickStatement(): Promise<unknown> {
    const bytes = await this.ports.pick('statement');
    if (!bytes) return null;
    const out = await this.read(bytes);
    let r = parseBankStatement(out);
    if (r.signature) {
      const remembered = (await this.ports.rpc('db.query.bank.format', { signature: r.signature }).catch(() => null)) as { mapping: BankMapping | null } | null;
      if (remembered?.mapping) {
        const again = parseBankStatement(out, remembered.mapping);
        if (again.rows.length) r = { ...again, signature: r.signature };
      }
    }
    this.drop();
    const token = randomBytes(8).toString('hex');
    this.pending = { token, at: this.now(), bytes, out, signature: r.signature, ext: extOf(bytes) };
    this.ports.log('bank.statement_read', { rows: r.rows.length, skipped: r.skipped, auto: r.mapping ? 'yes' : 'no' });
    return preview(token, r, await this.call<Array<{ id: string; last4: string }>>('db.query.bank.accounts'));
  }

  private held(token: unknown) {
    const p = this.pending;
    if (!p || p.token !== token || this.now() - p.at > PENDING_MS) {
      this.drop();
      throw new Error('preview_expired');
    }
    return p;
  }

  private mappingOf(p: { out: SheetOutput }, cols: Record<string, unknown> | undefined): BankMapping | null {
    if (!cols) return null;
    const auto = parseBankStatement(p.out).mapping;
    const sheet = auto?.sheet ?? p.out.sheets.find((s) => !s.hidden)?.name ?? '';
    const headerRow = typeof cols.headerRow === 'number' && Number.isInteger(cols.headerRow) && cols.headerRow >= 0 && cols.headerRow < 40 ? cols.headerRow : (auto?.headerRow ?? 0);
    const columns: BankMapping['columns'] = {};
    for (const role of BANK_ROLES) {
      const v = cols[role];
      if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 256) columns[role] = v;
    }
    return { sheet, headerRow, columns };
  }

  async previewStatement(token: unknown, cols: Record<string, unknown> | undefined): Promise<unknown> {
    const p = this.held(token);
    const r = parseBankStatement(p.out, this.mappingOf(p, cols));
    return preview(p.token, r, await this.call<Array<{ id: string; last4: string }>>('db.query.bank.accounts'));
  }

  async commitStatement(token: unknown, accountId: string, cols: Record<string, unknown> | undefined): Promise<unknown> {
    const p = this.held(token);
    const mapping = this.mappingOf(p, cols);
    const r = parseBankStatement(p.out, mapping);
    if (!r.rows.length) throw new Error('no_rows');
    const res = await this.call('bank.importTxns', {
      accountId, rows: r.rows, source: 'file', signature: p.signature, mapping: mapping ? r.mapping : undefined, file: { bytes: p.bytes, ext: p.ext },
    });
    this.drop();
    this.ports.log('bank.statement_imported', { rows: r.rows.length });
    return res;
  }

  cancelStatement(): void {
    this.drop();
  }

  async pickInvoices(): Promise<unknown> {
    const bytes = await this.ports.pick('invoices');
    if (!bytes) return null;
    const out = await this.read(bytes);
    const r = parseHometaxIssueList(out);
    if (!r.rows.length) {
      bytes.fill(0);
      return { ok: false, warnings: r.warnings, skipped: r.skipped };
    }
    const res = (await this.call('bank.importInvoices', { rows: r.rows, file: { bytes, ext: extOf(bytes) } })) as Record<string, unknown>;
    this.ports.log('bank.invoices_imported', { rows: r.rows.length, duplicates: r.duplicates });
    return { ok: true, rows: r.rows.length, duplicates: r.duplicates, period: r.period, ...res };
  }

  async receivables(): Promise<UnpaidRow[] | null> {
    const o = await this.call<{ accounts: unknown[]; unpaid: UnpaidView[] }>('db.query.bank.overview');
    if (!o.accounts.length) return null;
    return o.unpaid.filter((v) => v.status !== 'arrived').map((v) => unpaidRow(v));
  }

  async payables(): Promise<Array<UnpaidRow & { dueOn: string | null }> | null> {
    const o = await this.call<{ accounts: unknown[]; payables: { unpaid: Array<UnpaidView & { dueOn: string | null; promisedOn: string | null }> } }>('db.query.bank.overview');
    if (!o.accounts.length) return null;
    return o.payables.unpaid.map((v) => ({ ...unpaidRow(v), dueOn: v.promisedOn ?? v.dueOn }));
  }

  /** 그달 매출이나 매입 세금계산서 칸(리포트와 같은 숫자, ADR-072). amount가 null이면 홈택스 목록을 아직 못 받았다 */
  async invoices(kind: 'sale' | 'purchase', month: string): Promise<InvoiceMonth> {
    type L = { amount: number | null; partial: boolean };
    const r = await this.call<{ line: L; side: Record<string, L> & { total: L }; lastAt: string | null; rows: Array<{ counterpartyId: string | null; counterparty: string | null; writtenOn: string; total: number; tax: number | null; item: string | null }> }>('db.query.bank.invoices', { kind, month });
    const names = kind === 'sale' ? BOOK_SALE_PARTS : BOOK_PURCHASE_PARTS;
    return {
      line: r.line,
      book: { total: r.side.total, parts: names.map(([key, name]) => ({ name, line: r.side[key]!, ...(OPTIONAL_PARTS.has(key) ? { optional: true } : {}) })) },
      asOf: r.lastAt,
      rows: r.rows.map((v) => ({ counterpartyId: v.counterpartyId, counterparty: v.counterparty ?? '거래처', date: v.writtenOn, total: v.total, supply: v.tax === null ? null : v.total - v.tax, tax: v.tax, item: v.item })),
    };
  }

  /** 다음에 낼 부가세 신고(리포트와 같은 장부, ADR-072) */
  vat(): Promise<VatDue> {
    return this.call<VatDue>('db.query.bank.vat');
  }

  async cashFlowBrief(month?: string): Promise<CashFlowBrief | null> {
    const r = await this.call<CashFlowResultLike>('db.query.bank.cashflow', month ? { month } : {});
    if (!r.month.hasAccounts) return null;
    const m = r.month;
    return {
      month: m.month, through: m.to, complete: m.complete, missingAccounts: m.missing.length,
      noData: m.missing.length >= r.snapshot.balance.accounts.length && m.missing.every((g) => !g.coverTo),
      in: m.cash.in, out: m.cash.out, net: m.cash.net, accrual: m.accrual, collectionRate: m.collectionRate,
      unknown: { inTotal: m.unknown.inTotal, outTotal: m.unknown.outTotal, inCount: m.unknown.inCount, outCount: m.unknown.outCount },
      balance: r.snapshot.balance.total, balancePartial: r.snapshot.balance.partial, next30: r.snapshot.next30, aging: r.snapshot.aging,
      collectDays: r.snapshot.collectDays.overall, payDays: r.snapshot.payDays,
      slowest: r.snapshot.collectDays.byCounterparty.slice(0, 3).map((c) => ({ counterparty: c.cpName ?? '거래처', days: c.days, count: c.count })),
      topCustomer: r.snapshot.concentration.top1 ? { counterparty: r.snapshot.concentration.top1.cpName ?? '거래처', share: r.snapshot.concentration.top1.share } : null,
      alerts: r.alerts.map((a) => {
        const { counterpartyKey, ...rest } = a;
        void counterpartyKey;
        return 'cpName' in rest ? { ...rest, cpName: rest.cpName ?? '거래처' } : rest;
      }),
    };
  }

  async cashFlowValues(month: string): Promise<{ complete: boolean; through: string; in: number | null; out: number | null; net: number | null; balance: number | null; nextIn: number; nextOut: number } | null> {
    const b = await this.cashFlowBrief(month);
    if (!b) return null;
    return { complete: b.complete, through: b.through, in: b.noData ? null : b.in.total, out: b.noData ? null : b.out.total, net: b.noData ? null : b.net, balance: b.balance, nextIn: b.next30.payIn ?? 0, nextOut: (b.next30.payOut ?? 0) + (b.next30.payOverdue ?? 0) };
  }

  async boardCards(): Promise<BoardCard[]> {
    let s: BankSummaryLike;
    try {
      s = await this.call<BankSummaryLike>('db.query.bank.summary');
    } catch {
      return [];
    }
    return bankBoardCards(s);
  }
}

interface UnpaidView {
  counterpartyId: string | null;
  cpName: string | null;
  writtenOn: string;
  total: number;
  tax: number | null;
  remaining: number;
  status: string;
}
type UnpaidRow = ReceivableRow & { supply: number | null; unconfirmed?: true };

const unpaidRow = (v: UnpaidView): UnpaidRow => ({
  counterpartyId: v.counterpartyId, counterparty: v.cpName ?? '거래처', date: v.writtenOn, total: v.remaining,
  supply: v.tax === null ? null : Math.round((v.remaining * (v.total - v.tax)) / v.total),
  ...(v.status === 'unknown' ? { unconfirmed: true as const } : {}),
});

/** 리포트 그달 칸의 이름(세금계산서 다음 갈래들). 순서대로 보인다 */
const BOOK_SALE_PARTS = [['invoices', '세금계산서'], ['cardSales', '카드'], ['cashReceipts', '현금영수증'], ['cashSales', '현금']] as const;
const BOOK_PURCHASE_PARTS = [['invoices', '세금계산서'], ['card', '카드'], ['cashReceipts', '현금영수증'], ['receipts', '영수증'], ['payroll', '급여']] as const;
/** 사장님이 넣은 달만 있는 갈래(현금 매출, 급여). 비어 있으면 모름이 아니라 없음이다 */
const OPTIONAL_PARTS = new Set<string>(['cashSales', 'payroll']);

export interface InvoiceMonth {
  line: { amount: number | null; partial: boolean };
  book: InvoiceBook;
  /** 마지막으로 홈택스 자료를 받은 시각 */
  asOf: string | null;
  rows: Array<ReceivableRow & { supply: number | null; tax: number | null; item: string | null }>;
}

export interface ReceivableRow {
  counterpartyId: string | null;
  counterparty: string;
  date: string;
  total: number | null;
}

interface CashFlowResultLike {
  month: {
    month: string; to: string; complete: boolean; hasAccounts: boolean; missing: Array<{ coverTo: string | null }>;
    cash: { in: { total: number; by: Record<string, number> }; out: { total: number; by: Record<string, number> }; net: number };
    accrual: Record<string, number | null>; collectionRate: number | null;
    unknown: { inTotal: number; outTotal: number; inCount: number; outCount: number };
  };
  snapshot: {
    balance: { total: number | null; partial: boolean; accounts: unknown[] };
    next30: Record<string, number>; aging: Record<string, number>; payDays: number | null;
    collectDays: { overall: number | null; byCounterparty: Array<{ cpName: string | null; days: number; count: number }> };
    concentration: { top1: { cpName: string | null; share: number } | null };
  };
  alerts: Array<{ id: string; kind: string; cpName?: string | null; counterpartyKey?: string }>;
}

interface CashFlowBrief {
  month: string;
  through: string;
  complete: boolean;
  missingAccounts: number;
  noData: boolean;
  in: { total: number; by: Record<string, number> };
  out: { total: number; by: Record<string, number> };
  net: number;
  accrual: Record<string, number | null>;
  collectionRate: number | null;
  unknown: { inTotal: number; outTotal: number; inCount: number; outCount: number };
  balance: number | null;
  balancePartial: boolean;
  next30: Record<string, number>;
  aging: Record<string, number>;
  collectDays: number | null;
  payDays: number | null;
  slowest: Array<{ counterparty: string; days: number; count: number }>;
  topCustomer: { counterparty: string; share: number } | null;
  alerts: Array<Record<string, unknown>>;
}

export interface BankSummaryLike {
  today: string;
  latestDay: string | null;
  stale: boolean;
  hasAccounts: boolean;
  unpaidCount: number;
  overdueCount: number;
  overdueTotal: number;
  oldestOverdue: { cpName: string | null; writtenOn: string; daysOver: number } | null;
  reviewCount: number;
}

const md = (iso: string) => `${Number(iso.slice(5, 7))}월 ${Number(iso.slice(8, 10))}일`;

export function bankBoardCards(s: BankSummaryLike): BoardCard[] {
  const items: BoardItem[] = [];
  const target = { to: 'view' as const, view: 'bank' as const };
  if (s.unpaidCount > 0) {
    const basis = s.latestDay ? `거래내역 ${md(s.latestDay)}까지 반영` : '거래내역을 아직 올리지 않았어요';
    const item = !s.latestDay
      ? { id: 'bank-stale', label: `받을 돈 ${s.unpaidCount}건, 입금 확인 전`, detail: basis, tone: null, target }
      : s.stale
      ? { id: 'bank-stale', label: '거래내역이 오래됐어요', detail: basis, tone: 'attention' as const, target }
      : s.overdueCount > 0
        ? { id: 'bank-overdue', label: `기한 지난 받을 돈 ${s.overdueCount}건, ${bigWon(s.overdueTotal)}`, detail: s.oldestOverdue ? `가장 오래된 곳 ${s.oldestOverdue.cpName ?? '거래처'}, ${s.oldestOverdue.daysOver}일 지남` : basis, tone: 'late' as const, target: { ...target, filter: 'overdue' } }
        : { id: 'bank-unpaid', label: `기다리는 받을 돈 ${s.unpaidCount}건`, detail: basis, tone: null, target };
    items.push({ ...item, kind: 'unpaid', due: null, showDue: false });
  }
  if (s.reviewCount > 0) items.push({ id: 'bank-review', kind: 'unpaid', label: `맞춰 볼 입금 ${s.reviewCount}건`, detail: '누가 보냈는지 확인해 주세요', due: null, showDue: false, tone: null, target: { ...target, filter: 'review' } });
  return items.length ? [{ kind: 'unpaid', title: '받을 돈', due: null, items }] : [];
}

type BankMethods = typeof BANK_SHELL_METHODS;
type Handlers = { [M in Exclude<keyof BankMethods, 'bank.pickStatement' | 'bank.pickInvoices' | 'bank.refresh' | 'bank.reportPdf' | 'bank.reportFile' | 'bank.reportSync' | 'bank.reportSyncState' | 'bank.reportStop' | 'bank.reportCert' | 'bank.reportCertUse' | 'bank.reportSimpleAuth'>]: (p: ParamsOf<BankMethods[M]>) => unknown };

export function bankShellHandlers(b: BankHost, after: () => void): Handlers {
  const changed = async <T>(p: Promise<T>): Promise<T> => {
    const r = await p;
    after();
    return r;
  };
  return {
    'bank.overview': () => b.call('db.query.bank.overview'),
    'bank.summary': () => b.call('db.query.bank.summary'),
    'bank.partnerSales': () => b.call('db.query.bank.partnerSales'),
    'bank.receivable': (p) => b.call('db.query.bank.receivable', { id: p.id }),
    'bank.consent': () => b.call('bank.consent', { version: BANK_CONSENT_VERSION }),
    'bank.addAccount': (p) => b.call('bank.addAccount', { bank: p.bank, number: p.number, alias: p.alias }),
    'bank.deleteAccount': (p) => changed(b.call('bank.deleteAccount', { id: p.id })),
    'bank.revealAccount': (p) => b.call('bank.revealAccount', { id: p.id }),
    'bank.refreshStatus': async (p) => {
      const j = (await b.call('db.query.bank.refreshStatus', { accountId: p.accountId })) as { state?: string } | null;
      if (j?.state === 'done') after();
      return j;
    },
    'bank.previewStatement': (p) => b.previewStatement(p.token, p.columns),
    'bank.commitStatement': (p) => changed(b.commitStatement(p.token, p.accountId, p.columns)),
    'bank.cancelStatement': () => b.cancelStatement(),
    'bank.accept': (p) => changed(b.call('bank.accept', { txnId: p.txnId, receivableIds: p.ids.split(',').filter(Boolean), closeFee: p.closeFee === true })),
    'bank.acceptMany': (p) =>
      changed(
        b.call('bank.acceptMany', {
          items: p.items.split(';').filter(Boolean).map((x) => {
            const [txnId, ids = '', fee] = x.split('>');
            return { txnId, receivableIds: ids.split(',').filter(Boolean), closeFee: fee === '1' };
          }),
        }),
      ),
    'bank.attach': (p) => changed(b.call('bank.attach', { txnId: p.txnId, receivableId: p.receivableId })),
    'bank.detach': (p) => changed(b.call('bank.detach', { allocId: p.allocId })),
    'bank.reject': (p) => changed(b.call('bank.reject', { txnId: p.txnId, receivableId: p.receivableId })),
    'bank.markReceived': (p) => changed(b.call('bank.markReceived', { receivableId: p.receivableId, method: p.method, amount: p.amount, on: p.on, memo: p.memo })),
    'bank.closeFee': (p) => changed(b.call('bank.closeFee', { receivableId: p.receivableId })),
    'bank.ignoreTxn': (p) => changed(b.call('bank.ignoreTxn', { txnId: p.txnId, reason: p.reason })),
    'bank.assignTxn': (p) => changed(b.call('bank.assignTxn', { txnId: p.txnId, counterpartyId: p.counterpartyId, remember: p.remember === true })),
    'bank.setPromised': (p) => changed(b.call('bank.setPromised', { receivableId: p.receivableId, on: p.on })),
    'bank.exclude': (p) => changed(b.call('bank.exclude', { receivableId: p.receivableId, reason: p.reason })),
    'bank.undo': (p) => changed(b.call('bank.undo', { seq: p.seq })),
    'bank.cpBanking': (p) => b.call('db.query.bank.counterparty', { counterpartyId: p.counterpartyId }),
    'bank.addCpAccount': (p) => changed(b.call('bank.addCpAccount', { counterpartyId: p.counterpartyId, bank: p.bank, number: p.number, holder: p.holder })),
    'bank.deleteCpAccount': (p) => changed(b.call('bank.deleteCpAccount', { id: p.id })),
    'bank.addAlias': (p) => changed(b.call('bank.addAlias', { counterpartyId: p.counterpartyId, name: p.name, source: p.learned === true ? 'learned' : 'manual' })),
    'bank.deleteAlias': (p) => changed(b.call('bank.deleteAlias', { id: p.id })),
    'bank.report': (p) => b.call('db.query.bank.report', { month: p.month, months: p.months }),
    'bank.reportAll': (p) => b.call('db.query.bank.reportAll', { month: p.month, months: p.months }),
    'bank.reportLines': (p) => b.call('db.query.bank.reportLines', { month: p.month, months: p.months, side: p.side, category: p.category }),
    // 리포트 목록에서 고친 갈래는 같은 통장 표시의 다음 거래에도 따른다(ADR-068 결정 4)
    'bank.categorize': (p) => changed(b.call('bank.categorize', { txnId: p.txnId, category: p.category, remember: true })),
    'bank.setPayTerms': (p) => {
      const n = typeof p.n === 'number' && Number.isInteger(p.n) ? p.n : 30;
      const terms = p.kind === 'default' ? null : p.kind === 'days' ? { kind: 'days', n } : p.kind === 'next_month_day' ? { kind: 'next_month_day', d: n } : { kind: p.kind };
      return changed(b.call('bank.setPayTerms', { counterpartyId: p.counterpartyId, terms }));
    },
  };
}
