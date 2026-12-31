import { dueDay } from './board.ts';

/** 공급가액 상한(엔진 draft()와 같다) */
export const LINE_SUPPLY_MAX = 1e15;

const pad = (n: number) => String(n).padStart(2, '0');
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** 'YYYY-MM-DD' 꼴이고 달력에 있는 날인가(2월 30일, 13월은 아니다). */
export function isIsoDay(d: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) return false;
  const [y, mo, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return mo >= 1 && mo <= 12 && day >= 1 && day <= daysIn(y, mo);
}

function monthDay(today: string, monthOffset: unknown, day: unknown, min: number, max: number): string | null | 'bad' {
  if ((monthOffset === null || monthOffset === undefined) && (day === null || day === undefined)) return null;
  const off = monthOffset === null || monthOffset === undefined ? 0 : monthOffset;
  if (typeof off !== 'number' || !Number.isInteger(off) || off > max || off < min) return 'bad';
  const [ty, tm] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  const idx = ty * 12 + (tm - 1) + off;
  const y = Math.floor(idx / 12);
  const m = (idx % 12) + 1;
  const last = daysIn(y, m);
  const d = day === null || day === undefined ? (off === 0 ? Number(today.slice(8, 10)) : null) : String(day).trim() === 'last' ? last : /^\d{1,2}$/.test(String(day).trim()) ? Number(String(day).trim()) : null;
  if (d === null || d < 1 || d > last) return 'bad';
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** 작성일자 인자 → 날짜. 둘 다 null이면 null(오늘). 없는 날·모양이 틀리면 'bad'. */
export function draftDate(today: string, monthOffset: unknown, day: unknown): string | null | 'bad' {
  return monthDay(today, monthOffset, day, -12, 0);
}

/** 앞날 인자(달 0~12, 날) → 날짜. 받을 날과 상황 노트의 날에 쓴다. 둘 다 null이면 null, 없는 날이나 지난 날이면 'bad'. */
export function aheadDate(today: string, monthOffset: unknown, day: unknown): string | null | 'bad' {
  const d = monthDay(today, monthOffset, day, 0, 12);
  return d !== null && d !== 'bad' && d < today ? 'bad' : d;
}

const SAID_DATE = /(?<!\d)(?:(\d{4})\s?[-./년]\s?)?(\d{1,2})\s?(?:[-./]|월\s?)(\d{1,2})(?:일|(?![\d./-]))/gu;

/**
 * 사장님 말에 달력에 없는 날짜가 있는가("2026-02-29", "2월 30일", "4월 31일"). 연도가 없으면 오늘이나 지난 날 가운데 가장 가까운 그 달로 본다.
 * 연도가 없으면 "몇 월 며칠"로 쓴 것만 본다("3/4", "2.30", "6월 31개"는 날짜가 아닐 수 있다).
 */
export function saidNoSuchDate(text: string, today: string): boolean {
  const [ty, tm] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  for (const m of text.matchAll(SAID_DATE)) {
    if (m[1] === undefined && !/월.*일$/u.test(m[0])) continue;
    const mo = Number(m[2]);
    const day = Number(m[3]);
    if (mo < 1 || mo > 12 || day < 1 || day > 31) return true;
    const y = m[1] !== undefined ? Number(m[1]) : mo <= tm ? ty : ty - 1;
    if (day > daysIn(y, mo)) return true;
  }
  return false;
}

const AFTER_DAY = '(?=자|로|으로|에|날|이|은|는|까지|부터|분|거|꺼|[),~]| |\\[|$)';
const MONTH_DAY = new RegExp(`(?<![\\d./,-])(?:(\\d{4}|\\d{2}) ?[-./년] ?)?(1[0-2]|0?[1-9])(?: ?월 ?(3[01]|[12]\\d|0?[1-9]) ?일| ?[-./] ?(3[01]|[12]\\d|0?[1-9])(?: ?일|(?! ?[만억원%개]))${AFTER_DAY})`, 'gu');
const DAY_DIGITS = /(?<!\d)((?:20)?2\d)(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d| ?[원만억])/gu;
const AS_DATE = '(?=자|로|으로|에|날| ?(?:거|꺼|날짜|계산서|세금)| ?(?:\\[AMT_|\\d)|$)';
const DAY_ONLY = new RegExp(`(?<![\\d./,-]|월 ?|\\d )(3[01]|[12]\\d|0?[1-9]) ?일${AS_DATE}`, 'gu');
const MONTH_ONLY = /(?<!\d)(1[0-2]|0?[1-9])월(?=자|로| ?날짜)/gu;
const DAY_WORDS = new RegExp(`(?:어제|그제|그저께|내일|모레|말일|(?:지난|저번|다음) ?달 ?(?:말|초|로|날짜))${AS_DATE}|(?:지난|저번|다음) ?달(?=로| ?날짜)|(?:십[일이]?|[일이삼사오육칠팔구]|시|유)월 ?[일이삼사오육칠팔구십]+일`, 'u');
/** 거래처나 금액 바로 옆의 "1205". 날짜로 정하지는 않고 작성일을 알릴 까닭으로만 본다. "볼펜 1205"는 품목이다 */
const FOUR_DIGITS = /(?:^|\[(?:NAME|AMT)_\d+\](?:에게?|한테|께|[은는이가을를])? ?)(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:일?자로?|에|으?로)?(?= ?\[(?:NAME|AMT)_|$)/gu;
const TODAY_WORD = /오늘 ?(?:날짜|일자|자|로)/u;

interface SaidDay {
  y: number | null;
  m: number | null;
  d: number | null;
  start: number;
  end: number;
}

function saidDays(text: string): SaidDay[] {
  const num = (v: string | undefined) => (v === undefined ? null : Number(v));
  const at = (m: RegExpMatchArray) => ({ start: m.index!, end: m.index! + m[0].length });
  const year = (v: string | undefined) => (v === undefined ? null : 2000 + (Number(v) % 100));
  return [
    ...[...text.matchAll(MONTH_DAY)].map((m) => ({ y: year(m[1]), m: num(m[2]), d: num(m[3] ?? m[4]), ...at(m) })),
    ...[...text.matchAll(DAY_DIGITS)].map((m) => ({ y: year(m[1]), m: num(m[2]), d: num(m[3]), ...at(m) })),
    ...[...text.matchAll(DAY_ONLY)].map((m) => ({ y: null, m: null, d: num(m[1]), ...at(m) })),
    ...[...text.matchAll(MONTH_ONLY)].map((m) => ({ y: null, m: num(m[1]), d: null, ...at(m) })),
  ];
}

/**
 * 사장님 말에 카드의 작성일(date)이 아닌 날짜가 있는가("12/5", "12월 5일", "251205", "5일자", "어제 날짜"). 말한 날짜 가운데 하나라도 카드와 맞으면 아니다.
 * "어제"처럼 날을 세지 않는 말은 카드가 오늘일 때만 다르다고 본다.
 */
export function saidOtherDay(text: string, date: string, today: string = date): boolean {
  if (date === today && TODAY_WORD.test(text)) return false;
  const [y, m, d] = date.split('-').map(Number);
  const days = saidDays(text);
  if (!days.length) return date === today && (DAY_WORDS.test(text) || [...text.matchAll(FOUR_DIGITS)].some((x) => Number(x[1]) !== m || Number(x[2]) !== d));
  return !days.some((x) => (x.y === null || x.y === y) && (x.m === null || x.m === m) && (x.d === null || x.d === d));
}

/**
 * 모델이 준 작성일이 "볼펜 1205"의 1205 같은 맨숫자에서 나왔는가. 다른 날짜를 말하지 않았고, 날짜로 붙여 쓴 말("1205로", "1205자")도 아닐 때다.
 * 맨숫자는 날짜로 정하지 않으므로 그 날짜는 쓰지 않고 카드의 작성일을 답에 덧붙인다.
 */
export function dayFromNumber(text: string, date: string): boolean {
  const [m, d] = [Number(date.slice(5, 7)), Number(date.slice(8, 10))];
  const forms = [`${pad(m)}${pad(d)}`, `${m}${pad(d)}`, `${m}${d}`].filter((x) => x.length > 2);
  const bare = [...text.matchAll(/(?<![\d./,-])\d{3,4}(?![\d./,-]| ?(?:일|자|로|으로|에|날))/gu)];
  return !saidDays(text).length && !DAY_WORDS.test(text) && bare.some(([x]) => forms.includes(x));
}

/** 금액이나 품목을 두고 한 "지난번처럼". 함께 말한 날짜는 이번 작성일이다 */
const LIKE_LAST = /(?:지난|저|전)번 ?처럼 ?|(?:지난|저번) ?달 ?처럼 ?/gu;
/** 이 말이 있으면 말한 날짜는 돈이 오가거나 물건이 간 날, 다른 계산서의 날일 수 있다 */
const OTHER_DAY = /입금|취소|납품|배송|받[았은을]|보냈|들어[왔온오]|줬|결제|계약|견적|주문|명세|처럼|같은|똑같/u;
const ORDER = '(?:(?:전자 ?)?(?:세금 ?)?계산서(?:를|로|도)? ?)?(?:(?:끊어|발급해|발행해|작성해|만들어) ?(?:줘요?|주세요|주십시오)|발급|발행)?[.!~ ]*$';
/** 날짜가 발급하라는 말에 바로 붙었다("12/5로 끊어줘", "12월 5일자로 300만원 끊어줘") */
const ORDERS_ON_DAY = /^(?:일?자로|으?로| ?날짜로) ?(?:\[AMT_\d+\](?:으?로|원)? ?)?(?:(?:전자 ?)?(?:세금 ?)?계산서(?:를)? ?)?(?:끊어|발급해|발행해|작성해|만들어) ?(?:줘|주)/u;
const DAY_SLOT = '\uE000';
/** 말 전체가 거래처, 금액, 날짜, 작성일이라는 말, 발급하라는 말뿐이다 */
const ONLY_ORDER = new RegExp(`^(?:\\[(?:NAME|AMT)_\\d+\\](?:에게?|한테|께|으?로|[은는이가을를])? ?|작성일(?:자)?[은는을를]? ?:? ?|날짜[은는을를]? ?:? ?|\\(?${DAY_SLOT}\\)?(?:일?자로?|에|으?로| ?날짜로?)? ?)+${ORDER}`, 'u');
const DAY_LABEL = '(?:작성일(?:자)?|날짜)(?:은|는|을|를)? ?:? ?';
const LABELLED = new RegExp(`${DAY_LABEL}$`, 'u');
/** "12월 27일 날짜로", "27일자로" 다음에 그날 끊은 것을 가리키는 말이 오지 않는다 */
const BY_DAY = /^(?:일?자로| ?날짜로|로(?=[.!~ ]*$))(?! ?(?:된|되|돼|적힌|적혀|쓴|끊은|끊었|끊긴|발급[한했된됐]|발행[한했된됐]|나간|찍))/u;
/** "7.5", "10-12", "10-20일"처럼 규격이나 기간일 수도 있는 글 */
const MAYBE_SIZE = /^\d{1,2} ?(?:\. ?\d{1,2}|- ?\d{1,2}(?: ?일)?)$/;

/**
 * 사장님 말(가린 글)에서 앱이 확실히 읽은 작성일. 거래처와 날짜를 하나씩만 말했고, 말 전체가 발급하라는 말뿐이거나 날짜가 발급하라는 말에 바로 붙었거나 그 날짜로 하라고 말했고("12월 27일 날짜로", "작성일 12월 27일"), 지금 발급할 수 있는 날일 때만 낸다.
 * 연도가 없으면 오늘이나 지난 날 가운데 가장 가까운 날이다. 조금이라도 다르게 읽히면 null이다.
 */
export function saidWriteDate(line: string, today: string): string | null {
  const masked = line.replace(LIKE_LAST, '');
  const days = saidDays(masked);
  const [day] = days;
  if (days.length !== 1 || !day || day.m === null || day.d === null || DAY_WORDS.test(masked) || TODAY_WORD.test(masked)) return null;
  if (new Set(masked.match(/\[NAME_\d+\]/g) ?? []).size > 1) return null;
  const before = masked.slice(0, day.start);
  const after = masked.slice(day.end);
  if (OTHER_DAY.test(masked) || MAYBE_SIZE.test(masked.slice(day.start, day.end))) return null;
  if (!ORDERS_ON_DAY.test(after) && !ONLY_ORDER.test(`${before}${DAY_SLOT}${after}`) && !LABELLED.test(before) && !BY_DAY.test(after)) return null;
  return issuableDay(day, today);
}

/** 달과 날을 말한 날짜. 연도가 없으면 오늘이나 지난 날 가운데 가장 가까운 날이다. 지금 발급할 수 없는 날이면 null */
function issuableDay({ y, m, d }: SaidDay, today: string): string | null {
  if (m === null || d === null) return null;
  const ty = Number(today.slice(0, 4));
  const inYear = (year: number) => `${year}-${pad(m)}-${pad(d)}`;
  const date = inYear(y ?? (inYear(ty) > today ? ty - 1 : ty));
  return isIsoDay(date) && ['ok', 'late'].includes(issueDateRule(date, today)) ? date : null;
}

const TO_TODAY = new RegExp(`${DAY_LABEL}오늘|${TODAY_WORD.source}`, 'u');
const ONLY_TODAY = /^(?:네|예|응|음|아니|그냥|그럼)?[ ,]*오늘(?:이요|요|이야|이에요)?[.!~ ]*$/u;
const ON_DAY = /^(?:일?자로?|으?로| ?날짜로?)[ ,]*(?=$|[.!~]|\[AMT_|(?:금액|품목|비고|다시|좀|해|하[고자]|할게|바꿔|바꾸|고쳐|고치|수정|정정|변경|맞춰|끊어|발급 ?(?:해|부탁)|발행 ?(?:해|부탁)|작성해|작성일|날짜|만들어|적어|부탁))/u;
/** 다른 일의 날짜("회의를 12월 26일로")가 아니라 카드의 날짜다 */
const OF_OTHER = /(?<!(?:이거|그거|이건|그건|계산서|카드|발[행급]일자?|일자|\]|거|건))(?:은|는|을|를|이|가) $/u;
/** 날짜 앞뒤에 다른 말이 없다("12월 27일", "아니 12월 27일이요") */
const JUST_DAY = [/^(?:네|예|응|음|아니|그냥|그럼)?[ ,]*$/u, /^(?:이요|요|이야|이에요)?[.!~ ]*$/u] as const;

/**
 * 열린 카드의 작성일을 바꾸라는 말에서 앱이 읽은 날("작성일 오늘로 바꿔줘", "날짜를 12월 26일로 하고 400원으로"). 오늘은 모델이 따로 넘길 길이 없어 늘 여기서 읽는다.
 * asked는 앱이 막 작성일을 물었는가다. 날이나 거래처를 둘 말했거나 마다했거나 돈이 오간 날일 수 있으면 null이다.
 */
export function saidEditDay(line: string, today: string, asked: boolean): string | null {
  const masked = line.replace(LIKE_LAST, '');
  const days = saidDays(masked);
  if (OTHER_DAY.test(masked) || DAY_WORDS.test(masked) || days.length > 1 || (masked.match(/\[NAME_\d+\]/g) ?? []).length > 1 || /말고|아니[라고]|빼고/u.test(masked)) return null;
  if (TO_TODAY.test(masked) || (asked && ONLY_TODAY.test(masked))) return days.length ? null : today;
  const [day] = days;
  if (!day) return null;
  const [before, after] = [masked.slice(0, day.start), masked.slice(day.end)];
  const sized = MAYBE_SIZE.test(masked.slice(day.start, day.end));
  const target = LABELLED.test(before) || (!sized && ((ON_DAY.test(after) && !OF_OTHER.test(before)) || (JUST_DAY[0].test(before) && JUST_DAY[1].test(after))));
  return target || asked ? issuableDay(day, today) : null;
}

/**
 * 작성일자 규칙(ADR-049 결정 2). ok: 받는다. late: 받되 기한 경과 한 줄(국세청 안내 기준, 막지 않음, 2026-11-17 결정).
 * future: 받지 않는다. past_period: 그 날이 든 과세기간의 확정신고기한(1기 7월 25일, 2기 다음 해 1월 25일)이 지났다. 실화면 확인 전까지 받지 않는다.
 * 발급기한과 확정신고기한이 토요일, 일요일, 공휴일이면 그다음 날이 기한이다(국세기본법 5조, 리포트 신고 기한과 같은 dueDay).
 */
export type IssueDateRule = 'ok' | 'late' | 'future' | 'past_period';
export function issueDateRule(date: string, today: string): IssueDateRule {
  if (date > today) return 'future';
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  const filing = m <= 6 ? dueDay(y, 7, 25) : dueDay(y + 1, 1, 25);
  if (today > filing) return 'past_period';
  return today > issueDeadline(date.slice(0, 7)) ? 'late' : 'ok';
}

export function issueDeadline(month: string): string {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  return m === 12 ? dueDay(y + 1, 1, 10) : dueDay(y, m + 1, 10);
}

/** 수량 인자 → 양의 정수. 소수·0·모양이 틀리면 null(1단계는 정수만, ADR-049 결정 6). */
export function parseQuantity(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const t = String(v).replace(/[\s,]/g, '').replace(/(개|건|kg|g|ea|박스|box|병|장|대|회|시간|명|식|세트|set)$/i, '');
  if (!/^\d{1,9}$/.test(t)) return null;
  const n = Number(t);
  return n > 0 ? n : null;
}

/** 수량 × 단가 → 공급가액(정수 곱, 상한 넘으면 null). */
export function lineSupply(quantity: number, unitPrice: number): number | null {
  const v = quantity * unitPrice;
  return Number.isSafeInteger(v) && v > 0 && v <= LINE_SUPPLY_MAX ? v : null;
}

/** 화면 날짜 "10월 31일"(연도가 오늘과 다르면 "2025년 12월 31일") */
export function shortDate(date: string, today: string): string {
  const s = `${Number(date.slice(5, 7))}월 ${Number(date.slice(8, 10))}일`;
  return date.slice(0, 4) === today.slice(0, 4) ? s : `${Number(date.slice(0, 4))}년 ${s}`;
}
