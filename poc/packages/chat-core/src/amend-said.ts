import { PICKED } from './rules.ts';
import type { Vat } from './tables.ts';

/**
 * 수정세금계산서에서 말한 금액의 뜻. new는 고친 뒤의 값("290만원으로 고쳐 줘"), less와 more는 줄이거나 늘린 만큼("10만원 줄여 줘"),
 * unclear는 사장님이 카드에서 넣을 금액이다.
 */
export type AmendAmountMeans = 'new' | 'less' | 'more' | 'unclear';

export interface AmendAmountSaid {
  means: AmendAmountMeans;
  /** 말에 부가세 포함, 별도가 있으면 그 값 */
  vat: Vat | null;
  /** 지금 한 말에 든 금액인가. 앞서 한 말의 금액을 모델이 다시 넘긴 것이면 false */
  now: boolean;
}

/**
 * 말 전체가 금액 하나와 분명한 동사 하나(거래처 이름, "계산서", 부가세 말은 있어도 된다)일 때만 뜻을 정한다. 나머지는 모두 unclear라 카드가 비어 있다.
 * 못 알아들은 말이 있어도 낱말을 늘리지 않는다. 틀린 금액보다 빈칸이 낫다.
 */
const LINE_MAX = 60;
const EARLIER = 6;
const WHO = String.raw`(?:\[NAME_\d+\](?:한테|에게)? )?(?:(?:세금)?계산서(?:에서|를)? )?`;
const ASK = '(?:줘|줘요|줧|주세요|주십시오)';
const AGREED = '기로 ?했(?:어|어요|다|습니다)';
const NEW = new RegExp(`^${WHO}(?:(금액|공급가액|합계)(?:을|를|만)? ?)?#원? ?으?로 ?(?:좀 )?(?:바꿔|고쳐|수정해|줄여) ?${ASK}$`, 'u');
const LESS = new RegExp(`^${WHO}#원?(?:만|을)? ?(?:좀 )?(?:(?:줄여|깎아|빼|낮춰|내려) ?${ASK}|(?:덜 ?받|깎|깎아 ?주)${AGREED})$`, 'u');
const MORE = new RegExp(`^${WHO}#원?(?:만|을)? ?(?:좀 )?(?:(?:올려|늘려) ?${ASK}|더 ?받${AGREED})$`, 'u');
const VAT_WORD = /(?:^| |(?<=[\]원]))(?:부가세|세금|vat) ?(포함|별도)(?:해서|이야|이에요|입니다)?(?= |$)/iu;

/** 고칠 계산서를 고르거나 고쳐 달라고만 한 말의 낱말. 앞뒤 말은 이것뿐이어야 한다. */
const NEUTRAL = new RegExp(
  `^(?:${[
    String.raw`\[NAME_\d+\](?:거|건|요)?`, String.raw`\[BIZNO_\d+\]`, '(?:세금)?계산서(?:를|요)?', String.raw`\d{1,2}월(?:에|달)?`, String.raw`\d{1,2}일(?:에|자|날|거)?`, '오늘', '어제', '이번', '지난', '달', '이번달', '지난달',
    '끊은', '발급한', '거', '건', '그거', '이거', '금액이', '틀렸어요?', '바뀌었어요?', '바뀐', '거야', '잘못', '끊었어요?', '다시', '좀', `(?:고쳐|바꿔|수정해)(?:${ASK})?`, ASK, '수정', '첫', String.raw`(?:첫|두|세|네|\d)?번째(?:거|요)?`, '네', '응', '예', '아',
  ].join('|')})$`,
  'u',
);

const UNCLEAR = { means: 'unclear', vat: null } as const;
const plain = (line: string): string => line.replace(/[\s.!~,]+/g, ' ').trim();
const isNeutral = (line: string): boolean => {
  const said = line.split(PICKED)[0]!;
  return said.length <= LINE_MAX && plain(said).split(' ').every((w) => w === '' || NEUTRAL.test(w));
};

function read(line: string, token: string): { means: AmendAmountMeans; vat: Vat | null } {
  if (line.length > LINE_MAX) return UNCLEAR;
  const vatWord = VAT_WORD.exec(plain(line));
  const said = plain(plain(line).replace(VAT_WORD, ' ')).replace(token, '#');
  const vat = vatWord ? (vatWord[1] === '포함' ? 'included' : 'separate') : null;
  if (LESS.test(said)) return { means: 'less', vat };
  if (MORE.test(said)) return { means: 'more', vat };
  const priced = NEW.exec(said);
  if (!priced) return UNCLEAR;
  const by = priced[1] === '합계' ? 'included' : priced[1] === '공급가액' ? 'separate' : null;
  return vat && by && vat !== by ? UNCLEAR : { means: 'new', vat: vat ?? by };
}

/** 도구 인자의 금액이 사장님 말의 금액 토큰이면 그 토큰. 장부 값 슬롯이면 null이다. */
export const amountToken = (v: unknown): string | null => (/^\s*(\[AMT_\d+\])\s*$/u.exec(String(v ?? ''))?.[1] ?? null);

/**
 * 사장님이 한 말들(가린 글, 오래된 것부터, 끝이 지금 한 말)에서 그 금액이 무슨 뜻인지 읽는다. PC와 폰 대화가 같이 쓴다.
 * token이 null이면 사장님이 말하지 않은 금액(장부에서 가져온 값)이다.
 */
export function amendAmountSaid(lines: readonly string[], token: string | null): AmendAmountSaid {
  const at = token === null ? -1 : lines.findLastIndex((line) => line.includes(token));
  if (token === null || at < 0) return { ...UNCLEAR, now: false };
  const settled = lines.slice(Math.max(0, at - EARLIER)).every((line, i) => i === Math.min(at, EARLIER) || isNeutral(line));
  return { ...(settled ? read(lines[at]!, token) : UNCLEAR), now: at === lines.length - 1 };
}

/**
 * 사장님 말에서 이 금액이 새로 끊을 금액 전부인가(order), 이미 있는 금액을 바꾸라는 말인가(change),
 * 끊으라는 말이지만 그 안의 깎거나 더할 만큼인가(part). diff는 change가 "…으로 고쳐 줘"가 아니라 줄이고 늘릴 만큼이라는 뜻이다.
 */
export interface AmountRole {
  role: 'order' | 'change' | 'part';
  diff: boolean;
  /** 읽은 금액. 모델이 넘긴 금액이 없으면 그 말의 하나뿐인 금액이다. */
  token: string | null;
}

const ORDER = /끊어(?! ?준|졌)|끊자|끊을|발급(?! ?(?:한|했|된|됐))|발행(?! ?(?:한|했|된|됐))|만들어(?!진|졌)|청구해|보내 ?(?:줘|주)|써 ?(?:줘|주)|처럼|똑같이|새로|한 ?장|계산서 ?(?:하나 ?|좀 ?)?(?:해|부탁)/gu;
const AGAIN = /(?:수정|정정|재|다시) ?$/u;
const CHANGE = /깎|줄[여이일었]|낮[춰추]|내려(?! ?받)|내리|빼(?! ?먹)|뺀|뺐|뺄|할인(?! ?없)|에누리|디씨|차감|감액|더해|더하|올[려리]|늘[려리]|인상|추가[해하]|환불|반품/u;
const RECEIVE = /(?:더|덜) ?받/u;
const RECEIVED = /(?:더|덜) ?받(?:은|을|았|기로)/u;
const OTHER_FIELD = /품목|비고|메일|작성일|날짜|수량/u;
const LESS_BEFORE = /(?:할인|에누리|디씨|dc|마이너스)(?:액|은|을)? ?$|-$/iu;
const TO = /^원? ?(?:으로|로)(?= |$|[가-힣])/u;
const FIX = /^원? ?(?:으로|로) ?(?:좀 |다시 )?(?:바꿔|바꾸|고쳐|고치|수정|정정|변경|줄여|낮춰|내려|올려|깎아|인상)/u;
const NEAR = 25;

/** 끊으라는 말마다 잘라 금액이 어느 말에 딸렸는지 본다("A상사 10만원 끊어주고 B상사 5만원 깎아줘"). */
function clauses(line: string): Array<{ text: string; order: boolean }> {
  const out: Array<{ text: string; order: boolean }> = [];
  let from = 0;
  for (const m of line.matchAll(ORDER)) {
    if (AGAIN.test(line.slice(Math.max(0, m.index - 4), m.index))) continue;
    const to = m.index + m[0].length;
    out.push({ text: line.slice(from, to), order: true });
    from = to;
  }
  out.push({ text: line.slice(from), order: false });
  return out;
}

function roleIn(line: string, token: string): AmountRole {
  const { text, order } = clauses(line).find((c) => c.text.includes(token))!;
  const said = [...text.matchAll(/\[AMT_\d+\]/g)].map((m, i, all) => {
    const end = m.index + m[0].length;
    return { token: m[0], before: text.slice(i ? all[i - 1]!.index + all[i - 1]![0].length : 0, m.index), after: text.slice(end, Math.min(all[i + 1]?.index ?? text.length, end + NEAR)) };
  });
  const isDiff = (m: (typeof said)[number]): boolean => {
    if (TO.test(m.after)) return false;
    if (LESS_BEFORE.test(m.before)) return true;
    const at = CHANGE.exec(m.after) ?? (order && RECEIVED.test(m.after) ? null : RECEIVE.exec(m.after));
    return at !== null && !OTHER_FIELD.test(m.after.slice(0, at.index));
  };
  const diff = said.some(isDiff);
  const own = said.find((m) => m.token === token)!;
  if (order) return { role: diff && !TO.test(own.after) ? 'part' : 'order', diff, token };
  return { role: diff || said.some((m) => FIX.test(m.after)) ? 'change' : 'order', diff: diff && !TO.test(own.after), token };
}

const spokenLine = (line: string): string => plain(line).replace(/(?:부가세|세금|vat)[는를은]? ?(?:포함|별도|빼고)(?:해서|한|된)?(?=(?:으로|로)?(?: |$))/giu, ' ').replace(/ +/g, ' ').trim();

/**
 * lines는 사장님이 한 말들(가린 글, 끝이 지금 한 말), tokens는 모델이 넘긴 금액들이다. 새 계산서나 아직 안 끊은 카드에 금액을 넣기 전에 본다.
 * 지금 말이 거래처나 날짜만 고른 답이면 그 앞의 말을 본다.
 */
export function amountRole(lines: readonly string[], tokens: ReadonlyArray<string | null>): AmountRole {
  const said = lines.map(spokenLine);
  const given = tokens.filter((t): t is string => t !== null && said.some((line) => line.includes(t)));
  const at = said.findLastIndex((_, i) => !isNeutral(lines[i]!));
  const only = at < 0 ? [] : [...new Set(said[at]!.match(/\[AMT_\d+\]/g) ?? [])];
  const read = given.length
    ? given.map((t) => ({ i: said.findLastIndex((line) => line.includes(t)), t }))
    : only.map((t) => ({ i: at, t }));
  const roles = read.map(({ i, t }) => {
    const r = roleIn(said[i]!, t);
    return r.role === 'change' && i < at && asksOrder(lines[at]!) ? { ...r, role: 'part' as const } : r;
  });
  const hit = roles.find((r) => r.role === 'change') ?? roles.find((r) => r.role === 'part');
  if (!hit) return { role: 'order', diff: false, token: null };
  return given.length || only.length === 1 ? hit : { ...hit, token: null };
}

/**
 * 새 계산서를 만들라는 도구 앞에서 할 일. draft는 그대로, ask는 금액을 되묻기, amend는 이미 끊은 계산서를 고치는 카드다.
 * drafting은 고칠 새 계산서 카드가 열려 있거나 그 빈 칸을 앱이 막 물은 때다. 그때 "290만원으로 고쳐 줘"는 새 계산서의 금액이다.
 */
export function newInvoiceFor(role: AmountRole, drafting: boolean): 'draft' | 'ask' | 'amend' {
  if (role.role === 'order' || (drafting && !role.diff)) return 'draft';
  return drafting || role.role === 'part' ? 'ask' : 'amend';
}

/** 앱이 새 계산서의 빈 칸을 물었고 최근에 끊어 달라고 한 말이 있는가 */
export const fillingOrder = (lines: readonly string[], asked: string | null): boolean => asked !== null && asked !== 'counterparty' && lines.slice(-4, -1).some(asksOrder);

/** 새로 끊어 달라는 말인가. "수정 발급", "다시 끊어"는 아니다. */
export const asksOrder = (line: string): boolean => clauses(spokenLine(line)).some((c) => c.order);

/** "11월 5일 거"처럼 날짜로 계산서를 고른 말인가. 이런 날짜는 바꿀 작성일이 아니다. */
export const picksByDate = (line: string): boolean => /(?:\d ?일|오늘|어제)(?:자|에)? ?(?:거|건|것|꺼|계산서|끊은|발급한)/u.test(line) && !/작성일|날짜|(?:일|오늘|어제)(?:자)?(?:로|으로)/u.test(line);
