import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { FileCipher, openDatabase } from '@sax/db';
import { BizVerifier, connectRunBrowser, DataService, fixturePortal, recordRunInputs, RunService, VaultReportPort, type GatePortMessage, type IrPackage, type RunEvent } from '@sax/engine';
import { fixtureOriginGrant } from '@sax/engine/core';
import type { GateRequest } from '@sax/engine/gate';
import { Egress } from '@sax/net';
import { FileEventLog } from '@sax/platform';
import { batchAllowed } from '../apps/desktop/src/approval-gate.ts';
import { dayOffset, SIGN_LABEL, type Counterparty } from '../apps/desktop/src/shell-model.ts';
import { ShellRuns } from '../apps/desktop/src/shell-runs.ts';
import { INPUTS, loadReal, PDF } from './h01-real-dryrun.ts';
import { startHarness, untilIdle } from './harness.ts';
import { startHometaxFake, type FakeInvoice, type HometaxFake } from './hometax-fake.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface World { fx: HometaxFake; shell: ShellRuns; asked: number[]; auto: number; logins: number; nos: string[]; cancelled: () => string[] }

/** 한 거래처의 계산서를 한 번에 취소하는 데스크톱 카드 줄과 실제 엔진. onCancel은 홈택스에서 한 장이 취소될 때마다 부른다. */
async function row(prices: number[], onCancel: (w: World, n: number) => unknown = () => {}): Promise<World> {
  const day = dayOffset(-3);
  const won = (n: number) => n.toLocaleString('en-US');
  const invoices: FakeInvoice[] = prices.map((p, i) => ({
    etan: `${day.replaceAll('-', '')}-10000001-0000000${i + 1}`, wrtDt: day, isnDt: day, dmnrTxprDscmNo: '214-86-51233', tnmNm: '에이상사', rprsFnm: '이대표', lsatNm: '용역',
    totaAmtStr: won(p * 1.1), sumSplCftStr: won(p), sumTxamtStr: won(p / 10), dmnrEmail: '', visibleAt: 0,
  }));
  const fx = await startHometaxFake({ renderDelayMs: 100, loggedIn: false, invoices });
  const h = await startHarness();
  const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sax-row-'));
  const db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
  const rb = await connectRunBrowser(h.client);
  try {
    const teet = new URL(fx.teetOrigin).host;
    const base = fixturePortal(fx.origin);
    const irOf = (id?: string): IrPackage => {
      const { pkg, lookups } = loadReal(fx.origin, teet, undefined, id);
      return { pkg, lookupPackages: lookups, fixtureGrant: fixtureOriginGrant(pkg), verifyTiming: { minElapsedMs: 600, lookups: 2, maxMs: 25_000 }, pdf: PDF, report: new VaultReportPort({ vault: h.client, targetId: () => rb.targetId }) };
    };
    const [issue, amend] = [irOf(), irOf('hometax.invoice.amend')];
    const data = new DataService(db, new BizVerifier(new Egress()), new FileCipher(new Uint8Array(32)));
    data.profiles.upsert({ kind: 'business', displayName: '가나다컴퍼니', bizNo: '1234567891', corpNo: null, repName: '김대표', bizType: null, bizItem: null, address: null, email: null, signMethod: 'cert' } as never);
    const id = data.counterparties.create({ bizNo: '2148651233', name: '에이상사', repName: '이대표', address: '부산광역시 가짜구 1' }).id;
    const cp: Counterparty = { id, name: '에이상사', bizNo: '2148651233', rep: '이대표', email: '', item: '용역', status: '계속사업자', checkedOn: '', lastIssuedOn: null };

    const gates: GateRequest[] = [];
    const engine = new RunService({
      db, data, ledgerKey: new Uint8Array(randomBytes(32)), portal: { ...base, verify: { ...base.verify, maxMs: 25_000, intervalMs: 300 } }, log: new FileEventLog(null, 'engine'), page: async () => rb.page,
      postGate: (m: GatePortMessage) => {
        if (m.t !== 'gate.request') return;
        host.emit('gate', m.req);
        gates.push(m.req);
      },
      engine: 'ir', irSource: () => ({ ok: true, ir: issue }), amendSource: () => ({ ok: true, ir: amend }),
    } as never);
    const host = Object.assign(new EventEmitter(), {
      control: async () => ({}),
      rpc: async (m: string, p: Record<string, unknown>) => {
        const run = String(p.runId);
        if (m === 'run.stop') return engine.stop(run);
        if (m === 'run.resume') return engine.resume(run);
        assert.equal(m, 'run.startAmend');
        const started = engine.startAmend(p as never);
        recordRunInputs(db, INPUTS, run, engine.amendSheetOf(run)!);
        return started;
      },
    });
    engine.on('event', (e: RunEvent) => host.emit('run', e));
    const shell = new ShellRuns(host as never, { counterparties: () => [cp], auth: () => SIGN_LABEL.cert });
    const nos = invoices.map((x) => x.etan);
    const w: World = { fx, shell, asked: [], auto: 0, logins: 0, nos, cancelled: () => fx.state.invoices.flatMap((i) => (i.amendOf ? [i.amendOf] : [])) };

    const card = shell.createAmend(prices.map((supply, i) => ({ approvalNo: nos[i]!, issueDate: day, issuedOn: day, counterpartyId: id, counterpartName: cp.name, counterpartBizNo: cp.bizNo, item: '용역', supply, tax: supply / 10 })), { many: prices.length, what: 'deal_cancelled' });
    assert.deepEqual([card.amend!.view.many?.count, card.status], [prices.length, 'draft']);
    shell.updateAmend(card.id, { set: true });
    assert.equal(card.amend!.what, 'deal_cancelled');
    await shell.prepare(card.id);

    let seen = 0;
    const t0 = Date.now();
    const busy = () => shell.anyActive() || shell.batchOpen(card.batch!.id);
    while (busy() && Date.now() - t0 < 240_000) {
      if (fx.state.stage === 'cert' && Date.now() - fx.state.certAt > 1500) fx.cert('confirm');
      const live = shell.list().find((r) => shell.isActive(r.id));
      if (live?.status === 'turn' && live.handoff?.kind === 'login' && !fx.state.loggedIn) {
        w.logins++;
        fx.login();
        await shell.resume(live.id);
      }
      const q = gates.shift();
      if (q) {
        if (shell.batchAutoApprove(q.runId, q)) w.auto++;
        else {
          const offer = shell.batchOffer(q.runId);
          const many = !!offer && batchAllowed(q, offer.lines);
          w.asked.push(many ? offer.count : 1);
          if (many) assert.ok(shell.batchApproved(q.runId, offer));
        }
        shell.approved(q.runId);
        assert.deepEqual(engine.answer({ v: 2, runId: q.runId, gateStepId: q.gateStepId, reqId: q.reqId, approvalNonce: q.approvalNonce, actionHash: q.actionHash, exp: Date.now() + 120_000, presence: 'click', mac: 'not-verified-in-phase1' }), { ok: true });
      }
      const now = w.cancelled().length;
      if (now > seen) onCancel(w, (seen = now));
      await sleep(50);
    }
    const live = shell.list().find((r) => shell.isActive(r.id));
    if (live) await shell.stop(live.id);
    await untilIdle(engine);
    return w;
  } finally {
    await rb.browser.close().catch(() => {});
    db.close();
    await Promise.all([h.close(), fx.close()]);
    await fs.rm(dir, { recursive: true, force: true });
  }
}
const ends = (w: World) => w.shell.list().map((r) => `${r.status} ${r.stoppedNote ?? ''}`.trim());

/** n번째 카드가 준비를 시작하면 한 번 부른다. */
function atStart(w: World, n: number, then: (id: string) => void): void {
  const on = (r: { id: string; status: string }) => {
    if (w.shell.list()[n]?.id !== r.id || r.status !== 'preparing') return;
    w.shell.off('update', on);
    then(r.id);
  };
  w.shell.on('update', on);
}

describe('여러 장을 한 번에 취소하기: 데스크톱 카드와 실제 엔진(가짜 홈택스)', { concurrency: 4 }, () => {
  it('승인 한 번과 로그인 한 번으로 고른 세 장을 한 장씩 모두 취소한다. 금액까지 같아도 저마다 한 번이다', { timeout: 300_000 }, async () => {
    const w = await row([100, 100, 90]);
    assert.deepEqual(w.cancelled().sort(), w.nos, JSON.stringify(ends(w)));
    assert.deepEqual([w.asked, w.auto, w.logins], [[3], 2, 1]);
    assert.deepEqual(ends(w), Array(3).fill('done'));
  });

  it('한 장을 취소한 뒤 로그인이 풀리면 취소한 것은 그대로 두고, 로그인부터 다시 받아 남은 것을 취소한다', { timeout: 300_000 }, async () => {
    const w = await row([100, 100], (x, n) => n === 1 && atStart(x, 1, () => (x.fx.state.loggedIn = false)));
    assert.deepEqual(w.cancelled().sort(), w.nos, JSON.stringify(ends(w)));
    assert.deepEqual([w.asked, w.logins, ends(w)], [[2], 2, ['done', 'done']]);
  });

  it('취소 요청을 보낸 직후 로그인이 풀려 결과를 못 보면 거기서 멈추고, 남은 것은 취소하지 않는다', { timeout: 300_000 }, async () => {
    const w = await row([100, 100], (x, n) => void (n === 1 && (x.fx.state.loggedIn = false)));
    assert.deepEqual(w.cancelled(), [w.nos[0]], JSON.stringify(ends(w)));
    const [first, rest] = w.shell.list();
    assert.deepEqual([first!.status, first!.inDoubt, rest!.status, rest!.batch?.halted, rest!.batch?.approved], ['attention', true, 'draft', true, false]);
  });

  it('한 장을 취소한 뒤 사장님이 멈추면 남은 것은 취소하지 않고 작성 카드로 둔다', { timeout: 300_000 }, async () => {
    const w = await row([100, 100, 90], (x, n) => n === 1 && atStart(x, 1, (id) => void setTimeout(() => void x.shell.stop(id), 500)));
    assert.deepEqual(w.cancelled(), [w.nos[0]], JSON.stringify(ends(w)));
    assert.deepEqual(w.shell.list().map((r) => r.status), ['done', 'stopped', 'draft']);
    assert.deepEqual([w.shell.list()[2]!.batch?.halted, w.shell.list()[2]!.batch?.approved], [true, false]);
  });
});
