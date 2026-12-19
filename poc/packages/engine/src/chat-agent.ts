import { randomUUID } from 'node:crypto';
import ajv2020 from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';
import { AgentMemoryRepo, CounterpartyRepo, ProfileRepo, bizNoKind, isValidBizNo, type AgentMemoryNote, type Db } from '@sax/db';
import {
  AGENT_ASKS,
  AGENT_REPLY_KINDS,
  BundleCatalog,
  CHAT_AGENT,
  DefaultModelLayer,
  GatewayDecideAdapter,
  L1_MODEL,
  OpenAIResponsesAdapter,
  ThresholdProfiles,
  SLOT_FIELDS,
  SLOT_MONEY_PATHS,
  gatewayRunToken,
  replayRounds,
  slotPattern,
  type AgentAsk,
  type AgentReplyKind,
  type ChatAgentToolName,
  type RedactedReplayItem,
  type RedactedText,
  type RespondRequest,
  type RespondResult,
  type RunToken,
  type SlotField,
  type ToolCall,
} from '@sax/model';
import type { Egress } from '@sax/net';
import { BOARD_DEADLINES, INBOX_LABEL, RUN_STATE_TEXT, certDocByCode, deadlineText, taxDeadlines, validBoard, type BizKind, type ChatBoard, CHAT_SECRET_HELP_TEXT, certDocOf, type CannotReason, fixJosa, kstDate, splitVat, won, AGENT_SHOW_MAX, OPEN_SCREENS, ACK_REPLY_HINT, CHAT_ROUTE_BUNDLE, REACTIONS, REACTION_GTE, CHAT_TEXT_MAX, capStreak, reactedLine, ReplyShapeError, TOOL_NEEDS, bandOf, braceTokens, checkAgentReply, chatInput, contactShaped, OFFICIAL_ORGS, type OfficialOrg, choicesNote, counterpartiesNamed, parseKrw, pickCounterparty, routeAck, type OpenScreen, REMARK_SCOPES, type RemarkScope, SUMMARY_PERIODS, type SummaryPeriod, AGENT_MEMORY_BODY_MAX, AGENT_MEMORY_MAX, MEMORY_LAYERS, type MemoryLayer, SETTING_KEYS, SETTING_VALUES, type SettingKey, type SettingValue, aheadDate, koDate, memorySecret, slotAnywhere, type ProbBand, type ReactionId, type ReplyMode, type RouteAnswer, type ToolNeed } from '@sax/chat-core';
import { CHAT_MAP_IDLE_MS, ChatTokenMaps, TOKEN_RE, detokenize, type Redactor } from '@sax/redaction';
import { ChatError, ChatScope, SCOPE_SPENT, chatSecretShaped, errorOf, thrownErrorOf, type ChatErrorCode } from './chat.ts';
import { ledgerRecords, registerLedgerRecords } from './ledger-records.ts';
import { Judge } from './l0/judge.ts';

/** 한 사용자 턴의 마스킹 입력 상한(바이트). 대화록이 붙어 chat_reply(2048)보다 크다. 넘으면 오래된 턴부터 버린다. */
export const CHAT_AGENT_INPUT_MAX_BYTES = 8192;
/** 대화록에 붙이는 최근 턴 수 */
export const CHAT_AGENT_TRANSCRIPT_TURNS = 12;
export const CHAT_AGENT_FALLBACK_TEXT = '제가 잘 못 알아들었어요. 조금만 다르게 말씀해 주실래요?';
/**
 * 답 문장에 슬롯·토큰 밖의 숫자가 있을 때(모델이 셈하거나 지어낸 값일 수 있다). 문장은 버리고 같이 보일 표·카드는 그대로 둔다.
 * 다시 묻지 않는 이유: 한 번 더 부르면 3~4초가 늘고 또 틀릴 수 있다. 표·카드의 값은 PC가 낸 것이라 언제나 맞다.
 */
export const CHAT_AGENT_NUMBER_TEXT = '찾아서 아래에 정리해 뒀어요.';
/** 답이 링크·전화·식별 번호·비밀 유도 말로 걸렸을 때. 사장님 말을 못 알아들은 것이 아니라 그 답을 보여 줄 수 없는 것이다. */
export const CHAT_AGENT_BLOCKED_TEXT = '그건 제가 정확히 알려 드리기 어려워요.';
/** 장부 물음에 조회 없이 금액·건수를 지어낸 답을 한 번 다시 돌려도 같을 때 */
export const CHAT_AGENT_UNCHECKED_TEXT = '제가 장부에서 확인하지 못했어요.';
/** 할 수 없는 일(reply kind cannot): 모델은 이유만 고르고 문장은 앱이 쓴다. 공급사 거절도 other다. */
export const CHAT_AGENT_CANNOT_TEXT: Record<CannotReason, string> = {
  local_files: '저는 이 앱 안의 일과 홈택스 일만 해요. PC의 파일이나 다른 프로그램은 건드리지 않아요.',
  other_program: '저는 이 앱 안의 일과 홈택스 일만 해요. PC의 파일이나 다른 프로그램은 건드리지 않아요.',
  other_site: '그 사이트는 제가 열지 못해요. 홈택스와 정부24 일은 맡겨 주세요.',
  secret: CHAT_SECRET_HELP_TEXT,
  other: '그건 제가 할 수 없는 일이에요. 세금계산서, 증명서, 매출과 받을 돈은 도와드릴 수 있어요.',
};
/**
 * 엔진이 직접 되묻는 고정 문장(되묻기 칸별). 모델이 같은 호출을 되풀이하거나 되묻는 문장에 숫자를 섞었을 때 쓴다.
 * 화면은 이 문장 아래 그 칸의 선택지를 붙인다.
 */
export const CHAT_AGENT_ASK_TEXT: Record<AgentAsk, string> = {
  amount: '얼마로 할까요? 부가세 포함이면 같이 알려 주세요.',
  item: '품목은 뭐라고 적을까요? 디자인 용역처럼 짧게 주시면 돼요.',
  counterparty: '어느 거래처로 할까요? 아래에서 골라 주셔도 돼요.',
  vat: '부가세는 별도예요, 포함이에요?',
  which_card: '어느 건 말씀이세요? 아래에서 골라 주세요.',
  date: '작성일은 며칠로 할까요?',
};
export const CHAT_AGENT_CERT_TEXT = '네, 서류 발급을 준비할게요.';
export const CHAT_AGENT_TOO_MANY_TEXT = '한 번에 하기엔 일이 많아요. 하나씩 나눠서 말씀해 주세요.';
/** 거래처를 못 찾았고 사장님이 적은 사업자번호가 번호 규칙(끝자리 검사)에 맞지 않을 때 */
export const CHAT_AGENT_BAD_BIZNO_TEXT = '말씀하신 사업자번호는 없는 번호예요. 숫자 10자리를 다시 확인해 주시거나 아래에서 거래처를 골라 주세요.';
/**
 * 작성일을 받을 수 없을 때(main의 date_future, date_closed, date_invalid: 사장님이 달력에 없는 날짜를 말했다). 세금계산서는 공급한 달의 다음 달 10일까지 발급하고, 늦어도 그 과세기간 확정신고 기한까지만
 * 늦게(가산세를 물고) 발급할 수 있다(부가가치세법 34조, 60조). 그 기한이 지난 날짜로는 홈택스가 받지 않는다(ADR-049 결정 2).
 */
export const CHAT_AGENT_DATE_TEXT = {
  date_invalid: '없는 날짜예요. 작성일은 며칠로 할까요?',
  date_future: '작성일은 앞날로 잡을 수 없어요. 오늘이나 지난 날 중 언제로 할까요?',
  date_closed: '그날이 든 기간의 부가세 신고 기한이 지나서 그 날짜로는 발급할 수 없어요. 세금계산서는 다음 달 10일까지 발급하고, 늦어도 1기는 7월 25일, 2기는 다음 해 1월 25일까지만 늦게 발급할 수 있어요. 언제로 할까요?',
} as const;
export const CHAT_AGENT_AMOUNT_TOO_LARGE_TEXT = '세금계산서 한 장에는 1조 원까지만 적을 수 있어요. 얼마로 할까요?';
const REFUSAL_ASK: Partial<Record<ToolStatus, { ask: AgentAsk; text: string }>> = {
  date_invalid: { ask: 'date', text: CHAT_AGENT_DATE_TEXT.date_invalid },
  date_future: { ask: 'date', text: CHAT_AGENT_DATE_TEXT.date_future },
  date_closed: { ask: 'date', text: CHAT_AGENT_DATE_TEXT.date_closed },
  amount_too_large: { ask: 'amount', text: CHAT_AGENT_AMOUNT_TOO_LARGE_TEXT },
};
/** 엔진이 도구 결과로 턴을 닫을 때의 고정 문장(마지막 결과 status별). 없으면 CHAT_AGENT_NUMBER_TEXT. */
export const CHAT_AGENT_DONE_TEXT: Partial<Record<ToolStatus, string>> = {
  card_shown: '네, 세금계산서 준비할게요.',
  card_updated: '말씀하신 대로 고쳤어요.',
  discarded: '취소했어요. 홈택스에는 아무것도 안 보냈어요.',
  ok: '찾아서 아래에 정리해 뒀어요.',
  empty: '찾아봤는데 아직 기록이 없어요.',
  not_set_up: '계좌를 아직 연결하지 않아서 볼 수 없어요. 설정의 계좌 연결에서 이어 두시면 바로 보여 드릴게요.',
  opened: '아래 [이동]을 누르면 그 화면이 열려요.',
  amend_card_shown: '고칠 계산서를 띄워 뒀어요.',
  not_amendable: '이 계산서는 고칠 수 없어요. 이미 취소했거나 승인번호가 없는 건이에요.',
  nothing_left: '이 계산서는 남은 금액이 없어요.',
  amend_not_ready: '수정세금계산서는 이 PC에서 아직 발급할 수 없어요. 앱이 홈택스 작업 정보를 받으면 바로 쓸 수 있어요.',
  gov24_guide: '정부24에서 발급하는 서류라 안내를 띄웠어요.',
  bundle_made: '세무사 꾸러미를 만들었어요. 아래에서 보고 보내 주세요.',
  bundle_gaps: '세무사 꾸러미를 만들었어요. 빠진 자료는 아래에 적어 뒀어요.',
  memory_saved: '기억해 둘게요.',
  memory_forgotten: '잊었어요.',
  setting_saved: '설정을 바꿨어요.',
  date_set: '받을 날을 적어 뒀어요.',
};
const LOCAL_DONE: ReadonlySet<ToolStatus> = new Set(['memory_saved', 'memory_forgotten', 'setting_saved', 'date_set']);
const bare = (t: string): string => t.replace(/\s+/g, '');
const REMARK_TEXT: Partial<Record<ToolStatus, (ref: string | null) => string>> = {
  remarks_listed: (r) => `비고가 있는 곳은 {${r}.count}곳이에요. {${r}.remark.names}이에요.`,
  remark_shown: (r) => `{${r}.first.counterparty} 비고는 {${r}.remark.text}예요.`,
  remark_none: (r) => (r ? `{${r}.first.counterparty}은 비고가 없어요.` : '비고를 넣은 거래처가 아직 없어요.'),
  remark_set: (r) => `{${r}.count}곳 비고를 바꿨어요. 다음 발급부터 들어가요.`,
  remark_cleared: (r) => `{${r}.count}곳 비고를 지웠어요.`,
  remark_too_long: () => '비고가 너무 길어요. 한글로 75자 안으로 말씀해 주세요.',
};
/** 엔진이 조회 되풀이로 턴을 닫을 때의 문장. 슬롯은 main이 결과 값으로 채운다. */
export const CHAT_AGENT_LOOKUP_TEXT = (ref: string): string => `{${ref}.count}건, 합계 {${ref}.sum.total}이에요. 가장 최근은 {${ref}.first.date} {${ref}.first.counterparty} 건이에요.`;
/** 돈 흐름 조회 되풀이(값은 main이 채운다). partial이면 확인 못 한 계좌가 있다고 같이 말한다(11 §3.4: 모르는 것을 0으로 세지 않는다). */
/** 매출·매입 조회 되풀이: 리포트와 같은 그달 합계(ADR-072)와 그중 세금계산서 */
export const CHAT_AGENT_BOOK_TEXT = (ref: string, partial: boolean): string =>
  `${partial ? '일부 자료가 모자라 확인된 것만 보면 ' : ''}합계 {${ref}.book.total}이고, 세금계산서는 {${ref}.count}건 {${ref}.sum.total}이에요.`;
/** 부가세 조회 되풀이. status는 main의 vat_summary 결과다 */
export const CHAT_AGENT_VAT_TEXT = (ref: string, status: ToolStatus): string =>
  status === 'simple_taxpayer' ? `간이과세자는 한 해 한 번, {${ref}.vat.deadline}까지 신고하고 내시면 돼요. 세액은 업종별로 정해진 비율로 계산해서 앱이 어림하지 않아요.`
  : status === 'exempt_business' ? '면세사업자는 부가세 신고가 없어요. 대신 다음 해 2월 10일까지 사업장현황신고를 해요.'
  : status === 'ok' ? `{${ref}.vat.deadline}까지 신고하고 내시면 돼요. 지금까지 받은 자료로 어림하면 낼 부가세는 {${ref}.vat.due}예요.`
  : status === 'refund' ? `{${ref}.vat.deadline}까지 신고하시면 돼요. 지금까지 받은 자료로 어림하면 돌려받을 부가세가 {${ref}.vat.due}예요.`
  : `{${ref}.vat.deadline}까지 신고하고 내시면 돼요. 홈택스에서 아직 못 받은 자료가 있어서 낼 금액은 아직 어림하지 못했어요.`;
export const CHAT_AGENT_CASH_TEXT = (ref: string, partial: boolean): string =>
  `${partial ? '일부 계좌 거래내역이 모자라 확인 못 한 부분이 있어요. 확인된 것만 보면 ' : ''}들어온 돈 {${ref}.cash.in}, 나간 돈 {${ref}.cash.out}이에요.`;
/**
 * 가장 오래된 건을 물은 조회 되풀이("누가 제일 늦게 줘?", chat-eval look-late: 되풀이로 닫으며 "가장 최근"을 말함).
 * 조회 결과는 최신이 맨 위라 가장 오래된 건은 last다.
 */
export const CHAT_AGENT_OLDEST_TEXT = (ref: string): string => `가장 오래된 건은 {${ref}.last.date} {${ref}.last.counterparty} 건이고, 합계는 {${ref}.last.total}이에요.`;
const OLDEST_ASK = /늦게|오래\s*(?:된|못|안)|제일\s*오래|밀린|연체|제일\s*먼저/;
/** 승인번호를 물은 조회 되풀이(chat-eval look-approval: 건수·합계만 말하고 물은 승인번호가 빠짐) */
export const CHAT_AGENT_APPROVAL_TEXT = (ref: string): string => `가장 최근 건({${ref}.first.date})의 승인번호는 {${ref}.first.approvalNo}예요.`;
const MANY_WORD: Record<string, number> = { 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10 };
const MANY_NUM = '(두|세|네|다섯|여섯|일곱|여덟|아홉|열|[2-9]|[1-9]\\d)';
const MANY_N = `${MANY_NUM}\\s?(?:장|건)`;
const MANY_VERB = '(?:발급|발행|끊|떼|준비|만들)';
const MANY_SAID = new RegExp(`계산서(?:를|을)?\\s*${MANY_N}(?![가-힣]*[물강설축])|(?<![가-힣\\d])${MANY_N}(?:씩\\s*(?:(?:세금)?계산서(?:를|을|로)?\\s*)?|(?:을|를)?\\s*(?:세금)?계산서(?:를|을|로)?\\s*)${MANY_VERB}|(?<![가-힣]\\s*)(?<!\\d)${MANY_N}(?:을|를)?\\s*${MANY_VERB}`, 'u');
const ITEM_COUNTED = new RegExp(`(?<=[가-힣]\\s*)${MANY_NUM}\\s?(?:장|개|건)(?:을|를)?\\s*${MANY_VERB}`, 'u');
const MANY_MAX = 10;
/** 사장님이 세금계산서를 몇 장 말했는가("세금계산서 두 장", "3건씩 발급"). 품목 낱말 뒤의 수("전단지 두 장 만들어줘")는 품목 수량이라 세지 않는다. 말하지 않았으면 1. */
const saidCount = (text: string): number => {
  const m = MANY_SAID.exec(text);
  const w = m?.slice(1).find((x) => x !== undefined);
  return w === undefined ? 1 : (MANY_WORD[w] ?? Number(w));
};
const cardKey = (c: { counterpartyId: string; amount: DraftAmount; quantity?: string | null; unitPrice?: DraftAmount }): string =>
  `${c.counterpartyId}:${JSON.stringify(c.amount)}${c.quantity || c.unitPrice ? `:${c.quantity ?? ''}x${JSON.stringify(c.unitPrice ?? null)}` : ''}`;
const dateWords = (date: string, today: string): string => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const mo = (y - Number(today.slice(0, 4))) * 12 + m - Number(today.slice(5, 7));
  const month = mo === 0 ? '이번 달' : mo === -1 ? '지난달' : `${-mo}달 전`;
  return `${month} ${d === new Date(Date.UTC(y, m, 0)).getUTCDate() ? '말일' : `${d}일`}`;
};
const CARD_CLOSE: ReadonlySet<ToolStatus> = new Set(['card_shown', 'card_updated', 'discarded', 'needs_input', 'date_future', 'date_closed', 'date_invalid', 'amend_card_shown', 'not_amendable', 'issued_outside', 'nothing_left', 'amend_not_ready', 'gov24_guide', 'amount_too_large']);
const UNRECORDED_CODES: readonly ChatErrorCode[] = ['chat.unavailable', 'chat.budget_exceeded', 'chat.quota_exceeded', 'chat.secret_rejected'];
const REPLAY_MAX = 12;

export const TOOL_STATUSES = ['ok', 'not_looked_up', 'gov24_guide', 'partial', 'empty', 'unknown_counterparty', 'not_set_up', 'not_received', 'card_shown', 'needs_input', 'setup_missing', 'card_updated', 'no_such_draft', 'not_editable', 'discarded', 'opened', 'amend_card_shown', 'not_amendable', 'issued_outside', 'nothing_left', 'amend_not_ready', 'no_script', 'refund', 'simple_taxpayer', 'exempt_business', 'date_future', 'date_closed', 'date_invalid', 'amount_too_large', 'remarks_listed', 'remark_shown', 'remark_none', 'remark_set', 'remark_cleared', 'remark_too_long', 'biz_unknown', 'bad_date', 'bundle_made', 'bundle_gaps', 'setting_saved', 'date_set', 'memory_saved', 'memory_forgotten', 'memory_confirm', 'memory_secret', 'memory_not_said', 'memory_too_long', 'memory_full', 'no_such_note'] as const;
export type ToolStatus = (typeof TOOL_STATUSES)[number];
export { draftDate, issueDateRule, lineSupply, parseQuantity, saidNoSuchDate, shortDate, type IssueDateRule } from '@sax/chat-core';
export { REACTIONS, TurnRecorder, turnSignal, type ReactionId, type ReplyMode, type TurnEvent, type TurnSignal } from '@sax/chat-core';
export { TOOL_NEEDS, chatInput, chatMaskSpans, emailFragmentRes, gluedName, numberShaped, parseKrw, typoAliases, type ToolNeed } from '@sax/chat-core';

/** main이 모델에 돌려주는 도구 결과. 값·행·개수가 없다(C-10). */
export interface ToolOutput {
  ref: string | null;
  status: ToolStatus;
  fields: SlotField[] | null;
  needs: ToolNeed[] | null;
}

export type Vat = 'separate' | 'included';

const DRAFT_CHANGE_FIELDS = ['amount', 'vat', 'writeDate', 'item'] as const;
export interface DraftResultCard {
  counterpartyId: string;
  amount: number;
  vat: Vat;
  vatGuessed: boolean;
  writeDate: string;
  quantity: number | null;
  unitPrice: number | null;
  canPrepare: boolean;
  changes?: ReadonlyArray<(typeof DRAFT_CHANGE_FIELDS)[number]>;
}

/** 화면 프레임: 열린 카드의 ref와 열거 값만. 거래처는 레코드 ID로 받아 엔진이 토큰으로 바꾼다. */
export interface ScreenFrame {
  cards: Array<{ ref: string; counterpartyId: string; amount: boolean; vat: Vat | null; item: boolean; state?: FrameCardState }>;
}
export const FRAME_CARD_STATES = ['draft', 'preparing', 'turn', 'approval'] as const;
export type FrameCardState = (typeof FRAME_CARD_STATES)[number];

export interface ChatStartParams {
  text: string;
  frame: ScreenFrame;
  profileId: string;
  board?: ChatBoard;
}
export type StepParams = { start: ChatStartParams } | { continue: { outputs: Array<{ callId: string; output: ToolOutput; card?: DraftResultCard }> } };

/** 금액 인자: 금액 토큰을 로컬에서 읽은 값, 또는 main이 채울 결과 슬롯 */
export type DraftAmount = { value: number } | { slot: string } | null;

/**
 * 작성일자·수량·단가(ADR-049). 날짜는 모델이 준 달·날 그대로(계산은 main이 KST 오늘로 한다), 수량은 말한 수 그대로(정수 검사는 main),
 * 단가는 금액 토큰을 읽은 값이나 결과 슬롯. 모두 없으면 지금과 같다.
 */
export interface DraftExtra {
  date?: { monthOffset: number | null; day: string | null } | null;
  quantity?: string | null;
  unitPrice?: DraftAmount;
}

/** 역치환한 도구 호출. counterpartyId는 'cp:' 없는 거래처 레코드 ID다. */
export type DomainCall =
  | { tool: 'sales_summary'; monthOffset: number; period: SummaryPeriod; counterpartyId: string | null; compareTo: number | null }
  | { tool: 'purchase_summary'; monthOffset: number; period: SummaryPeriod; counterpartyId: string | null; compareTo: number | null }
  | { tool: 'official_contact'; org: OfficialOrg }
  | { tool: 'invoice_history'; counterpartyId: string | null }
  | { tool: 'receivables'; counterpartyId: string | null }
  | { tool: 'payables'; counterpartyId: string | null }
  | { tool: 'cash_flow'; monthOffset: number }
  | { tool: 'vat_summary' }
  | ({ tool: 'invoice_draft'; counterpartyId: string; amount: DraftAmount; vat: Vat | null; item: string | null } & DraftExtra)
  | ({ tool: 'draft_edit'; draft: string; amount: DraftAmount; vat: Vat | null; item: string | null } & DraftExtra)
  | { tool: 'draft_discard'; draft: string }
  | { tool: 'open_screen'; screen: OpenScreen }
  | { tool: 'cert_draft'; doc: string; purpose: string | null }
  /** 수정세금계산서(ADR-058 결정 4). invoice는 발급 기록 결과 ref, 금액·품목·날짜는 "고친 뒤"의 값이나 바뀐 날 그대로다. 사유는 없다. */
  | { tool: 'invoice_amend'; invoice: string | null; counterpartyId: string | null; amount: DraftAmount; vat: Vat | null; item: string | null; date: DraftExtra['date'] }
  | { tool: 'counterparty_remarks'; counterpartyId: string | null }
  | { tool: 'counterparty_remark_set'; scope: RemarkScope; counterpartyIds: string[]; remark: string | null }
  /** 문서함 서류. doc은 사장님이 말한 서류 이름이고 null이면 전부다 */
  | { tool: 'documents'; doc: string | null }
  | { tool: 'bundle_make'; monthOffset: number }
  /** 설정 한 칸 바꾸기(ADR-088 결정 7). 부가세 기본은 separate·included, 알림 종류는 on·off만 온다 */
  | { tool: 'setting_set'; setting: SettingKey; value: SettingValue }
  /** 그 거래처의 받을 돈 모두에 받을 날을 적는다. date는 엔진이 오늘에서 센 날이다 */
  | { tool: 'expected_date_set'; counterpartyId: string; date: string };

/** 검사를 마친 답. filtered가 있으면 text는 엔진 고정 문구다. */
export interface AgentReply {
  kind: AgentReplyKind;
  text: string;
  show: string[];
  ask: AgentAsk | null;
  filtered: null | 'advice' | 'unsafe' | 'refusal' | 'number' | 'repeat' | 'slot' | 'closed' | 'cannot' | 'unchecked';
}

/**
 * main에 돌려주는 답. text는 채우기 전 문장(토큰·슬롯 그대로)이고, values는 이 답에 나온 토큰의 화면 값이다
 * (거래처 토큰은 지금 장부 이름, 다른 토큰은 사장님이 쓴 원값). 토큰·슬롯을 값으로 바꾸고 조사를 맞추는 일은 main 한 곳에서 한다.
 */
export type ShownReply = AgentReply & {
  values: Record<string, string>;
  unknownName: string | null;
  /** 거래처를 하나로 못 정해 되물을 때 고르게 띄울 거래처 ID들(같은 상호 여러 곳, 말한 이름을 품은 상호) */
  choices?: string[];
};
export type StepResult = { kind: 'tools'; calls: Array<{ callId: string } & DomainCall> } | { kind: 'reply'; reply: ShownReply };

/**
 * chat.route 결과(ADR-057): 판정(jev, chat_route_v1)이 정한 받는 방식. 판정이 실패하거나 확신이 없으면 mode answer, reaction null이다
 * (그때 main은 늘 하던 대로 chat.step을 부른다. 판정은 길을 좁히지 막지 않는다).
 * reaction_only면 엔진이 이 말을 대화록에 반응으로 남겼다. main은 chat.step을 부르지 않는다.
 */
export interface RouteStep {
  kind: 'route';
  mode: ReplyMode;
  reaction: ReactionId | null;
  capped?: boolean;
  act: string | null;
  domain: string | null;
  band: ProbBand;
  unsure: boolean;
  failed: boolean;
}
/** 판정 입력 상한(chat_route_v1 maxInputBytes와 같다, 시험이 대조) */
export const CHAT_ROUTE_INPUT_MAX_BYTES = 4096;
const ROUTE_PREV_TURNS = 2;
const REACTED_PREFIX = '(반응 ';
const ASK_LABEL: Record<AgentAsk, string> = { counterparty: '거래처', amount: '금액', item: '품목', vat: '부가세', which_card: '고칠 카드', date: '작성일' };

/** 대화록 한 턴. agent.text는 채우기 전(토큰·슬롯 그대로) 문장이다. 채운 문장은 이 타입에 들어오지 않는다. agent null은 답 없이 끝난 턴. */
export interface AgentTurnRecord {
  user: RedactedText;
  agent: { text: string; show: string[] } | null;
}

export interface ChatAgentModel {
  respond: (req: RespondRequest) => Promise<RespondResult>;
  runToken: (chatSessionId: string) => Promise<RunToken>;
  route?: (input: RedactedText, token: RunToken) => Promise<Record<string, RouteAnswer> | null>;
  usage?: () => Promise<ChatUsage | null>;
}

/** 이번 주 대화 사용량(게이트웨이 /v1/usage): 퍼센트(0~100)와 다음 초기화 시각(ms) */
export interface ChatUsage {
  percent: number;
  resetAt: number;
}

export interface ChatAgentOptions {
  model: ChatAgentModel | null;
  now?: () => number;
  closeOnCards?: boolean;
}

const Ajv2020 = ajv2020.default as typeof import('ajv').default;
const ajv = new Ajv2020({ strict: false });
const nullable = (s: object) => ({ anyOf: [s, { type: 'null' }] });
const REF = '^[rd][1-9][0-9]{0,5}$';
const TOOL_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ref', 'status', 'fields', 'needs'],
  properties: {
    ref: nullable({ type: 'string', pattern: REF }),
    status: { enum: [...TOOL_STATUSES] },
    fields: nullable({ type: 'array', maxItems: SLOT_FIELDS.length, uniqueItems: true, items: { enum: [...SLOT_FIELDS] } }),
    needs: nullable({ type: 'array', maxItems: TOOL_NEEDS.length, uniqueItems: true, items: { enum: [...TOOL_NEEDS] } }),
  },
};
const CARD_RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['counterpartyId', 'amount', 'vat', 'vatGuessed', 'writeDate', 'quantity', 'unitPrice', 'canPrepare'],
  properties: {
    counterpartyId: { type: 'string', minLength: 1, maxLength: 64 },
    amount: { type: 'integer', minimum: 1 },
    vat: { enum: ['separate', 'included'] },
    vatGuessed: { type: 'boolean' },
    writeDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    quantity: nullable({ type: 'integer', minimum: 1 }),
    unitPrice: nullable({ type: 'integer', minimum: 1 }),
    canPrepare: { type: 'boolean' },
    changes: { type: 'array', uniqueItems: true, items: { enum: DRAFT_CHANGE_FIELDS } },
  },
};
const validOutputs: ValidateFunction = ajv.compile({
  type: 'array',
  maxItems: REPLAY_MAX + MANY_MAX,
  items: { type: 'object', additionalProperties: false, required: ['callId', 'output'], properties: { callId: { type: 'string', maxLength: 128 }, output: TOOL_OUTPUT_SCHEMA, card: CARD_RESULT_SCHEMA } },
});
const validFrame: ValidateFunction = ajv.compile({
  type: 'object',
  additionalProperties: false,
  required: ['cards'],
  properties: {
    cards: {
      type: 'array',
      maxItems: 12,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['ref', 'counterpartyId', 'amount', 'vat', 'item'],
        properties: {
          ref: { type: 'string', pattern: '^d[1-9][0-9]{0,5}$' },
          counterpartyId: { type: 'string', minLength: 1, maxLength: 64 },
          amount: { type: 'boolean' },
          vat: { enum: ['separate', 'included', null] },
          item: { type: 'boolean' },
          state: { enum: [...FRAME_CARD_STATES] },
        },
      },
    },
  },
});

const REF_KIND: Record<ChatAgentToolName, 'r' | 'd'> = { sales_summary: 'r', purchase_summary: 'r', invoice_history: 'r', receivables: 'r', payables: 'r', cash_flow: 'r', vat_summary: 'r', invoice_draft: 'd', draft_edit: 'd', draft_discard: 'd', invoice_amend: 'd', open_screen: 'r', cert_draft: 'd', official_contact: 'r', counterparty_remarks: 'r', counterparty_remark_set: 'r', deadlines: 'r', documents: 'r', bundle_make: 'r', setting_set: 'r', expected_date_set: 'r', memory_write: 'r', memory_forget: 'r', reply: 'r' };
const engineAnswer = (status: ToolStatus): ToolOutput => ({ ref: null, status, fields: null, needs: null });
const noteId = (v: unknown): number | null => (typeof v === 'string' && /^m[1-9]\d{0,8}$/.test(v.trim()) ? Number(v.trim().slice(1)) : null);
const NAME_MAX = 40;
function typedName(s: { red: { map: { valueOf(tok: string): string | undefined; recordOf(tok: string): string | undefined } } }, turn: { user: string }, v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (/^\[NAME_\d+\]$/.test(t)) {
    const raw = turn.user.includes(t) && !s.red.map.recordOf(t) ? s.red.map.valueOf(t)?.trim() : undefined;
    return raw && [...raw].length <= NAME_MAX ? raw : null;
  }
  return t && !/[[\]]/.test(t) && [...t].length <= NAME_MAX && turn.user.includes(t) ? t : null;
}
function typedBadBizNo(s: { red: { map: { valueOf(tok: string): string | undefined; recordOf(tok: string): string | undefined } } }, turn: { user: string }): boolean {
  return [...turn.user.matchAll(/\[BIZNO_\d+\]/g)].some(([tok]) => {
    const raw = s.red.map.recordOf(tok) ? undefined : s.red.map.valueOf(tok);
    return raw !== undefined && !isValidBizNo(raw);
  });
}
const KINDS: ReadonlySet<AgentReplyKind> = new Set(AGENT_REPLY_KINDS);
const ASKS: ReadonlySet<AgentAsk> = new Set(AGENT_ASKS);
const VAT_LABEL = { separate: '별도', included: '포함' } as const;
const BIZ_LABEL: Record<BizKind | 'other', string> = { individual: '개인 사업자(과세)', corporate: '법인', exempt: '개인 면세사업자', other: '사업자' };
const CERT_STATE_TEXT: Record<ChatBoard['running'][number]['state'], string> = { draft: '작성 중', preparing: '발급 중', turn: '사장님 확인 기다림', approval: '승인 기다림', issuing: '발급 중', checking: '발급 결과 확인 중', attention: '멈춤, 확인 필요' };


interface Session {
  id: string;
  profileId: string;
  red: Redactor;
  transcript: AgentTurnRecord[];
  refs: Set<string>;
  cashRefs: Set<string>;
  bookRefs: Set<string>;
  vatRefs: Set<string>;
  scope: ChatScope;
  lastAt: number;
  turn: Turn | null;
  asked: AgentAsk | null;
  ackReply: boolean;
  ledgerAsked: boolean;
  askedFree: boolean;
}

interface Turn {
  user: RedactedText;
  message: RedactedText;
  frameRefs: Set<string>;
  replay: RedactedReplayItem[];
  pending: Array<{ callId: string; tool: ChatAgentToolName; key: string; call: DomainCall | null; args: Record<string, unknown>; answer: ToolOutput | null; dupOf?: string; extra?: true }> | null;
  done: Map<string, ToolOutput>;
  cardResults: Map<string, { shown: boolean; cert: boolean; card?: DraftResultCard }>;
  made: string[];
  cards: Map<string, string>;
  ledgerAsked: boolean;
  memory: string;
  payroll: boolean;
  commits: Array<{ fresh: boolean; run: () => void }>;
  rechecked?: true;
  unknownName?: string;
  choices?: { choices: string[]; text: string };
}

type Parsed = DomainCall | ToolOutput;

const SLOTTED: ReadonlySet<AgentReply['filtered']> = new Set([null, 'repeat', 'closed']);

function withLocalChanges(turn: Turn, r: AgentReply): AgentReply {
  const outs = [...turn.done.values()];
  const changes = new Map(outs.filter((o) => o.status === 'remark_set' || o.status === 'remark_cleared').map((o) => [o.ref, REMARK_TEXT[o.status]!(o.ref)]));
  if (outs.some((o) => o.status === 'memory_saved')) changes.set('memory', CHAT_AGENT_DONE_TEXT.memory_saved!);
  const missing = [...changes.values()].filter((x) => !r.text.includes(x.replace(/\.$/, '')));
  if (!missing.length) return r;
  return { ...r, text: [r.text, ...missing].join(' '), filtered: SLOTTED.has(r.filtered) ? r.filtered : 'closed' };
}

export class ChatAgent {
  private readonly db: Db;
  private readonly opts: ChatAgentOptions;
  private readonly maps: ChatTokenMaps;
  private current: Session | null = null;
  private turns: Promise<unknown> = Promise.resolve();
  private idle: NodeJS.Timeout | null = null;

  constructor(db: Db, opts: ChatAgentOptions) {
    this.db = db;
    this.opts = opts;
    this.maps = new ChatTokenMaps(() => this.now());
  }

  private watchIdle(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      this.idle = null;
      const s = this.current;
      if (s && this.now() - s.lastAt > CHAT_MAP_IDLE_MS) {
        this.maps.end(s.id);
        this.current = null;
      }
      this.maps.sweep();
      if (this.current) this.watchIdle();
    }, CHAT_MAP_IDLE_MS + 1000);
    this.idle.unref();
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  async handle(method: string, p: Record<string, unknown>): Promise<StepResult | RouteStep | ChatUsage | null> {
    if (method === 'chat.usage') return (await this.opts.model?.usage?.()) ?? null;
    if (method === 'chat.route') return this.route(p as unknown as ChatStartParams);
    if (method !== 'chat.step') throw new ChatError('bad_text');
    return this.step(p as unknown as StepParams);
  }

  async route(p: ChatStartParams): Promise<RouteStep> {
    const { text, cards } = this.checkStart(p);
    if (chatSecretShaped(text)) throw new ChatError('chat.secret_rejected');
    const fail: RouteStep = { kind: 'route', mode: 'answer', reaction: null, act: null, domain: null, band: 'lt80', unsure: true, failed: true };
    const s = this.session(p.profileId);
    s.ledgerAsked = true;
    const route = this.opts.model?.route;
    if (!route) return fail;
    let user: RedactedText;
    let input: RedactedText;
    try {
      const said = chatInput(text);
      this.register(s.red, said);
      user = s.red.apply(said, { frame: 'none' }).redacted;
      const line = (r: AgentTurnRecord) => `사용자: ${r.user}\n앱: ${r.agent ? r.agent.text : '(답 없음)'}`;
      const prev = s.transcript.slice(-ROUTE_PREV_TURNS);
      input = s.red.apply(
        ['기기: PC', this.frameLine(s, cards), `진행 중인 발급: ${cards.some((c) => c.state && c.state !== 'draft') || p.board?.running.some((r) => r.kind !== 'cert') ? '있음' : '없음'}`, `직전에 되물은 칸: ${s.asked ? ASK_LABEL[s.asked] : '없음'}`, ...reactedLine(this.streak(s)), ...(prev.length ? ['[앞 대화]', ...prev.map(line)] : []), `사용자: ${user}`].join('\n'),
        { frame: 'none' },
      ).redacted;
    } catch {
      return fail;
    }
    if (Buffer.byteLength(input, 'utf8') > CHAT_ROUTE_INPUT_MAX_BYTES) return fail;
    let answers: Record<string, RouteAnswer> | null;
    try {
      answers = await route(input, await s.scope.runToken()).catch(async (e: unknown) => {
        if (!(e instanceof Error && e.message === SCOPE_SPENT)) throw e;
        s.scope.renew();
        return route(input, await s.scope.runToken());
      });
    } catch {
      s.scope.drop();
      return fail;
    }
    if (!answers) return fail;
    const ack = capStreak(routeAck(answers), this.streak(s));
    s.ackReply = ack.capped;
    const pick = (n: string) => {
      const a = answers![n];
      return a && a.type === 'choice' ? (a as { value: string; confidence: number }) : null;
    };
    const mode = pick('reply_mode');
    const conf = Math.min(mode?.confidence ?? 0, pick('act')?.confidence ?? 0, pick('domain')?.confidence ?? 0);
    const act = pick('act')?.value;
    s.ledgerAsked = !act || act === 'unknown' || (act === 'lookup' && pick('domain')?.value === 'records');
    if (ack.mode === 'reaction_only') {
      this.record(s, { user, agent: { text: `${REACTED_PREFIX}${REACTIONS[ack.reaction!]})`, show: [] } });
      s.asked = null;
    }
    return { kind: 'route', mode: ack.mode, reaction: ack.reaction, capped: ack.capped, act: pick('act')?.value ?? null, domain: pick('domain')?.value ?? null, band: bandOf(mode?.confidence ?? 0), unsure: conf < REACTION_GTE, failed: false };
  }

  private streak(s: Session): number {
    let n = 0;
    for (let i = s.transcript.length - 1; i >= 0 && s.transcript[i]!.agent?.text.startsWith(REACTED_PREFIX); i--) n++;
    return n;
  }

  private checkStart(p: ChatStartParams): { text: string; cards: Array<ScreenFrame['cards'][number] & { cp: NonNullable<ReturnType<CounterpartyRepo['get']>> }> } {
    const text = p?.text;
    if (typeof text !== 'string' || [...text].length > CHAT_TEXT_MAX || !chatInput(text)) throw new ChatError('bad_text');
    if (typeof p?.profileId !== 'string' || !p.profileId || p.profileId.length > 128) throw new ChatError('bad_text');
    if (!validFrame(p.frame)) throw new ChatError('chat.bad_tool_output');
    const cps = new CounterpartyRepo(this.db);
    const cards = p.frame.cards.map((c) => ({ ...c, cp: cps.get(c.counterpartyId) }));
    if (cards.some((c) => !c.cp) || new Set(cards.map((c) => c.ref)).size !== cards.length) throw new ChatError('chat.bad_tool_output');
    if (p.board !== undefined && (!validBoard(p.board) || [...p.board.running, ...p.board.done].some((x) => 'counterpartyId' in x && !cps.get(x.counterpartyId)))) throw new ChatError('chat.bad_tool_output');
    return { text, cards: cards as Array<ScreenFrame['cards'][number] & { cp: NonNullable<ReturnType<CounterpartyRepo['get']>> }> };
  }

  private vatLine(s: Session, user: RedactedText): string {
    const said = [...new Set(user.match(/\[AMT_\d+\]/g) ?? [])];
    const amount = said.length === 1 ? parseKrw(s.red.map.valueOf(said[0]!) ?? '') : null;
    if (!amount) return '';
    const [apart, inside] = [splitVat(amount, 'separate'), splitVat(amount, 'included')];
    const t = (n: number) => s.red.map.token('AMT', won(n));
    return `\n계산: ${said[0]}이 부가세 별도면 부가세 ${t(apart.tax)}, 합계 ${t(apart.total)}. 부가세 포함이면 공급가 ${t(inside.supply)}, 부가세 ${t(inside.tax)}.`;
  }

  private frameLine(s: Session, cards: Array<ScreenFrame['cards'][number] & { cp: { name: string } }>): string {
    const line = cards.length
      ? `화면: ${cards.map((c) => `카드 ${c.ref}(세금계산서, 거래처 ${s.red.apply(c.cp.name, { frame: 'none' }).redacted}, 금액 ${c.amount ? '있음' : '없음'}, 부가세 ${c.vat ? VAT_LABEL[c.vat] : '미정'}, 품목 ${c.item ? '있음' : '없음'}${c.state ? `, ${RUN_STATE_TEXT[c.state]}` : ''})`).join('; ')}`
      : '화면: 열린 카드 없음';
    const kst = new Date(this.now() + 9 * 3600_000);
    return `오늘: ${kst.getUTCFullYear()}년 ${kst.getUTCMonth() + 1}월 ${kst.getUTCDate()}일\n${line}`;
  }

  private bizKind(): BizKind | 'other' | null {
    const biz = new ProfileRepo(this.db).byKind('business');
    if (!biz?.bizNo || !isValidBizNo(biz.bizNo)) return null;
    if (biz.corpNo) return 'corporate';
    return bizNoKind(biz.bizNo) ?? 'other';
  }

  private boardLines(s: Session, board: ChatBoard | undefined, cards: Array<ScreenFrame['cards'][number] & { cp: { name: string } }>): string {
    const today = kstDate(this.now());
    const kind = this.bizKind();
    const name = (id: string) => s.red.apply(new CounterpartyRepo(this.db).get(id)!.name, { frame: 'none' }).redacted;
    const doc = (code: string) => certDocByCode(code)!.label;
    const lines = [`사업자: ${kind === null ? '아직 없음' : BIZ_LABEL[kind]}`];
    const due = kind === null || kind === 'other' ? null : taxDeadlines(today, kind, board?.payroll === true).slice(0, BOARD_DEADLINES);
    lines.push(`기한: ${due?.length ? due.map((d) => deadlineText(d, today)).join(', ') : '확인 못 함'}`);
    if (!board) return lines.join('\n');
    const run = (r: ChatBoard['running'][number]) => (r.kind === 'cert' ? `${doc(r.doc)} ${CERT_STATE_TEXT[r.state]}` : `${name(r.counterpartyId)} ${r.kind === 'amend' ? '수정세금계산서' : '세금계산서'} ${RUN_STATE_TEXT[r.state]}`);
    const busy = [...cards.filter((c) => c.state && c.state !== 'draft').map((c) => `카드 ${c.ref} ${s.red.apply(c.cp.name, { frame: 'none' }).redacted} 세금계산서 ${RUN_STATE_TEXT[c.state!]}`), ...board.running.map(run)];
    lines.push(`진행 중: ${busy.length ? busy.join('; ') : '없음'}${board.runningMore ? '; 그 밖에 더 있음' : ''}`);
    lines.push(board.inbox === null ? '알림함: 확인 못 함' : board.inbox === 'empty' ? '알림함: 비어 있음' : `알림함 = ${JSON.stringify({ ref: board.inbox.ref, status: 'ok', fields: board.inbox.kinds.map((k) => `inbox.${k}`), needs: null })} (${board.inbox.kinds.map((k) => INBOX_LABEL[k]).join(', ')})`);
    const link = (v: boolean | null, on: string, off: string) => (v === null ? `${on.split(' ')[0]} 확인 못 함` : v ? on : off);
    lines.push(`연결: ${[link(board.links.bank, '통장 연결됨', '통장 연결 안 됨'), link(board.links.issue, '발급 설정 됨', '발급 설정 안 됨'), link(board.links.phone, '폰 연결됨', '폰 연결 안 됨')].join(', ')}`);
    lines.push(`오늘 한 일: ${board.done.length ? board.done.map((d) => (d.kind === 'cert' ? `${doc(d.doc)} 발급` : `${name(d.counterpartyId)} 세금계산서 발급`)).join('; ') : '없음'}${board.doneMore ? '; 그 밖에 더 있음' : ''}`);
    return lines.join('\n');
  }

  async step(p: StepParams): Promise<StepResult> {
    const keys = p && typeof p === 'object' ? Object.keys(p) : [];
    if (keys.length !== 1) throw new ChatError('bad_text');
    const run = 'start' in p ? () => this.start(p.start) : 'continue' in p ? () => this.cont(p.continue) : null;
    if (!run) throw new ChatError('bad_text');
    const result = this.turns.then(run, run);
    this.turns = result.catch(() => undefined);
    return result;
  }

  private async start(p: ChatStartParams): Promise<StepResult> {
    const { text, cards } = this.checkStart(p);
    if (!this.opts.model) throw new ChatError('chat.unavailable');
    if (chatSecretShaped(text)) throw new ChatError('chat.secret_rejected');
    const s = this.session(p.profileId);
    s.turn = null;
    let user: RedactedText;
    let frameLine: string;
    let boardLines: string;
    let memory: string;
    try {
      memory = this.memoryLines(s);
      const said = chatInput(text);
      this.register(s.red, said);
      user = s.red.apply(said, { frame: 'none' }).redacted;
      frameLine = `${this.frameLine(s, cards)}${this.vatLine(s, user)}`;
      if (s.ackReply) frameLine = `${frameLine}\n${ACK_REPLY_HINT}`;
      s.ackReply = false;
      boardLines = this.boardLines(s, p.board, cards);
      if (p.board?.inbox && p.board.inbox !== 'empty') s.refs.add(p.board.inbox.ref);
    } catch {
      throw new ChatError('chat.unavailable');
    }
    s.turn = { user, message: this.compose(s, user, frameLine, boardLines, memory), frameRefs: new Set(cards.map((c) => c.ref)), replay: [], pending: null, done: new Map(), made: [], cards: new Map(), cardResults: new Map(), ledgerAsked: s.ledgerAsked, memory, payroll: p.board?.payroll === true, commits: [] };
    s.ledgerAsked = true;
    return this.run(s, () => this.advance(s));
  }

  private async cont(p: Extract<StepParams, { continue: unknown }>['continue']): Promise<StepResult> {
    const s = this.current;
    const t = this.now();
    const turn = s?.turn;
    if (!s || !turn?.pending || t - s.lastAt > CHAT_MAP_IDLE_MS) throw new ChatError('chat.bad_tool_output');
    s.lastAt = t;
    this.maps.get(s.id, s.profileId);
    this.watchIdle();
    return this.run(s, async () => {
      const outputs = p?.outputs;
      if (!validOutputs(outputs)) throw new ChatError('chat.bad_tool_output');
      const waiting = turn.pending!.filter((c) => !c.answer && !c.dupOf);
      const given = new Map(outputs.map((o) => [o.callId, o]));
      if (given.size !== outputs.length || given.size !== waiting.length || waiting.some((c) => !given.has(c.callId))) throw new ChatError('chat.bad_tool_output');
      for (const c of waiting) {
        const { output: o, card } = given.get(c.callId)!;
        if (o.ref !== null && o.ref[0] !== REF_KIND[c.tool]) throw new ChatError('chat.bad_tool_output');
        c.answer = o;
        if (!o.ref) continue;
        if (o.status === 'discarded') turn.cardResults.delete(o.ref);
        if (o.status === 'card_shown' || o.status === 'card_updated') {
          const prev = turn.cardResults.get(o.ref);
          const changes = [...new Set([...(prev?.card?.changes ?? []), ...(card?.changes ?? [])])];
          turn.cardResults.set(o.ref, { shown: o.status === 'card_shown' || !!prev?.shown, cert: c.tool === 'cert_draft', card: card && { ...card, changes } });
        }
      }
      for (const c of turn.pending!) if (c.dupOf) c.answer = given.get(c.dupOf)!.output;
      const round = turn.pending!.map((c) => ({ o: c.answer!, args: c.args }));
      this.answer(s, turn);
      const closed = this.closeOnRemarks(round) ?? (this.opts.closeOnCards ? this.closeOnCards(s, turn, round) : null);
      return closed ? this.finish(s, closed) : this.advance(s);
    });
  }

  private async run(s: Session, f: () => Promise<StepResult>): Promise<StepResult> {
    try {
      return await f();
    } catch (e) {
      const code = e instanceof ChatError ? e.code : 'chat.unavailable';
      if (s.turn && !UNRECORDED_CODES.includes(code)) this.record(s, { user: s.turn.user, agent: null });
      s.turn = null;
      throw e instanceof ChatError ? e : new ChatError('chat.unavailable');
    }
  }

  private async advance(s: Session): Promise<StepResult> {
    const model = this.opts.model!;
    const turn = s.turn!;
    let renewed = false;
    for (;;) {
      let r: RespondResult;
      try {
        r = await model.respond({
          toolset: CHAT_AGENT.id,
          messages: [{ role: 'user', content: [{ type: 'input_text', text: turn.message }] }],
          replay: [...turn.replay],
          runToken: await s.scope.runToken(),
          chatSessionId: s.id as RespondRequest['chatSessionId'],
        });
      } catch (e) {
        s.scope.drop();
        throw new ChatError(thrownErrorOf(e));
      }
      if (r.status === 'refusal') return this.finish(s, { kind: 'cannot', text: CHAT_AGENT_CANNOT_TEXT.other, show: [], ask: null, filtered: 'refusal' });
      if (r.status !== 'completed') {
        if (r.reason === SCOPE_SPENT && !turn.replay.length && !renewed) {
          renewed = true;
          s.scope.renew();
          continue;
        }
        const code = errorOf(r.reason);
        if (code === 'chat.unavailable') s.scope.drop();
        throw new ChatError(code);
      }
      turn.replay.push(...r.replay);
      if (!r.toolCalls.length) return this.finish(s, this.checkReply(s, turn, r.output));
      const tc = r.toolCalls.map((c) => ({ ...c, arguments: braceTokens(c.arguments) }));
      const said = tc.find((c) => c.name === 'reply');
      if (said) {
        const a = said.arguments as Record<string, unknown>;
        const checked = this.checkReply(s, turn, { kind: a.kind, text: a.text, show: [], ask: a.kind === 'ask' ? (a.ask ?? null) : null, reason: a.kind === 'cannot' ? (a.reason ?? null) : null });
        if (checked.filtered !== 'unchecked' || turn.rechecked) return this.finish(s, checked);
        turn.rechecked = true;
        turn.replay.push({ kind: 'function_call_output', callId: said.callId, output: s.red.apply(JSON.stringify({ ref: null, status: 'not_looked_up', fields: null, needs: null } satisfies ToolOutput), { frame: 'none' }).redacted });
        continue;
      }
      const turns = replayRounds(turn.replay, (x) => (x.kind !== 'model_output' ? 'output' : (x.item.item as { type?: string }).type === 'reasoning' ? 'reasoning' : 'call'));
      const key = (c: ToolCall) => `${c.name}:${JSON.stringify(c.arguments)}`;
      const repeat = tc.find((c) => turn.done.has(key(c)));
      if (repeat) return this.finish(s, this.settle(s, turn, turn.done.get(key(repeat))!, false));
      if (turns >= CHAT_AGENT.maxTurns || turn.replay.length + tc.length > REPLAY_MAX) {
        const last = [...turn.done.values()].at(-1);
        if (last) return this.finish(s, this.settle(s, turn, last, true));
        return this.finish(s, { kind: 'answer', text: CHAT_AGENT_TOO_MANY_TEXT, show: [], ask: null, filtered: 'closed' });
      }
      const parsed = tc.map((c) => ({ c, p: this.parseCall(s, turn, c) }));
      for (const c of turn.commits.splice(0)) c.run();
      const first = new Map<string, { callId: string; p: Extract<DomainCall, { tool: 'invoice_draft' }> }>();
      const dupOf = new Map<string, string>();
      const certs = new Map<string, string>();
      for (const { c, p } of parsed) {
        if ('status' in p || p.tool !== 'cert_draft') continue;
        const code = certDocOf(p.doc)?.code;
        const same = code && certs.get(`${code}|${p.purpose ?? ''}`);
        if (same) dupOf.set(c.callId, same);
        else if (code) certs.set(`${code}|${p.purpose ?? ''}`, c.callId);
      }
      for (const { c, p } of parsed) {
        if ('status' in p || p.tool !== 'invoice_draft') continue;
        const f = first.get(cardKey(p));
        if (!f) {
          first.set(cardKey(p), { callId: c.callId, p });
          continue;
        }
        f.p.vat = p.vat ?? f.p.vat;
        f.p.item = p.item ?? f.p.item;
        if (p.date) f.p.date = p.date;
        dupOf.set(c.callId, f.callId);
      }
      const lone = parsed.length === 1 ? parsed[0]!.p : null;
      if (lone && !('status' in lone) && lone.tool === 'invoice_draft' && !lone.quantity && !lone.unitPrice && !turn.cards.size && saidCount(turn.user) === 1 && ITEM_COUNTED.test(turn.user))
        return this.finish(s, { kind: 'ask', text: CHAT_AGENT_ASK_TEXT.amount, show: [], ask: 'amount', filtered: 'closed' });
      turn.pending = parsed.map(({ c, p }) => ({ callId: c.callId, tool: c.name as ChatAgentToolName, key: key(c), call: 'status' in p ? null : p, args: c.arguments as Record<string, unknown>, answer: 'status' in p ? p : null, ...(dupOf.has(c.callId) ? { dupOf: dupOf.get(c.callId)! } : {}) }));
      const calls = parsed.flatMap(({ c, p }) => ('status' in p || dupOf.has(c.callId) ? [] : [{ callId: c.callId, ...p }]));
      const many = saidCount(turn.user);
      const only = first.size === 1 ? [...first.values()][0]! : null;
      const one = only && !only.p.quantity && !turn.cards.size && many > 1 && many <= MANY_MAX ? only : null;
      const src = one && turn.pending.find((c) => c.callId === one.callId)!;
      for (let i = 2; one && src && i <= many; i++) {
        const callId = `${one.callId}#${i}`;
        turn.pending.push({ callId, tool: 'invoice_draft', key: `${src.key}#${i}`, call: one.p, args: src.args, answer: null, extra: true });
        calls.push({ callId, ...one.p });
      }
      if (calls.length) return { kind: 'tools', calls };
      const unresolved = turn.pending.every((c) => c.answer?.status === 'unknown_counterparty');
      if (unresolved && turn.choices) return this.finish(s, { kind: 'ask', text: turn.choices.text, show: [], ask: 'counterparty', filtered: 'closed' });
      const badBizNo = turn.pending.every((c) => c.answer?.status === 'unknown_counterparty') && typedBadBizNo(s, turn);
      this.answer(s, turn);
      if (badBizNo) return this.finish(s, { kind: 'ask', text: CHAT_AGENT_BAD_BIZNO_TEXT, show: [], ask: 'counterparty', filtered: 'closed' });
    }
  }

  private settle(s: Session, turn: Turn, last: ToolOutput, limit: boolean): AgentReply {
    const askOf = (o: ToolOutput): { ask: AgentAsk; text: string } | null => {
      const refused = REFUSAL_ASK[o.status];
      if (refused) return refused;
      const ask = o.status === 'needs_input' && o.needs?.length ? o.needs[0]! : o.status === 'unknown_counterparty' ? 'counterparty' : o.status === 'no_such_draft' ? 'which_card' : null;
      return ask && { ask, text: CHAT_AGENT_ASK_TEXT[ask] };
    };
    const outs = [...turn.done.values()];
    const carded = outs.some((o) => o.status === 'card_shown' || o.status === 'card_updated' || o.status === 'discarded' || o.status === 'amend_card_shown');
    const asked = askOf(last) ?? (carded ? null : (outs.map(askOf).find((x) => x) ?? null));
    const show = [...new Set(turn.made)].slice(-AGENT_SHOW_MAX);
    if (asked) return { kind: 'ask', text: asked.text, show, ask: asked.ask, filtered: 'repeat' };
    if (!limit && outs.some((o) => o.status === 'card_shown')) return { kind: 'did', text: [...turn.cardResults.values()].every((r) => r.cert) ? CHAT_AGENT_CERT_TEXT : CHAT_AGENT_DONE_TEXT.card_shown!, show, ask: null, filtered: 'repeat' };
    if (!limit && outs.some((o) => o.status === 'amend_card_shown')) return { kind: 'did', text: CHAT_AGENT_DONE_TEXT.amend_card_shown!, show, ask: null, filtered: 'repeat' };
    if (!limit && (last.status === 'ok' || last.status === 'partial') && last.ref && s.cashRefs.has(last.ref) && show.includes(last.ref))
      return { kind: 'answer', text: CHAT_AGENT_CASH_TEXT(last.ref, last.status === 'partial'), show, ask: null, filtered: 'repeat' };
    if (!limit && last.ref && s.vatRefs.has(last.ref) && show.includes(last.ref) && last.status !== 'not_received')
      return { kind: 'answer', text: CHAT_AGENT_VAT_TEXT(last.ref, last.status), show, ask: null, filtered: 'repeat' };
    if (!limit && (last.status === 'ok' || last.status === 'partial') && last.ref && s.bookRefs.has(last.ref) && show.includes(last.ref) && !/승인\s*번호/.test(turn.user) && !OLDEST_ASK.test(turn.user))
      return { kind: 'answer', text: CHAT_AGENT_BOOK_TEXT(last.ref, last.status === 'partial'), show, ask: null, filtered: 'repeat' };
    if (!limit && last.status === 'ok' && last.ref?.startsWith('r') && show.includes(last.ref))
      return { kind: 'answer', text: /승인\s*번호/.test(turn.user) ? CHAT_AGENT_APPROVAL_TEXT(last.ref) : OLDEST_ASK.test(turn.user) ? CHAT_AGENT_OLDEST_TEXT(last.ref) : CHAT_AGENT_LOOKUP_TEXT(last.ref), show, ask: null, filtered: 'repeat' };
    if (show.length) return { kind: 'did', text: (limit ? null : CHAT_AGENT_DONE_TEXT[last.status]) ?? CHAT_AGENT_NUMBER_TEXT, show, ask: null, filtered: 'repeat' };
    if (!limit && last.status === 'not_set_up') return { kind: 'answer', text: CHAT_AGENT_DONE_TEXT.not_set_up!, show, ask: null, filtered: 'repeat' };
    if (!limit && last.status === 'empty') return { kind: 'answer', text: CHAT_AGENT_DONE_TEXT.empty!, show, ask: null, filtered: 'repeat' };
    if (!limit && LOCAL_DONE.has(last.status)) return { kind: 'did', text: CHAT_AGENT_DONE_TEXT[last.status]!, show, ask: null, filtered: 'repeat' };
    return { kind: 'answer', text: CHAT_AGENT_TOO_MANY_TEXT, show, ask: null, filtered: 'closed' };
  }

  private closeOnRemarks(round: Array<{ o: ToolOutput }>): AgentReply | null {
    if (!round.length || !round.every((r) => REMARK_TEXT[r.o.status])) return null;
    const last = round.at(-1)!.o;
    return { kind: 'did', text: REMARK_TEXT[last.status]!(last.ref), show: [], ask: null, filtered: 'closed' };
  }

  private closeOnCards(s: Session, turn: Turn, round: Array<{ o: ToolOutput; args: Record<string, unknown> }>): AgentReply | null {
    if (round.length && round.every((r) => r.o.status === 'opened')) {
      const say = round.map((r) => r.args.say).find((x): x is string => typeof x === 'string' && x.trim().length > 0);
      return this.checkReply(s, turn, { kind: 'did', text: say ?? CHAT_AGENT_DONE_TEXT.opened!, show: [], ask: null }, true);
    }
    if (!round.length || !round.every((r) => CARD_CLOSE.has(r.o.status))) return null;
    const show = [...new Set(turn.made)].filter((r) => r.startsWith('d')).slice(-AGENT_SHOW_MAX);
    const refused = round.map((r) => REFUSAL_ASK[r.o.status]).find((x) => x);
    if (refused) return { kind: 'ask', text: refused.text, show, ask: refused.ask, filtered: 'closed' };
    const ask = round.flatMap((r) => (r.o.status === 'needs_input' ? (r.o.needs ?? []) : []))[0] ?? null;
    if (ask) return { kind: 'ask', text: CHAT_AGENT_ASK_TEXT[ask], show, ask, filtered: 'closed' };
    if (round.some((r) => r.o.status === 'needs_input')) return null;
    const results = [...turn.cardResults.values()];
    const cards = results.filter((r) => !r.cert);
    const certsMade = results.some((r) => r.cert && r.shown);
    const today = kstDate(this.now());
    const saidAmounts = turn.user.match(/\[AMT_\d+\]/g) ?? [];
    const money = (value: number) =>
      saidAmounts.find((token) => parseKrw(s.red.map.valueOf(token) ?? '') === value) ?? s.red.map.token('AMT', won(value));
    const amountOf = (card: DraftResultCard) =>
      card.unitPrice !== null && card.quantity !== null ? `단가 ${money(card.unitPrice)} × ${card.quantity}` : money(card.amount);
    const vatWord = (vat: Vat) => vat === 'included' ? '부가세 포함' : '부가세 별도';
    const shown = cards.filter((r) => r.shown).map((r) => r.card);
    const edited = cards.filter((r) => !r.shown).map((r) => r.card);
    const guessedVat = shown.every((card) => card?.vatGuessed && card.vat === 'separate');
    const canPrepare = cards.every(({ card }) => card?.canPrepare);
    const note = guessedVat ? ' 부가세는 별도로 잡았어요. 포함이면 알려 주세요.' : canPrepare ? ' 다 되면 [승인]만 눌러 주세요.' : '';
    const book = new CounterpartyRepo(this.db);
    const whats = shown.length <= 2 ? shown.map((card) => {
      if (!card) return null;
      const cp = book.get(card.counterpartyId);
      const name = cp && s.red.map.token('NAME', cp.name);
      if (cp && name && !s.red.map.recordOf(name)) s.red.map.bindRecord(name, `cp:${cp.id}`);
      return [
        name,
        `${amountOf(card)}${guessedVat ? '' : `(${vatWord(card.vat)})`}`,
        card.writeDate !== today && `${dateWords(card.writeDate, today)}자`,
      ].filter(Boolean).join(' ');
    }) : [];
    const made = !shown.length ? null
      : whats.length && whats.every(Boolean)
        ? `네, ${whats.join(', ')} 세금계산서${shown.length > 1 ? ' 차례로' : ''} 준비할게요.${note}`
        : `네, 세금계산서 ${shown.length}장 차례로 준비할게요.${note}`;
    const oneOfMany = shown.length === 1 && !edited.length && !shown[0]?.quantity && saidCount(turn.user) > 1 ? ' 같은 내용은 한 번에 한 장만 준비해요.' : '';
    const card = edited.length === 1 ? edited[0] : undefined;
    const changes = card?.changes ?? [];
    const when = card && changes.includes('writeDate') ? dateWords(card.writeDate, today) : null;
    const item = changes.includes('item');
    const vals = card ? [
      changes.includes('amount') && amountOf(card),
      changes.includes('vat') && vatWord(card.vat),
      when && `작성일 ${when}`,
    ].filter((x): x is string => !!x) : [];
    const fixed = !edited.length ? null
      : !vals.length ? item ? '품목을 바꿨어요.' : CHAT_AGENT_DONE_TEXT.card_updated!
      : vals.length === 1 && when && !item ? `작성일을 ${when}로 고쳤어요.`
      : `${vals.join(', ')}${fixJosa(vals.at(-1)!, '으로')} 고쳤어요.${item ? ' 품목도 바꿨어요.' : ''}`;
    const text =
      round.every((r) => r.o.status === 'discarded') ? CHAT_AGENT_DONE_TEXT.discarded!
      : results.length && round.every(({ o }) => o.status === 'card_shown' || o.status === 'card_updated' || o.status === 'discarded') ? `${[fixed, made, certsMade && CHAT_AGENT_CERT_TEXT].filter((x) => x).join(' ')}${oneOfMany}`
      : (CHAT_AGENT_DONE_TEXT[round.at(-1)!.o.status] ?? CHAT_AGENT_NUMBER_TEXT);
    return { kind: 'did', text, show, ask: null, filtered: 'closed' };
  }

  private answer(s: Session, turn: Turn): void {
    for (const c of turn.pending!) {
      const o = c.answer!;
      if (o.ref) {
        s.refs.add(o.ref);
        if (c.tool === 'cash_flow') s.cashRefs.add(o.ref);
        if ((c.call?.tool === 'sales_summary' || c.call?.tool === 'purchase_summary') && c.call.counterpartyId === null) s.bookRefs.add(o.ref);
        if (c.tool === 'vat_summary') s.vatRefs.add(o.ref);
        turn.made.push(o.ref);
      }
      turn.done.set(c.key, o);
      if (o.status === 'card_shown' && o.ref && c.call?.tool === 'invoice_draft') turn.cards.set(cardKey(c.call), o.ref);
      if (!c.extra) turn.replay.push({ kind: 'function_call_output', callId: c.callId, output: s.red.apply(JSON.stringify(o), { frame: 'none' }).redacted });
    }
    turn.pending = null;
  }

  private parseCall(s: Session, turn: Turn, c: ToolCall): Parsed {
    const a = c.arguments as Record<string, unknown>;
    const recs = ledgerRecords(this.db);
    const cp = (v: unknown): string | null => {
      const p = pickCounterparty(s.red, turn, v, recs);
      if (p && 'choices' in p) turn.choices ??= p;
      return p && 'id' in p ? p.id : null;
    };
    const unknown = (v: unknown): ToolOutput => {
      turn.unknownName ??= typedName(s, turn, v) ?? undefined;
      return engineAnswer('unknown_counterparty');
    };
    const draft = (v: unknown): string | null => (typeof v === 'string' && /^d[1-9]\d{0,5}$/.test(v) && (turn.frameRefs.has(v) || s.refs.has(v)) ? v : null);
    const amount = (v: unknown): DraftAmount => {
      if (v === null) return null;
      const t = String(v).trim();
      const slot = slotPattern.exec(t);
      if (slot) {
        if (!s.refs.has(slot[1]!) || !SLOT_MONEY_PATHS.includes(slot[2]!)) throw new ChatError('chat.bad_response');
        return { slot: t };
      }
      const raw = /^\[AMT_\d+\]$/.test(t) && turn.message.includes(t) ? s.red.map.valueOf(t) : undefined;
      if (raw === undefined) throw new ChatError('chat.bad_response');
      const n = parseKrw(raw);
      return n === null ? null : { value: n };
    };
    const item = (v: unknown): string | null => {
      if (v === null) return null;
      const t = String(v);
      if ([...t.matchAll(TOKEN_RE)].some(([tok]) => !turn.message.includes(tok))) throw new ChatError('chat.bad_response');
      const r = detokenize(t, s.red.map);
      if (!r.ok) throw new ChatError('chat.bad_response');
      return String(r.value).trim() || null;
    };
    const itemAsk = (ref: string | null): ToolOutput => ({ ref, status: 'needs_input', fields: null, needs: ['item'] });
    const badItem = (v: unknown): boolean => v !== null && v !== undefined && contactShaped(item(v) ?? '');
    const saidAmount = (): number | null => {
      const toks = [...new Set(turn.user.match(/\[AMT_\d+\]/g) ?? [])];
      return toks.length === 1 ? parseKrw(s.red.map.valueOf(toks[0]!) ?? '') : null;
    };
    const vat = (v: unknown): Vat | null => (v === 'separate' || v === 'included' ? v : null);
    const extra = (): DraftExtra => {
      const mo = a.date_month_offset;
      const day = a.date_day;
      const q = a.quantity;
      const qt = q === null || q === undefined ? null : String(q).trim();
      const date = (mo === null || mo === undefined) && (day === null || day === undefined) ? null : { monthOffset: typeof mo === 'number' ? mo : null, day: day === null || day === undefined ? null : String(day).trim() };
      const quantity = qt === null ? null : /^\[AMT_\d+\]$/.test(qt) ? (turn.message.includes(qt) ? (s.red.map.valueOf(qt) ?? null) : null) : qt;
      const unitPrice = a.unit_price === undefined || a.unit_price === null ? null : amount(a.unit_price);
      return { ...(date ? { date } : {}), ...(quantity !== null ? { quantity } : {}), ...(unitPrice ? { unitPrice } : {}) };
    };
    const summary = <T extends 'sales_summary' | 'purchase_summary'>(tool: T): Extract<DomainCall, { tool: T }> | ToolOutput => {
      if (!(SUMMARY_PERIODS as readonly unknown[]).includes(a.period)) throw new ChatError('chat.bad_response');
      const id = a.counterparty === null ? null : cp(a.counterparty);
      if (a.counterparty !== null && !id) return unknown(a.counterparty);
      return { tool, monthOffset: Number(a.month_offset), period: a.period as SummaryPeriod, counterpartyId: id, compareTo: id ? null : saidAmount() } as Extract<DomainCall, { tool: T }>;
    };
    const tool = c.name as ChatAgentToolName;
    const parse: { [K in ChatAgentToolName]: () => Extract<DomainCall, { tool: K }> | ToolOutput } = {
      sales_summary: () => summary('sales_summary'),
      purchase_summary: () => summary('purchase_summary'),
      official_contact: () => {
        if (!(OFFICIAL_ORGS as readonly unknown[]).includes(a.org)) throw new ChatError('chat.bad_response');
        return { tool: 'official_contact', org: a.org as OfficialOrg };
      },
      invoice_history: () => {
        const id = a.counterparty === null ? null : cp(a.counterparty);
        return a.counterparty !== null && !id ? unknown(a.counterparty) : { tool: 'invoice_history', counterpartyId: id };
      },
      receivables: () => {
        const id = a.counterparty === null ? null : cp(a.counterparty);
        return a.counterparty !== null && !id ? unknown(a.counterparty) : { tool: 'receivables', counterpartyId: id };
      },
      payables: () => {
        const id = a.counterparty === null ? null : cp(a.counterparty);
        return a.counterparty !== null && !id ? unknown(a.counterparty) : { tool: 'payables', counterpartyId: id };
      },
      cash_flow: () => ({ tool: 'cash_flow', monthOffset: Number(a.month_offset) }),
      vat_summary: () => ({ tool: 'vat_summary' }),
      invoice_draft: () => {
        const id = cp(a.counterparty);
        if (id && badItem(a.item)) return itemAsk(null);
        return id ? { tool: 'invoice_draft', counterpartyId: id, amount: amount(a.amount), vat: vat(a.vat), item: item(a.item), ...extra() } : unknown(a.counterparty);
      },
      draft_edit: () => {
        const d = draft(a.draft);
        if (d && badItem(a.item)) return itemAsk(d);
        return d ? { tool: 'draft_edit', draft: d, amount: amount(a.amount), vat: vat(a.vat), item: item(a.item), ...extra() } : engineAnswer('no_such_draft');
      },
      draft_discard: () => {
        const d = draft(a.draft);
        return d ? { tool: 'draft_discard', draft: d } : engineAnswer('no_such_draft');
      },
      invoice_amend: () => {
        const ref = a.invoice === null || a.invoice === undefined ? null : String(a.invoice).trim();
        if (ref !== null && !/^r[1-9]\d{0,5}$/.test(ref)) throw new ChatError('chat.bad_response');
        const id = a.counterparty === null || a.counterparty === undefined ? null : cp(a.counterparty);
        if (a.counterparty !== null && a.counterparty !== undefined && !id) return unknown(a.counterparty);
        if (badItem(a.item)) return itemAsk(null);
        const ex = extra();
        return { tool: 'invoice_amend', invoice: ref && s.refs.has(ref) ? ref : null, counterpartyId: id, amount: amount(a.amount ?? null), vat: vat(a.vat), item: item(a.item ?? null), date: ex.date ?? null };
      },
      open_screen: () => {
        if (!(OPEN_SCREENS as readonly unknown[]).includes(a.screen)) throw new ChatError('chat.bad_response');
        return { tool: 'open_screen', screen: a.screen as OpenScreen };
      },
      cert_draft: () => {
        const doc = typeof a.doc === 'string' ? a.doc.trim().slice(0, 80) : '';
        if (!doc) throw new ChatError('chat.bad_response');
        return { tool: 'cert_draft', doc, purpose: typeof a.purpose === 'string' && a.purpose.trim() ? a.purpose.trim().slice(0, 80) : null };
      },
      counterparty_remarks: () => {
        const id = a.counterparty === null || a.counterparty === undefined ? null : cp(a.counterparty);
        return a.counterparty !== null && a.counterparty !== undefined && !id ? unknown(a.counterparty) : { tool: 'counterparty_remarks', counterpartyId: id };
      },
      counterparty_remark_set: () => {
        if (!(REMARK_SCOPES as readonly unknown[]).includes(a.scope) || !Array.isArray(a.counterparties)) throw new ChatError('chat.bad_response');
        const scope = a.scope as RemarkScope;
        const named = scope === 'listed' ? a.counterparties : [];
        const ids = named.map(cp);
        const missing = named.find((_, i) => !ids[i]);
        if (missing !== undefined) return unknown(missing);
        if (scope === 'listed' && !ids.length) return engineAnswer('unknown_counterparty');
        const remark = a.remark ?? null;
        if (remark !== null && ![...s.transcript.map((t) => t.user), turn.user].some((u) => bare(u).includes(bare(String(remark))))) throw new ChatError('chat.bad_response');
        return { tool: 'counterparty_remark_set', scope, counterpartyIds: [...new Set(ids as string[])], remark: item(remark) };
      },
      deadlines: () => {
        const kind = this.bizKind();
        if (kind === null || kind === 'other') return engineAnswer('biz_unknown');
        const today = kstDate(this.now());
        return { ...engineAnswer('ok'), deadlines: taxDeadlines(today, kind, turn.payroll).map((d) => deadlineText(d, today)) };
      },
      documents: () => {
        const doc = typeof a.doc === 'string' ? a.doc.trim().slice(0, 80) : '';
        return { tool: 'documents', doc: doc || null };
      },
      bundle_make: () => ({ tool: 'bundle_make', monthOffset: Number(a.month_offset) }),
      setting_set: () => {
        if (!(SETTING_KEYS as readonly unknown[]).includes(a.setting) || !(SETTING_VALUES as readonly unknown[]).includes(a.value)) throw new ChatError('chat.bad_response');
        if ((a.setting === 'vat_default') !== (a.value === 'separate' || a.value === 'included')) throw new ChatError('chat.bad_response');
        return { tool: 'setting_set', setting: a.setting as SettingKey, value: a.value as SettingValue };
      },
      expected_date_set: () => {
        const id = cp(a.counterparty);
        if (!id) return unknown(a.counterparty);
        const date = aheadDate(kstDate(this.now()), a.date_month_offset, a.date_day);
        return date === null || date === 'bad' ? engineAnswer('bad_date') : { tool: 'expected_date_set', counterpartyId: id, date };
      },
      memory_write: () => {
        if (!(MEMORY_LAYERS as readonly unknown[]).includes(a.layer) || typeof a.text !== 'string' || !a.text.trim()) throw new ChatError('chat.bad_response');
        const layer = a.layer as MemoryLayer;
        const text = a.text.trim();
        if (memorySecret(text)) return engineAnswer('memory_secret');
        const said = [...s.transcript.map((t) => t.user), turn.user, turn.memory].join('\n');
        if (slotAnywhere().test(text) || [...text.matchAll(TOKEN_RE)].some(([tok]) => !said.includes(tok))) return engineAnswer('memory_not_said');
        const raw = detokenize(text, s.red.map);
        if (!raw.ok) return engineAnswer('memory_not_said');
        const body = String(raw.value).trim();
        if (memorySecret(body)) return engineAnswer('memory_secret');
        if ([...body].length > AGENT_MEMORY_BODY_MAX) return engineAnswer('memory_too_long');
        const due = layer === 'situation' ? aheadDate(kstDate(this.now()), a.due_month_offset, a.due_day) : null;
        if (due === 'bad') return engineAnswer('bad_date');
        const notes = new AgentMemoryRepo(this.db);
        const id = a.replaces === null || a.replaces === undefined ? null : noteId(a.replaces);
        if (a.replaces !== null && a.replaces !== undefined && (id === null || !notes.get(id))) return engineAnswer('no_such_note');
        if (id === null && notes.count() + turn.commits.filter((c) => c.fresh).length >= AGENT_MEMORY_MAX) return engineAnswer('memory_full');
        turn.commits.push({ fresh: id === null, run: () => void notes.write({ id, layer, body, due, at: this.now() }) });
        return engineAnswer('memory_saved');
      },
      memory_forget: () => {
        if (typeof a.note !== 'string') throw new ChatError('chat.bad_response');
        const notes = new AgentMemoryRepo(this.db);
        if (a.note.trim() === 'all') {
          if (!s.askedFree) return engineAnswer('memory_confirm');
          turn.commits.push({ fresh: false, run: () => void notes.forgetAll() });
          return engineAnswer('memory_forgotten');
        }
        const id = noteId(a.note);
        if (id === null || !notes.get(id)) return engineAnswer('no_such_note');
        turn.commits.push({ fresh: false, run: () => void notes.forget(id) });
        return engineAnswer('memory_forgotten');
      },
      reply: () => {
        throw new ChatError('chat.bad_response');
      },
    };
    if (!Object.hasOwn(parse, tool)) throw new ChatError('chat.bad_response');
    const p = parse[tool]();
    const same = !('status' in p) && p.tool === 'invoice_draft' ? turn.cards.get(cardKey(p)) : undefined;
    if (same && !('status' in p) && p.tool === 'invoice_draft') {
      return { tool: 'draft_edit', draft: same, amount: p.amount, vat: p.vat, item: p.item, ...(p.date ? { date: p.date } : {}), ...(p.quantity ? { quantity: p.quantity } : {}), ...(p.unitPrice ? { unitPrice: p.unitPrice } : {}) };
    }
    return p;
  }

  private checkReply(s: Session, turn: Turn, out: unknown, screen = false): AgentReply {
    try {
      return checkAgentReply<AgentReplyKind, AgentAsk>(out, {
        kinds: KINDS,
        asks: ASKS,
        hasToken: (tok) => s.red.map.has(tok),
        sawToken: (tok) => turn.message.includes(tok),
        hasRef: (ref) => s.refs.has(ref),
        canShow: (ref) => s.refs.has(ref) || turn.frameRefs.has(ref),
        fallbackText: CHAT_AGENT_FALLBACK_TEXT,
        numberText: CHAT_AGENT_NUMBER_TEXT,
        blockedText: screen ? CHAT_AGENT_DONE_TEXT.opened! : CHAT_AGENT_BLOCKED_TEXT,
        screen,
        ledger: turn.done.size > 0 || turn.frameRefs.size > 0 || s.refs.size > 0,
        ledgerAsked: turn.ledgerAsked,
        uncheckedText: CHAT_AGENT_UNCHECKED_TEXT,
        cannotText: CHAT_AGENT_CANNOT_TEXT,
        userText: turn.user,
        askText: (a) => CHAT_AGENT_ASK_TEXT[a],
        badSlot: (k, a, refs) => {
          const shown = refs.length ? refs : [...new Set(turn.made)].slice(-AGENT_SHOW_MAX);
          const outs = [...turn.done.values()];
          const carded = outs.some((o) => o.status === 'card_shown');
          if (a && !(a === 'vat' && carded)) return { kind: k, text: CHAT_AGENT_ASK_TEXT[a], show: shown, ask: a, filtered: 'slot' };
          const done = outs.length ? CHAT_AGENT_DONE_TEXT[outs.at(-1)!.status] : undefined;
          return { kind: k, text: done ?? (shown.length ? CHAT_AGENT_NUMBER_TEXT : CHAT_AGENT_FALLBACK_TEXT), show: shown, ask: null, filtered: 'slot' };
        },
      });
    } catch (e) {
      if (e instanceof ReplyShapeError) throw new ChatError('chat.bad_response');
      throw e;
    }
  }

  private finish(s: Session, said: AgentReply): StepResult {
    const r = withLocalChanges(s.turn!, said);
    const unknownName = r.filtered && r.filtered !== 'slot' ? null : (s.turn!.unknownName ?? null);
    const choices = r.ask === 'counterparty' ? s.turn!.choices?.choices : undefined;
    const book = new CounterpartyRepo(this.db);
    const note = choices ? choicesNote(s.red, choices.flatMap((id) => book.get(id) ?? [])) : '';
    this.record(s, { user: s.turn!.user, agent: { text: r.text + note, show: r.show } });
    s.asked = r.ask ?? null;
    s.askedFree = r.kind === 'ask' && r.ask === null;
    s.turn = null;
    return { kind: 'reply', reply: { ...r, values: r.filtered && r.filtered !== 'closed' ? {} : this.values(s, r.text), unknownName, ...(choices ? { choices } : {}) } };
  }

  private values(s: Session, text: string): Record<string, string> {
    const cps = new CounterpartyRepo(this.db);
    const out: Record<string, string> = {};
    for (const [tok] of text.matchAll(TOKEN_RE)) {
      const rec = s.red.map.recordOf(tok);
      const name = tok.startsWith('[NAME_') && rec?.startsWith('cp:') ? cps.get(rec.slice(3))?.name : undefined;
      out[tok] = name ?? s.red.map.valueOf(tok)!;
    }
    return out;
  }

  private record(s: Session, r: AgentTurnRecord): void {
    s.transcript.push(r);
    if (s.transcript.length > CHAT_AGENT_TRANSCRIPT_TURNS) s.transcript.splice(0, s.transcript.length - CHAT_AGENT_TRANSCRIPT_TURNS);
  }

  private memoryLines(s: Session): string {
    const today = kstDate(this.now());
    const repo = new AgentMemoryRepo(this.db);
    repo.sweep(today, this.now());
    const notes = repo.list();
    if (!notes.length) return '';
    const line = (n: AgentMemoryNote) => `m${n.id} ${n.layer === 'preference' ? '선호' : '상황'}: ${n.body}${n.due ? ` (${koDate(n.due, today)}까지)` : ''}`;
    for (const n of notes) this.register(s.red, n.body);
    return s.red.apply(notes.map(line).join('\n'), { frame: 'none' }).redacted;
  }

  private compose(s: Session, user: RedactedText, frameLine: string, boardLines: string, memory: string): RedactedText {
    const line = (r: AgentTurnRecord) => `사용자: ${r.user}\n앱: ${r.agent ? `${r.agent.text}${r.agent.show.length ? ` (보임: ${r.agent.show.join(', ')})` : ''}` : '(답 없음)'}`;
    const book = new CounterpartyRepo(this.db);
    const recs = ledgerRecords(this.db);
    const listed = (text: string) => [...new Set(text.match(/\[NAME_\d+\]/g) ?? [])].filter((tok) => {
      const rec = s.red.map.recordOf(tok);
      return rec?.startsWith('cp:') ? book.get(rec.slice(3)) !== null : counterpartiesNamed(s.red.map.valueOf(tok)!, recs).length > 0;
    });
    for (let from = 0; from <= s.transcript.length; from++) {
      const past = s.transcript.slice(from);
      const text = (bookLine: string) => `${memory ? `[기억]\n${memory}\n` : ''}${past.length ? `[앞 대화]\n${past.map(line).join('\n')}\n` : ''}[상황]\n${boardLines}\n[지금]\n${frameLine}${bookLine}\n사용자: ${user}`;
      let out: RedactedText;
      try {
        out = s.red.apply(text(''), { frame: 'none' }).redacted;
        const names = listed(out);
        if (names.length) out = s.red.apply(text(`\n거래처 목록에 있음: ${names.join(', ')}`), { frame: 'none' }).redacted;
      } catch {
        throw new ChatError('chat.unavailable');
      }
      if (Buffer.byteLength(out, 'utf8') <= CHAT_AGENT_INPUT_MAX_BYTES) return out;
    }
    throw new ChatError('chat.input_too_large');
  }

  private session(profileId: string): Session {
    const t = this.now();
    let s = this.current;
    if (s && (s.profileId !== profileId || t - s.lastAt > CHAT_MAP_IDLE_MS)) {
      this.maps.end(s.id);
      s = null;
    }
    if (!s) {
      const id = `chat_${randomUUID()}`;
      s = { id, profileId, red: this.maps.get(id, profileId), transcript: [], refs: new Set(), cashRefs: new Set(), bookRefs: new Set(), vatRefs: new Set(), scope: new ChatScope((scopeId) => this.opts.model!.runToken(scopeId)), lastAt: t, turn: null, asked: null, ackReply: false, ledgerAsked: true, askedFree: false };
      this.current = s;
    }
    s.lastAt = t;
    this.maps.get(s.id, profileId);
    this.watchIdle();
    return s;
  }

  private register(red: Redactor, text: string): void {
    registerLedgerRecords(red, this.db, text);
  }
}

/** 엔진 기본 경로(게이트웨이)로 ChatAgentModel을 만든다. Egress에 게이트웨이 설정이 없으면 null(chat.step은 chat.unavailable). */
export function gatewayChatAgentModel(egress: Egress): ChatAgentModel | null {
  if (!egress.gatewayGuard) return null;
  const responder = new OpenAIResponsesAdapter({ transport: 'gateway', egress });
  const judge = chatRouteJudge(egress);
  return {
    respond: (req) => responder.respond(CHAT_AGENT, req),
    runToken: (chatSessionId) => gatewayRunToken(egress, { chatSessionId }),
    usage: async () => {
      const r = (await egress.toGateway({ surface: 'usage', body: {} })) as { percent?: unknown; resetAt?: unknown } | null;
      return r && typeof r.percent === 'number' && typeof r.resetAt === 'number' ? { percent: Math.min(100, Math.max(0, Math.floor(r.percent))), resetAt: r.resetAt } : null;
    },
    ...(judge ? { route: judge } : {}),
  };
}

/**
 * 판정 포트(ADR-057): jev + chat_route_v1을 게이트웨이 /v1/decide로 부른다. 결과 매핑(outcome)은 쓰지 않고 질문별 답만 쓴다
 * (받는 방식은 @sax/chat-core routeAck가 정한다: PC와 폰이 같은 함수). 인젝션 사전 필터에 걸리면 null(반응하지 않는다).
 */
export function chatRouteJudge(egress: Egress, opts: { catalog?: BundleCatalog } = {}): ChatAgentModel['route'] | null {
  if (!egress.gatewayGuard) return null;
  const catalog = opts.catalog ?? BundleCatalog.load();
  if (!catalog.get(CHAT_ROUTE_BUNDLE.id)) return null;
  const layer = new DefaultModelLayer({ catalog, profiles: ThresholdProfiles.load(), decider: new GatewayDecideAdapter({ egress, model: L1_MODEL }) });
  const judge = new Judge(layer, new Set());
  return async (input, token) => {
    const r = await judge.decide(CHAT_ROUTE_BUNDLE.id, { kind: 'intent', text: '' }, input, token);
    if (r.injectionHit || r.l0Only) return null;
    if (r.outcome === 'unknown' && r.reason && !['mapping_unknown', 'core_refusal'].includes(r.reason)) throw new Error(r.reason);
    const out: Record<string, RouteAnswer> = {};
    for (const [k, a] of Object.entries(r.raw)) {
      if (a.type === 'choice') out[k] = { type: 'choice', value: a.value, confidence: a.confidence };
      else if (a.type === 'predicate') out[k] = { type: 'predicate', probability: a.probability };
    }
    return out;
  };
}
