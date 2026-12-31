
import { OFFICIAL_ORGS } from './contacts.ts';
import { INBOX_KINDS, TAB_SITES } from './board.ts';
import { OPEN_SCREENS, PHONE_SCREENS } from './features.ts';

const obj = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const VAT = { type: ['string', 'null'], enum: ['separate', 'included', null] };
const NULLABLE_STRING = { type: ['string', 'null'] };

/**
 * 카드 인자 중 작성일자·수량·단가(ADR-049). 모델은 말한 그대로 넘기고 기기가 날짜·곱을 계산한다.
 * 날짜는 달(이번 달 0, 지난달 -1)과 날("1"~"31", 말일 "last") 두 칸이다. 공급사 strict 스키마에서 nullable 객체가 흔들릴 수 있어 폈다.
 */
export const DATE_MONTH_MIN = -12;
const DRAFT_EXTRA = {
  date_month_offset: { type: ['integer', 'null'], minimum: DATE_MONTH_MIN, maximum: 0 },
  date_day: NULLABLE_STRING,
  quantity: NULLABLE_STRING,
  unit_price: NULLABLE_STRING,
};

export const AGENT_REPLY_KINDS = ['answer', 'did', 'ask', 'cannot', 'tax_advice', 'smalltalk'] as const;
export const AGENT_ASKS = ['counterparty', 'amount', 'item', 'vat', 'which_card', 'date'] as const;
export const REMARK_SCOPES = ['listed', 'all', 'with_remark'] as const;
export type RemarkScope = (typeof REMARK_SCOPES)[number];
export const CP_INFO_ABOUT = ['status', 'email', 'remark', 'phone'] as const;
export type CpInfoAbout = (typeof CP_INFO_ABOUT)[number];
/** 할 수 없는 일의 이유(reply kind cannot). 문장은 앱이 이유별 고정 문구로 쓴다. */
export const CANNOT_REASONS = ['local_files', 'other_program', 'other_site', 'secret', 'contact', 'other'] as const;
export type CannotReason = (typeof CANNOT_REASONS)[number];

/**
 * 도구 표. counterparty는 거래처 토큰, amount는 금액 토큰이나 결과 슬롯, draft는 카드 ref(d#)다.
 * invoice_amend(ADR-058 결정 4)의 invoice는 발급 기록 결과 ref(r#)다. 사유 인자는 없다(사장님이 카드에서 고른다).
 */
export const SUMMARY_PERIODS = ['month', 'quarter', 'year'] as const;
export type SummaryPeriod = (typeof SUMMARY_PERIODS)[number];
/** 알림 종류(설정 > 알림의 스위치). 알림 설정 저장과 대화의 setting_set이 이 목록 하나를 쓴다 */
export const NOTIFY_KEYS = ['inbox.invoice', 'inbox.doc', 'inbox.recv', 'inbox.deposit', 'inbox.bank', 'os.gate', 'os.end'] as const;
export type NotifyKey = (typeof NOTIFY_KEYS)[number];
/** 대화가 바꾸는 설정(ADR-088 결정 7, ADR-097): 부가세 기본은 separate나 included, 나머지는 on이나 off. doc_refresh는 doc 칸의 서류를 석 달마다 새로 떼기, phone_approve는 연결한 폰으로 발급 승인하기 */
export const SETTING_KEYS = ['vat_default', ...NOTIFY_KEYS, 'doc_refresh', 'phone_approve'] as const;
const CHAT_SETTINGS = SETTING_KEYS.filter((k) => k !== 'phone_approve');
export type SettingKey = (typeof SETTING_KEYS)[number];
export const SETTING_VALUES = ['separate', 'included', 'on', 'off'] as const;
export type SettingValue = (typeof SETTING_VALUES)[number];
/** open_site가 [브라우저]에 여는 곳. search는 query 칸을 네이버에서 찾는다 */
export const OPEN_SITES = [...TAB_SITES, 'search'] as const;
export type OpenSite = (typeof OPEN_SITES)[number];
export const CARD_KINDS = ['document', 'document_delete', 'report_pdf', 'counterparty_add', 'email', 'my_email', 'deposit_match', 'auth', 'cert_password', 'phone_pair', 'pin_change', 'feedback'] as const;
const CHAT_CARDS = CARD_KINDS.filter((k) => k !== 'phone_pair');
export type CardKind = (typeof CARD_KINDS)[number];
/** 기억 노트 층(ADR-088 결정 3): situation은 사장님이 말한 할 일과 그 날, preference는 말투, 순서, 확인 습관, 기본값 */
export const MEMORY_LAYERS = ['situation', 'preference'] as const;
export type MemoryLayer = (typeof MEMORY_LAYERS)[number];
const AHEAD_MONTH = { type: 'integer', minimum: 0, maximum: 12 };
export const WEB_BANKS = ['우리은행', '국민은행', '신한은행', '하나은행', '기업은행', '농협은행'] as const;
export type WebBank = (typeof WEB_BANKS)[number];
/** 같은 내용 세금계산서를 한 번에 만드는 장 수 상한(invoice_draft copies) */
export const INVOICE_COPIES_MAX = 10;
const INVOICE_DRAFT_ARGS = { counterparty: { type: 'string' }, amount: NULLABLE_STRING, vat: VAT, item: NULLABLE_STRING, ...DRAFT_EXTRA } as const;
export const CHAT_AGENT_TOOLS = [
  { name: 'sales_summary', parameters: obj({ month_offset: { type: 'integer', minimum: -12, maximum: 0 }, period: { type: 'string', enum: SUMMARY_PERIODS }, counterparty: NULLABLE_STRING }) },
  { name: 'purchase_summary', parameters: obj({ month_offset: { type: 'integer', minimum: -12, maximum: 0 }, period: { type: 'string', enum: SUMMARY_PERIODS }, counterparty: NULLABLE_STRING }) },
  { name: 'invoice_history', parameters: obj({ counterparty: NULLABLE_STRING }) },
  { name: 'receivables', parameters: obj({ counterparty: NULLABLE_STRING }) },
  { name: 'payables', parameters: obj({ counterparty: NULLABLE_STRING }) },
  { name: 'cash_flow', parameters: obj({ month_offset: { type: 'integer', minimum: -12, maximum: 0 } }) },
  { name: 'vat_summary', parameters: obj({}) },
  { name: 'invoice_draft', parameters: obj({ ...INVOICE_DRAFT_ARGS, copies: { type: ['integer', 'null'], minimum: 2, maximum: INVOICE_COPIES_MAX } }) },
  { name: 'invoice_again', parameters: obj({ counterparty: { type: 'string' } }) },
  { name: 'draft_edit', parameters: obj({ draft: { type: 'string' }, amount: NULLABLE_STRING, vat: VAT, item: NULLABLE_STRING, ...DRAFT_EXTRA }) },
  { name: 'draft_discard', parameters: obj({ draft: { type: 'string' } }) },
  { name: 'invoice_amend', parameters: obj({ invoice: NULLABLE_STRING, amount: NULLABLE_STRING, vat: VAT, item: NULLABLE_STRING, date_month_offset: DRAFT_EXTRA.date_month_offset, date_day: NULLABLE_STRING, counterparty: NULLABLE_STRING }) },
  { name: 'open_screen', parameters: obj({ screen: { type: 'string', enum: OPEN_SCREENS }, say: { type: 'string' } }) },
  { name: 'open_site', parameters: obj({ site: { type: 'string', enum: OPEN_SITES }, query: NULLABLE_STRING, say: { type: 'string' } }) },
  { name: 'bank_fetch', parameters: obj({ bank: { type: ['string', 'null'], enum: [...WEB_BANKS, null] } }) },
  { name: 'cert_draft', parameters: obj({ doc: { type: 'string' }, purpose: NULLABLE_STRING }) },
  { name: 'official_contact', parameters: obj({ org: { type: 'string', enum: OFFICIAL_ORGS } }) },
  { name: 'counterparty_info', parameters: obj({ counterparty: NULLABLE_STRING, about: { type: 'string', enum: CP_INFO_ABOUT } }) },
  { name: 'counterparty_remark_set', parameters: obj({ scope: { type: 'string', enum: REMARK_SCOPES }, counterparties: { type: 'array', items: { type: 'string' } }, remark: NULLABLE_STRING }) },
  { name: 'deadlines', parameters: obj({}) },
  { name: 'documents', parameters: obj({ doc: NULLABLE_STRING }) },
  { name: 'setting_set', parameters: obj({ setting: { type: 'string', enum: CHAT_SETTINGS }, value: { type: 'string', enum: SETTING_VALUES }, doc: NULLABLE_STRING }) },
  { name: 'expected_date_set', parameters: obj({ counterparty: { type: 'string' }, date_month_offset: AHEAD_MONTH, date_day: { type: 'string' } }) },
  { name: 'memory_write', parameters: obj({ layer: { type: 'string', enum: MEMORY_LAYERS }, text: { type: 'string' }, due_month_offset: { ...AHEAD_MONTH, type: ['integer', 'null'] }, due_day: NULLABLE_STRING, replaces: NULLABLE_STRING }) },
  { name: 'memory_forget', parameters: obj({ note: { type: 'string' } }) },
  { name: 'task_stop', parameters: obj({ task: { type: 'string' } }) },
  { name: 'task_retry', parameters: obj({ task: { type: 'string' } }) },
  { name: 'report_sync', parameters: obj({}) },
  { name: 'lock_now', parameters: obj({}) },
  { name: 'card', parameters: obj({ kind: { type: 'string', enum: CHAT_CARDS }, doc: NULLABLE_STRING, month_offset: { type: ['integer', 'null'], minimum: -12, maximum: 0 }, counterparty: NULLABLE_STRING, biz_no: NULLABLE_STRING, email: NULLABLE_STRING, note: NULLABLE_STRING }) },
  { name: 'reply', parameters: obj({ kind: { type: 'string', enum: ['answer', 'ask', 'smalltalk', 'cannot', 'tax_advice'] }, text: { type: 'string' }, ask: { type: ['string', 'null'], enum: [...AGENT_ASKS, null] }, reason: { type: ['string', 'null'], enum: [...CANNOT_REASONS, null] } }) },
] as const;
export type ChatAgentToolName = (typeof CHAT_AGENT_TOOLS)[number]['name'];

/**
 * 결과 슬롯: 모델은 값을 모른 채 쓰고 기기(PC main·폰)가 로컬 결과에서 채운다.
 * - 행 값 `{r<N>.<first|last>.<field>}`: 맨 위·맨 아래 한 행의 값.
 * - 집계 `{r<N>.sum.<supply|total>}`·`{r<N>.count}`: 기기가 계산한 합계·건수. 모델은 산수를 하지 않는다(실제 모델이
 *   "매출 합계"에 첫 행 합계를 쓴 일이 있다, real-run-2 2026-11-12).
 */
export const SLOT_POSITIONS = ['first', 'last'] as const;
/** approvalNo: 국세청 승인번호(원장 committed). 값은 기기가 채우고 모델에는 가지 않는다. */
export const SLOT_FIELDS = ['date', 'supply', 'total', 'counterparty', 'approvalNo'] as const;
export type SlotField = (typeof SLOT_FIELDS)[number];
/**
 * 돈 흐름 결과(cash_flow)의 칸: `{r<N>.cash.<칸>}`. 행이 아니라 그달 요약 하나다(11 §3, ADR-045).
 * in·out·net: 그달 통장에 실제로 들어온·나간 돈과 그 차이. balance: 지금 잔액 합. next_in·next_out: 앞으로 30일 받을·낼 돈(기한 지난 낼 돈 포함).
 */
export const CASH_FIELDS = ['in', 'out', 'net', 'balance', 'next_in', 'next_out'] as const;
export type CashField = (typeof CASH_FIELDS)[number];
/**
 * 매출·매입 결과(sales_summary·purchase_summary)의 그달 합계 `{r<N>.book.total}`: 리포트의 그달 매출이나 매입 합계(세금계산서, 카드, 현금영수증 등을 다 더한 것, ADR-072).
 * sum·count는 세금계산서 줄만이다. `{r<N>.book.compare}`는 사장님이 댄 금액과, 대지 않았으면 앞 기간(덜 끝난 기간은 같은 날까지)과 견준 말이다.
 */
export const BOOK_FIELDS = ['total', 'compare'] as const;
/** 공공기관 상담 번호 결과(official_contact)의 칸 `{r<N>.contact.<칸>}`. 값은 앱의 표(OFFICIAL_CONTACTS)에서 채운다. */
export const CONTACT_FIELDS = ['name', 'phone', 'hours'] as const;
export type ContactField = (typeof CONTACT_FIELDS)[number];
/**
 * 부가세 결과(vat_summary)의 칸 `{r<N>.vat.<칸>}`. deadline·from·to는 날짜, sale·purchase는 그 기간 세금계산서의 매출·매입 세액,
 * due는 sale - purchase(돌려받을 때는 그 크기)다. 앱이 계산하고 모델은 산수를 하지 않는다.
 */
export const VAT_FIELDS = ['deadline', 'from', 'to', 'sale', 'purchase', 'due'] as const;
export type VatField = (typeof VAT_FIELDS)[number];
export const VAT_DATE_FIELDS: readonly VatField[] = ['deadline', 'from', 'to'];
export const INFO_FIELDS = ['names', 'text', 'email', 'checked', 'phone'] as const;
export type InfoField = (typeof INFO_FIELDS)[number];
/** 합계를 낼 수 있는 칸(돈) */
export const SLOT_SUM_FIELDS = ['supply', 'total'] as const satisfies readonly SlotField[];
/** 슬롯 경로 전부(ref 뒤). 슬롯 문법은 이 목록 하나에서 나온다. */
export const SLOT_PATHS: readonly string[] = [
  ...SLOT_POSITIONS.flatMap((p) => SLOT_FIELDS.map((f) => `${p}.${f}`)),
  ...SLOT_SUM_FIELDS.map((f) => `sum.${f}`),
  'count',
  ...CASH_FIELDS.map((f) => `cash.${f}`),
  ...BOOK_FIELDS.map((f) => `book.${f}`),
  ...CONTACT_FIELDS.map((f) => `contact.${f}`),
  ...VAT_FIELDS.map((f) => `vat.${f}`),
  ...INFO_FIELDS.map((f) => `info.${f}`),
  ...INBOX_KINDS.map((f) => `inbox.${f}`),
];
/** 금액 인자로 쓸 수 있는 경로(돈인 칸만) */
export const SLOT_MONEY_PATHS: readonly string[] = SLOT_PATHS.filter((x) => /^(first|last|sum)\.(supply|total)$/.test(x));
/** 슬롯 하나 전체에 맞는다. 묶음 1 = 결과 ref(r#), 2 = 경로(first.supply·sum.total·count …). */
export const slotPattern = new RegExp(`^\\{(r[1-9]\\d{0,5})\\.(${SLOT_PATHS.map((x) => x.replace('.', '\\.')).join('|')})\\}$`);
/** 문장 안의 슬롯 전부(g). 쓸 때마다 새로 만든다(lastIndex를 나눠 쓰지 않게). */
export const slotAnywhere = (): RegExp => new RegExp(slotPattern.source.slice(1, -1), 'g');
/** 더하고 뺄 수 있는 칸과 그 단위. 셈 슬롯의 칸은 모두 같은 단위여야 한다 */
const CALC_UNIT: ReadonlyMap<string, 'money' | 'count'> = new Map([
  ...[...SLOT_MONEY_PATHS, 'book.total', ...CASH_FIELDS.map((f) => `cash.${f}`), 'vat.sale', 'vat.purchase', 'vat.due'].map((p) => [p, 'money'] as const),
  ...['count', ...INBOX_KINDS.map((f) => `inbox.${f}`)].map((p) => [p, 'count'] as const),
]);
const CALC_OPERAND = `r[1-9]\\d{0,5}\\.(?:${[...CALC_UNIT.keys()].map((x) => x.replace('.', '\\.')).join('|')})`;
/** 문장 안의 셈 슬롯 전부(g): `{r1.sum.total-r2.sum.total}`처럼 결과 칸 2~4개를 더하고 뺀다(PC 대화만). 묶음 1 = 중괄호 안 식 */
export const calcAnywhere = (): RegExp => new RegExp(`\\{(${CALC_OPERAND}(?:[+-]${CALC_OPERAND}){1,3})\\}`, 'g');
/** 셈 슬롯 식을 칸으로 나눈다. 단위가 섞이면 null */
export function calcParts(expr: string): { unit: 'money' | 'count'; parts: Array<{ sign: 1 | -1; ref: string; path: string }> } | null {
  const parts = [...expr.matchAll(/([+-]?)(r[1-9]\d{0,5})\.([a-z_.]+)/g)].map((m) => ({ sign: m[1] === '-' ? (-1 as const) : (1 as const), ref: m[2]!, path: m[3]! }));
  const units = new Set(parts.map((x) => CALC_UNIT.get(x.path)));
  const unit = [...units][0];
  return parts.length >= 2 && units.size === 1 && unit ? { unit, parts } : null;
}

export type AgentReplyKind = (typeof AGENT_REPLY_KINDS)[number];
export type AgentAsk = (typeof AGENT_ASKS)[number];
/** 앱이 직접 되묻는 고정 문장(되묻기 칸별) */
export const CHAT_AGENT_ASK_TEXT: Record<AgentAsk, string> = {
  amount: '얼마로 할까요? 부가세 포함이면 같이 알려 주세요.',
  item: '품목은 뭐라고 적을까요? 디자인 용역처럼 짧게 주시면 돼요.',
  counterparty: '어느 거래처로 할까요? 아래에서 골라 주셔도 돼요.',
  vat: '부가세는 별도예요, 포함이에요?',
  which_card: '어느 건 말씀이세요? 아래에서 골라 주세요.',
  date: '작성일은 며칠로 할까요?',
};
/** 답과 같이 보일 ref 상한 */
export const AGENT_SHOW_MAX = 3;
/** 답 문장 글자 상한(chat_reply·chat_agent·chat_phone 공통) */
export const CHAT_REPLY_MAX_CHARS = 200;
/** 사용자 문장 한 번의 글자 상한. 입력창·IPC·대화 기록·엔진·폰이 이 값 하나를 쓴다. */
export const CHAT_TEXT_MAX = 2000;

/** 도구 결과의 빈 값 종류(needs) */
export const TOOL_NEEDS = ['amount', 'item', 'counterparty', 'date'] as const;
export type ToolNeed = (typeof TOOL_NEEDS)[number];
export type Vat = 'separate' | 'included';

/** 폰에 없는 도구(매입, 낼 돈, 돈 흐름은 폰 사본에 아직 없고, 기억과 설정, 문서함은 PC 장부에 있다.) 이런 요청은 defer로 답한다. */
export const PHONE_OMITTED_TOOLS = ['bank_fetch', 'purchase_summary', 'payables', 'cash_flow', 'vat_summary', 'reply', 'official_contact', 'counterparty_info', 'counterparty_remark_set', 'deadlines', 'documents', 'setting_set', 'expected_date_set', 'memory_write', 'memory_forget', 'task_stop', 'report_sync', 'lock_now', 'open_site', 'invoice_again', 'task_retry', 'card'] as const;
/** 폰에만 있는 도구: 앱 화면을 연다(사장님이 누를 단추를 대화에 붙인다. 값은 없다). PC의 open_screen(OPEN_SCREENS)과 이름은 같고 화면 목록이 다르다. */
export const PHONE_ONLY_TOOLS = [{ name: 'open_screen', parameters: obj({ screen: { type: 'string', enum: [...PHONE_SCREENS] } }) }] as const;
/** 폰 사본의 매출은 달마다 발급 줄뿐이라 기간과 거래처 인자가 없다 */
const PHONE_SALES_SUMMARY = { name: 'sales_summary', parameters: obj({ month_offset: { type: 'integer', minimum: -12, maximum: 0 } }) } as const;
/** 같은 카드 여러 장(copies)은 PC 대화만 받는다 */
const PHONE_INVOICE_DRAFT = { name: 'invoice_draft', parameters: obj(INVOICE_DRAFT_ARGS) } as const;
const PHONE_OWN = new Set<string>([...PHONE_OMITTED_TOOLS, ...PHONE_ONLY_TOOLS.map((t) => t.name)]);
/** 폰 대화 도구 표: chat_agent 표에서 폰에 없는 것과 폰이 따로 갖는 것(open_screen)을 빼고(이름·인자 모양은 PC와 같고, 매출은 달 하나만 받고 같은 카드 여러 장은 없다) 폰 화면 도구를 더한다. */
export const CHAT_PHONE_TOOLS = [
  ...CHAT_AGENT_TOOLS.filter((t) => !PHONE_OWN.has(t.name)).map((t) => (t.name === 'sales_summary' ? PHONE_SALES_SUMMARY : t.name === 'invoice_draft' ? PHONE_INVOICE_DRAFT : t)),
  ...PHONE_ONLY_TOOLS,
] as ReadonlyArray<Exclude<(typeof CHAT_AGENT_TOOLS)[number], { name: (typeof PHONE_OMITTED_TOOLS)[number] | 'open_screen' }> | (typeof PHONE_ONLY_TOOLS)[number]>;
export type ChatPhoneToolName = Exclude<ChatAgentToolName, (typeof PHONE_OMITTED_TOOLS)[number]> | (typeof PHONE_ONLY_TOOLS)[number]['name'];

/** 답 종류: PC와 같고 defer(지금 폰에서 못 하는 일)만 더 있다. */
export const PHONE_REPLY_KINDS = [...AGENT_REPLY_KINDS, 'defer'] as const;
export type PhoneReplyKind = (typeof PHONE_REPLY_KINDS)[number];

/** 폰 도구 결과의 status(폰 코어가 만들고 머리말이 뜻을 적는다. 시험이 머리말과 대조한다). */
export const PHONE_TOOL_STATUSES = ['ok', 'partial', 'empty', 'unknown_counterparty', 'not_on_phone', 'card_shown', 'needs_input', 'card_updated', 'no_such_draft', 'not_editable', 'discarded', 'screen_shown', 'amend_card_shown', 'not_amendable', 'nothing_left', 'no_script', 'personal_login'] as const;
export type PhoneToolStatus = (typeof PHONE_TOOL_STATUSES)[number];

/** 사본 상태([사실]의 "사본:" 줄): fresh(받은 지 하루 안), stale(그보다 오래됨), none(아직 받은 적 없음) */
export const PHONE_COPY_STATES = ['fresh', 'stale', 'none'] as const;
export type PhoneCopyState = (typeof PHONE_COPY_STATES)[number];

/** 폰 대화 한 사용자 턴의 모델 호출 상한(게이트웨이 chat_phone maxTurns와 같다. 시험이 대조한다) */
export const CHAT_PHONE_MAX_TURNS = 4;
/** 한 턴의 답은 1분 안에 끝낸다(ADR-054 결정 3). 모델 호출 하나가 길어야 18초라서, 이만큼 지난 턴은 모델을 더 부르지 않고 지금까지 한 것으로 답한다. PC와 폰이 같이 쓴다. */
export const CHAT_CALL_UNTIL_MS = 35_000;
/** 요약 글자 상한(가린 글 기준). 공급사 strict 스키마가 maxLength를 받지 않을 수 있어 스키마에는 넣지 않고 부르는 쪽이 검사한다. */
export const CHAT_DIGEST_MAX_CHARS = 900;

/** 폰 토큰(chat 범위)이 부를 수 있는 툴셋 전부. chat_phone은 폰만, chat_digest는 폰과 PC 모두. */
export const PHONE_TOOLSETS = ['chat_phone', 'chat_digest'] as const;
/** 폰만 부르는 툴셋(데스크톱 토큰으로는 부르지 못한다: 표면별 계량이 섞이지 않게). */
export const PHONE_ONLY_TOOLSETS = ['chat_phone'] as const;
