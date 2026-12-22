import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BizVerifier, connectRunBrowser, DataService, fixturePortal, RunService, type GatePortMessage, type GateRequest, type IrPackage, type RunEvent } from '@sax/engine';
import { fixtureOriginGrant, type PackageFiles, type PdfPort } from '@sax/engine/core';
import { FileCipher, openDatabase, type Db } from '@sax/db';
import { Egress } from '@sax/net';
import { FileEventLog } from '@sax/platform';
import type { Page } from 'playwright-core';
import { fixtureCertId, loadCertFixtures } from './cert-fixture-package.ts';
import { clearOfMidnight } from './day-end.ts';
import { startHarness, type Harness } from './harness.ts';

const VIEWER_WAIT_MS = 15_000;
/** 재생에는 사람이 없다. 손을 기다리는 실행은 녹화 길을 벗어난 것이니 곧 끝낸다. */
const HANDOFF_CAP_MS = 3_000;
const GATE_WAIT_MS = 90_000;
const END_WAIT_MS = 180_000;
const STOP_WAIT_MS = 30_000;

async function openedViewer(run: Page | null): Promise<Page | undefined> {
  if (!run || run.isClosed()) return undefined;
  const others = run.context().pages().filter((p) => p !== run && !p.isClosed());
  const openers = await Promise.all(others.map((p) => p.opener().catch(() => null)));
  return others.filter((_, i) => openers[i] === run).at(-1);
}

const pdfFromViewerOf = (run: () => Page | null): PdfPort => ({
  print: async () => ({ ok: true, fileId: 'b'.repeat(32) }),
  original: async () => {
    const until = Date.now() + VIEWER_WAIT_MS;
    for (;;) {
      const v = await openedViewer(run());
      if (v) {
        const loaded = await v.waitForURL(/^https?:/, { waitUntil: 'domcontentloaded', timeout: Math.max(1_000, until - Date.now()) }).then(() => true, () => false);
        await v.close();
        return loaded ? { ok: true, fileId: 'c'.repeat(32) } : { ok: false, reason: 'viewer_failed' };
      }
      if (Date.now() >= until) return { ok: false, reason: 'viewer_not_found' };
      await new Promise((r) => setTimeout(r, 200));
    }
  },
  armDownload: async () => ({ armed: true }),
  awaitDownload: async () => ({ ok: true, fileId: 'b'.repeat(32) }),
  disarmDownload: async () => {},
  store: async () => ({ ok: true, documentId: 'doc-cert' }),
});

export type RunEnded = Extract<RunEvent, { type: 'end' }>;

export interface CertRun {
  origin: string;
  /** 홈택스 제품 id(hometax.cert.*). */
  productId: string;
  inputs: Record<string, unknown>;
  /** true면 지금 만든 실제 패키지(재생용), 아니면 손으로 짠 가짜 홈택스 짝 패키지. */
  replay?: boolean;
  /** replay일 때 패키지를 읽을 폴더(기본: 저장소 packages/engine/playbooks). */
  packagesDir?: string;
  record?: string;
  mutate?: (f: PackageFiles) => void;
}

export interface CertRunner {
  profile(p: { bizNo: string; name: string; repName: string }): void;
  /** 증명 실행 하나를 끝까지 돌린다. 승인 카드가 오면 바로 승인한다. */
  run(o: CertRun): Promise<RunEnded>;
  close(): Promise<void>;
}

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

/** 실행 브라우저(가짜 금고 + Chromium)와 장부 하나로 증명 실행을 여러 번 돌린다. */
export async function startCertRunner(): Promise<CertRunner> {
  await clearOfMidnight(180_000);
  const h: Harness = await startHarness();
  const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sax-cert-runner-'));
  const db: Db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
  const data = new DataService(db, new BizVerifier(new Egress()), new FileCipher(new Uint8Array(32)));
  let page: Page | null = null;
  let n = 0;
  const events: RunEvent[] = [];
  const gateMsgs: GatePortMessage[] = [];
  const pdf = pdfFromViewerOf(() => page);
  return {
    profile: (p) => void data.profiles.upsert({ kind: 'business', displayName: p.name, bizNo: p.bizNo, corpNo: null, repName: p.repName, bizType: null, bizItem: null, address: null, email: null, signMethod: 'simple_auth' }),
    run: async (o) => {
      const loaded = loadCertFixtures(o.origin, { ...(o.mutate ? { mutate: o.mutate } : {}), ...(o.replay ? { replay: true } : {}), ...(o.packagesDir ? { packagesDir: o.packagesDir } : {}) });
      const portal = fixturePortal(o.origin);
      const pkgs = new Map([...loaded.docs].map(([id, pkg]) => [id, {
        pkg, lookupPackages: loaded.lookups, fixtureGrant: fixtureOriginGrant(pkg), pdf,
        verifyTiming: { minElapsedMs: portal.verify.minElapsedMs, lookups: portal.verify.lookups, maxMs: 20_000 },
        judge: { decide: async () => ({ outcome: 'no_visible_error', confidence: 1, raw: {}, usage: { input_tokens: 0, output_tokens: 0 }, refusals: [], rule: 3, provider: 'openai', model: 'fixture', l0Only: true, injectionHit: false, shadow: [] }) as never },
      } satisfies IrPackage]));
      const runId = `cert-runner-${++n}`;
      let last = '';
      const runs = new RunService({
        db, data, handoffCapMs: HANDOFF_CAP_MS,
        trace: (id, e) => {
          if (id === runId) last = `${e.stepId} ${e.name}${e.code ? ` ${e.code}` : ''}`;
        }, ledgerKey: new Uint8Array(randomBytes(32)), portal: { ...portal, verify: { ...portal.verify, maxMs: 20_000 } }, log: new FileEventLog(null, 'engine'), engine: 'ir',
        page: async () => (page && !page.isClosed() ? page : (page = (await connectRunBrowser(h.client)).page)),
        postGate: (m) => gateMsgs.push(m),
        certSource: (id) => {
          const ir = pkgs.get(id);
          return ir ? { ok: true, ir } : { ok: false, code: 'cert.unknown_doc' };
        },
        ...(o.record ? { record: { dir: o.record, app: null } } : {}),
      });
      runs.on('event', (e: RunEvent) => events.push(e));
      runs.startCert({ runId, playbookId: fixtureCertId(o.productId), inputs: o.inputs });
      const ended = () => events.find((e): e is RunEnded => e.runId === runId && e.type === 'end');
      const gate = () => (gateMsgs.find((m) => m.t === 'gate.request' && m.req.runId === runId) as { req: GateRequest } | undefined)?.req;
      const stuck = async (what: string): Promise<never> => {
        runs.stop(runId);
        const stopped = await next(ended, STOP_WAIT_MS).then(() => '멈춤', () => '멈추지도 않음');
        throw new Error(`replay.no_end ${what}(${stopped}), 마지막 스텝 ${last || '없음'}`);
      };
      const req = await next(() => gate() ?? (ended() ? null : undefined), GATE_WAIT_MS).catch(() => stuck(`${GATE_WAIT_MS / 1000}초 안에 승인 카드도 끝도 없음`));
      if (req) runs.answer({ v: 2, runId, gateStepId: req.gateStepId, reqId: req.reqId, approvalNonce: req.approvalNonce, actionHash: req.actionHash, exp: Date.now() + 120_000, presence: 'click', mac: 'x' });
      return next(ended, END_WAIT_MS).catch(() => stuck(`승인 뒤 ${END_WAIT_MS / 1000}초 안에 끝나지 않음`));
    },
    close: async () => {
      await page?.context().browser()?.close().catch(() => {});
      await h.close();
      db.close();
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}
