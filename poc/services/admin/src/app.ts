import type { openRouterAccount } from '@sax/svc-gateway';
import { Router, S, fail, json, validator, type Ctx, type Reply, type RouteOpts } from '@sax/svc-shared';
import { ADMIN, COOKIE, hasEmail, type AdminAuth, type AdminSession, type Opened } from './auth.ts';
import type { AdminService, MemberState } from './service.ts';

const obj = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, properties, required });
const PW = { type: 'string', minLength: 1, maxLength: 200 };
const NAME = { type: 'string', maxLength: 40, pattern: '^[^\\p{Cc}\\p{Cf}<>]*$' };
const DAY = { type: 'string', pattern: '^20[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' };
const PHONE = { type: 'string', maxLength: 20 };
const MAIL = { type: 'string', maxLength: 254, pattern: '^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\\.[A-Za-z]{2,}$' };
const OFFSET = { type: 'integer', minimum: 0, maximum: 1_000_000 };
const V = {
  login: validator<{ name: string; pw: string }>(obj({ name: { type: 'string', minLength: 1, maxLength: 254 }, pw: PW })),
  invite: validator<{ token: string }>(obj({ token: S.token })),
  password: validator<{ token: string; pw: string }>(obj({ token: S.token, pw: { ...PW, minLength: 10 } })),
  members: validator<{ q: string; state: MemberState | 'soon' | null; offset: number }>(obj({ q: { type: 'string', maxLength: 40 }, state: { enum: [null, 'trial', 'paid', 'failed', 'promo', 'ended', 'deleted', 'soon'] }, offset: OFFSET })),
  add: validator<{ phone: string; name: string; until: string | null }>(obj({ phone: PHONE, name: NAME, until: { anyOf: [DAY, { type: 'null' }] } })),
  promo: validator<{ until: string }>(obj({ until: DAY })),
  name: validator<{ name: string }>(obj({ name: NAME })),
  phone: validator<{ phone: string }>(obj({ phone: PHONE })),
  payments: validator<{ month: string }>(obj({ month: { type: 'string', pattern: '^20[0-9]{2}-(0[1-9]|1[0-2])$' } })),
  log: validator<{ offset: number }>(obj({ offset: OFFSET })),
  email: validator<{ email: string }>(obj({ email: MAIL })),
  operator: validator<{ email: string }>(obj({ email: { type: 'string', minLength: 1, maxLength: 254 } })),
} as const;

/** 그날(KST)의 끝 */
const endOfDay = (day: string) => Date.parse(`${day}T00:00:00+09:00`) + 24 * 3600_000 - 1;

/** `/admin/api/*`. 로그인과 초대 말고는 모든 길이 세션을 먼저 확인한다. */
export function adminRouter(o: { svc: AdminService; auth: AdminAuth; publicOrigin: string; smsBalance: (() => Promise<number>) | null; openRouter: () => ReturnType<typeof openRouterAccount> }): Router {
  const r = new Router();
  const at = '/admin/api';
  const cookie = (v: string, maxAge: number) => ({ 'set-cookie': `${COOKIE}=${v}; Path=${at}; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}` });
  const sameOrigin = (ctx: Ctx) => {
    if (ctx.headers.origin !== o.publicOrigin) fail('account.unauthorized');
  };
  const opened = async (x: Opened): Promise<Reply> => {
    await o.svc.signedIn(x.name);
    return json(200, { name: x.name, tab: x.tab }, cookie(x.token, ADMIN.maxMs / 1000));
  };
  const open = (path: string, h: (ctx: Ctx) => Promise<Reply>) =>
    r.add('POST', `${at}${path}`, async (ctx) => {
      sameOrigin(ctx);
      return h(ctx);
    });
  const session = (ctx: Ctx): Promise<AdminSession> => {
    sameOrigin(ctx);
    const tab = ctx.headers['x-admin-tab'];
    return o.auth.check(ctx.headers.cookie, typeof tab === 'string' ? tab : undefined);
  };
  const add = (path: string, h: (ctx: Ctx, by: string) => Promise<unknown>, opts?: RouteOpts) =>
    r.add(
      'POST',
      `${at}${path}`,
      async (ctx) => {
        const s = await session(ctx);
        if (!hasEmail(s.name)) fail('account.scope_denied');
        return json(200, (await h(ctx, s.name)) ?? {});
      },
      opts,
    );
  const email = (ctx: Ctx) => V.email(ctx.body).email.toLowerCase();

  open('/login', async (ctx) => {
    const { name, pw } = V.login(ctx.body);
    return opened(await o.auth.login(name.includes('@') ? name.trim().toLowerCase() : name.trim(), pw, ctx.ip));
  });
  open('/invite', async (ctx) => json(200, { name: await o.auth.inviteName(V.invite(ctx.body).token, ctx.ip) }));
  open('/password', async (ctx) => {
    const { token, pw } = V.password(ctx.body);
    return opened(await o.auth.setPassword(token, pw, ctx.ip));
  });
  r.add('POST', `${at}/logout`, async (ctx) => {
    await o.auth.close(await session(ctx));
    return json(200, {}, cookie('', 0));
  });
  r.add('POST', `${at}/email`, async (ctx) => {
    const s = await session(ctx);
    const to = email(ctx);
    await o.auth.setEmail(s, to);
    await o.svc.signedIn(to);
    return json(200, { name: to });
  });

  add('/home', () => o.svc.home());
  add('/sms', async () => ({ won: o.smsBalance ? await o.smsBalance() : null }));
  add('/openrouter', async () => (await o.openRouter()) ?? { balanceUsd: null, monthUsd: null });
  add('/members', (ctx, by) => o.svc.members(by, V.members(ctx.body)));
  add('/members/add', (ctx, by) => {
    const b = V.add(ctx.body);
    return o.svc.add(by, { ...b, until: b.until === null ? null : endOfDay(b.until) });
  });
  add('/member/:id', (ctx, by) => o.svc.member(by, ctx.params.id!));
  add('/member/:id/name', (ctx, by) => o.svc.rename(by, ctx.params.id!, V.name(ctx.body).name));
  add('/member/:id/phone', (ctx, by) => o.svc.changePhone(by, ctx.params.id!, V.phone(ctx.body).phone));
  add('/member/:id/phone/show', (ctx, by) => o.svc.showPhone(by, ctx.params.id!));
  add('/member/:id/promo', (ctx, by) => o.svc.promo(by, ctx.params.id!, endOfDay(V.promo(ctx.body).until)));
  add('/member/:id/cancel', (ctx, by) => o.svc.cancel(by, ctx.params.id!));
  add('/member/:id/delete', (ctx, by) => o.svc.remove(by, ctx.params.id!));
  add('/member/:id/restore', (ctx, by) => o.svc.restore(by, ctx.params.id!));
  add('/payments', (ctx) => o.svc.payments(V.payments(ctx.body).month));
  add('/payment/:id/refund', (ctx, by) => o.svc.refund(by, ctx.params.id!));
  add('/log', (ctx) => o.svc.history(V.log(ctx.body).offset));
  add('/operators', async (_ctx, by) => ({ rows: (await o.auth.operators()).map((x) => ({ ...x, me: x.email === by })) }));
  add('/operators/add', (ctx, by) => o.auth.addOperator(by, email(ctx)));
  add('/operator/link', (ctx, by) => o.auth.passwordLink(by, V.operator(ctx.body).email));
  add('/operator/remove', (ctx, by) => o.auth.removeOperator(by, V.operator(ctx.body).email));
  return r;
}
