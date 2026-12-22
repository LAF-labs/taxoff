import type { EventLog } from '@sax/platform';
import { isSlotScope, profileOf, type BankKind, type SlotScope } from '../protocol.ts';
import type { TargetState } from '../relay/relay.ts';
import { alertKind, WOORI_BIZ, type BankSecretResult } from './quick.ts';

type Json = Record<string, unknown>;

const RUN_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TARGET_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** 우리은행 기업 로그인 아이디 칸(maxlength 10, 영문·숫자) */
const LOGIN_ID_RE = /^[A-Za-z0-9]{4,10}$/;

/**
 * 우리은행 기업 스피드조회계좌 등록(ADR-095 결정 3, 실화면 2026-12-21). 마스터 아이디로 로그인한 뒤
 * 뱅킹관리 > 계좌관리 > 스피드조회계좌 등록/해지에서 계좌번호와 계좌 비밀번호(화면 키패드)만 넣고 [등록]한다. 인증서나 OTP는 묻지 않는다.
 */
export const WOORI_BIZ_REGISTER = {
  login: 'https://nbi.wooribank.com/nbi/woori?withyou=BILGN0011',
  page: 'https://nbi.wooribank.com/nbi/woori?withyou=BIBKM0066',
  loginPwField: '#loginUserPwd',
  accountPwField: '#actPwNo',
  /** 등록 뒤 실행 브라우저에서 지우는 은행 쿠키의 도메인(nbi, spib 등 모든 하위 도메인과 경로) */
  cookieDomain: 'wooribank.com',
} as const;
export const REGISTER_WAIT_MS = 30_000;
export const REGISTER_ASK_WAIT_MS = 5 * 60_000;
const POLL_MS = 200;

/** signedOut: 은행 로그인 쿠키를 지웠는가(로그아웃 단추와 별개로 금고가 실행 브라우저에서 지운다) */
export type RegisterResult = ({ ok: true; already: boolean } | { ok: false; reason: string }) & { signedOut?: boolean };

export interface BankRegisterOptions {
  log: EventLog;
  send<T = Json>(method: string, params: Json, sessionId: string): Promise<T>;
  exposed(targetId: string): TargetState | null | undefined;
  scrub(t: TargetState): Promise<boolean>;
  /** 이 실행을 연 쪽. 등록은 은행 로그인이라 사람이 PC에서 연 실행(local)에서만 한다 */
  trigger(runId: string): string | undefined;
  secret(req: { runId: string; targetId: string; selector: string; kind: BankKind; scope: SlotScope; waitMs: number }): Promise<BankSecretResult>;
  authOk(runId: string, scope: SlotScope): Promise<void>;
  authFailed(scope: SlotScope): Promise<void>;
  /** BankQuickOptions.sending과 같다(계좌 비밀번호) */
  sending(scope: SlotScope, on: boolean): Promise<void>;
  /** 로그인이 끝났다: 1회용으로 받아 든 인터넷뱅킹 비밀번호를 바로 버린다(기억하지 않는다) */
  dropLoginPassword(runId: string): void;
  /** 시험용 가짜 은행 화면 주소. 비우면 실제 우리은행 */
  site?: { login: string; page: string; host: string; cookieDomain: string };
  waitMs?: number;
  askWaitMs?: number;
  pollMs?: number;
}

/** 은행 안내(UI.Alert, UI.Confirm, window.alert)와 짧은 알림(UI.ToastMessage) 문구를 모은다. confirm은 취소로 답한다. */
const HOOK = `function hook() {
  const w = window;
  if (w.__saxReg) return w.__saxReg;
  const st = { alerts: [], toasts: [] };
  Object.defineProperty(w, '__saxReg', { value: st, enumerable: false });
  const text = (m) => { const d = document.createElement('div'); d.innerHTML = String(m === undefined ? '' : m); return (d.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 300); };
  w.alert = (m) => { st.alerts.push(text(m)); };
  w.confirm = (m) => { st.alerts.push(text(m)); return false; };
  const U = w.UI;
  const wrap = (name, into) => { if (U && typeof U[name] === 'function' && !U[name].__sax) { const f = U[name]; U[name] = function (m) { into.push(text(m)); return f.apply(this, arguments); }; U[name].__sax = true; } };
  wrap('Alert', st.alerts); wrap('Confirm', st.alerts); wrap('ToastMessage', st.toasts);
  return st;
}
const vis = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
const put = (id, v) => {
  const el = document.getElementById(id);
  if (!el) return false;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  el.focus(); set.call(el, v);
  for (const t of ['input', 'keyup', 'change']) el.dispatchEvent(new Event(t, { bubbles: true }));
  el.blur();
  return el.value === v;
};
const declineInstall = () => { for (const b of document.querySelectorAll('button, a')) if (vis(b) && (b.textContent || '').trim() === '아니요') b.click(); };`;

const script = (body: string) => `((a) => { ${HOOK}\n try { ${body} } catch (e) { return { ok: false, reason: 'script_error' }; } })`;

/** 로그인 화면이 다 떴나. 보안 프로그램 설치 안내는 [아니요]. 아이디 칸은 보안 프로그램이 없으면 읽기 전용이지만 값은 넣을 수 있다. */
export const LOGIN_READY_SCRIPT = script(`if (location.hostname !== a.host) return { ok: false, reason: 'wrong_host' };
  if (document.readyState !== 'complete' || !window.UI) return { ok: true, ready: false };
  hook(); declineInstall();
  return { ok: true, ready: ['loginUserId', 'loginUserPwd', 'idLoginBtn'].every((id) => vis(document.getElementById(id))) };`);

export const LOGIN_ID_SCRIPT = script(`hook(); return { ok: put('loginUserId', a.id) };`);

/** [로그인]. 로그인되면 은행이 다음 화면으로 넘긴다(_api.naviOpen). 이 화면에 표시를 달아 넘어갔는지 본다. */
export const LOGIN_SUBMIT_SCRIPT = script(`const st = hook(); st.alerts.length = 0;
  Object.defineProperty(window, '__saxLoginPage', { value: true });
  setTimeout(() => document.getElementById('idLoginBtn').click(), 10);
  return { ok: true };`);

export const LOGIN_DONE_SCRIPT = script(`const st = hook();
  const left = !window.__saxLoginPage && document.readyState === 'complete' && !/withyou=BILGN0011/.test(location.search);
  return { ok: true, left, alerts: st.alerts.splice(0) };`);

export const REG_READY_SCRIPT = script(`if (location.hostname !== a.host) return { ok: false, reason: 'wrong_host' };
  if (document.readyState !== 'complete') return { ok: true, ready: false, here: false };
  hook(); declineInstall();
  const here = /withyou=BIBKM0066/.test(location.search);
  const ready = here && ['actNo', 'actPwNo', 'btnReg'].every((id) => vis(document.getElementById(id))) && !!window.c047595 && typeof window.c047595.doReg === 'function';
  return { ok: true, here, ready, alerts: hook().alerts.splice(0) };`);

export const REG_ACCOUNT_SCRIPT = script(`hook(); return { ok: put('actNo', a.account) };`);

/** [등록]. 은행이 계좌 비밀번호를 확인하고 등록한 뒤 "등록되었습니다" 알림을 띄운다. 오류는 안내 창으로 온다. */
export const REG_SUBMIT_SCRIPT = script(`const st = hook(); st.alerts.length = 0; st.toasts.length = 0;
  setTimeout(() => window.c047595.doReg(), 10);
  return { ok: true };`);

export const REG_DONE_SCRIPT = script(`const st = hook(); return { ok: true, alerts: st.alerts.slice(), toasts: st.toasts.slice() };`);

/** 등록 뒤에는 로그아웃해 실행 탭에 은행 로그인을 남기지 않는다 */
export const LOGOUT_SCRIPT = script(`const f = window.c051474 && window.c051474.logOutAction;
  if (typeof f !== 'function') return { ok: false };
  hook(); setTimeout(() => f.call(window.c051474), 10); return { ok: true };`);

const REGISTERED = /등록\s*되었/;
const NOT_MASTER = /(마스터|관리자)[^.]{0,30}(만|권한)|권한이\s*없/;
const ALREADY = /이미\s*(스피드\S*\s*)?등록/;

/**
 * 빠른조회 계좌 등록(ADR-095 결정 3). 계좌 비밀번호를 넣은 화면은 엔진이 읽지 못하므로 로그인부터 등록까지 금고가 걷는다.
 * 로그인 비밀번호는 이번 한 번만 앱 입력 창으로 묻고 기억하지 않는다. 계좌 비밀번호는 은행이 등록해 주면 기억해 다음 받기에 쓴다.
 * 이미 등록된 계좌라는 안내는 비밀번호를 확인했다는 뜻이 아니라서 기억하지 않는다.
 */
export class BankRegistrar {
  private readonly o: BankRegisterOptions;
  private busy = false;

  constructor(o: BankRegisterOptions) {
    this.o = o;
  }

  private refuse(reason: string): RegisterResult {
    this.o.log.event('vault.bank_register_refused', { reason });
    return { ok: false, reason };
  }

  async register(p: Json): Promise<RegisterResult> {
    const { runId, targetId, bank, account, loginId, scope } = p;
    if (typeof runId !== 'string' || !RUN_ID_RE.test(runId) || typeof targetId !== 'string' || !TARGET_ID_RE.test(targetId)) return this.refuse('bad_params');
    if (bank !== WOORI_BIZ.bank) return this.refuse('unsupported_bank');
    if (typeof account !== 'string' || !/^[0-9]{10,14}$/.test(account) || typeof loginId !== 'string' || !LOGIN_ID_RE.test(loginId)) return this.refuse('bad_params');
    if (!isSlotScope('bank_account_password', scope) || !scope.includes(`-b${WOORI_BIZ.bank}-`) || profileOf(scope) !== 'business') return this.refuse('bad_scope');
    if (this.o.trigger(runId) !== 'local') return this.refuse('not_local');
    const t = this.o.exposed(targetId);
    if (!t) return this.refuse('target_not_exposed');
    if (t.win?.phase === 'tainted') await this.o.scrub(t);
    if (t.win) return this.refuse('secret_window_open');
    if (this.busy) return this.refuse('busy');
    this.busy = true;
    try {
      const r = await this.run(t, runId, targetId, account, loginId, scope);
      if (!r.ok) {
        this.o.log.event('vault.bank_register_refused', { reason: r.reason });
        return r;
      }
      this.o.log.event('vault.bank_registered', { already: r.already });
      return r;
    } finally {
      this.busy = false;
    }
  }

  private async evalOrNullWhileNavigating<T extends Json>(sid: string, fn: string, args: Json): Promise<T | null> {
    try {
      const r = await this.o.send<{ result?: { value?: unknown }; exceptionDetails?: unknown }>('Runtime.evaluate', { expression: `${fn}(${JSON.stringify(args)})`, returnByValue: true, userGesture: false, timeout: 10_000 }, sid);
      const v = r.exceptionDetails ? null : r.result?.value;
      return v && typeof v === 'object' ? (v as T) : null;
    } catch {
      return null;
    }
  }

  private async until<T extends Json>(sid: string, fn: string, args: Json, done: (v: T) => boolean): Promise<T | null> {
    const end = Date.now() + (this.o.waitMs ?? REGISTER_WAIT_MS);
    for (;;) {
      const v = await this.evalOrNullWhileNavigating<T>(sid, fn, args);
      if (v && done(v)) return v;
      if (Date.now() >= end) return v;
      await new Promise((r) => setTimeout(r, this.o.pollMs ?? POLL_MS));
    }
  }

  private async navigate(sid: string, url: string): Promise<boolean> {
    const nav = await this.o.send<{ errorText?: string }>('Page.navigate', { url }, sid).catch(() => null);
    if (nav && !nav.errorText) return true;
    this.o.log.event('vault.bank_register_unreachable', { error: String(nav?.errorText ?? 'navigate_failed').slice(0, 60) });
    return false;
  }

  private async run(t: TargetState, runId: string, targetId: string, account: string, loginId: string, scope: SlotScope): Promise<RegisterResult> {
    const sid = t.vaultSession;
    const site = this.o.site ?? { ...WOORI_BIZ_REGISTER, host: WOORI_BIZ.host, cookieDomain: WOORI_BIZ_REGISTER.cookieDomain };
    const askWaitMs = this.o.askWaitMs ?? REGISTER_ASK_WAIT_MS;
    if (!(await this.navigate(sid, site.login))) return { ok: false, reason: 'site_unreachable' };
    const ready = await this.until<{ ok: boolean; ready?: boolean; reason?: string }>(sid, LOGIN_READY_SCRIPT, { host: site.host }, (v) => !v.ok || v.ready === true);
    if (!ready?.ok || !ready.ready) return { ok: false, reason: ready?.reason === 'wrong_host' ? 'wrong_host' : 'site_changed' };
    if (!(await this.evalOrNullWhileNavigating<{ ok: boolean }>(sid, LOGIN_ID_SCRIPT, { id: loginId }))?.ok) return { ok: false, reason: 'site_changed' };
    const loginScope = `business-b${WOORI_BIZ.bank}` as SlotScope;
    const pw = await this.o.secret({ runId, targetId, selector: WOORI_BIZ_REGISTER.loginPwField, kind: 'bank_login_password', scope: loginScope, waitMs: askWaitMs });
    if (!pw.ok && !this.o.exposed(targetId)) return { ok: false, reason: 'tab_lost' };
    if (!pw.ok) return { ok: false, reason: pw.reason };
    let r: RegisterResult = { ok: false, reason: 'site_changed' };
    try {
      r = await this.loginAndRegister(t, sid, site, runId, targetId, account, scope, askWaitMs);
    } finally {
      r = { ...r, signedOut: await this.signOut(sid, site.cookieDomain) };
    }
    return r;
  }

  /** [로그인]부터는 어떻게 끝나든(느린 로그인으로 시간이 다 되어도) 은행 쿠키를 지운다(run의 finally) */
  private async loginAndRegister(t: TargetState, sid: string, site: { page: string; host: string }, runId: string, targetId: string, account: string, scope: SlotScope, askWaitMs: number): Promise<RegisterResult> {
    if (!(await this.evalOrNullWhileNavigating(sid, LOGIN_SUBMIT_SCRIPT, {}))?.ok) return { ok: false, reason: 'site_changed' };
    let alerts: string[] = [];
    const login = await this.until<{ ok: boolean; left: boolean; alerts: string[] }>(sid, LOGIN_DONE_SCRIPT, {}, (v) => {
      alerts = [...alerts, ...(v.alerts ?? [])];
      return v.left || alerts.length > 0;
    });
    this.o.dropLoginPassword(runId);
    if (!login?.left) {
      const kinds = alerts.map(alertKind);
      this.o.log.event('vault.bank_register_alert', { at: 'login', kind: kinds[0] ?? 'none' });
      if (kinds.includes('pw_locked')) return { ok: false, reason: 'login_pw_locked' };
      if (kinds.includes('pw_wrong')) return { ok: false, reason: 'login_pw_wrong' };
      return { ok: false, reason: alerts.length ? 'login_failed' : 'site_timeout' };
    }
    return this.registerLoggedIn(t, sid, site, runId, targetId, account, scope, askWaitMs);
  }

  /**
   * 로그아웃 단추를 누르고, 그와 별개로 은행 쿠키를 실행 브라우저에서 지운다. 실행 브라우저 저장소는 계속 쓰이고 엔진 쪽 화면도 은행에 닿을 수 있어
   * 로그인을 남기지 않는다. 쿠키를 다 지우지 못하면 false다.
   */
  private async signOut(sid: string, cookieDomain: string): Promise<boolean> {
    const out = await this.evalOrNullWhileNavigating<{ ok: boolean }>(sid, LOGOUT_SCRIPT, {});
    const bankCookies = async () => {
      const all = await this.o.send<{ cookies?: Array<{ name: string; domain: string; path: string }> }>('Network.getAllCookies', {}, sid);
      return (all.cookies ?? []).filter((c) => {
        const d = c.domain.replace(/^\./, '');
        return d === cookieDomain || d.endsWith(`.${cookieDomain}`);
      });
    };
    let cleared: boolean;
    try {
      for (const c of await bankCookies()) await this.o.send('Network.deleteCookies', { name: c.name, domain: c.domain, path: c.path }, sid);
      cleared = (await bankCookies()).length === 0;
    } catch {
      cleared = false;
    }
    this.o.log.event('vault.bank_register_signed_out', { logout: !!out?.ok, cookies: cleared });
    return cleared;
  }

  private async registerLoggedIn(t: TargetState, sid: string, site: { page: string; host: string }, runId: string, targetId: string, account: string, scope: SlotScope, askWaitMs: number): Promise<RegisterResult> {
    if (t.win?.phase === 'tainted') await this.o.scrub(t);
    if (!(await this.navigate(sid, site.page))) return { ok: false, reason: 'site_unreachable' };
    let pageAlerts: string[] = [];
    const page = await this.until<{ ok: boolean; ready?: boolean; here?: boolean; alerts?: string[]; reason?: string }>(sid, REG_READY_SCRIPT, { host: site.host }, (v) => {
      pageAlerts = [...pageAlerts, ...(v.alerts ?? [])];
      return !v.ok || v.ready === true || pageAlerts.length > 0;
    });
    if (!page?.ready && pageAlerts.some((x) => NOT_MASTER.test(x))) return { ok: false, reason: 'not_master_id' };
    if (!page?.ok || !page.ready) {
      const bankShowsAnotherStepFirst = page?.ok === true && page.here === false;
      return { ok: false, reason: bankShowsAnotherStepFirst ? 'bank_extra_step' : page?.reason === 'wrong_host' ? 'wrong_host' : 'site_changed' };
    }
    if (!(await this.evalOrNullWhileNavigating<{ ok: boolean }>(sid, REG_ACCOUNT_SCRIPT, { account }))?.ok) return { ok: false, reason: 'site_changed' };
    const pw = await this.o.secret({ runId, targetId, selector: WOORI_BIZ_REGISTER.accountPwField, kind: 'bank_account_password', scope, waitMs: askWaitMs });
    if (!pw.ok && !this.o.exposed(targetId)) return { ok: false, reason: 'tab_lost' };
    if (!pw.ok) return { ok: false, reason: pw.reason };
    await this.o.sending(scope, true);
    const sent = await this.evalOrNullWhileNavigating<{ ok: boolean }>(sid, REG_SUBMIT_SCRIPT, {});
    if (sent && !sent.ok) {
      await this.o.sending(scope, false);
      return { ok: false, reason: 'site_changed' };
    }
    const d = await this.until<{ ok: boolean; alerts: string[]; toasts: string[] }>(sid, REG_DONE_SCRIPT, {}, (v) => v.toasts.some((x) => REGISTERED.test(x)) || v.alerts.length > 0);
    if (d?.toasts.some((x) => REGISTERED.test(x))) {
      await this.o.authOk(runId, scope);
      return { ok: true, already: false };
    }
    if (!d?.alerts.length) {
      await this.o.authFailed(scope);
      return { ok: false, reason: 'site_timeout' };
    }
    const kinds = d.alerts.map(alertKind);
    this.o.log.event('vault.bank_register_alert', { at: 'register', kind: kinds[0]! });
    if (kinds.includes('pw_locked') || kinds.includes('pw_wrong')) {
      await this.o.authFailed(scope);
      return { ok: false, reason: kinds.includes('pw_locked') ? 'pw_locked' : 'pw_wrong' };
    }
    const notMaster = d.alerts.some((x) => NOT_MASTER.test(x));
    const bankMayNotHaveCheckedPassword = notMaster || d.alerts.some((x) => ALREADY.test(x));
    if (bankMayNotHaveCheckedPassword) {
      await this.o.sending(scope, false);
      return notMaster ? { ok: false, reason: 'not_master_id' } : { ok: true, already: true };
    }
    await this.o.authFailed(scope);
    return { ok: false, reason: 'site_alert' };
  }
}
