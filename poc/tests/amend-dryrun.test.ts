import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AmendRepo } from '@sax/db';
import { amends, commits, show } from './amend-outcome.ts';
import { realDryRun, AMEND_ORIGINAL } from './h01-real-dryrun.ts';
import { kstToday } from './hometax-fake.ts';

describe('수정세금계산서 패키지: 가짜 홈택스 건조 실행(ADR-058 결정 6, 9)', { concurrency: 2 }, () => {
  it('금액 바뀜(330만 → 300만): 메뉴 → 승인번호 → 사유 → [감소] → 작성 → 미리보기 대조 → 게이트 → 서명 → 목록에서 음(-) 1장 확정', async () => {
    let rows: unknown[] = [];
    const o = await realDryRun({ loggedIn: true, knobs: { renderDelayMs: 600 }, amend: { what: 'amount_changed', values: { supply: 3_000_000, tax: 300_000 } }, afterRun: (db) => (rows = new AmendRepo(db).all()) });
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

  it('홈택스의 10% 셈과 1원 다른 세액도 카드 값대로 발급한다(잘못 적음은 부가세 포함 100,000원, 금액 바뀜은 차액 -299,995원과 -30,000원)', async () => {
    const issued = async (what: string, supply: number, tax: number) => {
      const o = await realDryRun({ loggedIn: true, amend: { what, values: { supply, tax } } });
      assert.equal(o.end?.status, 'success', show(o));
      return amends(o).map((i) => [i.sumSplCftStr, i.sumTxamtStr]);
    };
    assert.deepEqual(await issued('wrong_entry', 90_909, 9_091), [['-3,300,000', '-330,000'], ['90,909', '9,091']]);
    assert.deepEqual(await issued('amount_changed', 3_000_005, 300_000), [['-299,995', '-30,000']]);
  });

  it('홈택스가 세액과 합계를 늦게 세도 1원 다른 세액이 다시 10%로 덮이지 않는다', async () => {
    for (const what of ['wrong_entry', 'amount_changed']) {
      const o = await realDryRun({ loggedIn: true, knobs: { sumDelayMs: 1500 }, amend: { what, values: what === 'wrong_entry' ? { supply: 90_909, tax: 9_091 } : { supply: 3_000_005, tax: 300_000 } } });
      assert.equal(o.end?.status, 'success', show(o));
      assert.deepEqual([amends(o).at(-1)?.sumSplCftStr, amends(o).at(-1)?.sumTxamtStr], what === 'wrong_entry' ? ['90,909', '9,091'] : ['-299,995', '-30,000']);
    }
  });

  it('잘못 적은 세액(공급가액 1,000,000원에 10,000원)은 홈택스에 넣지 않고 전처럼 승인 전에 멈춘다', async () => {
    const o = await realDryRun({ loggedIn: true, amend: { what: 'wrong_entry', values: { supply: 1_000_000, tax: 10_000 } } });
    assert.equal(o.end?.code, 'assert.input_mismatch', show(o));
    assert.equal(amends(o).length, 0);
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

  it('금액을 이미 줄인 계산서는 그 전에 띄운 카드의 "두 번 발급했어요"를 시작에서 막는다', async () => {
    const o = realDryRun({ loggedIn: true, amend: { what: 'duplicate', prior: (db) => {
      const repo = new AmendRepo(db);
      repo.open({ runId: 'r0', intentId: 'i0', originalApprovalNo: AMEND_ORIGINAL.etan, what: 'amount_changed', blockKey: null, issueDate: kstToday(), supply: -300_000, tax: -30_000, item: '유지보수', cpBizNo: '2148651233' });
      repo.finish('r0', 'committed', null);
    } } });
    await assert.rejects(o, /amend\.already_replaced/);
  });

  it('늘려 고친 계산서를 남김없이 줄이면 홈택스가 "감소금액이 당초분의 공급가액을 초과합니다"라고 묻는다. 그 물음에는 확인으로 답하고 한 장을 발급한다', async () => {
    const more = { ...AMEND_ORIGINAL, etan: '20261201-10000077-00000071', wrtDt: kstToday(), isnDt: kstToday(), totaAmtStr: '550,000', sumSplCftStr: '500,000', sumTxamtStr: '50,000', amendOf: AMEND_ORIGINAL.etan };
    const o = await realDryRun({ loggedIn: true, listed: [more], amend: { what: 'amount_changed', values: { supply: 0, tax: 0 }, prior: (db) => {
      const repo = new AmendRepo(db);
      repo.open({ runId: 'r0', intentId: 'i0', originalApprovalNo: AMEND_ORIGINAL.etan, what: 'amount_changed', blockKey: null, issueDate: kstToday(), supply: 500_000, tax: 50_000, item: '유지보수', cpBizNo: '2148651233' });
      repo.finish('r0', 'committed', more.etan);
    } } });
    assert.equal(o.end?.status, 'success', show(o));
    assert.deepEqual(amends(o).filter((i) => i.etan !== more.etan).map((i) => [i.sumSplCftStr, i.sumTxamtStr]), [['-3,800,000', '-380,000']]);
    assert.deepEqual(commits(o), ['ATEETBAA002C04', 'ATEETBAA002C05', 'ATEETBAA002C08']);
    assert.ok(o.journal.includes('commit.confirm_accepted') && !o.journal.includes('dialog.dismissed'), show(o));
  });

  it('수정 발급에서 앱이 모르는 물음이 뜨면 닫고, 서명 창을 기다리지 않고 발급목록을 본 뒤 발급 안 됨으로 끝낸다. 확인 못 함으로 남지 않는다', async () => {
    let ledger: Array<{ state: string; reason: string | null }> = [];
    const o = await realDryRun({
      loggedIn: true, knobs: { amendAsk: '입력한 내용으로 발급하시겠습니까?' }, amend: { what: 'amount_changed', values: { supply: 3_000_000, tax: 300_000 } },
      afterRun: (db) => (ledger = db.prepare('SELECT state, reason FROM irreversible_log ORDER BY rowid').all() as typeof ledger),
    });
    assert.deepEqual(commits(o), [], show(o));
    assert.deepEqual(amends(o), []);
    assert.ok(o.journal.includes('dialog.dismissed') && o.journal.includes('submit.confirm_declined') && !o.journal.includes('signflow.open_missing') && !o.journal.includes('commit.confirm_accepted'), show(o));
    assert.deepEqual([ledger[0], ledger.every((r) => r.state === 'not_committed')], [{ state: 'not_committed', reason: 'verify' }, true], JSON.stringify(ledger));
  });

  it('작성일자를 되읽지 못해 멈추면 로그인이 아니라 내용 넣기 차례를 사장님께 넘긴다', async () => {
    const o = await realDryRun({ loggedIn: true, handoffCapMs: 500, amend: { what: 'deal_cancelled' }, patchIssue: (f) => void (f.selectors.entries['hometax.amend.form.writeDate']!.inputType = 'text') });
    assert.deepEqual([o.end?.code, o.handoffs, o.gate], ['run.handoff_timeout', ['input:step.readback_mismatch'], false], show(o));
    assert.deepEqual(commits(o), []);
  });
});
