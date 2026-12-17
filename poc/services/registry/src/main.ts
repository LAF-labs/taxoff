import { fileURLToPath } from 'node:url';
import { Logger, Router, createServer, fromB64, listen, openFromEnv, openSqlite } from '@sax/svc-shared';
import { registryRouter, type RegistryAppOpts } from './app.ts';
import { TransparencyLog, logSigningKey } from './log.ts';
import { DirStore, MemoryStore, type Store } from './store.ts';
import type { Role, TrustRoot } from './verify.ts';

const ROLES: readonly Role[] = ['root', 'package', 'policy', 'timestamp', 'emergency', 'release'];
const NEED: Record<Role, number> = { root: 3, package: 3, policy: 3, timestamp: 1, emergency: 1, release: 1 };

function fail(name: string): never {
  throw new Error(`config_${name}`);
}

/** {"keyEpoch":1,"keys":{"root":{"<keyId>":"<base64 32B>",…},…}}. 역할마다 정해진 개수(루트·패키지·정책 3, 나머지 1), 역할 사이 키 재사용 금지. */
export function parseTrustRoot(v: string | undefined): TrustRoot {
  let t: TrustRoot;
  try {
    t = JSON.parse(v ?? '') as TrustRoot;
  } catch {
    return fail('TRUST_ROOT_JSON');
  }
  if (!Number.isSafeInteger(t?.keyEpoch) || t.keyEpoch < 1 || !t.keys) fail('TRUST_ROOT_JSON');
  const seen = new Set<string>();
  for (const role of ROLES) {
    const ks = t.keys[role] ?? {};
    if (Object.keys(ks).length !== NEED[role]) fail('TRUST_ROOT_JSON');
    for (const [id, pub] of Object.entries(ks)) {
      if (!fromB64(pub, 32) || seen.has(pub) || seen.has(`id:${id}`)) fail('TRUST_ROOT_JSON');
      seen.add(pub);
      seen.add(`id:${id}`);
    }
  }
  return t;
}

/** TRUST_ROOT_JSON: 세대 하나(객체) 또는 나란히 내보낼 세대 여럿(배열, keyEpoch가 서로 다름). keyEpoch 오름차순(ADR-037 결정 6). */
export function parseTrustRoots(v: string | undefined): TrustRoot[] {
  let raw: unknown;
  try {
    raw = JSON.parse(v ?? '');
  } catch {
    return fail('TRUST_ROOT_JSON');
  }
  const list = (Array.isArray(raw) ? raw : [raw]).map((t) => parseTrustRoot(JSON.stringify(t)));
  if (!list.length || new Set(list.map((t) => t.keyEpoch)).size !== list.length) fail('TRUST_ROOT_JSON');
  return list.sort((a, b) => a.keyEpoch - b.keyEpoch);
}

/**
 * 세대마다 레지스트리 라우터를 한 Router에 올린다. 로그 헤드 서명 키는 가장 새 세대의 타임스탬프 키다.
 * 그 키를 핀으로 갖지 않는 옛 세대는 서버 도장·재서명을 받지 않는다(타임스탬프 키를 바꾼 세대 교체).
 */
export function epochRouters(trusts: TrustRoot[], seedHex: string | undefined, base: Omit<RegistryAppOpts, 'trust' | 'stamper' | 'router' | 'shared'>) {
  const newest = trusts[trusts.length - 1]!;
  const signer = logSigningKey(seedHex, newest);
  const stamperOf = (t: TrustRoot) => {
    try {
      return logSigningKey(seedHex, t);
    } catch {
      return undefined;
    }
  };
  const epochs = trusts.map((trust) => ({ trust, stamper: trust === newest ? signer : stamperOf(trust) }));
  const router = new Router();
  for (const e of epochs) registryRouter({ ...base, trust: e.trust, stamper: e.stamper, router, shared: e.trust === newest });
  return { newest, signer, epochs, router };
}

export async function startRegistry(env: NodeJS.ProcessEnv = process.env, deps: { store?: Store } = {}) {
  const store = deps.store ?? (env.REGISTRY_DIR ? new DirStore(env.REGISTRY_DIR) : env.REGISTRY_STORE === 'memory' ? new MemoryStore() : fail('REGISTRY_DIR'));
  const logger = new Logger('registry');
  const trusts = parseTrustRoots(env.TRUST_ROOT_JSON);
  const signer = logSigningKey(env.REGISTRY_LOG_SIGNING_KEY, trusts[trusts.length - 1]!);
  const db = env.DATABASE_URL || env.SAX_SQLITE_FILE ? openFromEnv(env) : env.REGISTRY_STORE === 'memory' ? openSqlite() : fail('DATABASE_URL');
  const log = await TransparencyLog.open({ db, signer, now: Date.now, migrate: env.MIGRATE_ON_START !== '0' });
  const { router } = epochRouters(trusts, env.REGISTRY_LOG_SIGNING_KEY, { store, adminToken: env.REGISTRY_ADMIN_TOKEN ?? fail('REGISTRY_ADMIN_TOKEN'), now: Date.now, onEvent: (e) => logger.event(e), log });
  const server = createServer(router, { logger, trustProxy: env.TRUST_PROXY === '1' });
  const url = await listen(server, Number(env.PORT ?? 8082), env.HOST ?? '0.0.0.0');
  return { server, url, log, close: async () => (server.close(), await db.close()) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  startRegistry().catch((e: Error) => {
    process.stderr.write(`registry start failed: ${e.message}\n`);
    process.exit(1);
  });
}
