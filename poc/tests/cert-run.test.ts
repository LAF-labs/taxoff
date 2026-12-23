import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { certInputs, gateSelfCheck, recordCertInputs, RunEnd, runHistory, type CertStartParams, type DataService, type IrPackage, type RunService } from '@sax/engine';
import { parseRecording } from '@sax/engine/record';
import { ColumnCipher, type Db } from '@sax/db';
import { CERT_DOC_NAME, kstStamp, type CertFixture } from './cert-fixture.ts';
import type { CertCode } from './cert-fixture-package.ts';
import { certRuns, ID, INPUTS } from './cert-run-setup.ts';
import type { Harness } from './harness.ts';

const CARD: Readonly<Record<CertCode, [string, string, string, string]>> = {
  'H-03': [CERT_DOC_NAME['H-03'], '금융기관제출용', '금융기관', '비공개'],
  'H-04': [CERT_DOC_NAME['H-04'], '금융기관 제출', '금융기관', '공개안함'],
  'H-08': [CERT_DOC_NAME['H-08'], '대출용', '금융기관', '비공개'],
  'H-09': [CERT_DOC_NAME['H-09'], '입찰, 계약용', '관공서', '비공개'],
  'H-32': [CERT_DOC_NAME['H-32'], '금융기관제출용', '금융기관', '비공개'],
};
describe('민원증명 제품 실행(run.startCert, 가짜 민원증명 페이지)', () => {
  const t = certRuns();
  const { svc, start, next, gateFor, endOf, approval, card, diag, row, noApply, now, patient, listTabs, events, gateMsgs, listsAtGate, traces, pdfCalls } = t;
  let fx: CertFixture;
  let h: Harness;
  let dir: string;
  let db: Db;
  let data: DataService;
  let pkgs: Map<string, IrPackage>;
  let runs: RunService;
  before(() => {
    ({ fx, h, dir, db, data, pkgs, runs } = t.live());
  });

  for (const c of ['H-03', 'H-04', 'H-08', 'H-09', 'H-32'] as const) {
    it(`${c}: 시작 → 칸 채움 → 승인 카드(cert, 4칸) → 승인 → 접수 → 처리결과 조회 → 원장 committed`, async () => {
      const posts = fx.posts();
      const runId = start(runs, c);
      try {
        const req = await gateFor(runId);
        assert.equal(req.docType, 'cert');
        assert.equal(gateSelfCheck(req), null);
        const f = card(req);
        assert.deepEqual([f.certDoc, f.certPurpose, f.certSubmitTo, f.rrnDisclosure], CARD[c]);
        assert.deepEqual(req.fields.map((x) => x.fieldKey), ['certDoc', 'certPurpose', 'certSubmitTo', 'rrnDisclosure']);
        assert.equal(fx.posts(), posts, '승인 전에는 접수하지 않는다');
        assert.deepEqual(runs.answer(approval(req)), { ok: true });
        const end = await endOf(runId);
        assert.deepEqual([end.status, end.code], ['success', undefined]);
        assert.equal(end.mailConfirmed, undefined, '민원증명은 메일 확인이 없다');
        const rec = fx.records.at(-1)!;
        assert.equal(end.approvalNo, rec.receiptNo, '접수번호가 결과·원장 verify_ref로 묶인다');
        assert.equal(rec.docName, CERT_DOC_NAME[c]);
        assert.equal(fx.posts(), posts + 1);
        const ins = runs.inspect(runId);
        assert.equal(ins.ledger, 'committed');
        for (const t of ['gate.requested', 'gate.approved', 'ledger.armed', 'ledger.committed']) assert.ok(ins.journal.includes(t), t);
        const row = db.prepare('SELECT playbook_id, verify_ref, recipient_email_hmac FROM irreversible_log WHERE run_id = ?').get(runId) as { playbook_id: string; verify_ref: string; recipient_email_hmac: string | null };
        assert.deepEqual([row.playbook_id, row.verify_ref, row.recipient_email_hmac], [ID(c), rec.receiptNo, null]);
        const phases = events.filter((e) => e.runId === runId && e.type === 'phase' && e.state === 'now').map((e) => (e as { phase: string }).phase);
        assert.deepEqual(phases, ['login', 'form', 'input', 'readback', 'gate', 'sign', 'verify', 'mail']);
        assert.equal(rec.printed, 1, '처리결과 조회에서 접수번호가 같은 행의 [출력] → 「예」를 한 번 눌렀다');
        assert.equal(pdfCalls.at(-1), 'original s32', '원본 뷰어에서 받는다(인쇄로 돌아가지 않는다, ADR-062)');
        assert.ok(!pdfCalls.some((x) => x.startsWith('print')));
      } catch (e) {
        await diag(runs, runId);
        throw e;
      }
    });
  }

  it('H-08: 처리결과 목록이 이름을 띄어 써도 같은 접수 건을 찾는다', async () => {
    fx.knobs.listSpaced = true;
    const runId = start(runs, 'H-08');
    try {
      assert.deepEqual(runs.answer(approval(await gateFor(runId))), { ok: true });
      const end = await endOf(runId);
      assert.deepEqual([end.status, end.approvalNo], ['success', fx.records.at(-1)!.receiptNo]);
    } catch (e) {
      await diag(runs, runId);
      throw e;
    } finally {
      fx.knobs.listSpaced = false;
    }
  });

  it('H-03 값이 화면에 그대로 들어갔다(select는 코드 값, 라디오 묶음은 고른 것)', () => {
    const rec = fx.records.find((r) => r.doc === 'H-03')!;
    assert.deepEqual([rec.values.lang, rec.values.purpose, rec.values.submitTo, rec.values.rrn, rec.values.receive, rec.values.copies], ['0', '07', '01', '1', '01', '01']);
  });

  it('같은 날 같은 서류·같은 입력 두 번째: 카드에 $dup.businessKey=committed → [중지]하면 접수하지 않는다', async () => {
    const posts = fx.posts();
    const runId = start(runs, 'H-03');
    const req = await gateFor(runId);
    assert.equal(card(req)['$dup.businessKey'], 'committed');
    assert.equal(gateSelfCheck(req), null);
    assert.deepEqual(runs.stop(runId), { stopped: true });
    const end = await endOf(runId);
    assert.deepEqual([end.status, end.code], ['stopped', 'gate.stopped']);
    assert.equal(fx.posts(), posts);
    assert.equal(runs.inspect(runId).ledger, null);
  });

  it('오늘 같은 서류를 같은 입력으로 받아 보관함에 있으면 브라우저를 열지 않고 cert.already_issued_today. 보관함에서 지우면 다시 신청할 수 있다', async () => {
    const done = events.find((e) => e.type === 'end' && e.status === 'success' && db.prepare('SELECT playbook_id FROM runs WHERE id = ?').pluck().get(e.runId) === ID('H-03'))!;
    db.prepare(`INSERT INTO documents (id, profile_id, doc_type, path, bytes, sha256, run_id, created_at) VALUES ('d1', ?, 'biz_registration_cert', 'x', 1, 'x', ?, ?)`).run(data.profiles.byKind('business')!.id, done.runId, new Date().toISOString());
    const refused = (e: unknown) => e instanceof RunEnd && e.code === 'cert.already_issued_today';
    assert.throws(() => start(runs, 'H-03'), refused);
    assert.throws(() => start(runs, 'H-03', INPUTS['H-03'], { checkOnly: true }), refused);
    db.prepare(`DELETE FROM documents WHERE id = 'd1'`).run();
    const again = start(runs, 'H-03');
    await gateFor(again);
    runs.stop(again);
    await endOf(again);
  });

  it('용도가 다르면 다른 업무 키(중복 경고 없음). 승인 대기 시간이 지나면 expired, 접수 없음', async () => {
    const r = svc({ gateWaitMs: 400 });
    const posts = fx.posts();
    const runId = start(r, 'H-03', { ...INPUTS['H-03'], purpose: '대출용' });
    const req = await gateFor(runId);
    assert.equal(card(req)['$dup.businessKey'], undefined);
    const end = await endOf(runId);
    assert.deepEqual([end.status, end.code], ['expired', 'gate.expired']);
    assert.equal(fx.posts(), posts);
    assert.equal(r.inspect(runId).ledger, null);
  });

  it('개인사업자(사업자 인증서) 로그인: 메뉴 차단 알림에서 portal.personal_login_required로 멈추고 게이트를 열지 않는다(H-04·H-03)', async () => {
    fx.knobs.personal = true;
    try {
      for (const c of ['H-04', 'H-03'] as const) {
        const posts = fx.posts();
        const gates = gateMsgs.length;
        const runId = start(runs, c);
        const end = await endOf(runId);
        assert.deepEqual([end.status, end.code], ['failed', 'portal.personal_login_required'], c);
        assert.equal(gateMsgs.length, gates, c);
        assert.equal(fx.posts(), posts, c);
        assert.equal(runs.inspect(runId).ledger, null, c);
      }
    } finally {
      fx.knobs.personal = false;
    }
  });

  it('접수 실패 문구(명시적 실패 신호)면 not_committed → 양식부터 다시 채워 두 번째 승인 카드(직전 시도 발급 안 됨)', async () => {
    fx.knobs.failIssue = true;
    const runId = start(runs, 'H-09', { ...INPUTS['H-09'], fiscalYear: '2023' });
    try {
      const req = await gateFor(runId);
      assert.deepEqual(runs.answer(approval(req)), { ok: true });
      const again = await gateFor(runId, 1);
      fx.knobs.failIssue = false;
      assert.equal(card(again)['$dup.priorNotCommitted'], 'true');
      assert.equal(card(again)['$dup.businessKey'], 'not_committed');
      assert.deepEqual(runs.stop(runId), { stopped: true });
      const end = await endOf(runId);
      assert.equal(end.status, 'stopped');
      assert.equal(runs.inspect(runId).ledger, 'not_committed');
    } catch (e) {
      await diag(runs, runId);
      throw e;
    } finally {
      fx.knobs.failIssue = false;
    }
  });


  it('접수 뒤 처리결과 조회가 안 되면 in_doubt. 다음 같은 신청은 목록에서 앞 신청을 찾아 새로 신청하지 않고 원본을 받고, 앞 실행의 원장도 정리한다', async () => {
    const inputs = { ...INPUTS['H-08'], purpose: '수금용' };
    const runId = start(runs, 'H-08', inputs);
    try {
      const req = await gateFor(runId);
      fx.knobs.lookupDownOnApply = true;
      assert.deepEqual(runs.answer(approval(req)), { ok: true });
      const end = await endOf(runId);
      fx.knobs.lookupDown = false;
      assert.equal(end.status, 'in_doubt');
      assert.equal(runs.inspect(runId).ledger, 'in_doubt');
      const unlisted = svc({
        certSource: (id) => {
          const ir = pkgs.get(id)!;
          const { playbook } = ir.pkg.files;
          return { ok: true, ir: { ...ir, pkg: { ...ir.pkg, files: { ...ir.pkg.files, playbook: { ...playbook, steps: playbook.steps.filter((x) => x.type !== 'prior') } } } } };
        },
      });
      const refuse = (x: Record<string, string>, code: string) =>
        assert.throws(() => start(unlisted, 'H-08', x), (e: unknown) => e instanceof RunEnd && e.code === code, `목록을 먼저 읽지 않는 패키지는 원장만으로 막는다: ${code}`);
      refuse(inputs, 'cert.earlier_unconfirmed');
      refuse(INPUTS['H-08'], 'cert.already_issued_today');
      const rec = fx.records.at(-1)!;
      const before = now();
      rec.docName = '이름을 바꾼 서류';
      const blind = start(runs, 'H-08', inputs);
      const e1 = await endOf(blind);
      assert.deepEqual([e1.status, e1.code], ['failed', 'cert.earlier_unconfirmed'], '앞 신청이 목록 어느 행인지 모르면 신청하지 않는다');
      noApply(blind, before);
      assert.equal(row(runId)!.state, 'in_doubt');
      rec.docName = CERT_DOC_NAME['H-08'];
      const second = start(runs, 'H-08', inputs);
      const got = await endOf(second);
      assert.deepEqual([got.status, got.code, got.documentId, got.approvalNo], ['success', undefined, 'doc-cert', rec.receiptNo]);
      noApply(second, before);
      assert.deepEqual(row(runId), { state: 'committed', reason: 'reverify', verify_ref: rec.receiptNo });
    } catch (e) {
      await diag(runs, runId);
      throw e;
    } finally {
      fx.knobs.lookupDownOnApply = false;
      fx.knobs.lookupDown = false;
    }
  });

  it('PC 시계가 12분 느려도 결과를 못 본 신청을 홈택스 시각으로 찾아 받고, 두 번 신청하지 않는다', async () => {
    const inputs = { ...INPUTS['H-08'], purpose: '금융기관제출용' };
    const kept = fx.records.splice(0);
    fx.knobs.clockMs = 12 * 60_000;
    const runId = start(runs, 'H-08', inputs);
    try {
      const req = await gateFor(runId);
      fx.knobs.lookupDownOnApply = true;
      assert.deepEqual(runs.answer(approval(req)), { ok: true });
      assert.equal((await endOf(runId)).status, 'in_doubt');
      fx.knobs.lookupDown = false;
      const rec = fx.records.at(-1)!;
      const at = (db.prepare('SELECT portal_at FROM irreversible_log WHERE run_id = ?').pluck().get(runId)) as string;
      assert.ok(Math.abs(Date.parse(at) - Date.parse(`${rec.receivedAt.replace(' ', 'T')}+09:00`)) < 10_000, `${at} ${rec.receivedAt}`);
      const before = now();
      const second = start(runs, 'H-08', inputs);
      const got = await endOf(second);
      assert.deepEqual([got.status, got.documentId, got.approvalNo], ['success', 'doc-cert', rec.receiptNo]);
      noApply(second, before);
      assert.deepEqual(row(runId), { state: 'committed', reason: 'reverify', verify_ref: rec.receiptNo });
    } catch (e) {
      await diag(runs, runId);
      throw e;
    } finally {
      fx.knobs.lookupDownOnApply = false;
      fx.knobs.lookupDown = false;
      fx.knobs.clockMs = 0;
      fx.records.splice(0, fx.records.length, ...kept);
    }
  });

  it('결과를 못 본 신청이 다 읽은 목록에 두 번 잇달아 없으면 원장을 not_committed로 정리하고 새로 신청한다. 목록을 못 읽으면 그대로 막는다', async () => {
    const inputs = { ...INPUTS['H-08'], purpose: '여권또는비자신청용' };
    const runId = start(runs, 'H-08', inputs);
    const kept: typeof fx.records = [];
    try {
      const req = await gateFor(runId);
      fx.knobs.lookupDownOnApply = true;
      assert.deepEqual(runs.answer(approval(req)), { ok: true });
      assert.equal((await endOf(runId)).status, 'in_doubt');
      db.prepare('UPDATE irreversible_log SET portal_at = ?, armed_at = ? WHERE run_id = ?').run(...Array(2).fill(new Date(Date.now() - 90_000).toISOString()), runId);
      kept.push(...fx.records.splice(0));
      const before = now();
      const blocked = start(runs, 'H-08', inputs);
      assert.equal((await endOf(blocked)).status, 'failed');
      noApply(blocked, before);
      assert.equal(row(runId)!.state, 'in_doubt', '목록을 못 읽은 것은 없는 것이 아니다');
      fx.knobs.lookupDown = false;
      const lists = fx.lists();
      const again = start(runs, 'H-08', inputs);
      const card = await gateFor(again);
      assert.equal(listsAtGate.get(again)! - lists, 3, '없는 것을 두 번 확인하고, 승인을 받기 전에 한 번 더 읽는다');
      assert.deepEqual(row(runId), { state: 'not_committed', reason: 'verify', verify_ref: null });
      assert.deepEqual(runs.answer(approval(card)), { ok: true });
      assert.equal((await endOf(again)).status, 'success');
      assert.equal(fx.posts(), before.posts + 1);
    } catch (e) {
      await diag(runs, runId);
      throw e;
    } finally {
      fx.knobs.lookupDownOnApply = false;
      fx.knobs.lookupDown = false;
      fx.records.unshift(...kept.slice(0, -1));
    }
  });

  it('접수가 확인된 오늘 신청이 목록에 없으면 새로 신청하지 않고 cert.earlier_unconfirmed로 끝난다', async () => {
    const inputs = { ...INPUTS['H-08'], purpose: '건강보험·국민연금공단제출용' };
    const runId = start(runs, 'H-08', inputs);
    const kept: typeof fx.records = [];
    try {
      assert.deepEqual(runs.answer(approval(await gateFor(runId))), { ok: true });
      assert.equal((await endOf(runId)).status, 'success');
      db.prepare('UPDATE irreversible_log SET portal_at = ?, armed_at = ? WHERE run_id = ?').run(...Array(2).fill(new Date(Date.now() - 90_000).toISOString()), runId);
      kept.push(...fx.records.splice(0));
      const before = now();
      const again = start(runs, 'H-08', inputs);
      const end = await endOf(again);
      assert.deepEqual([end.status, end.code], ['failed', 'cert.earlier_unconfirmed']);
      noApply(again, before);
      assert.equal(row(runId)!.state, 'committed');
    } catch (e) {
      await diag(runs, runId);
      throw e;
    } finally {
      fx.records.unshift(...kept);
    }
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

  it('실행 이력: 민원증명 입력 요약(선택값만, 컬럼 키로 봉인)이 이력에 서류 id·원장·접수번호와 같이 나온다', () => {
    const cipher = new ColumnCipher(new Uint8Array(randomBytes(32)));
    const row0 = runHistory(db, cipher, 200).find((r) => r.playbookId === ID('H-03') && r.ledger === 'committed')!;
    assert.ok(row0);
    recordCertInputs(db, cipher, row0.runId, { certDoc: '사업자등록증명', certLanguage: '한글', ...INPUTS['H-03'] });
    const row = runHistory(db, cipher, 200).find((r) => r.runId === row0.runId)!;
    assert.deepEqual(row.certInputs, { certDoc: '사업자등록증명', certLanguage: '한글', ...INPUTS['H-03'] });
    assert.equal(row.approvalNo, fx.records.find((r) => r.doc === 'H-03')!.receiptNo);
    assert.deepEqual([row.counterpartyId, row.supply, row.tax], [null, null, null]);
    assert.equal(runHistory(db, new ColumnCipher(new Uint8Array(randomBytes(32))), 200).find((r) => r.runId === row0.runId)!.certInputs, null);
    recordCertInputs(db, cipher, row0.runId, { 'bad key': 'x' });
    assert.ok(runHistory(db, cipher, 200).find((r) => r.runId === row0.runId)!.certInputs);
  });

  it('입력·프로필·서류 검사: 브라우저를 열기 전에 사람 말로 옮길 수 있는 코드로 거절한다', () => {
    let n = 0;
    const refuse = (p: Partial<CertStartParams>, code: string, r = runs) => {
      assert.throws(() => r.startCert({ runId: `bad-${++n}`, playbookId: ID('H-03'), inputs: INPUTS['H-03'], ...p } as CertStartParams), (e: unknown) => e instanceof RunEnd && e.code === code, code);
    };
    refuse({ inputs: { submitTo: '금융기관' } }, 'input.missing');
    refuse({ inputs: { ...INPUTS['H-03'], purpose: '아무 용도' } }, 'cert.input_invalid');
    refuse({ inputs: { ...INPUTS['H-03'], purpose: '대출용‮' } }, 'cert.input_invalid');
    refuse({ inputs: { ...INPUTS['H-03'], rrn: '900101-1234567' } }, 'cert.input_unknown');
    refuse({ inputs: { ...INPUTS['H-03'], certDoc: '납세증명서' } }, 'cert.input_invalid');
    refuse({ playbookId: ID('H-08'), inputs: { purpose: '대출용', submitTo: '금융기관' } }, 'input.missing');
    refuse({ playbookId: 'fixture.cert.nope' }, 'package.not_loaded');
    refuse({ playbookId: 'Hometax/../x' }, 'package.not_loaded');
    refuse({ runId: 'bad id' }, 'bad_run_id');
    refuse({}, 'package.not_loaded', svc({ engine: 'h01' }));
    refuse({}, 'package.not_loaded', svc({ certSource: undefined }));
    assert.deepEqual(certInputs({ a: { type: 'enum', values: ['x'], required: true } }, { a: ' x ' }), { ok: true, inputs: { a: 'x' } });
    assert.deepEqual(certInputs({ a: { type: 'counterparty', required: true } }, {}), { ok: false, code: 'cert.input_invalid', field: 'a' });
    assert.equal(runs.activeRunId, null);
  });
});
