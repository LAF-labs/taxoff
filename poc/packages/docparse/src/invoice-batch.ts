import { nameKey, parseKrw, sameForms, splitVat } from '@sax/chat-core';
import { parseCsvText } from './sandbox/csv.ts';
import { emptyFlags, type Cell, type SheetOutput, type SheetTable } from './sandbox/sheet.ts';
import { cellText, roleOf, sheetWarnings, type RoleRule } from './table.ts';
import { compact, findDates, isoDate, isValidBizNo, normText, parseWon } from './util.ts';

export type InvoiceRole =
  | 'biz_no' | 'sub_biz_no' | 'name' | 'ceo' | 'email' | 'address' | 'biz_type' | 'biz_item'
  | 'date' | 'tax_type' | 'supply' | 'vat' | 'total' | 'amount' | 'qty' | 'unit_price' | 'spec' | 'item' | 'memo';

export const INVOICE_ROLES: readonly InvoiceRole[] = [
  'biz_no', 'sub_biz_no', 'name', 'ceo', 'email', 'address', 'biz_type', 'biz_item',
  'date', 'tax_type', 'supply', 'vat', 'total', 'amount', 'qty', 'unit_price', 'spec', 'item', 'memo',
];

type RuleRole = InvoiceRole | 'own';

/** 앞 규칙이 이긴다. 'own'은 공급자(우리) 칸이라 읽지 않는다(홈택스 일괄 양식에 공급자와 공급받는자가 같이 있다). */
const RULES: RoleRule<RuleRole>[] = [
  { role: 'own', any: ['공급자'] },
  { role: 'unit_price', any: ['단가'], not: ['공급가액', '합계', '총액', '금액', '수량'] },
  { role: 'total', any: ['vat포함', '부가세포함', '세금포함', '세액포함', '공급대가', '공급가액+', '공급가+'], not: ['여부', '포함안', '포함하지', '포함x'] },
  { role: 'total', any: ['세포함'], not: ['여부', '명세', '포함안', '포함하지', '포함x'] },
  { role: 'supply', any: ['vat별도', '부가세별도', '세금별도', 'vat제외', '부가세제외', 'vat미포함', '부가세미포함', 'vat불포함', '부가세불포함', 'vat비포함', '부가세비포함'], not: ['여부'] },
  { role: 'supply', any: ['세전', '세별도', '세제외', '세미포함', '세불포함', '세비포함', '세액별도', '세액제외', '세액미포함', '세액불포함', '세액비포함'], not: ['여부', '명세'] },
  { role: 'email', any: ['이메일', 'email', 'e-mail', '메일'] },
  { role: 'sub_biz_no', any: ['종사업장'] },
  { role: 'address', any: ['주소', '소재지'] },
  { role: 'biz_type', any: ['업태'] },
  { role: 'biz_item', any: ['종목'] },
  { role: 'ceo', any: ['대표자', '대표', '성명'] },
  { role: 'biz_no', any: ['사업자등록번호', '사업자번호', '등록번호', '사업자no', '사업자#'] },
  { role: 'name', any: ['상호', '거래처', '업체', '회사', '법인명', '사업자명', '고객', '매출처', '납품처', '공급받는자', '받는곳', '받는분', 'company', 'customer', 'client'], not: ['담당', '연락처', '전화', '코드', '번호', '구분', '유형', '등급'] },
  { role: 'date', any: ['작성일', '발행일', '발급일', '거래일', '공급일', '매출일', '납품일', '일자', '날짜', '날자', 'date'] },
  { role: 'total', any: ['합계', '총액', '총금액', '청구금액', '청구액', '결제금액', '발행금액', 'total', '합계금액', '총계'], not: ['공급가', '세액합계', '부가세합계'] },
  { role: 'supply', any: ['공급가', '공급금액', '순금액', '매출액', '과세표준', 'supply', '공급가액'] },
  { role: 'vat', any: ['부가세', '부가가치세', '세액', 'vat', 'tax'] },
  { role: 'unit_price', any: ['단가'], not: ['수량'] },
  { role: 'amount', any: ['금액', '매출', 'amount', 'price'] },
  { role: 'qty', any: ['수량', 'qty'] },
  { role: 'item', any: ['품목', '품명', '상품', '제품', '내역', '내용', '적요', '항목', '서비스', 'item', 'description'] },
  { role: 'spec', any: ['규격'] },
  { role: 'memo', any: ['비고', '메모', '참고', 'memo', 'note'] },
  { role: 'tax_type', any: ['과세구분', '과세유형', '세금구분', '종류', '구분'], not: ['거래처', '고객', '업체', '회사', '매출처'] },
];

/** "계"만 쓴 머리글은 합계, "월일"만 쓴 머리글은 일자다 */
const WHOLE_HEADER = new Map([['계', '합계'], ['월일', '일자']]);
const headerRule = (header: string) => roleOf(WHOLE_HEADER.get(compact(header)) ?? header, RULES);

/** 홈택스 일괄 양식의 품목 줄: 품목1~4, 규격1~4 … */
const LINE_COL = /^(일자|품목|품명|규격|수량|단가|공급가액|세액|품목비고|비고)([1-9])$/;
type LineField = 'day' | 'item' | 'spec' | 'qty' | 'unit_price' | 'supply' | 'vat' | 'memo';
const LINE_FIELD: Record<string, LineField> = { 일자: 'day', 품목: 'item', 품명: 'item', 규격: 'spec', 수량: 'qty', 단가: 'unit_price', 공급가액: 'supply', 세액: 'vat', 품목비고: 'memo', 비고: 'memo' };

export interface InvoiceColumn {
  role: InvoiceRole;
  index: number;
  header: string;
}

/** 사람이 고른(또는 기억한, 모델이 고른) 열. headerRow가 -1이면 머리글 줄이 없는 표다. */
export interface InvoiceMapping {
  sheet: string;
  headerRow: number;
  columns: Partial<Record<InvoiceRole, number>>;
}

export interface InvoiceLine {
  item: string | null;
  spec: string | null;
  qty: number | null;
  unitPrice: number | null;
  supply: number | null;
  vat: number | null;
  memo: string | null;
}

export type InvoiceIssue =
  | 'party_missing' | 'party_filled_down' | 'bizno_invalid' | 'bizno_not_business'
  | 'amount_missing' | 'amount_zero' | 'amount_negative' | 'amount_mismatch' | 'vat_unusual'
  | 'item_missing' | 'date_invalid' | 'date_future' | 'duplicate_in_file';

export interface InvoiceDraftRow {
  /** 파일에서 본 줄 번호(1부터). 사장님에게 "37번째 줄"로 말할 수 있다. */
  line: number;
  bizNo: string | null;
  subBizNo: string | null;
  name: string | null;
  ceo: string | null;
  email: string | null;
  address: string | null;
  bizType: string | null;
  bizItem: string | null;
  date: string | null;
  /** 날짜 칸이 비어 기준일(오늘)을 넣었으면 'default' */
  dateSource: 'cell' | 'default';
  taxType: 'taxable' | 'zero' | 'exempt';
  supply: number | null;
  vat: number | null;
  total: number | null;
  lines: InvoiceLine[];
  memo: string | null;
  issues: InvoiceIssue[];
}

export type InvoiceBatchWarning =
  | 'header_not_found' | 'header_inferred' | 'no_rows' | 'rows_skipped' | 'amount_basis_assumed'
  | 'other_sheets_ignored' | 'sheet_truncated' | 'hidden_rows_skipped' | 'encoding_euc_kr' | 'formula_cached_values';

export interface InvoiceBatchParse {
  extractor: 'invoice-batch-v1';
  signature: string | null;
  mapping: InvoiceMapping | null;
  headers: string[];
  columns: InvoiceColumn[];
  rows: InvoiceDraftRow[];
  skipped: number;
  /** 금액 칸을 무엇으로 봤는지. assumed_*는 "금액" 하나뿐이라 looseAmount대로 본 것(사장님에게 한 번 알린다). */
  amountBasis: 'supply' | 'total' | 'assumed_supply' | 'assumed_total' | null;
  totals: { count: number; ready: number; parties: number; supply: number; vat: number; total: number };
  period: { from: string | null; to: string | null };
  /** 읽은 시트. 열을 못 찾았으면 sample을 뽑은 시트 */
  sheet: string | null;
  /** 열을 못 찾았을 때 사람이나 모델이 열을 고르도록 보이는 앞 8줄 */
  sample: string[][];
  warnings: InvoiceBatchWarning[];
}

export interface InvoiceBatchOptions {
  /** 기준일 'YYYY-MM-DD'(KST). 날짜가 빈 줄의 작성일, 연도 없는 날짜의 연도, 미래 날짜 판단에 쓴다. */
  today: string;
  mapping?: InvoiceMapping | null;
  /** "금액" 하나뿐인 칸을 공급가액과 합계 중 무엇으로 볼지. 사장님이 정한 세금계산서 금액(부가세 별도·포함)을 따른다. 없으면 공급가액. */
  looseAmount?: 'supply' | 'total';
}

const MAX_ROWS = 5000;

const isTotalWord = (c: Cell | undefined) => /^(합계|총합계|총계|소계|누계|계|total|sum)$/i.test(compact(cellText(c ?? null)));

/** 합계 줄. 금액 칸 뒤(비고, 발행방식)에 적힌 "합계"는 거래처와 품목이 다 있으면 그저 적어 둔 말이고, 하나만 있으면 소계인지 한 건인지 모른다 */
function totalRowOf(row: Cell[], columns: InvoiceColumn[]): 'total' | 'unclear' | null {
  const col = (role: InvoiceRole) => columns.find((c) => c.role === role)?.index;
  const filled = (role: InvoiceRole) => cellText(row[col(role) ?? -1] ?? null).trim() !== '';
  const money = Math.min(...columns.filter((c) => hasAmount([c])).map((c) => c.index));
  const party = filled('name') || filled('biz_no');
  const aside = (i: number) => i > money && !columns.some((c) => c.index === i && c.role !== 'memo' && c.role !== 'spec');
  const words = row.flatMap((c, i) => (isTotalWord(c) ? [i] : []));
  if (words.some((i) => !aside(i) || !(party || filled('item')))) return 'total';
  return words.length && (!party || (col('item') !== undefined && !filled('item'))) ? 'unclear' : null;
}

/** "금액(천원)", "(단위: 1천원)"처럼 금액의 단위만 적은 말. 단위를 적은 것 같은데 이 꼴이 아니면("천원 미만 절사", "단위: 1,000원") 묻는다 */
const UNIT = /^(?:금액|화폐)?[:=]?(?:단위[:=]?)?1?(천|만|백만)?원$|^(?:단위)?[:=]?(천|만|백만)$/;
const MAYBE_UNIT = /(?<![\d십백천만억])(?:1(?:0*,?000)+|1?[십백천만억千萬]+)(?:원|₩|단위|$)|단위.*(?:[십백천만억千萬]|000)(?:원|(?![가-힣]))/;
/** 금액 단위로 아는 말도 수량 단위로 아는 말도 아닌 "단위: K", "단위: USD" */
const OTHER_UNIT = /(?:단위(?:[:=]|(?![가-힣:=]))|unit[:=])(?![:=])(?!1?(?:원화?|krw|won|[₩\\]|개|ea|박스|box|kg|g|톤|장|매|병|통|대|set|세트|m|㎡|평|명|건|식|시간|일|월|개월)$)(?:(?![십백천만억\d]).+|1k.*)$/i;
/** 표 밖이나 칸 하나에 적은 "모든 금액은 천원입니다", "천원", "x1,000" */
const UNIT_NOTE = /(?:^|[^\d가-힣,.]|[은는액위])(?:1 ?)?[십백천만억千萬]+ ?[원₩](?:임|입니다|기준|[^가-힣]|$)(?! ?(?:미만|이하|이상))|(?<!\d ?)[x×*] ?1,?000\P{L}*$|(?:^|[([|]) ?(?:k ?원?|(?:krw|[₩\\]) ?1,000|1,000 ?(?:원|krw|₩)) ?(?:$|[)\]|])|unit:? ?1,?000|thousand|million/iu;
const UNIT_CELL = /^(?:단위:?)?(?:1?[십백천만억]+원?|k|[x×*]1,?000원?)$/i;

/** 칸이나 줄에 적힌 금액 단위. '원'은 적힌 그대로, '?'는 물어야 하는 것 */
function unitSaid(raw: string, inHeader: boolean): string | null {
  const phrases = normText(raw).replace(/ /g, '').replace(/단위[:=]?[([]/g, '단위:').split(/[()[\]<>※|/]|,(?!\d{3})/).filter(Boolean);
  const labelled = inHeader || phrases.some((p) => p.includes('단위'));
  const said = phrases.flatMap((p, i) => {
    const m = UNIT.exec(inHeader ? p.replace(/원단위$/, '원') : p) ?? (inHeader && i === 0 ? /^(?!.*단위)(?:.*[^\d십백천만억])?(천|만|백만)?원$/.exec(p) : null);
    const unit = m?.[1] ?? m?.[2];
    if (m) return labelled ? (unit ?? '원') : unit ? '?' : [];
    return MAYBE_UNIT.test(p) && (inHeader || p.includes('단위')) ? '?' : [];
  });
  if (!said.length && (phrases.some((p) => OTHER_UNIT.test(p)) || UNIT_NOTE.test(normText(raw)))) return '?';
  return said.length ? (new Set(said).size > 1 ? '?' : said[0]!) : null;
}

const UNITS: Record<string, number> = { 십: 10, 백: 1e2, 천: 1e3, 만: 1e4, 억: 1e8 };

const twoWays = (s: string) => /^[^.]*\d\.\d{3}(?![\d십백천만억])[^.]*$/.test(s) || (/\d \d/.test(s) && !/^\D*\d{1,3}(?: \d{3}){2,}\D*$/.test(s));

/**
 * 금액 칸 → 원. 숫자, "2,400,000원", "(3,000)", "△3,000", "-330만원", "2400천원"은 여기서 읽고, 단위를 섞어 쓴 글은 대화와 같은 parseKrw가 읽는다.
 * 단위 없이 끝난 한 자리("3만5")는 35,000인지 30,005인지, 점 하나 뒤의 세 자리("1.500")는 천 단위인지 소수인지, 띄어 쓴 두 숫자("150000 15000")는 어느 쪽이 금액인지 알 수 없어 읽지 않는다.
 */
export function parseAmountKo(cell: Cell | undefined): number | null {
  const raw = typeof cell === 'string' ? normText(cell).replace(/^[△▲] ?/, '-') : cell;
  if (raw === null || raw === undefined || typeof raw === 'boolean' || (typeof raw === 'string' && twoWays(raw))) return null;
  const direct = parseWon(raw);
  if (direct !== null || typeof raw === 'number') return direct;
  const said = raw.replace(/^(-?)(?:[₩\\]|KRW)/i, '$1').replace(/(원|[만억천백십].*)정$/, '$1');
  if (!/\d/.test(said)) return /원$/.test(said) ? parseKrw(said) : null;
  const s = said.replace(/\s|,(?!\d)|(?<!\d),/g, '');
  const neg = s.startsWith('-');
  const text = neg ? s.slice(1) : s;
  const one = /^(\d[\d,]*(?:\.\d+)?)([천백십]?)([만억]?)원?$/.exec(text);
  let n: number | null;
  if (one && (one[2] || one[3])) {
    const sum = Number(one[1]!.replace(/,/g, '')) * (UNITS[one[2]!] ?? 1) * (UNITS[one[3]!] ?? 1);
    n = Math.abs(sum - Math.round(sum)) < 1e-6 && Number.isSafeInteger(Math.round(sum)) ? Math.round(sum) : null;
  } else {
    const grouped = text.replace(/\d{4,}(?=[십백천만억])/g, (v) => Number(v).toLocaleString('en-US'));
    n = parseKrw(grouped) ?? (/\d{2,}$/.test(grouped) ? parseKrw(`${grouped}원`) : null);
  }
  return n !== null && neg ? -n : n;
}

const nearestYear = (today: string, m: number, d: number): string | null => {
  const y = Number(today.slice(0, 4));
  const away = (iso: string) => Math.abs(Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`));
  return [y - 1, y, y + 1].flatMap((x) => isoDate(x, m, d) ?? []).sort((a, b) => away(a) - away(b))[0] ?? null;
};

/** 날짜 칸 → 'YYYY-MM-DD'. 연도가 없으면("11/24", "11월 24일") 기준일에 가장 가까운 해다(1월에 친 "12/31"은 지난해) */
export function parseInvoiceDate(v: Cell | undefined, today: string): string | null {
  if (v === null || v === undefined || typeof v === 'boolean') return null;
  if (typeof v === 'number') {
    if (Number.isInteger(v) && v >= 20000101 && v <= 20991231) return isoDate(Math.floor(v / 10000), Math.floor((v % 10000) / 100), v % 100);
    if (v > 36526 && v < 73051) return new Date(Math.round((Math.floor(v) - 25569) * 86400000)).toISOString().slice(0, 10);
    return null;
  }
  const t = normText(v);
  const hit = findDates(t, { compactYmd: true })[0];
  if (hit) return hit.iso;
  const m = t.match(/^(\d{1,2})\s*(?:[-./]|월)\s*(\d{1,2})\s*일?$/);
  if (m) return nearestYear(today, Number(m[1]), Number(m[2]));
  return null;
}

const text = (v: Cell | undefined, max = 120): string | null => {
  const t = normText(cellText(v ?? null));
  return t ? t.slice(0, max) : null;
};

const digits = (v: Cell | undefined): string => (typeof v === 'number' && Number.isInteger(v) ? String(v) : normText(cellText(v ?? null)).replace(/[\s-]/g, ''));

const looksBizNo = (v: Cell | undefined): boolean => /^\d{10}$/.test(digits(v)) && (typeof v === 'number' || /^\d{3}-?\d{2}-?\d{5}$/.test(normText(cellText(v ?? null)).replace(/\s/g, '')));

const FOOTER = /합계|합산|[총소누]계|총액|금액|total|sum|^(?:(?:합|총|계)(?=$|\P{L}|부가|vat)|공급가|세액|부가(?:가치)?세|vat)/iu;
const NOT_AMOUNT = /\d+(?:-\d+){2,}|\d{11,}|(?<!\d)20\d\d[-./년] ?\d{1,2}(?:[-./월] ?\d{1,2})?|\d+ ?(?:%|[건개명곳장차월일년쪽호층번회]|\/ ?\d+)/g;
const SAID_AMOUNT = /\d[\d,]*(?:\.\d+)?(?: ?[십백천만억]+)*(?: ?원)?|[일이삼사오육칠팔구][일이삼사오육칠팔구십백천만억]*원/g;

function taxTypeOf(v: Cell | undefined): InvoiceDraftRow['taxType'] {
  const t = compact(cellText(v ?? null));
  if (/영세/.test(t) || t === '02' || t === '2') return 'zero';
  if (/면세/.test(t)) return 'exempt';
  return 'taxable';
}

/** 부가세를 뺀 금액이라는 말은 out, 든 금액이라는 말은 in, 둘 다이거나 알 수 없으면 '?', 말이 없으면 null */
function vatKind(raw: Cell | undefined): 'in' | 'out' | '?' | null {
  const s = compact(cellText(raw ?? null));
  if (/^(?:-*|과세|10%)$/.test(s)) return null;
  const without = /별도|제외|[미불비]포함|포함(?:안|하지)/;
  if (/(?:별도|제외|[미불비]포함|포함안함)(?:임|입니다|청구)?$/.test(s) && !/(?<![미불비])포함(?!안)/.test(s)) return 'out';
  return /포함(?:임|입니다)?$/.test(s) && !without.test(s) ? 'in' : '?';
}

/** 품목이나 비고에 적은 "부가세 포함", "면세". "부가세 신고 포함"은 품목이다 */
const VAT_NOTE = /(?:부[가과](?:가치)?세액?|v\.? ?a\.? ?t\.?|세[금액]|(?<![가-힣])세)[은는이가를]?[\s\d%:()]*(?:[미불비]?포함|별도|제외)|^(?:면세|영세율?)$/i;
const vatRemark = (c: Cell | undefined) => /^(?=.*(?:포함|별도|제외|따로|[빼뺀뺌]|합[산치친쳐한]|exc|inc|\+)).*(?:부[가과](?:가치)?세|v\.?a\.?t(?!(?!exc|inc)[eio]))(?![\d년월기분예정확]*(?:신고|납부|환급|대행))|(?:^|[([※*])부가?(?:포함?|별도?)(?:$|[)\]])/i.test(normText(cellText(c)).replace(/\s/g, ''));

interface Found {
  sheet: SheetTable;
  headerRow: number;
  columns: InvoiceColumn[];
  lineCols: Array<{ n: number; field: LineField; index: number }>;
  /** 읽은 머리글 줄과, 머리글이 두 줄이면 그 윗줄 */
  head: Cell[];
  upper: Cell[];
  inferred: boolean;
  itemUnclear?: boolean;
  amountUnclear?: boolean;
  above?: SheetTable;
}

const hasParty = (c: InvoiceColumn[]) => c.some((x) => x.role === 'name' || x.role === 'biz_no');
const hasAmount = (c: InvoiceColumn[]) => c.some((x) => x.role === 'supply' || x.role === 'total' || x.role === 'amount' || x.role === 'unit_price');

const MONEY_ROLES: readonly InvoiceRole[] = ['supply', 'total', 'amount'];
/** 덧붙은 말이 없는 거래처와 품목 머리글: "거래처ID"와 "거래처명"이 같이 있으면 "거래처명"이다 */
const PLAIN_HEADER: Partial<Record<InvoiceRole, RegExp>> = {
  name: /^(?:(?:상호|거래처|업체|회사|법인|사업자|고객사?|매출처|납품처|공급받는자|받는곳|받는분|company|customer|client)명?\/?)+$/,
  item: /^(?:(?:품목|품명|상품|제품)명?|품명및?규격|품[목명]\/규격|item)$/,
};

/** "입금액", "전월금액"이 아니라 판 금액이라고 적은 칸 */
const SALE_AMOUNT = /^(?:(?:거래|매출|판매|품목)?금액|매출|amount)/i;
const SALE_MONEY = /^(?:(?:거래명세서|(?:세금)?계산서|거래|매출|판매|품목|납품|공사|용역|서비스|견적|당월|최종|공급|순|합계|총|청구|발행|발급|결제|세전|금액)*금액계?|(?:공급가액?|매출액?|과세표준)합?계?|(?:총|금액)?합계액?계?|총[액계합]|계|청구액|결제액|공급대가|세전|(?:합계)?공급가액?\+(?:부가세|세액|vat)|소계|가액|(?:total|supply)?amount|total|supply)?$/;
const FEE_HEAD = /^(?:월|매월|당월)?(?:(?:이용|사용|임대|대여|렌탈|수강|강의|자문|기장|광고)료|(?:관리|회|용역|공사|설치|수리|제작|광고|교육|청소|유지보수)비|(?:물품|공사|판매|납품)?대금|(?:판매|납품|거래|발행)액|요금|(?:판매)?가격)$|^월세$/;
/** 읽어도 되는 머리글. 단위와 부가세 말은 빼고 본다. 이 밖의 머리글("계약금액", "반품수량", "매입거래처")로 읽은 줄은 묻는다 */
const KNOWN_HEAD: Partial<Record<InvoiceRole, RegExp>> = {
  supply: SALE_MONEY,
  total: SALE_MONEY,
  amount: SALE_MONEY,
  unit_price: /^(?:판매|공급|납품|거래|매출|출고|적용)?단가계?$/,
  qty: /^(?:(?:판매|공급|납품|거래|매출|출고)?수량|qty)(?:개|ea|박스|box|장|매|병|통|kg)?$/,
  vat: /^(?:부가(?:가치)?세액?|세액|vat|tax)?(?:합?계|10%)?$/,
  name: /^(?!.*매입(?!자))/,
};
const HEAD_ASIDE = /(?:부가(?:가치)?세|세금|세액|vat|세)(?:[미불비]?포함가?|별도|제외)|(?<=.)세전$|1?[천백십]?만?원?단위.*$|1?[천백십]?만?원(?=$|\/|vat|부가|세)|(?:천|백?만)$|\/|krw|₩|※|[①-⑳]|(?:20\d\d년)?\d{1,2}월분?|확정|(?<=[가-힣])[a-jl-z]$/g;
const bareHead = (header: string) => compact(header).toLowerCase().replace(HEAD_ASIDE, '');
const knownHead = (c: InvoiceColumn) => KNOWN_HEAD[c.role]?.test(bareHead(c.header)) ?? true;
/** 판 금액이 아니라고 아는 숫자 칸: 받은 돈, 남은 돈, 번호 */
const NOT_SALE_HEAD = /입금|수금|미수|잔액|잔금|선금|선수금|계약금|받[은을]|지급|전월|이월|누[계적]|번호|순번|연번|코드|전화|연락처|휴대폰|핸드폰|팩스|계좌|우편|담당|현금|수표|어음|외상|^영수.*청구|납부일|결제일|호실|호수|^[동호]$|^층수?$|^(?:no|#)$/i;
/** RULES에는 없지만 산 사람인 것이 분명한 머리글 */
const BUYER_HEAD = /^(?:이름|성함|거래선|발주처|주문처|매장|점포|업소|학원|식당|가게)명?$/;
/** 금액이 따로 적혀 있으면 금액과 헷갈리지 않는 수의 머리글. 단가만 있으면 곱할 수인지 모르므로 묻는다 */
const COUNT_HEAD = /^(?:[개갯매건명]수|인원|시간|[횟일]수|개월수?|회차|차수|박스|box|ea|kg|중량|무게|면적|평수|용량|세율)(?:kg|톤|㎡|평|명)?$/i;
const feeHead = (row: Cell[], header: string) => FEE_HEAD.test(bareHead(header)) && !row.some((c) => COUNT_HEAD.test(bareHead(cellText(c))));
const ADJUST_HEAD = /할인|할증|에누리|네고|d\/?c|절사|단수|조정|차감|공제|추가|가산|비용|[비료금액율률]$/i;
/** 월과 일을 따로 적은 칸 */
const DAY_HEAD = /^(?:년도?|연도|월|일)$/;
const UNREAD_DAY_HEAD = /(?:일|일시|날|day)$/i;
/** 구분 칸에 적는 판 줄의 말. 이 밖의 말("입금", "반품")은 묻는다 */
const SALE_KIND = /^(?:|-+|0?[12]|(?:과세|영세|면세|매출|일반|정상|판매|납품|청구|영수|외상|신규|전자|수기|세금계산서|계산서|율|용|분|매입자발행)+)$/;
const DONE = /(?:완료|확정)$/;
const STATE_HEAD = /^(?:진행|처리|거래|주문|납품)?(?:상태|현황)$|^status$/i;
const HELD = /^(?:보류|견적)$/;
const CURRENCY_HEAD = /^(?:통화|화폐)(?:단위|코드)?$|^(?:currency|ccy)$/i;
const WON = /^(?:|-+|원화?|krw|won|[₩\\])$/i;
/** 어느 칸에든 이 말만 적힌 줄은 판 것이 아니다 */
const NOT_SALE = /^(?:매입|입금|수금|출금|지급|상계|할인|에누리|(?:\d[\d/월일-]*)?(?:(?:주문|거래|판매|매출|계약|발주)?(?:반품|환불|취소)(?:건|분|됨|함|처리)?(?:완료)?|(?:(?:전자)?(?:세금)?계산서)?(?:(?:이미|기)발[행급](?:됨|함|분)?|발[행급](?:됨|함|(?:처리)?완료)))(?:\d[\d/월일-]*)?)$/;
const ISSUED_HEAD = /^(?:(?:전자)?(?:세금)?계산서(?:발[행급])?|발[행급])(?:여부|상태|유무|확인|완료)?$|승인번호$/;
const ISSUED = /^(?:y|yes|o|ㅇ|○|◯|●|v|√|✓|✔|완료?|예|네|유|발[행급]|1|\d{1,2}[/월-].*|\d[\d-]{7,}.*)$/i;
/** 품목 칸에 적은 소계: "소계(2건)", "12월 합계" */
const SUBTOTAL = /(?:(?:[소합총누]|(?<!\p{L}))계(?: ?금?액)?|(?<!\p{L})(?:sub[ -]?)?total)\P{L}*건?\P{L}*$/iu;
const NOT_ITEM = /^(?:부가(?:가치)?세액?|세액|세금|vat|d\/?c(?:액|금액)?|(?:[십백천만]*원?(?:단위|미만|이하)?)?(?:단수|절사|끝전)(?:조정|정리|처리|차이?)?(?:액|금액)?|(?:전월|이전|기존|총)?(?:미수|이월|입금|수금)(?:금|액|금액|잔액)?|(?:전월|이전|기존)?잔액)\d*%?$|(?:할인|에누리|네고|nego)(?:액|금액?)?\d*%?$/i;
const NOT_SALE_TITLE = /매입(?!자(?!료))|(?<!미)(?:입금|수금)(?!완료|확인)|출금|지급|미수|상계|반품|환불|취소|(?:기|이미)발[행급]|발[행급](?:처리)?(?:완료|[됨함된한])/;
const SALE_TITLE = /매출|판매|납품|거래(?!처)|(?<!이)미발[행급]|발[행급](?:대상|예정|할|요청)/;
/** 날짜 칸이 여럿이면 계산서 날짜라고 적은 칸을 읽는다 */
const ISSUE_DATE = /작성|발행|발급/;

/** "부가세(별도)" 칸은 부가세인지 부가세 별도 금액인지 모른다. 다른 금액 칸이 있으면 묻는다 */
const VAT_APART = /^(?:부가(?:가치)?세|세액|vat)+별도$/i;

/** 같은 뜻의 칸이 여럿이면 덧붙은 말이 없는 칸을 읽는다. 금액이 그래도 둘이면 clash다. 날짜처럼 다른 칸은 앞의 것을 읽는다. */
function readHeader(row: Cell[]): Pick<Found, 'columns' | 'lineCols'> & { clash: boolean; exact: number } {
  const hits: Array<InvoiceColumn & { exact: boolean }> = [];
  const lineCols: Found['lineCols'] = [];
  row.forEach((c, i) => {
    if (typeof c !== 'string') return;
    const lm = LINE_COL.exec(compact(c));
    if (lm) {
      lineCols.push({ n: Number(lm[2]), field: LINE_FIELD[lm[1]!]!, index: i });
      return;
    }
    const rule = headerRule(c);
    if (!rule || rule.role === 'own') return;
    const word = compact(c).toLowerCase().replace(/원$/, '');
    hits.push({ role: rule.role, index: i, header: c.slice(0, 80), exact: PLAIN_HEADER[rule.role]?.test(word) ?? rule.any.includes(word) });
  });
  const issueDate = hits.some((h) => h.role === 'date' && ISSUE_DATE.test(h.header));
  const best = (role: InvoiceRole) => hits.filter((h) => role !== 'date' || !issueDate || ISSUE_DATE.test(h.header)).filter((h) => h.role === role && (!(MONEY_ROLES.includes(role) || role === 'unit_price' || PLAIN_HEADER[role]) || h.exact === hits.some((x) => x.role === role && x.exact)));
  const totalOnlyChecks = hits.some((h) => h.role === 'supply') || best('amount').length === 1;
  const twice = [...MONEY_ROLES, 'unit_price' as const].filter((role) => best(role).length > 1 && !(role === 'total' && totalOnlyChecks));
  const columns = hits.filter((h) => best(h.role)[0] === h && !twice.some((x) => x === h.role)).map(({ role, index, header }) => ({ role, index, header }));
  const vatApart = columns.some((c) => c.role === 'supply' && VAT_APART.test(compact(c.header))) && hits.some((h) => h.role === 'amount' || h.role === 'total' || h.role === 'unit_price');
  const clash = vatApart || (twice.length > 0 && !columns.some((c) => c.role === 'supply' || (c.role === 'total' && !twice.includes('amount')) || (c.role === 'amount' && SALE_AMOUNT.test(compact(c.header)) && twice.every((x) => x === 'unit_price'))));
  return { columns: clash ? columns.filter((c) => !hasAmount([c])) : columns, lineCols, clash, exact: hits.filter((h) => h.exact).length };
}

/** 머리글이 두 줄인 표("금액" 아래 "공급가액, 세액"): 아랫줄에 글이 있는 칸은 아랫줄로 읽고, 윗줄의 "(VAT포함)"은 아랫줄 "금액"에 붙인다 */
function twoLines(row: Cell[], under: Cell[]): { row: Cell[]; upper: Cell[] } {
  if (readHeader(row).columns.length < 2 || !hasAmount(readHeader(under).columns) || !under.every((c) => !cellText(c) || headerRule(cellText(c)))) return { row: [], upper: [] };
  const width = Array.from({ length: Math.max(row.length, under.length) }, (_, i) => i);
  const role = (i: number) => headerRule(cellText(under[i]))?.role;
  const groupOf = (i: number) => {
    const top = row.slice(0, i + 1).findLastIndex((c) => cellText(c));
    return top === i || cellText(under[top]) ? top : -1;
  };
  const upper = width.map((i) => row[groupOf(i)] ?? null);
  const alone = (i: number) => !width.some((k) => groupOf(k) === groupOf(i) && ['supply', 'total'].includes(role(k) ?? ''));
  const joined = (i: number) => (role(i) === 'amount' && alone(i) && (/포함|별도|제외|세전/.test(cellText(upper[i])) || vatRemark(upper[i])) ? `${cellText(upper[i])} ${cellText(under[i])}` : under[i]!);
  return { row: width.map((i) => (cellText(under[i]) ? joined(i) : (row[i] ?? null))), upper };
}

/** 금액 머리글 아래에 "전월, 당월"이 한 줄 더 있다. 어느 칸이 이번 금액인지 모르므로 묻는다 */
const secondHead = (columns: InvoiceColumn[], under: Cell[]) => {
  const said = (c: InvoiceColumn) => cellText(under[c.index] ?? null).trim();
  return !columns.some((c) => said(c) && (hasParty([c]) || c.role === 'item') && !PLAIN_HEADER[c.role]?.test(compact(said(c)))) && columns.some((c) => hasAmount([c]) && ((/\p{L}/u.test(said(c)) && !hasFigure(said(c)) && unitSaid(said(c), true) === null) || /^20\d\d$/.test(said(c))));
};

function detectHeader(out: SheetOutput): { best: Found | null; others: number } {
  let best: Found | null = null;
  let matched = 0;
  for (const sheet of out.sheets) {
    if (sheet.hidden) continue;
    let mine: Found | null = null;
    const tables: Array<{ r: number; columns: InvoiceColumn[] }> = [];
    const heads = sheet.rows.slice(0, 40).flatMap((row, i) => [{ r: i, row, upper: [] }, { r: i + 1, ...twoLines(row, sheet.rows[i + 1] ?? []) }]);
    for (const { r, row, upper } of heads) {
      const read = readHeader(row);
      const h = !upper.length && secondHead(read.columns, sheet.rows[r + 1] ?? []) ? { ...read, clash: true, columns: read.columns.filter((c) => !hasAmount([c])) } : read;
      if (h.exact < 2 && row.some((c) => looksBizNo(c) || hasFigure(c))) continue;
      if (!hasParty(h.columns) || !(h.clash || hasAmount(h.columns) || h.lineCols.some((l) => l.field === 'supply'))) continue;
      if (!row.some(hasFigure)) tables.push({ r, columns: h.columns });
      if (!mine || h.columns.length + h.lineCols.length > mine.columns.length + mine.lineCols.length) mine = { sheet, headerRow: r, ...h, head: row, upper, inferred: false };
    }
    if (!mine) continue;
    const end = sheet.rows.slice(0, mine.headerRow - Number(mine.upper.length > 0)).findLastIndex((row) => row.filter((c) => cellText(c).trim()).length > 1) + 1;
    const first = tables.find(({ r, columns }) => sheet.rows.slice(r + 1, end).some((row) => columns.some((c) => hasParty([c]) && (/\p{L}/u.test(cellText(row[c.index] ?? null)) || looksBizNo(row[c.index]))) && columns.some((c) => hasAmount([c]) && hasFigure(row[c.index]))));
    if (first) mine = { ...mine, above: { ...sheet, rows: sheet.rows.slice(0, end) } };
    matched++;
    if (!best || sheet.active || (!best.sheet.active && mine.columns.length + mine.lineCols.length > best.columns.length + best.lineCols.length)) best = mine;
  }
  return { best, others: Math.max(0, matched - 1) };
}

const hasFigure = (c: Cell | undefined): boolean => /^\P{L}*\d/u.test(normText(cellText(c)).trim()) && parseAmountKo(c) !== null;
const near = (a: number, b: number, tol = 1) => Math.abs(a - b) <= tol;

/** 머리글 줄이 없는 표: 칸의 내용으로 열을 짐작한다(사업자번호 꼴, 날짜 꼴, 숫자, 글자). */
function inferColumns(given: SheetOutput, today: string): Found | null {
  const out = { ...given, sheets: given.sheets.map((s) => (s.widths && !s.spaced ? { ...s, rows: s.rows.map(blankThousands) } : s)) };
  for (const sheet of out.sheets) {
    if (sheet.hidden) continue;
    const rows = sheet.rows.filter((r) => r.some((c) => cellText(c).trim() !== '') && !r.some(isTotalWord)).slice(0, 50);
    if (!rows.length) continue;
    const width = Math.max(...rows.map((r) => r.length));
    const share = (i: number, test: (c: Cell | undefined) => boolean) => rows.filter((r) => test(r[i])).length / Math.max(1, rows.filter((r) => r[i] !== UNREAD).length);
    const isDate = (c: Cell | undefined) => /\D/.test(cellText(c ?? null)) && parseInvoiceDate(c, today) !== null;
    const kind: Array<'biz' | 'date' | 'num' | 'email' | 'text' | null> = [];
    for (let i = 0; i < width; i++) {
      if (share(i, looksBizNo) >= 0.6) kind.push('biz');
      else if (share(i, (c) => (typeof c === 'string' || (typeof c === 'number' && c >= 20000101 && c <= 20991231)) && parseInvoiceDate(c, today) !== null) >= 0.6) kind.push('date');
      else if (share(i, hasFigure) >= 0.6) kind.push('num');
      else if (share(i, (c) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cellText(c ?? null).trim())) >= 0.6) kind.push('email');
      else if (share(i, (c) => typeof c === 'string' && /\p{L}|^\d+$/u.test(c) && !ACCOUNT_NO.test(c) && !isDate(c)) >= 0.6 && rows.some((r) => /\p{L}/u.test(cellText(r[i])))) kind.push('text');
      else kind.push(null);
    }
    const idx = (k: (typeof kind)[number]) => kind.flatMap((x, i) => (x === k ? [i] : []));
    const nums = idx('num');
    const texts = idx('text');
    const sparseDate = kind.findIndex((k, i) => k === null && i < nums[0]! && rows.some((r) => isDate(r[i])) && rows.every((r) => !cellText(r[i]).trim() || r[i] === UNREAD || isDate(r[i])));
    if (!nums.length || (!idx('biz').length && !texts.length)) continue;
    const columns: InvoiceColumn[] = [];
    const put = (role: InvoiceRole, index: number | undefined) => {
      if (index !== undefined && index >= 0) columns.push({ role, index, header: '' });
    };
    const first = sheet.rows.findIndex((row) => row.filter((c) => cellText(c).trim()).length > 1 && (row.includes(UNREAD) || nums.some((i) => /\d/.test(cellText(row[i] ?? null)))));
    const numbered = (i: number) => rows.flatMap((r) => (looksBizNo(r[idx('biz')[0] ?? -1]) && nameKey(cellText(r[i])) ? [[digits(r[idx('biz')[0]!]), nameKey(cellText(r[i]))] as const] : []));
    const twoFor = (pairs: ReadonlyArray<readonly [string, string]>) => new Set(pairs.map(([a]) => a)).size < new Set(pairs.map(([a, b]) => `${a}|${b}`)).size;
    const twoNamesForNumber = (i: number) => twoFor(numbered(i));
    const twoNumbersForName = (i: number) => twoFor(numbered(i).map(([no, said]) => [said, no] as const));
    const mayBeName = texts.filter((i) => !twoNamesForNumber(i));
    const name = mayBeName.includes(texts[0]!) || mayBeName.length !== 1 ? texts[0] : mayBeName[0];
    const others = texts.filter((i) => i !== name);
    const named = others.find((i) => PLAIN_HEADER.item!.test(compact(cellText(sheet.rows[first - 1]?.[i] ?? null))));
    const item = named ?? others[0];
    put('biz_no', idx('biz')[0]);
    put('name', name);
    put('item', item);
    put('memo', others.find((i) => i !== item));
    put('date', idx('date')[0] ?? sparseDate);
    put('email', idx('email')[0]);
    const val = (r: Cell[], i: number) => parseAmountKo(r[i]);
    const holds = (test: (r: Cell[]) => boolean | null) => {
      const seen = rows.map(test).filter((x) => x !== null);
      return seen.length > 0 && seen.filter(Boolean).length / seen.length >= 0.8;
    };
    const rel = (i: number, j: number, k: number, f: (a: number, b: number) => number, tol = 1) =>
      holds((r) => {
        const [a, b, c] = [val(r, i), val(r, j), val(r, k)];
        return a === null || b === null || c === null ? null : near(f(a, b), c, tol);
      });
    const large = (c: Cell | undefined) => hasFigure(c) && Math.abs(parseAmountKo(c)!) >= 1000;
    const mostlyLarge = nums.filter((i) => holds((r) => (val(r, i) === null ? null : large(r[i]))));
    const big = nums.length > 1 ? mostlyLarge : nums;
    const bareShort = (i: number) => rows.every((r) => !hasFigure(r[i]) || SHORT_NUMBER.test(cellText(r[i]).trim()));
    const leavesNoBigOut = (...used: number[]) => used.every((i) => big.includes(i)) || big.every((i) => used.includes(i) || bareShort(i));
    let done = false;
    for (const i of nums) for (const j of nums) for (const k of nums) {
      if (done || i >= j || k === i || k === j || !leavesNoBigOut(i, j, k)) continue;
      if (rel(i, j, k, (a, b) => a + b)) {
        const iBig = holds((r) => (val(r, i) === null || val(r, j) === null ? null : Math.abs(val(r, i)!) >= Math.abs(val(r, j)!)));
        put('supply', iBig ? i : j);
        put('vat', iBig ? j : i);
        put('total', k);
        done = true;
      }
    }
    if (!done) {
      for (const i of nums) for (const j of nums) {
        if (done || i === j || !leavesNoBigOut(i, j)) continue;
        const pair = (f: (a: number) => number) => holds((r) => (val(r, i) === null || val(r, j) === null || val(r, i) === 0 ? null : near(f(val(r, i)!), val(r, j)!, 1)));
        if (pair((a) => Math.floor(a / 10)) || pair((a) => Math.round(a / 10))) {
          put('supply', i);
          put('vat', j);
          done = true;
        } else if (pair((a) => a + Math.floor(a / 10)) || pair((a) => a + Math.round(a / 10))) {
          put('supply', i);
          put('total', j);
          done = true;
        }
      }
    }
    if (!done) {
      for (const i of nums) for (const j of nums) for (const k of nums) {
        if (done || i >= j || k === i || k === j) continue;
        if (rel(i, j, k, (a, b) => a * b, 0)) {
          const iQty = holds((r) => (val(r, i) === null || val(r, j) === null ? null : Math.abs(val(r, i)!) <= Math.abs(val(r, j)!)));
          put('qty', iQty ? i : j);
          put('unit_price', iQty ? j : i);
          put('supply', k);
          done = true;
        }
      }
    }
    const small = nums.filter((i) => holds((r) => (val(r, i) === null ? null : !large(r[i]))));
    const [only] = big;
    const marked = (c: Cell | undefined) => hasFigure(c) && /[원₩\\,]/.test(cellText(c));
    const rivals = (r: Cell[], i: number) => {
      const [mine, other] = [val(r, only!), val(r, i)];
      if (!hasFigure(r[i]) || !hasFigure(r[only!]) || near(Math.abs(mine!) / 10, Math.abs(other!))) return false;
      return kind[i] === null ? Math.abs(other!) > Math.abs(mine!) || large(r[i]) || marked(r[i]) : kind[i] === 'num' && bareShort(only!) && marked(r[i]);
    };
    const otherMayBeMoney = only !== undefined && kind.some((_, i) => i !== only && rows.some((r) => rivals(r, i)));
    if (!done && !otherMayBeMoney && big.length === 1 && (nums.length === 1 || small.length === nums.length - 1)) put('amount', big[0]);
    const money = Math.min(...columns.filter((c) => MONEY_ROLES.includes(c.role)).map((c) => c.index));
    const words = (i: number) => new Set(rows.map((r) => cellText(r[i]).trim()).filter(Boolean));
    const foreign = (i: number) => ![...words(i)].some((w) => /[가-힣]/.test(w));
    const besideBiz = texts.filter((i) => Math.abs(i - (idx('biz')[0] ?? -9)) === 1);
    const nameUnclear = (besideBiz.length > 0 && !besideBiz.includes(name!)) || (name !== undefined && (twoNamesForNumber(name) || twoNumbersForName(name)));
    const itemUnclear = nameUnclear || (named === undefined && item !== undefined && others.slice(1).some((i) => i < money || item > money || (rows.length > 2 && foreign(item) && !foreign(i))));
    return { sheet, headerRow: first - 1, columns: columns.filter((c) => !(itemUnclear && c.role === 'item') && !(nameUnclear && c.role === 'name')), lineCols: [], head: sheet.rows[first - 1] ?? [], upper: [], inferred: true, itemUnclear, amountUnclear: nums.length === 1 && !mostlyLarge.length };
  }
  return null;
}

/** 계좌번호와 전화번호 */
const ACCOUNT_NO = /\d{2,}-\d{2,}-\d{2,}/;
/** 표에 있기는 한데 무엇인지 모르는 금액, 날짜, 품목 칸 */
const UNREAD = '?';
/** "500,000원(할인)"처럼 금액인데 읽지 못한 칸 */
const UNREAD_MONEY = /(?<![\d-])(?:\d[\d,.]* ?[십백천만억원]|\d{1,3},\d{3}|\d{5,}(?![-\d]))|^#|^[^\p{L}\d]*\d[\d,. ]*[^\p{L}\d]*$/u;
/** 모르는 머리글 아래의 숫자 하나: "10%", "0.1", "3,000원(착불)" */
const UNREAD_FIGURE = /^[^\p{L}\d]*\d[\d,.]*[^\p{L}\d]*$|\d[\d,.]* ?(?:[십백천만억]*원|%)|(?<!\d)\d{1,3},\d{3}(?!\d)/u;
/** 금액일 수도, 품목 번호나 수량일 수도 있는 맨숫자 */
const SHORT_NUMBER = /^\d{1,4}$/;

const countOf = (c: Cell | undefined) => parseAmountKo(normText(cellText(c ?? null)).replace(/(?<=\d) ?\p{L}{1,3}$/u, ''));

const NUMBER_ROLES: readonly InvoiceRole[] = ['supply', 'vat', 'total', 'amount', 'unit_price', 'qty'];

/** 쉼표가 칸을 나눈 것인지 천 단위인지 모르는 자리: 앞 칸이 숫자 한두세 자리("1", "₩ 1")이고 이 칸이 숫자 세 자리로 시작한다("500", "000원", "000.00") */
const GROUP_HEAD = /^\(?[-+]?(?:[₩\\]|KRW)? ?-?\d{1,3}$/i;
const GROUP_TAIL = /^\d{3}(?![\d,]|-\d)/;
/** "365약국", "500ml"처럼 금액 칸 뒤가 아닌 곳의 말은 갈라진 금액이 아니다 */
const NAMED_TAIL = /^\d{3}(?! |[(/)]|\.\d|$|[천백십만억원])/;
const splitsAt = (row: Cell[]) => row.flatMap((_, i) => (GROUP_HEAD.test(normText(cellText(row[i - 1] ?? null))) && GROUP_TAIL.test(normText(cellText(row[i] ?? null))) ? [i] : []));

/**
 * 쉼표 표에서는 "1,500,000"이 세 칸으로 갈라진다. 쉼표마다 칸을 나눈 것과 천 단위를 끊은 것 둘 다 해 보고, 금액이 읽히는 길이 하나뿐인 줄만 읽는다.
 * 숫자 열이 여럿이면 수량×단가나 부가세가 맞는 길만 믿는다. 그런 길이 하나가 아니면 그 칸부터 비우고 clear를 false로 돌려 묻는다.
 */
function readThousands(row: Cell[], columns: Array<{ role: string; index: number }>, width: number, spaced = false): { cells: Cell[]; clear: boolean } {
  const said = (c: Cell | undefined) => cellText(c ?? null).trim();
  const size = (cells: Cell[]) => cells.findLastIndex((c) => said(c)) + 1;
  const named = (i: number) => size(row) <= width && NAMED_TAIL.test(said(row[i])) && !columns.some((c) => c.index === i - 1 && c.role !== 'qty' && NUMBER_ROLES.some((r) => r === c.role));
  const splits = spaced ? [] : splitsAt(row).filter((i) => !named(i));
  if (!splits.length && size(row) <= width) return { cells: row, clear: true };
  const numbers = columns.filter((c) => NUMBER_ROLES.some((r) => r === c.role));
  /** 이은 숫자인데 뒤에 다른 말이 붙어 읽지 못하면 Infinity: 금액일 수 있으니 없는 셈 치지 않는다 */
  const worth = (c: Cell | undefined, role: string) => parseAmountKo(c) ?? ((role === 'qty' ? /^\d[\d,.]* ?\p{L}+$/u : UNREAD_MONEY).test(said(c)) ? Infinity : null);
  const won = (cells: Cell[], ...roles: InvoiceRole[]) => roles.map((r) => worth(cells[columns.find((c) => c.role === r)?.index ?? -1], r)).find((v) => v !== null) ?? NaN;
  const readable = (cells: Cell[]) => !Number.isNaN(columns.some((c) => c.role === 'qty') && Number.isNaN(won(cells, 'qty')) ? won(cells, ...MONEY_ROLES) : won(cells, ...MONEY_ROLES, 'unit_price'));
  /** 견줄 수 있는 셈(수량×단가, 부가세 10%, 합계)이 모두 맞는가. 견줄 것이 없으면 null */
  const agrees = (cells: Cell[]) => {
    const [qty, unit, vat, total] = (['qty', 'unit_price', 'vat', 'total'] as const).map((r) => won(cells, r)) as [number, number, number, number];
    const money = won(cells, 'supply', 'amount');
    const supply = [money, qty * unit, columns.some((c) => c.role === 'qty') ? NaN : unit, total - vat].find((v) => !Number.isNaN(v)) ?? NaN;
    const checks = ([[qty * unit, money], [supply / 10, vat], [supply * 1.1, total]] as const).filter((x) => !x.some(Number.isNaN));
    return checks.length ? checks.every(([a, b]) => near(a, b)) : null;
  };
  const sums = (cells: Cell[]) => numbers.map((c) => worth(cells[c.index], c.role)).join();
  const ways = splits.length > 8 ? [] : row.reduce<Cell[][]>((all, c, i) => all.flatMap((w) => [...(splits.includes(i) && said(c).startsWith('0') ? [] : [[...w, c]]), ...(splits.includes(i) ? [[...w.slice(0, -1), `${said(w.at(-1))},${said(c)}`]] : [])]), [[]]);
  const fit = ways.filter((w) => (w.length === width && size(w) > 0) || (readable(w) && (size(w) <= width || (splits.length > 0 && w.length === row.length))));
  /** 셈이 맞는 길이 하나이고 견줄 수 없는 다른 길이 없다. 숫자 열이 하나뿐이거나 수량과 단가만 있는 표는 견줄 것이 없으니 칸 수로 정한다 */
  const open = fit.some((w) => agrees(w) === null && (w.length === width || (row.length === width && said(w.at(-1)) !== said(row.at(-1)))));
  const proven = open ? [] : fit.filter((w) => agrees(w));
  const counted = numbers.length === 1 ? splits.length > 0 && splits.length < 3 : row.length === width && !numbers.some((c) => MONEY_ROLES.some((r) => r === c.role));
  const lone = counted && fit.length === 1 && fit[0]!.length === width ? fit : [];
  const sure = [...proven, ...lone].filter((w) => size(w) <= width && numbers.every((c) => !said(w[c.index]) || /\d/.test(said(w[c.index]))));
  const best = sure.find((w) => w.length === width) ?? sure[0];
  if (best && sure.length === proven.length + lone.length && new Set(sure.map(sums)).size === 1) return { cells: best, clear: true };
  const from = splits.length ? splits[0]! - 1 : Math.min(...numbers.map((c) => c.index));
  return { cells: row.slice(0, width).map((c, i) => (i < from ? c : UNREAD)), clear: false };
}

/** 머리글이 없는 쉼표 표에서 갈라진 것 같은 금액은 비워 묻는다 */
const blankThousands = (row: Cell[]): Cell[] => {
  const splits = splitsAt(row).filter((i) => !NAMED_TAIL.test(cellText(row[i] ?? null).trim()));
  return row.map((c, i) => (splits.includes(i) || splits.includes(i + 1) ? UNREAD : c));
};

const floorVat = (supply: number) => (supply < 0 ? -Math.floor(-supply / 10) : Math.floor(supply / 10));

/**
 * 여러 건 발급 표 읽기(ADR-059). 엑셀, CSV, HTML 표, 붙여 넣은 표를 SheetOutput으로 받아 발급 행으로 바꾼다.
 * mapping이 있으면 그것을 쓰고, 없으면 머리글 사전으로 열을 찾고, 머리글이 없으면 칸 내용으로 짐작한다.
 * 문제가 있는 줄도 버리지 않고 issues를 붙여 돌려준다(목록의 "확인할 건"). 거래처 목록 대조와 휴폐업 조회는 엔진이 한다.
 */
const LINE_AMOUNT = /^(?:(?:거래|매출|판매|품목)?금액원?|매출|amount)$/i;

export function parseInvoiceBatch(out: SheetOutput, opts: InvoiceBatchOptions, vatRead?: 'in' | 'out' | '?'): InvoiceBatchParse {
  const KEEP: readonly string[] = ['sheet_truncated', 'encoding_euc_kr', 'hidden_rows_skipped', 'formula_cached_values'];
  const warnings = new Set<InvoiceBatchWarning>(sheetWarnings(out).filter((w) => KEEP.includes(w)) as InvoiceBatchWarning[]);
  const visible = out.sheets.find((s) => s.active) ?? out.sheets.find((s) => !s.hidden);
  let found: Found | null = null;
  let sheetUnclear = false;
  const m = opts.mapping;
  if (m) {
    const sheet = out.sheets.find((s) => s.name === m.sheet && !s.hidden);
    if (sheet) {
      const auto = detectHeader({ ...out, sheets: [sheet] }).best ?? inferColumns({ ...out, sheets: [sheet] }, opts.today);
      const headerRow = auto && !auto.inferred ? Math.max(auto.headerRow, m.headerRow) : m.headerRow;
      const known = auto?.headerRow === headerRow && !auto.inferred ? auto : null;
      const head = known?.head ?? sheet.rows[headerRow] ?? [];
      const pickedBizNo = auto?.columns.some((c) => c.role === 'biz_no' && c.index === m.columns.name);
      const columns = INVOICE_ROLES.filter((r) => Number.isInteger(m.columns[r])).map((r) => ({ role: r === 'name' && pickedBizNo ? 'biz_no' : r, index: m.columns[r]!, header: cellText(head[m.columns[r]!] ?? null).slice(0, 80) }));
      const rest = (auto?.columns ?? []).filter((c) => !['supply', 'total', 'amount', 'unit_price', 'qty'].includes(c.role) && !columns.some((x) => x.role === c.role || x.index === c.index));
      found = { sheet, headerRow, columns: [...columns, ...rest], lineCols: readHeader(head).lineCols, head, upper: known?.upper ?? [], inferred: auto?.inferred ?? false, itemUnclear: auto?.itemUnclear };
    }
  } else {
    const d = detectHeader(out);
    found = d.best;
    if (d.others) warnings.add('other_sheets_ignored');
    let tables = d.others + 1;
    if (!found) {
      const inferred = out.sheets.flatMap((s) => inferColumns({ ...out, sheets: [s] }, opts.today) ?? []);
      found = inferred.find((f) => f.sheet.active) ?? inferred[0] ?? null;
      tables = inferred.length;
      if (found) warnings.add('header_inferred');
    }
    sheetUnclear = tables > 1 && !found?.sheet.active;
  }
  const sampleOf = (s: SheetTable | undefined, from: number) => s?.rows.slice(from, from + 8).map((r) => r.map((c) => cellText(c).slice(0, 40))) ?? [];
  if (!found || !hasParty(found.columns) || !(hasAmount(found.columns) || found.lineCols.some((l) => l.field === 'supply'))) {
    const asked = found?.sheet ?? visible;
    const from = found && !found.inferred ? found.headerRow : 0;
    return {
      extractor: 'invoice-batch-v1', signature: null, mapping: null, headers: (asked?.rows[from] ?? []).map((c) => cellText(c).slice(0, 80)), columns: found?.columns ?? [], rows: [], skipped: 0, amountBasis: null,
      totals: { count: 0, ready: 0, parties: 0, supply: 0, vat: 0, total: 0 }, period: { from: null, to: null }, sheet: asked?.name ?? null, sample: sampleOf(asked, from), warnings: [...warnings, 'header_not_found'],
    };
  }
  const { sheet, headerRow, columns, lineCols, head, upper } = found;
  const col = (r: InvoiceRole) => columns.find((c) => c.role === r)?.index;
  const amountHead = compact(columns.find((c) => c.role === 'amount')?.header ?? '');
  const lineAmount = LINE_AMOUNT.test(amountHead);
  /** "입금액", "전월금액"은 빈 합계나 단가 대신 쓰지 않고 묻는다 */
  const saleAmount = SALE_AMOUNT.test(amountHead);
  const headers = head.map((c) => cellText(c).slice(0, 80));
  const moneyCols = columns.filter((c) => ['supply', 'total', 'amount', 'unit_price'].includes(c.role)).map((c) => c.index);
  const firstRow = sheet.rows.findIndex((row, i) => i > headerRow && moneyCols.some((c) => /\d/.test(cellText(row[c] ?? null)) && parseAmountKo(row[c]) !== null) && columns.some((c) => hasParty([c]) && cellText(row[c.index] ?? null).trim()));
  const isNote = (row: Cell[], i: number) => i < headerRow - Number(upper.length > 0) || row.filter((c) => cellText(c).trim()).length === 1 || (i > headerRow && (firstRow < 0 || i < firstRow) && !columns.some((c) => hasParty([c]) && cellText(row[c.index] ?? null).trim()));
  const spare = (row: Cell[]) => row.filter((c, i) => cellText(c) && !headerRule(cellText(c)) && !columns.some((x) => x.index === i));
  const unitsIn = (row: Cell[]) => unitSaid(row.map(cellText).join('|').replace(/단위:\|+/, '단위:'), false) ?? [];
  const footer = (row: Cell[]) => FOOTER.test(compact(row.map(cellText).find((c) => /\p{L}/u.test(c)) ?? ''));
  const lastRow = sheet.rows.findLastIndex((row) => row.some(hasFigure) && !footer(row));
  const noted = (read: (row: Cell[]) => string[], usual: string) => {
    const said = sheet.rows.flatMap((row, i) => (isNote(row, i) ? read(row).map((word) => ({ word, inside: i > Math.max(firstRow, headerRow) && i < lastRow })) : []));
    return said.map(({ word, inside }) => (!inside || word === usual || said.some((x) => !x.inside && x.word === word) ? word : '?'));
  };
  const outside = noted((row) => [unitsIn(row)].flat(), '원');
  const beside = [head, upper].flatMap((row) => unitsIn(row.filter((c, i) => cellText(c) && !columns.some((x) => x.index === i))));
  /** 표 밖에 적은 "부가세 포함" */
  const vatWords = (row: Cell[]) => row.flatMap((c) => {
    const s = normText(cellText(c));
    const m = VAT_NOTE.exec(s);
    return m ? (vatKind(m[0] + s.slice(m.index + m[0].length).split(/[)\],/\d]/)[0]!) ?? []) : vatRemark(c) ? ['?'] : [];
  });
  const vatLine = (row: Cell[]) => {
    const said = vatWords(row);
    const line = row.filter((c) => cellText(c).trim()).length === 1 ? compact(row.map(cellText).join('')).toLowerCase() : '';
    const unread = said.length > 0 && /합계|합산|[총소누]계|총금?액|total/.test(line);
    return unread && !amountsIn(row).length ? ['?'] : said;
  };
  const amountsIn = (row: Cell[]) => {
    const line = normText(row.map((c) => (typeof c === 'number' ? c.toLocaleString('en-US') : cellText(c).trim())).filter(Boolean).join(sheet.widths ? ',' : '|'));
    const all: string[] = line.replace(NOT_AMOUNT, ' ').match(SAID_AMOUNT) ?? [];
    const sum = FOOTER.test(line);
    const clear = all.filter((x) => (sum ? /[,원십백천만억]|\d{5}/ : /[,원십백천만억]/).test(x));
    return [...new Set((clear.length || !sum ? clear : all).map((x) => parseAmountKo(x) ?? NaN))];
  };
  const totals = sheet.rows.flatMap((row, i) => {
    const at = row.findIndex((c) => vatWords([c]).length > 0);
    const word = cellText(row[at] ?? null);
    const apart = i > headerRow ? isNote(row, i) || footer(row) || (VAT_NOTE.test(normText(word)) && FOOTER.test(compact(normText(word).replace(VAT_NOTE, '')))) : i < headerRow || found.inferred;
    if (at < 0 || !apart) return [];
    const [vat, said, under] = [vatWords(row)[0], amountsIn(row), sheet.rows[i + 1] ?? []];
    if (said.length) return [{ i, rows: [row], vat, said }];
    const plain = under.every((c) => !cellText(c) || hasFigure(c));
    const label = under.some(hasFigure) && (plain || ((i < headerRow || !isNote(row, i)) && hasFigure(under[at]))) && ![head, upper].some((h) => cellText(h[at] ?? null) === word);
    return label ? [{ i, rows: [row, under], vat, said: [parseAmountKo(under[at]) ?? NaN] }] : [];
  });
  const emptyTotal = col('supply') === undefined && columns.some((c) => c.role === 'total' && VAT_NOTE.test(c.header) && !sheet.rows.some((row, i) => i > headerRow && cellText(row[c.index] ?? null).trim()));
  const vatOutside = [...noted((row) => (totals.some((t) => t.rows[0] === row) ? [] : vatLine(row)), opts.looseAmount === 'total' ? 'in' : 'out'), ...[spare(head), spare(upper)].flatMap(vatWords), ...(vatRead ? [vatRead] : emptyTotal ? ['?'] : [])];
  const unitOf = (i: number) => {
    const own = [head, upper].flatMap((row) => unitSaid(cellText(row[i] ?? null), true) ?? []);
    const units = new Set([...own, ...outside, ...beside.filter((u) => u !== '?' || !own.length)]);
    return units.size > 1 ? '?' : ([...units][0] ?? null);
  };
  const times = parseAmountKo(`1${unitOf(moneyCols[0] ?? -1)}원`) ?? 1;
  if (totals.length && !vatRead) {
    const sold = (x: InvoiceDraftRow) => {
      const row = sheet.rows[x.line - 1]!;
      return !footer(row) && !totals.some((t) => t.rows.includes(row)) && !isNote(row, x.line - 1) && (x.total !== null || [...moneyCols, ...lineCols.map((l) => l.index)].some((c) => cellText(row[c] ?? null).trim() && !headerRule(cellText(row[c] ?? null))));
    };
    const [asOut, asIn] = [parseInvoiceBatch(out, opts, 'out'), parseInvoiceBatch(out, opts, 'in')];
    if (asOut.rows.every((x, i) => !sold(x) || (x.supply === asIn.rows[i]!.supply && x.total === asIn.rows[i]!.total))) return asOut;
    const fits = [asOut, asIn].filter((p) => totals.every(({ i, vat, said }, k) => vat !== '?' && [[totals[k - 1]?.i ?? headerRow, i], [i, totals[k + 1]?.i ?? Infinity], [headerRow, Infinity]].some(([from, to]) => {
      const rows = p.rows.filter((x) => x.line - 1 > from! && x.line - 1 < to! && sold(x));
      const sums = (said.length > 1 ? (['supply', 'total'] as const) : [vat === 'out' ? ('supply' as const) : ('total' as const)]).map((k) => rows.reduce((n, x) => n + (x.total === null ? NaN : x[k]!), 0));
      return rows.length > 0 && sums.every((sum) => said.some((v) => near(sum, v, rows.length) || near(sum, v * times, rows.length)));
    })));
    return fits.length === 1 ? fits[0]! : parseInvoiceBatch(out, opts, '?');
  }
  const lineNos = [...new Set(lineCols.map((l) => l.n))].sort((a, b) => a - b);
  const unitHead = columns.find((c) => c.role === 'unit_price')?.header ?? '';
  const unitIn = opts.looseAmount === 'total' && col('unit_price') !== undefined && !VAT_NOTE.test(unitHead) && !vatOutside.length && !columns.some((c) => ['vat', 'total'].includes(c.role) || (c.role === 'supply' && !found.inferred)) && !lineCols.some((l) => l.field === 'supply');
  const supplyCol = col('supply') !== undefined && !unitIn;
  const amountBasis: InvoiceBatchParse['amountBasis'] =
    supplyCol || (col('unit_price') !== undefined && !unitIn) || lineCols.some((l) => l.field === 'supply') || (col('amount') !== undefined && col('total') !== undefined) ? 'supply' : col('total') !== undefined ? 'total' : opts.looseAmount === 'total' ? 'assumed_total' : 'assumed_supply';
  if (amountBasis === 'assumed_supply' || amountBasis === 'assumed_total') warnings.add('amount_basis_assumed');

  /** 머리글 없는 표에서 품목 열을 고를 수 없거나, 거래처와 금액 사이에 어느 열로도 읽지 않은 글이 있다 */
  const unclearItem = (row: Cell[]) => found.itemUnclear || (found.inferred && row.some((c, i) => i > (col('name') ?? -1) && i < Math.min(...moneyCols) && !columns.some((x) => x.index === i) && /\p{L}/u.test(cellText(c)) && tokenKind(cellText(c), opts.today) === 'text'));
  const rows: InvoiceDraftRow[] = found.above ? parseInvoiceBatch({ ...out, sheets: [found.above] }, opts).rows.map((x) => ({ ...x, issues: x.issues.length ? x.issues : ['amount_mismatch'] })) : [];
  let skipped = 0;
  let prev: InvoiceDraftRow | null = null;
  /** 윗줄에 적힌 날짜가 오늘이 아니다. 그 아래 빈 날짜는 오늘인지 윗줄과 같은지 모른다 */
  let otherDayAbove = false;
  let otherHead = false;
  let otherTitle = false;
  /** 바로 위에서 이어진 같은 거래처 줄의 금액 */
  let run: { name: string | null; bizNo: string | null; sums: number[]; unread: boolean } = { name: null, bizNo: null, sums: [], unread: false };
  /** "공급가"는 수량이 있고 합계가 없으면 한 개 값일 수 있다 */
  const perUnit = col('qty') !== undefined && !columns.some((c) => ['vat', 'total', 'amount', 'unit_price'].includes(c.role)) && columns.some((c) => c.role === 'supply' && /가$/.test(bareHead(c.header)));
  /** 머리글 없는 표로 읽었는데 첫 줄 위의 금액 자리에 글이 있으면 머리글이다. 거래처와 금액의 머리글을 모르면 묻는다 */
  const headUnread = found.inferred && sheet.rows.slice(0, headerRow + 1).some((row) => {
    const said = (i: number | undefined) => cellText(row[i ?? -1] ?? null).trim();
    const known = (i: number | undefined, roles: readonly RuleRole[]) => {
      const role = headerRule(said(i))?.role;
      return role !== undefined && role !== 'own' && roles.includes(role) && knownHead({ role, index: 0, header: said(i) });
    };
    const fee = !said(col('vat')) || known(col('vat'), ['vat']);
    const sold = (i: number) => SALE_MONEY.test(bareHead(said(i))) || (fee && feeHead(row, said(i))) || known(i, ['vat', 'unit_price', 'qty']);
    const buyer = [col('name'), col('biz_no')].some((i) => said(i) && (BUYER_HEAD.test(compact(said(i))) || known(i, ['name', 'biz_no'])));
    return moneyCols.some((i) => said(i)) && !(buyer && moneyCols.every((i) => !said(i) || sold(i)));
  });
  const strange = sheetUnclear || (!m && (found.inferred ? headUnread : perUnit || columns.some((c) => !knownHead(c) && !(['supply', 'total'].includes(c.role) && feeHead(head, c.header) && !columns.some((x) => ['amount', 'unit_price', 'qty'].includes(x.role))) && !(c.role === 'amount' && columns.some((x) => ['supply', 'total', 'unit_price'].includes(x.role))))));
  /** 1, 2, 3으로 이어지는 순번 칸 */
  const rowNumbers = (i: number) => {
    const seen = sheet.rows.slice(headerRow + 1).filter((row) => !row.some(isTotalWord)).flatMap((row) => parseAmountKo(row[i]) ?? []);
    return seen.length > 1 && seen.every((v, k) => v === seen[0]! + k);
  };
  const notWon = (i: number) => {
    const seen = sheet.rows.slice(headerRow + 1).filter((row) => hasFigure(row[i]) && !row.some(isTotalWord));
    return seen.some((row) => parseAmountKo(row[i])! % 10 !== 0) && seen.every((row) => /^\d[\d.]*$/.test(normText(cellText(row[i]))) && (parseAmountKo(row[i])! < 1000 || moneyCols.some((c) => /\d,\d{3}/.test(cellText(row[c])))));
  };
  /** 금액이나 곱할 수일 수 있는데 읽지 않은 칸. aside는 비고처럼 작은 숫자가 금액이 아닌 칸, count는 단가가 있을 때만 묻는 칸, sum과 tax는 읽은 금액이나 부가세와 같으면 되는 칸, times는 그 칸의 단위 */
  const spareMoney = m ? [] : Array.from({ length: sheet.rows.reduce((n, row) => Math.max(n, row.length), 0) }, (_, i) => i).flatMap((i) => {
    const mine = columns.find((x) => x.index === i)?.role;
    const said = cellText(head[i] ?? null);
    const role = mine ?? headerRule(said)?.role;
    const money = role !== undefined && MONEY_ROLES.some((x) => x === role);
    const read = mine !== undefined && mine !== 'memo' && mine !== 'spec' && !(mine === 'amount' && !lineAmount);
    if (read || NOT_SALE_HEAD.test(compact(said)) || DAY_HEAD.test(compact(said)) || lineCols.some((l) => l.index === i) || !(money || role === undefined || ['memo', 'spec', 'vat', 'unit_price', 'qty'].includes(role))) return [];
    const blank = found.inferred || !said.trim();
    const aside = !found.inferred && (role === 'memo' || role === 'spec');
    return [{ i, plain: (aside || (!blank && role === undefined && !ADJUST_HEAD.test(compact(said)))) && notWon(i), aside: aside || (blank && rowNumbers(i)), words: blank || aside, count: role === 'spec' || COUNT_HEAD.test(bareHead(said)), multiplier: COUNT_HEAD.test(bareHead(said)), sum: blank || aside || SALE_MONEY.test(bareHead(said)), tax: blank || role === 'vat', times: parseAmountKo(`1${unitOf(i)}원`) ?? 1 }];
  });
  /** 머리글 없는 표에 어느 열로도 읽지 않은 날짜가 있으면 그것이 작성일일 수 있다 */
  const strayDate = found.inferred && sheet.rows.some((row) => row.some((c, i) => !columns.some((x) => x.index === i) && tokenKind(cellText(c), opts.today) === 'date'));
  const seen = new Map<string, Array<{ name: string; bizNo: string | null }>>();
  for (let r = headerRow + 1; r < sheet.rows.length; r++) {
    const cells = sheet.rows[r] ?? [];
    const width = sheet.widths?.[r] ?? 0;
    const { cells: raw, clear } = sheet.widths && (m || !found.inferred) ? readThousands([...cells, ...Array<null>(width - cells.length).fill(null)], [...columns, ...lineCols.map((l) => ({ role: l.field, index: l.index }))], (found.inferred ? null : sheet.widths[headerRow]) ?? width, sheet.spaced) : { cells, clear: true };
    if (!raw.length || raw.every((c) => cellText(c).trim() === '')) continue;
    const filled = raw.filter((c) => cellText(c).trim());
    const title = filled.length === 1 ? compact(cellText(filled[0]!)) : '';
    otherTitle = NOT_SALE_TITLE.test(title) || (otherTitle && !SALE_TITLE.test(title));
    const said = (row: Cell[], i: number) => compact(cellText(row[i] ?? null));
    const headLine = !m && r > firstRow && !title && !raw.some((c) => hasFigure(c) || looksBizNo(c)) && (raw.some((_, i) => PLAIN_HEADER.name!.test(said(raw, i))) || moneyCols.some((i) => NOT_SALE_HEAD.test(said(raw, i)) || readHeader([raw[i] ?? null]).exact > 0));
    if (headLine) otherHead = columns.some((c) => said(raw, c.index) && said(raw, c.index) !== said(head, c.index) && said(raw, c.index) !== said(upper, c.index));
    const totalRow = totalRowOf(raw, columns);
    if (totalRow === 'total') continue;
    const at = (role: InvoiceRole) => (col(role) === undefined ? undefined : raw[col(role)!]);
    const issued = raw.some((c, i) => ISSUED_HEAD.test(compact(cellText(head[i] ?? null))) && ISSUED.test(compact(cellText(c))));
    let unclear = otherHead || otherTitle || !clear || (found.inferred && !!sheet.widths && raw.includes(UNREAD)) || SUBTOTAL.test(cellText(at('item'))) || NOT_ITEM.test(compact(cellText(at('item')))) || raw.some((c, i) => i !== col('name') && NOT_SALE.test(compact(cellText(c))));
    const party = [at('name'), at('biz_no')].some((c) => cellText(c).trim());
    const amt = (role: InvoiceRole) => {
      const v = parseAmountKo(at(role));
      const i = col(role) ?? -1;
      const said = normText(cellText(at(role)));
      if (role === 'qty') return v;
      const unit = unitOf(i);
      unclear ||= v === null && MONEY_ROLES.includes(role) && !NOT_SALE_HEAD.test(compact(cellText(head[i] ?? null))) && (party ? /[\p{L}\d]/u : /\d/).test(said);
      if (!v || !unit || unit === '원' || /원정?$/.test(said)) return v;
      if (unit !== '?' && typeof at(role) !== 'number' && !/[₩\\가-힣]|KRW/i.test(said)) return v * parseAmountKo(`1${unit}원`)!;
      unclear ||= role !== 'unit_price';
      return null;
    };
    const issues: InvoiceIssue[] = [];

    let name = text(at('name'));
    const bizRaw = digits(at('biz_no'));
    let bizNo: string | null = null;
    if (bizRaw) {
      if (/^\d{10}$/.test(bizRaw) && isValidBizNo(bizRaw)) bizNo = bizRaw;
      else if (/^\d{13}$/.test(bizRaw)) issues.push('bizno_not_business');
      else issues.push('bizno_invalid');
    }

    const lines: InvoiceLine[] = [];
    unclear ||= !m && raw.some((c, i) => typeof c === 'string' && ((c.includes('\t') && c.includes('\n')) || ((UNIT_CELL.test(compact(c)) || (/단위/.test(cellText(head[i] ?? null)) && (unitSaid(c, false) ?? '원') !== '원')) && !columns.some((x) => x.index === i && x.role !== 'memo' && x.role !== 'spec'))));
    unclear ||= raw.some((c, i) => CURRENCY_HEAD.test(compact(cellText(head[i] ?? null))) && !WON.test(compact(cellText(c))));
    const mainQty = amt('qty');
    const mainUnit = amt('unit_price');
    for (const n of lineNos) {
      const f = (field: LineField) => {
        const c = lineCols.find((l) => l.n === n && l.field === field);
        return c ? raw[c.index] : undefined;
      };
      const line: InvoiceLine = { item: text(f('item')), spec: text(f('spec'), 60), qty: parseAmountKo(f('qty')), unitPrice: parseAmountKo(f('unit_price')), supply: parseAmountKo(f('supply')), vat: parseAmountKo(f('vat')), memo: text(f('memo')) };
      if (line.item !== null || line.supply !== null) lines.push(line);
      unclear ||= line.supply === null && /[\p{L}\d]/u.test(cellText(f('supply')));
    }

    const taxType = taxTypeOf(at('tax_type'));
    let supply = amt('supply');
    const product = mainQty !== null && mainUnit !== null ? mainQty * mainUnit : null;
    const counted = spareMoney.reduce((n, x) => (x.multiplier ? n * (countOf(raw[x.i]) ?? 1) : n), 1);
    const rounding = Math.max(1, Math.abs(mainQty ?? 0) / 2);
    const offProduct = supply !== null && product !== null && ![product, product * counted].map(Math.abs).some((p) => near(Math.abs(supply!), p, rounding) || near(Math.abs(supply!) * 1.1, p, rounding) || near(Math.abs(supply!), p * 1.1, rounding));
    let vat = amt('vat');
    const loose = amt('amount');
    const notes = raw.filter((_, i) => !columns.some((x) => x.index === i && x.role !== 'item' && x.role !== 'memo')).flatMap((c) => (VAT_NOTE.test(cellText(c)) ? [c] : vatRemark(c) ? ['?'] : []));
    const kinds = new Set([...[at('vat'), ...notes, VAT_NOTE.test(unitHead) ? unitHead : null].map(vatKind), ...vatOutside].filter((k) => k !== null));
    const vatSaid = kinds.size > 1 ? '?' : ([...kinds][0] ?? (unitIn ? 'in' : null));
    const vatOut = vatSaid === 'out';
    const fileTotal = amountBasis === 'assumed_total' && !vatOut ? loose : amt('total');
    const whole = loose ?? fileTotal;
    const told = supply !== null || whole !== null;
    if (supply !== null && whole !== null && mainUnit === null && mainQty !== null && mainQty > 1 && (near(whole, supply * mainQty) || near(whole, supply * mainQty * 1.1))) supply *= mainQty;
    unclear ||= supply === null && lines.some((l) => l.supply === null) && lines.some((l) => l.supply !== null);
    if (supply === null && lines.some((l) => l.supply !== null)) supply = lines.reduce((s, l) => s + (l.supply ?? 0), 0);
    if (supply === null && mainQty !== null && mainUnit !== null) {
      const product = mainQty * mainUnit;
      const agrees = loose === null || !lineAmount || loose === product || Math.abs(loose - product * 1.1) < 1;
      supply = agrees ? product : loose;
      if (!agrees) issues.push('amount_mismatch');
    }
    if (supply === null && col('supply') === undefined && loose !== null && (amountBasis !== 'assumed_total' || vatOut)) {
      supply = loose;
      if (!saleAmount && ((col('total') !== undefined && fileTotal === null) || (col('unit_price') !== undefined && (mainUnit === null || col('qty') !== undefined)))) issues.push('amount_mismatch');
    }
    if (supply === null && col('supply') === undefined && mainUnit !== null && mainQty === null && col('qty') === undefined) supply = mainUnit;
    if (vat === null && lines.some((l) => l.vat !== null)) vat = lines.reduce((s, l) => s + (l.vat ?? 0), 0);
    const vatIn = vat === null && !supplyCol && (fileTotal === null || fileTotal === supply) && vatSaid === 'in';
    const vatUnread = vat === null && taxType === 'taxable' && (vatSaid === '?' || (vatSaid === 'in' && supplyCol && fileTotal === null) || (vatOut && amountBasis === 'total'));
    const stated = supply !== null && (loose !== null || at('supply') !== undefined) && !(mainQty !== null && mainUnit !== null);
    const total0 = vatIn ? ((lineAmount ? loose : null) ?? supply) : fileTotal;
    if (vatIn) supply = null;
    if (taxType !== 'taxable') vat = 0;
    let total: number | null = null;
    if (unclear || /^매입(?!자)/.test(cellText(at('tax_type') ?? null).trim())) {
      supply = null;
      vat = null;
      issues.push('amount_missing');
    } else if (supply !== null) {
      if (vat === null) vat = total0 !== null ? total0 - supply : floorVat(supply);
      total = supply + vat;
      if (total0 !== null && total0 !== total && !issues.includes('amount_mismatch')) issues.push('amount_mismatch');
    } else if (total0 !== null) {
      if (vat !== null) supply = total0 - vat;
      else {
        const v = splitVat(Math.abs(total0), 'included');
        supply = total0 < 0 ? -v.supply : v.supply;
        vat = total0 - supply;
      }
      total = total0;
    } else issues.push('amount_missing');
    /** 금액일 수 있는 숫자가 남으면 어느 것이 이번 금액인지 모른다. 수량과 단가는 곱이 금액과 맞으면 남은 것이 아니다 */
    const figures = spareMoney.flatMap(({ i, plain, aside, words, count, multiplier, sum, tax, times }) => {
      const said = normText(cellText(raw[i] ?? null));
      if ((plain && (told || aside)) || (count && (told || mainUnit === null) && !/[원₩\\]/.test(said))) return [];
      const unread = (words ? found.inferred && UNREAD_MONEY.test(said) : UNREAD_FIGURE.test(said)) && !ACCOUNT_NO.test(said) && tokenKind(said, opts.today) !== 'date';
      const v = (multiplier ? countOf(raw[i]) : null) ?? (hasFigure(raw[i]) ? parseAmountKo(raw[i])! : unread ? NaN : 0);
      const known = [...(sum ? [supply, total, total0] : []), ...(tax || (aside && /세|vat/i.test(said)) ? [vat] : [])].some((x) => x !== null && (near(x, v) || near(x, v * times)));
      const factor = stated && supply !== null && [mainUnit, mainQty].some((x) => x !== null && near(v * x, supply!));
      return v !== 0 && v !== 1 ? [{ v, left: !known && !factor && (!aside || !(Math.abs(v) < 1000) || /[,원₩\\]/.test(said)) }] : [];
    });
    const factors = figures.some((a) => figures.some((b) => a !== b && supply !== null && near(a.v * b.v, supply) && figures.every((x) => !x.left || x === a || x === b)));
    const leftover = figures.some((x) => x.left) && !factors;
    const linesOff = lines.length > 0 && lines.every((l) => l.supply !== null) && lines.reduce((n, l) => n + l.supply!, 0) !== supply;
    const held = raw.some((c, i) => (i !== col('name') && HELD.test(compact(cellText(c)))) || (STATE_HEAD.test(compact(cellText(head[i] ?? null))) && !SALE_KIND.test(compact(cellText(c))) && !DONE.test(compact(cellText(c)))));
    if (supply !== null && (strange || issued || leftover || linesOff || offProduct || held || found.amountUnclear || !SALE_KIND.test(compact(cellText(at('tax_type'))))) && !issues.includes('amount_mismatch')) issues.push('amount_mismatch');
    if (supply !== null) {
      if (supply === 0) issues.push('amount_zero');
      if (supply < 0) issues.push('amount_negative');
      if (taxType === 'taxable' && vat !== null && (vatUnread || Math.abs(vat - supply / 10) > 10)) issues.push('vat_unusual');
    }

    const hasMoney = supply !== null;
    if (vatUnread) vat = total = null;
    if (!name && !bizNo && !bizRaw) {
      if (!hasMoney && !unclear && !(sheet.guessed && raw.some((c) => cellText(c).trim())) && !columns.some((c) => NUMBER_ROLES.includes(c.role) && /\d/.test(cellText(raw[c.index] ?? null)))) {
        skipped++;
        continue;
      }
      const hasItem = text(at('item')) !== null || lines.length > 0 || unclearItem(raw);
      if (prev && hasItem && totalRow === null) {
        name = prev.name;
        bizNo = prev.bizNo;
        issues.push('party_filled_down');
      } else issues.push('party_missing');
    }

    const dateCell = at('date');
    let date: string | null;
    let dateSource: InvoiceDraftRow['dateSource'] = 'cell';
    if (dateCell === undefined || dateCell === null || cellText(dateCell).trim() === '') {
      const otherDate = head.some((h, i) => i !== col('date') && (headerRule(cellText(h))?.role === 'date' || DAY_HEAD.test(compact(cellText(h)))) && cellText(raw[i] ?? null).trim());
      const unreadDay = raw.some((c, i) => !columns.some((x) => x.index === i) && UNREAD_DAY_HEAD.test(compact(cellText(head[i] ?? null))) && !NOT_SALE_HEAD.test(compact(cellText(head[i] ?? null))) && ![null, opts.today].includes(parseInvoiceDate(c, opts.today)));
      const unknown = otherDate || unreadDay || strayDate || (otherDayAbove && !issues.includes('party_filled_down'));
      date = unknown ? null : issues.includes('party_filled_down') && prev ? prev.date : opts.today;
      dateSource = issues.includes('party_filled_down') && prev ? prev.dateSource : 'default';
      if (unknown) issues.push('date_invalid');
    } else {
      date = parseInvoiceDate(dateCell, opts.today);
      otherDayAbove = date !== opts.today;
      if (date === null) issues.push('date_invalid');
      else if (date > opts.today) issues.push('date_future');
    }

    if (!lines.length) {
      const said = /^\(?(?:부가(?:가치)?세|vat|세금|세) ?(?:별도|[미불비]?포함)\)?$/i.test(text(at('item')) ?? '') ? null : text(at('item'));
      const noItem = said === UNREAD || (said === null && (totalRow === 'unclear' || unclearItem(raw)));
      const item = noItem ? null : said;
      if (noItem) issues.push('item_missing');
      if (item !== null || mainQty !== null || mainUnit !== null) lines.push({ item, spec: text(at('spec'), 60), qty: mainQty, unitPrice: mainUnit, supply, vat, memo: null });
    }

    if ((bizNo || name) && supply !== null) {
      const what = `${date}|${supply}|${compact(lines[0]?.item ?? '')}`;
      const keys = [...(bizNo ? [`${what}|${bizNo}`] : []), ...(name ? [`${what}|${compact(nameKey(name))}`] : [])];
      const fits = (x: { name: string; bizNo: string | null }) => (x.bizNo && bizNo ? x.bizNo === bizNo : sameForms(x.name, name ?? ''));
      if (keys.some((k) => seen.get(k)?.some(fits))) issues.push('duplicate_in_file');
      const me = { name: name ?? '', bizNo };
      for (const k of keys) if (!seen.get(k)?.some((x) => x.name === me.name && x.bizNo === bizNo)) seen.set(k, [...(seen.get(k) ?? []), me]);
    }

    /** 이 줄이 바로 위 같은 거래처 줄들을 더한 값이면 소계일 수 있다 */
    if ((bizNo || name) && !((bizNo && run.bizNo === bizNo) || (name && nameKey(run.name ?? '') === nameKey(name)))) run = { name, bizNo, sums: [], unread: run.name === UNREAD };
    const blankItem = col('item') !== undefined && !cellText(at('item')).trim();
    let sum = 0;
    const adds = supply !== null && run.sums.some((_, i, all) => {
      sum += all.at(-1 - i)!;
      return near(sum, supply!, i + 1) && (i > 0 || blankItem);
    });
    const subtotal = adds || (supply !== null && run.unread && supply >= sum);
    if (subtotal && !issues.includes('amount_mismatch')) issues.push('amount_mismatch');
    if (subtotal) run.sums = [];
    else if (supply === null || issues.some((x) => x === 'amount_mismatch' || x === 'vat_unusual')) run.unread = true;
    else run.sums.push(supply);

    const row: InvoiceDraftRow = {
      line: r + 1, bizNo, subBizNo: digits(at('sub_biz_no')).match(/^\d{4}$/)?.[0] ?? null, name, ceo: text(at('ceo'), 40), email: text(at('email'))?.match(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)?.[0] ?? null,
      address: text(at('address'), 200), bizType: text(at('biz_type'), 60), bizItem: text(at('biz_item'), 60), date, dateSource, taxType, supply, vat, total, lines, memo: text(at('memo')), issues,
    };
    rows.push(row);
    if (totalRow === null || name || bizRaw) prev = row;
    if (rows.length >= MAX_ROWS) {
      warnings.add('sheet_truncated');
      break;
    }
  }
  const own = new Map(rows.filter((x) => (x.bizNo || (x.name && !hasFigure(x.name))) && !footer(sheet.rows[x.line - 1]!)).map((x) => [x.line - 1, x]));
  const [net, gross] = (['supply', 'total'] as const).map((k) => [...own].reduce((n, [i, x]) => n + (i > headerRow ? (x[k] ?? 0) : 0), 0));
  const offByVat = sheet.rows.filter((_, i) => !own.has(i)).flatMap((row) => [row, ...row.map((c) => [c])]).flatMap(amountsIn).some((v) => v && [v, v * times].some((x) => near(net! / 1.1, x, own.size) || near(gross! * 1.1, x, own.size)));
  if (offByVat) for (const x of own.values()) if (!x.issues.length) x.issues.push('amount_mismatch');
  if (skipped) warnings.add('rows_skipped');
  if (!rows.length) warnings.add('no_rows');
  const ready = rows.filter((x) => x.issues.length === 0);
  const days = rows.flatMap((x) => (x.date ? [x.date] : [])).sort();
  return {
    extractor: 'invoice-batch-v1',
    signature: headers.map((h) => compact(h)).join('|').slice(0, 400) || null,
    mapping: { sheet: sheet.name, headerRow, columns: Object.fromEntries(columns.map((c) => [c.role, c.index])) },
    headers,
    columns,
    rows,
    skipped,
    amountBasis,
    totals: {
      count: rows.length,
      ready: ready.length,
      parties: new Set(ready.map((x) => x.bizNo ?? compact(x.name ?? ''))).size,
      supply: ready.reduce((s, x) => s + (x.supply ?? 0), 0),
      vat: ready.reduce((s, x) => s + (x.vat ?? 0), 0),
      total: ready.reduce((s, x) => s + (x.total ?? 0), 0),
    },
    period: { from: days[0] ?? null, to: days[days.length - 1] ?? null },
    sheet: sheet.name,
    sample: sampleOf(sheet, Math.max(headerRow, 0)),
    warnings: [...warnings],
  };
}

const sheetOf = (rows: Cell[][], commas: Pick<SheetTable, 'widths' | 'spaced' | 'guessed'> = {}): SheetOutput => ({ format: 'csv', encoding: null, sheets: [{ name: 'text', hidden: false, rows, hiddenRows: 0, ...commas }], flags: emptyFlags() });

const WIDE_GAP = / {2,}/;

type TokenKind = 'biz' | 'email' | 'date' | 'num' | 'text';

function tokenKind(raw: string, today: string): TokenKind {
  const tok = normText(raw);
  if (/^\d{3}-?\d{2}-?\d{5}$/.test(tok)) return 'biz';
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(tok)) return 'email';
  if (/\d/.test(tok) && /[-./월]/.test(tok) && parseInvoiceDate(tok, today) !== null) return 'date';
  return hasFigure(tok) && !/[^\d.,()₩\\원억만천백십 -]/.test(tok) ? 'num' : 'text';
}

/** 빈칸으로만 띄운 줄: 사업자번호, 날짜, 금액 꼴은 한 칸씩, 그 사이 글자는 이어 한 칸 */
function tokenRow(line: string, today: string): string[] {
  const cells: string[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length) cells.push(run.join(' '));
    run = [];
  };
  for (const tok0 of line.replace(/(\d{1,2}월)[ \t]+(\d{1,2}일)/g, '$1$2').split(/[ \t]+/)) {
    const tok = tok0.replace(/[,;]+$/, '');
    if (!tok) continue;
    const kind = tokenKind(tok, today);
    const last = cells[cells.length - 1];
    if (kind === 'num' && !run.length && last !== undefined && /[억만천]$/.test(last) && parseAmountKo(last + tok) !== null) cells[cells.length - 1] = last + tok;
    else if (kind === 'text') run.push(tok);
    else {
      flush();
      cells.push(tok);
    }
  }
  flush();
  return cells;
}

const KIND_OF_ROLE: Partial<Record<RuleRole, TokenKind>> = { biz_no: 'biz', email: 'email', date: 'date', supply: 'num', vat: 'num', total: 'num', amount: 'num', unit_price: 'num', qty: 'num', sub_biz_no: 'num' };

/** 빈칸으로 띄운 줄의 칸들이 들어갈 열. 글은 남은 글 열의 앞에서부터 채우고, 열 밖에는 글만 더 올 수 있다. 숫자 자리가 한 가지로 정해지지 않으면 null. 숫자가 세액 열(vat)에만 있는 줄은 없다 */
function placeCells(cells: TokenKind[], cols: TokenKind[], vat: number): number[] | null {
  const all: TokenKind[] = [...cols, 'text'];
  const found: number[][] = [];
  const dead = new Set<string>();
  const walk = (from: number, at: number[]): boolean => {
    if (at.length === cells.length) {
      if (!(at.includes(vat) && at.filter((c) => cols[c] === 'num').length === 1)) found.push(at);
      return true;
    }
    const key = `${from}:${at.length}`;
    if (dead.has(key)) return false;
    let fits = false;
    for (let c = from; c < all.length && found.length < 2; c++) {
      if (all[c] !== cells[at.length]) continue;
      if (walk(c + 1, [...at, c])) fits = true;
      if (all[c] === 'text') break;
    }
    if (!fits) dead.add(key);
    return fits;
  };
  walk(0, []);
  return found.length === 1 ? found[0]! : null;
}

/** 머리글 한 칸이 빈칸으로 나뉜 것을 다시 잇는다: "공급 가액", "거래처 이름" */
function headCells(toks: string[]): string[] {
  const role = (s: string | undefined) => (s === undefined ? undefined : headerRule(s)?.role);
  const out: string[] = [];
  for (let i = 0; i < toks.length; i++) {
    const [last, tok, next] = [out[out.length - 1], toks[i]!, toks[i + 1]];
    if (role(tok) && !tok.startsWith('(')) out.push(tok);
    else if (next !== undefined && !role(next) && role(tok + next)) out.push(tok + toks[++i]!);
    else if (role(last) && role(last! + tok) === role(last) && (KNOWN_HEAD[role(last) as InvoiceRole]?.test(bareHead(last! + tok)) ?? true)) out[out.length - 1] = last! + tok;
    else out.push(tok);
  }
  return out;
}

/** 칸 수가 열 수와 같은 줄에서, 꼴이 다른 칸도 그 열의 값으로 볼 수 있나: 수량의 "3개", 빈 값 "-", 품목의 "6204" */
function fitsColumn(cell: string, kind: TokenKind, col: TokenKind, today: string): boolean {
  if (kind === col || cell === '-' || col === 'biz' || col === 'email') return true;
  if (col === 'text') return kind !== 'num' || SHORT_NUMBER.test(cell);
  return col === 'num' ? /^\d[\d,.]*(?![월년])\p{L}{1,4}$/u.test(cell) : parseInvoiceDate(cell, today) !== null;
}

/**
 * 빈칸으로 띄운 표: 줄마다 칸을 머리글 열에, 머리글이 없으면 가장 많은 줄이 들어가는 줄 꼴에 맞춘다. "NO", "담당"처럼 모르는 머리글은 줄이 가장 많이 맞는 꼴의 열로 본다.
 * 빈 칸이 있으면 뒤 칸이 당겨지므로, 한 가지로만 맞지 않는 줄과 숫자가 품목의 "6204", "볼트 10"뿐일 수 있는 줄은 숫자와 날짜와 품목을 비워 묻는다.
 */
function spacedTable(lines: string[], wide: boolean, today: string): { rows: Cell[][]; headed: boolean } {
  const table = lines.map((l) => (wide ? l.trim().split(WIDE_GAP) : tokenRow(l, today)));
  const kinds = table.map((row) => row.map((c) => tokenKind(c, today)));
  const short = (c: string) => SHORT_NUMBER.test(c);
  const place = (r: number, cols: TokenKind[], vat: number): Cell[] | null => {
    const cells = table[r]!;
    const numbers = cells.filter((_, i) => kinds[r]![i] === 'num');
    const onlyShortNumbers = numbers.length > 0 && numbers.every(short);
    if (numbers.length > 0 && numbers.every((c) => /^\d{1,2}$/.test(c))) return null;
    const noteAfter = !onlyShortNumbers && cells.slice(cols.length).every((c, i) => kinds[r]![cols.length + i] === 'text' || short(c));
    const inOrder = (cells.length === cols.length || (cells.length > cols.length && noteAfter)) && cols.every((col, i) => fitsColumn(cells[i]!, kinds[r]![i]!, col, today));
    const at = inOrder ? cols.map((_, i) => i) : placeCells(kinds[r]!, cols, vat);
    if (!at || (!inOrder && onlyShortNumbers)) return null;
    const row: Cell[] = cols.map(() => null);
    at.forEach((c, k) => (row[c] = cells[k]!));
    return row;
  };
  const unread = (r: number, cols: TokenKind[], item: number): Cell[] => {
    const of = (kind: TokenKind) => table[r]!.filter((_, i) => kinds[r]![i] === kind);
    const texts = cols.flatMap((k, i) => (k === 'text' ? [i] : []));
    const all = of('text').length === texts.length;
    if (!of('num').length) return cols.map((k, i) => (k === 'text' ? (of('text')[texts.indexOf(i)] ?? null) : (of(k)[0] ?? null)));
    return cols.map((k, i) => (k === 'num' ? UNREAD : k !== 'text' ? (of(k)[0] ?? (k === 'date' ? UNREAD : null)) : all || i === texts[0] ? (of('text')[texts.indexOf(i)] ?? null) : i === item ? UNREAD : null));
  };
  const fit = (cols: TokenKind[], from: number, item: number, put: (r: number, cols: TokenKind[]) => Cell[] | null) => table.slice(from).map((_, i) => put(from + i, cols) ?? unread(from + i, cols, item));
  for (let h = 0; h < Math.min(lines.length, 40); h++) {
    if (lines[h]!.includes(',')) continue;
    const head = wide ? lines[h]!.trim().split(WIDE_GAP) : headCells(lines[h]!.trim().split(/\s+(?![^(]*\))/));
    const roles = head.map((x) => headerRule(x)?.role);
    const { columns } = readHeader(head);
    const unknown = roles.flatMap((r, i) => (r === undefined ? [i] : []));
    if (!hasParty(columns) || !hasAmount(columns) || unknown.length > 2 || unknown.some((i) => /\d/.test(head[i]!))) continue;
    const vat = roles.indexOf('vat');
    const choices = unknown.reduce<TokenKind[][]>((all, i) => all.flatMap((cols) => (['text', 'num', 'date'] as const).map((k) => cols.with(i, k))), [roles.map((r) => KIND_OF_ROLE[r!] ?? 'text')]);
    const read = (row: Cell[] | null) => row !== null && columns.some((c) => hasParty([c]) && row[c.index] !== null) && columns.some((c) => hasAmount([c]) && row[c.index] !== null);
    const fits = choices.map((cols) => table.reduce((n, _, r) => n + Number(r > h && read(place(r, cols, vat))), 0));
    const most = Math.max(...fits);
    if (unknown.length && most < (table.length - h - 1) * 0.6) continue;
    return { rows: [...lines.slice(0, h).map((l) => [l]), head, ...fit(choices[fits.indexOf(most)]!, h + 1, roles.indexOf('item'), (r, cols) => place(r, cols, vat))], headed: true };
  }
  const itemOf = (cols: TokenKind[]) => cols.indexOf('text', cols.indexOf('text') + 1);
  const guess = (r: number, cols: TokenKind[]) => {
    const row = place(r, cols, -1);
    const mayBeItem = row?.[itemOf(cols)] === null && table[r]!.some(short);
    return mayBeItem ? null : row;
  };
  const shapes = new Map<string, number>();
  for (const k of kinds) if (k.includes('num') && k.length > 1) shapes.set(k.join(), (shapes.get(k.join()) ?? 0) + 1);
  const lined = [...shapes.values()].reduce((x, y) => x + y, 0);
  const common = [...shapes].sort((x, y) => y[1] - x[1]).slice(0, 10).map(([k]) => k.split(',') as TokenKind[]);
  const textCount = (cols: TokenKind[]) => cols.filter((k) => k === 'text').length;
  const held = common.map((shape) => ({ shape, count: table.reduce((n, _, r) => n + Number(guess(r, shape) !== null), 0) })).sort((x, y) => y.count - x.count || textCount(y.shape) - textCount(x.shape) || x.shape.length - y.shape.length)[0];
  const cols: TokenKind[] = held && held.count * 2 >= lined ? held.shape : ['text'];
  return { rows: fit(cols, 0, itemOf(cols), guess), headed: false };
}

/**
 * 붙여 넣은 글 → 발급 행. 엑셀에서 복사한 표(탭), CSV, 마크다운 표(|), 빈칸으로 띄운 줄을 모두 받아 본다.
 * 여러 방법으로 나눠 보고 문제 없는 줄이 가장 많은 것을 고른다. 표 꼴이 아닌 말("한빛물산이랑 대한테크에 각각 …")은 대화 판정이 맡는다.
 */
export function parseInvoiceText(input: string, opts: InvoiceBatchOptions): InvoiceBatchParse {
  const lines = input.replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/[\u00A0\u3000]/g, ' ').trimEnd()).filter((l) => l.trim() !== '').slice(0, MAX_ROWS + 50);
  const tries: SheetOutput[] = [];
  if (lines.some((l) => l.includes('\t'))) tries.push(sheetOf(parseCsvText(lines.join('\n'), '\t').rows));
  if (lines.filter((l) => l.includes('|')).length >= Math.max(1, lines.length * 0.6)) {
    tries.push(sheetOf(lines.filter((l) => !/^\s*\|?[\s:|-]+\|?\s*$/.test(l)).map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim() || null))));
  }
  if (!tries.length) {
    const wide = lines.filter((l) => WIDE_GAP.test(l.trim())).length >= lines.length * 0.6;
    const spaced = [...(wide ? [true] : []), false].map((w) => spacedTable(lines, w, opts.today));
    const headed = spaced.find((t) => t.headed);
    tries.push(...(headed ? [headed] : spaced).map((t) => sheetOf(t.rows, { guessed: true })));
    /** "가온, 1,500,000"처럼 칸마다 띄워 썼으면 붙여 쓴 쉼표는 천 단위다 */
    const whole = lines.join('\n').replace(/(?<=\d),(?=\d{3}(?!\d))/g, '');
    if (!headed && lines.filter((l) => l.replace(/\d{1,3}(,\d{3})+/g, '').includes(',')).length * 2 >= lines.length) {
      const spaced = !/,\S/.test(whole);
      const { rows, widths } = parseCsvText(spaced ? whole : lines.join('\n'), ',');
      tries.push(sheetOf(rows, { widths, spaced }));
    }
  }
  let best: InvoiceBatchParse | null = null;
  let source = sheetOf([]);
  const score = (p: InvoiceBatchParse) => p.totals.ready * 1000 + p.rows.length + (p.columns.length && !p.warnings.includes('header_inferred') ? 1e7 : 0);
  for (const out of tries) {
    const p = parseInvoiceBatch(out, { ...opts, mapping: null });
    if (best && score(p) <= score(best)) continue;
    best = p;
    source = out;
  }
  return best && !opts.mapping ? best : parseInvoiceBatch(source, opts);
}

/** 머리글 칸 하나의 역할 후보(열 고르기 기본값) */
export const invoiceRoleOfHeader = (h: string): InvoiceRole | null => {
  const r = headerRule(h)?.role;
  return !r || r === 'own' ? null : r;
};
