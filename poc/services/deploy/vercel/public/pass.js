/* global document, location */
export const post = (path, body, headers = {}) =>
  fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body ?? {}) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

export const bearer = (session) => ({ authorization: `Bearer ${session}` });

export const openCardPage = (checkout) => {
  const url = checkout.body.checkoutUrl;
  if (checkout.status !== 200 || typeof url !== 'string' || !url.startsWith(`${location.origin}/v1/billing/card?ref=`)) return false;
  location.href = url;
  return true;
};

export const LATER = '잠시 뒤 다시 해 주세요';

export function passForm({ ready = () => true, idMode = () => false, onVerified }) {
  const $ = (s) => document.querySelector(s);
  const phone = $('[data-phone]');
  const send = $('[data-send]');
  const code = $('[data-code]');
  const id = $('[data-id]');
  const pw = $('[data-pw]');
  const warn = $('[data-warn]');
  const go = $('[data-go]');
  const swap = $('[data-swap]');
  const tucked = code.hidden;
  let pass = null;
  let sent = null;
  let busy = false;

  const say = (text) => {
    warn.textContent = text;
  };
  const filled = () => (idMode() ? id.value.trim() && pw.value : sent && /^[0-9]{6}$/.test(code.value));
  const sync = () => {
    send.disabled = busy || !ready() || !phone.value.trim();
    go.disabled = busy || !ready() || !filled();
    if (swap) swap.disabled = busy;
  };
  const fail = (text = LATER) => {
    busy = false;
    say(text);
    sync();
  };
  const run = async (work) => {
    busy = true;
    sync();
    say('');
    try {
      await work();
    } catch {
      fail();
    }
  };
  const start = async () => {
    if (pass) return true;
    const s = await post('/v1/pass/start-web');
    if (s.status === 200) pass = s.body;
    return !!pass;
  };
  const clearCode = () => {
    sent = null;
    code.value = '';
    code.disabled = true;
    if (tucked) code.hidden = true;
    send.textContent = '인증번호 받기';
  };
  const restart = () => {
    pass = null;
    clearCode();
  };

  for (const el of [phone, code, id, pw]) el?.addEventListener('input', sync);

  send.addEventListener('click', () =>
    run(async () => {
      if (!(await start())) return fail();
      const r = await post('/v1/pass/web/send', { txn: pass.txn, phone: phone.value.trim() });
      if (r.status !== 200) {
        restart();
        return fail();
      }
      if (r.body.warn) return fail(r.body.warn);
      sent = r.body;
      busy = false;
      send.textContent = '다시 받기';
      code.disabled = false;
      code.hidden = false;
      code.value = '';
      sync();
      code.focus();
    }),
  );

  go.addEventListener('click', () =>
    run(async () => {
      const byId = idMode();
      if (!(await start())) return fail();
      const v = byId
        ? await post('/v1/pass/web/id', { txn: pass.txn, id: id.value.trim(), password: pw.value })
        : await post('/v1/pass/web/verify', { txn: pass.txn, phone: sent.phone, st: sent.st, exp: sent.exp, code: code.value });
      if (v.status !== 200) {
        restart();
        return fail();
      }
      if (v.body.warn) {
        if (v.body.again) clearCode();
        return fail(v.body.warn);
      }
      const { passId } = pass;
      restart();
      await onVerified(passId, byId);
    }),
  );

  sync();
  return { sync, say, fail };
}
