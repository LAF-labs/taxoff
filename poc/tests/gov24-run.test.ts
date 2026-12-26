import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import type { RunEvent, RunService } from '@sax/engine';
import type { Page } from 'playwright-core';
import { GOV24_DOCS } from '../scripts/playbooks/gov24-certificate.ts';
import { ADDRESS, gov24Runs } from './gov24-run-setup.ts';

describe('정부24 서류 실행(가짜 정부24 신청 화면)', () => {
  const t = gov24Runs();
  const { fake, applied, events, gates, next, approval, find, signIn, start } = t;
  let page: Page;
  let runs: RunService;
  before(() => {
    ({ page, runs } = t.live());
  });

  it('로그인한 뒤 [신청하기]가 끝내 켜지지 않으면 로그인이 아니라 양식 단계에서 멈추고 신청하지 않는다', async () => {
    fake.signedIn = fake.stuck = true;
    const before = applied.length;
    const runId = start('gov24.resident.abstract');
    const e = await find(runId, 'handoff');
    assert.deepEqual([e.phase, e.code, gates.some((g) => g.runId === runId), applied.length], ['readback', 'step.timeout', false, before]);
    runs.stop(runId);
    await find(runId, 'end');
    fake.stuck = false;
  });

  for (const d of [...GOV24_DOCS].reverse()) {
    it(`${d.code}: 빈 양식에서 [신청하기]가 꺼져 있어도 칸을 다 채워 신청하고 문서를 받는다`, async () => {
      fake.signedIn = d.code !== 'G-03';
      const runId = start(d.id);
      if (!fake.signedIn) await signIn(runId);
      const req = await next(() => gates.find((g) => g.runId === runId) ?? (events.some((e) => e.runId === runId && e.type === 'end') ? assert.fail(JSON.stringify([events, runs.inspect(runId)])) : undefined));
      assert.ok(events.some((e) => e.runId === runId && e.type === 'phase' && e.phase === 'login' && e.state === 'done'));
      assert.deepEqual(runs.answer(approval(req)), { ok: true });
      const end = await find(runId, 'end');
      assert.deepEqual([end.status, end.code, applied[0]!.name], ['success', undefined, d.serviceName], JSON.stringify(runs.inspect(runId)));
    });
  }

  it('G-03: 정부24 주소 창을 못 읽으면 사장님이 주소를 넣고 [다 했어요]를 눌러 이어 간다', async () => {
    fake.unreadable = true;
    fake.daysLater = 1;
    const runId = start('gov24.localtax.cert');
    const e = await next(() => events.find((x) => x.runId === runId && x.type === 'handoff') as Extract<RunEvent, { type: 'handoff' }> | undefined, 40_000);
    assert.deepEqual([e.phase, gates.some((g) => g.runId === runId)], ['form', false]);
    await page.evaluate((a) => {
      document.querySelector<HTMLInputElement>('#base')!.value = a;
      document.querySelector<HTMLInputElement>('[title="상세주소"]')!.value = '101호';
    }, ADDRESS);
    assert.deepEqual(runs.resume(runId), { ok: true });
    const req = await next(() => gates.find((g) => g.runId === runId));
    assert.deepEqual(runs.answer(approval(req)), { ok: true });
    assert.equal((await find(runId, 'end')).status, 'success');
    fake.unreadable = false;
  });

  for (const [how, day] of [['resume', 2], ['manualDone', 3]] as const) {
    it(`G-03: 사장님이 창에서 직접 신청하고 ${how === 'resume' ? '[다 했어요]' : '[직접 발급함]'}을 누르면 다시 신청하지 않고 그 서류를 받는다`, async () => {
      fake.unreadable = true;
      fake.daysLater = day;
      const before = applied.length;
      const runId = start('gov24.localtax.cert');
      await next(() => events.find((x) => x.runId === runId && x.type === 'handoff'), 40_000);
      await page.evaluate(() => fetch(`/minwon/apply/other?name=${encodeURIComponent('지방세 납세증명서 발급')}`, { method: 'POST' }));
      assert.deepEqual(runs[how](runId), { ok: true });
      const end = await find(runId, 'end');
      assert.deepEqual([end.status, applied.length - before, gates.some((g) => g.runId === runId)], ['success', 1, false], JSON.stringify(runs.inspect(runId)));
      const again = start('gov24.localtax.cert');
      const second = await find(again, 'end');
      assert.deepEqual([second.status, applied.length - before, gates.some((g) => g.runId === again)], ['success', 1, false], JSON.stringify(runs.inspect(again)));
      fake.unreadable = false;
    });
  }
});
