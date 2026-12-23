import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import type { Db } from '@sax/db';
import type { IrPackage, RunService } from '@sax/engine';
import type { CertFixture, CertRecord } from './cert-fixture.ts';
import type { CertCode } from './cert-fixture-package.ts';
import { certRuns, ID, INPUTS } from './cert-run-setup.ts';

describe('앱에 맡긴 뒤 사장님이 직접 신청한 증명서(run.startCert, ADR-104 결정 11)', () => {
  const t = certRuns();
  const { start, next, gateFor, endOf, approval, diag, row, noApply, byHand, now, patient, events, gateMsgs, listsAtGate, others, papers } = t;
  let fx: CertFixture;
  let pkgs: Map<string, IrPackage>;
  let runs: RunService;
  let db: Db;
  before(() => {
    ({ fx, pkgs, runs, db } = t.live());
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
  const docTypeOf = (c: CertCode) => pkgs.get(ID(c))!.pkg.files.playbook.steps.flatMap((x) => (x.type === 'save_pdf' ? [x.docType] : []))[0]!;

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
        await next(() => (fx.lists() > listsAtGate.get(runId)! ? true : undefined));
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

  /** 앱이 양식의 칸을 못 찾아 창을 맡기면, 사장님이 홈택스에서 직접 내고 [직접 발급함]을 누른다. 목록에는 아직 없다. */
  const saidByHand = async (c: CertCode, inputs: Record<string, string>) => {
    const r = patient(4_000);
    fx.knobs.formChanged = true;
    const runId = start(r, c, inputs);
    try {
      await next(() => events.find((e) => e.runId === runId && e.type === 'handoff'), 60_000);
      const { posts } = now();
      assert.deepEqual(r.manualDone(runId), { ok: true });
      const end = await endOf(runId);
      assert.equal(end.status, 'in_doubt');
      assert.deepEqual([row(runId)?.state, fx.posts(), gateMsgs.some((m) => m.t === 'gate.request' && m.req.runId === runId)], ['in_doubt', posts, false], '새 승인 카드를 띄우지 않는다');
      return runId;
    } catch (e) {
      await diag(r, runId);
      throw e;
    } finally {
      fx.knobs.formChanged = false;
    }
  };

  it('[직접 발급함]을 눌렀는데 목록에 아직 없으면 결과 모름으로 끝난다. 다시 맡겨도 카드를 띄우지 않고, 목록에 오르면 그 원본을 받는다', async () => {
    const inputs = { ...INPUTS['H-03'], purpose: '신용카드발급용', submitTo: '학교' };
    const said = await saidByHand('H-03', inputs);
    let last = said;
    try {
      const before = now();
      last = start(runs, 'H-03', inputs);
      const early = await endOf(last);
      assert.deepEqual([early.status, early.code], ['failed', 'cert.earlier_unconfirmed']);
      noApply(last, before);
      const rec = byHand('H-03');
      last = start(runs, 'H-03', inputs, { checkOnly: true });
      const end = await endOf(last);
      assert.deepEqual([end.status, end.documentId, end.approvalNo], ['success', 'doc-cert', rec.receiptNo]);
      noApply(last, before);
      assert.deepEqual([row(said)!.state, others], ['not_committed', []]);
    } catch (e) {
      await diag(runs, last);
      throw e;
    }
  });

  for (const [what, listed] of [
    ['다른 것이 올라오면 따로 두고', () => void byHand('H-03', { rrn: '0' })],
    ['기다려도 없으면', () => void db.prepare("UPDATE irreversible_log SET portal_at = ?, armed_at = ? WHERE state = 'in_doubt'").run(...Array(2).fill(new Date(Date.now() - 120_000).toISOString()))],
  ] as const) {
    it(`[직접 발급함]을 누른 증명서를 다시 맡겼을 때 목록에 ${what} 새 승인 카드를 띄운다`, async () => {
      const inputs = { ...INPUTS['H-03'], purpose: '신용카드발급용', submitTo: what.startsWith('다른') ? '거래처' : '관공서' };
      const kept = fx.records.splice(0);
      let last = '';
      try {
        const said = await saidByHand('H-03', inputs);
        listed();
        const { posts } = now();
        last = start(runs, 'H-03', inputs);
        const req = await gateFor(last);
        assert.deepEqual([fx.posts(), row(said)!.state, others.splice(0).length], [posts, 'not_committed', what.startsWith('다른') ? 1 : 0]);
        assert.deepEqual(runs.answer(approval(req)), { ok: true });
        const end = await endOf(last);
        assert.deepEqual([end.status, end.approvalNo, fx.posts()], ['success', fx.records.at(-1)!.receiptNo, posts + 1]);
      } catch (e) {
        if (last) await diag(runs, last);
        throw e;
      } finally {
        others.length = 0;
        fx.records.unshift(...kept);
      }
    });
  }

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
      assert.deepEqual([now(), others.splice(0)], [before, [{ docType: docTypeOf('H-09') }]]);
    } catch (e) {
      await diag(runs, last);
      throw e;
    } finally {
      others.length = 0;
    }
  });
});
