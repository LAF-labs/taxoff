import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before } from 'node:test';
import {
  BizVerifier, connectRunBrowser, DataService, fixturePortal, RunService,
  type CertStartParams, type GatePortMessage, type GateRequest, type IrPackage, type LocalApproval, type RunEvent, type RunServiceDeps,
} from '@sax/engine';
import { fixtureOriginGrant, type PdfPort } from '@sax/engine/core';
import { FileCipher, openDatabase, type Db } from '@sax/db';
import { Egress } from '@sax/net';
import { FileEventLog } from '@sax/platform';
import type { Page } from 'playwright-core';
import { CERT_DOC_NAME, certPaperText, kstStamp, LOOKUP_MENU, startCertFixture, type CertFixture, type CertRecord } from './cert-fixture.ts';
import { CERT_PRODUCT_IDS, fixtureCertId, loadCertFixtures, type CertCode } from './cert-fixture-package.ts';
import { clearOfMidnight } from './day-end.ts';
import { startHarness, stopLeftover, testPolicy, type Harness } from './harness.ts';

export const SUPPLIER = { bizNo: '1234567891', name: '가나다컴퍼니' };
export const ID = (c: CertCode) => fixtureCertId(CERT_PRODUCT_IDS[c]);

export const INPUTS: Readonly<Record<CertCode, Record<string, string>>> = {
  'H-03': { purpose: '금융기관제출용', submitTo: '금융기관', rrnDisclosure: '비공개' },
  'H-04': { purpose: '금융기관 제출', submitTo: '금융기관' },
  'H-08': { purpose: '대출용', submitTo: '금융기관', periodStartYear: '2025', periodStartHalf: '1기', periodEndYear: '2025', periodEndHalf: '2기' },
  'H-09': { purpose: '입찰, 계약용', submitTo: '관공서', fiscalYear: '2024' },
  'H-32': { purpose: '금융기관제출용', submitTo: '금융기관' },
};
/** 가짜 민원증명 페이지, 실행 브라우저, 원장을 하나씩 띄우고 그 위에서 run.startCert를 돌린다. describe 안에서 부르고, live()는 before 뒤에 쓴다. */
export function certRuns() {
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
  const others: Array<{ docType: string }> = [];
  const papers = { readable: true };

  let onlyLaunch: Promise<Page> | null = null;
  const sharedPage = (): Promise<Page> => {
    if (page && !page.isClosed()) return Promise.resolve(page);
    onlyLaunch ??= connectRunBrowser(h.client).then((b) => (page = b.page)).finally(() => (onlyLaunch = null));
    return onlyLaunch;
  };
  const openBrowserBeforeFirstApprovalWait = async () => {
    const t0 = Date.now();
    await sharedPage();
    console.log(`실행 브라우저 열기 ${Date.now() - t0}ms`);
  };

  const services: RunService[] = [];
  const svc = (over: Partial<RunServiceDeps> = {}) => {
    const r = new RunService({
      db, data, ledgerKey, portal: fixturePortal(fx.origin), log, engine: 'ir',
      page: sharedPage,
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
    services.push(r);
    return r;
  };

  const next = <T>(pred: () => T | undefined, ms = 60_000): Promise<T> =>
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
    await clearOfMidnight(360_000);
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
    await openBrowserBeforeFirstApprovalWait();
  });

  afterEach(async () => {
    for (const r of services) await stopLeftover(r);
  });

  after(async () => {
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

  const docTypeOf = (c: CertCode) => pkgs.get(ID(c))!.pkg.files.playbook.steps.flatMap((x) => (x.type === 'save_pdf' ? [x.docType] : []))[0]!;
  const live = () => ({ fx, h, dir, db, data, pkgs, runs });
  return { live, svc, start, next, gateFor, endOf, approval, card, diag, row, noApply, byHand, now, patient, listTabs, docTypeOf, page: () => page!, events, gateMsgs, listsAtGate, traces, pdfCalls, others, papers };
}
