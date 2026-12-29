import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  DESKTOP_SCOPES,
  MOBILE_SCOPES_P1,
  PAID_SCOPES,
  TokenIssuer,
  b64u,
  fail,
  fromB64,
  hmacHex,
  kstDay,
  openAead,
  randomToken,
  safeEqual,
  sealAead,
  sha256hex,
  verifyDpop,
  type DeviceRecord,
  type NonceStore,
  type Scope,
  type Sql,
} from '@sax/svc-shared';
import { TERMS_VERSION, kstDateLabel, resultPageHtml } from './pg-toss.ts';
import { PLAN, type DeviceStopHook, type FeedbackMail, type InvoiceMail, type MailNoticeKind, type MailSender, type PairingRooms, type NoticeKind, type PaymentEvent, type PaymentGateway } from './adapters.ts';
import { ACCOUNT, BILLING, DEVICE, ISSUE_LOCK, MEMBER, MS, NOTICE, PASS, PROFILE, SMS } from './constants.ts';
import type { MemberInfo } from './member-info.ts';
import { isPassTxn, passDonePage, passPageCsp, type PassProvider } from './pass.ts';
import { MEMBER_NAME, REVIEW_CI, phoneCi, type SmsPassProvider, type SmsSender } from './pass-sms.ts';
import { hpkeSeal } from './hpke.ts';

/** 세션을 준 수단. 계정 세션은 PASS로만 받는다(ADR-080 결정 7) */
export type AuthMethod = 'pass';

/** 구독 경로의 호출자: 계정 세션 또는 데스크톱 기기 토큰(app.ts billingAuth). 계정 ID만 쓴다 */
export type BillingCaller = { accountId: string };

export interface Session {
  accountId: string;
  authMethod: AuthMethod;
  authAt: number;
  tokenHash: string;
}

interface AccountRow {
  id: string;
  email: string | null;
  status: string;
  created_at: number;
  last_biz_change_at: number | null;
  delete_after: number | null;
}

interface DeviceRow {
  device_id: string;
  account_id: string;
  role: 'desktop' | 'mobile';
  platform: string;
  name: string;
  sx: string;
  vx: string;
  registered_at: number;
  state: 'pending' | 'active' | 'suspended' | 'revoked';
  delete_after: number | null;
  revoke_record: string | null;
  last_seen_at: number | null;
}

/** since(ms)부터 계정이 서비스를 쓴 날 수(KST). 쓴 적이 없으면 0 */
export type UsedDays = (accountId: string, since: number) => Promise<number>;

export interface AccountDeps {
  db: Sql;
  mail: MailSender;
  payments: PaymentGateway;
  tokens: TokenIssuer;
  publicOrigin: string;
  billingReturnUrl: string;
  stopHooks?: DeviceStopHook[];
  pairing?: PairingRooms;
  pass?: { provider: PassProvider; ciKey: Buffer };
  billingKeySealKey?: Buffer;
  sms?: SmsSender;
  /** 무료 중에는 카드를 받지 않고 끝나기 7일 전부터 묻는다(ADR-109). 끄면 예전처럼 언제든 받는다 */
  askBeforeFreeEnds?: boolean;
  member?: MemberInfo;
  usedDays?: UsedDays;
  onEvent?: (name: string) => void;
  defer?: (task: () => Promise<void>) => void;
  now?: () => number;
}

const SESSION_PREFIX = 'sxs1.';

/** 옛 계정에 합쳐져 물러난 계정의 신원 머리말. 행은 남기고 목록에는 보이지 않는다. */
export const MERGED = 'merged:';
const CHARGE_ORDER = /^(.+)-([0-9a-z]+)-\d+-.{8}$/;

type HeldPhone = { id: string; status: string; pass_at: number | null; promo_until: number | null };
type PassRow = { txn: string; ci_hmac: string; tag_hash: string | null; name: string | null; phone_sealed: Buffer | null };

const passTagHash = (ciKey: Buffer, tag: string): string => hmacHex(ciKey, 'SAX-pass-install-v1', '\u0000', tag);
const passWindowKey = (ciKey: Buffer, txn: string): string => hmacHex(ciKey, 'SAX-pass-window-v1', '\u0000', txn);

async function mockPassIdentity(q: Sql, ciKey: Buffer, ciName: string, tagHash: string | null): Promise<string | null> {
  if (!tagHash) return null;
  const bound = hmacHex(ciKey, 'SAX-pass-ci-install-v1', '\u0000', ciName, '\u0000', tagHash);
  if (await q.one('SELECT id FROM accounts WHERE pass_ci_hmac = $1', [bound])) return bound;
  const old = await q.one<{ id: string }>('SELECT id FROM accounts WHERE pass_ci_hmac = $1', [ciName]);
  if (old && (await q.one('SELECT 1 FROM unlock_pass_shares WHERE account_id = $1 AND tag_hash = $2', [old.id, tagHash]))) return ciName;
  return bound;
}

export class AccountService {
  readonly db: Sql;
  private readonly d: AccountDeps;
  readonly now: () => number;

  constructor(d: AccountDeps) {
    this.d = d;
    this.db = d.db;
    this.now = d.now ?? Date.now;
    if (d.payments.billing && d.billingKeySealKey?.length !== 32) throw new Error('config_BILLING_KEY_SEAL_KEY');
  }

  /** 거래처에 세금계산서 PDF 메일. 받는 주소와 PDF는 남기지 않는다. 실패는 다시 보내도 되는지만 알려 준다. */
  async sendInvoiceMail(m: InvoiceMail): Promise<void> {
    try {
      await this.d.mail.sendInvoice(m);
    } catch (e) {
      fail((e as { retryable?: unknown } | null)?.retryable === true ? 'account.mail_unavailable' : 'account.mail_rejected');
    }
  }

  /** 의견을 팀 메일로 넘긴다. 글, 사진, 기록은 남기지 않는다. 답장할 수 있게 계정 주소를 같이 적는다. */
  async sendFeedback(accountId: string, m: Omit<FeedbackMail, 'account'>): Promise<void> {
    const account = await this.accountLabel(accountId);
    try {
      await this.d.mail.sendFeedback({ ...m, account });
    } catch (e) {
      fail((e as { retryable?: unknown } | null)?.retryable === true ? 'account.mail_unavailable' : 'account.mail_rejected');
    }
  }

  private async createSession(accountId: string, method: AuthMethod, authAt?: number): Promise<string> {
    const token = SESSION_PREFIX + randomToken();
    const now = this.now();
    await this.db.run('INSERT INTO sessions (token_hash, account_id, auth_method, created_at, auth_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6)', [
      sha256hex(token),
      accountId,
      method,
      now,
      authAt ?? now,
      now + ACCOUNT.sessionTtlMs,
    ]);
    await this.db.run('UPDATE accounts SET last_login_at = $1 WHERE id = $2', [now, accountId]);
    return token;
  }

  async session(authorization: string | undefined): Promise<Session> {
    const m = /^Bearer (sxs1\.[A-Za-z0-9_-]{43})$/.exec(authorization ?? '');
    if (!m) fail('account.unauthorized');
    const tokenHash = sha256hex(m![1]!);
    const row = await this.db.one<{ account_id: string; auth_method: AuthMethod; auth_at: number; expires_at: number; status: string }>(
      'SELECT s.account_id, s.auth_method, s.auth_at, s.expires_at, a.status FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = $1',
      [tokenHash],
    );
    if (!row || Number(row.expires_at) <= this.now() || row.status !== 'active') fail('account.unauthorized');
    return { accountId: row!.account_id, authMethod: row!.auth_method, authAt: Number(row!.auth_at), tokenHash };
  }

  async logout(authorization: string | undefined): Promise<void> {
    const m = /^Bearer (sxs1\.[A-Za-z0-9_-]{43})$/.exec(authorization ?? '');
    if (m) await this.db.run('DELETE FROM sessions WHERE token_hash = $1', [sha256hex(m[1]!)]);
  }

  async revokeAllSessions(accountId: string, keep?: { token: string } | { tokenHash: string }, q: Sql = this.db): Promise<number> {
    if (keep) return q.run('DELETE FROM sessions WHERE account_id = $1 AND token_hash <> $2', [accountId, 'token' in keep ? sha256hex(keep.token) : keep.tokenHash]);
    return q.run('DELETE FROM sessions WHERE account_id = $1', [accountId]);
  }

  async logoutAll(s: Session): Promise<void> {
    await this.revokeAllSessions(s.accountId);
  }

  /** 문자 확인으로 만든 계정을 번호로 찾는 값. 번호 모양이 아니면 null. 번호는 남기지 않는다. */
  phoneIdOf(typed: string): string | null {
    const ci = this.passOrFail().provider.mode === 'sms' ? phoneCi(typed) : null;
    return ci && `phone:${this.ciHash(ci)}`;
  }

  get billingMode(): 'test' | 'live' | null {
    return this.d.payments.billing?.mode ?? null;
  }

  private passOrFail() {
    if (!this.d.pass) fail('request.not_found');
    return this.d.pass!;
  }

  /**
   * PASS 확인을 시작한다(ADR-080 결정 1, 5). passId는 앱만 갖고, 창 주소에는 거래 번호만 실린다.
   * windowKey는 앱이 자기 창에만 쿠키로 싣는다. 그 쿠키가 없는 창은 확인 창을 받지 못하고 결과도 보내지 못한다.
   */
  async startPass(tag?: string): Promise<{ passId: string; url: string; expiresInSec: number; windowKey: string }> {
    const { ciKey } = this.passOrFail();
    const passId = randomToken();
    const txn = randomToken();
    await this.db.run('INSERT INTO pass_checks (id_hash, txn, ci_hmac, verified_at, expires_at, tag_hash) VALUES ($1, $2, NULL, NULL, $3, $4)', [sha256hex(passId), txn, this.now() + PASS.ttlMs, tag ? passTagHash(ciKey, tag) : null]);
    return { passId, url: `${this.d.publicOrigin}/v1/pass/page/${txn}`, expiresInSec: PASS.ttlMs / 1000, windowKey: passWindowKey(ciKey, txn) };
  }

  private passWindowOk(txn: string, windowKey: string): boolean {
    return isPassTxn(txn) && safeEqual(windowKey, passWindowKey(this.passOrFail().ciKey, txn));
  }

  async passPage(txn: string, nonce: string, windowKey: string): Promise<{ status: number; html: string; csp: string }> {
    const { provider } = this.passOrFail();
    if (isPassTxn(txn) && !this.passWindowOk(txn, windowKey)) {
      this.d.onEvent?.('account.pass_window_mismatch');
      return { status: 403, html: passDonePage('failed', nonce), csp: passPageCsp(nonce) };
    }
    const row = isPassTxn(txn) ? await this.db.one<{ verified_at: number | null; expires_at: number; tag_hash: string | null }>('SELECT verified_at, expires_at, tag_hash FROM pass_checks WHERE txn = $1', [txn]) : undefined;
    if (!row || row.verified_at !== null || Number(row.expires_at) <= this.now()) return { status: 404, html: passDonePage('expired', nonce), csp: passPageCsp(nonce) };
    return { status: 200, ...(await provider.page({ txn, returnUrl: this.passReturnUrl(), nonce, ask: await this.asks(row.tag_hash) })) };
  }

  private passReturnUrl(): string {
    return `${this.d.publicOrigin}/v1/pass/return`;
  }

  /** 창이 보낸 폼. 창 키와 열린 거래를 확인한 뒤에만 대행사에 넘긴다(그 전에는 문자도 보내지 않는다). CI는 HMAC만 남기고, 끝난 거래는 바꾸지 않는다. */
  async passReturn(form: Record<string, string>, nonce: string, windowKey: string): Promise<{ status: number; html: string; csp: string }> {
    const { provider } = this.passOrFail();
    const done = (status: number, state: 'done' | 'failed' | 'expired') => ({ status, html: passDonePage(state, nonce), csp: passPageCsp(nonce) });
    const txn = form.txn ?? '';
    if (!isPassTxn(txn)) {
      this.d.onEvent?.('account.pass_result_rejected');
      return done(400, 'failed');
    }
    if (!this.passWindowOk(txn, windowKey)) {
      this.d.onEvent?.('account.pass_window_mismatch');
      return done(403, 'failed');
    }
    const open = async () => {
      const row = await this.db.one<{ verified_at: number | null; expires_at: number }>('SELECT verified_at, expires_at FROM pass_checks WHERE txn = $1', [txn]);
      return !row || Number(row.expires_at) <= this.now() ? 'expired' : row.verified_at !== null ? 'done' : 'open';
    };
    const state = await open();
    if (state !== 'open') return done(state === 'done' ? 200 : 404, state);
    const ask = await this.asks((await this.db.one<{ tag_hash: string | null }>('SELECT tag_hash FROM pass_checks WHERE txn = $1', [txn]))?.tag_hash ?? null);
    const r = await provider.result(form, { txn, returnUrl: this.passReturnUrl(), nonce, ask });
    if (!r) {
      this.d.onEvent?.('account.pass_result_rejected');
      return done(400, 'failed');
    }
    if ('html' in r) return { status: 200, ...r };
    const now = this.now();
    if (await this.verified(txn, r.ci, ask && { name: r.name }, now)) return done(200, 'done');
    const after = await open();
    return done(after === 'done' ? 200 : 404, after === 'done' ? 'done' : 'expired');
  }

  /** 이 설치에서 쓰던 계정이 아직 모으지 않는 회원이면 묻지 않고, 이름이 이미 있으면 번호만 받는다. */
  private async asks(tagHash: string | null): Promise<'phone' | 'name' | null> {
    if (!this.collectsMemberInfo) return null;
    const a = tagHash && (await this.db.one<{ created_at: number; name: string | null }>('SELECT a.created_at, i.name FROM unlock_pass_shares s JOIN accounts a ON a.id = s.account_id LEFT JOIN member_info i ON i.account_id = a.id WHERE s.tag_hash = $1 ORDER BY s.set_at DESC LIMIT 1', [tagHash]));
    if (a && !this.d.member!.covers(Number(a.created_at), this.now())) return null;
    return a && a.name ? 'phone' : 'name';
  }

  private async verified(txn: string, ci: string, agreed: { name?: string | undefined } | null, now: number): Promise<boolean> {
    const phone = agreed && this.collectsMemberInfo && ci.startsWith('phone:') ? this.d.member!.seal(txn, ci.slice(6)) : null;
    const n = await this.db.run('UPDATE pass_checks SET ci_hmac = $1, verified_at = $2, name = $4, phone_sealed = $5 WHERE txn = $3 AND verified_at IS NULL AND expires_at > $2', [this.ciHash(ci), now, txn, phone && (agreed?.name ?? null), phone]);
    if (n) this.d.onEvent?.('account.pass_verified');
    return n === 1;
  }

  /** 사이트 가입 화면의 문자 확인. 창 키 쿠키와 열린 거래를 확인한 뒤에만 문자 대행에 넘긴다. */
  private async smsForWeb(txn: string, windowKey: string): Promise<SmsPassProvider> {
    const { provider } = this.passOrFail();
    if (provider.mode !== 'sms') fail('request.not_found');
    if (!this.passWindowOk(txn, windowKey)) {
      this.d.onEvent?.('account.pass_window_mismatch');
      fail('account.unauthorized');
    }
    const row = await this.db.one<{ verified_at: number | null; expires_at: number }>('SELECT verified_at, expires_at FROM pass_checks WHERE txn = $1', [txn]);
    if (!row || row.verified_at !== null || Number(row.expires_at) <= this.now()) fail('account.unauthorized');
    return provider as SmsPassProvider;
  }

  async passWebSend(txn: string, windowKey: string, phone: string): Promise<{ phone: string; st: string; exp: string } | { warn: string }> {
    const r = await (await this.smsForWeb(txn, windowKey)).sendCode(txn, phone);
    return 'warn' in r ? { warn: r.warn } : r;
  }

  async passWebVerify(txn: string, windowKey: string, f: { phone: string; code: string; st: string; exp: string; name?: string }): Promise<{ warn?: string; again?: boolean }> {
    const r = await (await this.smsForWeb(txn, windowKey)).checkCode(txn, f);
    if (!r) fail('request.param_rejected');
    if (!('ci' in r!)) return r!;
    const name = f.name?.normalize('NFC').trim();
    if (name !== undefined && !MEMBER_NAME.test(name)) fail('request.param_rejected');
    if (!(await this.verified(txn, r.ci, name === undefined ? null : { name }, this.now()))) fail('account.unauthorized');
    return {};
  }

  async passWebId(txn: string, windowKey: string, f: { id: string; password: string }): Promise<{ warn?: string }> {
    const r = (await this.smsForWeb(txn, windowKey)).checkReviewLogin(f.id, f.password);
    if (!r) fail('request.not_found');
    if ('warn' in r!) return r;
    if (!(await this.verified(txn, r!.ci, null, this.now()))) fail('account.unauthorized');
    return {};
  }

  private ciHash(ci: string): string {
    return hmacHex(this.passOrFail().ciKey, 'SAX-pass-ci-v1', '\u0000', ci);
  }

  /**
   * 문자 확인 신원 "phone:" + HMAC(번호). 그 번호로 확인한 계정이 없으면 이 설치가 조각을 맡긴 옛 모의 PASS 계정을 한 번만 이 번호로 옮긴다(ADR-080 개정 2026-12-21).
   * 운영자가 번호로 더해 두기만 한 계정은 아직 아무도 쓰지 않은 것이라, 그 이름과 프로모션을 옛 계정에 옮기고 물러난다(ADR-102 결정 7).
   */
  private async phoneIdentity(q: Sql, ciHmac: string, tagHash: string | null): Promise<string> {
    const ci = `phone:${ciHmac}`;
    const held = await q.one<HeldPhone>(`SELECT id, status, pass_at, promo_until FROM accounts WHERE pass_ci_hmac = $1${q.forUpdate}`, [ci]);
    if (!tagHash || (held && held.pass_at !== null) || ciHmac === this.ciHash(REVIEW_CI)) return ci;
    const old = await q.one<{ id: string }>(
      "SELECT a.id FROM unlock_pass_shares s JOIN accounts a ON a.id = s.account_id WHERE s.tag_hash = $1 AND a.status = 'active' AND a.pass_ci_hmac NOT LIKE 'phone:%' ORDER BY s.set_at DESC LIMIT 1",
      [tagHash],
    );
    if (!old) return ci;
    if (held) await this.retire(q, held, old.id);
    await q.run('UPDATE accounts SET pass_ci_hmac = $1 WHERE id = $2', [ci, old.id]);
    this.d.onEvent?.('account.pass_phone_linked');
    return ci;
  }

  /** 번호를 넘겨주고 물러난다. 아무도 쓰지 않은 계정이면 운영자가 준 이름과 프로모션도 넘긴다. */
  private async retire(q: Sql, held: HeldPhone, into: string): Promise<void> {
    await q.run("UPDATE accounts SET status = 'frozen', pass_ci_hmac = $2 WHERE id = $1", [held.id, `${MERGED}${held.id}`]);
    if (held.status === 'active' && held.pass_at === null) {
      await this.saveMember(q, into, { name: (await q.one<{ name: string | null }>('SELECT name FROM member_info WHERE account_id = $1', [held.id]))?.name });
      if (held.promo_until !== null) await this.setPromo(q, into, Number(held.promo_until));
    }
    await q.run('DELETE FROM member_info WHERE account_id = $1', [held.id]);
    await q.run('DELETE FROM member_businesses WHERE account_id = $1', [held.id]);
  }

  /** 준 것만 적고 나머지는 그대로 둔다. */
  async saveMember(q: Sql, accountId: string, o: { name?: string | null | undefined; phone?: string }): Promise<void> {
    if (!o.name && !o.phone) return;
    await q.run('INSERT INTO member_info (account_id, name, phone_sealed) VALUES ($1, $2, $3) ON CONFLICT (account_id) DO UPDATE SET name = COALESCE(excluded.name, member_info.name), phone_sealed = COALESCE(excluded.phone_sealed, member_info.phone_sealed)', [
      accountId,
      o.name ?? null,
      o.phone ? this.d.member!.seal(accountId, o.phone) : null,
    ]);
    if (o.phone) await q.run('INSERT INTO consents (account_id, version, at) VALUES ($1, $2, $3) ON CONFLICT (account_id, version) DO NOTHING', [accountId, MEMBER.consent, this.now()]);
  }

  /** 지금 회원 정보를 모으는지(ADR-108) */
  get collectsMemberInfo(): boolean {
    return this.d.member?.on(this.now()) ?? false;
  }

  /** 회원의 이름과 번호. 모으지 않거나 아직 받은 번호가 없으면 null. */
  async contactOf(accountId: string): Promise<{ name: string | null; phone: string } | null> {
    if (!this.collectsMemberInfo) return null;
    const row = await this.db.one<{ name: string | null; phone_sealed: Buffer | null }>('SELECT name, phone_sealed FROM member_info WHERE account_id = $1', [accountId]);
    const phone = this.openPhone(accountId, row?.phone_sealed ?? null);
    return phone === null ? null : { name: row!.name, phone };
  }

  openPhone(accountId: string, sealed: Buffer | null): string | null {
    if (!sealed || !this.d.member) return null;
    const phone = this.d.member.open(accountId, sealed);
    if (phone === null) this.d.onEvent?.('account.member_phone_unsealable');
    return phone;
  }

  /** PC에 등록한 사업자번호. 보기만 하는 값이라 결제나 권한에 쓰지 않는다. */
  async addBusiness(accountId: string, regNo: string): Promise<void> {
    if (!(await this.collectsBusiness(accountId))) return;
    await this.db.run('INSERT INTO member_businesses (account_id, reg_no, added_at) VALUES ($1, $2, $3) ON CONFLICT (account_id, reg_no) DO NOTHING', [accountId, regNo, this.now()]);
  }

  async collectsBusiness(accountId: string): Promise<boolean> {
    return this.d.member?.covers(Number((await this.account(accountId)).created_at), this.now()) ?? false;
  }

  /** 새 계정. 1년 안에 떠난 번호면 체험은 처음 가입한 날부터 센다. */
  async openAccount(q: Sql, ci: string, passAt: number | null): Promise<{ id: string; created: boolean }> {
    const now = this.now();
    const left = await q.one<{ joined_at: number }>('SELECT joined_at FROM left_phones WHERE ci_hmac = $1 AND until > $2', [ci, now]);
    const id = randomUUID();
    const created = (await q.run("INSERT INTO accounts (id, email, status, created_at, pass_ci_hmac, pass_at, trial_until) VALUES ($1, NULL, 'active', $2, $3, $4, $5) ON CONFLICT (pass_ci_hmac) DO NOTHING", [id, now, ci, passAt, left ? trialEnd(Number(left.joined_at)) : null])) === 1;
    return created ? { id, created } : { id: (await q.one<{ id: string }>('SELECT id FROM accounts WHERE pass_ci_hmac = $1', [ci]))!.id, created };
  }

  private async leavePhone(q: Sql, a: { pass_ci_hmac: string | null; pass_at: number | null; created_at: number }): Promise<void> {
    if (!this.collectsMemberInfo || a.pass_at === null || !a.pass_ci_hmac?.startsWith('phone:')) return;
    await q.run('INSERT INTO left_phones (ci_hmac, joined_at, until) VALUES ($1, $2, $3) ON CONFLICT (ci_hmac) DO UPDATE SET until = excluded.until', [a.pass_ci_hmac, Number(a.created_at), this.now() + MEMBER.leftPhoneKeepMs]);
  }

  /** 회원 정보를 지운다. 결제한 회원 것은 따로 떼어 마지막 결제 5년까지 둔다. */
  private async forgetMember(q: Sql, accountId: string): Promise<void> {
    const info = await q.one<{ name: string | null; phone_sealed: Buffer | null }>('SELECT name, phone_sealed FROM member_info WHERE account_id = $1', [accountId]);
    const nos = await q.all<{ reg_no: string }>('SELECT reg_no FROM member_businesses WHERE account_id = $1 ORDER BY added_at, reg_no', [accountId]);
    if (!info && !nos.length) return;
    const paid = await q.one<{ at: number | null }>("SELECT MAX(at) AS at FROM payments WHERE account_id = $1 AND mode = 'live' AND status IN ('charging', 'paid', 'refunding', 'refunded')", [accountId]);
    if (this.collectsMemberInfo && paid?.at != null) {
      const until = new Date(Number(paid.at));
      until.setUTCFullYear(until.getUTCFullYear() + MEMBER.payerKeepYears);
      await q.run('INSERT INTO payer_archive (account_id, name, phone_sealed, reg_nos, until) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (account_id) DO UPDATE SET name = COALESCE(excluded.name, payer_archive.name), phone_sealed = COALESCE(excluded.phone_sealed, payer_archive.phone_sealed), reg_nos = COALESCE(excluded.reg_nos, payer_archive.reg_nos), until = excluded.until', [
        accountId,
        info?.name ?? null,
        info?.phone_sealed ?? null,
        nos.map((n) => n.reg_no).join(',') || null,
        until.getTime(),
      ]);
    }
    await q.run('DELETE FROM member_info WHERE account_id = $1', [accountId]);
    await q.run('DELETE FROM member_businesses WHERE account_id = $1', [accountId]);
  }

  /** 새 번호로 문자 확인을 끝낸 계정이 그 번호로 이어진다(ADR-108). 로그인 세션은 모두 끊는다. */
  async changePhone(accountId: string, passId: string): Promise<void> {
    if (this.passOrFail().provider.mode !== 'sms') fail('request.not_found');
    const out = await this.db.tx(async (q) => {
      const row = await this.takePass(q, passId);
      if (typeof row === 'string') return row;
      const phone = this.checkedPhone(row);
      const moved = await this.movePhone(q, accountId, `phone:${row.ci_hmac}`, phone);
      const { created_at } = (await q.one<{ created_at: number }>('SELECT created_at FROM accounts WHERE id = $1', [accountId]))!;
      if (moved === 'moved' && phone && this.d.member!.covers(Number(created_at), this.now())) await this.saveMember(q, accountId, { phone });
      return moved;
    });
    if (out === 'invalid') fail('account.unauthorized');
    if (out === 'pending') fail('account.pass_pending');
    if (out === 'taken') fail('account.phone_taken');
    this.d.onEvent?.('account.phone_changed');
  }

  /** 계정의 번호를 바꾼다. 이미 받아 둔 번호만 새 번호로 고치고, 동의 없이 새로 남기지 않는다. 그 번호의 계정을 이미 쓰고 있으면 'taken', 가입만 하고 쓰지 않았으면 그 계정이 물러난다. */
  async movePhone(q: Sql, accountId: string, ci: string, phone: string | null): Promise<'moved' | 'taken'> {
    const me = await q.one<{ status: string; pass_ci_hmac: string | null; pass_at: number | null; created_at: number }>(`SELECT status, pass_ci_hmac, pass_at, created_at FROM accounts WHERE id = $1${q.forUpdate}`, [accountId]);
    if (me?.status !== 'active') return fail('request.not_found');
    if (me.pass_ci_hmac !== ci) {
      const held = await q.one<HeldPhone & { used: number }>(
        `SELECT id, status, pass_at, promo_until,
          CASE WHEN EXISTS (SELECT 1 FROM devices d WHERE d.account_id = accounts.id AND d.state <> 'revoked') OR EXISTS (SELECT 1 FROM payments p WHERE p.account_id = accounts.id)
            OR EXISTS (SELECT 1 FROM subscriptions s WHERE s.account_id = accounts.id AND (s.status IN ('active', 'past_due') OR s.billing_key_sealed IS NOT NULL)) THEN 1 ELSE 0 END AS used
          FROM accounts WHERE pass_ci_hmac = $1${q.forUpdate}`,
        [ci],
      );
      if (held && (held.status !== 'active' || Number(held.used))) return 'taken';
      if (held) await this.retire(q, held, accountId);
      await this.leavePhone(q, me);
      await q.run('UPDATE accounts SET pass_ci_hmac = $2 WHERE id = $1', [accountId, ci]);
      await this.revokeAllSessions(accountId, undefined, q);
    }
    await q.run('UPDATE member_info SET phone_sealed = $2 WHERE account_id = $1 AND phone_sealed IS NOT NULL', [accountId, (phone && this.d.member?.seal(accountId, phone)) || null]);
    return 'moved';
  }

  private checkedPhone(row: PassRow): string | null {
    return row.phone_sealed && (this.d.member?.open(row.txn, row.phone_sealed) ?? null);
  }

  /** 끝난 확인을 한 번만 꺼내 쓴다. */
  private async takePass(q: Sql, passId: string): Promise<PassRow | 'invalid' | 'pending'> {
    const h = sha256hex(passId);
    const row = await q.one<PassRow & { expires_at: number }>(`SELECT txn, ci_hmac, tag_hash, name, phone_sealed, expires_at FROM pass_checks WHERE id_hash = $1${q.forUpdate}`, [h]);
    if (row && Number(row.expires_at) > this.now() && !row.ci_hmac) return 'pending';
    if (row) await q.run('DELETE FROM pass_checks WHERE id_hash = $1', [h]);
    return row && Number(row.expires_at) > this.now() ? row : 'invalid';
  }

  /**
   * 끝난 PASS 확인으로 로그인한다. 같은 CI의 계정이 없으면 만든다(계정은 CI마다 하나).
   * 확인은 한 번만 쓴다. 아직 끝나지 않았으면 account.pass_pending. loginOnly면 가입을 마친 계정이 없을 때 만들지 않고 request.not_found.
   */
  async redeemPass(passId: string, loginOnly = false): Promise<{ session: string; accountId: string; created: boolean }> {
    const { provider, ciKey } = this.passOrFail();
    const now = this.now();
    const out = await this.db.tx(async (q) => {
      const row = await this.takePass(q, passId);
      if (typeof row === 'string') return row;
      const ci = provider.mode === 'mock' ? await mockPassIdentity(q, ciKey, row.ci_hmac, row.tag_hash) : provider.mode === 'sms' ? await this.phoneIdentity(q, row.ci_hmac, row.tag_hash) : row.ci_hmac;
      if (!ci) return 'unbound' as const;
      if (loginOnly && !(await q.one('SELECT 1 FROM accounts WHERE pass_ci_hmac = $1 AND pass_at IS NOT NULL', [ci]))) return 'unknown' as const;
      const { id, created } = await this.openAccount(q, ci, now);
      if (!created) await q.run('UPDATE accounts SET pass_at = $1 WHERE id = $2', [now, id]);
      const acc = (await q.one<{ status: string; created_at: number }>('SELECT status, created_at FROM accounts WHERE id = $1', [id]))!;
      const phone = this.checkedPhone(row);
      if (phone && acc.status === 'active' && this.d.member!.covers(Number(acc.created_at), now)) await this.saveMember(q, id, { name: row.name, phone });
      return { id, status: acc.status, created };
    });
    if (out === 'invalid') fail('account.unauthorized');
    if (out === 'pending') fail('account.pass_pending');
    if (out === 'unknown') fail('request.not_found');
    if (out === 'unbound') {
      this.d.onEvent?.('account.pass_install_missing');
      fail('account.unauthorized');
    }
    const acc = out as { id: string; status: string; created: boolean };
    if (acc.status !== 'active') fail('account.unauthorized');
    this.d.onEvent?.(acc.created ? 'account.pass_signup' : 'account.pass_login');
    return { session: await this.createSession(acc.id, 'pass'), accountId: acc.id, created: acc.created };
  }

  /** PIN을 잊었을 때 쓰는 조각 Sp를 맡긴다(ADR-080 결정 5). 그 PC만, 열릴 때마다 금고가 새 조각으로 바꾼다. */
  async putPassShare(requester: { accountId: string; deviceId: string }, sp: string, tag?: string): Promise<void> {
    if (!fromB64(sp, 32)) fail('request.param_rejected');
    const tagHash = tag && this.d.pass ? passTagHash(this.d.pass.ciKey, tag) : null;
    await this.db.tx(async (q) => {
      await this.requireActiveDesktop(q, requester);
      await q.run('DELETE FROM unlock_pass_shares WHERE device_id = $1', [requester.deviceId]);
      await q.run('INSERT INTO unlock_pass_shares (device_id, account_id, sp, set_at, tag_hash) VALUES ($1, $2, $3, $4, $5)', [requester.deviceId, requester.accountId, sp, this.now(), tagHash]);
    });
    this.d.onEvent?.('account.pass_share_stored');
  }

  async deletePassShare(requester: { accountId: string; deviceId: string }): Promise<void> {
    await this.db.run('DELETE FROM unlock_pass_shares WHERE device_id = $1 AND account_id = $2', [requester.deviceId, requester.accountId]);
  }

  /**
   * 방금 PASS로 받은 세션으로 그 PC의 Sp를 내준다. 요청은 그 PC의 기기 키(DPoP)로만 오고, 세션은 같은 계정의 PASS 세션이며 한 번 쓰면 지운다.
   * Sp는 요청에 실린 한 번용 공개키 Tx로 봉인한다(HPKE Base, info UNLOCK_PASS_INFO, aad unlockPassAad).
   */
  async unlockPassByLogin(requester: { accountId: string; deviceId: string }, session: string, txPub: string): Promise<{ enc: string; ct: string }> {
    const tx = fromB64(txPub, 32);
    if (!tx) fail('request.param_rejected');
    await this.requireActiveDesktop(this.db, requester);
    const h = sha256hex(session);
    const outcome = await this.db.tx(async (q) => {
      const row = await q.one<{ account_id: string; auth_method: AuthMethod; auth_at: number }>(`SELECT account_id, auth_method, auth_at FROM sessions WHERE token_hash = $1${q.forUpdate}`, [h]);
      if (!row || row.account_id !== requester.accountId || row.auth_method !== 'pass' || Number(row.auth_at) + PASS.unlockFreshMs <= this.now()) return 'stale' as const;
      await q.run('DELETE FROM sessions WHERE token_hash = $1', [h]);
      const share = await q.one<{ sp: string }>('SELECT sp FROM unlock_pass_shares WHERE device_id = $1 AND account_id = $2', [requester.deviceId, requester.accountId]);
      return share ? share.sp : ('off' as const);
    });
    if (outcome === 'stale') fail('account.unauthorized');
    if (outcome === 'off') fail('account.unlock_pass_off');
    const sp = fromB64(outcome, 32)!;
    try {
      const out = hpkeSeal(tx!, Buffer.from(UNLOCK_PASS_INFO), unlockPassAad(requester.deviceId, tx!), sp);
      this.d.onEvent?.('account.unlock_pass_ok');
      return { enc: out.enc.toString('base64'), ct: out.ct.toString('base64') };
    } finally {
      sp.fill(0);
    }
  }

  private async accountLabel(id: string): Promise<string> {
    return (await this.account(id)).email ?? id;
  }

  private async account(id: string): Promise<AccountRow> {
    const a = await this.db.one<AccountRow>('SELECT * FROM accounts WHERE id = $1', [id]);
    if (!a) fail('account.unauthorized');
    return a!;
  }

  async me(s: Session): Promise<Record<string, unknown>> {
    const a = await this.account(s.accountId);
    const slots = await this.db.all<{ biz_hmac: string | null }>('SELECT biz_hmac FROM profile_slots WHERE account_id = $1', [a.id]);
    const sub = await this.db.one<{ plan: string; status: string; renew_at: number | null }>('SELECT plan, status, renew_at FROM subscriptions WHERE account_id = $1', [a.id]);
    const consents = await this.db.all<{ version: string }>('SELECT version FROM consents WHERE account_id = $1 ORDER BY version', [a.id]);
    return {
      email: a.email,
      status: a.status,
      slotsUsed: slots.length,
      hasBizProfile: slots.some((x) => !!x.biz_hmac),
      subscription: sub ? { plan: sub.plan, status: sub.status, renewAt: sub.renew_at, amountKrw: PLAN.amountKrw } : null,
      consents: consents.map((c) => c.version),
      entitlement: await this.entitlement(a.id),
      authMethod: s.authMethod,
      // 비밀번호는 없어졌다(ADR-061 결정 1). 0.1.40 이하 PC 앱이 이 두 칸의 모양을 검사하므로 고정값으로 남긴다.
      hasPassword: false,
      reauthUntil: null,
      deleteAfter: a.delete_after == null ? null : Number(a.delete_after),
    };
  }

  async accountDeletion(accountId: string): Promise<{ deleteAfter: number | null }> {
    const a = await this.account(accountId);
    return { deleteAfter: a.delete_after == null ? null : Number(a.delete_after) };
  }

  async requestAccountDelete(accountId: string): Promise<{ deleteAfter: number }> {
    const sub = await this.db.one<{ pg_customer_ref: string; status: string }>('SELECT pg_customer_ref, status FROM subscriptions WHERE account_id = $1', [accountId]);
    if (sub && sub.status !== 'canceled') await this.d.payments.cancel(sub.pg_customer_ref);
    const after = await this.db.tx(async (q) => {
      await q.one(`SELECT id FROM accounts WHERE id = $1${q.forUpdate}`, [accountId]);
      await q.run("UPDATE subscriptions SET status = 'canceled', billing_key_sealed = NULL, next_charge_at = NULL WHERE account_id = $1", [accountId]);
      const at = this.now() + ACCOUNT.deleteGraceDays * MS.D;
      return (await q.run('UPDATE accounts SET delete_after = $1 WHERE id = $2 AND delete_after IS NULL', [at, accountId])) ? at : null;
    });
    if (after === null) {
      const a = await this.account(accountId);
      return { deleteAfter: Number(a.delete_after) };
    }
    await this.notify(accountId, 'account_delete_pending');
    return { deleteAfter: after };
  }

  async cancelAccountDelete(accountId: string): Promise<void> {
    const n = await this.db.run('UPDATE accounts SET delete_after = NULL WHERE id = $1 AND delete_after IS NOT NULL', [accountId]);
    if (!n) fail('account.not_pending');
  }

  async consent(s: Session, version: string): Promise<void> {
    await this.db.run('INSERT INTO consents (account_id, version, at) VALUES ($1, $2, $3) ON CONFLICT (account_id, version) DO NOTHING', [s.accountId, version, this.now()]);
  }

  private async enqueueNotice(q: Sql, accountId: string, kind: NoticeKind, now: number): Promise<void> {
    await q.run('INSERT INTO notice_outbox (id, account_id, kind, created_at, attempts, next_at) VALUES ($1, $2, $3, $4, 0, $4)', [randomToken(), accountId, kind, now]);
  }

  private later(task: () => Promise<unknown>, failEvent: string): void {
    const run = () => task().then(
      () => undefined,
      () => this.d.onEvent?.(failEvent),
    );
    if (this.d.defer) this.d.defer(run);
    else void run();
  }

  private kickNotices(): void {
    this.later(() => this.drainNotices(), 'account.notice_drain_failed');
  }

  private async noticeSms(accountId: string, kind: NoticeKind, now: number): Promise<{ to: string; text: string } | 'stale' | null> {
    if (!this.d.sms || (kind !== 'payment_failed' && kind !== 'subscription_ended' && kind !== 'free_ending')) return null;
    const to = (await this.contactOf(accountId))?.phone;
    if (!to) return null;
    const sub = await this.db.one<{ status: string; next_charge_at: number | null }>('SELECT status, next_charge_at FROM subscriptions WHERE account_id = $1', [accountId]);
    if (kind === 'payment_failed') return sub?.status === 'past_due' ? { to, text: NOTICE_SMS.payment_failed(kstDay(Number(sub.next_charge_at)) === kstDay(now) ? '오늘' : '내일') } : 'stale';
    if (sub?.status === 'active' || sub?.status === 'past_due') return 'stale';
    if (kind === 'subscription_ended') return { to, text: NOTICE_SMS.subscription_ended };
    const ent = await this.entitlement(accountId);
    const a = await this.db.one<{ status: string }>('SELECT status FROM accounts WHERE id = $1', [accountId]);
    return ent.state === 'trial' && a?.status === 'active' ? { to, text: NOTICE_SMS.free_ending(ent.until!) } : 'stale';
  }

  /** 무료가 7일 안에 끝나는데 이어 쓰기로 하지 않은 회원에게 끝나는 날마다 한 번 알린다. */
  async noticeFreeEnding(): Promise<void> {
    const now = this.now();
    if (!this.d.askBeforeFreeEnds || !this.d.sms || smsOpensAt(now) > now) return;
    const near = await this.db.all<{ id: string; free_notice_until: number | null }>(
      `SELECT a.id, a.free_notice_until FROM accounts a LEFT JOIN subscriptions s ON s.account_id = a.id WHERE a.status = 'active' AND a.delete_after IS NULL AND (s.status IS NULL OR s.status NOT IN ('active', 'past_due')) AND ((${trialSql(this.db.dialect)} > $1 AND ${trialSql(this.db.dialect)} <= $2) OR (a.promo_until > $1 AND a.promo_until <= $2))`,
      [now, now + BILLING.askBeforeMs],
    );
    for (const a of near) {
      const ent = await this.entitlement(a.id);
      if (ent.state !== 'trial' || !this.cardOpen(ent) || Number(a.free_notice_until) === ent.until || !(await this.contactOf(a.id))) continue;
      await this.db.tx(async (q) => {
        if (await q.run('UPDATE accounts SET free_notice_until = $2 WHERE id = $1 AND (free_notice_until IS NULL OR free_notice_until <> $2)', [a.id, ent.until])) await this.enqueueNotice(q, a.id, 'free_ending', now);
      });
    }
  }

  async drainNotices(until = Infinity, limit: number = NOTICE.batch): Promise<{ sent: number; failed: number }> {
    const now = this.now();
    const due = await this.db.all<{ id: string; account_id: string; kind: NoticeKind; attempts: number; next_at: number }>(
      'SELECT id, account_id, kind, attempts, next_at FROM notice_outbox WHERE next_at <= $1 ORDER BY next_at, id LIMIT $2',
      [now, limit],
    );
    let sent = 0;
    let failed = 0;
    for (const r of due) {
      if (this.now() >= until) break;
      const claimed = await this.db.run('UPDATE notice_outbox SET next_at = $1 WHERE id = $2 AND next_at = $3', [now + NOTICE.leaseMs, r.id, r.next_at]);
      if (!claimed) continue;
      const a = await this.db.one<{ email: string | null }>('SELECT email FROM accounts WHERE id = $1', [r.account_id]);
      const sms = await this.noticeSms(r.account_id, r.kind, now);
      const opensAt = smsOpensAt(now);
      if (sms && sms !== 'stale' && opensAt > now) {
        await this.db.run('UPDATE notice_outbox SET next_at = $1 WHERE id = $2', [opensAt, r.id]);
        continue;
      }
      const kind = r.kind;
      const sending = sms === 'stale' ? null : sms ? this.d.sms!.send(sms.to, sms.text) : a?.email && kind !== 'free_ending' ? this.d.mail.sendNotice(a.email, kind) : null;
      const res = !sending ? 'ok' : await sending.then(() => 'ok' as const, (e: unknown) => ((e as { retryable?: unknown } | null)?.retryable === false ? ('final' as const) : ('retry' as const)));
      if (res === 'ok') {
        await this.db.run('DELETE FROM notice_outbox WHERE id = $1', [r.id]);
        if (sending) {
          sent++;
          this.d.onEvent?.(`account.notice_sent.${r.kind}`);
        }
      } else {
        failed++;
        const attempts = Number(r.attempts) + 1;
        if (res === 'final' || attempts >= NOTICE.maxAttempts) {
          await this.db.run('DELETE FROM notice_outbox WHERE id = $1', [r.id]);
          this.d.onEvent?.(`account.notice_dropped.${r.kind}`);
        } else {
          const wait = Math.min(NOTICE.retryBaseMs * 2 ** (attempts - 1), NOTICE.retryMaxMs);
          await this.db.run('UPDATE notice_outbox SET attempts = $1, next_at = $2 WHERE id = $3', [attempts, now + wait, r.id]);
          this.d.onEvent?.(`account.notice_retry.${r.kind}`);
        }
      }
    }
    return { sent, failed };
  }

  private async notify(accountId: string, kind: MailNoticeKind): Promise<void> {
    const a = await this.db.one<{ email: string | null }>('SELECT email FROM accounts WHERE id = $1', [accountId]);
    if (a?.email) await this.d.mail.sendNotice(a.email, kind);
  }

  async checkout(s: BillingCaller): Promise<{ checkoutUrl: string }> {
    const ref = await this.db.tx(async (q) => {
      await q.one(`SELECT id FROM accounts WHERE id = $1${q.forUpdate}`, [s.accountId]);
      const sub = await q.one<{ status: string; pg_customer_ref: string; renew_at: number | null; last_payment_key: string | null }>(`SELECT status, pg_customer_ref, renew_at, last_payment_key FROM subscriptions WHERE account_id = $1${q.forUpdate}`, [s.accountId]);
      if (sub?.status === 'active') fail('request.param_rejected');
      if (sub && sub.status !== 'canceled') return sub.pg_customer_ref;
      const next = `cus_${randomToken(18)}`;
      const paidUntil = sub?.last_payment_key && Number(sub.renew_at ?? 0) > this.now() ? Number(sub.renew_at) : null;
      if (sub) await q.run("UPDATE subscriptions SET status = 'pending', renew_at = $3, pg_event_at = NULL, pg_customer_ref = $1 WHERE account_id = $2", [next, s.accountId, paidUntil]);
      else await q.run("INSERT INTO subscriptions (account_id, plan, status, period, renew_at, pg_customer_ref) VALUES ($1, 'standard', 'pending', 'month', NULL, $2)", [s.accountId, next]);
      return next;
    });
    return this.d.payments.createCheckout({ pgCustomerRef: ref, plan: PLAN, returnUrl: this.d.billingReturnUrl });
  }

  async paymentWebhook(raw: Buffer, headers: Record<string, string | string[] | undefined>): Promise<void> {
    const e: PaymentEvent | null = this.d.payments.verifyWebhook(raw, headers);
    if (!e) fail('account.billing_signature_invalid');
    const ev = e!;
    const newer = '(pg_event_at IS NULL OR pg_event_at < $2)';
    if (ev.type === 'subscription.activated' || ev.type === 'subscription.renewed')
      await this.db.run(`UPDATE subscriptions SET status = 'active', renew_at = $3, pg_event_at = $2 WHERE pg_customer_ref = $1 AND status <> 'canceled' AND ${newer}`, [ev.pgCustomerRef, ev.at, ev.renewAt]);
    else if (ev.type === 'payment.failed') await this.db.run(`UPDATE subscriptions SET status = 'past_due', pg_event_at = $2 WHERE pg_customer_ref = $1 AND status = 'active' AND ${newer}`, [ev.pgCustomerRef, ev.at]);
    else await this.db.run("UPDATE subscriptions SET status = 'canceled', pg_event_at = CASE WHEN pg_event_at IS NULL OR pg_event_at < $2 THEN $2 ELSE pg_event_at END WHERE pg_customer_ref = $1", [ev.pgCustomerRef, ev.at]);
  }

  /** 지금 카드를 받는지. 무료가 7일 넘게 남았으면 받지 않는다. */
  private cardOpen(ent: { state: string; until: number | null }): boolean {
    return !this.d.askBeforeFreeEnds || ent.state !== 'trial' || ent.until! - this.now() <= BILLING.askBeforeMs;
  }

  private tooEarlyPage(until: number, nonce: string): { status: number; html: string } {
    return { status: 200, html: this.resultPage(`${kstDateLabel(until)}까지 무료예요`, `카드는 ${kstDateLabel(until - BILLING.askBeforeMs)}부터 등록할 수 있어요.`, nonce) };
  }

  async billingCardPage(ref: string, nonce: string): Promise<{ status: number; html: string }> {
    const b = this.billingOrFail();
    const expired = () => ({ status: 404, html: this.resultPage('결제 창이 만료됐어요', '앱에서 [계속 쓰기]를 다시 눌러 주세요.', nonce) });
    const before = REF_RE.test(ref) ? await this.cardSub(ref) : undefined;
    if (!before || (before.status !== 'pending' && before.status !== 'past_due')) return expired();
    if (!(await this.settleCharges(before.account_id))) return this.chargeOpenPage(nonce);
    const sub = await this.cardSub(ref);
    if (!sub || sub.status === 'canceled') return expired();
    if (sub.status === 'active') return this.subscribedPage(nonce);
    const base = `${this.d.publicOrigin}/v1/billing/card`;
    const ent = sub.status === 'pending' ? await this.entitlement(sub.account_id) : null;
    if (ent && !this.cardOpen(ent)) return this.tooEarlyPage(ent.until!, nonce);
    const start = this.d.askBeforeFreeEnds ? { firstChargeAt: ent?.until ?? null, billDay: ent ? kstDate(ent.until ?? this.now()) : Number(sub.bill_day ?? kstDate(Number(sub.renew_at))) } : undefined;
    const trialEndsAt = ent?.state === 'trial' && ent.until !== null ? ent.until : undefined;
    return { status: 200, html: b.cardPage({ customerKey: ref, successUrl: `${base}/success`, failUrl: `${base}/fail`, amountKrw: PLAN.amountKrw, nonce, ...(trialEndsAt ? { trialEndsAt } : {}), ...(start ? { start } : {}) }) };
  }

  async billingCardSuccess(customerKey: string, authKey: string, nonce: string): Promise<{ status: number; html: string }> {
    const b = this.billingOrFail();
    const bad = () => ({ status: 400, html: this.resultPage('카드를 등록하지 못했어요', `앱에서 [계속 쓰기]를 다시 눌러 주세요.`, nonce) });
    if (!REF_RE.test(customerKey) || !/^[A-Za-z0-9_=.-]{1,300}$/.test(authKey)) return bad();
    const before = await this.cardSub(customerKey);
    if (!before || before.status === 'canceled') return bad();
    if (!(await this.settleCharges(before.account_id))) return this.chargeOpenPage(nonce);
    const sub = await this.cardSub(customerKey);
    if (!sub || sub.status === 'canceled') return bad();
    if (sub.status === 'active') return this.subscribedPage(nonce);
    const now = this.now();
    const ent = sub.status === 'pending' ? await this.entitlement(sub.account_id) : null;
    if (ent && !this.cardOpen(ent)) return this.tooEarlyPage(ent.until!, nonce);
    const key = await b.issueBillingKey({ authKey, customerKey });
    if (!key) return bad();
    const saved = await this.db.tx(async (q) => {
      await q.one(`SELECT id FROM accounts WHERE id = $1${q.forUpdate}`, [sub.account_id]);
      const s = await q.one<{ status: string }>(`SELECT status FROM subscriptions WHERE pg_customer_ref = $1${q.forUpdate}`, [customerKey]);
      if (s?.status !== sub.status) return 'changed' as const;
      if (await this.chargeOpen(q, sub.account_id)) return 'open' as const;
      const { state, until } = s.status === 'pending' ? await this.entitlement(sub.account_id, q) : { state: 'none', until: null };
      await q.run("UPDATE subscriptions SET billing_key_sealed = $2, charge_attempts = 0, next_charge_at = NULL, renew_at = CASE WHEN status = 'pending' THEN $3 ELSE renew_at END, bill_day = CASE WHEN status = 'pending' THEN $5 ELSE bill_day END, card_at = $6, status = $4 WHERE pg_customer_ref = $1", [
        customerKey,
        sealAead(this.d.billingKeySealKey!, bkAad(customerKey), Buffer.from(key.billingKey, 'utf8')),
        until ?? now,
        until === null ? s.status : 'active',
        kstDate(until ?? now),
        now,
      ]);
      if (until !== null) await q.run('UPDATE accounts SET delete_after = NULL WHERE id = $1 AND delete_after IS NOT NULL', [sub.account_id]);
      return { state, until };
    });
    if (saved === 'open') return this.chargeOpenPage(nonce);
    if (saved === 'changed') return bad();
    const { state, until } = saved;
    if (until !== null) {
      await this.db.run('INSERT INTO consents (account_id, version, at) VALUES ($1, $2, $3) ON CONFLICT (account_id, version) DO NOTHING', [sub.account_id, TERMS_VERSION, now]);
      this.d.onEvent?.(`account.billing_key_issued_trial.${b.mode}`);
      if (state === 'paid') return { status: 200, html: this.resultPage('카드를 등록했어요', `${kstDateLabel(until).slice(6)}부터 매월 ${PLAN.amountKrw.toLocaleString('ko-KR')}원이 결제돼요.`, nonce) };
      return { status: 200, html: this.resultPage('카드를 등록했어요', `무료 체험은 그대로 이어져요. ${kstDateLabel(until)}부터 매월 ${PLAN.amountKrw.toLocaleString('ko-KR')}원이 자동 결제돼요. 그 전에 해지하면 결제되지 않아요.`, nonce) };
    }
    await this.db.run('INSERT INTO consents (account_id, version, at) SELECT account_id, $2, $3 FROM subscriptions WHERE pg_customer_ref = $1 ON CONFLICT (account_id, version) DO NOTHING', [customerKey, TERMS_VERSION, now]);
    this.d.onEvent?.(`account.billing_key_issued.${b.mode}`);
    const r = await this.chargeRef(customerKey);
    if (r === 'paid') return { status: 200, html: this.resultPage('구독을 시작했어요', `${PLAN.amountKrw.toLocaleString('ko-KR')}원이 결제됐어요. 다음 달 같은 날짜에 자동으로 결제돼요.`, nonce) };
    if (r === 'declined') return { status: 402, html: this.resultPage('결제가 승인되지 않았어요', '카드 한도나 상태를 확인하고 다른 카드로 다시 시도해 주세요.', nonce) };
    return this.chargeOpenPage(nonce);
  }

  private async cardSub(ref: string): Promise<{ status: string; account_id: string; renew_at: number | null; bill_day: number | null } | undefined> {
    return this.db.one<{ status: string; account_id: string; renew_at: number | null; bill_day: number | null }>('SELECT status, account_id, renew_at, bill_day FROM subscriptions WHERE pg_customer_ref = $1', [ref]);
  }

  private subscribedPage(nonce: string): { status: number; html: string } {
    return { status: 200, html: this.resultPage('구독 중이에요', '이미 등록이 끝났어요. 앱으로 돌아가세요.', nonce) };
  }

  private chargeOpenPage(nonce: string): { status: number; html: string } {
    return { status: 202, html: this.resultPage('결제를 확인하고 있어요', '잠시 뒤 앱에서 구독 상태를 확인해 주세요. 두 번 결제되지는 않아요.', nonce) };
  }

  billingCardFail(code: string, nonce: string): { status: number; html: string } {
    this.billingOrFail();
    const canceled = code === 'PAY_PROCESS_CANCELED' || code === 'USER_CANCEL';
    this.d.onEvent?.(`account.billing_card_fail.${/^[A-Z_]{1,64}$/.test(code) ? code : 'unknown'}`);
    return { status: 200, html: this.resultPage(canceled ? '카드 등록을 취소했어요' : '카드를 등록하지 못했어요', `앱에서 [계속 쓰기]를 다시 눌러 주세요.`, nonce) };
  }

  /** 갱신일이 된 구독을 청구하고 답을 못 받은 청구를 끝낸다. `until`이 지나면 새로 시작하지 않고 다음 실행에 남긴다. */
  async runCharges(until: number): Promise<{ paid: number; declined: number; uncertain: number }> {
    const out = await this.chargeDue(until);
    await this.settleCharges(undefined, until);
    return out;
  }

  private async dropEarlyCards(): Promise<void> {
    if (!this.d.askBeforeFreeEnds) return;
    const n = await this.db.run(
      "UPDATE subscriptions SET status = 'pending', billing_key_sealed = NULL, renew_at = NULL, bill_day = NULL, card_at = NULL WHERE status = 'active' AND last_paid_at IS NULL AND billing_key_sealed IS NOT NULL AND (card_at IS NULL OR card_at < renew_at - $1) AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.account_id = subscriptions.account_id AND p.status = 'charging')",
      [BILLING.askBeforeMs],
    );
    if (n) this.d.onEvent?.('account.early_card_dropped');
  }

  async chargeDue(until = Infinity): Promise<{ paid: number; declined: number; uncertain: number }> {
    const out = { paid: 0, declined: 0, uncertain: 0 };
    if (!this.d.payments.billing) return out;
    const now = this.now();
    await this.dropEarlyCards();
    const due = await this.db.all<{ pg_customer_ref: string }>(
      "SELECT pg_customer_ref FROM subscriptions WHERE billing_key_sealed IS NOT NULL AND status IN ('pending', 'active', 'past_due') AND renew_at IS NOT NULL AND renew_at <= $1 AND (next_charge_at IS NULL OR next_charge_at <= $1) ORDER BY COALESCE(next_charge_at, renew_at) LIMIT $2",
      [now, BILLING.chargeBatch],
    );
    for (const d of due) {
      if (this.now() >= until) break;
      const r = await this.chargeRef(d.pg_customer_ref);
      if (r !== 'busy') out[r]++;
    }
    return out;
  }

  private async chargeRef(ref: string): Promise<'paid' | 'declined' | 'uncertain' | 'busy'> {
    const b = this.billingOrFail();
    const now = this.now();
    const row = await this.db.tx(async (q) => {
      const lease = await q.run(
        "UPDATE subscriptions SET next_charge_at = $2 WHERE pg_customer_ref = $1 AND billing_key_sealed IS NOT NULL AND status IN ('pending', 'active', 'past_due') AND renew_at IS NOT NULL AND renew_at <= $3 AND (next_charge_at IS NULL OR next_charge_at <= $3)",
        [ref, now + BILLING.chargeLeaseMs, now],
      );
      if (lease !== 1) return null;
      const s = (await q.one<{ account_id: string; status: string; renew_at: number; charge_attempts: number; billing_key_sealed: Buffer; last_payment_key: string | null }>('SELECT account_id, status, renew_at, charge_attempts, billing_key_sealed, last_payment_key FROM subscriptions WHERE pg_customer_ref = $1', [ref]))!;
      if (await this.chargeOpen(q, s.account_id)) return null;
      if (s.status !== 'pending' && (await q.one("SELECT 1 FROM payments WHERE payment_key = $1 AND status = 'refunding' AND mode = $2", [s.last_payment_key, b.mode]))) return null;
      const bk = openAead(this.d.billingKeySealKey!, bkAad(ref), Buffer.from(s.billing_key_sealed));
      const orderId = bk && `${ref.slice(4)}-${Number(s.renew_at).toString(36)}-${Number(s.charge_attempts)}-${createHash('sha256').update(bk).digest('base64url').slice(0, 8)}`;
      if (orderId) await this.recordPayment(q, orderId, s.account_id, b.mode, null, 'charging', now);
      return { account_id: s.account_id, bk, orderId };
    });
    if (!row) return 'busy';
    const { bk, orderId } = row;
    if (!bk || !orderId) {
      this.d.onEvent?.('account.billing_key_unsealable');
      return 'uncertain';
    }
    const r = await b.charge({ billingKey: bk.toString('utf8'), customerKey: ref, orderId, idempotencyKey: `${orderId}-${now.toString(36)}`, amountKrw: PLAN.amountKrw, orderName: BILLING.orderName });
    if (r.ok) {
      const found = r.paymentKey ? null : await b.lookup({ orderId, amountKrw: PLAN.amountKrw });
      const key = r.paymentKey ?? (found?.state === 'paid' ? found.paymentKey : null);
      await this.settlePaid(orderId, row.account_id, key, now);
      if (!key) this.d.onEvent?.('account.billing_charged_without_payment_key');
      return 'paid';
    }
    if (r.uncertain) {
      this.d.onEvent?.(`account.billing_charge_uncertain.${r.code}`);
      return 'uncertain';
    }
    await this.settleDeclined(orderId, row.account_id, r.code, now);
    return 'declined';
  }

  /** 거절된 청구를 적는다. 첫 결제면 카드를 지워 다시 등록하게 하고, 갱신이면 하루 뒤 다시 청구하며 세 번째면 구독을 끝낸다. */
  private async settleDeclined(orderId: string, accountId: string, code: string, at: number): Promise<void> {
    const [, ref, start] = CHARGE_ORDER.exec(orderId)!;
    const cus = `cus_${ref!}`;
    const now = this.now();
    await this.db.tx(async (q) => {
      await q.one(`SELECT id FROM accounts WHERE id = $1${q.forUpdate}`, [accountId]);
      if (!(await q.run("UPDATE payments SET status = 'failed' WHERE order_id = $1 AND status = 'charging' AND at = $2", [orderId, at]))) return;
      this.d.onEvent?.(`account.billing_charge_declined.${code}`);
      const s = await q.one<{ status: string; charge_attempts: number }>(`SELECT status, charge_attempts FROM subscriptions WHERE pg_customer_ref = $1 AND renew_at = $2 AND status <> 'canceled'${q.forUpdate}`, [cus, parseInt(start!, 36)]);
      if (!s) return;
      const failed = Number(s.charge_attempts) + 1;
      if (s.status === 'pending') {
        await q.run('UPDATE subscriptions SET billing_key_sealed = NULL, charge_attempts = $2, next_charge_at = NULL WHERE pg_customer_ref = $1', [cus, failed]);
      } else if (failed >= BILLING.maxFailedCharges) {
        await q.run("UPDATE subscriptions SET status = 'canceled', billing_key_sealed = NULL, charge_attempts = $2, next_charge_at = NULL WHERE pg_customer_ref = $1", [cus, failed]);
        await this.enqueueNotice(q, accountId, 'subscription_ended', now);
        this.d.onEvent?.('account.billing_canceled_after_failures');
      } else {
        await q.run("UPDATE subscriptions SET status = 'past_due', charge_attempts = $2, next_charge_at = $3 WHERE pg_customer_ref = $1", [cus, failed, now + BILLING.retryAfterMs]);
        await this.enqueueNotice(q, accountId, 'payment_failed', now);
      }
    });
    this.kickNotices();
  }

  /** 됐다고 확인한 청구를 적고 구독을 한 달 늘린다. 프로모션이 더 길면 다음 결제는 그 뒤다. 그 사이 다시 구독하러 온 계정이면 낸 기간만 옮겨 적는다. 탈퇴를 청한 뒤에 낸 것이면 탈퇴를 거둔다. */
  private async settlePaid(orderId: string, accountId: string, key: string | null, at: number): Promise<void> {
    const b = this.billingOrFail();
    const [, ref, start] = CHARGE_ORDER.exec(orderId)!;
    const period = parseInt(start!, 36);
    await this.db.tx(async (q) => {
      const a = await q.one<{ promo_until: number | null }>(`SELECT promo_until FROM accounts WHERE id = $1${q.forUpdate}`, [accountId]);
      const s = await q.one<{ bill_day: number | null }>('SELECT bill_day FROM subscriptions WHERE account_id = $1', [accountId]);
      const next = addMonthKst(period, s?.bill_day ?? undefined);
      const free = Number(a?.promo_until ?? -1) + 1;
      await this.recordPayment(q, orderId, accountId, b.mode, key, 'paid', at);
      await q.run(
        "UPDATE subscriptions SET status = CASE WHEN status = 'canceled' OR pg_customer_ref <> $1 THEN status ELSE 'active' END, renew_at = $2, charge_attempts = 0, next_charge_at = NULL, last_payment_key = $4, last_paid_at = $5, last_paid_amount = $6, bill_day = $8 WHERE account_id = $7 AND ((pg_customer_ref = $1 AND renew_at = $3) OR (pg_customer_ref <> $1 AND billing_key_sealed IS NULL))",
        [`cus_${ref!}`, Math.max(next, free), period, key, at, PLAN.amountKrw, accountId, free > next ? kstDate(free) : (s?.bill_day ?? kstDate(period))],
      );
      await q.run('UPDATE accounts SET delete_after = NULL WHERE id = $1 AND delete_after < $2', [accountId, at + ACCOUNT.deleteGraceDays * MS.D]);
    });
    this.d.onEvent?.(`account.billing_charged.${b.mode}`);
  }

  /**
   * 답을 못 받은 청구를 주문번호로 물어 끝낸다. 해지나 삭제로 빌링키가 없어도 물을 수 있다.
   * 아직 답을 기다리는 중이거나 물어도 모르면 false. 계정을 주면 그 계정 것만 본다.
   */
  async settleCharges(accountId?: string, until = Infinity): Promise<boolean> {
    const b = this.d.payments.billing;
    if (!b) return true;
    const open = await this.db.all<{ order_id: string; account_id: string; at: number }>(`SELECT order_id, account_id, at FROM payments WHERE status = 'charging' AND mode = $1${accountId ? ' AND account_id = $2' : ''} ORDER BY at`, accountId ? [b.mode, accountId] : [b.mode]);
    let known = true;
    for (const p of open) {
      if (Number(p.at) > this.now() - BILLING.chargeLeaseMs) {
        known = false;
        continue;
      }
      if (this.now() >= until) return false;
      const r = await b.lookup({ orderId: p.order_id, amountKrw: PLAN.amountKrw });
      if (r.state === 'paid') await this.settlePaid(p.order_id, p.account_id, r.paymentKey, Number(p.at));
      else if (r.state === 'declined') await this.settleDeclined(p.order_id, p.account_id, r.code, Number(p.at));
      else if (r.state === 'none') await this.db.run("UPDATE payments SET status = 'failed' WHERE order_id = $1 AND status = 'charging' AND at = $2", [p.order_id, Number(p.at)]);
      else {
        known = false;
        this.d.onEvent?.(`account.billing_lookup_uncertain.${r.code}`);
      }
    }
    return known;
  }

  /** 답을 못 받은 청구가 있는지. settleCharges가 물을 수 있는 지금 모드(시험·실결제) 것만 본다. */
  private async chargeOpen(q: Sql, accountId: string): Promise<boolean> {
    return !!(await q.one("SELECT 1 FROM payments WHERE account_id = $1 AND status = 'charging' AND mode = $2", [accountId, this.d.payments.billing?.mode ?? '']));
  }

  /**
   * 프로모션 끝을 정하고 다음 결제를 그 뒤로 미룬다. 이미 낸 기간은 줄이지 않는다.
   * 답을 못 받은 청구가 있으면 결제일은 그대로 두고 false(그 청구가 됐으면 settlePaid가 미룬다).
   */
  async setPromo(q: Sql, id: string, until: number): Promise<boolean> {
    const s = await q.one<{ status: string; renew_at: number | null; last_paid_at: number | null; billing_key_sealed: Buffer | null }>(`SELECT status, renew_at, last_paid_at, billing_key_sealed FROM subscriptions WHERE account_id = $1${q.forUpdate}`, [id]);
    const a = (await q.one<{ created_at: number; promo_until: number | null; trial_until: number | null }>('SELECT created_at, promo_until, trial_until FROM accounts WHERE id = $1', [id]))!;
    await q.run('UPDATE accounts SET promo_until = $2 WHERE id = $1', [id, until]);
    if (await this.chargeOpen(q, id)) return false;
    if (s && s.renew_at !== null && (s.status === 'active' || s.status === 'past_due' || (s.status === 'pending' && s.billing_key_sealed))) {
      const renew = Number(s.renew_at);
      const pushed = a.promo_until !== null && [0, 1].includes(renew - Number(a.promo_until));
      const owed = pushed ? Math.max(trialOf(a), s.last_paid_at === null ? 0 : addMonthKst(Number(s.last_paid_at))) : renew;
      const next = Math.max(owed, until + 1);
      await q.run("UPDATE subscriptions SET status = 'active', renew_at = $2, bill_day = CASE WHEN renew_at = $2 THEN bill_day ELSE $3 END, charge_attempts = 0, next_charge_at = NULL WHERE account_id = $1", [id, next, kstDate(next)]);
      await q.run('UPDATE accounts SET delete_after = NULL WHERE id = $1 AND delete_after IS NOT NULL', [id]);
    }
    return true;
  }

  /** 청구를 보내기 전에 'charging'으로 먼저 적는다. 답이 오지 않아도 줄이 남는다. */
  private async recordPayment(q: Sql, orderId: string, accountId: string, mode: 'test' | 'live', key: string | null, status: 'charging' | 'paid', now: number): Promise<void> {
    await q.run("INSERT INTO payments (order_id, account_id, mode, payment_key, amount, at, status) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (order_id) DO UPDATE SET payment_key = $4, at = $6, status = $7 WHERE payments.status IN ('charging', 'failed')", [orderId, accountId, mode, key, PLAN.amountKrw, now, status]);
  }

  private billingOrFail() {
    const b = this.d.payments.billing;
    if (!b) fail('request.not_found');
    return b!;
  }

  private resultPage(title: string, body: string, nonce: string): string {
    return resultPageHtml({ title, body, returnUrl: this.d.billingReturnUrl, nonce });
  }

  async subscription(s: BillingCaller): Promise<Record<string, unknown> | null> {
    const sub = await this.db.one<{ plan: string; status: string; renew_at: number | null; last_payment_key: string | null; last_paid_at: number | null; last_paid_amount: number | null }>(
      'SELECT plan, status, renew_at, last_payment_key, last_paid_at, last_paid_amount FROM subscriptions WHERE account_id = $1',
      [s.accountId],
    );
    if (!sub) return null;
    const out: Record<string, unknown> = { plan: sub.plan, status: sub.status, renewAt: sub.renew_at, amountKrw: PLAN.amountKrw, period: PLAN.period };
    const q = this.d.payments.billing ? await this.refundQuote(s.accountId, sub) : null;
    if (q) out.refund = q;
    if (await this.chargeOpen(this.db, s.accountId)) out.checking = true;
    return out;
  }

  /** ask: 지금 [계속 쓰기]를 보일지. 7일 전부터 묻는 흐름을 켠 서버만 준다. */
  async entitlementOf(s: BillingCaller): Promise<{ state: string; until: number | null; trialMonths: number; ask?: boolean }> {
    const ent = await this.entitlement(s.accountId);
    if (!this.d.askBeforeFreeEnds) return { ...ent, trialMonths: BILLING.trialMonths };
    const sub = await this.db.one<{ status: string }>('SELECT status FROM subscriptions WHERE account_id = $1', [s.accountId]);
    return { ...ent, trialMonths: BILLING.trialMonths, ask: sub?.status !== 'active' && sub?.status !== 'past_due' && this.cardOpen(ent) };
  }

  async cancelSubscription(s: BillingCaller, within?: (q: Sql) => Promise<void>): Promise<void> {
    const sub = await this.db.one<{ pg_customer_ref: string; status: string }>('SELECT pg_customer_ref, status FROM subscriptions WHERE account_id = $1', [s.accountId]);
    if (!sub || sub.status === 'canceled') fail('request.param_rejected');
    await this.d.payments.cancel(sub!.pg_customer_ref);
    await this.db.tx(async (q) => {
      await q.one(`SELECT id FROM accounts WHERE id = $1${q.forUpdate}`, [s.accountId]);
      await q.run("UPDATE subscriptions SET status = 'canceled', billing_key_sealed = NULL, next_charge_at = NULL WHERE account_id = $1", [s.accountId]);
      await this.enqueueNotice(q, s.accountId, 'subscription_canceled', this.now());
      await within?.(q);
    });
    this.kickNotices();
  }

  private async refundQuote(accountId: string, sub: { last_payment_key: string | null; last_paid_at: number | null; last_paid_amount: number | null; renew_at: number | null }): Promise<{ refundableUntil: number; amountKrw: number; state?: 'refunding' | 'refused' } | null> {
    if (!sub.last_payment_key || sub.last_paid_at === null || sub.last_paid_amount === null || sub.renew_at === null) return null;
    const paidAt = Number(sub.last_paid_at);
    const pay = await this.db.one<{ status: string; refund_amount: number | null; refund_tries: number }>('SELECT status, refund_amount, refund_tries FROM payments WHERE payment_key = $1', [sub.last_payment_key]);
    const refused = Number(pay?.refund_tries ?? 0) > 0;
    const until = paidAt + BILLING.refundWindowMs * (refused ? 2 : 1);
    if (pay?.status === 'refunding') return { refundableUntil: until, amountKrw: Number(pay.refund_amount), state: 'refunding' };
    if (this.now() >= until) return null;
    const paid = Number(sub.last_paid_amount);
    const periodDays = Math.max(1, Math.round(Math.min(Number(sub.renew_at) - paidAt, 31 * MS.D) / MS.D));
    const usedDays = (await this.d.usedDays?.(accountId, paidAt)) ?? 0;
    return { refundableUntil: until, amountKrw: Math.max(0, paid - Math.ceil((paid * usedDays) / periodDays)), ...(refused ? { state: 'refused' as const } : {}) };
  }

  async refundSubscription(s: BillingCaller): Promise<{ amountKrw: number; state: 'refunded' | 'refunding' }> {
    const b = this.d.payments.billing;
    if (!b) fail('account.refund_unavailable');
    const sub = await this.db.one<{ last_payment_key: string | null; last_paid_at: number | null; last_paid_amount: number | null; renew_at: number | null }>(
      'SELECT last_payment_key, last_paid_at, last_paid_amount, renew_at FROM subscriptions WHERE account_id = $1',
      [s.accountId],
    );
    const quote = sub && (await this.refundQuote(s.accountId, sub));
    if (!sub || !quote) fail('account.refund_unavailable');
    const key = sub!.last_payment_key!;
    await this.db.run(
      "INSERT INTO payments (order_id, account_id, mode, payment_key, amount, at, status) VALUES ($1, $2, $3, $4, $5, $6, 'paid') ON CONFLICT DO NOTHING",
      [`old-${sha256hex(key).slice(0, 32)}`, s.accountId, b!.mode, key, Number(sub!.last_paid_amount), Number(sub!.last_paid_at)],
    );
    const pay = await this.db.one<{ order_id: string }>('SELECT order_id FROM payments WHERE payment_key = $1', [key]);
    return this.refundPayment(pay!.order_id, { amountKrw: quote!.amountKrw, reason: '청약철회' });
  }

  /**
   * 결제 한 건을 한 번만 환불한다(ADR-102). 금액은 처음 청할 때 줄에 적고, 결과를 모르면 'refunding'으로 둔다. 그 뒤로는 이미 돌려줬는지 먼저 묻고,
   * 아니면 앞에 청한 지 refundLeaseMs가 지났을 때만 다시 청한다. PG가 분명히 거절했고 이미 돌려준 것도 아닐 때만 'paid'로 되돌린다. 마지막 결제면 구독도 끝낸다.
   */
  async refundPayment(orderId: string, o: { amountKrw?: number; reason: string; within?: (q: Sql, amountKrw: number) => Promise<void> }): Promise<{ amountKrw: number; state: 'refunded' | 'refunding' }> {
    const b = this.d.payments.billing;
    if (!b) fail('account.refund_unavailable');
    const pay = await this.db.tx(async (q) => {
      const row = await q.one<{ account_id: string; mode: string; payment_key: string | null; amount: number; status: string; refund_amount: number | null; refund_at: number | null; refund_tries: number }>(`SELECT account_id, mode, payment_key, amount, status, refund_amount, refund_at, refund_tries FROM payments WHERE order_id = $1${q.forUpdate}`, [orderId]);
      if (!row || !row.payment_key || row.mode !== b!.mode) return fail('account.refund_unavailable');
      if (row.status !== 'paid') return row;
      const first = { refund_amount: o.amountKrw ?? Number(row.amount), refund_at: this.now() };
      await q.run("UPDATE payments SET status = 'refunding', refund_amount = $2, refund_at = $3 WHERE order_id = $1", [orderId, first.refund_amount, first.refund_at]);
      await o.within?.(q, first.refund_amount);
      return { ...row, ...first };
    });
    const amountKrw = Number(pay.refund_amount);
    if (pay.status === 'refunded') return { amountKrw, state: 'refunded' };
    const key = pay.payment_key!;
    let at = Number(pay.refund_at);
    let done = amountKrw === 0;
    if (pay.status === 'refunding' && !done) {
      const back = await b!.refunded({ paymentKey: key, amountKrw });
      if (back === null) return { amountKrw, state: 'refunding' };
      if (!back) {
        const again = this.now();
        const mine = at <= again - BILLING.refundLeaseMs && (await this.db.run("UPDATE payments SET refund_at = $3 WHERE order_id = $1 AND status = 'refunding' AND refund_at = $2", [orderId, at, again])) > 0;
        if (!mine) return { amountKrw, state: 'refunding' };
        at = again;
      }
      done = back;
    }
    const r = done ? ({ ok: true } as const) : await b!.refund({ paymentKey: key, amountKrw, reason: o.reason, idempotencyKey: `refund-${key}`.slice(0, 280) + `-${at.toString(36)}` });
    if (!r.ok) {
      this.d.onEvent?.(`account.billing_refund_failed.${r.code}`);
      const back = r.uncertain ? null : await b!.refunded({ paymentKey: key, amountKrw });
      if (back === null) return { amountKrw, state: 'refunding' };
      if (!back) {
        await this.db.run("UPDATE payments SET status = 'paid', refund_amount = NULL, refund_at = NULL, refund_tries = refund_tries + 1 WHERE order_id = $1 AND status = 'refunding' AND refund_at = $2", [orderId, at]);
        return fail('account.refund_failed');
      }
    }
    const now = this.now();
    await this.db.tx(async (q) => {
      await q.one(`SELECT id FROM accounts WHERE id = $1${q.forUpdate}`, [pay.account_id]);
      if (!(await q.run("UPDATE payments SET status = 'refunded', refund_at = $2 WHERE order_id = $1 AND status = 'refunding'", [orderId, now]))) return;
      const ended = await q.run("UPDATE subscriptions SET status = 'canceled', billing_key_sealed = NULL, next_charge_at = NULL, renew_at = CASE WHEN EXISTS (SELECT 1 FROM payments WHERE account_id = $1 AND status = 'charging' AND mode = $4) THEN renew_at ELSE $3 END, last_payment_key = NULL WHERE account_id = $1 AND last_payment_key = $2", [pay.account_id, key, now, b!.mode]);
      if (ended) await this.enqueueNotice(q, pay.account_id, 'subscription_refunded', now);
      this.d.onEvent?.(`account.billing_refunded.${b!.mode}`);
    });
    this.kickNotices();
    return { amountKrw, state: 'refunded' };
  }

  /** 결과를 모르던 환불을 끝낸다. */
  private async settleRefunds(): Promise<void> {
    const b = this.d.payments.billing;
    if (!b) return;
    const open = await this.db.all<{ order_id: string }>("SELECT order_id FROM payments WHERE status = 'refunding' AND mode = $1 AND refund_at <= $2", [b.mode, this.now() - BILLING.refundLeaseMs]);
    for (const p of open)
      await this.refundPayment(p.order_id, { reason: '환불 확인' }).catch((e: unknown) => {
        if ((e as { code?: unknown } | null)?.code !== 'account.refund_failed') throw e;
      });
  }

  async entitlement(accountId: string, q: Sql = this.db): Promise<{ state: 'trial' | 'paid' | 'none'; until: number | null }> {
    const now = this.now();
    const a = await q.one<{ created_at: number; promo_until: number | null; trial_until: number | null }>('SELECT created_at, promo_until, trial_until FROM accounts WHERE id = $1', [accountId]);
    const sub = await q.one<{ status: string; renew_at: number | null }>('SELECT status, renew_at FROM subscriptions WHERE account_id = $1', [accountId]);
    const free = a ? freeUntil(a) : 0;
    const renew = sub?.renew_at === null || sub?.renew_at === undefined ? null : Number(sub.renew_at);
    if (sub && renew !== null) {
      if (sub.status === 'active' && renew > now) return { state: 'paid', until: renew };
      if ((sub.status === 'active' || sub.status === 'past_due') && renew + BILLING.pastDueGraceMs > now) return { state: 'paid', until: renew + BILLING.pastDueGraceMs };
      if ((sub.status === 'canceled' || sub.status === 'pending') && renew > now && renew >= free) return { state: 'paid', until: renew };
    }
    if (free > now) return { state: 'trial', until: free };
    return { state: 'none', until: null };
  }

  private async churnOk(q: Sql, accountId: string, role: 'desktop' | 'mobile'): Promise<boolean> {
    if (role === 'mobile') return true;
    const since = kstDay(this.now() - DEVICE.churnWindowDays * MS.D);
    const r = await q.one<{ n: number }>("SELECT COUNT(*) AS n FROM device_events WHERE account_id = $1 AND role = $2 AND kind = 'add' AND day >= $3", [accountId, role, since]);
    return Number(r?.n ?? 0) < DEVICE.churnDesktop;
  }

  private async countOk(q: Sql, accountId: string, role: 'desktop' | 'mobile', extra = 1): Promise<boolean> {
    const states = role === 'mobile' ? "state IN ('active', 'pending')" : "state <> 'revoked'";
    const r = await q.one<{ n: number }>(`SELECT COUNT(*) AS n FROM devices WHERE account_id = $1 AND role = $2 AND ${states}`, [accountId, role]);
    return Number(r?.n ?? 0) + extra <= (role === 'desktop' ? DEVICE.maxDesktops : DEVICE.maxMobiles);
  }

  /**
   * 방금 PASS로 확인한 세션으로 이 PC를 계정의 기기 목록에 넣는다(ADR-080 결정 4). 기기 목록은 서버가 정한다: 바로 활성이고 계정의 기기에 알린다.
   * 폰은 이 길로 들어오지 않는다. 폰은 PC와 QR로 맺고 그 PC가 넣는다(enrollByDesktop).
   * 같은 기기 키로 다시 부르면(응답을 잃은 경우) 그대로 둔다. 같은 계정의 같은 번호가 다른 기기 키로 오면 그 PC를 다시 설치한 것이라 키를 바꾸고 PASS 조각을 지운다(결정 5).
   */
  async enroll(s: Session, o: { deviceId: string; platform: string; name: string; Sx: string; Vx: string }): Promise<{ created: boolean }> {
    if (s.authMethod !== 'pass' || s.authAt + PASS.enrollFreshMs <= this.now()) fail('account.unauthorized');
    const r = await this.db.tx(async (q) => {
      await q.one(`SELECT id FROM accounts WHERE id = $1${q.forUpdate}`, [s.accountId]);
      const d = await q.one<DeviceRow>('SELECT * FROM devices WHERE device_id = $1', [o.deviceId]);
      if (d && (d.account_id !== s.accountId || d.role !== 'desktop')) return fail('request.param_rejected');
      const sameKeys = !!d && d.sx === o.Sx && d.vx === o.Vx;
      if (d && sameKeys && d.state === 'active') return { created: false };
      const now = this.now();
      if (d && d.state !== 'revoked') {
        await q.run("UPDATE devices SET state = 'active', name = $2, sx = $3, vx = $4, registered_at = $5, delete_after = NULL, revoke_record = NULL WHERE device_id = $1", [d.device_id, o.name, o.Sx, o.Vx, now]);
        if (sameKeys) return { created: true };
        await q.run('DELETE FROM unlock_pass_shares WHERE device_id = $1', [d.device_id]);
        return { created: true, rekeyed: true };
      }
      if (!(await this.countOk(q, s.accountId, 'desktop'))) fail('account.device_limit');
      if (!(await this.churnOk(q, s.accountId, 'desktop'))) fail('account.device_churn_limit');
      if (d) {
        await q.run("UPDATE devices SET state = 'active', name = $2, sx = $3, vx = $4, registered_at = $5, delete_after = NULL, revoke_record = NULL WHERE device_id = $1", [d.device_id, o.name, o.Sx, o.Vx, now]);
        if (!sameKeys) await q.run('DELETE FROM unlock_pass_shares WHERE device_id = $1', [d.device_id]);
        await q.run("INSERT INTO device_events (account_id, role, kind, day) VALUES ($1, 'desktop', 'add', $2)", [s.accountId, kstDay(now)]);
        return { created: true };
      }
      await q.run("INSERT INTO devices (device_id, account_id, role, platform, name, sx, vx, registered_at, state) VALUES ($1, $2, 'desktop', $3, $4, $5, $6, $7, 'active')", [
        o.deviceId,
        s.accountId,
        o.platform,
        o.name,
        o.Sx,
        o.Vx,
        now,
      ]);
      await q.run("INSERT INTO device_events (account_id, role, kind, day) VALUES ($1, 'desktop', 'add', $2)", [s.accountId, kstDay(now)]);
      return { created: true };
    });
    if ('rekeyed' in r) await this.stopped(o.deviceId);
    if (r.created) await this.notify(s.accountId, 'device_enrolled');
    return { created: r.created };
  }

  /**
   * PC가 QR(Noise)로 맺은 폰을 계정에 넣는다. 그 PC의 릴레이 방을 한 번 쓰는 것으로 폰이 그 자리에 있었음을 확인하고 바로 활성으로 둔다.
   * 서버가 넣은 폰도 발급 승인(Px)은 그 PC가 QR로 받은 폰의 것만 받는다(ADR-080 결정 4).
   */
  async enrollByDesktop(
    requester: { accountId: string; deviceId: string },
    o: { deviceId: string; platform: string; name: string; Sx: string; Vx: string; roomId: string },
  ): Promise<{ created: boolean }> {
    if (!this.d.pairing) fail('relay.room_unavailable');
    const redeem = async () => {
      const r = await this.d.pairing!.redeem(o.roomId, requester.deviceId);
      if (r === 'used') fail('relay.room_used');
      if (r !== 'ok') fail('relay.room_unavailable');
    };
    const prev = await this.mobileReenroll(this.db, requester, o);
    if (prev) {
      await this.requireActiveDesktop(this.db, requester);
      await redeem();
      return { created: false };
    }
    if (!(await this.countOk(this.db, requester.accountId, 'mobile'))) fail('account.device_limit');
    if (!(await this.churnOk(this.db, requester.accountId, 'mobile'))) fail('account.device_churn_limit');
    await redeem();
    const r = await this.db.tx(async (q) => {
      await q.one(`SELECT id FROM accounts WHERE id = $1${q.forUpdate}`, [requester.accountId]);
      await this.requireActiveDesktop(q, requester);
      const raced = await this.mobileReenroll(q, requester, o);
      if (raced) return { created: false };
      if (!(await this.countOk(q, requester.accountId, 'mobile'))) fail('account.device_limit');
      if (!(await this.churnOk(q, requester.accountId, 'mobile'))) fail('account.device_churn_limit');
      const now = this.now();
      await q.run("INSERT INTO devices (device_id, account_id, role, platform, name, sx, vx, registered_at, state) VALUES ($1, $2, 'mobile', $3, $4, $5, $6, $7, 'active')", [
        o.deviceId,
        requester.accountId,
        o.platform,
        o.name,
        o.Sx,
        o.Vx,
        now,
      ]);
      await q.run("INSERT INTO device_events (account_id, role, kind, day) VALUES ($1, 'mobile', 'add', $2)", [requester.accountId, kstDay(now)]);
      return { created: true };
    });
    if (r.created) await this.notify(requester.accountId, 'device_enrolled');
    return r;
  }

  private async requireActiveDesktop(q: Sql, requester: { accountId: string; deviceId: string }): Promise<void> {
    const me = await q.one<DeviceRow>('SELECT * FROM devices WHERE device_id = $1 AND account_id = $2', [requester.deviceId, requester.accountId]);
    if (!me || me.role !== 'desktop' || me.state !== 'active') fail('account.scope_denied');
  }

  private async mobileReenroll(q: Sql, requester: { accountId: string }, o: { deviceId: string; Sx: string; Vx: string }): Promise<DeviceRow | null> {
    const d = await q.one<DeviceRow>('SELECT * FROM devices WHERE device_id = $1', [o.deviceId]);
    if (!d) return null;
    if (d.account_id === requester.accountId && d.role === 'mobile' && d.state === 'active' && d.sx === o.Sx && d.vx === o.Vx) return d;
    return fail('request.param_rejected');
  }

  async listDevices(accountId: string): Promise<Array<Record<string, unknown>>> {
    const rows = await this.db.all<DeviceRow>('SELECT * FROM devices WHERE account_id = $1 ORDER BY registered_at', [accountId]);
    return rows.map((d) => ({
      deviceId: d.device_id,
      role: d.role,
      platform: d.platform,
      name: d.name,
      state: d.state,
      registeredAt: d.registered_at,
      Sx: d.sx,
      Vx: d.vx,
      deleteAfter: d.delete_after,
      lastSeenAt: d.last_seen_at == null ? null : Number(d.last_seen_at),
    }));
  }

  async leave(requester: { accountId: string; deviceId: string }): Promise<void> {
    await this.db.tx(async (q) => {
      await q.one(`SELECT id FROM accounts WHERE id = $1${q.forUpdate}`, [requester.accountId]);
      const me = await q.one<DeviceRow>('SELECT * FROM devices WHERE device_id = $1 AND account_id = $2', [requester.deviceId, requester.accountId]);
      if (!me || me.state !== 'active') return fail('account.device_not_found');
      if (me.role === 'desktop' && !(await this.otherActiveDesktop(q, requester.accountId, me.device_id))) fail('account.last_desktop');
      const now = this.now();
      await q.run("UPDATE devices SET state = 'revoked', delete_after = NULL WHERE device_id = $1", [me.device_id]);
      await q.run("INSERT INTO device_events (account_id, role, kind, day) VALUES ($1, $2, 'remove', $3)", [requester.accountId, me.role, kstDay(now)]);
    });
    await this.stopped(requester.deviceId);
    await this.notify(requester.accountId, 'device_revoked');
  }

  async stopByDevice(requester: { accountId: string; deviceId: string }, deviceId: string): Promise<{ deleteAfter: number }> {
    if (deviceId === requester.deviceId) fail('request.param_rejected');
    const after = await this.db.tx(async (q) => {
      await q.one(`SELECT id FROM accounts WHERE id = $1${q.forUpdate}`, [requester.accountId]);
      const d = await q.one<DeviceRow>('SELECT * FROM devices WHERE device_id = $1 AND account_id = $2', [deviceId, requester.accountId]);
      if (!d || d.state === 'revoked') return fail('account.device_not_found');
      if (d.role === 'desktop' && d.state === 'active' && !(await this.otherActiveDesktop(q, requester.accountId, d.device_id))) fail('account.last_desktop');
      const at = d.delete_after ?? this.now() + ACCOUNT.deleteGraceDays * MS.D;
      await q.run("UPDATE devices SET state = 'suspended', delete_after = $1 WHERE device_id = $2", [at, deviceId]);
      return Number(at);
    });
    await this.stopped(deviceId);
    await this.notify(requester.accountId, 'device_suspended');
    return { deleteAfter: after };
  }


  async acquireIssueLock(requester: { accountId: string; deviceId: string }): Promise<{ lockId: string; expiresAt: number }> {
    return this.db.tx(async (q) => {
      await q.one(`SELECT id FROM accounts WHERE id = $1${q.forUpdate}`, [requester.accountId]);
      const now = this.now();
      const cur = await q.one<{ device_id: string; expires_at: number }>('SELECT device_id, expires_at FROM issue_locks WHERE account_id = $1', [requester.accountId]);
      if (cur && Number(cur.expires_at) > now && cur.device_id !== requester.deviceId) fail('account.issue_locked');
      const lockId = randomToken();
      const expiresAt = now + ISSUE_LOCK.ttlMs;
      if (cur) await q.run('UPDATE issue_locks SET device_id = $1, hold_id = $2, expires_at = $3 WHERE account_id = $4', [requester.deviceId, lockId, expiresAt, requester.accountId]);
      else await q.run('INSERT INTO issue_locks (account_id, device_id, hold_id, expires_at) VALUES ($1, $2, $3, $4)', [requester.accountId, requester.deviceId, lockId, expiresAt]);
      return { lockId, expiresAt };
    });
  }

  async renewIssueLock(requester: { accountId: string; deviceId: string }, lockId: string): Promise<{ expiresAt: number }> {
    const now = this.now();
    const expiresAt = now + ISSUE_LOCK.ttlMs;
    const n = await this.db.run('UPDATE issue_locks SET expires_at = $1 WHERE account_id = $2 AND device_id = $3 AND hold_id = $4 AND expires_at > $5', [expiresAt, requester.accountId, requester.deviceId, lockId, now]);
    if (!n) fail('account.issue_lock_lost');
    return { expiresAt };
  }

  async releaseIssueLock(requester: { accountId: string; deviceId: string }, lockId: string): Promise<void> {
    await this.db.run('DELETE FROM issue_locks WHERE account_id = $1 AND device_id = $2 AND hold_id = $3', [requester.accountId, requester.deviceId, lockId]);
  }

  async issueLock(accountId: string): Promise<{ held: boolean; deviceId: string | null; expiresAt: number | null }> {
    const cur = await this.db.one<{ device_id: string; expires_at: number }>('SELECT device_id, expires_at FROM issue_locks WHERE account_id = $1', [accountId]);
    if (!cur || Number(cur.expires_at) <= this.now()) return { held: false, deviceId: null, expiresAt: null };
    return { held: true, deviceId: cur.device_id, expiresAt: Number(cur.expires_at) };
  }


  private async otherActiveDesktop(q: Sql, accountId: string, except: string): Promise<boolean> {
    const r = await q.one<{ n: number }>("SELECT COUNT(*) AS n FROM devices WHERE account_id = $1 AND role = 'desktop' AND state = 'active' AND device_id <> $2", [accountId, except]);
    return Number(r?.n ?? 0) > 0;
  }

  private async stopped(deviceId: string): Promise<void> {
    await this.db.run('DELETE FROM issue_locks WHERE device_id = $1', [deviceId]).catch(() => undefined);
    for (const h of this.d.stopHooks ?? []) await h.stopped(deviceId).catch(() => undefined);
  }

  async suspend(s: Session, deviceId: string): Promise<void> {
    const n = await this.db.run("UPDATE devices SET state = 'suspended' WHERE device_id = $1 AND account_id = $2 AND state IN ('active', 'pending')", [deviceId, s.accountId]);
    if (!n) {
      const d = await this.db.one<{ state: string }>('SELECT state FROM devices WHERE device_id = $1 AND account_id = $2', [deviceId, s.accountId]);
      if (!d) fail('account.device_not_found');
      if (d!.state === 'revoked') fail('account.device_not_found');
    }
    await this.stopped(deviceId);
    await this.notify(s.accountId, 'device_suspended');
  }

  /** 멈춘 기기를 다시 켠다. 같은 계정의 활성 PC만 부른다(서버가 기기 목록을 정한다, ADR-080 결정 4) */
  async reactivate(requester: { accountId: string; deviceId: string }, deviceId: string): Promise<void> {
    await this.requireActiveDesktop(this.db, requester);
    const a = await this.account(requester.accountId);
    const n = await this.db.tx(async (q) => {
      await q.one(`SELECT id FROM accounts WHERE id = $1${q.forUpdate}`, [a.id]);
      const d = await q.one<DeviceRow>("SELECT * FROM devices WHERE device_id = $1 AND account_id = $2 AND state = 'suspended'", [deviceId, a.id]);
      if (!d) return 0;
      if (d.role === 'mobile' && !(await this.countOk(q, a.id, 'mobile'))) fail('account.device_limit');
      return q.run("UPDATE devices SET state = 'active', delete_after = CASE WHEN revoke_record IS NULL THEN NULL ELSE delete_after END WHERE device_id = $1 AND account_id = $2 AND state = 'suspended'", [deviceId, a.id]);
    });
    if (!n) fail('account.device_not_found');
  }

  async requestDelete(s: Session, deviceId: string): Promise<{ deleteAfter: number }> {
    const after = this.now() + ACCOUNT.deleteGraceDays * MS.D;
    const n = await this.db.run("UPDATE devices SET delete_after = $1 WHERE device_id = $2 AND account_id = $3 AND state <> 'revoked' AND delete_after IS NULL", [after, deviceId, s.accountId]);
    if (!n) fail('account.device_not_found');
    await this.notify(s.accountId, 'device_delete_pending');
    return { deleteAfter: after };
  }

  async cancelDelete(s: Session, deviceId: string): Promise<void> {
    const n = await this.db.run("UPDATE devices SET delete_after = NULL, revoke_record = NULL WHERE device_id = $1 AND account_id = $2 AND state <> 'revoked' AND delete_after IS NOT NULL", [deviceId, s.accountId]);
    if (!n) fail('account.device_not_found');
  }

  /**
   * 기기 토큰(15분). 서버의 기기 목록에 있는 기기만, 그 기기 Vx의 DPoP(ath = sha256(deviceId))로 받는다(ADR-080 결정 4).
   */
  async issueDeviceToken(deviceId: string, dpop: string | undefined, htu: string, nonces: NonceStore, onVerified?: () => void | Promise<void>, want?: readonly Scope[], model?: string): Promise<{ token: string; expiresAt: number; scopes: string[]; accountId: string }> {
    const d = await this.db.one<DeviceRow>('SELECT d.* FROM devices d JOIN accounts a ON a.id = d.account_id WHERE d.device_id = $1 AND a.status = $2', [deviceId, 'active']);
    if (!d) fail('account.cert_invalid');
    const now = this.now();
    const vx = fromB64(d!.vx, 32)!;
    await verifyDpop(dpop, { method: 'POST', htu, token: deviceId, cnf: vx, now, nonces, code: 'account.dpop_invalid' });
    if (d!.state !== 'active') fail('account.device_suspended');
    const roleScopes = d!.role === 'desktop' ? DESKTOP_SCOPES : MOBILE_SCOPES_P1;
    if (want && (want.length === 0 || new Set(want).size !== want.length || !want.every((s) => roleScopes.includes(s)))) fail('request.param_rejected');
    await onVerified?.();
    let scopes = want ? roleScopes.filter((s) => want.includes(s)) : [...roleScopes];
    let tier: 'trial' | 'paid' | undefined;
    if (scopes.some((x) => PAID_SCOPES.includes(x))) {
      const ent = (await this.entitlement(d!.account_id)).state;
      if (ent === 'none') {
        if (want && scopes.every((x) => PAID_SCOPES.includes(x))) fail('account.subscription_required');
        scopes = scopes.filter((x) => !PAID_SCOPES.includes(x));
        this.d.onEvent?.('account.gateway_scope_withheld');
      } else tier = ent;
    }
    await this.seen(d!, now, model);
    const { token, claims } = this.d.tokens.issue({ acc: d!.account_id, dev: d!.device_id, role: d!.role, scp: scopes, cnf: d!.vx, ...(tier ? { tier } : {}) }, now);
    this.d.onEvent?.(`account.device_token_issued.${d!.role}.${want && scopes.length < roleScopes.length ? scopes.join('-') : 'all'}`);
    return { token, expiresAt: claims.exp, scopes, accountId: d!.account_id };
  }

  private async seen(d: DeviceRow, now: number, model?: string): Promise<void> {
    const m = model?.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 40) || null;
    const rename = m !== null && m !== d.name;
    if (!rename && d.last_seen_at != null && now - Number(d.last_seen_at) < DEVICE.lastSeenWriteMs) return;
    await this.db.run('UPDATE devices SET last_seen_at = $1, name = $2 WHERE device_id = $3', [now, rename ? m : d.name, d.device_id]);
  }

  async createSlot(accountId: string): Promise<{ slotToken: string }> {
    return this.db.tx(async (q) => {
      await q.one(`SELECT id FROM accounts WHERE id = $1${q.forUpdate}`, [accountId]);
      const n = await q.one<{ n: number }>('SELECT COUNT(*) AS n FROM profile_slots WHERE account_id = $1', [accountId]);
      if (Number(n?.n ?? 0) >= PROFILE.slotMax) fail('account.slot_limit');
      const slotToken = b64u(randomBytes(16));
      await q.run('INSERT INTO profile_slots (slot_token, account_id) VALUES ($1, $2)', [slotToken, accountId]);
      return { slotToken };
    });
  }

  async listSlots(accountId: string): Promise<Array<{ slotToken: string; bound: boolean }>> {
    const rows = await this.db.all<{ slot_token: string; biz_hmac: string | null }>('SELECT slot_token, biz_hmac FROM profile_slots WHERE account_id = $1 ORDER BY slot_token', [accountId]);
    return rows.map((r) => ({ slotToken: r.slot_token, bound: !!r.biz_hmac }));
  }

  async bindBiz(accountId: string, slotToken: string, bizHmac: string): Promise<{ changed: boolean }> {
    return this.db.tx(async (q) => {
      const a = await q.one<AccountRow>(`SELECT * FROM accounts WHERE id = $1${q.forUpdate}`, [accountId]);
      if (!a) return fail('account.unauthorized');
      const slot = await q.one<{ biz_hmac: string | null; biz_bound_at: number | null }>('SELECT biz_hmac, biz_bound_at FROM profile_slots WHERE slot_token = $1 AND account_id = $2', [slotToken, accountId]);
      if (!slot) return fail('account.slot_not_found');
      if (slot.biz_hmac === bizHmac) return { changed: false };
      const now = this.now();
      const minMs = PROFILE.rebindMinDays * MS.D;
      const lastChange = a.last_biz_change_at ?? -Infinity;
      if (now - lastChange < minMs) fail('account.rebind_too_soon', { retryAfterSec: Math.ceil((lastChange + minMs - now) / 1000) });
      if (slot.biz_hmac) {
        const bound = slot.biz_bound_at ?? -Infinity;
        if (now - bound < minMs) fail('account.rebind_too_soon', { retryAfterSec: Math.ceil((bound + minMs - now) / 1000) });
        await q.run('UPDATE accounts SET last_biz_change_at = $1 WHERE id = $2', [now, accountId]);
      }
      await q.run('UPDATE profile_slots SET biz_hmac = $1, biz_bound_at = $2 WHERE slot_token = $3', [bizHmac, now, slotToken]);
      return { changed: true };
    });
  }

  async deleteSlot(accountId: string, slotToken: string): Promise<void> {
    await this.db.tx(async (q) => {
      const slot = await q.one<{ biz_hmac: string | null }>(`SELECT biz_hmac FROM profile_slots WHERE slot_token = $1 AND account_id = $2${q.forUpdate}`, [slotToken, accountId]);
      if (!slot) fail('account.slot_not_found');
      if (slot!.biz_hmac) await q.run('UPDATE accounts SET last_biz_change_at = $1 WHERE id = $2', [this.now(), accountId]);
      await q.run('DELETE FROM profile_slots WHERE slot_token = $1', [slotToken]);
    });
  }

  async deviceRecord(deviceId: string): Promise<DeviceRecord | null> {
    const d = await this.db.one<DeviceRow & { account_status: string }>('SELECT d.*, a.status AS account_status FROM devices d JOIN accounts a ON a.id = d.account_id WHERE d.device_id = $1', [deviceId]);
    return d ? { accountId: d.account_id, deviceId: d.device_id, role: d.role, state: d.account_status !== 'active' && d.state === 'active' ? 'suspended' : d.state } : null;
  }

  async sweep(): Promise<{ revoked: string[] }> {
    const now = this.now();
    await this.db.run('DELETE FROM pass_checks WHERE expires_at <= $1', [now]);
    await this.db.run('DELETE FROM issue_locks WHERE expires_at <= $1', [now]);
    await this.db.run('DELETE FROM oauth_codes WHERE expires_at <= $1', [now]);
    await this.db.run('DELETE FROM webauthn_challenges WHERE expires_at <= $1', [now]);
    await this.db.run('DELETE FROM sessions WHERE expires_at <= $1', [now]);
    await this.db.run('DELETE FROM refresh_tokens WHERE expires_at <= $1', [now]);
    await this.drainNotices();
    await this.db.run('DELETE FROM admin_sessions WHERE expires_at <= $1', [now]);
    await this.db.run('DELETE FROM device_events WHERE day < $1', [kstDay(now - DEVICE.churnWindowDays * MS.D)]);
    await this.db.run("DELETE FROM devices WHERE state = 'pending' AND registered_at <= $1", [now - DEVICE.pendingTtlDays * MS.D]);
    const due = await this.db.all<DeviceRow>("SELECT * FROM devices WHERE delete_after IS NOT NULL AND delete_after <= $1 AND state <> 'revoked'", [now]);
    for (const d of due) {
      await this.db.run("UPDATE devices SET state = 'revoked', delete_after = NULL WHERE device_id = $1", [d.device_id]);
      await this.db.run("INSERT INTO device_events (account_id, role, kind, day) VALUES ($1, $2, 'remove', $3)", [d.account_id, d.role, kstDay(now)]);
      await this.stopped(d.device_id);
    }
    const blocked = await this.db.all<{ id: string }>(
      `SELECT a.id FROM accounts a WHERE a.status = 'frozen' AND (EXISTS (SELECT 1 FROM member_info i WHERE i.account_id = a.id) OR EXISTS (SELECT 1 FROM member_businesses b WHERE b.account_id = a.id))
        AND NOT EXISTS (SELECT 1 FROM admin_log l WHERE l.account_id = a.id AND l.act = 'delete' AND l.at > $1)`,
      [now - MEMBER.blockedKeepMs],
    );
    if (this.collectsMemberInfo) for (const a of blocked) await this.db.tx((q) => this.forgetMember(q, a.id));
    await this.db.run('DELETE FROM payer_archive WHERE until <= $1', [now]);
    await this.db.run('DELETE FROM left_phones WHERE until <= $1', [now]);
    const gone = await this.db.all<{ id: string }>('SELECT id FROM accounts WHERE delete_after IS NOT NULL AND delete_after <= $1', [now]);
    for (const a of gone) {
      const devs = await this.db.tx(async (q) => {
        const row = await q.one<{ pass_ci_hmac: string | null; pass_at: number | null; created_at: number }>(`SELECT pass_ci_hmac, pass_at, created_at FROM accounts WHERE id = $1 AND delete_after IS NOT NULL AND delete_after <= $2${q.forUpdate}`, [a.id, now]);
        const s = await q.one<{ status: string; billing_key_sealed: Buffer | null }>(`SELECT status, billing_key_sealed FROM subscriptions WHERE account_id = $1${q.forUpdate}`, [a.id]);
        if (!row || (s?.status === 'pending' && s.billing_key_sealed) || (await this.chargeOpen(q, a.id))) return null;
        const rows = await q.all<{ device_id: string }>("SELECT device_id FROM devices WHERE account_id = $1 AND state <> 'revoked'", [a.id]);
        await this.forgetMember(q, a.id);
        await this.leavePhone(q, row);
        await q.run('DELETE FROM accounts WHERE id = $1', [a.id]);
        return rows;
      });
      if (!devs) continue;
      for (const d of devs) await this.stopped(d.device_id);
      this.d.onEvent?.('account.deleted');
    }
    await this.settleRefunds();
    return { revoked: due.map((d) => d.device_id) };
  }
}

/** PASS로 열기 조각을 봉인하는 HPKE info(ADR-080 결정 5). 금고가 같은 값으로 연다 */
export const UNLOCK_PASS_INFO = 'SAX-unlock-pass-seal-v1';
/** aad = SHA-256("SAX-unlock-pass-seal-v1" ‖ 0x00 ‖ utf8(deviceId) ‖ 0x00 ‖ Tx) */
export const unlockPassAad = (deviceId: string, tx: Uint8Array): Buffer =>
  createHash('sha256').update(UNLOCK_PASS_INFO).update(Buffer.from([0])).update(deviceId, 'utf8').update(Buffer.from([0])).update(tx).digest();

const REF_RE = /^cus_[A-Za-z0-9_-]{24}$/;
const bkAad = (ref: string) => `sax-billing-key-v1|${ref}`;

/** 안내 문자를 보낼 수 있는 가장 이른 시각. 낮(한국 시간)이면 지금이다. */
function smsOpensAt(now: number): number {
  const k = new Date(now + 9 * MS.H);
  const h = k.getUTCHours();
  if (h >= SMS.noticeFromHour && h < SMS.noticeUntilHour) return now;
  return Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate() + (h < SMS.noticeFromHour ? 0 : 1), SMS.noticeFromHour) - 9 * MS.H;
}

/** 안내 문자(대표 승인 2026-12-23). 90바이트(EUC-KR)를 넘으면 요금이 비싼 장문으로 간다. 링크는 넣지 않는다. */
const NOTICE_SMS = {
  free_ending: (until: number) => `[택스오프] 무료가 ${kstDateLabel(until).slice(6)}에 끝나요. PC 앱에서 [계속 쓰기]를 누르면 월 ${PLAN.amountKrw.toLocaleString('ko-KR')}원이에요.`,
  payment_failed: (day: string) => `[택스오프] 카드 결제가 안 됐어요. ${day} 다시 결제해요. 카드는 PC 앱 설정 > 계정에서 바꿔요.`,
  subscription_ended: '[택스오프] 카드 결제가 안 돼서 구독이 끝났어요. PC 앱에서 [계속 쓰기]를 누르면 다시 써요.',
};

export async function signupsSince(db: Sql, at: number): Promise<number> {
  return Number((await db.one<{ n: number }>('SELECT COUNT(*) AS n FROM accounts WHERE created_at > $1', [at]))!.n);
}

/** 가입 체험이 끝나는 시각 */
export function trialEnd(createdAt: number): number {
  let t = createdAt;
  for (let i = 0; i < BILLING.trialMonths; i++) t = addMonthKst(t);
  return t;
}

/** 돈을 내지 않아도 다 쓰는 끝 시각: 가입 체험과 프로모션 가운데 늦은 쪽(ADR-102) */
export const freeUntil = (a: { created_at: number; promo_until: number | null; trial_until: number | null }): number => Math.max(trialOf(a), Number(a.promo_until ?? 0));

/** 이 계정의 체험 끝. 다시 가입한 번호는 따로 적힌 시각이 있다(ADR-108) */
const trialOf = (a: { created_at: number; trial_until: number | null }): number => (a.trial_until === null ? trialEnd(Number(a.created_at)) : Number(a.trial_until));

/** trialOf와 같은 값을 내는 SQL 식(`a`는 accounts). 말일 보정도 addMonthKst와 같다 */
export const trialSql = (dialect: Sql['dialect']): string => {
  const month = dialect === 'pg'
    ? `CAST(EXTRACT(EPOCH FROM (to_timestamp(a.created_at / 1000) AT TIME ZONE 'Asia/Seoul' + INTERVAL '${BILLING.trialMonths} month') AT TIME ZONE 'Asia/Seoul') AS BIGINT)`
    : `unixepoch(a.created_at / 1000, 'unixepoch', '+9 hours', '+${BILLING.trialMonths} month', 'floor', '-9 hours')`;
  return `COALESCE(a.trial_until, ${month} * 1000 + a.created_at % 1000)`;
};

const kstDate = (ms: number): number => new Date(ms + 9 * 3600_000).getUTCDate();

/** 한 달 뒤(KST 달력, 그달에 `day`일이 없으면 말일: 1/31 → 2/28). 시각은 그대로 */
export function addMonthKst(ms: number, day = kstDate(ms)): number {
  const k = new Date(ms + 9 * 3600_000);
  const y = k.getUTCFullYear();
  const m = k.getUTCMonth() + 1;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const t = Date.UTC(y, m, Math.min(day, last), k.getUTCHours(), k.getUTCMinutes(), k.getUTCSeconds(), k.getUTCMilliseconds());
  return t - 9 * 3600_000;
}
