import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fixJosa } from '@sax/chat-core';
import type { LeftOut, ReportChange, ReportResult } from '@sax/engine';
import { bigWon, reportDocHtml, shortWon, type ReportDoc, type ReportDocLine, type ReportDocRank } from '@sax/remote';
import { invoiceFonts, place, type HtmlToPdf } from './invoice-pdf.ts';
import { writePrivateExport } from './private-exports.ts';

/**
 * 월 리포트 PDF(ADR-068 결정 11). 엔진 리포트 값을 ReportDoc으로 옮기고 공용 reportDocHtml로 그린다.
 * 폰도 같은 ReportDoc 모양(리포트 사본)에서 같은 함수로 그린다.
 */

export const OUT_LABEL: Record<string, string> = { payable: '매입 결제', payroll: '급여', card_payment: '카드대금', tax: '세금과 4대보험', interest: '이자', other: '기타' };
export const IN_LABEL: Record<string, string> = { receivable: '받은 돈', card_sales: '카드 매출 입금', interest: '이자', other: '기타' };
const OUT_ORDER = ['payable', 'payroll', 'card_payment', 'tax', 'interest', 'other'];
const IN_ORDER = ['receivable', 'card_sales', 'interest', 'other'];

const md = (iso: string) => `${Number(iso.slice(5, 7))}월 ${Number(iso.slice(8, 10))}일`;

/** 달력 기간 이름(month = 기간 끝 달): "11월", "4분기", "하반기", "2026년" */
export function spanName(month: string, months: number): string {
  const m = Number(month.slice(5, 7));
  return months === 1 ? `${m}월` : months === 3 ? `${m / 3}분기` : months === 6 ? (m <= 6 ? '상반기' : '하반기') : `${month.slice(0, 4)}년`;
}

/** 기간 글: "2026년 11월", "2026년 4분기", "2026년 하반기", "2026년" */
export function periodText(month: string, months: number): string {
  return months === 12 ? `${month.slice(0, 4)}년` : `${month.slice(0, 4)}년 ${spanName(month, months)}`;
}

const PREV: Record<number, string> = { 1: '지난달', 3: '앞 분기', 6: '앞 반기', 12: '작년' };
const SAME_DAY_PREV: Record<number, string> = { 3: '지난 분기', 6: '지난 반기', 12: '작년' };

export const dayRange = ({ from, to }: NonNullable<ReportResult['prev']['sameDays']>) => (from === to ? `${Number(from.slice(8))}일` : `${Number(from.slice(8))}~${Number(to.slice(8))}일`);

export function prevNames(months: number, sameDays: ReportResult['prev']['sameDays']): { bare: string; row: string; than: string } {
  if (!sameDays) return { bare: PREV[months]!, row: PREV[months]!, than: PREV[months]! };
  if (months === 1) {
    const name = `지난달 ${dayRange(sameDays)}`;
    return { bare: '지난달', row: name, than: name };
  }
  return { bare: SAME_DAY_PREV[months]!, row: `${SAME_DAY_PREV[months]} 같은 날까지`, than: `${SAME_DAY_PREV[months]} 같은 날` };
}

const sameAs = (name: string) => `${name}${fixJosa(name, '과')} 같아요`;

export const pdfPageCount = (pdf: Uint8Array): number | null => Buffer.from(pdf).toString('latin1').match(/\/Type\s*\/Page(?![A-Za-z])/g)?.length ?? null;

export function reportFileName(month: string, months: number): string {
  return `택스오프 리포트 ${periodText(month, months)}.pdf`;
}

const kstText = (ms: number) => {
  const d = new Date(ms + 9 * 3_600_000);
  return `${d.getUTCFullYear()}년 ${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};

type Amount = { amount: number | null; partial: boolean };

const whole = (prev: Amount) => prev.amount !== null && !prev.partial;

/** 화면(shell-report.js trendText)과 같은 비교 글 */
export function trendText(months: number, cur: Amount, prev: Amount, change: ReportChange | null, sameDays: ReportResult['prev']['sameDays']): string | null {
  if (cur.amount === null) return null;
  const names = prevNames(months, sameDays);
  if (!change) return null;
  const label = `${names.than}보다`;
  if (!change.diff) return sameAs(names.than);
  const sign = change.diff > 0 ? '+' : '−';
  return `${label} ${sign}${bigWon(Math.abs(change.diff))}${change.pct === null ? '' : ` (${sign}${Math.abs(change.pct)}%)`}`;
}

export const withoutText = (without: LeftOut) => `${without.name}\u00a0빼고`;

const spanText = (r: ReportResult) => spanName(r.month, r.months);

/** 화면 달마다 카드의 한 줄(shell-report.js headline, 작년과 비교를 끈 모양) */
export function headlineText(r: ReportResult): string | null {
  const total = r.sales.total.amount;
  if (total === null) return null;
  const what = `${spanText(r)} 매출은 ${r.without.sales ? `${withoutText(r.without.sales)} ` : ''}${shortWon(total)}`;
  const change = r.change.sales;
  if (!change || r.prev.cardless.sales) return `${what}이에요`;
  const name = prevNames(r.months, r.prev.sameDays).than;
  if (!change.diff) return `${what}, ${sameAs(name)}`;
  return `${what}, ${name}보다 ${change.pct === null ? shortWon(Math.abs(change.diff)) : `${Math.abs(change.pct)}%`} ${change.diff > 0 ? '많아요' : '적어요'}`;
}

const dday = (today: string, day: string) => {
  const n = Math.round((Date.parse(day) - Date.parse(today)) / 86_400_000);
  return n > 0 ? ` D-${n}` : n === 0 ? ' D-DAY' : '';
};

/** 화면 "왜 늘었을까" 카드와 같은 줄 */
function whyOf(r: ReportResult): ReportDoc['why'] {
  const diff = r.sales.total.amount !== null && r.prev.sales.amount !== null ? r.sales.total.amount - r.prev.sales.amount : 0;
  const rows = r.why.filter((x) => (diff > 0 ? x.delta > 0 : x.delta < 0)).slice(0, 3);
  if (!rows.length || !diff) return null;
  return {
    title: `${spanText(r)} 매출이 왜 ${diff > 0 ? '늘었을까' : '줄었을까'}`,
    rows: rows.map((x) => ({ label: x.kind === 'item' ? `${x.name ?? '품목 없음'} 품목` : (x.name ?? '이름 없음'), delta: x.delta })),
  };
}

/** 화면 요약 카드와 같은 두 줄: 앞 기간 합계와 평균(1개월은 하루 평균) */
function summaryRows(r: ReportResult, key: 'sales' | 'purchase'): ReportDocLine[] {
  const { total } = r[key];
  const prev = r.prev[key];
  const names = prevNames(r.months, r.prev.sameDays);
  const end = r.to < r.today ? r.to : r.today;
  const days = Math.round((Date.parse(end) - Date.parse(r.from)) / 86_400_000) + 1;
  const received = r.series.filter((m) => m.inWindow && m.month <= r.today.slice(0, 7) && m[key].total.amount !== null).length;
  const avg = total.amount === null || !received ? null : total.amount / (r.months === 1 ? days : received);
  return [
    ...(prev.amount === null || r.without[key] ? [] : [total.amount === null || r.prev.comparable[key] || whole(prev) ? { label: `${names.row}${r.prev.cardless[key] ? ', 카드\u00a0빼고' : ''}`, amount: prev.amount } : { label: names.bare, amount: null, note: '비교할 자료가 없어요' }]),
    { label: total.amount === null ? '평균' : r.months === 1 ? '하루 평균' : '한 달 평균', amount: avg },
  ];
}

/** 화면 자료 카드와 같은 줄 */
function sources(r: ReportResult): NonNullable<ReportDoc['sources']> {
  const at = (label: string, kinds: string[]) => {
    const xs = kinds.map((k) => r.arrivals.find((x) => x.kind === k)).filter((x) => !!x);
    const wait = xs.find((x) => x.expectedOn);
    if (wait) return { state: 'wait' as const, text: `${label} ${Number([r.month, r.today].sort()[0]!.slice(5, 7))}월분은 ${md(wait.expectedOn!)}쯤` };
    if (xs.some((x) => x.missing)) return { state: 'none' as const, text: `${label} ${r.months === 1 ? `${Number(r.month.slice(5, 7))}월분` : '이 기간'} 못 받았어요` };
    const ths = xs.map((x) => x.through).filter((t): t is string => !!t);
    return ths.length ? { state: 'ok' as const, text: `${label} ${md(ths.sort()[0]!)}까지` } : { state: 'none' as const, text: `${label} 아직 못 받았어요` };
  };
  return [
    at('세금계산서', ['sale_invoice', 'purchase_invoice']),
    at('현금영수증', ['cash_receipt_in', 'cash_receipt_out']),
    at('카드 매출', ['card_sales']),
    at('사업용 카드', ['business_card']),
    r.bank.hasAccounts && r.through.bank ? { state: 'ok', text: `통장 ${md(r.through.bank)}까지` } : { state: 'none', text: '통장 아직 못 받았어요' },
  ];
}

type AccountGap = Extract<ReportResult['notes'][number], { kind: 'account_gap' }>;

/** 화면(shell-report.js gapMark)과 같은 글 */
function gapMark(gaps: AccountGap[], accounts: number): string | null {
  const [g] = [...gaps].sort((a, b) => ((a.until ?? '9') < (b.until ?? '9') ? -1 : 1));
  if (!g) return null;
  const day = g.until ? `${md(g.until)}까지` : g.since ? `${md(g.since)}부터` : '아직 없어요';
  return `${accounts > 1 ? `${g.bank} ${g.last4} ` : ''}${day}${gaps.length > 1 ? ` 외 ${gaps.length - 1}곳` : ''}`;
}

export function reportDoc(r: ReportResult, biz: { name: string; bizNo: string | null; bankTo: string | null; hometaxTo: string | null }, nowMs: number): ReportDoc {
  const later = (kind: string) => {
    const a = r.arrivals.find((x) => x.kind === kind);
    return a?.expectedOn ? `${md(a.expectedOn)}쯤 들어와요` : undefined;
  };
  const L = (label: string, l: Amount, more: { optional?: boolean; kind?: string; count?: number } = {}): ReportDocLine | null =>
    more.optional && l.amount === null
      ? null
      : { label, amount: l.amount, partial: l.partial, ...(more.count ? { count: more.count } : {}), ...(l.amount === null && more.kind && later(more.kind) ? { note: later(more.kind)! } : {}) };
  const split = r.partners.sale.split;
  const saleCount = split ? split.ledger.count + split.outside.count : undefined;
  const buyCount = r.partners.purchase.top.reduce((n, x) => n + x.count, 0) + (r.partners.purchase.rest?.count ?? 0);
  const sales = [
    L('세금계산서', r.sales.invoices, { kind: 'sale_invoice', count: saleCount }),
    L('카드 매출', r.sales.cardSales, { kind: 'card_sales' }),
    L('현금영수증', r.sales.cashReceipts, { kind: 'cash_receipt_in' }),
    L('현금 매출', r.sales.cashSales, { optional: true }),
  ].filter((x): x is ReportDocLine => !!x);
  const purchase = [
    L('세금계산서', r.purchase.invoices, { kind: 'purchase_invoice', count: buyCount }),
    L('사업용 카드', r.purchase.card, { kind: 'business_card' }),
    L('현금영수증', r.purchase.cashReceipts, { kind: 'cash_receipt_out' }),
    L('영수증', r.purchase.receipts, { optional: true }),
    L('급여', r.purchase.payroll, { optional: true }),
  ].filter((x): x is ReportDocLine => !!x && !(x.label === '영수증' && x.amount === 0));
  const rank = (k: ReportResult['partners']['sale']) => ({
    rows: k.top.map((x): ReportDocRank => ({ name: x.name ?? '이름 없음', count: x.count, amount: x.amount, share: x.share })),
    rest: k.rest ? { name: `그 밖에 ${k.rest.n}곳`, n: k.rest.n, count: k.rest.count, amount: k.rest.amount, share: k.rest.share } : null,
    total: k.total,
    count: k.top.reduce((s, x) => s + x.count, 0) + (k.rest?.count ?? 0),
  });
  const order = (side: 'in' | 'out') =>
    (side === 'out' ? OUT_ORDER : IN_ORDER).filter((k) => r.bankLines[side][k]?.amount).map((k) => ({ label: (side === 'out' ? OUT_LABEL : IN_LABEL)[k]!, amount: r.bankLines[side][k]!.amount }));
  const gapNotes = r.notes.filter((n): n is AccountGap => n.kind === 'account_gap');
  const heldOn = new Set(r.balance.accounts.map((a) => a.day));
  const [heldDay] = heldOn;
  const lastMonth = r.month > r.today.slice(0, 7) ? r.today.slice(0, 7) : r.month;
  const stillComing = (l: Amount) => l.partial || l.amount === null;
  return {
    bizName: biz.name, bizNo: biz.bizNo, period: periodText(r.month, r.months), made: kstText(nowMs), bankTo: biz.bankTo, hometaxTo: biz.hometaxTo,
    sales, salesTotal: { label: '합계', amount: r.sales.total.amount, partial: r.sales.total.partial },
    purchase, purchaseTotal: { label: '합계', amount: r.purchase.total.amount, partial: r.purchase.total.partial },
    bank: { in: r.bank.in, out: r.bank.out, net: r.bank.net, ownOut: r.bank.ownOut },
    months: r.series.map((m) => (m.month > r.today.slice(0, 7) ? { label: `${Number(m.month.slice(5, 7))}월`, on: m.inWindow, sales: null, purchase: null, in: 0, out: 0 } : { label: `${Number(m.month.slice(5, 7))}월`, on: m.inWindow, sales: m.sales.total.amount, purchase: m.purchase.total.amount, in: m.bank.in, out: m.bank.out, ...(m.month === lastMonth ? { busy: { sales: stillComing(m.sales.total), purchase: stillComing(m.purchase.total) } } : {}) })),
    partnersSale: r.sales.invoices.amount === null ? null : rank(r.partners.sale), partnersPurchase: r.purchase.invoices.amount === null ? null : rank(r.partners.purchase),
    itemsSale: r.sales.invoices.amount === null ? null : r.items.sale.top.map((x) => ({ name: x.name ?? '품목 없음', count: x.count, amount: x.amount, share: x.share })),
    bankOut: order('out'), bankIn: order('in'),
    balances: r.balance.accounts.map((a) => ({ label: `${a.bank} ${a.last4}`, amount: a.balance })),
    balanceDay: heldOn.size === 1 && heldDay ? md(heldDay) : null,
    salesRows: summaryRows(r, 'sales'),
    purchaseRows: summaryRows(r, 'purchase'),
    salesTrend: r.without.sales ? withoutText(r.without.sales) : trendText(r.months, r.sales.total, r.prev.sales, r.change.sales, r.prev.sameDays),
    purchaseTrend: r.without.purchase ? withoutText(r.without.purchase) : trendText(r.months, r.purchase.total, r.prev.purchase, r.change.purchase, r.prev.sameDays),
    vat: r.vat.regime !== 'general' ? null : { title: `부가세 ${r.vat.half}기${r.vat.final === false ? ' 예정' : ''}`, deadline: `${md(r.vat.deadline)}${dday(r.today, r.vat.deadline)}`, sale: r.vat.saleComplete ? r.vat.saleAll : null, purchase: r.vat.purchaseComplete ? r.vat.purchaseAll : null, soFar: r.vat.soFar, due: r.vat.due, waiting: r.vat.waiting, ...(r.vat.nextArrival ? { arrival: `${md(r.vat.nextArrival)}쯤 나와요` } : {}) },
    headline: headlineText(r),
    why: whyOf(r),
    receivable: r.sales.invoices.amount === null ? null : { waiting: r.receivable.left - r.receivable.late.amount, late: r.receivable.late.amount, lateCount: r.receivable.late.count, unconfirmed: r.receivable.unconfirmed },
    bankLinked: r.bank.hasAccounts,
    bankGap: gapMark(gapNotes, r.balance.accounts.length),
    bankKnown: !(gapNotes.length > 0 && gapNotes.length >= r.balance.accounts.length && gapNotes.every((g) => !g.known)),
    sources: sources(r),
  };
}

/** 다운로드 폴더에 같은 이름이 있으면 (2), (3)을 붙인다. 쓰기는 .part를 거쳐 이름 잡기와 함께 한 번에 건다 */
async function saveReportPdf(dir: string, name: string, pdf: Uint8Array): Promise<string> {
  const tmp = path.join(dir, `${randomUUID()}.part`);
  await writePrivateExport(tmp, pdf);
  try {
    const stem = name.replace(/\.pdf$/, '');
    for (let i = 1; i < 100; i++) {
      const file = path.join(dir, i === 1 ? name : `${stem} (${i}).pdf`);
      if (await place(tmp, file)) return file;
    }
    throw new Error('save_failed');
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => {});
  }
}

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

/** 내용(만든 시각 빼고)이 같은 PDF가 저장한 그대로 남아 있으면 그 파일을 다시 쓴다 */
export function reportPdfSaver(staticDir: string, render: HtmlToPdf): (dir: string, name: string, doc: ReportDoc) => Promise<{ file: string; again: boolean }> {
  const saved = new Map<string, { file: string; hash: string }>();
  const intact = async ({ file, hash }: { file: string; hash: string }) => {
    try {
      return sha256(await fs.readFile(file)) === hash;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw e;
    }
  };
  return async (dir, name, doc) => {
    const key = sha256(JSON.stringify([dir, name, { ...doc, made: '' }]));
    const last = saved.get(key);
    if (last && (await intact(last))) return { file: last.file, again: true };
    const pdf = await render(await reportPdfHtml(doc, staticDir));
    const file = await saveReportPdf(dir, name, pdf);
    saved.set(key, { file, hash: sha256(pdf) });
    return { file, again: false };
  };
}

export async function reportPdfHtml(doc: ReportDoc, staticDir: string): Promise<string> {
  return reportDocHtml(doc, { fonts: await invoiceFonts(staticDir) });
}
