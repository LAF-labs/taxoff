import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { buildGateRequest } from '@sax/engine/gate';
import { interpret, type Counterparty, type RunView } from '../apps/desktop/src/shell-model.ts';
import { AUTO_RETRY_NOTE, ShellRuns } from '../apps/desktop/src/shell-runs.ts';
import { FakeEl, shownText, type FakeNode } from './fake-dom.ts';

const V = await import('../apps/desktop/static/shell/shell-views.js');
const act = new Proxy({ stepsOpen: new Set<string>(), supplier: () => '가나다컴퍼니' } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => {}) });
const buttons = (n: FakeNode): string[] => (n instanceof FakeEl ? [...(n.tagName === 'button' ? [n.textContent] : []), ...n.children.flatMap(buttons)] : []);
const card = (r: RunView) => {
  const el = V.taskCard(r, act) as FakeNode;
  return { text: shownText(el).join(' '), buttons: buttons(el).filter((b) => b !== '단계 보기') };
};
const READBACK = {
  supplierBizNo: '1234567891', supplierName: '가나다컴퍼니', counterpartBizNo: '4182577343', counterpartName: 'C테크', counterpartEmail: 'billing@ctech.example',
  itemName: '교육 용역', itemCount: '1', supplyAmount: '400000', taxAmount: '40000', totalAmount: '440000', issueDate: '2026-11-05', remark: '', receiptType: '영수',
};
const APPROVAL = '20261228-41000012-00000125';

const CPS: Counterparty[] = [{ id: 'cp-c', name: 'C테크', bizNo: '4182577343', rep: '최다라', email: 'billing@ctech.example', item: '교육 용역', status: '계속사업자', checkedOn: '', lastIssuedOn: null }];

class FakeHost extends EventEmitter {
  readonly calls: Array<[string, unknown]> = [];
  async control(): Promise<unknown> {
    return {};
  }
  async rpc(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    this.calls.push([method, params]);
    return {};
  }
}
const tick = () => new Promise((r) => setTimeout(r, 20));

async function started(prepare?: (id: string) => Promise<unknown>) {
  const host = new FakeHost();
  const runs = new ShellRuns(host, { counterparties: () => CPS, auth: () => '공동인증서', ...(prepare ? { prepare } : {}) });
  const d = interpret('C테크에 40만원 세금계산서', null, 'business', runs);
  assert.ok(d.kind === 'draft');
  await runs.prepare(d.run.id);
  return { host, runs, id: d.run.id };
}

describe('승인 전 일시 오류: 같은 내용으로 자동 1회 다시', () => {
  it('화면이 늦어 끝나면 새 실행을 스스로 시작하고, 거기서 또 끝나면 다시 하지 않는다', async () => {
    const { host, runs, id } = await started();
    host.emit('run', { runId: id, type: 'end', status: 'failed', code: 'step.timeout' });
    await tick();
    const again = runs.list().find((r) => r.autoRetryOf === id);
    assert.ok(again, '다시 한 실행이 생긴다');
    assert.equal(again.info, AUTO_RETRY_NOTE);
    assert.equal(again.notices, undefined, '다시 하는 것은 문제가 아니라 주의 면에 넣지 않는다');
    assert.equal(again.total, runs.get(id)!.total);
    assert.equal(host.calls.filter(([m]) => m === 'run.start').length, 2);
    host.emit('run', { runId: again.id, type: 'end', status: 'failed', code: 'step.timeout' });
    await tick();
    assert.equal(runs.list().filter((r) => r.autoRetryOf).length, 1, '두 번째 실패는 다시 하지 않는다');
    assert.equal(runs.get(again.id)!.status, 'attention');
  });

  it('입력값 문제, 사람이 멈춤, 확인 필요는 다시 하지 않는다', async () => {
    for (const e of [
      { status: 'failed', code: 'counterpart.bizno_rejected' },
      { status: 'stopped', code: 'run.stopped' },
      { status: 'in_doubt', code: 'verify.unknown' },
      { status: 'failed', code: 'portal.blocked' },
    ]) {
      const { host, runs, id } = await started();
      host.emit('run', { runId: id, type: 'end', ...e });
      await tick();
      assert.equal(runs.list().some((r) => r.autoRetryOf), false, e.code);
    }
  });
});

describe('스스로 다시 한 뒤의 앞 카드', () => {
  it('앞 카드는 한 줄로 접히고 단추가 없다. 새 카드가 발급된 뒤에도 같다', async () => {
    const { host, runs, id } = await started();
    host.emit('run', { runId: id, type: 'end', status: 'failed', code: 'step.timeout' });
    await tick();
    const again = runs.list().find((r) => r.autoRetryOf === id)!;
    assert.deepEqual([runs.get(id)!.restartedAs, card(runs.get(id)!).buttons], [again.id, []]);
    assert.match(card(runs.get(id)!).text, /새로 다시 시작했어요/);
    assert.doesNotMatch(card(runs.get(id)!).text, /다시 준비/);
    host.emit('gate', buildGateRequest({ runId: again.id, gateStepId: 's20', readback: READBACK, reserved: [], packageDigest: '0'.repeat(64), authorizes: ['s21'], intentId: 'i-1', waitMs: 1000 }));
    runs.approved(again.id);
    host.emit('run', { runId: again.id, type: 'end', status: 'success', approvalNo: APPROVAL, mailConfirmed: true });
    await tick();
    assert.deepEqual([runs.get(again.id)!.status, card(runs.get(id)!).buttons, runs.redraft(id).id], ['done', [], again.id]);
  });

  it('스스로 다시 시작하지 못하면 새 카드는 다시 하고 있다고 말하지 않고, 눌러서 시작할 수 있다', async () => {
    const { host, runs, id } = await started(async () => {
      throw new Error('throttled.rate:30');
    });
    host.emit('run', { runId: id, type: 'end', status: 'failed', code: 'step.timeout' });
    await tick();
    const again = runs.list().find((r) => r.autoRetryOf === id)!;
    assert.deepEqual([again.status, again.info, runs.get(id)!.restarting], ['draft', undefined, false]);
    assert.doesNotMatch(card(again).text, /한 번 더 하고 있어요/);
    await runs.prepare(again.id);
    assert.equal(runs.get(again.id)!.status, 'preparing');
  });
});

describe('대화로 고쳐 새 카드로 바뀐 앞 카드가 저절로 실패하면', () => {
  for (const [when, code, wake] of [['PC가 막 깨어난 뒤', 'step.timeout', true], ['홈택스 점검', 'portal.maintenance', false]] as const) {
    it(`앞 금액으로 스스로 다시 시작하지 않고, 접힌 채 단추가 없다: ${when}`, async () => {
      const { host, runs, id } = await started();
      if (wake) runs.woke();
      runs.get(id)!.replaced = true;
      host.emit('run', { runId: id, type: 'end', status: 'failed', code, ...(wake ? {} : { maintenanceUntil: new Date(Date.now() - 300_000).toISOString() }) });
      await tick();
      assert.equal(runs.list().length, 1);
      assert.deepEqual(card(runs.get(id)!).buttons, []);
      assert.match(card(runs.get(id)!).text, /고친 값으로 바꿨어요/);
    });
  }
  it('멈춰 달라는 요청보다 실패가 먼저 닿아도 스스로 다시 시작하지 않는다', async () => {
    const { host, runs, id } = await started();
    void runs.stop(id);
    host.emit('run', { runId: id, type: 'end', status: 'failed', code: 'step.timeout' });
    await tick();
    assert.deepEqual([runs.list().length, host.calls.filter(([m]) => m === 'run.start').length], [1, 1]);
  });
});

describe('[다시 준비]로 만든 새 카드를 지우면', () => {
  it('앞 카드가 다시 펴지고 [다시 준비]가 돌아온다', async () => {
    const { host, runs, id } = await started();
    host.emit('run', { runId: id, type: 'end', status: 'failed', code: 'counterpart.bizno_rejected' });
    await tick();
    const next = runs.redraft(id);
    assert.deepEqual(card(runs.get(id)!).buttons, []);
    runs.discardDraft(next.id);
    assert.deepEqual([runs.get(id)!.restartedAs, card(runs.get(id)!).buttons], [undefined, ['다시 준비']]);
    assert.notEqual(runs.redraft(id).id, next.id);
  });

  it('새 카드를 [취소]해도 앞 카드가 다시 펴지고, 다시 누르면 또 새 카드가 이어 받는다', async () => {
    const { host, runs, id } = await started();
    host.emit('run', { runId: id, type: 'end', status: 'failed', code: 'counterpart.bizno_rejected' });
    await tick();
    const next = runs.redraft(id);
    await runs.stop(next.id);
    assert.deepEqual([runs.get(next.id)!.status, runs.get(id)!.restartedAs, card(runs.get(id)!).buttons], ['stopped', undefined, ['다시 준비']]);
    const third = runs.redraft(id);
    assert.deepEqual([third.id !== next.id, runs.get(id)!.restartedAs, card(runs.get(id)!).buttons], [true, third.id, []]);
  });
});

describe('승인한 뒤 보낸 것 없이 끝난 건', () => {
  it('엔진이 보내지 않았다고 끝내면 [다시 준비]가 있다. 스스로 다시 하지는 않는다', async () => {
    const { host, runs, id } = await started();
    host.emit('gate', buildGateRequest({ runId: id, gateStepId: 's20', readback: READBACK, reserved: [], packageDigest: '0'.repeat(64), authorizes: ['s21'], intentId: 'i-1', waitMs: 1000 }));
    runs.approved(id);
    host.emit('run', { runId: id, type: 'end', status: 'failed', code: 'step.timeout' });
    await tick();
    const r = runs.get(id)!;
    assert.deepEqual([r.status, r.inDoubt, r.redo, runs.list().length], ['attention', false, true, 1]);
    assert.deepEqual(card(r).buttons, ['다시 준비']);
    assert.match(card(r).text, /아무것도 발급하지 않았어요/);
  });

  it('홈택스 점검으로 끝나도 점검 뒤에 스스로 다시 하지 않고 [다시 시작]을 둔다', async () => {
    const { host, runs, id } = await started();
    host.emit('gate', buildGateRequest({ runId: id, gateStepId: 's20', readback: READBACK, reserved: [], packageDigest: '0'.repeat(64), authorizes: ['s21'], intentId: 'i-1', waitMs: 1000 }));
    runs.approved(id);
    host.emit('run', { runId: id, type: 'end', status: 'failed', code: 'portal.maintenance', maintenanceUntil: new Date(Date.now() + 3_600_000).toISOString() });
    await tick();
    const r = runs.get(id)!;
    assert.deepEqual([r.status, r.maintenance, r.redo], ['attention', { until: null }, true]);
    assert.deepEqual(card(r).buttons, ['다시 시작']);
    assert.doesNotMatch(card(r).text, /자동으로/);
  });

  it('발급됐는지 모르고 끝나면 예전처럼 다시 만들 수 없다', async () => {
    const { host, runs, id } = await started();
    host.emit('gate', buildGateRequest({ runId: id, gateStepId: 's20', readback: READBACK, reserved: [], packageDigest: '0'.repeat(64), authorizes: ['s21'], intentId: 'i-1', waitMs: 1000 }));
    runs.approved(id);
    host.emit('run', { runId: id, type: 'end', status: 'in_doubt', code: 'verify.unknown' });
    await tick();
    const r = runs.get(id)!;
    assert.deepEqual([r.status, r.inDoubt, r.redo], ['attention', true, false]);
    assert.throws(() => runs.redraft(id), /not_redoable/);
  });
});
