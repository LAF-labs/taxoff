import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { openDatabase, type Db } from '@sax/db';
import { connectRunBrowser, IrLookupPort, RateGuard, ratePolicyFrom, RunEnforcer, SIGNAL_DICT, type RunBrowser } from '@sax/engine';
import { clampPolicy, fixtureOriginGrant, type LoadedPackage, type LookupRequest, type Policy } from '@sax/engine/core';
import { POLICY_EXAMPLE } from './core-fixtures.ts';
import { FakeClock } from './core-page-fakes.ts';
import { issuedToday, loadReal, realDryRun, type Outcome, type Scenario } from './h01-real-dryrun.ts';
import { startHarness, type Harness } from './harness.ts';
import { kstToday, startHometaxFake, type HometaxFake } from './hometax-fake.ts';

const LIST = 'ATEETBDA001R01';
const show = (o: Outcome) => `end=${JSON.stringify(o.end)} steps=${o.steps.join(' ')} journal=${o.journal.join(',')}`;
const issues = (o: Outcome) => o.actions.filter((a) => a === 'ATEETBAA002C05').length;
const run = (listed: number, sc: Scenario = {}) => realDryRun({ loggedIn: true, listed: issuedToday(listed), maxMs: 120_000, ...sc });

describe('하루에 여러 건 발급한 날: 오늘 발급 목록을 끝까지 읽고 한 번만 발급한다', { concurrency: 2 }, () => {
  for (const nth of [10, 11, 50, 51]) {
    it(`그날 ${nth}번째 건: 발급 요청 1번, 새 계산서 1장, 승인번호는 새 계산서 것`, async () => {
      const o = await run(nth - 1);
      assert.equal(o.end?.status, 'success', show(o));
      assert.equal(issues(o), 1);
      assert.equal(o.fx.state.invoices.length, nth);
      assert.equal(o.end?.approvalNo, o.fx.state.invoices.at(-1)?.etan);
    });
  }

  for (const [down, issued] of [[1, 1], [2, 1], [3, 0]] as const) {
    it(`승인 게이트의 발급목록 조회가 ${down}번 실패하면 ${issued ? '다시 읽어 한 번만 발급한다' : '발급하지 않고 사람 차례로 넘긴다'}`, async () => {
      const o = await run(2, { knobs: { listDown: down }, handoffCapMs: 3000 });
      assert.deepEqual([issues(o), o.fx.state.invoices.length, o.steps.includes('s20!verify.baseline_missing')], [issued, 2 + issued, !issued], show(o));
    });
  }

  it('창을 돌려받고 기다렸다 한 번 더 읽는 목록이 한 번 실패하면 다시 읽어, 창을 다시 맡기지 않고 한 번만 발급한다', async () => {
    let reads = 0;
    const o = await run(2, {
      verifyMinMs: 10_000, approvals: 2, handoffCapMs: 3000,
      knobs: { listDown: 4, onList() { if (++reads === 2) this.listDown = 1; } },
      onTurn: ({ runs, n }) => void (n === 1 && runs.resume('r1')),
    });
    assert.deepEqual([issues(o), o.fx.state.invoices.length, o.steps.filter((x) => x === 's20!verify.baseline_missing').length], [1, 3, 1], show(o));
  });

  it('둘째 쪽을 읽지 못하면 발급하지 않고 사람 차례로 넘긴다', async () => {
    const o = await run(60, { knobs: { reportPagerStuck: true }, handoffCapMs: 3000 });
    assert.equal(o.end?.stoppedAt?.stepId, 's20', show(o));
    assert.ok(o.steps.includes('s20!verify.baseline_missing'), show(o));
    assert.equal(issues(o), 0);
    assert.equal(o.fx.state.invoices.length, 60);
  });
});

describe('발급 목록 읽기: 다 읽은 것만 답이고, 다 읽지 못하면 0건도 일부도 아닌 lookup.incomplete', () => {
  let h: Harness;
  let rb: RunBrowser;
  let fx: HometaxFake;
  let dir: string;
  let db: Db;
  let lookups: Map<string, LoadedPackage>;
  before(async () => {
    fx = await startHometaxFake({ renderDelayMs: 100, loggedIn: true });
    h = await startHarness();
    rb = await connectRunBrowser(h.client);
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sax-many-'));
    db = openDatabase(path.join(dir, 'a.sqlite'), new Uint8Array(randomBytes(32)));
    const teet = new URL(fx.teetOrigin).host;
    lookups = new Map([...loadReal(fx.origin, teet).lookups, ...loadReal(fx.origin, teet, undefined, 'hometax.invoice.bulk').lookups]);
  });
  after(async () => {
    await rb?.browser.close().catch(() => {});
    await h?.close();
    await fx?.close();
    db?.close();
    await fsp.rm(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    Object.assign(fx.knobs, { reportPagerStuck: false, reportLateInit: false, listDown: false, onList: null, today: kstToday(), xhrDelayMs: 120 });
  });

  async function read(n: number, playbook = 'hometax.invoice.lookup') {
    fx.state.invoices = issuedToday(n);
    const from = fx.requests().length;
    const clock = new FakeClock();
    const policy = clampPolicy(structuredClone(POLICY_EXAMPLE) as unknown as Policy).policy;
    const guard = new RateGuard(db, 'hometax', ratePolicyFrom(policy, 'hometax', 'interactive')!, { wall: () => Date.now(), mono: () => clock.t });
    const enforcer = new RunEnforcer({ guard, clock, mono: () => clock.t, dict: SIGNAL_DICT.fixture, profileId: `p${randomBytes(3).toString('hex')}`, journal: () => {}, random: () => 0 });
    const port = new IrLookupPort({ page: rb.page, packages: lookups, policy: enforcer, clock, fixtureGrant: fixtureOriginGrant(lookups.get(playbook)!), events: { security: () => {}, journal: () => {} } });
    const day = kstToday();
    const req: LookupRequest = { stepId: 's30', playbook, match: { counterpartBizNo: '2208139938', issueDate: day, supplyAmount: '50000', taxAmount: '5000' }, window: 'issueDate', purpose: 'baseline' };
    const r = await port.run(req);
    const asked = fx.requests().slice(from).filter((x) => x.actionId === LIST).length;
    return { r, asked, ids: r.ok ? r.rows.map((x) => x.approvalNo).sort() : null };
  }
  const all = () => fx.state.invoices.map((i) => i.etan).sort();

  const cases = [...([[0, 1], [10, 1], [11, 1], [50, 1], [51, 2], [120, 3]] as const).map(([n, pages]) => ({ playbook: 'hometax.invoice.lookup', n, pages })), { playbook: 'hometax.invoice.buyer_lookup', n: 51, pages: 2 }];
  for (const { playbook, n, pages } of cases) {
    it(`${playbook}: ${n}건이면 ${pages}쪽을 읽어 모두 돌려준다`, async () => {
      const x = await read(n, playbook);
      assert.deepEqual(x.ids, all(), JSON.stringify(x.r).slice(0, 200));
      assert.equal(x.asked, pages);
    });
  }

  it('화면이 늦게 준비돼 쪽 크기를 되돌려도 기다렸다 고르고 다 읽는다', async () => {
    fx.knobs.reportLateInit = true;
    const x = await read(51);
    assert.deepEqual(x.ids, all(), JSON.stringify(x.r).slice(0, 200));
  });

  it('준비를 기다리지 않고 [조회]를 누르던 패키지(1.3.0)도, 화면이 느리게 준비되면 엔진이 기다렸다 눌러 있는 건을 0건으로 읽지 않는다', async () => {
    const now = lookups.get('hometax.invoice.lookup')!;
    const files = structuredClone(now.files);
    files.playbook.steps = files.playbook.steps.filter((s) => s.id !== 's2');
    delete (files.strings as Record<string, string>)['lookup.table.request'];
    lookups.set('hometax.invoice.lookup', { ...now, files });
    Object.assign(fx.knobs, { reportLateInit: true, xhrDelayMs: 2000 });
    try {
      const x = await read(1);
      assert.deepEqual([x.ids, x.asked], [all(), 1], JSON.stringify(x.r));
    } finally {
      lookups.set('hometax.invoice.lookup', now);
    }
  });

  const incomplete = { ok: false, code: 'lookup.incomplete' };
  it('쪽 링크를 눌러도 쪽이 바뀌지 않으면 lookup.incomplete', async () => {
    fx.knobs.reportPagerStuck = true;
    assert.deepEqual((await read(100)).r, incomplete);
  });
  it('쪽을 넘기는 사이 다른 곳에서 한 건 더 발급하면 lookup.incomplete(그 건을 빠뜨린 목록을 돌려주지 않는다)', async () => {
    let asked = 0;
    fx.knobs.onList = () => {
      if (++asked === 2) fx.state.invoices.push(issuedToday(61).at(-1)!);
    };
    assert.deepEqual((await read(60)).r, incomplete);
  });
  it('쪽 링크가 닿지 않을 만큼 많으면(500건 넘음) lookup.incomplete', async () => {
    assert.deepEqual((await read(501)).r, incomplete);
  });
  it('조회 요청이 실패하면 0건이 아니라 lookup.incomplete', async () => {
    fx.knobs.listDown = true;
    assert.deepEqual((await read(0)).r, incomplete);
  });
});
