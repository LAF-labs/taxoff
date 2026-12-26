import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import type { H01Fixture } from '../apps/desktop/src/h01-fixture.ts';
import { goldenRuns, SUPPLIER } from './h01-golden-setup.ts';

describe('골든 대조: H01Runner와 IR 조율기(가짜 H-01 페이지, PR-C)', () => {
  const t = goldenRuns();
  const { next, gateFor, both, approve, same } = t;
  let fx: H01Fixture;
  before(() => {
    ({ fx } = t.live());
  });

  it('초안 → 게이트 → 승인 → 발급 → verify → 메일 확인 → 원장 committed', async () => {
    const o = await both('A', 3_300_000, approve);
    same(o);
    assert.deepEqual([o.ir.status, o.ir.ledger, o.ir.posts], ['success', 'committed', 1]);
  });

  it('같은 건 두 번째: 중복 경고($dup.businessKey) 카드 → [중지]하면 발급하지 않는다', async () => {
    const o = await both('A', 3_300_000, async ({ runId, runs }) => assert.deepEqual(runs.stop(runId), { stopped: true }));
    same(o);
    assert.deepEqual([o.ir.status, o.ir.posts, o.ir.ledger], ['stopped', 0, null]);
    assert.ok(o.ir.gate!.includes('$dup.businessKey=committed'));
  });

  it('공급자 사업자번호가 프로필과 다르면 게이트를 열지 않는다(assert.supplier_mismatch)', async () => {
    const o = await both('C', 500_000, async () => {}, { noGate: true, knob: { set: () => (fx.knobs.supplier = { bizNo: '3051288767', name: 'B상사' }), reset: () => (fx.knobs.supplier = SUPPLIER) } });
    same(o);
    assert.deepEqual([o.ir.status, o.ir.code, o.ir.gate], ['failed', 'assert.supplier_mismatch', null]);
  });

  it('작성일자가 의도와 다르면 게이트를 열지 않는다(assert.issue_date_mismatch)', async () => {
    const clock = { wall: () => Date.now() + 86_400_000, mono: () => performance.now() };
    const o = await both('C', 180_000, async () => {}, { noGate: true, deps: { clock } });
    same(o);
    assert.deepEqual([o.ir.status, o.ir.code], ['failed', 'assert.issue_date_mismatch']);
  });

  it('[제품 동작 변화 ②] 승인 뒤 화면 값이 바뀌면 클릭하지 않는다: 둘 다 원장 not_committed(pre_dispatch_mismatch)·제출 0. H01은 끝내고, IR은 D03대로 게이트 앞 checkpoint(s11)로 돌아간다', async () => {
    const o = await both('C', 700_000, async (x) => {
      await approve(x);
      fx.knobs.mutate = { field: 'splAmt', value: '7000001' };
    }, { knob: { set: () => {}, reset: () => (fx.knobs.mutate = null) } });
    assert.deepEqual([o.h01.status, o.h01.code, o.h01.posts, o.h01.ledger], ['failed', 'pre_dispatch_mismatch', 0, 'not_committed']);
    assert.deepEqual([o.ir.status, o.ir.code, o.ir.posts, o.ir.ledger], ['failed', 'assert.input_mismatch', 0, 'not_committed']);
    assert.ok(o.ir.journal.includes('checkpoint.reentry'));
    assert.deepEqual(o.ir.gate, o.h01.gate);
    assert.deepEqual(o.ir.steps.slice(0, o.h01.steps.length), o.h01.steps);
    assert.deepEqual(o.ir.closed, o.h01.closed);
  });

  it('발급 요청을 보냈는데 목록에 안 보이면 in_doubt(verify.unknown)', async () => {
    const o = await both('C', 800_000, approve, { verifyMaxMs: 3_000, knob: { set: () => (fx.knobs.dropIssue = true), reset: () => (fx.knobs.dropIssue = false) } });
    same(o);
    assert.deepEqual([o.ir.status, o.ir.code, o.ir.ledger, o.ir.posts], ['in_doubt', 'verify.unknown', 'in_doubt', 1]);
  });

  it('기준선 조회 중 [중지]: H01은 게이트를 열지 않고, IR은 카드를 먼저 띄웠다가 닫는다. 어느 쪽도 발급 요청·원장 행이 없다', async () => {
    const o = await both('C', 110_000, async ({ s, runId, runs }) => {
      await next(() => (s.traces.get(runId)?.includes('s20') ? true : undefined));
      assert.deepEqual(runs.stop(runId), { stopped: true });
    }, { noGate: true, knob: { set: () => (fx.knobs.lookupDelayMs = 1500), reset: () => (fx.knobs.lookupDelayMs = 0) } });
    assert.deepEqual([o.h01.status, o.h01.gate, o.h01.posts, o.h01.ledger], ['stopped', null, 0, null]);
    assert.deepEqual([o.ir.status, o.ir.code, o.ir.posts, o.ir.ledger], ['stopped', 'gate.stopped', 0, null]);
  });

  it('IR: 승인이 기준선 조회보다 먼저 와도 조회가 끝난 뒤에 발급한다(승인 카드는 조회를 기다리지 않고 뜬다)', async () => {
    const o = await both('C', 115_000, approve, { knob: { set: () => (fx.knobs.lookupDelayMs = 1500), reset: () => (fx.knobs.lookupDelayMs = 0) } });
    same(o);
    assert.deepEqual([o.ir.status, o.ir.ledger, o.ir.posts], ['success', 'committed', 1]);
  });

  it('승인 직후(거부 우선 창) [중지]가 이긴다: 제출 없음, 원장 행 없음', async () => {
    const o = await both('C', 120_000, async (x) => {
      await approve(x);
      assert.deepEqual(x.runs.stop(x.runId), { stopped: true });
    });
    same(o);
    assert.deepEqual([o.ir.status, o.ir.code, o.ir.posts, o.ir.ledger], ['stopped', 'gate.stopped', 0, null]);
  });

  it('승인 대기가 waitMs를 넘으면 만료(발급 없음)', async () => {
    const o = await both('C', 140_000, async () => {}, { deps: { gateWaitMs: 400 } });
    same(o);
    assert.deepEqual([o.ir.status, o.ir.code, o.ir.posts], ['expired', 'gate.expired', 0]);
  });

  it('게이트 전 금고 누출 의심: vault.leak_suspected로 끝나고 열린 게이트를 닫는다', async () => {
    const o = await both('C', 160_000, async ({ runs }) => runs.leakSuspected());
    same(o);
    assert.deepEqual([o.ir.status, o.ir.code, o.ir.posts, o.ir.ledger], ['failed', 'vault.leak_suspected', 0, null]);
  });

  it('늦은 반영(최소 경과 뒤)은 committed', async () => {
    const o = await both('C', 150_000, approve, {
      knob: { set: () => (fx.knobs.reflectDelayMs = 1_500), reset: () => (fx.knobs.reflectDelayMs = 0) },
    });
    same(o);
    assert.deepEqual([o.ir.status, o.ir.ledger], ['success', 'committed']);
  });

  it('[제품 동작 변화 ①] 명시적 실패 신호 + 부재 증거: 둘 다 원장 not_committed. H01은 실행을 끝내고(s36), IR은 D02 §8대로 s11로 돌아가 다시 게이트를 연다', async () => {
    const o = await both('C', 900_000, async (x) => {
      await approve(x);
      if (x.s.engine === 'ir') {
        const again = await gateFor(x.s, x.runId, 1);
        assert.ok(again.fields.some((f) => f.fieldKey === '$dup.priorNotCommitted' && f.value === 'true'));
        fx.knobs.failIssue = false;
        assert.deepEqual(x.runs.stop(x.runId), { stopped: true });
      }
    }, { knob: { set: () => (fx.knobs.failIssue = true), reset: () => (fx.knobs.failIssue = false) } });
    assert.deepEqual([o.h01.status, o.h01.code, o.h01.ledger, o.h01.posts], ['failed', 'verify.not_committed', 'not_committed', 1]);
    assert.deepEqual([o.ir.status, o.ir.ledger, o.ir.posts], ['stopped', 'not_committed', 1]);
    assert.deepEqual(o.ir.gate, o.h01.gate);
    assert.deepEqual(o.ir.steps.slice(0, o.h01.steps.length), o.h01.steps);
  });
});
