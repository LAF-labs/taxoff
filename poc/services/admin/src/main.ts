import type http from 'node:http';
import { buildAccount, type AccountBuildDeps } from '@sax/svc-account';
import { GATEWAY } from '@sax/svc-gateway';
import { functionEntry, openFromEnv, requestListener, serviceEnv } from '@sax/svc-shared';
import { adminRouter } from './app.ts';
import { AdminAuth, parseInvites } from './auth.ts';
import { AdminService } from './service.ts';

type Listener = (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>;

/** 백오피스 조립(ADR-102). 계정 서비스는 같은 프로세스에서 부르고, 게이트웨이 DB에서는 쓴 돈만 읽는다. */
export async function buildAdmin(env: NodeJS.ProcessEnv = process.env, deps: AccountBuildDeps = {}) {
  const acc = serviceEnv('ACCOUNT', env);
  const gw = serviceEnv('GATEWAY', env);
  const account = await buildAccount(acc, deps, { migrate: false });
  const gateway = openFromEnv(gw);
  const svc = new AdminService({ svc: account.svc, gateway, dailyCapUsd: gw.GW_DAILY_SPEND_USD === undefined ? GATEWAY.dailySpendMicroUsd / 1e6 : Number(gw.GW_DAILY_SPEND_USD) });
  const auth = new AdminAuth({ db: account.db, limits: account.limits, invites: parseInvites(serviceEnv('ADMIN', env).INVITES), now: account.svc.now, log: (q, by, act, target) => svc.log(q, by, act, null, null, target) });
  for (const name of await auth.applyRemovals()) await svc.operatorRemoved(name);
  const router = adminRouter({ svc, auth, publicOrigin: acc.ACCOUNT_PUBLIC_ORIGIN!, smsBalance: account.smsBalance });
  return { account, gateway, svc, auth, router, listener: requestListener(router, { logger: account.logger, trustProxy: acc.TRUST_PROXY === '1' }), close: async () => void (await Promise.all([account.db.close(), gateway.close()])) };
}

/** 백오피스 함수(`api/admin.js`). 공개 함수(`api/sax.js`)와 따로 돈다. */
export function adminFunction(env: NodeJS.ProcessEnv = process.env): Listener {
  return functionEntry({ build: async () => (await buildAdmin(env)).listener });
}
