import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AmendRepo, type Db } from '@sax/db';
import { realDryRun, AMEND_ORIGINAL, dropButton, type Outcome, type Scenario } from './h01-real-dryrun.ts';
import { kstToday, type FakeInvoice } from './hometax-fake.ts';

const show = (o: Outcome) => `end=${JSON.stringify(o.end)} steps=${o.steps.join(' ')} journal=${o.journal.join(',')}`;
const commits = (o: Outcome) => o.actions.filter((a) => /^ATEETBAA002C0[458]$/.test(a));
const amends = (o: Outcome) => o.fx.state.invoices.filter((i) => i.amendOf === AMEND_ORIGINAL.etan);

describe('수정세금계산서 패키지: 가짜 홈택스 건조 실행(ADR-058 결정 6, 9)', () => {
  it('금액 바뀜(330만 → 300만): 메뉴 → 승인번호 → 사유 → [감소] → 작성 → 미리보기 대조 → 게이트 → 서명 → 목록에서 음(-) 1장 확정', async () => {
    let rows: unknown[] = [];
    const o = await realDryRun({ loggedIn: true, amend: { what: 'amount_changed', values: { supply: 3_000_000, tax: 300_000 } }, afterRun: (db) => (rows = new AmendRepo(db).all()) });
    assert.equal(o.end?.status, 'success', show(o));
    assert.deepEqual(commits(o), ['ATEETBAA002C04', 'ATEETBAA002C05', 'ATEETBAA002C08']);
    const m = amends(o);
    assert.deepEqual(m.map((i) => [i.sumSplCftStr, i.sumTxamtStr, i.wrtDt]), [['-300,000', '-30,000', o.today]]);
    assert.equal(o.end?.approvalNo, m[0]!.etan);
    assert.ok(o.steps.includes('s50e') && !o.steps.includes('s50c'), '감소를 누른다');
    assert.deepEqual((rows as Array<{ state: string; supply: number }>).map((r) => [r.state, r.supply]), [['committed', -300_000]]);
  });

  it('잘못 적음(공급가액 330만 → 300만): 당초분 취소 1장(홈택스 자동) + 새 계산서 1장, 취소분 합계도 대조한다', async () => {
    const o = await realDryRun({ loggedIn: true, amend: { what: 'wrong_entry', values: { supply: 3_000_000, tax: 300_000 }, original: { lsatQty: '3', lsatUtprc: '1,100,000' } } });
    assert.equal(o.end?.status, 'success', show(o));
    assert.deepEqual(amends(o).map((i) => i.totaAmtStr), ['-3,630,000', '3,300,000']);
    assert.deepEqual([amends(o)[1]!.lsatQty, amends(o)[1]!.lsatUtprc], ['', ''], '옛 수량과 단가를 남기지 않는다');
    assert.ok(o.steps.includes('s72d'), '취소분 합계 대조');
  });

  describe('발급 직전에 홈택스 목록을 다시 읽는다. 홈택스에서 직접 고치거나 취소한 계산서를 또 고치지 않는다', () => {
    const byHand = (total: number, n = 1): FakeInvoice => {
      const supply = Math.round(total / 1.1);
      const won = (x: number) => x.toLocaleString('en-US');
      return { ...AMEND_ORIGINAL, etan: `20261201-10000077-0000007${n}`, wrtDt: kstToday(), isnDt: kstToday(), totaAmtStr: won(total), sumSplCftStr: won(supply), sumTxamtStr: won(total - supply), amendOf: AMEND_ORIGINAL.etan };
    };
    const blocked = (o: Outcome, code: string) => {
      assert.deepEqual([o.end?.code, commits(o)], [code, []], show(o));
      assert.ok(!o.fx.state.invoices.some((i) => i.amendOf && !i.etan.startsWith('20261201-')), '새로 낸 것이 없다');
    };

    for (const [name, listed, code] of [
      ['이미 취소했으면', [byHand(-3_630_000)], 'amend.already_cancelled'],
      ['이미 고쳐 새로 발급했으면', [byHand(-3_630_000), byHand(1_100_000, 2)], 'amend.already_replaced'],
      ['앱이 모르는 금액 바뀜이 있으면', [byHand(-330_000)], 'assert.original_mismatch'],
    ] as const) {
      it(`${name} 발급하지 않는다`, async () => blocked(await realDryRun({ loggedIn: true, listed: [...listed], amend: { what: 'deal_cancelled' } }), code));
    }

    it('승인 카드를 띄워 둔 사이 홈택스에서 취소했으면 승인해도 발급하지 않는다', async () => {
      const o = await realDryRun({ loggedIn: true, amend: { what: 'deal_cancelled' }, onGate: (fx) => void fx.state.invoices.push(byHand(-3_630_000)) });
      blocked(o, 'amend.already_cancelled');
    });

    it('그 목록에 당초 승인번호가 없으면 알 수 없는 것이라 발급하지 않는다', async () => {
      blocked(await realDryRun({ loggedIn: true, handoffCapMs: 500, knobs: { noAmendLink: true }, amend: { what: 'deal_cancelled' } }), 'run.handoff_timeout');
    });
  });

  it('두 번 발급: 값 입력 없이 당초 작성일자로 전액 음수 1장', async () => {
    const o = await realDryRun({ loggedIn: true, amend: { what: 'duplicate' } });
    assert.equal(o.end?.status, 'success', show(o));
    assert.deepEqual(amends(o).map((i) => [i.totaAmtStr, i.wrtDt]), [['-3,630,000', AMEND_ORIGINAL.wrtDt]]);
  });

  it('거래 취소: 확인 창 → 해제일 → 전액 음수. 같은 원본을 또 취소하려 하면 시작에서 막는다', async () => {
    const o = await realDryRun({ loggedIn: true, amend: { what: 'deal_cancelled' } });
    assert.equal(o.end?.status, 'success', show(o));
    assert.deepEqual(amends(o).map((i) => [i.totaAmtStr, i.wrtDt]), [['-3,630,000', o.today]]);
    const again = (state: 'committed' | 'in_doubt') => realDryRun({ loggedIn: true, amend: { what: 'duplicate', prior: (db) => {
      const repo = new AmendRepo(db);
      repo.open({ runId: 'r0', intentId: 'i0', originalApprovalNo: AMEND_ORIGINAL.etan, what: 'deal_cancelled', blockKey: 'full_cancel', issueDate: kstToday(), supply: -3_300_000, tax: -330_000, item: '유지보수', cpBizNo: '2148651233' });
      repo.finish('r0', state, null);
    } } });
    await assert.rejects(again('committed'), /amend\.already_cancelled/);
    await assert.rejects(again('in_doubt'), /amend\.unconfirmed/);
  });

  it('작성일자를 되읽지 못해 멈추면 로그인이 아니라 내용 넣기 차례를 사장님께 넘긴다', async () => {
    const o = await realDryRun({ loggedIn: true, handoffCapMs: 500, amend: { what: 'deal_cancelled' }, patchIssue: (f) => void (f.selectors.entries['hometax.amend.form.writeDate']!.inputType = 'text') });
    assert.deepEqual([o.end?.code, o.handoffs, o.gate], ['run.handoff_timeout', ['input:step.readback_mismatch'], false], show(o));
    assert.deepEqual(commits(o), []);
  });

  it('반품(50만): 남는 금액으로 음수 1장', async () => {
    const o = await realDryRun({ loggedIn: true, amend: { what: 'returned', values: { supply: 2_800_000, tax: 280_000 } } });
    assert.equal(o.end?.status, 'success', show(o));
    assert.deepEqual(amends(o).map((i) => i.totaAmtStr), ['-550,000']);
  });

  it('당초 작성일이 오래돼도(두 번 발급은 당초 작성일로 쓴다) 목록을 발급일자로 찾아 확정한다', async () => {
    let rows: Array<{ state: string }> = [];
    const o = await realDryRun({ loggedIn: true, amend: { what: 'duplicate', original: { wrtDt: '2026-10-02' } }, afterRun: (db) => (rows = new AmendRepo(db).all() as never) });
    assert.equal(o.end?.status, 'success', show(o));
    assert.deepEqual(amends(o).map((i) => [i.totaAmtStr, i.wrtDt]), [['-3,630,000', '2026-10-02']]);
    assert.deepEqual(rows.map((r) => r.state), ['committed']);
  });

  it('거래처 이메일이 당초 계산서와 다르거나 없으면 앱에 저장된 이메일로 발급한다', async () => {
    for (const email of ['new@asangsa.example', null]) {
      const o = await realDryRun({ loggedIn: true, email, amend: { what: 'deal_cancelled' } });
      assert.equal(o.end?.status, 'success', show(o));
      assert.deepEqual(amends(o).map((i) => i.dmnrEmail), [email ?? '']);
      const two = await realDryRun({ loggedIn: true, email, amend: { what: 'wrong_entry', values: { supply: 3_000_000, tax: 300_000 } } });
      assert.equal(two.end?.status, 'success', show(two));
      assert.deepEqual(amends(two).map((i) => i.dmnrEmail), [email ?? '', email ?? ''], '취소 장과 새 장을 같은 이메일로 보낸다');
    }
  });

  it('잘못 적음에서 새 장의 이메일이 미리보기에 다르게 나오면 멈추고 게이트, 커밋 요청이 없다', async () => {
    const o = await realDryRun({ loggedIn: true, email: 'new@asangsa.example', amend: { what: 'wrong_entry', values: { supply: 3_000_000, tax: 300_000 } }, patchIssue: (f) => void (f.playbook.steps = f.playbook.steps.filter((s) => s.id !== 's70d')) });
    assert.deepEqual([o.end?.code, o.gate, commits(o)], ['assert.input_mismatch', false, []], show(o));
  });

  it('홈택스 작성 화면의 당초 공급받는자 번호가 장부와 다르면 멈추고 게이트, 커밋 요청이 없다', async () => {
    const o = await realDryRun({ loggedIn: true, amend: { what: 'returned', values: { supply: 2_800_000, tax: 280_000 }, original: { dmnrTxprDscmNo: '214-86-51234' } } });
    assert.deepEqual([o.end?.status, o.end?.code, o.gate], ['failed', 'assert.original_mismatch', false], show(o));
    assert.deepEqual(commits(o), []);
  });

  describe('승인 전에 홈택스 창을 맡긴 사이 사장님이 직접 취소했을 수 있다(ADR-042 결정 8)', () => {
    const noPreview: Scenario['patchIssue'] = (files) => dropButton(files, 'hometax.invoice.form.previewButton');
    const read = (db: Db) => ({
      ledger: db.prepare('SELECT state, reason, verify_ref AS ref FROM irreversible_log').all(),
      amend: db.prepare('SELECT state, approval_no AS ref FROM invoice_amends').all(),
    });
    const turn = async (press: 'stop' | 'resume', byHand: boolean, more: Partial<Scenario> = {}) => {
      let etan = '';
      let last: ReturnType<typeof read> | null = null;
      const o = await realDryRun({
        loggedIn: true, patchIssue: noPreview, maxMs: 90_000, verifyMaxMs: 15_000, amend: { what: 'deal_cancelled' }, ...more,
        onTurn: ({ fx, runs, n }) => {
          if (byHand && n === 1) {
            etan = `${kstToday().replaceAll('-', '')}-10000077-00000077`;
            fx.state.invoices.push({ ...AMEND_ORIGINAL, etan, wrtDt: kstToday(), totaAmtStr: '-3,630,000', sumSplCftStr: '-3,300,000', sumTxamtStr: '-330,000', isnDt: kstToday(), amendOf: AMEND_ORIGINAL.etan });
          }
          runs[press]('r1');
        },
        afterRun: (db) => void (last = read(db)),
      });
      assert.deepEqual([commits(o), o.gate], [[], false], show(o));
      return { o, etan, last: last as ReturnType<typeof read> | null };
    };

    for (const press of ['stop', 'resume'] as const) {
      it(`직접 취소하고 [${press}]: 발급목록에서 그 건을 찾아 취소한 것으로 끝낸다`, async () => {
        const { o, etan, last } = await turn(press, true);
        assert.deepEqual([o.end?.status, o.end?.approvalNo], ['completed_with_issues', etan], show(o));
        assert.deepEqual(last, { ledger: [{ state: 'committed', reason: press === 'stop' ? 'reverify' : null, ref: etan }], amend: [{ state: 'committed', ref: etan }] });
      });
    }

    it('아무것도 하지 않고 [중지]: 발급목록에 새 건이 없는 것을 보고 멈춘다. 다시 취소할 수 있다', async () => {
      const { o, last } = await turn('stop', false, { verifyMaxMs: 90_000 });
      assert.deepEqual([o.end?.status, last], ['stopped', { ledger: [{ state: 'not_committed', reason: 'window', ref: null }], amend: [{ state: 'failed', ref: null }] }], show(o));
    });

    it('맡긴 동안 앱이 꺼지면 다시 켰을 때 결과 모름이고, 같은 날 목록에 없으면 발급 안 됨으로 정리해 다시 취소할 수 있다', async () => {
      const seen: unknown[] = [];
      let done = false;
      await realDryRun({
        loggedIn: true, patchIssue: noPreview, amend: { what: 'deal_cancelled' }, maxMs: 90_000, verifyMaxMs: 5_000,
        onTurn: ({ fx, runs, db, restart }) => {
          if (done) return;
          done = true;
          fx.knobs.listDown = true;
          restart();
          seen.push(read(db));
          runs.stop('r1');
        },
        later: async ({ fx, db, restart }) => {
          fx.knobs.listDown = false;
          db.prepare(`UPDATE runs SET finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', finished_at, '-61 seconds')`).run();
          db.prepare(`UPDATE irreversible_log SET armed_at = strftime('%Y-%m-%dT%H:%M:%fZ', armed_at, '-61 seconds')`).run();
          await restart().reverify(true);
          seen.push(read(db));
        },
      });
      assert.deepEqual(seen, [
        { ledger: [{ state: 'in_doubt', reason: 'window', ref: null }], amend: [{ state: 'in_doubt', ref: null }] },
        { ledger: [{ state: 'not_committed', reason: 'window', ref: null }], amend: [{ state: 'failed', ref: null }] },
      ]);
    });
  });
});
