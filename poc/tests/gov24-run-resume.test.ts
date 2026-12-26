import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import type { DataService, RunService } from '@sax/engine';
import type { Page } from 'playwright-core';
import { ADDRESS, gov24Runs } from './gov24-run-setup.ts';

describe('정부24 서류를 사장님이 이어 할 때(가짜 정부24 신청 화면)', () => {
  const t = gov24Runs();
  const { fake, fakeNow, receipt, applied, events, gates, next, approval, find, ME, signIn, start } = t;
  let origin: string;
  let page: Page;
  let data: DataService;
  let runs: RunService;
  before(() => {
    ({ origin, page, data, runs } = t.live());
  });

  it('G-03: 이어 받은 뒤 승인하기 전에 사장님이 신청한 것이 보여도 다시 신청하지 않는다', async () => {
    fake.signedIn = fake.unreadable = true;
    fake.daysLater = 4;
    const before = applied.length;
    const runId = start('gov24.localtax.cert');
    await next(() => events.find((x) => x.runId === runId && x.type === 'handoff'), 40_000);
    await page.evaluate((a) => {
      document.querySelector<HTMLInputElement>('#base')!.value = a;
      document.querySelector<HTMLInputElement>('[title="상세주소"]')!.value = '101호';
    }, ADDRESS);
    fake.listDelay = 1;
    applied.unshift({ no: receipt(), name: '지방세 납세증명서 발급' });
    assert.deepEqual(runs.resume(runId), { ok: true });
    const end = await find(runId, 'end');
    assert.deepEqual([end.status, applied.length - before, gates.some((g) => g.runId === runId)], ['success', 1, false], JSON.stringify(runs.inspect(runId)));
    fake.unreadable = false;
  });

  it('G-03: 이어 받은 뒤 다른 이름의 새 신청이 보이면 처음부터 다시 확인하고, 승인 없이는 신청하지 않는다', async () => {
    fake.unreadable = true;
    fake.daysLater = 5;
    const before = applied.length;
    const runId = start('gov24.localtax.cert');
    await next(() => events.find((x) => x.runId === runId && x.type === 'handoff'), 40_000);
    applied.unshift({ no: receipt(), name: '이름이 바뀐 서류' });
    assert.deepEqual(runs.resume(runId), { ok: true });
    await next(() => (events.filter((e) => e.runId === runId && e.type === 'handoff').length === 2 ? true : undefined));
    runs.stop(runId);
    await find(runId, 'end');
    assert.deepEqual([applied.length - before, gates.some((g) => g.runId === runId)], [1, false], JSON.stringify(runs.inspect(runId)));
    fake.unreadable = false;
  });

  it('G-03: 승인하면 신청하기 직전에 목록을 다시 읽고, 승인 카드가 떠 있는 동안 생긴 신청이 있으면 다시 신청하지 않는다', async () => {
    fake.daysLater = 6;
    applied.splice(3);
    const before = applied.length;
    const runId = start('gov24.localtax.cert');
    const req = await next(() => gates.find((g) => g.runId === runId));
    applied.unshift({ no: receipt(), name: '지방세 납세증명서 발급' });
    assert.deepEqual(runs.answer(approval(req)), { ok: true });
    const end = await next(() => events.find((e) => e.runId === runId && (e.type === 'end' || e.type === 'handoff')));
    assert.deepEqual([end.type, (end as { status?: string }).status, applied.length - before], ['end', 'success', 1], JSON.stringify([end, runs.inspect(runId)]));
  });

  it('G-03: 로그인하고 양식을 이어 받아도 전에 신청한 서류가 목록에 있다는 이유로 멈추지 않는다', async () => {
    fake.signedIn = false;
    fake.unreadable = true;
    fake.daysLater = 7;
    applied.unshift({ no: receipt(fakeNow() - 86_400_000), name: '지방세 납세증명서 발급' });
    const before = applied.length;
    const runId = start('gov24.localtax.cert');
    await signIn(runId);
    await next(() => events.find((x) => x.runId === runId && x.type === 'handoff' && x.phase === 'form'), 40_000);
    await page.evaluate((a) => {
      document.querySelector<HTMLInputElement>('#base')!.value = a;
      document.querySelector<HTMLInputElement>('[title="상세주소"]')!.value = '101호';
    }, ADDRESS);
    assert.deepEqual(runs.resume(runId), { ok: true });
    const req = await next(() => gates.find((g) => g.runId === runId) ?? (events.some((e) => e.runId === runId && e.type === 'end') ? assert.fail(JSON.stringify(runs.inspect(runId))) : undefined));
    assert.deepEqual(runs.answer(approval(req)), { ok: true });
    assert.deepEqual([(await find(runId, 'end')).status, applied.length - before], ['success', 1]);
    fake.unreadable = false;
  });

  it('G-03: 주소를 모르면 카드에서 찾아 고른 주소로 신청하고, 다음에는 그 주소를 골라 둔다', async () => {
    fake.signedIn = true;
    fake.daysLater = 10;
    const profile = data.profiles.byKind('business')!;
    data.profiles.upsert({ ...profile, address: '대전 대덕구 신탄진로 12' });
    const stopped = start('gov24.localtax.cert');
    assert.deepEqual([(await find(stopped, 'handoff')).code, (await find(stopped, 'handoff')).formOpen], ['gov24.address_card', undefined]);
    assert.deepEqual(runs.address(stopped), { search: '신탄진로 12', rows: [ADDRESS, `${ADDRESS}3`], road: ADDRESS, detail: '' });
    runs.stop(stopped);
    assert.equal((await find(stopped, 'end')).code, 'run.stopped', JSON.stringify(runs.inspect(stopped)));

    const runId = start('gov24.localtax.cert');
    await find(runId, 'handoff');
    assert.deepEqual(await runs.findAddress(runId, '없는 길 1'), { search: '없는 길 1', rows: [], road: null, detail: '' });
    assert.deepEqual((await runs.findAddress(runId, ' 신탄진로  12 '))?.rows, [ADDRESS, `${ADDRESS}3`]);
    assert.equal(runs.pickAddress(runId, '없는 주소', '').code, 'address.not_listed');
    assert.deepEqual(runs.pickAddress(runId, `${ADDRESS}3`, ' '), { ok: true });
    const req = await next(() => gates.find((g) => g.runId === runId));
    assert.deepEqual(await page.evaluate(() => [document.querySelector<HTMLInputElement>('#base')!.value, document.querySelector<HTMLInputElement>('[title="상세주소"]')!.value]), [`${ADDRESS}3(석봉동)`, '-']);
    assert.deepEqual(runs.answer(approval(req)), { ok: true });
    assert.equal((await find(runId, 'end')).status, 'success');

    fake.daysLater = 11;
    const again = start('gov24.localtax.cert');
    await find(again, 'handoff');
    assert.deepEqual(runs.address(again), { search: '신탄진로 12', rows: [ADDRESS, `${ADDRESS}3`], road: `${ADDRESS}3`, detail: '' });
    runs.stop(again);
    await find(again, 'end');
    data.profiles.upsert({ ...profile });
    assert.equal(data.profiles.certAddress(profile.id), null);
  });

  it('폰에서 승인하기 전에 [승인했어요]를 누르면 안내 창을 닫고 같은 요청을 기다리고, 승인한 뒤 누르면 이어 간다', async () => {
    fake.signedIn = fake.approvedOnPhone = false;
    fake.daysLater = 12;
    const runId = start('gov24.localtax.cert');
    await find(runId, 'handoff');
    assert.deepEqual(await runs.simpleAuth(runId, 'request', { ...ME, name: '이다라' }), { ok: false, code: 'simple.refused' });
    const before = fake.requests;
    assert.deepEqual(await runs.simpleAuth(runId, 'request', ME), { ok: true });
    for (let i = 0; i < 2; i++) assert.deepEqual(await runs.simpleAuth(runId, 'complete'), { ok: false, code: 'simple.not_approved' });
    fake.approvedOnPhone = true;
    assert.deepEqual(await Promise.all([runs.simpleAuth(runId, 'complete'), runs.simpleAuth(runId, 'complete')]), [{ ok: true }, { ok: true }]);
    await next(() => gates.find((g) => g.runId === runId));
    assert.equal(fake.requests - before, 1);
    runs.stop(runId);
    await find(runId, 'end');

    fake.signedIn = fake.approvedOnPhone = false;
    const again = start('gov24.localtax.cert');
    await find(again, 'handoff');
    assert.deepEqual(await runs.simpleAuth(again, 'request', ME), { ok: true });
    assert.deepEqual(await runs.simpleAuth(again, 'request', ME), { ok: true });
    assert.equal(fake.requests - before, 3);
    runs.stop(again);
    await find(again, 'end');
  });

  for (const [how, byHand] of [['로그인 화면만 열고', false], ['로그인한 창에서 직접 신청하고', true]] as const) {
    it(`G-03: ${how} [중지]하면 ${byHand ? '신청했을 수 있는 것으로 남기고, 다시 시작하면 새로 신청하지 않고 그 서류를 받는다' : '그냥 멈추고 다시 시작할 수 있다'}`, async () => {
      fake.signedIn = false;
      fake.daysLater = byHand ? 9 : 8;
      const runId = start('gov24.localtax.cert');
      await find(runId, 'handoff');
      await page.goto(`${origin}/${byHand ? '' : 'nlogin'}`);
      if (byHand) await page.evaluate(() => fetch(`/minwon/apply/general/api/iwcas/apply/aplyPrcs?name=${encodeURIComponent('지방세 납세증명서 발급')}`, { method: 'POST' }));
      runs.stop(runId);
      assert.equal((await find(runId, 'end')).code, byHand ? 'run.stopped_after_apply' : 'run.stopped', JSON.stringify(runs.inspect(runId)));
      const before = applied.length;
      fake.signedIn = byHand;
      const again = start('gov24.localtax.cert');
      if (byHand) {
        const e = await find(again, 'end');
        return void assert.deepEqual([e.status, applied.length - before, gates.some((g) => g.runId === again)], ['success', 0, false], JSON.stringify(runs.inspect(again)));
      }
      await find(again, 'handoff');
      runs.stop(again);
      await find(again, 'end');
    });
  }
});
