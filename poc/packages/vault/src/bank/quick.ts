import type { EventLog } from '@sax/platform';
import { isSlotScope, profileOf, type SlotScope } from '../protocol.ts';
import type { TargetState } from '../relay/relay.ts';
import type { BankBirthResult } from '../secret/ops.ts';
import { NO_DATA, readBankTable, TABLE_SLOTS } from './table.ts';

type Json = Record<string, unknown>;

const RUN_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TARGET_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ISO = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** 우리은행 기업 빠른조회(ADR-095 결정 2, 실화면 2026-12-21). 창 주소를 바로 열면 화면이 깨져 기업뱅킹 첫 화면에서 [빠른조회]를 연다. */
export const WOORI_BIZ = {
  bank: '0020',
  main: 'https://nbi.wooribank.com/nbi/woori?withyou=bi',
  host: 'nbi.wooribank.com',
} as const;
/** 빠른조회 한 번의 상한(은행 안내). 이만큼 나오면 더 있을 수 있어 기간을 나눠 다시 받는다. */
export const QUICK_ROWS_MAX = 600;
/** 한 번에 묻는 기간. 은행 상한은 12개월이고, 줄이 600을 넘지 않게 짧게 묻는다. */
export const QUICK_SPAN_DAYS = 92;
export const QUICK_WAIT_MS = 30_000;
/** 사장님이 앱 입력 창에 계좌 비밀번호를 넣기를 기다리는 시간 */
export const QUICK_ASK_WAIT_MS = 5 * 60_000;
const POLL_MS = 200;

/** 은행 안내 문구 갈래. 틀린 비밀번호와 잠김은 금고가 기억값을 지운다(은행은 몇 번 틀리면 계좌를 잠근다). */
export function alertKind(text: string): 'pw_wrong' | 'pw_locked' | 'needs_register' | 'no_data' | 'other' {
  const s = text.replace(/\s+/g, ' ');
  if (/(스피드계좌|빠른조회)/.test(s) && /(등록되지|미등록|등록 후|등록하|등록해)/.test(s)) return 'needs_register';
  const lockedNow = /초과(?!\s*(시|하면|할|될|되면))/.test(s) || /(정지(되었|된|상태)|사고|잠겼|잠금)/.test(s);
  if (/비밀번호/.test(s) && lockedNow) return 'pw_locked';
  if (/비밀번호/.test(s) && /(오류|틀|불일치|일치하지|다릅니다|확인)/.test(s)) return 'pw_wrong';
  if (NO_DATA.test(s)) return 'no_data';
  return 'other';
}

export interface QuickRow {
  at: string;
  memo: string;
  note: string;
  out: number;
  in: number;
  balance: number;
}

export type QuickReadResult = { ok: true; rows: QuickRow[]; from: string; to: string } | { ok: false; reason: string; misses?: QuickMiss[]; /** 비밀번호를 은행에 보냈지만 받아들였는지 모른다 */ unconfirmed?: true; /** 은행이 계좌와 비밀번호를 받아들였다. 그 뒤에서 멈췄다 */ signedIn?: true };

export type BankSecretResult = { ok: true; fresh: boolean } | { ok: false; reason: 'needs_user' | 'locked' | 'typing_failed' | 'no_answer' | 'cancelled' | 'denied' | 'not_found' };

type QuickSecret = 'bank_account_password' | 'bank_owner_birth';
/** 계좌 범위(business-b0020-<계좌 해시>)에서 은행 범위(business-b0020) */
const bankScopeOf = (scope: SlotScope): SlotScope => scope.slice(0, scope.lastIndexOf('-')) as SlotScope;

/** 은행 안내 문구에서 숫자와 이름(○○○님, ○○○ 고객)을 가린다 */
export const maskAlert = (s: string): string => s.replace(/[0-9*]+/g, '#').replace(/[가-힣]{2,5}(?=\s*(?:님|고객))/g, '○○○');

export interface BankQuickOptions {
  log: EventLog;
  send<T = Json>(method: string, params: Json, sessionId: string): Promise<T>;
  exposed(targetId: string): TargetState | null | undefined;
  scrub(t: TargetState): Promise<boolean>;
  /** 계좌 비밀번호 칸에 기억값을 넣거나 앱 입력 창으로 물어 넣는다(SecretOps.bankSecret) */
  secret(req: { runId: string; targetId: string; selector: string; scope: SlotScope; waitMs: number; storedOnly: boolean }): Promise<BankSecretResult>;
  /** 개인사업자 대표 생년월일 6자리: 기억값이거나 앱 입력 창으로 받은 값(SecretOps.bankBirth) */
  birth(req: { runId: string; targetId: string; scope: SlotScope; waitMs: number; storedOnly: boolean }): Promise<BankBirthResult>;
  /** 은행이 받아들였다: 1회용으로 받은 값이면 기억한다 */
  authOk(runId: string, kind: QuickSecret, scope: SlotScope): Promise<void>;
  /** 은행이 틀렸다(잠겼다)고 했거나 보낸 뒤 받아들였는지 모른다: 기억값을 지운다 */
  authFailed(kind: QuickSecret, scope: SlotScope): Promise<void>;
  /** 보내기 직전에 기억값에 의심 표시를 단다(on). 답을 못 본 채 앱이 꺼지거나 금고가 끊겨도 다음에는 다시 묻는다. 끝내 보내지 않았으면 푼다 */
  sending(kind: QuickSecret, scope: SlotScope, on: boolean): Promise<void>;
  /** 은행 안내 문구(maskAlert를 거친 것)를 이 PC의 bank-alert.log에만 남긴다. 의견 보내기의 최근 로그에 들지 않는다 */
  alertText?(at: string, texts: string[]): void;
  /** 시험용 가짜 은행 화면 주소. 비우면 실제 우리은행 */
  site?: { main: string; host: string };
  waitMs?: number;
  askWaitMs?: number;
  pollMs?: number;
}

/**
 * 고정 스크립트. 은행 화면 안내(UI.Alert, UI.Confirm, window.alert)는 문구를 모으고 원래대로 띄운다. confirm은 취소로 답한다.
 * 조회가 끝났는지는 빠른조회 요청(BICOM0117)이 끝난 횟수로 본다(XHR loadend).
 */
const HOOK = `function hook() {
  const w = window;
  if (w.__saxBank) return w.__saxBank;
  const st = { alerts: [], done: 0, pending: 0 };
  Object.defineProperty(w, '__saxBank', { value: st, enumerable: false });
  const text = (m) => { const d = document.createElement('div'); d.innerHTML = String(m === undefined ? '' : m); return (d.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 300); };
  w.alert = (m) => { st.alerts.push(text(m)); };
  w.confirm = (m) => { st.alerts.push(text(m)); return false; };
  const U = w.UI;
  if (U && typeof U.Alert === 'function' && !U.Alert.__sax) { const f = U.Alert; U.Alert = function (m) { st.alerts.push(text(m)); return f.apply(this, arguments); }; U.Alert.__sax = true; }
  if (U && typeof U.Confirm === 'function' && !U.Confirm.__sax) { const f = U.Confirm; U.Confirm = function (m) { st.alerts.push(text(m)); return f.apply(this, arguments); }; U.Confirm.__sax = true; }
  const X = XMLHttpRequest.prototype, open = X.open, send = X.send;
  X.open = function (method, url) { this.__saxUrl = String(url); return open.apply(this, arguments); };
  X.send = function () {
    const q = /BICOM0117/.test(this.__saxUrl || '');
    if (q) st.pending++;
    this.addEventListener('loadend', () => { if (q) { st.pending--; st.done++; } });
    return send.apply(this, arguments);
  };
  return st;
}
const vis = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
const mask = (s) => norm(s).replace(/[0-9](?:[0-9,.\\-/ ]*[0-9])?/g, '#').slice(0, 40);
const BTN_TYPES = ['button', 'submit', 'image'];
const roleOf = (e) => {
  const tag = e.tagName;
  if (tag === 'INPUT') { const t = (e.type || 'text').toLowerCase(); if (t === 'password') return 'secret'; if (BTN_TYPES.includes(t)) return 'button'; return ['text', 'tel', 'number', 'search', ''].includes(t) ? 'textbox' : null; }
  if (tag === 'BUTTON' || e.getAttribute('role') === 'button') return 'button';
  if (tag === 'A' && (e.hasAttribute('href') || e.hasAttribute('onclick'))) return 'button';
  return null;
};
const nameOf = (e) => {
  const lb = e.id ? document.querySelector('label[for="' + CSS.escape(e.id) + '"]') : null;
  const own = e.tagName === 'INPUT' && BTN_TYPES.includes((e.type || '').toLowerCase()) ? e.value : e.tagName === 'INPUT' ? '' : e.textContent;
  return mask(e.getAttribute('aria-label') || e.getAttribute('title') || (lb && lb.textContent) || e.getAttribute('placeholder') || own || e.getAttribute('alt') || '');
};
const SAFE_ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const pick = (h, role) => {
  if (!h) return null;
  if (h.id) { const e = document.getElementById(h.id); return e && vis(e) && roleOf(e) === role ? e : null; }
  if (h.name) { for (const e of document.querySelectorAll('input, button, a, [role=button]')) if (vis(e) && roleOf(e) === role && nameOf(e) === h.name) return e; }
  return null;
};
const el = (h, role, sel) => (h ? pick(h, role) : document.querySelector(sel));
const guessed = (h) => !!(h.from || h.to || h.query);
const loginShown = () => ['#c049624Frm', '#c049624Pwd', '[data-sax-pw="1"]'].some((q) => vis(document.querySelector(q)));`;

const script = (body: string) => `((a) => { ${HOOK}\n try { ${body} } catch (e) { return { ok: false, reason: 'script_error' }; } })`;

/**
 * 화면이 바뀌어 고정 선택자로 못 찾은 칸이나 단추(ADR-095 결정 11). hint는 엔진이 위치 찾기 모델로 고른 것(id 또는 접근성 이름)이다.
 * 비밀번호 칸은 모델에 맡기지 않는다: 계좌번호 칸과 같은 양식의 보이는 비밀번호 칸이 하나일 때만 쓴다.
 */
export const QUICK_SLOTS = {
  open: { role: 'button', describe: '빠른조회 창을 여는 스피드계좌조회(거래내역 조회) 단추', namePattern: '스피드|빠른|조회' },
  account: { role: 'textbox', describe: '빠른조회 1단계 계좌번호 입력칸', namePattern: '계좌' },
  owner: { role: 'textbox', describe: '빠른조회 1단계 생년월일 또는 사업자등록번호 입력칸', namePattern: '생년월일|사업자|주민' },
  submit1: { role: 'button', describe: '빠른조회 1단계(계좌번호, 비밀번호 넣은 뒤) 조회 단추', namePattern: '조회|확인' },
  from: { role: 'textbox', describe: '빠른조회 2단계 조회기간 시작일 입력칸', namePattern: '시작|조회기간|부터' },
  to: { role: 'textbox', describe: '빠른조회 2단계 조회기간 종료일 입력칸', namePattern: '종료|조회기간|까지' },
  query: { role: 'button', describe: '빠른조회 2단계 조회기간을 넣은 뒤 누르는 조회 단추', namePattern: '조회' },
  ...TABLE_SLOTS,
} as const;
export type QuickSlot = keyof typeof QUICK_SLOTS;
export type QuickHint = { id: string } | { name: string };
export type QuickHints = Partial<Record<QuickSlot, QuickHint>>;
export interface QuickMiss {
  slot: QuickSlot;
  role: string;
  describe: string;
  namePattern: string;
  listing: Array<{ n: number; name: string; id: string | null }>;
}

/** 엔진이 준 힌트를 받아도 되는가(모양만 본다. 실제 칸인지는 화면 안 pick이 역할로 다시 본다) */
export function parseHints(v: unknown): QuickHints | null {
  if (v === undefined) return {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: QuickHints = {};
  for (const [k, h] of Object.entries(v as Json)) {
    if (!(k in QUICK_SLOTS) || !h || typeof h !== 'object') return null;
    const x = h as Json;
    if (typeof x.id === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(x.id) && x.name === undefined) out[k as QuickSlot] = { id: x.id };
    else if (typeof x.name === 'string' && x.name.length > 0 && x.name.length <= 40 && x.id === undefined) out[k as QuickSlot] = { name: x.name };
    else return null;
  }
  return out;
}

/** 같은 역할의 보이는 요소 목록. 입력값과 3자리 넘는 숫자는 넣지 않는다(엔진이 모델에 보낼 수 있는 모양만). */
export const LIST_SCRIPT = script(`const out = [];
  for (const e of document.querySelectorAll('input, button, a, [role=button]')) {
    if (out.length >= 80) break;
    if (!vis(e) || roleOf(e) !== a.role) continue;
    out.push({ n: out.length + 1, name: nameOf(e), id: e.id && SAFE_ID.test(e.id) ? e.id : null });
  }
  return { ok: true, listing: out };`);

/** 첫 화면이 다 떴나. 보안 프로그램 설치 안내가 떠 있으면 [아니요]를 누른다. */
export const MAIN_SCRIPT = script(`if (location.hostname !== a.host) return { ok: false, reason: 'wrong_host' };
  const complete = document.readyState === 'complete';
  const canOpen = complete && (a.h.open ? !!pick(a.h.open, 'button') : !!window.c056154 && typeof window.c056154.showSpeedDialog === 'function' && !!window.UI);
  if (!canOpen) return { ok: true, ready: false, complete };
  hook();
  for (const b of document.querySelectorAll('button, a')) if (vis(b) && (b.textContent || '').trim() === '아니요') b.click();
  return { ok: true, ready: true, complete };`);

export const OPEN_SCRIPT = script(`const st = hook(); st.alerts.length = 0;
  if (a.h.open) { const b = pick(a.h.open, 'button'); if (!b) return { ok: false }; setTimeout(() => b.click(), 10); return { ok: true }; }
  setTimeout(() => window.c056154.showSpeedDialog('1'), 10); return { ok: true };`);

/** 1단계 칸(계좌번호, 비밀번호, 생년월일·사업자등록번호)과 [조회]가 보이는가. 못 찾은 칸을 돌려준다. */
export const STEP1_SCRIPT = script(`hook();
  const acc = el(a.h.account, 'textbox', '#c049624accNo'), own = el(a.h.owner, 'textbox', '#c049624Psnbizpeno7');
  let pw = document.getElementById('c049624Pwd');
  if (!vis(pw) && vis(acc) && acc.form) { const c = [...acc.form.querySelectorAll('input[type=password]')].filter(vis); pw = c.length === 1 ? c[0] : null; }
  if (vis(pw) && pw.id !== 'c049624Pwd') pw.setAttribute('data-sax-pw', '1');
  const submit = a.h.submit1 ? pick(a.h.submit1, 'button') : window.c049624 && typeof window.c049624.doSubmit === 'function';
  const missing = [];
  if (!vis(acc)) missing.push('account');
  if (!vis(own)) missing.push('owner');
  if (!vis(pw)) missing.push('pw');
  if (!submit) missing.push('submit1');
  return { ok: true, ready: missing.length === 0, missing, pw: vis(pw) ? (pw.id === 'c049624Pwd' ? '#c049624Pwd' : '[data-sax-pw="1"]') : null };`);

/** 비밀이 아닌 칸을 채우고 되읽는다. 마스크가 글자를 바꾸면 숫자만 맞으면 된다. */
export const FILL_SCRIPT = script(`hook();
  const put = (e, v) => {
    if (!e) return false;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    e.focus(); set.call(e, v);
    for (const t of ['input', 'keyup', 'change']) e.dispatchEvent(new Event(t, { bubbles: true }));
    e.blur();
    return String(e.value).replace(/[^0-9]/g, '') === v;
  };
  return { ok: put(el(a.h.account, 'textbox', '#c049624accNo'), a.account) && (a.owner === null || put(el(a.h.owner, 'textbox', '#c049624Psnbizpeno7'), a.owner)) };`);

/**
 * 1단계 [조회]. 끝은 2단계 기간 칸이 뜨거나 안내가 뜨는 것이다.
 * 은행 스크립트는 13자리가 아닌 계좌를 외화(div B)로 보고 통화를 고르라고 막는다(currencyAcctCheck, 2026-12-22). 앱은 원화 계좌만 받으므로 KRW를 고른다.
 * 생년월일은 여기서 넣고, 은행 스크립트가 보낼 값을 다 읽은 뒤(doSubmit은 한 번에 읽는다) 칸을 비운다.
 */
export const SUBMIT1_SCRIPT = script(`const st = hook(); st.alerts.length = 0;
  const old = el(a.h.from, 'textbox', '#c055998Frm #staDt'); if (old) old.__saxOld = true;
  const b = a.h.submit1 ? pick(a.h.submit1, 'button') : null;
  if (a.h.submit1 && !b) return { ok: false };
  const own = a.birth ? el(a.h.owner, 'textbox', '#c049624Psnbizpeno7') : null;
  if (a.birth) {
    if (!own) return { ok: false };
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(own, a.birth);
    for (const t of ['input', 'change']) own.dispatchEvent(new Event(t, { bubbles: true }));
    if (own.value !== a.birth) { own.value = ''; return { ok: false }; }
  }
  const f = document.getElementById('c049624Frm');
  if (f && f.div && f.curcd3 && f.div.value === 'B' && !f.curcd3.value) {
    const won = f.querySelector('#curcd3 button[value=KRW]');
    if (won) won.click();
    if (f.curcd3.value !== 'KRW') { if (own) own.value = ''; return { ok: false }; }
  }
  st.before = st.done + st.pending;
  setTimeout(() => { try { if (b) b.click(); else window.c049624.doSubmit(); } finally { if (own) own.value = ''; } }, 10);
  return { ok: true };`);

/**
 * 2단계 기간 화면이 떴나. bankPanel은 은행의 고정 칸으로 찾았다는 뜻이고, 그때만 비밀번호를 받아들인 것으로 본다.
 * 힌트가 하나라도 있으면 모델이 고른 칸이다. 1단계 화면이 아직 보이는데 그 칸을 기간 화면으로 보면 [조회]로 비밀번호를 또 보낼 수 있어 뜨지 않은 것으로 본다(2026-12-22 검수).
 */
export const STEP2_SCRIPT = script(`const st = hook();
  const s = el(a.h.from, 'textbox', '#c055998Frm #staDt'), e = el(a.h.to, 'textbox', '#c055998Frm #edDt');
  const q = a.h.query ? pick(a.h.query, 'button') : window.c055998 && typeof window.c055998.doSubmit === 'function';
  const missing = [];
  if (!s || s.__saxOld || !vis(s)) missing.push('from');
  if (!e || !vis(e)) missing.push('to');
  if (!q) missing.push('query');
  const login = loginShown();
  return { ok: true, ready: missing.length === 0 && !(guessed(a.h) && login), bankPanel: missing.length === 0 && !guessed(a.h), login, missing, alerts: st.alerts.splice(0), left: typeof st.before === 'number' ? st.done + st.pending > st.before : null };`);

/** 2단계: 기간을 넣고 되읽은 뒤 [조회]. 은행은 표를 다시 만들지 않고 줄만 갈아 끼우므로(실화면 스크립트 2026-12-22) 앞 조회의 줄에 표시를 달아 새 줄만 읽고, 은행이 센 줄 수(totCnt)도 비워 이번 조회의 수만 본다. */
export const QUERY_SCRIPT = script(`const st = hook(); st.alerts.length = 0;
  if (guessed(a.h) && loginShown()) return { ok: false };
  const put = (e, v) => { if (!e) return false; e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); return e.value === v; };
  if (!put(el(a.h.from, 'textbox', '#c055998Frm #staDt'), a.from) || !put(el(a.h.to, 'textbox', '#c055998Frm #edDt'), a.to)) return { ok: false, reason: 'period_not_set' };
  for (const r of document.querySelectorAll('table tr')) r.__saxOld = true;
  if (window.c055998) window.c055998.totCnt = null;
  const n = st.done;
  if (a.h.query) { const b = pick(a.h.query, 'button'); if (!b) return { ok: false }; setTimeout(() => b.click(), 10); }
  else setTimeout(() => window.c055998.doSubmit(''), 10);
  return { ok: true, n };`);

/**
 * 거래내역 표는 은행 [파일저장]이 쓰는 전체 줄 표(#dataTableAll)만 읽는다. 보이는 표는 20줄 한 쪽이라(결정 8) 대신 읽으면 나머지 줄을 잃는다.
 * 이 표가 없어지면 site_changed다.
 */
const TABLE = `const table = document.getElementById('dataTableAll');`;

/** 이번 조회가 끝났나. 은행이 조회를 거절한 까닭은 안내창이 아니라 보이는 표(#dataTable)의 한 칸짜리 줄로 나온다(실화면 스크립트 2026-12-22). 그 줄을 0줄로 읽지 않는다. */
export const DONE_SCRIPT = script(`const st = hook();
  ${TABLE}
  const newRows = (t) => { const all = t ? [...t.tBodies].flatMap((b) => [...b.rows]) : []; return all.length && all.every((r) => !r.__saxOld) ? all : []; };
  const rows = newRows(table), shown = newRows(document.getElementById('dataTable'));
  const said = !rows.length && shown.length === 1 && shown[0].cells.length === 1 ? [norm(shown[0].textContent).slice(0, 300)] : [];
  const s = el(a.h.from, 'textbox', '#c055998Frm #staDt'), e = el(a.h.to, 'textbox', '#c055998Frm #edDt');
  return { ok: true, n: st.done, pending: st.pending, table: !!table, fresh: rows.length > 0, rows: rows.length, count: window.c055998 && typeof window.c055998.totCnt === 'number' ? window.c055998.totCnt : null, tables: [...document.querySelectorAll('table')].filter((t) => SAFE_ID.test(t.id)).slice(0, 10).map((t) => t.id + ':' + [...t.tBodies].reduce((n, b) => n + b.rows.length, 0)).join('.').slice(0, 80), alerts: st.alerts.concat(said), period: s && e ? [s.value, e.value] : null };`);

/** 전체 줄 표. 머리줄로 열을 찾는다(ADR-095 결정 8). */
export const READ_SCRIPT = script(`hook();
  ${TABLE}
  if (!table) return { ok: false, reason: 'table_missing' };
  const head = [...table.querySelectorAll('thead th')].map((x) => norm(x.textContent));
  const rows = [];
  for (const b of table.tBodies) for (const r of b.rows) { if (rows.length > a.max) break; rows.push([...r.cells].map((c) => norm(c.textContent))); }
  return { ok: true, head, rows, count: window.c055998 && typeof window.c055998.totCnt === 'number' ? window.c055998.totCnt : null };`);

const HEAD = { at: '거래일시', memo: '적요', note: '기재내용', out: '찾으신금액', in: '맡기신금액', balance: '거래후잔액' } as const;
const headKey = (s: string) => s.replace(/\s+/g, '').replace(/\(원\)$/, '');

/** 못 읽은 칸의 모양만(숫자 묶음은 9, 글자는 x): 로그에 값을 남기지 않고 은행 표기가 무엇과 달랐는지 안다 */
const cellShape = (col: string, s: string): string => `${col}:${s.replace(/[0-9]+/g, '9').replace(/[^0-9.:\-,\s]+/g, 'x').replace(/[\s,]/g, '_')}`.slice(0, 40);

/** 표 줄 → 거래. 읽지 못한 줄은 빼지 않고 표 전체를 실패로 본다. */
export function parseQuickTable(head: string[], rows: string[][], from: string, to: string): { ok: true; rows: QuickRow[] } | { ok: false; reason: string; shape?: string } {
  const keys = head.map(headKey);
  const col = Object.fromEntries(Object.entries(HEAD).map(([k, h]) => [k, keys.indexOf(h)])) as Record<keyof typeof HEAD, number>;
  if (Object.values(col).some((i) => i < 0)) return { ok: false, reason: 'site_changed' };
  if (rows.length === 1 && rows[0]!.length < head.length && NO_DATA.test(rows[0]!.join(' '))) return { ok: true, rows: [] };
  const money = (s: string, signed: boolean): number | null => {
    const v = s.replace(/[\s원]/g, '');
    if (v === '') return 0;
    if (!(signed ? /^-?[0-9]{1,3}(,[0-9]{3})*$|^-?[0-9]+$/ : /^[0-9]{1,3}(,[0-9]{3})*$|^[0-9]+$/).test(v)) return null;
    const n = Number(v.replace(/,/g, ''));
    return Number.isSafeInteger(n) ? n : null;
  };
  const out: QuickRow[] = [];
  for (const r of rows) {
    if (r.length !== head.length) return { ok: false, reason: 'site_changed' };
    const m = /^(\d{4})[.-](\d{2})[.-](\d{2})\s*(\d{2})[.:](\d{2})[.:](\d{2})$/.exec(r[col.at]!);
    const o = money(r[col.out]!, false);
    const i = money(r[col.in]!, false);
    const bal = money(r[col.balance]!, true);
    if (!m || o === null || i === null || bal === null || r[col.balance]!.trim() === '') {
      const bad = !m ? 'at' : o === null ? 'out' : i === null ? 'in' : 'balance';
      return { ok: false, reason: 'site_changed', shape: cellShape(bad, r[col[bad]]!) };
    }
    const day = `${m[1]}-${m[2]}-${m[3]}`;
    if (day < from || day > to) return { ok: false, reason: 'site_changed' };
    out.push({ at: `${day} ${m[4]}:${m[5]}:${m[6]}`, memo: r[col.memo]!, note: r[col.note]!, out: o, in: i, balance: bal });
  }
  return { ok: true, rows: out };
}

const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const days = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
const dotted = (iso: string) => iso.replace(/-/g, '.');

/**
 * 빠른조회로 한 계좌의 거래내역을 받는다(ADR-095 결정 2·5·8). 계좌 비밀번호를 넣은 화면은 엔진이 읽지 못하므로(오염 상태) 화면 걷기와 표 읽기를 모두 금고가 한다.
 * 2단계 기간 화면이 뜨면 비밀번호를 받아들인 것으로 보고 기억한다: 은행 스크립트는 1단계 요청에 result=true를 받아야만 이 화면을 부르고, 기간 조회에는 비밀번호를 보내지 않는다(2026-12-22). 힌트로 찾은 화면은 첫 기간 조회의 답을 봐야 기억한다. 틀렸다고 하거나 받아들였는지 모르면 지워, 사장님이 다시 넣기 전에는 보내지 않는다.
 * 비밀번호를 보낸 뒤 못 찾은 칸이 있어 엔진이 힌트를 들고 다시 부르면, 처음부터 다시 하지 않고 열려 있는 그 화면에서 잇는다(submitted).
 */
export class BankQuickReader {
  private readonly o: BankQuickOptions;
  private busy = false;
  private submitted: { runId: string; targetId: string; scope: SlotScope; birth: boolean; accepted: boolean } | null = null;

  constructor(o: BankQuickOptions) {
    this.o = o;
  }

  /** 실행이 끝났다. 비밀번호를 보냈는데 은행 답을 끝내 못 본 채면(엔진이 힌트를 못 찾아 다시 안 불렀거나 도중에 끊겼다) 기억값을 지운다 */
  async runEnded(runId: string): Promise<void> {
    if (this.submitted?.runId === runId) await this.dropSubmitted();
  }

  private async dropSubmitted(): Promise<void> {
    const s = this.submitted;
    this.submitted = null;
    if (!s || s.accepted) return;
    await this.o.authFailed('bank_account_password', s.scope);
    if (s.birth) await this.o.authFailed('bank_owner_birth', bankScopeOf(s.scope));
  }

  private async markSending(scope: SlotScope, birth: boolean, on: boolean): Promise<void> {
    await this.o.sending('bank_account_password', scope, on);
    if (birth) await this.o.sending('bank_owner_birth', bankScopeOf(scope), on);
  }

  private async accept(): Promise<void> {
    const s = this.submitted;
    if (!s || s.accepted) return;
    s.accepted = true;
    await this.o.authOk(s.runId, 'bank_account_password', s.scope);
    if (s.birth) await this.o.authOk(s.runId, 'bank_owner_birth', bankScopeOf(s.scope));
  }

  private refuse(reason: string): QuickReadResult {
    this.o.log.event('vault.bank_quick_refused', { reason });
    return { ok: false, reason };
  }

  async read(p: Json): Promise<QuickReadResult> {
    const { runId, targetId, bank, account, owner, scope, from, to } = p;
    if (typeof runId !== 'string' || !RUN_ID_RE.test(runId) || typeof targetId !== 'string' || !TARGET_ID_RE.test(targetId)) return this.refuse('bad_params');
    if (bank !== WOORI_BIZ.bank) return this.refuse('unsupported_bank');
    if (typeof account !== 'string' || !/^[0-9]{10,14}$/.test(account) || typeof owner !== 'string' || !/^(?:[0-9]{10}|birth)$/.test(owner)) return this.refuse('bad_params');
    if (!isSlotScope('bank_account_password', scope) || !scope.includes(`-b${WOORI_BIZ.bank}-`) || profileOf(scope) !== 'business') return this.refuse('bad_scope');
    if (typeof from !== 'string' || typeof to !== 'string' || !ISO.test(from) || !ISO.test(to) || from > to || days(from, to) > 400) return this.refuse('bad_period');
    const hints = parseHints(p.hints);
    if (!hints) return this.refuse('bad_hints');
    const t = this.o.exposed(targetId);
    if (!t) return this.refuse('target_not_exposed');
    if (this.busy) return this.refuse('busy');
    const afterSubmit = this.submitted?.runId === runId && this.submitted.targetId === targetId && this.submitted.scope === scope;
    if (!afterSubmit) {
      await this.dropSubmitted();
      if (t.win?.phase === 'tainted') await this.o.scrub(t);
      if (t.win) return this.refuse('secret_window_open');
      if (this.busy) return this.refuse('busy');
    }
    this.busy = true;
    try {
      const r = await this.run(t, runId, targetId, account, owner, scope, from, to, p.unattended === true, hints);
      if (!r.ok) {
        this.refuse(r.reason);
        const passwordRefused = r.reason === 'pw_wrong' || r.reason === 'pw_locked';
        if (this.submitted && passwordRefused) {
          this.submitted.accepted = false;
          if (this.submitted.birth) await this.o.authOk(runId, 'bank_owner_birth', bankScopeOf(scope));
          this.submitted.birth = false;
        }
        const signedIn = this.submitted?.accepted === true;
        const unconfirmed = this.submitted !== null && !this.submitted.accepted && !passwordRefused && r.reason !== 'needs_register';
        if (!r.misses) await this.dropSubmitted();
        return unconfirmed ? { ...r, unconfirmed } : signedIn ? { ...r, signedIn } : r;
      }
      this.submitted = null;
      this.o.log.event('vault.bank_quick_read', { rows: r.rows.length });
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

  private async until<T extends Json>(sid: string, fn: string, args: Json, done: (v: T) => boolean, waitMs = this.o.waitMs ?? QUICK_WAIT_MS): Promise<T | null> {
    const end = Date.now() + waitMs;
    for (;;) {
      const v = await this.evalOrNullWhileNavigating<T>(sid, fn, args);
      if (v && done(v)) return v;
      if (Date.now() >= end) return v;
      await new Promise((r) => setTimeout(r, this.o.pollMs ?? POLL_MS));
    }
  }

  private async missing(sid: string, slots: QuickSlot[]): Promise<QuickReadResult> {
    const byRole = new Map<string, QuickMiss['listing']>();
    const misses: QuickMiss[] = [];
    for (const slot of slots) {
      const role = QUICK_SLOTS[slot].role;
      if (!byRole.has(role)) byRole.set(role, (await this.evalOrNullWhileNavigating<{ ok: boolean; listing?: QuickMiss['listing'] }>(sid, LIST_SCRIPT, { role, h: {} }))?.listing ?? []);
      misses.push({ slot, ...QUICK_SLOTS[slot], listing: byRole.get(role)! });
    }
    this.o.log.event('vault.bank_quick_missing', { slots: slots.join(',') });
    return { ok: false, reason: 'site_changed', misses };
  }

  /** 첫 화면부터 비밀번호를 넣고 [조회]를 누르기까지. 끝까지 갔으면 null */
  private async signIn(t: TargetState, runId: string, targetId: string, account: string, owner: string, scope: SlotScope, storedOnly: boolean, h: QuickHints): Promise<QuickReadResult | null> {
    const sid = t.vaultSession;
    const site = this.o.site ?? WOORI_BIZ;
    const nav = await this.o.send<{ errorText?: string }>('Page.navigate', { url: site.main }, sid).catch(() => null);
    if (!nav || nav.errorText) {
      this.o.log.event('vault.bank_quick_unreachable', { error: String(nav?.errorText ?? 'navigate_failed').slice(0, 60) });
      return { ok: false, reason: 'site_unreachable' };
    }
    const main = await this.until<{ ok: boolean; ready?: boolean; complete?: boolean; reason?: string }>(sid, MAIN_SCRIPT, { host: site.host, h }, (v) => v.ok && v.ready === true);
    if (main?.reason === 'wrong_host') return { ok: false, reason: 'wrong_host' };
    if (!main?.ok || !main.ready) return main?.complete ? this.missing(sid, ['open']) : { ok: false, reason: 'site_timeout' };
    if (!(await this.evalOrNullWhileNavigating(sid, OPEN_SCRIPT, { h }))?.ok) return this.missing(sid, ['open']);
    const step1 = await this.until<{ ok: boolean; ready: boolean; missing: string[]; pw: string | null }>(sid, STEP1_SCRIPT, { h }, (v) => v.ready);
    if (!step1?.ready || !step1.pw) {
      const slots = (step1?.missing ?? []).filter((m): m is QuickSlot => m in QUICK_SLOTS);
      return slots.length ? this.missing(sid, slots) : { ok: false, reason: 'site_changed' };
    }
    const byBirth = owner === 'birth';
    if (!(await this.evalOrNullWhileNavigating<{ ok: boolean }>(sid, FILL_SCRIPT, { account, owner: byBirth ? null : owner, h }))?.ok) return { ok: false, reason: 'site_changed' };
    let birth: string | null = null;
    while (byBirth && birth === null) {
      const b = await this.o.birth({ runId, targetId, scope: bankScopeOf(scope), waitMs: this.o.askWaitMs ?? QUICK_ASK_WAIT_MS, storedOnly });
      if (b.ok) birth = b.birth;
      else if (!this.o.exposed(targetId)) return { ok: false, reason: 'tab_lost' };
      else if (b.reason !== 'invalid') return { ok: false, reason: b.reason };
    }
    const pw = await this.o.secret({ runId, targetId, selector: step1.pw, scope, waitMs: this.o.askWaitMs ?? QUICK_ASK_WAIT_MS, storedOnly });
    if (!pw.ok && !this.o.exposed(targetId)) return { ok: false, reason: 'tab_lost' };
    if (!pw.ok) return { ok: false, reason: pw.reason };
    this.submitted = { runId, targetId, scope, birth: byBirth, accepted: false };
    await this.markSending(scope, byBirth, true);
    const sent = await this.evalOrNullWhileNavigating<{ ok: boolean }>(sid, SUBMIT1_SCRIPT, { birth, h });
    if (sent && !sent.ok) {
      this.submitted = null;
      await this.markSending(scope, byBirth, false);
      return this.missing(sid, ['submit1']);
    }
    return null;
  }

  private async run(t: TargetState, runId: string, targetId: string, account: string, owner: string, scope: SlotScope, from: string, to: string, storedOnly: boolean, h: QuickHints): Promise<QuickReadResult> {
    const sid = t.vaultSession;
    const failed = this.submitted ? null : await this.signIn(t, runId, targetId, account, owner, scope, storedOnly, h);
    if (failed) return failed;
    let alerts: string[] = [];
    const step2 = await this.until<{ ok: boolean; ready: boolean; bankPanel: boolean; login: boolean; missing: string[]; alerts: string[]; left: boolean | null }>(sid, STEP2_SCRIPT, { h }, (v) => {
      alerts = [...alerts, ...(v.alerts ?? [])];
      return v.ready || alerts.length > 0;
    });
    this.o.log.event('vault.bank_quick_login', { request_left: typeof step2?.left === 'boolean' ? step2.left : 'unknown', ready: step2?.ready === true, login_shown: step2?.login ?? 'unknown', alerts: alerts.length });
    if (alerts.length) return { ok: false, reason: this.refusal('login', alerts) };
    if (!step2?.ready) {
      if (step2?.login) return { ok: false, reason: 'site_timeout' };
      const slots = (step2?.missing ?? []).filter((m): m is QuickSlot => m in QUICK_SLOTS);
      return slots.length ? this.missing(sid, slots) : { ok: false, reason: 'site_timeout' };
    }
    if (step2.left && step2.bankPanel) await this.accept();
    const rows: QuickRow[] = [];
    for (let s = from; s <= to; s = addDays(s, QUICK_SPAN_DAYS)) {
      const e = addDays(s, QUICK_SPAN_DAYS - 1) < to ? addDays(s, QUICK_SPAN_DAYS - 1) : to;
      const r = await this.span(sid, s, e, h);
      if (!r.ok) return r;
      rows.push(...r.rows);
    }
    return { ok: true, rows, from, to };
  }

  private refusal(at: 'login' | 'query', texts: string[]): string {
    const kinds = texts.map(alertKind);
    this.o.alertText?.(at, texts.map(maskAlert));
    this.o.log.event('vault.bank_quick_alert', { at, kind: kinds[0]! });
    return (['pw_locked', 'pw_wrong', 'needs_register'] as const).find((k) => kinds.includes(k)) ?? 'site_alert';
  }

  /** 한 기간을 받는다. 600줄이 나오면 더 있을 수 있어 반으로 나눠 다시 받는다. */
  private async span(sid: string, from: string, to: string, h: QuickHints): Promise<{ ok: true; rows: QuickRow[] } | { ok: false; reason: string; misses?: QuickMiss[] }> {
    const r = await this.query(sid, from, to, h);
    if (!r.ok) return r;
    if (r.rows.length < QUICK_ROWS_MAX) return r;
    if (from === to) return { ok: false, reason: 'too_many_rows' };
    const mid = addDays(from, Math.floor(days(from, to) / 2) - 1);
    const a = await this.span(sid, from, mid, h);
    if (!a.ok) return a;
    const b = await this.span(sid, addDays(mid, 1), to, h);
    if (!b.ok) return b;
    return { ok: true, rows: [...a.rows, ...b.rows] };
  }

  private async query(sid: string, from: string, to: string, h: QuickHints): Promise<{ ok: true; rows: QuickRow[] } | { ok: false; reason: string; misses?: QuickMiss[] }> {
    const q = await this.evalOrNullWhileNavigating<{ ok: boolean; reason?: string; n?: number }>(sid, QUERY_SCRIPT, { from: dotted(from), to: dotted(to), h });
    if (!q?.ok || typeof q.n !== 'number') return { ok: false, reason: q?.reason === 'period_not_set' ? 'period_not_set' : 'site_changed' };
    const n = q.n;
    const d = await this.until<{ ok: boolean; n: number; pending: number; table: boolean; fresh: boolean; rows: number; count: number | null; tables: string; alerts: string[]; period: [string, string] | null }>(sid, DONE_SCRIPT, { h }, (v) => (v.n > n && !v.pending && v.fresh) || v.alerts.length > 0);
    if (d?.alerts.length) {
      const kinds = d.alerts.map(alertKind);
      const reason = this.refusal('query', d.alerts);
      if (!kinds.every((k) => k === 'no_data')) return { ok: false, reason };
      await this.accept();
      return { ok: true, rows: [] };
    }
    if (!d || d.n <= n || d.pending || !d.fresh) {
      this.o.log.event('vault.bank_quick_wait', d ? { requests: d.n - n, pending: d.pending, table: d.table, fresh: d.fresh, rows: d.rows, count: d.count ?? 'unknown', tables: d.tables } : { requests: 'unknown' });
      return { ok: false, reason: d && d.n > n && !d.pending && !d.table ? 'site_changed' : 'site_timeout' };
    }
    const tableIsForThisPeriod = !!d.period && d.period[0] === dotted(from) && d.period[1] === dotted(to);
    if (!tableIsForThisPeriod) return { ok: false, reason: 'period_not_set' };
    await this.accept();
    const t = await this.evalOrNullWhileNavigating<{ ok: boolean; reason?: string; head?: string[]; rows?: string[][]; count?: number | null }>(sid, READ_SCRIPT, { max: QUICK_ROWS_MAX + 1, h });
    if (!t?.ok || !t.head || !t.rows) return { ok: false, reason: 'site_changed' };
    const fixed = parseQuickTable(t.head, t.rows, from, to);
    if (typeof t.count === 'number' && t.count !== (fixed.ok ? fixed.rows.length : t.rows.length)) {
      this.o.log.event('vault.bank_quick_count', { count: t.count, rows: t.rows.length });
      return { ok: false, reason: 'site_changed' };
    }
    if (fixed.ok || fixed.reason !== 'site_changed') return fixed;
    this.o.log.event('vault.bank_quick_unread', { shape: fixed.shape ?? 'columns', rows: t.rows.length });
    const r = readBankTable(t.head, t.rows, h, from, to);
    if (!r.ok && r.misses) this.o.log.event('vault.bank_quick_missing', { slots: r.misses.map((m) => m.slot).join(',') });
    return r;
  }
}
