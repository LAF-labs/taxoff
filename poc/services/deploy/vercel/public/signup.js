/* global document */
import { bearer, openCardPage, passForm, post } from './pass.js';

const CONSENTS = ['terms-2026-12-21', 'privacy-2026-12-21'];
const agrees = [...document.querySelectorAll('[data-agree]')];

const form = passForm({
  ready: () => agrees.every((a) => a.checked),
  onVerified: async (passId) => {
    const r = await post('/v1/pass/redeem', { passId });
    if (r.status !== 200) return form.fail();
    const auth = bearer(r.body.session);
    for (const version of CONSENTS) if ((await post('/v1/consents', { version }, auth)).status !== 204) return form.fail();
    const c = await post('/v1/billing/checkout', {}, auth);
    if (openCardPage(c)) return;
    if (c.status === 400 && c.body.error === 'request.param_rejected') {
      document.querySelector('[data-go]').textContent = '이미 구독 중이에요';
      return;
    }
    form.fail();
  },
});
for (const a of agrees) a.addEventListener('change', form.sync);
