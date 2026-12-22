/* global document, location */
(() => {
  const $ = (s) => document.querySelector(s);
  const agrees = [...document.querySelectorAll('[data-agree]')];
  const phone = $('[data-phone]');
  const send = $('[data-send]');
  const code = $('[data-code]');
  const warn = $('[data-warn]');
  const go = $('[data-join-go]');
  if (!go) return;
  const CONSENTS = ['terms-2026-12-21', 'privacy-2026-12-21'];
  let pass = null;
  let sent = null;
  let busy = false;

  const post = (path, body, headers = {}) =>
    fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body ?? {}) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const say = (text) => {
    warn.textContent = text;
    warn.hidden = !text;
  };
  const agreed = () => agrees.every((a) => a.checked);
  const sync = () => {
    send.disabled = busy || !agreed() || !phone.value.trim();
    go.disabled = busy || !agreed() || !sent || !/^[0-9]{6}$/.test(code.value);
  };
  const fail = () => {
    busy = false;
    say('잠시 뒤 다시 해 주세요');
    sync();
  };

  for (const el of [...agrees, phone, code]) el.addEventListener('input', sync);
  for (const a of agrees) a.addEventListener('change', sync);

  send.addEventListener('click', async () => {
    busy = true;
    sync();
    say('');
    try {
      if (!pass) {
        const s = await post('/v1/pass/start-web');
        if (s.status !== 200) return fail();
        pass = s.body;
      }
      const r = await post('/v1/pass/web/send', { txn: pass.txn, phone: phone.value.trim() });
      if (r.status !== 200) {
        pass = null;
        return fail();
      }
      busy = false;
      if (r.body.warn) {
        say(r.body.warn);
      } else {
        sent = r.body;
        send.textContent = '다시 받기';
        code.hidden = false;
        code.value = '';
        code.focus();
      }
      sync();
    } catch {
      fail();
    }
  });

  go.addEventListener('click', async () => {
    busy = true;
    sync();
    say('');
    try {
      const v = await post('/v1/pass/web/verify', { txn: pass.txn, phone: sent.phone, st: sent.st, exp: sent.exp, code: code.value });
      if (v.status !== 200) {
        pass = null;
        sent = null;
        code.hidden = true;
        send.textContent = '인증번호 받기';
        return fail();
      }
      if (v.body.warn) {
        busy = false;
        say(v.body.warn);
        if (v.body.again) {
          sent = null;
          code.hidden = true;
        }
        return sync();
      }
      const r = await post('/v1/pass/redeem', { passId: pass.passId });
      if (r.status !== 200) return fail();
      const auth = { authorization: `Bearer ${r.body.session}` };
      for (const version of CONSENTS) if ((await post('/v1/consents', { version }, auth)).status !== 204) return fail();
      const c = await post('/v1/billing/checkout', {}, auth);
      if (c.status === 200 && typeof c.body.checkoutUrl === 'string' && c.body.checkoutUrl.startsWith(`${location.origin}/v1/billing/card?ref=`)) {
        location.href = c.body.checkoutUrl;
        return;
      }
      if (c.status === 400 && c.body.error === 'request.param_rejected') {
        go.textContent = '이미 구독 중이에요';
        return;
      }
      fail();
    } catch {
      fail();
    }
  });
  sync();
})();
