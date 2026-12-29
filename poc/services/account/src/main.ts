import { fileURLToPath } from 'node:url';
import { InternalAuth, InternalClient, Logger, SqlNonceStore, TokenIssuer, TokenVerifier, createServer, ed25519Private, ed25519RawPublic, key32, listen, migrate, openFromEnv, LIMITS_MIGRATIONS_DIR, sqlLimits } from '@sax/svc-shared';
import { MockMailSender, MockPaymentGateway, type DeviceStopHook, type MailSender, type PairingRooms, type PaymentGateway } from './adapters.ts';
import { SesMailSender } from './mail-ses.ts';
import { MockPassProvider, type PassProvider } from './pass.ts';
import { SmsPassProvider } from './pass-sms.ts';
import { SolapiSms } from './sms-solapi.ts';
import { BILLING, MS, SMS } from './constants.ts';
import { TossPaymentGateway } from './pg-toss.ts';
import { accountRouter } from './app.ts';
import { MemberInfo } from './member-info.ts';
import { AccountService, signupsSince, type UsedDays } from './service.ts';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));

/** 내부 HTTP 정지 알림(룸 호스트 등 다른 호스트의 /internal/v1/devices/:id/stopped, 서명 호출). 같은 배포 안의 서비스는 함수로 부른다(cloud 진입점). */
export function httpStopHook(base: string, key: Buffer, fetchFn: typeof fetch = fetch): DeviceStopHook {
  const c = new InternalClient({ base, key, fetchFn });
  return {
    async stopped(deviceId) {
      await c.request('POST', `/internal/v1/devices/${encodeURIComponent(deviceId)}/stopped`);
    },
  };
}

/** 룸 호스트 내부 API의 페어링 룸 소비(/internal/v1/rooms/:id/redeem, 서명 호출). 200만 성공, 409는 이미 사용, 그 밖(404·401·장애·시간 초과)은 사용 불가로 본다. */
export function httpPairingRooms(base: string, key: Buffer, fetchFn: typeof fetch = fetch, timeoutMs = 5000): PairingRooms {
  const c = new InternalClient({ base, key, fetchFn, timeoutMs });
  return {
    async redeem(roomId, desktopDeviceId) {
      const res = await c.request('POST', `/internal/v1/rooms/${encodeURIComponent(roomId)}/redeem`, { deviceId: desktopDeviceId }).catch(() => null);
      return res?.status === 200 ? 'ok' : res?.status === 409 ? 'used' : 'unavailable';
    },
  };
}

export interface AccountBuildDeps {
  mail?: MailSender;
  payments?: PaymentGateway;
  pass?: PassProvider;
  stopHooks?: DeviceStopHook[];
  usedDays?: UsedDays;
  logger?: Logger;
}

/** 조립(라우터·서비스·정리). 상시 서버(`startAccount`)와 함수 진입점(`@sax/svc-cloud`)이 같은 것을 쓴다. 함수는 DDL을 하지 않는다(migrate: false, 마이그레이션은 배포 절차). */
export async function buildAccount(env: NodeJS.ProcessEnv = process.env, deps: AccountBuildDeps = {}, o: { migrate: boolean } = { migrate: true }) {
  if (env.PG_PROVIDER !== 'mock' && env.PG_PROVIDER !== 'toss' && !deps.payments) throw new Error('config_provider: PG_PROVIDER는 mock 또는 toss');
  if (env.MAIL_PROVIDER !== 'mock' && env.MAIL_PROVIDER !== 'ses' && !deps.mail) throw new Error('config_provider: MAIL_PROVIDER는 mock 또는 ses');
  const logger = deps.logger ?? new Logger('account');
  const mail = deps.mail ?? (env.MAIL_PROVIDER === 'ses' ? SesMailSender.fromEnv(env, { onEvent: (n) => logger.event(n) }) : new MockMailSender());
  const db = openFromEnv(env);
  if (o.migrate) {
    await migrate(db, 'account', MIGRATIONS_DIR);
    await migrate(db, 'limits', LIMITS_MIGRATIONS_DIR);
  }
  const kid = env.TOKEN_KID ?? 'k1';
  const signKey = ed25519Private(key32(env.TOKEN_SIGNING_SEED, 'TOKEN_SIGNING_SEED'));
  const publicOrigin = env.ACCOUNT_PUBLIC_ORIGIN ?? fail('ACCOUNT_PUBLIC_ORIGIN');
  const internalKey = key32(env.INTERNAL_CALL_KEY, 'INTERNAL_CALL_KEY');
  if (env.INTERNAL_CALL_KEY === env.TOKEN_SIGNING_SEED) fail('INTERNAL_CALL_KEY');
  if (env.PASS_PROVIDER !== undefined && env.PASS_PROVIDER !== 'mock' && env.PASS_PROVIDER !== 'sms') fail('PASS_PROVIDER');
  const reviewLogin = env.REVIEW_LOGIN_SHA256 || undefined;
  if (reviewLogin && (env.PASS_PROVIDER !== 'sms' || !/^[0-9a-f]{64}$/.test(reviewLogin))) fail('REVIEW_LOGIN_SHA256');
  const limits = sqlLimits(db, Date.now, key32(env.LIMIT_ID_KEY, 'LIMIT_ID_KEY'));
  const sms = env.PASS_PROVIDER === 'sms' && !deps.pass ? SolapiSms.fromEnv(env, internalKey, { onEvent: (n) => logger.event(n) }) : undefined;
  let pass: { provider: PassProvider; ciKey: Buffer } | undefined;
  if (deps.pass || env.PASS_PROVIDER) {
    const ciKey = key32(env.PASS_CI_KEY, 'PASS_CI_KEY');
    if ([env.TOKEN_SIGNING_SEED, env.INTERNAL_CALL_KEY, env.LIMIT_ID_KEY, env.BILLING_KEY_SEAL_KEY].includes(env.PASS_CI_KEY)) fail('PASS_CI_KEY');
    const provider = deps.pass ?? (sms ? new SmsPassProvider({ sms, limiter: limits.limiter, ciKey, signupsToday: () => signupsSince(db, Date.now() - MS.D), ...(reviewLogin ? { reviewLogin } : {}), onEvent: (n) => logger.event(n) }) : new MockPassProvider());
    pass = { provider, ciKey };
    logger.event(`account.pass_mode.${provider.mode}`);
  }
  const payments: PaymentGateway = deps.payments ?? (env.PG_PROVIDER === 'toss' ? TossPaymentGateway.fromEnv(env, publicOrigin, { onEvent: (n) => logger.event(n) }) : new MockPaymentGateway(env.MOCK_PG_SECRET));
  let billingKeySealKey: Buffer | undefined;
  if (payments.billing) {
    billingKeySealKey = key32(env.BILLING_KEY_SEAL_KEY, 'BILLING_KEY_SEAL_KEY');
    const others = [env.TOKEN_SIGNING_SEED, env.INTERNAL_CALL_KEY, env.LIMIT_ID_KEY].filter((v): v is string => !!v);
    if (others.includes(env.BILLING_KEY_SEAL_KEY!)) fail('BILLING_KEY_SEAL_KEY');
    logger.event(`account.pg_mode.${payments.billing.mode}`);
  }
  let member: MemberInfo | undefined;
  if (env.MEMBER_INFO_FROM) {
    const from = Date.parse(`${env.MEMBER_INFO_FROM}T00:00:00+09:00`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(env.MEMBER_INFO_FROM) || Number.isNaN(from)) fail('MEMBER_INFO_FROM');
    if ([env.TOKEN_SIGNING_SEED, env.INTERNAL_CALL_KEY, env.LIMIT_ID_KEY, env.PASS_CI_KEY, env.BILLING_KEY_SEAL_KEY].includes(env.MEMBER_INFO_KEY)) fail('MEMBER_INFO_KEY');
    member = new MemberInfo({ key: key32(env.MEMBER_INFO_KEY, 'MEMBER_INFO_KEY'), from });
  }
  const svc = new AccountService({
    db,
    mail,
    payments,
    billingKeySealKey,
    usedDays: deps.usedDays,
    tokens: new TokenIssuer(kid, signKey),
    publicOrigin,
    billingReturnUrl: env.BILLING_RETURN_URL ?? fail('BILLING_RETURN_URL'),
    stopHooks: [...(deps.stopHooks ?? []), ...(env.STOP_HOOK_URLS ?? '').split(',').filter(Boolean).map((u) => httpStopHook(u, internalKey))],
    pairing: env.RELAY_INTERNAL_URL ? httpPairingRooms(env.RELAY_INTERNAL_URL, internalKey) : undefined,
    pass,
    sms,
    askBeforeFreeEnds: env.FREE_TO_PAID_ASK === '1',
    member,
    onEvent: (n) => logger.event(n),
  });
  const router = accountRouter({ svc, verifier: new TokenVerifier({ [kid]: ed25519RawPublic(signKey) }), publicOrigin, internal: new InternalAuth({ key: internalKey, nonces: new SqlNonceStore(db), now: svc.now }), limits });
  const keepSolapiKey = async () => {
    if (!sms || (await limits.limiter.count('solapi:balance', MS.D)).n) return;
    const won = await sms.balance();
    await limits.limiter.hit('solapi:balance', 1, MS.D);
    logger.event(won < SMS.lowBalanceWon ? 'account.solapi.balance_low' : 'account.solapi.balance_ok');
  };
  const charge = async (startedAt: number): Promise<void> => {
    const until = startedAt + BILLING.chargeRunMs;
    await svc.runCharges(until);
    await svc.noticeFreeEnding();
    await svc.drainNotices(until);
  };
  const sweep = async () => void (await Promise.all([svc.sweep(), limits.limiter.sweep(), keepSolapiKey()]));
  return { db, svc, router, sweep, charge, logger, limits, smsBalance: sms ? () => sms.balance() : null };
}

export async function startAccount(env: NodeJS.ProcessEnv = process.env, deps: AccountBuildDeps = {}) {
  const { db, svc, router, sweep, charge, logger } = await buildAccount(env, deps, { migrate: env.MIGRATE_ON_START !== '0' });
  const server = createServer(router, { logger, trustProxy: env.TRUST_PROXY === '1' });
  const url = await listen(server, Number(env.PORT ?? 8080), env.HOST ?? '0.0.0.0');
  const timers = [sweep, () => charge(Date.now())].map((run) => setInterval(() => void run().catch(() => undefined), 60_000));
  for (const t of timers) t.unref();
  return { svc, server, url, close: async () => (timers.forEach((t) => clearInterval(t)), server.close(), await db.close()) };
}

function fail(name: string): never {
  throw new Error(`config_${name}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  startAccount().catch((e: Error) => {
    process.stderr.write(`account start failed: ${e.message}\n`);
    process.exit(1);
  });
}
