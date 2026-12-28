import fs from 'node:fs';
import ajv2020 from 'ajv/dist/2020.js';
import type { KeyObject } from 'node:crypto';
import type { ValidateFunction } from 'ajv';
import { AGENT_TOOLSETS, BROWSER_AGENT, CHAT_AGENT, JEV_LATEST, COMPUTER_USE, DECISION_CHOICE_MAX_CHARS, DECISION_MAX_CHOICES, DECISION_PICK, DECISION_STATE_MAX_CHARS, MASKED_SHOT_MAX_BYTES, CHAT_DIGEST, CHAT_PHONE, CHAT_REPLY, PAGE_JUDGE, PHONE_ONLY_TOOLSETS, PHONE_TOOLSETS, QUERY_PARSE, canonicalJson, readReleasedToolsets, replayRounds, selectorRepair, toolsetVersion, versionDigest, type BundleCatalog, type LoadedBundle, type ReleasedToolsets, type ToolsetDef, type ToolsetVersion } from '@sax/model';
import { piiTripwire } from '@sax/net';
import { type CrashReport } from '@sax/redaction';
import {
  b64u,
  canonical,
  ed25519RawPublic,
  fail,
  fromB64u,
  hmacHex,
  jcs,
  kstDay,
  kstMonth,
  memoryLimits,
  randomToken,
  safeEqual,
  sha256hex,
  signCtx,
  verifyCtx,
  type DeviceClaims,
  type Limits,
  type Sql,
} from '@sax/svc-shared';
import { GATEWAY, LIMIT_PRICES, WEEKLY, WORK_PASS_MS, ZERO_PRICES, limitWeek, type Prices } from './constants.ts';
import { ProviderError, type ModelProvider, type ProviderUsage } from './providers.ts';
import { NtsUnavailable, type BizStatus, type BizStatusSource } from './nts.ts';

const Ajv2020 = ajv2020.default as typeof import('ajv').default;
const SCHEMA_ID = 'https://sovereign-ax.dev/schemas/gateway-request.schema.json';

/** 정본 스키마는 packages/net/schemas 한 곳(B-20). 게이트웨이는 그 파일을 그대로 읽는다(사본 없음). */
export function loadRequestValidators(): { decide: ValidateFunction; respond: ValidateFunction } {
  const netEntry = new URL(import.meta.resolve('@sax/net'));
  const schema = JSON.parse(fs.readFileSync(new URL('../schemas/gateway-request.schema.json', netEntry), 'utf8')) as object;
  const ajv = new Ajv2020({ allErrors: false, strict: false });
  ajv.addSchema(schema);
  return { decide: ajv.getSchema(`${SCHEMA_ID}#/$defs/decide`)!, respond: ajv.getSchema(`${SCHEMA_ID}#/$defs/respond`)! };
}

/** 판정·에이전트 기본 모델: OpenRouter 라우터 typesafe/jev-router(요청마다 모델·추론 강도를 고른다, tools·structured_outputs, 2026-11-13 목록). 공급자 고정 없이 부른다(RespondSpec.unpinned). */
export const DEFAULT_AGENT_MODEL = 'typesafe/jev-router';
/** browser_agent 한 걸음이 jev에서 실패(상류 오류·미완료·출력 스키마 어긋남)하면 같은 걸음을 이 모델로 한 번 더 부른다(대표 2026-12-21 "jev로 해보고 안되면 dsv4.1f1214로"). */
export const DEFAULT_AGENT_FALLBACK_MODEL = 'deepseek/deepseek-v4.1-flash-1214';
/**
 * 결정 모델(decision_pick) 기본: OpenRouter decisions의 TypeSafe Jev 별칭(대표 2026-11-16 "jev만, latest로"). 2026-11-16 비교(칸 고르기·L1)에서
 * 0.4초로 고르고 지어내지 않았다. 문맥 262K라 Clef/Flash의 약 2,000토큰 조용한 절단이 없다. 입력 100만 토큰당 $0.042, 출력 0.
 * 별칭이 풀린 버전은 응답마다 ops_stats(surface model:<이름>)에 센다. 버전이 바뀌면 이벤트 upstream_decisions_model_changed.
 */
export const DEFAULT_DECISION_MODEL = JEV_LATEST;

/** decision_pick 메시지 글(JSON {state, choices}). 형식·크기가 어긋나면 null. */
export function decisionInput(text: string): { state: string; choices: Record<string, string> } | null {
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  const v = o as { state?: unknown; choices?: unknown };
  if (!v || typeof v !== 'object' || Object.keys(v).sort().join(',') !== 'choices,state') return null;
  if (typeof v.state !== 'string' || !v.state.length || v.state.length > DECISION_STATE_MAX_CHARS) return null;
  if (!v.choices || typeof v.choices !== 'object' || Array.isArray(v.choices)) return null;
  const e = Object.entries(v.choices as Record<string, unknown>);
  if (e.length < 2 || e.length > DECISION_MAX_CHOICES) return null;
  if (!e.every(([k, d]) => /^[A-Za-z0-9_]{1,16}$/.test(k) && typeof d === 'string' && d.length > 0 && d.length <= DECISION_CHOICE_MAX_CHARS)) return null;
  return { state: v.state, choices: Object.fromEntries(e) as Record<string, string> };
}

export function gatewayToolsets(): Map<string, ToolsetDef> {
  const sr = selectorRepair(['x']);
  for (const t of sr.tools) {
    const props = (t.parameters as { properties: Record<string, unknown> }).properties;
    if (props.scopeId) props.scopeId = { type: 'string', pattern: '^[A-Za-z0-9_.-]{1,64}$' };
  }
  return new Map<string, ToolsetDef>([
    [sr.id, sr],
    [QUERY_PARSE.id, QUERY_PARSE],
    [CHAT_REPLY.id, CHAT_REPLY],
    [CHAT_AGENT.id, CHAT_AGENT],
    [PAGE_JUDGE.id, PAGE_JUDGE],
    [BROWSER_AGENT.id, BROWSER_AGENT],
    [COMPUTER_USE.id, COMPUTER_USE],
    [CHAT_PHONE.id, CHAT_PHONE],
    [CHAT_DIGEST.id, CHAT_DIGEST],
    [DECISION_PICK.id, DECISION_PICK],
  ]);
}

/** 폰(mobile) 토큰이 /v1/decide로 부를 수 있는 번들(ADR-051 대표 결정 2: chat_route_v1 하나만). 다른 번들·실행 범위 판정은 닫혀 있다. */
export const PHONE_DECIDE_BUNDLES = ['chat_route_v1'] as const;

/** 대화 판정 번들과, 주간 한도에 닿아도 이어 가는 일 시키는 답(act). 앱에 일을 시키거나 열린 카드·진행 중인 발급을 고치는 말이다 */
const ROUTE_BUNDLE = 'chat_route_v1';
const WORK_ACTS: ReadonlySet<string> = new Set(['task', 'followup']);
/** 한도에 닿은 뒤 일 시키는 대화에서만 부르는 툴셋(PC 대화 에이전트, 폰 대화). 다른 대화 툴셋은 한도에서 멈춘다 */
const WORK_TOOLSETS: ReadonlySet<string> = new Set([CHAT_AGENT.id, CHAT_PHONE.id]);
const CHAT_SCOPE_TOOLSETS: ReadonlySet<string> = new Set([CHAT_REPLY.id, CHAT_AGENT.id, CHAT_PHONE.id, CHAT_DIGEST.id]);

/** 판정 답 배열에서 act 선택 값. 꼴이 다르면 null */
export function routeAct(answers: unknown): string | null {
  if (!Array.isArray(answers)) return null;
  const a = answers.find((x) => (x as { name?: unknown })?.name === 'act') as { type?: unknown; choice?: unknown } | undefined;
  return a && a.type === 'choice' && typeof a.choice === 'string' ? a.choice : null;
}

/** 역할이 이 번들로 판정을 부를 수 있는가. 데스크톱은 전부, 폰은 PHONE_DECIDE_BUNDLES만. */
export function decideAllowed(role: 'desktop' | 'mobile', bundleId: unknown): boolean {
  if (typeof bundleId !== 'string') return false;
  return role === 'mobile' ? (PHONE_DECIDE_BUNDLES as readonly string[]).includes(bundleId) : true;
}

export function toolsetAllowed(role: 'desktop' | 'mobile', toolset: unknown): boolean {
  if (typeof toolset !== 'string') return false;
  return role === 'mobile' ? (PHONE_TOOLSETS as readonly string[]).includes(toolset) : !(PHONE_ONLY_TOOLSETS as readonly string[]).includes(toolset);
}

function hasImage(v: unknown, depth = 0): boolean {
  if (depth > 32) return true;
  if (Array.isArray(v)) return v.some((x) => hasImage(x, depth + 1));
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (o.type === 'input_image' || o.type === 'input_file' || 'image_url' in o || 'file_data' in o) return true;
    return Object.values(o).some((x) => hasImage(x, depth + 1));
  }
  return false;
}

export interface RunClaims {
  v: 1;
  typ: 'run';
  acc: string;
  dev: string;
  sh: string;
  k: 'run' | 'chat';
  iat: number;
  exp: number;
}

export interface GatewayDeps {
  db: Sql;
  provider: ModelProvider;
  catalog: BundleCatalog;
  toolsets?: Map<string, ToolsetDef>;
  released?: ReleasedToolsets;
  runKey: KeyObject;
  cacheSecret: Buffer;
  sidKey: Buffer;
  tagKey: Buffer;
  scopeKey: Buffer;
  models: { decide: string; respond: string; agent?: string; agentFallback?: string; vision?: string; decision?: string };
  monthlyTokens?: number;
  dailySpendMicroUsd?: number;
  prices?: Prices;
  weekly?: { krw: number; krwPerUsd: number };
  limitPrices?: Required<Prices>;
  nts: BizStatusSource;
  limits?: Limits;
  onEvent?: (event: string) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

type Who = Pick<DeviceClaims, 'acc' | 'dev'> & { tier?: DeviceClaims['tier']; role?: DeviceClaims['role'] };

/** 호출한 쪽: 연결이 끊기면 상류를 멈추는 신호와, 요청을 받은 때(performance.now). 없으면 서비스 진입 시각 */
export interface CallOrigin {
  signal?: AbortSignal;
  t0?: number;
}

interface ChatBound {
  signal: AbortSignal;
  endAt: number;
  gone?: AbortSignal;
}

function chatBound(origin: CallOrigin | undefined, totalMs: number): ChatBound {
  const left = Math.max(0, Math.floor(totalMs - (performance.now() - (origin?.t0 ?? performance.now()))));
  const deadline = AbortSignal.timeout(left);
  return { signal: origin?.signal ? AbortSignal.any([deadline, origin.signal]) : deadline, endAt: performance.now() + left, gone: origin?.signal };
}

const isRefusal = (output: Array<Record<string, unknown>>) => output.some((i) => i.type === 'message' && Array.isArray(i.content) && (i.content as Array<{ type?: string }>).some((c) => c?.type === 'refusal'));

const failOutcome = (bound: ChatBound | undefined) => (bound?.gone?.aborted ? 'client_gone' : bound?.signal.aborted ? 'deadline' : 'upstream_error');

export class GatewayService {
  readonly now: () => number;
  private readonly d: GatewayDeps;
  private readonly v = loadRequestValidators();
  private readonly toolsets: Map<string, ToolsetDef>;
  private readonly versions: Map<string, ToolsetVersion>;
  private readonly withoutDigest: Map<string, string>;
  private readonly runPub: Buffer;
  readonly limits: Limits;

  constructor(d: GatewayDeps) {
    this.d = d;
    this.now = d.now ?? Date.now;
    this.toolsets = d.toolsets ?? gatewayToolsets();
    const released = d.released ?? readReleasedToolsets();
    const current = [...this.toolsets.values()].map(toolsetVersion);
    this.versions = new Map([...Object.entries(released.versions), ...current.map((v) => [versionDigest(v), v] as const)]);
    this.withoutDigest = new Map(current.map((v) => [v.id, released.withoutDigest[v.id] ?? versionDigest(v)]));
    this.runPub = ed25519RawPublic(d.runKey);
    this.limits = d.limits ?? memoryLimits(this.now);
  }

  private readonly outputValidators = new Map<string, ValidateFunction>();
  private outputValid(digest: string, v: ToolsetVersion, r: { status: string; output: Array<Record<string, unknown>> }): boolean {
    if (r.status !== 'completed') return false;
    const texts = r.output.flatMap((i) => (i.type === 'message' && Array.isArray(i.content) ? (i.content as Array<{ type?: string; text?: unknown }>).filter((c) => c?.type === 'output_text').map((c) => String(c.text)) : []));
    if (texts.length !== 1 || r.output.some((i) => i.type !== 'message' && i.type !== 'reasoning')) return false;
    let o: unknown;
    try {
      o = JSON.parse(texts[0]!);
    } catch {
      return false;
    }
    let check = this.outputValidators.get(digest);
    if (!check) this.outputValidators.set(digest, (check = new Ajv2020({ strict: false }).compile(v.output.schema)));
    return check(o);
  }

  private event(e: string): void {
    this.d.onEvent?.(e);
  }

  async issueRunToken(who: Who, scope: { runId: string } | { chatSessionId: string }): Promise<{ runToken: string; expiresAt: number; budget: { l1: number; l2: number } }> {
    const k: 'run' | 'chat' = 'runId' in scope ? 'run' : 'chat';
    const id = 'runId' in scope ? scope.runId : scope.chatSessionId;
    if (who.role === 'mobile' && k !== 'chat') fail('account.scope_denied');
    const sh = hmacHex(this.d.scopeKey, 'SAX-run-scope-v1', '\u0000', who.acc, '\u0000', k, '\u0000', id).slice(0, 32);
    const now = this.now();
    const exp = now + GATEWAY.runTokenTtlMs;
    await this.d.db.run('INSERT INTO run_scopes (scope_hash, kind, l1, l2_calls, l2_turns, expires_at) VALUES ($1, $2, 0, 0, 0, $3) ON CONFLICT (scope_hash) DO UPDATE SET expires_at = $3', [sh, k, exp]);
    const claims: RunClaims = { v: 1, typ: 'run', acc: who.acc, dev: who.dev, sh, k, iat: now, exp };
    const runToken = `sxr1.${b64u(Buffer.from(jcs(claims)))}.${b64u(signCtx('SAX-run-token-v1', claims, this.d.runKey))}`;
    return { runToken, expiresAt: exp, budget: k === 'run' ? { l1: GATEWAY.l1PerRun, l2: GATEWAY.l2PerRun } : { l1: GATEWAY.l1PerChat, l2: GATEWAY.l2PerChat } };
  }

  verifyRunToken(token: string, who: Who): RunClaims {
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== 'sxr1') fail('gateway.run_token_invalid');
    let claims: RunClaims;
    try {
      claims = JSON.parse(fromB64u(parts[1]!).toString('utf8')) as RunClaims;
    } catch {
      return fail('gateway.run_token_invalid');
    }
    if (!claims || typeof claims !== 'object' || !canonical(claims, parts[1]!)) fail('gateway.run_token_invalid');
    if (!verifyCtx('SAX-run-token-v1', claims, this.runPub, fromB64u(parts[2]!))) fail('gateway.run_token_invalid');
    if (claims.v !== 1 || claims.typ !== 'run' || claims.exp <= this.now() || claims.acc !== who.acc || claims.dev !== who.dev) fail('gateway.run_token_invalid');
    return claims;
  }

  private async weekSpent(acc: string): Promise<{ spent: number; budget: number; resetAt: number }> {
    const w = this.d.weekly ?? WEEKLY;
    const { week, resetAt } = limitWeek(this.now());
    const r = await this.d.db.one<{ c: number }>('SELECT cost_micro_usd AS c FROM usage_weekly WHERE account_id = $1 AND week = $2', [acc, week]);
    return { spent: Number(r?.c ?? 0), budget: (w.krw / w.krwPerUsd) * 1_000_000, resetAt };
  }

  /** 대화 범위 호출의 주간 한도. pass면 한도를 넘어도 보낸다(판정, 일 시키는 대화의 에이전트 턴) */
  async weeklyCheck(who: Who, pass?: () => Promise<boolean>): Promise<void> {
    const { spent, budget, resetAt } = await this.weekSpent(who.acc);
    if (spent < budget || (pass && (await pass()))) return;
    this.event('weekly_limit');
    fail('gateway.weekly_limit', { retryAfterSec: Math.max(1, Math.ceil((resetAt - this.now()) / 1000)) });
  }

  /** 앱 표시용: 이번 주 대화 사용량(%, 0~100 정수)과 다음 초기화 시각 */
  async weeklyUsage(who: Who): Promise<{ percent: number; resetAt: number }> {
    const { spent, budget, resetAt } = await this.weekSpent(who.acc);
    return { percent: Math.min(100, Math.floor((spent / budget) * 100)), resetAt };
  }

  async chatDays(accountId: string, since: number): Promise<number> {
    const surfaces = [...CHAT_SCOPE_TOOLSETS];
    const rows = await this.d.db.all<{ at: number }>(`SELECT at FROM call_records WHERE account_id = $1 AND at >= $2 AND surface IN (${surfaces.map((_, i) => `$${i + 3}`).join(', ')})`, [accountId, since, ...surfaces]);
    return new Set(rows.map((r) => kstDay(Number(r.at)))).size;
  }

  private async workPass(sh: string): Promise<boolean> {
    const r = await this.d.db.one<{ w: number }>('SELECT work_until AS w FROM run_scopes WHERE scope_hash = $1', [sh]);
    return Number(r?.w ?? 0) > this.now();
  }

  private async spendPaused(): Promise<boolean> {
    const r = await this.d.db.one<{ c: number }>('SELECT cost_micro_usd AS c FROM spend_daily WHERE day = $1', [kstDay(this.now())]);
    if (Number(r?.c ?? 0) < (this.d.dailySpendMicroUsd ?? GATEWAY.dailySpendMicroUsd)) return false;
    this.event('spend_paused');
    return true;
  }

  private async tokensThisMonth(acc: string): Promise<number> {
    const r = await this.d.db.one<{ t: number }>('SELECT input_tokens + output_tokens AS t FROM usage_monthly WHERE account_id = $1 AND month = $2', [acc, kstMonth(this.now())]);
    return Number(r?.t ?? 0);
  }

  safetyId(acc: string): string {
    return hmacHex(this.d.sidKey, acc, kstMonth(this.now())).slice(0, 32);
  }

  cacheKey(acc: string, kind: 'b' | 't', id: string): string {
    return `acct:${hmacHex(this.d.cacheSecret, acc).slice(0, 32)}:${kind}:${id}`;
  }

  tag(who: Who, runToken: string, item: unknown): string {
    return hmacHex(this.d.tagKey, who.acc, '\u0000', who.dev, '\u0000', runToken, '\u0000', canonicalJson(item));
  }

  private async abuseHit(dev: string): Promise<void> {
    const id = await this.limits.idSalt('gw-abuse').hash(dev);
    const h = await this.limits.limiter.hit(`abuse:${id}`, GATEWAY.abuseThreshold, GATEWAY.abuseWindowMs);
    if (h.n !== GATEWAY.abuseThreshold) return;
    await this.limits.limiter.hit(`abuse-block:${id}`, 0, GATEWAY.abuseWindowMs);
    await this.limits.limiter.reset(`abuse:${id}`, GATEWAY.abuseWindowMs);
    this.event('abuse_block');
  }

  private async abuseBlocked(dev: string): Promise<void> {
    const b = await this.limits.limiter.count(`abuse-block:${await this.limits.idSalt('gw-abuse').hash(dev)}`, GATEWAY.abuseWindowMs);
    if (b.n > 0) fail('policy.rate_limited', { retryAfterSec: b.retryAfterSec });
  }

  private async withRetry<T>(fn: () => Promise<T>, retries: number = GATEWAY.providerRetries, bound?: ChatBound, spent?: { usage: ProviderUsage | null }): Promise<T> {
    const sleep = this.d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    for (let i = 0; ; i++) {
      try {
        return await fn();
      } catch (e) {
        if (spent && e instanceof ProviderError && e.usage) spent.usage = e.usage;
        if (!(e instanceof ProviderError) || !e.retryable || i >= retries) fail('gateway.upstream_error');
        const backoff = GATEWAY.backoffBaseMs * 2 ** i + Math.floor(Math.random() * GATEWAY.backoffBaseMs);
        if (bound && (bound.signal.aborted || bound.endAt - performance.now() - backoff < GATEWAY.chatRetryMinMs)) fail('gateway.upstream_error');
        await sleep(backoff);
      }
    }
  }

  private lastDecisionModel: string | null = null;
  private async modelSeen(model: string): Promise<void> {
    const m = String(model).replace(/[^A-Za-z0-9._/~-]/g, '').slice(0, 64);
    if (this.lastDecisionModel && this.lastDecisionModel !== m) this.event('upstream_decisions_model_changed');
    this.lastDecisionModel = m;
    await this.d.db.run('INSERT INTO ops_stats (day, surface, outcome, n, latency_ms_sum) VALUES ($1, $2, $3, 1, 0) ON CONFLICT (day, surface, outcome) DO UPDATE SET n = ops_stats.n + 1', [kstDay(this.now()), `model:${m}`, 'seen']);
  }

  private async meter(who: Who, surface: string, usage: ProviderUsage | null, outcome: string, latencyMs: number, kind: 'decide' | 'respond', scope: 'run' | 'chat'): Promise<void> {
    const now = this.now();
    const p = this.d.prices ?? ZERO_PRICES;
    await this.d.db.run('INSERT INTO ops_stats (day, surface, outcome, n, latency_ms_sum) VALUES ($1, $2, $3, 1, $4) ON CONFLICT (day, surface, outcome) DO UPDATE SET n = ops_stats.n + 1, latency_ms_sum = ops_stats.latency_ms_sum + $4', [
      kstDay(now),
      surface,
      outcome,
      Math.max(0, Math.round(latencyMs)),
    ]);
    if (!usage) return;
    const lp = this.d.limitPrices ?? LIMIT_PRICES;
    const lk = kind === 'decide' ? 'decide' : (AGENT_TOOLSETS as readonly string[]).includes(surface) ? 'agent' : 'respond';
    const cached = Math.min(usage.cachedTokens ?? 0, usage.inputTokens);
    const limitCost = usage.costUsd !== undefined ? Math.ceil(usage.costUsd * 1_000_000) : Math.ceil((lp[`${lk}In`] * (usage.inputTokens - cached) + lp[`${lk}Cached`] * cached + lp[`${lk}Out`] * usage.outputTokens) / 1_000_000);
    if (scope === 'chat') {
      await this.d.db.run('INSERT INTO usage_weekly (account_id, week, cost_micro_usd) VALUES ($1, $2, $3) ON CONFLICT (account_id, week) DO UPDATE SET cost_micro_usd = usage_weekly.cost_micro_usd + $3', [who.acc, limitWeek(now).week, limitCost]);
    }
    const cost = Math.round(((kind === 'decide' ? p.decideIn : p.respondIn) * usage.inputTokens + (kind === 'decide' ? p.decideOut : p.respondOut) * usage.outputTokens) / 1_000_000);
    await this.d.db.tx(async (q) => {
      await q.run(
        'INSERT INTO usage_monthly (account_id, month, input_tokens, output_tokens, cost_micro_usd) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (account_id, month) DO UPDATE SET input_tokens = usage_monthly.input_tokens + $3, output_tokens = usage_monthly.output_tokens + $4, cost_micro_usd = usage_monthly.cost_micro_usd + $5',
        [who.acc, kstMonth(now), usage.inputTokens - cached, usage.outputTokens, cost],
      );
      await q.run('INSERT INTO call_records (call_id, account_id, device_id, at, surface, input_tokens, output_tokens) VALUES ($1, $2, $3, $4, $5, $6, $7)', [randomToken(16), who.acc, who.dev, now, surface, usage.inputTokens, usage.outputTokens]);
      await q.run('INSERT INTO spend_daily (day, cost_micro_usd) VALUES ($1, $2) ON CONFLICT (day) DO UPDATE SET cost_micro_usd = spend_daily.cost_micro_usd + $2', [kstDay(now), limitCost]);
    });
  }

  private async consume(sh: string, k: 'run' | 'chat', what: 'l1' | 'l2_new' | 'l2_turn' | 'agent', maxTurns: number): Promise<void> {
    await this.d.db.tx(async (q) => {
      const r = await q.one<{ l1: number; l2_calls: number; l2_turns: number; agent_calls: number; expires_at: number }>(`SELECT l1, l2_calls, l2_turns, agent_calls, expires_at FROM run_scopes WHERE scope_hash = $1${q.forUpdate}`, [sh]);
      if (!r) fail('gateway.run_token_invalid');
      if (what === 'agent') {
        if (k !== 'run' || r!.agent_calls >= GATEWAY.agentPerRun) fail('gateway.run_budget_exceeded');
        await q.run('UPDATE run_scopes SET agent_calls = agent_calls + 1 WHERE scope_hash = $1', [sh]);
        return;
      }
      const l1Max = k === 'run' ? GATEWAY.l1PerRun : GATEWAY.l1PerChat;
      const l2Max = k === 'run' ? GATEWAY.l2PerRun : GATEWAY.l2PerChat;
      if (what === 'l1') {
        if (r!.l1 >= l1Max) fail('gateway.run_budget_exceeded');
        await q.run('UPDATE run_scopes SET l1 = l1 + 1 WHERE scope_hash = $1', [sh]);
      } else if (what === 'l2_new') {
        if (r!.l2_calls >= l2Max) fail('gateway.run_budget_exceeded');
        await q.run('UPDATE run_scopes SET l2_calls = l2_calls + 1 WHERE scope_hash = $1', [sh]);
      } else {
        if (r!.l2_calls === 0 || r!.l2_turns >= l2Max * (maxTurns - 1)) fail('gateway.run_budget_exceeded');
        await q.run('UPDATE run_scopes SET l2_turns = l2_turns + 1 WHERE scope_hash = $1', [sh]);
      }
    });
  }

  async decide(who: Who, body: unknown, origin?: CallOrigin): Promise<{ model: string; answers: unknown; usage: { input_tokens: number; output_tokens: number }; questionsDigest: string }> {
    if (!this.v.decide(body)) fail('gateway.param_rejected');
    await this.abuseBlocked(who.dev);
    const b = body as { bundleId: string; bundleDigest: string; input: string; runToken: string };
    if (!decideAllowed(who.role ?? 'desktop', b.bundleId)) fail('account.scope_denied');
    const bundle: LoadedBundle | undefined = this.d.catalog.get(b.bundleId);
    if (!bundle || !safeEqual(bundle.digest, b.bundleDigest)) fail('gateway.digest_mismatch');
    if (Buffer.byteLength(b.input, 'utf8') > bundle!.def.maxInputBytes) fail('gateway.param_rejected');
    if (piiTripwire(b.input)) {
      this.event('pii_tripwire');
      await this.abuseHit(who.dev);
      fail('gateway.pii_tripwire');
    }
    const rt = this.verifyRunToken(b.runToken, who);
    if (who.role === 'mobile' && rt.k !== 'chat') fail('gateway.run_token_invalid');
    const used = await this.tokensThisMonth(who.acc);
    const limit = this.d.monthlyTokens ?? GATEWAY.monthlyTokensDefault;
    const over = used >= limit * GATEWAY.hardCapMultiplier ? 'gateway.quota_exceeded' : (await this.spendPaused()) ? 'gateway.spend_paused' : null;
    if (over) {
      if (bundle!.def.riskClass !== 'safety') fail(over);
      const cap = await this.limits.limiter.hit(`cap:${await this.limits.idSalt('gw-limit').hash(who.acc)}`, GATEWAY.safetyAfterCapPerMinute, 60_000);
      if (!cap.ok) fail(over);
    }
    await this.consume(rt.sh, rt.k, 'l1', 1);
    const started = this.now();
    const bound = rt.k === 'chat' ? chatBound(origin, GATEWAY.chatDecideMs) : undefined;
    const spent: { usage: ProviderUsage | null } = { usage: null };
    let res;
    try {
      res = await this.withRetry(() =>
        this.d.provider.decide({
          ...(bound ? { signal: bound.signal } : {}),
          model: this.d.models.decide,
          prefix: bundle!.prefixText,
          input: b.input,
          questions: bundle!.def.questions,
          cacheKey: this.cacheKey(who.acc, 'b', bundle!.wireId),
          safetyId: this.safetyId(who.acc),
        }),
        GATEWAY.providerRetries,
        bound,
        spent,
      );
    } catch (e) {
      await this.meter(who, bundle!.wireId, spent.usage, failOutcome(bound), this.now() - started, 'decide', rt.k);
      throw e;
    }
    const refused = Array.isArray(res.answers) && res.answers.some((a) => (a as { type?: string })?.type === 'refusal');
    if (refused) await this.abuseHit(who.dev);
    await this.meter(who, bundle!.wireId, res.usage, refused ? 'refusal' : 'ok', this.now() - started, 'decide', rt.k);
    await this.modelSeen(res.model);
    if (rt.k === 'chat' && b.bundleId === ROUTE_BUNDLE) {
      const act = routeAct(res.answers);
      if (act && WORK_ACTS.has(act)) await this.d.db.run('UPDATE run_scopes SET work_until = $2 WHERE scope_hash = $1', [rt.sh, this.now() + WORK_PASS_MS]);
    }
    return {
      model: res.model,
      answers: res.answers,
      usage: { input_tokens: res.usage.inputTokens, output_tokens: res.usage.outputTokens },
      questionsDigest: sha256hex(canonicalJson(bundle!.def.questions)),
    };
  }

  async respond(
    who: Who,
    body: unknown,
    origin?: CallOrigin,
  ): Promise<{ model: string; status: string; output: Array<{ item: unknown; tag: string }>; usage: { input_tokens: number; output_tokens: number }; toolsetDigest: string }> {
    if (!this.v.respond(body)) fail('gateway.param_rejected');
    await this.abuseBlocked(who.dev);
    const b = body as {
      toolset: string;
      toolsetDigest?: string;
      messages: Array<{ role: 'user'; content: Array<{ type: 'input_text'; text: string } | { type: 'input_image'; image_url: string }> }>;
      replay?: Array<{ item: Record<string, unknown>; tag: string } | { type: 'function_call_output'; call_id: string; output: string }>;
      runToken: string;
    };
    if (hasImage(b.replay)) fail('gateway.param_rejected');
    if (!toolsetAllowed(who.role ?? 'desktop', b.toolset)) fail('account.scope_denied');
    const t = this.toolsets.get(b.toolset);
    if (!t) fail('gateway.param_rejected');
    const digest = b.toolsetDigest ?? this.withoutDigest.get(t!.id)!;
    const v = this.versions.get(digest);
    if (v?.id !== t!.id) fail('gateway.digest_mismatch');
    const shots = b.messages.flatMap((m) => m.content.filter((c) => c.type === 'input_image'));
    if (shots.length && (t!.id !== COMPUTER_USE.id || shots.length > 1 || shots.some((c) => c.type !== 'input_image' || c.image_url.length > MASKED_SHOT_MAX_BYTES))) fail('gateway.param_rejected');
    const decision = t!.id === DECISION_PICK.id ? (b.messages.length === 1 && b.messages[0]!.content.length === 1 && b.messages[0]!.content[0]!.type === 'input_text' && !b.replay?.length ? decisionInput(b.messages[0]!.content[0]!.text) : null) : undefined;
    if (decision === null) fail('gateway.param_rejected');
    const rt = this.verifyRunToken(b.runToken, who);
    if ((who.role === 'mobile' || CHAT_SCOPE_TOOLSETS.has(t!.id)) && rt.k !== 'chat') fail('gateway.run_token_invalid');
    const replay = b.replay ?? [];
    const callIds = new Set<string>();
    for (const r of replay) {
      if ('item' in r) {
        if (!safeEqual(r.tag, this.tag(who, b.runToken, r.item))) fail('gateway.param_rejected');
        if (r.item.type === 'function_call' && typeof r.item.call_id === 'string') callIds.add(r.item.call_id);
      } else if (!callIds.has(r.call_id)) {
        fail('gateway.param_rejected');
      }
    }
    if (replayRounds(replay, (r) => ('item' in r ? (r.item.type === 'reasoning' ? 'reasoning' : 'call') : 'output')) >= t!.maxTurns) fail('gateway.run_budget_exceeded');
    const texts = [...b.messages.flatMap((m) => m.content.flatMap((c) => (c.type === 'input_text' ? [c.text] : []))), ...replay.flatMap((r) => ('output' in r ? [r.output] : []))];
    if (texts.some((x) => piiTripwire(x))) {
      this.event('pii_tripwire');
      await this.abuseHit(who.dev);
      fail('gateway.pii_tripwire');
    }
    if ((await this.tokensThisMonth(who.acc)) >= (this.d.monthlyTokens ?? GATEWAY.monthlyTokensDefault)) fail('gateway.quota_exceeded');
    if (await this.spendPaused()) fail('gateway.spend_paused');
    const agent = (AGENT_TOOLSETS as readonly string[]).includes(t!.id);
    if (rt.k === 'chat') await this.weeklyCheck(who, WORK_TOOLSETS.has(t!.id) ? () => this.workPass(rt.sh) : undefined);
    await this.consume(rt.sh, rt.k, agent ? 'agent' : replay.length ? 'l2_turn' : 'l2_new', t!.maxTurns);
    const input: unknown[] = [...b.messages, ...replay.map((r) => ('item' in r ? r.item : { type: 'function_call_output', call_id: r.call_id, output: r.output }))];
    const started = this.now();
    const bound = CHAT_SCOPE_TOOLSETS.has(t!.id) ? chatBound(origin, t!.id === CHAT_REPLY.id ? GATEWAY.chatReplyMs : GATEWAY.chatRespondMs) : undefined;
    const model = decision ? (this.d.models.decision ?? DEFAULT_DECISION_MODEL) : t!.id === COMPUTER_USE.id ? (this.d.models.vision ?? this.d.models.agent ?? DEFAULT_AGENT_MODEL) : agent ? (this.d.models.agent ?? DEFAULT_AGENT_MODEL) : this.d.models.respond;
    const fallback = t!.id === BROWSER_AGENT.id && this.d.models.agentFallback !== model ? this.d.models.agentFallback : undefined;
    const call = (model: string, timeoutMs: number | undefined, spent: { usage: ProviderUsage | null }) =>
      this.withRetry(
        () =>
          this.d.provider.respond({
            ...(bound ? { signal: bound.signal, silentMs: GATEWAY.chatSilentMs } : {}),
            ...(timeoutMs ? { timeoutMs } : {}),
            model,
            ...(decision ? { decision } : {}),
            prefix: v!.prefix,
            effort: v!.effort,
            maxOutputTokens: v!.maxOutputTokens,
            tools: v!.tools,
            output: v!.output,
            input,
            cacheKey: this.cacheKey(who.acc, 't', t!.id),
            safetyId: this.safetyId(who.acc),
            ...(agent && t!.id !== COMPUTER_USE.id ? { unpinned: true as const } : {}),
          }),
        agent ? 0 : GATEWAY.providerRetries,
        bound,
        spent,
      );
    const timeoutMs = decision ? 15_000 : agent ? GATEWAY.agentUpstreamTimeoutMs - (fallback ? GATEWAY.agentFallbackReserveMs : 0) : undefined;
    const spent: { usage: ProviderUsage | null } = { usage: null };
    const stepStart = performance.now();
    let res: Awaited<ReturnType<typeof call>> | null = null;
    try {
      res = await call(model, timeoutMs, spent);
    } catch (e) {
      if (!fallback) {
        await this.meter(who, t!.id, spent.usage, failOutcome(bound), this.now() - started, 'respond', rt.k);
        throw e;
      }
    }
    if (fallback && (!res || (!isRefusal(res.output) && !this.outputValid(digest, v!, res)))) {
      await this.meter(who, t!.id, res?.usage ?? spent.usage, 'fallback', this.now() - started, 'respond', rt.k);
      this.event('upstream_agent_fallback');
      if (await this.spendPaused()) fail('gateway.spend_paused');
      const again = this.now();
      const left = Math.floor(GATEWAY.agentUpstreamTimeoutMs - (performance.now() - stepStart));
      const fbSpent: { usage: ProviderUsage | null } = { usage: null };
      try {
        res = await call(fallback, Math.max(1, left), fbSpent);
      } catch (e) {
        await this.meter(who, t!.id, fbSpent.usage, failOutcome(bound), this.now() - again, 'respond', rt.k);
        throw e;
      }
    }
    const done = res!;
    const refused = isRefusal(done.output);
    if (refused) await this.abuseHit(who.dev);
    await this.meter(who, t!.id, done.usage, refused ? 'refusal' : done.status === 'completed' ? 'ok' : 'incomplete', this.now() - started, 'respond', rt.k);
    if (decision) await this.modelSeen(done.model);
    return {
      model: done.model,
      status: done.status,
      output: done.output.map((item) => ({ item, tag: this.tag(who, b.runToken, item) })),
      usage: { input_tokens: done.usage.inputTokens, output_tokens: done.usage.outputTokens },
      toolsetDigest: digest,
    };
  }

  async bizStatus(bNos: string[]): Promise<{ data: BizStatus[] }> {
    if (bNos.length < 1 || bNos.length > GATEWAY.bizPerRequest || !bNos.every((b) => /^[0-9]{10}$/.test(b))) fail('gateway.param_rejected');
    try {
      return { data: await this.d.nts.status(bNos) };
    } catch (e) {
      if (e instanceof NtsUnavailable) fail('gateway.upstream_error');
      throw e;
    }
  }

  async saveCrash(r: CrashReport): Promise<void> {
    await this.d.db.run('INSERT INTO crash_reports (id, at, platform, build, app, os, kind, name, message, frames, code, install) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)', [
      randomToken(16),
      this.now(),
      r.platform,
      r.build,
      r.app,
      r.os,
      r.kind,
      r.name,
      r.message,
      r.frames.join('\n'),
      r.code,
      r.install,
    ]);
    this.event('gateway.crash_report');
  }

  async sweep(): Promise<void> {
    const now = this.now();
    await this.d.db.run('DELETE FROM crash_reports WHERE at <= $1', [now - GATEWAY.crashRetentionDays * 24 * 3600_000]);
    await this.d.db.run('DELETE FROM call_records WHERE at <= $1', [now - GATEWAY.callRecordRetentionDays * 24 * 3600_000]);
    await this.d.db.run('DELETE FROM run_scopes WHERE expires_at <= $1', [now]);
    await this.d.db.run('DELETE FROM usage_weekly WHERE week < $1', [limitWeek(now).week]);
    await this.d.db.run('DELETE FROM spend_daily WHERE day < $1', [kstDay(now - GATEWAY.callRecordRetentionDays * 24 * 3600_000)]);
    await this.limits.limiter.sweep();
  }
}
