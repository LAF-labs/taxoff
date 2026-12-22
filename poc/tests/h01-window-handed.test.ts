import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Db } from '@sax/db';
import { dropButton, realDryRun, type Outcome, type Scenario } from './h01-real-dryrun.ts';
import { kstToday, type FakeInvoice, type HometaxFake } from './hometax-fake.ts';

const show = (o: Outcome) => `end=${JSON.stringify(o.end)} steps=${o.steps.join(' ')} journal=${o.journal.join(',')}`;
const commits = (o: Outcome) => o.actions.filter((a) => /^ATEETBAA002C0[458]$/.test(a));

type Turn = Parameters<NonNullable<Scenario['onTurn']>>[0];
const tomorrow = () => new Date(Date.parse(kstToday()) + 86_400_000).toISOString().slice(0, 10);
/** 사장님이 맡은 창에서 로그인하고 발급 화면을 연다. */
const openIssueScreen = async ({ fx, page }: Turn) => {
  fx.login();
  const used = page.waitForRequest((r) => r.method() === 'POST' && r.url().startsWith(`${fx.teetOrigin}/wqAction.do`));
  await page.goto(`${fx.origin}/websquare/websquare.html?w2xPath=/ui/pp/index_pp.xml&tmIdx=46&tm2lIdx=4601000000&tm3lIdx=4601010100`);
  await used;
};
const loginTurn: Partial<Scenario> = { loggedIn: false, allTurns: true, human: () => {}, patchIssue: (f) => dropButton(f, 'hometax.login.certOpen') };

/** 사장님이 홈택스 창에서 직접 발급한 한 장 */
const issueByHand = (fx: HometaxFake, over: Partial<FakeInvoice> = {}): string => {
  const etan = `${kstToday().replaceAll('-', '')}-10000077-00000077`;
  fx.state.invoices.push({ etan, wrtDt: kstToday(), dmnrTxprDscmNo: '214-86-51233', tnmNm: '에이상사', rprsFnm: '이대표', lsatNm: '테스트', totaAmtStr: '1,100', sumSplCftStr: '1,000', sumTxamtStr: '100', dmnrEmail: '', visibleAt: 0, isnDt: kstToday(), ...over });
  return etan;
};

describe('승인 전에 홈택스 창을 맡긴 사이 사장님이 직접 발급했을 수 있다(ADR-042 결정 8)', () => {
  type Row = { state: string; reason: string | null; ref: string | null; baseline: string | null };
  const read = (db: Db) => db.prepare('SELECT state, reason, verify_ref AS ref, baseline_refs AS baseline FROM irreversible_log').all() as Row[];
  const turn = async (onTurn: Scenario['onTurn'], more: Partial<Scenario> = {}) => {
    let rows: Row[] = [];
    const o = await realDryRun({ loggedIn: true, knobs: { tamperPreview: true }, verifyMaxMs: 15_000, ...more, onTurn, afterRun: (db) => void (rows = read(db)) });
    assert.deepEqual(commits(o), [], show(o));
    return { o, rows };
  };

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
