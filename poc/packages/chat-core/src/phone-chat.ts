import { CHAT_SCOPE_IDLE_MS, Redactor, chatDayOf, TOKEN_RE, detokenize, type RedactedText } from '@sax/redaction';
import { capture, rebind, type ChatMessage, type MaskedText } from './chat-log.ts';
import { cleanItem, fillWithJosa, finalOf, fixJosa, koDate, kstDate, validAmount, won } from './fill.ts';
import { justIssued, monthOf, newestFirst, salesOf, sumOf, supplyOfRow, tally } from './ledger.ts';
import { PhoneChatError, type PhoneChatErrorCode, type PhoneModel, type PhoneRespondResult, type PhoneToolCall, type ReplayItem } from './phone-gateway.ts';
import { ReplyShapeError, braceTokens, chatSecretShaped, checkAgentReply, contactShaped, unsafeText, type CheckedReply, type ReplyFilter } from './reply-check.ts';
import { choicesNote, counterpartyChips, type AskChip } from './names.ts';
import { chatInput, hearAnswer, issueIntent, namesCard, ownAmountWord, parseKrw, PICKED, pickCounterparty, pricedGoods, refused, registerChatRecords, saidAgain, saidCounterparties, unreadAmount, type AskedNew, type ChatRecord, type CounterpartyAsk, type IssueIntent } from './rules.ts';
import {
  CHAT_AGENT_ASK_TEXT,
  AGENT_ASKS,
  AGENT_SHOW_MAX,
  CHAT_DIGEST_MAX_CHARS,
  CHAT_TEXT_MAX,
  CHAT_CALL_UNTIL_MS,
  CHAT_PHONE_MAX_TURNS,
  PHONE_REPLY_KINDS,
  SLOT_FIELDS,
  slotAnywhere,
  slotPattern,
  type AgentAsk,
  type ChatPhoneToolName,
  type PhoneCopyState,
  type PhoneReplyKind,
  type PhoneToolStatus,
  type SlotField,
  type ToolNeed,
  type Vat,
} from './tables.ts';
import { type PhoneScreen } from './features.ts';
import { estimateTokens } from './tokens.ts';
import { draftDate, saidOtherDay } from './draft-extra.ts';
import { amendCurrent } from './amend.ts';
import { certDocOf, certInputsFor, needsPersonalLogin, otherCertSaid, personalLoginText, type CertCode } from './cert-docs.ts';
import { isSoleProprietor } from './bizno.ts';
import { asksForAmount, newCardVatSaid, vatTold, vatSaid } from './turn-said.ts';
import { leftOverText } from './orders-said.ts';
import { namedOrder, newInvoiceAsked, ordersFresh, wantsAnother } from './asked-new.ts';
import { asksNew, asksTwice, ordersOwn, wantedAmounts, fieldToAsk, unsaidAmount, amendAmountSaid, amountRole, amountToken, answersChange, asksOrder, correctsIssued, fillingOrder, fixesDay, fixesIssued, followsChange, plainFix, isDraftAmount, saysJustMade, leavesOutAmount, newInvoiceFor, picksByDate, picksInvoice, onlyAmount, JUST_ISSUED, saidInvoiceDay, saidNew, summedItem, takesBack, type AmendAmountSaid, type CardAmount, changeAnswer, amendDay, asksFix, saysWhy } from './amend-said.ts';
import { amendCardAgain, amendCardFits, amendCardNew, amendCardOriginal, amendSaidMoney, heardFor, type AmendCard, type AmendSaid, type AmendSource, amendable, settleDay } from './amend-card.ts';
import { ACK_REPLY_HINT, REACTIONS, TurnRecorder, capStreak, isReaction, reactedLine, replayRounds, routeAck, type ReactionId, type RouteAck, type TurnEvent } from './turn.ts';

/** 한 번 부를 때의 입력 상한(추정 토큰, 머리말·도구 정의 포함). 주간 한도(한 주 1,000원, ADR-067) 안에서 대화 횟수를 지키는 값이다. */
export const PHONE_CONTEXT_MAX_TOKENS = 8000;
/** chat_phone 머리말 + 도구 정의 + 출력 스키마의 추정 토큰(넉넉하게). 시험이 실제 머리말의 추정값이 이보다 작은지 본다. */
export const PHONE_PREFIX_EST_TOKENS = 6400;
/** [앞 대화]에 두는 사용자 턴 수 상한. 넘으면 오래된 절반을 한꺼번에 요약으로 접는다. */
export const PHONE_TURNS_MAX = 20;
/** [사실]에 미리 조회해 넣는 거래처 수 상한 */
export const PHONE_FACT_COUNTERPARTIES_MAX = 5;
/** 판정 입력 상한(바이트, chat_route_v1 maxInputBytes와 같다). 넘으면 판정 없이 돈다. */
export const PHONE_ROUTE_MAX_BYTES = 4096;
const REPLAY_MAX = 12;
/** 사본이 이보다 오래되면 stale */
export const PHONE_COPY_FRESH_MS = 24 * 3600_000;
const FRAME_MAX = 12;
const RESULTS_MAX = 40;
const PHONE_LOG_MAX = 600;
const PHONE_ARCHIVE_PAGE = 200;
const NAME_MAX = 40;

export const PHONE_FALLBACK_TEXT = '제가 잘 못 알아들었어요. 조금만 다르게 말씀해 주실래요?';
export const PHONE_NUMBER_TEXT = '찾아서 아래에 정리해 뒀어요.';
export const PHONE_CARD_TEXT = '카드를 만들었어요. 맞으면 발급하기를 눌러 주세요.';
/** 오늘이 아닌 날짜가 있는 말에 싣는 한 줄. 카드를 어느 날로 만들지는 앱이 정하고 사장님께도 앱이 알리므로 모델이 따질 것이 없다. */
const PHONE_DAY_HINT = '앱 판단: 오늘이 아닌 날짜를 말함. 새 카드는 앱이 늘 오늘 날짜로 만들고 그 사실도 앱이 알린다. invoice_draft는 날짜 칸을 null로 두고 부르고, 날짜 때문에 defer로 답하거나 되묻지 않는다';
/** 다른 날짜를 말한 발급에 오늘 날짜로 카드를 만들었을 때 답에 붙인다 */
export const PHONE_TODAY_TEXT = '작성일을 따로 정하는 건 폰에서 아직 못 해요. 오늘 날짜로 카드를 만들었어요.';
/** 카드의 날짜를 바꿀 수 있다는 말. 폰 카드에는 날짜 칸이 없어 사실이 아니다 */
const SAYS_DAY_EDIT = /(?:날짜|일자|작성일)[^.?!]{0,20}(?:바꿀|바꾸실|고칠|고치실|수정할|수정하실|변경할|변경하실|정할|정하실|고를|고르실) ?수 ?있/u;
/** 금액을 묻는 말이 가리키는 것("B상사는 얼마로 할까요?") */
const ASKS_AMOUNT_OF = /(\S+?)(?:에는|은|는) (?:금액을 |공급가를? )?얼마/u;
/** 묻는 말이거나 돈이 오간 이야기. 새 계산서를 끊어 달라는 말이 아니다 */
const ASKS_OR_PAID = /\?|입금|송금|들어[왔온]|받[았은]|보[냈낸]/u;
const SAYS_TODAY = /오늘 ?(?:날짜|일자|자로|로)/u;
export const PHONE_AMEND_TEXT = '고칠 계산서를 띄워 뒀어요.';
export const PHONE_SCREEN_TEXT = '아래 단추로 바로 열 수 있어요.';
export const PHONE_BLOCKED_TEXT = '그건 제가 정확히 알려 드리기 어려워요.';
export const PHONE_UNCHECKED_TEXT = '제가 장부에서 확인하지 못했어요.';
/**
 * 폰이 직접 되묻는 고정 문장(되묻기 칸별). 모델이 되묻는 문장에 숫자를 섞었거나 틀린 슬롯을 썼을 때 쓴다(PC의 CHAT_AGENT_ASK_TEXT와 같은 쓰임).
 * 화면은 이 문장 아래 그 칸의 선택지를 붙인다.
 */
export const PHONE_ASK_TEXT: Record<AgentAsk, string> = {
  ...CHAT_AGENT_ASK_TEXT,
  date: '작성일을 따로 정하는 건 폰에서 아직 못 해요. 오늘 날짜로 괜찮으면 그렇게 만들게요.',
};
/** 고를 것이 없는 되묻기에서 골라 달라는 말을 뺀 글. 남는 말이 없으면 그 칸을 묻는 고정 문장이다 */
export const askWithoutPick = (text: string, ask: AgentAsk, fixed: Record<AgentAsk, string>): string => {
  const rest = (v: string) => v.split(/(?<=[.!?])\s+/u).filter((x) => !/고르|골라/u.test(x)).join(' ').trim();
  return rest(text) || rest(fixed[ask]);
};
export const PHONE_SLOT_MISSING_TEXT = '정확한 값은 아래 표에 있어요.';
export const PHONE_UNAVAILABLE_TEXT = '답을 받지 못했어요. 잠시 뒤 다시 보내 주세요.';
/** 카드에서 [발급하기]를 누른 기록. PC가 받을지는 아직 모르므로 맡긴 사실만 적는다. */
export const PHONE_ENTRUST_TEXT = (name: string): string => `${name} 세금계산서 발급을 PC에 맡겼어요.`;

/** 오류 코드 → 대화 문장과 [다시 시도]. 화면이 다른 문구를 쓰려면 code로 바꾼다. */
export const PHONE_ERROR_TEXT: Record<PhoneChatErrorCode, { text: string; retry: boolean }> = {
  'chat.unavailable': { text: PHONE_UNAVAILABLE_TEXT, retry: true },
  'chat.bad_response': { text: PHONE_UNAVAILABLE_TEXT, retry: true },
  'chat.budget_exceeded': { text: '대화가 길어졌어요. 잠시 뒤에 다시 말해 주세요.', retry: true },
  'chat.quota_exceeded': { text: '이번 달 대화를 다 썼어요.', retry: false },
  'chat.weekly_limit': { text: '이번 주 대화를 다 썼어요. 월요일에 다시 채워져요. 세금계산서 발급과 승인은 그대로 할 수 있어요.', retry: false },
  'chat.subscription_required': { text: '무료 체험이 끝나서 대화를 쓸 수 없어요.', retry: false },
  'chat.rate_limited': { text: '요청이 잠깐 몰렸어요. 조금 뒤에 다시 보내 주세요.', retry: true },
  'chat.device_suspended': { text: '이 폰의 연결이 정지되어 있어요. 설정의 연결된 기기에서 확인해 주세요.', retry: false },
  'chat.input_too_large': { text: '문장이 길어요. 두세 번에 나눠서 말해 주세요.', retry: false },
  'chat.secret_rejected': { text: '비밀번호 같은 값은 대화창에 쓰지 말아 주세요. 이 문장은 보내지 않았어요.', retry: false },
  'chat.turn_limit': { text: '한 번에 하기엔 일이 많아요. 하나씩 나눠서 말씀해 주세요.', retry: false },
  bad_text: { text: '문장이 길어요. 두세 번에 나눠서 말해 주세요.', retry: false },
};

export interface CopyCounterparty {
  id: string;
  name: string;
  repName?: string | null;
  email?: string | null;
  bizNo?: string | null;
  item?: string | null;
}

/** 발급·받을 돈 한 줄. total은 세금 포함 합계다(데스크톱 IssuedRow와 같다). */
export interface CopyRow {
  counterpartyId: string | null;
  counterparty: string;
  date: string;
  total: number | null;
  approvalNo?: string | null;
  /** 수정세금계산서(ADR-058)에 쓰는 값. PC가 amend.v1 사본으로 넘길 때만 있다. date는 발급한 날, issueDate는 작성일자. */
  supply?: number | null;
  tax?: number | null;
  item?: string | null;
  issueDate?: string | null;
  /** 수정분이면 당초분 승인번호 */
  amendOf?: string | null;
  amend?: { cancelled: boolean; replaced: boolean; unconfirmed?: boolean; adjusted: { supply: number; tax: number } } | null;
}

export interface PhoneCopy {
  asOf: number;
  profile: { id: string; name: string; repName?: string | null; bizNo?: string | null } | null;
  counterparties: CopyCounterparty[];
  issued: CopyRow[] | null;
  /** 이 날 이후의 발급 줄은 빠짐없다(phone.copy issuedFrom). 그 앞은 PC가 덜어 낸 것이 있을 수 있다. 없으면 다 들어 있다. */
  issuedFrom?: string | null;
  receivables: CopyRow[] | null;
  sales?: CopyRow[] | null;
  /** 말한 금액에 부가세 말이 없을 때 볼 값(phone.copy vatDefault) */
  vatDefault?: Vat;
}

/**
 * 사본의 발급 줄을 수정 카드의 원본으로 바꾼다(대화의 invoice_amend와 기록 화면의 [고치기], [취소]가 같이 쓴다).
 * 고칠 수 없는 수정분 줄(amendable), 금액을 모르는 줄, 거래처를 모르는 줄은 뺀다. rows가 표 결과 줄이면 승인번호로 사본의 줄을 다시 찾는다.
 */
export function amendSourcesOf(copy: PhoneCopy, rows: readonly CopyRow[]): AmendSource[] {
  const byNo = new Map((copy.issued ?? []).filter((x) => x.approvalNo).map((x) => [x.approvalNo!, x]));
  return rows.flatMap((r): AmendSource[] => {
    const x = r.approvalNo ? (byNo.get(r.approvalNo) ?? r) : null;
    const c = x?.counterpartyId ? copy.counterparties.find((b) => b.id === x.counterpartyId) : undefined;
    if (!x || !c || typeof x.supply !== 'number' || typeof x.tax !== 'number' || !amendable(x, copy.issued ?? [])) return [];
    const a = x.amend ?? null;
    return [{
      approvalNo: x.approvalNo!, issueDate: x.issueDate ?? x.date, issuedOn: x.date, counterpartyId: c.id, counterpartName: c.name, counterpartBizNo: (c.bizNo ?? '').replace(/\D/g, ''),
      item: x.item ?? c.item ?? '', supply: x.supply, tax: x.tax, adjusted: a?.adjusted ?? null, cancelled: a?.cancelled ?? false, replaced: a?.replaced ?? false, unconfirmed: a?.unconfirmed ?? false,
    }];
  });
}

export interface PhoneDraft {
  id: string;
  ref: string;
  counterpartyId: string;
  amount: number;
  vat: Vat | null;
  item: string | null;
  state: 'open' | 'entrusted' | 'discarded';
  at: number;
}

export interface PhoneChatPorts {
  model: PhoneModel;
  store: { load(): Promise<string | null>; save(data: string): Promise<void> };
  archive: { load(page: number): Promise<string | null>; save(page: number, data: string): Promise<void> };
  copy(): PhoneCopy | null;
  /** 아직 맡기지 않은 수정세금계산서 카드들. 같은 계산서를 다시 고치자고 하면 새 카드 대신 이 카드에 값을 더한다 */
  openAmends(): Promise<PhoneAmend[]>;
  now(): number;
  newId(): string;
  randomHex(): string;
  pcOnline?(): boolean;
  onReaction?(reaction: ReactionId): void;
  onEvent?(e: TurnEvent): void;
}

export interface PhoneAmend {
  id: string;
  card: AmendCard;
}
export interface PhoneTableRow {
  date: string;
  counterparty: string;
  total: number | null;
  approvalNo: string | null;
}
export interface PhoneCertDraft {
  id: string;
  code: CertCode;
  inputs: Record<string, string>;
}
export type PhoneShow = { type: 'card'; draft: PhoneDraft; counterparty: string } | { type: 'amend'; id: string; card: AmendCard } | { type: 'cert'; cert: PhoneCertDraft } | { type: 'screen'; screen: PhoneScreen } | { type: 'table'; table: 'sales' | 'history' | 'receivables'; title: string; rows: PhoneTableRow[]; copy: PhoneCopyState };

export type PhoneTurnResult =
  | {
      kind: 'reply';
      id: string;
      text: string;
      show: PhoneShow[];
      ask: null | { kind: AgentAsk; chips: AskChip[] };
      reply: PhoneReplyKind;
      filtered: ReplyFilter;
      unknown?: { name: string; text: string };
      user: { id: string; reaction: ReactionId | null };
    }
  | { kind: 'reaction'; id: string; reaction: ReactionId }
  | { kind: 'unavailable'; code: PhoneChatErrorCode; text: string; retry: boolean };

interface State {
  v: 1;
  seq: number;
  phone: ChatMessage[];
  archived: number;
  fold: { summary: MaskedText | null; upto: string } | null;
  drafts: PhoneDraft[];
}

interface Result {
  kind: 'sales' | 'history' | 'receivables';
  title: string;
  rows: CopyRow[];
  copy: PhoneCopyState;
  partial?: true;
}

interface Session extends CounterpartyAsk, AskedNew {
  id: string;
  red: Redactor;
  scope: string;
  token: string | null;
  lastAt: number;
  facts: Map<string, string>;
}

interface ToolOutput {
  ref: string | null;
  status: PhoneToolStatus;
  fields: SlotField[] | null;
  needs: ToolNeed[] | null;
}

type DraftAmount = { value: number } | { slot: string } | null;
type DomainCall =
  | { tool: 'sales_summary'; monthOffset: number }
  | { tool: 'invoice_history' | 'receivables'; counterpartyId: string | null }
  | { tool: 'invoice_draft'; counterpartyId: string; amount: DraftAmount; vat: Vat | null; item: string | null }
  | { tool: 'draft_edit'; draft: string; amount: DraftAmount; vat: Vat | null; item: string | null }
  | { tool: 'draft_discard'; draft: string }
  | { tool: 'open_screen'; screen: PhoneScreen }
  | { tool: 'cert_draft'; doc: string; purpose: string | null }
  | { tool: 'invoice_amend'; card?: string; invoice: string | null; counterpartyId: string | null; amount: DraftAmount; heard: AmendAmountSaid; item: string | null; date: { monthOffset: number | null; day: string | null; to?: true } | null; issued: string | null };

interface OpenAmend {
  card: AmendCard;
  counterpartyId: string;
  name: string;
}

interface Turn {
  user: RedactedText;
  /** 남은 앞 대화의 사장님 말과 이번 말(가린 글, 한 줄씩) */
  said: string[];
  /** said의 말마다 그 답에서 세금계산서 카드를 보였거나 고친 거래처 */
  carded: string[][];
  message: RedactedText;
  replay: ReplayItem[];
  done: Map<string, ToolOutput>;
  calls?: PhoneToolCall[];
  made: string[];
  created: string[];
  /** 이번 턴에 빈 칸이 남아 새 카드를 못 만든 거래처 */
  wanting: Set<string>;
  amends: Array<{ originals: AmendSource[]; said: AmendSaid; named?: readonly string[] }>;
  certs: PhoneCertDraft[];
  personal: string[];
  /** 사장님이 쓴 말 그대로(가리기 전). 깎아 줌, 반품 같은 말을 읽는 데만 쓴다. */
  text: string;
  frameRefs: Set<string>;
  /** 아직 맡기지 않은 수정세금계산서 카드. ref는 이번 턴에만 쓴다 */
  open: Map<string, OpenAmend>;
  facts: boolean;
  unknownName?: string;
  choices?: { choices: string[]; text: string };
  intent: IssueIntent;
  screens: PhoneScreen[];
  retry?: boolean;
  /** 모델이 답을 다 쓰기 전에 길이 상한에 닿았다 */
  cutOff?: true;
  reaction: ReactionId | null;
  ackReply: boolean;
  replied: ChatMessage | null;
}

const KINDS: ReadonlySet<PhoneReplyKind> = new Set(PHONE_REPLY_KINDS);

const LOOKS_UP: ReadonlySet<ChatPhoneToolName> = new Set(['invoice_history', 'receivables']);

const INTENT_MISSED: ReadonlySet<PhoneReplyKind> = new Set(['smalltalk', 'answer', 'cannot']);

/**
 * 발급 의도 안전망: "[AMT_1] 끊어줘"처럼 발급을 시켰는데 모델이 도구를 하나도 부르지 않고 잡담·일반 답·못 함으로 넘겼는지.
 * 맞으면 턴이 모델을 한 번 더 부른다(고정 문장으로 바꾸지 않는다). 두 번째 답은 그대로 쓴다.
 */
export function intentMissed(turn: Pick<Turn, 'intent' | 'done' | 'retry'>, reply: CheckedReply<PhoneReplyKind, AgentAsk>): boolean {
  return turn.intent.issue && !turn.retry && turn.done.size === 0 && !reply.filtered && INTENT_MISSED.has(reply.kind);
}
const ASKS: ReadonlySet<AgentAsk> = new Set(AGENT_ASKS);
const VAT_LABEL = { separate: '별도', included: '포함' } as const;
const CUT_TITLE = '(확인된 것만)';
const out = (status: PhoneToolStatus, ref: string | null = null, needs: ToolNeed[] | null = null): ToolOutput => ({ ref, status, fields: null, needs });
function messageOf(v: unknown): ChatMessage | null {
  const m = v as Partial<ChatMessage> | null;
  if (!m || typeof m !== 'object' || typeof m.id !== 'string' || typeof m.at !== 'number' || (m.from !== 'user' && m.from !== 'app') || typeof m.text !== 'string') return null;
  return { id: m.id, at: m.at, from: m.from, text: m.text, ...(m.ctx ? { ctx: m.ctx } : {}), ...(m.kind ? { kind: m.kind } : {}), ...(m.from === 'user' && isReaction(m.reaction) ? { reaction: m.reaction } : {}), ...(m.from === 'user' && typeof m.replyTo === 'string' ? { replyTo: m.replyTo } : {}), ...(m.hidden === true ? { hidden: true as const } : {}), ...(Array.isArray(m.carded) ? { carded: m.carded.filter((x) => typeof x === 'string') } : {}) };
}

const emptyState = (): State => ({ v: 1, seq: 0, phone: [], archived: 0, fold: null, drafts: [] });

/** 사본 → 가림 사전 레코드(PC 엔진 register와 같은 범위: 거래처 상호·대표자·이메일·사업자번호, 내 사업장 상호·대표자·사업자번호) */
export function copyRecords(copy: PhoneCopy | null): ChatRecord[] {
  if (!copy) return [];
  return [
    ...copy.counterparties.map((c) => ({ recordId: `cp:${c.id}`, names: [c.name, ...(c.repName ? [c.repName] : [])], emails: c.email ? [c.email] : [], bizNos: c.bizNo ? [c.bizNo] : [] })),
    ...(copy.profile ? [{ recordId: `pf:${copy.profile.id}`, names: [copy.profile.name, ...(copy.profile.repName ? [copy.profile.repName] : [])], emails: [] as string[], bizNos: copy.profile.bizNo ? [copy.profile.bizNo] : [] }] : []),
  ];
}

export class PhoneChat {
  private readonly ports: PhoneChatPorts;
  private state: State | null = null;
  private session: Session | null = null;
  private readonly results = new Map<string, Result>();
  private tail: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();

  constructor(ports: PhoneChatPorts) {
    this.ports = ports;
  }

  /** counterpartyId는 사장님이 단추로 고른 거래처다. 글에 적힌 이름보다 앞선다 */
  send(text: string, replyTo: string | null = null, counterpartyId: string | null = null): Promise<PhoneTurnResult> {
    return this.queue(async () => {
      const r = await this.turn(text, replyTo, counterpartyId).catch(async (e: unknown) => {
        if (this.state) await this.save(this.state).catch(() => undefined);
        return this.unavailable(e instanceof PhoneChatError ? e.code : 'chat.unavailable');
      });
      if (r.kind === 'reply') void this.queue(() => this.foldIfNeeded()).catch(() => undefined);
      return r;
    });
  }

  messages(): Promise<ChatMessage[]> {
    return this.queue(async () => (await this.load()).phone.map((m) => ({ ...m })));
  }

  archivedPages(): Promise<number> {
    return this.queue(async () => (await this.load()).archived);
  }

  async archivedPage(page: number): Promise<ChatMessage[]> {
    const raw = await this.ports.archive.load(page);
    const v: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.map(messageOf).filter((m): m is ChatMessage => m !== null) : [];
  }

  subscribe(f: () => void): () => void {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  }

  drafts(): Promise<PhoneDraft[]> {
    return this.queue(async () => (await this.load()).drafts.filter((d) => d.state !== 'discarded').map((d) => ({ ...d })));
  }

  entrust(draftId: string): Promise<PhoneDraft | null> {
    return this.queue(async () => {
      const st = await this.load();
      const d = st.drafts.find((x) => x.id === draftId);
      if (!d || d.state !== 'open') return null;
      d.state = 'entrusted';
      const name = this.ports.copy()?.counterparties.find((c) => c.id === d.counterpartyId)?.name ?? '거래처';
      const tok = '[NAME_1]';
      this.push(st, { from: 'app', text: PHONE_ENTRUST_TEXT(name), kind: 'did', hidden: true, ctx: { t: PHONE_ENTRUST_TEXT(tok), e: { [tok]: { k: 'NAME', v: name, r: `cp:${d.counterpartyId}` } } } });
      await this.save(st);
      return { ...d };
    });
  }

  discard(draftId: string): Promise<boolean> {
    return this.queue(async () => {
      const st = await this.load();
      const d = st.drafts.find((x) => x.id === draftId);
      if (!d || d.state !== 'open') return false;
      d.state = 'discarded';
      await this.save(st);
      return true;
    });
  }

  private queue<T>(f: () => Promise<T>): Promise<T> {
    const p = this.tail.then(f, f);
    this.tail = p.catch(() => undefined);
    return p;
  }

  private async load(): Promise<State> {
    if (this.state) return this.state;
    let st = emptyState();
    try {
      const raw = await this.ports.store.load();
      const v = raw ? (JSON.parse(raw) as Partial<State>) : null;
      if (v && v.v === 1 && Number.isSafeInteger(v.seq) && Array.isArray(v.phone) && Array.isArray(v.drafts)) st = { v: 1, seq: v.seq!, phone: v.phone.map(messageOf).filter((m): m is ChatMessage => m !== null), archived: Number.isSafeInteger(v.archived) ? v.archived! : 0, fold: v.fold ?? null, drafts: v.drafts };
    } catch {
      // 읽지 못하면 빈 상태로 시작한다(봉인이 풀리지 않는 기기 등)
    }
    this.state = st;
    return st;
  }

  private async save(st: State): Promise<void> {
    while (st.phone.length > PHONE_LOG_MAX) {
      await this.ports.archive.save(st.archived, JSON.stringify(st.phone.slice(0, PHONE_ARCHIVE_PAGE)));
      st.phone.splice(0, PHONE_ARCHIVE_PAGE);
      st.archived++;
    }
    if (st.drafts.length > 200) st.drafts = st.drafts.filter((d) => d.state !== 'discarded').slice(-200);
    await this.ports.store.save(JSON.stringify(st));
    for (const f of this.listeners) {
      try {
        f();
      } catch {
        // 구독자 오류는 대화에 영향을 주지 않는다
      }
    }
  }

  private push(st: State, m: Pick<ChatMessage, 'from' | 'text'> & Partial<Pick<ChatMessage, 'ctx' | 'kind' | 'reaction' | 'replyTo' | 'hidden'>>): ChatMessage {
    const msg: ChatMessage = { id: this.ports.newId(), at: this.ports.now(), ...m };
    st.phone.push(msg);
    return msg;
  }

  private unavailable(code: PhoneChatErrorCode): PhoneTurnResult {
    return { kind: 'unavailable', code, ...PHONE_ERROR_TEXT[code] };
  }

  private open(now: number): Session {
    let s = this.session;
    if (s && chatDayOf(s.lastAt) !== chatDayOf(now)) {
      s.red.map.clear();
      s = null;
    }
    if (s && now - s.lastAt > CHAT_SCOPE_IDLE_MS) this.renew(s);
    if (!s) {
      const id = `chat_${this.ports.randomHex()}`;
      s = { id, red: new Redactor({ chatSessionId: id }), scope: id, token: null, lastAt: now, facts: new Map(), asked: null, askedNew: null, choices: [], denied: new Set(), picked: null };
      this.session = s;
    }
    s.lastAt = now;
    return s;
  }

  private async runToken(s: Session): Promise<string> {
    return (s.token ??= await this.ports.model.runToken(s.scope));
  }

  private renew(s: Session): void {
    s.scope = `chat_${this.ports.randomHex()}`;
    s.token = null;
  }

  private ref(st: State, kind: 'r' | 'd'): string {
    return `${kind}${++st.seq}`;
  }

  private copyState(copy: PhoneCopy | null, now: number): PhoneCopyState {
    return !copy ? 'none' : now - copy.asOf <= PHONE_COPY_FRESH_MS ? 'fresh' : 'stale';
  }

  private async turn(text: string, replyTo: string | null, counterpartyId: string | null): Promise<PhoneTurnResult> {
    const rec = new TurnRecorder(this.ports.newId(), () => this.ports.now(), this.ports.onEvent);
    rec.emit({ type: 'turn.start', device: 'phone', msgId: '' });
    try {
      const r = await this.turnIn(text, rec, replyTo, counterpartyId);
      rec.emit(r.kind === 'unavailable' ? { type: 'turn.end', status: 'failed', code: r.code } : { type: 'turn.end', status: 'completed' });
      return r;
    } catch (e) {
      rec.emit({ type: 'turn.end', status: 'failed', code: e instanceof PhoneChatError ? e.code : 'chat.unavailable' });
      throw e;
    }
  }

  private streak(st: State): number {
    let n = 0;
    for (let i = st.phone.length - 1; i >= 0; i--) {
      const m = st.phone[i]!;
      if (m.from !== 'user' || !m.reaction || st.phone[i + 1]?.from === 'app') break;
      n++;
    }
    return n;
  }

  private async route(st: State, s: Session, copy: PhoneCopy | null, now: number, user: RedactedText, cards: Array<PhoneDraft & { name: string }>, amends: ReadonlyMap<string, OpenAmend>): Promise<(RouteAck & { capped: boolean }) | null> {
    const model = this.ports.model;
    if (!model.route) return null;
    let input: RedactedText;
    try {
      const recs = copyRecords(copy);
      const mask = (v: string) => s.red.apply(v, { frame: 'none' }).redacted;
      const past = this.window(st).slice(-4).map((m) => `${m.from === 'user' ? '사용자' : '앱'}: ${this.line(s, recs, m)}`);
      const lastApp = [...st.phone].reverse().find((m) => m.from === 'app');
      const k = new Date(now + 9 * 3600_000);
      const frame = this.frameLine(mask, cards, amends);
      input = mask(['기기: 폰', `오늘: ${k.getUTCFullYear()}년 ${k.getUTCMonth() + 1}월 ${k.getUTCDate()}일`, frame, '진행 중인 발급: 없음', `직전에 되물은 칸: ${lastApp?.kind === 'ask' ? '있음' : '없음'}`, ...reactedLine(this.streak(st)), ...(past.length ? ['[앞 대화]', ...past] : []), `사용자: ${user}`].join('\n'));
    } catch {
      return null;
    }
    if (new TextEncoder().encode(input).length > PHONE_ROUTE_MAX_BYTES) return null;
    try {
      const ask = async () => model.route!({ text: input, runToken: await this.runToken(s) });
      const answers = await ask().catch((e: unknown) => {
        if (!(e instanceof PhoneChatError && e.code === 'chat.budget_exceeded')) throw e;
        this.renew(s);
        return ask();
      });
      return answers ? capStreak(routeAck(answers), this.streak(st)) : null;
    } catch {
      s.token = null;
      return null;
    }
  }

  private async turnIn(text: string, rec: TurnRecorder, replyTo: string | null, counterpartyId: string | null): Promise<PhoneTurnResult> {
    if (typeof text !== 'string' || !text.trim() || [...text].length > CHAT_TEXT_MAX) return this.unavailable('bad_text');
    if (chatSecretShaped(text)) return this.unavailable('chat.secret_rejected');
    const st = await this.load();
    const now = this.ports.now();
    const copy = this.ports.copy();
    const s = this.open(now);
    let user: RedactedText;
    let said: string[];
    let carded: string[][];
    try {
      const recs = copyRecords(copy);
      const input = chatInput(text, recs);
      registerChatRecords(s.red, input, recs);
      user = hearAnswer(s.red, s, input, (id) => copy?.counterparties.find((c) => c.id === id), recs, counterpartyId);
      const seen = this.window(st);
      const from = seen.flatMap((m, i) => (m.from === 'user' ? [i] : []));
      said = [...from.map((i) => this.line(s, recs, seen[i]!)), user];
      carded = from.map((i, k) => seen.slice(i, from[k + 1]).flatMap((m) => m.carded ?? []));
    } catch {
      return this.unavailable('chat.unavailable');
    }
    const cards = this.openCards(st, copy);
    const replied = replyTo === null ? null : (st.phone.find((m) => m.id === replyTo) ?? null);
    const amends = await this.openAmends(st, copy);
    const ack = await this.route(st, s, copy, now, user, cards, amends);
    let reaction: ReactionId | null = null;
    if (ack) {
      rec.emit({ type: 'route', act: null, domain: null, mode: ack.mode, band: ack.reaction ? 'gte80' : 'lt80', unsure: !ack.reaction, failed: false });
      if (ack.reaction && (ack.mode !== 'answer' || ack.capped)) {
        reaction = ack.reaction;
        rec.emit({ type: 'reaction', msgId: '', reaction });
        try {
          this.ports.onReaction?.(reaction);
        } catch {
          // 화면 쪽이 던져도 턴은 이어 간다
        }
      }
      if (ack.mode === 'reaction_only' && reaction) {
        rec.emit({ type: 'path', path: 'reaction', tools: [] });
        const msg = this.push(st, { from: 'user', text, ctx: capture(s.red, user) ?? undefined, reaction, ...(replied ? { replyTo: replied.id } : {}) });
        await this.save(st);
        return { kind: 'reaction', id: msg.id, reaction };
      }
    } else rec.emit({ type: 'route', act: null, domain: null, mode: 'answer', band: 'lt80', unsure: true, failed: true });
    rec.emit({ type: 'path', path: 'tools', tools: [] });
    const turn: Turn = { user, said, carded, message: user, replay: [], done: new Map(), made: [], created: [], wanting: new Set(), amends: [], certs: [], personal: [], text, frameRefs: new Set(cards.map((c) => c.ref)), open: amends, facts: false, intent: issueIntent(user), screens: [], reaction, ackReply: !!ack?.capped, replied };
    const facts = this.facts(st, s, copy, now, user);
    turn.facts = facts.length > 0;
    const drafts = st.drafts.map((d) => ({ ...d }));
    let reply: CheckedReply<PhoneReplyKind, AgentAsk>;
    try {
      turn.message = this.compose(st, s, copy, now, turn, facts, cards);
      reply = await this.advance(st, s, copy, now, turn);
      if (intentMissed(turn, reply) && this.ports.now() - now < CHAT_CALL_UNTIL_MS) {
        turn.retry = true;
        turn.replay.length = 0;
        turn.done.clear();
        turn.message = this.compose(st, s, copy, now, turn, facts, cards);
        reply = await this.advance(st, s, copy, now, turn);
      }
    } catch (e) {
      st.drafts = drafts;
      const noAnswer = turn.cutOff || (e instanceof PhoneChatError && e.code === 'chat.bad_response');
      if (!noAnswer || turn.created.length || turn.amends.length || !asksForAmount(said, cards.length === 1)) throw e;
      reply = { kind: 'ask', text: PHONE_ASK_TEXT.amount, show: [], ask: 'amount', filtered: null };
    }
    return this.finish(st, s, copy, now, text, turn, reply);
  }

  private frameLine(mask: (v: string) => string, cards: Array<PhoneDraft & { name: string }>, amends: ReadonlyMap<string, OpenAmend>): string {
    const shown = [
      ...cards.map((c) => `카드 ${c.ref}(세금계산서, 거래처 ${mask(c.name)}, 금액 있음, 부가세 ${c.vat ? VAT_LABEL[c.vat] : '미정'}, 품목 ${c.item ? '있음' : '없음'})`),
      ...[...amends].map(([ref, a]) => `카드 ${ref}(수정세금계산서, 거래처 ${mask(a.name)})`),
    ];
    return `화면: ${shown.length ? shown.join('; ') : '열린 카드 없음'}`;
  }

  private async openAmends(st: State, copy: PhoneCopy | null): Promise<Map<string, OpenAmend>> {
    const names = new Map((copy?.counterparties ?? []).map((c) => [c.id, c.name]));
    const open = (await this.ports.openAmends()).flatMap(({ card }) => {
      const id = (amendCardOriginal(card) ?? card.originals[0]!).counterpartyId;
      const name = names.get(id);
      return name === undefined ? [] : [{ card, counterpartyId: id, name }];
    });
    return new Map(open.slice(-FRAME_MAX).map((x) => [this.ref(st, 'd'), x]));
  }

  private openCards(st: State, copy: PhoneCopy | null): Array<PhoneDraft & { name: string }> {
    const names = new Map((copy?.counterparties ?? []).map((c) => [c.id, c.name]));
    return st.drafts
      .filter((d) => d.state === 'open' && names.has(d.counterpartyId))
      .slice(-FRAME_MAX)
      .map((d) => ({ ...d, name: names.get(d.counterpartyId)! }));
  }

  private facts(st: State, s: Session, copy: PhoneCopy | null, now: number, user: RedactedText): Array<{ cpId: string; lines: Array<{ tool: 'invoice_history' | 'receivables'; output: ToolOutput }> }> {
    if (!copy) return [];
    const recs = copyRecords(copy);
    const ids = (masked: string): string[] => {
      const found: string[] = [];
      for (const [tok] of masked.matchAll(/\[NAME_\d+\]/g)) {
        const p = pickCounterparty(s.red, { user: masked, message: masked }, tok, recs);
        if (p && 'id' in p && !found.includes(p.id)) found.push(p.id);
      }
      return found;
    };
    let cps = ids(user);
    if (!cps.length) {
      const last = [...st.phone].reverse().find((m) => m.from === 'user' && m.ctx);
      if (last?.ctx) cps = ids(rebind(s.red, last.ctx));
    }
    const known = new Set(copy.counterparties.map((c) => c.id));
    return cps
      .filter((id) => known.has(id))
      .slice(0, PHONE_FACT_COUNTERPARTIES_MAX)
      .map((cpId) => ({
        cpId,
        lines: (['invoice_history', 'receivables'] as const).map((tool) => {
          const key = `${tool}:${cpId}:${copy.asOf}`;
          const cached = s.facts.get(key);
          if (cached && this.results.has(cached)) return { tool, output: { ref: cached, status: this.results.get(cached)!.partial ? ('partial' as const) : ('ok' as const), fields: [...SLOT_FIELDS], needs: null } };
          const output = this.lookup(st, copy, now, tool, cpId);
          if (output.ref) s.facts.set(key, output.ref);
          return { tool, output };
        }),
      }));
  }

  private line(s: Session, recs: readonly ChatRecord[], m: ChatMessage): string {
    if (m.ctx) return rebind(s.red, m.ctx);
    const said = chatInput(m.text, recs);
    registerChatRecords(s.red, said, recs);
    return s.red.apply(said, { frame: 'none' }).redacted;
  }

  private window(st: State): ChatMessage[] {
    const at = st.fold ? st.phone.findIndex((m) => m.id === st.fold!.upto) : -1;
    return st.phone.slice(at + 1);
  }

  private compose(st: State, s: Session, copy: PhoneCopy | null, now: number, turn: Turn, facts: ReturnType<PhoneChat['facts']>, cards: Array<PhoneDraft & { name: string }>): RedactedText {
    const recs = copyRecords(copy);
    const mask = (v: string) => s.red.apply(v, { frame: 'none' }).redacted;
    try {
      const summary = st.fold?.summary ? rebind(s.red, st.fold.summary) : '';
      const win = this.window(st);
      const past = win.flatMap((m, i) => {
        const line = { user: m.from === 'user', text: `${m.from === 'user' ? '사용자' : '앱'}: ${this.line(s, recs, m)}` };
        return m.from === 'user' && m.reaction && win[i + 1]?.from !== 'app' ? [line, { user: false, text: `앱: (반응 ${REACTIONS[m.reaction]})` }] : [line];
      });
      const cpName = new Map((copy?.counterparties ?? []).map((c) => [c.id, c.name]));
      const factBlocks = facts.map((f) => f.lines.map((l) => `${l.tool}(${mask(cpName.get(f.cpId)!)}) = ${JSON.stringify(l.output)}`).join('\n'));
      const frame = this.frameLine(mask, cards, turn.open);
      const hint = !turn.intent.issue ? '' : turn.retry ? '\n앱 판단: 세금계산서 발급 요청(앞 답이 발급으로 잇지 않았다. 카드를 만들거나 빈 칸 하나를 되묻는다)' : '\n앱 판단: 세금계산서 발급 요청';
      const day = (turn.intent.issue || turn.intent.amount || s.asked !== null) && !picksByDate(turn.user) && !correctsIssued(turn.user) && (asksOrder(turn.user) || !ASKS_OR_PAID.test(turn.user)) && this.askedOtherDay(s, kstDate(now), turn) ? `\n${PHONE_DAY_HINT}` : '';
      const replied = turn.replied ? `\n답장한 말: ${turn.replied.from === 'user' ? '사용자' : '앱'}: ${this.line(s, recs, turn.replied)}` : '';
      const nowBlock = `[지금]\n${frame}${hint}${day}${turn.ackReply ? `\n${ACK_REPLY_HINT}` : ''}${replied}\n사용자: ${turn.user}`;
      const copyLine = `PC: ${this.ports.pcOnline?.() ? '켜짐' : '꺼짐'}\n사본: ${this.copyState(copy, now)}`;
      let nFacts = factBlocks.length;
      let from = 0;
      for (;;) {
        const turns = past.slice(from);
        const parts = [
          summary ? `[요약]\n${summary}` : '',
          turns.length ? `[앞 대화]\n${turns.map((x) => x.text).join('\n')}` : '',
          `[사실]\n${copyLine}${nFacts ? `\n${factBlocks.slice(0, nFacts).join('\n')}` : ''}`,
          nowBlock,
        ].filter(Boolean);
        const joined = parts.join('\n');
        if (PHONE_PREFIX_EST_TOKENS + estimateTokens(joined) <= PHONE_CONTEXT_MAX_TOKENS) {
          const text = mask(joined);
          if (PHONE_PREFIX_EST_TOKENS + estimateTokens(text) <= PHONE_CONTEXT_MAX_TOKENS) return text;
        }
        if (nFacts > 0) nFacts--;
        else if (from < past.length) {
          from++;
          while (from < past.length && !past[from]!.user) from++;
        } else throw new PhoneChatError('chat.input_too_large');
      }
    } catch (e) {
      throw e instanceof PhoneChatError ? e : new PhoneChatError('chat.unavailable');
    }
  }

  private async advance(st: State, s: Session, copy: PhoneCopy | null, now: number, turn: Turn): Promise<CheckedReply<PhoneReplyKind, AgentAsk>> {
    const model = this.ports.model;
    let renewed = false;
    for (;;) {
      if (turn.replay.length && this.ports.now() - now >= CHAT_CALL_UNTIL_MS) return this.settled(st, s, copy, turn);
      let r: PhoneRespondResult;
      try {
        r = await model.respond({ toolset: 'chat_phone', text: turn.message, replay: [...turn.replay], runToken: await this.runToken(s) });
      } catch (e) {
        s.token = null;
        throw e instanceof PhoneChatError ? e : new PhoneChatError('chat.unavailable');
      }
      if (r.status === 'refusal') return { kind: 'cannot', text: PHONE_FALLBACK_TEXT, show: [], ask: null, filtered: 'refusal' };
      if (r.status === 'error') {
        if (r.code === 'chat.budget_exceeded' && !turn.replay.length && !renewed) {
          renewed = true;
          this.renew(s);
          continue;
        }
        if (r.cutOff) turn.cutOff = true;
        if (r.tokenInvalid || r.code === 'chat.unavailable') s.token = null;
        throw new PhoneChatError(r.code);
      }
      turn.replay.push(...r.replay);
      if (!r.toolCalls.length) {
        const reply = this.checkReply(st, s, turn, r.output);
        const fixed = this.fixNamed(st, s, copy, now, turn, reply.ask);
        if (fixed) return fixed;
        if (reply.kind === 'did' && [...turn.done.values()].at(-1)?.status === 'needs_input') return this.settle(turn) ?? reply;
        return turn.choices && reply.ask !== 'counterparty' ? this.askWhich(turn, turn.choices.text) : this.besideCard(st, s, copy, turn, reply);
      }
      const turns = replayRounds(turn.replay, (x) => ('item' in x ? (x.item.type === 'reasoning' ? 'reasoning' : 'call') : 'output'));
      if (turns >= CHAT_PHONE_MAX_TURNS || turn.replay.length + r.toolCalls.length > REPLAY_MAX) {
        return this.settled(st, s, copy, turn);
      }
      turn.calls = [...(turn.calls ?? []), ...r.toolCalls];
      for (const c of r.toolCalls) {
        const key = `${c.name}:${JSON.stringify(c.arguments)}`;
        let o = turn.done.get(key);
        if (!o) {
          const p = this.parseCall(st, s, copy, turn, c);
          o = 'status' in p ? p : this.exec(st, copy, now, p, turn);
          if (!('status' in p) && p.tool === 'invoice_draft' && o.status === 'needs_input' && o.ref === null) turn.wanting.add(p.counterpartyId);
          turn.done.set(key, o);
        }
        if (o.ref) turn.made.push(o.ref);
        try {
          turn.replay.push({ type: 'function_call_output', call_id: c.callId, output: s.red.apply(JSON.stringify(o), { frame: 'none' }).redacted });
        } catch {
          throw new PhoneChatError('chat.unavailable');
        }
      }
      if (turn.choices && r.toolCalls.every((c) => turn.done.get(`${c.name}:${JSON.stringify(c.arguments)}`)?.status === 'unknown_counterparty')) {
        return this.askWhich(turn, turn.choices.text);
      }
      if (r.toolCalls.every((c) => turn.done.get(`${c.name}:${JSON.stringify(c.arguments)}`)?.status === 'personal_login')) return { kind: 'did', text: [...new Set(turn.personal)].join(' '), show: [], ask: null, filtered: null };
    }
  }

  private settled(st: State, s: Session, copy: PhoneCopy | null, turn: Turn): CheckedReply<PhoneReplyKind, AgentAsk> {
    const reply = this.settle(turn);
    if (!reply) throw new PhoneChatError('chat.turn_limit');
    const made = this.madeFor(st, turn);
    const left = made.size && reply.ask === null ? leftOverText(s.red, turn.user, copyRecords(copy), made) : null;
    return left ? { ...reply, text: `${reply.text} ${left}`, filtered: null } : reply;
  }

  /** 모델이 답 없이 도구만 부르다 상한에 닿은 턴의 답. 이미 만든 카드와 찾은 표를 버리지 않고, 빈 칸이 남았으면 그것을 묻는다 */
  private settle(turn: Turn): CheckedReply<PhoneReplyKind, AgentAsk> | null {
    if (turn.choices) return this.askWhich(turn, turn.choices.text);
    const askOf = (o: ToolOutput | undefined): AgentAsk | null => (o?.status === 'unknown_counterparty' ? 'counterparty' : (o?.needs?.[0] ?? null));
    const outs = [...turn.done.values()];
    const carded = turn.created.length || turn.amends.length || turn.certs.length || turn.made.length || turn.personal.length;
    const ask = askOf(outs.at(-1)) ?? (carded ? null : (outs.map(askOf).find((x) => x) ?? null));
    const show = [...new Set(turn.made)].slice(-AGENT_SHOW_MAX);
    if (ask) return { kind: 'ask', text: PHONE_ASK_TEXT[ask], show, ask, filtered: null };
    const text =
      turn.created.length || turn.certs.length ? PHONE_CARD_TEXT
      : turn.amends.length ? PHONE_AMEND_TEXT
      : show.length ? PHONE_NUMBER_TEXT
      : turn.screens.length ? PHONE_SCREEN_TEXT
      : [...new Set(turn.personal)].join(' ');
    return text ? { kind: 'did', text, show, ask: null, filtered: 'number' } : null;
  }

  /** 이번 카드를 부탁한 말에 오늘이 아닌 날짜가 있는가. 되물은 칸에 답한 턴이면 앞의 말도 보고, 가린 수도 기기 안에서 풀어 본다 */
  private askedOtherDay(s: Session, today: string, turn: Turn): boolean {
    const lines = turn.said.slice(s.asked === null || s.asked === 'date' ? -1 : -4);
    return lines.some((line) => saidOtherDay(line.replace(/\[ACCT_\d+\]/g, (tok) => s.red.map.valueOf(tok) ?? tok), today));
  }

  /** 이번 턴에 새 카드를 만든 거래처와 그 금액들 */
  private madeFor(st: State, turn: Turn): Map<string, Set<number>> {
    const made = new Map<string, Set<number>>();
    for (const d of st.drafts) if (turn.created.includes(d.ref) && d.state !== 'discarded') made.set(d.counterpartyId, new Set([...(made.get(d.counterpartyId) ?? []), d.amount]));
    return made;
  }

  /** 이번 턴에 만든 카드와 어긋나는 말(다 만든 카드의 금액을 묻거나 날짜를 바꿀 수 있다고 함)을 앱의 말로 바꾼다. 카드가 없는 거래처를 불렀거나 그 금액을 묻는 말이면 그대로 둔다 */
  private besideCard(st: State, s: Session, copy: PhoneCopy | null, turn: Turn, reply: CheckedReply<PhoneReplyKind, AgentAsk>): CheckedReply<PhoneReplyKind, AgentAsk> {
    const made = this.madeFor(st, turn);
    if (!made.size) return reply;
    const left = turn.unknownName || [...turn.done.values()].some((o, i, all) => o.status === 'needs_input' && (o.ref !== null || i === all.length - 1)) || saidCounterparties(s.red, turn.user, copyRecords(copy)).some((ids) => !ids.some((id) => made.has(id)));
    const of = ASKS_AMOUNT_OF.exec(reply.text)?.[1];
    const other = of !== undefined && !/^(?:금액|공급가액?|합계|(?:세금)?계산서)$/u.test(of) && !made.has(s.red.map.recordOf(of)?.replace(/^cp:/, '') ?? '');
    const asksDone = reply.ask === 'amount' && !left && !other;
    return asksDone || (reply.ask === null && SAYS_DAY_EDIT.test(reply.text)) ? { kind: 'did', text: PHONE_CARD_TEXT, show: reply.show, ask: null, filtered: null } : reply;
  }

  private askWhich(turn: Turn, text: string): CheckedReply<PhoneReplyKind, AgentAsk> {
    turn.unknownName = undefined;
    return { kind: 'ask', text, show: [...new Set(turn.made)].slice(-AGENT_SHOW_MAX), ask: 'counterparty', filtered: null };
  }

  private parseCall(st: State, s: Session, copy: PhoneCopy | null, turn: Turn, c: PhoneToolCall): DomainCall | ToolOutput {
    const a = braceTokens(c.arguments);
    const bad = () => new PhoneChatError('chat.bad_response');
    const recs = copyRecords(copy);
    const itemsOn = (ref: unknown) => {
      const d = st.drafts.find((x) => x.ref === ref);
      const usual = cleanItem(copy?.counterparties.find((x) => x.id === d?.counterpartyId)?.item ?? '');
      return { said: typeof a.item === 'string' ? a.item.trim() || null : null, card: d && d.item !== usual ? d.item : null };
    };
    const cp = (v: unknown): string | null => {
      const p = pickCounterparty(s.red, { user: turn.user, message: turn.message, said: turn.said.join('\n'), drafting: c.name === 'invoice_draft' || c.name === 'invoice_amend', ask: s, ...(c.name === 'invoice_draft' ? { open: st.drafts.filter((d) => d.state === 'open').map((d) => d.counterpartyId) } : {}) }, v, recs);
      if (!p) return null;
      const only = 'id' in p ? p.id : p.choices.length === 1 ? p.choices[0]! : null;
      if (only && s.denied.has(only)) return null;
      if ('id' in p) {
        if (turn.choices?.choices.includes(p.id)) turn.choices = undefined;
        return p.id;
      }
      if (only && LOOKS_UP.has(c.name) && s.asked === 'counterparty' && s.choices.join() === only && !refused(turn.user)) return only;
      turn.choices ??= p;
      return null;
    };
    const unknown = (v: unknown): ToolOutput => {
      turn.unknownName ??= this.typedName(s, turn, v) ?? undefined;
      return out('unknown_counterparty');
    };
    const draft = (v: unknown): string | null => (typeof v === 'string' && /^d[1-9]\d{0,5}$/.test(v) && st.drafts.some((d) => d.ref === v && d.state !== 'discarded') ? v : null);
    const amount = (v: unknown): DraftAmount => {
      if (v === null || v === undefined) return null;
      const t = String(v).trim();
      const slot = slotPattern.exec(t);
      if (slot) {
        return { slot: t };
      }
      const raw = /^\[AMT_\d+\]$/.test(t) && turn.message.includes(t) ? s.red.map.valueOf(t) : undefined;
      if (raw === undefined) throw bad();
      const n = parseKrw(raw);
      return n === null ? null : { value: n };
    };
    const item = (v: unknown): string | null => {
      if (v === null || v === undefined) return null;
      const t = String(v);
      if ([...t.matchAll(TOKEN_RE)].some(([tok]) => !turn.message.includes(tok))) throw bad();
      const r = detokenize(t, s.red.map);
      if (!r.ok) throw bad();
      return String(r.value).trim() || null;
    };
    const itemAsk = (ref: string | null): ToolOutput => out('needs_input', ref, ['item']);
    const badItem = (v: unknown): boolean => v !== null && v !== undefined && contactShaped(item(v) ?? '');
    const vat = (v: unknown): Vat | null => (v === 'separate' || v === 'included' ? v : null);
    const saidVat = (v: unknown, lines: readonly string[] = [turn.user]): Vat | null => vatTold(vat(v), !v && (turn.frameRefs.size || turn.calls?.some((x) => x.arguments.vat)) ? [] : lines, s.asked);
    const unsaid = unsaidAmount(a.amount, turn.said, st.phone.findLast((m) => m.from === 'app')?.text ?? null, turn.message, (ref) => this.results.has(ref));
    const unread = unreadAmount(s.red, turn.user.split(PICKED)[0]!, s.asked === null || s.asked === 'amount') || ownAmountWord(a.amount, turn.said) || (unsaid && (c.name !== 'invoice_amend' || /\[AMT_\d+\]/.test(turn.user))) || this.goodsSaid(turn, a.amount);
    const cardAmount = (ref: string | undefined): CardAmount => {
      const d = st.drafts.find((x) => x.ref === ref);
      return { now: d?.amount ?? null, alone: turn.frameRefs.size === 1, valueOf: (tok) => parseKrw(s.red.map.valueOf(tok) ?? ''), row: null, others: [], mine: (said) => namesCard(saidCounterparties(s.red, said, recs), d?.counterpartyId) };
    };
    const cards = this.openCards(st, copy);
    const leftOut = (a.amount ?? null) === null && cards.length === 1 && leavesOutAmount(turn.said, s.asked, cardAmount(cards[0]!.ref));
    const added = summedItem(turn.user);
    const ownItem = (v: unknown): string | null => (added !== null && v === added ? null : item(v));
    const amendDate = () => {
      const mo = a.date_month_offset;
      const day = a.date_day;
      const none = (mo === null || mo === undefined) && (day === null || day === undefined);
      return none ? null : amendDay(turn.user, { monthOffset: typeof mo === 'number' ? mo : null, day: day === null || day === undefined ? null : String(day).trim() }, kstDate(this.ports.now()));
    };
    const onAmend = (ref: string) => this.amendCard(s, turn, ref, unsaid ? null : amount(a.amount ?? null), amountToken(a.amount), ownItem(a.item ?? null), amendDate());
    const pcOnly = () => ['date_month_offset', 'date_day', 'quantity', 'unit_price'].some((k) => a[k] !== null && a[k] !== undefined);
    const parse: { [K in ChatPhoneToolName]: () => DomainCall | ToolOutput } = {
      sales_summary: () => ({ tool: 'sales_summary', monthOffset: a.month_offset as number }),
      invoice_history: () => {
        const id = a.counterparty === null ? null : cp(a.counterparty);
        return a.counterparty !== null && !id ? unknown(a.counterparty) : { tool: 'invoice_history', counterpartyId: id };
      },
      receivables: () => {
        const id = a.counterparty === null ? null : cp(a.counterparty);
        return a.counterparty !== null && !id ? unknown(a.counterparty) : { tool: 'receivables', counterpartyId: id };
      },
      invoice_draft: () => {
        if (pcOnly()) return out('not_on_phone');
        const id = cp(a.counterparty);
        if (id && badItem(a.item)) return itemAsk(null);
        const about = turn.said.slice(s.asked === null ? -1 : -4).filter((line) => {
          const ids = saidCounterparties(s.red, line, recs).flat();
          return !ids.length || (id !== null && ids.includes(id));
        });
        return id ? { tool: 'invoice_draft', counterpartyId: id, amount: unread ? null : amount(a.amount), vat: newCardVatSaid(about, s.asked) ? saidVat(a.vat, about) : null, item: item(a.item) } : unknown(a.counterparty);
      },
      draft_edit: () => {
        if (turn.open.has(a.draft as string)) return badItem(a.item) ? itemAsk(null) : unread ? out('needs_input', null, ['amount']) : onAmend(a.draft as string);
        if (pcOnly()) return out('not_on_phone');
        const d = draft(a.draft);
        if (d && badItem(a.item)) return itemAsk(d);
        const twin = d && a.amount && (asksNew(turn.user) || s.askedNew !== null) && !turn.created.includes(d) ? turn.calls?.find((x) => x.name === 'invoice_draft' && x.arguments.amount === a.amount) : undefined;
        const fresh = twin ? this.parseCall(st, s, copy, turn, twin) : null;
        if (fresh && !('status' in fresh) && fresh.tool === 'invoice_draft' && fresh.counterpartyId === st.drafts.find((x) => x.ref === d && x.state === 'open')?.counterpartyId) return saidNew(turn.user) || asksTwice(turn.user) ? out('needs_input', d, ['amount']) : fresh;
        if (d && a.amount !== null && unread) return out('needs_input', d, ['amount']);
        if (d && leftOut) return out('needs_input', d, ['amount']);
        const said = d ? amountToken(a.amount) : null;
        const named = d && said && !turn.created.includes(d) ? namedOrder(s, turn.user, said, { ...itemsOn(d), mine: cardAmount(d).mine(turn.user) === true }) : null;
        if (d && said && named) {
          const made = this.parseCall(st, s, copy, turn, { ...c, name: 'invoice_draft', arguments: { counterparty: named, amount: a.amount, vat: vatTold(vat(a.vat), [turn.user], s.asked), item: a.item ?? null } });
          if ('status' in made || (made.tool === 'invoice_draft' && (made.counterpartyId !== st.drafts.find((x) => x.ref === d)?.counterpartyId || cardAmount(d).valueOf(said) !== cardAmount(d).now))) return made;
        }
        if (d && said && !isDraftAmount(turn.said, said, s.asked, cardAmount(d))) return out('needs_input', d, ['amount']);
        if (!d) return out('no_such_draft');
        const call = { tool: 'draft_edit' as const, draft: d, amount: amount(a.amount), vat: vatSaid(turn.said, s.asked) ? saidVat(a.vat, asksTwice(turn.user) || cardAmount(d).mine(turn.user) === false ? [] : undefined) : null, item: ownItem(a.item) };
        const own = wantedAmounts(turn.user);
        if (!call.amount && own.length === 1 && cards.length === 1 && !unread && !ordersOwn(turn.user, /\[(?:NAME|BIZNO)_\d+\]/.test(turn.user)) && isDraftAmount(turn.said, own[0]!, s.asked, cardAmount(d)) && !this.goodsSaid(turn, own[0])) call.amount = amount(own[0]);
        if (call.amount || call.vat || call.item) return call;
        const field = fieldToAsk(turn.user);
        return out('needs_input', d, field === null || field === 'date' ? null : [field]);
      },
      draft_discard: () => {
        if (turn.open.has(a.draft as string)) return this.amendCard(s, turn, a.draft as string, null, null);
        const d = draft(a.draft);
        if (d && [...turn.done].some(([key, o]) => key.startsWith('invoice_draft:') && o.status === 'card_updated' && o.ref === d)) return out('card_shown', d);
        return d ? { tool: 'draft_discard', draft: d } : out('no_such_draft');
      },
      open_screen: () => ({ tool: 'open_screen', screen: a.screen as PhoneScreen }),
      cert_draft: () => ({ tool: 'cert_draft', doc: otherCertSaid(turn.user, certDocOf(item(a.doc) ?? ''))?.label ?? item(a.doc) ?? '', purpose: a.purpose === null ? null : item(a.purpose) }),
      invoice_amend: () => {
        const ref = a.invoice === null || a.invoice === undefined ? null : String(a.invoice).trim();
        if (ref !== null && !/^[rd][1-9]\d{0,5}$/.test(ref)) throw bad();
        const id = a.counterparty === null || a.counterparty === undefined ? null : cp(a.counterparty);
        if (a.counterparty !== null && a.counterparty !== undefined && !id) return unknown(a.counterparty);
        if (badItem(a.item)) return itemAsk(null);
        if (unread) return out('needs_input', null, ['amount']);
        const open = ref !== null && turn.open.has(ref) ? ref : ref !== null && this.results.has(ref) ? null : this.openAmend(turn, id);
        if (open) return onAmend(open);
        const money = a.amount ?? onlyAmount(turn.user);
        return { tool: 'invoice_amend', invoice: ref && this.results.has(ref) ? ref : null, counterpartyId: id, amount: unsaid ? null : amount(money), heard: amendAmountSaid(turn.said, amountToken(money)), item: ownItem(a.item ?? null), date: amendDate(), issued: saidInvoiceDay(turn.user, kstDate(this.ports.now())) };
      },
    };
    if (!Object.hasOwn(parse, c.name)) throw bad();
    const p = parse[c.name]();
    if ('status' in p || p.tool !== 'invoice_draft') return p;
    const said = amountToken(a.amount);
    const role = amountRole(turn.said, [said]);
    const same = st.drafts.filter((d) => d.counterpartyId === p.counterpartyId && d.state === 'open');
    const left = same.filter((d) => !turn.calls?.some((x) => x.name === 'draft_discard' && x.arguments.draft === d.ref));
    const open = (left[0] ?? same[0])?.ref ?? null;
    const to = open === null && answersChange(turn.said) && !ordersFresh(s, turn.user) ? 'amend' : newInvoiceFor(role, open !== null || (!role.diff && st.drafts.some((d) => d.state === 'open')) || fillingOrder(turn.said, s.asked));
    if (to === 'draft') {
      const card = cardAmount(open ?? undefined);
      const other = said !== null && card.now !== null && card.valueOf(said) !== card.now && (asksNew(turn.user) || s.askedNew !== null || !(followsChange(turn.said) || takesBack(turn.user) || correctsIssued(turn.user) || (s.asked === null && (card.mine(turn.user) === null || saysJustMade(turn.user)) && isDraftAmount(turn.said, said, null, card))));
      const fills = open !== null && left.length > 0 && !other && !(asksNew(turn.user) && turn.calls?.some((x) => { const ref = x.arguments.draft as string; return ref !== open && (turn.frameRefs.has(ref) || turn.open.has(ref)); })) && !wantsAnother(s.red, s, turn.user, recs, p.counterpartyId, itemsOn(open));
      if (open !== null && card.now !== null && card.valueOf(said ?? '') === card.now && turn.calls?.some((x) => x.name === 'draft_edit' && x.arguments.draft === open && x.arguments.amount === a.amount) && !wantsAnother(s.red, s, turn.user, recs, p.counterpartyId, itemsOn(open))) return out('card_shown', open);
      if (fills && left.length > 1) return out('no_such_draft');
      if ((fills || (other && !asksNew(turn.user))) && ((said && !isDraftAmount(turn.said, said, s.asked, card)) || leftOut)) return out('needs_input', open, ['amount']);
      if (fills && said && !/\[AMT_\d+\]/.test(turn.user) && card.valueOf(said) === card.now) {
        const edit = { tool: 'draft_edit' as const, draft: open, amount: null, vat: vatSaid(turn.said, s.asked) ? saidVat(a.vat) : null, item: ownItem(a.item) };
        if (edit.vat || edit.item) return edit;
        if (!turn.created.includes(open)) turn.created.push(open);
        return out('card_shown', open);
      }
      if (fills) {
        const edit = { tool: 'draft_edit' as const, draft: open, amount: p.amount, vat: vatSaid(turn.said, s.asked) ? saidVat(a.vat) : null, item: ownItem(a.item) };
        if (edit.amount || ((fieldToAsk(turn.user) !== 'amount' || takesBack(turn.user)) && (edit.vat || edit.item))) return edit;
      }
      if (said && this.issuedThisMonth(copy, p.counterpartyId) && !this.saysAnother(s, turn, recs, p.counterpartyId, said)) {
        const fixing = turn.amends.some((x) => x.originals.some((o) => o.counterpartyId === p.counterpartyId));
        if (!fixing) turn.wanting.add(p.counterpartyId);
        return fixing ? out('card_shown') : out('needs_input', null, ['amount']);
      }
      return fills ? { ...p, item: ownItem(a.item) } : p;
    }
    if (to === 'ask') {
      if (open === null) turn.wanting.add(p.counterpartyId);
      return out('needs_input', open, ['amount']);
    }
    const token = role.token ?? said ?? turn.user.match(/\[AMT_\d+\]/)?.[0] ?? null;
    return this.amendNamed(s, turn, p.counterpartyId, token);
  }

  private issuedThisMonth(copy: PhoneCopy | null, counterpartyId: string): boolean {
    const month = kstDate(this.ports.now()).slice(0, 7);
    return (copy?.issued ?? []).some((x) => x.counterpartyId === counterpartyId && (x.issueDate ?? x.date).startsWith(month) && (x.total ?? 0) > 0 && !x.amendOf && !x.amend?.cancelled);
  }

  /** 이번 달에 이미 발급한 거래처에 한 장 더 끊자는 말인가. 이 거래처의 마지막 카드 뒤로 그 금액을 말했거나 "또"라고 했을 때만이고, 고치거나 취소하자는 말에 이은 말이면 아니다. PC 대화의 sameMonthOk와 같은 일을 한다 */
  private saysAnother(s: Session, turn: Turn, recs: ChatRecord[], counterpartyId: string, token: string): boolean {
    if (followsChange(turn.said) && !saidNew(turn.user) && !ordersFresh(s, turn.user)) return false;
    const since = turn.said.slice(turn.carded.findLastIndex((ids) => ids.includes(counterpartyId)) + 1);
    return saidAgain(turn.user) || since.some((line) => {
      const ids = saidCounterparties(s.red, line, recs).flat();
      return line.includes(token) && (!ids.length || ids.includes(counterpartyId));
    });
  }

  /** 지금 한 말이 가리키는 열린 수정 카드. 열린 것이 하나이고, 이번 말이 거래처나 날짜로 계산서를 새로 부르지 않았을 때다. 모델이 거래처를 주지 않았으면 말 전체를 알아들었을 때만이다 */
  private openAmend(turn: Turn, counterpartyId: string | null): string | null {
    const [only, ...more] = turn.open;
    if (!only || more.length || /\[NAME_\d+\]/.test(turn.user) || picksInvoice(turn.user)) return null;
    if (counterpartyId === null) return !turn.frameRefs.size && plainFix(turn.user) ? only[0] : null;
    return counterpartyId === only[1].counterpartyId ? only[0] : null;
  }

  /** 열린 수정 카드의 값을 바꾸는 일. 카드가 정해졌으니 이번 말의 금액은 이번 말만으로 읽는다 */
  private amendCard(s: Session, turn: Turn, card: string, amount: DraftAmount, token: string | null, item: string | null = null, date: Extract<DomainCall, { tool: 'invoice_amend' }>['date'] = null): Extract<DomainCall, { tool: 'invoice_amend' }> {
    const said = token ?? (amount === null ? onlyAmount(turn.user) : null);
    const value = said ? parseKrw(s.red.map.valueOf(said) ?? '') : null;
    return { tool: 'invoice_amend', card, invoice: null, counterpartyId: null, amount: value === null ? amount : { value }, heard: amendAmountSaid(said && turn.user.includes(said) ? [turn.user] : turn.said, said), item, date, issued: saidInvoiceDay(turn.user, kstDate(this.ports.now())) };
  }

  private amendNamed(s: Session, turn: Turn, counterpartyId: string | null, token: string | null): Extract<DomainCall, { tool: 'invoice_amend' }> {
    const open = this.openAmend(turn, counterpartyId);
    if (open) return this.amendCard(s, turn, open, null, token);
    const value = token ? parseKrw(s.red.map.valueOf(token) ?? '') : null;
    return { tool: 'invoice_amend', invoice: null, counterpartyId, amount: value === null ? null : { value }, heard: amendAmountSaid(turn.said, token), item: null, date: null, issued: saidInvoiceDay(turn.user, kstDate(this.ports.now())) };
  }

  /** 열린 카드가 없는데 모델이 어느 카드인지 물으면, 부른 거래처의 이미 끊은 계산서를 고치는 카드를 연다 */
  private fixNamed(st: State, s: Session, copy: PhoneCopy | null, now: number, turn: Turn, asked: AgentAsk | null): CheckedReply<PhoneReplyKind, AgentAsk> | null {
    if (turn.frameRefs.size || turn.amends.length) return null;
    const unread = unreadAmount(s.red, turn.user.split(PICKED)[0]!, s.asked === null || s.asked === 'amount');
    const open = (asked === 'which_card' || asked === 'counterparty') && fixesIssued(turn.user) && !unread ? this.openAmend(turn, null) : null;
    if (open) return this.didAmend(this.exec(st, copy, now, this.amendCard(s, turn, open, null, null), turn));
    if ((asked === 'which_card' || asked === 'counterparty') && !unread && fixesDay(turn.user, kstDate(this.ports.now()))) return this.didAmend(this.exec(st, copy, now, this.amendNamed(s, turn, null, onlyAmount(turn.user)), turn));
    const token = unread || ordersFresh(s, turn.user) ? null : changeAnswer(turn.said);
    const lost = token !== null && [...turn.done.values()].every((o) => o.status === 'no_such_draft');
    if (!lost && !(asked === 'which_card' && fixesIssued(turn.user))) return null;
    const recs = copyRecords(copy);
    const ids = new Set((lost ? turn.said : [turn.user]).map((line) => saidCounterparties(s.red, line, recs).flat()).findLast((x) => x.length));
    const [id] = ids;
    if (ids.size !== 1 || s.denied.has(id!)) return null;
    return this.didAmend(this.exec(st, copy, now, this.amendNamed(s, turn, id!, lost ? token : amountRole([turn.user], []).token), turn));
  }

  private didAmend(o: ToolOutput): CheckedReply<PhoneReplyKind, AgentAsk> | null {
    return o.status === 'amend_card_shown' ? { kind: 'did', text: PHONE_CARD_TEXT, show: [], ask: null, filtered: null } : null;
  }

  /** 폰 카드에는 수량 칸이 없어, 물건 값에 수를 붙여 말하면 합계를 묻는다 */
  private goodsSaid(turn: Turn, v: unknown): boolean {
    const tok = amountToken(v);
    const line = tok ? turn.said.findLast((x) => x.includes(tok)) : undefined;
    const goods = line === undefined ? null : pricedGoods(line, tok!);
    return !!goods && (goods.count !== null || goods.unclear) && !goods.invoices;
  }

  private typedName(s: Session, turn: Turn, v: unknown): string | null {
    if (typeof v !== 'string') return null;
    const t = v.trim();
    if (/^\[NAME_\d+\]$/.test(t)) {
      const raw = turn.user.includes(t) && !s.red.map.recordOf(t) ? s.red.map.valueOf(t)?.trim() : undefined;
      return raw && [...raw].length <= NAME_MAX ? raw : null;
    }
    return t && !/[[\]]/.test(t) && [...t].length <= NAME_MAX && turn.user.includes(t) ? t : null;
  }

  private sales(st: State, copy: PhoneCopy | null, now: number, monthOffset: number): ToolOutput {
    if (!copy?.sales) return out('not_on_phone');
    const r = salesOf(copy.sales, kstDate(now), monthOffset);
    const cut = !!copy.issuedFrom && `${monthOf(kstDate(now), monthOffset)}-01` < copy.issuedFrom;
    if (!r.rows.length) return out(cut ? 'partial' : 'empty');
    return this.keep(st, { kind: 'sales', ...r, ...(cut ? { title: `${r.title}${CUT_TITLE}`, partial: true as const } : {}), copy: this.copyState(copy, now) });
  }

  private keep(st: State, r: Result): ToolOutput {
    const ref = this.ref(st, 'r');
    this.results.set(ref, r);
    if (this.results.size > RESULTS_MAX) this.results.delete(this.results.keys().next().value!);
    return { ref, status: r.partial ? 'partial' : 'ok', fields: [...SLOT_FIELDS], needs: null };
  }

  private lookup(st: State, copy: PhoneCopy | null, now: number, tool: 'invoice_history' | 'receivables', cpId: string | null): ToolOutput {
    if (!copy) return out('not_on_phone');
    const cp = cpId === null ? null : copy.counterparties.find((c) => c.id === cpId);
    if (cp === undefined) return out('unknown_counterparty');
    const all = tool === 'receivables' ? copy.receivables : copy.issued;
    if (!all) return out('not_on_phone');
    const rows = newestFirst(cp ? all.filter((x) => x.counterpartyId === cp.id || (x.counterpartyId === null && x.counterparty === cp.name)) : all);
    const cut = !!copy.issuedFrom;
    if (!rows.length) return out(cut ? 'partial' : 'empty');
    const name = cp ? `${cp.name} ` : '';
    return this.keep(st, { kind: tool === 'receivables' ? 'receivables' : 'history', title: `${tool === 'receivables' ? `${name}입금 확인 전 ${tally(rows)}` : `${name}발급 기록 ${tally(rows)}`}${cut ? CUT_TITLE : ''}`, rows, ...(cut ? { partial: true as const } : {}), copy: this.copyState(copy, now) });
  }

  private exec(st: State, copy: PhoneCopy | null, now: number, call: DomainCall, turn: Turn): ToolOutput {
    switch (call.tool) {
      case 'open_screen':
        if (!turn.screens.includes(call.screen)) turn.screens.push(call.screen);
        return out('screen_shown');
      case 'sales_summary':
        return this.sales(st, copy, now, call.monthOffset);
      case 'invoice_history':
      case 'receivables':
        return this.lookup(st, copy, now, call.tool, call.counterpartyId);
      case 'invoice_draft': {
        const cp = copy?.counterparties.find((c) => c.id === call.counterpartyId);
        if (!cp) return out('unknown_counterparty');
        const amount = this.amount(call.amount);
        const item = (call.item === null ? null : cleanItem(call.item)) ?? cleanItem(cp.item ?? '');
        const needs: ToolNeed[] = [...(amount ? [] : ['amount' as const]), ...(item ? [] : ['item' as const])];
        if (needs.length) return out('needs_input', null, needs);
        const vat = amount!.vat ?? call.vat;
        const twin = st.drafts.find((x) => turn.created.includes(x.ref) && x.state === 'open' && x.counterpartyId === cp.id && x.amount === amount!.value && (call.vat === null || x.vat === vat) && (call.item === null || x.item === item));
        if (twin) return out('card_shown', twin.ref);
        const d: PhoneDraft = { id: this.ports.newId(), ref: this.ref(st, 'd'), counterpartyId: cp.id, amount: amount!.value, vat, item, state: 'open', at: now };
        st.drafts.push(d);
        turn.created.push(d.ref);
        return out('card_shown', d.ref);
      }
      case 'invoice_amend':
        return this.amend(copy, now, call, turn);
      case 'cert_draft': {
        const def = certDocOf(call.doc);
        if (!def) return out('no_script');
        if (needsPersonalLogin(def, isSoleProprietor(copy?.profile?.bizNo, null))) {
          turn.personal.push(personalLoginText(def));
          return out('personal_login');
        }
        const inputs = certInputsFor(def, call.purpose ?? '', kstDate(now), `${call.doc} ${turn.text}`);
        if (!turn.certs.some((c) => c.code === def.code && JSON.stringify(c.inputs) === JSON.stringify(inputs))) turn.certs.push({ id: this.ports.newId(), code: def.code, inputs });
        return out('card_shown');
      }
      case 'draft_edit':
      case 'draft_discard': {
        const d = st.drafts.find((x) => x.ref === call.draft && x.state !== 'discarded');
        if (!d) return out('no_such_draft');
        if (d.state !== 'open') return out('not_editable', d.ref);
        if (call.tool === 'draft_discard') {
          d.state = 'discarded';
          return out('discarded', d.ref);
        }
        const needs: ToolNeed[] = [];
        const patch: Partial<Pick<PhoneDraft, 'amount' | 'vat' | 'item'>> = {};
        if (call.vat) patch.vat = call.vat;
        if (call.amount !== null) {
          const a = this.amount(call.amount);
          if (a) {
            patch.amount = a.value;
            if (a.vat) patch.vat = a.vat;
          } else needs.push('amount');
        }
        if (call.item !== null) {
          const item = cleanItem(call.item);
          if (item) patch.item = item;
          else needs.push('item');
        }
        if (needs.length || !Object.keys(patch).length) return out('needs_input', d.ref, needs.length ? needs : null);
        Object.assign(d, patch);
        return out('card_updated', d.ref);
      }
    }
  }

  /**
   * 수정세금계산서 카드(ADR-058 결정 3, 8). 사본의 발급 기록에서 당초분 후보를 찾는다(승인번호와 금액이 있는 것, 새로 끊은 계산서가 아닌 수정분과 이미 취소하거나 다시 발급한 것은 뺀다).
   * 사유는 비워 둔다. 사장님이 카드에서 고른다.
   */
  private amend(copy: PhoneCopy | null, now: number, call: Extract<DomainCall, { tool: 'invoice_amend' }>, turn: Turn): ToolOutput {
    const card = call.card ? turn.open.get(call.card)?.card : undefined;
    if (card && !call.amount && !call.item && !call.date && asksFix(turn.user) && copy?.issued) call = { ...call, counterpartyId: card.originals[0]!.counterpartyId };
    else if (card) {
      turn.amends.push({ originals: card.originals, said: this.amendSaid(copy, now, call, [], null, turn) });
      return out('amend_card_shown');
    }
    if (!copy?.issued) return out('not_on_phone');
    const cp = call.counterpartyId === null ? null : copy.counterparties.find((c) => c.id === call.counterpartyId);
    if (cp === undefined) return out('unknown_counterparty');
    const res = call.invoice ? this.results.get(call.invoice) : undefined;
    if (!res && !cp && !call.issued) return out('needs_input', null, ['counterparty']);
    if (res && res.kind === 'receivables') return out('not_amendable');
    const pool = newestFirst(res ? res.rows : copy.issued);
    const ofCp = (xs: readonly CopyRow[]) => (cp ? xs.filter((x) => x.counterpartyId === cp.id || (x.counterpartyId === null && x.counterparty === cp.name)) : xs);
    const just = call.issued === JUST_ISSUED ? justIssued(ofCp(newestFirst(copy.issued)), kstDate(now)) : null;
    const day = call.issued && call.issued !== JUST_ISSUED ? call.issued : null;
    const onIt = (xs: readonly CopyRow[]) => (day ? xs.filter((x) => [x.date, x.issueDate].some((d) => d?.endsWith(day))) : xs);
    const rows = cp ? ofCp(pool) : just ? [just] : onIt(pool);
    if (!cp && new Set(rows.map((x) => x.counterpartyId ?? x.counterparty)).size > 1) return out('needs_input', null, ['counterparty']);
    if (day && !onIt(rows).length) return out('empty');
    if (!rows.length) return out(copy.issuedFrom ? 'partial' : 'empty');
    const who = cp?.id ?? (new Set(rows.map((x) => x.counterpartyId)).size === 1 ? rows[0]!.counterpartyId : null);
    const rest = who ? newestFirst(copy.issued).filter((x) => x.counterpartyId === who && x.approvalNo && !rows.some((r) => r.approvalNo === x.approvalNo)) : [];
    const sources = amendSourcesOf(copy, [...rows, ...rest]);
    if (!sources.length && rows.every((r) => !copy.counterparties.some((c) => c.id === r.counterpartyId))) return out('unknown_counterparty');
    const open = sources.filter((x) => !x.cancelled && !x.replaced);
    if (!open.length) return out('not_amendable');
    if (open.length === 1 && amendCurrent(open[0]!).total <= 0) return out('nothing_left');
    const named = just ? [just.approvalNo!] : res || !cp ? rows.map((x) => x.approvalNo ?? '') : [];
    turn.amends.push({ originals: sources, named, said: settleDay(rows, this.amendSaid(copy, now, call, open, just?.approvalNo ?? null, turn)) });
    return out('amend_card_shown');
  }

  private amendSaid(copy: PhoneCopy | null, now: number, call: Extract<DomainCall, { tool: 'invoice_amend' }>, open: readonly AmendSource[], just: string | null, turn: Turn): AmendSaid {
    const said: AmendSaid = {};
    const today = kstDate(now);
    const d = call.date ? draftDate(today, call.date.monthOffset, call.date.day) : null;
    if (d && d !== 'bad') Object.assign(said, { issueDate: d }, call.date!.to ? { dateTo: true } : {});
    const amt = this.amount(call.amount);
    if (amt) Object.assign(said, amendSaidMoney(amt.value, heardFor(call.heard, open, call.issued, just), copy?.vatDefault ?? 'separate'));
    const item = call.item === null ? null : cleanItem(call.item);
    if (item) said.item = item;
    if (call.issued && call.issued !== JUST_ISSUED) said.issued = call.issued;
    const what = saysWhy(turn.user);
    if (what) said.what = what;
    return said;
  }

  private amount(a: DraftAmount): { value: number; vat: Vat | null } | null {
    if (a === null) return null;
    if ('value' in a) return validAmount(a.value) ? { value: a.value, vat: null } : null;
    const m = slotPattern.exec(a.slot);
    const field = m?.[2]!.split('.')[1];
    if (!m || (field !== 'supply' && field !== 'total')) return null;
    const v = this.slotValue(m[1]!, m[2]!);
    return typeof v === 'number' && validAmount(v) ? { value: v, vat: field === 'total' ? 'included' : 'separate' } : null;
  }

  private slotValue(ref: string, path: string): number | string | null {
    const rows = this.results.get(ref)?.rows;
    if (!rows) return null;
    if (path === 'count') return rows.length;
    const [pos, field] = path.split('.') as [string, string];
    if (pos === 'sum') return sumOf(rows, field as 'supply' | 'total');
    const row = pos === 'first' ? rows[0] : pos === 'last' ? rows.at(-1) : null;
    if (!row) return null;
    if (field === 'date') return row.date;
    if (field === 'counterparty') return row.counterparty;
    if (field === 'approvalNo') return row.approvalNo ?? null;
    if (row.total === null) return null;
    return field === 'total' ? row.total : supplyOfRow({ total: row.total, supply: row.supply });
  }

  private checkReply(st: State, s: Session, turn: Turn, output: unknown): CheckedReply<PhoneReplyKind, AgentAsk> {
    try {
      return checkAgentReply<PhoneReplyKind, AgentAsk>(output, {
        kinds: KINDS,
        asks: ASKS,
        hasToken: (tok) => s.red.map.has(tok),
        sawToken: (tok) => turn.message.includes(tok),
        hasRef: (ref) => this.results.has(ref),
        canShow: (ref) => this.results.has(ref) || turn.frameRefs.has(ref) || st.drafts.some((d) => d.ref === ref && d.state !== 'discarded'),
        fallbackText: PHONE_FALLBACK_TEXT,
        numberText: PHONE_NUMBER_TEXT,
        blockedText: PHONE_BLOCKED_TEXT,
        ledger: turn.done.size > 0 || turn.frameRefs.size > 0 || turn.facts || this.results.size > 0,
        uncheckedText: PHONE_UNCHECKED_TEXT,
        userText: turn.user,
        askText: (a) => PHONE_ASK_TEXT[a],
        badSlot: (k, a, refs) => {
          const show = refs.length ? refs : [...new Set(turn.made)].slice(-AGENT_SHOW_MAX);
          if (a && !(a === 'vat' && turn.created.length > 0)) return { kind: k, text: PHONE_ASK_TEXT[a], show, ask: a, filtered: 'slot' };
          return { kind: k, text: show.length ? PHONE_NUMBER_TEXT : PHONE_FALLBACK_TEXT, show, ask: null, filtered: 'slot' };
        },
      });
    } catch (e) {
      throw e instanceof ReplyShapeError ? new PhoneChatError('chat.bad_response') : e;
    }
  }

  private async finish(st: State, s: Session, copy: PhoneCopy | null, now: number, said: string, turn: Turn, reply: CheckedReply<PhoneReplyKind, AgentAsk>): Promise<PhoneTurnResult> {
    const today = kstDate(now);
    const cpName = new Map((copy?.counterparties ?? []).map((c) => [c.id, c.name]));
    const valueOf = (tok: string): string | null => {
      const rec = s.red.map.recordOf(tok);
      const name = tok.startsWith('[NAME_') && rec?.startsWith('cp:') ? cpName.get(rec.slice(3)) : undefined;
      return name ?? s.red.map.valueOf(tok) ?? null;
    };
    const fillRe = new RegExp(`${TOKEN_RE.source}|${slotAnywhere().source}`, 'g');
    let missing = false;
    let text = reply.text;
    let ctxText = reply.text;
    if (!reply.filtered) {
      text = fillWithJosa(reply.text, fillRe, (m) => {
        if (m[3] === undefined) return valueOf(m[0]);
        const v = this.slotValue(m[3], m[4]!);
        if (v === null) {
          missing = true;
          return '';
        }
        return m[4] === 'count' ? String(v) : typeof v === 'number' ? won(v) : m[4]!.endsWith('.date') ? koDate(v, today) : v;
      });
      if (missing) text = PHONE_SLOT_MISSING_TEXT;
      ctxText = missing
        ? PHONE_SLOT_MISSING_TEXT
        : reply.text.replace(slotAnywhere(), (_m, ref: string, path: string) => {
            const v = this.slotValue(ref, path);
            if (path === 'count') return '(건수)';
            if (path.endsWith('.date')) return '(날짜)';
            if (path.endsWith('.approvalNo')) return '(승인번호)';
            if (typeof v === 'number') return s.red.map.token('AMT', won(v));
            return typeof v === 'string' && v ? s.red.map.token('NAME', v) : '(값)';
          });
    }
    if (turn.created.length && !SAYS_TODAY.test(text) && this.askedOtherDay(s, today, turn)) {
      const withDay = (v: string) => (v === PHONE_CARD_TEXT ? `${PHONE_TODAY_TEXT} ${v.slice(v.indexOf(' 맞으면') + 1)}` : `${v} ${PHONE_TODAY_TEXT}`);
      [text, ctxText] = [withDay(text), withDay(ctxText)];
    }
    const name = reply.filtered ? undefined : turn.unknownName?.trim();
    const unknown = name && !copy?.counterparties.some((c) => c.name === name) ? { name, text: `${name}${finalOf(name) ? fixJosa(name, '은 폰에 받아 둔 거래처 목록에 없어요.') : '은(는) 폰에 받아 둔 거래처 목록에 없어요.'}` } : undefined;
    const shownChoices = s.asked === 'counterparty' && s.choices.length && !unknown ? s.choices : undefined;
    const choices = reply.ask === 'counterparty' ? (turn.choices?.choices ?? shownChoices) : undefined;
    const chips = reply.ask ? this.chips(st, copy, reply.ask, choices) : [];
    if (reply.ask && !chips.length) [text, ctxText] = [text, ctxText].map((v) => askWithoutPick(v, reply.ask!, PHONE_ASK_TEXT)) as [string, string];
    if (choices) ctxText += choicesNote(s.red, (copy?.counterparties ?? []).filter((c) => choices.includes(c.id)));
    const slotRefs = reply.filtered ? [] : [...reply.text.matchAll(slotAnywhere())].map((m) => m[1]!);
    const show: PhoneShow[] = [];
    const shownCards = new Set<string>();
    const card = (ref: string) => {
      const d = st.drafts.find((x) => x.ref === ref && x.state !== 'discarded');
      if (!d || shownCards.has(ref)) return;
      shownCards.add(ref);
      show.push({ type: 'card', draft: { ...d }, counterparty: cpName.get(d.counterpartyId) ?? '' });
    };
    for (const ref of [...new Set([...reply.show, ...slotRefs])]) {
      const res = this.results.get(ref);
      if (res) show.push({ type: 'table', table: res.kind, title: res.title, rows: res.rows.map((x) => ({ date: x.date, counterparty: x.counterparty, total: x.total, approvalNo: x.approvalNo ?? null })), copy: res.copy });
      else card(ref);
    }
    for (const ref of turn.created) card(ref);
    for (const a of await this.amendCards(turn, today)) show.push({ type: 'amend', ...a });
    for (const cert of turn.certs) show.push({ type: 'cert', cert });
    for (const screen of turn.screens) if (screen !== 'issue' || !(turn.amends.length || turn.created.length || reply.ask)) show.push({ type: 'screen', screen });
    const userMsg = this.push(st, { from: 'user', text: said, ctx: capture(s.red, turn.user) ?? undefined, ...(turn.reaction ? { reaction: turn.reaction } : {}), ...(turn.replied ? { replyTo: turn.replied.id } : {}) });
    const shown = new Set([...turn.created, ...[...turn.done.values()].flatMap((o) => (o.status === 'card_updated' ? (o.ref ?? []) : []))]);
    const carded = [...new Set([...st.drafts.filter((d) => shown.has(d.ref)).map((d) => d.counterpartyId), ...turn.amends.flatMap((x) => x.originals.flatMap((o) => o.counterpartyId ?? []))])];
    const app = this.push(st, { from: 'app', text, kind: reply.kind, ...(carded.length ? { carded } : {}), ctx: capture(s.red, ctxText) ?? { t: PHONE_NUMBER_TEXT, e: {} } });
    const onCard = [...turn.done.values()].some((o) => o.ref !== null && o.status === 'needs_input');
    s.askedNew = reply.ask ? newInvoiceAsked(s.red, s, turn.user, copyRecords(copy), { wanting: turn.wanting, onCard, open: st.drafts.filter((d) => d.state === 'open').map((d) => d.counterpartyId) }) : null;
    s.asked = reply.ask;
    s.choices = [...(choices ?? [])];
    await this.save(st);
    return {
      kind: 'reply',
      id: app.id,
      text,
      show,
      ask: reply.ask && !(reply.ask === 'vat' && turn.created.length > 0) ? { kind: reply.ask, chips } : null,
      reply: reply.kind,
      filtered: reply.filtered,
      ...(unknown ? { unknown } : {}),
      user: { id: userMsg.id, reaction: turn.reaction },
    };
  }

  private async amendCards(turn: Turn, today: string): Promise<PhoneAmend[]> {
    if (!turn.amends.length) return [];
    const open = await this.ports.openAmends();
    const made: PhoneAmend[] = [];
    for (const { originals, said, named } of turn.amends) {
      const at = made.findIndex((x) => amendCardFits(x.card, originals, named));
      const up = made[at] ?? open.find((x) => !made.some((m) => m.id === x.id) && amendCardFits(x.card, originals, named));
      const next = up ? { id: up.id, card: amendCardAgain(up.card, originals, said, today, named) } : { id: this.ports.newId(), card: amendCardNew(originals, said, today, named) };
      if (at < 0) made.push(next);
      else made[at] = next;
    }
    return made;
  }

  private chips(st: State, copy: PhoneCopy | null, ask: AgentAsk, choices?: readonly string[]): AskChip[] {
    if (ask === 'counterparty') return counterpartyChips(copy?.counterparties ?? [], choices);
    if (ask === 'vat') return [{ label: '별도', text: '부가세 별도로' }, { label: '포함', text: '부가세 포함으로' }];
    if (ask === 'which_card') {
      return this.openCards(st, copy).map((d, i) => {
        const label = `${d.name} ${won(d.amount)}`;
        return { label, text: `${i + 1}번째 카드(${label})` };
      });
    }
    return [];
  }

  private async foldIfNeeded(): Promise<void> {
    const st = await this.load();
    const win = this.window(st);
    const users = win.map((m, i) => (m.from === 'user' ? i : -1)).filter((i) => i >= 0);
    if (users.length <= PHONE_TURNS_MAX) return;
    const cut = users[users.length - PHONE_TURNS_MAX / 2]!;
    const old = win.slice(0, cut);
    if (!old.length) return;
    let summary = st.fold?.summary ?? null;
    try {
      summary = await this.digest(st, old);
    } catch {
      // 요약 없이 접는다
    }
    st.fold = { summary, upto: old.at(-1)!.id };
    await this.save(st);
  }

  private async digest(st: State, old: readonly ChatMessage[]): Promise<MaskedText> {
    const now = this.ports.now();
    const s = this.open(now);
    const recs = copyRecords(this.ports.copy());
    const today = kstDate(now);
    const lines = old.map((m) => `(${koDate(kstDate(m.at), today)}) ${m.from === 'user' ? '사용자' : '앱'}: ${this.line(s, recs, m)}`);
    const text = s.red.apply(`${st.fold?.summary ? `[앞 요약]\n${rebind(s.red, st.fold.summary)}\n` : ''}[대화]\n${lines.join('\n')}`, { frame: 'none' }).redacted;
    const fold = async () => this.ports.model.respond({ toolset: 'chat_digest', text, replay: [], runToken: await this.runToken(s) });
    let r = await fold();
    if (r.status === 'error' && r.code === 'chat.budget_exceeded') {
      this.renew(s);
      r = await fold();
    }
    if (r.status !== 'completed' || r.toolCalls.length) {
      if (r.status === 'error' && (r.tokenInvalid || r.code === 'chat.unavailable')) s.token = null;
      throw new PhoneChatError('chat.bad_response');
    }
    const o = r.output as { summary?: unknown } | null;
    if (!o || typeof o !== 'object' || typeof o.summary !== 'string') throw new PhoneChatError('chat.bad_response');
    let sum = o.summary.replace(/\{[^{}]*\}/g, ' ').replace(/\s+/g, ' ').trim();
    if ([...sum].length > CHAT_DIGEST_MAX_CHARS) {
      const head = [...sum].slice(0, CHAT_DIGEST_MAX_CHARS).join('');
      const end = head.lastIndexOf('. ');
      sum = (end > CHAT_DIGEST_MAX_CHARS / 2 ? head.slice(0, end + 1) : head).replace(/\[[A-Z]*(?:_\d*)?$/, '').trim();
    }
    if (!sum || unsafeText(sum.replace(TOKEN_RE, ' '))) throw new PhoneChatError('chat.bad_response');
    const m = capture(s.red, sum);
    if (!m) throw new PhoneChatError('chat.bad_response');
    return m;
  }
}
