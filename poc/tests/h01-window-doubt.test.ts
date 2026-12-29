import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Scenario } from './h01-real-dryrun.ts';
import { issueByHand, loginTurn, openIssueScreen, show, tomorrow, turn } from './h01-window-handed.ts';

describe('승인 전에 홈택스 창을 맡긴 사이 사장님이 직접 발급했을 수 있다: 확인할 수 없으면 결과 모름(ADR-042 결정 8)', { concurrency: 2 }, () => {
  for (const [what, act, more, baseline] of [
    ['거래처 번호가 틀린 채로 직접 발급하면', ({ fx, runs }) => (void issueByHand(fx, { dmnrTxprDscmNo: '214-86-51234' }), runs.stop('r1')), {}, '[]'],
    ['금액과 작성일자를 둘 다 고쳐 직접 발급하면', ({ fx, runs }) => (void issueByHand(fx, { sumSplCftStr: '2,000', sumTxamtStr: '200', totaAmtStr: '2,200', wrtDt: '2026-12-01' }), runs.stop('r1')), {}, '[]'],
    ['자정 전에 직접 발급하고 자정 뒤 [중지]하면', ({ fx, runs }) => (void issueByHand(fx), (fx.knobs.today = tomorrow()), runs.stop('r1')), {}, '[]'],
    ['자정 전에 직접 발급하고 자정 뒤 [이어서]를 누르면', ({ fx, runs }) => (void issueByHand(fx), (fx.knobs.today = tomorrow()), (fx.knobs.tamperPreview = false), runs.resume('r1')), {}, '[]'],
    ['로그인할 때 직접 발급하고 [중지]하면', async (t) => (await openIssueScreen(t), issueByHand(t.fx), t.runs.stop('r1')), loginTurn, null],
    ['자정 전 로그인할 때 직접 발급하고 자정 뒤 [이어서]를 누르면', async (t) => (await openIssueScreen(t), issueByHand(t.fx), (t.fx.knobs.today = tomorrow()), t.runs.resume('r1')), { ...loginTurn, knobs: {} }, null],
    ['로그인할 때 직접 발급하고 [이어서], 폼에서 다시 맡긴 뒤 [중지]하면', async (t) => (t.n === 1 && (await openIssueScreen(t), issueByHand(t.fx)), t.runs[t.n === 1 ? 'resume' : 'stop']('r1')), loginTurn, null],
    ['발급목록을 읽지 못하면', ({ fx, runs }) => (void ((fx.knobs.listDown = true), issueByHand(fx)), runs.stop('r1')), {}, '[]'],
    ['맡기기 전부터 발급목록을 읽지 못했으면', ({ fx, runs, n }) => (void (n === 1 && issueByHand(fx)), (fx.knobs.listDown = false), runs.resume('r1')), { knobs: { tamperPreview: true, listDown: true } }, null],
  ] as Array<[string, NonNullable<Scenario['onTurn']>, Partial<Scenario>, string | null]>) {
    it(`${what} 발급되지 않았다고 하지 않고 결과 모름으로 끝낸다`, async () => {
      const { o, rows } = await turn(act, more);
      assert.deepEqual([o.end?.status, o.gate, rows], ['in_doubt', false, [{ state: 'in_doubt', reason: 'window', ref: null, baseline }]], show(o));
    });
  }
});
