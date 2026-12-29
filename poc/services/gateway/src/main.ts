import { fileURLToPath } from 'node:url';
import { BundleCatalog } from '@sax/model';
import { HttpDeviceDirectory, Logger, TokenVerifier, createServer, ed25519Private, fromB64, key32, listen, migrate, openFromEnv, LIMITS_MIGRATIONS_DIR, sqlLimits, type DeviceDirectory } from '@sax/svc-shared';
import { gatewayRouter } from './app.ts';
import { GATEWAY, LIMIT_PRICES, WEEKLY, type Prices } from './constants.ts';
import { MockNtsSource, OdcloudNtsSource, type BizStatusSource } from './nts.ts';
import { AnthropicProvider, GenerationSplitProvider, MockProvider, OpenAICompatProvider, OpenRouterProvider, SplitProvider, UpstageSystemOneStub, parseAgentPrivacy, parseOpenRouterRouting, type ModelProvider } from './providers.ts';
import { DEFAULT_AGENT_FALLBACK_MODEL, GatewayService } from './service.ts';
import { weeklyBudgetMicroUsd, type SpendCap } from './usage.ts';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));

function fail(name: string): never {
  throw new Error(`config_${name}`);
}

/** 진위확인 원천. 서비스 키는 서버 환경 변수 NTS_BIZ_API_KEY로만 읽는다(저장소·로그·메시지 금지). */
export function ntsFromEnv(env: NodeJS.ProcessEnv): BizStatusSource {
  if (env.NTS_PROVIDER === 'mock') return new MockNtsSource();
  if (env.NTS_PROVIDER !== 'odcloud') return fail('NTS_PROVIDER');
  const base = env.NTS_BIZ_API_BASE ?? 'https://api.odcloud.kr/api';
  if (!/^https:\/\/[^/?#]+(\/[^?#]*)?$/.test(base)) fail('NTS_BIZ_API_BASE');
  return new OdcloudNtsSource({ serviceKey: env.NTS_BIZ_API_KEY || fail('NTS_BIZ_API_KEY'), baseUrl: `${base.replace(/\/$/, '')}/nts-businessman/v1` });
}

/** 양의 정수만(NaN·0·음수·소수면 기동 거부). 잘못된 한도가 조용히 한도 없음이 되지 않게 */
export function positiveInt(v: string, name: string): number {
  if (!/^[1-9][0-9]{0,14}$/.test(v)) fail(name);
  return Number(v);
}

const weeklyFromEnv = (env: NodeJS.ProcessEnv) => ({
  krw: env.GW_WEEKLY_KRW === undefined ? WEEKLY.krw : positiveInt(env.GW_WEEKLY_KRW, 'GW_WEEKLY_KRW'),
  krwPerUsd: env.GW_KRW_PER_USD === undefined ? WEEKLY.krwPerUsd : positiveInt(env.GW_KRW_PER_USD, 'GW_KRW_PER_USD'),
});

/** 하루 전체 상한의 재료. 게이트웨이와 백오피스가 같은 상한을 쓴다 */
export const spendCapFromEnv = (env: NodeJS.ProcessEnv): SpendCap => ({
  floorMicroUsd: env.GW_DAILY_SPEND_USD === undefined ? GATEWAY.dailySpendMicroUsd : positiveInt(env.GW_DAILY_SPEND_USD, 'GW_DAILY_SPEND_USD') * 1_000_000,
  weeklyMicroUsd: weeklyBudgetMicroUsd(weeklyFromEnv(env)),
});

/** TOKEN_PUBLIC_KEYS = "kid:base64(32B),kid2:…" (계정 서비스 토큰 키, 회전 중 둘 이상) */
export function parseTokenKeys(v: string | undefined): Record<string, Buffer> {
  const out: Record<string, Buffer> = {};
  for (const part of (v ?? '').split(',').filter(Boolean)) {
    const [kid, b64] = part.split(':');
    const raw = fromB64(b64, 32);
    if (!kid || !raw) fail('TOKEN_PUBLIC_KEYS');
    out[kid] = raw;
  }
  if (!Object.keys(out).length) fail('TOKEN_PUBLIC_KEYS');
  return out;
}

function openRouterFromEnv(env: NodeJS.ProcessEnv, onEvent?: (e: string) => void): OpenRouterProvider {
  const routing = parseOpenRouterRouting(env);
  if (!routing) fail('OPENROUTER_ROUTING');
  const agentPrivacy = parseAgentPrivacy(env.OPENROUTER_AGENT_PRIVACY) ?? fail('OPENROUTER_AGENT_PRIVACY');
  return new OpenRouterProvider({ apiKey: env.OPENROUTER_API_KEY ?? fail('OPENROUTER_API_KEY'), routing, onEvent, agentPrivacy });
}

/** Anthropic 쪽 기본 모델(GW_RESPOND_PROVIDER=anthropic일 때만 쓴다). 바꾸려면 ANTHROPIC_MODEL_RESPOND·ANTHROPIC_MODEL_AGENT */
export const ANTHROPIC_DEFAULT_MODEL = 'claude-haiku-5-5';

/**
 * 생성 호출 공급사(GW_RESPOND_PROVIDER). 없거나 `base`면 GW_PROVIDER가 다 한다(지금까지와 같다).
 * `anthropic`이면 대화·에이전트·화면 보기 같은 생성만 Anthropic으로, 판정(jev)과 결정 모델 고르기는 GW_PROVIDER에 둔다.
 */
export function respondProviderKind(env: NodeJS.ProcessEnv): 'base' | 'anthropic' {
  const v = env.GW_RESPOND_PROVIDER;
  return v === undefined || v === '' || v === 'base' ? 'base' : v === 'anthropic' ? 'anthropic' : fail('GW_RESPOND_PROVIDER');
}

export function providerFromEnv(env: NodeJS.ProcessEnv, onEvent?: (e: string) => void): ModelProvider {
  const base = baseProviderFromEnv(env, onEvent);
  if (respondProviderKind(env) === 'base') return base;
  return new GenerationSplitProvider(base, new AnthropicProvider({ apiKey: env.ANTHROPIC_API_KEY || fail('ANTHROPIC_API_KEY'), ...(env.ANTHROPIC_BASE_URL ? { baseUrl: env.ANTHROPIC_BASE_URL } : {}), onEvent }));
}

/** 생성 모델 이름. anthropic이면 Anthropic 모델로 바꾼다(판정·결정 모델은 그대로) */
export function generationModels(env: NodeJS.ProcessEnv): { respond: string; agent?: string; agentFallback?: string; vision?: string } {
  if (respondProviderKind(env) === 'anthropic') {
    const respond = env.ANTHROPIC_MODEL_RESPOND || ANTHROPIC_DEFAULT_MODEL;
    const agent = env.ANTHROPIC_MODEL_AGENT || respond;
    if (![respond, agent].every((m) => /^claude-[a-z0-9.-]{1,60}$/.test(m))) fail('ANTHROPIC_MODEL');
    return { respond, agent, vision: agent };
  }
  return { respond: env.MODEL_RESPOND ?? fail('MODEL_RESPOND'), ...(env.MODEL_AGENT ? { agent: env.MODEL_AGENT } : {}), agentFallback: DEFAULT_AGENT_FALLBACK_MODEL, ...(env.MODEL_VISION ? { vision: env.MODEL_VISION } : {}) };
}

function baseProviderFromEnv(env: NodeJS.ProcessEnv, onEvent?: (e: string) => void): ModelProvider {
  switch (env.GW_PROVIDER) {
    case 'openrouter':
      return openRouterFromEnv(env, onEvent);
    case 'openai+openrouter': {
      const openai = new OpenAICompatProvider({ baseUrl: env.OPENAI_BASE_URL ?? 'https://api.openai.com', apiKey: env.OPENAI_API_KEY ?? fail('OPENAI_API_KEY') });
      return new SplitProvider(openai, openRouterFromEnv(env, onEvent));
    }
    case 'openai-compat':
      return new OpenAICompatProvider({ baseUrl: env.PROVIDER_BASE_URL ?? fail('PROVIDER_BASE_URL'), apiKey: env.PROVIDER_API_KEY ?? fail('PROVIDER_API_KEY') });
    case 'upstage-systemone':
      return new UpstageSystemOneStub();
    case 'mock':
      return new MockProvider();
    default:
      return fail('GW_PROVIDER');
  }
}

export interface GatewayBuildDeps {
  provider?: ModelProvider;
  nts?: BizStatusSource;
  directory?: DeviceDirectory;
}

/** 조립(라우터·서비스·정리). 상시 서버와 함수 진입점(`@sax/svc-cloud`)이 같은 것을 쓴다. 함수는 DDL을 하지 않는다(migrate: false). */
export async function buildGateway(env: NodeJS.ProcessEnv = process.env, deps: GatewayBuildDeps = {}, o: { migrate: boolean } = { migrate: true }) {
  if (env.GW_ALLOW_IMAGES && env.GW_ALLOW_IMAGES !== 'false') fail('GW_ALLOW_IMAGES');
  const db = openFromEnv(env);
  if (o.migrate) {
    await migrate(db, 'gateway', MIGRATIONS_DIR);
    await migrate(db, 'limits', LIMITS_MIGRATIONS_DIR);
  }
  const remote = () => ({ base: env.ACCOUNT_INTERNAL_URL ?? fail('ACCOUNT_INTERNAL_URL'), key: key32(env.INTERNAL_CALL_KEY, 'INTERNAL_CALL_KEY') });
  const nts = deps.nts ?? ntsFromEnv(env);
  const logger = new Logger('gateway');
  const svc = new GatewayService({
    db,
    onEvent: (e) => logger.event(e),
    provider: deps.provider ?? providerFromEnv(env, (e) => logger.event(e)),
    catalog: BundleCatalog.load(),
    runKey: ed25519Private(key32(env.RUN_TOKEN_SEED, 'RUN_TOKEN_SEED')),
    cacheSecret: key32(env.CACHE_KEY_SECRET, 'CACHE_KEY_SECRET'),
    sidKey: key32(env.SAFETY_ID_KEY, 'SAFETY_ID_KEY'),
    tagKey: key32(env.REPLAY_TAG_KEY, 'REPLAY_TAG_KEY'),
    scopeKey: key32(env.RUN_SCOPE_KEY, 'RUN_SCOPE_KEY'),
    models: { decide: env.MODEL_DECIDE ?? fail('MODEL_DECIDE'), ...generationModels(env), ...(env.MODEL_DECISION ? { decision: env.MODEL_DECISION } : {}) },
    monthlyTokens: env.GW_MONTHLY_TOKENS === undefined ? undefined : positiveInt(env.GW_MONTHLY_TOKENS, 'GW_MONTHLY_TOKENS'),
    dailySpendMicroUsd: spendCapFromEnv(env).floorMicroUsd,
    weekly: weeklyFromEnv(env),
    limitPrices: env.GW_LIMIT_PRICES_JSON ? { ...LIMIT_PRICES, ...(JSON.parse(env.GW_LIMIT_PRICES_JSON) as Partial<Prices>) } : LIMIT_PRICES,
    nts,
    limits: sqlLimits(db, Date.now, key32(env.LIMIT_ID_KEY, 'LIMIT_ID_KEY')),
  });
  const directory = deps.directory ?? new HttpDeviceDirectory(remote());
  const router = gatewayRouter({ svc, verifier: new TokenVerifier(parseTokenKeys(env.TOKEN_PUBLIC_KEYS)), directory, publicOrigin: env.GATEWAY_PUBLIC_ORIGIN ?? fail('GATEWAY_PUBLIC_ORIGIN') });
  return { db, svc, router, logger, sweep: () => svc.sweep() };
}

export async function startGateway(env: NodeJS.ProcessEnv = process.env, deps: GatewayBuildDeps = {}) {
  const { db, svc, router, logger } = await buildGateway(env, deps, { migrate: env.MIGRATE_ON_START !== '0' });
  const server = createServer(router, { logger, trustProxy: env.TRUST_PROXY === '1' });
  const url = await listen(server, Number(env.PORT ?? 8081), env.HOST ?? '0.0.0.0');
  const timer = setInterval(() => void svc.sweep().catch(() => undefined), 60_000);
  timer.unref();
  return { svc, server, url, close: async () => (clearInterval(timer), server.close(), await db.close()) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  startGateway().catch((e: Error) => {
    process.stderr.write(`gateway start failed: ${e.message}\n`);
    process.exit(1);
  });
}
