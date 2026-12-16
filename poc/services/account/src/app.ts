import {
  DailySalt,
  DeviceAuth,
  Router,
  S,
  fail,
  json,
  memoryLimits,
  randomToken,
  validator,
  ALL_SCOPES,
  type Ctx,
  type Scope,
  type InternalCheck,
  type DeviceDirectory,
  type TokenVerifier,
  type Limits,
} from '@sax/svc-shared';
import { ACCOUNT, DEVICE, FEEDBACK, INVOICE_MAIL, ISSUE_LOCK, MS, PASS } from './constants.ts';
import { pageHeaders } from './pg-toss.ts';
import type { AccountService, AuthMethod, BillingCaller, Session } from './service.ts';

const obj = (properties: Record<string, unknown>, required: string[] = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, required, properties });
const b64u = (min: number, max: number) => ({ type: 'string', pattern: `^[A-Za-z0-9_-]{${min},${max}}$` });

const REMEMBER = { type: 'boolean' } as const;
const REFRESH_TOKEN = { type: 'string', pattern: '^sxa1\\.[A-Za-z0-9_-]{43}$' } as const;

const MAIL_ADDRESS = { type: 'string', maxLength: 254, pattern: '^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\\.[A-Za-z]{2,}$' } as const;
const NAME70 = { type: 'string', minLength: 1, maxLength: 70 } as const;

type InvoiceMailBody = { to: string; supplierEmail?: string; supplierName: string; buyerName: string; approvalNo: string; issueDate: string; total: number; pdf: string };

type FeedbackBody = { appVersion: string; note: string; shot?: string; logs?: string };
const B64 = '^[A-Za-z0-9+/]+={0,2}$';

const V = {
  feedback: validator<FeedbackBody>(
    obj(
      {
        appVersion: { type: 'string', pattern: '^[0-9A-Za-z.() +-]{1,40}$' },
        note: { type: 'string', minLength: 1, maxLength: FEEDBACK.noteMaxChars },
        shot: { type: 'string', minLength: 8, maxLength: Math.ceil(FEEDBACK.shotMaxBytes / 3) * 4, pattern: B64 },
        logs: { type: 'string', minLength: 1, maxLength: FEEDBACK.logsMaxChars },
      },
      ['appVersion', 'note'],
    ),
  ),
  invoiceMail: validator<InvoiceMailBody>(
    obj(
      {
        to: MAIL_ADDRESS,
        supplierEmail: MAIL_ADDRESS,
        supplierName: NAME70,
        buyerName: { type: 'string', maxLength: 70 },
        approvalNo: { type: 'string', pattern: '^[0-9]{8}-?[0-9]{8}-?[0-9A-Za-z]{8}$' },
        issueDate: { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' },
        total: { type: 'integer', minimum: -1e15, maximum: 1e15 },
        pdf: { type: 'string', minLength: 8, maxLength: Math.ceil(INVOICE_MAIL.pdfMaxBytes / 3) * 4, pattern: '^[A-Za-z0-9+/]+={0,2}$' },
      },
      ['to', 'supplierName', 'buyerName', 'approvalNo', 'issueDate', 'total', 'pdf'],
    ),
  ),
  refresh: validator<{ refreshToken: string }>(obj({ refreshToken: REFRESH_TOKEN })),
  authorize: validator<{ client_id: string; redirect_uri: string; code_challenge: string; code_challenge_method: string; state: string }>(
    obj({ client_id: { type: 'string', maxLength: 64 }, redirect_uri: { type: 'string', maxLength: 200 }, code_challenge: b64u(43, 43), code_challenge_method: { const: 'S256' }, state: b64u(16, 128) }),
  ),
  token: validator<{ grant_type: string; code: string; code_verifier: string; redirect_uri: string; client_id: string; remember?: boolean }>(
    obj(
      { grant_type: { const: 'authorization_code' }, code: S.token, code_verifier: { type: 'string', pattern: '^[A-Za-z0-9._~-]{43,128}$' }, redirect_uri: { type: 'string', maxLength: 200 }, client_id: { type: 'string', maxLength: 64 }, remember: REMEMBER },
      ['grant_type', 'code', 'code_verifier', 'redirect_uri', 'client_id'],
    ),
  ),
  passkeyRegister: validator<{ challenge: string; clientDataJSON: string; attestationObject: string }>(obj({ challenge: S.token, clientDataJSON: b64u(1, 6000), attestationObject: b64u(1, 11000) })),
  passkeyLogin: validator<{ challenge: string; credentialId: string; clientDataJSON: string; authenticatorData: string; signature: string; userHandle?: string; remember?: boolean }>(
    obj(
      { challenge: S.token, credentialId: b64u(16, 1400), clientDataJSON: b64u(1, 6000), authenticatorData: b64u(37, 1400), signature: b64u(64, 200), userHandle: b64u(1, 100), remember: REMEMBER },
      ['challenge', 'credentialId', 'clientDataJSON', 'authenticatorData', 'signature'],
    ),
  ),
  consent: validator<{ version: string }>(obj({ version: { type: 'string', pattern: '^[a-z0-9.-]{1,32}$' } })),
  enroll: validator<{ deviceId: string; role: 'desktop'; platform: 'windows' | 'macos'; name: string; Sx: string; Vx: string }>(
    obj({ deviceId: S.uuid4, role: { const: 'desktop' }, platform: { enum: ['windows', 'macos'] }, name: { type: 'string', minLength: 1, maxLength: 40 }, Sx: S.b64key32, Vx: S.b64key32 }),
  ),
  enrollMobile: validator<{ deviceId: string; role: 'mobile'; platform: 'ios' | 'android'; name: string; Sx: string; Vx: string; roomId: string }>(
    obj({ deviceId: S.uuid4, role: { const: 'mobile' }, platform: { enum: ['ios', 'android'] }, name: { type: 'string', minLength: 1, maxLength: 40 }, Sx: S.b64key32, Vx: S.b64key32, roomId: { type: 'string', pattern: '^[A-Za-z0-9_-]{22}$' } }),
  ),
  deviceToken: validator<{ deviceId: string; scopes?: Scope[]; model?: string }>(obj({ deviceId: S.uuid4, scopes: { type: 'array', minItems: 1, maxItems: ALL_SCOPES.length, uniqueItems: true, items: { enum: [...ALL_SCOPES] } }, model: { type: 'string', minLength: 1, maxLength: 40 } }, ['deviceId'])),
  passRedeem: validator<{ passId: string; remember?: boolean }>(obj({ passId: S.token, remember: REMEMBER }, ['passId'])),
  passShare: validator<{ sp: string }>(obj({ sp: S.b64key32 })),
  unlockLogin: validator<{ session: string; Tx: string }>(obj({ session: { type: 'string', pattern: '^sxs1\\.[A-Za-z0-9_-]{43}$' }, Tx: S.b64key32 })),
  issueLockId: validator<{ lockId: string }>(obj({ lockId: S.token })),
  bindBiz: validator<{ bizHmac: string }>(obj({ bizHmac: S.hex32 })),
} as const;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const imageOf = (bytes: Buffer): { type: 'png' | 'jpeg'; bytes: Buffer } | null => {
  if (bytes.length > FEEDBACK.shotMaxBytes) return null;
  if (bytes.subarray(0, 8).equals(PNG_MAGIC)) return { type: 'png', bytes };
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { type: 'jpeg', bytes };
  return null;
};

export interface AccountAppOpts {
  svc: AccountService;
  verifier: TokenVerifier;
  publicOrigin: string;
  internal: InternalCheck;
  limits?: Limits;
}

export function accountRouter(o: AccountAppOpts): Router {
  const { svc } = o;
  const r = new Router();
  const limits = o.limits ?? memoryLimits(svc.now);
  const ipSalt = limits.salt('ip');
  const devSalt = limits.idSalt('dev');
  const idSalt = new DailySalt('aid', svc.now);
  const directory: DeviceDirectory = { get: (id) => svc.deviceRecord(id) };
  const deviceAuth = new DeviceAuth({ verifier: o.verifier, directory, publicOrigin: o.publicOrigin, now: svc.now });

  const limit = async (key: string, n: number, windowMs: number) => {
    const h = await limits.limiter.hit(key, n, windowMs);
    if (!h.ok) fail('policy.rate_limited', { retryAfterSec: h.retryAfterSec });
  };
  const ipKey = (ctx: Ctx) => ipSalt.hash(ctx.ip);
  const loggedIn = async (ctx: Ctx, out: { session: string; accountId: string }, method: AuthMethod, remember: boolean | undefined) => {
    ctx.logAid = idSalt.hash(out.accountId);
    const body: Record<string, unknown> = { session: out.session, expiresInSec: ACCOUNT.sessionTtlMs / 1000 };
    if (remember) {
      body.refreshToken = await svc.issueRefresh(out.accountId, method);
      body.refreshExpiresInSec = ACCOUNT.refreshTtlMs / 1000;
    }
    return json(200, body);
  };
  const session = async (ctx: Ctx): Promise<Session> => {
    const s = await svc.session(ctx.headers.authorization);
    ctx.logAid = idSalt.hash(s.accountId);
    return s;
  };
  const device = async (ctx: Ctx, scope: 'devlist' | 'slots') => {
    const c = await deviceAuth.check(ctx, scope, 'account.unauthorized', 'account.device_suspended');
    ctx.logAid = idSalt.hash(c.acc);
    return c;
  };
  const billingAuth = async (ctx: Ctx): Promise<BillingCaller> => {
    if (String(ctx.headers.authorization ?? '').startsWith('DPoP ')) {
      const c = await device(ctx, 'devlist');
      if (c.role !== 'desktop') fail('account.scope_denied');
      return { accountId: c.acc };
    }
    return session(ctx);
  };
  const sessionOrDevice = async (ctx: Ctx): Promise<string> => {
    const auth = String(ctx.headers.authorization ?? '');
    if (auth.startsWith('DPoP ')) return (await device(ctx, 'devlist')).acc;
    return (await session(ctx)).accountId;
  };
  const desktop = async (ctx: Ctx) => {
    const c = await device(ctx, 'devlist');
    if (c.role !== 'desktop') fail('account.scope_denied');
    return c;
  };
  const deviceMgmt = async (ctx: Ctx) => {
    const c = await deviceAuth.check(ctx, ['devlist', 'devices'], 'account.unauthorized', 'account.device_suspended');
    ctx.logAid = idSalt.hash(c.acc);
    return c;
  };

  r.add('POST', '/v1/auth/passkey/options', async (ctx) => {
    await limit(`auth-ip:${await ipKey(ctx)}`, ACCOUNT.authAttemptsPerIpHour, MS.H);
    return json(200, await svc.passkeyLoginOptions());
  });
  r.add('POST', '/v1/auth/passkey/verify', async (ctx) => {
    const b = V.passkeyLogin(ctx.body);
    await limit(`auth-ip:${await ipKey(ctx)}`, ACCOUNT.authAttemptsPerIpHour, MS.H);
    const { remember, ...assertion } = b;
    const out = await svc.passkeyLogin(b.challenge, assertion);
    return loggedIn(ctx, out, 'passkey', remember);
  });
  r.add('POST', '/v1/auth/logout', async (ctx) => {
    await svc.logout(ctx.headers.authorization);
    return json(204, undefined);
  });
  r.add('POST', '/v1/auth/logout-all', async (ctx) => {
    await svc.logoutAll(await session(ctx));
    return json(204, undefined);
  });

  r.add('POST', '/v1/auth/refresh', async (ctx) => {
    const b = V.refresh(ctx.body);
    await limit(`refresh-ip:${await ipKey(ctx)}`, ACCOUNT.authAttemptsPerIpHour, MS.H);
    const out = await svc.refresh(b.refreshToken);
    ctx.logAid = idSalt.hash(out.accountId);
    return json(200, { session: out.session, expiresInSec: ACCOUNT.sessionTtlMs / 1000, refreshToken: out.refreshToken, refreshExpiresInSec: ACCOUNT.refreshTtlMs / 1000 });
  });
  r.add('POST', '/v1/auth/refresh/revoke', async (ctx) => {
    const b = V.refresh(ctx.body);
    await svc.revokeRefresh(b.refreshToken);
    return json(204, undefined);
  });

  r.add('POST', '/v1/oauth/authorize', async (ctx) => {
    const s = await session(ctx);
    const b = V.authorize(ctx.body);
    return json(200, await svc.authorize(s, { clientId: b.client_id, redirectUri: b.redirect_uri, codeChallenge: b.code_challenge, method: b.code_challenge_method, state: b.state }));
  });
  r.add('POST', '/v1/oauth/token', async (ctx) => {
    const b = V.token(ctx.body);
    await limit(`auth-ip:${await ipKey(ctx)}`, ACCOUNT.authAttemptsPerIpHour, MS.H);
    const out = await svc.exchangeCode({ code: b.code, verifier: b.code_verifier, redirectUri: b.redirect_uri, clientId: b.client_id });
    return loggedIn(ctx, out, out.authMethod, b.remember);
  });

  r.add('POST', '/v1/passkeys/options', async (ctx) => json(200, await svc.passkeyRegisterOptions(await session(ctx))));
  r.add('POST', '/v1/passkeys', async (ctx) => {
    const s = await session(ctx);
    const b = V.passkeyRegister(ctx.body);
    return json(201, await svc.passkeyRegister(s, b.challenge, b));
  });

  r.add('GET', '/v1/me', async (ctx) => json(200, await svc.me(await session(ctx))));
  r.add('POST', '/v1/consents', async (ctx) => {
    const s = await session(ctx);
    await svc.consent(s, V.consent(ctx.body).version);
    return json(204, undefined);
  });

  const sessionOrDesktop = async (ctx: Ctx): Promise<string> => {
    if (!String(ctx.headers.authorization ?? '').startsWith('DPoP ')) return (await session(ctx)).accountId;
    const c = await device(ctx, 'devlist');
    if (c.role !== 'desktop') fail('account.scope_denied');
    return c.acc;
  };
  r.add('GET', '/v1/account/deletion', async (ctx) => json(200, await svc.accountDeletion(await sessionOrDesktop(ctx))));
  r.add('POST', '/v1/account/delete-request', async (ctx) => json(202, await svc.requestAccountDelete(await sessionOrDesktop(ctx))));
  r.add('POST', '/v1/account/delete-cancel', async (ctx) => {
    await svc.cancelAccountDelete(await sessionOrDesktop(ctx));
    return json(204, undefined);
  });

  r.add('POST', '/v1/billing/checkout', async (ctx) => json(200, await svc.checkout(await billingAuth(ctx))));
  r.add('GET', '/v1/billing/subscription', async (ctx) => {
    const who = await billingAuth(ctx);
    return json(200, { subscription: await svc.subscription(who), entitlement: await svc.entitlementOf(who) });
  });
  r.add('GET', '/v1/billing/entitlement', async (ctx) => json(200, await svc.entitlementOf(await billingAuth(ctx))));
  r.add('POST', '/v1/billing/refund', async (ctx) => json(200, await svc.refundSubscription(await billingAuth(ctx))));
  r.add('POST', '/v1/billing/cancel', async (ctx) => {
    await svc.cancelSubscription(await billingAuth(ctx));
    return json(204, undefined);
  });
  const page = (r: { status: number; html: string }, nonce: string) => ({ status: r.status, raw: r.html, headers: pageHeaders(nonce) });
  r.add('GET', '/v1/billing/card', async (ctx) => {
    const nonce = randomToken(16);
    return page(await svc.billingCardPage(ctx.query.get('ref') ?? '', nonce), nonce);
  });
  r.add('GET', '/v1/billing/card/success', async (ctx) => {
    const nonce = randomToken(16);
    return page(await svc.billingCardSuccess(ctx.query.get('customerKey') ?? '', ctx.query.get('authKey') ?? '', nonce), nonce);
  });
  r.add('GET', '/v1/billing/card/fail', async (ctx) => {
    const nonce = randomToken(16);
    return page(svc.billingCardFail(ctx.query.get('code') ?? '', nonce), nonce);
  });
  r.add(
    'POST',
    '/v1/billing/webhook',
    async (ctx) => {
      await svc.paymentWebhook(ctx.rawBody, ctx.headers);
      return json(200, { ok: true });
    },
    { raw: true, maxBodyBytes: 16 * 1024 },
  );

  const sessionOrMgmt = async (ctx: Ctx): Promise<string> =>
    String(ctx.headers.authorization ?? '').startsWith('DPoP ') ? (await deviceMgmt(ctx)).acc : (await session(ctx)).accountId;
  r.add('GET', '/v1/devices', async (ctx) => json(200, { devices: await svc.listDevices(await sessionOrMgmt(ctx)) }));
  r.add('POST', '/v1/devices/self/leave', async (ctx) => {
    const c = await deviceMgmt(ctx);
    await svc.leave({ accountId: c.acc, deviceId: c.dev });
    return json(204, undefined);
  });
  r.add('POST', '/v1/devices/:id/stop', async (ctx) => {
    const c = await deviceMgmt(ctx);
    await limit(`devstop:${await devSalt.hash(c.dev)}`, DEVICE.stopsPerDeviceDay, MS.D);
    return json(202, await svc.stopByDevice({ accountId: c.acc, deviceId: c.dev }, ctx.params.id!));
  });
  r.add('POST', '/v1/devices/enroll', async (ctx) => {
    if (String(ctx.headers.authorization ?? '').startsWith('DPoP ')) {
      const c = await device(ctx, 'devlist');
      if (c.role !== 'desktop') fail('account.scope_denied');
      const b = V.enrollMobile(ctx.body);
      const { created } = await svc.enrollByDesktop({ accountId: c.acc, deviceId: c.dev }, b);
      return json(created ? 201 : 200, { state: 'active' });
    }
    const s = await session(ctx);
    const b = V.enroll(ctx.body);
    const { created } = await svc.enroll(s, b);
    return json(created ? 201 : 200, { state: 'active' });
  });
  r.add('POST', '/v1/devices/:id/suspend', async (ctx) => {
    await svc.suspend(await session(ctx), ctx.params.id!);
    return json(204, undefined);
  });
  r.add('POST', '/v1/devices/:id/delete-request', async (ctx) => json(202, await svc.requestDelete(await session(ctx), ctx.params.id!)));
  r.add('POST', '/v1/devices/:id/delete-cancel', async (ctx) => {
    await svc.cancelDelete(await session(ctx), ctx.params.id!);
    return json(204, undefined);
  });
  r.add('POST', '/v1/devices/:id/reactivate', async (ctx) => {
    const c = await desktop(ctx);
    await svc.reactivate({ accountId: c.acc, deviceId: c.dev }, ctx.params.id!);
    return json(204, undefined);
  });

  r.add('POST', '/v1/device-tokens', async (ctx) => {
    const b = V.deviceToken(ctx.body);
    await limit(`devtok-ip:${await ipKey(ctx)}`, DEVICE.deviceTokenAttemptsPerIpHour, MS.H);
    const dpop = ctx.headers.dpop;
    const out = await svc.issueDeviceToken(b.deviceId, Array.isArray(dpop) ? undefined : dpop, o.publicOrigin + ctx.path, async () => limit(`devtok:${await devSalt.hash(b.deviceId)}`, DEVICE.deviceTokensPerHour, MS.H), b.scopes, b.model);
    return json(200, out);
  });

  r.add('POST', '/v1/slots', async (ctx) => json(201, await svc.createSlot((await device(ctx, 'slots')).acc)));
  r.add('GET', '/v1/slots', async (ctx) => json(200, { slots: await svc.listSlots(await sessionOrDevice(ctx)) }));
  r.add('PUT', '/v1/slots/:slot/biz', async (ctx) => {
    const c = await device(ctx, 'slots');
    const b = V.bindBiz(ctx.body);
    return json(200, await svc.bindBiz(c.acc, ctx.params.slot!, b.bizHmac));
  });
  r.add('DELETE', '/v1/slots/:slot', async (ctx) => {
    await svc.deleteSlot((await device(ctx, 'slots')).acc, ctx.params.slot!);
    return json(204, undefined);
  });

  r.add('POST', '/v1/pass/start', async (ctx) => {
    await limit(`pass:s:${await ipKey(ctx)}`, PASS.startsPerIpHour, MS.H);
    return json(200, await svc.startPass());
  });
  const passPage = (p: { status: number; html: string; csp: string }) => ({ status: p.status, raw: p.html, headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': p.csp } });
  r.add('GET', '/v1/pass/page/:txn', async (ctx) => passPage(await svc.passPage(ctx.params.txn ?? '', randomToken(16))));
  r.add('POST', '/v1/pass/return', async (ctx) => {
    const form = (ctx.body ?? {}) as Record<string, string>;
    return passPage(await svc.passReturn(form, randomToken(16)));
  }, { form: true, maxBodyBytes: 16 * 1024 });
  r.add('POST', '/v1/pass/redeem', async (ctx) => {
    await limit(`pass:r:${await ipKey(ctx)}`, PASS.redeemsPerIpHour, MS.H);
    const b = V.passRedeem(ctx.body);
    const out = await svc.redeemPass(b.passId);
    const reply = await loggedIn(ctx, out, 'pass', b.remember);
    return { ...reply, body: { ...(reply.body as Record<string, unknown>), accountId: out.accountId, created: out.created } };
  });
  r.add('PUT', '/v1/unlock-pass/share', async (ctx) => {
    const c = await desktop(ctx);
    await limit(`unlockpass:p:${await devSalt.hash(c.dev)}`, PASS.sharePutsPerDeviceHour, MS.H);
    await svc.putPassShare({ accountId: c.acc, deviceId: c.dev }, V.passShare(ctx.body).sp);
    return json(204, undefined);
  });
  r.add('DELETE', '/v1/unlock-pass/share', async (ctx) => {
    const c = await desktop(ctx);
    await svc.deletePassShare({ accountId: c.acc, deviceId: c.dev });
    return json(204, undefined);
  });
  r.add('POST', '/v1/unlock-pass/release', async (ctx) => {
    const c = await desktop(ctx);
    const b = V.unlockLogin(ctx.body);
    await limit(`unlockpass:v:${await devSalt.hash(c.dev)}`, PASS.unlocksPerDeviceHour, MS.H);
    return json(200, await svc.unlockPassByLogin({ accountId: c.acc, deviceId: c.dev }, b.session, b.Tx));
  });

  const issueLock = async (ctx: Ctx) => {
    const c = await device(ctx, 'devlist');
    await limit(`issuelock:${await devSalt.hash(c.dev)}`, ISSUE_LOCK.callsPerDeviceHour, MS.H);
    return { accountId: c.acc, deviceId: c.dev };
  };
  r.add('GET', '/v1/issue-lock', async (ctx) => {
    const c = await issueLock(ctx);
    const l = await svc.issueLock(c.accountId);
    return json(200, { ...l, mine: l.deviceId === c.deviceId });
  });
  r.add('POST', '/v1/issue-lock/acquire', async (ctx) => json(200, await svc.acquireIssueLock(await issueLock(ctx))));
  r.add('POST', '/v1/issue-lock/renew', async (ctx) => {
    const c = await issueLock(ctx);
    return json(200, await svc.renewIssueLock(c, V.issueLockId(ctx.body).lockId));
  });
  r.add('POST', '/v1/issue-lock/release', async (ctx) => {
    const c = await issueLock(ctx);
    await svc.releaseIssueLock(c, V.issueLockId(ctx.body).lockId);
    return json(204, undefined);
  });

  r.add(
    'POST',
    '/v1/invoice-mail',
    async (ctx) => {
      const c = await device(ctx, 'devlist');
      if (c.role !== 'desktop') fail('account.scope_denied');
      const b = V.invoiceMail(ctx.body);
      const pdf = Buffer.from(b.pdf, 'base64');
      if (pdf.length > INVOICE_MAIL.pdfMaxBytes || pdf.subarray(0, 5).toString('latin1') !== '%PDF-') fail('request.param_rejected');
      await limit(`invmail:d:${await devSalt.hash(c.dev)}`, INVOICE_MAIL.perDeviceHour, MS.H);
      await limit(`invmail:a:${await devSalt.hash(c.acc)}`, INVOICE_MAIL.perAccountDay, MS.D);
      await svc.sendInvoiceMail({ to: b.to, supplierEmail: b.supplierEmail ?? null, supplierName: b.supplierName, buyerName: b.buyerName, approvalNo: b.approvalNo, issueDate: b.issueDate, total: b.total, pdf });
      return json(202, { sent: true });
    },
    { maxBodyBytes: INVOICE_MAIL.bodyMaxBytes },
  );

  r.add(
    'POST',
    '/v1/feedback',
    async (ctx) => {
      const c = await deviceMgmt(ctx);
      const b = V.feedback(ctx.body);
      if (!b.note.trim()) fail('request.param_rejected');
      const shot = b.shot === undefined ? null : imageOf(Buffer.from(b.shot, 'base64'));
      if (b.shot !== undefined && !shot) fail('request.param_rejected');
      await limit(`feedback:d:${await devSalt.hash(c.dev)}`, FEEDBACK.perDeviceHour, MS.H);
      await limit(`feedback:a:${await devSalt.hash(c.acc)}`, FEEDBACK.perAccountDay, MS.D);
      await svc.sendFeedback(c.acc, { from: c.role === 'desktop' ? 'pc' : 'phone', appVersion: b.appVersion, note: b.note, shot, logs: b.logs ?? null });
      return json(202, { sent: true });
    },
    { maxBodyBytes: FEEDBACK.bodyMaxBytes },
  );

  r.add('GET', '/internal/v1/devices/:id', async (ctx) => {
    await o.internal.check(ctx);
    const rec = await svc.deviceRecord(ctx.params.id!);
    return rec ? json(200, rec) : json(404, { error: 'account.device_not_found' });
  });
  r.add(
    'POST',
    '/internal/v1/devices/:id/auto-suspend',
    async (ctx) => {
      await o.internal.check(ctx);
      return json(200, { suspended: await svc.autoSuspend(ctx.params.id!) });
    },
    { raw: true },
  );
  r.add('GET', '/healthz', () => json(200, { ok: true }));
  return r;
}
