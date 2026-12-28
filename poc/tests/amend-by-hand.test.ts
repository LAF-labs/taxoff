import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AmendRepo, type Db } from '@sax/db';
import { businessKey } from '../packages/engine/src/h01/playbook.ts';
import { realDryRun, AMEND_ORIGINAL, defaultHuman, dropButton, type Outcome, type Scenario } from './h01-real-dryrun.ts';
import { kstToday, type FakeInvoice } from './hometax-fake.ts';

const show = (o: Outcome) => `end=${JSON.stringify(o.end)} steps=${o.steps.join(' ')} journal=${o.journal.join(',')}`;
const commits = (o: Outcome) => o.actions.filter((a) => /^ATEETBAA002C0[458]$/.test(a));

describe('수정세금계산서: 발급 직전에 홈택스 목록을 다시 읽는다. 홈택스에서 직접 고치거나 취소한 계산서를 또 고치지 않는다', { concurrency: 2 }, () => {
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

  for (const [down, end, sheets] of [[1, 'success', 1], [3, 'handoff', 0]] as const) {
    it(`이 목록이 ${down}번 실패하면 ${sheets ? '다시 읽어 한 번만 취소한다' : '발급하지 않고 사람 차례로 넘긴다'}`, async () => {
      let reads = 0;
      const o = await realDryRun({ loggedIn: true, amend: { what: 'deal_cancelled' }, handoffCapMs: 3000, knobs: { onList() { if (++reads === 1) this.listDown = down; } } });
      assert.deepEqual([o.end?.status, o.fx.state.invoices.filter((i) => i.amendOf).length], [end, sheets], show(o));
    });
  }

  it('앱이 아는 줄임 뒤에 홈택스에서 그 수정분을 한 번 더 줄였으면 0원까지 줄이지 않는다', async () => {
    const less = byHand(-330_000);
    const o = await realDryRun({
      loggedIn: true, listed: [less, { ...byHand(-110_000, 2), amendOf: less.etan }],
      amend: { what: 'amount_changed', values: { supply: 0, tax: 0 }, prior: (db) => {
        const repo = new AmendRepo(db);
        repo.open({ runId: 'r0', intentId: 'i0', originalApprovalNo: AMEND_ORIGINAL.etan, what: 'amount_changed', blockKey: null, issueDate: kstToday(), supply: -300_000, tax: -30_000, item: '유지보수', cpBizNo: '2148651233' });
        repo.finish('r0', 'committed', less.etan);
      } },
    });
    blocked(o, 'assert.original_mismatch');
  });

  it('금액을 줄인 계산서는 공급가액 변동으로 0원까지 줄인다', async () => {
    const less = byHand(-330_000);
    const o = await realDryRun({
      loggedIn: true, listed: [less],
      amend: { what: 'amount_changed', values: { supply: 0, tax: 0 }, prior: (db) => {
        const repo = new AmendRepo(db);
        repo.open({ runId: 'r0', intentId: 'i0', originalApprovalNo: AMEND_ORIGINAL.etan, what: 'amount_changed', blockKey: null, issueDate: kstToday(), supply: -300_000, tax: -30_000, item: '유지보수', cpBizNo: '2148651233' });
        repo.finish('r0', 'committed', less.etan);
      } },
    });
    assert.equal(o.end?.status, 'success', show(o));
    assert.deepEqual(o.fx.state.invoices.filter((i) => i.amendOf === AMEND_ORIGINAL.etan).map((i) => i.totaAmtStr), ['-330,000', '-3,300,000']);
  });

  it('같은 거래처에 같은 금액, 같은 날짜로 다른 계산서를 이미 취소했어도 이미 발급됐다고 하지 않는다. 앱에서 취소한 것도 홈택스에서 직접 취소한 것도 같다', async () => {
    const other = '20261117-10000001-00000002';
    const o = await realDryRun({
      loggedIn: true, listed: [{ ...byHand(-3_630_000), amendOf: other }, { ...byHand(-3_630_000, 2), amendOf: '20261117-10000001-00000003' }],
      amend: { what: 'deal_cancelled', prior: (db) => {
        const repo = new AmendRepo(db);
        repo.open({ runId: 'r0', intentId: 'i0', originalApprovalNo: other, what: 'deal_cancelled', blockKey: 'full_cancel', issueDate: kstToday(), supply: -3_300_000, tax: -330_000, item: '유지보수', cpBizNo: '2148651233' });
        repo.finish('r0', 'committed', byHand(-3_630_000).etan);
        const key = businessKey({ supplierBizNo: '1234567891', counterpartBizNo: '2148651233', supplyAmount: '-3300000', taxAmount: '-330000', issueDate: kstToday(), itemName: '유지보수' } as never);
        const row = { intentId: 'i0', stepId: 's21', runId: 'r0', businessKey: key, playbookId: 'hometax.invoice.amend', inputsHash: 'h', packageDigest: 'p', actionHash: 'a', deviceId: 'd', cpBizNoHmac: 'c', recipientEmailHmac: null, issueKey: null };
        db.prepare(`INSERT INTO irreversible_log (intent_id, step_id, attempt, run_id, business_key, playbook_id, inputs_hash, package_digest, action_hash, state, armed_at, device_id, cp_biz_no_hmac, verify_ref)
          VALUES (@intentId, @stepId, 1, @runId, @businessKey, @playbookId, @inputsHash, @packageDigest, @actionHash, 'committed', '2026-12-01T00:00:00.000Z', @deviceId, @cpBizNoHmac, '20261201-10000077-00000071')`).run(row);
      } },
    });
    assert.deepEqual([o.end?.status, o.dup], ['success', [null]], show(o));
  });

  it('잘못 적어 새로 끊은 계산서는 다시 취소한다. 금액만 바꾼 장은 시작하지 않는다', async () => {
    const parent: FakeInvoice = { ...AMEND_ORIGINAL, etan: '20261117-10000001-00000009', totaAmtStr: '1,100,000', sumSplCftStr: '1,000,000', sumTxamtStr: '100,000' };
    const again = (blockKey: 'replace' | null, listedOf = parent.etan, extra: FakeInvoice[] = []) => realDryRun({
      loggedIn: true, listed: [parent, { ...byHand(-1_100_000), amendOf: parent.etan }, ...extra],
      amend: { what: 'deal_cancelled', original: { amendOf: listedOf }, prior: (db) => {
        const repo = new AmendRepo(db);
        repo.open({ runId: 'r0', intentId: 'i0', originalApprovalNo: parent.etan, what: blockKey ? 'wrong_entry' : 'amount_changed', blockKey, issueDate: kstToday(), supply: 3_300_000, tax: 330_000, item: '유지보수', cpBizNo: '2148651233' });
        repo.finish('r0', 'committed', AMEND_ORIGINAL.etan);
      } },
    });
    const o = await again('replace');
    assert.equal(o.end?.status, 'success', show(o));
    assert.deepEqual(o.fx.state.invoices.filter((i) => i.amendOf === AMEND_ORIGINAL.etan).map((i) => i.totaAmtStr), ['-3,630,000']);
    await assert.rejects(again(null), /amend\.not_amendable/);
    const gone = await again('replace', parent.etan, [byHand(-3_630_000, 2)]);
    assert.deepEqual([gone.end?.code, commits(gone)], ['amend.already_cancelled', []], show(gone));
    blockedLink(await again('replace', '20261117-10000001-00000008'));
  });
  it('잘못 적은 것을 고쳐 새로 나가는 계산서가 이미 발급한 다른 계산서와 같으면 전처럼 이미 발급됐다고 알린다', async () => {
    const o = await realDryRun({
      loggedIn: true, approve: false, maxMs: 40_000, listed: [{ ...byHand(3_300_000), sumSplCftStr: '3,000,000', sumTxamtStr: '300,000', etan: '20261201-10000077-00000078', amendOf: undefined }],
      amend: { what: 'wrong_entry', values: { supply: 3_000_000, tax: 300_000 } },
    });
    assert.equal(o.dup.at(-1), 'committed', show(o));
  });

  const blockedLink = (o: Outcome) => assert.deepEqual([o.end?.code, commits(o)], ['assert.original_mismatch', []], show(o));

  it('승인 카드를 띄워 둔 사이 홈택스에서 취소했으면 승인해도 발급하지 않는다', async () => {
    const o = await realDryRun({ loggedIn: true, amend: { what: 'deal_cancelled' }, onGate: (fx) => void fx.state.invoices.push(byHand(-3_630_000)) });
    blocked(o, 'amend.already_cancelled');
  });

  it('발급 요청의 답이 없는 사이 같은 금액의 다른 계산서를 홈택스에서 취소했어도 이 계산서를 취소했다고 하지 않는다', async () => {
    const other = '20261117-10000001-00000002';
    let handed = false;
    const o = await realDryRun({
      loggedIn: true, verifyMaxMs: 15_000, knobs: { hangC05: true }, listed: [{ ...AMEND_ORIGINAL, etan: other }], amend: { what: 'deal_cancelled' },
      human: (fx) => {
        if (!handed && fx.state.stage === 'cert') fx.state.invoices.push({ ...byHand(-3_630_000), amendOf: other });
        handed ||= fx.state.stage === 'cert';
        defaultHuman(fx);
      },
    });
    assert.deepEqual([handed, o.end?.status, o.end?.code], [true, 'in_doubt', 'verify.unknown'], show(o));
  });

  it('그 목록에 당초 승인번호가 없으면 알 수 없는 것이라 발급하지 않는다', async () => {
    blocked(await realDryRun({ loggedIn: true, handoffCapMs: 500, knobs: { noAmendLink: true }, amend: { what: 'deal_cancelled' } }), 'run.handoff_timeout');
  });
});

describe('수정세금계산서: 승인 전에 홈택스 창을 맡긴 사이 사장님이 직접 취소했을 수 있다(ADR-042 결정 8)', { concurrency: 2 }, () => {
  const noPreview: Scenario['patchIssue'] = (files) => dropButton(files, 'hometax.invoice.form.previewButton');
  const read = (db: Db) => ({
    ledger: db.prepare('SELECT state, reason, verify_ref AS ref FROM irreversible_log').all(),
    amend: db.prepare('SELECT state, approval_no AS ref FROM invoice_amends').all(),
  });
  const turn = async (press: 'stop' | 'resume', byHand: boolean, more: Partial<Scenario> = {}, amendOf = AMEND_ORIGINAL.etan) => {
    let etan = '';
    let last: ReturnType<typeof read> | null = null;
    const o = await realDryRun({
      loggedIn: true, patchIssue: noPreview, maxMs: 90_000, verifyMaxMs: 15_000, amend: { what: 'deal_cancelled' }, ...more,
      onTurn: ({ fx, runs, n }) => {
        if (byHand && n === 1) {
          etan = `${kstToday().replaceAll('-', '')}-10000077-00000077`;
          fx.state.invoices.push({ ...AMEND_ORIGINAL, etan, wrtDt: kstToday(), totaAmtStr: '-3,630,000', sumSplCftStr: '-3,300,000', sumTxamtStr: '-330,000', isnDt: kstToday(), amendOf });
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

  it('같은 금액의 다른 계산서를 취소했으면 이 계산서를 취소했다고 하지 않고 결과 모름으로 둔다', async () => {
    const other = '20261117-10000001-00000002';
    const { o, last } = await turn('resume', true, { listed: [{ ...AMEND_ORIGINAL, etan: other }] }, other);
    assert.deepEqual([o.end?.status, last], ['in_doubt', { ledger: [{ state: 'in_doubt', reason: 'window', ref: null }], amend: [{ state: 'in_doubt', ref: null }] }], show(o));
  });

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
