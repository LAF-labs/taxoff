/* global document */
import { bearer, passForm, post } from './pass.js';

const CONSENTS = ['terms-2027-01-12', 'privacy-2027-01-12'];
const $ = (s) => document.querySelector(s);
const agrees = [...document.querySelectorAll('[data-agree]')];
const name = $('[data-name]');
const named = () => name.value.normalize('NFC').trim();

const form = passForm({
  ready: () => agrees.every((a) => a.checked) && (name.hidden || named().length > 0),
  onStart: (pass) => {
    name.hidden = $('[data-member]').hidden = !pass.ask;
  },
  extra: () => (name.hidden ? {} : { name: named() }),
  onVerified: async (passId) => {
    const r = await post('/v1/pass/redeem', { passId });
    if (r.status !== 200) return form.fail();
    const auth = bearer(r.body.session);
    for (const version of CONSENTS) if ((await post('/v1/consents', { version }, auth)).status !== 204) return form.fail();
    const e = await fetch('/v1/billing/entitlement', { headers: auth, cache: 'no-store' }).then((x) => (x.ok ? x.json() : null));
    if (!e) return form.fail();
    const k = new Date(e.until + 9 * 3600_000);
    $('[data-free]').textContent = e.state === 'trial' ? `${k.getUTCMonth() + 1}월 ${k.getUTCDate()}일까지 무료예요` : '';
    $('[data-join]').hidden = true;
    $('[data-done]').hidden = false;
  },
});
for (const el of [...agrees, name]) el.addEventListener('input', form.sync);
void form.start();
