import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dropButton } from './h01-real-dryrun.ts';
import { issueByHand, loginTurn, read, type Row, show, tomorrow, turn } from './h01-window-handed.ts';

describe('승인 전에 홈택스 창을 맡긴 사이 사장님이 직접 발급했을 수 있다(ADR-042 결정 8)', { concurrency: 2 }, () => {
  for (const [how, press] of [['[중지]', 'stop'], ['[이어서]', 'resume'], ['[직접 발급함]', 'manualDone']] as const) {
    it(`직접 발급하고 ${how}: 발급목록에서 그 건을 찾아 그 승인번호로 끝낸다. 승인 카드는 뜨지 않는다`, async () => {
      let etan = '';
      const { o, rows } = await turn(({ fx, runs, n }) => {
        if (n === 1) etan = issueByHand(fx);
        runs[press]('r1');
      });
      assert.deepEqual([o.end?.status, o.end?.approvalNo, o.gate], ['completed_with_issues', etan, false], show(o));
      assert.deepEqual(rows, [{ state: 'committed', reason: press === 'stop' ? 'reverify' : null, ref: etan, baseline: '[]' }]);
    });
  }

  it('발급하지 않았으면 [이어서]는 같은 단계를 다시 하고, [중지]는 발급목록에 새 건이 없는 것을 보고 멈춘다. 맡기기 전부터 있던 같은 계산서는 직접 발급한 것으로 치지 않는다', async () => {
    let seeded = '';
    const during: Row[][] = [];
    const { o, rows } = await turn(({ runs, n, db }) => {
      during.push(read(db));
      runs[n === 1 ? 'resume' : 'stop']('r1');
    }, {
      human: (fx) => void (seeded ||= issueByHand(fx)), verifyMaxMs: 90_000, maxMs: 180_000,
    });
    const row = { reason: 'window', ref: null, baseline: JSON.stringify([seeded]) };
    assert.deepEqual([o.end?.status, o.end?.code, rows], ['stopped', 'run.stopped', [{ state: 'not_committed', ...row }]], show(o));
    assert.deepEqual(during.slice(0, 2), [[{ state: 'in_doubt', ...row }], [{ state: 'in_doubt', ...row }]], '창을 맡긴 동안 앱이 꺼져도 원장에 모름으로 남아 있다');
    assert.ok(o.steps.filter((x) => x === 's19b!step.readback_mismatch').length > 1, show(o));
  });

  it('로그인할 때 발급 화면을 열지 않고 [중지]하면 목록을 볼 것 없이 멈춘다', async () => {
    const { o, rows } = await turn(({ fx, runs }) => (fx.login(), runs.stop('r1')), loginTurn);
    assert.deepEqual([o.end?.status, o.end?.code, rows, o.actions.filter((a) => a === 'ATEETBDA001R01')], ['stopped', 'run.stopped', [], []], show(o));
  });

  it('승인한 뒤 맡긴 창에서 자정 전에 직접 발급하고 자정 뒤 [중지]하면 결과 모름으로 끝낸다', async () => {
    const { o, rows } = await turn(({ fx, runs }) => (void issueByHand(fx), (fx.knobs.today = tomorrow()), runs.stop('r1')), { knobs: {}, allTurns: true, patchIssue: (f) => dropButton(f, 'hometax.invoice.preview.issueButton') });
    assert.deepEqual([o.end?.status, o.gate, rows.map((r) => r.state)], ['in_doubt', true, ['not_committed', 'in_doubt']], show(o));
  });

  it('모름으로 끝난 건을 같은 날 다시 읽을 때 다른 사업자로 로그인돼 있으면 정하지 않고, 이 사업자로 로그인돼 있으면 발급 안 됨으로 정한다', async () => {
    const seen: string[] = [];
    await turn(({ fx, runs }) => ((fx.knobs.listDown = true), runs.stop('r1')), {
      later: async ({ fx, db, restart }) => {
        fx.knobs.listDown = false;
        db.prepare(`UPDATE runs SET finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', finished_at, '-61 seconds')`).run();
        db.prepare(`UPDATE irreversible_log SET armed_at = strftime('%Y-%m-%dT%H:%M:%fZ', armed_at, '-61 seconds')`).run();
        const mine = fx.supplier.bizNo;
        for (const bizNo of ['2208139938', mine]) {
          fx.supplier.bizNo = bizNo;
          const r = await restart().reverify(true);
          assert.deepEqual([r.ok, r.checked], [true, 1], JSON.stringify(r));
          seen.push(read(db)[0]!.state);
        }
      },
    });
    assert.deepEqual(seen, ['in_doubt', 'not_committed']);
  });

  for (const [what, before, hand, state] of [
    ['아무것도 발급하지 않았으면 발급 안 됨으로', false, false, 'not_committed'],
    ['직접 발급했으면 그 승인번호로', false, true, 'committed'],
    ['맡기기 전에 목록을 못 읽었고 같은 계산서가 있으면 그대로 모름으로', true, true, 'in_doubt'],
  ] as Array<[string, boolean, boolean, string]>) {
    it(`[중지] 때 목록을 읽지 못해 모름으로 끝난 건은 같은 날 앱을 다시 켜고 목록을 읽어 정리한다. ${what} 둔다`, async () => {
      const seen: string[] = [];
      const { o, rows } = await turn(({ fx, runs }) => {
        fx.knobs.listDown = true;
        if (hand) issueByHand(fx);
        runs.stop('r1');
      }, {
        ...(before ? { knobs: { tamperPreview: true, listDown: true } } : {}),
        later: async ({ fx, db, restart }) => {
          fx.knobs.listDown = false;
          const runs = restart();
          const look = async () => {
            const r = await runs.reverify(true);
            assert.deepEqual([r.ok, r.checked], [true, 1], JSON.stringify(r));
            seen.push(read(db)[0]!.state);
          };
          if (!hand) await look();
          db.prepare(`UPDATE runs SET finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', finished_at, '-61 seconds')`).run();
          db.prepare(`UPDATE irreversible_log SET armed_at = strftime('%Y-%m-%dT%H:%M:%fZ', armed_at, '-61 seconds')`).run();
          await look();
        },
      });
      assert.equal(o.end?.status, 'in_doubt', show(o));
      assert.deepEqual(seen, [...(hand ? [] : ['in_doubt']), state], '창을 닫은 지 1분이 안 됐으면 아직 정하지 않는다');
      assert.equal(rows[0]!.ref !== null, state === 'committed');
    });
  }
});
