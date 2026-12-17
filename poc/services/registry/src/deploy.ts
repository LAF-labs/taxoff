import type http from 'node:http';
import { Logger, openFromEnv, openSqlite, requestListener, restorePath, safeEqual, serviceEnv } from '@sax/svc-shared';
import { TransparencyLog, logSigningKey } from './log.ts';
import { epochRouters, parseTrustRoots } from './main.ts';
import { resignAll, type ResignReport } from './resign.ts';
import { DirStore, MemoryStore, type Store } from './store.ts';
import { s3StoreFromEnv } from './store-s3.ts';

type Listener = (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>;

function need(name: string): never {
  throw new Error(`config_${name}`);
}

/** env(REGISTRY__ 접두를 뗀 값)로 조립. 실패는 config_<이름> */
export async function buildRegistryDeploy(env: NodeJS.ProcessEnv, deps: { store?: Store; now?: () => number; logger?: Logger } = {}) {
  const now = deps.now ?? Date.now;
  const trusts = parseTrustRoots(env.TRUST_ROOT_JSON);
  const signer = logSigningKey(env.REGISTRY_LOG_SIGNING_KEY, trusts[trusts.length - 1]!);
  const adminToken = env.REGISTRY_ADMIN_TOKEN && env.REGISTRY_ADMIN_TOKEN.length >= 32 ? env.REGISTRY_ADMIN_TOKEN : need('REGISTRY_ADMIN_TOKEN');
  const store = deps.store ?? s3StoreFromEnv(env) ?? (env.REGISTRY_DIR ? new DirStore(env.REGISTRY_DIR) : env.REGISTRY_STORE === 'memory' ? new MemoryStore() : need('S3_ENDPOINT'));
  const memoryDb = !env.DATABASE_URL && !env.SAX_SQLITE_FILE && env.REGISTRY_STORE === 'memory';
  const db = env.DATABASE_URL || env.SAX_SQLITE_FILE ? openFromEnv(env) : memoryDb ? openSqlite() : need('DATABASE_URL');
  const log = await TransparencyLog.open({ db, signer, now, migrate: memoryDb });
  const logger = deps.logger ?? new Logger('registry');
  const { newest: trust, epochs, router } = epochRouters(trusts, env.REGISTRY_LOG_SIGNING_KEY, { store, adminToken, now, onEvent: (e) => logger.event(e), log });
  const listener = requestListener(router, { logger, trustProxy: env.TRUST_PROXY === '1' });
  /** 가장 새 세대의 보고. 함께 내보내는 옛 세대(도장 키가 같은 세대만)는 older에 붙는다. */
  const resign = async (): Promise<ResignReport & { older?: ResignReport[] }> => {
    const older: ResignReport[] = [];
    for (const e of epochs) if (e.trust !== trust && e.stamper) older.push(await resignAll({ store, trust: e.trust, log, signer: e.stamper, now, onEvent: (x) => logger.event(x) }));
    const r = await resignAll({ store, trust, log, signer, now, onEvent: (e) => logger.event(e) });
    return older.length ? { ...r, older } : r;
  };
  return { trust, store, db, log, logger, router, listener, resign, close: () => db.close() };
}

type Built = Awaited<ReturnType<typeof buildRegistryDeploy>>;

const reply = (res: http.ServerResponse, status: number, body: unknown) => {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': String(Buffer.byteLength(payload)), 'cache-control': 'no-store' });
  res.end(payload);
};

/** 이 함수가 받는 경로: 투명성 로그 GET과 게시 PUT. 공개 정적 파일은 버킷 재작성으로 간다 */
export function registryFunctionPath(method: string, pathname: string): boolean {
  if (method === 'GET') return pathname.startsWith('/registry/log/') || pathname === '/download/mac' || pathname === '/download/windows';
  if (method === 'PUT') return pathname.startsWith('/admin/v1/');
  return false;
}

const startError = (e: unknown) => {
  const m = (e as Error)?.message ?? '';
  return /^config_[A-Z0-9_]+$/.test(m) ? m : 'error';
};

function lazy(env: NodeJS.ProcessEnv, logger: Logger, deps: Parameters<typeof buildRegistryDeploy>[1]) {
  let built: Promise<Built> | null = null;
  return async (): Promise<Built | null> => {
    if (!env.TRUST_ROOT_JSON) return null;
    built ??= buildRegistryDeploy(env, { logger, ...deps });
    try {
      return await built;
    } catch (e) {
      built = null;
      logger.event(`registry.start_failed.${startError(e)}`);
      return null;
    }
  };
}

/** 레지스트리 함수(`api/registry.js`). env는 공통 + `REGISTRY__` 접두 */
export function registryFunction(rawEnv: NodeJS.ProcessEnv = process.env, deps: Parameters<typeof buildRegistryDeploy>[1] = {}): Listener {
  const env = serviceEnv('REGISTRY', rawEnv);
  const logger = deps.logger ?? new Logger('registry');
  const get = lazy(env, logger, deps);
  return async (req, res) => {
    const restored = restorePath(req.url);
    if (!restored) return reply(res, 404, { error: 'request.not_found' });
    const u = new URL(restored, 'http://fn.invalid');
    if (!registryFunctionPath(req.method ?? 'GET', u.pathname)) return reply(res, 404, { error: 'request.not_found' });
    const b = await get();
    if (!b) return reply(res, 503, { error: 'registry.unavailable' });
    req.url = u.pathname + u.search;
    await b.listener(req, res);
  };
}

/** 재서명 함수(`api/registry-cron.js`): 플랫폼 cron이 `GET` + `Authorization: Bearer <CRON_SECRET>`(32자 이상)으로 부른다 */
export function registryCronFunction(rawEnv: NodeJS.ProcessEnv = process.env, deps: Parameters<typeof buildRegistryDeploy>[1] = {}): Listener {
  const env = serviceEnv('REGISTRY', rawEnv);
  const logger = deps.logger ?? new Logger('registry');
  const get = lazy(env, logger, deps);
  return async (req, res) => {
    const auth = String(req.headers.authorization ?? '');
    const secret = env.CRON_SECRET;
    if (req.method !== 'GET' || !secret || secret.length < 32 || !safeEqual(auth, `Bearer ${secret}`)) return reply(res, 401, { error: 'account.unauthorized' });
    const b = await get();
    if (!b) return reply(res, 503, { error: 'registry.unavailable' });
    const report = await b.resign();
    const bad = (r: ResignReport) => [r.revoked_keys, r.status, r.policy, ...Object.values(r.index), ...Object.values(r.release)].some((x) => x.startsWith('rejected:')) || r.status === 'missing' || r.policy === 'missing' || r.restored.length > 0;
    const failed = [report, ...(report.older ?? [])].some(bad);
    return reply(res, failed ? 500 : 200, { ok: !failed, ...report });
  };
}
