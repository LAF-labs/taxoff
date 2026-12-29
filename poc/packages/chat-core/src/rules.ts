import { AMOUNT_RE, AMOUNT_TAIL, insideAmount, normalizeForRedaction, privateDays, readAmount, type RedactedText, type Redactor } from '@sax/redaction';
import { fixesCard, rowSaid } from './amend-said.ts';
import { certDocOf } from './cert-docs.ts';
import { INVOICE_COPIES_MAX, type AgentAsk } from './tables.ts';
import { choiceLabel, CP_CHOICES_MAX, counterpartiesLike, counterpartiesNamed, counterpartyChoiceText, nameCore, nameKey, nameWord } from './names.ts';

const SINO = '영일이삼사오육칠팔구십백천만억';
const NUM_TAIL = '(?=$|[^가-힣]|(?:원|건|월|일|년|개월|번째|에|에서|으로|로|을|를|이|가|은|는|도|만|짜리|정도|쯤|씩|예요|이에요|였|이었))';
const CHAT_MASKS = new WeakMap<Redactor, { names: Array<{ re: RegExp }>; emails: RegExp[] }>();
const TYPO_OF = new WeakMap<Redactor, Map<string, string>>();
const BARE_AMOUNT = /(?<![\dA-Za-z.\-/_]|\d,)(?:\d{1,3}(?:,\d{3})+|\d{5,})(?![\dA-Za-z\-/_]|[.,]\d)/gu;
const SPLIT_AMOUNT = /(?<![\dA-Za-z.\-/_]|\d,)(?:\d{1,3}(?:[ .]\d{3})+|\d{1,4} 0000)(?![\dA-Za-z,\-/_]|\.\d)/gu;
const CURRENCY_AMOUNT = /(?<![A-Za-z\d])(?:(?:KRW|₩|x)\s?(?:\d{1,3}(?:,\d{3})+|\d{4,})|(?:\d{1,3}(?:,\d{3})+|\d{4,})\s?KRW)(?![A-Za-z\d])/giu;
const UNIT_AMOUNT = /(?<![가-힣\d.,])[백천만억]\s?원(?!래|칙|인)/gu;
const BIZNO_SLASH = /(?<![\d,])\d{3} ?[/_,:] ?\d{2} ?[/_,:] ?\d{5}(?![\d,])/gu;
const EMAIL_GENERIC = new Set(['www', 'mail', 'com', 'net', 'org', 'gmail', 'naver', 'daum', 'hanmail', 'kakao', 'nate', 'hotmail', 'outlook', 'yahoo', 'icloud']);
const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 장부 이메일의 조각(로컬 부분, 끝 단계를 뺀 도메인 단계, 3자 이상)을 낱말로 찾는 정규식. "tax at 도메인"·"(dot)" 꼴로 나누어 적어도 가린다. */
export function emailFragmentRes(emails: readonly string[]): RegExp[] {
  const frags = new Set<string>();
  for (const e of emails) {
    const [local, domain] = normalizeForRedaction(e).trim().toLowerCase().split('@');
    if (!local || !domain) continue;
    const labels = domain.split('.');
    for (const f of [local, ...labels.slice(0, -1)]) if (f.length >= 3 && !EMAIL_GENERIC.has(f)) frags.add(f);
  }
  return [...frags].sort((x, y) => y.length - x.length).map((f) => new RegExp(`(?<![A-Za-z0-9])${escapeRe(f)}(?![A-Za-z0-9])`, 'giu'));
}

const ONLY_NUMBER = new RegExp(`^[\\d공륙조${SINO}]+$`, 'u');
const SAID_NUMBER = new RegExp(`(?<![가-힣])[\\d,.${SINO}]*[십백천만억](?=${AMOUNT_TAIL})`, 'gu');
const SPACED_UNIT_HEAD = new RegExp(`(?<![가-힣\\d])(?<![${SINO}] )([십백천만억]) (?=[${SINO}]+(?:원|(?![가-힣])))`, 'gu');
const KO_AMOUNT_SPACED = new RegExp(`(?<![가-힣])[${SINO}](?: ?[${SINO}])+${NUM_TAIL}`, 'gu');
const KO_JO_AMOUNT = new RegExp(`(?<![가-힣])[일이삼사오육륙칠팔구십백천]+조(?: ?[${SINO}](?: ?[${SINO}])*)?${NUM_TAIL}`, 'gu');
const JO_AMOUNT = (m: string, after: string) => {
  const rest = m.replace(/ /g, '').replace(/^.*?조/u, '');
  return rest ? /[십백천억]/u.test(rest) : m !== '구조' && /^ ?원/u.test(after);
};
const WORK_ONLY = /(?<![가-힣])(?:할|한|그|이|저|요|고|남은|급한|하는|하던|그런|이런|저런|다른|무슨|내|제|딴|밀린|쌓인) $/u;
const NOT_AMOUNT = (m: string, after: string, before: string) => (m === '이만' && /^\s?(?:끝|줄|하|할|가|갈|됐|되|마치|실례|들어가|일어나)/u.test(after)) || (m === '천만' && /^에요/u.test(after)) || (m === '일만' && WORK_ONLY.test(before)) || m === '이일만';
const ONE_THING = /(?<![가-힣])하나(?= ?더(?:요|만)?(?![가-힣]))|(?<![가-힣])(?<!(?:랑|와|과|하고|말고|아니고|아니라|대신|및|,) ?)하나(?=만(?![가-힣]))|(?<=(?:계산서|증명서|확인서|등록증|서류|짜리) ?)하나(?=(?:이?랑|하고|이고)?(?![가-힣]))/gu;

/** 띄어 쓴 자릿수("1 100 000원", "55 0000"). 앞 수가 날짜나 규격이거나 뒤 수가 따로 금액이면("12/5 300만원", "M10 100만원", "볼트 5 300,000원") 잇지 않는다 */
const DIGITS_ALONE = '(?<![\\d.] ?|\\d, ?)(?<![A-Za-z/:~*#-])';
const NOT_OWN_AMOUNT = '(?! ?\\d|[.,]\\d| ?[십백천만억조])';
const SPACED_THOUSANDS = new RegExp(`${DIGITS_ALONE}\\d{1,3}(?: \\d{3})*(?: 000|(?<= \\d{3}) \\d{3})${NOT_OWN_AMOUNT}`, 'gu');
const SPACED_MYRIAD = new RegExp(`${DIGITS_ALONE}\\d{1,4} 0000${NOT_OWN_AMOUNT}`, 'gu');

/**
 * 대화 입력을 가리기 전에 고르게 편다. 공백 덩어리는 한 칸으로(사전 이름의 공백 변형은 한 칸까지만 잡는다).
 * 띄어 쓴 금액 자리(550 000원, 1 100 000, 55 0000)는 붙인다. 기본 금액 규칙이 뒤 조각("000원")만 가리고 앞 수를 남기지 않게 한다.
 * 개수로 말한 "하나"(하나 더, 하나만, 계산서 하나)는 "한 개"로 쓴다. "하나"라는 거래처가 있으면 그 이름으로 가려져 그곳에 발급하자는 말로 읽힌다.
 * "바다랑 하나만"처럼 다른 이름에 이어 부른 말과, recs의 상호에 든 "하나"("법무법인 하나")는 그대로 둔다.
 */
export function chatInput(text: string, recs: ReadonlyArray<Pick<ChatRecord, 'names'>> = []): string {
  const t = normalizeForRedaction(text).replace(/\s+/g, ' ').trim().replace(SPACED_UNIT_HEAD, '$1');
  const names = recs
    .flatMap((r) => r.names.map(nameKey))
    .filter((k) => k !== '하나' && k.includes('하나'))
    .flatMap((k) => [...t.matchAll(new RegExp([...k].map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(' ?'), 'giu'))].map((m) => [m.index, m.index + m[0].length] as const));
  return t
    .replace(ONE_THING, (m, at: number) => (names.some(([a, b]) => a <= at && at < b) ? m : '한 개'))
    .replace(SPACED_THOUSANDS, (v) => v.replace(/ /g, ','))
    .replace(SPACED_MYRIAD, (v) => v.replace(/ /g, ''));
}

/** 대화 경로 추가 마스킹 구간: 장부 이름 변형(NAME), 장부 이메일 조각(EMAIL), 구분자가 다른 사업자번호(BIZNO), 단위 없는·통화 글자가 붙은·끊어 쓴·띄어 쓴 금액(AMT). 앞이 이긴다. */
export function chatMaskSpans(t: string, names: ReadonlyArray<{ re: RegExp }>, emails: readonly RegExp[] = []): Array<{ start: number; end: number; kind: 'AMT' | 'NAME' | 'BIZNO' | 'EMAIL' | 'ACCT' }> {
  const out: Array<{ start: number; end: number; kind: 'AMT' | 'NAME' | 'BIZNO' | 'EMAIL' | 'ACCT' }> = [];
  const push = (m: RegExpMatchArray, kind: 'AMT' | 'NAME' | 'BIZNO' | 'EMAIL' | 'ACCT') => out.push({ start: m.index!, end: m.index! + m[0].length, kind });
  for (const x of names) for (const m of t.matchAll(x.re)) if (!insideAmount(t, m.index!, m.index! + m[0].length)) push(m, 'NAME');
  for (const re of emails) for (const m of t.matchAll(re)) push(m, 'EMAIL');
  for (const m of t.matchAll(BIZNO_SLASH)) push(m, 'BIZNO');
  for (const m of t.matchAll(CURRENCY_AMOUNT)) push(m, 'AMT');
  for (const m of t.matchAll(UNIT_AMOUNT)) push(m, 'AMT');
  for (const m of t.matchAll(BARE_AMOUNT)) push(m, 'AMT');
  for (const m of t.matchAll(SPLIT_AMOUNT)) push(m, 'AMT');
  for (const m of t.matchAll(KO_JO_AMOUNT)) if (JO_AMOUNT(m[0], t.slice(m.index! + m[0].length))) push(m, 'AMT');
  for (const m of t.matchAll(KO_AMOUNT_SPACED)) if (m[0].includes(' ') && /[백천만억]/u.test(m[0]) && !NOT_AMOUNT(m[0].replace(/ /g, ''), t.slice(m.index! + m[0].length), t.slice(0, m.index))) push(m, 'AMT');
  for (const m of t.matchAll(KO_AMOUNT)) if (!NOT_AMOUNT(m[0], t.slice(m.index! + m[0].length), t.slice(0, m.index))) push(m, 'AMT');
  return [...out, ...privateDays(t).map(({ start, end }) => ({ start, end, kind: 'ACCT' as const }))];
}

const KO_AMOUNT = new RegExp(`(?<![가-힣])(?=[${SINO}]*[백천만억])[${SINO}]{2,}${NUM_TAIL}`, 'gu');
const MORE_TO_MAKE = '(?!\\s?더\\s?(?:끊|발급|만들|하|해|드릴))';
const LEDGER_FIGURES: readonly RegExp[] = [
  AMOUNT_RE,
  new RegExp(`(?<![\\d.,])\\d+\\s?(?:건|장)${MORE_TO_MAKE}`, 'gu'),
  new RegExp(`(?<![가-힣]|기로 )(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|스무|스물|서른|마흔|쉰)(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉)?\\s?(?:건|장)(?!물|강|설|축|너|전|소|부|난|면|기|단)${MORE_TO_MAKE}`, 'gu'),
  /(?<![\d.,])\d{4,}(?![\d.,]|\s?년|\s?%|\s?퍼센트)/gu,
  /[〇一二三四五六七八九十百千万萬億兆]{2,}/gu,
];

/**
 * 답 문장(슬롯·토큰을 뺀 것)에서 장부 숫자로 읽히는 조각: 금액 모양과 계산서 건수 모양. 날짜, 퍼센트, 그 밖의 수는 넣지 않는다.
 * 모델은 장부 값을 보지 못하므로 장부 답에 모델이 직접 쓴 이런 수는 지어낸 것이다(ADR-072).
 */
export function ledgerFigures(raw: string): string[] {
  const t = normalizeForRedaction(raw).normalize('NFKC');
  const words = [...t.matchAll(KO_AMOUNT)].filter((m) => !NOT_AMOUNT(m[0], t.slice(m.index! + m[0].length), t.slice(0, m.index)));
  return [...words, ...LEDGER_FIGURES.flatMap((re) => [...t.matchAll(new RegExp(re.source, re.flags))])].map((m) => m[0].trim());
}

const AGAIN_WORD = /(?<![가-힣])또(?!한|는)|(?:한\s?장|한\s?건|한\s?개|하나|한\s?번)\s?더/u;

/** 사장님이 이번 달에 이미 끊은 곳에 하나 더 끊어 달라고 분명히 말했는가("또 끊어 줘", "한 장 더"). "지난달처럼"만으로는 아니다(같은 계산서 두 번 발급 막기). */
export const saidAgain = (user: string): boolean => AGAIN_WORD.test(normalizeForRedaction(user));

const SHOW_DOC_RE = /보여|보자|인쇄|출력|프린트|열어|usb/iu;
const ISSUE_DOC_RE = /[떼뗄]|발급|새로|다시\s?받/u;

/** 사장님이 받아 둔 서류를 보거나 인쇄하자는 말이고 새로 떼자는 말은 없는가("납세증명서 인쇄 좀"). 그러면 발급 카드가 아니라 문서함 서류 카드다 */
export const saidShowDoc = (user: string): boolean => SHOW_DOC_RE.test(user) && !ISSUE_DOC_RE.test(user);

/** 사장님이 세무사에게 보낼 자료를 묶어 달라는 말인가. 리포트나 PDF를 대면 그것만 달라는 말이다 */
export const saidBundle = (user: string): boolean => /세무사|세무소|회계사|기장/u.test(user) && /묶|꾸러미|자료|한꺼번에/u.test(user) && !/리포트|pdf/iu.test(user);

const BEFORE_WORD = { month: /(?:저번|지난|전)\s?달|전월/u, quarter: /(?:저번|지난|전)\s?분기/u, year: /작년|지난\s?해|전년/u } as const;
/** 사장님이 이번 기간을 바로 앞 기간과 견주어 달라고 했는가("저번달보다 많나 적나") */
export const saidTrend = (user: string, period: keyof typeof BEFORE_WORD): boolean => BEFORE_WORD[period].test(user) && /보다|많|적[나은어냐]|늘었|늘어|줄었|줄어|올랐|떨어|비교|대비|차이/u.test(user);

/** 금액 토큰의 원값을 원 단위 정수로 읽는다. 읽을 수 없으면 null이고 얼마인지 묻는다 */
export const parseKrw = readAmount;

/** 가림 사전에 올릴 장부 레코드 하나. recordId는 'cp:<거래처 id>'·'pf:<프로필 id>' 꼴이다. names[0]이 상호다. */
export interface ChatRecord {
  recordId: string;
  names: string[];
  emails: string[];
  bizNos: string[];
  /** 사장님이 삭제한 거래처(ADR-103): 이름은 가리지만 말 속의 거래처로 찾지는 않는다 */
  deleted?: boolean;
}

function maskVariants(red: Redactor, text: string, recs: ReadonlyArray<Pick<ChatRecord, 'recordId' | 'names' | 'emails'>>): void {
  const loose = (v: string) => v.replace(/\s+/g, '').toLowerCase();
  const names = recs
    .flatMap((r) => r.names.map((n) => ({ recordId: r.recordId, name: normalizeForRedaction(n).replace(/\s+/g, ' ').trim() })))
    .filter((x) => [...loose(x.name)].length >= 2)
    .sort((a, b) => [...loose(b.name)].length - [...loose(a.name)].length);
  const owners = new Map<string, Set<string>>();
  for (const x of names) (owners.get(loose(x.name)) ?? owners.set(loose(x.name), new Set()).get(loose(x.name))!).add(x.recordId);
  const res = names.map((x) => ({ ...x, re: new RegExp([...x.name.replace(/\s/g, '')].map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*'), 'giu') }));
  let st = CHAT_MASKS.get(red);
  if (!st) {
    const fresh: { names: typeof res; emails: RegExp[] } = { names: [], emails: [] };
    red.addSpanFinder((t) => chatMaskSpans(t, fresh.names, fresh.emails));
    CHAT_MASKS.set(red, fresh);
    st = fresh;
  }
  st.names = res;
  st.emails = emailFragmentRes(recs.flatMap((r) => r.emails));
  const t = normalizeForRedaction(text);
  const taken: Array<[number, number]> = [];
  for (const x of res) {
    for (const m of t.matchAll(x.re)) {
      const start = m.index!;
      const end = start + m[0].length;
      if (taken.some(([a, b]) => start < b && end > a)) continue;
      taken.push([start, end]);
      const lit = m[0].replace(/\s+/g, ' ').trim();
      if (lit === x.name) continue;
      red.addName(lit, { variant: true });
      if (owners.get(loose(x.name))!.size !== 1) continue;
      try {
        red.map.bindRecord(red.map.token('NAME', lit), x.recordId);
      } catch {
        // 다른 레코드에 이미 묶인 낱말이면 가리기만 한다
      }
    }
  }
}

/**
 * 마스킹 사전(intent.ts addNames와 같은 범위): 거래처 상호·대표자·이메일·사업자번호, 내 프로필 상호·대표자·사업자번호.
 * 상호는 법인 표기를 뺀 꼴("주식회사 케이리뷰"의 "케이리뷰")도 같은 레코드의 이름으로 올린다.
 * 두 레코드가 같은 값을 쓰면 그 값은 가리기만 하고 레코드에 묶지 않는다(역치환이 엉뚱한 거래처로 가지 않게. 그 이름은 pickCounterparty가 다시 찾는다).
 * 오타 거래처는 typoAliases로 그 거래처 별칭을 더한다. text는 chatInput을 지난 이번 문장이다.
 */
export function registerChatRecords(red: Redactor, text: string, recs: readonly ChatRecord[]): void {
  const plain = (v: string) => normalizeForRedaction(v).replace(/\s+/g, ' ').trim().toLowerCase();
  const withCores = (names: readonly string[]) => [...names, ...names.map(nameCore)].filter((n, i, all) => plain(n) && all.findIndex((m) => plain(m) === plain(n)) === i);
  const all = recs.map((r) => ({ ...r, names: withCores(r.names) }));
  const key = (k: string, v: string) => `${k}\u0000${k === 'b' ? v.replace(/\D/g, '') : plain(v)}`;
  const owners = new Map<string, Set<string>>();
  for (const r of all) for (const [k, vs] of [['n', r.names], ['e', r.emails], ['b', r.bizNos]] as const) for (const v of vs) (owners.get(key(k, v)) ?? owners.set(key(k, v), new Set()).get(key(k, v))!).add(r.recordId);
  const sole = (k: string, v: string) => owners.get(key(k, v))!.size === 1;
  for (const r of all) {
    for (const n of r.names) if (!sole('n', n)) red.addName(n);
    red.addRecord({ recordId: r.recordId, names: r.names.filter((n) => sole('n', n)), emails: r.emails.filter((e) => sole('e', e)), bizNos: r.bizNos.filter((b) => sole('b', b)) });
  }
  maskVariants(red, text, all);
  const known = new Set(all.flatMap((r) => r.names.map(plain)));
  const cps = all.filter((r) => r.recordId.startsWith('cp:') && !r.deleted).flatMap((r) => withCores([r.names[0]!]).map((name) => ({ recordId: r.recordId, name })));
  for (const a of typoAliases(text, cps, known)) {
    if (a.name) (TYPO_OF.get(red) ?? TYPO_OF.set(red, new Map()).get(red)!).set(a.alias, a.name);
    try {
      if (a.recordId) red.addRecord({ recordId: a.recordId, names: [a.alias] });
      else red.addName(a.alias, { variant: true });
    } catch {
      // 앞 턴에서 다른 거래처 별칭으로 묶인 낱말이면 그대로 둔다
    }
  }
}

/** 도구 인자 counterparty를 푼 결과: 거래처 하나, 고를 거래처들(text는 앱이 되묻는 말), 못 찾음(null). */
export type CounterpartyPick = { id: string } | { choices: string[]; text: string } | null;

/** 거래처를 정할 단서. ask는 앱이 막 물은 것과 사장님이 화면에서 고른 곳, open은 열린 카드의 거래처들이다 */
export interface CounterpartyTurn {
  user: string;
  message: string;
  said?: string;
  drafting?: boolean;
  ask?: CounterpartyAsk & AskedNew;
  open?: Iterable<string>;
}

/**
 * 이름이나 사업자번호 토큰 하나가 가리키는 거래처들(레코드 ID). 사업자번호는 번호가 같은 곳, 이름은 상호가 같은 곳들이다.
 * 이름이 묶인 레코드는 지금도 그 이름을 혼자 쓸 때만 믿는다(묶은 뒤에 같은 이름의 거래처가 생겼을 수 있다).
 */
export function tokenCounterparties(red: Redactor, tok: string, recs: readonly ChatRecord[]): string[] {
  const value = red.map.valueOf(tok) ?? '';
  const live = recs.filter((r) => r.recordId.startsWith('cp:') && !r.deleted);
  if (tok.startsWith('[BIZNO_')) return live.filter((r) => r.bizNos.some((b) => b.replace(/\D/g, '') === value.replace(/\D/g, ''))).map((r) => r.recordId);
  const bound = red.map.recordOf(tok);
  const plain = (v: string) => normalizeForRedaction(v).replace(/\s+/g, ' ').trim().toLowerCase();
  const shared = live.some((r) => r.recordId !== bound && r.names.flatMap((n) => [n, nameCore(n)]).some((n) => plain(n) === plain(value)));
  if (bound && !shared && live.some((r) => r.recordId === bound)) return [bound];
  return counterpartiesNamed(TYPO_OF.get(red)?.get(value) ?? value, recs);
}

/** 이 이름 바로 옆에 적은 사업자번호 토큰. 장부에 없는 번호면 이름이 같은 다른 회사다 */
const numberBeside = (user: string, name: string): string[] => {
  const n = name.replace(/[[\]]/g, '\\$&');
  return [...user.matchAll(new RegExp(`(?:(\\[BIZNO_\\d+\\])[ (]*)?${n}(?:[ (]*(\\[BIZNO_\\d+\\]))?`, 'g'))].flatMap((m) => [m[1], m[2]].flatMap((x) => x ?? []));
};

export const excludedRightAfter = (user: string, tok: string): boolean => user.split(tok).slice(1).every((after) => /^(?:은|는|이|가)? ?(?:말고|빼고|아니|대신|됐고)/u.test(after));

/** 이 이름과 금액 사이에 다른 말이 없는가. 있으면("A상사 10만원, 새상사 20만원") 장부에 없는 다른 거래처를 부른 말일 수 있다 */
function soleName(user: string, name: string): boolean {
  const at = user.lastIndexOf(name);
  const said = (v: string) => orderOnly(v.replace(/^(?:에게|에|한테|께|거|건)(?= |$)/u, ' ').replace(/ [두세네] ?[장건](?![가-힣])/u, ' '));
  const [first, ...rest] = user.slice(at + name.length).split(/\[AMT_\d+\]/);
  const head = user.slice(0, at).replace(/^ *\[AMT_\d+\]원?(?:짜리|을|를)? *$/u, '');
  return said(head) && said(first!) && rest.slice(0, -1).every((v) => /^원?(?:짜리)? ?(?:하나|[두세네\d] ?[장건])? ?(?:이?랑|하고|이고|그리고|와|과|및|도)?[ ,]*(?:그리고 ?)?$/u.test(v));
}

/**
 * 도구 인자 counterparty(토큰)를 거래처 ID('cp:' 없이)로 푼다. 계산서를 만들 때도, 고치거나 취소할 때도, 찾아볼 때도 여기서만 정한다.
 * 단추로 고른 거래처, 이번 말의 사업자번호, 이름 차례로 본다. 이름 토큰은 이번 말이나 앞 대화에 나온 것만 받는다.
 * 같은 이름이 여러 곳이면 이번 말의 사업자번호, 앱이 물은 새 계산서의 거래처, 고치자는 열린 카드로 고르고, 그래도 여러 곳이면 choices로 돌려
 * 사장님이 고르게 한다. 이름만 말했으면 모델이 앞 대화의 사업자번호를 넘겨도 묻는다. 같은 이름이 없으면 그 이름을 품은 상호의 거래처를 choices로 돌린다(하나여도 고르게 한다).
 * 토큰이 아닌 글은 낱말마다 사장님 말(said가 있으면 앞 대화의 사장님 말까지)에 그대로 있을 때만 이름으로 본다. 고를 곳을 보인 뒤 "강남점"이라고만 답해도
 * 앞 턴의 "스마일카페"와 이어 그 곳을 찾는다.
 * 사장님이 그 이름을 마지막으로 말한 문장에서 이름 뒤에 다른 말이 붙어 있으면("한빛인쇄에") 품목인지 긴 상호인지 알 수 없어 그 거래처인지 묻는다.
 * "아니", "말고"라고 했거나 앞에 다른 말이 붙은 이름("신한빛에")은 못 찾은 것으로 둔다. 카드를 만들 때(drafting)는 띄어 쓴 "한빛 인쇄에"도 같다.
 */
export function pickCounterparty(red: Redactor, turn: CounterpartyTurn, v: unknown, recs: readonly ChatRecord[]): CounterpartyPick {
  const id = (rec: string): CounterpartyPick => ({ id: rec.slice(3) });
  const picked = turn.ask?.picked ?? null;
  if (picked?.alone) return recs.some((r) => r.recordId === `cp:${picked.id}` && !r.deleted) ? { id: picked.id } : null;
  const ids = (tok: string) => tokenCounterparties(red, tok, recs);
  const here: string[] = turn.user.match(/\[(?:NAME|BIZNO)_\d+\]/g) ?? [];
  const names = [...new Set(here.filter((tok) => tok.startsWith('[NAME_')))];
  const numbers = new Set(here.filter((tok) => tok.startsWith('[BIZNO_')).flatMap(ids));
  const shown = turn.ask?.asked === 'counterparty' ? turn.ask.choices : [];
  const asking = turn.drafting === true && shown.length > 1 && !picked;
  const unasked = (rec: string): CounterpartyPick => (asking && !here.length && shown.includes(rec.slice(3)) ? { choices: [...shown], text: counterpartyChoiceText(null, shown.length) } : id(rec));
  const wanted = turn.ask?.asked && turn.ask.asked !== 'counterparty' && !here.length && !refused(turn.user) ? `cp:${turn.ask.askedNew?.counterpartyId}` : '';
  let t = typeof v === 'string' ? v.trim() : '';
  if (!t && turn.drafting) {
    if (wanted && recs.some((r) => r.recordId === wanted && !r.deleted)) return id(wanted);
    if (names.length === 1 && soleName(turn.user, names[0]!)) t = names[0]!;
  }
  const parts: string[] = t.match(/\[(?:NAME|BIZNO)_\d+\]/g) ?? [];
  if (parts.length === 2 && parts.some((tok) => tok.startsWith('[BIZNO_'))) t = parts.find((tok) => tok.startsWith('[BIZNO_') && ids(tok).length === 1) ?? parts.find((tok) => tok.startsWith('[NAME_')) ?? t;
  if (turn.drafting && !picked && here.includes(t) && excludedRightAfter(turn.user, t)) return null;
  let old = false;
  if (/^\[BIZNO_\d+\]$/.test(t)) {
    const [owner] = ids(t);
    if (!owner) return null;
    if (here.includes(t)) return id(owner);
    const name = recs.find((r) => r.recordId === owner)!.names[0]!;
    if (counterpartiesNamed(name, recs).length < 2) return numbers.size === 1 && !names.length ? id([...numbers][0]!) : unasked(owner);
    if (!turn.drafting && !numbers.size && !names.some((tok) => ids(tok).includes(owner))) return id(owner);
    t = names.find((tok) => ids(tok).includes(owner)) ?? red.map.token('NAME', name);
    old = true;
  }
  const nameToken = /^\[NAME_\d+\]$/.test(t);
  if (turn.drafting && nameToken && !picked && ids(t).length && numberBeside(turn.user, t).some((tok) => !ids(tok).length)) return null;
  if (numbers.size === 1) {
    const only = [...numbers][0]!;
    const own = names.filter((tok) => ids(tok).includes(only));
    const number = here.find((tok) => tok.startsWith('[BIZNO_') && ids(tok).length)!;
    const unsaid = nameToken ? !here.includes(t) && own.length === names.length : !t && (turn.user.includes(PICKED) || soleName(own.reduce((line, tok) => line.replaceAll(tok, ''), turn.user), number));
    if (own.includes(t) || unsaid) return id(only);
  }
  if (nameToken && !old && !turn.message.includes(t)) return null;
  const line = (turn.said ?? turn.user).split('\n').findLast((l) => l.includes(t)) ?? turn.user;
  const glued = gluedName(line, t, /\s/.test(red.map.valueOf(t) ?? '')) || (turn.drafting === true && nameToken && longerName(line, t));
  if (glued && (refused(line) || !new RegExp(`(?<![\\p{L}\\p{N}\\]])${t.replace(/[[\]]/g, '\\$&')}`, 'u').test(line))) return null;
  const one = (rec: string): CounterpartyPick => (glued ? { choices: [rec.slice(3)], text: counterpartyChoiceText(null, 1) } : id(rec));
  const spoken = nameToken ? red.map.valueOf(t)! : t && !/[[\]{}]/.test(t) && t.split(/\s+/).every((w) => (turn.said ?? turn.user).includes(w)) ? t : '';
  const said = TYPO_OF.get(red)?.get(spoken) ?? spoken;
  const named = nameToken ? ids(t) : counterpartiesNamed(said, recs);
  if (named.length > 1) {
    const open = [...new Set(turn.open ?? [])].map((x) => `cp:${x}`);
    const among = (some: ReadonlySet<string>) => named.filter((rec) => some.has(rec));
    const hit = [numbers, new Set(picked ? [`cp:${picked.id}`] : []), new Set([wanted]), new Set((!here.length && !asking) || fixesCard(turn.user) ? open : [])].map(among).find((x) => x.length === 1);
    if (hit) return one(hit[0]!);
  }
  if (picked && named.length === 1 && named[0] !== `cp:${picked.id}` && [named[0]!.slice(3), picked.id].every((x) => shown.includes(x))) return { id: picked.id };
  if (named.length === 1) return glued ? one(named[0]!) : unasked(named[0]!);
  const like = named.length ? [] : counterpartiesLike(said, recs);
  if (like.length === 1 && nameWord(said, recs.find((r) => r.recordId === like[0])!.names[0]!)) return one(like[0]!);
  if (like.length > CP_CHOICES_MAX) return { choices: [], text: counterpartyChoiceText(null, like.length) };
  const choices = (named.length ? named : like).map((rec) => rec.slice(3));
  if (!choices.length) return null;
  const nameTok = named.length && nameToken && !glued ? (said === spoken ? t : red.map.token('NAME', said)) : null;
  return { choices, text: counterpartyChoiceText(nameTok, choices.length) };
}

function nameHeads(word: string): string[] {
  const w = word.replace(/[^\p{L}\p{N}\]}]+$/u, '');
  if (/[[\]{}]/.test(w)) return [];
  const cuts = Array.from({ length: Math.max(0, w.length - 1) }, (_, i) => w.length - i);
  return cuts.filter((cut) => NAME_TAIL.exec(w.slice(cut))?.[0] === w.slice(cut)).map((cut) => w.slice(0, cut));
}

/** 사장님 말에서 상호 일부로 보이는 낱말과 그 글자가 든 거래처들("김앤리는" → 김앤리컨설팅, "스마일 홍대에" → 스마일카페 홍대점). 온전한 이름이거나 없으면 null */
export function partlyNamed(user: string, recs: readonly ChatRecord[]): { word: string; ids: string[] } | null {
  const words = user.split(/\s+/);
  for (const [i, word] of words.entries()) {
    if (!i || [...words[i - 1]!].length < 2 || !/^[\p{L}\p{N}]+$/u.test(words[i - 1]!)) continue;
    for (const head of nameHeads(word).filter((h) => [...h].length >= 2).map((h) => `${words[i - 1]} ${h}`)) {
      if (counterpartiesNamed(head, recs).length) return null;
      const ids = counterpartiesLike(head, recs);
      if (ids.length) return { word: head, ids };
    }
  }
  for (const word of words) {
    for (const head of nameHeads(word)) {
      if (counterpartiesNamed(head, recs).length) return null;
      const ids = counterpartiesLike(head, recs);
      if (ids.length) return { word: head, ids };
    }
  }
  return null;
}

/** 모델이 낱말을 거래처 이름으로 다뤘는가: 없는 이름이라고 했거나, 거래처를 되물었거나, 그곳에 끊을지 물었다. "카페는 의무 업종이에요"처럼 뜻으로 답한 말은 아니다 */
export function takenAsName(word: string, reply: { kind: string; text: string; ask?: string | null }): boolean {
  const w = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`${w}[^.?!]*(?:거래처\\s?(?:목록)?(?:에|에는|에서|에서는|로는)?\\s?(?:없|못\\s?찾|안\\s?보)|없는\\s?(?:이름|거래처)|못\\s?찾|찾지\\s?못)`, 'u').test(reply.text)) return true;
  if (reply.kind !== 'ask') return false;
  return reply.ask === 'counterparty' || new RegExp(`${w}(?:으로|로|에|에게|한테)\\s?(?:(?:세금)?계산서|얼마|발급|끊)`, 'u').test(reply.text);
}

/** 앱이 보인 거래처나 카드를 마다하는 말인가("말고", "아닌데요", "아뇨"). "아니 맞아요"는 아니다 */
export const refused = (text: string): boolean => /말고|아(?:니|닌|님|닙|뇨|냐|녀|녜|닐)|틀[려렸린]|안 ?맞|맞지 ?않/u.test(text) && !/(?<!안 ?)맞(?:아|다|네|습니다)/u.test(text);
const YES = /^(?:응+|어|엉|네+|넵|넹|예|그래요?|그렇지|맞(?:아|어|네|다|습니다)?요?|ㅇㅇ|오케이|ok)(?![가-힣a-z])/iu;

/** 몇 번째 곳인지만 답한 말. "2월 2번째 주에 끊은 거", "두 번째 계산서"는 고른 말이 아니다 */
const ROW_ONLY = /^((?:(?:네|응|아|음|그럼|아니|저는|나는|전|난|위에서|여기서|거기서|[둘그] ?중에서?|[둘그] ?중에?)[ ,]+)*[^ ]+ ?(?:번째|째|번)(?: ?(?:거래처|거|것|꺼|걸|곳|데|줄))?)(?=$|[ .,!~]|이?요|이에요|으?로|에|한테)(?! ?(?:세금)?계산서)(?:이?요|이에요|으?로요?|에|한테)?(.*)$/u;

/** 고를 거래처를 보인 뒤 몇 번째인지로 답한 말("두 번째 거")이나 상호 일부로 답한 말("상사에", "식품이요")이 그중 한 곳에만 맞거나, 하나만 보였는데 "응"이면 그 곳. "식품 말고"처럼 빼는 말이면 null */
export function choiceSaid<T extends { name: string }>(text: string, choices: readonly T[]): T | null {
  if (refused(text)) return null;
  if (choices.length === 1 && !text.includes('?') && YES.test(normalizeForRedaction(text).trim())) return choices[0]!;
  const row = ROW_ONLY.exec(normalizeForRedaction(text).trim());
  const at = row && orderOnly(row[2]!) ? rowSaid(row[1]!) : null;
  if (at !== null && choices[at - 1]) return choices[at - 1]!;
  const hit = new Set<T>();
  for (const word of normalizeForRedaction(text).split(/\s+/)) {
    const like = nameHeads(word).map((head) => choices.filter((c) => nameKey(c.name).includes(nameKey(head)))).find((x) => x.length);
    if (like?.length === 1) hit.add(like[0]!);
  }
  return hit.size === 1 ? [...hit][0]! : null;
}

/** 앱이 막 물은 것과, 그것이 새로 끊을 계산서의 빈 칸인가. 거래처가 하나로 정해졌으면 그 거래처도 든다 */
export interface AskedNew {
  asked: AgentAsk | null;
  askedNew: { counterpartyId: string | null } | null;
}

/**
 * 거래처를 되물은 뒤의 상태: 물은 칸, 보인 고를 곳, 이 대화에서 마다한 곳. PC 대화와 폰 대화가 같이 쓴다.
 * picked는 이번 말을 보내며 사장님이 고른 거래처다. alone이면 거래처 화면의 단추처럼 그 거래처만 두고 한 말이다
 */
export interface CounterpartyAsk {
  asked: AgentAsk | null;
  choices: string[];
  denied: Set<string>;
  picked: { id: string; alone: boolean } | null;
}

/** 고를 곳을 보인 뒤 "응"이나 상호 일부로 답하면 가린 말 뒤에 붙이는 표시. 이 앞까지가 사장님 말이다 */
export const PICKED = '(고른 거래처: ';

/** 부가세를 두고 한 말인가 */
export const VAT_NAMED_RE = /부가(?! ?(?:서비스|상품|기능))|부과세|v\.?a\.?t|10 ?(?:%|프로|퍼센트) ?(?:포함|별도|붙|더)|(?<![가-힣])세[전후]|브이에이티|[텍택]스|세액|세금(?! ?계산서)|(?<![가-힣])세 ?(?:포함|별도|따로)|(?<![가-힣])부[포별](?=[함도]|으?로|[이예]|$|[^가-힣 ]| (?:[^가-힣]|끊|떼|발[행급]|보내|작성|만들|써|해|부탁|계산서|세금))|공급가|영세율|면세/iu;
/** 무엇을 두고 한 말인지 없이 "포함", "별도", "따로"라고만 한 말("아니 포함으로", "30만원 별도", "끊어줘 포함으로"). 앞에 다른 물건이 오면("배송비 포함") 아니다 */
/** 포함이나 별도 뒤에 값과 끊어 달라는 말만 남았다. "포함 전 금액", "포함이야?", "포함 아님"처럼 다른 말이 따르면 그렇다고 한 말인지 알 수 없다 */
export const VAT_PLAINLY_RE = /^(?:으로|로|이야|야|해서|된|한|임|입니다|이에요|예요|이요|요|이고|인데|인)?(?:[\s.,!~()]|금액|가격|으로|로|짜리|(?:세금 ?)?계산서|하나|한 ?[개장]|끊어|떼어?|발[행급]|작성|해|줘요?|주세요|줄래요?|부탁(?:해요?|합니다|드려요)?|\[[A-Z]+_\d+\](?:원|으로|로|에|은|는|이|가)?)*$/u;
export const BARE_VAT_RE = /(?:^|\][가-힣]*[ ,.(]*|(?:^|[ ,.(])(?:아니|아냐|아뇨|아니야|아니요|네|예|응|어|그냥|그럼|그러면|그건|그거|그게|이거|이건|이게|저거|금액|가격|전부|모두|다|(?:끊어|떼어?|발[행급] ?해|작성 ?해|보내|만들어|써|(?<!(?:추가|포함|합산) )해) ?(?:줘요?|주세요|줄래요?|드려요|드립니다)|부탁[가-힣]*)[은는이가도]?[ ,.]+)(?:포함|별도)/u;

/** 이번 말의 이름·사업자번호 토큰마다 가리키는 거래처들. 같은 상호가 여럿이면 함께 말한 사업자번호의 거래처만 남긴다. plain이면 다른 말이 붙거나 마다한 이름은 뺀다 */
export function saidCounterparties(red: Redactor, user: string, recs: readonly ChatRecord[], plain = false): string[][] {
  const said = [...user.matchAll(/\[(?:NAME|BIZNO)_\d+\]/g)].map(([tok]) => ({
    tok,
    ids: plain && !plainlyNamed(user, tok, /\s/.test(red.map.valueOf(tok) ?? '')) ? [] : tokenCounterparties(red, tok, recs).map((id) => id.slice(3)),
  }));
  const numbered = new Set(said.filter((x) => x.tok.startsWith('[BIZNO_')).flatMap((x) => x.ids));
  return said.map(({ ids }) => (ids.length > 1 && ids.some((id) => numbered.has(id)) ? ids.filter((id) => numbered.has(id)) : ids));
}

/** 말에 나온 거래처(saidCounterparties) 가운데 이 카드의 거래처가 있는가. 나온 거래처가 없으면 null */
export function namesCard(said: readonly string[][], counterpartyId: string | undefined): boolean | null {
  const ids = said.flat();
  return ids.length ? ids.some((id) => id === counterpartyId) : null;
}

/**
 * 이번 말을 가린다. 단추로 고른 거래처(by)나, 보인 고를 곳 가운데 하나로 정해지는 답이면 그 거래처를 뒤에 붙인다. 하나만 보였는데 마다하면 denied에 넣고,
 * 그 상호를 다시 부르면 뺀다
 */
export function hearAnswer(red: Redactor, ask: CounterpartyAsk, said: string, cpOf: (id: string) => { name: string; bizNo?: string | null } | null | undefined, recs: readonly ChatRecord[], by: string | null = null): RedactedText {
  const shown = ask.asked === 'counterparty' ? ask.choices : [];
  const known = (id: string) => [cpOf(id)].flatMap((c) => (c ? [{ id, name: c.name, bizNo: c.bizNo }] : []));
  const pick = (by === null ? [] : known(by))[0] ?? choiceSaid(said, shown.flatMap(known));
  ask.picked = by !== null && !known(by).length ? { id: by, alone: true } : pick ? { id: pick.id, alone: pick.id === by && ask.asked !== 'counterparty' } : null;
  const user = red.apply(pick && said !== choiceLabel(pick) ? `${said} ${PICKED}${choiceLabel(pick)})` : said, { frame: 'none' }).redacted;
  const named = new Set(saidCounterparties(red, user, recs, true).flat());
  if (shown.length === 1 && refused(said) && !named.has(shown[0]!)) ask.denied.add(ask.choices.pop()!);
  for (const id of named) ask.denied.delete(id);
  return user;
}

const NAME_TAIL = /^(?:입니다|(?:이었|였)[가-힣]*|이라고|이니까|이라서|에다가|이에요|에서|에게|인데|이고|이니|이라|라고|이지|에다|보고|더러|인|한테|께서|이랑|으로|부터|까지|하고|처럼|보다|이나|이요|예요|이야|께|에|도|랑|와|과|은|는|이|가|을|를|의|로|만|나|요|야|건|거|꺼|것|쪽|측|님|서)*(?![\p{L}\p{N}])/u;

const CASE_JOSA = /^(?:에서|에게|한테|께서|이랑|으로|에|께|도|랑|와|과|은|는|을|를|의|로|만)(?![가-힣])/u;

/**
 * 이번 문장에서 이 이름 토큰이 모두 다른 글자에 붙어 있는가("신[NAME_1]에", "[NAME_1]몰에"). 그러면 장부에 없는 긴 이름의 일부라
 * 그 거래처로 풀지 않는다(되묻기). 이번 문장에 없는 토큰(앞 턴에서 온 것)은 보지 않는다.
 */
export function gluedName(user: string, tok: string, spaced = false): boolean {
  if (!/^\[NAME_\d+\]$/.test(tok)) return false;
  let at = user.indexOf(tok);
  if (at < 0) return false;
  for (; at >= 0; at = user.indexOf(tok, at + 1)) {
    const before = user.slice(0, at);
    const after = user.slice(at + tok.length);
    if (/(?:[\p{L}\p{N}]|\[NAME_\d+\])$/u.test(before) || after.startsWith('[NAME_')) continue;
    if (NAME_TAIL.test(after) && !(spaced && trailingSyllable(after))) return false;
    if (GLUED_ON.test(after)) return false;
  }
  return true;
}

const GLUED_ON = /^(?:(?:에서|에|한테|에게|께)?는|를|한테(?!크)|에게|께서|(?:세금)?계산서(?!비스)|얼마)/u;

const NOT_NAME_WORD = /^(?:이번|요번|저번|이달|올해|내년|작년|재작년|(?:상|하)반기|(?:이번|지난|저번|다음|요번)(?:달|월|주|번|해|분기|초|말)|\d.*|오늘|어제|그제|엊그제|내일|방금|아까|나중|처음|마지막|전번|말일|월말|월초|연말|연초|비고|품목|금액|단가|공급가|부가세|합계|날짜|통장|계좌|(?:세금)?계산서|영수증|(?:이)?메일|카드|홈택스|장부|거래처|회사|가게|사무실|주소|이름|거기|여기|저기|그쪽|이쪽|그곳|대신|기준|때문|\S{0,3}(?:사장|대표|과장|부장|대리|실장|팀장|이사|주임|담당자|직원)(?:님|분)?)$/u;
/** 이름과 띄어 쓴 말 바로 뒤에 "에", "에게", "한테", "앞으로"가 와서, 장부에 없는 긴 상호("한빛 인쇄에")일 수 있는가 */
function longerName(line: string, tok: string): boolean {
  const word = new RegExp(`${tok.replace(/[[\]]/g, '\\$&')} ([^\\s[\\]]{2,}?)(?:에게|한테|에| ?앞으로)(?![가-힣])`, 'u').exec(line)?.[1];
  return word !== undefined && !NOT_NAME_WORD.test(word);
}

const NAME_WORD = /^\[(?:NAME|BIZNO)_\d+\](?:말고|대신|아니고|아니라|으로|로|에|에게|한테|꺼|거|건|이|가|을|를|요|이요|예요|이에요|으로요|로요)?$/u;
const SWAP_FILLER = /^(?:아|어|음|아니|아니다|아니야|아니요|아뇨|잠깐|잠깐만|잠시만|그거|그게|그건|말고|대신|대신에|아니고|아니라|원래|원래대로|도로|다시|그냥|걸로|거로|앞으로|(?:세금)?계산서|(?:바꿔|되돌려|해|끊어|만들어|발급해)(?:줘|줘요|주세요|줄래)?|줘|줘요|주세요)$/u;
/** 카드의 거래처만 바꾸거나 되돌리자는 말인가("A 말고 B로 해 줘"). 다른 말이 하나라도 있으면("육십", "반만", "얼마 받았지?") 아니다 */
export const onlySwaps = (user: string): boolean =>
  !user.includes('][') && user.replace(/\[/g, ' [').replace(/[.,!~…]+/g, ' ').trim().split(/\s+/).every((w) => NAME_WORD.test(w) || SWAP_FILLER.test(w));

const UNREAD_AMOUNT = new RegExp(
  [
    '(?<![가-힣])(?![이삼]?십[일이삼사오육륙칠팔구]?일)(?=[가-힣]{0,6}[십백천])[일이삼사오육륙칠팔구십백천]{1,7}(?:원|으로|로|에|만|이요|요|씩)?(?![가-힣])(?! ?(?:개|장|건|번|명|박스))',
    '(?<![가-힣])(?:반만|반값|반으로|절반)',
    '(?<![가-힣])(?:두|세|네|몇|\\d+) ?배(?:로|만)?(?![가-힣])',
    '깎아|깎은|할인|올려서|내려서|\\d ?(?:%|퍼센트|프로(?![가-힣]))',
    '금액[은는이을를]? ?(?:다시|나중|이따|따로|아직|모르|몰라|다르|달라)',
  ].join('|'),
  'u',
);
const BARE_NUMBER = /(?<![\d가-힣/.:-])(?<!(?:수량|개수|번호|규격|품목)[은는을를이가]? ?)\d{1,3}(?:으로|로|에|만|이요|요|씩)?(?=[\s.,!~]*$|\s(?:해|끊|발행|발급|계산서|세금|바꿔|고쳐|수정|만들|보내|부탁|줘|주세요))/u;
/** 금액으로 들리는데 앱이 값을 읽지 못한 말만 있는가("육십", "반만", "두 배로"). 앞에 나온 금액을 대신 쓰지 않고 묻는다. 단위 없이 말로 한 수("백오십", "오백")도 만 단위인지 원인지 알 수 없어 못 읽은 것이다. 다른 칸을 물은 뒤면(bare=false) "3"처럼 숫자만 든 말은 그 답으로 본다 */
export function unreadAmount(red: Redactor, user: string, bare = true): boolean {
  const said = [...user.matchAll(/(\[AMT_\d+\])(?! ?(?:개|장|건|번|명|박스))/g)].map(([, tok]) => red.map.valueOf(tok!) ?? '');
  if (said.length) return said.every((v) => parseKrw(v) === null || /^(?=.*[일이삼사오육륙칠팔구십백천])[\d일이삼사오육륙칠팔구십백천\s]+$/u.test(v));
  const t = user.replace(/\[[A-Z]+_\d+\]/g, ' ');
  return UNREAD_AMOUNT.test(t) || (bare && BARE_NUMBER.test(t));
}

/** 모델이 금액 칸에 토큰 대신 사장님 말을 그대로 넣었거나("육십") 부호를 붙였는가("-10만원"). 앱이 못 읽은 말이라 오류로 끝내지 않고 얼마인지 묻는다 */
export const ownAmountWord = (v: unknown, said: readonly string[]): boolean =>
  typeof v === 'string' && v.trim() !== '' && (/^[-+−]\s*\[AMT_\d+\]$/u.test(v.trim()) || (!/[[\]{}]/.test(v) && said.some((u) => u.includes(v.trim()))));

const ONES = ['한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉'];
const TENS = ['열', '스물', '서른', '마흔', '쉰'];
const COUNT = `\\d{1,3}(?:,\\d{3})+|\\d+|(?:${TENS.join('|')})?(?:${ONES.join('|')})|스무|${TENS.join('|')}|[일이삼사오육칠팔구]?[십백천][일이삼사오육칠팔구십백]{0,5}`;
const COUNTER = '개|박스|상자|세트|병|통|포|롤|대|벌|켤레|자루|봉지|봉|팩|캔|권|장|건|번';
const COUNTED = `(?<![\\d.,가-힣A-Za-z])(${COUNT}) ?(${COUNTER})(?!씩|월|째|호|입|들이|당)`;
const PRICED_AFTER = /^ ?(짜리|씩)[가-힣]*/u;
const EACH_BEFORE = /(?:(?:개|박스|상자|세트|병|통|포|롤|대|벌|켤레|자루|봉지|봉|팩|캔|권)당|(?<![가-힣])각각?|단가[는가를]?|(?<![가-힣])(?:한|1) ?개(?:에|당)?) ?$/u;
const COUNT_AFTER = new RegExp(`^[ ,]*((?:[^\\s\\d[\\]]+ ){0,3}?)${COUNTED}`, 'iu');
const COUNT_BEFORE = new RegExp(`${COUNTED}(?:[을를요]|이요)?[ ,]+(?:(?:전부|모두|다) )?$`, 'iu');
const INVOICE_COUNT = /계산서[를은]? ?(?!1 ?개|한 ?개)(?:\d+|두|세|네|다섯|여섯|일곱|여덟|아홉|열) ?개|따로|각각|나눠/u;
/** 물건의 크기. 곱하지 않는다 */
const SIZE = /\d+(?:\.\d+)? ?(?:평|톤|킬로|미터|제곱미터|㎡|kg|m)(?![a-z])/iu;
const NOT_COUNT = /\d+ ?(?:월|일(?:자로?|로|에)?|년|시(?!간)|분기|차|호|층|번|주|%|프로)|\d+[/.-]\d[\d/.-]*(?! ?(?:개|박스|세트|병|자루))|(?!x\d)[A-Za-z]+-?\d+|\d+[A-Za-z]+/gu;

/** 물건 이름에 든 수("5색", "10인치", "2L", "A4"). 센 수가 아니다 */
const ITEM_SPEC = /(?<![\d.])\d+(?:\.\d+)? ?(?:색상?|인치|(?:구|호|층|인용|인승|년형|년식|등급|단계)(?![가-힣])|(?:cm|mm|ml|cc|l|g|gb|tb|mb|mah|w|v|hz|inch|oz)(?![A-Za-z]))|(?<![A-Za-z\d])(?!x\d)[A-Za-z]+-?\d+(?!\d)/giu;
/** 세는 말을 모르는 우리말 수("다섯 뭉치") */
const WORD_COUNT = new RegExp(`(?<![가-힣])(?:(?:두|세|(?<!^\\s*)네|다섯|여섯|일곱|여덟|아홉|열|스무) (?=[가-힣])|(?:한두|두세|두서너|서너|너댓|네댓|네다섯|대여섯|두어|여러|몇|수십) ?(?:${COUNTER}))`, 'u');
const ANY_COUNT = new RegExp(COUNTED, 'giu');
const TOTAL_BEFORE = /(?<![가-힣])(?:총액?|총합|합계|도합|합쳐서?|합해서?|(?:다|전부|모두) ?(?:해서|합쳐서?|합해서?))[은는이가]? ?$/u;

/** 이 금액 토큰이 물건 전체 값이라고 말한 것인가("의자 4개 총 20만원"). 금액을 하나만 말했고 계산서를 여러 장 센 말이 아닐 때만이다 */
export function saidTotal(line: string, token: string): boolean {
  const at = line.lastIndexOf(token);
  if (at < 0 || line.match(/\[AMT_\d+\]/g)!.length > 1 || new Set(line.match(/\[NAME_\d+\]/g)).size > 1) return false;
  const invoices = INVOICE_COUNT.test(line) || [...line.matchAll(ANY_COUNT)].some((m) => /^[장건번]$/u.test(m[2]!) && countOf(m[1]!) !== 1);
  return !invoices && TOTAL_BEFORE.test(line.slice(0, at)) && !/^ ?(?:짜리|씩)/u.test(line.slice(at + token.length));
}

/** 물건 값과 수. count는 셀 수 있게 말한 수(하나면 null), unclear면 수를 말했는데 곱할지 알 수 없는 것, invoices면 물건이 아니라 계산서를 센 말일 수 있는 것, each면 "개당", "씩"처럼 하나의 값이라고 못박은 것, spare는 함께 말했지만 물건을 센 것이 아닌 수(24평, 2층, 12월)다 */
export interface PricedGoods {
  count: number | null;
  unclear: boolean;
  invoices: boolean;
  each: boolean;
  spare: string[];
  /** 금액마다 계산서를 센 말에서 이 금액으로 끊을 장 수 */
  sheets?: number;
}

/** 수 뒤에 와도 물건 수의 뜻이 바뀌지 않는 말. 그 밖의 말("방 3개 도배", "12자루 세트", "3개에")이 오면 곱하지 않는다 */
const ORDER_WORD = /^(?:(?:전자)?(?:세금)?계산서|새로|다시|또|좀|하나|한|[장건번](?:만|으로)?$|그냥|빨리|지금|오늘|어제|날짜|일자|작성일|부가세|vat|별도|포함|공급가|끊|발급|발행|해|하자|할|만들|작성|보내|부탁|줘|주세|바꿔|바꾸|고쳐|변경|수정|고마|감사|지난|저번|이번|[거걸건]|입니다|이에요|예요)/iu;
const ITEM_NOTE = /(?:품목|비고|메모)[은는이가에]? .*$/u;
/** 바로 앞에 오면 물건이 아니라 일의 범위를 센 말("도배 방 3개") */
const PLACE_BEFORE = /(?:방|칸|층|집|곳|실|창문|묶음) $/u;
const orderOnly = (tail: string): boolean =>
  tail.replace(ITEM_NOTE, ' ').replace(/(?<!\d)1 ?[장건번]/gu, ' ').replace(NOT_COUNT, ' ').replace(/^(?:으로|로|을|를|만|요|이요|이에요|예요|은|는|값으로|값)(?= |$|[.,!~])/u, ' ')
    .split(/[\s.,!~]+/u).every((w) => !w || ORDER_WORD.test(w));

function countOf(said: string): number | null {
  const n = Number(said.replace(/,/g, ''));
  if (Number.isInteger(n)) return n;
  if (said === '스무') return 20;
  const ten = TENS.findIndex((t) => said.startsWith(t));
  const one = ONES.indexOf(ten < 0 ? said : said.slice(TENS[ten]!.length));
  return ten >= 0 || one >= 0 ? (ten + 1) * 10 + one + 1 : parseKrw(said);
}

const SHEET_PART = new RegExp(`^원? ?짜리 ?(?:(?:세금)?계산서 ?)?(?:하나|(${COUNT}) ?([장건개]))(?=[ ,.!~]|이?랑|하고|이고|만|$)`, 'u');
const SHEET_JOIN = /^(?:이?랑|하고|이고|그리고|및|[ ,]|\[(?:NAME|BIZNO)_\d+\](?:에게|에|한테|은|는)?)*$/u;
/** "200원짜리 하나랑 300원짜리 하나"처럼 금액마다 하나씩, 몇 장씩 센 말에서 한 거래처가 부른 이 금액의 장 수. 물건을 둘 이상 셌거나 다른 말이 섞였으면 null이다 */
function listedSheets(said: string, token: string): number | null {
  const all = [...said.matchAll(/\[AMT_\d+\]/g)];
  if (all.length < 2 || new RegExp(COUNTED, 'iu').test(said.slice(0, all[0]!.index))) return null;
  const mine = new Map<string, number>();
  for (const [i, m] of all.entries()) {
    const rest = said.slice(m.index + m[0].length, all[i + 1]?.index);
    const part = SHEET_PART.exec(rest);
    const n = part && (part[1] ? countOf(part[1]) : 1);
    if (!part || !n || n > INVOICE_COPIES_MAX || (part[2] === '개' && n !== 1)) return null;
    const tail = rest.slice(part[0].length);
    if (all[i + 1] ? !SHEET_JOIN.test(tail) : !orderOnly(tail)) return null;
    const whose = said.slice(0, m.index).match(/\[(?:NAME|BIZNO)_\d+\]/g)?.at(-1) ?? '';
    if (m[0] === token) mine.set(whose, (mine.get(whose) ?? 0) + n);
  }
  const [sheets, ...others] = new Set(mine.values());
  return sheets !== undefined && !others.length && sheets <= INVOICE_COPIES_MAX ? sheets : null;
}

/**
 * 이 금액 토큰이 물건 하나의 값("5만원짜리", "개당 5만원", "5만원씩")이면 함께 말한 물건 수를 읽는다("5만원짜리 의자 4개", "의자 4개 5만원짜리로" → 4). 아니면 null이다.
 * 개·자루·박스처럼 물건을 세는 말이 붙은 수가 하나뿐일 때만 count를 낸다. 넓이, 무게, 횟수, 사람과 모르는 말은 곱하지 않는다.
 * 장·건·번으로 세거나 계산서를 센 말("5만원짜리 4장", "5만원짜리 계산서 4개")은 invoices다.
 */
export function pricedGoods(line: string, token: string): PricedGoods | null {
  const at = line.lastIndexOf(token);
  if (at < 0) return null;
  const said = line.split(PICKED)[0]!;
  const head = said.slice(0, at);
  const rest = said.slice(at + token.length);
  const mark = PRICED_AFTER.exec(rest);
  const lead = EACH_BEFORE.exec(head)?.[0] ?? '';
  const each = lead !== '' || mark?.[1] === '씩';
  if (!mark && !each) return null;
  const sheets = listedSheets(said, token);
  if (sheets !== null) return { count: null, unclear: false, invoices: false, each: false, spare: [], sheets };
  const several = new Set(said.match(/\[NAME_\d+\]/g)).size > 1;
  const flat = (t: string) => t.replace(/\[(?:NAME|BIZNO)_\d+\][가-힣]*/g, ' ').replace(ITEM_SPEC, ' ').replace(/ +/g, ' ');
  const from = head.slice(0, head.length - lead.length);
  const before = `${flat(several ? from.slice(Math.max(0, from.lastIndexOf('[NAME_'))) : from).trimEnd()} `;
  const tail = rest.slice(mark?.[0].length ?? 0).replace(/^원?(?:으로|로|에|이고|이요|요|이에요|예요)?(?=[ ,.!]|$)/u, '');
  const next = several ? tail.indexOf('[NAME_') : -1;
  const after = flat(next < 0 ? tail : tail.slice(0, next));
  const own = `${before}\n${after}`;
  const hit = COUNT_AFTER.exec(after);
  const back = hit ? null : COUNT_BEFORE.exec(before);
  if (several && mark?.[1] !== '짜리') {
    const shared = new Set(said.match(/\[NAME_\d+\]/g)).size > said.match(/\[AMT_\d+\]/g)!.length;
    if (shared || (!hit && !back)) return shared && [...said.matchAll(ANY_COUNT)].some((m) => !/^[장건번]$/u.test(m[2]!)) ? { count: null, unclear: true, invoices: false, each, spare: [] } : null;
  }
  const [n, counter] = hit ? [hit[2]!, hit[3]!] : [back?.[1], back?.[2]];
  const invoices = INVOICE_COUNT.test(own) || (counter !== undefined && /^[장건번]$/u.test(counter));
  const numbers = (t: string) => t.replace(/\[[A-Z]+_\d+\](?! ?(?:개|박스|세트|병|자루)(?![가-힣]))/g, ' ').replace(NOT_COUNT, ' ');
  const sized = SIZE.test(own);
  const told = { count: null, unclear: false, invoices, each, spare: said.replace(/\[[A-Z]+_\d+\]/g, ' ').match(/\d+/g) ?? [] };
  if (n === undefined) {
    const left = numbers(own.replace(new RegExp(SIZE.source, 'giu'), ' '));
    return { ...told, unclear: /\d/.test(left) || WORD_COUNT.test(left) || /\[ADDR_\d+\][가-힣]/u.test(own) };
  }
  const others = numbers(own.replace(hit ? hit[0].slice(hit[1]!.length) : back![0], ' ').replace(/(?<!\d)1 ?[장건번]/gu, ' '));
  const words = hit?.[1] ?? before.slice(0, back!.index);
  const count = countOf(n);
  const end = hit ? after.slice(hit[0].length) : after;
  const plain =
    !sized && !/\d/.test(others) && !own.replace(/ /g, '').includes('[AMT_') && !/(?:랑|하고|그리고|및) /u.test(words) && !PLACE_BEFORE.test(words) &&
    orderOnly(count === 1 || /^[장건]$/u.test(counter!) ? end.replace(/^ ?더(?![가-힣]{2})/u, ' ') : end);
  if (!plain) return { ...told, unclear: true };
  return { ...told, count: count === 1 ? null : count, unclear: count === null };
}

const TIMES = '[x×*@]|곱하기';
const UNIT_PRICE = new RegExp(
  `(?:(?<![식강성서사])당|(?<![가-힣])각각?|각자|개별|낱개로?|건별|똑같이|하루에?|${TIMES}|(?<![\\d가-힣])(?:매? ?[월주달]|하나에?|(?:한|1) ?[가-힣]{1,3}?에?)) ?(?=\\[AMT_)|\\[AMT_\\d+\\] ?(?:씩|${TIMES})|단가|시급|일당|일급`,
  'iu',
);
const MEASURE = 'kg|g|t|m|㎡|L|ml|EA|킬로|키로|그램|톤|미터|평|리터|시간|명|마리|곳|군데|인분|회|매|부|식|판|묶음|포대|일|달|개월|주|칸|줄';
const NOT_COUNTER = '(?:으로|로|은|는|이|가|을|를|에|도|와|과|의|요|이요)(?![가-힣])|[원만천백억호동월입]|일(?:자|로|에|날)|들이|번지';
const SPOKEN_COUNT = ['', '', '둘|이틀', '셋|사흘', '넷|나흘', '다섯|닷새', '여섯|엿새', '일곱|이레', '여덟|여드레', '아홉|아흐레', '열|열흘'];
const WORD_NUMBER = new RegExp(`(?<![가-힣])((?:${TENS.join('|')})?(?:${ONES.join('|')})|스무|${TENS.join('|')})(?: (?=[가-힣])|(?=달|사람|곳|군데|마리|칸|줄|시간|명|부|매|주|${COUNTER}))`, 'gu');

/**
 * 모델이 준 수량이 사장님 말에 어떻게 있는가. 뒤에 세는 말이 붙었으면("1205개", "10kg", "네 자루", "x 10", "수량 10") counted,
 * 수만 있으면("볼펜 1205 300만원", "1205호") bare, 없으면 unsaid다. lines는 오래된 것부터이고, 지금 한 말에 그 수가 있으면 지금 말로만 본다.
 */
export function quantitySaid(lines: readonly string[], quantity: number): 'counted' | 'bare' | 'unsaid' {
  const number = `(?<![\\d.,/-])(?:${quantity}|${quantity.toLocaleString('en-US')})(?![\\d/-]|[.,]\\d)`;
  const flat = lines.map((line) => line.replace(/\[[A-Z]+_\d+\]/g, '[]').replace(/\d+월 ?\d+일(?:자?로|자|에)?/gu, ' '));
  const bare = new RegExp(number, 'u');
  const counted = new RegExp(
    `(?<![A-Za-z])${number}(?: ?(?:${COUNTER}|${MEASURE})(?!입|들이|당|[A-Za-z])|(?=[A-Za-z가-힣㎡])(?!${NOT_COUNTER})| ?(?:${TIMES}))|(?:수량[은을이]?|${TIMES}) ?${number}|^\\s*${number}\\s*$`,
    'iu',
  );
  const now = flat.at(-1) ?? '';
  const from = bare.test(now) ? [now] : flat;
  const said = (line: string): boolean =>
    counted.test(line) || [...line.matchAll(ANY_COUNT), ...line.matchAll(WORD_NUMBER)].some((m) => !/\d/.test(m[1]!) && countOf(m[1]!) === quantity) ||
    new RegExp(`(?<![가-힣])(?:${SPOKEN_COUNT[quantity] || '(?!)'})(?![가-힣]{2})`, 'u').test(line);
  return from.some(said) ? 'counted' : from.some((line) => bare.test(line)) ? 'bare' : 'unsaid';
}

/** 이 금액 바로 앞에서 합계라고 말했는가("5장 총 25만원", "5건 다 해서 25만원") */
export const saysTotal = (line: string, token: string): boolean => {
  const at = line.lastIndexOf(token);
  return at >= 0 && TOTAL_BEFORE.test(line.slice(0, at)) && !/^ ?(?:짜리|씩)/u.test(line.slice(at + token.length));
};

const GOODS_COUNTER = `${COUNTER.replace(/\|건\|번$/u, '')}|kg|g|t|m|㎡|L|ml|EA|킬로|키로|그램|톤|미터|평|리터|마리|매|부|식|판|묶음|포대|칸|줄`;
/** 이보다 작은 금액은 물건 하나의 값일 때가 많다("볼펜 1000개 500원") */
const SMALL_PRICE = 10_000;
const COUNT_RIGHT_BEFORE = new RegExp(`(?<![\\d.,A-Za-z가-힣])(?:\\d{1,3}(?:,\\d{3})+|\\d+|(?:${TENS.join('|')})?(?:${ONES.join('|')})|스무|${TENS.join('|')}) ?(?:${GOODS_COUNTER})(?:[을를]|에)?,? ?(?:(?:전부|모두|다) )?$`, 'iu');

/** "의자 4개 20만원 끊어줘"처럼 센 수 바로 뒤에 금액 하나만 말하고 부탁으로 끝냈는가. 하나의 값이라는 말이 없으면 그 금액이 합계다. 시간·사람·횟수를 센 말과 작은 금액은 하나의 값일 때가 많아 아니다 */
export function countThenTotal(line: string, token: string, won: number | null): boolean {
  const said = line.split(PICKED)[0]!;
  const at = said.lastIndexOf(token);
  return at >= 0 && won !== null && won >= SMALL_PRICE && said.match(/\[AMT_\d+\]/g)!.length === 1 && !saysUnitPrice(said) && COUNT_RIGHT_BEFORE.test(said.slice(0, at)) && orderOnly(said.slice(at + token.length));
}

/** 이 말이 하나의 값을 말했는가("kg당 5만원", "5만원씩", "하나에 5만원", "3만원 x 10") */
export const saysUnitPrice = (line: string): boolean => UNIT_PRICE.test(line);

const ITEM_COUNT_END = new RegExp(`(?:^|[ ,]+|(?=[(]))[(]?${COUNTED}[)]?$`, 'iu');
const ITEM_COUNT_START = new RegExp(`^${COUNTED}[ ,]+(?!들이|묶음|세트|짜리)`, 'iu');
/** 품목에서 수량 칸에 따로 넣은 수를 뺀다("볼펜 10자루", 10 → "볼펜"). 다른 수("생수 2L")는 그대로 둔다 */
export function itemWithoutCount(item: string, count: number): string | null {
  const cut = (t: string, re: RegExp) => t.replace(re, (all, said: string) => (countOf(said) === count ? '' : all)).trim();
  return cut(cut(item.trim(), ITEM_COUNT_END), ITEM_COUNT_START) || null;
}

/** 이 말이 장부의 상호를 다른 말 없이 부르고 뒤에서 마다하지도 않는가. "한빛인쇄에", "한빛 인쇄에", "한빛 아닌데요"는 아니다 */
export function plainlyNamed(user: string, tok: string, spaced: boolean): boolean {
  return !gluedName(user, tok, spaced) && !longerName(user, tok) && !refused(user.slice(user.lastIndexOf(tok) + tok.length));
}

const ONE_SYLLABLE_WORDS = new Set([...'좀또꼭더다잘딱막쫌왜총약각첫새앞뒤몇한두세네전분씨및등']);
function trailingSyllable(after: string): boolean {
  const m = /^ ([가-힣])/u.exec(after);
  if (!m || ONE_SYLLABLE_WORDS.has(m[1]!) || NAME_TAIL.exec(after.slice(1))?.[0]) return false;
  return NAME_TAIL.test(after.slice(2));
}

/**
 * 오타 거래처 별칭: 문장 속 낱말 중 거래처 상호(3자 이상)와 길이가 같고 한 글자만 다르며(대소문자는 같은 글자로 본다), 이미 있는 이름(대소문자 무시)이 아니고,
 * 그렇게 가까운 거래처가 정확히 하나인 것. 둘 이상에 가까우면(A상사·B상사 사이의 C상사) 고르지 않는다.
 * 금액에 걸친 낱말은 오타가 아니다("삼천리"가 있을 때 "12만삼천원"의 "삼천원").
 * 장부 이름(공백·대소문자 무시)이 든 낱말은 오타로 보기 전에 따진다. 이름 바로 뒤가 조사면(A상사몰이 있을 때 "A상사에") 정확한 이름이 이기니 별칭을 만들지 않는다.
 * 든 이름이 이 거래처 이름의 앞이고 남은 글자가 둘 이상이면 긴 이름의 오타다. 그 밖("A상사물")은 어느 거래처인지 모르니 recordId null로 돌려 가리기만 한다(되묻기).
 */
export function typoAliases(text: string, cps: Array<{ recordId: string; name: string }>, known: ReadonlySet<string>): Array<{ recordId: string | null; alias: string; name?: string }> {
  const line = normalizeForRedaction(text);
  const t = [...line];
  const said = [AMOUNT_RE, SAID_NUMBER].flatMap((re) => [...line.matchAll(re)]).map((m) => [[...line.slice(0, m.index)].length, [...line.slice(0, m.index + m[0].length)].length] as const);
  const hits = new Map<string, Set<string>>();
  const hitNames = new Map<string, Set<string>>();
  const asks = new Set<string>();
  const knownLow = [...known].map((k) => k.replace(/\s+/g, '').toLowerCase()).filter((k) => [...k].length >= 2);
  const knownSet = new Set(knownLow);
  for (const c of cps) {
    const n = [...normalizeForRedaction(c.name).trim().toLowerCase()];
    if (n.length < 3) continue;
    for (let i = 0; i + n.length <= t.length; i++) {
      const w = t.slice(i, i + n.length);
      if (!w.every((ch) => /[\p{L}\p{N}]/u.test(ch))) continue;
      const word = w.join('');
      if (ONLY_NUMBER.test(word) || said.some(([a, b]) => i < b && i + n.length > a)) continue;
      const low = word.toLowerCase();
      if (knownSet.has(low) || [...low].filter((ch, k) => ch !== n[k]).length !== 1) continue;
      const inner = knownLow.filter((k) => low.includes(k));
      if (inner.length) {
        const head = inner.filter((k) => low.startsWith(k)).sort((x, y) => [...y].length - [...x].length)[0];
        const len = head ? [...head].length : 0;
        if (head && NAME_TAIL.test(t.slice(i + len).join(''))) continue;
        if (!(head && n.join('').startsWith(head) && n.length - len >= 2)) {
          asks.add(word);
          continue;
        }
      }
      if (low.at(-1) !== n.at(-1) && CASE_JOSA.test(t.slice(i + n.length - 1).join(''))) {
        asks.add(word);
        continue;
      }
      (hits.get(word) ?? hits.set(word, new Set()).get(word)!).add(c.recordId);
      (hitNames.get(word) ?? hitNames.set(word, new Set()).get(word)!).add(nameCore(c.name));
    }
  }
  const sameName = (alias: string) => (hitNames.get(alias)!.size === 1 ? [...hitNames.get(alias)!][0]! : null);
  return [
    ...[...hits].filter(([alias, ids]) => ids.size === 1 && !asks.has(alias)).map(([alias, ids]) => ({ recordId: [...ids][0]!, alias })),
    ...[...hits].filter(([alias, ids]) => ids.size > 1 && !asks.has(alias) && sameName(alias)).map(([alias]) => ({ recordId: null, alias, name: sameName(alias)! })),
    ...[...asks].map((alias) => ({ recordId: null, alias })),
  ];
}

const ISSUE_VERB_RE = /(?:끊|떼|뗴|발급|발행|세금\s?계산서|세계|계산서|전자\s?세금|세금계산|tax\s?invoice)/iu;
const INVOICE_WORD_RE = /계산서|세계|전자|tax/iu;
const CERT_WORD_RE = /증명서|확인서/u;
const ASK_END_RE = /^\s?(?:줘|주|줄|달|해|하|할|자|게|께|ㄱ|고고|부탁|드|요청|좀|요|\?|$)/u;
const NOT_ISSUE_RE = /(?:끊은|끊었|뗀|뗐|발급한|발급했|발행한|발행했|발급된|발급 된|기록|내역|목록|보여|알려|얼마|몇\s?건|몇 개|언제|있어\?|있나|했어\?|했나|됐어|됐나|취소|수정|정정|지워|삭제|깎|반품|환불|돌려\s?받|조회|확인|받았|줬|맞아|맞지|지\s?마|말고|말아|안\s?해|받을\s?돈|못\s?받|입금|매출|합계|어떻게|뭐야|무슨|왜)/u;
const AMOUNT_ASK_RE = /\[AMT_\d+\]\s?(?:짜리|어치|만큼|으로|로)?\s?(?:하나|한 장|한장|한 건|한건)?\s?(?:해|좀|부탁|ㄱㄱ|고고|요청|줘|주세요)/u;

export interface IssueIntent {
  issue: boolean;
  amount: boolean;
  counterparty: boolean;
}

/**
 * 가린 사용자 문장(토큰이 든 글)에서 발급 의도를 읽는다. 모델이 놓쳐도 앱이 발급 흐름(카드 만들기·되묻기)으로 잇게 하는 안전망이다.
 * - "[AMT_1] 끊어줘", "[NAME_1] [AMT_1] 떼 줘", "[AMT_1] 발급해줘", "계산서 [AMT_1]", "[NAME_1] [AMT_1] 해 줘" → 발급
 * - "지난주 끊은 거 보여 줘", "[NAME_1] 발급한 거 얼마야", "발급 취소해 줘" → 발급 아님(조회·취소)
 * 이름 없이 "[AMT_1]"만 있고 시키는 말도 없으면 발급으로 보지 않는다("[AMT_1] 들어왔어?" 같은 말).
 * 증명서를 떼 달라는 말("납세증명서 발급해 줘")도 세금계산서 발급이 아니다.
 */
export function issueIntent(masked: string): IssueIntent {
  const t = masked.replace(/\s+/g, ' ').trim();
  const amount = /\[AMT_\d+\]/u.test(t);
  const counterparty = /\[NAME_\d+\]/u.test(t);
  const base = { amount, counterparty };
  if (!t || NOT_ISSUE_RE.test(t)) return { issue: false, ...base };
  if (!amount && (certDocOf(t) || CERT_WORD_RE.test(t)) && !INVOICE_WORD_RE.test(t)) return { issue: false, ...base };
  const verb = ISSUE_VERB_RE.exec(t);
  if (verb) {
    const after = t.slice(verb.index + verb[0].length).replace(/^\s?(?:[어아여을를]|어\s?서)?/u, '');
    const noun = INVOICE_WORD_RE.test(verb[0]);
    if (ASK_END_RE.test(after) || (noun && (amount || counterparty))) return { issue: true, ...base };
  }
  if (amount && AMOUNT_ASK_RE.test(t)) return { issue: true, ...base };
  if (amount && counterparty && t.replace(/\[(?:AMT|NAME)_\d+\]/gu, '').replace(/[\s.,!~]/gu, '').length <= 3) return { issue: true, ...base };
  return { issue: false, ...base };
}
