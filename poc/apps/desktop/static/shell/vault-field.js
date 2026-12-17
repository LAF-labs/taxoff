import { fieldBox, secretInput } from './fields.js';

const q = new URLSearchParams(location.search);
const root = document.getElementById('f');
document.documentElement.style.setProperty('--edge', `${Number(q.get('edge')) || 0}px`);
const label = q.get('label') || '비밀번호';
const store = q.get('mode') === 'store';
const input = secretInput({ label, 'aria-label': label });
root.append(fieldBox(input));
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
