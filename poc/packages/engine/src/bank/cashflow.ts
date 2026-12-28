import { normalizePayerName, payerWords } from '@sax/db';
import { HOMETAX_STALE_DAYS, kstDayOf, settledThrough } from './hometax-sync.ts';
import { addDays } from './match.ts';

type OutCategory = 'payable' | 'own_transfer' | 'tax' | 'card_payment' | 'payroll' | 'interest' | 'other';
type InCategory = 'receivable' | 'own_transfer' | 'card_sales' | 'interest' | 'other';
/** 사람이 고를 수 있는 갈래(bank.categorize). unrelated = 사업과 무관(분석에서 뺀다) */
export const HUMAN_CATEGORIES = ['own_transfer', 'tax', 'card_payment', 'payroll', 'card_sales', 'interest', 'other', 'unrelated'] as const;
export type HumanCategory = (typeof HUMAN_CATEGORIES)[number];

const CARD_COMPANIES = ['삼성카드', '신한카드', '현대카드', '국민카드', 'KB카드', '롯데카드', '하나카드', '우리카드', '비씨카드', 'BC카드', '농협카드', 'NH카드', '씨티카드', '카카오뱅크카드', '토스카드'];
const PG_COMPANIES = ['토스페이먼츠', 'KG이니시스', '케이지이니시스', '나이스페이먼츠', 'NHN KCP', '한국사이버결제', '카카오페이', '네이버파이낸셜', '네이버페이', '헥토파이낸셜', 'KSNET', '스마트로', 'KIS정보통신', '페이레터', '키움페이', '쿠팡페이', 'NHN페이코', 'tosspayments', 'inicis', 'kginicis', 'nicepay', 'nicepayments', 'kakaopay', 'naverpay', 'naverfinancial', 'hectofinancial', 'payletter', 'coupangpay', 'nhnpayco'];
const TAX_WORDS = ['국세', '지방세', '국민연금', '건강보험', '고용보험', '산재보험', '근로복지공단', '국민건강보험', '위택스', '세무서', '부가세', '종합소득세', '원천세'];
const INTEREST_WORDS = ['이자', '결산이자', '예금이자'];
const norm = (xs: string[]) => xs.map((x) => normalizePayerName(x)).filter(Boolean);
const BANK_PREFIXES = ['kb', 'nh', 'ibk', 'nhn', 'kg', '국민', '농협', '신한', '우리', '하나', '기업', '수협', '신협', '씨티', '부산', '대구', '경남', '광주', '전북', '제주'];
const REMARKS = ['가맹점', '가맹', '매출', '매입', '판매', '대금', '정산', '승인', '이용', '청구', '할부', '선결제', '결제', '납부', '입금', '출금', '지급', '이체', '대체', '자동', '즉시', '신용', '체크', '법인', '개인', '카드', '포인트', '당행', '타행', '펌', '뱅킹', '인터넷', '모바일', '스마트뱅킹', '폰', '오픈', '전자', '금융', '월분', '년분', '월', 'cms', 'fbs', 'fb'];
const TAX_REMARKS = [...REMARKS, '국세', '지방세', '청', '공단', '료', '보험', '연금', '국민', '사회', '통합', '부가가치세', '부가세', '법인세', '소득세', '원천', '종합', '지방', '근로', '사업', '고지', '예정', '확정', '중간', '예납', '기한', '신고', '분납', '가산금', '징수', '지역', '직장', '수납', '세금', '서'];
/** 통장 글에 그 이름이 따로 떨어져 있거나, 붙어 있어도 이름 말고는 은행 적요 낱말뿐인가. 다른 글이 붙은 낱말(우리카드제작, 국세상사)은 이름이 비슷한 거래처다 */
const nameMatcher = (names: string[], remarks: string[], before: string, whole = false) => {
  const alt = names.map((n) => payerWords(n).join('')).join('|');
  const re = new RegExp(`^(?:${remarks.join('|')})*(?:${before})?(?:${alt})(?:${remarks.join('|')})*$`);
  return (raw: string | null | undefined): boolean => {
    const words = payerWords(raw);
    if (whole) return re.test(words.join(''));
    return words.some((_, i) => [1, 2, 3].some((n) => i + n <= words.length && re.test(words.slice(i, i + n).join(''))));
  };
};
const isCardCompany = nameMatcher(CARD_COMPANIES, REMARKS, BANK_PREFIXES.join('|'));
const isCardSales = nameMatcher([...CARD_COMPANIES, ...PG_COMPANIES], REMARKS, BANK_PREFIXES.join('|'));
const VAT_LIKE = ['부가세', '종합소득세', '원천세'];
const isRefund = nameMatcher([...TAX_WORDS.filter((x) => !VAT_LIKE.includes(x)), ...[...VAT_LIKE, '부가가치세', '소득세', '법인세'].map((x) => `${x}환급`)], [...TAX_REMARKS, '환급금', '환급', '과오납', '반환', '금'], '[가-힣]+(?=세무서|지방세)', true);
const PLATFORMS = ['우아한형제들', '배달의민족', '배민', '위대한상상', '요기요', '쿠팡', '쿠팡이츠', '네이버', '지마켓', '옥션', '11번가', '십일번가', '티몬', '위메프', '인터파크', '카카오모빌리티', '카카오스타일', '야놀자', '여기어때', '에어비앤비', '무신사', '버킷플레이스', '컬리', '크몽'];
const isPlatform = nameMatcher(PLATFORMS, REMARKS, '', true);
export const isReturned = (payer: string | null): boolean => /(?:환급|환불|반환|취소)(?:금|액|금액)?$/.test(payerWords(payer).join(''));
export const isPayout = (t: Pick<CfTxn, 'direction' | 'payer'>): boolean => t.direction === 'in' && (isRefund(t.payer) || isPlatform(t.payer));
const isTax = nameMatcher(TAX_WORDS, TAX_REMARKS, '[가-힣]+(?=세무서|지방세)');
const isLoanInterest = nameMatcher(['이자'], [...REMARKS, '대출금', '대출', '여신', '약정', '연체', '한도', '담보', '마이너스', '통장', '정기', '이자', '원가', '결산', '수입'], '');
const INTEREST_N = norm(INTEREST_WORDS);
const BANK_SHORT_N = norm(['국민', '농협', '신한', '우리', '하나', '기업', '토뱅', '카뱅', '케뱅', '새마을', '우체국', '수협', '신협', '씨티', '산업', '부산', '대구', '경남', '광주', '전북', '제주']);

export function isOwnerAccount(payer: string | null, ownerNorm: string): boolean {
  const p = normalizePayerName(payer);
  if (ownerNorm.length < 2 || !p.endsWith(ownerNorm)) return false;
  const head = p.slice(0, p.length - ownerNorm.length);
  return head === '' || BANK_SHORT_N.includes(head);
}

export interface CfAccount {
  id: string;
  last4: string;
  bank: string;
  ranges: Array<{ from: string; to: string }>;
  coverTo: string | null;
  balance: number | null;
  balanceDay: string | null;
}

export interface CfTxn {
  id: string;
  accountId: string;
  day: string;
  direction: 'in' | 'out';
  amount: number;
  label: string;
  payer?: string | null;
  at?: string | null;
  counterOwn: boolean;
  settled: number;
  human: string | null;
}

export interface CfInvoice {
  id: string;
  kind: 'sale' | 'purchase';
  counterpartyKey: string;
  cpName: string | null;
  cpBizNo?: string | null;
  writtenOn: string;
  total: number;
  tax?: number | null;
  /** 남은 돈. 음수 줄(수정세금계산서 음수분)은 당초분에 붙이지 못한 음수분이다(0 이하, 영수면 0) */
  remaining: number;
  /** 수정세금계산서 음수분을 붙인 금액(service creditsOf). 당초분은 남은 돈에서 이미 뺐고, 음수 줄은 당초분에 붙인 만큼 */
  credited?: number;
  overdue?: boolean;
  dueOn: string | null;
  state: 'open' | 'unknown' | 'waiting' | 'arrived' | 'settled' | 'excluded';
  settledOn: string | null;
  /** 품목명(홈택스 목록은 첫 품목, 앱 발급은 실행 입력). 리포트 품목 묶기에만 쓴다 */
  item?: string | null;
  /** 앱에서 발급한 줄인가(리포트 말풍선의 앱 발급, 앱 밖 발급 나눔) */
  fromLedger?: boolean;
  /** 사장님이 확인한 종이 세금계산서(ADR-073). 받을 돈과 낼 돈 건이 아니라 state는 excluded다 */
  paper?: boolean;
}

export interface CfCardTxn {
  day: string;
  amount: number;
  merchantBizNo: string | null;
  vat?: number | null;
  deductible?: boolean | null;
  onInvoice?: boolean;
}

/** 홈택스에서 받은 자료의 덮은 구간(hometax_syncs, ADR-068 결정 10). 성공한 회차만 */
export type HometaxKind = 'sale_invoice' | 'purchase_invoice' | 'cash_receipt_in' | 'cash_receipt_out' | 'card_sales' | 'business_card';

export interface CfInput {
  today: string;
  month: string;
  accounts: CfAccount[];
  txns: CfTxn[];
  invoices: CfInvoice[];
  cashSales: Array<{ day: string; amount: number }>;
  /**
   * 사업용 카드 내역. 취소는 음수 금액이다. vat(취소는 음수)와 deductible(공제여부)은 부가세 어림(vatDue)만 쓴다.
   * onInvoice면 같은 거래의 매입 세금계산서가 있어 매입 합계와 부가세 어림에 세지 않는다(onInvoices, ADR-072 결정 5)
   */
  cardTxns: CfCardTxn[];
  receipts: Array<{ day: string; amount: number; merchantBizNo: string | null }>;
  payroll: Array<{ month: string; gross: number; net: number }>;
  payees: Array<{ nameNorm: string; month: string; net: number }>;
  rules: Array<{ direction: 'in' | 'out'; labelNorm: string; category: HumanCategory }>;
  cardRanges: Array<{ from: string; to: string }>;
  /** 홈택스 현금영수증(in 매출, out 매입). 취소거래는 음수 금액과 음수 tax다. onInvoice는 cardTxns와 같다(매입 쪽만) */
  cashReceipts?: Array<{ side: 'in' | 'out'; day: string; amount: number; cpBizNo?: string | null; tax?: number | null; deductible?: boolean | null; onInvoice?: boolean }>;
  /** 홈택스 신용카드 매출자료(달마다 합계) */
  cardSales?: Array<{ month: string; amount: number; count: number }>;
  hometaxLastAt?: string | null;
  /** 홈택스 자료 덮은 구간. 다 들어온 데까지로 줄인 것(coveredTo) */
  hometax?: Array<{ kind: HometaxKind; from: string; to: string }>;
}

export interface Money {
  total: number;
  by: Record<string, number>;
  /** 갈래마다 줄 수(리포트 말풍선) */
  n: Record<string, number>;
}

export interface CashFlowMonth {
  month: string;
  from: string;
  to: string;
  complete: boolean;
  missing: Array<{ accountId: string; last4: string; bank: string; coverTo: string | null }>;
  hasAccounts: boolean;
  cash: { in: Money; out: Money; net: number; excluded: number; ownOut: number };
  accrual: {
    /** 장부에 있는 세금계산서 합(앱 발급과 받은 홈택스 목록). 그 달 홈택스 목록을 덮어 받았는지는 invoicesKnown */
    salesInvoices: number;
    cashSales: number | null;
    purchaseInvoices: number;
    /** 그 달 홈택스 세금계산서 목록을 덮어 받았나. 아니면 앱에서 발급한 것만 알고 앱 밖 발급분은 모른다(리포트는 "일부"나 "확인 못 함") */
    invoicesKnown: { sale: boolean; purchase: boolean };
    card: number | null;
    receipts: number;
    payroll: number | null;
    /** 홈택스 현금영수증 매출, 매입, 신용카드 매출자료. 받은 줄의 합이고, 덮어 받지 못한 달에 받은 줄도 없으면 null(확인 못 함) */
    cashReceiptsIn: number | null;
    cashReceiptsOut: number | null;
    cardSales: number | null;
    cashReceiptsKnown: { in: boolean; out: boolean };
    /** 그 달 카드 매출자료가 다 들어왔나. 카드사 자료가 먼저 오고 판매대행 자료는 분기 다음 달에 오니, 줄이 있어도 아니면 리포트는 "일부" */
    cardSalesKnown: boolean;
  };
  holes: { sales: HometaxKind[]; purchase: HometaxKind[] };
  collectionRate: number | null;
  unknown: { inTotal: number; outTotal: number; inCount: number; outCount: number; topIds: string[] };
}

export interface CashFlowSnapshot {
  today: string;
  balance: { total: number | null; partial: boolean; accounts: Array<{ accountId: string; last4: string; bank: string; balance: number | null; day: string | null }> };
  next30: { payOut: number; payOverdue: number; payIn: number; noDuePay: number; noDueRecv: number };
  aging: { notDue: number; d0_30: number; d31_60: number; d61_90: number; d90p: number; unknown: number };
  collectDays: { overall: number | null; byCounterparty: Array<{ key: string; cpName: string | null; days: number; count: number; recentDays: number | null; priorDays: number | null }> };
  payDays: number | null;
  concentration: { months: string[]; invoiceCount: number; top1: { key: string; cpName: string | null; share: number } | null; top3Share: number | null };
}

export type CashFlowAlert =
  | { id: string; kind: 'shortfall'; gap: number }
  | { id: string; kind: 'slowdown'; counterpartyKey: string; cpName: string | null; priorDays: number; recentDays: number }
  | { id: string; kind: 'concentration'; counterpartyKey: string; cpName: string | null; share: number }
  | { id: string; kind: 'unknown_in'; month: string; total: number; share: number };

export interface CashFlowResult {
  month: CashFlowMonth;
  snapshot: CashFlowSnapshot;
  alerts: CashFlowAlert[];
}

const monthOf = (day: string) => day.slice(0, 7);
export const lastDay = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
export const shiftMonth = (month: string, d: number) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const t = new Date(Date.UTC(y, m - 1 + d, 1));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`;
};
const add = (m: Money, k: string, v: number) => {
  if (!v) return;
  m.total += v;
  m.by[k] = (m.by[k] ?? 0) + v;
  m.n[k] = (m.n[k] ?? 0) + 1;
};

const humanOf = (t: CfTxn, rules: Map<string, HumanCategory>): string | null => t.human ?? rules.get(`${t.direction}|${normalizePayerName(t.label)}`) ?? null;
const namesOf = (t: CfTxn): string[] => [normalizePayerName(t.payer), normalizePayerName(t.label)];
const isInterest = (name: string) => INTEREST_N.some((w) => (w.length >= 4 ? name.includes(w) : name === w));

function dictionaryOf(t: CfTxn): 'tax' | 'card_payment' | 'card_sales' | 'interest' | null {
  const says = (is: (raw: string | null | undefined) => boolean) => is(t.payer) || is(t.label);
  if (t.direction === 'out') return says(isTax) ? 'tax' : says(isCardCompany) ? 'card_payment' : says(isLoanInterest) ? 'interest' : null;
  return says(isCardSales) ? 'card_sales' : namesOf(t).some(isInterest) ? 'interest' : null;
}

/** 줄 하나의 나머지(붙지 않은 금액) 갈래(§3.3). 사람 → 내 계좌 사이 → 사전 → 급여 후보 → 기타 */
export function categorize(t: CfTxn, ownPair: boolean, rules: Map<string, HumanCategory>, payees: CfInput['payees']): OutCategory | InCategory | 'unrelated' {
  const human = humanOf(t, rules);
  if (human === 'unrelated') return 'unrelated';
  if (human) {
    if (t.direction === 'out' && ['own_transfer', 'tax', 'card_payment', 'payroll', 'interest', 'other'].includes(human)) return human as OutCategory;
    if (t.direction === 'in' && ['own_transfer', 'card_sales', 'interest', 'other'].includes(human)) return human as InCategory;
  }
  if (t.counterOwn || ownPair) return 'own_transfer';
  const dictionary = dictionaryOf(t);
  if (dictionary) return dictionary;
  if (t.direction === 'out') {
    const m = monthOf(t.day);
    const prev = shiftMonth(m, -1);
    const who = t.payer != null ? normalizePayerName(t.payer) : normalizePayerName(t.label);
    if (who.length >= 2 && payees.some((p) => p.nameNorm === who && p.net === t.amount && (p.month === m || p.month === prev))) return 'payroll';
  }
  return 'other';
}

const clockOf = (at: string | null | undefined): number | null => {
  const m = /^\d{4}-\d{2}-\d{2}[T ](\d{2}):(\d{2})/.exec(at ?? '');
  return m && (m[1] !== '00' || m[2] !== '00') ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const OWN_PAIR_MINUTES = 10;

function ownPairs(txns: CfTxn[], rules: Map<string, HumanCategory>): Set<string> {
  const out = new Set<string>();
  const byKey = new Map<string, CfTxn[]>();
  for (const t of txns) {
    const human = humanOf(t, rules);
    if (t.settled !== 0 || (human && human !== 'own_transfer') || dictionaryOf(t)) continue;
    const k = `${t.day}|${t.amount}`;
    const list = byKey.get(k);
    if (list) list.push(t);
    else byKey.set(k, [t]);
  }
  for (const list of byKey.values()) {
    const ins = list.filter((t) => t.direction === 'in');
    const outs = list.filter((t) => t.direction === 'out');
    if (ins.length !== 1 || outs.length !== 1) continue;
    const [i] = ins;
    const [o] = outs;
    if (i!.accountId === o!.accountId) continue;
    const a = clockOf(i!.at);
    const b = clockOf(o!.at);
    if (a !== null && b !== null && Math.abs(a - b) > OWN_PAIR_MINUTES) continue;
    out.add(i!.id);
    out.add(o!.id);
  }
  return out;
}

/**
 * 기간 안 거래 줄마다 갈래(리포트 [갈래] 목록, ADR-068 결정 4). analyzeCashFlow와 같은 규칙이다.
 * 받을 돈, 낼 돈에 붙은 금액은 receivable, payable, 나머지는 categorize 결과. 내 계좌 사이와 사업과 무관은 빠진다.
 */
export function classifyTxns(input: Pick<CfInput, 'txns' | 'rules' | 'payees'>, from: string, to: string): Array<{ txn: CfTxn; category: string; amount: number }> {
  const rules = new Map(input.rules.map((r) => [`${r.direction}|${r.labelNorm}`, r.category]));
  const pairs = ownPairs(input.txns, rules);
  const out: Array<{ txn: CfTxn; category: string; amount: number }> = [];
  for (const t of input.txns) {
    if (t.day < from || t.day > to) continue;
    const settled = Math.min(t.settled, t.amount);
    if (settled) out.push({ txn: t, category: t.direction === 'in' ? 'receivable' : 'payable', amount: settled });
    const rest = t.amount - settled;
    if (!rest) continue;
    const c = categorize(t, pairs.has(t.id), rules, input.payees);
    if (c !== 'unrelated' && c !== 'own_transfer') out.push({ txn: t, category: c, amount: rest });
  }
  return out;
}

const CARD_INVOICE_DAYS = 3;

type PaidRow = { day: string; amount: number; bizNo: string | null | undefined };
type PairInvoice = Pick<CfInvoice, 'id' | 'kind' | 'cpBizNo' | 'total' | 'writtenOn'>;
const bizDigits = (x: string | null | undefined) => (x ?? '').replace(/\D/g, '');

/** 취소 줄(같은 번호, 같은 금액의 음수)이 지운 승인 줄 → 그 취소 줄. 승인과 취소를 잇는 번호가 없어 취소한 날이나 그 앞의 가장 늦은 승인을 지운다 */
function canceledApprovals(rows: readonly PaidRow[]): Map<number, number> {
  const approvals = new Map<string, number[]>();
  rows.forEach((r, i) => {
    if (r.amount <= 0) return;
    const k = `${bizDigits(r.bizNo)} ${r.amount}`;
    approvals.set(k, [...(approvals.get(k) ?? []), i]);
  });
  const gone = new Map<number, number>();
  rows.forEach((c, at) => {
    if (c.amount >= 0) return;
    const hit = (approvals.get(`${bizDigits(c.bizNo)} ${-c.amount}`) ?? []).filter((i) => !gone.has(i) && rows[i]!.day <= c.day).sort((a, b) => rows[b]!.day.localeCompare(rows[a]!.day) || b - a)[0];
    if (hit !== undefined) gone.set(hit, at);
  });
  return gone;
}

/**
 * 매입 세금계산서와 같은 거래인 줄(ADR-072 결정 5): 상대 번호가 계산서의 공급자 번호와 같고, 금액이 같고, 날짜가 3일 안이다.
 * paid는 계산서를 낸 줄이다. 계산서 한 장에 한 줄만 붙고, 날짜가 가장 가까운 줄을 고른다. taken의 계산서는 이미 다른 줄이 붙었다.
 * voided는 같은 거래로 긁었다가 취소한 승인과 그 취소 줄이다. 계산서를 낸 것이 아니고, 달이 갈려도 계산서만 세도록 둘 다 뺀다.
 */
function invoicePairs(rows: readonly PaidRow[], invoices: readonly PairInvoice[], taken: ReadonlySet<string> = new Set()): { paid: Map<number, string>; voided: Set<number> } {
  const gone = canceledApprovals(rows);
  const byKey = new Map<string, number[]>();
  rows.forEach((r, i) => {
    const biz = bizDigits(r.bizNo);
    if (!biz || r.amount <= 0) return;
    const k = `${biz} ${r.amount}`;
    byKey.set(k, [...(byKey.get(k) ?? []), i]);
  });
  const paid = new Map<number, string>();
  const voided = new Set<number>();
  const purchases = invoices.filter((v) => v.kind === 'purchase' && bizDigits(v.cpBizNo)).sort((a, b) => a.writtenOn.localeCompare(b.writtenOn) || a.id.localeCompare(b.id));
  for (const v of purchases) {
    const gap = (i: number) => Math.abs(daysBetween(rows[i]!.day, v.writtenOn));
    const near = (byKey.get(`${bizDigits(v.cpBizNo)} ${v.total}`) ?? []).filter((i) => gap(i) <= CARD_INVOICE_DAYS);
    for (const i of near) if (gone.has(i)) voided.add(i).add(gone.get(i)!);
    if (taken.has(v.id)) continue;
    const hit = near.filter((i) => !gone.has(i) && !paid.has(i)).sort((a, b) => gap(a) - gap(b) || rows[a]!.day.localeCompare(rows[b]!.day) || a - b)[0];
    if (hit !== undefined) paid.set(hit, v.id);
  }
  return { paid, voided };
}

type CashReceipts = NonNullable<CfInput['cashReceipts']>;

/** 줄 번호 → 그 줄로 낸 매입 세금계산서 id. 카드가 먼저 붙고, 현금영수증(지출증빙)은 카드가 붙지 않은 계산서에만 붙는다 */
export function paidPairs(cards: readonly Pick<CfCardTxn, 'day' | 'amount' | 'merchantBizNo'>[], cashReceipts: CashReceipts, invoices: readonly PairInvoice[]) {
  const card = invoicePairs(cards.map((c) => ({ day: c.day, amount: c.amount, bizNo: c.merchantBizNo })), invoices);
  const out = cashReceipts.flatMap((c, i) => (c.side === 'out' ? [i] : []));
  const receipt = invoicePairs(out.map((i) => ({ day: cashReceipts[i]!.day, amount: cashReceipts[i]!.amount, bizNo: cashReceipts[i]!.cpBizNo })), invoices, new Set(card.paid.values()));
  return {
    byCard: card.paid,
    byReceipt: new Map([...receipt.paid].map(([k, id]) => [out[k]!, id])),
    voidedCards: card.voided,
    voidedReceipts: new Set([...receipt.voided].map((k) => out[k]!)),
  };
}

/** 매입 세금계산서와 같은 거래인 사업용 카드 줄과 현금영수증(지출증빙) 줄에 onInvoice를 단다. 매입 합계와 부가세 어림은 세금계산서만 센다. */
export function onInvoices(cards: readonly CfCardTxn[], cashReceipts: CashReceipts, invoices: readonly PairInvoice[]): { cardTxns: CfCardTxn[]; cashReceipts: CashReceipts } {
  const p = paidPairs(cards, cashReceipts, invoices);
  return {
    cardTxns: cards.map((c, i) => (p.byCard.has(i) || p.voidedCards.has(i) ? { ...c, onInvoice: true } : c)),
    cashReceipts: cashReceipts.map((c, i) => (p.byReceipt.has(i) || p.voidedReceipts.has(i) ? { ...c, onInvoice: true } : c)),
  };
}

/** 붙인 음수분은 받은 돈이 아니다. 당초분은 붙인 만큼, 음수 줄은 붙인 만큼(음수)을 받은 돈에서 뺀다(둘을 더하면 0) */
export const creditOf = (v: Pick<CfInvoice, 'total' | 'credited'>) => (v.total < 0 ? -(v.credited ?? 0) : (v.credited ?? 0));

export function weightedDays(xs: Array<Pick<CfInvoice, 'total' | 'credited' | 'writtenOn' | 'settledOn'>>): number | null {
  const paid = xs.filter((v) => v.total > 0);
  const w = paid.reduce((s, v) => s + v.total - creditOf(v), 0);
  return w ? Math.round(paid.reduce((s, v) => s + (v.total - creditOf(v)) * Math.max(0, daysBetween(v.writtenOn, v.settledOn!)), 0) / w) : null;
}

/** [from, to] 안에서 from부터 빈틈없이 덮인 마지막 날. from도 덮이지 않았으면 null */
export function coveredThrough(ranges: ReadonlyArray<{ from: string; to: string }>, from: string, to: string): string | null {
  let reach = addDays(from, -1);
  for (const r of [...ranges].sort((a, b) => (a.from < b.from ? -1 : 1))) {
    if (r.from > addDays(reach, 1)) break;
    if (r.to > reach) reach = r.to;
    if (reach >= to) return to;
  }
  return reach >= from ? reach : null;
}

/** 구간들의 합이 [from, to]를 빈틈없이 덮는가 */
export function rangesCover(ranges: ReadonlyArray<{ from: string; to: string }>, from: string, to: string): boolean {
  return to < from || coveredThrough(ranges, from, to) === to;
}

const neededThrough = (to: string, today: string) => (to >= today ? addDays(today, -7) : to);

export interface BankGap {
  known: boolean;
  since: string | null;
  until: string | null;
}

export function bankGap(ranges: ReadonlyArray<{ from: string; to: string }>, from: string, to: string, today: string): BankGap {
  const blocks: Array<{ from: string; to: string }> = [];
  for (const r of [...ranges].sort((a, b) => (a.from < b.from ? -1 : 1))) {
    const last = blocks.at(-1);
    if (last && r.from <= addDays(last.to, 1)) last.to = r.to > last.to ? r.to : last.to;
    else blocks.push({ ...r });
  }
  const held = blocks.filter((b) => b.from <= to).at(-1);
  const known = !!held && held.to >= from;
  if (!held) return { known, since: blocks[0]?.from ?? null, until: null };
  return held.from <= from || held.to < neededThrough(to, today) ? { known, since: null, until: held.to } : { known, since: held.from, until: null };
}

const covers = (a: CfAccount, from: string, to: string, today: string) => {
  if (from > today) return false;
  const need = neededThrough(to, today);
  return rangesCover(a.ranges, from, need < from ? from : need) || (need < from && a.ranges.some((r) => r.from <= from && r.to >= need));
};

function receiptsNotCounted(input: Omit<CfInput, 'month'>): CfInput['receipts'] {
  const absorber = <T extends { day: string; amount: number }>(rows: T[], bizNo: (x: T) => string | null | undefined) => {
    const byAmount = new Map<number, number[]>();
    rows.forEach((x, i) => {
      const same = byAmount.get(x.amount);
      if (same) same.push(i);
      else byAmount.set(x.amount, [i]);
    });
    const used = new Set<number>();
    return (r: CfInput['receipts'][number]) => {
      const i = byAmount.get(r.amount)?.find((k) => !used.has(k) && Math.abs(daysBetween(rows[k]!.day, r.day)) <= 1 && (!r.merchantBizNo || !bizNo(rows[k]!) || r.merchantBizNo === bizNo(rows[k]!)));
      if (i !== undefined) used.add(i);
      return i;
    };
  };
  const inCards = absorber(input.cardTxns, (c) => c.merchantBizNo);
  const cashReceipts = input.cashReceipts ?? [];
  const out = cashReceipts.flatMap((c, i) => (c.side === 'out' ? [i] : []));
  const inCashReceipts = absorber(out.map((i) => cashReceipts[i]!), (c) => c.cpBizNo);
  const pairs = paidPairs(input.cardTxns, cashReceipts, input.invoices);
  const taken = new Set<string>();
  const left = input.receipts.filter((r) => {
    const card = inCards(r);
    const cash = card === undefined ? inCashReceipts(r) : undefined;
    const invoice = card !== undefined ? pairs.byCard.get(card) : cash !== undefined ? pairs.byReceipt.get(out[cash]!) : undefined;
    if (invoice) taken.add(invoice);
    return card === undefined && cash === undefined;
  });
  const onInvoice = invoicePairs(left.map((r) => ({ day: r.day, amount: r.amount, bizNo: r.merchantBizNo })), input.invoices, taken).paid;
  return left.filter((_, i) => !onInvoice.has(i));
}

export function cashFlowMonths(input: Omit<CfInput, 'month'>, upTo?: string): (month: string) => CashFlowMonth {
  const rules = new Map(input.rules.map((r) => [`${r.direction}|${r.labelNorm}`, r.category]));
  const pairs = ownPairs(input.txns, rules);
  const receipts = receiptsNotCounted(input);
  const months = new Map<string, CashFlowMonth>();
  return (month) => {
    let m = months.get(month);
    if (!m) {
      m = cashFlowMonth(input, month, rules, pairs, receipts, upTo);
      months.set(month, m);
    }
    return m;
  };
}

function cashFlowMonth(input: Omit<CfInput, 'month'>, ym: string, rules: Map<string, HumanCategory>, pairs: Set<string>, uncounted: CfInput['receipts'], upTo?: string): CashFlowMonth {
  const { today } = input;
  const from = `${ym}-01`;
  const monthEnd = lastDay(ym);
  const to = [monthEnd, today, upTo ?? monthEnd].sort()[0]!;
  const accounts = input.accounts;
  const missing = accounts.filter((a) => !covers(a, from, to, today)).map((a) => ({ accountId: a.id, last4: a.last4, bank: a.bank, coverTo: a.coverTo }));

  const cin: Money = { total: 0, by: {}, n: {} };
  const cout: Money = { total: 0, by: {}, n: {} };
  let excluded = 0;
  let ownOut = 0;
  const unknownRows: CfTxn[] = [];
  const unknown = { inTotal: 0, outTotal: 0, inCount: 0, outCount: 0, topIds: [] as string[] };
  for (const t of input.txns) {
    if (t.day < from || t.day > to) continue;
    const settled = Math.min(t.settled, t.amount);
    const rest = t.amount - settled;
    const m = t.direction === 'in' ? cin : cout;
    if (settled) add(m, t.direction === 'in' ? 'receivable' : 'payable', settled);
    if (!rest) continue;
    const c = categorize(t, pairs.has(t.id), rules, input.payees);
    if (c === 'unrelated') {
      excluded += rest;
      continue;
    }
    if (c === 'own_transfer') {
      excluded += rest;
      ownOut += t.direction === 'out' ? rest : -rest;
      continue;
    }
    add(m, c, rest);
    if (c === 'other') {
      unknownRows.push({ ...t, amount: rest });
      if (t.direction === 'in') {
        unknown.inTotal += rest;
        unknown.inCount++;
      } else {
        unknown.outTotal += rest;
        unknown.outCount++;
      }
    }
  }
  unknown.topIds = unknownRows.sort((a, b) => b.amount - a.amount || (a.day < b.day ? -1 : 1)).slice(0, 5).map((t) => t.id);

  const inMonth = (d: string) => d >= from && d <= to;
  // 매출과 매입은 홈택스에 낸 계산서 그대로다. '받지 않기로 함'이나 '거래 취소'로 받을 돈에서 뺀 건(excluded)도 매출에서는 빠지지 않는다.
  // 매출을 바꾸는 것은 수정세금계산서뿐이다(그것은 음수 계산서로 들어온다). 받을 돈, 회수, 나이 계산만 live를 쓴다(파이프라인 점검 11-28 F8).
  const filed = input.invoices;
  const live = filed.filter((v) => v.state !== 'excluded');
  const salesInvoices = filed.filter((v) => v.kind === 'sale' && inMonth(v.writtenOn)).reduce((s, v) => s + v.total, 0);
  const purchaseInvoices = filed.filter((v) => v.kind === 'purchase' && inMonth(v.writtenOn)).reduce((s, v) => s + v.total, 0);
  const cs = input.cashSales.filter((c) => inMonth(c.day));
  const cards = input.cardTxns.filter((c) => inMonth(c.day));
  const cardTotal = cards.reduce((s, c) => s + (c.onInvoice ? 0 : c.amount), 0);
  // 홈택스 자료는 늦게 들어온다(카드는 다음 달 15일쯤). 그달에서 지금 다 들어와 있을 수 있는 데까지를 덮었으면 안다.
  // 아직 아무 날도 다 들어올 수 없는 달(이번 달 카드)은 모른다. 받은 구간은 ledgerInput이 받은 날 기준으로 이미 줄여 준다
  const knownBy = (ranges: Array<{ from: string; to: string }>, kind: HometaxKind) => {
    const settled = settledThrough(kind, today);
    const end = [to, settled].sort()[0]!;
    return end >= from && rangesCover(ranges, from, end);
  };
  const cardKnown = knownBy(input.cardRanges, 'business_card');
  const crs = (input.cashReceipts ?? []).filter((c) => inMonth(c.day));
  const crIn = crs.filter((c) => c.side === 'in');
  const crOut = crs.filter((c) => c.side === 'out' && !c.onInvoice);
  const receipts = uncounted.filter((r) => inMonth(r.day)).reduce((s, r) => s + r.amount, 0);
  const htKnown = (kind: HometaxKind) => knownBy((input.hometax ?? []).filter((h) => h.kind === kind), kind);
  const sum = (xs: Array<{ amount: number }>) => xs.reduce((a, x) => a + x.amount, 0);
  const cashReceiptsKnown = { in: htKnown('cash_receipt_in'), out: htKnown('cash_receipt_out') };
  const receivedOn = input.hometaxLastAt ? kstDayOf(input.hometaxLastAt) : null;
  const hole = (kind: HometaxKind) => {
    const ranges = [...(input.hometax ?? []).filter((h) => h.kind === kind), ...(kind === 'business_card' ? input.cardRanges : [])];
    const received = ranges.length > 0 || kind === 'sale_invoice' || kind === 'purchase_invoice';
    if (!receivedOn || !received || knownBy(ranges, kind)) return false;
    const settled = settledThrough(kind, receivedOn);
    if (!rangesCover(ranges, from, from)) return settled >= from;
    return settled >= to || !rangesCover(ranges, from, addDays(settled, -HOMETAX_STALE_DAYS));
  };
  const cardSalesRows = (input.cardSales ?? []).filter((c) => c.month === ym);
  const pay = input.payroll.filter((p) => p.month === ym);

  const needTo = addDays(monthEnd, 60) < today ? addDays(monthEnd, 60) : today;
  const recvCovered = accounts.length > 0 && accounts.every((a) => covers(a, from, needTo, today));
  const issued = live.filter((v) => v.kind === 'sale' && inMonth(v.writtenOn));
  const issuedTotal = issued.reduce((s, v) => s + v.total - creditOf(v), 0);
  const collectionRate = recvCovered && issuedTotal > 0 ? Math.round(Math.min(1, issued.filter((v) => v.total > 0).reduce((s, v) => s + (v.total - v.remaining - creditOf(v)), 0) / issuedTotal) * 1000) / 1000 : null;

  return {
    month: ym, from, to, complete: accounts.length > 0 && missing.length === 0, missing, hasAccounts: accounts.length > 0,
    cash: { in: cin, out: cout, net: cin.total - cout.total, excluded, ownOut },
    accrual: {
      salesInvoices, cashSales: cs.length ? cs.reduce((s, c) => s + c.amount, 0) : null, purchaseInvoices,
      invoicesKnown: { sale: htKnown('sale_invoice'), purchase: htKnown('purchase_invoice') },
      card: cardKnown || htKnown('business_card') ? cardTotal : null, receipts, payroll: pay.length ? pay.reduce((s, p) => s + p.gross, 0) : null,
      cashReceiptsIn: cashReceiptsKnown.in || crIn.length ? sum(crIn) : null,
      cashReceiptsOut: cashReceiptsKnown.out || crOut.length ? sum(crOut) : null,
      cashReceiptsKnown,
      cardSales: htKnown('card_sales') || cardSalesRows.length ? sum(cardSalesRows) : null,
      cardSalesKnown: htKnown('card_sales'),
    },
    holes: { sales: (['sale_invoice', 'cash_receipt_in', 'card_sales'] as const).filter(hole), purchase: (['purchase_invoice', 'cash_receipt_out', 'business_card'] as const).filter(hole) },
    collectionRate, unknown,
  };
}

export function balanceOf(accounts: CfAccount[]): CashFlowSnapshot['balance'] {
  const balAccounts = accounts.map((a) => ({ accountId: a.id, last4: a.last4, bank: a.bank, balance: a.balance, day: a.balanceDay }));
  const balKnown = balAccounts.filter((a) => a.balance !== null);
  return { total: balKnown.length ? balKnown.reduce((s, a) => s + a.balance!, 0) : null, partial: balKnown.length < balAccounts.length, accounts: balAccounts };
}

export function analyzeCashFlow(input: CfInput): CashFlowResult {
  const { today } = input;
  const month = cashFlowMonths(input)(input.month);
  const accounts = input.accounts;
  const filed = input.invoices;
  const live = filed.filter((v) => v.state !== 'excluded');
  const balance = balanceOf(accounts);

  const open = (v: CfInvoice) => v.state === 'open' || v.state === 'waiting';
  const in30 = addDays(today, 30);
  const next30 = { payOut: 0, payOverdue: 0, payIn: 0, noDuePay: 0, noDueRecv: 0 };
  for (const v of live) {
    if (!open(v)) continue;
    if (v.kind === 'purchase') {
      if (!v.dueOn) next30.noDuePay++;
      else if (v.dueOn < today) next30.payOverdue += v.remaining;
      else if (v.dueOn <= in30) next30.payOut += v.remaining;
    } else {
      if (!v.dueOn) next30.noDueRecv++;
      else if (v.dueOn >= today && v.dueOn <= in30) next30.payIn += v.remaining;
    }
  }

  const aging = { notDue: 0, d0_30: 0, d31_60: 0, d61_90: 0, d90p: 0, unknown: 0 };
  for (const v of live.filter((x) => x.kind === 'sale')) {
    if (v.state === 'unknown') {
      aging.unknown += v.remaining;
      continue;
    }
    if (v.state !== 'open') continue;
    const over = v.dueOn ? daysBetween(v.dueOn, today) : -1;
    if (over < 0) aging.notDue += v.remaining;
    else if (over <= 30) aging.d0_30 += v.remaining;
    else if (over <= 60) aging.d31_60 += v.remaining;
    else if (over <= 90) aging.d61_90 += v.remaining;
    else aging.d90p += v.remaining;
  }

  const doneSales = live.filter((v) => v.kind === 'sale' && v.state === 'settled' && v.settledOn);
  const donePurch = live.filter((v) => v.kind === 'purchase' && v.state === 'settled' && v.settledOn);
  const byCp = new Map<string, CfInvoice[]>();
  for (const v of doneSales) byCp.set(v.counterpartyKey, [...(byCp.get(v.counterpartyKey) ?? []), v]);
  const byCounterparty = [...byCp]
    .filter(([, xs]) => xs.length >= 3)
    .map(([key, xs]) => {
      const sorted = [...xs].sort((a, b) => (a.settledOn! < b.settledOn! ? -1 : 1));
      const recent = sorted.slice(-3);
      const prior = sorted.slice(0, -3);
      return { key, cpName: xs[xs.length - 1]!.cpName, days: weightedDays(xs)!, count: xs.length, recentDays: prior.length ? weightedDays(recent) : null, priorDays: prior.length ? weightedDays(prior) : null };
    })
    .sort((a, b) => b.days - a.days || (a.key < b.key ? -1 : 1));

  const months = [shiftMonth(monthOf(today), -2), shiftMonth(monthOf(today), -1), monthOf(today)];
  const recentSales = filed.filter((v) => v.kind === 'sale' && months.includes(monthOf(v.writtenOn)));
  const shares = new Map<string, { total: number; cpName: string | null }>();
  for (const v of recentSales) shares.set(v.counterpartyKey, { total: (shares.get(v.counterpartyKey)?.total ?? 0) + v.total, cpName: v.cpName });
  const ranked = [...shares].map(([key, x]) => [key, { ...x, total: Math.max(0, x.total) }] as const).sort((a, b) => b[1].total - a[1].total || (a[0] < b[0] ? -1 : 1));
  const all = ranked.reduce((s, [, x]) => s + x.total, 0);
  const enough = recentSales.length >= 5 && all > 0;
  const share = (n: number) => Math.round((n / all) * 1000) / 1000;
  const concentration = {
    months, invoiceCount: recentSales.length,
    top1: enough && ranked[0] ? { key: ranked[0][0], cpName: ranked[0][1].cpName, share: share(ranked[0][1].total) } : null,
    top3Share: enough ? share(ranked.slice(0, 3).reduce((s, [, x]) => s + x.total, 0)) : null,
  };

  const snapshot: CashFlowSnapshot = {
    today, balance, next30, aging,
    collectDays: { overall: weightedDays(doneSales), byCounterparty }, payDays: weightedDays(donePurch), concentration,
  };

  const alerts: CashFlowAlert[] = [];
  const fresh = accounts.length > 0 && accounts.every((a) => !!a.coverTo && a.coverTo >= addDays(today, -7));
  if (fresh && balance.total !== null && !balance.partial) {
    const gap = next30.payOut + next30.payOverdue - (balance.total + next30.payIn);
    if (gap > 0) alerts.push({ id: `shortfall:${today}`, kind: 'shortfall', gap });
  }
  for (const c of byCounterparty)
    if (c.recentDays !== null && c.priorDays !== null && c.recentDays - c.priorDays > 15) alerts.push({ id: `slowdown:${c.key}`, kind: 'slowdown', counterpartyKey: c.key, cpName: c.cpName, priorDays: c.priorDays, recentDays: c.recentDays });
  if (concentration.top1 && concentration.top1.share > 0.5) {
    const q = `${today.slice(0, 4)}Q${Math.floor((Number(today.slice(5, 7)) - 1) / 3) + 1}`;
    alerts.push({ id: `concentration:${q}`, kind: 'concentration', counterpartyKey: concentration.top1.key, cpName: concentration.top1.cpName, share: concentration.top1.share });
  }
  const cin = month.cash.in;
  const unknown = month.unknown;
  if (month.complete && cin.total > 0 && unknown.inTotal / cin.total > 0.2) alerts.push({ id: `unknown_in:${input.month}`, kind: 'unknown_in', month: input.month, total: unknown.inTotal, share: Math.round((unknown.inTotal / cin.total) * 1000) / 1000 });

  return { month, snapshot, alerts };
}
