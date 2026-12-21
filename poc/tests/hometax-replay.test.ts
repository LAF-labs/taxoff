import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { BizVerifier, connectRunBrowser, DataService, fixturePortal, RunService, type GatePortMessage, type GateRequest, type IrPackage, type RunEvent } from '@sax/engine';
import { fixtureOriginGrant, type PackageFiles, type PdfPort } from '@sax/engine/core';
import { parseRecording, RECORD_PLACEHOLDER, type Recording } from '@sax/engine/record';
import { FileCipher, openDatabase, type Db } from '@sax/db';
import { Egress } from '@sax/net';
import { FileEventLog } from '@sax/platform';
import type { Page } from 'playwright-core';
import { startCertFixture, type CertFixture } from './cert-fixture.ts';
import { CERT_PRODUCT_IDS, fixtureCertId, loadCertFixtures } from './cert-fixture-package.ts';
import { startHarness, type Harness } from './harness.ts';
import { isFieldAct, startReplay } from './hometax-replay.ts';

const OWNER = { bizNo: '2208139938', name: '나의상호', repName: '홍길동' };
const H08 = fixtureCertId(CERT_PRODUCT_IDS['H-08']);
const INPUTS = { purpose: '대출용', submitTo: '금융기관', periodStartYear: '2025', periodStartHalf: '1기', periodEndYear: '2025', periodEndHalf: '2기' };
const PDF: PdfPort = {
  print: async () => ({ ok: true, fileId: 'b'.repeat(32) }),
  original: async () => ({ ok: true, fileId: 'c'.repeat(32) }),
  armDownload: async () => ({ armed: true }),
  awaitDownload: async () => ({ ok: true, fileId: 'b'.repeat(32) }),
  disarmDownload: async () => {},
  store: async () => ({ ok: true, documentId: 'doc-cert' }),
};

describe('녹화 재생 가짜 홈택스(ADR-096): 가짜 민원증명 실행을 녹화하고 그 녹화로 다시 돌린다', () => {
  let fx: CertFixture;
  let h: Harness;
  let page: Page | null = null;
  let dir: string;
  let db: Db;
  let data: DataService;
  let recording: Recording;
  const events: RunEvent[] = [];
  const gateMsgs: GatePortMessage[] = [];
  let n = 0;

  const next = <T>(pred: () => T | undefined, ms: number): Promise<T> =>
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

  const runH08 = async (origin: string, o: { record?: string; mutate?: (f: PackageFiles) => void } = {}) => {
    const loaded = loadCertFixtures(origin, o.mutate ? { mutate: o.mutate } : {});
    const p = fixturePortal(origin);
    const pkgs = new Map([...loaded.docs].map(([id, pkg]) => [id, {
      pkg, lookupPackages: loaded.lookups, fixtureGrant: fixtureOriginGrant(pkg), pdf: PDF,
      verifyTiming: { minElapsedMs: p.verify.minElapsedMs, lookups: p.verify.lookups, maxMs: 20_000 },
      judge: { decide: async () => ({ outcome: 'no_visible_error', confidence: 1, raw: {}, usage: { input_tokens: 0, output_tokens: 0 }, refusals: [], rule: 3, provider: 'openai', model: 'fixture', l0Only: true, injectionHit: false, shadow: [] }) as never },
    } satisfies IrPackage]));
    const runs = new RunService({
      db, data, ledgerKey: new Uint8Array(randomBytes(32)), portal: { ...p, verify: { ...p.verify, maxMs: 20_000 } }, log: new FileEventLog(null, 'engine'), engine: 'ir',
      page: async () => (page && !page.isClosed() ? page : (page = (await connectRunBrowser(h.client)).page)),
      postGate: (m) => gateMsgs.push(m),
      certSource: (id) => {
        const ir = pkgs.get(id);
        return ir ? { ok: true, ir } : { ok: false, code: 'cert.unknown_doc' };
      },
      ...(o.record ? { record: { dir: o.record, app: null } } : {}),
    });
    runs.on('event', (e: RunEvent) => events.push(e));
    const runId = `replay-${++n}`;
    runs.startCert({ runId, playbookId: H08, inputs: INPUTS });
    const ended = () => events.find((e) => e.runId === runId && e.type === 'end') as Extract<RunEvent, { type: 'end' }> | undefined;
    const req = await next(() => (gateMsgs.find((m) => m.t === 'gate.request' && m.req.runId === runId) as { req: GateRequest } | undefined)?.req, 60_000);
    assert.deepEqual(runs.answer({ v: 2, runId, gateStepId: req.gateStepId, reqId: req.reqId, approvalNonce: req.approvalNonce, actionHash: req.actionHash, exp: Date.now() + 120_000, presence: 'click', mac: 'x' }), { ok: true });
    return next(ended, 120_000);
  };

  before(async () => {
    fx = await startCertFixture({ supplier: { bizNo: OWNER.bizNo, name: OWNER.name } });
    h = await startHarness();
    dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sax-replay-'));
    db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
    data = new DataService(db, new BizVerifier(new Egress()), new FileCipher(new Uint8Array(32)));
    data.profiles.upsert({ kind: 'business', displayName: OWNER.name, bizNo: OWNER.bizNo, corpNo: null, repName: OWNER.repName, bizType: null, bizItem: null, address: null, email: null, signMethod: 'simple_auth' });
  });

  after(async () => {
    await page?.context().browser()?.close().catch(() => {});
    await h?.close();
    await fx?.close();
    db?.close();
    if (dir) await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('녹화: 가짜 홈택스 H-08 실행의 모든 창·동작이 남고 사장님 상호·번호는 자리값으로 바뀐다', async () => {
    const out = path.join(dir, 'recordings');
    const end = await runH08(fx.origin, { record: out });
    assert.equal(end.status, 'success');
    const text = await fs.readFile(path.join(out, `${end.runId}.jsonl`), 'utf8');
    recording = parseRecording(text);
    assert.equal(recording.head.flow, H08);
    const buttons = recording.events.flatMap((e) => (e.k === 'act' && !isFieldAct(e) ? [`${e.p} ${e.label}`] : []));
    assert.deepEqual(buttons, ['p1 선택됨', 'p1 조회', 'p0 신청하기', 'p2 선택됨', 'p2 조회', 'p0 출력', 'p0 예'], '신청 전·후 발급 확인 조회, 신청, 출력, 예를 한 번씩');
    for (const v of [OWNER.name, OWNER.bizNo, '220-81-39938']) assert.ok(!text.includes(v), `녹화에 사장님 값 ${v}가 없다`);
    assert.ok(text.includes(RECORD_PLACEHOLDER.name) && text.includes('123-45-67891'), '그 자리에 자리값');
    data.profiles.upsert({ kind: 'business', displayName: RECORD_PLACEHOLDER.name, bizNo: RECORD_PLACEHOLDER.bizNo, corpNo: null, repName: RECORD_PLACEHOLDER.repName, bizType: null, bizItem: null, address: null, email: null, signMethod: 'simple_auth' });
  });

  it('재생: 같은 패키지는 녹화대로 끝까지 간다(어긋남 없음, 녹화의 단추를 모두 누름)', async () => {
    const replay = await startReplay(recording, { from: 0 });
    try {
      const end = await runH08(replay.origin);
      assert.deepEqual(replay.violations, []);
      assert.equal(end.status, 'success');
      assert.deepEqual(replay.unreached(), []);
      assert.deepEqual(replay.unopened(), []);
    } finally {
      await replay.close();
    }
  });

  it('재생: 녹화와 다른 단추(위변조 경고에서 「아니요」)를 누르는 패키지는 그 자리에서 어긋남으로 걸린다', async () => {
    const replay = await startReplay(recording, { from: 0 });
    try {
      await runH08(replay.origin, {
        mutate: (f) => {
          const e = f.selectors.entries['hometax.cert.result.warn.yes'.replace(/^hometax\./, 'fixture.')] ?? f.selectors.entries['hometax.cert.result.warn.yes'];
          assert.ok(e, '경고 「예」 셀렉터');
          e.candidates = [{ kind: 'css', value: '#mf_txppWframe_UTECAAP0A024_wframe_btn_no' }];
          e.namePattern = '^아니요$';
        },
      });
      assert.equal(replay.violations.length, 1, replay.violations.join('\n'));
      assert.match(replay.violations[0]!, /녹화에 없는 동작 click input\[button\]#mf_txppWframe_UTECAAP0A024_wframe_btn_no 「아니요」 \(녹화의 다음 동작: click input\[button\]#mf_txppWframe_UTECAAP0A024_wframe_btn_yes 「예」\)/);
      assert.deepEqual(replay.unreached(), ['p0: click input[button]#mf_txppWframe_UTECAAP0A024_wframe_btn_yes 「예」']);
      assert.deepEqual(replay.unopened(), ['p3 /serp/clipreport.do'], '「예」를 안 눌렀으니 원본 뷰어도 안 열렸다');
    } finally {
      await replay.close();
    }
  });
});
