import { checkIdentity, OACX_PROVIDERS, OACX_STATE_SCRIPT, oacxAnswer, type EventLog, type OacxState, type SimpleAuthIdentity } from '@sax/platform';
import { humanOnlyUrl } from '../relay/policy.ts';
import type { HumanOnlyPage } from '../constants.ts';
import type { TargetState } from '../relay/relay.ts';

type Json = Record<string, unknown>;

const TARGET_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const OPEN_WAIT_MS = 15_000;
const POLL_MS = 300;

const script = (body: string) => `((a) => { const shown = (e) => !!e && e.getClientRects().length > 0;
  const docs = [document, ...[...document.querySelectorAll('iframe')].map((f) => { try { return f.contentDocument; } catch (e) { return null; } }).filter(Boolean)];
  const D = docs.find((d) => shown(d.getElementById('oacx_name'))) ?? null;
  const open = docs.find((d) => d.querySelector('[id^="oacx"]'));
  const button = (re) => open && [...open.querySelectorAll('button')].find((x) => shown(x) && re.test((x.textContent ?? '').trim()));
  try { ${body} } catch (e) { return { ok: false, reason: 'simple.script_error' }; } })`;

/**
 * 정부24 로그인 화면(2026-11-30 실측). 수단 단추는 화면 판에 따라 a.login-link > .type-tit 이거나 button.login-type > .tit 이고, 글자는 둘 다 간편인증이다.
 * 누르면 간편인증 창이 같은 문서나 같은 출처의 iframe(plus.gov.kr/simpleCert.html)에 뜬다.
 */
export const OACX_OPEN_SCRIPT = script(`if (D) return { ok: true, open: true };
  if (button(/인증\\s*완료/)) { button(/^닫기$/)?.click(); return { ok: false, reason: 'simple.no_open_button' }; }
  const link = [...document.querySelectorAll('a, button')].find((c) => shown(c) && [...c.querySelectorAll('*')].some((x) => x.children.length === 0 && (x.textContent ?? '').trim() === '간편인증'));
  if (!link) return { ok: false, reason: 'simple.no_open_button' };
  link.click(); return { ok: true, open: false };`);

export const OACX_READY_SCRIPT = script(`return { ok: true, open: !!D };`);

export const OACX_FILL_SCRIPT = script(`if (!D) return { ok: false, reason: 'simple.no_window' };
  const set = (el, v) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, v);
    for (const t of ['input', 'change', 'keyup']) el.dispatchEvent(new Event(t, { bubbles: true }));
  };
  const name = D.getElementById('oacx_name'), birth = D.getElementById('oacx_birth'), phone = D.getElementById('oacx_phone2');
  if (!birth || !phone) return { ok: false, reason: 'simple.no_window' };
  const tile = [...D.querySelectorAll('label, p, span, a, button, li')].find((x) => shown(x) && x.children.length <= 2 && (x.textContent ?? '').trim() === a.providerName && !x.querySelector('input[type=text]'));
  if (!tile) return { ok: false, reason: 'simple.provider' };
  (tile.closest('label, a, button, li') ?? tile).click();
  set(name, a.name); set(birth, a.birth);
  const prefix = [...D.querySelectorAll('select')].find((s) => shown(s) && [...s.options].some((o) => o.value === '010'));
  if (!prefix || ![...prefix.options].some((o) => o.value === a.prefix)) return { ok: false, reason: 'simple.phone' };
  set(prefix, a.prefix); set(phone, a.rest);
  if (a.carrier) {
    const carrier = [...D.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'SA'));
    if (!carrier) return { ok: false, reason: 'simple.carrier' };
    set(carrier, a.carrier);
  }
  const all = D.getElementById('totalAgree');
  if (!all) return { ok: false, reason: 'simple.agree' };
  if (!all.checked) (D.querySelector('label[for="totalAgree"]') ?? all).click();
  if (!all.checked) return { ok: false, reason: 'simple.agree' };
  if (name.value !== a.name || birth.value !== a.birth || phone.value !== a.rest || prefix.value !== a.prefix) return { ok: false, reason: 'simple.fill_failed' };
  return { ok: true };`);

export const OACX_REQUEST_SCRIPT = script(`const b = D && D.getElementById('oacx-request-btn-pc');
  if (!shown(b)) return { ok: false, reason: 'simple.no_window' };
  b.click(); return { ok: true };`);

export const OACX_COMPLETE_SCRIPT = script(`if (!open) return { ok: true };
  const b = button(/인증\\s*완료/);
  if (!b) return { ok: false, reason: 'simple.no_complete_button' };
  b.click(); return { ok: true };`);

export const OACX_READ_SCRIPT = script(`return { ok: true, state: open ? ${OACX_STATE_SCRIPT}(open) : 'gone' };`);

export type OacxResult = { ok: true } | { ok: false; reason: string };

interface OacxLoginOptions {
  log: EventLog;
  pages: readonly HumanOnlyPage[];
  send<T = Json>(method: string, params: Json, sessionId: string): Promise<T>;
  exposed(targetId: string): TargetState | undefined;
}

/**
 * 사람만 만지는 로그인 화면에서 금고가 대신 하는 한 가지 일(ADR-078): 간편인증 창에 사장님이 카드로 준 이름, 생년월일, 전화번호를 넣고
 * [인증 요청]을 누른다. 승인은 사장님이 자기 폰의 인증 앱에서 한다. 엔진은 값만 넘기고 화면은 만지지 못한다.
 */
export class OacxLogin {
  private readonly o: OacxLoginOptions;

  constructor(o: OacxLoginOptions) {
    this.o = o;
  }

  private refuse(reason: string): OacxResult {
    this.o.log.event('vault.oacx_refused', { reason });
    return { ok: false, reason };
  }

  private loginTarget(p: Json): TargetState | null {
    if (typeof p.targetId !== 'string' || !TARGET_ID_RE.test(p.targetId)) return null;
    const t = this.o.exposed(p.targetId);
    return t && humanOnlyUrl(t.url, this.o.pages) ? t : null;
  }

  private async ev(sid: string, fn: string, args: Json = {}): Promise<Json> {
    const r = await this.o
      .send<{ result?: { value?: unknown }; exceptionDetails?: unknown }>('Runtime.evaluate', { expression: `${fn}(${JSON.stringify(args)})`, returnByValue: true, timeout: 10_000 }, sid)
      .catch(() => null);
    const v = r && !r.exceptionDetails ? r.result?.value : null;
    return v && typeof v === 'object' ? (v as Json) : { ok: false, reason: 'simple.script_error' };
  }

  private answer(p: Json, until: readonly OacxState[]): Promise<OacxState> {
    return oacxAnswer(async () => {
      const t = this.loginTarget(p);
      if (!t) return 'gone';
      const r = await this.ev(t.vaultSession, OACX_READ_SCRIPT);
      return typeof r.state === 'string' ? (r.state as OacxState) : 'open';
    }, until);
  }

  async request(p: Json): Promise<OacxResult> {
    const d = { provider: p.provider, name: p.name, birth: p.birth, phone: p.phone, ...(p.carrier === undefined ? {} : { carrier: p.carrier }) } as SimpleAuthIdentity;
    const bad = checkIdentity(d);
    if (bad) return this.refuse(bad);
    const t = this.loginTarget(p);
    if (!t) return this.refuse('simple.not_login_page');
    const sid = t.vaultSession;
    const end = Date.now() + OPEN_WAIT_MS;
    for (let clicked = false; ; ) {
      const r: Json = await this.ev(sid, clicked ? OACX_READY_SCRIPT : OACX_OPEN_SCRIPT);
      if (r.open === true) break;
      clicked ||= r.ok === true;
      if (Date.now() > end) return this.refuse(clicked ? 'simple.no_window' : 'simple.no_open_button');
      await new Promise((done) => setTimeout(done, POLL_MS));
    }
    const filled = await this.ev(sid, OACX_FILL_SCRIPT, { providerName: OACX_PROVIDERS[d.provider], name: d.name.trim(), birth: d.birth, prefix: d.phone.slice(0, 3), rest: d.phone.slice(3), carrier: d.carrier ?? null });
    if (filled.ok !== true) return this.refuse(String(filled.reason ?? 'simple.fill_failed'));
    const sent = await this.ev(sid, OACX_REQUEST_SCRIPT);
    if (sent.ok !== true) return this.refuse(String(sent.reason));
    if ((await this.answer(p, ['sent', 'notice', 'gone'])) === 'notice') return this.refuse('simple.refused');
    this.o.log.event('vault.oacx_requested', { provider: d.provider });
    return { ok: true };
  }

  async complete(p: Json): Promise<OacxResult> {
    const t = this.loginTarget(p);
    if (!t) return { ok: true };
    const r = await this.ev(t.vaultSession, OACX_COMPLETE_SCRIPT);
    if (r.ok !== true) return this.refuse(String(r.reason));
    return (await this.answer(p, ['notice', 'gone'])) === 'notice' ? this.refuse('simple.not_approved') : { ok: true };
  }
}
