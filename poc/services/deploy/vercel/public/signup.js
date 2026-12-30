/* global document, location */
import { LATER, bearer, passForm, post } from './pass.js';

const CONSENTS = ['terms-2027-02-04', 'privacy-2027-02-04'];
const $ = (s) => document.querySelector(s);
const agrees = [...document.querySelectorAll('[data-agree]')];
const name = $('[data-name]');
const named = () => name.value.normalize('NFC').trim();
let ask = null;

const form = passForm({
  ready: () => ask !== null && agrees.every((a) => a.checked) && (!ask || named().length > 0),
  extra: () => (ask ? { name: named() } : {}),
  onVerified: async (passId) => {
    const r = await post('/v1/pass/redeem', { passId });
    if (r.status !== 200) return form.fail();
    const auth = bearer(r.body.session);
    for (const version of CONSENTS) if ((await post('/v1/consents', { version }, auth)).status !== 204) return form.fail();
    const e = await fetch('/v1/billing/entitlement', { headers: auth, cache: 'no-store' }).then((x) => (x.ok ? x.json() : null));
    if (!e) return form.fail();
    if (!r.body.created || e.state !== 'trial') {
      sessionStorage.setItem('sax.session', r.body.session);
      location.href = '/login';
      return;
    }
    const k = new Date(e.until + 9 * 3600_000);
    $('[data-free]').textContent = `${k.getUTCMonth() + 1}월 ${k.getUTCDate()}일까지 무료예요`;
    $('[data-join]').hidden = true;
    $('[data-done]').hidden = false;
  },
});
for (const el of [...agrees, name]) el.addEventListener('input', form.sync);
try {
  const r = await fetch('/v1/pass/web/ask', { cache: 'no-store' });
  if (!r.ok) throw new Error('ask');
  ask = (await r.json()).ask === true;
  name.hidden = $('[data-member]').hidden = !ask;
  form.sync();
} catch {
  form.say(LATER);
}
