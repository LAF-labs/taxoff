import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import type { RunService } from '@sax/engine';
import type { Db } from '@sax/db';
import type { CertFixture } from './cert-fixture.ts';
import { certRuns, INPUTS } from './cert-run-setup.ts';

describe('민원증명 제품 실행: 결과를 못 본 신청(가짜 민원증명 페이지)', () => {
  const t = certRuns();
  const { start, gateFor, endOf, approval, diag, row, noApply, now, listsAtGate } = t;
  let fx: CertFixture;
  let db: Db;
  let runs: RunService;
  before(() => {
    ({ fx, db, runs } = t.live());
  });

  it('PC 시계가 12분 느려도 결과를 못 본 신청을 홈택스 시각으로 찾아 받고, 두 번 신청하지 않는다', async () => {
    const inputs = { ...INPUTS['H-08'], purpose: '금융기관제출용' };
    const kept = fx.records.splice(0);
    fx.knobs.clockMs = 12 * 60_000;
    const runId = start(runs, 'H-08', inputs);
    try {
      const req = await gateFor(runId);
      fx.knobs.lookupDownOnApply = true;
      assert.deepEqual(runs.answer(approval(req)), { ok: true });
      assert.equal((await endOf(runId)).status, 'in_doubt');
      fx.knobs.lookupDown = false;
      const rec = fx.records.at(-1)!;
      const at = (db.prepare('SELECT portal_at FROM irreversible_log WHERE run_id = ?').pluck().get(runId)) as string;
      assert.ok(Math.abs(Date.parse(at) - Date.parse(`${rec.receivedAt.replace(' ', 'T')}+09:00`)) < 10_000, `${at} ${rec.receivedAt}`);
      const before = now();
      const second = start(runs, 'H-08', inputs);
      const got = await endOf(second);
      assert.deepEqual([got.status, got.documentId, got.approvalNo], ['success', 'doc-cert', rec.receiptNo]);
      noApply(second, before);
      assert.deepEqual(row(runId), { state: 'committed', reason: 'reverify', verify_ref: rec.receiptNo });
    } catch (e) {
      await diag(runs, runId);
      throw e;
    } finally {
      fx.knobs.lookupDownOnApply = false;
      fx.knobs.lookupDown = false;
      fx.knobs.clockMs = 0;
      fx.records.splice(0, fx.records.length, ...kept);
    }
  });

  it('결과를 못 본 신청이 다 읽은 목록에 두 번 잇달아 없으면 원장을 not_committed로 정리하고 새로 신청한다. 목록을 못 읽으면 그대로 막는다', async () => {
    const inputs = { ...INPUTS['H-08'], purpose: '여권또는비자신청용' };
    const runId = start(runs, 'H-08', inputs);
    const kept: typeof fx.records = [];
    try {
      const req = await gateFor(runId);
      fx.knobs.lookupDownOnApply = true;
      assert.deepEqual(runs.answer(approval(req)), { ok: true });
      assert.equal((await endOf(runId)).status, 'in_doubt');
      db.prepare('UPDATE irreversible_log SET portal_at = ?, armed_at = ? WHERE run_id = ?').run(...Array(2).fill(new Date(Date.now() - 90_000).toISOString()), runId);
      kept.push(...fx.records.splice(0));
      const before = now();
      const blocked = start(runs, 'H-08', inputs);
      assert.equal((await endOf(blocked)).status, 'failed');
      noApply(blocked, before);
      assert.equal(row(runId)!.state, 'in_doubt', '목록을 못 읽은 것은 없는 것이 아니다');
      fx.knobs.lookupDown = false;
      const lists = fx.lists();
      const again = start(runs, 'H-08', inputs);
      const card = await gateFor(again);
      assert.equal(listsAtGate.get(again)! - lists, 3, '없는 것을 두 번 확인하고, 승인을 받기 전에 한 번 더 읽는다');
      assert.deepEqual(row(runId), { state: 'not_committed', reason: 'verify', verify_ref: null });
      assert.deepEqual(runs.answer(approval(card)), { ok: true });
      assert.equal((await endOf(again)).status, 'success');
      assert.equal(fx.posts(), before.posts + 1);
    } catch (e) {
      await diag(runs, runId);
      throw e;
    } finally {
      fx.knobs.lookupDownOnApply = false;
      fx.knobs.lookupDown = false;
      fx.records.unshift(...kept.slice(0, -1));
    }
  });

  it('접수가 확인된 오늘 신청이 목록에 없으면 새로 신청하지 않고 cert.earlier_unconfirmed로 끝난다', async () => {
    const inputs = { ...INPUTS['H-08'], purpose: '건강보험·국민연금공단제출용' };
    const runId = start(runs, 'H-08', inputs);
    const kept: typeof fx.records = [];
    try {
      assert.deepEqual(runs.answer(approval(await gateFor(runId))), { ok: true });
      assert.equal((await endOf(runId)).status, 'success');
      db.prepare('UPDATE irreversible_log SET portal_at = ?, armed_at = ? WHERE run_id = ?').run(...Array(2).fill(new Date(Date.now() - 90_000).toISOString()), runId);
      kept.push(...fx.records.splice(0));
      const before = now();
      const again = start(runs, 'H-08', inputs);
      const end = await endOf(again);
      assert.deepEqual([end.status, end.code], ['failed', 'cert.earlier_unconfirmed']);
      noApply(again, before);
      assert.equal(row(runId)!.state, 'committed');
    } catch (e) {
      await diag(runs, runId);
      throw e;
    } finally {
      fx.records.unshift(...kept);
    }
  });
});
