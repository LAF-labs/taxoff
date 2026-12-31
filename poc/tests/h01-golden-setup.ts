import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before } from 'node:test';
import { BizVerifier, connectRunBrowser, DataService, fixturePortal, RunService, type GatePortMessage, type GateRequest, type IrPackage, type LocalApproval, type PortalConfig, type RunEvent, type RunServiceDeps } from '@sax/engine';
import { fixtureOriginGrant, type PdfPort } from '@sax/engine/core';
import { FileCipher, openDatabase, type Db } from '@sax/db';
import { Egress } from '@sax/net';
import { FileEventLog } from '@sax/platform';
import type { Page } from 'playwright-core';
import { startH01Fixture, type H01Fixture } from '../apps/desktop/src/h01-fixture.ts';
import { startHarness, type Harness } from './harness.ts';
import { h01FixtureLookupDefs, loadH01Fixture } from './h01-fixture-package.ts';

export const SUPPLIER = { bizNo: '1234567891', name: '가나다컴퍼니' };
const A = { bizNo: '2148651233', name: 'A상사', email: 'tax@asangsa.example' };
export const C = { bizNo: '4182577343', name: 'C테크', email: 'billing@ctech.example' };

type Engine = 'h01' | 'ir';

const IR_ONLY_STEPS = new Set(['s19', 's19f', 's32', 's32b']);
const H01_ONLY_STEPS = new Set(['s36', 's37']);
const JOURNAL_IGNORE: Record<Engine, ReadonlySet<string>> = {
  h01: new Set([]),
  ir: new Set(['run.state', 'decide.result', 'verify.result', 'verify.pass', 'artifact.saved', 'gate.tokens_discarded', 'gate.presence']),
};

interface Obs {
  status: string;
  code: string | undefined;
  approvalNo: boolean;
  mailConfirmed: boolean | undefined;
  ledger: string | null;
  journal: string[];
  phases: string[];
  posts: number;
  gate: string[] | null;
  closed: string[];
  steps: string[];
}

export class Side {
  readonly engine: Engine;
  readonly events: RunEvent[] = [];
  readonly gateMsgs: GatePortMessage[] = [];
  readonly traces = new Map<string, string[]>();
  runs!: RunService;
  svc!: (over?: Partial<RunServiceDeps>) => RunService;
  db!: Db;
  dir!: string;
  data!: DataService;
  cp: Record<'A' | 'C', string> = { A: '', C: '' };
  issued: H01Fixture['issued'] = [];
  sourced = 0;
  constructor(engine: Engine) {
    this.engine = engine;
  }
}

export function goldenRuns() {
  let fx: H01Fixture;
  let h: Harness;
  let page: Page | null = null;
  const log = new FileEventLog(null, 'engine');
  const sides: Record<Engine, Side> = { h01: new Side('h01'), ir: new Side('ir') };
  let n = 0;
  let portal: PortalConfig;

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
  const gateFor = (s: Side, runId: string, nth = 0, ms?: number) => next(() => (s.gateMsgs.filter((m) => m.t === 'gate.request' && m.req.runId === runId)[nth] as { req: GateRequest } | undefined)?.req, ms);
  const endOf = (s: Side, runId: string) => next(() => s.events.find((e) => e.runId === runId && e.type === 'end') as Extract<RunEvent, { type: 'end' }> | undefined, 60_000);
  const approval = (req: GateRequest): LocalApproval => ({
    v: 2, runId: req.runId, gateStepId: req.gateStepId, reqId: req.reqId, approvalNonce: req.approvalNonce, actionHash: req.actionHash, exp: Date.now() + 120_000, presence: 'click', mac: 'not-verified-in-phase1',
  });

  async function setup(s: Side, ir: IrPackage | undefined): Promise<void> {
    s.dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), `sax-golden-${s.engine}-`));
    s.db = openDatabase(path.join(s.dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
    s.data = new DataService(s.db, new BizVerifier(new Egress()), new FileCipher(new Uint8Array(32)));
    s.data.profiles.upsert({ kind: 'business', displayName: SUPPLIER.name, bizNo: SUPPLIER.bizNo, corpNo: null, repName: '김가나', bizType: null, bizItem: null, address: null, email: null, signMethod: 'simple_auth' });
    s.cp = { A: s.data.counterparties.create({ ...A }).id, C: s.data.counterparties.create({ ...C }).id };
    const ledgerKey = new Uint8Array(randomBytes(32));
    s.svc = (over = {}) => {
      const r = new RunService({
      db: s.db, data: s.data, ledgerKey, portal, log,
      page: async () => (page && !page.isClosed() ? page : (page = (await connectRunBrowser(h.client)).page)),
      postGate: (m) => s.gateMsgs.push(m),
      ...(ir ? { engine: 'ir' as const, irSource: () => (s.sourced++, { ok: true as const, ir }) } : { engine: 'h01' as const }),
      trace: (runId, e) => {
        if (e.name !== 'step.started') return;
        const t = s.traces.get(runId) ?? [];
        if (t.at(-1) !== e.stepId) t.push(e.stepId);
        s.traces.set(runId, t);
      },
      ...over,
      });
      r.on('event', (e: RunEvent) => s.events.push(e));
      return r;
    };
    s.runs = s.svc();
  }

  before(async () => {
    fx = await startH01Fixture({ registry: { [A.bizNo]: A.name, [C.bizNo]: C.name }, supplier: SUPPLIER });
    h = await startHarness();
    const { pkg } = loadH01Fixture(fx.origin);
    portal = fixturePortal(fx.origin);
    const pdf: PdfPort = {
      print: async () => ({ ok: true, fileId: 'a'.repeat(32) }),
      original: async () => ({ ok: false, reason: 'unused' }),
      armDownload: async () => ({ armed: true }),
      awaitDownload: async () => ({ ok: true, fileId: 'a'.repeat(32) }),
      disarmDownload: async () => {},
      store: async () => ({ ok: true, documentId: 'doc-1' }),
    };
    const ir: IrPackage = {
      pkg, lookupDefs: h01FixtureLookupDefs(fx.origin), fixtureGrant: fixtureOriginGrant(pkg), pdf,
      verifyTiming: portal.verify,
      judge: { decide: async () => ({ outcome: 'no_visible_error', confidence: 1, raw: {}, usage: { input_tokens: 0, output_tokens: 0 }, refusals: [], rule: 3, provider: 'openai', model: 'fixture', l0Only: true, injectionHit: false, shadow: [] }) as never },
    };
    await setup(sides.h01, undefined);
    await setup(sides.ir, ir);
  });

  const open = new Map<string, { s: Side; runs: RunService }>();

  after(async () => {
    for (const [runId, x] of open) {
      try {
        x.runs.stop(runId);
      } catch { /* 커밋 구간 */ }
      await endOf(x.s, runId).catch(() => {});
    }
    await page?.context().browser()?.close().catch(() => {});
    await h.close();
    await fx.close();
    for (const s of Object.values(sides)) {
      s.db?.close();
      await fs.rm(s.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  interface Opts {
    extra?: Record<string, unknown>;
    noGate?: boolean;
    firstGateMs?: number;
    deps?: Partial<RunServiceDeps>;
    verifyMaxMs?: number;
    knob?: { set: () => void; reset: () => void };
  }

  async function observe(s: Side, cp: 'A' | 'C', supply: number, drive: (req: GateRequest | null, runId: string, runs: RunService) => Promise<void>, o: Opts = {}): Promise<Obs> {
    const runId = `${s.engine}-${++n}`;
    const posts = fx.posts();
    fx.issued.splice(0, fx.issued.length, ...s.issued);
    const runs = o.deps ? s.svc(o.deps) : s.runs;
    const { maxMs } = portal.verify;
    portal.verify.maxMs = o.verifyMaxMs ?? maxMs;
    o.knob?.set();
    open.set(runId, { s, runs });
    runs.start({ runId, counterpartyId: s.cp[cp], supply, tax: Math.floor(supply / 10), itemName: '경영 컨설팅', ...o.extra });
    let req: GateRequest | null;
    let end: Extract<RunEvent, { type: 'end' }>;
    try {
      req = o.noGate ? null : await gateFor(s, runId, 0, o.firstGateMs);
      await drive(req, runId, runs);
      end = await endOf(s, runId);
    } catch (e) {
      console.error(s.engine, runId, JSON.stringify({ steps: s.traces.get(runId), events: s.events.filter((x) => x.runId === runId), journal: runs.inspect(runId).journal }));
      try {
        runs.stop(runId);
      } catch { /* 커밋 구간 */ }
      await endOf(s, runId).catch(() => {});
      throw e;
    } finally {
      s.issued = [...fx.issued];
      o.knob?.reset();
      portal.verify.maxMs = maxMs;
    }
    open.delete(runId);
    const ins = runs.inspect(runId);
    const posted = req ?? s.gateMsgs.flatMap((m) => (m.t === 'gate.request' && m.req.runId === runId ? [m.req] : []))[0];
    return {
      status: end.status, code: end.code, approvalNo: !!end.approvalNo, mailConfirmed: end.mailConfirmed, ledger: ins.ledger,
      journal: ins.journal.filter((t) => !JOURNAL_IGNORE[s.engine].has(t) && !t.startsWith('step.')),
      phases: s.events.filter((e) => e.runId === runId && e.type === 'phase' && e.state === 'now').map((e) => (e as { phase: string }).phase),
      posts: fx.posts() - posts,
      gate: posted?.fields.map((f) => `${f.fieldKey}=${f.value}`) ?? null,
      closed: s.gateMsgs.filter((m) => m.t === 'gate.closed' && m.runId === runId).map((m) => (m as { reason: string }).reason),
      steps: (s.traces.get(runId) ?? []).filter((id) => !IR_ONLY_STEPS.has(id) && !H01_ONLY_STEPS.has(id)),
    };
  }

  type Drive = (x: { s: Side; req: GateRequest | null; runId: string; runs: RunService }) => Promise<void>;
  async function both(cp: 'A' | 'C', supply: number, drive: Drive, o: Opts = {}): Promise<Record<Engine, Obs>> {
    const out = {} as Record<Engine, Obs>;
    for (const e of ['h01', 'ir'] as const) out[e] = await observe(sides[e], cp, supply, (req, runId, runs) => drive({ s: sides[e], req, runId, runs }), o);
    return out;
  }
  const approve: Drive = async ({ req, runs }) => assert.deepEqual(runs.answer(approval(req!)), { ok: true });

  const same = (o: Record<Engine, Obs>) => {
    const diff = (Object.keys(o.h01) as Array<keyof Obs>).filter((k) => JSON.stringify(o.h01[k]) !== JSON.stringify(o.ir[k]));
    if (diff.length) console.error('golden diff', JSON.stringify(Object.fromEntries(diff.map((k) => [k, { h01: o.h01[k], ir: o.ir[k] }]))));
    assert.deepEqual(diff, [], 'IR ≠ H01');
  };

  return { live: () => ({ fx }), sides, next, gateFor, endOf, approval, observe, both, approve, same };
}
