import { randomUUID } from 'node:crypto';
import ajv2020 from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';
import { AgentMemoryRepo, CounterpartyRepo, ProfileRepo, bizNoKind, isValidBizNo, noTaxInvoice, wroteSaleInvoice, type AgentMemoryNote, type Db, type TaxKind } from '@sax/db';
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
import { CHAT_AGENT_ASK_TEXT, nameKey, type ChatRecord, ordersAnotherAmongAsks, saysSameMoney, namedOrder, takesBack, vatTold, asksTwice, ordersOwn, asksNew, ordersFresh, wantedAmounts, fieldToAsk, fixesCard, saidEditDay, tokenCounterparties, excludedRightAfter, wantsAnother, type AskedNew, type CounterpartyAsk, leftOverText, namesCard, newInvoiceAsked, saysOtherCard, PHONE_AMEND_TEXT, PHONE_NUMBER_TEXT, BACKGROUND_STOP, BACKGROUND_TEXT, BOARD_DEADLINES, CHAT_CALL_UNTIL_MS, TAB_SITE_LABEL, INBOX_LABEL, type InboxKind, RUN_STATE_TEXT, stuck, type StopWay, CERT_DOCS, certDocByCode, deadlineText, taxDeadlines, validBoard, type BizKind, type ChatBoard, CHAT_SECRET_HELP_TEXT, certDocOf, type CannotReason, fixJosa, kstDate, splitVat, won, AGENT_SHOW_MAX, OPEN_SCREENS, ACK_REPLY_HINT, CHAT_ROUTE_BUNDLE, REACTIONS, REACTION_GTE, CHAT_TEXT_MAX, capStreak, reactedLine, ReplyShapeError, TOOL_NEEDS, bandOf, braceTokens, checkAgentReply, chatInput, contactShaped, OFFICIAL_ORGS, type OfficialOrg, choicesNote, isSoleProprietor, needsPersonalLogin, personalLoginText, counterpartiesNamed, partlyNamed, CP_CHOICES_MAX, counterpartyChoiceText, parseKrw, pickCounterparty, routeAck, saidAgain, saidShowDoc, saidBundle, saidTrend, hearAnswer, saidCounterparties, PICKED, refused, takenAsName, onlySwaps, unreadAmount, ownAmountWord, unsaidAmount, meansPastMoney, pricedGoods, type PricedGoods, saidTotal, amendAmountSaid, amountRole, amountToken, answersChange, asksOrder, fillingOrder, fixesDay, fixesIssued, plainFix, correctsIssued, followsChange, leavesOutAmount, itemWithoutCount, summedItem, isDraftAmount, newInvoiceFor, picksInvoice, onlyAmount, otherCertSaid, vatSaid, newCardVatSaid, rememberedVat, asksForAmount, saidInvoiceDay, saidNew, saysChange, type AmendAmountSaid, type CardAmount, type OpenScreen, REMARK_SCOPES, type RemarkScope, CP_INFO_ABOUT, type CpInfoAbout, SUMMARY_PERIODS, type SummaryPeriod, AGENT_MEMORY_BODY_MAX, AGENT_MEMORY_MAX, MEMORY_LAYERS, type MemoryLayer, SETTING_KEYS, SETTING_VALUES, type SettingKey, type SettingValue, OPEN_SITES, type OpenSite, WEB_BANKS, type WebBank, CARD_KINDS, type CardKind, type CertCode, aheadDate, koDate, dayFromNumber, draftDate, saidOtherDay, saidWriteDate, shortDate, memorySecret, INVOICE_COPIES_MAX, type ProbBand, type ReactionId, type ReplyMode, type RouteAnswer, type ToolNeed, changeAnswer, quantitySaid, saysTotal, saysUnitPrice, parseQuantity, countThenTotal, amendDay, asksFix } from '@sax/chat-core';
import { CHAT_SCOPE_IDLE_MS, ChatTokenMaps, TOKEN_RE, chatDayOf, detokenize, nextChatDayAt, type Redactor } from '@sax/redaction';
import { ChatError, ChatScope, SCOPE_SPENT, chatSecretShaped, errorOf, thrownErrorOf, type ChatErrorCode } from './chat.ts';
import { ledgerRecords, registerLedgerRecords } from './ledger-records.ts';
import type { IssuedParties } from './run-history.ts';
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
export const CHAT_AGENT_NUMBER_TEXT = PHONE_NUMBER_TEXT;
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
  contact: '문자나 전화는 제가 대신 하지 못해요. 거래처 전화번호가 필요하면 물어봐 주세요.',
  other: '그건 제가 할 수 없는 일이에요. 세금계산서, 증명서, 매출과 받을 돈은 도와드릴 수 있어요.',
};
/**
 * 엔진이 직접 되묻는 고정 문장(되묻기 칸별). 모델이 같은 호출을 되풀이하거나 되묻는 문장에 숫자를 섞었을 때 쓴다.
 * 화면은 이 문장 아래 그 칸의 선택지를 붙인다.
 */
export { CHAT_AGENT_ASK_TEXT };
export const CHAT_AGENT_CERT_TEXT = (docs: readonly string[]): string => `네, ${docs.join(', ')} 발급을 준비할게요.`;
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
export const CHAT_AGENT_THIS_MONTH_TEXT = '이번 달에 이미 발급한 곳이에요. 또 발급하려면 금액을 말씀해 주세요.';
const REFUSAL_ASK: Partial<Record<ToolStatus, { ask: AgentAsk; text: string }>> = {
  date_invalid: { ask: 'date', text: CHAT_AGENT_DATE_TEXT.date_invalid },
  date_future: { ask: 'date', text: CHAT_AGENT_DATE_TEXT.date_future },
  date_closed: { ask: 'date', text: CHAT_AGENT_DATE_TEXT.date_closed },
  amount_too_large: { ask: 'amount', text: CHAT_AGENT_AMOUNT_TOO_LARGE_TEXT },
};
/** 카드 차례를 모델 없이 닫을 때의 문장(마지막 결과 status별). 없으면 CHAT_AGENT_NUMBER_TEXT. */
export const CHAT_AGENT_DONE_TEXT: Partial<Record<ToolStatus, string>> = {
  card_shown: '네, 세금계산서 준비할게요.',
  card_updated: '말씀하신 대로 고쳤어요.',
  discarded: '취소했어요. 홈택스에는 아무것도 안 보냈어요.',
  opened: '아래 [이동]을 누르면 그 화면이 열려요.',
  amend_card_shown: PHONE_AMEND_TEXT,
  not_amendable: '이 계산서는 고칠 수 없어요. 이미 취소했거나 승인번호가 없는 건이에요.',
  nothing_left: '이 계산서는 남은 금액이 없어요.',
  amend_not_ready: '수정세금계산서는 이 PC에서 아직 발급할 수 없어요. 앱이 홈택스 작업 정보를 받으면 바로 쓸 수 있어요.',
  gov24_guide: '정부24에서 발급하는 서류라 안내를 띄웠어요.',
  bank_pick: '어느 은행이에요?',
  bank_connect: '계좌번호를 알려 주세요.',
  bank_fetching: '은행에서 가져올게요.',
  memory_saved: '기억해 둘게요.',
  task_stopped: '멈췄어요. 아무것도 발급하지 않았어요.',
  cert_stopped: '멈췄어요. 증명서는 받지 않았어요.',
  task_finishing: '발급 요청을 이미 보낸 건이라 지금은 못 멈춰요. 발급됐는지 확인이 끝나면 멈춰요.',
  task_partly: '발급 전인 일은 멈췄어요. 발급 요청을 이미 보낸 건은 확인이 끝나면 멈춰요.',
  task_ended: '지금 하고 있는 일은 없어요.',
  task_unsure: '지금 하고 있는 일은 없어요. 발급됐는지 모르는 건은 앱이 홈택스 발급목록에서 확인해요.',
  already_running: '같은 건을 이미 하고 있어서 새로 만들지 않았어요.',
  already_unsure: '같은 건이 발급됐는지 아직 확인 중이라 새로 만들지 않았어요.',
};
const SAID_BY_APP = '앱이 답에 이 결과를 덧붙인다. 같은 말을 되풀이하지 않는다.';
const sayAs = (status: keyof typeof CHAT_AGENT_DONE_TEXT): string => `"${CHAT_AGENT_DONE_TEXT[status]}"라는 뜻으로 말한다.`;
const PARTIAL_HINT = '확인 못 한 부분이 있다. 건수와 합계는 확인된 것만의 값이라고 같이 말한다.';
export const CHAT_AGENT_HINT: { [S in ToolStatus]?: string } = {
  partial: PARTIAL_HINT,
  unknown_counterparty: '거래처 목록에서 못 찾았다. reply kind ask, ask counterparty로 어느 거래처인지 되묻는다.',
  cp_choose: '그 이름의 거래처가 여러 곳이라 어느 곳인지 고르지 않았다. 목록에 없다고 하지 말고 reply kind ask, ask counterparty로 어느 곳인지 묻는다. 고를 곳은 앱이 붙인다.',
  not_set_up: '계좌 연결 전이다. 계좌 연결이 아직이라고 말한다.',
  not_received: '그달 홈택스 세금계산서 목록을 아직 못 받았다. 0이라고 하지 않는다.',
  needs_input: 'needs의 칸 하나를 되묻는다.',
  setup_missing: '내 사업자 정보가 아직 없어 하지 못했다고 말한다.',
  no_such_draft: '그런 카드가 없다. 어느 카드인지 ask which_card로 묻는다.',
  not_editable: '이미 승인했거나 발급돼 고칠 수 없다. 발급된 것이면 invoice_amend를 쓴다.',
  opened: '[이동] 단추를 붙였다.',
  amend_card_shown: '수정 카드를 띄웠다. 사유는 사장님이 카드에서 고른다.',
  not_amendable: '이미 취소했거나 다시 발급했거나 승인번호가 없어 고칠 수 없다고 말한다.',
  issued_outside: '홈택스에서 직접 발급한 것이라 앱이 고치지 않는다. 홈택스에서 고쳐 달라고 말한다.',
  amend_not_ready: '이 PC가 수정 발급 작업 정보를 아직 못 받아 지금은 고칠 수 없다고 말한다.',
  no_script: '그 서류를 떼는 작업이 아직 없다. 홈택스에서 부르는 서류 이름으로 한 번 되묻는다.',
  not_looked_up: '조회 없이 장부 금액이나 건수를 말하려 했다. 조회 도구를 먼저 부른다.',
  date_future: '앞날이라 받지 않았다. 작성일을 다시 묻는다.',
  date_closed: '지난 날이라서가 아니라 그날이 든 기간의 신고 기한이 지나 발급할 수 없다. 작성일을 다시 묻는다.',
  date_invalid: '달력에 없는 날이다. 작성일을 다시 묻는다.',
  amount_too_large: '한 장에 적을 수 있는 금액을 넘었다. 금액을 다시 묻는다.',
  biz_unknown: '사업자 유형을 몰라 기한을 셀 수 없다고 말한다.',
  bad_date: '없거나 지난 날이다. 날을 다시 묻는다.',
  memory_confirm: '모두 지울지 먼저 묻는다.',
  memory_secret: '"그건 기억해 두지 않아요"라고 말한다.',
  memory_not_said: '사장님 말이 아니라 쓰지 않았다.',
  memory_too_long: '너무 길다. 줄여 다시 쓴다.',
  memory_full: '기억이 가득 차 쓰지 못했다. 무엇을 지울지 묻는다.',
  no_such_note: '그런 노트가 없다. [기억]의 m 번호를 쓴다.',
  no_such_task: '없는 작업 번호다. 지금 [상황]의 번호를 쓴다.',
  repeated: '같은 도구를 같은 인자로 또 불렀다. 앞 결과 그대로니 다시 부르지 말고 그 ref와 슬롯으로 답한다.',
  remark_too_long: '비고가 너무 길다. 더 짧게 말해 달라고 한다.',
  remark_set: SAID_BY_APP,
  remark_cleared: SAID_BY_APP,
  task_stopped: sayAs('task_stopped'),
  cert_stopped: sayAs('cert_stopped'),
  task_finishing: sayAs('task_finishing'),
  task_partly: sayAs('task_partly'),
  task_ended: sayAs('task_ended'),
  task_unsure: sayAs('task_unsure'),
  already_running: sayAs('already_running'),
  already_unsure: sayAs('already_unsure'),
  refresh_manual: '켰다. 앱이 홈택스에 저절로 로그인할 수 없어(인증서 비밀번호를 저장하지 않았거나 간편인증) 때가 되면 문서함에 [다시 발급]이 뜬다고 말한다.',
  sync_started: '홈택스 자료 받기를 시작했다. 몇 분 걸리고 끝나면 리포트와 매출 답에 들어간다고 말한다. [이동] 단추를 붙였다.',
  sync_simple: '시작했다. 간편인증이라 폰 인증 앱에서 승인하고 리포트 화면에서 [인증 완료]를 눌러야 받는다고 말한다. [이동] 단추를 붙였다.',
  sync_running: '홈택스 자료를 이미 받고 있다. 끝나면 리포트에 들어간다고 말한다.',
  sync_busy: '앱이 홈택스에서 다른 일을 하고 있어 지금은 받지 않았다. 그 일이 끝나면 다시 말해 달라고 한다.',
  sync_needs_screen: '저장한 인증서 비밀번호가 없거나 인증서 기간이 끝나 지금 받지 못했다. 리포트 화면에서 [홈택스 자료 받기]를 눌러 달라고 말한다. [이동] 단추를 붙였다.',
  locking: '답을 보인 뒤 이 PC를 잠근다. 잠근다고 한 문장으로만 말한다.',
  card_open: '이 거래처 카드가 이미 열려 있어 새로 만들지 않았다고 말한다.',
  no_last_month: '이 거래처에 전에 발급한 세금계산서가 없어 카드를 만들지 않았다. reply kind ask, ask amount로 금액을 묻는다.',
  issued_this_month: '이번 달에 이 거래처로 이미 발급해 지난달처럼 또 만들지 않았다. 또 끊으려면 금액을 말해 달라고 한다. 사장님이 "또", "한 장 더"처럼 하나 더 끊어 달라고 했으면 invoice_history의 공급가로 invoice_draft를 부른다.',
  task_retried: '같은 값으로 새 카드를 띄웠다. 앱이 다시 준비하고, 세금계산서면 다 되면 [승인]만 누르면 된다고 말한다.',
  not_redoable: '발급됐는지 모르거나 이미 끝나 같은 값으로 다시 할 수 없다. 왜 멈췄는지는 그 카드에 있다고 말한다.',
  bank_unsupported: '그 은행은 앱이 아직 못 가져온다. 받을 돈 > 계좌 관리에서 거래내역 파일을 올리면 된다고 말한다.',
};
const NO_INVOICE_TEXT = {
  simple_taxpayer: '간이과세자는 세금계산서를 발급할 수 없어요.',
  exempt_business: '면세사업자는 세금계산서를 발급할 수 없어요.',
} as const;
const NOTHING_ISSUED_TEXT = '아무것도 발급하지 않았어요.';
type NoInvoice = keyof typeof NO_INVOICE_TEXT;
const isNoInvoice = (s: ToolStatus): s is NoInvoice => Object.hasOwn(NO_INVOICE_TEXT, s);
const NO_INVOICE_HINT = Object.fromEntries(Object.entries(NO_INVOICE_TEXT).map(([k, text]) => [k, `"${text} ${NOTHING_ISSUED_TEXT}"라고만 답한다.`]));
/** 면세사업자가 끊는 것은 부가세 없는 계산서이고, 앱은 아직 발급하지 않아 홈택스로 안내한다 */
const NO_INVOICE_SITE_TEXT = `계산서는 홈택스에서 발급할 수 있어요. ${CHAT_AGENT_DONE_TEXT.opened}`;
const NO_INVOICE_KEY = 'no-invoice';
const NO_VAT_TEXT = '면세사업자는 부가세 신고가 없어요.';
/** 세금계산서를 끊을 수 있는지만 묻는 말("세금계산서 돼?", "세금계산서도 끊을 수 있어?") */
const ASKS_CAN_ISSUE = /^(?:(?:저|나|우리|여기|여기서|이거|이걸로|앱|앱에서|혹시|그럼)(?:도|는)? ?)*(?:전자 ?)?세금계산서(?:도|는|를)? ?(?:(?:발급|발행)(?:도|이|은)? ?|(?:발급|발행)?할 ?|끊을 ?|끊어도 ?)?(?:돼|되|가능|수 ?있)[가-힣 ]{0,6}[?!.~ ]*$/u;
/** 끊어 달라는 말이 아니라 끊을 수 있는지, 어떻게 끊는지 묻는 말 */
const asksAbout = (line: string): boolean => /\?[!.~ ]*$|어떻게|왜/u.test(line) || ASKS_CAN_ISSUE.test(line);
/** 못 찾았다는 말("끊은 계산서는 없어요")이 아니라 발급할 수 없다는 말 */
const SAYS_NO_INVOICE = /(?:(?:발급|발행)할|끊을|만들|낼) ?수(?:가|는)? ?없|(?:발급|발행)(?:이|은)? ?(?:안 ?[되돼]|불가)|(?:(?:발급|발행)하지|끊지|만들지|내지) ?못|못 ?(?:끊어|끊습|발급해|발급합|발행해|발행합)/u;
const TOOL_HINT: { [T in ChatAgentToolName]?: { [S in ToolStatus]?: string } } = {
  sales_summary: { partial: `일부 홈택스 목록이 모자란다. ${PARTIAL_HINT}` },
  purchase_summary: { partial: `일부 홈택스 목록이 모자란다. ${PARTIAL_HINT}` },
  invoice_history: { partial: `기록이 너무 많아 오래된 것을 덜었다. ${PARTIAL_HINT}` },
  cash_flow: { partial: '일부 계좌 거래내역이 모자란다. 확인된 것만의 값이라고 반드시 같이 말한다.' },
  vat_summary: {
    partial: '홈택스 목록이 모자라 금액은 아직 어림하지 못했다고 하고 기한만 말한다.',
    not_received: '홈택스에서 세금계산서를 아직 못 받았다고 하고 기한만 말한다.',
    refund: '낼 부가세가 아니라 돌려받을 부가세다.',
    simple_taxpayer: '간이과세자라 기한까지 신고하고 세액은 업종별 비율로 계산해 어림하지 않는다고 말한다.',
    exempt_business: '면세사업자라 부가세 신고가 없다고 말한다. 부가세 기한은 말하지 않는다.',
  },
  invoice_draft: NO_INVOICE_HINT,
  invoice_again: NO_INVOICE_HINT,
  setting_set: { no_script: '석 달마다 새로 떼기는 홈택스에서 떼는 증명서만 된다. 어느 서류인지 한 번 되묻는다.' },
  card: { no_document: '문서함에 그 서류가 없다. 없다고 말하고, 앱이 뗄 수 있는 서류면 떼어 드릴지 묻는다.' },
};
const bare = (t: string): string => t.replace(/\s+/g, '');
const checked = (r: string | null) => `{${r}.info.checked}에 국세청에서 확인했어요.`;
const INFO_TEXT: Partial<Record<ToolStatus, (ref: string | null) => string>> = {
  cp_active: (r) => `{${r}.first.counterparty}은 정상 사업자예요. ${checked(r)}`,
  cp_paused: (r) => `{${r}.first.counterparty}은 휴업 중이에요. ${checked(r)}`,
  cp_closed: (r) => `{${r}.first.counterparty}은 폐업했어요. ${checked(r)}`,
  cp_unregistered: (r) => `{${r}.first.counterparty} 사업자번호는 국세청에 없는 번호예요. ${checked(r)}`,
  cp_mismatch: (r) => `{${r}.first.counterparty} 사업자 정보가 국세청과 맞지 않아요. ${checked(r)}`,
  cp_unchecked: (r) => `{${r}.first.counterparty}은 휴업, 폐업을 아직 확인하지 못했어요.`,
  cps_closed_listed: (r) => `휴업, 폐업했거나 국세청에 없는 번호인 곳은 {${r}.count}곳이에요. {${r}.info.names}이에요.{${r}.info.text}`,
  cps_closed_none: (r) => `휴업, 폐업한 거래처는 없어요.{${r}.info.text}`,
  cps_unchecked: () => '거래처 휴업, 폐업을 아직 확인하지 못했어요.',
  email_shown: (r) => `{${r}.first.counterparty} 세금계산서 이메일은 {${r}.info.email}이에요.`,
  email_none: (r) => `{${r}.first.counterparty}은 세금계산서 이메일이 없어요.`,
  emails_missing_listed: (r) => `이메일이 없는 곳은 {${r}.count}곳이에요. {${r}.info.names}이에요.`,
  emails_all_set: () => '거래처 모두 세금계산서 이메일이 있어요.',
  phone_shown: (r) => `{${r}.first.counterparty} 전화번호는 {${r}.info.phone}이에요.`,
  phone_none: (r) => `{${r}.first.counterparty}은 전화번호가 없어요. 거래처 화면에서 넣을 수 있어요.`,
  phones_missing_listed: (r) => `전화번호가 없는 곳은 {${r}.count}곳이에요. {${r}.info.names}이에요.`,
  phones_all_set: () => '거래처 모두 전화번호가 있어요.',
  remarks_listed: (r) => `비고가 있는 곳은 {${r}.count}곳이에요. {${r}.info.names}이에요.`,
  remark_shown: (r) => `{${r}.first.counterparty} 비고는 {${r}.info.text}예요.`,
  remark_none: (r) => (r ? `{${r}.first.counterparty}은 비고가 없어요.` : '비고를 넣은 거래처가 아직 없어요.'),
  remark_set: (r) => `{${r}.count}곳 비고를 바꿨어요. 다음 발급부터 들어가요.`,
  remark_cleared: (r) => `{${r}.count}곳 비고를 지웠어요.`,
  remark_same: (r) => `{${r}.count}곳 비고는 이미 그렇게 돼 있어요.`,
  remark_too_long: () => '비고가 너무 길어요. 한글로 75자 안으로 말씀해 주세요.',
  doc_card: (r) => `{${r}.first.counterparty}`,
  doc_delete_card: (r) => `{${r}.first.counterparty} 지울까요?`,
  report_card: (r) => `{${r}.first.counterparty} PDF`,
  invoice_not_deletable: () => '세금계산서는 지울 수 없어요. 잘못 발급했으면 수정세금계산서를 만들어 드릴게요.',
  report_failed: () => '리포트 PDF를 만들지 못했어요. 잠시 뒤 다시 말씀해 주세요.',
  cp_add_card: (r) => `{${r}.first.counterparty}`,
  cp_exists: (r) => `{${r}.first.counterparty}은 이미 거래처에 있어요.`,
  cp_biz_no_needed: () => '사업자번호를 알려 주시면 바로 추가할게요.',
  cp_name_needed: () => '상호를 알려 주시면 바로 추가할게요.',
  cp_add_unregistered: () => '말씀하신 사업자번호는 국세청에 없는 번호예요. 번호를 다시 확인해 주세요.',
  biz_no_invalid: () => '말씀하신 사업자번호는 없는 번호예요. 숫자 10자리를 다시 확인해 주세요.',
  email_card: (r) => `{${r}.first.counterparty} 이메일`,
  email_same: (r) => `{${r}.first.counterparty} 이메일은 이미 그 주소예요.`,
  deposit_card: (r) => `{${r}.first.counterparty} 받을 돈`,
  deposit_none: (r) => `{${r}.first.counterparty} 받을 돈은 없어요.`,
  deposit_paid: (r) => `{${r}.first.counterparty} 받을 돈은 없어요. 마지막으로 {${r}.first.date}에 받았어요.`,
  auth_card: () => '홈택스 로그인',
  cert_pw_card: () => '인증서 비밀번호',
  cert_pw_simple: () => '지금은 간편인증으로 로그인해서 인증서 비밀번호는 필요 없어요.',
  no_cert: () => '이 PC에 쓸 수 있는 공동인증서가 없어요. 은행에서 받은 인증서를 이 PC에 넣어 주세요.',
  phone_card: () => '폰 연결',
  no_phone: () => '폰이 아직 연결돼 있지 않아요. 폰부터 연결해 주세요.',
  pin_card: () => 'PIN 바꾸기',
  feedback_card: () => '의견 보내기',
};
const NO_BUNDLE_TEXT = (r: string | null) => `자료를 한 번에 묶는 일은 아직 준비 중이에요. 대신 {${r}.first.counterparty} PDF를 띄웠어요.`;
const forModel = (tool: ChatAgentToolName, o: ToolOutput): string => {
  const said = INFO_TEXT[o.status];
  const hint = TOOL_HINT[tool]?.[o.status] ?? CHAT_AGENT_HINT[o.status] ?? (said && `"${said(o.ref)}"라고 말한다.`);
  return JSON.stringify(hint ? { ...o, hint } : o);
};
interface CardMoney {
  amount: DraftAmount;
  quantity?: string | null;
  unitPrice?: DraftAmount;
}
/** "두 장짜리 전단"은 물건을 말한 것이지 계산서 두 장이 아니다 */
const SHEETS = /(?:[두세네]|\d+) ?장 ?짜리/u;
const HAS_AMT = /\[AMT_\d+\]/;
const moneyKey = (c: CardMoney): string => `${JSON.stringify(c.amount)}${c.quantity || c.unitPrice ? `:${c.quantity ?? ''}x${JSON.stringify(c.unitPrice ?? null)}` : ''}`;
const sameMoney = (a: CardMoney, b: CardMoney): boolean => moneyKey(a) === moneyKey(b);
/** "의자 4개 총 20만원"은 합계를 말한 것이라, 모델이 수량을 따로 넣어도 합계만 쓰고 수는 품목에 말한 대로 둔다 */
const totalArgs = (name: string, a: ToolCall['arguments'], user: string): ToolCall['arguments'] => {
  const { copies, quantity, unit_price: unitPrice } = a as Record<string, unknown>;
  const total = HAS_AMT.exec(user)?.[0];
  if (name !== 'invoice_draft' || !total || !saidTotal(user, total) || Number(copies ?? 1) > 1 || ((quantity ?? null) === null && (unitPrice ?? null) === null)) return a;
  return { ...(a as Record<string, unknown>), amount: total, quantity: null, unit_price: null };
};
/** 모델이 준 수량을 어떻게 쓸까. total은 말한 금액이 합계("볼펜 1205 300만원"의 1205), ask는 곱할지 알 수 없음, null이면 모델이 준 대로다 */
type QuantityUse = (quantity: unknown, price: unknown) => 'total' | 'ask' | null;
const uncountedArgs = (name: string, a: ToolCall['arguments'], use: QuantityUse): ToolCall['arguments'] => {
  const { amount, quantity, unit_price: unitPrice } = a as Record<string, unknown>;
  if ((name !== 'invoice_draft' && name !== 'draft_edit') || use(quantity, unitPrice ?? amount) !== 'total') return a;
  return { ...(a as Record<string, unknown>), amount: (amount ?? null) === null ? amountToken(unitPrice) : amount, quantity: null, unit_price: null };
};
const counts = (goods: PricedGoods | null): boolean => !!goods && (goods.count !== null || goods.unclear);
const countedArgs = (name: string, a: ToolCall['arguments'], goodsOf: (v: unknown) => PricedGoods | null): ToolCall['arguments'] => {
  const { copies, amount, quantity, unit_price: unitPrice } = a as Record<string, unknown>;
  if (name !== 'invoice_draft' && name !== 'draft_edit') return a;
  const price = goodsOf(unitPrice) ? unitPrice : (unitPrice ?? null) === null ? amount : null;
  const goods = goodsOf(price);
  if (goods?.sheets && name === 'invoice_draft') return { ...(a as Record<string, unknown>), copies: goods.sheets };
  if (!goods?.count || goods.invoices || [copies, quantity].some((v) => (v ?? null) !== null && String(v) !== String(goods.count))) return a;
  return { ...(a as Record<string, unknown>), amount: amount === price ? null : amount, quantity: String(goods.count), unit_price: price, ...(name === 'invoice_draft' ? { copies: null } : {}) };
};
const goodsArgs = (name: string, raw: ToolCall['arguments'], goodsOf: (v: unknown) => PricedGoods | null): ToolCall['arguments'] => {
  const a = countedArgs(name, raw, goodsOf) as Record<string, unknown>;
  const count = Number(a.quantity ?? 0);
  return count > 0 && typeof a.item === 'string' ? { ...a, item: itemWithoutCount(a.item, count) } : a;
};
/** 열린 카드의 금액을 이 물건 값과 수로 바꾸라는 말인가("의자 4개 5만원짜리로 바꿔줘"). "4개 더 넣어줘"처럼 더하거나 빼라는 말이면 아니다 */
const swapsGoods = (line: string): boolean => !/더|추가|빼|넣|말고|제외/u.test(line) && /로(?:요)?(?: ?(?:바꿔|바꾸|고쳐|변경|수정|해|할)[가-힣 ]*)?[.!~ ]*$/u.test(line);
const goodsUnread = (a: ToolCall['arguments'], goodsOf: (v: unknown) => PricedGoods | null, use: QuantityUse): boolean => {
  const { copies, amount, quantity, unit_price: unitPrice } = a as Record<string, unknown>;
  if (use(quantity, unitPrice ?? amount) === 'ask') return true;
  const goods = goodsOf(amount) ?? goodsOf(unitPrice);
  if (!goods) return false;
  const q = (quantity ?? null) === null ? null : String(quantity).replace(/[^\d]/g, '');
  if (goods.each && q !== null) return false;
  if (goods.unclear) return true;
  if (goods.count === null) return [q, String(copies ?? '')].some((v) => v !== null && v !== '1' && goods.spare.includes(v));
  if (goods.invoices && q !== null) return true;
  return q === null ? !(goods.invoices && copies === goods.count) : q !== String(goods.count);
};
const cardKey = (c: { counterpartyId: string } & CardMoney): string => `${c.counterpartyId}:${moneyKey(c)}`;
const dateWords = (date: string, today: string): string => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const mo = (y - Number(today.slice(0, 4))) * 12 + m - Number(today.slice(5, 7));
  const month = mo === 0 ? '이번 달' : mo === -1 ? '지난달' : `${-mo}달 전`;
  return `${month} ${d === new Date(Date.UTC(y, m, 0)).getUTCDate() ? '말일' : `${d}일`}`;
};
const CARD_CLOSE: ReadonlySet<ToolStatus> = new Set(['card_shown', 'card_updated', 'discarded', 'needs_input', 'date_future', 'date_closed', 'date_invalid', 'amend_card_shown', 'not_amendable', 'nothing_left', 'amend_not_ready', 'gov24_guide', 'personal_login', 'amount_too_large', 'task_stopped', 'cert_stopped', 'task_finishing', 'task_partly', 'task_ended', 'task_unsure', 'already_running', 'already_unsure', 'bank_pick', 'bank_connect', 'bank_fetching']);
/** 부탁한 계산서가 카드로 있는 결과 */
const CARDED: ReadonlySet<ToolStatus> = new Set(['card_shown', 'card_updated', 'card_open', 'already_running', 'already_unsure']);
const UNRECORDED_CODES: readonly ChatErrorCode[] = ['chat.unavailable', 'chat.signed_out', 'chat.budget_exceeded', 'chat.quota_exceeded', 'chat.secret_rejected'];
const REPLAY_MAX = 12;

export const TOOL_STATUSES = ['ok', 'not_looked_up', 'gov24_guide', 'personal_login', 'partial', 'empty', 'unknown_counterparty', 'cp_choose', 'not_set_up', 'not_received', 'card_shown', 'needs_input', 'setup_missing', 'card_updated', 'no_such_draft', 'not_editable', 'discarded', 'opened', 'amend_card_shown', 'not_amendable', 'issued_outside', 'nothing_left', 'amend_not_ready', 'no_script', 'refund', 'simple_taxpayer', 'exempt_business', 'date_future', 'date_closed', 'date_invalid', 'amount_too_large', 'cp_active', 'cp_paused', 'cp_closed', 'cp_unregistered', 'cp_mismatch', 'cp_unchecked', 'cps_closed_listed', 'cps_closed_none', 'cps_unchecked', 'email_shown', 'email_none', 'emails_missing_listed', 'emails_all_set', 'phone_shown', 'phone_none', 'phones_missing_listed', 'phones_all_set', 'remarks_listed', 'remark_shown', 'remark_none', 'remark_set', 'remark_cleared', 'remark_same', 'remark_too_long', 'biz_unknown', 'bad_date', 'setting_saved', 'date_set', 'memory_saved', 'memory_forgotten', 'memory_confirm', 'memory_secret', 'memory_not_said', 'memory_too_long', 'memory_full', 'no_such_note', 'repeated', 'no_such_task', 'task_stopped', 'cert_stopped', 'task_finishing', 'task_partly', 'task_ended', 'task_unsure', 'already_running', 'already_unsure', 'no_phone', 'refresh_manual', 'sync_started', 'sync_simple', 'sync_running', 'sync_busy', 'sync_needs_screen', 'locking', 'card_open', 'no_last_month', 'issued_this_month', 'task_retried', 'not_redoable', 'doc_card', 'doc_delete_card', 'report_card', 'no_document', 'invoice_not_deletable', 'report_failed', 'cp_add_card', 'cp_exists', 'cp_biz_no_needed', 'cp_name_needed', 'cp_add_unregistered', 'biz_no_invalid', 'bank_pick', 'bank_connect', 'bank_fetching', 'bank_unsupported', 'email_card', 'email_same', 'deposit_card', 'deposit_none', 'deposit_paid', 'auth_card', 'cert_pw_card', 'cert_pw_simple', 'no_cert', 'phone_card', 'pin_card', 'feedback_card'] as const;
export type ToolStatus = (typeof TOOL_STATUSES)[number];
export { draftDate, issueDateRule, lineSupply, parseQuantity, saidNoSuchDate, shortDate, type IssueDateRule } from '@sax/chat-core';
export { REACTIONS, TurnRecorder, turnSignal, type ReactionId, type ReplyMode, type TurnEvent, type TurnSignal } from '@sax/chat-core';
export { TOOL_NEEDS, chatInput, chatMaskSpans, emailFragmentRes, gluedName, parseKrw, typoAliases, type ToolNeed } from '@sax/chat-core';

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
  cards: Array<{ ref: string; counterpartyId: string; amount: boolean; won?: number | null; row?: number; vat: Vat | null; item: boolean; state?: FrameCardState }>;
  /** 사장님이 아직 [발급하기]를 누르지 않은 수정세금계산서 카드 */
  amends?: Array<{ ref: string; counterpartyId: string }>;
  /** 사장님이 아직 [발급하기]를 누르지 않은 증명서 카드. doc는 CERT_DOCS의 code */
  certs?: Array<{ ref: string; doc: string }>;
}
export const FRAME_CARD_STATES = ['draft', 'preparing', 'turn', 'approval'] as const;
export type FrameCardState = (typeof FRAME_CARD_STATES)[number];

export interface ChatStartParams {
  text: string;
  /** 사장님이 단추로 고른 거래처. 글에 적힌 이름보다 앞선다 */
  counterpartyId?: string | null;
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

type DocCardKind = Extract<CardKind, 'document' | 'document_delete' | 'report_pdf'>;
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
  | ({ tool: 'invoice_draft'; counterpartyId: string; amount: DraftAmount; vat: Vat | null; item: string | null; sameMonthOk: boolean; restored?: boolean } & DraftExtra)
  | { tool: 'invoice_again'; counterpartyId: string; date?: DraftExtra['date'] }
  | ({ tool: 'draft_edit'; draft: string; amount: DraftAmount; vat: Vat | null; item: string | null } & DraftExtra)
  | { tool: 'draft_discard'; draft: string }
  | { tool: 'open_screen'; screen: OpenScreen }
  /** [브라우저]에 그곳을 여는 단추. query는 search에서 찾을 말이고 없으면 빈 [브라우저]다 */
  | { tool: 'open_site'; site: OpenSite; query: string | null }
  | { tool: 'bank_fetch'; bank: WebBank | null }
  | { tool: 'cert_draft'; doc: string; purpose: string | null }
  /** 수정세금계산서(ADR-058 결정 4). invoice는 발급 기록 결과 ref, 금액은 말한 그대로고 heard가 그 뜻(고친 뒤, 줄임, 늘림, 모름)이다. 품목·날짜는 "고친 뒤"의 값이나 바뀐 날이고, issued는 "11월 5일 거"처럼 고를 계산서의 작성일 끝자리다. 사유는 없다. card는 새로 띄우지 않고 값을 바꿀 열린 수정 카드다. */
  | { tool: 'invoice_amend'; card?: string; invoice: string | null; counterpartyId: string | null; amount: DraftAmount; heard: AmendAmountSaid; item: string | null; date: (NonNullable<DraftExtra['date']> & { to?: true }) | null; issued: string | null }
  | { tool: 'counterparty_info'; counterpartyId: string | null; about: CpInfoAbout }
  | { tool: 'counterparty_remark_set'; scope: RemarkScope; counterpartyIds: string[]; remark: string | null }
  /** 문서함 서류. doc은 사장님이 말한 서류 이름이고 null이면 전부다 */
  | { tool: 'documents'; doc: string | null }
  /** 설정 한 칸 바꾸기(ADR-088 결정 7). 부가세 기본은 separate·included, 나머지는 on·off만 온다. doc은 doc_refresh의 홈택스 증명서 코드다 */
  | { tool: 'setting_set'; setting: SettingKey; value: SettingValue; doc?: CertCode }
  /** 그 거래처의 받을 돈 모두에 받을 날을 적는다. date는 엔진이 오늘에서 센 날이다 */
  | { tool: 'expected_date_set'; counterpartyId: string; date: string }
  /** 진행 중인 일 멈추기. ids는 [상황]의 작업 ID(실행 ID, 뒤에서 하는 일은 bg:이름)이고 all이면 main이 지금 도는 일 전부를 고른다 */
  | { tool: 'task_stop'; ids: string[] | 'all' }
  | { tool: 'task_retry'; id: string }
  /** 리포트 홈택스 자료 받기를 지금 시작한다(리포트 [홈택스 자료 받기]와 같다) */
  | { tool: 'report_sync' }
  /** 답을 보인 뒤 이 PC를 잠근다 */
  | { tool: 'lock_now' }
  /** 문서함 서류 카드, 지울지 묻는 카드, 그달 리포트 PDF 카드 */
  | { tool: 'card'; kind: DocCardKind; doc: string | null; monthOffset: number }
  /** 새 거래처 추가 카드. counterpartyId는 장부에 이미 있는 곳(이름 토큰이나 사업자번호로 찾음), bizNo는 숫자 10자리 */
  | { tool: 'card'; kind: 'counterparty_add'; counterpartyId: string | null; name: string | null; bizNo: string | null }
  /** 이메일 바꾸기 카드. email은 사장님이 말한 새 주소, 말하지 않았으면 null(카드에서 적는다). my_email은 내 사업장 */
  | { tool: 'card'; kind: 'email'; counterpartyId: string; email: string | null }
  | { tool: 'card'; kind: 'my_email'; email: string | null }
  | { tool: 'card'; kind: 'deposit_match'; counterpartyId: string }
  | { tool: 'card'; kind: 'auth' }
  | { tool: 'card'; kind: 'cert_password' }
  | { tool: 'card'; kind: 'phone_pair' }
  | { tool: 'card'; kind: 'pin_change' }
  | { tool: 'card'; kind: 'feedback'; note: string | null };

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
  /** 고치거나 취소할 계산서의 거래처를 묻는다. 이미 발급한 곳 가운데서 고르는 것이라 새 거래처를 더하는 길은 보이지 않는다 */
  fixing?: true;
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

/** 대화록 한 턴. agent.text는 채우기 전(토큰·슬롯 그대로) 문장이다. 채운 문장은 이 타입에 들어오지 않는다. agent null은 답 없이 끝난 턴. invoiceCard는 그 턴에 세금계산서 카드를 보였거나 고쳤는지다. */
export interface AgentTurnRecord {
  user: RedactedText;
  agent: { text: string; show: string[] } | null;
  invoiceCard: boolean;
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
  /** 발급한 매출 세금계산서가 있는 거래처들. 다 읽지 못했으면 null. 고칠 계산서의 거래처를 물을 때만 부른다 */
  issuedParties?: (profileId: string) => IssuedParties | null;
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
  maxItems: REPLAY_MAX * INVOICE_COPIES_MAX,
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
          won: { type: ['integer', 'null'] },
          row: { type: 'integer', minimum: 1 },
          vat: { enum: ['separate', 'included', null] },
          item: { type: 'boolean' },
          state: { enum: [...FRAME_CARD_STATES] },
        },
      },
    },
    amends: {
      type: 'array',
      maxItems: 12,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['ref', 'counterpartyId'],
        properties: {
          ref: { type: 'string', pattern: '^d[1-9][0-9]{0,5}$' },
          counterpartyId: { type: 'string', minLength: 1, maxLength: 64 },
        },
      },
    },
    certs: {
      type: 'array',
      maxItems: 12,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['ref', 'doc'],
        properties: { ref: { type: 'string', pattern: '^d[1-9][0-9]{0,5}$' }, doc: { enum: CERT_DOCS.map((d) => d.code) } },
      },
    },
  },
});

const invoiceCarded = (turn: Turn): boolean => [...turn.cardResults.values()].some((c) => !c.cert);
const REF_KIND: Record<ChatAgentToolName, 'r' | 'd'> = { sales_summary: 'r', purchase_summary: 'r', invoice_history: 'r', receivables: 'r', payables: 'r', cash_flow: 'r', vat_summary: 'r', invoice_draft: 'd', invoice_again: 'd', draft_edit: 'd', draft_discard: 'd', invoice_amend: 'd', open_screen: 'r', open_site: 'r', bank_fetch: 'r', cert_draft: 'd', official_contact: 'r', counterparty_info: 'r', counterparty_remark_set: 'r', deadlines: 'r', documents: 'r', setting_set: 'r', expected_date_set: 'r', memory_write: 'r', memory_forget: 'r', task_stop: 'r', task_retry: 'd', report_sync: 'r', lock_now: 'r', card: 'r', reply: 'r' };
const engineAnswer = (status: ToolStatus): ToolOutput => ({ ref: null, status, fields: null, needs: null });
const GATEWAY_CUT = 'gateway:upstream_error';
const repeatedOf = (o: ToolOutput): ToolOutput => ({ ref: o.ref, status: 'repeated', fields: o.fields, needs: null });
const noteId = (v: unknown): number | null => (typeof v === 'string' && /^m[1-9]\d{0,8}$/.test(v.trim()) ? Number(v.trim().slice(1)) : null);
const NAME_MAX = 40;
function typedName(s: { red: { map: { valueOf(tok: string): string | undefined; recordOf(tok: string): string | undefined } } }, turn: { user: string }, v: unknown, recs: ReturnType<typeof ledgerRecords>): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (/^\[NAME_\d+\]$/.test(t)) {
    const rec = s.red.map.recordOf(t);
    const raw = turn.user.includes(t) && (!rec || recs.some((r) => r.recordId === rec && r.deleted)) ? s.red.map.valueOf(t)?.trim() : undefined;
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
const BIZ_LABEL: Record<BizKind | 'other', string> = { individual: '개인 사업자(과세)', corporate: '법인', exempt: '개인 면세사업자', exempt_corporate: '면세 법인', simple: '간이과세자', other: '사업자' };
const CERT_STATE_TEXT: Record<ChatBoard['running'][number]['state'], string> = { ...RUN_STATE_TEXT, preparing: '발급 중', unsure: '멈춤, 발급됐는지 모름' };
const STOP_TEXT: Record<StopWay, string> = { now: '바로 멈출 수 있음', after_check: '지금은 못 멈춤(발급 요청을 이미 보내 확인이 끝나야 멈춤)', ended: '이미 멈춤' };


interface Session extends CounterpartyAsk, AskedNew {
  id: string;
  profileId: string;
  /** 지금 보인 고를 곳은 고치거나 취소할 계산서의 거래처다 */
  fixing: boolean;
  red: Redactor;
  transcript: AgentTurnRecord[];
  refs: Set<string>;
  scope: ChatScope;
  lastAt: number;
  turn: Turn | null;
  ackReply: boolean;
  ledgerAsked: boolean;
  askedFree: boolean;
  drafts: Map<string, InvoiceDraftCall | InvoiceAgainCall>;
  dropped: Map<string, InvoiceDraftCall | InvoiceAgainCall>;
}

type InvoiceDraftCall = Extract<DomainCall, { tool: 'invoice_draft' }>;
type InvoiceAgainCall = Extract<DomainCall, { tool: 'invoice_again' }>;
const DROP_WORD = /취소|빼|지워|지우|버려|버리|없던|없애|그만|됐|필요\s?없|안\s?(?:해|할)/u;
const SWAP_WORD = /말고|대신|아니고|아니라/u;
const RESTORE_WORD = /원래|도로|되돌|다시/u;
const LOOKS_UP: ReadonlySet<string> = new Set(['sales_summary', 'purchase_summary', 'invoice_history', 'receivables', 'payables', 'counterparty_info']);
const NOW_LABEL: Record<SummaryPeriod, string> = { month: '이번 달', quarter: '이번 분기', year: '올해' };

const editedCall = (d: InvoiceDraftCall, e: Extract<DomainCall, { tool: 'draft_edit' }>): InvoiceDraftCall => {
  const kept = { ...d, vat: e.vat ?? d.vat, item: e.item ?? d.item, date: e.date ?? d.date ?? null };
  if (e.quantity || e.unitPrice) return { ...kept, amount: e.amount, quantity: e.quantity ?? null, unitPrice: e.unitPrice ?? null };
  return e.amount === null ? kept : { ...kept, amount: e.amount, quantity: null, unitPrice: null };
};

type Cp = NonNullable<ReturnType<CounterpartyRepo['get']>>;

interface Turn {
  user: RedactedText;
  message: RedactedText;
  frameRefs: Map<string, string>;
  /** 열린 카드에 적힌 금액. 셈할 때만 쓰고 모델에 보내지 않는다. */
  frameAmounts: Map<string, number | null>;
  /** 카드 묶음에서 화면에 적힌 줄 번호 */
  frameRows: Map<string, number>;
  /** 열린 수정세금계산서 카드의 ref와 거래처 ID */
  amends: Map<string, string>;
  replay: RedactedReplayItem[];
  pending: Array<{ callId: string; tool: ChatAgentToolName; key: string; call: DomainCall | null; args: Record<string, unknown>; answer: ToolOutput | null; dupOf?: string; extra?: true }> | null;
  done: Map<string, ToolOutput>;
  calls?: ToolCall[];
  cardResults: Map<string, { shown: boolean; cert: string | null; card?: DraftResultCard }>;
  made: string[];
  cards: Map<string, string>;
  ledgerAsked: boolean;
  memory: string;
  payroll: boolean;
  commits: Array<{ fresh: boolean; run: () => void }>;
  tasks: Map<string, string>;
  /** 다시 할 수 있는 증명서 작업의 ID와 서류 */
  certs: Set<string>;
  redoCerts: Map<string, string>;
  looked: Set<string>;
  startedAt: number;
  books: Map<string, { tool: 'sales_summary' | 'purchase_summary'; ref: string | null; monthOffset: number; period: SummaryPeriod; partial: boolean }>;
  rechecked?: true;
  calledAgain?: true;
  /** 모델이 답을 다 쓰기 전에 길이 상한에 닿았다 */
  cutOff?: true;
  repeated?: true;
  /** 맨숫자에서 나온 모델의 날짜를 쓰지 않았다 */
  numberDay?: true;
  unknownName?: string;
  /** fixing: 고치거나 취소할 계산서의 거래처를 묻는다 */
  choices?: { choices: string[]; text: string; fixing?: true };
  /** 같은 거래처의 카드가 여럿 열려 있고 어느 것을 고치자는 말인지 모른다 */
  whichCard?: true;
  /** 홈택스 [이동]을 붙인 뒤 이 말로 끝낸다 */
  refusal?: AgentReply;
  ran: DomainCall[];
  /** 이번 턴에 카드로 잡힌 거래처와 금액(공급가나 단가) */
  carded: Map<string, Set<number>>;
  /** 이번 턴에 빈 칸이 남아 새 카드를 못 만든 거래처 */
  wanting: Set<string>;
  /** 이번 달에 이미 발급했거나 지난달 발급이 없어 만들지 않은 거래처 */
  told: Set<string>;
  /** 부탁한 계산서 가운데 카드가 없는 것이 남아 모델을 더 부른 자리의 답 */
  unfinished?: { reply: AgentReply; left: string | null; rest: string; done: number };
}

type Parsed = DomainCall | ToolOutput;

const SLOTTED: ReadonlySet<AgentReply['filtered']> = new Set([null, 'repeat', 'closed']);

function withLocalChanges(turn: Turn, r: AgentReply): AgentReply {
  const outs = [...turn.done.values()];
  const changes = new Map(outs.filter((o) => o.status === 'remark_set' || o.status === 'remark_cleared').map((o) => [o.ref, INFO_TEXT[o.status]!(o.ref)]));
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
  private dayEnd: NodeJS.Timeout | null = null;

  constructor(db: Db, opts: ChatAgentOptions) {
    this.db = db;
    this.opts = opts;
    this.maps = new ChatTokenMaps(() => this.now());
  }

  private watchDay(): void {
    if (this.dayEnd) clearTimeout(this.dayEnd);
    const t = this.now();
    this.dayEnd = setTimeout(() => {
      this.dayEnd = null;
      const s = this.current;
      if (s && chatDayOf(s.lastAt) !== chatDayOf(this.now())) {
        this.maps.end(s.id);
        this.current = null;
      }
      this.maps.sweep();
      if (this.current) this.watchDay();
    }, nextChatDayAt(t) - t + 1000);
    this.dayEnd.unref();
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
    const { text, cards, amends } = this.checkStart(p);
    if (chatSecretShaped(text)) throw new ChatError('chat.secret_rejected');
    const fail: RouteStep = { kind: 'route', mode: 'answer', reaction: null, act: null, domain: null, band: 'lt80', unsure: true, failed: true };
    const s = this.session(p.profileId);
    s.ledgerAsked = true;
    const route = this.opts.model?.route;
    if (!route) return fail;
    let user: RedactedText;
    let input: RedactedText;
    try {
      const said = chatInput(text, ledgerRecords(this.db));
      this.register(s.red, said);
      user = s.red.apply(said, { frame: 'none' }).redacted;
      const line = (r: AgentTurnRecord) => `사용자: ${r.user}\n앱: ${r.agent ? r.agent.text : '(답 없음)'}`;
      const prev = s.transcript.slice(-ROUTE_PREV_TURNS);
      input = s.red.apply(
        ['기기: PC', this.frameLine(s, cards, amends, p.frame.certs ?? []), `진행 중인 발급: ${cards.some((c) => c.state && c.state !== 'draft') || p.board?.running.some((r) => r.kind !== 'cert') ? '있음' : '없음'}`, `직전에 되물은 칸: ${s.asked ? ASK_LABEL[s.asked] : '없음'}`, ...reactedLine(this.streak(s)), ...(prev.length ? ['[앞 대화]', ...prev.map(line)] : []), `사용자: ${user}`].join('\n'),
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
      this.record(s, { user, agent: { text: `${REACTED_PREFIX}${REACTIONS[ack.reaction!]})`, show: [] }, invoiceCard: false });
      s.asked = null;
    }
    return { kind: 'route', mode: ack.mode, reaction: ack.reaction, capped: ack.capped, act: pick('act')?.value ?? null, domain: pick('domain')?.value ?? null, band: bandOf(mode?.confidence ?? 0), unsure: conf < REACTION_GTE, failed: false };
  }

  private streak(s: Session): number {
    let n = 0;
    for (let i = s.transcript.length - 1; i >= 0 && s.transcript[i]!.agent?.text.startsWith(REACTED_PREFIX); i--) n++;
    return n;
  }

  private checkStart(p: ChatStartParams): { text: string; cards: Array<ScreenFrame['cards'][number] & { cp: Cp }>; amends: Array<{ ref: string; counterpartyId: string; cp: Cp }> } {
    const text = p?.text;
    if (typeof text !== 'string' || [...text].length > CHAT_TEXT_MAX || !chatInput(text)) throw new ChatError('bad_text');
    if (typeof p?.profileId !== 'string' || !p.profileId || p.profileId.length > 128 || !['string', 'undefined'].includes(typeof (p.counterpartyId ?? undefined))) throw new ChatError('bad_text');
    if (!validFrame(p.frame)) throw new ChatError('chat.bad_tool_output');
    const cps = new CounterpartyRepo(this.db);
    const cards = p.frame.cards.map((c) => ({ ...c, cp: cps.get(c.counterpartyId) }));
    const amends = (p.frame.amends ?? []).map((c) => ({ ...c, cp: cps.get(c.counterpartyId) }));
    const refs = [...cards, ...amends, ...(p.frame.certs ?? [])].map((c) => c.ref);
    if ([...cards, ...amends].some((c) => !c.cp) || new Set(refs).size !== refs.length) throw new ChatError('chat.bad_tool_output');
    const again = (b: ChatBoard) => (b.inbox && b.inbox !== 'empty' ? b.inbox.again : []);
    if (p.board !== undefined && (!validBoard(p.board) || [...p.board.running, ...p.board.redo, ...p.board.done].some((x) => 'counterpartyId' in x && !cps.get(x.counterpartyId)) || again(p.board).some((id) => !cps.get(id)))) throw new ChatError('chat.bad_tool_output');
    return { text, cards: cards as Array<ScreenFrame['cards'][number] & { cp: Cp }>, amends: amends as Array<{ ref: string; counterpartyId: string; cp: Cp }> };
  }

  private vatLine(s: Session, user: RedactedText): string {
    const said = [...new Set(user.match(/\[AMT_\d+\]/g) ?? [])];
    const amount = said.length === 1 ? parseKrw(s.red.map.valueOf(said[0]!) ?? '') : null;
    if (!amount) return '';
    const [apart, inside] = [splitVat(amount, 'separate'), splitVat(amount, 'included')];
    const t = (n: number) => s.red.map.token('AMT', won(n));
    return `\n계산: ${said[0]}이 부가세 별도면 부가세 ${t(apart.tax)}, 합계 ${t(apart.total)}. 부가세 포함이면 공급가 ${t(inside.supply)}, 부가세 ${t(inside.tax)}.`;
  }

  private frameLine(s: Session, cards: Array<ScreenFrame['cards'][number] & { cp: { name: string } }>, amends: Array<{ ref: string; cp: { name: string } }>, certs: NonNullable<ScreenFrame['certs']>): string {
    const shown = [
      ...cards.map((c) => `카드 ${c.ref}(세금계산서, ${c.row ? `${c.row}번째 줄, ` : ''}거래처 ${s.red.apply(c.cp.name, { frame: 'none' }).redacted}, 금액 ${c.amount ? '있음' : '없음'}, 부가세 ${c.vat ? VAT_LABEL[c.vat] : '미정'}, 품목 ${c.item ? '있음' : '없음'}${c.state ? `, ${RUN_STATE_TEXT[c.state]}` : ''})`),
      ...amends.map((c) => `카드 ${c.ref}(수정세금계산서, 거래처 ${s.red.apply(c.cp.name, { frame: 'none' }).redacted}, ${RUN_STATE_TEXT.draft})`),
      ...certs.map((c) => `카드 ${c.ref}(${certDocByCode(c.doc)!.label}, ${RUN_STATE_TEXT.draft})`),
    ];
    const line = `화면: ${shown.length ? shown.join('; ') : '열린 카드 없음'}`;
    const kst = new Date(this.now() + 9 * 3600_000);
    return `오늘: ${kst.getUTCFullYear()}년 ${kst.getUTCMonth() + 1}월 ${kst.getUTCDate()}일\n${line}`;
  }

  private biz(): { kind: BizKind | 'other'; label: string; taxKind: TaxKind | null; simpleInterim: boolean } | null {
    const biz = new ProfileRepo(this.db).byKind('business');
    if (!biz?.bizNo || !isValidBizNo(biz.bizNo)) return null;
    const byNo = biz.corpNo ? 'corporate' : (bizNoKind(biz.bizNo) ?? 'other');
    const kind = byNo === 'other' || !biz.taxKind ? byNo : byNo === 'corporate' ? (biz.taxKind === 'exempt' ? 'exempt_corporate' : 'corporate') : biz.taxKind === 'general' ? 'individual' : biz.taxKind === 'exempt' ? 'exempt' : 'simple';
    const year = kstDate(this.now()).slice(0, 4);
    const simpleInterim = kind === 'simple' && wroteSaleInvoice(this.db, biz.id, `${year}-01-01`, `${year}-06-30`);
    return { kind, label: biz.taxKind === 'simple_invoice' && kind === 'simple' ? '간이과세자(세금계산서 발급사업자)' : BIZ_LABEL[kind], taxKind: biz.taxKind, simpleInterim };
  }

  private soleProprietor(): boolean {
    const biz = new ProfileRepo(this.db).byKind('business');
    return !!biz && isSoleProprietor(biz.bizNo, biz.corpNo);
  }

  /** 이 사업자가 세금계산서를 낼 수 없는 까닭. 발급을 막는 엔진(runs)과 같은 noTaxInvoice로 본다. 낼 수 있거나 아직 모르면 null */
  private noInvoice(): NoInvoice | null {
    const k = this.biz()?.taxKind ?? null;
    return noTaxInvoice(k) ? (k === 'exempt' ? 'exempt_business' : 'simple_taxpayer') : null;
  }

  private isExempt(): boolean {
    const biz = this.biz();
    return biz !== null && (biz.kind === 'exempt' || biz.kind === 'exempt_corporate' || biz.taxKind === 'exempt');
  }

  /**
   * 세금계산서를 낼 수 없는 사업자의 발급 거절. 면세사업자에게는 홈택스를 여는 [이동]을 붙인다.
   * also는 같은 턴에 찾은 것을 알리는 모델의 답이다. 거절이 그 답을 지우지 않고 뒤에 붙는다.
   */
  private refuseInvoice(s: Session, turn: Turn, why: NoInvoice, also: AgentReply | null = null): StepResult {
    const no = also && SAYS_NO_INVOICE.test(also.text) ? null : [NO_INVOICE_TEXT[why], asksAbout(turn.user.trim()) ? null : NOTHING_ISSUED_TEXT];
    const site = why === 'exempt_business' && ![...turn.done.values()].some((o) => o.status === 'opened');
    const text = [also?.text, ...(no ?? []), site ? NO_INVOICE_SITE_TEXT : null].filter((x) => x).join(' ');
    const reply: AgentReply = also ? { ...also, text } : { kind: 'answer', text, show: [], ask: null, filtered: 'closed' };
    if (!site) return this.finish(s, reply);
    const call = { tool: 'open_site' as const, site: 'hometax' as const, query: null };
    turn.pending = [{ callId: NO_INVOICE_KEY, tool: 'open_site', key: NO_INVOICE_KEY, call, args: {}, answer: null, extra: true }];
    turn.refusal = reply;
    return { kind: 'tools', calls: [{ callId: NO_INVOICE_KEY, ...call }] };
  }

  /** 모델의 답이 사업자 유형과 어긋날 때: 낼 수 없는 세금계산서를 된다고 하거나 빈칸을 묻거나 [이동] 없이 거절했을 때 */
  private byTaxKind(s: Session, turn: Turn, r: AgentReply): StepResult | null {
    const why = this.noInvoice();
    if (!turn.done.size && why && ASKS_CAN_ISSUE.test(turn.user.trim())) return this.refuseInvoice(s, turn, why);
    if (!why || r.kind === 'did' || !asksOrder(turn.user) || correctsIssued(turn.user)) return null;
    const asksBlank = r.kind === 'ask' && r.ask !== null && r.ask !== 'which_card';
    if (!asksBlank && (r.kind === 'ask' || !/계산서/u.test(turn.user))) return null;
    const found = [...turn.done].some(([key, o]) => (key.startsWith('vat_summary:') || !isNoInvoice(o.status)) && o.status !== 'unknown_counterparty' && o.status !== 'cp_choose');
    return this.refuseInvoice(s, turn, why, found && !asksBlank ? this.settled(s, turn, r) : null);
  }

  private cannotText(): Record<CannotReason, string> {
    return this.noInvoice() ? { ...CHAT_AGENT_CANNOT_TEXT, other: CHAT_AGENT_CANNOT_TEXT.other.replace('세금계산서, ', '') } : CHAT_AGENT_CANNOT_TEXT;
  }

  private boardLines(s: Session, board: ChatBoard | undefined, cards: Array<ScreenFrame['cards'][number] & { cp: { name: string } }>, tasks: Map<string, string>): string {
    const today = kstDate(this.now());
    const biz = this.biz();
    const name = (id: string) => s.red.apply(new CounterpartyRepo(this.db).get(id)!.name, { frame: 'none' }).redacted;
    const doc = (code: string) => certDocByCode(code)!.label;
    const facts = [this.noInvoice() && '세금계산서 발급 못 함', this.isExempt() && '부가세 신고 없음'].filter(Boolean);
    const lines = [`사업자: ${biz === null ? '아직 없음' : `${biz.label}${facts.length ? `(${facts.join(', ')})` : ''}`}`];
    const due = biz === null || biz.kind === 'other' ? null : taxDeadlines(today, biz.kind, board?.payroll === true, biz.simpleInterim).slice(0, BOARD_DEADLINES);
    lines.push(`기한: ${due?.length ? due.map((d) => deadlineText(d, today)).join(', ') : '확인 못 함'}`);
    if (!board) return lines.join('\n');
    const label = (id: string) => {
      const j = `j${tasks.size + 1}`;
      tasks.set(j, id);
      return j;
    };
    const run = (r: ChatBoard['running'][number]) => {
      const what = r.kind === 'cert' ? `${doc(r.doc)} ${CERT_STATE_TEXT[r.state]}` : `${name(r.counterpartyId)} ${r.kind === 'amend' ? '수정세금계산서' : '세금계산서'} ${RUN_STATE_TEXT[r.state]}`;
      const facts = [r.step && `'${r.step}' 단계 ${r.minutes}분째`, r.attempt > 1 && `확인 ${r.attempt}번째`, stuck(r) && '막힌 것 같음', STOP_TEXT[r.stop]].filter(Boolean);
      return `작업 ${label(r.id)} ${what}(${facts.join(', ')})`;
    };
    const busy = [...cards.filter((c) => c.state && c.state !== 'draft').map((c) => `카드 ${c.ref} ${s.red.apply(c.cp.name, { frame: 'none' }).redacted} 세금계산서 ${RUN_STATE_TEXT[c.state!]}(${STOP_TEXT.now})`), ...board.running.map(run)];
    lines.push(`진행 중: ${busy.length ? busy.join('; ') : '없음'}${board.runningMore ? '; 그 밖에 더 있음' : ''}`);
    lines.push(`뒤에서 하는 일: ${board.background.length ? board.background.map((j) => `작업 ${label(`bg:${j}`)} ${BACKGROUND_TEXT[j]}(${STOP_TEXT[BACKGROUND_STOP[j]]})`).join('; ') : '없음'}`);
    const redo = (r: ChatBoard['redo'][number]) => `작업 ${label(r.id)} ${r.kind === 'cert' ? doc(r.doc) : `${name(r.counterpartyId)} ${r.kind === 'amend' ? '수정세금계산서' : '세금계산서'}`}`;
    lines.push(`다시 할 수 있는 일: ${board.redo.length ? board.redo.map(redo).join('; ') : '없음'}`);
    const inbox = board.inbox;
    if (inbox === null || inbox === 'empty') lines.push(inbox === null ? '알림함: 확인 못 함' : '알림함: 비어 있음');
    else {
      const named = (k: InboxKind) => (k === 'invoice' ? inbox.again.map(name) : k === 'doc' ? inbox.docs.map(doc) : []);
      const kinds = inbox.kinds.map((k) => (named(k).length ? `${INBOX_LABEL[k]}: ${named(k).join(', ')}` : INBOX_LABEL[k]));
      lines.push(`알림함 = ${JSON.stringify({ ref: inbox.ref, status: 'ok', fields: inbox.kinds.map((k) => `inbox.${k}`), needs: null })} (${[...kinds, ...(inbox.more ? ['그 밖에 더 있음'] : [])].join('; ')})`);
    }
    const link = (v: boolean | null, on: string, off: string) => (v === null ? `${on.split(' ')[0]} 확인 못 함` : v ? on : off);
    lines.push(`연결: ${[link(board.links.bank, '통장 연결됨', '통장 연결 안 됨'), link(board.links.issue, '발급 설정 됨', '발급 설정 안 됨'), ...(board.links.phone ? ['폰 연결됨(끊기와 발급 승인 끄기는 devices 기기)'] : [])].join(', ')}`);
    const tabs = [...(board.tabs.front ? [`${TAB_SITE_LABEL[board.tabs.front]}(앞 탭)`] : []), ...board.tabs.behind.map((t) => TAB_SITE_LABEL[t])];
    if (tabs.length) lines.push(`열린 탭: ${tabs.join(', ')}`);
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
    const { text, cards, amends } = this.checkStart(p);
    if (!this.opts.model) throw new ChatError('chat.unavailable');
    if (chatSecretShaped(text)) throw new ChatError('chat.secret_rejected');
    const s = this.session(p.profileId);
    s.turn = null;
    let user: RedactedText;
    let frameLine: string;
    let boardLines: string;
    let memory: string;
    const tasks = new Map<string, string>();
    try {
      memory = this.memoryLines(s);
      const said = chatInput(text, ledgerRecords(this.db));
      this.register(s.red, said);
      const book = new CounterpartyRepo(this.db);
      s.choices = s.choices.filter((id) => book.listed(id));
      user = hearAnswer(s.red, s, said, (id) => book.listed(id), ledgerRecords(this.db), p.counterpartyId ?? null);
      frameLine = `${this.frameLine(s, cards, amends, p.frame.certs ?? [])}${this.vatLine(s, user)}`;
      if (s.ackReply) frameLine = `${frameLine}\n${ACK_REPLY_HINT}`;
      s.ackReply = false;
      boardLines = this.boardLines(s, p.board, cards, tasks);
      if (p.board?.inbox && p.board.inbox !== 'empty') s.refs.add(p.board.inbox.ref);
    } catch {
      throw new ChatError('chat.unavailable');
    }
    s.turn = { user, message: this.compose(s, user, frameLine, boardLines, memory), frameRefs: new Map(cards.map((c) => [c.ref, c.counterpartyId])), frameAmounts: new Map(cards.map((c) => [c.ref, c.won ?? null])), frameRows: new Map(cards.flatMap((c) => (c.row ? [[c.ref, c.row] as const] : []))), amends: new Map(amends.map((c) => [c.ref, c.counterpartyId])), replay: [], pending: null, done: new Map(), made: [], cards: new Map(), cardResults: new Map(), ledgerAsked: s.ledgerAsked, memory, payroll: p.board?.payroll === true, commits: [], tasks, certs: new Set((p.frame.certs ?? []).map((c) => c.ref)), redoCerts: new Map((p.board?.redo ?? []).flatMap((r) => (r.kind === 'cert' ? [[r.id, r.doc] as const] : []))), looked: new Set(), startedAt: this.now(), books: new Map(), ran: [], carded: new Map(), wanting: new Set(), told: new Set() };
    s.ledgerAsked = true;
    return this.run(s, () => this.advance(s));
  }

  private async cont(p: Extract<StepParams, { continue: unknown }>['continue']): Promise<StepResult> {
    const s = this.current;
    const t = this.now();
    const turn = s?.turn;
    if (!s || !turn?.pending || chatDayOf(s.lastAt) !== chatDayOf(t)) throw new ChatError('chat.bad_tool_output');
    s.lastAt = t;
    this.maps.get(s.id, s.profileId);
    this.watchDay();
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
          turn.cardResults.set(o.ref, { shown: o.status === 'card_shown' || !!prev?.shown, cert: c.call?.tool === 'cert_draft' ? (certDocOf(c.call.doc)?.label ?? '서류') : null, card: card && { ...card, changes } });
        }
      }
      for (const c of turn.pending!) if (c.dupOf) c.answer = given.get(c.dupOf)!.output;
      const round = turn.pending!.map((c) => ({ o: c.answer!, args: c.args, call: c.call }));
      const seen = new Set(s.refs);
      this.answer(s, turn);
      if (turn.refusal) return this.finish(s, turn.refusal);
      const next = this.opts.closeOnCards ? this.afterDrop(s, turn, round) : null;
      if (next) return next === 'more' ? this.advance(s) : next;
      const cards = this.opts.closeOnCards ? this.closeOnCards(s, turn, round, seen) : null;
      const reply = this.closeOnInfo(turn, round) ?? cards;
      const closed = reply && this.unlessLeft(s, turn, reply);
      return closed && closed !== 'more' ? this.finish(s, closed) : this.advance(s);
    });
  }

  private async run(s: Session, f: () => Promise<StepResult>): Promise<StepResult> {
    try {
      return await f();
    } catch (e) {
      if (s.turn?.unfinished && s.turn.unfinished.left !== null) return this.finish(s, this.closeUnfinished(s.turn.unfinished));
      const code = e instanceof ChatError ? e.code : 'chat.unavailable';
      if (s.turn && (code === 'chat.bad_response' || s.turn.cutOff) && !invoiceCarded(s.turn) && asksForAmount([...s.transcript.map((t) => t.user), s.turn.user], s.turn.frameRefs.size === 1)) {
        return this.finish(s, { kind: 'ask', text: CHAT_AGENT_ASK_TEXT.amount, show: [], ask: 'amount', filtered: 'closed' });
      }
      if (s.turn && !UNRECORDED_CODES.includes(code)) this.record(s, { user: s.turn.user, agent: null, invoiceCard: invoiceCarded(s.turn) });
      s.turn = null;
      throw e instanceof ChatError ? e : new ChatError('chat.unavailable');
    }
  }

  /** 세금계산서 카드를 만든 턴에 끊어 달라고 불렀는데 카드가 없는 거래처나 금액을 알리는 말 */
  private leftOver(s: Session, turn: Turn): string | null {
    return turn.carded.size && !correctsIssued(turn.user) ? leftOverText(s.red, turn.user, ledgerRecords(this.db), turn.carded, turn.told) : null;
  }

  private cardCounterparty(s: Session, turn: Turn, ref: string): string | undefined {
    return turn.frameRefs.get(ref) ?? turn.amends.get(ref) ?? s.drafts.get(ref)?.counterpartyId;
  }

  private saidButUnused(s: Session, turn: Turn): string[] {
    if (!turn.ran.some((c) => c.tool === 'invoice_draft' || c.tool === 'invoice_again' || c.tool === 'draft_edit' || c.tool === 'draft_discard')) return [];
    const given = JSON.stringify((turn.calls ?? []).map((c) => c.arguments));
    const cps = new Set(turn.ran.flatMap((c) => [
      ...('counterpartyId' in c && c.counterpartyId ? [c.counterpartyId] : []),
      ...('counterpartyIds' in c ? c.counterpartyIds : []),
      ...('draft' in c ? [this.cardCounterparty(s, turn, c.draft)] : []),
      ...('card' in c && c.card ? [this.cardCounterparty(s, turn, c.card)] : []),
    ]));
    const amounts = new Set([
      ...turn.frameAmounts.values(),
      ...[...turn.carded.values()].flatMap((v) => [...v]),
      ...turn.ran.flatMap((c) => ('amount' in c ? [c.amount, 'unitPrice' in c ? c.unitPrice : null] : [])).flatMap((v) => (v && 'value' in v ? [v.value] : [])),
    ]);
    const recs = ledgerRecords(this.db);
    const line = turn.user.split(PICKED)[0]!;
    const names = [...new Set(line.match(/\[(?:NAME|BIZNO)_\d+\]/g) ?? [])].filter((tok) => {
      const ids = tokenCounterparties(s.red, tok, recs);
      const open = ids.some((id) => [...turn.frameRefs.values()].includes(id.slice(3)));
      return ids.length > 0 && !ids.some((id) => cps.has(id.slice(3))) && (open || !excludedRightAfter(line, tok));
    });
    const sums = wantedAmounts(line).filter((tok) => !amountRole([line], [tok]).diff && !amounts.has(parseKrw(s.red.map.valueOf(tok) ?? '')));
    const order = ordersAnotherAmongAsks(line) && !turn.ran.some((c) => c.tool === 'invoice_draft' || c.tool === 'invoice_again') ? ['order'] : [];
    return [...[...names, ...sums].filter((tok) => !given.includes(tok)), ...order];
  }

  /** 앱 문장으로 턴을 닫기 전에, 부탁한 계산서가 남았거나 말한 거래처나 금액이 어디에도 쓰이지 않았으면 모델을 더 부른다('more'). 더 불러도 줄지 않으면 남은 계산서를 말하고 끝낸다 */
  private unlessLeft(s: Session, turn: Turn, reply: AgentReply): AgentReply | 'more' {
    if (reply.ask !== null) return reply;
    const left = this.leftOver(s, turn);
    const rest = [left ?? '', ...this.saidButUnused(s, turn)].join();
    if (!rest || turn.unfinished?.rest === rest) return this.closeUnfinished({ reply, left });
    turn.unfinished = { reply, left, rest, done: turn.done.size };
    return 'more';
  }

  private closeUnfinished({ reply, left }: { reply: AgentReply; left: string | null }): AgentReply {
    return left === null ? reply : { ...reply, text: `${reply.text} ${left}`, filtered: 'closed' };
  }

  /** 모델을 더 부르지 않고 지금까지 한 것으로 답한다(턴 상한, 시간 상한) */
  private enough(s: Session, turn: Turn): StepResult {
    const last = [...turn.done.values()].at(-1);
    const left = this.leftOver(s, turn);
    if (!left && turn.unfinished?.done === turn.done.size) return this.finish(s, turn.unfinished.reply);
    const r = last && this.settle(turn, last, true);
    if (r && left && r.ask === null) return this.finish(s, { ...r, text: `${CHAT_AGENT_DONE_TEXT.card_shown} ${left}`, filtered: 'closed' });
    return this.finish(s, r ? r : { kind: 'answer', text: CHAT_AGENT_TOO_MANY_TEXT, show: [], ask: null, filtered: 'closed' });
  }

  private async advance(s: Session): Promise<StepResult> {
    const model = this.opts.model!;
    const turn = s.turn!;
    let renewed = false;
    for (;;) {
      if (turn.replay.length && this.now() - turn.startedAt >= CHAT_CALL_UNTIL_MS) return this.enough(s, turn);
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
      if (r.status === 'refusal') return this.finish(s, { kind: 'cannot', text: this.cannotText().other, show: [], ask: null, filtered: 'refusal' });
      if (r.status !== 'completed') {
        if (r.reason === SCOPE_SPENT && !turn.replay.length && !renewed) {
          renewed = true;
          s.scope.renew();
          continue;
        }
        if (r.reason === GATEWAY_CUT && !turn.calledAgain && this.now() - turn.startedAt < CHAT_CALL_UNTIL_MS) {
          turn.calledAgain = true;
          continue;
        }
        if (r.reason === 'provider_incomplete') turn.cutOff = true;
        const code = errorOf(r.reason);
        if (code === 'chat.unavailable') s.scope.drop();
        throw new ChatError(code);
      }
      turn.replay.push(...r.replay);
      if (!r.toolCalls.length) {
        const checked = this.checkReply(s, turn, r.output);
        return this.byTaxKind(s, turn, checked) ?? this.fixNamed(s, turn, checked, null) ?? this.finish(s, this.settled(s, turn, checked));
      }
      const tc = r.toolCalls.map((c) => ({ ...c, arguments: goodsArgs(c.name, uncountedArgs(c.name, totalArgs(c.name, braceTokens(c.arguments), turn.user), (q, price) => this.quantityUse(s, turn, c.name, q, price)), (v) => this.goodsOf(s, turn, v)) }));
      const said = tc.find((c) => c.name === 'reply');
      if (said) {
        const a = said.arguments as Record<string, unknown>;
        const checked = this.checkReply(s, turn, { kind: a.kind, text: a.text, show: [], ask: a.kind === 'ask' ? (a.ask ?? null) : null, reason: a.kind === 'cannot' ? (a.reason ?? null) : null });
        const fix = tc.length > 1 ? null : (this.byTaxKind(s, turn, checked) ?? this.fixNamed(s, turn, checked, said.callId));
        if (fix) return fix;
        if (checked.filtered !== 'unchecked' || turn.rechecked) return this.finish(s, this.settled(s, turn, checked));
        turn.rechecked = true;
        turn.replay.push({ kind: 'function_call_output', callId: said.callId, output: s.red.apply(forModel('reply', engineAnswer('not_looked_up')), { frame: 'none' }).redacted });
        continue;
      }
      const turns = replayRounds(turn.replay, (x) => (x.kind !== 'model_output' ? 'output' : (x.item.item as { type?: string }).type === 'reasoning' ? 'reasoning' : 'call'));
      const key = (c: ToolCall) => `${c.name}:${JSON.stringify(c.arguments)}`;
      const repeat = tc.find((c) => turn.done.has(key(c)));
      if (repeat && turn.repeated) return this.finish(s, this.settled(s, turn, this.settle(turn, turn.done.get(key(repeat))!, false)));
      if (turns >= CHAT_AGENT.maxTurns || turn.replay.length + tc.length > REPLAY_MAX) {
        return this.enough(s, turn);
      }
      if (repeat) turn.repeated = true;
      turn.calls = [...(turn.calls ?? []), ...tc];
      const parsed = tc.map((c) => ({ c, p: turn.done.has(key(c)) ? repeatedOf(turn.done.get(key(c))!) : this.parseCall(s, turn, c) }));
      for (const c of turn.commits.splice(0)) c.run();
      const alone = !turn.done.size && parsed.length && parsed.every(({ p }) => 'status' in p && isNoInvoice(p.status) && p.status === (parsed[0]!.p as ToolOutput).status);
      if (alone && parsed.every(({ c }) => c.name === 'vat_summary')) return this.finish(s, { kind: 'answer', text: NO_VAT_TEXT, show: [], ask: null, filtered: 'closed' });
      if (alone && parsed.every(({ c }) => c.name !== 'vat_summary')) return this.refuseInvoice(s, turn, (parsed[0]!.p as ToolOutput).status as NoInvoice);
      const first = new Map<string, { callId: string; p: Extract<DomainCall, { tool: 'invoice_draft' }> }>();
      const dupOf = new Map<string, string>();
      const once = new Map<string, string>();
      for (const { c, p } of parsed) {
        if ('status' in p || (p.tool !== 'cert_draft' && p.tool !== 'invoice_again')) continue;
        const code = p.tool === 'cert_draft' ? certDocOf(p.doc)?.code : null;
        const key = p.tool === 'invoice_again' ? `again|${p.counterpartyId}` : code && `${code}|${p.purpose ?? ''}`;
        const same = key && once.get(key);
        if (same) dupOf.set(c.callId, same);
        else if (key) once.set(key, c.callId);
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
        f.p.sameMonthOk ||= p.sameMonthOk;
        if (p.date) f.p.date = p.date;
        dupOf.set(c.callId, f.callId);
      }
      turn.pending = parsed.map(({ c, p }) => ({ callId: c.callId, tool: ('status' in p ? c.name : p.tool) as ChatAgentToolName, key: key(c), call: 'status' in p ? null : p, args: c.arguments as Record<string, unknown>, answer: 'status' in p ? p : null, ...(dupOf.has(c.callId) ? { dupOf: dupOf.get(c.callId)! } : {}) }));
      const calls = parsed.flatMap(({ c, p }) => ('status' in p || dupOf.has(c.callId) ? [] : [{ callId: c.callId, ...p }]));
      for (const f of first.values()) {
        const src = turn.pending.find((c) => c.callId === f.callId)!;
        for (let i = 2; i <= (SHEETS.test(turn.user) ? 1 : Number(src.args.copies ?? 1)); i++) {
          const callId = `${f.callId}#${i}`;
          turn.pending.push({ callId, tool: 'invoice_draft', key: `${src.key}#${i}`, call: f.p, args: src.args, answer: null, extra: true });
          calls.push({ callId, ...f.p });
        }
      }
      if (calls.length) return { kind: 'tools', calls };
      const unresolved = turn.pending.every((c) => c.answer?.status === 'unknown_counterparty' || c.answer?.status === 'cp_choose');
      if (unresolved && turn.choices) return this.finish(s, { kind: 'ask', text: turn.choices.text, show: [], ask: 'counterparty', filtered: 'closed' });
      if (turn.whichCard && turn.pending.every((c) => c.answer?.status === 'no_such_draft')) return this.finish(s, { kind: 'ask', text: CHAT_AGENT_ASK_TEXT.which_card, show: [], ask: 'which_card', filtered: 'closed' });
      const badBizNo = turn.pending.every((c) => c.answer?.status === 'unknown_counterparty') && typedBadBizNo(s, turn);
      const need = (['amount', 'date'] as const).find((x) => this.opts.closeOnCards && turn.pending!.every((c) => c.answer?.needs?.join() === x));
      const reply: AgentReply | null = need ? { kind: 'ask', text: CHAT_AGENT_ASK_TEXT[need], show: [], ask: need, filtered: 'closed' } : this.closeOnInfo(turn, turn.pending.map((c) => ({ o: c.answer! })));
      this.answer(s, turn);
      if (badBizNo) return this.finish(s, { kind: 'ask', text: CHAT_AGENT_BAD_BIZNO_TEXT, show: [], ask: 'counterparty', filtered: 'closed' });
      const closed = reply && this.unlessLeft(s, turn, reply);
      if (closed && closed !== 'more') return this.finish(s, closed);
    }
  }

  private afterDrop(s: Session, turn: Turn, round: Array<{ o: ToolOutput }>): StepResult | 'more' | null {
    if (!round.length || !round.every((r) => r.o.status === 'discarded')) return null;
    const refs = new Set(round.map((r) => r.o.ref!));
    const gone = [...refs].flatMap((ref) => s.drafts.get(ref) ?? []);
    const settled = new Set([...turn.frameRefs.values(), ...[...turn.cards.values()].map((ref) => s.drafts.get(ref)?.counterpartyId)]);
    const recs = ledgerRecords(this.db);
    const wanted = saidCounterparties(s.red, turn.user, recs).filter((ids) => ids.length && !ids.some((id) => settled.has(id)));
    if (!wanted.length) return /\[AMT_\d+\]/.test(turn.user) && !DROP_WORD.test(turn.user) ? 'more' : null;
    const ids = new Set(wanted.flat());
    const [id] = ids;
    if (ids.size > 1 || !onlySwaps(turn.user) || recs.some((r) => r.deleted && r.recordId === `cp:${id}`)) return 'more';
    const was = s.dropped.get(id!);
    const calls: Array<InvoiceDraftCall | InvoiceAgainCall> =
      was ? [was.tool === 'invoice_draft' ? { ...was, restored: true } : was]
      : SWAP_WORD.test(turn.user) && new Set(gone.map((c) => c.counterpartyId)).size === 1 ? gone.map((c) => (c.tool === 'invoice_draft' ? { ...c, counterpartyId: id!, sameMonthOk: false } : { ...c, counterpartyId: id! }))
      : [];
    if (!calls.length) return 'more';
    turn.pending = calls.map((call, i) => ({ callId: `back-${turn.replay.length}-${i}`, tool: call.tool, key: `back-${turn.replay.length}-${i}`, call, args: {}, answer: null, extra: true as const }));
    return { kind: 'tools', calls: turn.pending.map((c) => ({ callId: c.callId, ...c.call! })) };
  }

  /** 열린 카드가 없는데 모델이 어느 카드인지 묻거나 고쳐 달라는 말에 답한 금액을 받지 못했으면, 부른 거래처의 이미 끊은 계산서를 고치는 카드를 연다 */
  private fixNamed(s: Session, turn: Turn, r: AgentReply, callId: string | null): StepResult | null {
    const key = 'fix-named';
    if (turn.frameRefs.size || turn.done.has(key)) return null;
    if (turn.amends.size && !turn.done.size && r.kind !== 'ask' && asksFix(turn.user)) {
      const ids = new Set(saidCounterparties(s.red, turn.user, ledgerRecords(this.db)).flat());
      const id = ids.size ? [...ids] : [...new Set(turn.amends.values())];
      if (id.length === 1 && !s.denied.has(id[0]!)) return this.callNow(turn, this.amendNamed(s, turn, id[0]!, amountRole([turn.user], []).token), callId);
    }
    const open = (r.ask === 'which_card' || r.ask === 'counterparty') && fixesIssued(turn.user) && !this.unread(s, turn) ? this.openAmend(turn, null) : null;
    if (open) return this.callNow(turn, this.amendCard(s, turn, open, null, null), callId);
    if ((r.ask === 'which_card' || r.ask === 'counterparty') && !this.unread(s, turn) && fixesDay(turn.user, kstDate(this.now()))) return this.callNow(turn, this.amendNamed(s, turn, null, onlyAmount(turn.user)), callId);
    const spoken = [...s.transcript.map((t) => t.user), turn.user];
    const token = this.unread(s, turn) || ordersFresh(s, turn.user) ? null : changeAnswer(spoken);
    const lost = token !== null && [...turn.done.values()].every((o) => o.status === 'no_such_draft');
    if (!lost && !(r.ask === 'which_card' && fixesIssued(turn.user))) return null;
    const recs = ledgerRecords(this.db);
    const ids = new Set((lost ? spoken : [turn.user]).map((line) => saidCounterparties(s.red, line, recs).flat()).findLast((x) => x.length));
    const [id] = ids;
    if (ids.size !== 1 || s.denied.has(id!)) return null;
    return this.callNow(turn, this.amendNamed(s, turn, id!, lost ? token : amountRole([turn.user], []).token), callId);
  }

  private callNow(turn: Turn, call: Extract<DomainCall, { tool: 'invoice_amend' | 'draft_edit' | 'invoice_draft' }>, callId: string | null): StepResult {
    const key = 'fix-named';
    turn.pending = [{ callId: callId ?? key, tool: call.tool, key, call, args: {}, answer: null, ...(callId ? {} : { extra: true as const }) }];
    return { kind: 'tools', calls: [{ callId: callId ?? key, ...call }] };
  }

  /** 지금 한 말이 가리키는 열린 수정 카드. 열린 것이 하나이고, 이번 말이 거래처나 날짜로 계산서를 새로 부르지 않았을 때다. 모델이 거래처를 주지 않았으면 말 전체를 알아들었을 때만이다 */
  private openAmend(turn: Turn, counterpartyId: string | null): string | null {
    const [only, ...more] = turn.amends;
    if (!only || more.length || /\[NAME_\d+\]/.test(turn.user) || picksInvoice(turn.user)) return null;
    if (counterpartyId === null) return !turn.frameRefs.size && plainFix(turn.user) ? only[0] : null;
    return counterpartyId === only[1] ? only[0] : null;
  }

  /** 열린 수정 카드의 값을 바꾸는 일. 카드가 정해졌으니 이번 말의 금액은 이번 말만으로 읽는다 */
  private amendCard(s: Session, turn: Turn, card: string, amount: DraftAmount, token: string | null, item: string | null = null, date: DraftExtra['date'] = null): Extract<DomainCall, { tool: 'invoice_amend' }> {
    const said = token ?? (amount === null ? onlyAmount(turn.user) : null);
    const value = said ? parseKrw(s.red.map.valueOf(said) ?? '') : null;
    const lines = said && turn.user.includes(said) ? [turn.user] : [...s.transcript.map((t) => t.user), turn.user];
    return { tool: 'invoice_amend', card, invoice: null, counterpartyId: turn.amends.get(card)!, amount: value === null ? amount : { value }, heard: amendAmountSaid(lines, said), item, date, issued: saidInvoiceDay(turn.user, kstDate(this.now())) };
  }

  private amendNamed(s: Session, turn: Turn, counterpartyId: string | null, token: string | null): Extract<DomainCall, { tool: 'invoice_amend' }> {
    const open = this.openAmend(turn, counterpartyId);
    if (open) return this.amendCard(s, turn, open, null, token);
    const value = token ? parseKrw(s.red.map.valueOf(token) ?? '') : null;
    return { tool: 'invoice_amend', invoice: null, counterpartyId, amount: value === null ? null : { value }, heard: amendAmountSaid([...s.transcript.map((t) => t.user), turn.user], token), item: null, date: null, issued: saidInvoiceDay(turn.user, kstDate(this.now())) };
  }

  private unread(s: Session, turn: Turn): boolean {
    return unreadAmount(s.red, turn.user.split(PICKED)[0]!, s.asked === null || s.asked === 'amount');
  }

  private settled(s: Session, turn: Turn, r: AgentReply): AgentReply {
    if (r.kind === 'ask' && r.ask === 'amount' && this.unread(s, turn)) return { ...r, text: CHAT_AGENT_ASK_TEXT.amount, filtered: 'closed' };
    const left = r.ask === null ? this.leftOver(s, turn) : null;
    const before = turn.unfinished;
    if (r.ask === null && before && before.done === turn.done.size) return this.closeUnfinished({ reply: before.reply, left });
    if (left) return this.closeUnfinished({ reply: before?.reply ?? r, left });
    if (r.kind !== 'ask' && r.kind !== 'answer') return r;
    return turn.done.size ? this.trend(turn, r) : this.askPartName(s, turn, r);
  }

  /**
   * 고치거나 취소할 계산서는 발급한 적이 있는 거래처에만 있다. 같은 상호가 여러 곳이면 그런 곳만 고르게 한다.
   * 한 곳만 남아도 스스로 고르지 않고 그 거래처가 맞는지 묻는다(ADR-087 고침 2026-12-28: 상호만으로는 언제나 묻는다).
   * 발급 기록을 다 읽지 못했거나, 거래처에 이어지지 않은 그 상호의 계산서가 있거나, 남는 곳이 없으면 모두 그대로 묻는다.
   * 사장님이 아니라고 한 곳은 남기지 않는다. 그래서 남은 한 곳을 마다하면 다시 모두 보인다(앱이 아직 모르는 계산서가 다른 곳에 있을 수 있다).
   * 말한 이름을 품은 곳("혹시 이 거래처인가요?")은 건드리지 않는다.
   */
  private withInvoices(s: Session, p: { choices: string[]; text: string }, recs: readonly ChatRecord[]): { choices: string[]; text: string } {
    const names = new Set(p.choices.map((id) => nameKey(recs.find((r) => r.recordId === `cp:${id}`)?.names[0] ?? id)));
    if (p.choices.length < 2 || names.size !== 1) return p;
    const had = this.opts.issuedParties?.(s.profileId) ?? null;
    if (!had || [...had.names].some((n) => names.has(nameKey(n)))) return p;
    const kept = p.choices.filter((id) => had.ids.has(id) && !s.denied.has(id));
    if (!kept.length || kept.length === p.choices.length) return p;
    return { choices: kept, text: counterpartyChoiceText(kept.length === 1 ? null : (/^\[NAME_\d+\]/.exec(p.text)?.[0] ?? null), kept.length) };
  }

  /**
   * 어느 거래처인지 되물은 데 고른 답이면 되묻게 한 앞말을 돌려준다. 금액, "방금 발급한", 날짜는 그 말에 있고 답에는 없어서,
   * 고칠 계산서를 읽을 때 두 말을 이어 읽는다(ADR-058 말한 금액). 아니면 빈 글이다.
   */
  private askedBefore(s: Session): string {
    return s.asked === 'counterparty' && s.picked ? (s.transcript.at(-1)?.user.split(PICKED)[0] ?? '') : '';
  }

  private askPartName(s: Session, turn: Turn, r: AgentReply): AgentReply {
    const part = turn.user.includes(PICKED) ? null : partlyNamed(turn.user, ledgerRecords(this.db));
    if (!part || part.ids.length > CP_CHOICES_MAX || !(takenAsName(part.word, r) || (r.kind === 'ask' && !/\s/.test(turn.user.trim())))) return r;
    const choices = part.ids.map((id) => id.slice(3)).filter((id) => !s.denied.has(id));
    if (!choices.length) return r;
    turn.choices = { choices, text: counterpartyChoiceText(null, choices.length) };
    return { kind: 'ask', text: turn.choices.text, show: [], ask: 'counterparty', filtered: 'closed' };
  }

  private trend(turn: Turn, r: AgentReply): AgentReply {
    const now = [...turn.books.values()].filter((b) => b.ref && b.monthOffset === 0 && saidTrend(turn.user, b.period));
    if (!now.length || turn.books.size !== turn.done.size || /\.book\.compare\}/.test(r.text)) return r;
    const lines = [...new Map(now.map((b) => [b.tool, b])).values()].map((b) =>
      `${NOW_LABEL[b.period]} ${b.tool === 'sales_summary' ? '매출' : '매입'}은 ${b.partial ? '확인된 것만 ' : ''}{${b.ref}.book.total}이에요. {${b.ref}.book.compare}.`);
    return { kind: 'answer', text: lines.join(' '), show: [], ask: null, filtered: 'closed' };
  }

  private settle(turn: Turn, last: ToolOutput, limit: boolean): AgentReply {
    const askOf = (o: ToolOutput): { ask: AgentAsk; text: string } | null => {
      const refused = REFUSAL_ASK[o.status];
      if (refused) return refused;
      const ask = o.status === 'needs_input' && o.needs?.length ? o.needs[0]! : o.status === 'unknown_counterparty' || o.status === 'cp_choose' ? 'counterparty' : o.status === 'no_such_draft' ? 'which_card' : null;
      return ask && { ask, text: CHAT_AGENT_ASK_TEXT[ask] };
    };
    const outs = [...turn.done.values()];
    const carded = outs.some((o) => o.status === 'card_shown' || o.status === 'card_updated' || o.status === 'discarded' || o.status === 'amend_card_shown');
    const asked = askOf(last) ?? (carded ? null : (outs.map(askOf).find((x) => x) ?? null));
    const show = [...new Set(turn.made)].slice(-AGENT_SHOW_MAX);
    if (asked) return { kind: 'ask', text: asked.text, show, ask: asked.ask, filtered: 'repeat' };
    if (show.length) return { kind: 'did', text: CHAT_AGENT_NUMBER_TEXT, show, ask: null, filtered: 'repeat' };
    return { kind: 'answer', text: limit ? CHAT_AGENT_TOO_MANY_TEXT : CHAT_AGENT_FALLBACK_TEXT, show, ask: null, filtered: limit ? 'closed' : 'repeat' };
  }

  private closeOnInfo(turn: Turn, round: Array<{ o: ToolOutput }>): AgentReply | null {
    if (!round.length || !round.every((r) => INFO_TEXT[r.o.status])) return null;
    const bundle = saidBundle(turn.user);
    const said = [...new Set(round.map(({ o }) => (bundle && o.status === 'report_card' ? NO_BUNDLE_TEXT(o.ref) : INFO_TEXT[o.status]!(o.ref))))];
    return { kind: 'did', text: said.join(' '), show: [], ask: null, filtered: 'closed' };
  }

  private closeOnCards(s: Session, turn: Turn, round: Array<{ o: ToolOutput; args: Record<string, unknown>; call: DomainCall | null }>, seen: ReadonlySet<string>): AgentReply | null {
    if (round.length && round.every((r) => r.o.status === 'opened')) {
      const say = round.map((r) => r.args.say).find((x): x is string => typeof x === 'string' && x.trim().length > 0);
      return this.checkReply(s, turn, { kind: 'did', text: say ?? CHAT_AGENT_DONE_TEXT.opened!, show: [], ask: null }, true);
    }
    if (round.some((r) => r.o.status === 'issued_this_month') && round.every((r) => r.o.status === 'issued_this_month' || r.o.status === 'discarded') && !saidAgain(turn.user)) return { kind: 'ask', text: CHAT_AGENT_THIS_MONTH_TEXT, show: [], ask: 'amount', filtered: 'closed' };
    if (!round.length || !round.every((r) => CARD_CLOSE.has(r.o.status))) return null;
    const show = [...new Set(turn.made)].filter((r) => r.startsWith('d')).slice(-AGENT_SHOW_MAX);
    const refused = round.map((r) => REFUSAL_ASK[r.o.status]).find((x) => x);
    if (refused) return { kind: 'ask', text: refused.text, show, ask: refused.ask, filtered: 'closed' };
    const ask = round.flatMap((r) => (r.o.status === 'needs_input' ? (r.o.needs ?? []) : []))[0] ?? null;
    if (ask) return { kind: 'ask', text: CHAT_AGENT_ASK_TEXT[ask], show, ask, filtered: 'closed' };
    if (round.some((r) => r.o.status === 'needs_input')) return null;
    const results = [...turn.cardResults.values()];
    const cards = results.filter((r) => !r.cert);
    const certs = [...new Set(results.flatMap((r) => (r.cert && r.shown ? [r.cert] : [])))];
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
      return [
        name,
        `${amountOf(card)}${guessedVat ? '' : `(${vatWord(card.vat)})`}`,
        card.writeDate !== today && `${dateWords(card.writeDate, today)}자`,
      ].filter(Boolean).join(' ');
    }) : [];
    const made = !shown.length ? null
      : whats.length && whats.every(Boolean)
        ? `네, ${whats.join(', ')} 세금계산서${shown.length > 1 ? ' 차례로' : ''} 준비할게요.${note}`
        : `네, 세금계산서${shown.length > 1 ? ` ${shown.length}장 차례로` : ''} 준비할게요.${note}`;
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
    const personal = [...new Set(round.flatMap(({ o, call }) => {
      const def = o.status === 'personal_login' && call?.tool === 'cert_draft' ? certDocOf(call.doc) : null;
      return def ? [personalLoginText(def)] : [];
    }))];
    const rest = round.filter(({ o }) => o.status !== 'personal_login');
    const last = rest.at(-1);
    const amended = last?.o.status === 'amend_card_shown' && seen.has(last.o.ref!) && last.call?.tool === 'invoice_amend' ? last.call : null;
    const did =
      !rest.length ? null
      : rest.every((r) => r.o.status === 'discarded') ? CHAT_AGENT_DONE_TEXT.discarded!
      : results.length && rest.every(({ o }) => o.status === 'card_shown' || o.status === 'card_updated' || o.status === 'discarded') ? [fixed, made, certs.length > 0 && CHAT_AGENT_CERT_TEXT(certs)].filter((x) => x).join(' ')
      : amended && !amended.card && (amended.amount || amended.item || amended.date) ? CHAT_AGENT_DONE_TEXT[amended.amount ? 'amend_card_shown' : 'card_updated']!
      : (CHAT_AGENT_DONE_TEXT[last!.o.status] ?? CHAT_AGENT_NUMBER_TEXT);
    return { kind: 'did', text: [did, ...personal].filter((x) => x).join(' '), show, ask: null, filtered: 'closed' };
  }

  private answer(s: Session, turn: Turn): void {
    for (const c of turn.pending!) {
      const o = c.answer!;
      if (o.ref) {
        s.refs.add(o.ref);
        turn.made.push(o.ref);
      }
      if (o.status !== 'repeated') turn.done.set(c.key, o);
      if (c.call) turn.ran.push(c.call);
      if ((c.call?.tool === 'invoice_draft' || c.call?.tool === 'invoice_again') && (o.status === 'issued_this_month' || o.status === 'no_last_month')) turn.told.add(c.call.counterpartyId);
      if ((c.call?.tool === 'invoice_draft' || c.call?.tool === 'invoice_again') && (o.status === 'issued_this_month' || o.status === 'no_last_month' || (o.status === 'needs_input' && o.ref === null))) turn.wanting.add(c.call.counterpartyId);
      if (CARDED.has(o.status) && (c.call?.tool === 'invoice_draft' || c.call?.tool === 'invoice_again' || c.call?.tool === 'draft_edit')) {
        const card = o.ref ? turn.cardResults.get(o.ref)?.card : undefined;
        const cp = c.call.tool === 'draft_edit' ? (turn.frameRefs.get(c.call.draft) ?? s.drafts.get(c.call.draft)?.counterpartyId) : c.call.counterpartyId;
        const said = c.call.tool === 'invoice_again' ? [] : [c.call.amount, c.call.unitPrice].flatMap((v) => (v && 'value' in v ? [v.value] : []));
        if (cp) turn.carded.set(cp, new Set([...(turn.carded.get(cp) ?? []), ...said, ...[card?.amount, card?.unitPrice].flatMap((v) => v ?? [])]));
      }
      if (c.call && LOOKS_UP.has(c.tool) && 'counterpartyId' in c.call && c.call.counterpartyId) turn.looked.add(`${c.tool}:${c.call.counterpartyId}`);
      if ((c.call?.tool === 'sales_summary' || c.call?.tool === 'purchase_summary') && c.call.counterpartyId === null) turn.books.set(c.key, { tool: c.call.tool, ref: o.ref, monthOffset: c.call.monthOffset, period: c.call.period, partial: o.status === 'partial' });
      if (o.status === 'card_shown' && o.ref && (c.call?.tool === 'invoice_draft' || c.call?.tool === 'invoice_again')) {
        if (c.call.tool === 'invoice_draft') turn.cards.set(cardKey(c.call), o.ref);
        s.drafts.set(o.ref, c.call);
        s.dropped.delete(c.call.counterpartyId);
      }
      const drafted = o.ref ? s.drafts.get(o.ref) : undefined;
      if (o.status === 'card_updated' && drafted && c.call?.tool === 'draft_edit') {
        if (drafted.tool === 'invoice_draft') s.drafts.set(o.ref!, editedCall(drafted, c.call));
        else s.drafts.delete(o.ref!);
      }
      if (o.status === 'discarded' && drafted) s.dropped.set(drafted.counterpartyId, drafted);
      if (!c.extra) turn.replay.push({ kind: 'function_call_output', callId: c.callId, output: s.red.apply(forModel(c.tool, o), { frame: 'none' }).redacted });
    }
    turn.pending = null;
  }

  private parseCall(s: Session, turn: Turn, c: ToolCall): Parsed {
    const a = c.arguments as Record<string, unknown>;
    const recs = ledgerRecords(this.db);
    const itemsOn = (ref: string) => {
      const made = s.drafts.get(ref);
      return { said: typeof a.item === 'string' ? a.item.trim() || null : null, card: made?.tool === 'invoice_draft' ? made.item : null };
    };
    const several = new Set<unknown>();
    const looked = new Set<unknown>();
    /** fixing: 고치거나 취소할 계산서의 거래처를 정하는 중이다. 모델이 고치기 전에 발급 기록부터 찾아볼 때도, 그 물음에 답하는 다음 말에서도 같다 */
    const cp = (v: unknown): string | null => {
      const all = pickCounterparty(s.red, { user: turn.user, message: turn.message, said: [...s.transcript.map((t) => t.user), turn.user].join('\n'), drafting: c.name === 'invoice_draft' || c.name === 'invoice_again' || c.name === 'invoice_amend', ask: s, ...(c.name === 'invoice_draft' ? { open: turn.frameRefs.values() } : {}) }, v, recs);
      const fixing = c.name === 'invoice_amend' || (c.name === 'invoice_history' && (asksFix(turn.user) || (s.asked === 'counterparty' && s.fixing)));
      const p = fixing && all && 'choices' in all ? this.withInvoices(s, all, recs) : all;
      const only = p && ('id' in p ? p.id : p.choices.length === 1 ? p.choices[0]! : null);
      if (only && s.denied.has(only)) return null;
      if (p && 'choices' in p) {
        if (p.choices.length && p.choices.every((id) => turn.looked.has(`${c.name}:${id}`))) {
          looked.add(v);
          return null;
        }
        if (LOOKS_UP.has(c.name) && p.choices.length === 1 && s.asked === 'counterparty' && s.choices.join() === p.choices[0] && !refused(turn.user)) return p.choices[0]!;
        turn.choices ??= fixing ? { ...p, fixing: true } : p;
        several.add(v);
      }
      return p && 'id' in p ? p.id : null;
    };
    const unknown = (v: unknown): ToolOutput => {
      if (looked.has(v)) return engineAnswer('repeated');
      if (several.has(v)) return engineAnswer('cp_choose');
      turn.unknownName ??= typedName(s, turn, v, recs) ?? undefined;
      return engineAnswer('unknown_counterparty');
    };
    const draft = (v: unknown): string | null => (typeof v === 'string' && /^d[1-9]\d{0,5}$/.test(v) && (turn.frameRefs.has(v) || s.refs.has(v)) ? v : null);
    const amount = (v: unknown): DraftAmount => {
      if (v === null || v === undefined) return null;
      const t = String(v).trim();
      const slot = slotPattern.exec(t);
      if (slot) {
        return { slot: t };
      }
      const raw = /^\[AMT_\d+\]$/.test(t) && turn.message.includes(t) ? s.red.map.valueOf(t) : undefined;
      if (raw === undefined) throw new ChatError('chat.bad_response');
      const n = parseKrw(raw);
      return n === null ? null : { value: n };
    };
    const item = (v: unknown): string | null => {
      if (v === null || v === undefined) return null;
      const t = String(v);
      if ([...t.matchAll(TOKEN_RE)].some(([tok]) => !turn.message.includes(tok))) throw new ChatError('chat.bad_response');
      const r = detokenize(t, s.red.map);
      if (!r.ok) throw new ChatError('chat.bad_response');
      return String(r.value).trim() || null;
    };
    const itemAsk = (ref: string | null): ToolOutput => ({ ref, status: 'needs_input', fields: null, needs: ['item'] });
    const newCounterparty = (): Extract<DomainCall, { tool: 'card' }> | ToolOutput => {
      const said = { user: [...s.transcript.map((t) => t.user), turn.user].join('\n') };
      const nameArg = typeof a.counterparty === 'string' ? a.counterparty.trim() : '';
      const bizArg = typeof a.biz_no === 'string' ? a.biz_no.trim() : '';
      if ([nameArg, bizArg].some((t) => [...t.matchAll(TOKEN_RE)].some(([tok]) => !said.user.includes(tok)))) throw new ChatError('chat.bad_response');
      if (bizArg && !/^\[BIZNO_\d+\]$/.test(bizArg)) throw new ChatError('chat.bad_response');
      const bound = (tok: string) => s.red.map.recordOf(tok)?.match(/^cp:(.+)$/)?.[1] ?? null;
      const record = (tok: string) => {
        const ids = tokenCounterparties(s.red, tok, recs);
        return ids.length > 1 ? null : (ids[0]?.slice(3) ?? bound(tok));
      };
      const known = (bizArg && record(bizArg)) || (/^\[NAME_\d+\]$/.test(nameArg) && record(nameArg)) || null;
      const gone = known ? new CounterpartyRepo(this.db).get(known) : null;
      if (gone?.deletedAt) return { tool: 'card', kind: 'counterparty_add', counterpartyId: null, name: gone.name, bizNo: gone.bizNo };
      if (known) return { tool: 'card', kind: 'counterparty_add', counterpartyId: known, name: null, bizNo: null };
      const bizNo = bizArg ? (s.red.map.valueOf(bizArg) ?? '').replace(/\D/g, '') : null;
      if (bizNo !== null && !isValidBizNo(bizNo)) return engineAnswer('biz_no_invalid');
      return { tool: 'card', kind: 'counterparty_add', counterpartyId: null, name: typedName(s, said, nameArg, recs), bizNo };
    };
    const cardCp = (): string | ToolOutput => (a.counterparty === null || a.counterparty === undefined ? engineAnswer('unknown_counterparty') : (cp(a.counterparty) ?? unknown(a.counterparty)));
    const emailCard = (kind: 'email' | 'my_email'): Extract<DomainCall, { tool: 'card' }> | ToolOutput => {
      const tok = typeof a.email === 'string' ? a.email.trim() : '';
      if (tok && (!/^\[EMAIL_\d+\]$/.test(tok) || ![...s.transcript.map((t) => t.user), turn.user].some((u) => u.includes(tok)))) throw new ChatError('chat.bad_response');
      const email = tok ? (s.red.map.valueOf(tok) ?? null) : null;
      if (kind === 'my_email') return { tool: 'card', kind, email };
      const id = cardCp();
      return typeof id === 'string' ? { tool: 'card', kind, counterpartyId: id, email } : id;
    };
    const feedbackNote = (v: unknown): string | null => {
      const text = typeof v === 'string' ? v.trim() : '';
      if (!text) return null;
      const said = [...s.transcript.map((t) => t.user), turn.user].join('\n');
      if (/[{}]/.test(text) || [...text.matchAll(TOKEN_RE)].some(([tok]) => !said.includes(tok))) throw new ChatError('chat.bad_response');
      const raw = detokenize(text, s.red.map);
      if (!raw.ok) throw new ChatError('chat.bad_response');
      return String(raw.value).trim() || null;
    };
    const badItem = (v: unknown): boolean => v !== null && v !== undefined && contactShaped(item(v) ?? '');
    const saidAmount = (): number | null => {
      const toks = [...new Set(turn.user.match(/\[AMT_\d+\]/g) ?? [])];
      return toks.length === 1 ? parseKrw(s.red.map.valueOf(toks[0]!) ?? '') : null;
    };
    const spoken = [...s.transcript.map((t) => t.user), turn.user];
    const barred = this.noInvoice();
    const amends = answersChange(spoken) && !ordersFresh(s, turn.user);
    const corrects = correctsIssued(turn.user) || (!asksOrder(turn.user) && spoken.slice(-4, -1).some(correctsIssued));
    const app = s.transcript.at(-1)?.agent?.text ?? null;
    const unsaid = (v: unknown): boolean => unsaidAmount(v, spoken, app, turn.message, (ref) => s.refs.has(ref));
    const unread = this.unread(s, turn) || [a.amount, a.unit_price].some((v) => ownAmountWord(v, spoken) || (unsaid(v) && (c.name !== 'invoice_amend' || /\[AMT_\d+\]/.test(turn.user)))) || goodsUnread(a, (v) => this.goodsOf(s, turn, v), (q, price) => this.quantityUse(s, turn, c.name, q, price));
    const strayGoods = s.asked !== 'amount' && counts(this.goodsOf(s, turn, a.unit_price)) && !swapsGoods(turn.user);
    const cardAmount = (ref: string): CardAmount => ({
      now: turn.frameAmounts.get(ref) ?? null,
      alone: turn.frameRefs.size + turn.amends.size === 1,
      valueOf: (tok) => parseKrw(s.red.map.valueOf(tok) ?? ''),
      row: turn.frameRows.get(ref) ?? null,
      others: [...turn.frameRows].filter(([r]) => r !== ref).map(([, no]) => no),
      mine: (said) => namesCard(saidCounterparties(s.red, said, recs), turn.frameRefs.get(ref)),
    });
    const leftOut = [a.amount, a.unit_price].every((v) => (v ?? null) === null) && turn.frameRefs.size === 1 && leavesOutAmount(spoken, s.asked, cardAmount([...turn.frameRefs.keys()][0]!));
    const added = summedItem(turn.user);
    const ownItem = (v: unknown): string | null => (added !== null && v === added ? null : item(v));
    const saidDraftAmount = (ref: string): string | null => {
      const own = wantedAmounts(turn.user);
      return own.length === 1 && turn.frameRefs.size === 1 && !unread && !ordersOwn(turn.user, /\[(?:NAME|BIZNO)_\d+\]/.test(turn.user)) && isDraftAmount(spoken, own[0]!, s.asked, cardAmount(ref)) && !counts(this.goodsOf(s, turn, own[0])) ? own[0]! : null;
    };
    const amountAsk = (ref: string | null, id: string | null = null): ToolOutput => {
      if (ref === null && id !== null) turn.wanting.add(id);
      return { ref, status: 'needs_input', fields: null, needs: ['amount'] };
    };
    const editAsk = (ref: string, field: 'amount' | 'date' | 'item' | null): ToolOutput => ({ ref, status: 'needs_input', fields: null, needs: field && [field] });
    const vat = (v: unknown): Vat | null => (v === 'separate' || v === 'included' ? v : null);
    const saidVat = (v: unknown, lines: readonly string[] = [turn.user]): Vat | null => vatTold(vat(v), !v && (turn.frameRefs.size || turn.calls?.some((x) => (x.arguments as Record<string, unknown>).vat)) ? [] : lines, s.asked);
    const newVat = (id: string): Vat | null =>
      newCardVatSaid(this.linesFor(s, turn, id, recs), s.asked) ? saidVat(a.vat, this.linesFor(s, turn, id, recs)) : rememberedVat(turn.memory, (tok) => s.red.map.recordOf(tok) === `cp:${id}`);
    const extra = (): DraftExtra => {
      const mo = a.date_month_offset;
      const day = a.date_day;
      const q = a.quantity;
      const qt = q === null || q === undefined ? null : String(q).trim();
      const given = draftDate(kstDate(this.now()), mo, day);
      const numbered = given !== null && given !== 'bad' && dayFromNumber(this.unhidden(s, turn.user), given);
      if (numbered) turn.numberDay = true;
      const date = numbered || ((mo === null || mo === undefined) && (day === null || day === undefined)) ? null : { monthOffset: typeof mo === 'number' ? mo : null, day: day === null || day === undefined ? null : String(day).trim() };
      const quantity = qt === null ? null : /^\[AMT_\d+\]$/.test(qt) ? (turn.message.includes(qt) ? (s.red.map.valueOf(qt) ?? null) : null) : qt;
      const unitPrice = a.unit_price === undefined || a.unit_price === null ? null : amount(a.unit_price);
      return { ...(date ? { date } : {}), ...(quantity !== null ? { quantity } : {}), ...(unitPrice ? { unitPrice } : {}) };
    };
    const onDay = (day: string | null): Pick<DraftExtra, 'date'> => {
      if (day === null) return {};
      const months = (d: string) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7));
      return { date: { monthOffset: months(day) - months(kstDate(this.now())), day: String(Number(day.slice(8, 10))) } };
    };
    const ownDate = (id: string): Pick<DraftExtra, 'date'> => {
      const today = kstDate(this.now());
      const line = this.dayLines(s, turn.user).filter((l) => this.linesFor(s, turn, id, recs).includes(l)).findLast((l) => saidOtherDay(l, today));
      return onDay(line === undefined ? null : saidWriteDate(line, today));
    };
    /** 고치는 카드의 작성일. 이번 말에서, 앞의 말에 되물은 답이면 그 말에서도 읽는다. 앱이 못 읽은 날만 모델이 넘긴 값을 쓴다 */
    const editDate = (ref: string): Pick<DraftExtra, 'date'> => {
      const mine = (line: string) => namesCard(saidCounterparties(s.red, line, recs), turn.frameRefs.get(ref)) !== false;
      const read = (line: string, asked: boolean) => (mine(line) ? saidEditDay(line, kstDate(this.now()), asked) : null);
      const before = s.asked !== null && !/작성일|날짜/u.test(turn.user) ? (s.transcript.at(-1)?.user ?? null) : null;
      const day = read(turn.user, s.asked === 'date') ?? (extra().date || before === null ? null : read(before, false));
      return day === null ? { date: extra().date ?? null } : onDay(day);
    };
    const onAmend = (ref: string): Extract<DomainCall, { tool: 'invoice_amend' }> =>
      this.amendCard(s, turn, ref, unsaid(a.amount) ? null : amount(a.amount ?? null), amountToken(a.amount), ownItem(a.item ?? null), amendDay(turn.user, extra().date ?? null, kstDate(this.now())));
    const summary = <T extends 'sales_summary' | 'purchase_summary'>(tool: T): Extract<DomainCall, { tool: T }> | ToolOutput => {
      if (!(SUMMARY_PERIODS as readonly unknown[]).includes(a.period)) throw new ChatError('chat.bad_response');
      const id = a.counterparty === null ? null : cp(a.counterparty);
      if (a.counterparty !== null && !id) return unknown(a.counterparty);
      return { tool, monthOffset: Number(a.month_offset), period: a.period as SummaryPeriod, counterpartyId: id, compareTo: id ? null : saidAmount() } as Extract<DomainCall, { tool: T }>;
    };
    const tool = c.name as ChatAgentToolName;
    const parse: { [K in ChatAgentToolName]: () => Extract<DomainCall, { tool: K extends 'invoice_again' ? 'invoice_again' | 'invoice_draft' : K extends 'draft_edit' ? 'draft_edit' | 'invoice_amend' | 'invoice_draft' : K extends 'task_retry' ? 'task_retry' | 'cert_draft' : K }> | ToolOutput } = {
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
      vat_summary: () => (this.isExempt() ? engineAnswer('exempt_business') : { tool: 'vat_summary' }),
      invoice_draft: () => {
        if (barred && !amends && !corrects) return engineAnswer(barred);
        const id = cp(a.counterparty);
        if (id && badItem(a.item)) return itemAsk(null);
        if (!id) return unknown(a.counterparty);
        if ([a.amount, a.unit_price].some((v) => this.amountOfOthersCardFix(s, turn, v, id, recs))) return amountAsk(null, id);
        const typed = [a.amount, a.unit_price].some((v) => typeof v === 'string' && this.amountSaidFor(s, turn, v.trim(), id, recs));
        if (unread) return { tool: 'invoice_draft', counterpartyId: id, amount: null, vat: newVat(id), item: item(a.item), sameMonthOk: !this.unread(s, turn) && this.linesFor(s, turn, id, recs).some((line) => /\[AMT_\d+\]/.test(line)) };
        const asked = { tool: 'invoice_draft' as const, counterpartyId: id, amount: amount(a.amount), vat: newVat(id), item: item(a.item), sameMonthOk: typed || saidAgain(turn.user), ...extra(), ...ownDate(id) };
        const was = RESTORE_WORD.test(turn.user) ? s.dropped.get(id) : undefined;
        if (was?.tool !== 'invoice_draft' || !(sameMoney(was, asked) || sameMoney({ amount: null }, asked))) return asked;
        return { ...was, vat: asked.vat ?? was.vat, item: asked.item ?? was.item, ...(asked.date ? { date: asked.date } : {}), ...(asked.sameMonthOk ? { sameMonthOk: true, restored: false } : { restored: true }) };
      },
      invoice_again: () => {
        if (barred && !amends && !corrects) return engineAnswer(barred);
        const id = cp(a.counterparty);
        if (!id) return unknown(a.counterparty);
        const own = turn.user.match(/\[AMT_\d+\]/g) ?? [];
        const goods = this.goodsOf(s, turn, own[0]);
        if (unread || this.amountOfOthersCardFix(s, turn, own[0], id, recs) || new Set(own).size > 1 || (goods && (goods.unclear || (goods.count !== null && goods.invoices)))) return amountAsk(null, id);
        if (!own.length) return meansPastMoney(spoken, app) ? { tool: 'invoice_again', counterpartyId: id, ...ownDate(id) } : amountAsk(null, id);
        return { tool: 'invoice_draft', counterpartyId: id, ...(goods?.count ? { amount: null, quantity: String(goods.count), unitPrice: amount(own[0]) } : { amount: amount(own[0]) }), vat: newVat(id), item: null, sameMonthOk: this.amountSaidFor(s, turn, own[0]!, id, recs) || saidAgain(turn.user), ...ownDate(id) };
      },
      draft_edit: () => {
        const d = draft(a.draft);
        if (d && badItem(a.item)) return itemAsk(d);
        if (d && turn.amends.has(d)) return unread ? amountAsk(d) : onAmend(d);
        const twin = d && a.amount ? turn.calls?.find((x) => x.name === 'invoice_draft' && (x.arguments as Record<string, unknown>).amount === a.amount) : undefined;
        const fresh = twin ? this.parseCall(s, turn, twin) : null;
        if (d && fresh && !('status' in fresh) && fresh.tool === 'invoice_draft' && fresh.counterpartyId === turn.frameRefs.get(d)) return saidNew(turn.user) || asksTwice(turn.user) ? amountAsk(d) : fresh;
        if (d && [a.amount, a.unit_price].some((v) => (v ?? null) !== null) && unread) return amountAsk(d);
        const [said, unit] = [a.amount, a.unit_price].map(amountToken);
        const named = d && said ? namedOrder(s, turn.user, said, { ...itemsOn(d), mine: cardAmount(d).mine(turn.user) === true }) : null;
        if (d && said && named) {
          const made = this.parseCall(s, turn, { ...c, name: 'invoice_draft', arguments: { counterparty: named, amount: a.amount, vat: vatTold(vat(a.vat), [turn.user], s.asked), item: a.item ?? null, date_month_offset: a.date_month_offset ?? null, date_day: a.date_day ?? null, quantity: a.quantity ?? null, unit_price: a.unit_price ?? null, copies: null } });
          if ('status' in made || (made.tool === 'invoice_draft' && (made.counterpartyId !== turn.frameRefs.get(d) || cardAmount(d).valueOf(said) !== cardAmount(d).now))) return made;
        }
        if (d && ((said && !isDraftAmount(spoken, said, s.asked, cardAmount(d))) || (unit && (amountRole(spoken, [unit]).diff || saysChange(spoken, unit) || saysOtherCard(spoken, unit, s.asked, cardAmount(d)))) || strayGoods || leftOut)) return amountAsk(d);
        if (!d) return engineAnswer('no_such_draft');
        const call = { tool: 'draft_edit' as const, draft: d, amount: amount(a.amount), vat: vatSaid(spoken, s.asked) ? saidVat(a.vat, asksTwice(turn.user) || cardAmount(d).mine(turn.user) === false ? [] : undefined) : null, item: ownItem(a.item), ...extra(), ...editDate(d) };
        const own = call.amount || call.quantity || call.unitPrice ? null : saidDraftAmount(d);
        if (own) call.amount = amount(own);
        if (call.amount || call.vat || call.item || call.date || call.quantity || call.unitPrice) return call;
        return editAsk(d, fieldToAsk(turn.user));
      },
      draft_discard: () => {
        const ref = String(a.draft).trim();
        const d = draft(ref) ?? (turn.amends.has(ref) || turn.certs.has(ref) ? ref : null);
        return d ? { tool: 'draft_discard', draft: d } : engineAnswer('no_such_draft');
      },
      invoice_amend: () => {
        const ref = a.invoice === null || a.invoice === undefined ? null : String(a.invoice).trim();
        if (ref !== null && !/^[rd][1-9]\d{0,5}$/.test(ref)) throw new ChatError('chat.bad_response');
        const id = a.counterparty === null || a.counterparty === undefined ? null : cp(a.counterparty);
        if (a.counterparty !== null && a.counterparty !== undefined && !id) return unknown(a.counterparty);
        if (badItem(a.item)) return itemAsk(null);
        const open = ref === null || !turn.amends.has(ref) ? (ref && s.refs.has(ref) ? null : this.openAmend(turn, id)) : ref;
        if (unread) return amountAsk(open);
        if (open) return onAmend(open);
        const ex = extra();
        const asked = this.askedBefore(s);
        const said = asked ? `${asked} ${turn.user}` : turn.user;
        const money = a.amount ?? onlyAmount(turn.user) ?? (asked ? onlyAmount(asked) : null);
        return { tool: 'invoice_amend', invoice: ref && s.refs.has(ref) ? ref : null, counterpartyId: id, amount: unsaid(money) ? null : amount(money), heard: amendAmountSaid(spoken, amountToken(money)), item: ownItem(a.item ?? null), date: amendDay(said, ex.date ?? null, kstDate(this.now())), issued: saidInvoiceDay(said, kstDate(this.now())) };
      },
      open_screen: () => {
        if (!(OPEN_SCREENS as readonly unknown[]).includes(a.screen)) throw new ChatError('chat.bad_response');
        return { tool: 'open_screen', screen: a.screen as OpenScreen };
      },
      open_site: () => {
        if (!(OPEN_SITES as readonly unknown[]).includes(a.site)) throw new ChatError('chat.bad_response');
        const query = a.site === 'search' && typeof a.query === 'string' ? (item(a.query)?.slice(0, 80) ?? null) : null;
        return { tool: 'open_site', site: a.site as OpenSite, query };
      },
      bank_fetch: () => {
        if (a.bank !== null && !(WEB_BANKS as readonly unknown[]).includes(a.bank)) throw new ChatError('chat.bad_response');
        return { tool: 'bank_fetch', bank: a.bank as WebBank | null };
      },
      cert_draft: () => {
        const doc = typeof a.doc === 'string' ? a.doc.trim().slice(0, 80) : '';
        if (!doc) throw new ChatError('chat.bad_response');
        return { tool: 'cert_draft', doc: otherCertSaid(turn.user, certDocOf(doc))?.label ?? doc, purpose: typeof a.purpose === 'string' && a.purpose.trim() ? a.purpose.trim().slice(0, 80) : null };
      },
      counterparty_info: () => {
        if (!(CP_INFO_ABOUT as readonly unknown[]).includes(a.about)) throw new ChatError('chat.bad_response');
        const id = a.counterparty === null || a.counterparty === undefined ? null : cp(a.counterparty);
        return a.counterparty !== null && a.counterparty !== undefined && !id ? unknown(a.counterparty) : { tool: 'counterparty_info', counterpartyId: id, about: a.about as CpInfoAbout };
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
        const biz = this.biz();
        if (biz === null || biz.kind === 'other') return engineAnswer('biz_unknown');
        const today = kstDate(this.now());
        return { ...engineAnswer('ok'), deadlines: taxDeadlines(today, biz.kind, turn.payroll, biz.simpleInterim).map((d) => deadlineText(d, today)) };
      },
      documents: () => {
        const doc = typeof a.doc === 'string' ? a.doc.trim().slice(0, 80) : '';
        return { tool: 'documents', doc: doc || null };
      },
      setting_set: () => {
        if (!(SETTING_KEYS as readonly unknown[]).includes(a.setting) || !(SETTING_VALUES as readonly unknown[]).includes(a.value)) throw new ChatError('chat.bad_response');
        if ((a.setting === 'vat_default') !== (a.value === 'separate' || a.value === 'included')) throw new ChatError('chat.bad_response');
        if (a.setting !== 'doc_refresh') return { tool: 'setting_set', setting: a.setting as SettingKey, value: a.value as SettingValue };
        const def = typeof a.doc === 'string' ? certDocOf(a.doc.trim().slice(0, 80)) : null;
        return def && def.portal === 'hometax' && !needsPersonalLogin(def, this.soleProprietor()) ? { tool: 'setting_set', setting: 'doc_refresh', value: a.value as SettingValue, doc: def.code } : engineAnswer('no_script');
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
        if (/[{}]/.test(text) || [...text.matchAll(TOKEN_RE)].some(([tok]) => !said.includes(tok))) return engineAnswer('memory_not_said');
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
      task_stop: () => {
        const task = typeof a.task === 'string' ? a.task.trim() : '';
        if (task === 'all') return { tool: 'task_stop', ids: 'all' };
        const id = turn.tasks.get(task);
        return id ? { tool: 'task_stop', ids: [id] } : engineAnswer('no_such_task');
      },
      task_retry: () => {
        const id = turn.tasks.get(typeof a.task === 'string' ? a.task.trim() : '');
        if (!id) return engineAnswer('no_such_task');
        if (id.startsWith('bg:')) return engineAnswer('not_redoable');
        const other = /다시|또|한 ?번 더/u.test(turn.user) ? null : otherCertSaid(turn.user, certDocByCode(turn.redoCerts.get(id) ?? ''));
        return other ? { tool: 'cert_draft', doc: other.label, purpose: null } : { tool: 'task_retry', id };
      },
      report_sync: () => ({ tool: 'report_sync' }),
      lock_now: () => ({ tool: 'lock_now' }),
      card: () => {
        const off = a.month_offset ?? 0;
        if (!(CARD_KINDS as readonly unknown[]).includes(a.kind) || !Number.isInteger(off) || (off as number) < -12 || (off as number) > 0) throw new ChatError('chat.bad_response');
        if (a.kind === 'counterparty_add') return newCounterparty();
        if (a.kind === 'email' || a.kind === 'my_email') return emailCard(a.kind);
        if (a.kind === 'deposit_match') {
          const id = cardCp();
          return typeof id === 'string' ? { tool: 'card', kind: 'deposit_match', counterpartyId: id } : id;
        }
        if (a.kind === 'auth' || a.kind === 'cert_password' || a.kind === 'phone_pair' || a.kind === 'pin_change') return { tool: 'card', kind: a.kind };
        if (a.kind === 'feedback') return { tool: 'card', kind: 'feedback', note: feedbackNote(a.note) };
        const doc = typeof a.doc === 'string' ? a.doc.trim().slice(0, 80) : '';
        return { tool: 'card', kind: a.kind as DocCardKind, doc: doc || null, monthOffset: off as number };
      },
      reply: () => {
        throw new ChatError('chat.bad_response');
      },
    };
    if (!Object.hasOwn(parse, tool)) throw new ChatError('chat.bad_response');
    const p = parse[tool]();
    if (!('status' in p) && p.tool === 'cert_draft' && saidShowDoc(turn.user)) return { tool: 'card', kind: 'document', doc: p.doc, monthOffset: 0 };
    if (!('status' in p) && (p.tool === 'invoice_draft' || p.tool === 'invoice_again')) {
      if (p.tool === 'invoice_draft' && followsChange(spoken) && !saidNew(turn.user) && !ordersFresh(s, turn.user)) p.sameMonthOk = false;
      const [said, unit] = tool === 'invoice_draft' ? [a.amount, a.unit_price].map(amountToken) as [string | null, string | null] : [null, null];
      const role = amountRole(spoken, tool === 'invoice_draft' ? [said, unit] : []);
      const cards = [...turn.frameRefs].filter(([, id]) => id === p.counterpartyId).map(([ref]) => ref);
      const dropped = (ref: string) => turn.calls?.some((x) => x.name === 'draft_discard' && (x.arguments as Record<string, unknown>).draft === ref);
      const near = cards.filter((ref) => !dropped(ref) && (!said || !saysOtherCard(spoken, said, s.asked, cardAmount(ref))));
      const open = (near.length === 1 ? near[0] : cards[0]) ?? null;
      const to = open === null && (amends || (barred && corrects)) ? 'amend' : newInvoiceFor(role, open !== null || (!role.diff && turn.frameRefs.size > 0) || fillingOrder(spoken, s.asked));
      if (barred && to !== 'amend') return engineAnswer(barred);
      const fills = open !== null && !dropped(open) && !(asksNew(turn.user) && turn.calls?.some((x) => { const ref = String((x.arguments as Record<string, unknown>).draft).trim(); return ref !== open && (turn.frameRefs.has(ref) || turn.amends.has(ref)); })) && !wantsAnother(s.red, s, turn.user, recs, p.counterpartyId, itemsOn(open));
      if (to === 'draft' && fills && cards.length > 1 && near.length !== 1 && !('restored' in p && p.restored)) {
        turn.whichCard = true;
        return engineAnswer('no_such_draft');
      }
      if (to === 'ask' || (to === 'draft' && fills && ((said && !isDraftAmount(spoken, said, s.asked, cardAmount(open))) || (unit && (saysChange(spoken, unit) || saysOtherCard(spoken, unit, s.asked, cardAmount(open)))) || strayGoods || leftOut))) return amountAsk(open, p.counterpartyId);
      if (p.tool === 'invoice_draft' && fills) {
        p.item = ownItem(a.item);
        const edit = { tool: 'draft_edit' as const, draft: open, amount: p.amount, vat: vatSaid(spoken, s.asked) ? saidVat(a.vat) : null, item: p.item, ...editDate(open), ...(p.quantity ? { quantity: p.quantity } : {}), ...(p.unitPrice ? { unitPrice: p.unitPrice } : {}) };
        if (to === 'draft' && !p.restored) {
          const field = fieldToAsk(turn.user);
          if (edit.amount || ((field !== 'amount' || takesBack(turn.user)) && (edit.vat || edit.item || edit.date || edit.quantity))) return edit;
          if (field !== 'amount' || fixesCard(turn.user)) return editAsk(open, field);
        }
      }
      if (to === 'amend') {
        const token = role.token ?? amountToken(a.amount) ?? turn.user.match(/\[AMT_\d+\]/)?.[0] ?? null;
        return this.amendNamed(s, turn, p.counterpartyId, token);
      }
    }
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
        calc: true,
        ledger: turn.done.size > 0 || turn.frameRefs.size > 0 || s.refs.size > 0,
        ledgerAsked: turn.ledgerAsked,
        uncheckedText: CHAT_AGENT_UNCHECKED_TEXT,
        cannotText: this.cannotText(),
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

  private unhidden(s: Session, line: string): string {
    return line.replace(/\[ACCT_\d+\]/g, (tok) => s.red.map.valueOf(tok) ?? tok);
  }

  /** 작성일을 부탁한 말. 되물은 칸에 답한 턴이면 앞의 말도 본다 */
  private dayLines(s: Session, user: string): string[] {
    const asked = (s.asked !== null && s.asked !== 'date') || s.askedFree;
    return [...(asked ? s.transcript.slice(-3).map((t) => t.user) : []), user];
  }

  /** 새 세금계산서 카드의 작성일이 사장님이 말한 날짜와 다른데 답에 그 말이 없으면 작성일을 덧붙인다. 가린 수도 기기 안에서 풀어 본다 */
  private withCardDay(s: Session, r: AgentReply): AgentReply {
    const today = kstDate(this.now());
    const lines = this.dayLines(s, s.turn!.user).map((line) => this.unhidden(s, line));
    const days = [...s.turn!.cardResults.values()].flatMap((c) => (c.shown && c.card ? [c.card.writeDate] : []));
    const wrong = [...new Set(days)].filter((day) => s.turn!.numberDay || lines.some((line) => saidOtherDay(line, day, today)));
    const unsaid = wrong.filter((day) => ![koDate(day, today), shortDate(day, today), dateWords(day, today), ...(day === today ? ['오늘 날짜', '오늘로', '오늘 자', '오늘자'] : [])].some((w) => r.text.includes(w)));
    return unsaid.length ? { ...r, text: `${r.text} 작성일은 ${unsaid.map((day) => shortDate(day, today)).join(', ')}이에요.` } : r;
  }

  private finish(s: Session, said: AgentReply): StepResult {
    const r = this.withCardDay(s, withLocalChanges(s.turn!, said));
    const unknownName = r.filtered && r.filtered !== 'slot' ? null : (s.turn!.unknownName ?? null);
    const shown = s.asked === 'counterparty' && s.choices.length && !unknownName ? s.choices : undefined;
    const choices = r.ask === 'counterparty' ? (s.turn!.choices?.choices ?? shown) : undefined;
    const fixing = !!choices && (s.turn!.choices ? s.turn!.choices.fixing === true : s.fixing);
    const book = new CounterpartyRepo(this.db);
    const note = choices ? choicesNote(s.red, choices.flatMap((id) => book.get(id) ?? [])) : '';
    this.record(s, { user: s.turn!.user, agent: { text: r.text + note, show: r.show }, invoiceCard: invoiceCarded(s.turn!) });
    const onCard = [...s.turn!.done.values()].some((o) => o.ref !== null && o.status === 'needs_input');
    s.askedNew = r.ask ? newInvoiceAsked(s.red, s, s.turn!.user, ledgerRecords(this.db), { wanting: s.turn!.wanting, onCard, open: s.turn!.frameRefs.values() }) : null;
    s.asked = r.ask ?? null;
    s.choices = choices ?? [];
    s.fixing = fixing;
    s.askedFree = r.kind === 'ask' && r.ask === null;
    s.turn = null;
    return { kind: 'reply', reply: { ...r, values: r.filtered && r.filtered !== 'closed' ? {} : this.values(s, r.text), unknownName, ...(choices ? { choices } : {}), ...(fixing ? { fixing: true as const } : {}) } };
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

  private quantityUse(s: Session, turn: Turn, tool: string, quantity: unknown, price: unknown): ReturnType<QuantityUse> {
    const plain = (line: string) => line.replace(/\[AMT_\d+\]/g, (tok) => (/^[\d,]+$/.test(s.red.map.valueOf(tok) ?? '') ? s.red.map.valueOf(tok)! : tok));
    const n = parseQuantity(plain(String(quantity ?? '')));
    if (n === null || n === 1) return null;
    const names = turn.user.match(/\[NAME_\d+\]/g) ?? [];
    const lines = [...s.transcript.map((t) => t.user).filter((l) => !names.length || !l.includes('[NAME_') || names.some((name) => l.includes(name))), turn.user];
    const said = quantitySaid(lines.map(plain), n);
    if ((price ?? null) === null) return said === 'counted' ? null : 'total';
    const tok = amountToken(price);
    const at = tok ? lines.findLast((l) => l.includes(tok)) : undefined;
    const each = at === undefined || saysUnitPrice(at) || !!this.goodsOf(s, turn, price);
    if (said !== 'counted') return said === 'bare' && !each ? 'total' : 'ask';
    if (at !== undefined && (saysTotal(at, tok!) || (!each && countThenTotal(at, tok!, parseKrw(s.red.map.valueOf(tok!) ?? ''))))) return 'total';
    if (each) return null;
    const together = quantitySaid([plain(at!)], n) === 'counted';
    if (at === turn.user && (s.asked === 'amount' || !together)) return s.asked === 'amount' || tool === 'invoice_draft' ? 'total' : 'ask';
    return together ? 'ask' : null;
  }

  private goodsOf(s: Session, turn: Turn, v: unknown): PricedGoods | null {
    const tok = amountToken(v);
    const lines = [...s.transcript.map((t) => t.user), turn.user];
    const at = tok ? lines.findLastIndex((line) => line.includes(tok)) : -1;
    if (!tok || at < 0) return null;
    const answer = at > 0 && at === lines.length - 1 && s.asked === 'amount';
    const goods = pricedGoods(lines[at]!, tok);
    return answer && goods && !counts(goods) ? pricedGoods(`${lines[at - 1]!} ${lines[at]!}`, tok) : goods;
  }

  private amountSaidFor(s: Session, turn: Turn, tok: string, cpId: string, recs: ReturnType<typeof ledgerRecords>): boolean {
    if (!/^\[AMT_\d+\]$/.test(tok)) return false;
    return this.linesFor(s, turn, cpId, recs).some((u) => u.includes(tok));
  }

  private amountOfOthersCardFix(s: Session, turn: Turn, v: unknown, cpId: string, recs: ReturnType<typeof ledgerRecords>): boolean {
    const tok = amountToken(v);
    const won = tok === null ? null : parseKrw(s.red.map.valueOf(tok) ?? '');
    const fixedOwn = won !== null && turn.ran.some((c) => c.tool === 'draft_edit' && this.cardCounterparty(s, turn, c.draft) === cpId && c.amount !== null && 'value' in c.amount && c.amount.value === won);
    if (fixedOwn) return saidNew(turn.user) && !saysSameMoney(turn.user);
    const fixesOther = tok !== null && turn.calls?.some((x) => {
      const a = x.arguments as Record<string, unknown>;
      const card = this.cardCounterparty(s, turn, String(a.draft));
      return card !== undefined && card !== cpId && [a.amount, a.unit_price].some((used) => amountToken(used) === tok);
    });
    if (!fixesOther) return false;
    const before = turn.user.split(tok).slice(0, -1).map((part) => saidCounterparties(s.red, part.slice(part.lastIndexOf('[AMT_') + 1), recs).flat());
    return before.every((ids) => ids.length > 0 && !ids.includes(cpId));
  }

  /** 마지막 카드 뒤로 사장님이 한 말 가운데 다른 거래처를 부르지 않은 말 */
  private linesFor(s: Session, turn: Turn, cpId: string, recs: ReturnType<typeof ledgerRecords>): string[] {
    const since = [...s.transcript.slice(s.transcript.findLastIndex((t) => t.invoiceCard) + 1).map((t) => t.user), turn.user];
    return since.filter((u) => {
      const ids = saidCounterparties(s.red, u, recs).flat();
      return !ids.length || ids.includes(cpId);
    });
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
      return rec?.startsWith('cp:') ? book.listed(rec.slice(3)) !== null : counterpartiesNamed(s.red.map.valueOf(tok)!, recs).length > 0;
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
    if (s && (s.profileId !== profileId || chatDayOf(s.lastAt) !== chatDayOf(t))) {
      this.maps.end(s.id);
      s = null;
    }
    if (s && t - s.lastAt > CHAT_SCOPE_IDLE_MS) s.scope.renew();
    if (!s) {
      const id = `chat_${randomUUID()}`;
      s = { id, profileId, red: this.maps.get(id, profileId), transcript: [], refs: new Set(), scope: new ChatScope((scopeId) => this.opts.model!.runToken(scopeId)), lastAt: t, turn: null, asked: null, askedNew: null, ackReply: false, ledgerAsked: true, askedFree: false, fixing: false, drafts: new Map(), dropped: new Map(), choices: [], denied: new Set(), picked: null };
      this.current = s;
    }
    s.lastAt = t;
    this.maps.get(s.id, profileId);
    this.watchDay();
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
