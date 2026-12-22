import { AMOUNT_COUNTER, AMOUNT_TAIL, dateSpans, type Span } from './entities.ts';
import { normalizeForRedaction } from './normalize.ts';

const DIGIT: Record<string, number> = { 영: 0, 공: 0, 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 륙: 6, 칠: 7, 팔: 8, 구: 9 };
const SMALL: Record<string, number> = { 십: 10, 백: 100, 천: 1000 };
const BIG: Record<string, number> = { 만: 1e4, 억: 1e8, 조: 1e12 };
const DIGIT_WORDS = '영공일이삼사오육륙칠팔구';
const WORDS = `${DIGIT_WORDS}십백천만억조`;
const FIGURE = '\\d[\\d,.]*\\d|\\d';

/** "이 백만원"(이 돈인지 200만인지), "십일 만원"(날짜인지 11만인지)은 어느 쪽인지 알 수 없다 */
const TWO_READINGS = /^(?:이|[이삼]?십일) (?=[십백천만억])/u;

function figure(raw: string, unitNext: boolean): number | null {
  if (/^\d+$/.test(raw)) return Number(raw);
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
  return TWO_READINGS.test(whole) ? null : valueOf(whole);
}

function valueOf(whole: string): number | null {
  const won = /원$/.test(whole);
  const said = whole
    .replace(/^(?:krw|₩) ?| ?(?:원|krw)$/giu, '')
    .replace(/(?<=[만억])이$/u, '')
    .replace(/^\d{1,3}(?: \d{3})+$|^\d{1,4} \d{4}$/, (v) => v.replace(/ /g, ''));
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
      if (part === 0 || part >= below || (x === '십' && (num ?? 1) >= 10)) return null;
      section += part;
      below = small;
      num = null;
    } else if (big !== undefined) {
      if (num === 0 || (num ?? 0) >= below) return null;
      const part: number = (section + (num ?? 0) || 1) * big;
      if (part >= bigBelow) return null;
      total += part;
      section = 0;
      num = null;
      below = Infinity;
      bigBelow = big;
    } else {
      if (num !== null) return null;
      const next = atoms[i + 1];
      num = DIGIT[x] ?? figure(x, next !== undefined && (next in SMALL || next in BIG));
      if (num === null) return null;
    }
  }
  if ((num ?? 0) >= below) return null;
  let tail = section + (num ?? 0);
  if (tail && bigBelow === BIG['만'] && !won && section === 0 && tail < 1000) return null;
  if (tail && bigBelow > BIG['만']! && bigBelow !== Infinity && !(won && atoms.at(-1)!.includes(','))) {
    if (won) return null;
    tail *= bigBelow / 1e4;
  }
  if (tail >= bigBelow) return null;
  total += tail;
  const n = Math.round(total);
  return n > 0 && n <= Number.MAX_SAFE_INTEGER && Math.abs(n - total) <= 1e-6 * total ? n : null;
}

const RUN = new RegExp(`(?:${FIGURE}|[${WORDS}])(?: ?(?:${FIGURE}|[${WORDS}]))*(?: ?원)?`, 'gu');
const COUNTED = new RegExp(`(?<![\\d,.])(?:\\d+|[${WORDS}]+) ?(?:${AMOUNT_COUNTER}|(?:박스|세트|매|병|통|포|롤|톤|호|층)(?:$|[^가-힣]|${AMOUNT_TAIL}))`, 'gu');
const DAY = /(?<!\d)\d{1,4} ?(?:년|월|일(?!\d))|(?<![가-힣\d])[이삼]?십[일이삼사오육칠팔구]일(?= )|(?<![가-힣\d])[이삼]?십일(?= [\d일이삼사오육칠팔구])/gu;
const COUNT_LABEL = /(?:수량|개수|갯수|번호|규격|호수)[은는이가을를]? ?$/u;
/** 바로 뒤에 붙여 쓴 금액의 첫 글자가 앞말에 속하지 않는 말끝("금액은삼백만원", "총백만원") */
const CLEAR_END = /(?:[은는을를에로도께님총]|한테|금액|합계|보증금|월세|단가|공급가|대금|잔금)$/u;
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

/** 금액으로 가린 구간을 앞뒤에 붙거나 한 칸 띄운 수까지 넓힌다. 한 금액으로 읽히면 한 구간으로 잇고, 두 금액이면 나눠 두고, 알 수 없으면 읽을 수 없는 한 구간으로 둔다 */
export function wholeAmounts(t: string, spans: readonly Span[]): Span[] {
  const money = spans.filter((s) => s.kind === 'AMT');
  if (!money.length) return [...spans];
  const seeded = (a: number, b: number) => money.some((s) => s.start < b && s.end > a);
  const chars = t.split('');
  const wall = (a: number, b: number) => chars.fill('\n', a, b);
  for (const s of spans) if (s.kind !== 'AMT') wall(s.start, s.end);
  for (const [a, b] of dateSpans(t)) wall(a, b);
  for (const m of t.matchAll(DAY)) wall(m.index, m.index + m[0].length);
  for (const m of t.matchAll(COUNTED)) if (!seeded(m.index, m.index + m[0].length)) wall(m.index, m.index + m[0].length);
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
    return { start: Math.min(f.start, sign?.start ?? f.start), end: Math.max(f.end, sign?.end ?? f.end), kind: 'AMT' as const };
  });
  const all = [...kept, ...whole].map((s) => ({ ...s })).sort((a, b) => a.start - b.start);
  for (const s of all) {
    const rest = /[만억천백]$/u.test(t.slice(s.start, s.end)) ? SPLIT_BY_MARK.exec(text.slice(s.end))?.slice(1).find((x) => x) : undefined;
    if (rest && valueOf(t.slice(s.start, s.end) + rest) !== null) s.end += rest.length + 1;
  }
  const joined = all.filter((s, i) => !all.slice(0, i).some((o) => s.start < o.end));
  return [...spans.filter((s) => s.kind !== 'AMT'), ...joined];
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
  return CLEAR_END.test(before) && /[은는을를에로도께님총]$/u.test(before) ? w : { start: w.start - 1, end: w.end };
}
