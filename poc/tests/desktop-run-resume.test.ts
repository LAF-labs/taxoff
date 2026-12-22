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
const make = () => new ShellRuns(new FakeHost(), { counterparties: () => [CP], auth: () => '공동인증서' });
const at = (r: RunView, status: 'waiting' | 'issuing') => Object.assign(r, { status });

async function reopened(list: RunView[]) {
  let kept: string | null = null;
  const port = { save: async (v: string | null) => void (kept = v), take: async () => kept };
  await new RunResumeStore(port).save(pendingWork(list, () => false, () => CP.email), 1_000);
  return new RunResumeStore(port).take(2_000);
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

  it('증명서는 세금계산서 안내에 섞지 않는다', async () => {
    const cert = at(make().createCertDraft('H-03', {}), 'issuing');
    assert.deepEqual(await reopened([cert]), { items: [], approved: [] });
  });
});
