import { guardSecret } from './secret-keys.js';
import { h, icon } from './shell-views.js';

export const LIMITS = Object.freeze({
  bizNo: 12,
  name: 100,
  rep: 100,
  phone: 20,
  bizType: 100,
  bizItem: 100,
  address: 200,
  addressSearch: 60,
  addressDetail: 40,
  email: 254,
  item: 100,
  remark: 75,
  account: 20,
  accountAlias: 60,
  holder: 60,
  payer: 60,
});
const AMOUNT_MAX = 999_999_999_999;

const EMAIL = /^(?=[^@]{1,64}@)[\w!#$%&'*+/=?^`{|}~-]+(?:\.[\w!#$%&'*+/=?^`{|}~-]+)*@(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}{2,}$/u;
export const emailOk = (t) => EMAIL.test(t);
const BIZ_W = [1, 3, 7, 1, 3, 7, 1, 3, 5];

export function bizNoOk(d) {
  if (!/^\d{10}$/.test(d)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(d[i]) * BIZ_W[i];
  sum += Math.floor((Number(d[8]) * 5) / 10);
  return (10 - (sum % 10)) % 10 === Number(d[9]);
}
export const halfDigits = (s) => String(s ?? '').replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
export const digitsOnly = (s) => halfDigits(s).replace(/\D/g, '');
export const bizDigits = (s) => digitsOnly(s).slice(0, 10);
const bizShape = (d) => (d.length > 5 ? `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}` : d.length > 3 ? `${d.slice(0, 3)}-${d.slice(3)}` : d);
const commas = (d) => (d ? Number(d).toLocaleString('en-US') : '');
export const amountOf = (input) => Number(digitsOnly(input.value)) || 0;

const checks = new WeakMap();
const setters = new WeakMap();
const extras = new WeakMap();
let seq = 0;

const need = (required, text) => (required ? (typeof required === 'string' ? required : text) : null);

function base(tag, { compact, cls, required, ...attrs }, setup) {
  const own = {};
  const handlers = [];
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on') && typeof v === 'function') handlers.push([k.slice(2), v]);
    else own[k] = v;
  }
  const el = h(tag, { autocomplete: 'off', ...own, class: `sx-field-input${compact ? ' is-compact' : ''}${cls ? ` ${cls}` : ''}`, required: !!required, 'aria-required': required ? 'true' : null });
  setup?.(el);
  for (const [type, fn] of handlers) el.addEventListener(type, fn);
  return el;
}

function reshape(input, shape) {
  const v = input.value;
  const next = shape(halfDigits(v));
  if (next === v) return;
  const at = input.selectionStart ?? v.length;
  const before = digitsOnly(v.slice(0, at)).length;
  input.value = next;
  if (document.activeElement !== input) return;
  let i = 0;
  for (let n = 0; i < next.length && n < before; i++) if (/\d/.test(next[i])) n++;
  try {
    input.setSelectionRange(i, i);
  } catch {
    // 커서를 못 두는 칸
  }
}

export function textInput({ value, max, required, ...attrs } = {}) {
  const input = base('input', { type: 'text', value: value ?? '', maxlength: max, required, ...attrs });
  checks.set(input, (v) => (v.trim() ? null : need(required, '이 칸을 채워 주세요.')));
  return input;
}

export function bizNoInput({ value, required, ...attrs } = {}) {
  const input = base('input', { type: 'text', inputmode: 'numeric', spellcheck: 'false', placeholder: '000-00-00000', value: bizShape(bizDigits(value)), required, cls: 'is-num', ...attrs }, (el) =>
    el.addEventListener('input', () => reshape(el, (v) => bizShape(bizDigits(v)))),
  );
  checks.set(input, (v) => {
    const d = bizDigits(v);
    if (!d) return need(required, '사업자번호를 넣어 주세요.');
    if (d.length !== 10) return '사업자번호 10자리를 모두 넣어 주세요.';
    return bizNoOk(d) ? null : '사업자번호가 맞지 않아요. 숫자를 다시 확인해 주세요.';
  });
  return input;
}

export function emailInput({ value, required, ...attrs } = {}) {
  const input = base('input', { type: 'email', inputmode: 'email', spellcheck: 'false', autocapitalize: 'off', maxlength: LIMITS.email, value: value ?? '', required, ...attrs });
  checks.set(input, (v) => {
    const t = v.trim();
    if (!t) return need(required, '이메일 주소를 넣어 주세요.');
    return emailOk(t) ? null : '이메일 주소 모양이 맞지 않아요. 예: tax@example.com';
  });
  return input;
}

export function amountInput({ value, units = false, required = true, ...attrs } = {}) {
  const start = value === null || value === undefined || value === '' ? '' : /^[\d,]+$/.test(String(value)) ? commas(String(value).replace(/\D/g, '')) : String(value);
  const input = base('input', { type: 'text', inputmode: 'numeric', spellcheck: 'false', maxlength: units ? 30 : null, value: start, required, cls: 'is-amount', ...attrs }, (el) =>
    el.addEventListener('input', () => reshape(el, (v) => (units && !/^[\d,]*$/.test(v) ? v : commas(v.replace(/\D/g, '').slice(0, 12))))),
  );
  checks.set(input, (v) => {
    const t = v.trim();
    if (!t) return need(required, '금액을 넣어 주세요.');
    if (t.includes('-')) return '0원보다 큰 금액을 넣어 주세요.';
    if (units && !/^[\d,\s]+$/.test(t)) return null;
    const n = Number(t.replace(/\D/g, ''));
    if (!(n > 0)) return '0원보다 큰 금액을 넣어 주세요.';
    return n > AMOUNT_MAX ? '1조 원보다 작은 금액을 넣어 주세요.' : null;
  });
  return input;
}

export function accountInput({ value, required = true, ...attrs } = {}) {
  const input = base('input', { type: 'text', inputmode: 'numeric', spellcheck: 'false', value: String(value ?? '').replace(/\D/g, ''), required, cls: 'is-num', ...attrs }, (el) =>
    el.addEventListener('input', () => reshape(el, (v) => v.replace(/\D/g, '').slice(0, LIMITS.account))),
  );
  checks.set(input, (v) => {
    if (!v) return need(required, '계좌번호를 넣어 주세요.');
    return /^\d{6,20}$/.test(v) ? null : '계좌번호를 숫자로 6~20자리 넣어 주세요.';
  });
  return input;
}

export function dateInput({ value, required, ...attrs } = {}) {
  const input = base('input', { type: 'date', max: '9999-12-31', required, ...attrs });
  input.value = value ?? '';
  checks.set(input, (v) => (input.validity.badInput || (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) ? '날짜를 끝까지 넣어 주세요.' : v ? null : need(required, '날짜를 넣어 주세요.')));
  return input;
}

const selectArrow = () => h('span', { class: 'sx-field-arrow', 'aria-hidden': 'true' }, icon('chevron'));

export function selectInput(options, { value, ...attrs } = {}) {
  const input = base('select', attrs, (el) => el.append(...options.map(([v, label]) => h('option', { value: v, selected: v === value }, label))));
  extras.set(input, [selectArrow()]);
  return input;
}

export function secretInput({ label = '비밀번호', cls, ...attrs } = {}) {
  const input = base('input', { type: 'password', spellcheck: 'false', autocapitalize: 'off', cls: cls ? `is-secret ${cls}` : 'is-secret', ...attrs });
  let timer = null;
  const plain = h('span', { class: 'sx-field-plain', 'aria-hidden': 'true' });
  const eye = h('button', { type: 'button', class: 'sx-field-eye', 'aria-pressed': 'false', 'aria-label': `${label} 보기` }, icon('eye'));
  const shown = () => eye.getAttribute('aria-pressed') === 'true';
  const show = (on) => {
    clearTimeout(timer);
    plain.textContent = on ? input.value : '';
    input.classList.toggle('is-shown', on);
    eye.setAttribute('aria-pressed', String(on));
    eye.setAttribute('aria-label', `${label} ${on ? '가리기' : '보기'}`);
    eye.replaceChildren(icon(on ? 'eyeOff' : 'eye'));
    if (on) timer = setTimeout(() => show(false), 30_000);
  };
  eye.addEventListener('mousedown', (e) => e.preventDefault());
  eye.addEventListener('click', () => {
    show(!shown());
    input.focus();
  });
  input.addEventListener('input', () => shown() && show(false));
  extras.set(input, [plain, guardSecret(input), eye]);
  return input;
}

export function vaultSecret({ ask = null, onEnter = null, cls, ...attrs } = {}) {
  const input = base('input', { type: 'password', readonly: true, cls: cls ? `is-secret ${cls}` : 'is-secret', 'data-vault-slot': ask ?? 'store', ...attrs });
  input.vaultEnter = onEnter;
  extras.set(input, [h('span', { class: 'sx-field-eye', 'aria-hidden': 'true' }, icon('eye'))]);
  return input;
}

export function fieldBox(input) {
  const parts = extras.get(input);
  return parts ? h('span', { class: 'sx-field-box' }, input, ...parts) : input;
}

function wire(input, help, error) {
  const id = input.id || (input.id = `sx-f${++seq}`);
  const helpEl = help ? h('p', { class: 'sx-field-help', id: `${id}-help` }, help) : null;
  const errEl = h('p', { class: 'sx-field-error', id: `${id}-err`, role: 'alert', 'data-field-error': input.name || input.dataset.field || '' });
  const set = (text) => {
    errEl.textContent = text || '';
    errEl.hidden = !text;
    if (text) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
    const by = [helpEl?.id, text ? errEl.id : null].filter(Boolean).join(' ');
    if (by) input.setAttribute('aria-describedby', by);
    else input.removeAttribute('aria-describedby');
  };
  set(error);
  setters.set(input, set);
  input.addEventListener('blur', (e) => {
    if (input.disabled || e.relatedTarget?.closest?.('button')) return;
    const t = checks.get(input)?.(input.value);
    if (t) set(t);
  });
  input.addEventListener('input', () => !errEl.hidden && set(null));
  return { id, box: fieldBox(input), helpEl, errEl };
}

export function field({ label, input, help, error, after, attrs = {} }) {
  const { id, box, helpEl, errEl } = wire(input, help, error);
  const compact = input.classList.contains('is-compact');
  return h(
    'div',
    { ...attrs, class: `sx-field${compact ? ' is-compact' : ''}${attrs.class ? ` ${attrs.class}` : ''}` },
    h('label', { class: 'sx-field-label', for: id }, label),
    after ? h('div', { class: 'sx-field-row' }, box, after) : box,
    helpEl,
    errEl,
  );
}

export function kvField({ label, input, help, error, after, attrs = {} }) {
  const { id, box, helpEl, errEl } = wire(input, help, error);
  return [h('dt', {}, h('label', { class: 'sx-field-label', for: id }, label)), h('dd', { ...attrs, class: 'is-editing' }, after ? h('div', { class: 'sx-field-row' }, box, after) : box, helpEl, errEl)];
}

const stood = new WeakMap();
/**
 * 화면을 다시 그릴 때 글을 치던 칸과 그 틀은 옛 것이 화면에 남고(shell.js keepTyping), 새로 그린 짝은 화면에 붙지 않는다.
 * drawn 자리에 지금 화면에 있는 것이 shown임을 적어 둔다.
 */
export function shownFor(drawn, shown) {
  stood.set(drawn, shown);
}
/** 그릴 때 만든 요소가 화면에 붙지 않았으면 그 자리에 있는 화면의 요소를 준다. 손잡이가 그릴 때 만든 칸이나 틀을 쓸 때는 이것을 거친다 */
export function onScreen(el) {
  let e = el;
  while (e && !e.isConnected && stood.has(e)) e = stood.get(e);
  return e;
}

export function fieldError(input, text) {
  setters.get(onScreen(input))?.(text);
}

export function checkFields(root) {
  let first = null;
  for (const el of Array.isArray(root) ? root.map(onScreen) : onScreen(root).querySelectorAll('input, select, textarea')) {
    if (el.disabled || !checks.has(el)) continue;
    const t = checks.get(el)(el.value);
    if (!t) continue;
    setters.get(el)?.(t);
    first ??= el;
  }
  first?.focus();
  return !first;
}

export const keys = (submit, cancel) => (e) => {
  if (e.isComposing || e.keyCode === 229) {
    e.stopPropagation();
    return;
  }
  const t = e.target;
  if (e.key === 'Enter' && submit && (t.tagName === 'SELECT' || (t.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit'].includes(t.type)))) {
    e.preventDefault();
    e.stopPropagation();
    submit();
  } else if (e.key === 'Escape' && cancel) {
    e.preventDefault();
    e.stopPropagation();
    cancel();
  }
};
