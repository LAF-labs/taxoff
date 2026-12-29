import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import type { IrPackage, RunService } from '@sax/engine';
import { parseRecording } from '@sax/engine/record';
import { CERT_DOC_NAME, kstStamp, type CertFixture } from './cert-fixture.ts';
import { certRuns, ID, INPUTS } from './cert-run-setup.ts';
import type { Harness } from './harness.ts';

describe('민원증명 제품 실행: 처리결과 확인과 원본 받기(가짜 민원증명 페이지)', () => {
  const t = certRuns();
  const { svc, start, next, gateFor, endOf, approval, diag, row, noApply, now, patient, listTabs, events, traces, pdfCalls } = t;
  let fx: CertFixture;
  let h: Harness;
  let dir: string;
  let pkgs: Map<string, IrPackage>;
  let runs: RunService;
  before(() => {
    ({ fx, h, dir, pkgs, runs } = t.live());
  });

  it('H-09: 홈택스가 처리(발급)불가로 둔 신청은 첫 조회에서 cert.not_issued로 끝나고, 같은 날 다시 하면 신청 전에 그 행을 보고 바로 끝난다(두 번째 신청 없음)', async () => {
    fx.knobs.refuse = true;
    const posts = fx.posts();
    const pdfs = pdfCalls.length;
    const inputs = { ...INPUTS['H-09'], fiscalYear: '2022' };
    const runId = start(runs, 'H-09', inputs);
    let again = '';
    try {
      const req = await gateFor(runId);
      assert.deepEqual(runs.answer(approval(req)), { ok: true });
      const end = await endOf(runId);
      const rec = fx.records.at(-1)!;
      assert.deepEqual([end.status, end.code, end.approvalNo, end.documentId], ['completed_with_issues', 'cert.not_issued', rec.receiptNo, undefined]);
      assert.equal(fx.posts(), posts + 1, '신청은 한 번');
      assert.equal(fx.listsAfterApply(), 1, '신청한 뒤에는 목록을 한 번만 읽는다');
      assert.equal(runs.inspect(runId).ledger, 'committed');
      assert.ok(!(traces.get(runId) ?? []).some((t) => t.startsWith('step.started:s31')), '처리결과 조회로 가지 않는다');
      fx.knobs.refuse = false;
      const before = now();
      again = start(runs, 'H-09', inputs);
      const e2 = await endOf(again);
      assert.deepEqual([e2.status, e2.code, e2.approvalNo], ['failed', 'cert.not_issued', rec.receiptNo]);
      noApply(again, before);
      assert.equal(rec.printed, 0);
      assert.equal(pdfCalls.length, pdfs);
    } catch (e) {
      await diag(runs, again || runId);
      throw e;
    } finally {
      fx.knobs.refuse = false;
      fx.records.splice(fx.records.findIndex((r) => r.refused), 1);
    }
  });

  it('H-32: 이 앱이 내지 않은 신청도 오늘 거절됐으면 새로 신청하지 않고 cert.not_issued로 끝난다. 어제 거절된 것은 막지 않는다', async () => {
    const rec = { doc: 'H-32' as const, docName: CERT_DOC_NAME['H-32'], receiptNo: '2026-900001', receivedAt: kstStamp(), values: {}, printed: 0, refused: true };
    fx.records.push(rec);
    const inputs = { ...INPUTS['H-32'], purpose: '기타' };
    try {
      const before = now();
      const runId = start(runs, 'H-32', inputs);
      const end = await endOf(runId);
      assert.deepEqual([end.status, end.code, end.approvalNo], ['failed', 'cert.not_issued', rec.receiptNo]);
      noApply(runId, before);
      fx.records.splice(fx.records.indexOf(rec), 1);
      fx.records.unshift({ ...rec, receivedAt: kstStamp(Date.now() - 24 * 3_600_000) });
      const next2 = start(runs, 'H-32', inputs);
      await gateFor(next2);
      runs.stop(next2);
      await endOf(next2);
    } finally {
      for (const r of [...fx.records]) if (r.receiptNo === rec.receiptNo) fx.records.splice(fx.records.indexOf(r), 1);
    }
  });

  it('처리 중인 신청은 조회 탭 하나로 지켜보다 끝나면 원본을 받는다', async () => {
    fx.knobs.hold = true;
    const runId = start(runs, 'H-08', { ...INPUTS['H-08'], purpose: '신용카드발급용' });
    let most = 0;
    const watch = setInterval(() => (most = Math.max(most, listTabs())), 20);
    try {
      const req = await gateFor(runId);
      const posts = fx.posts();
      assert.deepEqual(runs.answer(approval(req)), { ok: true });
      await next(() => (fx.posts() > posts && fx.listsAfterApply() >= 3 ? true : undefined));
      assert.equal(listTabs(), 1, '목록을 세 번 읽는 동안 탭 하나');
      assert.equal(most, 1);
      clearInterval(watch);
      const rec = fx.records.at(-1)!;
      rec.processing = false;
      const end = await endOf(runId);
      assert.deepEqual([end.status, end.code, end.documentId, end.approvalNo], ['success', undefined, 'doc-cert', rec.receiptNo]);
    } catch (e) {
      await diag(runs, runId);
      throw e;
    } finally {
      clearInterval(watch);
      fx.knobs.hold = false;
    }
  });

  it('발급 확인 중 [중지]: 바로 run.stopped_after_apply로 멈추고 조회 탭을 닫는다. 아직 처리 중인 신청이 있으면 다시 해도 새로 신청하지 않고, 처리가 끝나면 그 신청의 원본을 받는다', async () => {
    fx.knobs.hold = true;
    const inputs = { ...INPUTS['H-08'], purpose: '기타' };
    const r = patient(2_500);
    const runId = start(runs, 'H-08', inputs);
    let last = runId;
    try {
      const req = await gateFor(runId);
      const posts = fx.posts();
      assert.deepEqual(runs.answer(approval(req)), { ok: true });
      await next(() => (fx.posts() > posts && fx.listsAfterApply() >= 2 ? true : undefined));
      const t0 = Date.now();
      assert.deepEqual(runs.stop(runId), { stopped: true });
      assert.deepEqual(runs.stop(runId), { stopped: true }, '두 번 눌러도 된다');
      const end = await endOf(runId);
      assert.ok(Date.now() - t0 < 3_000, `${Date.now() - t0}ms`);
      assert.deepEqual([end.status, end.code, end.documentId], ['stopped', 'run.stopped_after_apply', undefined]);
      await next(() => (listTabs() === 0 ? true : undefined), 5_000);
      const rec = fx.records.at(-1)!;
      assert.deepEqual(row(runId), { state: 'committed', reason: null, verify_ref: rec.receiptNo });

      const before = now();
      last = start(r, 'H-08', inputs);
      const e2 = await endOf(last);
      assert.deepEqual([e2.status, e2.code, e2.approvalNo], ['failed', 'cert.not_ready', rec.receiptNo]);
      noApply(last, before);

      rec.processing = false;
      last = start(runs, 'H-08', inputs, { checkOnly: true });
      const e3 = await endOf(last);
      assert.deepEqual([e3.status, e3.code, e3.documentId], ['success', undefined, 'doc-cert']);
      noApply(last, before);
    } catch (e) {
      await diag(runs, last);
      throw e;
    } finally {
      fx.knobs.hold = false;
    }
  });

  it('확인 중과 받는 중은 정해진 시간 안에 끝난다: 처리가 끝나지 않으면 cert.not_ready, 원본이 안 오면 [중지]로 바로 멈춘다', async () => {
    fx.knobs.hold = true;
    const inputs = { ...INPUTS['H-32'], purpose: '입찰, 계약용' };
    const phasesOf = (id: string) => events.filter((e) => e.runId === id && e.type === 'phase' && e.state === 'now').map((e) => (e as { phase: string }).phase);
    const r = patient(3_000);
    const runId = start(r, 'H-32', inputs);
    let last = runId;
    try {
      assert.deepEqual(r.answer(approval(await gateFor(runId))), { ok: true });
      const t0 = Date.now();
      const end = await endOf(runId);
      assert.deepEqual([end.status, end.code, end.documentId], ['completed_with_issues', 'cert.not_ready', undefined]);
      assert.ok(Date.now() - t0 < 15_000, `${Date.now() - t0}ms`);
      assert.deepEqual(phasesOf(runId).slice(-2), ['sign', 'verify']);

      last = start(r, 'H-32', inputs);
      const t1 = Date.now();
      assert.deepEqual([(await endOf(last)).code, phasesOf(last)], ['cert.not_ready', ['login', 'form', 'verify']]);
      assert.ok(Date.now() - t1 < 15_000, `${Date.now() - t1}ms`);

      fx.knobs.hold = false;
      fx.records.at(-1)!.processing = false;
      const ir = pkgs.get(ID('H-32'))!;
      const before = now();
      let asked = false;
      const slow = svc({ certSource: () => ({ ok: true, ir: { ...ir, pdf: { ...ir.pdf!, original: () => ((asked = true), new Promise(() => {})) } } }) });
      last = start(slow, 'H-32', inputs);
      await next(() => asked || undefined);
      assert.deepEqual(phasesOf(last), ['login', 'form', 'verify', 'mail']);
      const t2 = Date.now();
      slow.stop(last);
      const stopped = await endOf(last);
      assert.deepEqual([stopped.status, stopped.documentId], ['stopped', undefined]);
      assert.ok(Date.now() - t2 < 3_000, `${Date.now() - t2}ms`);
      noApply(last, before);
    } catch (e) {
      await diag(r, last);
      throw e;
    } finally {
      fx.knobs.hold = false;
    }
  });

  it('checkOnly: 받을 신청이 목록에 없으면 신청하지 않고 cert.not_applied로 끝난다', async () => {
    const before = now();
    const runId = start(runs, 'H-32', { ...INPUTS['H-32'], purpose: '수금용' }, { checkOnly: true });
    const end = await endOf(runId);
    assert.deepEqual([end.status, end.code], ['failed', 'cert.not_applied']);
    noApply(runId, before);
  });

  it('H-08: 홈택스가 처리결과 조회를 다른 화면으로 옮기면 목록을 기다리지 않고 cert.result_page_moved로 끝나고, 같은 신청을 다시 하면 새로 신청하지 않고 원본을 받는다', async () => {
    fx.knobs.moveResult = true;
    const inputs = { ...INPUTS['H-08'], purpose: '관공서제출용' };
    const runId = start(runs, 'H-08', inputs);
    let fetchId = '';
    try {
      assert.deepEqual(runs.answer(approval(await gateFor(runId))), { ok: true });
      const end = await endOf(runId);
      const rec = fx.records.at(-1)!;
      assert.deepEqual([end.status, end.code, end.approvalNo, end.documentId], ['completed_with_issues', 'cert.result_page_moved', rec.receiptNo, undefined]);
      const steps = traces.get(runId) ?? [];
      assert.ok(steps.includes('step.finished:s31a') && steps.includes('step.finished:s31m:cert.result_page_moved'), steps.join(' '));
      assert.equal(rec.printed, 0);
      fx.knobs.moveResult = false;
      const pdfs = pdfCalls.length;
      const before = now();
      fetchId = start(runs, 'H-08', inputs);
      const got = await endOf(fetchId);
      assert.deepEqual([got.status, got.code, got.documentId], ['success', undefined, 'doc-cert']);
      noApply(fetchId, before);
      assert.equal(rec.printed, 1);
      assert.deepEqual(pdfCalls.slice(pdfs), ['original s32']);
    } catch (e) {
      await diag(runs, fetchId || runId);
      throw e;
    } finally {
      fx.knobs.moveResult = false;
    }
  });

  it('녹화를 켜도 사람만 만지는 화면이 있는 포털에서 실행 탭을 잃지 않고, 탭이 사라지면 기다리지 않고 끝난다(ADR-078, ADR-099)', async () => {
    const recDir = path.join(dir, 'recordings');
    const r = svc({ record: { dir: recDir, app: null } });
    const runId = start(r, 'H-08', { ...INPUTS['H-08'], submitTo: '관공서' });
    try {
      const posts = fx.posts();
      await gateFor(runId);
      assert.ok(!h.log.lines.some((l) => JSON.stringify(l).includes('hooked_tab_refused')));
      await t.page().close();
      const end = await endOf(runId);
      assert.deepEqual([end.status, end.code, fx.posts()], ['failed', 'browser.closed', posts]);
      const rec = parseRecording(await fs.readFile(path.join(recDir, `${runId}.jsonl`), 'utf8'));
      assert.ok(rec.events.some((e) => e.k === 'act' && e.a === 'change' && e.label === '사용용도'));
    } catch (e) {
      await diag(r, runId);
      throw e;
    }
  });
});
