import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import type { RunService } from '@sax/engine';
import type { CertFixture, CertRecord } from './cert-fixture.ts';
import { certRuns, INPUTS } from './cert-run-setup.ts';

describe('승인 카드가 떠 있는 동안 직접 낸 증명서(run.startCert, ADR-104 결정 11)', () => {
  const t = certRuns();
  const { start, gateFor, endOf, approval, diag, byHand, now, others, papers, docTypeOf } = t;
  let fx: CertFixture;
  let runs: RunService;
  before(() => {
    ({ fx, runs } = t.live());
  });

  for (const [what, c, doc, values, kept] of [
    ['다른 서류', 'H-03', 'H-08', {}, 0],
    ['다른 사업연도', 'H-09', 'H-09', { fiscalYear: '2023' }, 1],
    ['주민등록번호 공개', 'H-03', 'H-03', { rrn: '0' }, 1],
    ['거절된 신청', 'H-09', 'H-09', { fiscalYear: '2023', refused: '1' }, 0],
  ] as const) {
    it(`승인 카드가 떠 있는 동안 사장님이 부탁한 것과 다른 것을 직접 신청하면(${what}) 그 승인으로는 신청하지 않고 새 카드를 띄운다`, async () => {
      const runId = start(runs, c, { ...INPUTS[c], purpose: '신용카드발급용' });
      let rec: CertRecord | null = null;
      try {
        const req = await gateFor(runId);
          rec = byHand(doc, values, 'refused' in values ? { refused: true } : {});
        const posts = fx.posts();
        assert.deepEqual(runs.answer(approval(req)), { ok: true });
        const again = await gateFor(runId, 1);
        assert.equal(fx.posts(), posts, '승인 하나로 신청하지 않는다');
        assert.equal(others.splice(0).length, kept);
        assert.deepEqual(runs.answer(approval(again)), { ok: true });
        const end = await endOf(runId);
        const mine = fx.records.at(-1)!;
        assert.deepEqual([end.status, end.approvalNo, fx.posts()], ['success', mine.receiptNo, posts + 1]);
        assert.notEqual(mine, rec);
      } catch (e) {
        await diag(runs, runId);
        throw e;
      } finally {
        others.length = 0;
        if (rec) fx.records.splice(fx.records.indexOf(rec), 1);
      }
    });
  }

  it('직접 낸 증명서의 원본을 읽지 못하면 부탁한 것이라고 하지 않는다. 새 카드에서 [중지]하면 신청하지 않고, 다시 맡기면 그 원본을 또 받지 않는다', async () => {
    const inputs = { ...INPUTS['H-03'], purpose: '여권또는비자신청용' };
    const runId = start(runs, 'H-03', inputs);
    let last = runId;
    papers.readable = false;
    try {
      await gateFor(runId);
      runs.stop(runId);
      await endOf(runId);
      const rec = byHand('H-03');
      const { posts } = now();
      last = start(runs, 'H-03', inputs);
      await gateFor(last);
      assert.deepEqual(others.splice(0), [{ docType: docTypeOf('H-03') }]);
      runs.stop(last);
      assert.deepEqual([(await endOf(last)).status, fx.posts()], ['stopped', posts]);
      last = start(runs, 'H-03', inputs);
      await gateFor(last);
      assert.deepEqual([others, rec.printed], [[], 1]);
      runs.stop(last);
      await endOf(last);
      assert.equal(fx.posts(), posts);
    } catch (e) {
      await diag(runs, last);
      throw e;
    } finally {
      papers.readable = true;
      others.length = 0;
    }
  });
});
