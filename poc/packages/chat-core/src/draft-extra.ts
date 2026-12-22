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

const MONTH_DAY = /(?<![\d./,-])(?:(\d{4}|\d{2}) ?[-./년] ?)?(1[0-2]|0?[1-9]) ?(?:월 ?|[-./] ?)(3[01]|[12]\d|0?[1-9])(?![\d./,-]*\d|[십백천만억원%개]| ?[만억원%개])/gu;
const DAY_DIGITS = /(?<!\d)((?:20)?2\d)(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d| ?[원만억])/gu;
const AS_DATE = '(?=자|로|으로|에|날| ?(?:거|꺼|날짜|계산서|세금)| ?(?:\\[AMT_|\\d)|$)';
const DAY_ONLY = new RegExp(`(?<![\\d./,-]|월 ?|\\d )(3[01]|[12]\\d|0?[1-9]) ?일${AS_DATE}`, 'gu');
const DAY_WORDS = new RegExp(`(?:어제|그제|그저께|내일|모레|말일|(?:지난|저번|다음) ?달 ?(?:말|초))${AS_DATE}|(?:십[일이]?|[일이삼사오육칠팔구]|시|유)월 ?[일이삼사오육칠팔구십]+일`, 'u');

/** 사장님 말에 오늘이 아닌 날짜가 있는가("12/5", "12월 5일", "251205", "5일자", "어제 날짜"). 작성일을 못 정하는 폰이 오늘 날짜로 만들었다고 알릴 때 쓴다. */
export function saidOtherDay(text: string, today: string): boolean {
  const [ty, tm, td] = today.split('-').map(Number) as [number, number, number];
  const other = (y: string | undefined, m: number, d: number) => (y !== undefined && Number(y) % 100 !== ty % 100) || m !== tm || d !== td;
  return (
    DAY_WORDS.test(text) ||
    [MONTH_DAY, DAY_DIGITS].some((re) => [...text.matchAll(re)].some((m) => other(m[1], Number(m[2]), Number(m[3])))) ||
    [...text.matchAll(DAY_ONLY)].some((m) => Number(m[1]) !== td)
  );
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
