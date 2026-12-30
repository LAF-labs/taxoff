import { amountInput, bizNoInput, checkFields, dateInput, emailInput, keys, kvField, LIMITS, selectInput, textInput } from './fields.js';
import { pickList, pickModal } from './shell-ui.js';

export const ADDRESS_ASK = 'gov24.address_card';

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  if (tag === 'tr' && typeof attrs?.onclick === 'function') {
    el.tabIndex = 0;
    el.addEventListener('keydown', (e) => {
      if (e.target === el && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        el.click();
      }
    });
  }
  return el;
}

const SVG = 'http://www.w3.org/2000/svg';
const ICONS = {
  chat: [20, 'M3.5 5.5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-3.5 3v-3a2 2 0 0 1-2-2z'],
  docs: [20, 'M3 6.5V15a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 17 15V8a1.5 1.5 0 0 0-1.5-1.5H10L8.5 4.5h-4A1.5 1.5 0 0 0 3 6z'],
  cps: [20, 'M10.25 7a2.75 2.75 0 1 1-5.5 0a2.75 2.75 0 1 1 5.5 0z', 'M2.5 16c.6-2.6 2.6-4 5-4s4.4 1.4 5 4', 'M13 4.6a2.6 2.6 0 0 1 0 5', 'M14.5 12.2c1.6.5 2.6 1.8 3 3.8'],
  biz: [20, 'M3.5 16.5V5.5l6.5-2.5 6.5 2.5v11', 'M2.5 16.5h15', 'M8 16.5v-4h4v4'],
  bundle: [20, 'M3.5 7h13v8.5a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5z', 'M2.5 4h15v3h-15z', 'M8 10.5h4'],
  activity: [20, 'M6 5h10M6 10h10M6 15h10M3 5h.5M3 10h.5M3 15h.5'],
  update: [20, 'M10 3v9M6 8.5l4 4 4-4', 'M4 15.5h12'],
  settings: [20, 'M12.5 10a2.5 2.5 0 1 1-5 0a2.5 2.5 0 1 1 5 0z', 'M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4'],
  pc: [16, 'M2 3.5h12v7.5H2z', 'M6 13.5h4M8 11v2.5'],
  lock: [16, 'M4.5 7h7A1.5 1.5 0 0 1 13 8.5v4a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 3 12.5v-4A1.5 1.5 0 0 1 4.5 7z', 'M5.5 7V5a2.5 2.5 0 0 1 5 0v2'],
  phone: [16, 'M6 1.5h4A1.5 1.5 0 0 1 11.5 3v10a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 13V3A1.5 1.5 0 0 1 6 1.5z', 'M7 12h2'],
  chevron: [10, 'M2 3.5 5 6.5 8 3.5'],
  chevronLeft: [16, 'M10 3 5 8l5 5'],
  warn: [16, 'M8 2.5 14 13H2z', 'M8 6.5v3M8 11.2v.1'],
  key: [16, 'M8.5 10.5a3 3 0 1 1-6 0a3 3 0 1 1 6 0z', 'M7.7 8.3 13.5 2.5M11.5 4.5l1.5 1.5'],
  mail: [16, 'M2.5 3.5h11a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z', 'M2 4l6 5 6-5'],
  plus: [16, 'M8 3v10M3 8h10'],
  file: [16, 'M4 2h5l3 3v9H4z', 'M9 2v3h3'],
  receipt: [16, 'M4 2h8v12l-2-1.3L8 14l-2-1.3L4 14z', 'M6 5.5h4M6 8h4M6 10.5h2'],
  contract: [16, 'M4 2h5l3 3v9H4z', 'M9 2v3h3', 'M6 7.5h3', 'M5.8 11.6c.9-1.2 1.6-1.2 1.9 0s1 .7 1.8-.4'],
  doc: [16, 'M4 2h5l3 3v9H4z', 'M9 2v3h3', 'M6 8.5h4M6 11h4'],
  trash: [24, 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3'],
  building: [24, 'M4 21V5l8-2v18M12 9h8v12M7 8h2M7 12h2M7 16h2M15 13h2M15 17h2'],
  search: [16, 'M11.5 7a4.5 4.5 0 1 1-9 0a4.5 4.5 0 1 1 9 0z', 'M10.5 10.5 14 14'],
  repeat: [20, 'M14 2.5l2.5 2.5L14 7.5', 'M3.5 9.5V8a3 3 0 0 1 3-3h10', 'M6 17.5L3.5 15 6 12.5', 'M16.5 10.5V12a3 3 0 0 1-3 3h-10'],
  check: [16, 'M3.5 8.5 6.5 11.5 12.5 4.5'],
  minus: [16, 'M4 8h8'],
  info: [16, 'M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0z', 'M8 7.5v3.5M8 5v.5'],
  clock: [16, 'M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0z', 'M8 4.8V8l2.2 1.6'],
  refresh: [16, 'M13 8a5 5 0 1 1-1.46-3.54', 'M13 2.5v3h-3'],
  close: [16, 'M4 4l8 8M12 4l-8 8'],
  eye: [16, 'M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z', 'M10 8a2 2 0 1 1-4 0a2 2 0 1 1 4 0z'],
  eyeOff: [16, 'M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z', 'M10 8a2 2 0 1 1-4 0a2 2 0 1 1 4 0z', 'M2.5 2.5l11 11'],
  send: [14, 'M7 11.5v-9M3 6.5l4-4 4 4'],
  payroll: [20, 'M5 2.5h10A1.5 1.5 0 0 1 16.5 4v12.5l-2-1.25-2 1.25-2.5-1.25-2.5 1.25-2-1.25-2 1.25V4A1.5 1.5 0 0 1 5 2.5z', 'M7 6.5h6M7 9.5h6M7 12.5h3'],
  report: [20, 'M4.5 16.5v-7M10 16.5v-12M15.5 16.5v-5'],
  money: [20, 'M2.5 5.5h15v9h-15z', 'M12.5 10a2.5 2.5 0 1 1-5 0a2.5 2.5 0 1 1 5 0z', 'M5 8v4M15 8v4'],
  amend: [16, 'M3 13l.8-3.3L11 2.5 13.5 5 6.3 12.2 3 13z', 'M9.5 4l2.5 2.5'],
  cancel: [16, 'M13.5 8a5.5 5.5 0 1 1-11 0a5.5 5.5 0 1 1 11 0z', 'M6 6l4 4M10 6l-4 4'],
  chevronRight: [16, 'M6 3l5 5-5 5'],
  arrowLeft: [16, 'M13 8H3M7 4 3 8l4 4'],
  arrowRight: [16, 'M3 8h10M9 4l4 4-4 4'],
  doneCircle: [16, 'M13.5 8a5.5 5.5 0 1 1-11 0a5.5 5.5 0 1 1 11 0z', 'M5.5 8.2l1.8 1.8 3.2-3.6'],
  failCircle: [16, 'M13.5 8a5.5 5.5 0 1 1-11 0a5.5 5.5 0 1 1 11 0z', 'M8 5v3.5M8 10.8v.2'],
  bell: [16, 'M4 11V7.2a4 4 0 0 1 8 0V11l1.3 1.6H2.7z', 'M6.6 14.2a1.6 1.6 0 0 0 2.8 0'],
  globe: [16, 'M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0z', 'M2 8h12', 'M8 2c1.7 1.6 2.5 3.6 2.5 6S9.7 12.4 8 14C6.3 12.4 5.5 10.4 5.5 8S6.3 3.6 8 2z'],
  expand: [16, 'M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9'],
  shrink: [16, 'M13 7H9V3M9 7l4.5-4.5M3 9h4v4M7 9l-4.5 4.5'],
  circle: [16, 'M13.5 8a5.5 5.5 0 1 1-11 0a5.5 5.5 0 1 1 11 0z'],
  keypad: [24, 'M7.2 6a1.2 1.2 0 1 1-2.4 0a1.2 1.2 0 1 1 2.4 0zM13.2 6a1.2 1.2 0 1 1-2.4 0a1.2 1.2 0 1 1 2.4 0zM19.2 6a1.2 1.2 0 1 1-2.4 0a1.2 1.2 0 1 1 2.4 0zM7.2 12a1.2 1.2 0 1 1-2.4 0a1.2 1.2 0 1 1 2.4 0zM13.2 12a1.2 1.2 0 1 1-2.4 0a1.2 1.2 0 1 1 2.4 0zM19.2 12a1.2 1.2 0 1 1-2.4 0a1.2 1.2 0 1 1 2.4 0zM7.2 18a1.2 1.2 0 1 1-2.4 0a1.2 1.2 0 1 1 2.4 0zM13.2 18a1.2 1.2 0 1 1-2.4 0a1.2 1.2 0 1 1 2.4 0zM19.2 18a1.2 1.2 0 1 1-2.4 0a1.2 1.2 0 1 1 2.4 0z'],
  shield: [24, 'M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z', 'M9 12l2 2 4-4'],
  coin: [24, 'M21 12a9 9 0 1 1-18 0a9 9 0 1 1 18 0z', 'M9 9h4.5a2 2 0 0 1 0 4H9h5a2 2 0 0 1 0 4H9M11 7v2M11 17v2'],
};
export function icon(name) {
  const [box, ...paths] = ICONS[name];
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('viewBox', `0 0 ${box} ${box}`);
  s.setAttribute('width', box);
  s.setAttribute('height', box);
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.5');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  s.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const p = document.createElementNS(SVG, 'path');
    p.setAttribute('d', d);
    s.append(p);
  }
  return s;
}

/**
 * 화면 글자에 넣을 값. 빈 값(null, undefined, 빈 글, 숫자가 아님)이면 null을 돌려 그 줄이나 조각을 그리지 않는다.
 * 카드 글에 "null", "undefined", "NaN"이 새지 않게 하는 공용 처리다(tests/shell-card-text.test.ts가 지킨다).
 */
export const shown = (v) => (v == null || v === false || (typeof v === 'number' && !Number.isFinite(v)) || (typeof v === 'string' && !v.trim()) ? null : v);
export const num = (n) => (shown(n) === null || !Number.isFinite(Number(n)) ? '' : Number(n).toLocaleString('en-US').replace(/^-/, '−'));
export const won = (n) => (num(n) ? `${num(n)}원` : '');
const WON_UNITS = [[1e12, '조'], [1e8, '억'], [1e4, '만']];
/** 큰 금액은 조, 억, 만으로 나눠 쓴다(886억 5,627만 3,113원). */
export const bigWon = (n) => {
  if (!Number.isFinite(n)) return '';
  const abs = Math.round(Math.abs(n));
  let rest = abs;
  const parts = [];
  for (const [u, name] of WON_UNITS) {
    const q = Math.floor(rest / u);
    if (q) parts.push(`${q.toLocaleString('en-US')}${name}`);
    rest -= q * u;
  }
  if (rest || !parts.length) parts.push(rest.toLocaleString('en-US'));
  return `${n < 0 && abs ? '−' : ''}${parts.join(' ')}원`;
};
/** 차트와 한 줄 글의 짧은 금액(887억원, 1.2조원, 4,031만원). 1만원 아래는 그대로(−3,000원) */
export const shortWon = (v) => {
  if (!Number.isFinite(v)) return '';
  const a = Math.abs(v);
  if (a < 1e4) return bigWon(v);
  const at = (i) => {
    const [u, name] = WON_UNITS[i];
    const n = a / u;
    return [n >= 100 || name === '만' ? Math.round(n) : Math.round(n * 10) / 10, name];
  };
  const i = WON_UNITS.findIndex(([u]) => a >= u);
  const [n, name] = i > 0 && at(i)[0] >= 1e4 ? at(i - 1) : at(i);
  return `${v < 0 ? '−' : ''}${n.toLocaleString('en-US')}${name}원`;
};
const DIGIT_FINAL = { 0: 'other', 1: 'rieul', 2: 'none', 3: 'other', 4: 'none', 5: 'none', 6: 'other', 7: 'rieul', 8: 'rieul', 9: 'none' };
const finalOf = (word) => {
  const t = String(word).trimEnd();
  const c = t.at(-1) ?? '';
  if (c in DIGIT_FINAL) return DIGIT_FINAL[c];
  const code = c.charCodeAt(0) - 0xac00;
  if (code >= 0 && code < 11172) return code % 28 === 0 ? 'none' : code % 28 === 8 ? 'rieul' : 'other';
  if (/le?$/i.test(t)) return 'rieul';
  return /(m|n|ng|ck|k|c|b)e?$/i.test(t) ? 'other' : 'none';
};
const JOSA = [['이에요', '예요'], ['으로', '로'], ['은', '는'], ['이', '가'], ['을', '를'], ['과', '와']];
/** word 뒤에 끝소리에 맞는 조사를 붙인다. form은 짝 중 아무 꼴: josa('일호유통', '로') → '일호유통으로', josa('카카오뱅크', '이') → '카카오뱅크가' */
export const josa = (word, form) => {
  const pair = JOSA.find((p) => p.includes(form));
  const f = finalOf(word);
  const pick = pair[0] === '으로' ? (f === 'other' ? pair[0] : pair[1]) : f === 'none' ? pair[1] : pair[0];
  return `${word}${pick}`;
};
/** 빈 조각은 빼고 ", "로 잇는다. */
export const joinShown = (...xs) => xs.map(shown).filter((x) => x !== null).join(', ');
/** dl 한 줄(dt, dd). 값이 비면 줄째 그리지 않는다. */
export const kvPair = (label, value, attrs = {}) => (shown(value) === null ? null : [h('dt', {}, label), h('dd', attrs, value)]);
export const fmtBiz = (d) => (d && d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}` : d || '—');
const parse = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};
export function museStamp(at, now = new Date()) {
  const d = new Date(at);
  const sameDay = d.toDateString() === now.toDateString();
  const date = sameDay ? null : { month: 'short', day: 'numeric', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) };
  return new Intl.DateTimeFormat('ko-KR', { ...date, hour: 'numeric', minute: '2-digit' }).format(d);
}
export function dday(s, today) {
  if (!s) return null;
  return Math.round((parse(s) - parse(today)) / 86400000);
}
export const ISSUE_AGE_DAYS = 30;
export const ISSUE_AGE_TEXT = '발급한 지 30일이 지났어요';
export const issuedLongAgo = (doc, today) => doc?.kind === '증명서' && !!doc.issuedOn && -dday(doc.issuedOn, today) >= ISSUE_AGE_DAYS;

export const CHIP = {
  draft: ['작성 중', ''],
  preparing: ['준비 중', ''],
  turn: ['내 차례', 'is-turn'],
  waiting: ['승인 대기', 'is-waiting'],
  issuing: ['발급 중', ''],
  checking: ['확인 중', ''],
  fetching: ['받는 중', ''],
  done: ['완료', 'is-done'],
  stopped: ['중지됨', 'is-stopped'],
  discarded: ['취소함', 'is-stopped'],
  attention: ['확인 필요', 'is-attention'],
};
export const chip = (status, label) => h('span', { class: `sx-chip ${CHIP[status][1]}` }, label ?? CHIP[status][0]);

const fetching = (run) => !!run.fetching && (run.status === 'issuing' || run.status === 'preparing');
export const verifying = (run) => (run.status === 'issuing' || (!!run.cert && run.status === 'preparing')) && run.steps[6]?.state === 'now' && !run.fetching;
const unsureEnd = (run) => !!run.inDoubt && run.status === 'attention' && run.endedAt != null && !run.cert && !run.attest;
export const settling = (run) => unsureEnd(run) && !run.check?.over;
export const shownStatus = (run) => (fetching(run) ? 'fetching' : verifying(run) || settling(run) ? 'checking' : run.status === 'draft' && run.starting ? 'preparing' : run.status);

export function amount(total, supply, tax, note, split = true) {
  if (!num(total)) return null;
  return h(
    'div',
    { class: 'sx-amount' },
    h('div', { class: 'sx-amount-total' }, num(total), h('span', { class: 'sx-unit' }, '원')),
    split && num(supply) && num(tax) ? h('div', { class: 'sx-amount-split' }, joinShown(`공급가액 ${num(supply)} + 부가세 ${num(tax)}`, note)) : null,
  );
}

export const approvalText = (no) => no?.replace(/^(\w{8})(\w{8})(\w{8})$/, '$1-$2-$3');

export function kv(rows, start = false) {
  const list = rows.filter((r) => r && shown(r[1]) !== null);
  if (!list.length) return null;
  return h(
    'dl',
    { class: `sx-kv${start ? ' is-start' : ''}` },
    list.map(([label, value, o = {}]) => [
      h('dt', {}, label),
      h(
        'dd',
        { class: [o.state ? `is-${o.state}` : '', o.total ? 'is-total' : '', o.start ? 'is-start' : ''].join(' ').trim() || null },
        h('span', { class: `sx-val${o.long ? ' sx-id is-long' : o.mono ? ' sx-id' : ''}` }, value),
        o.tag ? h('span', { class: 'sx-tag' }, o.tag) : null,
        o.flag ? h('span', { class: 'sx-flag' }, o.flag) : null,
        o.copy ? h('button', { type: 'button', class: 'sx-copy', onclick: o.copy, 'aria-label': `${label} ${o.copyLabel ?? '복사'}` }, o.copyLabel ?? '복사') : null,
      ),
    ]),
  );
}

export function steps(list) {
  return h(
    'ol',
    { class: 'sx-steps' },
    list.map((s) =>
      h(
        'li',
        { class: s.state === 'todo' ? null : `is-${s.state}` },
        h(
          'span',
          {},
          s.label,
          s.note ? h('small', {}, s.note) : null,
          ...(s.checks ?? []).map((c) => h('small', { class: `sx-step-check ${c.ok ? 'is-ok' : 'is-bad'}`, 'data-portal-check': c.ok ? 'ok' : 'bad' }, c.text)),
        ),
      ),
    ),
  );
}

const STEP_GROUPS = [
  ['홈택스 로그인', [0]],
  ['세금계산서 화면 열기', [1]],
  ['내용 넣고 확인', [2, 3]],
  ['사장님 승인', [4]],
  ['서명하고 발급 확인', [5, 6]],
];
const CERT_STEP_GROUPS = [
  ['로그인', [0]],
  ['신청 화면 열기', [1]],
  ['신청 내용 넣고 확인', [2, 3]],
  ['사장님 승인', [4]],
  ['발급하고 확인', [5, 6]],
];
const ACTIVE = ['preparing', 'turn', 'waiting', 'issuing'];
export function runSteps(run) {
  const groups = (run.cert ? CERT_STEP_GROUPS.map(([label, idx]) => [idx[0] === 0 ? `${portalOf(run)} ${label}` : label, idx]) : STEP_GROUPS).map(([label, idx]) => {
    const g = group(label, idx);
    const checks = (run.portalChecks ?? []).filter((c) => idx.includes(c.step));
    return checks.length ? { ...g, checks } : g;
  });
  function group(label, idx) {
    const xs = idx.map((i) => run.steps[i]).filter(Boolean);
    const pick = (st) => xs.find((s) => s.state === st);
    const att = pick('attention');
    const now = pick('now');
    if (att) return { label, state: 'attention', note: att.note };
    if (now) return { label, state: 'now', note: now.note };
    if (xs.length && xs.every((s) => s.state === 'done')) return { label, state: 'done', note: xs.map((s) => s.note).filter(Boolean)[0] };
    if (xs.some((s) => s.state === 'done') && ACTIVE.includes(run.status)) return { label, state: 'now' };
    return { label, state: 'todo' };
  }
  if (run.status === 'attention' && !groups.some((g) => g.state === 'attention')) {
    const at = groups.find((g) => g.state !== 'done');
    if (at) at.state = 'attention';
  }
  return groups;
}

export function note(text, attention, extra, ic = 'info') {
  return h('div', { class: `sx-note${attention ? ' is-attention' : ''}` }, icon(ic), h('div', {}, text, extra ? h('div', { class: 'sx-meta' }, extra) : null));
}

export function noteGroup(items, attention = true, ic = attention ? 'warn' : 'info') {
  const list = items.filter(Boolean).map((x) => (Array.isArray(x) ? x : [x, {}]));
  if (!list.length) return null;
  return h('div', { class: `sx-note${attention ? ' is-attention' : ''}`, 'data-note-group': String(list.length) }, icon(ic), h('div', { class: 'sx-note-body' }, ...list.map(([t, a]) => h('p', a, t))));
}

const tagged = (el, key, value) => ((el.dataset[key] = value), el);

export const btn = (label, onclick, kind = '', attrs = {}) => h('button', { type: 'button', class: `sx-btn ${kind}`.trim(), onclick, ...attrs }, label);
export const setGroup = (head, card, attrs = {}) => (head ? h('section', { class: 'set-group', ...attrs }, head, card) : card);
export const setList = (attrs, ...rows) => {
  const list = rows.flat().filter(Boolean);
  const head = list[0]?.classList?.contains('set-hd') ? list.shift() : null;
  return setGroup(head, h('div', { class: 'sx-card set-list', ...attrs }, ...list));
};
export const setHead = (title, ...right) => h('div', { class: 'sx-card-hd set-hd' }, h('h3', { class: 'sx-card-title' }, title), ...right.filter(Boolean));
export const setItem = (label, value, attrs = {}, ...acts) => h('div', { class: 'set-item', ...attrs }, h('span', { class: 'set-k' }, label), value == null ? null : h('span', { class: 'set-v' }, value), ...acts.filter(Boolean));
export const setLink = (label, onclick, attrs = {}) => h('button', { type: 'button', class: 'set-item set-link', onclick, ...attrs }, h('span', { class: 'set-k' }, label), icon('chevron'));

/*
 * 화면 틀 부품(받을 돈 v31, 세무사 꾸러미 보드, 대표 승인 2026-11-28): 가운데 960 칸에 탭 줄, 큰 글씨 머리, 목록과 머리카락 선 상세.
 * 모양은 shell.css .pg-*에만 있다. 화면 파일은 이 부품만 부른다.
 */

export function pageTabs(tabs, on, onPick, ...right) {
  return h(
    'div',
    { class: 'pg-tabs' },
    h('div', { class: 'pg-tabs-l', role: 'tablist' }, ...tabs.map(([k, label]) => h('button', { type: 'button', role: 'tab', class: k === on ? 'is-on' : null, 'aria-selected': String(k === on), 'data-tab': k, onclick: k === on ? null : () => onPick(k) }, label))),
    right.some(Boolean) ? h('div', { class: 'pg-tabs-r' }, ...right) : null,
  );
}

export function pageBack(label, onBack, title, ...right) {
  return h(
    'div',
    { class: 'pg-tabs' },
    h('div', { class: 'pg-tabs-l' }, h('button', { type: 'button', class: 'pg-back', 'data-act': 'back', 'aria-label': `${josa(label, '으로')} 돌아가기`, onclick: onBack }, icon('chevronLeft')), h('h1', { class: 'title-screen' }, title)),
    right.some(Boolean) ? h('div', { class: 'pg-tabs-r' }, ...right) : null,
  );
}

export const pageHead = (title, ...acts) => h('div', { class: 'pg-tabs' }, h('h1', { class: 'title-screen' }, title), acts.some(Boolean) ? h('div', { class: 'pg-tabs-r' }, ...acts) : null);

/** 달 넘기기(리포트 .rp-month와 같은 모양). prev, next는 { label, onclick }, 끝이면 null */
export function monthStep(text, prev, next, act = 'month') {
  const step = (dir, o) =>
    h('button', { type: 'button', class: 'sx-btn', 'data-act': `${act}-${dir < 0 ? 'prev' : 'next'}`, 'aria-label': o?.label ?? (dir < 0 ? '이전 달 없음' : '다음 달 없음'), disabled: o ? null : true, onclick: o?.onclick ?? null }, icon(dir < 0 ? 'chevronLeft' : 'chevronRight'));
  return h('div', { class: 'rp-month' }, step(-1, prev), h('span', { class: 't' }, text), step(1, next));
}

export function pageHero(title, pairs, ...acts) {
  return h(
    'div',
    { class: 'pg-hero' },
    h(
      'div',
      { class: 'pg-hero-l' },
      h('span', { class: 'pg-hero-t' }, title),
      pairs.length ? h('span', { class: 'pg-hero-sub' }, ...pairs.map(([k, v, tone]) => h('span', {}, h('span', { class: 'k' }, k), ' ', h('b', { class: tone ? `is-${tone}` : null }, v)))) : null,
    ),
    acts.some(Boolean) ? h('div', { class: 'pg-acts' }, ...acts) : null,
  );
}

export const cpGroup = (title, action, attrs, ...body) =>
  h('section', { class: 'cp-group', 'aria-label': title }, h('div', { class: 'cp-group-hd' }, h('h3', {}, title), action), h('div', { class: 'cp-group-body', ...attrs }, ...body.flat().filter(Boolean)));

export const iconBtn = (name, label, onclick, attrs = {}) => h('button', { type: 'button', class: 'bp-icon cp-ico', 'aria-label': label, title: label, onclick, ...attrs }, icon(name));

export const listGroup = (title, first = false, end = null) => h('div', { class: first ? 'pg-group is-first' : 'pg-group', role: 'presentation' }, h('b', {}, title), end == null ? null : h('b', {}, end));

const subLine = (sub) => {
  const parts = sub.filter(Boolean);
  return parts.length ? h('span', { class: 'pg-row-sub' }, ...parts.flatMap((x, i) => [i ? h('i', { class: 'pg-sep', 'aria-hidden': 'true' }) : null, Array.isArray(x) ? h('span', { class: `is-${x[1]}` }, x[0]) : h('span', {}, x)])) : null;
};

export function listRow({ mark = null, name, sub = [], end = null, on = false, onclick, attrs = {}, still = false }) {
  const [endText, endTone] = Array.isArray(end) ? end : [end, null];
  return h(
    still ? 'div' : 'button',
    still ? { class: on ? 'pg-row is-on' : 'pg-row', ...attrs } : { type: 'button', class: on ? 'pg-row is-on' : 'pg-row', 'aria-pressed': String(on), onclick, ...attrs },
    mark,
    h('span', { class: 'pg-row-main' }, h('span', { class: 'pg-row-name' }, name), subLine(sub)),
    endText == null ? null : h('span', { class: endTone ? `pg-row-end is-${endTone}` : 'pg-row-end' }, endText),
  );
}

export const detailHead = (name, amount = null, ...sub) => h('div', { class: 'pg-detail-hd' }, h('h2', {}, name), amount ? h('b', {}, amount) : null, subLine(sub));

const VAT_PICK_LABEL = { separate: (amount) => `${won(amount)} + 부가세`, included: (amount) => `${won(amount)}에 부가세 포함` };
function vatPick(run, act) {
  return h(
    'div',
    { class: 'sx-vat-pick', role: 'group', 'aria-label': '부가세' },
    ...['separate', 'included'].map((v) => {
      const on = run.vat === v;
      return h(
        'button',
        { type: 'button', class: `sx-opt${on ? ' is-on' : ''}`, 'aria-pressed': String(on), 'data-vat': v, 'data-act': on ? null : 'vat', onclick: on ? null : () => act.vat(run.id, v) },
        h('span', { class: 'sx-meta' }, VAT_PICK_LABEL[v](run.amount)),
        h('span', { class: 'sx-vat-total' }, won(on ? run.total : run.otherTotal)),
      );
    }),
  );
}
const nowStep = (run) => runSteps(run).find((s) => s.state === 'now' || s.state === 'attention');
const line = (text, muted) => h('p', { class: `sx-body-sm${muted ? ' is-muted' : ''}` }, text);

export const GESTURE_TEXT = '안전을 위해 직접 누른 것만 받아요. 한 번 더 눌러 주세요.';
export const NO_CHROME_TEXT = 'Chrome이 설치돼 있어야 발급할 수 있어요. 아직 아무것도 보내지 않았어요.';
export const CHROME_GUIDE_TEXT = 'Chrome이 있어야 발급할 수 있어요.';
export const ISSUE_DATE_LATE_TEXT = '발급 기한(다음 달 10일)이 지났어요. 가산세는 세무사에게 물어보세요.';
export const ISSUE_DATE_HELD_TEXT = '작성일이 오늘이어야 발급할 수 있어요. 오늘로 바꿔 주세요.';
export const kstDay = (ms) => new Date(ms + 9 * 3_600_000).toISOString().slice(0, 10);
export const kstToday = () => kstDay(Date.now());
export const seenAgo = (iso, now = Date.now()) => {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const min = Math.floor((now - t) / 60_000);
  if (min < 1) return '방금';
  if (min < 60) return `${min}분 전`;
  if (kstDay(t) === kstDay(now)) return `${Math.floor(min / 60)}시간 전`;
  if (kstDay(t) === kstDay(now - 86_400_000)) return '어제';
  return dayText(kstDay(t));
};
/** "11월 3일", 올해(한국 시각)가 아닌 날은 "2027년 1월 23일". 날짜가 아니면 null */
export const dayText = (d) => {
  if (!/^\d{4}-\d{2}-\d{2}/.test(String(d ?? ''))) return null;
  const y = Number(String(d).slice(0, 4));
  const md = `${Number(String(d).slice(5, 7))}월 ${Number(String(d).slice(8, 10))}일`;
  return y === Number(kstToday().slice(0, 4)) ? md : `${y}년 ${md}`;
};
export const dateKo = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(s ?? '') ? `${s.slice(0, 4)}년 ${Number(s.slice(5, 7))}월 ${Number(s.slice(8, 10))}일` : s);
export const hmText = (hm) => {
  const [hh, mm] = String(hm).split(':').map(Number);
  return `${hh < 12 ? '오전' : '오후'} ${hh % 12 || 12}:${String(mm).padStart(2, '0')}`;
};
export const clockText = (at) => {
  const t = new Date(at);
  return hmText(`${t.getHours()}:${t.getMinutes()}`);
};
export const atText = (at) => {
  const t = new Date(at);
  return `${t.toDateString() === new Date().toDateString() ? '오늘' : `${t.getMonth() + 1}월 ${t.getDate()}일`} ${clockText(at)}`;
};
export const BIG_AMOUNT_TEXT = '평소보다 훨씬 큰 금액이에요. 금액이 맞는지 한 번 더 확인해 주세요.';
export const DUP_TODAY_TEXT = '이미 오늘 같은 거래처/같은 금액으로 발급했어요. 한 번 더 발급하려는 게 맞는지 확인해 주세요.';

export function emptyState(title, sub, action = null, attrs = {}) {
  return h('div', { class: 'empty', ...attrs }, h('p', { class: 'empty-title' }, title), sub ? h('p', { class: 'empty-sub' }, sub) : null, action ? h('div', { class: 'empty-act' }, action) : null);
}

export function replyOptions(opts, attrs = {}) {
  const box = h('div', { class: 'sx-replies', role: 'group', ...attrs });
  const rows = opts.map((o) =>
    h(
      'button',
      {
        type: 'button',
        class: 'sx-reply',
        'data-act': o.act ?? null,
        ...(o.attrs ?? {}),
        onclick: (e) => {
          const row = e.currentTarget;
          if (box.dataset.picked) return;
          if (o.lock !== false) {
            box.dataset.picked = '1';
            for (const r of rows) r.disabled = r !== row;
            row.classList.add('is-picked');
            row.append(icon('check'));
          }
          o.onPick(e);
        },
      },
      h('span', {}, o.label),
    ),
  );
  box.append(...rows);
  return box;
}

const CERT_MISSING_TEXT = '증명서를 받지 못했어요.';
export const NO_FILE_TEXT = '세금계산서 PDF는 홈택스 발급목록에서 확인할 수 있어요.';
export const CERT_NO_FILE_TEXT = '원본 PDF를 받지 못했어요.';
/** 발급한 파일을 여는 단추 둘(대표 11-24): 파일 열기, 폴더에서 보기. */
export const fileBtns = (open, reveal, act = '') => [btn('열기', open, 'sx-btn-primary', { 'data-act': `${act}open` }), btn('폴더에서 보기', reveal, '', { 'data-act': `${act}reveal` })];

export const runTitle = (run) => (run.cert ? shown(run.cert.name) ?? '민원서류' : run.amend ? shown(run.amend.view.title) ?? '세금계산서 고치기' : [shown(run.counterparty?.name), '세금계산서'].filter(Boolean).join(' '));
const md = (d) => dayText(d) ?? d ?? '';
/**
 * 카드 제목(기준판 PC 부품, v3.0 확정 기준 2): 테두리 대신 제목 앞 아이콘으로 종류와 상태를 가른다.
 * 발급은 문서, 고치기는 연필, 취소는 동그라미 X(늘 danger), 완료는 동그라미 체크, 실패는 동그라미 느낌표(색 없음),
 * 발급됐는지 모름은 세모(attention). 승인이나 내 차례를 기다리면 아이콘이 accent다. 발급 카드가 끝나면 제목 끝에 "발급 완료".
 */
/** 카드 제목 한 줄: 아이콘(18) + 600 제목. tone은 wait(accent), attn(attention), cancel(danger). 대화 카드는 모두 이것을 쓴다. */
export const titleWithIcon = (name, text, tone = '') => h('div', { class: name ? `sx-card-title sx-card-t${tone ? ` is-${tone}` : ''}` : 'sx-card-title' }, name ? icon(name) : null, text);

const cardTitle = (run, prefix = '', suffix = '') => {
  const st = run.status;
  const failed = ['stopped', 'attention', 'failed', 'refused'].includes(st) && !run.inDoubt;
  const doubt = run.inDoubt && st === 'attention' && !settling(run);
  const name = st === 'done' ? 'doneCircle' : failed ? 'failCircle' : doubt ? 'warn' : run.amend ? (run.amend.view.icon === 'cancel' ? 'cancel' : 'amend') : 'doc';
  const tone = name === 'cancel' ? 'cancel' : st === 'waiting' || st === 'turn' ? 'wait' : doubt ? 'attn' : '';
  return titleWithIcon(name, `${prefix}${runTitle(run)}${st === 'done' && !run.amend ? ' 발급 완료' : ''}${suffix}`, tone);
};
/** 머리 줄 칩은 진행 상태(준비 중, 발급 중, 확인 중, 받는 중)뿐이다. 승인 대기, 내 차례, 확인 필요, 완료, 실패는 아이콘이 말한다(README v3.0 규칙 3). */
const progressChip = (run) => (['preparing', 'issuing', 'checking', 'fetching'].includes(shownStatus(run)) ? chip(shownStatus(run)) : null);
const CERT_PICKS = [['purpose', '사용 용도'], ['submitTo', '제출처'], ['rrnDisclosure', '주민번호 공개']];
const RRN_TEXT = { 비공개: '뒷자리 가림', 공개: '모두 보임' };
const certPickText = (key, value) => (key === 'rrnDisclosure' ? (RRN_TEXT[value] ?? value) : value);
const PORTAL_NAME = { hometax: '홈택스', gov24: '정부24' };
export const portalOf = (run) => PORTAL_NAME[run.cert?.portal ?? 'hometax'];
const certPickRows = (run, act) =>
  h(
    'div',
    { class: 'sx-amend-rows', 'data-cert-picks': '' },
    run.cert.portal === 'gov24' ? h('div', { class: 'sx-amend-kv', 'data-cert-row': 'portal' }, h('span', { class: 'k' }, '발급처'), h('span', { class: 'v' }, portalOf(run))) : null,
    ...CERT_PICKS.filter(([k]) => run.cert.choices?.[k]).map(([k, label]) => {
      const text = certPickText(k, run.cert.inputs[k] ?? '');
      return h(
        'div',
        { class: 'sx-amend-kv', 'data-cert-row': k },
        h('span', { class: 'k' }, label),
        h('button', { type: 'button', class: 'v is-pick sx-amend-tap', 'data-act': 'cert-pick', 'aria-haspopup': 'dialog', 'aria-label': `${label}: ${text}. 눌러서 바꾸기`, onclick: () => act.certMenuToggle(run.id, k) }, text, icon('chevronRight')),
      );
    }),
  );

/** 증명서 값 고르기: 사용 용도, 제출처, 주민번호 공개를 수정세금계산서 사유와 같은 고르기 모달로 바꾼다. */
export function certPickModal(run, key, act) {
  const label = CERT_PICKS.find(([k]) => k === key)?.[1];
  const values = run.cert.choices?.[key];
  if (!label || !values) return null;
  const cur = run.cert.inputs[key];
  const pick = (v) => (act.certMenuToggle(null), v !== cur && act.certPick(run.id, key, v));
  return pickModal({ title: label, id: 'cert-pick', onClose: () => act.certMenuToggle(null), attrs: { 'data-cert-menu': key } }, ...pickList([{ items: values.map((v) => ({ value: v, label: certPickText(key, v) })) }], cur, pick));
}
const certLine = (run) => run.cert.portal !== 'hometax' ? null : h('div', { class: 'sx-meta', 'data-cert-inputs': '' }, `사용 용도 ${run.cert.inputs.purpose ?? ''}, 제출처 ${run.cert.inputs.submitTo ?? ''}`);

const showBrowserBtn = (run, act, primary = false) => btn(`${portalOf(run)} 창 보기`, () => act.showBrowser(run.id), primary ? 'sx-btn-primary' : '', { 'data-act': 'show-browser' });

const verifyLine = (n) => (n && n > 1 ? `발급 목록 다시 확인 중(${n}번째)` : '발급 목록 확인 중, 1~2분 걸려요');
const stepLine = (now, withNote = true) => (now ? (withNote && now.note ? now.note : now.label) : '');
function progressBar(run) {
  const gs = runSteps(run);
  const done = gs.filter((g) => g.state === 'done').length;
  const at = gs.findIndex((g) => g.state === 'now' || g.state === 'attention');
  const n = Math.min(gs.length, done + (at >= 0 ? 0.5 : 0));
  const fill = h('i');
  fill.style.width = `${Math.round((n / gs.length) * 100)}%`;
  return h('div', { class: 'sx-progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(gs.length), 'aria-valuenow': String(done), 'aria-label': `${gs.length}단계 중 ${done}단계 끝`, 'data-progress': `${done}/${gs.length}` }, fill);
}

const todoLine = (text, ...meta) => h('div', { class: 'sx-todo' }, h('p', {}, text), meta.filter(Boolean).map((m) => (m instanceof Node ? m : h('p', { class: 'sx-meta' }, m))));

/** 진행 중인 카드: 제목과 상태, 지금 하는 일 한 문장과 막대(기준판 "진행 중, 단추 없이 한 문장과 막대"). [중지]는 맨 아래 단추 줄 끝에 붙는다(taskCard 끝). */
function fold(card, run, act, step, stop = null) {
  const info = run.info && run.info !== step ? [run.info] : [];
  card.stopBtn = stop;
  const address = act?.addressLine?.(run.id);
  card.classList.toggle('addr-card', !!address);
  card.replaceChildren(
    ...[
      h('div', { class: 'sx-card-hd sx-run-hd' }, cardTitle(run, run.batch ? `${run.batch.index + 1}. ` : ''), progressChip(run)),
      run.cert ? certLine(run) : null,
      address ? h('p', { class: 'addr-line', 'data-address': '' }, address) : null,
      step || info.length
        ? h(
            'div',
            { class: 'sx-run-foot' },
            step ? h('p', { class: 'sx-card-now', 'aria-live': 'polite' }, step, progressCount(run)) : null,
            run.status === 'attention' || run.status === 'stopped' ? null : progressBar(run),
            ...info.map((t) => h('p', { class: 'sx-run-info', 'data-run-info': '' }, t)),
            stepsToggle(run, act),
          )
        : null,
    ].filter(Boolean),
  );
}

function stepsToggle(run, act) {
  if (!act?.stepsOpen) return null;
  const open = act.stepsOpen.has(run.id);
  const list = steps(runSteps(run));
  list.classList.add('sx-run-steps');
  if (!open) list.hidden = true;
  const b = h('button', { type: 'button', class: 'sx-steps-toggle', 'data-act': 'steps-toggle', 'aria-expanded': String(open) }, open ? '단계 접기' : '단계 보기', icon('chevron'));
  b.addEventListener('click', () => {
    const now = list.hidden;
    list.hidden = !now;
    b.setAttribute('aria-expanded', String(now));
    b.firstChild.textContent = now ? '단계 접기' : '단계 보기';
    act.toggleSteps(run.id, now);
  });
  return [h('div', { class: 'sx-run-tools' }, b, watchBtn(run, act)), list];
}

function progressCount(run) {
  if (fetching(run) || run.status === 'attention' || run.status === 'stopped') return null;
  const gs = runSteps(run);
  return h('span', { class: 'sx-run-count' }, `${Math.min(gs.length, gs.filter((g) => g.state === 'done').length + 1)}/${gs.length}`);
}
export function setWatch(b, open) {
  b.replaceChildren(icon('globe'), open ? '화면 닫기' : '화면 보기');
  b.setAttribute('aria-expanded', String(open));
}
/** 진행 중인 카드의 [화면 보기]: 앱이 일하는 포털 화면을 옆에 연다. 스스로 열지 않는다(ADR-086 결정 4) */
function watchBtn(run, act) {
  if (!act?.runShown || run.starting || !['preparing', 'issuing'].includes(run.status)) return null;
  const b = h('button', { type: 'button', class: 'sx-steps-toggle sx-watch', 'data-act': 'run-watch', 'data-watch-run': run.id, onclick: () => (act.runShown(run.id) ? act.closePanel() : act.open(run.id)) });
  setWatch(b, act.runShown(run.id));
  return b;
}
export function setMore(b, open) {
  b.textContent = open ? '닫기' : '자세히';
  b.setAttribute('aria-expanded', String(open));
}
/** 끝난 카드의 [자세히]: 그 건의 옆 화면이 열려 있는 동안 [닫기]가 된다(대표 12-22). 폭은 그대로 */
function moreBtn(id, act, open, cls, name) {
  const b = btn('자세히', () => (act.runShown(id) ? act.closePanel() : open()), cls, { 'data-act': name, 'data-more-run': id });
  setMore(b, act.runShown(id));
  return b;
}
/** 다시 켠 뒤 대화 기록의 끝난 카드 한 줄(ADR-075 결정 2): 아이콘과 제목, 시각, 세금계산서는 [자세히], 증명서는 [열기]. */
const HISTORY_END = { stopped: '중지함', failed: '발급 안 됨' };
export function historyCard(card, at, act) {
  const total = card.cert || card.status !== 'done' ? '' : won(card.total);
  return h(
    'section',
    { class: 'sx-card is-history', 'data-history-card': card.id, 'data-status': card.status },
    cardTitle(card, '', total ? `, ${total}` : ''),
    h('span', { class: 'sx-meta' }, card.status === 'done' ? clockText(at) : `${HISTORY_END[card.status] ?? `${PORTAL_NAME[card.cert?.portal] ?? '홈택스'}에서 발급할 수 없대요`}, ${clockText(at)}`),
    card.status !== 'done' ? null : card.cert ? btn('열기', () => act.openRunDoc(card), 'sx-btn-quiet', { 'data-act': 'history-open' }) : moreBtn(card.id, act, () => act.openRunDetail(card), 'sx-btn-quiet', 'history-more'),
  );
}
const LIVE = ['draft', 'preparing', 'turn', 'waiting', 'issuing'];
const stopBtn = (run, act) => btn('중지', () => act.stop(run.id), '', { 'data-act': 'stop' });

export function taskCard(run, act) {
  if (run.discarded)
    return h(
      'section',
      { class: 'sx-card is-discarded', 'data-run': run.id, 'data-status': 'discarded' },
      h('div', { class: 'sx-card-hd' }, cardTitle(run), chip('discarded')),
    );
  const st = run.status;
  if (st === 'draft' && run.amend && !run.starting) return amendCard(run, act);
  if (st === 'turn' && run.handoff?.code === ADDRESS_ASK) return act.addressCard(run, runTitle(run));
  const card = h('section', { class: 'sx-card', 'data-run': run.id, 'data-status': st });
  const domAppend = card.append.bind(card);
  card.append = (...kids) => domAppend(...kids.flat().filter((k) => k != null && k !== false));
  card.addEventListener('click', (e) => {
    if (!e.target.closest('button, input, select, dl, .sx-where')) act.open(run.id);
  });
  card.append(h('div', { class: 'sx-card-hd' }, cardTitle(run), progressChip(run)), run.cert && st !== 'draft' ? certLine(run) : null);
  const now = nowStep(run);

  if (st === 'draft' && run.starting) {
    card.dataset.starting = '';
    fold(card, run, act, run.info || '곧 시작해요', stopBtn(run, act));
  } else if (st === 'draft' && run.cert) {
    card.append(
      certPickRows(run, act),
      noteGroup([run.noChrome ? [NO_CHROME_TEXT, { 'data-no-chrome': '' }] : null, ...(run.notices ?? [])]),
      h('div', { class: 'sx-actions' }, btn('발급하기', () => act.prepare(run.id), 'sx-btn-primary', { 'data-act': 'prepare' })),
    );
  } else if (st === 'draft') {
    const noItem = !String(run.item ?? '').trim();
    const noAmount = !(Number(run.total) > 0);
    const errAt = (f) => (act.draftErr?.id === run.id && act.draftErr.field === f ? act.draftErr.msg : null);
    const kept = (act.draftErr?.id === run.id && act.draftErr.vals) || {};
    const err = act.draftErr?.id === run.id && !act.draftErr.field ? h('p', { class: 'sx-field-error', role: 'alert', 'data-draft-err': '' }, act.draftErr.msg) : null;
    const valBtn = (label, text, onclick, o = {}) =>
      h('button', { type: 'button', class: `sx-val-btn${o.cls ? ` ${o.cls}` : ''}`, 'data-act': o.act, 'aria-label': `${label}: ${text}. 눌러서 고치기`, onclick }, text);
    let rows;
    if (act.editingCp === run.id) {
      const others = (act.counterparties ?? []).filter((c) => c.id !== run.counterparty.id);
      const cancel = () => act.editCp(null);
      const quit = btn('취소', cancel, 'sx-btn-quiet', { 'data-act': 'draft-cp-cancel' });
      if (others.length) {
        const sel = selectInput(others.map((c) => [c.id, c.name]), { name: 'counterparty', compact: true });
        const save = () => act.saveCp(run.id, sel.value);
        sel.addEventListener('keydown', keys(save, cancel));
        rows = kvField({ label: '거래처', input: sel, error: errAt('counterparty'), after: [btn('바꾸기', save, 'sx-btn-primary', { 'data-act': 'draft-cp-save' }), quit], attrs: { 'data-draft-cp': '' } });
        setTimeout(() => sel.focus(), 0);
      } else rows = [h('dt', {}, '거래처'), h('dd', { class: 'is-editing' }, h('div', { class: 'sx-actions', 'data-draft-cp': '' }, h('span', { class: 'sx-meta' }, '장부에 다른 거래처가 없어요. 거래처 화면에서 추가할 수 있어요.'), quit))];
    } else if (act.editing === run.id) {
      const input = amountInput({ name: 'amount', value: kept.amount ?? run.amount, units: true, compact: true });
      const save = () => checkFields([input]) && act.saveAmount(run.id, input.value);
      const cancel = () => act.editAmount(null);
      input.addEventListener('keydown', keys(save, cancel));
      rows = kvField({ label: run.vat === 'separate' ? '공급가액' : '합계 금액', input, error: errAt('amount'), after: [btn('바꾸기', save, 'sx-btn-primary'), btn('취소', cancel, 'sx-btn-quiet')] });
      setTimeout(() => (input.focus(), input.select()), 0);
    } else if (act.editingFields === run.id) {
      const item = textInput({ name: 'item', value: kept.item ?? run.item, max: LIMITS.item, required: '품목을 넣어 주세요. 예: 컨설팅 용역', placeholder: '예: 컨설팅 용역', compact: true });
      const email = emailInput({ name: 'email', value: kept.email ?? run.email.value, compact: true, placeholder: '보내지 않아요' });
      const remark = textInput({ name: 'remark', value: kept.remark ?? run.remark ?? '', max: LIMITS.remark, placeholder: '예: 입금 국민 123-45-6789 홍길동', compact: true });
      const save = () => checkFields([item, email, remark]) && act.saveFields(run.id, item.value, email.value, remark.value);
      const cancel = () => act.editFields(null);
      for (const i of [item, email, remark]) i.addEventListener('keydown', keys(save, cancel));
      rows = [
        ...kvField({ label: '품목', input: item, error: errAt('item') }),
        ...kvField({ label: '받는 이메일', input: email, error: errAt('email') }),
        ...kvField({ label: '비고', input: remark, error: errAt('remark') }),
        h('dt', {}, ''),
        h('dd', { class: 'is-editing' }, h('div', { class: 'sx-actions' }, btn('바꾸기', save, 'sx-btn-primary', { 'data-act': 'fields-save' }), btn('취소', cancel, 'sx-btn-quiet', { 'data-act': 'fields-cancel' }))),
      ];
      setTimeout(() => (act.editingFocus === 'email' ? email : act.editingFocus === 'remark' ? remark : item).focus(), 0);
    } else {
      const amountBtn = valBtn('금액', won(run.supply) || '0원', () => act.editAmount(run.id), { act: 'amount-edit', cls: noAmount ? 'is-missing' : '' });
      rows = [
        h('dt', {}, '공급가액'),
        h('dd', { 'data-draft-amount': '' }, amountBtn),
        h('dt', {}, '부가세'),
        h('dd', {}, h('span', { class: 'sx-val' }, won(run.tax) || '0원')),
        h('dt', {}, '거래처'),
        h('dd', {}, valBtn('거래처', shown(run.counterparty.name) ?? '거래처 없음', () => act.editCp(run.id), { act: 'draft-cp', cls: shown(run.counterparty.name) ? '' : 'is-missing' })),
        h('dt', {}, '작성일'),
        h('dd', { 'data-draft-date': run.writeDate ?? '' }, dayText(run.writeDate)),
        h('dt', {}, '품목'),
        h('dd', { 'data-draft-item': run.item ?? '' }, valBtn('품목', `${noItem ? '비어 있음' : run.item}`, () => act.editFields(run.id, 'item'), { act: 'fields-edit', cls: noItem ? 'is-missing' : run.itemGuessed ? 'is-guessed' : '' })),
        h('dt', {}, '받는 이메일'),
        h('dd', { 'data-draft-email': run.email.value ?? '' }, valBtn('받는 이메일', run.email.value || '보내지 않아요', () => act.editFields(run.id, 'email'), { act: 'email-edit', cls: run.email.value ? '' : 'is-none' })),
        h('dt', {}, '비고'),
        h('dd', { 'data-draft-remark': run.remark ?? '' }, valBtn('비고', run.remark || '없음', () => act.editFields(run.id, 'remark'), { act: 'remark-edit', cls: run.remark ? '' : 'is-none' })),
      ];
    }
    const editing = act.editingCp === run.id || act.editing === run.id || act.editingFields === run.id;
    card.append(
      noteGroup([
        run.noChrome ? [NO_CHROME_TEXT, { 'data-no-chrome': '' }] : null,
        run.dupToday ? [DUP_TODAY_TEXT, { 'data-dup-today': '' }] : null,
        run.bigAmount ? [BIG_AMOUNT_TEXT, { 'data-big-amount': '' }] : null,
        run.issueDateHeld ? [ISSUE_DATE_HELD_TEXT, { 'data-issue-date-held': '' }] : run.issueDateLate ? [ISSUE_DATE_LATE_TEXT, { 'data-issue-date-late': '' }] : null,
        ...(run.notices ?? []),
      ]),
      noAmount ? null : vatPick(run, act),
      h('dl', { class: 'sx-kv is-split sx-draft', 'data-draft-fields': '', 'data-draft-edit': act.editingFields === run.id ? '' : null }, ...rows),
      err,
      editing || !(noAmount || noItem) ? null : h('p', { class: 'sx-card-now', 'data-draft-missing': '' }, noAmount ? '합계가 0원이에요. 금액을 눌러 고치면 발급할 수 있어요.' : '품목을 넣으면 발급할 수 있어요.'),
      editing
        ? null
        : h(
            'div',
            { class: 'sx-actions' },
            btn(noAmount ? '발급하기' : `${won(run.total)} 발급하기`, () => act.prepare(run.id), 'sx-btn-primary', { 'data-act': 'prepare', disabled: noItem || noAmount || !!run.issueDateHeld }),
            btn('수정', () => act.editFields(run.id, 'item'), '', { 'data-act': 'draft-edit' }),
            btn('취소', () => act.stop(run.id), 'sx-btn-quiet', { 'data-act': 'cancel' }),
          ),
    );
  } else if (fetching(run) || verifying(run)) {
    fold(card, run, act, fetching(run) ? stepLine(now) : h('span', { 'data-verify-attempt': run.verifyAttempt ? String(run.verifyAttempt) : null }, verifyLine(run.verifyAttempt)), run.stopsNow ? stopBtn(run, act) : null);
  } else if (st === 'preparing') {
    fold(card, run, act, stepLine(now, run.steps[0].state !== 'now'), stopBtn(run, act));
  } else if (st === 'issuing' && run.steps[5].state === 'now' && run.steps[5].note) {
    card.dataset.signNow = '';
    fold(card, run, act, stepLine(now, false));
    card.append(todoLine(`${run.steps[5].note}. 끝나면 자동으로 이어집니다`, `${portalOf(run)} 발급목록에서 확인할 때까지 다시 발급하지 않아요.`), h('div', { class: 'sx-actions' }, showBrowserBtn(run, act, true)));
  } else if (st === 'issuing') {
    fold(card, run, act, stepLine(now));
  } else if (st === 'turn' && run.handoff) {
    const kind = run.handoff.kind ?? 'other';
    card.dataset.handoff = kind;
    fold(card, run, act, stepLine(now, false), btn('중지', () => act.stop(run.id), 'sx-btn-quiet', { 'data-act': 'stop' }));
    card.append(
      todoLine(run.turn.text, run.turn.note, kind === 'sign' ? h('p', { class: 'sx-meta', 'data-sign-wait': '' }, '서명을 마치면 앱이 발급목록을 확인해요. 그동안 다시 발급하지 않아요.') : null),
      h(
        'div',
        { class: 'sx-actions' },
        kind === 'sign' ? showBrowserBtn(run, act, true) : null,
        run.handoff.code === 'login.simple_ask' ? btn('정보 넣기', () => act.simpleForm(run.id), 'sx-btn-primary', { 'data-act': 'simple-form' }) : null,
        run.handoff.code === 'login.simple_sent' ? btn('승인했어요', () => act.simpleDone(run.id), 'sx-btn-primary', { 'data-act': 'simple-done' }) : null,
        run.cert?.portal === 'gov24' ? null : run.handoff.code === 'login.simple_auth' || run.handoff.code === 'login.simple_sent' ? btn('인증서로 다시 시도', () => act.retryCert(run.id), run.handoff.code === 'login.simple_auth' ? 'sx-btn-primary' : '', { 'data-act': 'retry-cert' }) : null,
        run.handoff.code === 'login.simple_sent' || run.handoff.code === 'login.simple_ask' ? null : kind === 'login' ? btn(run.handoff.code === 'login.simple_auth' ? '간편인증 마치고 이어서' : '이어서', () => act.resume(run.id), run.handoff.code === 'login.simple_auth' ? '' : 'sx-btn-primary', { 'data-act': 'resume' }) : btn('다 했어요', () => act.resume(run.id), kind === 'sign' ? '' : 'sx-btn-primary', { 'data-act': 'resume' }),
        kind === 'other' ? btn('직접 발급함', () => act.manualDone(run.id), '', { 'data-act': 'manual-done' }) : null,
        kind === 'sign' || run.handoff.code === 'login.simple_ask' ? null : showBrowserBtn(run, act),
      ),
    );
  } else if (st === 'turn') {
    const signing = run.steps[4].state === 'done';
    fold(card, run, act, stepLine(now, false), signing ? null : stopBtn(run, act));
    card.append(todoLine(run.turn.text, run.turn.note));
  } else if (st === 'waiting') {
    card.replaceChildren();
    card.classList.add('is-folded');
    card.append(
      ...[
        h('div', { class: 'sx-card-hd', 'data-folded': '' }, cardTitle(run, '', run.cert ? '' : `, ${won(run.total)}`), chip(shownStatus(run))),
        run.regate ? tagged(note(run.regate.note, true), 'regate', run.regate.reason) : null,
        run.approvedPending ? h('div', { class: 'sx-actions' }, note(run.cert ? '발급해요. 2초 안에 [중지]하면 발급하지 않아요' : '승인했어요. 2초 안에 [중지]하면 발급하지 않아요'), btn('중지', () => act.stop(run.id), 'sx-btn-quiet', { 'data-act': 'stop' })) : null,
      ].filter(Boolean),
    );
  } else if (st === 'done') {
    const r = run.result;
    const mail = mailState(run);
    card.append(
      h(
        'dl',
        { class: 'sx-kv is-split', 'data-done-rows': '' },
        run.cert?.portal === 'gov24' ? kvPair('발급처', portalOf(run)) : kvPair('작성일', dayText(run.writeDate)),
        r.approvalNo ? [h('dt', {}, run.cert ? '접수번호' : '승인번호'), h('dd', {}, h('span', { class: 'sx-val sx-id is-long', 'data-approval-no': '' }, run.cert ? r.approvalNo : approvalText(r.approvalNo)))] : null,
        run.cert ? null : [h('dt', {}, '받는 이메일'), h('dd', { 'data-done-mail': mail }, DONE_MAIL_TEXT[mail])],
        run.cert || !won(run.total) ? null : [h('dt', {}, '합계'), h('dd', { class: 'is-total' }, h('span', { class: 'sx-val' }, won(run.total)))],
      ),
      r.noFile ? line(NO_FILE_TEXT) : null,
      h(
        'div',
        { class: 'sx-actions' },
        ...(run.cert
          ? [btn('열기', () => act.openRunDoc(run), 'sx-btn-quiet', { 'data-act': 'done-open' }), btn('폴더에서 보기', () => act.openRunDoc(run, true), 'sx-btn-quiet', { 'data-act': 'done-reveal' })]
          : [moreBtn(run.id, act, () => act.open(run.id), '', 'done-more')]),
      ),
    );
  } else if (((st === 'stopped' || (st === 'attention' && run.redo)) && run.replaced) || ((st === 'stopped' || st === 'attention') && run.restartedAs)) {
    card.replaceChildren(h('div', { class: 'sx-replaced-line', 'data-replaced': '' }, h('span', {}, runTitle(run)), h('span', {}, run.cert || run.restartedAs ? '새로 다시 시작했어요' : joinShown(won(run.total), '고친 값으로 바꿨어요'))));
    card.classList.add('is-folded', 'is-replaced');
    return card;
  } else if (st === 'stopped') {
    fold(card, run, act, null);
    card.append(line(run.stoppedNote || '중지했어요.', true));
    if (run.browserClosed) card.append(h('div', { class: 'sx-actions' }, btn('다시 시작', () => act.restart(run.id), 'sx-btn-primary', { 'data-act': 'restart' })));
    else if (run.redo) card.append(h('div', { class: 'sx-actions' }, btn('다시 준비', () => act.redraft(run.id), 'sx-btn-primary', { 'data-act': 'redraft' })));
  } else if (run.certEnd) {
    const end = run.certEnd;
    card.dataset.certEnd = end.kind;
    fold(card, run, act, null);
    card.append(
      end.kind === 'refused' ? todoLine(`${PORTAL_NAME[run.cert.portal]}에서 발급할 수 없대요.`, end.reason) : todoLine(CERT_MISSING_TEXT),
      end.again ? h('div', { class: 'sx-actions' }, btn('다시 발급', () => act.redraft(run.id), 'sx-btn-primary', { 'data-act': 'cert-again' })) : null,
    );
  } else if (settling(run)) {
    card.dataset.inDoubt = '1';
    fold(card, run, act, '발급됐는지 확인하고 있어요');
  } else if (unsureEnd(run)) {
    card.dataset.inDoubt = '1';
    fold(card, run, act, null);
    card.append(todoLine('발급됐는지 확인하지 못했어요.'), h('div', { class: 'sx-actions' }, btn('다시 확인', () => act.checkIssued(run.id), 'sx-btn-primary', { 'data-act': 'check-again' })));
  } else if (st === 'attention' && run.inDoubt) {
    card.dataset.inDoubt = '1';
    fold(card, run, act, stepLine(now, false));
    card.append(
      todoLine(
        run.stoppedNote || '발급됐는지 확인하지 못했어요.',
        '확인되기 전에는 이 건을 다시 발급하지 않아요.',
        run.attest?.note ? h('p', { class: 'sx-meta', 'data-attest': run.attest.state }, run.attest.note) : null,
      ),
      h('div', { class: 'sx-actions' }, btn(`${portalOf(run)}에서 직접 확인`, () => act.open(run.id), 'sx-btn-primary', { 'data-act': 'check-list' })),
    );
  } else if (st === 'attention') {
    fold(card, run, act, stepLine(now, false));
    card.append(
      todoLine(run.stoppedNote || '확인이 필요해요.'),
      run.endCode === 'cert.already_issued_today'
        ? h('div', { class: 'sx-actions' }, btn('문서함 보기', () => act.go('docs'), 'sx-btn-primary', { 'data-act': 'go-docs' }))
        : run.maintenance
        ? run.maintenance.until
          ? h('div', { class: 'sx-meta', 'data-maintenance': 'auto' }, `${run.maintenance.until} 지나면 자동으로 다시 시작해요`)
          : h('div', { class: 'sx-actions', 'data-maintenance': 'manual' }, btn('다시 시작', () => act.restart(run.id), 'sx-btn-primary', { 'data-act': 'maintenance-restart' }))
        : run.handoffEnd
        ? h('div', { class: 'sx-actions' }, btn('다시 준비', () => act.redraft(run.id), 'sx-btn-primary', { 'data-act': 'handoff-again' }), btn(`${portalOf(run)}에서 직접 발급`, () => act.open(run.id), '', { 'data-act': 'handoff-manual' }))
        : run.redo && !run.retry
          ? h('div', { class: 'sx-actions' }, btn('다시 준비', () => act.redraft(run.id), 'sx-btn-primary', { 'data-act': 'redo' }))
          : null,
    );
  }
  if (run.notices?.length && !(st === 'draft' && !run.starting)) card.append(noteGroup(run.notices));
  if (run.info && LIVE.includes(st) && !run.starting && !card.querySelector('[data-run-info]')) card.append(h('p', { class: 'sx-run-info', 'data-run-info': '' }, run.info));
  if (run.retry && !run.result && !run.inDoubt && (st === 'stopped' || st === 'attention')) {
    card.append(h('div', { class: 'sx-actions' }, btn('다시 시도', () => act.again(run), 'sx-btn-primary', { 'data-act': 'retry' })));
  }
  // 단추는 한 줄에 오른쪽으로(기준판): [중지]는 그 카드 마지막 단추 줄 끝에, 줄이 없으면 혼자 한 줄.
  const tools = card.stopBtn ? card.querySelector('.sx-run-tools') : null;
  if (tools) tools.append(card.stopBtn);
  else if (card.stopBtn) {
    const last = card.lastElementChild?.classList.contains('sx-actions') ? card.lastElementChild : null;
    if (last) last.append(card.stopBtn);
    else card.append(h('div', { class: 'sx-actions' }, card.stopBtn));
  }
  return card;
}

/**
 * 수정세금계산서 카드(ADR-058 결정 5, 캔버스 "수정세금계산서 화면" PC 1~3). 계산서가 여럿이면 먼저 고르고, 사유 여섯 줄(두 묶음)을 고르면
 * 그 사유에서 홈택스가 사람에게 묻는 값만 줄로 보인다. 값은 누르면 그 자리에서 고친다. 금액 세 칸은 서로 따라 바뀐다(main이 계산).
 */
const AMEND_ROWS = 5;
export function amendCard(run, act) {
  const v = run.amend.view;
  const card = h('section', { class: 'sx-card sx-amend', 'data-run': run.id, 'data-status': 'draft', 'data-amend': v.stage });
  const domAppend = card.append.bind(card);
  card.append = (...kids) => domAppend(...kids.filter((k) => k != null && k !== false));
  const hd = h('div', { class: 'sx-card-hd' }, cardTitle(run));
  const kv = (label, value, attrs = {}) => h('div', { class: 'sx-amend-kv', ...attrs }, h('span', { class: 'k' }, label), value instanceof Node ? value : h('span', { class: 'v' }, value));
  const rowText = (x) => h('span', { class: 'sx-amend-pick' }, h('span', { class: 'sx-amend-day' }, md(x.date)), h('span', { class: 'sx-amend-it' }, x.item));
  const chosen = v.original ? `${md(v.original.date)}, ${v.original.item}, ${won(v.original.total)}` : v.many ? `${v.many.count}건` : null;
  const original = chosen
    ? kv('원래 계산서', v.repick ? h('button', { type: 'button', class: 'v is-pick sx-amend-tap', 'data-act': 'amend-reopen', 'aria-label': `원래 계산서: ${chosen}. 눌러서 다시 고르기`, onclick: () => act.amendReopen(run.id) }, h('span', {}, chosen), icon('chevronRight')) : chosen, { 'data-amend-original': '' })
    : null;
  const picked = v.many?.picked.length ? h('ul', { class: 'sx-amend-picked', 'data-amend-picked': '' }, ...v.many.picked.map((x) => h('li', {}, rowText(x), h('span', { class: 'sx-amend-amt' }, won(x.total))))) : null;
  if (v.stage === 'which') {
    const row = (x, i) => {
      const body = [rowText(x), x.tag ? h('span', { class: 'sx-amend-tag' }, x.tag) : null, h('span', { class: 'sx-amend-amt' }, won(x.total))].filter(Boolean);
      if (x.off) return h('div', { class: 'sx-reply sx-amend-off', 'data-amend-off': '' }, ...body);
      if (!v.many) return h('button', { type: 'button', class: 'sx-reply', 'data-act': 'amend-pick', onclick: () => act.amendPick(run.id, i) }, ...body);
      return h('button', { type: 'button', class: 'sx-reply sx-amend-check', role: 'checkbox', 'aria-checked': String(x.on), 'data-act': 'amend-tick', onclick: () => act.amendTick(run.id, i) }, h('span', { class: 'sx-chk', 'aria-hidden': 'true' }, x.on ? icon('check') : ''), ...body);
    };
    const shown = act.amendAll?.has(run.id) ? v.which.length : Math.max(AMEND_ROWS, v.named, v.which.findLastIndex((x) => x.on) + 1);
    const rows = v.which.slice(0, shown).map(row);
    card.append(
      hd,
      h('p', { class: 'sx-amend-q' }, '어느 계산서인가요?'),
      h('div', { class: 'sx-replies', role: 'group', 'data-amend-which': '' }, ...rows.slice(0, v.named), v.named ? h('p', { class: 'sx-amend-more' }, '다른 계산서') : null, ...rows.slice(v.named)),
      v.which.length > shown ? h('div', { class: 'sx-actions' }, btn('더 보기', () => act.amendMore(run.id), 'sx-btn-quiet', { 'data-act': 'amend-more' })) : null,
      v.canMany
        ? h(
            'div',
            { class: 'sx-actions sx-amend-acts' },
            v.many ? btn(`${v.many.count}건 고르기`, () => act.amendSet(run.id), 'sx-btn-primary', { 'data-act': 'amend-set', disabled: !v.many.count }) : null,
            btn(v.many ? '하나만 고르기' : '여러 장 고르기', () => act.amendMany(run.id, !v.many), '', { 'data-act': 'amend-many' }),
          )
        : null,
    );
    return card;
  }
  if (v.stage === 'what') {
    card.append(
      hd,
      original,
      picked,
      h('p', { class: 'sx-amend-q' }, '사유를 골라 주세요'),
      h(
        'div',
        { class: 'sx-amend-groups', 'data-amend-what': '' },
        ...v.groups.map((g) => h('div', { class: 'sx-replies', role: 'group' }, ...g.map((x) => h('button', { type: 'button', class: 'sx-reply', 'data-act': 'amend-what', 'data-what': x.what, onclick: () => act.amendWhat(run.id, x.what) }, h('span', {}, x.label))))),
      ),
    );
    return card;
  }
  const editing = act.amendEdit?.id === run.id ? act.amendEdit.field : null;
  const editor = (field, value, kind) => {
    const input = kind === 'date' ? dateInput({ name: field, value, compact: true }) : kind === 'biz' ? bizNoInput({ name: field, value, compact: true }) : kind === 'amount' ? amountInput({ name: field, value, required: false, compact: true }) : textInput({ name: field, value, max: LIMITS.item, compact: true });
    let done = false;
    const save = (next) => {
      if (done) return;
      done = true;
      act.amendSave(run.id, field, input.value, next);
    };
    const cancel = () => {
      if (done) return;
      done = true;
      act.amendEditOff(run.id);
    };
    input.addEventListener('keydown', keys(() => save(), cancel));
    input.addEventListener('blur', (e) => {
      const next = e.relatedTarget?.closest?.(`[data-run="${run.id}"] [data-act=amend-edit]`)?.dataset.field;
      const removedByRedraw = () => !input.isConnected;
      queueMicrotask(() => removedByRedraw() || save(next));
    });
    // 금액은 치는 동안 나머지 두 칸이 그 자리에서 따라 바뀐다(저장은 칸을 벗어날 때 한 번)
    if (kind === 'amount') input.addEventListener('input', () => act.amendPreview(run.id, field, input.value));
    input.classList.add('sx-amend-input');
    input.dataset.field = field;
    setTimeout(() => (input.focus(), input.select?.()), 0);
    return input;
  };
  const RAW = { issueDate: run.amend.values?.issueDate ?? '', counterpartBizNo: run.amend.values?.counterpartBizNo ?? '', item: run.amend.values?.item ?? '' };
  const KIND = { issueDate: 'date', counterpartBizNo: 'biz', item: 'text' };
  const rows = v.rows.map((r) =>
    kv(
      r.label,
      editing === r.field
        ? editor(r.field, RAW[r.field], KIND[r.field])
        : r.edit
          ? h('button', { type: 'button', class: 'v sx-amend-val', 'data-act': 'amend-edit', 'data-field': r.field, 'aria-label': `${r.label}: ${r.value}. 눌러서 고치기`, onclick: () => act.amendEditOn(run.id, r.field) }, r.value)
          : h('span', { class: 'v' }, r.value),
      { 'data-amend-row': r.field },
    ),
  );
  const amounts = v.amounts
    ? h(
        'div',
        { class: 'sx-amend-amts', 'data-amend-amounts': '' },
        ...v.amounts.map((a) =>
          h(
            'div',
            { class: 'sx-amend-amount', 'data-amount': a.field },
            kv(a.label, h('span', { class: 'sx-amend-old' }, `기존 ${won(a.before)}`)),
            editing === a.field
              ? editor(a.field, String(a.after), 'amount')
              : h('button', { type: 'button', class: 'sx-amend-field', 'data-act': 'amend-edit', 'data-field': a.field, 'aria-label': `${a.label}: ${won(a.after)}. 눌러서 고치기`, onclick: () => act.amendEditOn(run.id, a.field) }, won(a.after)),
          ),
        ),
      )
    : null;
  const first = v.amounts?.[0]?.field ?? v.rows.find((r) => r.edit)?.field ?? null;
  card.append(
    hd,
    h(
      'div',
      { class: 'sx-amend-rows' },
      original,
      picked,
      v.many?.picked.length ? kv('취소할 금액', won(v.many.total)) : null,
      kv('사유', h('button', { type: 'button', class: 'v is-pick sx-amend-tap', 'data-act': 'amend-repick', 'aria-haspopup': 'dialog', 'aria-label': `사유: ${v.label}. 눌러서 바꾸기`, onclick: () => act.amendMenuToggle(run.id) }, v.label, icon('chevronRight')), { 'data-amend-row': 'what' }),
      ...rows,
      amounts,
    ),
    v.notice ? h('div', { 'data-amend-notice': '' }, note(v.notice, true, null, 'warn')) : null,
    h(
      'div',
      { class: 'sx-actions sx-amend-acts' },
      btn(v.many ? `${v.many.count}건 취소` : '발급하기', () => act.prepare(run.id), 'sx-btn-primary', { 'data-act': 'prepare', disabled: !v.ready || !!editing }),
      v.many ? null : btn('수정', () => (first ? act.amendEditOn(run.id, first) : act.amendMenuToggle(run.id)), '', { 'data-act': 'amend-modify' }),
    ),
  );
  return card;
}

/** 사유 바꾸기(기준판 "폰 사유 고르기"의 PC 모달): 두 묶음 여섯 줄과 아래 한 줄, 지금 사유에 체크. 줄을 누르면 바로 바뀌고 닫힌다. */
export function amendWhatModal(run, act) {
  const v = run.amend.view;
  const cur = run.amend.what;
  const groups = v.groups.map((g, i) => ({ label: v.groupLabels[i], items: g.map((x) => ({ value: x.what, label: x.label, hint: x.hint })) }));
  const pick = (what) => (act.amendMenuToggle(null), what !== cur && act.amendWhat(run.id, what));
  return pickModal({ title: '왜 고치나요?', id: 'amend-what', onClose: () => act.amendMenuToggle(null), attrs: { 'data-amend-menu': '' } }, ...pickList(groups, cur, pick));
}

const sentSet = (sent) => new Set(Array.isArray(sent) ? sent.filter((x) => typeof x === 'string') : []);
export const modelRow = (sent) => {
  const s = sentSet(sent);
  if (s.has('gateway.decide')) return ['AI', '이름/번호를 가린 요청 문장만 보냄'];
  return null;
};
export const serverRow = (sent) => {
  const s = sentSet(sent);
  const parts = [s.has('gateway.run_tokens') ? '실행 허가 받기(문장 없음)' : null, s.has('gateway.decide') ? '이름/번호를 가린 요청 문장' : null, s.has('gateway.respond') ? '이름/번호를 가린 대화 문장(짧은 답)' : null].filter(Boolean);
  return parts.length ? ['우리 서버', parts.join(', ')] : null;
};

export function batchCard(runs, act) {
  const live = (r) => ['preparing', 'turn', 'waiting', 'issuing'].includes(r.status);
  const done = runs.filter((r) => r.status === 'done').length;
  const total = runs.reduce((n, r) => n + (r.discarded || ['stopped', 'attention'].includes(r.status) ? 0 : Number(r.total) || 0), 0);
  const focus = runs.find(live) ?? runs.find((r) => r.status === 'draft' && !r.discarded) ?? null;
  const approved = runs.some((r) => r.batch?.approved && !r.discarded);
  const halted = runs.some((r) => r.batch?.halted) || (focus?.status === 'draft' && runs.every((r) => r.status !== 'draft' || r.discarded || r.batch?.skipped));
  const ended = !focus;
  const extra = runs.filter((r) => r !== focus && !r.discarded && (r.status === 'attention' || (r.status === 'stopped' && (r.redo || r.browserClosed))));
  const inRow = new Set([...(focus && live(focus) ? [focus] : []), ...extra]);
  const cancel = runs.every((r) => r.amend);
  const did = cancel ? '취소' : '발급';
  const nameOf = (r) => (cancel && r.amend.view.original ? `${md(r.amend.view.original.date)}, ${r.amend.view.original.item}` : r.counterparty.name);
  const rows = runs.map((r) =>
    inRow.has(r)
      ? h('li', { class: 'is-card', 'data-batch-row': r.id, 'data-status': shownStatus(r) }, taskCard(r, act))
      : h(
          'li',
          { 'data-batch-row': r.id, 'data-status': r.discarded ? 'discarded' : shownStatus(r), onclick: r.discarded ? null : () => act.open(r.id) },
          h('span', { class: 'sx-batch-name' }, `${(r.batch?.index ?? 0) + 1}. ${nameOf(r)}`),
          h('span', { class: 'sx-batch-amt' }, `${num(r.total)}원`),
          r.discarded ? chip('discarded') : chip(shownStatus(r)),
          r.result?.approvalNo ? h('span', { class: 'sx-batch-no' }, `승인번호 ${approvalText(r.result.approvalNo)}`) : null,
        ),
  );
  const lead = ended
    ? `${runs.length}건 중 ${done}건 ${did}했어요.`
    : halted
      ? `${done}건 ${did}하고 멈췄어요. 남은 건은 한 건씩 승인해요.`
      : approved
      ? `차례로 ${did}하고 있어요.`
      : `모두 ${num(total)}원. 한 번 승인하면 차례로 ${did}해요.`;
  return h(
    'article',
    { class: 'sx-card sx-batch', 'data-batch': runs[0].batch.id, 'data-done': done },
    h('div', { class: 'sx-card-hd' }, titleWithIcon(ended && done ? 'doneCircle' : 'doc', `세금계산서 ${runs.length}건, 차례로 ${did}`), h('span', { class: `sx-chip${ended && done ? ' is-done' : ''}` }, `${done}/${runs.length} ${did}`)),
    h('p', { class: 'sx-meta' }, lead),
    h('ol', { class: 'sx-batch-list' }, rows),
    focus && !inRow.has(focus) ? taskCard(focus, act) : null,
  );
}

export const DONE_MAIL_TEXT = { sent: '보냈어요', none: '보내지 않았어요' };

const mailState = (run) => (run.result.mailTo ? 'sent' : 'none');

export function whereRows(run) {
  if (run.cert) return [[portalOf(run), `${run.cert.name} 1건 발급`], ['보관', '이 PC 문서함'], modelRow(run.sent), serverRow(run.sent)];
  const to = run.result.mailTo;
  const mail = to ? ['메일', to] : null;
  return [['홈택스', '전자세금계산서 1건 발급'], mail, ['보관', '이 PC 문서함'], modelRow(run.sent), serverRow(run.sent)];
}
const panelX = (act) => h('button', { type: 'button', class: 'panel-x', 'aria-label': '패널 닫기', onclick: act.closePanel }, icon('close'));

export function runPanel(run, act) {
  const st = run.status;
  const r = run.result;
  const rows = run.cert
    ? [
        st === 'done' && r?.approvalNo ? ['접수번호', r.approvalNo, { mono: true }] : null,
        ['신청 사업자', act.supplier()],
        ['서류', run.cert.name],
        ['사용 용도', run.cert.inputs.purpose],
        ['제출처', run.cert.inputs.submitTo],
        ['발급 인증', run.auth],
      ]
    : [
        st === 'done' && r ? ['승인번호', approvalText(r.approvalNo), { long: true }] : null,
        run.amend ? ['사유', run.amend.view.label] : null,
        run.amend?.view.original ? ['원래 계산서', `${md(run.amend.view.original.date)}, ${won(run.amend.view.original.total)}`] : null,
        ['내 사업장', act.supplier()],
        ['거래처', run.counterparty.name],
        ['사업자번호', fmtBiz(run.counterparty.bizNo), { mono: true }],
        ['품목', run.item || null],
        ['작성일', dayText(run.writeDate)],
        ['받는 이메일', run.email.value],
        ['발급 인증', run.auth],
      ];
  const canStop = run.stopsNow || st === 'preparing' || st === 'waiting' || (st === 'turn' && (!!run.handoff || run.steps[4].state !== 'done'));
  return h(
    'div',
    { class: 'panel-in', 'data-panel-run': run.id },
    h('div', { class: 'sx-card-hd' }, h('div', { class: 'sx-card-title' }, runTitle(run)), chip(shownStatus(run)), panelX(act)),
    run.cert ? null : amount(run.total, run.supply, run.tax, null),
    st === 'attention' && run.inDoubt && !settling(run) ? checkListGuide(run, act) : null,
    kv(rows),
    st === 'done' ? null : steps(runSteps(run)),
    canStop ? h('div', { class: 'sx-actions' }, btn('중지', () => act.stop(run.id), 'sx-btn-quiet', { 'data-act': 'panel-stop' })) : null,
    st === 'done' ? (run.result.noFile ? line(NO_FILE_TEXT, true) : h('div', { class: 'sx-actions' }, ...fileBtns(() => act.openRunDoc(run), () => act.openRunDoc(run, true), 'panel-'))) : null,
  );
}

export const BROWSER_STATUSES = ['preparing', 'turn', 'waiting', 'issuing'];
const parseUrl = (raw) => {
  const url = raw.replace(/^[a-z]+:\/\//i, '');
  const i = url.indexOf('/');
  const host = i < 0 ? url : url.slice(0, i);
  const rest = i < 0 ? '' : url.slice(i);
  return { secure: !!host && !/^(127\.0\.0\.1|localhost)(:|$)/.test(host), host, rest: rest === '/' ? '' : rest };
};
export function browserTabTitle(url, portal = '홈택스') {
  const { host } = parseUrl(url ?? '');
  if (/(^|\.)hometax\.go\.kr$/.test(host)) return '국세청 홈택스';
  if (/(^|\.)gov\.kr$/.test(host)) return '정부24';
  if (/^(127\.0\.0\.1|localhost)(:|$)/.test(host)) return `${portal}(시험 페이지)`;
  return host || portal;
}
export function browserUrlParts(url) {
  const u = parseUrl(url ?? '');
  return u.host ? [u.secure ? icon('lock') : null, h('span', { class: 'bp-host' }, u.host)] : [h('span', { class: 'bp-host is-empty' }, '주소 입력')];
}
const navIcon = (name, label, onclick = null) => h('button', { type: 'button', class: 'bp-icon', disabled: !onclick, 'aria-label': label, title: onclick ? label : null, onclick }, icon(name));
const sizeIcon = (big, act) => h('button', { type: 'button', class: 'bp-icon', 'data-act': 'browser-size', 'aria-pressed': String(big), title: big ? '브라우저 작게' : '브라우저 크게', 'aria-label': big ? '브라우저 작게' : '브라우저 크게', onclick: () => act.browserSize(!big) }, icon(big ? 'shrink' : 'expand'));
const resizeEdge = (act) => (act.browserDrag ? h('div', { class: 'bp-resize', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': '브라우저 폭 조절', title: '끌어서 폭 조절', onpointerdown: act.browserDrag }) : null);
export const webTabTitle = (t) => t.title || parseUrl(t.url ?? '').host || '새 탭';
const browserTab = ({ current, url, onSelect, onClose }, ...label) =>
  h(
    'div',
    { class: 'bp-tab', 'aria-current': current ? 'page' : null },
    h('button', { type: 'button', class: 'bp-tab-go', title: url || null, onclick: onSelect }, ...label),
    h('button', { type: 'button', class: 'bp-tab-x', 'aria-label': '탭 닫기', title: '탭 닫기', onclick: onClose }, icon('close')),
  );
let stripView = { current: '', left: 0 };
export function browserTabs(b, act) {
  const current = b.on === 'run' ? b.run?.id : b.web.active;
  const strip = h(
    'div',
    {
      class: 'bp-tabs-strip',
      onwheel: (e) => {
        if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
        e.currentTarget.scrollLeft += e.deltaY;
        e.preventDefault();
      },
    },
    b.run
      ? browserTab(
          { current: b.on === 'run', url: b.run.url, onSelect: () => act.open(b.run.id), onClose: () => act.runTabClose(b.run.id) },
          b.on === 'run' ? null : h('i', { class: 'bp-tab-dot', 'aria-label': '작업 중' }),
          h('span', { id: 'browser-tab-title' }, b.run.title),
        )
      : null,
    ...b.web.tabs.map((t) => browserTab({ current: b.on === 'web' && t.id === b.web.active, url: t.url, onSelect: () => act.webSelect(t.id), onClose: () => act.webClose(t.id) }, h('span', {}, webTabTitle(t)))),
  );
  const fit = () => {
    const over = strip.scrollWidth > strip.clientWidth + 1;
    strip.classList.toggle('is-over', over);
    strip.classList.toggle('at-start', strip.scrollLeft <= 1);
    strip.classList.toggle('at-end', strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 1);
  };
  strip.addEventListener(
    'scroll',
    () => {
      stripView.left = strip.scrollLeft;
      fit();
    },
    { passive: true },
  );
  requestAnimationFrame(() => {
    if (!strip.isConnected) return;
    strip.scrollLeft = stripView.left;
    if (stripView.current !== current) strip.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    stripView = { current, left: strip.scrollLeft };
    fit();
  });
  return h('div', { class: 'bp-tabs' }, strip, navIcon('plus', '새 탭', act.webOpen));
}
export function webNavButtons(t, act) {
  return [
    navIcon('arrowLeft', '뒤로', t.back ? () => act.webNav(t.id, 'back') : null),
    navIcon('arrowRight', '앞으로', t.forward ? () => act.webNav(t.id, 'forward') : null),
    t.loading ? navIcon('close', '멈추기', () => act.webNav(t.id, 'stop')) : navIcon('refresh', '새로고침', t.url ? () => act.webNav(t.id, 'reload') : null),
  ];
}
const WEB_ERROR_TEXT = { offline: '인터넷이 끊겼어요', no_host: '없는 주소예요', no_reply: '사이트가 응답하지 않아요', unsafe: '안전하지 않은 사이트예요', blocked: '여기서 열 수 없는 주소예요', other: '페이지를 열 수 없어요' };
export function webScreen(t) {
  if (!t.url) return [h('div', { class: 'bp-empty' }, icon('globe'))];
  if (t.error) return [h('div', { class: 'bp-empty' }, icon('globe'), h('b', {}, WEB_ERROR_TEXT[t.error] ?? WEB_ERROR_TEXT.other), h('span', {}, parseUrl(t.url).host))];
  return [];
}
export function webPane(b, act) {
  const t = b.web.tabs.find((x) => x.id === b.web.active) ?? b.web.tabs[0];
  const addr = h('input', { type: 'text', class: 'bp-addr-in', 'data-web-addr': t.id, value: t.url, placeholder: '주소 입력', 'aria-label': '주소', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  let fresh = false;
  addr.addEventListener('focus', () => {
    addr.select();
    fresh = true;
  });
  addr.addEventListener('mouseup', (e) => {
    if (fresh) {
      e.preventDefault();
      addr.select();
    }
    fresh = false;
  });
  addr.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter' && addr.value.trim()) {
      e.preventDefault();
      addr.blur();
      act.webGo(t.id, addr.value);
    } else if (e.key === 'Escape') {
      addr.value = b.web.tabs.find((x) => x.id === t.id)?.url ?? '';
      addr.select();
    }
  });
  return h(
    'section',
    { class: 'bp', 'data-pane': 'web', 'data-tab': t.id, 'aria-label': '앱 안 브라우저' },
    resizeEdge(act),
    h('div', { class: 'bp-bar' }, browserTabs(b, act), h('i', { class: 'bp-gap' }), sizeIcon(b.big, act)),
    h('div', { class: 'bp-nav' }, ...webNavButtons(t, act), h('div', { class: 'bp-addr' }, addr)),
    h('div', { class: 'run-screen', 'data-web-screen': t.id }, ...webScreen(t)),
  );
}
export function browserPane(run, url, b, act) {
  if (!BROWSER_STATUSES.includes(run.status) && !run.starting) return null;
  return h(
    'section',
    { class: 'bp', 'data-browser-pane': run.id, 'data-pane': 'run', 'aria-label': '앱 안 브라우저' },
    resizeEdge(act),
    h(
      'div',
      { class: 'bp-bar' },
      browserTabs(b, act),
      h('i', { class: 'bp-gap' }),
      h('span', { class: 'bp-state', 'data-bp-state': 'loading', title: '이 화면은 직접 눌러도 돼요. 인증서 비밀번호는 앱 창에 넣어 주세요.' }, '여는 중'),
      sizeIcon(b.big, act),
    ),
    h('div', { class: 'bp-nav' }, navIcon('arrowLeft', '뒤로'), navIcon('arrowRight', '앞으로'), navIcon('refresh', '새로고침'), h('div', { class: 'bp-addr', id: 'browser-addr', role: 'status', 'aria-label': '지금 열린 주소', title: url || null }, ...browserUrlParts(url))),
    h('div', { class: 'run-screen', 'data-run-screen': run.id }, h('p', { class: 'sx-meta bp-wait' }, h('i', { class: 'bp-wait-dot', 'aria-hidden': 'true' }), `${portalOf(run)} 여는 중`)),
  );
}

export function runDock(run, detail, open, onToggle) {
  const now = nowStep(run);
  const text = run.turn?.text ?? (verifying(run) ? verifyLine(run.verifyAttempt) : stepLine(now));
  detail.hidden = !open;
  const more = h('button', { type: 'button', class: 'sx-btn sx-btn-quiet bp-more', 'aria-expanded': String(open), 'data-act': 'dock-more' }, open ? '접기' : '자세히');
  more.onclick = () => {
    const o = detail.hidden;
    detail.hidden = !o;
    more.textContent = o ? '접기' : '자세히';
    more.setAttribute('aria-expanded', String(o));
    onToggle(o);
  };
  return h(
    'div',
    { class: `bp-dock${open ? ' is-open' : ''}`, 'data-bp-dock': run.id },
    h('div', { class: 'bp-dock-hd' }, h('div', { class: 'sx-card-title' }, runTitle(run)), text ? h('span', { class: 'bp-dock-now' }, text) : null, chip(shownStatus(run)), more),
    detail,
  );
}

function checkListGuide(run, act) {
  const c = (v) => () => act.copy(v);
  return h(
    'div',
    { class: 'sx-check', 'data-check-list': run.id },
    h('div', { class: 'sx-panel-sec' }, `${portalOf(run)}에서 직접 확인`),
    note(`${portalOf(run)} 발급목록에 이 건이 있으면 이미 발급된 거예요. 다시 발급하지 마세요.`, !(run.attest?.note && run.attest.state !== 'sent')),
    kv(
      run.cert
        ? [
            ['발급일', run.writeDate, { copy: c(run.writeDate) }],
            ['서류', run.cert.name, { copy: c(run.cert.name) }],
            ['사용 용도', run.cert.inputs.purpose],
          ]
        : [
            ['작성일자', run.writeDate, { copy: c(run.writeDate) }],
            ['공급받는자', run.counterparty.name, { copy: c(run.counterparty.name) }],
            ['사업자번호', fmtBiz(run.counterparty.bizNo), { mono: true, copy: c(fmtBiz(run.counterparty.bizNo)) }],
            ['합계', won(run.total), { copy: c(String(run.total)) }],
          ],
    ),
    run.attest?.note ? note(run.attest.note, run.attest.state !== 'sent') : null,
  );
}


export function securityBox(st, ops, onOk) {
  const box = h('div', { class: 'sx-note is-attention onb-security', role: 'alert', 'data-security': st.state });
  const recheck = () => (box.isConnected ? void ops.check().then((r) => r?.state && draw(r), () => {}) : window.removeEventListener('focus', recheck));
  const draw = (s) => {
    box.dataset.security = s.state;
    box.replaceChildren();
    if (s.state !== 'missing' && s.state !== 'stopped') {
      window.removeEventListener('focus', recheck);
      box.remove();
      onOk?.(s);
      return;
    }
    const missing = s.state === 'missing';
    const run = (fn) => async () => {
      try {
        const r = await fn();
        if (r && r.state) draw(r);
      } catch {
        /* 버튼만 다시 누르게 둔다 */
      }
    };
    const main = missing && s.installUrl ? btn('설치 파일 받기', run(async () => (await ops.install(), null)), 'sx-btn-primary', { 'data-act': 'security-install' }) : !missing && s.canStart ? btn('켜기', run(ops.start), 'sx-btn-primary', { 'data-act': 'security-start' }) : null;
    box.append(
      icon('warn'),
      h(
        'div',
        { class: 'sx-note-body' },
        h('b', { class: 'sx-note-title' }, missing ? `홈택스 인증서 프로그램(${s.name})이 없어요` : `홈택스 인증서 프로그램(${s.name})이 꺼져 있어요`),
        main ? h('div', { class: 'sx-actions' }, main) : null,
      ),
    );
  };
  window.addEventListener('focus', recheck);
  draw(st);
  return box;
}
