import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import type { IrPackage, RunService } from '@sax/engine';
import type { CertFixture, CertRecord } from './cert-fixture.ts';
import type { CertCode } from './cert-fixture-package.ts';
import { certRuns, ID, INPUTS } from './cert-run-setup.ts';

describe('앱에 맡긴 뒤 사장님이 직접 신청한 증명서(run.startCert, ADR-104 결정 11)', () => {
  const t = certRuns();
  const { start, next, gateFor, endOf, approval, diag, row, noApply, byHand, now, events, listsAtGate, others, papers } = t;
  let fx: CertFixture;
  let pkgs: Map<string, IrPackage>;
  let runs: RunService;
  before(() => {
    ({ fx, pkgs, runs } = t.live());
  });

  it('사장님이 직접 신청하고 [중지]한 뒤 다시 맡기면, 원본이 부탁한 것과 같을 때 새로 신청하지 않고 그 신청의 원본을 받는다', async () => {
    for (const [c, values, over] of [['H-32', {}, { purpose: '대출용' }], ['H-09', { fiscalYear: '2023' }, { purpose: '대출용', fiscalYear: '2023' }]] as const) {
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
    ['다른 사업연도', 'H-09', { purpose: '금융기관제출용' }, { fiscalYear: '2023' }, '2023년'],
    ['다른 과세기간', 'H-08', { purpose: '금융기관제출용', submitTo: '거래처' }, { startYear: '03', startHalf: '01', endYear: '03', endHalf: '02' }, '2024년 1기~2024년 2기'],
    ['주민등록번호 공개', 'H-03', { purpose: '수금용' }, { rrn: '0' }, '(주민번호 공개)'],
  ] as const;
  const docTypeOf = (c: CertCode) => pkgs.get(ID(c))!.pkg.files.playbook.steps.flatMap((x) => (x.type === 'save_pdf' ? [x.docType] : []))[0]!;

  for (const [what, c, over, values, about] of DIFFERENT) {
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
        assert.deepEqual(others.splice(0), [{ docType: docTypeOf(c), about }]);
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
      await next(() => (fx.lists() > listsAtGate.get(runId)! ? true : undefined));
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

  for (const [what, c, doc, values, kept] of [
    ['다른 서류', 'H-03', 'H-08', {}, []],
    ['다른 사업연도', 'H-09', 'H-09', { fiscalYear: '2023' }, ['2023년']],
    ['주민등록번호 공개', 'H-03', 'H-03', { rrn: '0' }, ['(주민번호 공개)']],
    ['거절된 신청', 'H-09', 'H-09', { fiscalYear: '2023', refused: '1' }, []],
  ] as const) {
    it(`승인 카드가 떠 있는 동안 사장님이 부탁한 것과 다른 것을 직접 신청하면(${what}) 그 승인으로는 신청하지 않고 새 카드를 띄운다`, async () => {
      const runId = start(runs, c, { ...INPUTS[c], purpose: '신용카드발급용' });
      let rec: CertRecord | null = null;
      try {
        const req = await gateFor(runId);
        await next(() => (fx.lists() > listsAtGate.get(runId)! ? true : undefined));
        rec = byHand(doc, values, 'refused' in values ? { refused: true } : {});
        const posts = fx.posts();
        assert.deepEqual(runs.answer(approval(req)), { ok: true });
        const again = await gateFor(runId, 1);
        assert.equal(fx.posts(), posts, '승인 하나로 신청하지 않는다');
        assert.deepEqual(others.splice(0).map((x) => x.about), kept);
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
      assert.deepEqual(others.splice(0), [{ docType: docTypeOf('H-03'), about: '' }]);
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

  it('다시 받기(checkOnly)로 찾은 것이 다른 해면 문서함에 따로 두고, 신청하지 않고 cert.not_applied로 끝난다', async () => {
    const inputs = { ...INPUTS['H-09'], purpose: '수금용' };
    const first = start(runs, 'H-09', inputs);
    let last = first;
    try {
      await gateFor(first);
      runs.stop(first);
      await endOf(first);
      byHand('H-09', { fiscalYear: '2023' });
      const before = now();
      last = start(runs, 'H-09', inputs, { checkOnly: true });
      const end = await endOf(last);
      assert.deepEqual([end.status, end.code, end.documentId], ['failed', 'cert.not_applied', undefined]);
      assert.deepEqual([now(), others.splice(0).map((x) => x.about)], [before, ['2023년']]);
    } catch (e) {
      await diag(runs, last);
      throw e;
    } finally {
      others.length = 0;
    }
  });
});
