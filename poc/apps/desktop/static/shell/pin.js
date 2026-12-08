document.documentElement.style.setProperty('--edge', `${Number(new URLSearchParams(location.search).get('edge')) || 0}px`);
const mode = document.body.dataset.mode;
const title = document.getElementById('t');
const msg = document.getElementById('msg');
const cells = document.getElementById('cells');
const input = document.getElementById('pin');
let port = null;
let seq = 0;
let first = null;
let sending = false;
const waiting = new Map();
const rpc = (method, params) =>
  new Promise((resolve) => {
    const id = ++seq;
    waiting.set(id, resolve);
    port.postMessage({ t: 'rpc', id, method, params });
  });

const boxes = Array.from({ length: 6 }, () => cells.appendChild(document.createElement('span')));
const draw = () => {
  const n = input.value.length;
  boxes.forEach((b, i) => {
    b.classList.toggle('is-full', i < n);
    b.classList.toggle('is-at', i === Math.min(n, 5) && n < 6);
  });
};
const reset = (text, wrong) => {
  input.value = '';
  msg.textContent = text;
  cells.classList.toggle('is-wrong', wrong);
  draw();
  input.focus();
};

window.addEventListener('message', (ev) => {
  if (ev.data !== 'vault-secret-port' || !ev.ports[0]) return;
  port = ev.ports[0];
  port.onmessage = ({ data }) => {
    const done = waiting.get(data?.id);
    waiting.delete(data?.id);
    done?.(data?.error ? { error: data.error } : data?.result);
  };
  input.focus();
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !e.isComposing) window.close();
});

const LEFT_TEXT = (n) => (n > 0 ? `PIN이 맞지 않아요. ${n}번 더 틀리면 PASS로 확인해야 해요` : 'PIN이 맞지 않아요');

async function full(pin) {
  if (mode === 'enter') {
    const r = await rpc('pin.enter', { pin });
    if (r?.ok || r?.reason === 'pin_blocked' || r?.error) return window.close();
    return reset(LEFT_TEXT(r?.pinLeft ?? 0), true);
  }
  if (first === null) {
    const r = await rpc('pin.again', {});
    if (r?.error) return window.close();
    first = pin;
    title.textContent = '한 번 더 눌러 주세요';
    return reset('', false);
  }
  const r = await rpc('pin.create', { pin: first, again: pin });
  if (r?.ok || r?.error) return window.close();
  first = null;
  title.textContent = 'PIN 6자리';
  reset(r?.reason === 'mismatch' ? '두 번 넣은 PIN이 달라요. 처음부터 넣어 주세요' : '처리하지 못했어요. 다시 넣어 주세요', true);
}

input.addEventListener('input', async () => {
  const v = input.value.replace(/\D/g, '').slice(0, 6);
  if (input.value !== v) input.value = v;
  if (v.length) cells.classList.remove('is-wrong');
  draw();
  if (v.length < 6 || sending || !port) return;
  sending = true;
  try {
    await full(v);
  } finally {
    sending = false;
  }
});
draw();
