import { EMAIL_RE, ENTITY_KINDS, TOKEN_RE, normalizeForRedaction, numericSpans } from '@sax/redaction';
import { ledgerFigures } from './rules.ts';
import { AGENT_SHOW_MAX, CHAT_REPLY_MAX_CHARS, calcAnywhere, calcParts, slotAnywhere } from './tables.ts';

/** D04 §3 고정 문구(세무 판단 거절). 데스크톱·폰 화면 문구와 같다. */
export const CHAT_ADVICE_TEXT = '세무 판단은 하지 않아요. 세무 대리인과 상담해 주세요.';

/** 비밀 값(비밀번호, 주민번호)을 보여 달라거나 기억해 달라는 말에 할 수 없다고 답할 때(cannot secret). 어디에도 보여 주지 않는다. */
export const CHAT_SECRET_HELP_TEXT = '비밀번호나 주민번호 같은 값은 기억하지 않고, 보여 드리지도 않아요.';

const SECRET_LABEL = '(?:^|[^a-z])(?:비밀\\s?번호|비번|패스워드|암호|password|passwd|pw|pin)';
const SECRET_SAID = new RegExp(`${SECRET_LABEL}\\s*(?:(?:는|은|이|가|을|를|:|=)\\s*["'“”‘’]*[!-~]{4,}|\\s["'“”‘’]*(?=[!-~]*\\d)[!-~]{4,})`, 'i');

/**
 * 대화창 비밀 DLP(D04 §4 B-15, 최소판): "비밀번호는 abcd1234"처럼 비밀 값을 적은 문장은 모델로 보내지 않는다(chat.secret_rejected,
 * 화면은 "비밀번호는 대화창에 입력하지 마세요"). "비밀번호 잊어버렸어" 같은 말은 값이 없어 걸리지 않는다.
 */
export function chatSecretShaped(text: string): boolean {
  return SECRET_SAID.test(normalizeForRedaction(text));
}

/**
 * 답 문장의 세무 판단 말(띄어쓰기 없앤 문장에 맞춘다). 입력 쪽 판정은 모델(intent_route_v1 mentions_tax_advice)이 하고,
 * 이것은 모델이 만든 문장을 보여 주기 전 마지막 차단이라 넓게 잡는다(오탐은 고정 문구가 나갈 뿐이다).
 * "세금계산서 발급"·"납세증명서"·"부가세 별도" 같은 발급 안내와 신고 기한·장부 세액 같은 사실은 걸리지 않아야 한다(tests/chat-respond.test.ts).
 */
export const CHAT_ADVICE_PATTERNS: readonly RegExp[] = [
  /절세/,
  /공제/,
  /필요경비/,
  /(경비|비용)(으로|로)?(처리|인정|산입|넣)/,
  /(환급|감면|가산세)/,
  /(신고|납부)(방법|안하)/,
  /(세금|부가세|부가가치세|종소세|종합소득세|법인세|소득세|원천세)(을|를|은|는|이|가)?(얼마|약|대략|\d[\d,.]*[원만천억]|줄|아끼|덜)/,
];

export function chatAdviceMentioned(text: string): boolean {
  const t = text.replace(/\s+/g, '');
  return CHAT_ADVICE_PATTERNS.some((p) => p.test(t));
}

const SECRET_WORD = /비밀번호|비번|패스워드|암호|OTP|인증서|보안카드/i;
const SECRET_GIVE = /(?:알려|말해|말씀해|보내|불러|적어|써|쳐|남겨|전달해|답해)(?:주|줘|달|드)|(?:알려|말씀하|보내|불러|남기|전달하|답하)(?:세요|십시오)/;
const SECRET_TO_CHAT = /(?:여기|대화|채팅|입력창|메시지|답장|카톡|이창|아래(?:에|칸|창)|저한테|저에게|제게)[가-힣]{0,8}?(?:입력|넣|적|써|쳐|치|보내|남기|남겨|알려|말씀)/;
const SECRET_INPUT = /(?:입력해|입력하|넣어|넣으|적어|적으)(?:주|세요|십시오)/;
const SECRET_PLACE = /(?:화면|설정|홈택스|누리집|사이트|브라우저|앱)(?:에서|에)/;

/**
 * 보여 주면 안 되는 답에서 토큰 검사만 뺀 것: 숫자 식별자(전화·사업자번호 등)·이메일·링크, 그리고 D04 §4 표시 규칙(B-15)의
 * 비밀 입력 유도 말(비밀번호·인증서·보안카드를 대화로 달라는 말). 우리 앱의 말로 보이게 사용자를 사회공학하는 경로를 막는다.
 * 달라는 말, 대화 자리에 넣으라는 말, 어디인지 없이 넣으라는 말만 막고, 비밀번호 찾는 법이나 화면 안내는 막지 않는다(12-19 사냥 7).
 * 대화 에이전트는 토큰을 이름으로 바꿔 보이므로 채우기 전 문장(토큰·슬롯을 지운 것)에 이것을 돌린다.
 */
export function unsafeText(text: string): boolean {
  const n = normalizeForRedaction(text);
  const flat = n.replace(/\s+/g, '');
  if (SECRET_WORD.test(flat) && (SECRET_GIVE.test(flat) || SECRET_TO_CHAT.test(flat) || (SECRET_INPUT.test(flat) && !SECRET_PLACE.test(flat)))) return true;
  return contactShaped(n);
}

/** 링크·이메일·전화·계좌·사업자번호 같은 식별 번호 모양. 답 문장과, 홈택스 칸에 들어가는 자유 글 인자(품목)에 같이 쓴다. */
export function contactShaped(text: string): boolean {
  const n = normalizeForRedaction(text);
  if (numericSpans(n).length) return true;
  if (new RegExp(EMAIL_RE.source, 'u').test(n)) return true;
  return /https?:|www\.|\.(com|kr|net|org|io)\b/i.test(n);
}

/** 모델 출력의 모양이 계약 밖이다(부르는 쪽이 chat.bad_response로 바꾼다). */
export class ReplyShapeError extends Error {
  constructor() {
    super('chat.bad_response');
  }
}

export type ReplyFilter = null | 'advice' | 'unsafe' | 'refusal' | 'number' | 'slot' | 'cannot' | 'unchecked';

/** 검사를 마친 답. filtered가 있으면 text는 고정 문구다. */
export interface CheckedReply<K extends string = string, A extends string = string> {
  kind: K;
  text: string;
  show: string[];
  ask: A | null;
  filtered: ReplyFilter;
}

export interface ReplyCheckCtx<K extends string, A extends string> {
  kinds: ReadonlySet<K>;
  asks: ReadonlySet<A>;
  hasToken(token: string): boolean;
  sawToken(token: string): boolean;
  hasRef(ref: string): boolean;
  canShow(ref: string): boolean;
  fallbackText: string;
  numberText: string;
  blockedText: string;
  /** 셈 슬롯({r1.sum.total-r2.sum.total})을 받는다(PC 대화) */
  calc?: boolean;
  ledger: boolean;
  ledgerAsked?: boolean;
  uncheckedText: string;
  cannotText?: Readonly<Record<string, string>>;
  userText?: string;
  askText?: (ask: A) => string;
  badSlot?: (kind: K, ask: A | null, show: string[]) => CheckedReply<K, A>;
}

/**
 * 토큰을 중괄호로 쓴 것("{AMT_1}", "{NAME_2}")은 대괄호 토큰과 같은 뜻으로 받는다(chat-eval 2026-11-16: 슬롯 문법에 끌려 금액 인자·문장에
 * 중괄호 토큰을 넣어 턴 전체가 bad_response). 괄호를 빠뜨린 것("NAME_1로 끊은")도 토큰이다. 그대로 두면 사장님에게 이름 대신 보인다.
 * 슬롯({r1.first.total})은 소문자 ref라 겹치지 않는다. 문자열이나 평평한 객체(도구 인자)를 받는다.
 */
const LOOSE_TOKEN = new RegExp(`(?:[[{]|(?<![A-Za-z0-9_]))((?:${ENTITY_KINDS.join('|')})_\\d+)(?:[\\]}]|(?![A-Za-z0-9_]))`, 'g');
export function braceTokens<T>(v: T): T {
  const fix = (x: string) => x.replace(LOOSE_TOKEN, '[$1]');
  if (typeof v === 'string') return fix(v) as T;
  if (v && typeof v === 'object' && !Array.isArray(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === 'string' ? fix(x) : x])) as T;
  return v;
}

const DAY = /(?<!\d)(?:1[0-2]|[1-9])월(?:\s*(?:3[01]|[12]\d|[1-9])일)?(?!\d)/gu;
const SOLO_DAY = /(?<!\d|월\s*)(?:3[01]|[12]\d|[1-9])일(?!\d)/gu;
const REF_NOTE = /\s*[[(](?:ref|보임)\s*[:：]?\s*[rd][1-9]\d{0,5}(?:\s*,\s*[rd][1-9]\d{0,5})*[\])]/gu;

const REF = /^[rd][1-9][0-9]{0,5}$/;

/**
 * 대화 에이전트 답 검사. 채우기 전 문장에 돈다: 토큰·슬롯은 허용하되 맵에 있는 토큰, 이 세션 결과를 가리키는 슬롯만.
 * 세무 판단과 할 수 없는 일(cannot, 이유별)은 고정 문구, 식별자·이메일·링크·비밀 유도 말은 고정 안내다.
 * 숫자는 장부 답(ledger)에서 모델이 직접 쓴 금액·건수만 문장을 버린다(표·카드는 그대로). 일상 답의 숫자는 그대로 둔다.
 * 장부 물음에 도구 없이 금액·건수를 쓴 답(ledgerAsked)은 unchecked다. 모양이 틀리면 ReplyShapeError.
 */
export function checkAgentReply<K extends string, A extends string>(out: unknown, ctx: ReplyCheckCtx<K, A>): CheckedReply<K, A> {
  const bad = () => new ReplyShapeError();
  const o = out as Record<string, unknown> | null | undefined;
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw bad();
  const keys = Object.keys(o).sort().join(',');
  if (keys !== 'ask,kind,show,text' && !(ctx.cannotText && keys === 'ask,kind,reason,show,text')) throw bad();
  if (o.reason !== undefined && o.reason !== null && !(typeof o.reason === 'string' && ctx.cannotText && Object.hasOwn(ctx.cannotText, o.reason))) throw bad();
  const { kind, show, ask } = o;
  if (typeof kind !== 'string' || !ctx.kinds.has(kind as K) || typeof o.text !== 'string' || !Array.isArray(show) || show.length > AGENT_SHOW_MAX) throw bad();
  if (!show.every((r) => typeof r === 'string') || !(ask === null || (typeof ask === 'string' && ctx.asks.has(ask as A)))) throw bad();
  const k = kind as K;
  const a = ask as A | null;
  if (k === 'tax_advice') return { kind: k, text: CHAT_ADVICE_TEXT, show: [], ask: null, filtered: 'advice' };
  if (k === 'cannot' && ctx.cannotText) return { kind: k, text: ctx.cannotText[typeof o.reason === 'string' ? o.reason : 'other']!, show: [], ask: null, filtered: 'cannot' };
  const text = braceTokens(o.text)
    .replace(REF_NOTE, '')
    .replace(/\s*[·ㆍ]\s*/g, ', ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\{([^{}]*)\}/g, (_m, x: string) => `{${x.replace(/\s+/g, '')}}`);
  if (!text || [...text].length > CHAT_REPLY_MAX_CHARS) throw bad();
  for (const m of text.matchAll(TOKEN_RE)) if (!ctx.hasToken(m[0])) throw bad();
  const refs = [...new Set(show as string[])];
  if (!refs.every((r) => REF.test(r) && ctx.canShow(r))) throw bad();
  const unseen = [...text.matchAll(TOKEN_RE)].some((m) => !ctx.sawToken(m[0]));
  const calcs = ctx.calc ? [...text.matchAll(calcAnywhere())].map((m) => calcParts(m[1]!)) : [];
  const unslotted = (ctx.calc ? text.replace(calcAnywhere(), ' ') : text).replace(slotAnywhere(), ' ');
  const badCalc = calcs.some((c) => !c || c.parts.some((x) => !ctx.hasRef(x.ref)));
  if (unseen || badCalc || [...text.matchAll(slotAnywhere())].some((m) => !ctx.hasRef(m[1]!)) || /[{}]/.test(unslotted)) {
    if (ctx.badSlot) return ctx.badSlot(k, a, refs);
    throw bad();
  }
  if (chatAdviceMentioned(text)) return { kind: k, text: CHAT_ADVICE_TEXT, show: [], ask: null, filtered: 'advice' };
  const norm = (x: string) => x.replace(/\s+/g, '');
  const said = new Set([...(ctx.userText ?? '').matchAll(DAY)].flatMap((m) => [norm(m[0]), norm(m[0]).replace(/\d+일$/, '')]));
  const saidDay = new Set([...(ctx.userText ?? '').replace(DAY, ' ').matchAll(SOLO_DAY)].map((m) => m[0]));
  const bare = unslotted
    .replace(TOKEN_RE, ' ')
    .replace(DAY, (m) => (said.has(norm(m)) ? '그날' : m))
    .replace(SOLO_DAY, (m) => (saidDay.has(m) ? '그날' : m));
  if (unsafeText(bare)) return { kind: k, text: ctx.blockedText, show: [], ask: null, filtered: 'unsafe' };
  const ledger = ctx.ledger || refs.length > 0;
  const saidText = norm(ctx.userText ?? '');
  const invented = ledgerFigures(bare).filter((f) => !saidText.includes(norm(f)));
  if (invented.length && (ledger || ctx.ledgerAsked)) {
    if (k === 'ask' && a && ctx.askText) return { kind: k, text: ctx.askText(a), show: refs, ask: a, filtered: 'number' };
    if (refs.length) return { kind: k, text: ctx.numberText, show: refs, ask: null, filtered: 'number' };
    return { kind: k, text: ctx.uncheckedText, show: [], ask: null, filtered: 'unchecked' };
  }
  return { kind: k, text, show: refs, ask: a, filtered: null };
}
