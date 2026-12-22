import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { buildGateway, gatewayRouter, ProviderError, providerFromEnv, type ModelProvider } from '../services/gateway/src/index.ts';
import { fail, fromB64, fromB64u, listen, requestListener, TokenVerifier, type DeviceClaims, type DeviceRecord, type ErrorCode } from '../services/shared/src/index.ts';
import { GATEWAY_ORIGIN, GATEWAY_PATHS } from '../packages/net/src/gateway.ts';

const LIKE_PRODUCTION = {
  GW_PROVIDER: 'openrouter',
  OPENROUTER_ZDR: 'true',
  OPENROUTER_DATA_COLLECTION: 'deny',
  OPENROUTER_PROVIDERS: 'makora/fp8,cohere/fp8,crusoe/fp8',
  MODEL_DECIDE: '~typesafe/jev-latest',
  MODEL_RESPOND: 'deepseek/deepseek-v4.1-flash-1214',
  MODEL_AGENT: 'typesafe/jev-router',
};
const BODY_MAX = 64 * 1024;

const hex = (bytes = 32) => randomBytes(bytes).toString('hex');

class LoopbackTokens extends TokenVerifier {
  readonly devices = new Map<string, DeviceRecord>();

  override verify(token: string, now: number, code: ErrorCode): DeviceClaims {
    const claims = JSON.parse(fromB64u(token.split('.')[1]!).toString('utf8')) as DeviceClaims;
    if (claims.typ !== 'device' || !(claims.exp > now) || !Array.isArray(claims.scp) || !fromB64(claims.cnf, 32)) fail(code);
    this.devices.set(claims.dev, { accountId: claims.acc, deviceId: claims.dev, role: claims.role, state: 'active' });
    return claims;
  }
}

function keepMemory(model: ModelProvider): ModelProvider {
  return {
    name: model.name,
    decide: (s) => model.decide(s),
    respond: async (s) => {
      const r = await model.respond(s);
      if (!r.output.some((x) => x.type === 'function_call' && x.name === 'memory_forget')) return r;
      console.error('대화가 기억을 지우려 해서 막았다(memory_forget)');
      throw new ProviderError('fatal', r.usage);
    },
  };
}

async function toProduction(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req as AsyncIterable<Buffer>) {
    if ((size += c.length) > BODY_MAX) return void res.writeHead(413).end();
    chunks.push(c);
  }
  const { authorization = '', dpop = '' } = req.headers as Record<string, string | undefined>;
  const r = await fetch(GATEWAY_ORIGIN + GATEWAY_PATHS.bizStatus, { method: 'POST', headers: { 'content-type': 'application/json', authorization, dpop }, body: Buffer.concat(chunks), redirect: 'error' });
  res.writeHead(r.status, { 'content-type': 'application/json' }).end(Buffer.from(await r.arrayBuffer()));
}

export async function startQaGateway(o: { apiKey: string; provider?: ModelProvider }): Promise<{ url: string; close(): Promise<void> }> {
  const tokens = new LoopbackTokens({});
  const directory = { get: async (id: string) => tokens.devices.get(id) ?? null };
  const env = {
    ...LIKE_PRODUCTION,
    OPENROUTER_API_KEY: o.apiKey,
    SAX_SQLITE_FILE: ':memory:',
    NTS_PROVIDER: 'mock',
    GATEWAY_PUBLIC_ORIGIN: GATEWAY_ORIGIN,
    TOKEN_PUBLIC_KEYS: `unused:${randomBytes(32).toString('base64')}`,
    RUN_TOKEN_SEED: hex(),
    LIMIT_ID_KEY: hex(),
    CACHE_KEY_SECRET: hex(),
    SAFETY_ID_KEY: hex(),
    REPLAY_TAG_KEY: hex(),
    RUN_SCOPE_KEY: hex(),
  };
  const { db, svc, logger } = await buildGateway(env, { directory, provider: keepMemory(o.provider ?? providerFromEnv(env)) });
  const serve = requestListener(gatewayRouter({ svc, verifier: tokens, directory, publicOrigin: GATEWAY_ORIGIN }), { logger });
  const door = `/${hex(16)}`;
  const server = http.createServer((req, res) => {
    if (!req.url?.startsWith(`${door}/v1/`)) return void res.writeHead(404).end();
    req.url = req.url.slice(door.length);
    if (req.url !== GATEWAY_PATHS.bizStatus) return void serve(req, res);
    toProduction(req, res).catch(() => void (res.headersSent ? res.destroy() : res.writeHead(502, { 'content-type': 'application/json' }).end('{"error":"gateway.upstream_error"}')));
  });
  const url = (await listen(server)) + door;
  return { url, close: async () => (server.close(), await db.close()) };
}
