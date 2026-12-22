import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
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

async function reopened(list: RunView[], after = 1_000) {
  let kept: string | null = null;
  const port = { save: async (v: string | null) => void (kept = v), take: async () => kept };
  await new RunResumeStore(port).save(pendingWork(list, () => false, () => CP.email), 1_000);
  return new RunResumeStore(port).take(1_000 + after);
}

describe('앱이 꺼졌다 켜진 뒤 이어하기', () => {
  it('승인 전에 멈춘 수정 발급은 같은 금액의 새 세금계산서로 되살리지 않는다', async () => {
    const runs = make();
    const src = { approvalNo: '20261221-10000001-00000001', issueDate: dayOffset(-1), issuedOn: dayOffset(-1), counterpartyId: CP.id, counterpartBizNo: CP.bizNo, counterpartName: CP.name, item: CP.item, supply: 100_000, tax: 10_000 };
    const amend = at(runs.createAmendFrom(src, 'wrong_entry', { issueDate: dayOffset(-1), supply: 300_000, tax: 30_000, item: CP.item, counterpartBizNo: CP.bizNo }), 'waiting');
    assert.equal(amend.total, 330_000);
    const plain = at(runs.createDraft(CP, 400_000, 'separate', null), 'waiting');
    assert.deepEqual((await reopened([amend, plain])).items.map((it) => it.from), [plain.id]);
  });

  it('승인한 건은 장부에 보낸 적이 없을 때만 새 승인을 받게 되살리고, 보냈을 수 있으면 다시 만들지 않는다', async () => {
    const runs = make();
    const run = at(runs.createDraft(CP, 400_000, 'separate', null), 'issuing');
    const work = await reopened([run]);
    const plan = (kind?: 'issued' | 'unsure' | 'not_issued' | 'stopped_before_gate') => {
      const p = resumePlan(work, kind ? [{ runId: run.id, kind }] : []);
      return [p.items.map((it) => it.from), p.unsure.map((a) => a.from)];
    };
    assert.deepEqual(plan('stopped_before_gate'), [[run.id], []]);
    assert.deepEqual(plan('not_issued'), [[run.id], []]);
    assert.deepEqual(plan('unsure'), [[], [run.id]]);
    assert.deepEqual(plan('issued'), [[], []]);
    assert.deepEqual(plan(), [[], [run.id]]);
  });

  it('승인 대기로 적혔어도 장부에 보낸 자국이 있으면 되살리지 않는다', async () => {
    const run = at(make().createDraft(CP, 400_000, 'separate', null), 'waiting');
    const work = await reopened([run]);
    for (const kind of ['issued', 'unsure'] as const) assert.deepEqual(resumePlan(work, [{ runId: run.id, kind }]).items, []);
    assert.equal(resumePlan(work, []).items.length, 1);
  });

  it('승인 뒤 홈택스를 사장님께 넘겼던 건은 장부에 줄이 없어도, [이어서] 뒤 다시 승인을 기다려도 새 건으로 만들지 않는다', async () => {
    const host = new FakeHost();
    const runs = make(host);
    const run = at(runs.createDraft(CP, 400_000, 'separate', null), 'issuing');
    const plan = async (kind: 'stopped_before_gate' | 'not_issued') => {
      const p = resumePlan(await reopened([run]), [{ runId: run.id, kind }]);
      return [p.items.map((it) => it.from), p.unsure.map((a) => a.from)];
    };
    host.emit('run', { runId: run.id, type: 'handoff', phase: 'sign', code: 'issue.lock_lost' });
    assert.deepEqual([run.handoff?.kind, run.turn?.text], ['login', '다른 PC와 겹치는지 다시 확인해야 해요']);
    assert.deepEqual(await plan('stopped_before_gate'), [[], [run.id]]);
    assert.deepEqual(await plan('not_issued'), [[], [run.id]]);

    await runs.resume(run.id);
    run.status = 'waiting';
    assert.deepEqual(await plan('stopped_before_gate'), [[], [run.id]]);
    assert.equal(runs.replaceable(run.id), false);
    host.emit('run', { runId: run.id, type: 'end', status: 'failed', code: 'step.timeout' });
    assert.deepEqual([run.status, run.redo], ['attention', false]);
    assert.deepEqual(await reopened([run]), { items: [], approved: [], certs: [] });
  });

  it('넘긴 뒤 홈택스 발급목록에서 발급되지 않은 것을 확인한 건은 다시 새 승인을 받게 되살린다', async () => {
    const host = new FakeHost();
    const run = at(make(host).createDraft(CP, 400_000, 'separate', null), 'issuing');
    host.emit('run', { runId: run.id, type: 'handoff', phase: 'sign', code: 'sign.waiting' });
    host.emit('run', { runId: run.id, type: 'phase', phase: 'verify', state: 'now' });
    host.emit('run', { runId: run.id, type: 'phase', phase: 'verify', state: 'done' });
    at(run, 'waiting').handoff = null;
    assert.deepEqual(resumePlan(await reopened([run]), [{ runId: run.id, kind: 'not_issued' }]).items.map((it) => it.from), [run.id]);
  });

  it('증명서는 세금계산서 안내에 섞지 않는다', async () => {
    const cert = at(make().createCertDraft('H-03', {}), 'issuing');
    const { items, approved, certs } = await reopened([cert]);
    assert.deepEqual([items, approved, certs], [[], [], [{ from: cert.id, code: 'H-03', inputs: {} }]]);
  });

  it('받지 못한 증명서는 사흘까지, 세금계산서는 6시간까지 이어한다', async () => {
    const hour = 3_600_000;
    const runs = make();
    const list = [at(runs.createCertDraft('H-03', {}), 'issuing'), at(runs.createDraft(CP, 400_000, 'separate', null), 'waiting')];
    const kept = async (h: number) => Object.values(await reopened(list, h * hour)).map((x) => x.length).join();
    assert.deepEqual([await kept(5), await kept(7), await kept(71), await kept(73)], ['1,0,1', '0,0,1', '0,0,1', '0,0,0']);
  });
});
