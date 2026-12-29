import { balanceOf, bankGap, cashFlowMonths, classifyTxns, creditOf, shiftMonth, weightedDays, type BankGap, type CashFlowMonth, type CashFlowSnapshot, type CfAccount, type CfInput, type CfInvoice, type HometaxKind } from './cashflow.ts';
import { HOMETAX_STALE_DAYS, kstDayOf, settledThrough, SYNC_KINDS, type SyncKind } from './hometax-sync.ts';
import { dueDay } from '@sax/chat-core';

/**
 * 월 리포트(ADR-068). 저장하지 않고 장부 입력(ledgerInput) 하나에서 다시 계산한다.
 * 달마다 숫자는 돈 흐름(analyzeCashFlow)의 그 달 결과를 그대로 쓴다. 그래서 리포트와 돈 흐름, 폰 사본의 같은 달 숫자는 늘 같다(결정 10).
 * 이익은 만들지 않는다(ADR-045 결정 4). 받지 못한 자료는 null(확인 못 함)이고 0으로 세지 않는다(결정 7).
 */

export const REPORT_WINDOWS = [1, 3, 6, 12] as const;
export type ReportWindow = (typeof REPORT_WINDOWS)[number];

/** 묶음 한 칸. null이면 기간 안에 받은 자료가 하나도 없다. partial이면 기간 일부만 받았다 */
export interface Line {
  amount: number | null;
  partial: boolean;
}

export interface ReportSales {
  invoices: Line;
  cashReceipts: Line;
  cardSales: Line;
  cashSales: Line;
  total: Line;
}

export interface ReportPurchase {
  invoices: Line;
  card: Line;
  cashReceipts: Line;
  receipts: Line;
  payroll: Line;
  total: Line;
}

export interface ReportBank {
  in: number;
  out: number;
  net: number;
  /** 내 다른 계좌로 보낸 돈에서 받은 돈을 뺀 값. 연결한 계좌끼리 옮긴 돈은 0이 된다 */
  ownOut: number;
  complete: boolean;
  hasAccounts: boolean;
}

export type BankLines = { in: Record<string, { amount: number; count: number }>; out: Record<string, { amount: number; count: number }> };

export interface ReportMonth {
  month: string;
  inWindow: boolean;
  sales: ReportSales;
  purchase: ReportPurchase;
  bank: ReportBank;
  /** 그달 통장 갈래(폰 사본이 기간 합을 스스로 낸다) */
  bankLines: BankLines;
  /** 작년 같은 달의 매출, 매입 합계(작년과 비교 점선) */
  lastYear: { sales: Line; purchase: Line };
}

/** pct는 앞 값이 0 이하이거나 지금 값이 음수이거나 10배 넘게 늘거나 반올림해 0%면 null(금액 차이만 말한다) */
export interface Change {
  diff: number;
  pct: number | null;
}

const PCT_MAX = 1000;

function changeOf(cur: Line, prev: Line, comparable = true): Change | null {
  if (cur.amount === null || prev.amount === null || !comparable || (prev.partial && !cur.partial)) return null;
  const diff = cur.amount - prev.amount;
  const ratio = (diff / prev.amount) * 100;
  const pct = prev.amount > 0 && cur.amount >= 0 ? Math.sign(ratio) * Math.round(Math.abs(ratio)) : null;
  return { diff, pct: pct !== null && pct !== 0 && pct < PCT_MAX ? pct : null };
}

function lastYearSalesChange(cur: Line, lastYear: Line[]): Change | null {
  if (cur.partial || !lastYear.length || !lastYear.every((l) => l.amount !== null && !l.partial)) return null;
  return changeOf(cur, { amount: lastYear.reduce((a, l) => a + l.amount!, 0), partial: false });
}

/** 앞 기간보다 매출이 많이 바뀐 거래처와 품목(왜 늘었을까/줄었을까). 금액 차이가 큰 것부터 */
export interface ReportWhy {
  kind: 'partner' | 'item';
  name: string | null;
  delta: number;
}

export interface RankRow {
  key: string;
  name: string | null;
  count: number;
  amount: number;
  share: number;
  /** 거래처 줄만: 받은(낸) 돈과 남은 돈 */
  settled?: number;
  remaining?: number;
  /** 거래처 줄만: 남은 돈 가운데 기한이 지난 것 */
  late?: number;
  /** 거래처 줄만: month에서 끝나는 12달의 달마다 금액(오래된 달이 앞). 기간과 상관없이 늘 12달이다(폰 거래처 시트, 결정 8) */
  monthly?: number[];
  /** 거래처 줄만: 그 12달에 다 받은(낸) 세금계산서가 작성일에서 받기까지 걸린 날의 금액 가중 평균. 다 받은 것이 없으면 null */
  days?: number | null;
}

export interface Ranking {
  top: RankRow[];
  rest: { n: number; count: number; amount: number; share: number; remaining?: number } | null;
  total: number;
  /** 앱에서 발급한 것과 앱 밖에서 발급한 것(매출 세금계산서 말풍선) */
  split?: { ledger: { count: number; amount: number }; outside: { count: number; amount: number } };
}

export interface ReportReceivable {
  received: number;
  left: number;
  late: { count: number; amount: number };
  unconfirmed: { count: number; amount: number };
}

/** 고른 달이 든 부가세 과세기간(1기 1월부터 6월, 2기 7월부터 12월)에서 고른 달까지. 매입은 세금계산서 부가세만 센다 */
export interface ReportVat {
  half: 1 | 2;
  /** false면 법인의 예정신고 기간(1~3월, 7~9월) */
  final: boolean;
  from: string;
  to: string;
  periodTo: string;
  sale: number | null;
  saleCount: number;
  purchase: number | null;
  deadline: string;
  /** 카드, 현금영수증, 현금 매출까지 더한 매출 세액과, 공제받는 카드, 현금영수증까지 더한 매입 세액(vatTotals) */
  saleAll: number | null;
  purchaseAll: number | null;
  /** 지금까지 받은 세액. 받은 자료 가운데 세액을 못 더한 것이 있으면 null */
  soFar: { sale: number | null; purchase: number | null };
  /** 낼 부가세 어림(vatNet). 음수면 돌려받는다. 매출 쪽과 매입 쪽 자료를 다 받았을 때만 있고, 하나라도 못 받았으면 null. 금액으로 말해도 되는 것은 이 칸뿐이다 */
  due: number | null;
  /** 매출 쪽(세금계산서, 카드 매출, 현금영수증)과 매입 쪽(세금계산서, 사업용 카드, 현금영수증) 자료를 신고 기간 끝까지 다 받았나. saleAll, purchaseAll은 받은 것만 더한 값이다 */
  saleComplete: boolean;
  purchaseComplete: boolean;
  /** 신고 기간 끝까지의 자료가 다 들어오는 날. 날짜로 말할 수 없으면(받기를 못 했다 등) null */
  nextArrival: string | null;
  /** nextArrival이 가리키는, 가장 늦게 들어오는 자료의 받기 종류. nextArrival이 null이면 null */
  nextArrivalKind: SyncKind | null;
  /** 면세사업자는 부가세 신고가 없고, 간이과세자는 업종별 비율로 낸다. 일반이 아니면 PC, 폰, PDF가 부가세 칸을 그리지 않는다 */
  regime: VatRegime;
  /** 홈택스 매출이나 매입 세금계산서 목록을 아직 다 받지 못한 달(YYYY-MM). 이 달이 있으면 세액 합을 모른다 */
  waiting: string[];
}

export type ReportNote =
  | ({ kind: 'account_gap'; accountId: string; bank: string; last4: string } & BankGap)
  | { kind: 'no_accounts' }
  | { kind: 'hometax_stale'; lastAt: string | null; days: number | null };

/** 홈택스 자료 종류마다 어디까지 받았나(through)와, 고른 달을 아직 하나도 알 수 없으면 그 달이 다 들어오는 날(expectedOn, ADR-072 결정 4) */
export interface ReportArrival {
  kind: HometaxKind;
  through: string | null;
  expectedOn: string | null;
  /** 받은 적은 있는데 고른 기간 몫은 하나도 받지 못했다(받기 실패 등). 화면은 "9월분 못 받았어요" */
  missing: boolean;
}

export interface LeftOut {
  months: string[];
  name: string;
}

export interface ReportResult {
  today: string;
  month: string;
  months: ReportWindow;
  from: string;
  to: string;
  sales: ReportSales;
  purchase: ReportPurchase;
  bank: ReportBank;
  /** 바로 앞 같은 길이 기간의 합계(지난달보다). comparable이 false면 두 기간에 받은 자료가 달라 늘고 줄었다고 말하지 않는다. cardless면 이번 기간에 카드 자료가 아직 없어 앞 기간에서도 카드 금액을 모두 뺐다. 앞 기간 일부 달의 카드만 빼야 하면 비교하지 않는다. sameDays는 이번 기간이 아직 끝나지 않아 앞 기간에서 같은 날수만 센 날들이고, 앞 기간 전체를 세면 null이다 */
  prev: { sales: Line; purchase: Line; comparable: { sales: boolean; purchase: boolean }; cardless: { sales: boolean; purchase: boolean }; sameDays: { from: string; to: string } | null };
  /** 받지 못해 합계, 칸, 순위에서 통째로 뺀 달("4~6월"). 모든 달에 못 받은 것이 있으면 달 대신 그 자료("세금계산서")를 빼고 months는 비어 있다. 다 받았거나 합계를 모르면 null */
  without: { sales: LeftOut | null; purchase: LeftOut | null };
  /** 앞 기간(lastYearSales는 작년 같은 달들)보다 얼마나 바뀌었나. 비교할 수 없으면 null */
  change: { sales: Change | null; purchase: Change | null; lastYearSales: Change | null };
  receivable: ReportReceivable;
  /** 앞 기간과 비교할 수 없으면 빈 줄 */
  why: ReportWhy[];
  vat: ReportVat;
  series: ReportMonth[];
  partners: { sale: Ranking; purchase: Ranking };
  items: { sale: Ranking; purchase: Ranking };
  bankLines: BankLines;
  balance: CashFlowSnapshot['balance'];
  /** 자료가 어디까지인지. 계좌는 가장 늦게 받은 계좌 기준(가장 이른 날), 홈택스는 마지막으로 받은 날 */
  through: { bank: string | null; hometax: string | null };
  /** 마지막으로 홈택스 자료를 받은 시각(UTC ISO). 화면 머리의 "업데이트" 시각 */
  hometaxAt: string | null;
  notes: ReportNote[];
  arrivals: ReportArrival[];
  /** 홈택스 세금계산서를 다 받은 가장 앞 달(YYYY-MM). 받은 적이 없으면 null. 화면은 이 달 앞이 드는 기간으로 넘기지 않는다 */
  since: string | null;
}

export type VatRegime = 'general' | 'simple' | 'exempt';

export interface ReportInput extends Omit<CfInput, 'month'> {
  /** 마지막으로 홈택스 자료를 받은 시각(성공한 회차). 받은 적이 없으면 null */
  hometaxLastAt: string | null;
  /** 법인 사업자(법인등록번호가 있거나 사업자번호가 법인 코드). 부가세 과세기간이 석 달이다 */
  corporate?: boolean;
  /** 부가세 갈래(국세청 과세 유형, 모르면 사업자번호). 없으면 일반 */
  regime?: VatRegime;
}

const TOP = 10;

const lastDay = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const ratio = (n: number, all: number) => (all > 0 ? Math.round((n / all) * 1000) / 1000 : 0);

/** 품목명 묶기 열쇠: 앞뒤 공백, 겹친 공백, "외 n건" 꼬리를 뗀다. 모델로 묶지 않는다(ADR-045 결정 2) */
export function itemKey(name: string | null | undefined): string | null {
  if (typeof name !== 'string') return null;
  const k = name.replace(/\s+/g, ' ').trim().replace(/\s*외\s*\d+\s*(건|개|종)?$/, '').trim();
  return k || null;
}

const line = (vals: Array<number | null>): Line => {
  const known = vals.filter((v): v is number => v !== null);
  return { amount: known.length ? known.reduce((a, b) => a + b, 0) : null, partial: known.length > 0 && known.length < vals.length };
};
const optional = (vals: Array<number | null>): Line => {
  // 현금매출과 급여는 사장님이 넣은 달만 있다. 넣지 않은 달은 0이 아니라 없음이지만, 묶음 합계를 "확인 못 함"으로 만들지 않는다
  const known = vals.filter((v): v is number => v !== null);
  return { amount: known.length ? known.reduce((a, b) => a + b, 0) : null, partial: false };
};
/**
 * 세금계산서 칸. 홈택스 목록을 덮어 받은 달은 장부 합 그대로, 못 받은 달은 앱에서 발급한 것만 알아서 일부(있으면)나 모름(없으면)이다.
 * 홈택스 받기가 한 번도 끝나지 않았는데 앱 발급분만으로 매출 전체처럼 보이던 것(2026-11-26 실기기: 6건 586원)을 막는다(결정 7).
 */
const invoiceLine = (ms: Array<{ v: number; known: boolean }>): Line => {
  const l = line(ms.map((m) => (m.known || m.v !== 0 ? m.v : null)));
  return { amount: l.amount, partial: l.partial || (l.amount !== null && ms.some((m) => !m.known)) };
};
const receivedLine = (ms: Array<{ v: number | null; known: boolean }>): Line => {
  const l = line(ms.map((m) => m.v));
  return { amount: l.amount, partial: l.partial || (l.amount !== null && ms.some((m) => !m.known)) };
};
const totalOf = (lines: Line[], strict: Line[]): Line => {
  if (strict.every((l) => l.amount === null) && lines.every((l) => !l.amount)) return { amount: null, partial: false };
  const amount = lines.reduce((a, l) => a + (l.amount ?? 0), 0);
  return { amount, partial: strict.some((l) => l.amount === null || l.partial) };
};

const UNKNOWN: Line = { amount: null, partial: false };

function monthLines(ms: CashFlowMonth[], exempt: boolean, skip: ReadonlySet<HometaxKind> = new Set()): { sales: ReportSales; purchase: ReportPurchase; bank: ReportBank } {
  const a = ms.map((m) => m.accrual);
  const got = (kind: HometaxKind, l: Line): Line => (skip.has(kind) ? UNKNOWN : l);
  const whole = (side: Side, total: Line): Line => (ms.some((m) => m.holes[side].some((k) => !skip.has(k))) || (skip.size && !total.amount) ? UNKNOWN : total);
  const sInv = got('sale_invoice', invoiceLine(a.map((x) => ({ v: x.salesInvoices, known: x.invoicesKnown.sale }))));
  const sCr = got('cash_receipt_in', receivedLine(a.map((x) => ({ v: x.cashReceiptsIn, known: x.cashReceiptsKnown.in }))));
  const sCard = got('card_sales', receivedLine(a.map((x) => ({ v: x.cardSales, known: x.cardSalesKnown }))));
  const sCash = optional(a.map((x) => x.cashSales));
  const pInv = got('purchase_invoice', invoiceLine(a.map((x) => ({ v: x.purchaseInvoices, known: x.invoicesKnown.purchase }))));
  const pCard = got('business_card', line(a.map((x) => x.card)));
  const pCr = got('cash_receipt_out', receivedLine(a.map((x) => ({ v: x.cashReceiptsOut, known: x.cashReceiptsKnown.out }))));
  const pRec = line(a.map((x) => x.receipts));
  const pPay = optional(a.map((x) => x.payroll));
  const cin = ms.reduce((s, m) => s + m.cash.in.total, 0);
  const cout = ms.reduce((s, m) => s + m.cash.out.total, 0);
  return {
    // 면세사업자의 전자계산서는 아직 홈택스에서 받지 않는다. 받기 전에는 매출 합계를 다 안 것으로 두지 않는다
    sales: { invoices: sInv, cashReceipts: sCr, cardSales: sCard, cashSales: sCash, total: whole('sales', totalOf([sInv, sCr, sCard, sCash], [sInv, sCr, sCard, ...(exempt ? [{ amount: null, partial: true }] : [])])) },
    purchase: { invoices: pInv, card: pCard, cashReceipts: pCr, receipts: pRec, payroll: pPay, total: whole('purchase', totalOf([pInv, pCard, pCr, pRec, pPay], [pInv, pCard, pCr])) },
    bank: { in: cin, out: cout, net: cin - cout, ownOut: ms.reduce((s, m) => s + m.cash.ownOut, 0), complete: ms.every((m) => m.complete), hasAccounts: ms.some((m) => m.hasAccounts) },
  };
}

type Side = 'sales' | 'purchase';

const KIND_NAME: Record<HometaxKind, string> = { sale_invoice: '세금계산서', purchase_invoice: '세금계산서', cash_receipt_in: '현금영수증', cash_receipt_out: '현금영수증', card_sales: '카드', business_card: '카드' };

function monthNames(months: string[]): string {
  const runs: Array<[string, string]> = [];
  for (const m of months) {
    const last = runs.at(-1);
    if (last && shiftMonth(last[1], 1) === m) last[1] = m;
    else runs.push([m, m]);
  }
  const no = (m: string) => Number(m.slice(5));
  return runs.map(([a, b]) => `${a === b ? '' : `${no(a)}~`}${no(b)}월`).join(', ');
}

function received(ms: CashFlowMonth[], side: Side): { months: CashFlowMonth[]; skip: ReadonlySet<HometaxKind>; without: LeftOut | null } {
  const months = ms.filter((m) => !m.holes[side].length);
  if (months.length === ms.length) return { months, skip: new Set(), without: null };
  if (months.length) {
    const out = ms.filter((m) => m.holes[side].length).map((m) => m.month);
    return { months, skip: new Set(), without: { months: out, name: monthNames(out) } };
  }
  const skip = new Set(ms.flatMap((m) => m.holes[side]));
  return { months: ms, skip, without: { months: [], name: [...skip].map((k) => KIND_NAME[k]).join(', ') } };
}

const wholeOrNone = (known: boolean, amount: number | null) => (known || amount === null ? known : null);
const DAILY_KNOWN: Record<Side, Array<(a: CashFlowMonth['accrual']) => boolean | null>> = {
  sales: [(a) => a.invoicesKnown.sale, (a) => wholeOrNone(a.cashReceiptsKnown.in, a.cashReceiptsIn)],
  purchase: [(a) => a.invoicesKnown.purchase, (a) => wholeOrNone(a.cashReceiptsKnown.out, a.cashReceiptsOut)],
};
const CARD: Record<Side, { known: (a: CashFlowMonth['accrual']) => boolean; amount: (a: CashFlowMonth['accrual']) => number | null }> = {
  sales: { known: (a) => a.cardSalesKnown, amount: (a) => a.cardSales },
  purchase: { known: (a) => a.card !== null, amount: (a) => a.card },
};

function pairMonths(prev: CashFlowMonth[], cur: CashFlowMonth[]): Array<{ prev: CashFlowMonth; cur: CashFlowMonth }> {
  const at = (ms: CashFlowMonth[], i: number) => ms[Math.min(i, ms.length - 1)]!;
  return Array.from({ length: Math.max(prev.length, cur.length) }, (_, i) => ({ prev: at(prev, i), cur: at(cur, i) }));
}

function comparison(pairs: ReturnType<typeof pairMonths>, side: Side): { comparable: boolean; cardless: Set<string> } {
  const card = CARD[side];
  const cardless = pairs.filter((p) => !card.known(p.cur.accrual) && !card.amount(p.cur.accrual));
  const rest = pairs.filter((p) => !cardless.includes(p));
  return {
    cardless: new Set(cardless.map((p) => p.prev.month)),
    comparable: pairs.every((p) => !p.cur.holes[side].length && DAILY_KNOWN[side].every((known) => known(p.cur.accrual) !== null && known(p.prev.accrual) === known(p.cur.accrual))) && rest.every((p) => card.known(p.prev.accrual) === card.known(p.cur.accrual)),
  };
}

function linesOf(ms: CashFlowMonth[]): BankLines {
  const out: BankLines = { in: {}, out: {} };
  for (const m of ms)
    for (const [side, money] of [['in', m.cash.in], ['out', m.cash.out]] as const)
      for (const [k, v] of Object.entries(money.by)) {
        const cur = out[side][k] ?? { amount: 0, count: 0 };
        cur.amount += v;
        cur.count += money.n[k] ?? 0;
        out[side][k] = cur;
      }
  return out;
}

function rank(rows: Array<{ key: string; name: string | null; amount: number; settled?: number; remaining?: number; late?: number }>, withMoney: boolean, topN: number): Ranking {
  const by = new Map<string, RankRow>();
  for (const r of rows) {
    const cur = by.get(r.key) ?? { key: r.key, name: r.name, count: 0, amount: 0, share: 0, ...(withMoney ? { settled: 0, remaining: 0, late: 0 } : {}) };
    cur.count++;
    cur.amount += r.amount;
    if (withMoney) {
      cur.settled! += r.settled ?? 0;
      cur.remaining! += r.remaining ?? 0;
      cur.late! += r.late ?? 0;
    }
    if (r.name) cur.name = r.name;
    by.set(r.key, cur);
  }
  const all = [...by.values()].filter((r) => r.amount !== 0).sort((a, b) => b.amount - a.amount || (a.key < b.key ? -1 : 1));
  const total = all.reduce((s, r) => s + r.amount, 0);
  const plus = (xs: RankRow[]) => xs.reduce((s, r) => s + Math.max(0, r.amount), 0);
  const gross = plus(all);
  for (const r of all) r.share = ratio(Math.max(0, r.amount), gross);
  const top = all.slice(0, topN);
  const rest = all.slice(topN);
  return {
    top, total,
    rest: rest.length
      ? { n: rest.length, count: rest.reduce((s, r) => s + r.count, 0), amount: rest.reduce((s, r) => s + r.amount, 0), share: ratio(plus(rest), gross), ...(withMoney ? { remaining: rest.reduce((s, r) => s + (r.remaining ?? 0), 0) } : {}) }
      : null,
  };
}

function filingDeadline(lastMonth: string): string {
  const next = shiftMonth(lastMonth, 1);
  return dueDay(Number(next.slice(0, 4)), Number(next.slice(5, 7)), 25);
}

const monthsFrom = (first: string, last: string) => Array.from({ length: (Number(last.slice(0, 4)) - Number(first.slice(0, 4))) * 12 + Number(last.slice(5, 7)) - Number(first.slice(5, 7)) + 1 }, (_, i) => shiftMonth(first, i));

/** from부터 to까지 세금계산서 세액. 매입은 그 달들 홈택스 매입 목록을 다 받았을 때만 센다 */
function invoiceTax(input: ReportInput, from: string, to: string, known: (m: string) => boolean) {
  // 부가세는 홈택스에 낸 계산서 그대로 센다. 받을 돈에서 뺀 건(excluded)도 들어간다(F8)
  const live = input.invoices.filter((v) => v.writtenOn >= from && v.writtenOn <= to);
  const taxSum = (xs: CfInvoice[]) => (xs.some((v) => typeof v.tax !== 'number') ? null : xs.reduce((s, v) => s + (v.tax as number), 0));
  const sales = live.filter((v) => v.kind === 'sale');
  return { sale: taxSum(sales), saleCount: sales.length, purchase: monthsFrom(from.slice(0, 7), to.slice(0, 7)).every(known) ? taxSum(live.filter((v) => v.kind === 'purchase')) : null };
}

/** 간이과세자가 그해 1~6월 작성일자로 세금계산서를 냈으면 1~6월분을 7월 25일까지 신고한다(부가가치세법 66조, 예정부과기간 신고) */
const simpleInterim = (input: ReportInput, year: string) =>
  input.regime === 'simple' && input.invoices.some((v) => v.kind === 'sale' && v.writtenOn >= `${year}-01-01` && v.writtenOn <= `${year}-06-30`);

/** 그달이 든 부가세 신고 기간. 법인은 석 달마다 예정·확정 신고, 개인 일반과세자는 여섯 달마다, 간이과세자는 한 해마다 확정 신고하고 1~6월에 세금계산서를 냈으면 그 여섯 달을 예정 신고한다(부가가치세법 48조, 49조, 66조, 67조) */
function vatPeriod(month: string, input: ReportInput) {
  const interim = Number(month.slice(5, 7)) <= 6 && simpleInterim(input, month.slice(0, 4));
  const span = input.corporate ? 3 : input.regime === 'simple' && !interim ? 12 : 6;
  const first = Math.floor((Number(month.slice(5, 7)) - 1) / span) * span + 1;
  const fromM = `${month.slice(0, 4)}-${String(first).padStart(2, '0')}`;
  const lastM = shiftMonth(fromM, span - 1);
  return { fromM, lastM, deadline: filingDeadline(lastM), half: (first <= 6 ? 1 : 2) as 1 | 2, final: input.regime === 'simple' ? !interim : Number(lastM.slice(5, 7)) % 6 === 0 };
}

function vatOf(input: ReportInput, cfMonth: (m: string) => CashFlowMonth, month: string, to: string, known: (m: string) => { sale: boolean; purchase: boolean }): ReportVat {
  const p = vatPeriod(month, input);
  const from = `${p.fromM}-01`;
  const end = [to, lastDay(p.lastM)].sort()[0]!;
  const waiting = monthsFrom(p.fromM, end.slice(0, 7)).filter((m) => !known(m).sale || !known(m).purchase);
  const estimate = vatEstimate(input, cfMonth, p, end);
  const totals = vatTotals(estimate);
  return { half: p.half, final: p.final, from, to: end, periodTo: lastDay(p.lastM), ...invoiceTax(input, from, end, (m) => known(m).purchase), deadline: p.deadline, ...totals, soFar: { sale: estimate.saleSummed ? totals.saleAll : null, purchase: estimate.purchaseSummed ? totals.purchaseAll : null }, saleComplete: estimate.saleComplete, purchaseComplete: estimate.purchaseComplete, nextArrival: estimate.nextArrival, nextArrivalKind: estimate.nextArrivalKind, regime: input.regime ?? 'general', waiting };
}

/**
 * 다음에 낼 부가세 신고(대화 vat_summary). 법인은 석 달마다 예정·확정 신고, 개인 일반과세자는 여섯 달마다 확정 신고다(부가가치세법 48조, 49조).
 * 지난 기간의 신고 기한이 아직이면 그 기간, 지났으면 지금 기간이다. 값은 그 기간 오늘까지 받은 자료로 낸 어림이다.
 * sale·purchase는 세금계산서 세액이고, null이면 그 기간 홈택스 매출이나 매입 목록을 다 받지 못했다.
 * card·cashReceipts는 홈택스가 공제로 둔 사업용 카드, 현금영수증 매입의 부가세이고, 기간 첫날부터 …Through까지 다 받은 것만이다.
 * 첫 달부터 받지 못했거나 공제여부를 모르는 줄이 있으면 null이다.
 * cardSales·cashReceiptsIn은 카드 매출과 현금영수증 매출의 부가세다. 카드 매출은 합계만 오니 부가세가 든 금액의 11분의 1로 어림한다.
 * cashSales는 사장님이 넣은 현금 매출의 11분의 1이고, 넣은 것이 없으면 null이다.
 * saleComplete, purchaseComplete: 매출 쪽(세금계산서, 카드 매출, 현금영수증)과 매입 쪽(세금계산서, 사업용 카드, 현금영수증)을 신고 기간 끝까지 다 받았다. 신고 기간이 끝나고 자료가 다 들어온 뒤에 지난 달을 고르면 그 달(through)까지 다 받았다. 아니면 낼 금액도 돌려받을 금액도 말할 수 없다.
 * saleSummed, purchaseSummed: 그 쪽에서 받은 줄을 모두 더했다.
 * nextArrival: 신고 기간 끝까지의 자료가 다 들어오는 날. 날짜로 말할 수 없는 것이 있으면 null이다.
 * prepaid: 개인이 그 기간 가운데 달(4월, 10월)에 예정고지로 냈을 수 있는 세액이 빠졌다.
 */
export interface VatDue {
  half: 1 | 2;
  final: boolean;
  corporate: boolean;
  from: string;
  to: string;
  through: string;
  deadline: string;
  sale: number | null;
  purchase: number | null;
  card: number | null;
  cardThrough: string | null;
  cashReceipts: number | null;
  cashReceiptsThrough: string | null;
  cardSales: number | null;
  cardSalesThrough: string | null;
  cashReceiptsIn: number | null;
  cashReceiptsInThrough: string | null;
  cashSales: number | null;
  saleComplete: boolean;
  purchaseComplete: boolean;
  saleSummed: boolean;
  purchaseSummed: boolean;
  nextArrival: string | null;
  nextArrivalKind: SyncKind | null;
  prepaid: boolean;
  regime: VatRegime;
}

function filingPeriod(input: ReportInput) {
  const cur = vatPeriod(input.today.slice(0, 7), input);
  const prev = vatPeriod(shiftMonth(cur.fromM, -1), input);
  const firstHalf = vatPeriod(`${input.today.slice(0, 4)}-06`, input);
  return [prev, firstHalf, cur].filter((p) => input.today <= p.deadline).sort((a, b) => a.deadline.localeCompare(b.deadline))[0]!;
}

export function vatDue(input: ReportInput): VatDue {
  const today = input.today;
  const p = filingPeriod(input);
  const to = lastDay(p.lastM);
  return vatEstimate(input, cashFlowMonths(input), p, to < today ? to : today);
}

/** 낼 부가세 어림. 매출 쪽이나 매입 쪽 자료를 기간 끝까지 다 받지 못했으면 금액으로 말하지 않는다(빠진 세액이 얼마인지 모른다) */
export function vatNet(v: VatDue): number | null {
  return vatTotals(v).due;
}

function vatTotals(v: VatDue): { saleAll: number | null; purchaseAll: number | null; due: number | null } {
  const saleAll = v.sale === null ? null : [v.cardSales, v.cashReceiptsIn, v.cashSales].reduce<number>((t, x) => t + (x ?? 0), v.sale);
  const purchaseAll = v.purchase === null ? null : v.purchase + (v.card ?? 0) + (v.cashReceipts ?? 0);
  const net = saleAll === null || purchaseAll === null ? null : saleAll - purchaseAll;
  return { saleAll, purchaseAll, due: v.saleComplete && v.purchaseComplete ? net : null };
}

function vatEstimate(input: ReportInput, cfMonth: (m: string) => CashFlowMonth, p: ReturnType<typeof vatPeriod>, through: string): VatDue {
  const corporate = !!input.corporate;
  const from = `${p.fromM}-01`;
  const to = lastDay(p.lastM);
  const byMonth = new Map(monthsFrom(p.fromM, through.slice(0, 7)).map((m) => [m, cfMonth(m).accrual] as const));
  const accrual = [...byMonth.values()];
  const tax = invoiceTax(input, from, through, (m) => byMonth.get(m)!.invoicesKnown.purchase);
  const sale = accrual.every((a) => a.invoicesKnown.sale) ? tax.sale : null;
  const purchase = tax.purchase;
  const within = (d: string) => d >= from && d <= through;
  // 카드 자료는 다음 달 15일쯤 다 들어온다. 앞에서부터 다 받은 달까지만 세고 어디까지인지 같이 낸다
  const knownUpTo = (known: (a: (typeof accrual)[number]) => boolean): string | null => {
    const months = [...byMonth].filter(([, a]) => known(a)).map(([m]) => m);
    const n = months.findIndex((m, i) => m !== shiftMonth(p.fromM, i));
    const upTo = n < 0 ? months.length : n;
    return upTo ? [lastDay(months[upTo - 1]!), through].sort()[0]! : null;
  };
  const taxOf = (end: string | null, xs: Array<{ day: string; vat?: number | null; deductible?: boolean | null }>, all = false) => {
    const got = xs.filter((x) => within(x.day));
    if (!end) return { tax: null, through: null, summed: !got.length };
    const rows = got.filter((x) => x.day <= end);
    if (rows.some((x) => x.vat == null || (!all && x.deductible == null))) return { tax: null, through: null, summed: false };
    return { tax: rows.reduce((t, x) => t + (all || x.deductible ? x.vat! : 0), 0), through: end, summed: rows.length === got.length };
  };
  const receipts = (side: 'in' | 'out') => (input.cashReceipts ?? []).filter((c) => c.side === side).map((c) => ({ ...c, vat: c.tax }));
  const card = taxOf(knownUpTo((a) => a.card !== null), input.cardTxns.filter((c) => !c.onInvoice));
  const cashReceipts = taxOf(knownUpTo((a) => a.cashReceiptsKnown.out), receipts('out').filter((c) => !c.onInvoice));
  const cashReceiptsIn = taxOf(knownUpTo((a) => a.cashReceiptsKnown.in), receipts('in'), true);
  const cardSalesEnd = knownUpTo((a) => a.cardSalesKnown);
  const cardSales = taxOf(cardSalesEnd, (input.cardSales ?? []).map((c) => ({ day: `${c.month}-01`, vat: Math.round(c.amount / 11) })), true);
  const cash = input.cashSales.filter((c) => within(c.day));
  const middle = `${p.fromM.slice(0, 4)}-${p.half === 1 ? '04' : '10'}-25`;
  const channel = (kind: SyncKind, have: boolean, known: (a: (typeof accrual)[number]) => boolean) => ({ kind, have, unknown: [...byMonth].filter(([, a]) => !known(a)).map(([m]) => m) });
  const saleSide = [
    channel('sale_invoice', sale !== null, (a) => a.invoicesKnown.sale),
    channel('card_sales', cardSales.through === through, (a) => a.cardSalesKnown),
    channel('cash_receipt_in', cashReceiptsIn.through === through, (a) => a.cashReceiptsKnown.in),
  ];
  const purchaseSide = [
    channel('purchase_invoice', purchase !== null, (a) => a.invoicesKnown.purchase),
    channel('business_card', card.through === through, (a) => a.card !== null),
    channel('cash_receipt_out', cashReceipts.through === through, (a) => a.cashReceiptsKnown.out),
  ];
  const periodEndArrivals = (side: typeof saleSide) =>
    through < to ? side.map(({ kind }) => ({ kind, day: arrivalOn(kind, p.lastM, input.today) })).filter((a) => a.day !== null) : [];
  const complete = (side: typeof saleSide) => side.every((c) => c.have) && !periodEndArrivals(side).length;
  const missing = [...saleSide, ...purchaseSide].filter((c) => !c.have).flatMap((c) => (c.unknown.length ? c.unknown.map((m) => ({ kind: c.kind, day: arrivalOn(c.kind, m, input.today) })) : [{ kind: c.kind, day: null }]));
  const arrivals = [...missing, ...periodEndArrivals(saleSide), ...periodEndArrivals(purchaseSide)];
  const latest = arrivals.length && arrivals.every((a) => a.day !== null) ? arrivals.sort((a, b) => a.day!.localeCompare(b.day!)).at(-1)! : null;
  return {
    half: p.half, final: p.final, corporate, from, to, through, deadline: p.deadline, sale, purchase,
    card: card.tax, cardThrough: card.through, cashReceipts: cashReceipts.tax, cashReceiptsThrough: cashReceipts.through,
    cardSales: cardSales.tax, cardSalesThrough: cardSales.through, cashReceiptsIn: cashReceiptsIn.tax, cashReceiptsInThrough: cashReceiptsIn.through,
    cashSales: cash.length ? Math.round(cash.reduce((t, c) => t + c.amount, 0) / 11) : null,
    saleComplete: complete(saleSide),
    purchaseComplete: complete(purchaseSide),
    saleSummed: cardSales.summed && cashReceiptsIn.summed,
    purchaseSummed: card.summed && cashReceipts.summed,
    nextArrival: latest?.day ?? null,
    nextArrivalKind: latest?.kind ?? null,
    prepaid: !corporate && through > middle,
    regime: input.regime ?? 'general',
  };
}

const bankThrough = (accounts: CfAccount[], to: string): string | null => {
  const begun = accounts.filter((x) => !x.coverTo || x.ranges.some((r) => r.from <= to));
  if (!begun.length || begun.some((x) => !x.coverTo)) return null;
  const first = begun.map((x) => x.coverTo!).sort()[0]!;
  return first < to ? first : to;
};

const addDay = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const yearAgo = (day: string) => {
  const m = shiftMonth(day.slice(0, 7), -12);
  return [`${m}-${day.slice(8)}`, lastDay(m)].sort()[0]!;
};

const LINE_OF: Record<SyncKind, (t: { sales: ReportSales; purchase: ReportPurchase }) => Line> = {
  sale_invoice: (t) => t.sales.invoices,
  purchase_invoice: (t) => t.purchase.invoices,
  cash_receipt_in: (t) => t.sales.cashReceipts,
  cash_receipt_out: (t) => t.purchase.cashReceipts,
  card_sales: (t) => t.sales.cardSales,
  business_card: (t) => t.purchase.card,
};

export function arrivalOn(kind: SyncKind, month: string, today: string): string | null {
  if (settledThrough(kind, today) >= `${month}-01`) return null;
  const end = lastDay(month);
  for (let d = addDay(today, 1), i = 0; i < 400; d = addDay(d, 1), i++) if (settledThrough(kind, d) >= end) return d;
  return null;
}

function arrivalsOf(input: ReportInput, month: string, lines: { sales: ReportSales; purchase: ReportPurchase }): ReportArrival[] {
  return SYNC_KINDS.map((kind) => {
    const ranges = kind === 'business_card' ? input.cardRanges : (input.hometax ?? []).filter((h) => h.kind === kind);
    const through = ranges.map((r) => r.to).sort().at(-1) ?? null;
    const expectedOn = arrivalOn(kind, month, input.today);
    return { kind, through, expectedOn, missing: through !== null && !expectedOn && LINE_OF[kind](lines).amount === null };
  });
}

/** top: 순위마다 몇 줄까지 따로 둘지. 나머지는 rest 한 줄로 묶는다. 전체 목록 모달은 Infinity로 부른다 */
export function analyzeReport(input: ReportInput, month: string, months: ReportWindow, top = TOP): ReportResult {
  const today = input.today;
  const exempt = input.regime === 'exempt';
  const span = Math.max(6, months);
  const seriesMonths = Array.from({ length: span }, (_, i) => shiftMonth(month, i - span + 1));
  const windowMonths = new Set(seriesMonths.slice(span - months));
  const cfMonth = cashFlowMonths(input);
  const results = new Map(seriesMonths.map((m) => [m, cfMonth(m)] as const));
  const lastYearOf = (m: string, cf = cfMonth) => {
    const t = monthLines([cf(shiftMonth(m, -12))], exempt);
    // 그해 자료를 하나도 받지 않은 달은 0이 아니라 모름이다
    const none = (ls: Line[]) => ls.every((l) => l.amount === null);
    return {
      sales: none([t.sales.invoices, t.sales.cashReceipts, t.sales.cardSales]) ? { amount: null, partial: false } : t.sales.total,
      purchase: none([t.purchase.invoices, t.purchase.card, t.purchase.cashReceipts]) ? { amount: null, partial: false } : t.purchase.total,
    };
  };
  const series: ReportMonth[] = seriesMonths.map((m) => ({ month: m, inWindow: windowMonths.has(m), ...monthLines([results.get(m)!], exempt), bankLines: linesOf([results.get(m)!]), lastYear: lastYearOf(m) }));
  // 기간 합계는 오늘이 든 달까지(이번 분기의 남은 달은 아직 오지 않은 달이라 일부라고 하지 않는다)
  const inWinMonths = seriesMonths.filter((m) => windowMonths.has(m) && m <= today.slice(0, 7));
  const inWin = inWinMonths.map((m) => results.get(m)!);
  const saleSide = received(inWin, 'sales');
  const purchaseSide = received(inWin, 'purchase');
  const totals = { ...monthLines(inWin, exempt), sales: monthLines(saleSide.months, exempt, saleSide.skip).sales, purchase: monthLines(purchaseSide.months, exempt, purchaseSide.skip).purchase };

  const from = `${[...windowMonths][0]}-01`;
  const end = lastDay(month);
  const to = end < today ? end : today;
  const leftOut = { sale: saleSide.without, purchase: purchaseSide.without };
  const inRange = (v: CfInvoice) => v.writtenOn >= from && v.writtenOn <= to && !leftOut[v.kind]?.months.includes(v.writtenOn.slice(0, 7));

  // 거래처, 품목, 매출 나눔은 낸 계산서 전부(filed)로, 받을 돈은 받을 돈에서 빼지 않은 것(live)으로 센다(F8)
  const filed = input.invoices.filter(inRange);
  const live = filed.filter((v) => v.state !== 'excluded');
  // 음수분 중 당초분에 붙인 만큼은 당초분 남은 돈에서 이미 빠졌다. 음수 줄의 remaining은 붙이지 못한 만큼이라 그만큼만 거래처 남은 돈에서 뺀다
  const owed = (v: CfInvoice) => (v.state === 'excluded' ? 0 : v.remaining);
  // 종이 세금계산서는 받을 돈 건이 아니어서 받았는지 모른다: 받은 돈에 넣지 않는다
  const cpRows = (kind: CfInvoice['kind']) =>
    filed.filter((v) => v.kind === kind).map((v) => ({ key: v.counterpartyKey, name: v.cpName, amount: v.total, settled: v.paper ? 0 : v.total - v.remaining - creditOf(v), remaining: owed(v), late: v.overdue && v.total > 0 ? owed(v) : 0 }));
  const itemRows = (kind: CfInvoice['kind']) =>
    filed.filter((v) => v.kind === kind).map((v) => {
      const k = itemKey(v.item);
      return { key: k ?? '', name: k, amount: v.total };
    });
  const saleRank = rank(cpRows('sale'), true, top);
  const purchaseRank = rank(cpRows('purchase'), true, top);
  // 거래처 줄의 12달 달마다 금액과 받기까지 평균 날수. 기간(1, 3, 6개월)과 상관없이 같은 12달로 센다
  const yearMonths = Array.from({ length: 12 }, (_, i) => shiftMonth(month, i - 11));
  const year = new Map<string, CfInvoice[]>();
  for (const v of input.invoices) {
    if (v.writtenOn < `${yearMonths[0]}-01` || v.writtenOn > to) continue;
    const k = `${v.kind} ${v.counterpartyKey}`;
    const xs = year.get(k);
    if (xs) xs.push(v);
    else year.set(k, [v]);
  }
  for (const [kind, r] of [['sale', saleRank], ['purchase', purchaseRank]] as const) {
    for (const row of r.top) {
      const mine = year.get(`${kind} ${row.key}`) ?? [];
      row.monthly = yearMonths.map((m) => mine.filter((v) => v.writtenOn.startsWith(m)).reduce((s, v) => s + v.total, 0));
      const done = mine.filter((v) => v.state === 'settled' && v.settledOn);
      row.days = weightedDays(done);
    }
  }
  const filedSales = filed.filter((v) => v.kind === 'sale');
  const ledgerSales = filedSales.filter((v) => v.fromLedger);
  saleRank.split = {
    ledger: { count: ledgerSales.length, amount: ledgerSales.reduce((s, v) => s + v.total, 0) },
    outside: { count: filedSales.length - ledgerSales.length, amount: filedSales.reduce((s, v) => s + v.total, 0) - ledgerSales.reduce((s, v) => s + v.total, 0) },
  };
  const sales = live.filter((v) => v.kind === 'sale');

  const bankLines = linesOf(inWin);
  // 앞 기간. 이번 기간이 아직 끝나지 않았으면 앞 기간도 같은 날수만 센다(12월 1~15일은 11월 1~15일과, 4분기가 11월 5일까지면 3분기는 7월 1일부터 8월 5일까지)
  const prevFrom = `${shiftMonth(month, 1 - 2 * months)}-01`;
  const prevEnd = lastDay(shiftMonth(month, -months));
  const sameTo = addDay(prevFrom, daysBetween(from, to));
  const sameDays = end > today && sameTo < prevEnd ? { from: prevFrom, to: sameTo } : null;
  const prevTo = sameDays?.to ?? prevEnd;
  const prevCfMonth = sameDays ? cashFlowMonths(input, prevTo) : cfMonth;
  const prevCf = monthsFrom(prevFrom.slice(0, 7), prevTo.slice(0, 7)).map(prevCfMonth);
  const cardSalesCannotBeCut = (cf: (m: string) => CashFlowMonth, cutTo: string) => cutTo < lastDay(cutTo.slice(0, 7)) && !!cf(cutTo.slice(0, 7)).accrual.cardSales;
  const pairs = pairMonths(prevCf, inWin);
  const prevSide = (side: Side) => {
    if (prevCf.some((m) => m.holes[side].length)) return { total: { amount: null, partial: false }, comparable: false, cardless: false };
    const all = monthLines(prevCf, exempt)[side].total;
    const full = side === 'sales' && sameDays && cardSalesCannotBeCut(prevCfMonth, prevTo) ? { ...all, partial: true } : all;
    const { comparable, cardless } = comparison(pairs, side);
    if (!comparable) return { total: full, comparable, cardless: false };
    const inCardless = (day: string) => cardless.has(day.slice(0, 7));
    const cut = cashFlowMonths({ ...input, cardTxns: input.cardTxns.filter((c) => !inCardless(c.day)), cardSales: (input.cardSales ?? []).filter((c) => !inCardless(c.month)) }, prevTo);
    const cf = prevCf.map((m) => cut(m.month));
    if (side === 'sales' && sameDays && cardSalesCannotBeCut(cut, prevTo)) return { total: full, comparable: false, cardless: false };
    const total = monthLines(cf, exempt)[side].total;
    if (total.amount === full.amount) return { total, comparable, cardless: false };
    const cardRemains = cf.some((m) => CARD[side].amount(m.accrual));
    const onlyCardKnown = !prevCf.some((m) => DAILY_KNOWN[side].some((known) => known(m.accrual)));
    if (cardRemains || onlyCardKnown) return { total: full, comparable: false, cardless: false };
    return { total, comparable, cardless: true };
  };
  const prev = { sales: prevSide('sales'), purchase: prevSide('purchase') };
  const comparable = { sales: prev.sales.comparable, purchase: prev.purchase.comparable };
  // 왜 늘었을까: 앞 기간과 같은 길이, 매출 세금계산서만. 거래처와 품목을 함께 보고 차이가 큰 것부터 열둘(보이는 쪽이 늘어난 것만 또는 줄어든 것만 셋을 고른다)
  // 거래처 순위와 같이 낸 계산서 전부로 센다(받을 돈에서 뺀 건도 매출, F8)
  const prevSales = input.invoices.filter((v) => v.kind === 'sale' && v.writtenOn >= prevFrom && v.writtenOn <= prevTo);
  const deltas = (key: (v: CfInvoice) => string | null, name: (v: CfInvoice) => string | null, kind: ReportWhy['kind']) => {
    const by = new Map<string, ReportWhy>();
    for (const [vs, sign] of [[filed.filter((v) => v.kind === 'sale'), 1], [prevSales, -1]] as const)
      for (const v of vs) {
        const k = key(v);
        if (k === null) continue;
        const cur = by.get(k) ?? { kind, name: name(v), delta: 0 };
        cur.delta += sign * v.total;
        if (!cur.name) cur.name = name(v);
        by.set(k, cur);
      }
    return [...by.values()];
  };
  const why = [...deltas((v) => v.counterpartyKey, (v) => v.cpName, 'partner'), ...deltas((v) => itemKey(v.item), (v) => itemKey(v.item), 'item')]
    .filter((x) => x.delta !== 0)
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || (a.kind < b.kind ? -1 : 1))
    .slice(0, 12);
  const owedNow = input.invoices.filter((v) => v.kind === 'sale' && (v.state === 'open' || v.state === 'waiting'));
  const lateNow = owedNow.filter((v) => v.overdue);
  const unsureNow = input.invoices.filter((v) => v.kind === 'sale' && v.state === 'unknown');
  const receivable: ReportReceivable = {
    received: sales.reduce((s, v) => s + v.total - owed(v) - creditOf(v), 0),
    left: owedNow.reduce((s, v) => s + v.remaining, 0),
    late: { count: lateNow.length, amount: lateNow.reduce((s, v) => s + v.remaining, 0) },
    unconfirmed: { count: unsureNow.length, amount: unsureNow.reduce((s, v) => s + v.remaining, 0) },
  };
  const invoicesKnown = (m: string) => (results.get(m) ?? cfMonth(m)).accrual.invoicesKnown;

  const notes: ReportNote[] = [];
  // 이번 기간의 끝 달이 오늘보다 뒤면 잔액, 자료 도착은 오늘이 든 달로 본다
  const now = month > today.slice(0, 7) ? today.slice(0, 7) : month;
  const last = results.get(now) ?? cfMonth(now);
  const balance = balanceOf(input.accounts);
  if (!last.hasAccounts) notes.push({ kind: 'no_accounts' });
  const short = new Set(inWin.flatMap((m) => m.missing.map((g) => g.accountId)));
  for (const a of input.accounts) if (short.has(a.id)) notes.push({ kind: 'account_gap', accountId: a.id, bank: a.bank, last4: a.last4, ...bankGap(a.ranges, from, to, today) });
  const hometaxDay = input.hometaxLastAt ? kstDayOf(input.hometaxLastAt) : null;
  const days = hometaxDay ? daysBetween(hometaxDay, today) : null;
  if (days === null || days >= HOMETAX_STALE_DAYS) notes.push({ kind: 'hometax_stale', lastAt: input.hometaxLastAt, days });

  const lastYearTo = end > today ? yearAgo(to) : null;
  const lastYearCfMonth = lastYearTo ? cashFlowMonths(input, lastYearTo) : cfMonth;
  const lastYearSales = saleSide.without || (lastYearTo && cardSalesCannotBeCut(lastYearCfMonth, lastYearTo)) ? null : lastYearSalesChange(totals.sales.total, inWinMonths.map((m) => lastYearOf(m, lastYearCfMonth).sales));
  return {
    today, month, months, from, to,
    ...totals,
    prev: { sales: prev.sales.total, purchase: prev.purchase.total, comparable, cardless: { sales: prev.sales.cardless, purchase: prev.purchase.cardless }, sameDays },
    without: { sales: totals.sales.total.amount === null ? null : saleSide.without, purchase: totals.purchase.total.amount === null ? null : purchaseSide.without },
    change: { sales: changeOf(totals.sales.total, prev.sales.total, comparable.sales), purchase: changeOf(totals.purchase.total, prev.purchase.total, comparable.purchase), lastYearSales },
    receivable,
    why: comparable.sales ? why : [],
    vat: vatOf(input, cfMonth, now === today.slice(0, 7) ? filingPeriod(input).lastM : now, to, invoicesKnown),
    series,
    partners: { sale: saleRank, purchase: purchaseRank },
    items: { sale: rank(itemRows('sale'), false, top), purchase: rank(itemRows('purchase'), false, top) },
    bankLines,
    balance,
    through: { bank: bankThrough(input.accounts, to), hometax: hometaxDay },
    notes,
    hometaxAt: input.hometaxLastAt,
    arrivals: arrivalsOf(input, now, totals),
    since: (input.hometax ?? []).filter((r) => r.kind === 'sale_invoice' || r.kind === 'purchase_invoice').map((r) => (r.from.endsWith('-01') ? r.from.slice(0, 7) : shiftMonth(r.from.slice(0, 7), 1))).sort()[0] ?? null,
  };
}

/**
 * 달력 기간의 끝 달(대표 11-28): 1개월은 그 달, 3개월은 분기(1~3, 4~6, 7~9, 10~12월), 6개월은 반기(1~6, 7~12월, 부가세 1기와 2기), 12개월은 그해.
 * 이번 기간은 끝 달이 오늘보다 뒤일 수 있다. 그 달들은 자료가 없어 모름으로 보인다.
 */
export function periodEnd(month: string, months: ReportWindow): string {
  if (months === 1) return month;
  const m = Number(month.slice(5, 7));
  return `${month.slice(0, 4)}-${String(Math.ceil(m / months) * months).padStart(2, '0')}`;
}

/** 기간 끝 달과 오늘로 고를 수 있는가(미래 달 안 됨) */
export function reportMonthOk(month: unknown, today: string): month is string {
  return typeof month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && month <= today.slice(0, 7) && month >= shiftMonth(today.slice(0, 7), -120);
}

export interface ReportLineRow {
  id: string;
  day: string;
  label: string;
  accountId: string;
  amount: number;
  category: string;
}

/** 리포트의 통장 갈래 하나를 이룬 줄(PC 목록 모달). 통장 표시 원문이 들어 있어 폰 사본에는 싣지 않는다(결정 8) */
export function reportLines(input: ReportInput, month: string, months: ReportWindow, side: 'in' | 'out', category: string): ReportLineRow[] {
  const end = lastDay(month);
  const from = `${shiftMonth(month, 1 - months)}-01`;
  const to = end < input.today ? end : input.today;
  return classifyTxns(input, from, to)
    .filter((x) => x.txn.direction === side && x.category === category)
    .map((x) => ({ id: x.txn.id, day: x.txn.day, label: x.txn.label, accountId: x.txn.accountId, amount: x.amount, category: x.category }))
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : b.amount - a.amount));
}
