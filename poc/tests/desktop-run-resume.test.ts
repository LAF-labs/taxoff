import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { FileCipher, openDatabase } from '@sax/db';
import { BizVerifier, DataService } from '@sax/engine';
import { Egress } from '@sax/net';
import { pendingWork, resumePlan, RunResumeStore } from '../apps/desktop/src/run-resume.ts';
import { dayOffset, type Counterparty, type RunView } from '../apps/desktop/src/shell-model.ts';
import { ShellRuns } from '../apps/desktop/src/shell-runs.ts';

const CP: Counterparty = { id: 'cp-c', name: 'C테크', bizNo: '4182577343', rep: '최다라', email: 'billing@ctech.example', item: '교육 용역', status: '계속사업자', checkedOn: '', lastIssuedOn: null };
class FakeHost extends EventEmitter {
  async control(): Promise<unknown> {
    return {};
  }
  async rpc(): Promise<unknown> {
    return {};
  }
}
const make = (host = new FakeHost()) => new ShellRuns(host, { counterparties: () => [CP], auth: () => '공동인증서' });
const at = (r: RunView, status: 'waiting' | 'issuing') => Object.assign(r, { status });

const HOUR = 3_600_000;
async function reopened(list: RunView[], after = 1_000) {
  let kept: string | null = null;
  const port = { save: async (v: string | null) => void (kept = v), load: async () => kept };
  const now = Date.now();
  await new RunResumeStore(port).save(pendingWork(list, () => false, () => CP), now);
  return new RunResumeStore(port).load(now + after);
}

describe('앱이 꺼졌다 켜진 뒤 이어하기', () => {
  it('시작하지 않은 작성 카드는 고친 값 그대로 돌아오고, 앱이 스스로 시작하지 않는다', async () => {
    const before = make();
    const d = before.createDraft(CP, 400_000, null, null, { writeDate: dayOffset(-1) });
    before.updateDraft(d.id, { item: '강의', email: 'new@ctech.example', remark: '12월분' });
    before.discardDraft(before.createDraft(CP, 1_000, null, null).id);
    const { items } = await reopened(before.list(), 20 * HOUR);
    const after = make();
    assert.equal(after.restore(items), null);
    const shown = (r: RunView) => [r.status, r.supply, r.tax, r.vatGuessed, r.item, r.email.value, r.remark, r.writeDate, r.info, r.madeAt];
    assert.deepEqual(after.list().map(shown), [shown(d)]);
    assert.deepEqual((await reopened(after.list(), 80 * HOUR)).items, []);
  });

  it('카드를 되살리다가 저장하기 전에 다시 꺼져도 카드가 남고, 되살린 뒤 남은 카드가 없으면 기록도 비운다', async () => {
    const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sax-resume-'));
    const db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
    const data = new DataService(db, new BizVerifier(new Egress()), new FileCipher(new Uint8Array(32)));
    const start = () => new RunResumeStore({ save: async (value) => data.handle('resume.save', { value }), load: async () => data.handle('resume.load', {}) });
    const run = make();
    run.createDraft(CP, 400_000, 'separate', null);
    await start().save(pendingWork(run.list(), () => false, () => CP), Date.now());
    const amounts = async (s: RunResumeStore) => (await s.load(Date.now())).items.map((it) => it.amount);
    assert.deepEqual(await amounts(start()), [400_000]);
    const next = start();
    assert.deepEqual(await amounts(next), [400_000]);
    await next.save(pendingWork([], () => false, () => CP), Date.now());
    assert.deepEqual(await amounts(start()), []);
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('저장에 실패해 옛 기록이 남았을 수 있으면 다음 저장이 꼭 덮어써, 이미 발급한 옛 카드를 되살리지 않는다', async () => {
    const run = make();
    const work = (amount: number | null) => {
      if (amount) run.createDraft(CP, amount, 'separate', null);
      return pendingWork(amount ? run.list() : [], () => false, () => CP);
    };
    for (const queued of [false, true]) {
      let disk: string | null = null;
      let fails = 0;
      const port = { save: async (v: string | null) => (fails-- > 0 ? Promise.reject(new Error('disk full')) : void (disk = v)), load: async () => disk };
      await new RunResumeStore(port).save(work(100_000), Date.now());
      const store = new RunResumeStore(port);
      assert.ok((await store.load(Date.now())).items.length);
      fails = queued ? 1 : 2;
      const first = store.save(work(200_000), Date.now());
      if (queued) await store.save(work(300_000), Date.now());
      await first;
      await store.save(work(null), Date.now());
      assert.deepEqual((await new RunResumeStore(port).load(Date.now())).items, [], queued ? '실패한 저장 뒤에 줄 선 저장' : '두 번 다 실패');
    }
  });

  it('묶음이 멈춘 뒤에 다시 켜거나 PC 시계가 뒤로 가도 남은 건은 작성 카드로 돌아온다', async () => {
    const host = new FakeHost();
    const before = make(host);
    const [first] = [1, 2, 3].map((n) => before.createDraft(CP, n * 100_000, 'separate', null));
    before.makeBatch(before.list().map((r) => r.id));
    await before.prepare(first!.id);
    host.emit('run', { runId: first!.id, type: 'end', status: 'stopped', code: 'run.stopped' });
    const left = before.list().filter((r) => r.status === 'draft');
    assert.ok(left.length === 2 && left.every((r) => r.batch?.halted));
    for (const later of [HOUR, -HOUR]) {
      const after = make();
      assert.equal(after.restore((await reopened(before.list(), later)).items), null);
      assert.deepEqual(after.list().map((r) => [r.status, r.supply, r.batch]), [['draft', 200_000, undefined], ['draft', 300_000, undefined]]);
    }
  });

  it('묶음의 첫 건을 멈추라고 하고 엔진이 멈추기 전에 앱이 꺼지면, 남은 건은 스스로 이어 하지 않고 작성 카드로 돌아온다', async () => {
    const before = make();
    const [first] = [1, 2, 3].map((n) => before.createDraft(CP, n * 100_000, 'separate', null));
    before.makeBatch(before.list().map((r) => r.id));
    await before.prepare(first!.id);
    const left = () => pendingWork(before.list(), (r) => before.batchWaiting(r), () => CP).items.map((it) => [it.amount, it.draft === true, it.batch !== undefined]);
    assert.deepEqual(left(), [[100_000, false, true], [200_000, false, true], [300_000, false, true]]);
    await before.stop(first!.id);
    assert.equal(first!.status, 'preparing');
    assert.deepEqual(left(), [[200_000, true, false], [300_000, true, false]]);
  });

  it('승인한 건은 그 뒤 부가세 기본값이나 거래처 이메일이 바뀌어도 승인한 값 그대로 보인다', async () => {
    const run = at(make().createDraft(CP, 100_000, null, null), 'issuing');
    const { unsure } = resumePlan(await reopened([run]), [{ runId: run.id, kind: 'issued', approvalNo: '20261222-10000001-00000001' }]);
    const after = new ShellRuns(new FakeHost(), { counterparties: () => [{ ...CP, email: 'moved@ctech.example' }], auth: () => '공동인증서', vatDefault: () => 'included' });
    after.restoreUnsure(unsure);
    assert.deepEqual(after.list().map((r) => [r.status, r.supply, r.tax, r.total, r.email.value]), [['done', 100_000, 10_000, 110_000, CP.email]]);
  });

  it('준비를 기다리던 카드와 준비 중이던 건은 이어서 하고, 여섯 시간이 지났으면 작성 카드로만 돌아온다', async () => {
    for (const change of [{ starting: true }, { status: 'waiting' as const }]) {
      const before = make();
      const run = Object.assign(before.createDraft(CP, 400_000, 'separate', null), change);
      before.createDraft(CP, 200_000, 'separate', null);
      const after = make();
      const first = after.restore((await reopened(before.list())).items);
      assert.deepEqual([first?.supply, first?.resumedFrom, after.list().length], [400_000, run.id, 2]);
      const late = make();
      assert.equal(late.restore((await reopened(before.list(), 7 * HOUR)).items), null);
      assert.deepEqual(late.list().map((r) => [r.status, r.supply]), [['draft', 400_000], ['draft', 200_000]]);
    }
  });

  it('홈택스 점검이 끝나기를 기다리던 건은 이어서 하고, 다른 건이 돌고 있었으면 작성 카드로 돌아온다', async () => {
    for (const busy of [false, true]) {
      const before = make();
      const held = Object.assign(before.createDraft(CP, 400_000, 'separate', null), { status: 'attention' as const, maintenance: { until: '12:45' } });
      if (busy) at(before.createDraft(CP, 200_000, 'separate', null), 'waiting');
      const after = make();
      const first = after.restore((await reopened(before.list())).items);
      assert.deepEqual([first?.supply, after.list().map((r) => [r.supply, r.resumedFrom ?? null])], busy ? [200_000, [[400_000, null], [200_000, first?.resumedFrom]]] : [400_000, [[400_000, held.id]]]);
      assert.deepEqual((await reopened([{ ...held, maintenance: { until: '12:45' }, restartedAs: 'r2' }])).items, [], '이미 다시 시작한 건은 되살리지 않는다');
    }
  });

  it('보내기 전에 멈춘 건은 혼자든 묶음이든 작성 카드로 돌아오고, 이미 이어 만든 건은 두 장이 되지 않는다', async () => {
    const host = new FakeHost();
    const before = make(host);
    const ids = [1, 2, 3].map((n) => before.createDraft(CP, n * 100_000, 'separate', null).id);
    before.makeBatch(ids);
    await before.prepare(ids[0]!);
    host.emit('run', { runId: ids[0]!, type: 'end', status: 'failed', code: 'portal.blocked' });
    const single = before.createDraft(CP, 400_000, 'separate', null);
    await before.prepare(single.id);
    host.emit('run', { runId: single.id, type: 'end', status: 'failed', code: 'portal.blocked' });
    const kept = async () => {
      const after = make();
      const { items } = await reopened(before.list());
      assert.equal(after.restore(items), null);
      return after.list().map((r) => [r.status, r.supply, r.batch]);
    };
    assert.deepEqual(before.list().map((r) => r.status), ['attention', 'draft', 'draft', 'attention']);
    assert.deepEqual(await kept(), [100_000, 200_000, 300_000, 400_000].map((supply) => ['draft', supply, undefined]));
    const again = before.redraft(single.id);
    const store = pendingWork(before.list(), () => false, () => CP, (r) => before.followed(r.id));
    assert.deepEqual(store.items.filter((it) => it.amount === 400_000).map((it) => it.from), [again.id]);
  });

  it('금액을 고쳐 대신할 카드가 생긴 앞 건은 되살리지 않는다', async () => {
    const before = make();
    Object.assign(at(before.createDraft(CP, 100_000, 'separate', null), 'waiting'), { replaced: true });
    before.createDraft(CP, 105_000, 'separate', null);
    assert.deepEqual((await reopened(before.list())).items.map((it) => it.amount), [105_000]);
  });

  it('보내기 전에 멈춘 뒤 같은 거래처와 금액을 새로 부탁했으면 앞 건은 되살리지 않는다. 금액이나 품목이 다르면 되살린다', async () => {
    const back = async (again: number, item = '9월 관리비') => {
      const before = make();
      const was = before.createDraft(CP, 100_000, 'separate', null);
      Object.assign(was, { item: '9월 관리비', status: 'attention', redo: true, endedAt: was.madeAt + 1_000 });
      Object.assign(before.createDraft(CP, again, 'separate', null), { item, madeAt: was.madeAt + 2_000, status: 'done' });
      return (await reopened(before.list())).items.map((it) => it.amount);
    };
    assert.deepEqual([await back(100_000), await back(200_000), await back(100_000, '10월 관리비')], [[], [100_000], [100_000]]);
  });

  it('사장님이 멈춘 건은 엔진이 멈추기 전에 앱이 꺼져도 이어 하지 않고 다음 건부터 한다. 멈추지 못했거나 브라우저만 닫혔으면 이어 하고, 보냈을 수 있으면 확인한다', async () => {
    const work = async (halt: (runs: ShellRuns, host: FakeHost, r: RunView) => Promise<unknown> | void) => {
      const host = new FakeHost();
      const before = make(host);
      const run = before.createDraft(CP, 100_000, 'separate', null);
      await before.prepare(run.id);
      Object.assign(before.createDraft(CP, 200_000, 'separate', null), { starting: true });
      await halt(before, host, run);
      return reopened(before.list());
    };
    const items = async (halt: Parameters<typeof work>[0]) => (await work(halt)).items.map((it) => [it.amount, it.draft === true]);
    assert.deepEqual(await items((runs, _host, r) => runs.stop(r.id)), [[200_000, false]]);
    const both = [[100_000, false], [200_000, true]];
    assert.deepEqual(await items(() => {}), both);
    assert.deepEqual(await items((runs) => runs.browserClosed()), both);
    assert.deepEqual(await items((runs, host, r) => {
      host.rpc = async () => Promise.reject(new Error('engine_exit'));
      return assert.rejects(runs.stop(r.id));
    }), both);
    const sent = await work(async (runs, _host, r) => {
      await runs.stop(r.id);
      at(r, 'issuing');
    });
    assert.deepEqual([sent.items.map((it) => it.amount), sent.approved.map((a) => a.from).length], [[200_000], 1]);
  });

  it('수정 발급은 고치던 수정 카드로 돌아오고, 같은 금액의 새 세금계산서가 되지 않는다', async () => {
    const runs = make();
    const src = { approvalNo: '20261221-10000001-00000001', issueDate: dayOffset(-1), issuedOn: dayOffset(-1), counterpartyId: CP.id, counterpartBizNo: CP.bizNo, counterpartName: CP.name, item: CP.item, supply: 100_000, tax: 10_000 };
    const amend = at(runs.createAmendFrom(src, 'wrong_entry', { issueDate: dayOffset(-1), supply: 300_000, tax: 30_000, item: CP.item, counterpartBizNo: CP.bizNo }), 'waiting');
    assert.equal(amend.total, 330_000);
    const after = make();
    const back = after.restore((await reopened([amend])).items)!;
    assert.deepEqual([back.status, back.total, back.amend], ['draft', 330_000, amend.amend]);
  });

  it('수정 발급은 여러 건을 한 번에 승인하는 묶음에 들어가지 않는다', () => {
    const runs = make();
    const src = { approvalNo: '20261221-10000001-00000001', issueDate: dayOffset(-1), issuedOn: dayOffset(-1), counterpartyId: CP.id, counterpartBizNo: CP.bizNo, counterpartName: CP.name, item: CP.item, supply: 100_000, tax: 10_000 };
    const amend = runs.createAmendFrom(src, 'wrong_entry', { issueDate: dayOffset(-1), supply: 300_000, tax: 30_000, item: CP.item, counterpartBizNo: CP.bizNo });
    const made = [runs.createDraft(CP, 100_000, 'separate', null), amend, runs.createDraft(CP, 200_000, 'separate', null)];
    assert.equal(runs.makeBatch([made[0]!.id, amend.id]), null);
    const batch = runs.makeBatch(made.map((r) => r.id))!;
    assert.deepEqual(runs.batchRuns(batch).map((r) => r.supply), [100_000, 200_000]);
    assert.equal(amend.batch, undefined);
  });

  it('승인한 건은 장부에 보낸 적이 없을 때만 새 승인을 받게 되살리고, 보냈을 수 있으면 다시 만들지 않는다', async () => {
    const runs = make();
    const run = at(runs.createDraft(CP, 400_000, 'separate', null), 'issuing');
    const work = await reopened([run]);
    const plan = (kind?: 'issued' | 'unsure' | 'not_issued' | 'stopped_before_gate') => {
      const p = resumePlan(work, kind ? [{ runId: run.id, kind, approvalNo: kind === 'issued' ? '20261222-10000001-00000001' : null }] : []);
      return [p.items.map((it) => it.from), p.unsure.map((a) => a.state)];
    };
    assert.deepEqual(plan('stopped_before_gate'), [[run.id], []]);
    assert.deepEqual(plan('not_issued'), [[run.id], []]);
    assert.deepEqual(plan('unsure'), [[], ['unsure']]);
    assert.deepEqual(plan('issued'), [[], ['committed']]);
    assert.deepEqual(plan(), [[], ['unsure']]);
  });

  it('승인 대기로 적혔어도 장부에 보낸 자국이 있으면 되살리지 않는다', async () => {
    const run = at(make().createDraft(CP, 400_000, 'separate', null), 'waiting');
    const work = await reopened([run]);
    for (const kind of ['issued', 'unsure'] as const) assert.deepEqual(resumePlan(work, [{ runId: run.id, kind, approvalNo: null }]).items, []);
    assert.equal(resumePlan(work, []).items.length, 1);
  });

  it('승인 뒤 홈택스를 사장님께 넘겼던 건은 장부에 줄이 없어도, [이어서] 뒤 다시 승인을 기다려도 새 건으로 만들지 않는다', async () => {
    const host = new FakeHost();
    const runs = make(host);
    const run = at(runs.createDraft(CP, 400_000, 'separate', null), 'issuing');
    const plan = async (kind: 'stopped_before_gate' | 'not_issued') => {
      const p = resumePlan(await reopened([run]), [{ runId: run.id, kind, approvalNo: null }]);
      return [p.items.map((it) => it.from), p.unsure.map((a) => a.from)];
    };
    host.emit('run', { runId: run.id, type: 'handoff', phase: 'sign', code: 'issue.lock_lost' });
    assert.deepEqual([run.handoff?.kind, run.turn?.text], ['login', '다른 PC와 겹치는지 다시 확인해야 해요']);
    assert.deepEqual(await plan('stopped_before_gate'), [[], [run.id]]);
    assert.deepEqual(await plan('not_issued'), [[], [run.id]]);
    assert.deepEqual(resumePlan(await reopened([run]), [{ runId: run.id, kind: 'not_issued', approvalNo: null, closed: true }]).items.map((it) => it.from), [run.id], '원장이 발급 안 됨으로 닫았으면 새 승인을 받게 되살린다');

    await runs.resume(run.id);
    run.status = 'waiting';
    assert.deepEqual(await plan('stopped_before_gate'), [[], [run.id]]);
    assert.equal(runs.replaceable(run.id), false);
    host.emit('run', { runId: run.id, type: 'end', status: 'in_doubt', code: 'step.timeout' });
    assert.deepEqual([run.status, run.redo, run.inDoubt], ['attention', false, true]);
  });

  it('승인 전에 로그인한 홈택스 창을 넘긴 건은 발급목록을 보고 끝났을 때만 다시 만들 수 있다', () => {
    for (const [end, redo] of [['failed', true], ['in_doubt', false]] as const) {
      const host = new FakeHost();
      const run = at(make(host).createDraft(CP, 400_000, 'separate', null), 'preparing');
      host.emit('run', { runId: run.id, type: 'handoff', phase: 'form', code: 'step.fallback', formOpen: true });
      assert.equal(run.handUnchecked, true);
      host.emit('run', { runId: run.id, type: 'end', status: end, code: 'step.timeout' });
      assert.deepEqual([run.status, run.redo, run.inDoubt], ['attention', redo, !redo], end);
    }
  });

  it('넘긴 뒤 홈택스 발급목록에서 발급되지 않은 것을 확인한 건은 다시 새 승인을 받게 되살린다', async () => {
    const host = new FakeHost();
    const run = at(make(host).createDraft(CP, 400_000, 'separate', null), 'issuing');
    host.emit('run', { runId: run.id, type: 'handoff', phase: 'sign', code: 'sign.waiting' });
    host.emit('run', { runId: run.id, type: 'phase', phase: 'verify', state: 'now' });
    host.emit('run', { runId: run.id, type: 'phase', phase: 'verify', state: 'done' });
    at(run, 'waiting').handoff = null;
    assert.deepEqual(resumePlan(await reopened([run]), [{ runId: run.id, kind: 'not_issued', approvalNo: null }]).items.map((it) => it.from), [run.id]);
  });

  it('발급됐는지 모르는 건이 남아 있으면 이어 하던 다른 건은 스스로 시작하지 않고 카드로만 돌아온다', async () => {
    const runs = make();
    const sent = at(runs.createDraft(CP, 400_000, 'separate', null), 'issuing');
    const next = at(runs.createDraft(CP, 500_000, 'separate', null), 'preparing');
    const work = await reopened([sent, next]);
    const drafts = (kind: 'issued' | 'unsure') => resumePlan(work, [{ runId: sent.id, kind, approvalNo: kind === 'issued' ? '20261222-10000001-00000001' : null }]).items.map((it) => [it.from, it.draft === true]);
    assert.deepEqual(drafts('unsure'), [[next.id, true]]);
    assert.deepEqual(drafts('issued'), [[next.id, false]]);
  });

  it('증명서는 세금계산서 안내에 섞지 않는다', async () => {
    const cert = at(make().createCertDraft('H-03', {}), 'issuing');
    const { items, approved, certs } = await reopened([cert]);
    assert.deepEqual([items, approved, certs], [[], [], [{ from: cert.id, madeAt: cert.madeAt, code: 'H-03', inputs: {} }]]);
  });

  it('받지 못한 증명서는 사흘까지 이어 받는다', async () => {
    const hour = 3_600_000;
    const list = [at(make().createCertDraft('H-03', {}), 'issuing')];
    const kept = async (h: number) => (await reopened(list, h * hour)).certs.length;
    assert.deepEqual([await kept(7), await kept(71), await kept(73)], [1, 1, 0]);
  });
});
