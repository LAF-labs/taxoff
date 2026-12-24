import { randomUUID } from 'node:crypto';
import { CHAT_CAPABILITIES, CHAT_REPLY, CHAT_REPLY_KINDS, CHAT_REPLY_MAX_CHARS, CHAT_SUGGEST_MAX, type RedactedText, type RespondRequest, type RespondResult, type RunToken } from '@sax/model';
import { CHAT_ADVICE_TEXT, braceTokens, chatAdviceMentioned, unsafeText } from '@sax/chat-core';
import { GatewayError } from '@sax/net';
import { TOKEN_RE, normalizeForRedaction, utf8Length } from '@sax/redaction';

export { CHAT_ADVICE_PATTERNS, CHAT_ADVICE_TEXT, chatAdviceMentioned, chatSecretShaped, unsafeText } from '@sax/chat-core';

/** 답 문장을 쓸 수 없을 때(식별자·링크·토큰이 섞임, 모델 거절)의 고정 안내 */
export const CHAT_FALLBACK_TEXT = '제가 잘 못 알아들었어요. 세금계산서라면 거래처랑 금액만 말씀해 주세요.';
/** 마스킹 뒤 입력 상한(바이트). intent_route_v1 maxInputBytes와 같다. 넘으면 잘라 보내지 않고 거부한다. */
export const CHAT_INPUT_MAX_BYTES = 2048;

export type ChatReplyKind = (typeof CHAT_REPLY_KINDS)[number];
export type ChatSuggestion = (typeof CHAT_CAPABILITIES)[number]['id'];

/** chat.respond 결과. filtered가 null이 아니면 reply는 엔진 고정 문구다. */
export interface ChatReply {
  reply: string;
  kind: ChatReplyKind;
  suggest: ChatSuggestion[];
  filtered: null | 'advice' | 'unsafe' | 'refusal';
}

/**
 * chat.turn_limit·chat.bad_tool_output·bad_text는 대화 에이전트(chat.step, chat-agent.ts)만 쓴다.
 * turn_limit: 한 사용자 턴에서 툴셋 턴 상한까지 도구를 부름. bad_tool_output: main이 준 도구 결과·화면 프레임이 열거형 계약 밖(C-10 구조 검사).
 */
export type ChatErrorCode =
  | 'chat.unavailable'
  | 'chat.bad_response'
  | 'chat.budget_exceeded'
  | 'chat.quota_exceeded'
  | 'chat.weekly_limit'
  | 'chat.subscription_required'
  | 'chat.device_suspended'
  | 'chat.signed_out'
  | 'chat.input_too_large'
  | 'chat.secret_rejected'
  | 'chat.turn_limit'
  | 'chat.bad_tool_output'
  | 'bad_text';

export interface ChatModel {
  respond: (req: RespondRequest) => Promise<RespondResult>;
}

function unsafeReply(text: string): boolean {
  return new RegExp(TOKEN_RE.source).test(braceTokens(normalizeForRedaction(text))) || unsafeText(text);
}

const CAPABILITY_IDS: ReadonlySet<string> = new Set(CHAT_CAPABILITIES.map((c) => c.id));
const KINDS: ReadonlySet<string> = new Set(CHAT_REPLY_KINDS);

export class ChatError extends Error {
  readonly code: ChatErrorCode;
  constructor(code: ChatErrorCode) {
    super(code);
    this.code = code;
  }
}

export const SCOPE_SPENT = 'gateway:run_budget_exceeded';

/**
 * 게이트웨이 대화 예산 범위(chatSessionId 실행 토큰). 예산은 범위마다 서버에 쌓이고 토큰을 다시 받아도 그대로다.
 * 사용자 턴의 첫 호출이 SCOPE_SPENT로 거절되면 renew로 새 범위를 열어 그 호출을 한 번 더 보낸다. 토큰 맵과 대화록은 범위와 따로 산다.
 */
export class ChatScope {
  private readonly issue: (chatSessionId: string) => Promise<RunToken>;
  private id = `chat_${randomUUID()}`;
  private token: RunToken | null = null;

  constructor(issue: (chatSessionId: string) => Promise<RunToken>) {
    this.issue = issue;
  }

  async runToken(): Promise<RunToken> {
    return (this.token ??= await this.issue(this.id));
  }

  renew(): void {
    this.id = `chat_${randomUUID()}`;
    this.token = null;
  }

  drop(): void {
    this.token = null;
  }
}

/** 어댑터 실패 이유 → 오류 코드. 응답 모양 문제는 bad_response, 예산·월 한도는 따로, 나머지는 경로 실패다. */
export function errorOf(reason: string | undefined): ChatErrorCode {
  if (reason === SCOPE_SPENT || reason === 'turn_limit') return 'chat.budget_exceeded';
  if (reason === 'gateway:quota_exceeded') return 'chat.quota_exceeded';
  if (reason === 'gateway:weekly_limit') return 'chat.weekly_limit';
  if (reason === 'gateway:scope_denied') return 'chat.subscription_required';
  if (reason === 'gateway:device_suspended') return 'chat.device_suspended';
  if (reason === 'gateway:signed_out') return 'chat.signed_out';
  if (reason === 'gateway:pii_tripwire' || reason === 'guard:pii_tripwire') return 'chat.secret_rejected';
  if (reason && ['output_schema_mismatch', 'toolset_digest_mismatch', 'unexpected_item', 'tool_call_rejected', 'gateway:bad_response', 'toolset_mismatch'].includes(reason)) return 'chat.bad_response';
  return 'chat.unavailable';
}

export const thrownErrorOf = (e: unknown): ChatErrorCode => (e instanceof GatewayError ? errorOf(`gateway:${e.code.slice('gateway.'.length)}`) : 'chat.unavailable');

/**
 * 마스킹된 문장 하나로 chat_reply를 부르고 결과를 검증한다. runToken은 대화 세션 범위(intent.resolve와 같은 토큰·예산).
 * 던지는 ChatError의 code가 main에 가는 오류 코드다.
 */
export async function chatRespond(model: ChatModel, input: RedactedText, runToken: RunToken, chatSessionId: string): Promise<ChatReply> {
  if (utf8Length(input) > CHAT_INPUT_MAX_BYTES) throw new ChatError('chat.input_too_large');
  let r: RespondResult;
  try {
    r = await model.respond({
      toolset: CHAT_REPLY.id,
      messages: [{ role: 'user', content: [{ type: 'input_text', text: input }] }],
      replay: [],
      runToken,
      chatSessionId: chatSessionId as RespondRequest['chatSessionId'],
    });
  } catch (e) {
    throw new ChatError(thrownErrorOf(e));
  }
  if (r.status === 'refusal') return { reply: CHAT_FALLBACK_TEXT, kind: 'out_of_scope', suggest: [], filtered: 'refusal' };
  if (r.status !== 'completed') throw new ChatError(errorOf(r.reason));
  if (r.toolCalls.length) throw new ChatError('chat.bad_response');
  return checkOutput(r.output);
}

/** 출력 검증(어댑터의 스키마 검증 뒤에 한 번 더: 이 함수만으로도 안전해야 한다). */
export function checkOutput(out: unknown): ChatReply {
  const o = out as { kind?: unknown; reply?: unknown; suggest?: unknown } | null;
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new ChatError('chat.bad_response');
  const keys = Object.keys(o).sort();
  if (keys.join(',') !== 'kind,reply,suggest') throw new ChatError('chat.bad_response');
  if (typeof o.kind !== 'string' || !KINDS.has(o.kind) || typeof o.reply !== 'string' || !Array.isArray(o.suggest)) throw new ChatError('chat.bad_response');
  if (o.suggest.length > CHAT_SUGGEST_MAX || !o.suggest.every((s) => typeof s === 'string' && CAPABILITY_IDS.has(s))) throw new ChatError('chat.bad_response');
  const kind = o.kind as ChatReplyKind;
  const suggest = [...new Set(o.suggest as ChatSuggestion[])];
  const reply = o.reply.replace(/\s+/g, ' ').trim();
  if (kind === 'tax_advice') return { reply: CHAT_ADVICE_TEXT, kind, suggest, filtered: 'advice' };
  if (!reply || [...reply].length > CHAT_REPLY_MAX_CHARS) throw new ChatError('chat.bad_response');
  if (chatAdviceMentioned(reply)) return { reply: CHAT_ADVICE_TEXT, kind, suggest, filtered: 'advice' };
  if (unsafeReply(reply)) return { reply: CHAT_FALLBACK_TEXT, kind, suggest, filtered: 'unsafe' };
  return { reply, kind, suggest, filtered: null };
}
