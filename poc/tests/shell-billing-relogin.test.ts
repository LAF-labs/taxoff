import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';

interface Billing {
  load(): Promise<void>;
  reset(): void;
}
type Call = (method: string) => Promise<unknown>;
let createBilling: (ctx: { call: Call; rerender: () => void; errText: (e: Error) => string; relogin: () => void }) => Billing;

before(async () => {
  (globalThis as { window?: unknown }).window ??= { addEventListener: () => {} };
  ({ createBilling } = (await import(new URL('../apps/desktop/static/shell/shell-billing.js', import.meta.url).href)) as { createBilling: typeof createBilling });
});

describe('구독 화면: 다시 로그인하면 새로 불러온다', () => {
  it('로그인이 풀렸을 때 보낸 조회의 늦은 실패가, 다시 로그인하고 새로 부른 화면을 덮지 않는다', async () => {
    const waits: Array<{ ok: (v: unknown) => void; no: (e: Error) => void }> = [];
    let renders = 0;
    const b = createBilling({
      call: (m) => (m === 'billing.view' ? new Promise((ok, no) => waits.push({ ok, no })) : Promise.resolve(null)),
      rerender: () => void renders++,
      errText: (e) => e.message,
      relogin: () => {},
    });
    const old = b.load();
    b.reset();
    const fresh = b.load();
    waits[1]!.ok({ entitlement: { state: 'trial', until: null }, subscription: null });
    await fresh;
    const shown = renders;
    waits[0]!.no(new Error('account.device_key_replaced'));
    await old;
    assert.equal(renders, shown);
  });
});
