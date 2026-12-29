import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import type { RunService } from '@sax/engine';
import type { CertFixture } from './cert-fixture.ts';
import { certRuns, INPUTS } from './cert-run-setup.ts';

describe('앱에 맡긴 뒤 사장님이 직접 신청한 증명서(run.startCert, ADR-104 결정 11)', () => {
  const t = certRuns();
  const { start, gateFor, endOf, approval, diag, row, noApply, byHand, now, events, others, docTypeOf } = t;
  let fx: CertFixture;
  let runs: RunService;
  before(() => {
    ({ fx, runs } = t.live());
  });

  it('사장님이 직접 신청하고 [중지]한 뒤 다시 맡기면, 원본이 부탁한 것과 같을 때 새로 신청하지 않고 그 신청의 원본을 받는다', async () => {
    for (const [c, values, over] of [['H-32', {}, { purpose: '대출용' }], ['H-09', { fiscalYear: '2023' }, { purpose: '대출용', fiscalYear: '2023' }], ['H-04', { purpose: '01' }, { purpose: '대금수령', submitTo: '공공기관' }]] as const) {
      const inputs = { ...INPUTS[c], ...over };
      const runId = start(runs, c, inputs);
      let again = '';
      try {
        await gateFor(runId);
        runs.stop(runId);
        await endOf(runId);
        const rec = byHand(c, values);
        const before = now();
        again = start(runs, c, inputs);
        const end = await endOf(again);
        assert.deepEqual([end.status, end.documentId, end.approvalNo], ['success', 'doc-cert', rec.receiptNo]);
        noApply(again, before);
        assert.deepEqual(others, []);
      } catch (e) {
        await diag(runs, again || runId);
        throw e;
      }
    }
  });

  const DIFFERENT = [
    ['다른 사업연도', 'H-09', { purpose: '금융기관제출용' }, { fiscalYear: '2023' }],
    ['다른 과세기간', 'H-08', { purpose: '금융기관제출용', submitTo: '거래처' }, { startYear: '03', startHalf: '01', endYear: '03', endHalf: '02' }],
    ['주민등록번호 공개', 'H-03', { purpose: '수금용' }, { rrn: '0' }],
    ['다른 사용목적', 'H-04', { purpose: '대금수령', submitTo: '기타' }, { purpose: '05' }],
  ] as const;

  for (const [what, c, over, values] of DIFFERENT) {
    it(`사장님이 직접 낸 것이 부탁한 것과 다르면(${what}) 문서함에 따로 두고, 승인받아 부탁한 것을 신청한다`, async () => {
      const inputs = { ...INPUTS[c], ...over };
      const runId = start(runs, c, inputs);
      let last = runId;
      try {
        await gateFor(runId);
        runs.stop(runId);
        await endOf(runId);
        const rec = byHand(c, values);
        const { posts } = now();
        last = start(runs, c, inputs);
        const req = await gateFor(last);
        assert.deepEqual(others.splice(0), [{ docType: docTypeOf(c) }]);
        assert.equal(events.filter((e) => e.runId === last && e.type === 'kept').length, 1);
        assert.deepEqual([rec.printed, fx.posts()], [1, posts], '승인 전에는 신청하지 않는다');
        assert.deepEqual(runs.answer(approval(req)), { ok: true });
        const end = await endOf(last);
        const mine = fx.records.at(-1)!;
        assert.deepEqual([end.status, end.code, end.documentId, end.approvalNo], ['success', undefined, 'doc-cert', mine.receiptNo]);
        assert.notEqual(mine, rec);
        assert.deepEqual([fx.posts(), others], [posts + 1, []]);
        assert.deepEqual(row(last), { state: 'committed', reason: null, verify_ref: mine.receiptNo });
      } catch (e) {
        await diag(runs, last);
        throw e;
      } finally {
        others.length = 0;
      }
    });
  }

  it('승인 카드가 떠 있는 동안 사장님이 직접 신청하고 승인하면 새로 신청하지 않는다(같은 서류)', async () => {
    const runId = start(runs, 'H-32', { ...INPUTS['H-32'], purpose: '신용카드발급용' });
    try {
      const req = await gateFor(runId);
      const rec = byHand('H-32');
      const posts = fx.posts();
      assert.deepEqual(runs.answer(approval(req)), { ok: true });
      const end = await endOf(runId);
      assert.equal(fx.posts(), posts, '신청 요청이 더 나가지 않는다');
      assert.deepEqual([end.status, end.approvalNo, row(runId)!.state], ['success', rec.receiptNo, 'committed']);
    } catch (e) {
      await diag(runs, runId);
      throw e;
    }
  });
});
