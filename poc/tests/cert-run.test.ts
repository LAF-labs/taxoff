import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  BizVerifier, certInputs, connectRunBrowser, recordCertInputs, runHistory, DataService, fixturePortal, gateSelfCheck, RunEnd, RunService,
  type CertStartParams, type GatePortMessage, type GateRequest, type IrPackage, type LocalApproval, type RunEvent, type RunServiceDeps,
} from '@sax/engine';
import { fixtureOriginGrant, type PdfPort } from '@sax/engine/core';
import { parseRecording } from '@sax/engine/record';
import { ColumnCipher, FileCipher, openDatabase, type Db } from '@sax/db';
import { Egress } from '@sax/net';
import { FileEventLog } from '@sax/platform';
import type { Page } from 'playwright-core';
import { CERT_DOC_NAME, certPaperText, kstStamp, LOOKUP_MENU, startCertFixture, type CertFixture, type CertRecord } from './cert-fixture.ts';
import { CERT_PRODUCT_IDS, fixtureCertId, loadCertFixtures, type CertCode } from './cert-fixture-package.ts';
import { startHarness, testPolicy, type Harness } from './harness.ts';

const SUPPLIER = { bizNo: '1234567891', name: '가나다컴퍼니' };
const ID = (c: CertCode) => fixtureCertId(CERT_PRODUCT_IDS[c]);

const INPUTS: Readonly<Record<CertCode, Record<string, string>>> = {
  'H-03': { purpose: '금융기관제출용', submitTo: '금융기관', rrnDisclosure: '비공개' },
  'H-04': { purpose: '금융기관 제출', submitTo: '금융기관' },
  'H-08': { purpose: '대출용', submitTo: '금융기관', periodStartYear: '2025', periodStartHalf: '1기', periodEndYear: '2025', periodEndHalf: '2기' },
  'H-09': { purpose: '입찰, 계약용', submitTo: '관공서', fiscalYear: '2024' },
  'H-32': { purpose: '금융기관제출용', submitTo: '금융기관' },
};
const CARD: Readonly<Record<CertCode, [string, string, string, string]>> = {
  'H-03': [CERT_DOC_NAME['H-03'], '금융기관제출용', '금융기관', '비공개'],
  'H-04': [CERT_DOC_NAME['H-04'], '금융기관 제출', '금융기관', '공개안함'],
  'H-08': [CERT_DOC_NAME['H-08'], '대출용', '금융기관', '비공개'],
  'H-09': [CERT_DOC_NAME['H-09'], '입찰, 계약용', '관공서', '비공개'],
  'H-32': [CERT_DOC_NAME['H-32'], '금융기관제출용', '금융기관', '비공개'],
};

describe('민원증명 제품 실행(run.startCert, 가짜 민원증명 페이지)', () => {
  let fx: CertFixture;
  let h: Harness;
  let page: Page | null = null;
  let dir: string;
  let db: Db;
  let data: DataService;
  let pkgs: Map<string, IrPackage>;
  const log = new FileEventLog(null, 'engine');
  const events: RunEvent[] = [];
  const gateMsgs: GatePortMessage[] = [];
  const listsAtGate = new Map<string, number>();
  const traces = new Map<string, string[]>();
  const ledgerKey = new Uint8Array(randomBytes(32));
  let n = 0;
  let runs: RunService;
  const pdfCalls: string[] = [];
  /** 부탁한 것과 달라 문서함에 따로 둔 증명서. */
  const others: Array<{ docType: string; about: string }> = [];
  const papers = { readable: true };

  // 실행 브라우저는 하나를 같이 쓴다. 여는 중에 다른 실행이 부르면 같은 열기를 기다린다
  // (두 번 열면 금고가 두 번째 launch를 거부해 그 실행이 engine.error로 끝난다).
  let opening: Promise<Page> | null = null;
  const openPage = (): Promise<Page> => {
    if (page && !page.isClosed()) return Promise.resolve(page);
    opening ??= connectRunBrowser(h.client).then((b) => (page = b.page)).finally(() => (opening = null));
    return opening;
  };

  const svc = (over: Partial<RunServiceDeps> = {}) => {
    const r = new RunService({
      db, data, ledgerKey, portal: { ...fixturePortal(fx.origin), verify: { ...fixturePortal(fx.origin).verify, maxMs: 20_000 } }, log, engine: 'ir',
      page: openPage,
      postGate: (m) => {
        gateMsgs.push(m);
        if (m.t === 'gate.request') listsAtGate.set(m.req.runId, fx.lists());
      },
      trace: (runId, e) => traces.set(runId, [...(traces.get(runId) ?? []), `${e.name}:${e.stepId}${e.code ? `:${e.code}` : ''}`]),
      certSource: (id) => {
        const ir = pkgs.get(id);
        return ir ? { ok: true, ir } : { ok: false, code: 'cert.unknown_doc' };
      },
      certPaper: {
        text: async () => (papers.readable ? certPaperText(fx.records.find((x) => x.receiptNo === fx.prints.at(-1))!, SUPPLIER) : null),
        keep: async (_fileId, o) => (others.push(o), true),
      },
      ...over,
    });
    r.on('event', (e: RunEvent) => events.push(e));
    return r;
  };

  const next = <T>(pred: () => T | undefined, ms = 30_000): Promise<T> =>
    new Promise((resolve, reject) => {
      const until = Date.now() + ms;
      const tick = () => {
        const v = pred();
        if (v !== undefined) return resolve(v);
        if (Date.now() > until) return reject(new Error('timeout'));
        setTimeout(tick, 50);
      };
      tick();
    });
  const gateFor = (runId: string, nth = 0) => next(() => (gateMsgs.filter((m) => m.t === 'gate.request' && m.req.runId === runId)[nth] as { req: GateRequest } | undefined)?.req, nth > 0 ? 60_000 : 30_000);
  const endOf = (runId: string) => next(() => events.find((e) => e.runId === runId && e.type === 'end') as Extract<RunEvent, { type: 'end' }> | undefined, 60_000);
  const approval = (req: GateRequest): LocalApproval => ({
    v: 2, runId: req.runId, gateStepId: req.gateStepId, reqId: req.reqId, approvalNonce: req.approvalNonce, actionHash: req.actionHash, exp: Date.now() + 120_000, presence: 'click', mac: 'not-verified-in-phase1',
  });
  const card = (req: GateRequest) => Object.fromEntries(req.fields.map((f) => [f.fieldKey, f.value]));
  const start = (r: RunService, c: CertCode, inputs: Record<string, string> = INPUTS[c], over: Partial<CertStartParams> = {}) => {
    const runId = `cert-${++n}`;
    r.startCert({ runId, playbookId: ID(c), inputs, ...over });
    return runId;
  };

  before(async () => {
    fx = await startCertFixture({ supplier: SUPPLIER });
    h = await startHarness({ policy: testPolicy({ humanOnlyPages: [{ host: '127.0.0.1', pathPrefix: '/nlogin' }] }) });
    const loaded = loadCertFixtures(fx.origin);
    const p = fixturePortal(fx.origin);
    const pdf: PdfPort = {
      print: async (r) => (pdfCalls.push(`print ${r.stepId}`), { ok: true, fileId: 'b'.repeat(32) }),
      original: async (r) => (pdfCalls.push(`original ${r.stepId}`), { ok: true, fileId: 'c'.repeat(32) }),
      armDownload: async () => ({ armed: true }),
      awaitDownload: async () => ({ ok: true, fileId: 'b'.repeat(32) }),
      disarmDownload: async () => {},
      store: async () => ({ ok: true, documentId: 'doc-cert' }),
    };
    pkgs = new Map([...loaded.docs].map(([id, pkg]) => [id, {
      pkg, lookupPackages: loaded.lookups, fixtureGrant: fixtureOriginGrant(pkg), pdf,
      verifyTiming: { minElapsedMs: p.verify.minElapsedMs, lookups: p.verify.lookups, maxMs: p.verify.maxMs },
      judge: { decide: async () => ({ outcome: 'no_visible_error', confidence: 1, raw: {}, usage: { input_tokens: 0, output_tokens: 0 }, refusals: [], rule: 3, provider: 'openai', model: 'fixture', l0Only: true, injectionHit: false, shadow: [] }) as never },
    } satisfies IrPackage]));
    dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sax-cert-run-'));
    db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
    data = new DataService(db, new BizVerifier(new Egress()), new FileCipher(new Uint8Array(32)));
    data.profiles.upsert({ kind: 'business', displayName: SUPPLIER.name, bizNo: SUPPLIER.bizNo, corpNo: null, repName: '김가나', bizType: null, bizItem: null, address: null, email: null, signMethod: 'simple_auth' });
    runs = svc();
    // Windows 러너에서 처음 Chrome을 띄우는 데 30초를 넘긴 적이 있다. 첫 서류 시험의 승인 대기(30초)에 넣지 않고 여기서 연다.
    const t0 = Date.now();
    await openPage();
    console.log(`실행 브라우저 열기 ${Date.now() - t0}ms`);
  });

  after(async () => {
    const id = runs?.activeRunId;
    if (id) {
      try {
        runs.stop(id);
      } catch { /* 커밋 구간 */ }
      await endOf(id).catch(() => {});
    }
    await page?.context().browser()?.close().catch(() => {});
    await h?.close();
    await fx?.close();
    db?.close();
    if (dir) await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const diag = async (r: RunService, runId: string) => {
    console.error(runId, JSON.stringify({ events: events.filter((x) => x.runId === runId), journal: r.inspect(runId).journal, steps: traces.get(runId), vault: h.log.lines.slice(-30) }));
    try {
      r.stop(runId);
    } catch { /* 커밋 구간 */ }
    await endOf(runId).catch(() => {});
  };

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
    const runId = `cert-${++n}`;
    r.startCert({ runId, playbookId: ID('H-03'), inputs: { ...INPUTS['H-03'], purpose: '대출용' } });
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

  const row = (runId: string) => db.prepare('SELECT state, reason, verify_ref FROM irreversible_log WHERE run_id = ?').get(runId) as { state: string; reason: string | null; verify_ref: string | null } | undefined;
  /** 신청 화면에 가지 않고, 승인 카드도 접수도 없이 끝났다. */
  const noApply = (runId: string, before: { posts: number; gates: number }) => {
    assert.equal(fx.posts(), before.posts, '신청하지 않는다');
    assert.equal(gateMsgs.length, before.gates, '승인 카드 없음');
    assert.equal(row(runId), undefined);
    assert.ok(!(traces.get(runId) ?? []).some((t) => t.startsWith('step.started:s10g')), '신청 화면으로 가지 않는다');
  };
  /** 사장님이 홈택스에서 직접 낸 신청. */
  const byHand = (doc: CertCode, values: Record<string, string> = {}, o: Partial<CertRecord> = {}): CertRecord => {
    const rec = { doc, docName: CERT_DOC_NAME[doc], receiptNo: `2026-90${String(fx.records.length).padStart(4, '0')}`, receivedAt: kstStamp(), values, printed: 0, ...o };
    fx.records.push(rec);
    return rec;
  };
  const now = () => ({ posts: fx.posts(), gates: gateMsgs.length });
  const patient = (maxMs: number) => svc({ portal: { ...fixturePortal(fx.origin), verify: { ...fixturePortal(fx.origin).verify, maxMs } } });
  const listTabs = () => page!.context().pages().filter((p) => p !== page && p.url().includes(LOOKUP_MENU)).length;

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

  it('결과를 못 본 신청이 다 읽은 목록에 두 번 잇달아 없으면 원장을 not_committed로 정리하고 새로 신청한다. 목록을 못 읽으면 그대로 막는다', async () => {
    const inputs = { ...INPUTS['H-08'], purpose: '여권또는비자신청용' };
    const runId = start(runs, 'H-08', inputs);
    const kept: typeof fx.records = [];
    try {
      const req = await gateFor(runId);
      fx.knobs.lookupDownOnApply = true;
      assert.deepEqual(runs.answer(approval(req)), { ok: true });
      assert.equal((await endOf(runId)).status, 'in_doubt');
      db.prepare('UPDATE irreversible_log SET armed_at = ? WHERE run_id = ?').run(new Date(Date.now() - 90_000).toISOString(), runId);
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
      assert.equal(listsAtGate.get(again)! - lists, 2, '없는 것을 두 번 확인한다');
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
      db.prepare('UPDATE irreversible_log SET armed_at = ? WHERE run_id = ?').run(new Date(Date.now() - 90_000).toISOString(), runId);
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
    const runId = `cert-${++n}`;
    runs.startCert({ runId, playbookId: ID('H-08'), inputs });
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
      assert.equal(listTabs(), 0);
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
      await page!.close();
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
