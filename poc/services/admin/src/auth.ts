import { randomBytes, scrypt } from 'node:crypto';
import { MS } from '@sax/svc-account';
import { fail, randomToken, safeEqual, sha256hex, type Limits, type Sql } from '@sax/svc-shared';

export const EMAIL = /^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,}$/;
const OLD_NAME = /^[\p{L}\p{N} ]{1,20}$/u;
export const hasEmail = (name: string): boolean => EMAIL.test(name);

export type OperatorAct = 'operator_add' | 'operator_link' | 'operator_remove' | 'operator_email';
export type OperatorLog = (q: Sql, by: string, act: OperatorAct, target: string) => Promise<void>;

export interface Link {
  token: string;
  exp: number;
}

export interface Operator {
  email: string;
  seenAt: number | null;
}

export const ADMIN = {
  idleMs: MS.H,
  maxMs: 12 * MS.H,
  triesPer: 10,
  triesMs: 15 * 60_000,
  inviteMs: 24 * MS.H,
} as const;

export const COOKIE = '__Secure-sax_admin';

const SCRYPT = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 } as const;
const derive = (pw: string, salt: Buffer): Promise<Buffer> =>
  new Promise((ok, bad) => scrypt(pw.normalize('NFC'), salt, 32, SCRYPT, (e, k) => (e ? bad(e) : ok(k))));

/** 비밀번호를 정할 수 있는 1회용 초대. 토큰은 링크에만 있고 여기에는 해시만 온다(ADMIN__INVITES). remove면 초대가 아니라 그 운영자를 빼라는 뜻이다. */
export interface Invite {
  name: string;
  hash: string;
  exp: number;
  remove?: true;
}

export function parseInvites(raw: string | undefined): Invite[] {
  if (!raw) return [];
  const list = JSON.parse(raw) as Invite[];
  if (!Array.isArray(list) || !list.every((i) => typeof i.name === 'string' && (OLD_NAME.test(i.name) || EMAIL.test(i.name)) && /^[0-9a-f]{64}$/.test(i.hash) && Number.isSafeInteger(i.exp) && (i.remove === undefined || i.remove === true))) throw new Error('config_INVITES');
  return list;
}

export interface AdminSession {
  name: string;
  tokenHash: string;
}

export interface Opened {
  name: string;
  token: string;
  tab: string;
}

/** 운영자 로그인(ADR-102). 쿠키(다른 사이트가 못 읽음)와 그 창에만 있는 두 번째 토큰(다른 사이트가 못 붙임)이 둘 다 맞아야 한다. */
export class AdminAuth {
  private readonly db: Sql;
  private readonly limits: Limits;
  private readonly invites: readonly Invite[];
  private readonly now: () => number;
  private readonly log: OperatorLog;

  constructor(o: { db: Sql; limits: Limits; invites: readonly Invite[]; now: () => number; log: OperatorLog }) {
    this.log = o.log;
    this.db = o.db;
    this.limits = o.limits;
    this.invites = o.invites;
    this.now = o.now;
  }

  private async tryOnce(kind: string, value: string, salt: 'ip' | 'admin'): Promise<string> {
    const key = `admin:${kind}:${await (salt === 'ip' ? this.limits.salt('ip') : this.limits.idSalt('admin')).hash(value)}`;
    const h = await this.limits.limiter.hit(key, ADMIN.triesPer, ADMIN.triesMs);
    if (!h.ok) fail('policy.rate_limited', { retryAfterSec: h.retryAfterSec });
    return key;
  }

  async login(name: string, pw: string, ip: string): Promise<Opened> {
    await this.tryOnce('ip', ip, 'ip');
    const nameKey = await this.tryOnce('name', name, 'admin');
    const u = await this.db.one<{ pw_salt: Buffer; pw_hash: Buffer }>('SELECT pw_salt, pw_hash FROM admin_users WHERE name = $1 AND removed_at IS NULL', [name]);
    const got = await derive(pw, u ? Buffer.from(u.pw_salt) : Buffer.alloc(16));
    if (!u || !safeEqual(got, Buffer.from(u.pw_hash))) fail('account.unauthorized');
    await this.limits.limiter.reset(nameKey, ADMIN.triesMs);
    return this.open(name);
  }

  /**
   * 그만둔 운영자를 뺀다. 아무도 모르는 비밀번호로 바꾸고 로그인을 끊는다. 행을 남겨 두어 전에 만든 초대로도 되살아나지 않는다.
   * 뺀 이름을 돌려준다. 이미 뺐거나 그 뒤에 새로 초대한 이름은 건드리지 않는다.
   */
  async applyRemovals(): Promise<string[]> {
    const out: string[] = [];
    for (const i of this.invites.filter((x) => x.remove)) {
      const n = await this.db.tx(async (q) => {
        const done = await q.run('UPDATE admin_users SET pw_salt = $2, pw_hash = $3, invite_hash = $4, set_at = $5, removed_at = $5 WHERE name = $1 AND invite_hash <> $4 AND set_at < $6', [i.name, randomBytes(16), randomBytes(32), i.hash, this.now(), i.exp - ADMIN.inviteMs]);
        if (done) await this.signOut(q, i.name);
        return done;
      });
      if (n) out.push(i.name);
    }
    return out;
  }

  private async invite(token: string, ip: string, forRemoval = false): Promise<Invite> {
    await this.tryOnce('ip', ip, 'ip');
    const hash = sha256hex(token);
    const inv = this.invites.find((i) => safeEqual(i.hash, hash) && i.exp > this.now());
    const u = inv && (await this.db.one<{ invite_hash: string; set_at: number }>('SELECT invite_hash, set_at FROM admin_users WHERE name = $1', [inv.name]));
    if (inv?.remove) return forRemoval && u?.invite_hash === hash ? inv : fail('account.unauthorized');
    if (!inv || inv.exp > this.now() + ADMIN.inviteMs || (u && (u.invite_hash === hash || Number(u.set_at) >= inv.exp - ADMIN.inviteMs))) return fail('account.unauthorized');
    return inv;
  }

  /** 초대받은 이름. 운영자를 빼는 요청이면 정말 뺐을 때만 그 이름을 준다(admin-invite.sh가 확인한다). */
  async inviteName(token: string, ip: string): Promise<string> {
    return (await this.linked(this.db, token))?.name ?? (await this.invite(token, ip, true)).name;
  }

  private linked(q: Sql, token: string): Promise<{ name: string } | undefined> {
    return q.one<{ name: string }>('SELECT l.name FROM admin_links l JOIN admin_users u ON u.name = l.name WHERE l.token_hash = $1 AND l.expires_at > $2 AND u.removed_at IS NULL', [sha256hex(token), this.now()]);
  }

  private async signOut(q: Sql, name: string): Promise<void> {
    await q.run('DELETE FROM admin_sessions WHERE name = $1', [name]);
    await q.run('DELETE FROM admin_links WHERE name = $1', [name]);
  }

  async setPassword(token: string, pw: string, ip: string): Promise<Opened> {
    const inv = (await this.linked(this.db, token)) ? undefined : await this.invite(token, ip);
    const salt = randomBytes(16);
    const hash = await derive(pw, salt);
    if (!inv) {
      const name = await this.db.tx(async (q) => {
        const l = await this.linked(q, token);
        if (!l || !(await this.active(q, [l.name])).has(l.name)) return fail('account.unauthorized');
        if ((await q.run('DELETE FROM admin_links WHERE token_hash = $1 AND expires_at > $2', [sha256hex(token), this.now()])) !== 1) return fail('account.unauthorized');
        await q.run('UPDATE admin_users SET pw_salt = $2, pw_hash = $3, set_at = $4 WHERE name = $1', [l.name, salt, hash, this.now()]);
        await this.signOut(q, l.name);
        return l.name;
      });
      return this.open(name);
    }
    await this.db.tx(async (q) => {
      const n = await q.run(
        'INSERT INTO admin_users (name, pw_salt, pw_hash, invite_hash, set_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (name) DO UPDATE SET pw_salt = $2, pw_hash = $3, invite_hash = $4, set_at = $5, removed_at = NULL WHERE admin_users.invite_hash <> $4',
        [inv.name, salt, hash, inv.hash, this.now()],
      );
      if (n !== 1) fail('account.unauthorized');
      await this.signOut(q, inv.name);
    });
    return this.open(inv.name);
  }

  private async newLink(q: Sql, name: string): Promise<Link> {
    const token = randomToken();
    const exp = this.now() + ADMIN.inviteMs;
    await q.run('DELETE FROM admin_links WHERE name = $1', [name]);
    await q.run('INSERT INTO admin_links (token_hash, name, expires_at) VALUES ($1, $2, $3)', [sha256hex(token), name, exp]);
    return { token, exp };
  }

  private async active(q: Sql, names: string[]): Promise<Set<string>> {
    const rows = await q.all<{ name: string }>(`SELECT name FROM admin_users WHERE name IN (${names.map((_, i) => `$${i + 1}`).join(', ')}) AND removed_at IS NULL ORDER BY name${q.forUpdate}`, names);
    return new Set(rows.map((r) => r.name));
  }

  async operators(): Promise<Operator[]> {
    const rows = await this.db.all<{ name: string; seen: number | null }>("SELECT u.name, (SELECT MAX(l.at) FROM admin_log l WHERE l.name = u.name AND l.act = 'login') AS seen FROM admin_users u WHERE u.removed_at IS NULL ORDER BY u.name");
    return rows.map((r) => ({ email: r.name, seenAt: r.seen === null ? null : Number(r.seen) }));
  }

  async addOperator(by: string, email: string): Promise<Link> {
    return this.db.tx(async (q) => {
      const n = await q.run(
        'INSERT INTO admin_users (name, pw_salt, pw_hash, invite_hash, set_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (name) DO UPDATE SET pw_salt = $2, pw_hash = $3, set_at = $5, removed_at = NULL WHERE admin_users.removed_at IS NOT NULL',
        [email, randomBytes(16), randomBytes(32), '', this.now()],
      );
      if (n !== 1) fail('request.param_rejected');
      await this.log(q, by, 'operator_add', email);
      return this.newLink(q, email);
    });
  }

  async passwordLink(by: string, email: string): Promise<Link> {
    return this.db.tx(async (q) => {
      if (!(await this.active(q, [email])).has(email)) fail('request.param_rejected');
      await this.log(q, by, 'operator_link', email);
      return this.newLink(q, email);
    });
  }

  async removeOperator(by: string, email: string): Promise<void> {
    if (by === email) fail('request.param_rejected');
    await this.db.tx(async (q) => {
      if ((await this.active(q, [by, email])).size !== 2) fail('request.param_rejected');
      await q.run('UPDATE admin_users SET pw_salt = $2, pw_hash = $3, set_at = $4, removed_at = $4 WHERE name = $1', [email, randomBytes(16), randomBytes(32), this.now()]);
      await this.signOut(q, email);
      await this.log(q, by, 'operator_remove', email);
    });
  }

  async setEmail(s: AdminSession, email: string): Promise<void> {
    if (hasEmail(s.name)) fail('request.param_rejected');
    await this.db.tx(async (q) => {
      if (!(await this.active(q, [s.name])).has(s.name)) fail('request.param_rejected');
      const n = await q.run('INSERT INTO admin_users (name, pw_salt, pw_hash, invite_hash, set_at) SELECT $2, pw_salt, pw_hash, invite_hash, set_at FROM admin_users WHERE name = $1 AND removed_at IS NULL ON CONFLICT (name) DO NOTHING', [s.name, email]);
      if (n !== 1) fail('request.param_rejected');
      await q.run('UPDATE admin_sessions SET name = $2 WHERE name = $1', [s.name, email]);
      await q.run('UPDATE admin_links SET name = $2 WHERE name = $1', [s.name, email]);
      await q.run('UPDATE admin_users SET pw_salt = $2, pw_hash = $3, set_at = $4, removed_at = $4 WHERE name = $1', [s.name, randomBytes(16), randomBytes(32), this.now()]);
      await this.log(q, email, 'operator_email', s.name);
    });
  }

  private async open(name: string): Promise<Opened> {
    const token = randomToken();
    const tab = randomToken();
    const now = this.now();
    await this.db.run('INSERT INTO admin_sessions (token_hash, tab_hash, name, created_at, expires_at) VALUES ($1, $2, $3, $4, $5)', [sha256hex(token), sha256hex(tab), name, now, now + ADMIN.idleMs]);
    return { name, token, tab };
  }

  async check(cookie: string | undefined, tab: string | undefined): Promise<AdminSession> {
    const token = (cookie ?? '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? '';
    const now = this.now();
    const tokenHash = sha256hex(token);
    const s = token && tab ? await this.db.one<{ name: string; tab_hash: string; created_at: number; expires_at: number }>('SELECT s.name, s.tab_hash, s.created_at, s.expires_at FROM admin_sessions s JOIN admin_users u ON u.name = s.name WHERE s.token_hash = $1 AND u.removed_at IS NULL', [tokenHash]) : undefined;
    if (!s || Number(s.expires_at) <= now || !safeEqual(s.tab_hash, sha256hex(tab!))) return fail('account.unauthorized');
    const until = Math.min(now + ADMIN.idleMs, Number(s.created_at) + ADMIN.maxMs);
    if (until - Number(s.expires_at) > 60_000) await this.db.run('UPDATE admin_sessions SET expires_at = $1 WHERE token_hash = $2', [until, tokenHash]);
    return { name: s.name, tokenHash };
  }

  async close(s: AdminSession): Promise<void> {
    await this.db.run('DELETE FROM admin_sessions WHERE token_hash = $1', [s.tokenHash]);
  }
}
