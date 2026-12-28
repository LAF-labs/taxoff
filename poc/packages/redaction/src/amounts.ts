import { AMOUNT_COUNTER, AMOUNT_TAIL, BARE_END, COUNTER_END, WON, WON_END, dateSpans, type Span } from './entities.ts';
import { normalizeForRedaction } from './normalize.ts';

const DIGIT: Record<string, number> = { 영: 0, 공: 0, 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 륙: 6, 칠: 7, 팔: 8, 구: 9 };
const SMALL: Record<string, number> = { 십: 10, 백: 100, 천: 1000 };
const BIG: Record<string, number> = { 만: 1e4, 억: 1e8, 조: 1e12 };
const DIGIT_WORDS = '영공일이삼사오육륙칠팔구';
const WORDS = `${DIGIT_WORDS}십백천만억조`;
const FIGURE = '\\d[\\d,.]*\\d|\\d';

/** "이 백만원"(이 돈인지 200만인지), "칠 백만원"(칠 값인지 700만인지), "십일 만원"(날짜인지 11만인지), "12 백만원"(12번지 뒤 백만원인지 1,200만인지)은 어느 쪽인지 알 수 없다 */
const TWO_READINGS = /^(?:[이칠]|[이삼]?십일) (?=[십백천만억])|^\d[\d,]+ [십백천]/u;

/** "12.5 백만원"(12월 5일에 100만인지 1,250만인지) */
const DATE_OR_FIGURE = /^(?:0?[1-9]|1[0-2])\.(?:0?[1-9]|[12]\d|3[01]) [십백천]/u;

/** "40만 백 포장", "50만 2026 캘린더"처럼 원 없이 띄어 쓴 끝수는 다음 낱말의 수일 수 있다 */
const LOOSE_END = /[만억조].* .*(?<!원|krw)$/iu;

/** 숫자 묶음을 읽는다. unit은 바로 뒤의 단위다. "12.5300만"(12.5와 300만), "1205300만"처럼 날짜가 붙었을 수 있는 수는 읽지 않는다 */
function figure(raw: string, unit: string | undefined): number | null {
  const unitNext = unit !== undefined;
  if (/^\d+$/.test(raw)) return unitNext && raw.length > (unit in BIG ? 5 : 3) ? null : Number(raw);
  if (unitNext && (unit in BIG ? /\.\d{3,}$/ : /\.\d{2,}$/).test(raw)) return null;
  if (/\.\d+,/.test(raw)) return null;
  if (/^\d{1,3}(?:,\d{3})+$/.test(raw)) return Number(raw.replace(/,/g, ''));
  if (/^\d{1,3}(?:[.,]\d{3})+$/.test(raw)) return unitNext ? null : Number(raw.replace(/[.,]/g, ''));
  return unitNext && /^(?:\d+|\d{1,3}(?:,\d{3})+)\.\d+$/.test(raw) ? Number(raw.replace(/,/g, '')) : null;
}

/**
 * 금액 글("110만원", "백20만 5천원", "1,100,000원", "1억 2천", "삼백삼십만원")을 원 단위 정수로 읽는다. 한 가지로 읽히지 않으면 null이고, 부르는 쪽이 얼마인지 묻는다.
 * 억 뒤에 만 없이 남은 수는 만 단위로, 조 뒤에 억 없이 남은 수는 억 단위로 읽는다("1억 2천" = 1억 2천만, 말로 쓰는 금액).
 */
export function readAmount(raw: string): number | null {
  const whole = normalizeForRedaction(raw).replace(/\s+/g, ' ').trim();
  const n = TWO_READINGS.test(whole) || DATE_OR_FIGURE.test(whole) ? null : valueOf(whole);
  return n !== null && LOOSE_END.test(whole) && n % (whole.includes('만') ? 1e3 : 1e6) !== 0 ? null : n;
}

const IN_NUMBER = new RegExp(`[\\d,.${WORDS}]`, 'u');
const ENDS_IN_WON = new RegExp(`^${WON_END}`, 'u');
/** 이 구간이 한 금액의 가운데 토막인가("이천사백만원" 안의 "천사", "3650만원" 안의 "365"). 그러면 상호가 아니다 */
export function insideAmount(t: string, start: number, end: number): boolean {
  if (![...t.slice(start, end)].every((c) => c === ' ' || IN_NUMBER.test(c))) return false;
  let [a, b] = [start, end];
  while (a > 0 && IN_NUMBER.test(t[a - 1]!)) a--;
  while (b < t.length && IN_NUMBER.test(t[b]!)) b++;
  while (a < start && /[,.]/.test(t[a]!)) a++;
  while (b > end && /[,.]/.test(t[b - 1]!)) b--;
  return (b - a > end - start || ENDS_IN_WON.test(t.slice(b))) && valueOf(`${t.slice(a, b)}원`) !== null;
}

function valueOf(whole: string): number | null {
  const won = /원$/.test(whole);
  const said = whole
    .replace(/^(?:krw|₩) ?| ?(?:원|krw)$/giu, '')
    .replace(/(?<=[만억])이$/u, '')
    .replace(/^\d{1,3}(?: \d{3})*(?: 000|(?<= \d{3}) \d{3})$|^\d{1,4} 0000$/, (v) => v.replace(/ /g, ''));
  const atoms = said.match(new RegExp(`${FIGURE}|[${WORDS}]`, 'gu')) ?? [];
  if (!atoms.length || atoms.join('') !== said.replace(/ /g, '')) return null;
  let total = 0;
  let section = 0;
  let num: number | null = null;
  let below = Infinity;
  let bigBelow = Infinity;
  for (const [i, x] of atoms.entries()) {
    const small = SMALL[x];
    const big = BIG[x];
    if (small !== undefined) {
      const part: number = (num ?? 1) * small;
      const next = atoms[i + 1];
      if (part === 0 || part >= below || (x === '십' && (num ?? 1) >= 10)) return null;
      if (atoms[i - 1]?.includes('.') && next !== undefined && !(next in BIG)) return null;
      section += part;
      below = small;
      num = null;
    } else if (big !== undefined) {
      if (num === 0 || (num ?? 0) >= below) return null;
      const part: number = (section + (num ?? 0) || 1) * big;
      if (part >= bigBelow || (atoms[i - 1]?.includes('.') && i + 1 < atoms.length)) return null;
      total += part;
      section = 0;
      num = null;
      below = Infinity;
      bigBelow = big;
    } else {
      if (num !== null) return null;
      const next = atoms[i + 1];
      num = DIGIT[x] ?? figure(x, next !== undefined && (next in SMALL || next in BIG) ? next : undefined);
      if (num === null) return null;
    }
  }
  if ((num ?? 0) >= below) return null;
  let tail = section + (num ?? 0);
  if (tail && bigBelow !== Infinity && !won && tail < (section === 0 ? 1000 : 100)) return null;
  if (tail && bigBelow > BIG['만']! && bigBelow !== Infinity && !(won && atoms.at(-1)!.includes(','))) {
    if (won) return null;
    tail *= bigBelow / 1e4;
  }
  if (tail >= bigBelow) return null;
  total += tail;
  const n = Math.round(total);
  return n > 0 && n <= Number.MAX_SAFE_INTEGER && Math.abs(n - total) <= 1e-6 * total ? n : null;
}

const RUN = new RegExp(`(?:${FIGURE}|[${WORDS}])(?: ?(?:${FIGURE}|[${WORDS}]))*(?:${WON})?`, 'gu');
const COUNTER = `(?:${AMOUNT_COUNTER}|(?:박스|세트|매|병|통|포|롤|톤|호|층)(?=$|[^가-힣]|${AMOUNT_TAIL}))`;
const COUNTED = new RegExp(`(?<![\\d,.])(?:\\d{1,3}|(?<![만억])\\d+|[${WORDS}]+) ?${COUNTER}`, 'gu');
/** "3만 5000 박스", "삼십만 오천 장"(35,000원인 박스인지 3만원에 5000박스인지) */
const COUNT_OR_END = new RegExp(`(?<=[만억] )(?:\\d{4}|\\d{1,2},\\d{3}|[일이삼사오육칠팔구십백천]+) ${COUNTER}`, 'gu');
const LATIN_UNIT = '(?:ea|pcs?|sets?|box|rolls?|[cmk]?m[23]?|[mk]?g|t(?:on)?|m?l|cc|kwh?|[kmgt]b|p)(?![a-z\\d])';
/** 수를 센 말. 건과 가구는 그 금액의 거래나 물건일 수 있어 뺀다. 조사가 붙어 다른 낱말이 되는 말(대가, 회로, 통로, 포도, 매도)은 조사 없이 끝나야 한다 */
const COUNT_UNIT = `(?:(?:개|장|명|권|마리|세대|시간|개월|년|km|킬로|미터|박스|세트)${COUNTER_END}|(?:회|번|곳|대|평|분|매|병|통|포|롤|톤|호|층)${BARE_END}|개(?:소|사|국|입|들이)|년(?:차|치|식)|회(?:차|분)|(?:명|개월|시간)(?:분|치)|평형)`;
const SPACED_UNIT = '(?:개|장|명|권|대|평|매|병|통|롤|톤|마리|세대|시간|개월|박스|세트)(?![가-힣])';
/** 센 수("볼펜 50만 1,000개", "의자 백이십 개", "1,000cc")는 금액이 아니다. 십만이 넘으면 금액으로 본다("A상사 550,000세트") */
const COUNT_FIGURE = new RegExp(`(?<![\\d,.])\\d{1,3}(?:,\\d{3})+(?:${COUNT_UNIT}|${LATIN_UNIT})|(?<![만억조] )(?:(?<![\\d,.만억조])(?:\\d{1,3}(?:,\\d{3})+|\\d{4,})|(?<![가-힣\\d])(?<!\\d )[일이삼사오육칠팔구십백천만]{2,})(?:${COUNT_UNIT}| (?<spaced>${SPACED_UNIT}))`, 'giu');
const COUNT_MAX = 100_000;
const LEADING_FIGURE = /^(?:[\d,]+|[일이삼사오육칠팔구십백천만]+)/u;
const DAY = /(?<!\d|\d[.,](?=\d{3}(?!\d)))(?:(?:19|20)\d{2} ?년|\d{1,3} ?(?:년|월|일(?!\d)))|(?<![가-힣\d])(?:[영공일이삼사오육칠팔구십백천]{1,7}년|(?:십[일이]?|[일이삼사오육칠팔구])월|[이삼]?십[일이삼사오육칠팔구]일|[이삼]?십일(?=자|부로| [\d일이삼사오육칠팔구]))/gu;
/** 금액과 띄어 쓴 날짜("12/5 300만원", "26.12.5 백만원"). "12.5 백만원"처럼 점 하나로 붙여 쓴 것은 12.5백만일 수도 있어 빼고, "10-20 만원"처럼 단위가 이어지는 수도 뺀다 */
const SHORT_DATE = /(?<![A-Za-z\d./,-])(?<![\d./,-] )(?:(?:\d{4}|\d{2}) ?([./-]) ?(?:0?[1-9]|1[0-2]) ?\1|(?:0?[1-9]|1[0-2])(?:[/-]|\. ?(?=\d{1,2} \d)|\. )) ?(?:0?[1-9]|[12]\d|3[01])\.?(?= )(?! ?(?:[만억조원]|[십백천]+원))/gu;
/** 날짜나 범위에 붙어 어디부터 금액인지 알 수 없는 앞 수와, 단위 없이 말한 보증금("12/5300만원", "10~20만원", "300에 30만원") */
const GLUED_BEFORE = /(?<![A-Za-z\d.,/:*#~-])(?<![\d.,/:*#~-] )(?:(?:\d{1,4} ?[/~+-] ?|\d{1,4}\. ?\d{1,2}\. ?)+|\d{1,4}에 )$/u;
/** "12. 5300만원"(12월 5일에 300만인지 5,300만인지), "12. 5.3백만원"(12월 5일에 3백만인지 5.3백만인지) */
const MONTH_BEFORE = /(?<![\p{L}\d.,])(?:0?[1-9]|1[0-2])\. ?$/u;
const GLUED_MAX = 24;
/** 금액과 함께 여섯 자리나 여덟 자리로 쓴 날짜("251205 300만원", "20261205 300만원") */
const DAY_NUMBER = /(?<!\d)(?:20\d|2)\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?= [\d일이삼사오육칠팔구십백천만억]|$|일(?:자|에| |$))/gu;
const DAY_FIGURE = /^(?:19|20)?\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/;
/** 계산서를 끊을 수 있는 해(2020년대)의 날짜. 그보다 이른 날짜는 생년월일일 수 있다 */
const ISSUE_DAY = /^(?:202|2\d{5}$)/;
/** 금액이라고 분명히 쓴 글(단위, 쉼표, 끝의 000) */
const CLEAR_AMOUNT = /[십백천만억조원,]|000$/u;
const [WHO, MONEY, HIDDEN, UNREAD] = ['\uE000', '\uE001', '\uE002', '\uE003'];
const JOSA = '(?:원|에게?|한테|께|으?로|[은는이가을를도만]|이?랑|하고|짜리)?';
const DAY_LABEL = '(?<![가-힣])(?:작성일자?|발급일자?|발행일자?|거래일자?|날짜|일자|(?:세금)?계산서)[은는이가을를로]?:?';
const DAY_BEFORE = new RegExp(`(?:^|^사용자:|[${WHO}${MONEY}]${JOSA}|${DAY_LABEL})$`, 'u');
const DAY_AFTER = new RegExp(`^(?:일자?| 자|자)?(?:에|으?로|부터|까지|[은는]|거|꺼|분)?(?:$|[ ),.!?])(?![ /.,-]*[\\d${HIDDEN}${UNREAD}])`, 'u');
/** "300만원에서 251205로", "300만원 말고 251205로"처럼 앞 금액을 대신하는 수는 금액이다 */
const INSTEAD_BEFORE = new RegExp(`${MONEY}(?:에서| ?말고| ?아니고| ?아니라| ?대신)$`, 'u');
const CHANGED_BEFORE = new RegExp(`${MONEY}[을를]?$`, 'u');
const CHANGED_AFTER = /^으?로 ?(?:바꿔|바꾸|고쳐|고치|수정|변경|정정)/u;
const MONEY_LABEL = /(?:금액|공급가액?|합계|총액?|총합|단가|세액|부가세|대금|잔금|가격|보증금|월세|요금|[가-힣](?:비|료|값))[은는이가을를도만]?:?$/u;
/** 이 말이 이번 말이나 바로 앞 말에 있으면 맨숫자를 날짜로 두지 않는다 */
const PRIVATE_LABEL = /주민|생년|생일|출생|계좌|통장|입금처|비밀|비번|패스워드|암호|(?<![a-z])(?:pin|pw)(?![a-z])|핀 ?번호|전화|휴대|핸드폰|연락처|팩스|인증|사업자|법인|여권|면허|번호|앞자리|뒷자리|끝자리/iu;
/** 가리는 수에 붙은 다른 숫자 묶음("110 251205", "251205 1234")은 함께 가린다 */
const DIGITS_BEFORE = /(?<![\d.,])(?:\d{2,}[ -]+)+$/u;
const DIGITS_AFTER = /^(?:[ -]+\d{2,}(?![\d.,]|[^\d\s]))+/u;
const GLUED_DAY = /(?<!\d)(?:19|20)?\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?!\d)(?:[-/,.]\d[\d*]*)*/gu;
const OWNER_LINE = /^사용자: .*$/gmu;
const TAX_ONLY = new RegExp(`(?:세액|부가세|vat)[은는이가]? ?${MONEY}+`, 'giu');
const COUNT_LABEL = /(?:수량|개수|갯수|번호|규격|호수)[은는이가을를]? ?$/u;
/** 바로 뒤에 붙여 쓴 금액의 첫 글자가 앞말에 속하지 않는 말끝("금액은삼백만원", "총백만원") */
const CLEAR_END = /(?:[은는을를에로께님총]|한테|금액|합계|보증금|월세|단가|공급가|대금|잔금)$/u;
const ENDS = new RegExp(`^(?:$|[^\\p{L}\\d/:~*%-]|${AMOUNT_TAIL})`, 'u');
const NOT_FIGURE = /^(?:구조|사조|조|[영공][십백천만억].*)$/u;
const CURRENCY = /^(?:krw|₩|x)|krw$/iu;
const HAS_UNIT = /[십백천만억조]/u;

/** 만·천 뒤에 점이나 쉼표를 찍고 붙여 쓴 나머지("3만.5천원"). 한 금액인지 두 금액인지 알 수 없어 읽을 수 없는 한 구간으로 둔다 */
const SPLIT_BY_MARK = new RegExp(`^[.,·]([\\d${WORDS}](?:[,.]?[\\d${WORDS}])*(?: ?원)?)(?![\\d가-힣]|[.,]\\d)|^[.,·]([\\d${WORDS}](?:[,.]?[\\d${WORDS}])*원)`, 'u');

/** 한 금액이 띄어 쓴 낱말로 나뉠 수 있는 가장 큰 수(천백십 자리마다 두 낱말씩 네 묶음) */
const WORDS_MAX = 32;

interface Word {
  start: number;
  end: number;
}

/** 거래처 바로 뒤에 띄어 쓴 수는 센 수가 아니라 금액이다("A상사 50,000 박스 제작") */
const AFTER_NAME = new RegExp(`^${JOSA}[ ,:]*$`, 'u');
const AFTER_TOKEN = new RegExp(`\\[NAME_\\d+\\]${JOSA}[ ,:]*$`, 'u');

/** 금액으로 가린 구간을 앞뒤에 붙거나 한 칸 띄운 수까지 넓힌다. 한 금액으로 읽히면 한 구간으로 잇고, 두 금액이면 나눠 두고, 알 수 없으면 읽을 수 없는 한 구간으로 둔다 */
export function wholeAmounts(t: string, spans: readonly Span[], isListed: (start: number, token?: string) => boolean = () => true): Span[] {
  const afterName = (at: number) => spans.some((s) => s.kind === 'NAME' && s.end <= at && AFTER_NAME.test(t.slice(s.end, at))) || AFTER_TOKEN.test(t.slice(0, at));
  const counts = [...t.matchAll(COUNT_FIGURE)].filter((m) => (valueOf(LEADING_FIGURE.exec(m[0])![0]) ?? Infinity) < COUNT_MAX && !(m.groups!.spaced && afterName(m.index))).map((m) => [m.index, m.index + m[0].length] as const);
  const isMoney = (s: Span) => s.kind === 'AMT' && !counts.some(([a, b]) => a <= s.start && s.end <= b);
  const money = spans.filter(isMoney);
  if (!money.length) return spans.filter((s) => s.kind !== 'AMT');
  const seeded = (a: number, b: number) => money.some((s) => s.start < b && s.end > a);
  const chars = t.split('');
  const wall = (a: number, b: number) => chars.fill('\n', a, b);
  for (const s of spans) if (s.kind !== 'AMT') wall(s.start, s.end);
  for (const [a, b] of dateSpans(t)) wall(a, b);
  for (const m of t.matchAll(SHORT_DATE)) wall(m.index, m.index + m[0].length);
  for (const m of t.matchAll(DAY_NUMBER)) wall(m.index, m.index + m[0].length);
  for (const m of t.matchAll(DAY)) wall(m.index, m.index + m[0].length);
  for (const [a, b] of counts) wall(a, b);
  const unsure = [...t.matchAll(COUNT_OR_END)].map((m) => [m.index, m.index + m[0].length] as const);
  for (const m of t.matchAll(COUNTED)) if (!seeded(m.index, m.index + m[0].length) && !unsure.some(([a]) => a === m.index)) wall(m.index, m.index + m[0].length);
  const text = chars.join('');
  const found: Word[] = [];
  for (const run of text.matchAll(RUN)) {
    const end = run.index + run[0].length;
    if (!seeded(run.index, end)) continue;
    found.push(...amountsIn(text, wordsOf(run[0], run.index), seeded));
  }
  const touches = (a: Word, b: Word) => a.start < b.end && a.end > b.start;
  const kept = money.filter((s) => !found.some((f) => touches(s, f)));
  const whole = found.map((f) => {
    const sign = money.find((s) => touches(s, f) && CURRENCY.test(t.slice(s.start, s.end)));
    const before = text.slice(Math.max(0, f.start - GLUED_MAX), f.start);
    const glued = (GLUED_BEFORE.exec(before) ?? (/^(?:\d{4}|\d{1,2}\.\d)/.test(t.slice(f.start, f.end)) ? MONTH_BEFORE.exec(before) : null))?.[0].length ?? 0;
    return { start: Math.min(f.start - glued, sign?.start ?? f.start), end: Math.max(f.end, sign?.end ?? 0, unsure.find(([a]) => f.start < a && a < f.end)?.[1] ?? 0), kind: 'AMT' as const };
  });
  const all = [...kept, ...whole].map((s) => ({ ...s })).sort((a, b) => a.start - b.start);
  for (const s of all) {
    const rest = /[만억천백]$/u.test(t.slice(s.start, s.end)) ? SPLIT_BY_MARK.exec(text.slice(s.end))?.slice(1).find((x) => x) : undefined;
    if (rest && valueOf(t.slice(s.start, s.end) + rest) !== null) s.end += rest.length + 1;
  }
  const joined = all.filter((s, i) => !all.slice(0, i).some((o) => s.start < o.end));
  return [...spans.filter((s) => s.kind !== 'AMT'), ...datesOut(t, spans.filter((s) => s.kind !== 'AMT'), joined, isListed)];
}

/**
 * 분명한 금액과 한 줄에 있는 날짜 모양 수를 가른다. 앞에 아무 말이 없거나 장부 거래처, 금액, 날짜를 부르는 말이 오고, 이번 말과 바로 앞 말에 생년월일이나 계좌 같은 말이 없을 때만 날짜로 보고 그대로 둔다.
 * "공급가 251205"처럼 금액을 부르는 말이 앞에 오거나, 다른 금액이 이 수의 세액이나 합계로 맞아떨어지면 금액이다. 나머지("생년월일 251205", "신한 110 251205")는 무슨 수인지 모르므로 금액으로 쓸 수 없는 토큰으로 가린다.
 */
function datesOut(t: string, others: readonly Span[], amounts: readonly Span[], isListed: (start: number, token?: string) => boolean): Span[] {
  const said = (s: Span) => t.slice(s.start, s.end);
  const days = amounts.filter((s) => DAY_FIGURE.test(said(s)));
  if (!days.length) return [...amounts];
  const chars = t.split('');
  const put = (a: number, b: number, mark: string) => chars.fill(mark, a, b);
  for (const m of t.matchAll(/\[([A-Z]+)_\d+\]/g)) put(m.index, m.index + m[0].length, m[1] === 'NAME' && isListed(m.index, m[0]) ? WHO : m[1] === 'AMT' ? MONEY : HIDDEN);
  for (const s of others) put(s.start, s.end, s.kind === 'NAME' && isListed(s.start) ? WHO : HIDDEN);
  for (const s of amounts) if (!DAY_FIGURE.test(said(s)) && CLEAR_AMOUNT.test(said(s))) put(s.start, s.end, readAmount(said(s)) === null ? UNREAD : MONEY);
  const text = chars.join('');
  const values = amounts.map((s) => (days.includes(s) ? null : readAmount(said(s))));
  return amounts.flatMap((s): Span[] => {
    if (!days.includes(s)) return [s];
    const from = t.lastIndexOf('\n', s.start) + 1;
    const line = text.slice(from, `${t}\n`.indexOf('\n', s.end)).replace(TAX_ONLY, ' ');
    if (!line.includes(MONEY) && !line.includes(UNREAD)) return [s];
    const before = text.slice(from, s.start).replace(/[ ,(]+$/, '');
    const after = text.slice(s.end);
    const n = Number(said(s));
    if (values.some((v) => v !== null && (Math.abs(v - n / 10) <= 1 || Math.abs(v - n * 1.1) <= 1))) return [s];
    if (MONEY_LABEL.test(before) || INSTEAD_BEFORE.test(before) || (CHANGED_BEFORE.test(before) && CHANGED_AFTER.test(after))) return [s];
    const isDay = ISSUE_DAY.test(said(s)) && DAY_BEFORE.test(before) && DAY_AFTER.test(after) && !saidPrivate(t, from);
    return isDay ? [] : [{ start: s.start - (DIGITS_BEFORE.exec(text.slice(from, s.start))?.[0].length ?? 0), end: s.end + (DIGITS_AFTER.exec(after)?.[0].length ?? 0), kind: 'ACCT' }];
  });
}

/** 이 줄이나 사장님의 바로 앞 말에 생년월일이나 계좌 같은 말이 있는가 */
function saidPrivate(t: string, from: number): boolean {
  const before = [...t.slice(0, from).matchAll(OWNER_LINE)].at(-1)?.[0] ?? '';
  return PRIVATE_LABEL.test(before) || PRIVATE_LABEL.test(t.slice(from, `${t}\n`.indexOf('\n', from)));
}

/** 생년월일이나 계좌 같은 말과 함께 쓴 날짜 모양 수("주민번호/251205", "251205-3 주민번호야"). 대화에서만 쓴다 */
export function privateDays(t: string): Span[] {
  const context = /^사용자: /mu.test(t);
  return [...t.matchAll(GLUED_DAY)].flatMap((m): Span[] => {
    const from = t.lastIndexOf('\n', m.index) + 1;
    return (!context || t.startsWith('사용자: ', from)) && saidPrivate(t, from) ? [{ start: m.index, end: m.index + m[0].length, kind: 'ACCT' }] : [];
  });
}

function wordsOf(run: string, at: number): Word[] {
  const words = [...run.matchAll(/[^ ]+/g)].map((m) => ({ start: at + m.index, end: at + m.index + m[0].length }));
  const won = words.length > 1 && run.endsWith(' 원') ? words.pop() : undefined;
  if (won) words.at(-1)!.end = won.end;
  return words;
}

function amountsIn(text: string, words: Word[], seeded: (a: number, b: number) => boolean): Word[] {
  const isSeed = (w: Word) => seeded(w.start, w.end);
  const str = (w: Word) => text.slice(w.start, w.end);
  const first = words[0]!;
  if (/(?:[\p{L}\p{N}]|\d[/:~*+-])$/u.test(text.slice(Math.max(0, first.start - 2), first.start))) {
    if (!isSeed(first)) words.shift();
    else words[0] = unglue(text, first);
  }
  const last = words.at(-1)!;
  if (!isSeed(last) && !str(last).endsWith('원') && !(/\d$|[십백천만억조]/u.test(str(last)) && ENDS.test(text.slice(last.end)))) words.pop();
  if (/[만억][만이]$/u.test(str(words.at(-1)!))) words.at(-1)!.end--;
  while (words.length > 1 && NOT_FIGURE.test(str(words[0]!))) words.shift();
  const out: Word[] = [];
  let open: Word | null = null;
  for (let i = 0; i < words.length; ) {
    let n = Math.min(WORDS_MAX, words.length - i);
    while (i + n < words.length && seedAcross(words, i + n)) n++;
    const piece = () => ({ start: words[i]!.start, end: words[i + n - 1]!.end });
    while (n > 1 && valueOf(str(piece())) === null && !seedAcross(words, i + n - 1)) n--;
    const p: Word = open ? { start: open.start, end: piece().end } : piece();
    i += n;
    if (isSeed(p)) {
      out.push(p);
      open = null;
    } else open = partOfNext(text, p, words[i]) ? p : null;
    if (!isSeed(p) && !open && out.length && i >= words.length && partOfLast(str(out.at(-1)!), str(p))) out.at(-1)!.end = p.end;
  }
  return out;

  function seedAcross(ws: Word[], k: number): boolean {
    const cut = ws[k]!.start;
    return seeded(cut - 1, cut) && seeded(cut, cut + 1);
  }
  function partOfLast(before: string, s: string): boolean {
    return /[십백천만억조]$/u.test(before) && (HAS_UNIT.test(s) || /^\d{1,3}$/.test(s));
  }
  function partOfNext(all: string, p: Word, next: Word | undefined): boolean {
    if (!next) return false;
    const s = str(p);
    if (HAS_UNIT.test(s)) return true;
    return /^\d{1,3}$/.test(s) && !COUNT_LABEL.test(all.slice(0, p.start));
  }
}

function unglue(text: string, w: Word): Word {
  if (/^\d/.test(text.slice(w.start))) return w;
  const before = text.slice(0, w.start);
  const josa = new RegExp(`^[${DIGIT_WORDS}]+(?=\\d)`, 'u').exec(text.slice(w.start, w.end))?.[0];
  if (josa) return { start: w.start + josa.length, end: w.end };
  if (!/[가-힣]$/u.test(before) || (CLEAR_END.test(before) && text[w.start] !== '이')) return w;
  return CLEAR_END.test(before) && /[은는을를에로께님총]$/u.test(before) ? w : { start: w.start - 1, end: w.end };
}
