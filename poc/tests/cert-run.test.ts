import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { before, describe, it } from 'node:test';
import { certInputs, gateSelfCheck, recordCertInputs, RunEnd, runHistory, type CertStartParams, type DataService, type IrPackage, type RunService } from '@sax/engine';
import { ColumnCipher, type Db } from '@sax/db';
import { CERT_DOC_NAME, type CertFixture } from './cert-fixture.ts';
import type { CertCode } from './cert-fixture-package.ts';
import { certRuns, ID, INPUTS } from './cert-run-setup.ts';
import { pastDoc } from '../apps/desktop/src/run-history.ts';

const CARD: Readonly<Record<CertCode, [string, string, string, string]>> = {
  'H-03': [CERT_DOC_NAME['H-03'], '금융기관제출용', '금융기관', '비공개'],
  'H-04': [CERT_DOC_NAME['H-04'], '금융기관 제출', '금융기관', '공개안함'],
  'H-08': [CERT_DOC_NAME['H-08'], '대출용', '금융기관', '비공개'],
  'H-09': [CERT_DOC_NAME['H-09'], '입찰, 계약용', '관공서', '비공개'],
  'H-32': [CERT_DOC_NAME['H-32'], '금융기관제출용', '금융기관', '비공개'],
};
describe('민원증명 제품 실행(run.startCert, 가짜 민원증명 페이지)', () => {
  const t = certRuns();
  const { svc, start, next, gateFor, endOf, approval, card, diag, row, noApply, now, events, gateMsgs, pdfCalls } = t;
  let fx: CertFixture;
  let db: Db;
  let data: DataService;
  let pkgs: Map<string, IrPackage>;
  let runs: RunService;
  before(() => {
    ({ fx, db, data, pkgs, runs } = t.live());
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


  it('승인한 뒤 신청 직전에 읽는 목록이 한 번 실패하면 다시 읽고 한 번만 신청한다', async () => {
    const runId = start(runs, 'H-08', { ...INPUTS['H-08'], purpose: '신용카드발급용' });
    try {
      const req = await gateFor(runId);
      const [lists, posts] = [fx.lists(), fx.posts()];
      fx.knobs.lookupDown = true;
      assert.deepEqual(runs.answer(approval(req)), { ok: true });
      await next(() => (fx.lists() > lists ? true : undefined));
      fx.knobs.lookupDown = false;
      const end = await endOf(runId);
      assert.deepEqual([end.status, fx.posts()], ['success', posts + 1]);
    } catch (e) {
      await diag(runs, runId);
      throw e;
    } finally {
      fx.knobs.lookupDown = false;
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

  it('앱을 다시 켠 뒤 활동 기록: 엔진 이력의 증명서 실행을 플레이북으로 좁혀 읽고, 줄마다 원장과 끝 코드에 맞는 말이 나온다', () => {
    const cipher = new ColumnCipher(new Uint8Array(randomBytes(32)));
    const all = runHistory(db, cipher, 200);
    const only = runHistory(db, cipher, 200, false, false, [ID('H-03')]);
    assert.deepEqual(only.map((r) => r.runId), all.filter((r) => r.playbookId === ID('H-03')).map((r) => r.runId));
    assert.ok(only.length > 0);
    const kinds = new Map<string, number>();
    for (const r of all) {
      const d = pastDoc({ ...r, playbookId: 'hometax.cert.biz_registration' });
      if (!d) continue;
      kinds.set(d.kind, (kinds.get(d.kind) ?? 0) + 1);
      assert.equal(d.kind === 'issued', r.documentId !== null, r.runId);
      if (r.documentId !== null) continue;
      if (r.code === 'portal.personal_login_required') assert.deepEqual([d.kind, d.note], ['not_issued', '홈택스에서 발급할 수 없대요. 개인사업자는 대표자 개인 인증서로 받아야 해요.'], r.runId);
      else if (r.ledger === 'not_committed') assert.equal(d.kind, 'not_issued', r.runId);
      else if (r.ledger === 'committed') assert.deepEqual([d.kind, d.note], ['applied', null], r.runId);
      else if (r.ledger !== null) assert.deepEqual([d.kind, d.note], ['unsure', '증명서를 받지 못했어요.'], r.runId);
    }
    console.log(`  past doc kinds: ${[...kinds].map(([k, n]) => `${k} ${n}`).join(', ')}`);
    assert.ok((kinds.get('applied') ?? 0) > 0, '이 모둠은 PDF 저장을 흉내만 내서 신청이 나간 실행은 신청함으로 나온다(플레이북 이름은 가짜 포털 것이라 제품 이름으로 바꿔 넣는다)');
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
