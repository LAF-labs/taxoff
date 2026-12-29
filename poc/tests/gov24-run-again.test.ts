import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import type { RunService } from '@sax/engine';
import { gov24Runs } from './gov24-run-setup.ts';

describe('정부24 서류를 이미 신청했을 때(가짜 정부24 신청 화면)', () => {
  const t = gov24Runs();
  const { fake, applied, events, gates, next, approval, find, start } = t;
  let runs: RunService;
  before(() => {
    ({ runs } = t.live());
  });

  it('G-03: 앱이 신청한 것이 목록에 다른 이름으로 있거나 아직 처리 중이면 다시 신청하지 않는다', async () => {
    fake.signedIn = true;
    fake.daysLater = -1;
    fake.rename = '지방세납세증명';
    const runId = start('gov24.localtax.cert');
    assert.deepEqual(runs.answer(approval(await next(() => gates.find((g) => g.runId === runId)))), { ok: true });
    const first = await find(runId, 'end');
    fake.rename = '';
    const again = start('gov24.localtax.cert');
    const second = await find(again, 'end');
    assert.deepEqual([first.status, second.code, applied.length], ['in_doubt', 'cert.earlier_unconfirmed', 1], JSON.stringify([first, second, runs.inspect(again)]));
    Object.assign(applied[0]!, { name: '지방세 납세증명서 발급', status: '처리중' });
    const third = start('gov24.localtax.cert');
    assert.deepEqual([(await find(third, 'end')).code, applied.length, gates.length], ['cert.not_ready', 1, 1], JSON.stringify(runs.inspect(third)));
    applied[0]!.status = '처리완료 [문서생성중]';
    const fourth = start('gov24.localtax.cert');
    assert.deepEqual([(await find(fourth, 'end')).code, applied.length, gates.length], ['cert.not_ready', 1, 1], JSON.stringify(runs.inspect(fourth)));
    applied[0]!.status = '취소';
    fake.daysLater = 0;
  });

  it('G-02: 앱이 신청한 뒤 신청내역이 0건으로만 보이면 그날은 다시 신청하지 않는다', async () => {
    fake.signedIn = fake.listFails = true;
    fake.daysLater = -1;
    const before = applied.length;
    const runId = start('gov24.resident.abstract');
    assert.deepEqual(runs.answer(approval(await next(() => gates.find((g) => g.runId === runId)))), { ok: true });
    assert.equal((await find(runId, 'end')).status, 'in_doubt');
    fake.daysLater += 5 / 1440;
    const again = start('gov24.resident.abstract');
    const e = await next(() => events.find((x) => x.runId === again && x.type === 'end') ?? (gates.some((g) => g.runId === again) ? assert.fail('gate') : undefined));
    assert.deepEqual([(e as { code?: string }).code, applied.length - before], ['cert.earlier_unconfirmed', 1], JSON.stringify(runs.inspect(again)));
    fake.listFails = false;
    fake.daysLater = 0;
  });

  it('G-03: 출력 단추가 안 보이면 출력 횟수를 쓰지 않고 멈추고, 다시 시작하면 새로 신청하지 않고 그 서류를 받는다. 사장님이 직접 출력해 [열람문서]로 바뀐 신청은 끝난 것으로 본다', async () => {
    fake.signedIn = true;
    fake.daysLater = 20;
    const before = applied.length;
    const shown = gates.length;
    fake.prints = 0;
    fake.noPrint = true;
    const runId = start('gov24.localtax.cert');
    assert.deepEqual(runs.answer(approval(await next(() => gates.find((g) => g.runId === runId)))), { ok: true });
    const first = await find(runId, 'end');
    fake.noPrint = false;
    assert.deepEqual([first.documentId, applied.length - before, fake.prints], [undefined, 1, 0], JSON.stringify(first));
    const again = await find(start('gov24.localtax.cert'), 'end');
    assert.deepEqual([again.status, again.documentId, again.approvalNo, applied.length - before, gates.length - shown, fake.prints], ['success', 'doc', applied[0]!.no, 1, 1, 1], JSON.stringify(again));
    applied[0]!.status = `처리완료<br><button type="button" title="새 창 열림" class="btn secondary xsm" onclick="window.open('/ezpdfwv/viewer')">열람문서</button>`;
    const fresh = start('gov24.localtax.cert');
    await next(() => gates.find((g) => g.runId === fresh));
    runs.stop(fresh);
    assert.deepEqual([(await find(fresh, 'end')).documentId, applied.length - before, fake.prints], [undefined, 1, 1]);
  });
});
