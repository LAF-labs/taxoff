import { fieldBox, secretInput } from './fields.js';

function padInput(n, show) {
  let code = '';
  const dots = document.createElement('div');
  dots.className = show ? 'vf-dots is-shown' : 'vf-dots';
  dots.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < n; i++) dots.append(document.createElement('i'));
  const keys = document.createElement('div');
  keys.className = 'vf-keys';
  keys.tabIndex = -1;
  const el = { disabled: false, setAttribute: (k, v) => root.setAttribute(k, v), removeAttribute: (k) => root.removeAttribute(k), focus: () => keys.focus() };
  const draw = () =>
    [...dots.children].forEach((d, i) => {
      d.classList.toggle('is-on', i < code.length);
      if (show) d.textContent = code[i] ?? '';
    });
  const press = (k) => {
    if (el.disabled) return;
    if (k === 'del') code = code.slice(0, -1);
    else if (code.length < n) code += k;
    draw();
    if (code.length === 1 && k !== 'del') out({ t: 'typed' });
    if (code.length === n) out({ t: 'key', key: 'enter' });
  };
  for (const k of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del']) {
    if (!k) {
      keys.append(document.createElement('span'));
      continue;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = k === 'del' ? '⌫' : k;
    if (k === 'del') b.setAttribute('aria-label', '지우기');
    b.addEventListener('click', () => press(k));
    keys.append(b);
  }
  document.addEventListener('keydown', (e) => {
    if (/^[0-9]$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') press('del');
    else if (e.key === 'Escape') out({ t: 'key', key: 'escape' });
    else return;
    e.preventDefault();
  });
  root.classList.add('is-pad');
  root.append(dots, keys);
  Object.defineProperty(el, 'value', {
    get: () => code,
    set: (v) => {
      code = String(v);
      draw();
    },
  });
  return el;
}

const q = new URLSearchParams(location.search);
const root = document.getElementById('f');
document.documentElement.style.setProperty('--edge', `${Number(q.get('edge')) || 0}px`);
const label = q.get('label') || '비밀번호';
const store = q.get('mode') === 'store';
const pad = Number(q.get('pad')) || 0;
const input = pad ? padInput(pad, q.get('show') === '1') : secretInput({ label, 'aria-label': label });
if (!pad) root.append(fieldBox(input));
let port = null;
let sending = false;
let had = false;
const out = (m) => window.postMessage({ fieldOut: m }, '*');

function submit() {
  if (sending) return;
  if (!port) return out({ t: 'result', ok: false, error: 'not_ready' });
  if (!input.value) return out({ t: 'result', ok: false, error: 'empty' });
  const bytes = new TextEncoder().encode(input.value);
  input.value = '';
  had = false;
  sending = true;
  port.postMessage({ t: 'rpc', id: 1, method: store ? 'secret.store' : 'secret.provide', params: store ? { entries: [{ field: 'pw', bytes }] } : { bytes } });
  bytes.fill(0);
}

function look(m) {
  input.disabled = m.disabled === true;
  if (m.invalid === true) input.setAttribute('aria-invalid', 'true');
  else input.removeAttribute('aria-invalid');
  if (Number(m.font) > 0) document.documentElement.style.setProperty('--field-font', `${Number(m.font)}px`);
  root.classList.toggle('is-card', m.card === true);
}

window.addEventListener('message', (ev) => {
  if (ev.data === 'vault-secret-port' && ev.ports[0]) {
    port = ev.ports[0];
    port.onmessage = ({ data }) => {
      sending = false;
      out({ t: 'result', ok: !data?.error, error: data?.error ? String(data.error) : '' });
    };
    return;
  }
  const m = ev.data?.vaultField;
  if (!m) return;
  if (m.t === 'submit') submit();
  if (m.t === 'look') look(m);
  if (m.t === 'focus') input.focus();
});
if (!pad) {
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key !== 'Enter' && e.key !== 'Escape') return;
    e.preventDefault();
    out({ t: 'key', key: e.key === 'Enter' ? 'enter' : 'escape' });
  });
  input.addEventListener('input', () => {
    if (input.value && !had) out({ t: 'typed' });
    had = !!input.value;
  });
}
