import { AMOUNT_MAX, askWithoutPick, CHAT_AGENT_ASK_TEXT, PHONE_NUMBER_TEXT, type AskChip, counterpartyChips, OFFICIAL_CONTACTS, type ContactField, amendCurrent, cleanItem, fillWithJosa, finalOf, fixJosa, koDate, monthOf, newestFirst, justIssued, JUST_ISSUED, periodLabel, periodMonths, SLOT_FIELDS, SLOT_PATHS, sumOf, supplyOfRow, tally, VAT_DATE_FIELDS, won, type CashField, type InfoField, type SummaryPeriod, type VatField, amendable, settleDay } from '@sax/chat-core';
import { calcAnywhere, calcParts, certDocOf, type CpInfoAbout, draftDate, issueDateRule, lineSupply, parseQuantity, saidNoSuchDate, TurnRecorder, INBOX_KINDS, type BackgroundJob, type BoardDone, type BoardLinks, type BoardRedo, type BoardRun, type BoardTabs, type CertCode, type ChatBoard, type InboxKind, type OpenSite, type SettingKey, type SettingValue } from '@sax/chat-core';
import { vatNet } from '@sax/engine/report';
import type { AgentReply, DomainCall, DraftExtra, DraftResultCard, FrameCardState, LeftOut, ReactionId, ReportResult, ReportWindow, RouteStep, ScreenFrame, ShownReply, ChatStartParams, StepParams, StepResult, ToolOutput, TurnEvent, Vat, VatDue } from '@sax/engine';
import { chatDayOf } from '@sax/redaction';
import { CHAT_ERROR_TEXT } from './chat-reply.ts';
import { g24DocOf, type BizState, type G24Doc } from './shell-model.ts';
import type { AgainDraft } from './board.ts';
import { dayRange, withoutText } from './report-pdf.ts';
import { amendSaidMoney, asksFix, heardFor, saysMany, saysWhy, amendStateText, type AmendSaid, type AmendSource, type WebBank } from '@sax/chat-core';

export type BankStart = { bank: WebBank | null } & ({ state: 'fetching'; accountId: string } | { state: 'connect'; banks: WebBank[] } | { state: 'unsupported' });
export type OpenScreen = Extract<DomainCall, { tool: 'open_screen' }>['screen'];
/** 대화에 붙일 [이동] 단추. site가 있으면 [브라우저]에 그곳을 연다 */
export type ScreenGo = { screen: OpenScreen; site?: OpenSite; query?: string };
/** 설정을 바꾼 결과: no_phone은 연결한 폰이 없다, refresh_manual은 새로 떼기를 켰으나 앱이 저절로 로그인할 수 없다 */
export type SettingResult = 'no_phone' | 'refresh_manual';
/** 홈택스 자료 받기: started는 시작했다, simple은 시작했고 간편인증 승인이 필요하다, running은 이미 받고 있다, setup은 처음 설정이 덜 됐다, screen은 인증서 비밀번호나 인증서가 없어 리포트 화면에서 받아야 한다 */
export type ReportSyncStart = 'started' | 'simple' | 'running' | 'busy' | 'setup' | 'screen';

type ToolNeed = NonNullable<ToolOutput['needs']>[number];
export type AgentAsk = NonNullable<AgentReply['ask']>;
/** 대화가 가리킬 수 있는 카드: 초안과, 승인 카드까지 왔지만 아직 승인하지 않은 건(취소하면 멈춘다). */
const OPEN_CARD = new Set(['draft', 'preparing', 'turn', 'waiting']);
const CARD_STATE: Record<string, FrameCardState> = { draft: 'draft', preparing: 'preparing', turn: 'turn', waiting: 'approval' };

export interface BoardFacts {
  payroll: boolean | null;
  running: BoardRun[];
  runningMore: boolean;
  background: BackgroundJob[];
  redo: BoardRedo[];
  inbox: InboxFacts | null;
  links: BoardLinks;
  done: BoardDone[];
  doneMore: boolean;
  tabs: BoardTabs;
}
/** count는 알림함 종류별 줄 수, again은 지난달처럼 발급할 거래처, docs는 발급 30일 지난 증명서, more는 again·docs에 다 싣지 못한 줄이 있다는 뜻 */
export interface InboxFacts {
  count: Record<InboxKind, number>;
  again: string[];
  docs: CertCode[];
  more: boolean;
}

export type AgentPhase = 'thinking' | 'reading' | 'drafting';

const TOKEN_RE = /\[[A-Z]+_\d+\]/;
const SLOT_RE = new RegExp(`\\{(r[1-9]\\d{0,5})\\.(${SLOT_PATHS.map((x) => x.replace('.', '\\.')).join('|')})\\}`, 'g');
const FRAME_MAX = 12;
export const AGENT_STEP_MAX = 6;

export const AGENT_SETUP_TEXT = '대화로 일을 맡기려면 내 사업장 정보가 먼저 있어야 해요. 설정 > 내 사업장에서 등록해 주세요.';
export const AGENT_CASH_MISSING_TEXT = '계좌 거래내역을 더 가져오면 그 값을 알려 드릴게요.';
export const AGENT_SLOT_MISSING_TEXT = '정확한 값은 아래 표에 있어요.';

export const AGENT_UNAVAILABLE_TEXT = '답을 받지 못했어요.';

export const AGENT_ERROR_TEXT: Record<string, { text: string; retry: boolean; relogin?: true }> = {
  ...CHAT_ERROR_TEXT,
  'chat.unavailable': { text: AGENT_UNAVAILABLE_TEXT, retry: true },
  'chat.bad_response': { text: AGENT_UNAVAILABLE_TEXT, retry: true },
  'chat.turn_limit': { text: '한 번에 하기엔 일이 많아요. 하나씩 나눠서 말씀해 주세요.', retry: false },
  'chat.bad_tool_output': { text: AGENT_UNAVAILABLE_TEXT, retry: true },
  bad_text: CHAT_ERROR_TEXT['chat.input_too_large'],
};

export interface DraftCard {
  runId: string;
  counterpartyId: string;
  amount: number | null;
  vat: Vat | null;
  item: string | null;
  status: string;
  /** 카드 묶음에서 화면에 적힌 줄 번호와 그 묶음의 줄 수. 열린 묶음이 둘이면 번호로 카드를 가릴 수 없어 쓰지 않는다 */
  row?: { batch: string; no: number; of: number };
}

export interface DraftExtraValues {
  writeDate?: string;
  quantity?: number;
  unitPrice?: number;
}
export type DraftPatch = { amount?: number; vat?: Vat; item?: string } & DraftExtraValues;

export interface AmendDraft {
  runId: string;
  counterpartyId: string;
  pressed?: true;
}

export interface AgentDrafts {
  list(): DraftCard[];
  setupMissing(): boolean;
  create(counterpartyId: string, amount: number, vat: Vat | null, item: string | null, extra?: DraftExtraValues): { runId: string; card?: DraftResultCard } | { setup: true } | { busy: 'running' | 'unsure' };
  update(runId: string, patch: DraftPatch): DraftResultCard | void;
  redraft(runId: string, patch: DraftPatch): { runId: string; card?: DraftResultCard; replaced?: boolean };
  /** 발급 전 카드를 취소한다. 승인 카드가 떠 있어도 승인 전이면 멈춘다. */
  discard(runId: string): void | Promise<void>;
  /** 수정세금계산서 카드(ADR-058). 사유 없이 당초분 후보와 말에서 읽은 값만 넘긴다. open이면 새 카드가 아니라 이미 열린 같은 계산서 카드에 더했다. */
  amend?(originals: AmendSource[], said: AmendSaid, named?: readonly string[]): { runId: string; open?: true } | { setup: true };
  /** 아직 [발급하기]를 누르지 않은 수정 카드들 */
  openAmends?(): AmendDraft[];
  /** 아직 [발급하기]를 누르지 않은 증명서 카드들. doc는 CERT_DOCS의 code */
  openCerts?(): Array<{ runId: string; doc: string }>;
  /** 그 카드에 새로 말한 값만 더한다 */
  /** 카드의 값이 말한 대로 바뀌었으면 true */
  amendSay?(runId: string, said: AmendSaid): boolean;
  /** 수정 발급 패키지(hometax.invoice.amend)를 이 PC가 받아 두었는지. 없으면 카드를 띄우지 않는다(발급하기에서야 실패하지 않게). */
  amendReady?(): boolean;
  /** 말한 금액에 부가세 말이 없을 때 볼 값(설정 > 일반 > 세금계산서 금액) */
  vatDefault?(): Vat;
  cert?(doc: string, purpose: string | null, said: string): { runId: string } | { setup: true } | { none: true } | { personalLogin: true } | { busy: 'running' | 'unsure' };
}

/** 발급 기록 한 줄에 붙는 수정 상태(ADR-058 결정 7). */
export interface IssuedAmend {
  cancelled: boolean;
  replaced: boolean;
  unconfirmed?: boolean;
  adjusted: { supply: number; tax: number };
}

export type MailState = 'sent' | 'none' | null;

export interface IssuedRow {
  counterpartyId: string | null;
  counterparty: string;
  date: string;
  total: number | null;
  approvalNo?: string | null;
  documentId?: string | null;
  mail?: MailState;
  /** 수정세금계산서에 쓰는 값(발급 기록에서만 온다). date는 발급한 날, issueDate는 작성일자. */
  issueDate?: string | null;
  supply?: number | null;
  tax?: number | null;
  item?: string | null;
  amend?: IssuedAmend | null;
  /** 수정분이면 당초분 승인번호(그 줄은 "수정분"으로 보인다). */
  amendOf?: string | null;
  /** 앱 밖(홈택스에서 직접, 종이)에서 낸 계산서라 장부에서 읽었다. 승인번호가 있으면 앱에서 고치고, 종이로 낸 것은 고치지 않는다 */
  outside?: true;
}
/** unconfirmed: 통장 기록 전에 쓴 계산서라 입금을 볼 수 없었다(못 받은 돈으로 세지 않는다) */
export type ReceivableRow = IssuedRow & { unconfirmed?: boolean };
/** complete가 false면 조건에 맞는 발급 기록이 더 있었으나 오래된 쪽을 덜었다(없으면 다 읽은 것) */
export type IssuedList = IssuedRow[] & { complete?: false };
type BookLine = { amount: number | null; partial: boolean };
/** 리포트의 그 기간 매출이나 매입 묶음(ADR-072): 합계와 갈래(세금계산서, 카드, 현금영수증 …) */
export interface InvoiceBook {
  total: BookLine;
  /** optional: 사장님이 넣은 달만 있는 갈래(현금 매출, 급여). 비어 있으면 없음이다 */
  parts: Array<{ name: string; line: BookLine; optional?: true }>;
}
/** line.amount가 null이면 그 기간 홈택스 목록을 아직 못 받았다. partial이면 받은 것만의 값이다 */
export interface InvoicePeriod {
  line: BookLine;
  rows: IssuedRow[];
  book?: InvoiceBook;
  without?: LeftOut | null;
  /** 마지막으로 홈택스 자료를 받은 시각 */
  asOf?: string | null;
}

export interface CashFlowValues {
  complete: boolean;
  through: string;
  in: number | null;
  out: number | null;
  net: number | null;
  balance: number | null;
  nextIn: number;
  nextOut: number;
}
export interface AgentCounterparty {
  id: string;
  name: string;
  item: string | null;
  bizNo?: string;
  remark?: string | null;
  email?: string | null;
  phone?: string | null;
  state?: BizState | null;
  checkedOn?: string | null;
}

export interface AgentChatPorts {
  step(p: StepParams): Promise<StepResult>;
  profileId(): string | null;
  drafts: AgentDrafts;
  issued(counterpartyId?: string): IssuedList | Promise<IssuedList>;
  receivables(): Promise<ReceivableRow[] | null>;
  payables(): Promise<ReceivableRow[] | null>;
  /** month가 든 기간의 세금계산서(홈택스 목록과 앱 발급을 합친 장부, 리포트와 같은 줄). 매출은 sale, 매입은 purchase. ofPartner면 거래처 하나를 물은 것이라 세금계산서만 본다 */
  invoices(kind: 'sale' | 'purchase', month: string, months: ReportWindow, ofPartner: boolean): Promise<InvoicePeriod>;
  cashFlow(month: string): Promise<CashFlowValues | null>;
  /** 다음에 낼 부가세 신고(리포트와 같은 장부) */
  vat(): Promise<VatDue>;
  counterparties(): AgentCounterparty[];
  setRemarks?(ids: string[], remark: string | null): Promise<void>;
  checkBiz?(ids: string[]): Promise<void>;
  /** 문서함 서류(세금계산서 빼고)의 ID, 이름, 발급일과 앱이 인쇄할 수 있는 파일인지 */
  documents?(): Promise<Array<{ id: string; name: string; code: CertCode | null; issuedOn: string | null; printable: boolean }>>;
  /** 그 기간(끝 달 YYYY-MM, 달 수) 리포트의 앞 기간 비교(리포트 화면과 같은 장부) */
  report?(month: string, months: ReportWindow): Promise<Pick<ReportResult, 'change' | 'prev'>>;
  /** 그달(YYYY-MM) 리포트 PDF를 만들어 다운로드에 두고 그 파일 이름과 쪽수를 준다. 못 만들면 null */
  reportPdf?(month: string): Promise<{ name: string; pages: number | null } | null>;
  /** 장부에 없는 사업자번호의 국세청 상태와 폐업일(YYYY-MM-DD). 조회하지 못했으면 null */
  bizStatus?(bizNo: string): Promise<{ state: Exclude<BizState, 'mismatch'>; closedOn: string | null } | null>;
  myBusiness?(): { name: string; email: string | null } | null;
  /** doc은 doc_refresh의 증명서 코드다 */
  setting?(key: SettingKey, value: SettingValue, doc?: CertCode): Promise<SettingResult | void>;
  reportSync?(): Promise<ReportSyncStart>;
  /** 이 턴의 답을 보인 뒤 이 PC를 잠근다 */
  lockAfterTurn?(): void;
  /** 그 거래처에 지난달 발급한 세금계산서 값(알림함 발급 제안과 같다). 없으면 none, 이번 달에 이미 발급했으면 this_month */
  again?(counterpartyId: string): Promise<AgainDraft | 'none' | 'this_month'>;
  /** 카드의 [다시 준비]와 같다: 멈춘 일을 같은 값으로 새 카드로 띄운다 */
  retry?(runId: string): Promise<{ runId: string; open: boolean } | 'not_redoable' | 'setup'>;
  /** 그 거래처의 아직 받지 못한 계산서에 받을 날을 적고 그 줄을 돌려준다. 계좌 연결 전이면 null */
  promise?(counterpartyId: string, on: string): Promise<ReceivableRow[] | null>;
  /** 입금 맞추기 카드의 받을 돈 한 건과 입금 줄. 계좌 연결 전이면 null, 그 거래처 받을 돈이 없으면 마지막으로 받은 것, 받은 적도 없으면 none */
  depositMatch?(counterpartyId: string, name: string): Promise<DepositMatch | DepositPaid | 'none' | null>;
  /** 인증 고르기 카드에 실을 것. 처음 설정을 마치지 않았으면 null */
  authChoices?(): Promise<AuthChoices | null>;
  /** 이 빌드와 계정에서 폰을 새로 연결할 수 있는지 */
  canPair?(): boolean;
  /** 이 PC에 PIN이 있어 바꿀 수 있는지 */
  canChangePin?(): boolean;
  bank?(bank: WebBank | null): Promise<BankStart>;
  today(): string;
  onProgress(phase: AgentPhase): void;
  route?(p: ChatStartParams): Promise<RouteStep>;
  board?(): Promise<BoardFacts>;
  /** 진행 중인 일을 멈추고 그 결과를 status 하나로 돌려준다. ids가 all이면 지금 도는 일 전부다 */
  stopTasks?(ids: string[] | 'all'): Promise<ToolOutput['status']>;
  onReaction?(reaction: ReactionId): void;
  onEvent?(e: TurnEvent): void;
  newId?(): string;
  now?: () => number;
}

type ResultKind = 'sales' | 'purchases' | 'history' | 'receivables' | 'payables' | 'cash_flow' | 'vat' | 'contact' | 'info' | 'inbox' | 'documents' | 'promised' | 'card';
interface TableRow {
  date: string;
  counterparty: string;
  total: number | null;
  approvalNo: string | null;
  documentId: string | null;
  mail: MailState;
  /** 수정세금계산서 상태 한 마디(취소됨, 고침, 줄임). 없으면 칸이 없다. */
  amend?: string;
}
/** sources: 합계를 이룬 갈래(매출·매입 답). 있으면 행 대신 이것을 보이고, month로 그달 리포트를 연다. asOf는 마지막으로 홈택스 자료를 받은 시각 */
type TableSource = { name: string; amount: number | null };
/**
 * 입금 맞추기 카드의 값. accept는 앱이 맞을 법하다고 본 입금이 함께 갚는 받을 돈(bank.accept로 붙인다), null이면 bank.attach로 이 건에만 붙인다.
 * full은 그 입금을 붙이면 이 건을 다 받는지다
 */
export interface DepositMatch {
  receivableId: string;
  writtenOn: string;
  total: number;
  remaining: number;
  deposits: Array<{ txnId: string; day: string; payer: string | null; account: string | null; amount: number; accept: { ids: string[]; closeFee: boolean } | null; full: boolean }>;
}
/** 인증 고르기 카드: 이 PC의 쓸 수 있는 인증서와 지금 고른 것(간편인증이면 simple) */
export interface AuthCert {
  id: string;
  owner: string;
  kind: 'corp' | 'personal' | null;
  expiresOn: string;
}
export interface AuthChoices {
  auth: 'cert' | 'simple' | null;
  pick: string | null;
  certs: AuthCert[];
}
export type DepositPaid = { receivedOn: string };
/** 대화 안 카드(ADR-097 결정 11). cp_add의 state는 국세청 조회 값, 조회하지 못했으면 null */
type ChatCardShow =
  | { type: 'doc'; id: string; name: string; issuedOn: string | null; print: boolean; confirm: boolean }
  | { type: 'report'; name: string; month: string; pages: number | null }
  | { type: 'cp_add'; name: string; bizNo: string; state: Exclude<BizState, 'unregistered' | 'mismatch'> | null; closedOn: string | null }
  | { type: 'email'; target: 'cp' | 'me'; id: string | null; name: string; now: string | null; next: string | null }
  | ({ type: 'deposit'; name: string } & DepositMatch)
  | ({ type: 'auth' } & AuthChoices)
  | ({ type: 'cert_pw' } & Pick<AuthCert, 'owner' | 'kind'>)
  | { type: 'phone' }
  | { type: 'pin' }
  | { type: 'feedback'; note: string };
type AgentShow = { type: 'card'; runId: string } | ChatCardShow | { type: 'g24'; doc: G24Doc } | ({ type: 'screen' } & ScreenGo) | ({ type: 'bank' } & Exclude<BankStart, { state: 'unsupported' }>) | { type: 'table'; table: ResultKind; title: string; rows: TableRow[]; sources?: TableSource[]; month?: string; asOf?: string | null };
export type AgentTurnResult =
  | { kind: 'agent'; text: string; show: AgentShow[]; ask: null | { kind: AgentAsk; chips: AskChip[]; noAdd?: true }; filtered: AgentReply['filtered']; setup?: true; unknown?: { name: string } }
  | { kind: 'unavailable'; code: string; text: string; retry: boolean; relogin?: true; cause?: string }
  | { kind: 'reaction'; reaction: ReactionId };

interface Result {
  kind: ResultKind;
  title: string;
  rows: IssuedRow[];
  cash?: CashFlowValues;
  book?: InvoiceBook;
  vat?: Record<VatField, string | number | null>;
  sources?: { list: TableSource[]; month: string; asOf: string | null };
  rowsUnknown?: true;
  without?: LeftOut;
  compareTo?: number | null;
  trend?: string | null;
  contact?: Record<ContactField, string>;
  info?: Partial<Record<InfoField, string>>;
  inbox?: Record<InboxKind, number>;
}
const TABLE_KINDS: ReadonlySet<ResultKind> = new Set(['sales', 'purchases', 'history', 'receivables', 'payables', 'info', 'documents', 'promised', 'card']);
const CASH_KEY: Record<CashField, Exclude<keyof CashFlowValues, 'complete'>> = { in: 'in', out: 'out', net: 'net', balance: 'balance', next_in: 'nextIn', next_out: 'nextOut' };

interface Session {
  profileId: string;
  lastAt: number;
  results: Map<string, Result>;
  refOfRun: Map<string, string>;
  runOfRef: Map<string, string>;
  said?: string;
  /** 바로 앞 말에 어느 거래처인지 되물었으면 그 말과 보인 거래처들. 고른 답에는 사유와 장 수가 없어 그 말에서 읽는다 */
  cpAsk?: { said: string; ids: string[] };
  g24: G24Doc[];
  screens: ScreenGo[];
  replacing: Set<string>;
  chatCards: ChatCardShow[];
  banks: Array<Exclude<BankStart, { state: 'unsupported' }>>;
  /** 이번 말로 다시 쓴 수정 카드. 대화 끝으로 옮겨 보인다 */
  raised: Set<string>;
  issuedAt: Map<string, string>;
}

const docNamed = (doc: string | null) => {
  const want = doc === null ? null : certDocOf(doc);
  return (d: { name: string; code: CertCode | null }) => doc === null || (want ? d.code === want.code : d.name.includes(doc));
};

const FUTURE_DATE_SAID = /(?:다음\s?달|담달|내달|다음\s?주|내년|다음\s?해)\s*(?:\d{1,2}\s*일|말일?|초|중순|말경)|(?:^|[^가-힣])(?:내일|모레)\s*(?:날짜|자|일자)/u;

const TOOL_PHASE: Record<DomainCall['tool'], Exclude<AgentPhase, 'thinking'>> = {
  sales_summary: 'reading',
  purchase_summary: 'reading',
  invoice_history: 'reading',
  receivables: 'reading',
  payables: 'reading',
  cash_flow: 'reading',
  vat_summary: 'reading',
  invoice_draft: 'drafting',
  invoice_again: 'drafting',
  task_retry: 'drafting',
  draft_edit: 'drafting',
  draft_discard: 'drafting',
  invoice_amend: 'drafting',
  open_screen: 'reading',
  open_site: 'reading',
  bank_fetch: 'reading',
  cert_draft: 'drafting',
  official_contact: 'reading',
  counterparty_info: 'reading',
  counterparty_remark_set: 'drafting',
  documents: 'reading',
  setting_set: 'drafting',
  expected_date_set: 'drafting',
  task_stop: 'drafting',
  report_sync: 'drafting',
  lock_now: 'drafting',
  card: 'reading',
};

const NAMES_SHOWN = 3;
const namesOf = (cps: AgentCounterparty[]): string => cps.slice(0, NAMES_SHOWN).map((c) => c.name).join(', ') + (cps.length > NAMES_SHOWN ? ` 외 ${cps.length - NAMES_SHOWN}곳` : '');
const STATE_STATUS: Record<BizState, ToolOutput['status']> = { active: 'cp_active', paused: 'cp_paused', closed: 'cp_closed', unregistered: 'cp_unregistered', mismatch: 'cp_mismatch' };
const STOPPED: ReadonlySet<BizState> = new Set(['paused', 'closed', 'unregistered']);
type CpInfo = { status: ToolOutput['status']; rows: AgentCounterparty[] | null; info?: Partial<Record<InfoField, string>> };
const out = (status: ToolOutput['status'], ref: string | null = null, needs: ToolNeed[] | null = null): ToolOutput => ({ ref, status, fields: null, needs });
const wholeWon = (n: number) => Number.isSafeInteger(n) && n > 0;

const compareText = (total: number | null, said: number | null): string | null => {
  if (total === null || said === null) return null;
  if (total === said) return '말씀하신 금액과 같아요';
  return `말씀하신 ${won(said)}보다 ${won(Math.abs(total - said))} ${total > said ? '많아요' : '적어요'}`;
};

const PERIOD_WINDOW: Record<SummaryPeriod, ReportWindow> = { month: 1, quarter: 3, year: 12 };

const trendText = (today: string, call: { monthOffset: number; period: SummaryPeriod }, sale: boolean, r: Pick<ReportResult, 'change' | 'prev'>): string => {
  const n = PERIOD_WINDOW[call.period];
  const label = periodLabel(periodMonths(today, call.monthOffset - n, call.period), call.period);
  const same = r.prev.sameDays;
  const than = !same ? label : n === 1 ? `${label} ${dayRange(same)}` : `${label} 같은 날`;
  const change = sale ? r.change.sales : r.change.purchase;
  if (!change) return `비교할 ${label} 자료가 없어요`;
  const cardless = r.prev.cardless[sale ? 'sales' : 'purchase'] ? '카드 빼고 ' : '';
  if (!change.diff) return `${cardless}${than}${fixJosa(than, '과')} 같아요`;
  return `${cardless}${than}보다 ${won(Math.abs(change.diff))} ${change.diff > 0 ? '많아요' : '적어요'}`;
};

export const tableRow = (x: IssuedRow): TableRow => {
  const amend = x.amendOf ? '수정분' : amendStateText(x.amend);
  return { date: x.date, counterparty: x.counterparty, total: x.total, approvalNo: x.approvalNo ?? null, documentId: x.documentId ?? null, mail: x.mail ?? null, ...(amend ? { amend } : {}) };
};

export class AgentChat {
  private readonly ports: AgentChatPorts;
  private session: Session | null = null;
  private seq = 0;
  private turns = 0;

  constructor(ports: AgentChatPorts) {
    this.ports = ports;
  }

  private now(): number {
    return this.ports.now?.() ?? Date.now();
  }

  async turn(text: string, counterpartyId: string | null = null): Promise<AgentTurnResult> {
    const profileId = this.ports.profileId();
    if (!profileId) return { kind: 'agent', text: AGENT_SETUP_TEXT, show: [], ask: null, filtered: null, setup: true };
    const s = this.open(profileId);
    s.said = text;
    s.g24 = [];
    s.screens = [];
    s.replacing = new Set();
    s.chatCards = [];
    s.banks = [];
    const created: string[] = [];
    this.ports.onProgress('thinking');
    const n = ++this.turns;
    const id = () => this.ports.newId?.() ?? `t${this.now().toString(36)}${n}`;
    const rec = new TurnRecorder(id(), () => this.now(), this.ports.onEvent);
    const msgId = id();
    rec.emit({ type: 'turn.start', device: 'pc', msgId });
    const end = (r: AgentTurnResult): AgentTurnResult => {
      rec.emit(r.kind === 'unavailable' ? { type: 'turn.end', status: 'failed', code: r.code } : { type: 'turn.end', status: 'completed' });
      return r;
    };
    const board = await this.board(s);
    if (this.ports.route) {
      let route: RouteStep | null = null;
      try {
        s.lastAt = this.now();
        route = await this.ports.route({ text, frame: this.frame(s), profileId, ...(board ? { board } : {}) });
        s.lastAt = this.now();
      } catch (e) {
        const err = e as { code?: unknown; message?: unknown } | null;
        const code = [err?.code, err?.message].find((c): c is string => typeof c === 'string' && Object.hasOwn(AGENT_ERROR_TEXT, c));
        if (code === 'chat.secret_rejected' || code === 'bad_text' || code === 'chat.input_too_large') return end({ kind: 'unavailable', code, ...AGENT_ERROR_TEXT[code]! });
      }
      if (route) {
        rec.emit({ type: 'route', act: route.act, domain: route.domain, mode: route.mode, band: route.band, unsure: route.unsure, failed: route.failed });
        if (route.reaction && (route.mode !== 'answer' || route.capped)) {
          rec.emit({ type: 'reaction', msgId, reaction: route.reaction });
          this.ports.onReaction?.(route.reaction);
        }
        if (route.mode === 'reaction_only' && route.reaction) {
          rec.emit({ type: 'path', path: 'reaction', tools: [] });
          return end({ kind: 'reaction', reaction: route.reaction });
        }
      }
    }
    rec.emit({ type: 'path', path: 'tools', tools: [] });
    return end(await this.loop(s, { text, ...(counterpartyId ? { counterpartyId } : {}) }, profileId, created, rec, board));
  }

  private async board(s: Session): Promise<ChatBoard | undefined> {
    const facts = await this.ports.board?.();
    if (!facts) return undefined;
    let inbox: ChatBoard['inbox'] = null;
    const kinds = facts.inbox ? INBOX_KINDS.filter((k) => facts.inbox!.count[k] > 0) : [];
    if (facts.inbox && kinds.length) {
      const ref = this.ref('r');
      s.results.set(ref, { kind: 'inbox', title: '알림함', rows: [], inbox: facts.inbox.count });
      inbox = { ref, kinds, again: facts.inbox.again, docs: facts.inbox.docs, more: facts.inbox.more };
    } else if (facts.inbox) inbox = 'empty';
    return { payroll: facts.payroll, running: facts.running, runningMore: facts.runningMore, background: facts.background, redo: facts.redo, inbox, links: facts.links, done: facts.done, doneMore: facts.doneMore, tabs: facts.tabs };
  }

  private async loop(s: Session, said: { text: string; counterpartyId?: string }, profileId: string, created: string[], rec: TurnRecorder, board: ChatBoard | undefined): Promise<AgentTurnResult> {
    let phase: AgentPhase = 'thinking';
    let setup = false;
    try {
      let steps = 0;
      const step = async (p: StepParams) => {
        if (++steps > AGENT_STEP_MAX) throw new Error('chat.turn_limit');
        s.lastAt = this.now();
        const r = await this.ports.step(p);
        s.lastAt = this.now();
        return r;
      };
      let r = await step({ start: { ...said, frame: this.frame(s), profileId, ...(board ? { board } : {}) } });
      while (r.kind === 'tools') {
        const outputs: Extract<StepParams, { continue: unknown }>['continue']['outputs'] = [];
        for (const { callId, ...call } of r.calls) {
          if (TOOL_PHASE[call.tool] !== phase) this.ports.onProgress((phase = TOOL_PHASE[call.tool]));
          rec.emit({ type: 'tool.start', tool: call.tool, args: {} });
          const { card, ...output } = await this.exec(s, call, created);
          rec.emit({ type: 'tool.end', tool: call.tool, status: output.status, ref: output.ref, runId: null });
          if (output.status === 'setup_missing') setup = true;
          outputs.push({ callId, output, ...(card ? { card } : {}) });
        }
        r = await step({ continue: { outputs } });
      }
      const shown = this.shown(s, r.reply, created);
      s.cpAsk = shown.kind === 'agent' && shown.ask?.kind === 'counterparty' ? { said: said.text, ids: shown.ask.chips.flatMap((c) => (c.counterpartyId ? [c.counterpartyId] : [])) } : undefined;
      return setup && shown.kind === 'agent' ? { ...shown, setup: true } : shown;
    } catch (e) {
      const err = e as { code?: unknown; message?: unknown } | null;
      const code = [err?.code, err?.message].find((c): c is string => typeof c === 'string' && Object.hasOwn(AGENT_ERROR_TEXT, c)) ?? 'chat.unavailable';
      for (const runId of created) if (!s.replacing.has(runId)) await this.ports.drafts.discard(runId);
      const raw = [err?.code, err?.message].find((c): c is string => typeof c === 'string') ?? 'unknown';
      return { kind: 'unavailable', code, ...AGENT_ERROR_TEXT[code]!, ...(code === 'chat.unavailable' ? { cause: raw.replace(/[^\w.:-]/g, '_').slice(0, 80) } : {}) };
    }
  }

  private open(profileId: string): Session {
    const t = this.now();
    const s = this.session;
    if (s && s.profileId === profileId && chatDayOf(s.lastAt) === chatDayOf(t)) return s;
    this.session = { profileId, lastAt: t, results: new Map(), refOfRun: new Map(), runOfRef: new Map(), g24: [], screens: [], replacing: new Set(), chatCards: [], banks: [], raised: new Set(), issuedAt: new Map() };
    return this.session;
  }

  private ref(kind: 'r' | 'd'): string {
    return `${kind}${++this.seq}`;
  }

  private cardRef(s: Session, runId: string): string {
    let ref = s.refOfRun.get(runId);
    if (!ref) {
      ref = this.ref('d');
      s.refOfRun.set(runId, ref);
      s.runOfRef.set(ref, runId);
    }
    return ref;
  }

  private openCards(book: AgentCounterparty[]): Array<DraftCard & { name: string }> {
    const names = new Map(book.map((c) => [c.id, c.name]));
    const open = this.ports.drafts
      .list()
      .filter((d) => OPEN_CARD.has(d.status) && names.has(d.counterpartyId))
      .slice(-FRAME_MAX);
    const oneBatch = new Set(open.flatMap((d) => d.row?.batch ?? [])).size === 1;
    return open.map(({ row, ...d }) => ({ ...d, ...(oneBatch && row ? { row } : {}), name: names.get(d.counterpartyId)! }));
  }

  private openAmends(book: AgentCounterparty[]): AmendDraft[] {
    return (this.ports.drafts.openAmends?.() ?? []).filter((d) => book.some((c) => c.id === d.counterpartyId)).slice(-FRAME_MAX);
  }

  private frame(s: Session): ScreenFrame {
    const book = this.ports.counterparties();
    const amends = this.openAmends(book).map((d) => ({ ref: this.cardRef(s, d.runId), counterpartyId: d.counterpartyId }));
    const certs = (this.ports.drafts.openCerts?.() ?? []).slice(-FRAME_MAX).map((d) => ({ ref: this.cardRef(s, d.runId), doc: d.doc }));
    const open = this.openCards(book);
    return { ...(amends.length ? { amends } : {}), ...(certs.length ? { certs } : {}), cards: open.map((d) => ({ ref: this.cardRef(s, d.runId), counterpartyId: d.counterpartyId, amount: d.amount !== null, won: d.amount, ...(d.row ? { row: d.row.no } : {}), vat: d.vat, item: !!d.item, state: CARD_STATE[d.status]! })) };
  }

  private async checkedToday(cps: AgentCounterparty[]): Promise<AgentCounterparty[]> {
    const today = this.ports.today();
    const stale = cps.filter((c) => c.checkedOn !== today).map((c) => c.id);
    if (!stale.length || !this.ports.checkBiz) return this.ports.counterparties();
    await this.ports.checkBiz(stale);
    return this.ports.counterparties();
  }

  private cpInfo(c: AgentCounterparty, about: CpInfoAbout): CpInfo {
    const rows = [c];
    if (about === 'email') return c.email ? { status: 'email_shown', rows, info: { email: c.email } } : { status: 'email_none', rows };
    if (about === 'remark') return c.remark ? { status: 'remark_shown', rows, info: { text: `"${c.remark}"` } } : { status: 'remark_none', rows };
    if (about === 'phone') return c.phone ? { status: 'phone_shown', rows, info: { phone: c.phone } } : { status: 'phone_none', rows };
    return c.state && c.checkedOn ? { status: STATE_STATUS[c.state], rows, info: { checked: koDate(c.checkedOn, this.ports.today()) } } : { status: 'cp_unchecked', rows };
  }

  private cpsInfo(book: AgentCounterparty[], about: CpInfoAbout): CpInfo {
    const listed = (status: ToolOutput['status'], cps: AgentCounterparty[], none: ToolOutput['status']): CpInfo => (cps.length ? { status, rows: cps, info: { names: namesOf(cps) } } : { status: none, rows: null });
    if (about === 'remark') return listed('remarks_listed', book.filter((c) => c.remark), 'remark_none');
    if (about === 'email') return listed('emails_missing_listed', book.filter((c) => !c.email), 'emails_all_set');
    if (about === 'phone') return listed('phones_missing_listed', book.filter((c) => !c.phone), 'phones_all_set');
    const unknown = book.filter((c) => !c.state || c.state === 'mismatch').length;
    if (unknown === book.length) return { status: 'cps_unchecked', rows: null };
    const stopped = book.filter((c) => c.state && STOPPED.has(c.state));
    return { status: stopped.length ? 'cps_closed_listed' : 'cps_closed_none', rows: stopped, info: { names: namesOf(stopped), text: unknown ? ` 아직 확인하지 못한 곳이 ${unknown}곳 있어요.` : '' } };
  }

  private remember(s: Session, r: Result): ToolOutput {
    if (!r.rows.length) return out('empty');
    const ref = this.ref('r');
    s.results.set(ref, r);
    return { ref, status: 'ok', fields: [...SLOT_FIELDS], needs: null };
  }

  private async exec(s: Session, call: DomainCall, created: string[]): Promise<ToolOutput & { card?: DraftResultCard }> {
    const book = this.ports.counterparties();
    const cpOf = (id: string | null) => (id === null ? null : book.find((c) => c.id === id));
    switch (call.tool) {
      case 'sales_summary':
      case 'purchase_summary': {
        const sale = call.tool === 'sales_summary';
        const months = periodMonths(this.ports.today(), call.monthOffset, call.period);
        const month = months.at(-1)!;
        const cp = cpOf(call.counterpartyId);
        if (cp === undefined) return out('unknown_counterparty');
        const got = await this.ports.invoices(sale ? 'sale' : 'purchase', month, PERIOD_WINDOW[call.period], cp !== null);
        const without = got.without ?? undefined;
        const label = `${periodLabel(months, call.period)} ${sale ? '매출' : '매입'}${without ? `(${withoutText(without)})` : ''}`;
        if (cp) {
          if (got.line.amount === null) return out('not_received');
          const cut = got.line.partial || !!without;
          const rows = newestFirst(got.rows.filter((x) => x.counterpartyId === cp.id || (x.counterpartyId === null && x.counterparty === cp.name)));
          if (!rows.length) return out(cut ? 'partial' : 'empty');
          const o = this.remember(s, { kind: sale ? 'sales' : 'purchases', title: `${cp.name} ${label} ${tally(rows)}`, rows, without });
          return cut ? { ...o, status: 'partial' } : o;
        }
        const book = got.book;
        // 장부가 있으면 세금계산서 목록을 못 받았어도 카드, 현금영수증 매출로 답한다. 장부 전체를 모를 때만 not_received다
        const total = book ? book.total.amount : got.line.amount;
        if (total === null) return out('not_received');
        const rows = newestFirst(got.rows);
        if (!book) {
          const o = this.remember(s, { kind: sale ? 'sales' : 'purchases', title: `${label} ${tally(rows)}`, rows });
          return got.line.partial && o.status === 'ok' ? { ...o, status: 'partial' } : o;
        }
        if (!rows.length && !total) return out(without ? 'partial' : 'empty');
        // 0인 갈래는 빼고, 아직 못 받은 갈래는 "확인 못 함" 줄로 남긴다(사장님이 넣는 현금 매출, 급여는 비면 뺀다)
        const list = book.parts.flatMap(({ name, line, optional }) =>
          line.amount === 0 || (line.amount === null && optional) ? [] : [{ name: name === '세금계산서' && line.amount !== null ? `세금계산서 ${rows.length}건` : name, amount: line.amount }]);
        const trend = without ? `비교할 ${without.name} 자료가 없어요` : call.compareTo === null && this.ports.report ? trendText(this.ports.today(), call, sale, await this.ports.report(month, PERIOD_WINDOW[call.period])) : null;
        const ref = this.ref('r');
        s.results.set(ref, { kind: sale ? 'sales' : 'purchases', title: `${label} ${won(total)}${book.total.partial ? '(확인된 것만)' : ''}`, rows, without, book, sources: { list, month, asOf: got.asOf ?? null }, ...(got.line.amount === null ? { rowsUnknown: true as const } : {}), compareTo: without ? null : call.compareTo, trend });
        return { ref, status: book.total.partial || got.line.partial || without ? 'partial' : 'ok', fields: [...SLOT_FIELDS], needs: null };
      }
      case 'official_contact': {
        const ref = this.ref('r');
        s.results.set(ref, { kind: 'contact', title: OFFICIAL_CONTACTS[call.org].name, rows: [], contact: OFFICIAL_CONTACTS[call.org] });
        return { ref, status: 'ok', fields: null, needs: null };
      }
      case 'vat_summary': {
        const v = await this.ports.vat();
        const ref = this.ref('r');
        if (v.regime !== 'general') {
          const title = v.regime === 'exempt' ? '면세사업자는 부가세 신고가 없어요.' : `간이과세자 ${v.final ? '부가세' : '상반기분'} 신고는 ${koDate(v.deadline, this.ports.today())}까지예요.`;
          s.results.set(ref, { kind: 'vat', title, rows: [], ...(v.regime === 'exempt' ? {} : { vat: { deadline: v.deadline, from: v.from, to: v.through, sale: null, purchase: null, due: null } }) });
          return { ref, status: v.regime === 'exempt' ? 'exempt_business' : 'simple_taxpayer', fields: null, needs: null };
        }
        const due = vatNet(v);
        const md = (d: string) => koDate(d, this.ports.today());
        const line = (counterparty: string, total: number | null): IssuedRow => ({ counterpartyId: null, counterparty, date: '', total });
        const upTo = (d: string | null) => (d && d < v.through ? `, ${md(d)}까지` : '');
        const shown = (x: number | null) => x !== 0;
        const rows = [
          line('매출 세액(세금계산서)', v.sale),
          ...(shown(v.cardSales) ? [line(`매출 세액(카드 매출${upTo(v.cardSalesThrough)}, 어림)`, v.cardSales)] : []),
          ...(shown(v.cashReceiptsIn) ? [line(`매출 세액(현금영수증${upTo(v.cashReceiptsInThrough)})`, v.cashReceiptsIn)] : []),
          ...(v.cashSales ? [line('매출 세액(현금 매출, 어림)', v.cashSales)] : []),
          line('매입 세액(세금계산서)', v.purchase),
          line(`매입 세액(사업용 카드${upTo(v.cardThrough)}, 공제분)`, v.card),
          line(`매입 세액(현금영수증${upTo(v.cashReceiptsThrough)}, 공제분)`, v.cashReceipts),
          ...(v.prepaid ? [line('예정고지로 낸 세액', null)] : []),
          line(due !== null && due < 0 ? '어림 돌려받을 세액' : '어림 낼 세액', due === null ? null : Math.abs(due)),
        ];
        const title = `${v.from.slice(0, 4)}년 ${v.half}기 ${v.final ? '확정' : '예정'} 부가세, 신고와 납부 기한 ${md(v.deadline)}(${md(v.from)}부터 ${md(v.through)}까지 받은 자료로 어림)`;
        s.results.set(ref, { kind: 'vat', title, rows, vat: { deadline: v.deadline, from: v.from, to: v.through, sale: v.sale, purchase: v.purchase, due: due === null ? null : Math.abs(due) } });
        const status = v.sale === null && v.purchase === null ? 'not_received' : due === null ? 'partial' : due < 0 ? 'refund' : 'ok';
        return { ref, status, fields: null, needs: null };
      }
      case 'invoice_history':
      case 'receivables':
      case 'payables': {
        const cp = cpOf(call.counterpartyId);
        if (cp === undefined) return out('unknown_counterparty');
        const all = call.tool === 'receivables' ? await this.ports.receivables() : call.tool === 'payables' ? await this.ports.payables() : await this.ports.issued(cp?.id);
        if (!all) return out('not_set_up');
        const cut = call.tool === 'invoice_history' && (all as IssuedList).complete === false;
        const listed = newestFirst(cp ? all.filter((x) => x.counterpartyId === cp.id || (x.counterpartyId === null && x.counterparty === cp.name)) : all);
        // 통장 기록 전이라 입금을 볼 수 없던 건은 받을 돈, 낼 돈 결과에 넣지 않고 partial로 알린다(데이터 검증 F16)
        const rows = listed.filter((x) => !(x as ReceivableRow).unconfirmed);
        const unsure = listed.length - rows.length;
        if (!rows.length && (unsure || cut)) return out('partial');
        const name = cp ? `${cp.name} ` : '';
        const skip = unsure ? `, 통장 기록 전이라 모르는 ${unsure}건 빼고` : '';
        const title = call.tool === 'receivables' ? `${name}못 받은 돈 ${tally(rows)}${skip}` : call.tool === 'payables' ? `${name}안 낸 돈 ${tally(rows)}${skip}` : `${name}발급 기록 ${tally(rows)}${cut ? '(확인된 것만)' : ''}`;
        const o = this.remember(s, { kind: call.tool === 'invoice_history' ? 'history' : call.tool, title, rows });
        return (unsure || cut) && o.status === 'ok' ? { ...o, status: 'partial' } : o;
      }
      case 'cash_flow': {
        const month = monthOf(this.ports.today(), call.monthOffset);
        const cash = await this.ports.cashFlow(month);
        if (!cash) return out('not_set_up');
        const ref = this.ref('r');
        const today = this.ports.today();
        const line = (counterparty: string, total: number | null, date: string): IssuedRow => ({ counterpartyId: null, counterparty, date, total });
        const rows = [
          line('들어온 돈', cash.in, cash.through),
          line('나간 돈', cash.out, cash.through),
          line('차이', cash.net, cash.through),
          line('지금 잔액', cash.balance, today),
          line('앞으로 한 달 받을 돈', cash.nextIn, today),
          line('앞으로 한 달 낼 돈', cash.nextOut, today),
        ];
        s.results.set(ref, { kind: 'cash_flow', title: `${Number(month.slice(5))}월 돈 흐름${cash.complete ? '' : '(일부 계좌 거래내역이 모자라 확인된 것만)'}`, rows, cash });
        return { ref, status: cash.complete ? 'ok' : 'partial', fields: null, needs: null };
      }
      case 'invoice_draft': {
        const cp = cpOf(call.counterpartyId);
        if (!cp) return out('unknown_counterparty');
        if (this.ports.drafts.setupMissing()) return out('setup_missing');
        const issued = call.sameMonthOk ? await this.issuedMark(cp.id) : null;
        const allowed = issued !== null && (!call.restored || s.issuedAt.get(cp.id) === issued);
        if (!allowed && this.ports.again && (await this.ports.again(cp.id)) === 'this_month') return out('issued_this_month');
        const ex = this.extra(s, call);
        if (ex.date === 'none' || ex.date === 'future' || ex.date === 'closed') return out(ex.date === 'none' ? 'date_invalid' : ex.date === 'future' ? 'date_future' : 'date_closed');
        const amount = ex.line ? (ex.line === 'bad' ? null : { value: ex.line.supply, vat: ex.line.vat }) : this.amount(s, call.amount);
        if (amount && amount.value > AMOUNT_MAX) return out('amount_too_large');
        const item = call.item === null ? null : cleanItem(call.item);
        const needs: ToolNeed[] = [...(amount ? [] : ['amount' as const]), ...(item || cleanItem(cp.item ?? '') ? [] : ['item' as const]), ...(ex.date === 'bad' ? ['date' as const] : [])];
        if (needs.length) return out('needs_input', null, needs);
        const r = this.ports.drafts.create(cp.id, amount!.value, amount!.vat ?? call.vat, item, {
          ...(ex.date && ex.date !== this.ports.today() ? { writeDate: ex.date as string } : {}),
          ...(ex.line && ex.line !== 'bad' ? { quantity: ex.line.quantity, unitPrice: ex.line.unitPrice } : {}),
        });
        if ('setup' in r) return out('setup_missing');
        if ('busy' in r) return out(r.busy === 'running' ? 'already_running' : 'already_unsure');
        created.push(r.runId);
        if (issued !== null) s.issuedAt.set(cp.id, issued);
        return { ...out('card_shown', this.cardRef(s, r.runId)), card: r.card };
      }
      case 'invoice_again': {
        const cp = cpOf(call.counterpartyId);
        if (!cp) return out('unknown_counterparty');
        if (!this.ports.again) return out('not_set_up');
        if (this.ports.drafts.setupMissing()) return out('setup_missing');
        const open = this.ports.drafts.list().find((d) => d.counterpartyId === cp.id && OPEN_CARD.has(d.status));
        if (open) return out('card_open', this.cardRef(s, open.runId));
        const last = await this.ports.again(cp.id);
        if (last === 'none' || last === 'this_month') return out(last === 'none' ? 'no_last_month' : 'issued_this_month');
        const { date } = this.extra(s, { tool: 'invoice_draft', counterpartyId: cp.id, amount: null, vat: null, item: null, sameMonthOk: false, ...(call.date ? { date: call.date } : {}) });
        if (date === 'none' || date === 'future' || date === 'closed') return out(date === 'none' ? 'date_invalid' : date === 'future' ? 'date_future' : 'date_closed');
        if (date === 'bad') return out('needs_input', null, ['date']);
        const r = this.ports.drafts.create(cp.id, last.amount, last.vat, last.item, date && date !== this.ports.today() ? { writeDate: date } : {});
        if ('setup' in r) return out('setup_missing');
        if ('busy' in r) return out(r.busy === 'running' ? 'already_running' : 'already_unsure');
        created.push(r.runId);
        return { ...out('card_shown', this.cardRef(s, r.runId)), card: r.card };
      }
      case 'task_retry': {
        const r = (await this.ports.retry?.(call.id)) ?? 'not_redoable';
        if (r === 'setup' || r === 'not_redoable') return out(r === 'setup' ? 'setup_missing' : 'not_redoable');
        if (!r.open) created.push(r.runId);
        return out('task_retried', this.cardRef(s, r.runId));
      }
      case 'invoice_amend':
        return this.amend(s, call, created);
      case 'counterparty_info': {
        const one = cpOf(call.counterpartyId);
        if (one === undefined) return out('unknown_counterparty');
        if (!one && !book.length) return out('empty');
        const now = call.about === 'status' ? await this.checkedToday(one ? [one] : book) : book;
        const told = one ? this.cpInfo(now.find((c) => c.id === one.id) ?? one, call.about) : this.cpsInfo(now, call.about);
        if (!told.rows) return out(told.status);
        const ref = this.ref('r');
        s.results.set(ref, { kind: 'info', title: '', rows: told.rows.map((c) => ({ counterpartyId: c.id, counterparty: c.name, date: '', total: null })), info: told.info });
        return { ref, status: told.status, fields: null, needs: null };
      }
      case 'counterparty_remark_set': {
        if (!this.ports.setRemarks) return out('not_set_up');
        const targets = call.scope === 'all' && call.remark ? book : call.scope === 'listed' ? call.counterpartyIds.map((id) => cpOf(id)) : book.filter((c) => c.remark);
        if (targets.some((c) => !c)) return out('unknown_counterparty');
        if (!targets.length) return out(call.remark ? 'empty' : 'remark_none');
        const same = targets.every((c) => (c!.remark ?? null) === call.remark);
        try {
          if (!same) await this.ports.setRemarks(targets.map((c) => c!.id), call.remark);
        } catch (e) {
          if ((e as Error).message === 'remark_too_long') return out('remark_too_long');
          throw e;
        }
        const ref = this.ref('r');
        s.results.set(ref, { kind: 'info', title: '', rows: targets.map((c) => ({ counterpartyId: c!.id, counterparty: c!.name, date: '', total: null })) });
        return { ref, status: same ? 'remark_same' : call.remark ? 'remark_set' : 'remark_cleared', fields: null, needs: null };
      }
      case 'open_screen':
        this.go(s, { screen: call.screen });
        return out('opened');
      case 'open_site':
        this.go(s, call.site === 'search' && !call.query ? { screen: 'browser' } : { screen: 'browser', site: call.site, ...(call.query ? { query: call.query } : {}) });
        return out('opened');
      case 'bank_fetch': {
        if (!this.ports.bank) return out('not_set_up');
        const start = await this.ports.bank(call.bank);
        if (start.state === 'unsupported') return out('bank_unsupported');
        s.banks.push(start);
        return out(start.state === 'fetching' ? 'bank_fetching' : start.bank ? 'bank_connect' : 'bank_pick');
      }
      case 'documents': {
        if (!this.ports.documents) return out('not_set_up');
        const rows = (await this.ports.documents())
          .filter(docNamed(call.doc))
          .map((d): IssuedRow => ({ counterpartyId: null, counterparty: d.name, date: d.issuedOn ?? '', total: null }))
          .sort((a, b) => b.date.localeCompare(a.date));
        return this.remember(s, { kind: 'documents', title: `문서함 ${rows.length}건`, rows });
      }
      case 'task_stop':
        return out(this.ports.stopTasks ? await this.ports.stopTasks(call.ids) : 'task_ended');
      case 'setting_set': {
        if (!this.ports.setting) return out('not_set_up');
        const r = await (call.doc ? this.ports.setting(call.setting, call.value, call.doc) : this.ports.setting(call.setting, call.value));
        if (r === 'no_phone' && this.ports.canPair?.()) s.chatCards.push({ type: 'phone' });
        else if (r === 'no_phone') this.go(s, { screen: 'devices' });
        return out(r ?? 'setting_saved');
      }
      case 'report_sync': {
        if (!this.ports.reportSync) return out('not_set_up');
        if (this.ports.drafts.setupMissing()) return out('setup_missing');
        const r = await this.ports.reportSync();
        if (r === 'setup') return out('setup_missing');
        if (r === 'running' || r === 'busy') return out(r === 'running' ? 'sync_running' : 'sync_busy');
        this.go(s, { screen: 'report' });
        return out(r === 'started' ? 'sync_started' : r === 'simple' ? 'sync_simple' : 'sync_needs_screen');
      }
      case 'lock_now':
        if (!this.ports.lockAfterTurn) return out('not_set_up');
        this.ports.lockAfterTurn();
        return out('locking');
      case 'card': {
        const row = (name: string, date = '') => this.remember(s, { kind: 'card', title: '', rows: [{ counterpartyId: null, counterparty: name, date, total: null }] });
        if (call.kind === 'counterparty_add') {
          const digits = (b: string | undefined) => (b ?? '').replace(/\D/g, '');
          const have = call.counterpartyId ? cpOf(call.counterpartyId) : book.find((c) => call.bizNo !== null && digits(c.bizNo) === call.bizNo);
          if (have) return { ...row(have.name), status: 'cp_exists' };
          if (!call.bizNo) return out('cp_biz_no_needed');
          if (!call.name) return out('cp_name_needed');
          if (!this.ports.bizStatus) return out('not_set_up');
          const st = await this.ports.bizStatus(call.bizNo);
          if (st?.state === 'unregistered') return out('cp_add_unregistered');
          s.chatCards.push({ type: 'cp_add', name: call.name, bizNo: call.bizNo, state: st?.state ?? null, closedOn: st?.closedOn ?? null });
          return { ...row(call.name), status: 'cp_add_card' };
        }
        if (call.kind === 'email' || call.kind === 'my_email') {
          const who = call.kind === 'email' ? cpOf(call.counterpartyId) : this.ports.myBusiness?.();
          if (!who) return out(call.kind === 'email' ? 'unknown_counterparty' : 'not_set_up');
          const now = who.email ?? null;
          const res = row(who.name);
          if (call.email !== null && call.email.toLowerCase() === now?.toLowerCase()) return { ...res, status: 'email_same' };
          s.chatCards.push({ type: 'email', target: call.kind === 'email' ? 'cp' : 'me', id: call.kind === 'email' ? call.counterpartyId : null, name: who.name, now, next: call.email });
          return { ...res, status: 'email_card' };
        }
        if (call.kind === 'deposit_match') {
          const cp = cpOf(call.counterpartyId);
          if (!cp) return out('unknown_counterparty');
          const m = this.ports.depositMatch ? await this.ports.depositMatch(cp.id, cp.name) : null;
          if (!m) return out('not_set_up');
          if (m === 'none') return { ...row(cp.name), status: 'deposit_none' };
          if ('receivedOn' in m) return { ...row(cp.name, m.receivedOn), status: 'deposit_paid' };
          s.chatCards.push({ type: 'deposit', name: cp.name, ...m });
          return { ...row(cp.name), status: 'deposit_card' };
        }
        if (call.kind === 'auth' || call.kind === 'cert_password') {
          const a = this.ports.authChoices ? await this.ports.authChoices() : null;
          if (!a) return out('not_set_up');
          if (call.kind === 'cert_password') {
            if (a.auth === 'simple') return out('cert_pw_simple');
            const cert = a.certs.find((c) => c.id === a.pick);
            if (cert) {
              s.chatCards.push({ type: 'cert_pw', owner: cert.owner, kind: cert.kind });
              return out('cert_pw_card');
            }
            if (a.certs.length === 0) return out('no_cert');
          }
          s.chatCards.push({ type: 'auth', ...a });
          return out('auth_card');
        }
        if (call.kind === 'phone_pair') {
          if (!this.ports.canPair?.()) return out('not_set_up');
          s.chatCards.push({ type: 'phone' });
          return out('phone_card');
        }
        if (call.kind === 'pin_change') {
          if (!this.ports.canChangePin?.()) return out('not_set_up');
          s.chatCards.push({ type: 'pin' });
          return out('pin_card');
        }
        if (call.kind === 'feedback') {
          s.chatCards.push({ type: 'feedback', note: call.note ?? '' });
          return out('feedback_card');
        }
        if (call.kind === 'report_pdf') {
          if (!this.ports.reportPdf) return out('not_set_up');
          const month = monthOf(this.ports.today(), call.monthOffset);
          const pdf = await this.ports.reportPdf(month);
          if (!pdf) return out('report_failed');
          s.chatCards.push({ type: 'report', month, ...pdf });
          return { ...row(`${Number(month.slice(5))}월 리포트`), status: 'report_card' };
        }
        if (call.kind === 'document_delete' && call.doc?.includes('계산서')) return out('invoice_not_deletable');
        if (!this.ports.documents) return out('not_set_up');
        const doc = (await this.ports.documents()).filter(docNamed(call.doc)).sort((a, b) => (b.issuedOn ?? '').localeCompare(a.issuedOn ?? ''))[0];
        if (!doc) return out('no_document');
        const confirm = call.kind === 'document_delete';
        s.chatCards.push({ type: 'doc', id: doc.id, name: doc.name, issuedOn: doc.issuedOn, print: doc.printable, confirm });
        return { ...this.remember(s, { kind: 'card', title: '', rows: [{ counterpartyId: null, counterparty: doc.name, date: doc.issuedOn ?? '', total: null }] }), status: confirm ? 'doc_delete_card' : 'doc_card' };
      }
      case 'expected_date_set': {
        const cp = cpOf(call.counterpartyId);
        if (!cp) return out('unknown_counterparty');
        const rows = this.ports.promise ? await this.ports.promise(cp.id, call.date) : null;
        if (!rows) return out('not_set_up');
        if (!rows.length) return out('empty');
        const ref = this.ref('r');
        s.results.set(ref, { kind: 'promised', title: '', rows });
        return { ref, status: 'date_set', fields: null, needs: null };
      }
      case 'cert_draft': {
        const r = this.ports.drafts.cert?.(call.doc, call.purpose, s.said ?? '') ?? { none: true as const };
        if ('setup' in r) return out('setup_missing');
        if ('busy' in r) return out(r.busy === 'running' ? 'already_running' : 'already_unsure');
        if ('personalLogin' in r) return out('personal_login');
        if ('none' in r) {
          const g24 = g24DocOf(call.doc);
          if (!g24) return out('no_script');
          if (!s.g24.includes(g24)) s.g24.push(g24);
          return out('gov24_guide');
        }
        created.push(r.runId);
        return out('card_shown', this.cardRef(s, r.runId));
      }
      case 'draft_edit':
      case 'draft_discard': {
        const runId = s.runOfRef.get(call.draft);
        const card = runId === undefined ? undefined : this.ports.drafts.list().find((d) => d.runId === runId);
        const ref = call.draft;
        if (call.tool === 'draft_discard') {
          const open = [card, ...(this.ports.drafts.openAmends?.() ?? []), ...(this.ports.drafts.openCerts?.() ?? [])].find((d) => d && d.runId === runId);
          if (!open) return out('no_such_draft');
          try {
            await this.ports.drafts.discard(open.runId);
          } catch {
            return out('not_editable', ref);
          }
          return out('discarded', ref);
        }
        if (!card) return out('no_such_draft');
        const patch: DraftPatch = {};
        const needs: ToolNeed[] = [];
        const ex = this.extra(s, call);
        if (ex.date === 'none' || ex.date === 'future' || ex.date === 'closed') return out(ex.date === 'none' ? 'date_invalid' : ex.date === 'future' ? 'date_future' : 'date_closed', ref);
        if (ex.date === 'bad') needs.push('date');
        else if (ex.date) patch.writeDate = ex.date;
        if (ex.line === 'bad') needs.push('amount');
        else if (ex.line) {
          patch.amount = ex.line.supply;
          patch.quantity = ex.line.quantity;
          patch.unitPrice = ex.line.unitPrice;
          if (ex.line.vat) patch.vat = ex.line.vat;
        } else if (call.amount !== null) {
          const a = this.amount(s, call.amount);
          if (a) {
            patch.amount = a.value;
            if (a.vat) patch.vat = a.vat;
          } else needs.push('amount');
        }
        if (call.vat && !patch.vat) patch.vat = call.vat;
        if (call.item !== null) {
          const item = cleanItem(call.item);
          if (item) patch.item = item;
          else needs.push('item');
        }
        if (patch.amount !== undefined && patch.amount > AMOUNT_MAX) return out('amount_too_large', ref);
        if (needs.length || !Object.keys(patch).length) return out('needs_input', ref, needs.length ? needs : null);
        if (card.status !== 'draft') {
          if (this.ports.drafts.setupMissing()) return out('setup_missing', ref);
          const r = this.ports.drafts.redraft(card.runId, patch);
          if (r.replaced) {
            created.push(r.runId);
            s.replacing.add(r.runId);
          }
          return { ...out('card_shown', this.cardRef(s, r.runId)), card: r.card };
        }
        try {
          const updated = this.ports.drafts.update(card.runId, patch);
          const changes = (['amount', 'vat', 'writeDate', 'item'] as const).filter((key) => patch[key] !== undefined);
          return { ...out('card_updated', ref), card: updated ? { ...updated, changes } : undefined };
        } catch {
          return out('not_editable', ref);
        }
      }
    }
  }

  private go(s: Session, g: ScreenGo): void {
    if (!s.screens.some((x) => x.screen === g.screen && x.site === g.site && x.query === g.query)) s.screens.push(g);
  }

  private async amend(s: Session, call: Extract<DomainCall, { tool: 'invoice_amend' }>, created: string[]): Promise<ToolOutput> {
    const book = this.ports.counterparties();
    const cp = call.counterpartyId === null ? null : book.find((c) => c.id === call.counterpartyId);
    if (cp === undefined) return out('unknown_counterparty');
    if (!this.ports.drafts.amend) return out('not_amendable');
    if (this.ports.drafts.amendReady?.() === false) return out('amend_not_ready');
    if (this.ports.drafts.setupMissing()) return out('setup_missing');
    const anew = !call.amount && !call.item && !call.date && asksFix(s.said ?? '');
    if (call.card && !anew) {
      const runId = s.runOfRef.get(call.card);
      if (runId) s.raised.add(runId);
      const open = this.ports.drafts.openAmends?.().find((d) => d.runId === runId);
      if (!open) return out('no_such_draft');
      if (!open.pressed) return out(this.ports.drafts.amendSay!(open.runId, this.amendSaid(s, call, [], null)) ? 'card_updated' : 'amend_card_shown', call.card);
    }
    const res = call.invoice ? s.results.get(call.invoice) : undefined;
    if (!res && !cp && !call.issued) return out('needs_input', null, ['counterparty']);
    if (res && res.kind !== 'history' && res.kind !== 'sales' && res.kind !== 'receivables') return out('not_amendable');
    const history = await this.ports.issued(cp?.id);
    const pool = res ? res.rows : newestFirst(history);
    const ofCp = (xs: readonly IssuedRow[]) => (cp ? xs.filter((x) => x.counterpartyId === cp.id || (x.counterpartyId === null && x.counterparty === cp.name)) : xs);
    const just = call.issued === JUST_ISSUED ? justIssued(ofCp(newestFirst(history)), this.ports.today()) : null;
    const day = call.issued && call.issued !== JUST_ISSUED ? call.issued : null;
    const onIt = (xs: readonly IssuedRow[]) => (day ? xs.filter((x) => [x.date, x.issueDate].some((d) => d?.endsWith(day))) : xs);
    const rows = cp ? ofCp(pool) : just ? [just] : onIt(pool);
    if (!cp && new Set(rows.map((x) => x.counterpartyId ?? x.counterparty)).size > 1) return out('needs_input', null, ['counterparty']);
    if (day && !onIt(rows).length) return out('empty');
    if (!rows.length) return out('empty');
    const issued = new Map(history.filter((x) => x.approvalNo).map((x) => [x.approvalNo!, x]));
    const who = cp ?? (new Set(rows.map((x) => x.counterpartyId)).size === 1 ? book.find((c) => c.id === rows[0]!.counterpartyId) : undefined);
    const rest = who ? newestFirst(who === cp ? history : await this.ports.issued(who.id)).filter((x) => x.counterpartyId === who.id && x.approvalNo && !rows.some((r) => r.approvalNo === x.approvalNo)) : [];
    const all = cp && [...rows, ...rest].some((x) => x.amendOf) ? await this.ports.issued() : history;
    const sources = [...rows, ...rest].flatMap((r): AmendSource[] => {
      const x = r.approvalNo ? (issued.get(r.approvalNo) ?? r) : null;
      const c = x?.counterpartyId ? book.find((b) => b.id === x.counterpartyId) : undefined;
      if (!x || !c || typeof x.supply !== 'number' || typeof x.tax !== 'number' || !amendable(x, all)) return [];
      const a = x.amend ?? null;
      return [{
        approvalNo: x.approvalNo!, issueDate: x.issueDate ?? x.date, issuedOn: x.date, counterpartyId: c.id, counterpartName: c.name, counterpartBizNo: c.bizNo ?? '',
        item: x.item ?? c.item ?? '', supply: x.supply, tax: x.tax, adjusted: a?.adjusted ?? null, cancelled: a?.cancelled ?? false, replaced: a?.replaced ?? false, unconfirmed: a?.unconfirmed ?? false,
      }];
    });
    if (!sources.length && rows.every((r) => !book.some((b) => b.id === r.counterpartyId))) return out('unknown_counterparty');
    if (!sources.length && rows.every((r) => r.outside)) return out('issued_outside');
    const open = sources.filter((x) => !x.cancelled && !x.replaced);
    if (!open.length) return out('not_amendable');
    if (open.length === 1 && amendCurrent(open[0]!).total <= 0) return out('nothing_left');
    const named = just ? [just.approvalNo!] : res || !cp ? rows.map((x) => x.approvalNo ?? '') : [];
    const r = this.ports.drafts.amend(sources, settleDay(rows, this.amendSaid(s, call, open, just?.approvalNo ?? null)), named);
    if ('setup' in r) return out('setup_missing');
    if (r.open) s.raised.add(r.runId);
    else created.push(r.runId);
    return out('amend_card_shown', this.cardRef(s, r.runId));
  }

  /** 이번 달 그 거래처로 발급한 계산서들. 되돌린 카드가 처음 뜬 뒤 하나라도 더 발급됐는지 견준다. */
  private async issuedMark(cpId: string): Promise<string> {
    const month = this.ports.today().slice(0, 7);
    return (await this.ports.issued(cpId)).filter((x) => x.date.startsWith(month)).map((x) => `${x.approvalNo ?? ''} ${x.date} ${x.total}`).sort().join();
  }

  private amendSaid(s: Session, call: Extract<DomainCall, { tool: 'invoice_amend' }>, open: readonly AmendSource[], just: string | null): AmendSaid {
    const today = this.ports.today();
    const said: AmendSaid = {};
    const d = call.date ? draftDate(today, call.date.monthOffset, call.date.day) : null;
    if (d && d !== 'bad') Object.assign(said, { issueDate: d }, call.date!.to ? { dateTo: true } : {});
    const a = this.amount(s, call.amount);
    if (a) Object.assign(said, amendSaidMoney(a.value, heardFor(call.heard, open, call.issued, just), this.ports.drafts.vatDefault?.() ?? 'separate'));
    const item = call.item === null ? null : cleanItem(call.item);
    if (item) said.item = item;
    if (call.issued && call.issued !== JUST_ISSUED) said.issued = call.issued;
    const asked = call.counterpartyId !== null && s.cpAsk?.ids.includes(call.counterpartyId) ? s.cpAsk.said : '';
    const many = saysMany(s.said ?? '') ?? saysMany(asked);
    if (many !== undefined) said.many = many;
    const what = saysWhy(s.said ?? '') ?? saysWhy(asked);
    if (what) said.what = what;
    return said;
  }

  private extra(s: Session, call: Extract<DomainCall, { tool: 'invoice_draft' | 'draft_edit' }>): { date: string | null | 'bad' | 'none' | 'future' | 'closed'; line: { supply: number; quantity: number; unitPrice: number; vat: Vat | null } | null | 'bad' } {
    const today = this.ports.today();
    const d = call.date ? draftDate(today, call.date.monthOffset, call.date.day) : null;
    const rule = d === null || d === 'bad' ? null : issueDateRule(d, today);
    const futureSaid = FUTURE_DATE_SAID.test(s.said ?? '') && (call.tool === 'invoice_draft' || call.date);
    const noneSaid = saidNoSuchDate(s.said ?? '', today) && (call.tool === 'invoice_draft' || call.date);
    const date = noneSaid ? 'none' : rule === 'future' || futureSaid ? 'future' : rule === 'past_period' ? 'closed' : d;
    const q = (call as DraftExtra).quantity ?? null;
    const u = (call as DraftExtra).unitPrice ?? null;
    if (q === null && u === null) return { date, line: null };
    const quantity = parseQuantity(q);
    const unit = this.amount(s, u);
    const supply = quantity !== null && unit ? lineSupply(quantity, unit.value) : null;
    const given = call.amount === null ? null : this.amount(s, call.amount);
    if (supply === null || !unit || quantity === null || (given && given.value !== supply)) return { date, line: 'bad' };
    return { date, line: { supply, quantity, unitPrice: unit.value, vat: unit.vat } };
  }

  private amount(s: Session, a: Extract<DomainCall, { tool: 'invoice_draft' }>['amount']): { value: number; vat: Vat | null } | null {
    if (a === null) return null;
    if ('value' in a) return wholeWon(a.value) ? { value: a.value, vat: null } : null;
    const m = new RegExp(`^${SLOT_RE.source}$`).exec(a.slot);
    const field = m?.[2]!.split('.')[1];
    if (!m || (field !== 'supply' && field !== 'total')) return null;
    const ofOneRow = /^(?:first|last)\./.test(m[2]!);
    if (!ofOneRow && s.results.get(m[1]!)?.without) return null;
    const v = this.slotValue(s, m[1]!, m[2]!);
    return typeof v === 'number' && wholeWon(v) ? { value: v, vat: field === 'total' ? 'included' : 'separate' } : null;
  }

  private slotValue(s: Session, ref: string, path: string): number | string | null {
    const res = s.results.get(ref);
    if (path.startsWith('cash.')) return res?.cash ? res.cash[CASH_KEY[path.slice(5) as CashField]] : null;
    if (path.startsWith('vat.')) return res?.vat?.[path.slice(4) as VatField] ?? null;
    if (path === 'book.total') return res?.book?.total.amount ?? null;
    if (path === 'book.compare') return res?.book ? (compareText(res.book.total.amount, res.compareTo ?? null) ?? res.trend ?? null) : null;
    if (path.startsWith('contact.')) return res?.contact?.[path.slice(8) as ContactField] ?? null;
    if (path.startsWith('info.')) return res?.info?.[path.slice(5) as InfoField] ?? null;
    if (path.startsWith('inbox.')) return res?.inbox?.[path.slice(6) as InboxKind] ?? null;
    const rows = res && TABLE_KINDS.has(res.kind) ? res.rows : undefined;
    if (!rows || (res?.rowsUnknown && (path === 'count' || path.startsWith('sum.')))) return null;
    if (path === 'count') return rows.length;
    const [pos, field] = path.split('.') as [string, string];
    if (pos === 'sum') return sumOf(rows, field as 'supply' | 'total');
    const row = pos === 'first' ? rows[0] : rows.at(-1);
    if (!row) return null;
    if (field === 'date') return row.date || null;
    if (field === 'counterparty') return row.counterparty;
    if (field === 'approvalNo') return row.approvalNo ?? null;
    if (row.total === null) return null;
    return field === 'total' ? row.total : supplyOfRow({ total: row.total, supply: row.supply });
  }

  private fill(s: Session, reply: ShownReply): string {
    const today = this.ports.today();
    let missing = false;
    let cashMissing = false;
    const saidWithout = new Set<string>();
    const filled = fillWithJosa(reply.text, new RegExp(`${TOKEN_RE.source}|${calcAnywhere().source}|${SLOT_RE.source}`, 'g'), (m) => {
      if (m[1] !== undefined) {
        const calc = calcParts(m[1]);
        const vs = calc?.parts.map((x) => (s.results.get(x.ref)?.without ? null : this.slotValue(s, x.ref, x.path))) ?? [null];
        if (!calc || vs.some((v) => typeof v !== 'number')) {
          missing = true;
          return '';
        }
        const total = vs.reduce<number>((t, v, i) => t + calc.parts[i]!.sign * (v as number), 0);
        return calc.unit === 'count' ? String(total) : won(total);
      }
      if (m[2] === undefined) return reply.values[m[0]] ?? null;
      const v = this.slotValue(s, m[2], m[3]!);
      if (v === null) {
        if (m[3]!.startsWith('cash.') && s.results.get(m[2])?.cash) cashMissing = true;
        else missing = true;
        return '';
      }
      const date = m[3]!.endsWith('.date') || (m[3]!.startsWith('vat.') && VAT_DATE_FIELDS.includes(m[3]!.slice(4) as VatField));
      const text = m[3] === 'count' || m[3]!.startsWith('inbox.') ? String(v) : typeof v === 'number' ? won(v) : date ? koDate(v, today) : v;
      const without = s.results.get(m[2])?.without;
      const cut = m[3] === 'book.total' || (m[3] !== 'book.compare' && !!without?.months.length);
      if (!without || !cut || saidWithout.has(m[2])) return text;
      saidWithout.add(m[2]);
      return `${withoutText(without)} ${text}`;
    });
    return missing ? AGENT_SLOT_MISSING_TEXT : cashMissing ? AGENT_CASH_MISSING_TEXT : filled;
  }

  private shown(s: Session, reply: ShownReply, created: string[]): AgentTurnResult {
    const show: AgentShow[] = [];
    const cards = new Set<string>();
    const bare: string[] = [];
    const slotted = !reply.filtered || reply.filtered === 'repeat' || reply.filtered === 'closed';
    const slotRefs = slotted ? [...[...reply.text.matchAll(calcAnywhere())].flatMap((m) => calcParts(m[1]!)?.parts.map((x) => x.ref) ?? []), ...[...reply.text.matchAll(SLOT_RE)].map((m) => m[1]!)] : [];
    for (const ref of [...new Set([...reply.show, ...slotRefs])]) {
      const res = s.results.get(ref);
      const runId = s.runOfRef.get(ref);
      if (res?.kind === 'contact' || res?.kind === 'info' || res?.kind === 'inbox' || res?.kind === 'promised' || res?.kind === 'card') continue;
      if (res && !res.rows.length && !res.sources?.list.length) bare.push(res.title);
      else if (res) show.push({ type: 'table', table: res.kind, title: res.title, rows: res.rows.map(tableRow), ...(res.sources ? { sources: res.sources.list, month: res.sources.month, asOf: res.sources.asOf } : {}) });
      else if (runId && !cards.has(runId)) {
        cards.add(runId);
        show.push({ type: 'card', runId });
      }
    }
    for (const runId of new Set([...created, ...s.raised])) if (!cards.has(runId)) show.push({ type: 'card', runId });
    s.raised.clear();
    show.push(...s.chatCards.splice(0), ...s.g24.splice(0).map((doc) => ({ type: 'g24' as const, doc })), ...s.screens.splice(0).map((g) => ({ type: 'screen' as const, ...g })), ...s.banks.splice(0).map((b) => ({ type: 'bank' as const, ...b })));
    const name = reply.unknownName?.trim();
    const unknown = name && !this.ports.counterparties().some((c) => c.name === name) ? { name } : null;
    const askName = unknown && reply.ask === 'counterparty' && !show.length ? unknown.name : null;
    const chips = reply.ask ? this.chips(reply.ask, reply.choices) : [];
    const said = askName ? `${askName}${finalOf(askName) ? fixJosa(askName, '은 거래처 목록에 없어요.') : '은(는) 거래처 목록에 없어요.'} 사업자번호를 넣으면 바로 만들게요.` : bare.length && !show.length && reply.text === PHONE_NUMBER_TEXT ? bare.join(' ') : slotted ? this.fill(s, reply) : reply.text;
    return {
      kind: 'agent',
      text: reply.ask && !chips.length ? askWithoutPick(said, reply.ask, CHAT_AGENT_ASK_TEXT) : said,
      show,
      ask: reply.ask && !(reply.ask === 'vat' && created.length > 0) ? { kind: reply.ask, chips, ...(reply.fixing ? { noAdd: true as const } : {}) } : null,
      filtered: reply.filtered,
      ...(unknown ? { unknown } : {}),
    };
  }

  private chips(ask: AgentAsk, choices?: readonly string[]): AskChip[] {
    const book = this.ports.counterparties();
    if (ask === 'counterparty') return counterpartyChips(book, choices);
    if (ask === 'vat') return [{ label: '별도', text: '부가세 별도로' }, { label: '포함', text: '부가세 포함으로' }];
    if (ask === 'which_card') {
      const cards = this.openCards(book);
      let next = cards.find((d) => d.row)?.row!.of ?? 0;
      return cards.map((d) => {
        const label = `${d.name}${d.amount !== null ? ` ${won(d.amount)}` : ''}`;
        return { label, text: `${d.row?.no ?? ++next}번째 카드(${label})` };
      });
    }
    return [];
  }
}
