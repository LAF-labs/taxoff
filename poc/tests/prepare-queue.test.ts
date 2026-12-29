import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { interpret, type Counterparty } from '../apps/desktop/src/shell-model.ts';
import { prepareQueue, type PrepareQueue } from '../apps/desktop/src/prepare-queue.ts';
import { QUEUED_NOTE, REPLACING_NOTE, SAME_NOTE, ShellRuns } from '../apps/desktop/src/shell-runs.ts';

const CPS: Counterparty[] = ['A', 'B', 'C'].map((n, i) => ({ id: `cp-${n}`, name: `${n}상사`, bizNo: ['4182577343', '1234567891', '2208162517'][i]!, rep: '홍길동', email: `${n.toLowerCase()}@example.com`, item: '용역', status: '계속사업자', checkedOn: '', lastIssuedOn: null }));
const APPROVAL = '20261228-41000012-00000125';

class FakeHost extends EventEmitter {
  readonly calls: Array<[string, string]> = [];
  stopFails = 0;
  startGate: Promise<void> | null = null;
  async control(): Promise<unknown> {
    return {};
  }
  async rpc(method: string, params: { runId?: string } = {}): Promise<unknown> {
    this.calls.push([method, params.runId ?? '']);
    if (method === 'run.start') await this.startGate;
    if (method === 'run.stop' && this.stopFails-- > 0) throw new Error('rpc.timeout');
    return method === 'run.stop' ? { stopped: true } : {};
  }
  started(): string[] {
    return this.calls.filter(([m]) => m === 'run.start').map(([, id]) => id);
  }
}
const tick = () => new Promise((r) => setTimeout(r, 20));

function wired(before: (id: string) => Promise<void> = async () => {}) {
  const host = new FakeHost();
  const log: string[] = [];
  const q: { now?: PrepareQueue } = {};
  const runs = new ShellRuns(host, { counterparties: () => CPS, auth: () => '공동인증서', prepare: (id) => q.now!.prepareNow(id) });
  const queue = (q.now = prepareQueue(runs, (name, data) => log.push(`${name} ${data.code ?? ''}`.trim()), async (id) => {
    runs.markStarting(id, true);
    await before(id);
    return runs.prepare(id);
  }));
  const ask = async (text: string): Promise<string> => {
    const d = interpret(text, null, 'business', runs);
    assert.ok(d.kind === 'draft');
    if (!queue.queueIfBusy(d.run.id)) void queue.prepareNow(d.run.id).catch((e: Error) => log.push(`start_failed ${e.message}`));
    await tick();
    return d.run.id;
  };
  const end = async (id: string, e: Record<string, unknown>) => {
    host.emit('run', { runId: id, type: 'end', ...e });
    await tick();
  };
  const seen = (...ids: string[]) => ids.map((id) => [runs.get(id)!.status, runs.get(id)!.info ?? null]);
  return { host, runs, queue, log, ask, end, seen };
}

describe('앞 건이 도는 동안 부탁한 건', () => {
  it('셋을 이어 부탁하면 부탁한 순서대로 모두 시작한다', async () => {
    const { host, ask, end, seen, log } = wired();
    const a = await ask('A상사에 10만원 세금계산서');
    const b = await ask('B상사에 20만원 세금계산서');
    const c = await ask('C상사에 30만원 세금계산서');
    assert.deepEqual(seen(a, b, c), [['preparing', null], ['draft', QUEUED_NOTE], ['draft', QUEUED_NOTE]]);
    await end(a, { status: 'success', approvalNo: APPROVAL });
    assert.deepEqual(seen(b, c), [['preparing', null], ['draft', QUEUED_NOTE]]);
    await end(b, { status: 'failed', code: 'counterpart.bizno_rejected' });
    assert.deepEqual(seen(c), [['preparing', null]]);
    assert.deepEqual([host.started(), log.filter((x) => /failed/.test(x))], [[a, b, c], []]);
  });

  it('발급은 됐지만 엔진이 아직 확인하는 동안 부탁한 건은 확인이 끝나면 시작한다', async () => {
    const { host, runs, ask, end, seen, log } = wired();
    const a = await ask('A상사에 10만원 세금계산서');
    host.emit('run', { runId: a, type: 'issued', approvalNo: APPROVAL });
    assert.deepEqual([runs.get(a)!.status, runs.get(a)!.settling], ['done', true]);
    const b = await ask('B상사에 20만원 세금계산서');
    assert.deepEqual(seen(b), [['draft', QUEUED_NOTE]]);
    await end(a, { status: 'success', approvalNo: APPROVAL });
    assert.deepEqual([seen(b), host.started(), log], [[['preparing', null]], [a, b], ['main.prepare_queued']]);
  });

  it('앞 건이 아직 시작을 기다리는 동안 부탁한 건도 차례를 기다린다', async () => {
    let open = (): void => {};
    let hold: Promise<void> | null = new Promise<void>((r) => (open = r));
    const { host, ask, end, seen, log } = wired(async () => {
      const wait = hold;
      hold = null;
      await wait;
    });
    const a = await ask('A상사에 10만원 세금계산서');
    const b = await ask('B상사에 20만원 세금계산서');
    assert.deepEqual(seen(a, b), [['draft', null], ['draft', QUEUED_NOTE]]);
    open();
    await tick();
    assert.deepEqual(seen(a, b), [['preparing', null], ['draft', QUEUED_NOTE]]);
    await end(a, { status: 'success', approvalNo: APPROVAL });
    assert.deepEqual([seen(b), host.started(), log], [[['preparing', null]], [a, b], ['main.prepare_queued']]);
  });

  it('앞에 있는 건과 같은 계산서는 스스로 시작하지 않는다. 돌고 있는 건이든 기다리는 건이든 같다', async () => {
    const { host, runs, ask, end, seen } = wired();
    const a = await ask('A상사에 10만원 세금계산서');
    const b = await ask('B상사에 20만원 세금계산서');
    const a2 = await ask('A상사에 10만원 세금계산서');
    const b2 = await ask('B상사에 20만원 세금계산서');
    assert.deepEqual(seen(a2, b2), [['draft', SAME_NOTE], ['draft', SAME_NOTE]]);
    await end(a, { status: 'success', approvalNo: APPROVAL });
    assert.deepEqual(seen(b, a2, b2), [['preparing', null], ['draft', SAME_NOTE], ['draft', SAME_NOTE]]);
    await end(b, { status: 'success', approvalNo: APPROVAL });
    assert.deepEqual([seen(a2, b2), host.started(), runs.anyActive()], [[['draft', null], ['draft', null]], [a, b], false]);
  });

  it('도는 묶음에서 차례를 기다리는 줄과 같은 계산서도 스스로 시작하지 않는다', async () => {
    const { runs, queue, ask, seen } = wired();
    const [a, b] = [CPS[0]!, CPS[1]!].map((cp, i) => runs.createDraft(cp, (i + 1) * 100_000, null, null).id);
    runs.makeBatch([a!, b!]);
    void queue.prepareNow(a!);
    const b2 = await ask('B상사에 20만원 세금계산서');
    assert.deepEqual(seen(a!, b!, b2), [['preparing', null], ['draft', null], ['draft', SAME_NOTE]]);
  });

  it('시작을 기다리다 취소한 건과 같은 계산서를 다시 부탁하면 바로 시작한다', async () => {
    let open = (): void => {};
    let hold: Promise<void> | null = new Promise<void>((r) => (open = r));
    const { host, runs, ask, seen } = wired(async () => {
      const wait = hold;
      hold = null;
      await wait;
    });
    const a = await ask('A상사에 10만원 세금계산서');
    await runs.stop(a);
    const a2 = await ask('A상사에 10만원 세금계산서');
    open();
    await tick();
    assert.deepEqual([seen(a, a2), host.started()], [[['stopped', null], ['preparing', null]], [a2]]);
  });

  it('같은 건이라 서 있던 카드는 값을 고치면 다른 건처럼 차례에 선다. 같았던 앞 건을 고쳐도 그렇다', async () => {
    const { host, runs, ask, end, seen } = wired();
    const a = await ask('A상사에 10만원 세금계산서');
    const b = await ask('B상사에 20만원 세금계산서');
    const b2 = await ask('B상사에 20만원 세금계산서');
    const c = await ask('C상사에 30만원 세금계산서');
    const c2 = await ask('C상사에 30만원 세금계산서');
    assert.deepEqual(seen(b2, c2), [['draft', SAME_NOTE], ['draft', SAME_NOTE]]);
    runs.updateDraft(b2, { amount: 250_000 });
    runs.updateDraft(c, { amount: 350_000 });
    await tick();
    assert.deepEqual(seen(b, b2, c, c2), [['draft', QUEUED_NOTE], ['draft', QUEUED_NOTE], ['draft', QUEUED_NOTE], ['draft', QUEUED_NOTE]]);
    for (const id of [a, b, c, b2]) await end(id, { status: 'success', approvalNo: APPROVAL });
    assert.deepEqual([seen(c2), host.started()], [[['preparing', null]], [a, b, c, b2, c2]]);
  });

  it('고친 카드가 기다리던 다른 건과 같아졌다가 또 고쳐지면, 멈춘 준비의 자리에서 시작한다', async () => {
    const { host, runs, queue, ask, end, seen } = wired();
    const a = await ask('A상사에 10만원 세금계산서');
    const b = await ask('A상사에 30만원 세금계산서');
    const a2 = runs.createDraft(CPS[0]!, 300_000, null, null).id;
    queue.stopReplaced(a, a2);
    assert.equal(queue.queueIfBusy(a2), true);
    assert.deepEqual(seen(b, a2), [['draft', QUEUED_NOTE], ['draft', SAME_NOTE]]);
    runs.updateDraft(a2, { amount: 350_000 });
    queue.stopReplaced(a, a2);
    await tick();
    assert.deepEqual(seen(b, a2), [['draft', QUEUED_NOTE], ['draft', REPLACING_NOTE]]);
    await end(a, { status: 'stopped', code: 'run.stopped' });
    await end(a2, { status: 'success', approvalNo: APPROVAL });
    assert.deepEqual([seen(b), host.started()], [[['preparing', null]], [a, a2, b]]);
  });

  it('서로 다른 계산서를 고치는 두 카드는 금액과 품목이 같아도 같은 건이 아니라서 차례를 기다린다', async () => {
    const { runs, queue, ask, seen } = wired();
    await ask('B상사에 20만원 세금계산서');
    const cp = CPS[0]!;
    const [x, y] = ['20261221-10000001-00000001', '20261222-10000001-00000002'].map((approvalNo) =>
      runs.createAmendFrom({ approvalNo, issueDate: '2026-12-21', issuedOn: '2026-12-21', counterpartyId: cp.id, counterpartBizNo: cp.bizNo, counterpartName: cp.name, item: '용역', supply: 100_000, tax: 10_000 }, 'wrong_entry', { issueDate: '2026-12-21', supply: 300_000, tax: 30_000, item: '용역', counterpartBizNo: cp.bizNo }).id,
    );
    assert.deepEqual([queue.queueIfBusy(x!), queue.queueIfBusy(y!), seen(x!, y!)], [true, true, [['draft', QUEUED_NOTE], ['draft', QUEUED_NOTE]]]);
  });

  it('대화가 준비 중인 건을 고친 카드는 그 준비를 멈추고 기다리던 다른 건보다 먼저 시작한다', async () => {
    const { host, runs, queue, ask, end, seen } = wired();
    const a = await ask('A상사에 10만원 세금계산서');
    const b = await ask('B상사에 20만원 세금계산서');
    const a2 = runs.createDraft(CPS[0]!, 150_000, null, null).id;
    queue.stopReplaced(a, a2);
    assert.equal(queue.queueIfBusy(a2), true);
    await tick();
    assert.deepEqual([seen(b, a2), host.calls.filter(([m]) => m === 'run.stop')], [[['draft', QUEUED_NOTE], ['draft', REPLACING_NOTE]], [['run.stop', a]]]);
    await end(a, { status: 'stopped', code: 'run.stopped' });
    assert.deepEqual([runs.get(a)!.replaced, seen(a2, b)], [true, [['preparing', null], ['draft', QUEUED_NOTE]]]);
    await end(a2, { status: 'success', approvalNo: APPROVAL });
    assert.deepEqual([seen(b), host.started()], [[['preparing', null]], [a, a2, b]]);
  });

  it('앞 준비를 멈추라는 말이 한 번 실패해도, 고친 카드가 차례에 설 때 다시 멈춘다', async () => {
    const { host, runs, queue, ask, end, seen } = wired();
    const a = await ask('A상사에 10만원 세금계산서');
    const a2 = runs.createDraft(CPS[0]!, 150_000, null, null).id;
    host.stopFails = 1;
    queue.stopReplaced(a, a2);
    await tick();
    assert.equal(queue.queueIfBusy(a2), true);
    await tick();
    assert.deepEqual([seen(a2), host.calls.filter(([m]) => m === 'run.stop')], [[['draft', REPLACING_NOTE]], [['run.stop', a], ['run.stop', a]]]);
    await end(a, { status: 'stopped', code: 'run.stopped' });
    assert.deepEqual([runs.get(a)!.replaced, seen(a2)], [true, [['preparing', null]]]);
  });

  it('막 시작하는 건을 멈추라는 말이 엔진에 닿지 못하면 바뀌었다고 적지 않고, 고친 카드가 차례에 설 때 다시 멈춘다', async () => {
    const { host, runs, queue, ask, end, seen, log } = wired();
    let open = (): void => {};
    host.startGate = new Promise<void>((r) => (open = r));
    host.stopFails = 1;
    const a = await ask('A상사에 10만원 세금계산서');
    const a2 = runs.createDraft(CPS[0]!, 150_000, null, null).id;
    queue.stopReplaced(a, a2);
    open();
    await tick();
    assert.deepEqual([runs.get(a)!.replaced ?? false, seen(a), log.filter((x) => /replace_failed/.test(x))], [false, [['preparing', null]], ['main.prepare_replace_failed rpc.timeout']]);
    assert.equal(queue.queueIfBusy(a2), true);
    await tick();
    await end(a, { status: 'stopped', code: 'run.stopped' });
    assert.deepEqual([runs.get(a)!.replaced, seen(a2), host.calls.filter(([m]) => m === 'run.stop').length], [true, [['preparing', null]], 2]);
  });

  it('준비 중인 건과 같은 거래처에 새로 부탁한 계산서는 앞 건을 멈추지 않고 뒤에서 기다린다. 품목이 같아도 그렇다', async () => {
    const { host, runs, queue, ask, end, seen } = wired();
    const first = await ask('A상사에 10만원 세금계산서');
    const second = await ask('A상사에 30만원 세금계산서');
    const sameAgain = runs.createDraft(CPS[0]!, 100_000, null, null).id;
    runs.get(sameAgain)!.remark = '12월분';
    assert.equal(queue.queueIfBusy(sameAgain), true);
    assert.deepEqual([seen(first, second, sameAgain), host.calls.filter(([m]) => m === 'run.stop')], [[['preparing', null], ['draft', QUEUED_NOTE], ['draft', SAME_NOTE]], []]);
    await end(first, { status: 'success', approvalNo: APPROVAL });
    assert.deepEqual([seen(second), host.started()], [[['preparing', null]], [first, second]]);
    await end(second, { status: 'success', approvalNo: APPROVAL });
    assert.deepEqual([seen(sameAgain), host.started()], [[['draft', null]], [first, second]]);
  });

  it('화면이 늦어 앱이 스스로 한 번 더 하는 건이 기다리던 건보다 먼저다', async () => {
    const { host, runs, ask, end, seen, log } = wired();
    const a = await ask('A상사에 10만원 세금계산서');
    const b = await ask('B상사에 20만원 세금계산서');
    await end(a, { status: 'failed', code: 'step.timeout' });
    const again = runs.list().find((r) => r.autoRetryOf === a)!;
    assert.deepEqual([again.status, seen(b)], ['preparing', [['draft', QUEUED_NOTE]]]);
    await end(again.id, { status: 'success', approvalNo: APPROVAL });
    assert.deepEqual([seen(b), host.started(), log.filter((x) => /failed/.test(x))], [[['preparing', null]], [a, again.id, b], []]);
  });

  it('기다리는 건과 같은 거래처에 다른 계산서를 더 부탁하면 둘 다 부탁한 순서대로 시작한다', async () => {
    const { host, ask, end, seen } = wired();
    const a = await ask('A상사에 10만원 세금계산서');
    const b = await ask('B상사에 20만원 세금계산서');
    const b2 = await ask('B상사에 50만원 세금계산서');
    assert.deepEqual(seen(b, b2), [['draft', QUEUED_NOTE], ['draft', QUEUED_NOTE]]);
    await end(a, { status: 'success', approvalNo: APPROVAL });
    await end(b, { status: 'success', approvalNo: APPROVAL });
    assert.deepEqual([seen(b2), host.started()], [[['preparing', null]], [a, b, b2]]);
  });

  it('기다리는 건과 금액까지 같은 계산서를 비고만 달리 또 부탁하면 기다리던 건만 시작하고, 새 카드는 같은 건이라고 알린다', async () => {
    const { host, runs, queue, ask, end, seen } = wired();
    const a = await ask('A상사에 10만원 세금계산서');
    const b = await ask('B상사에 20만원 세금계산서');
    const b2 = runs.createDraft(CPS[1]!, 200_000, null, null).id;
    runs.get(b2)!.remark = '12월분';
    assert.equal(queue.queueIfBusy(b2), true);
    assert.deepEqual(seen(b, b2), [['draft', QUEUED_NOTE], ['draft', SAME_NOTE]]);
    await end(a, { status: 'success', approvalNo: APPROVAL });
    await end(b, { status: 'success', approvalNo: APPROVAL });
    assert.deepEqual([seen(b2), host.started()], [[['draft', null]], [a, b]]);
  });

  it('기다리던 건을 지우거나 취소하면 건너뛰고 다음 건을 시작한다', async () => {
    const { host, runs, ask, end, seen } = wired();
    const a = await ask('A상사에 10만원 세금계산서');
    const b = await ask('B상사에 20만원 세금계산서');
    const c = await ask('C상사에 30만원 세금계산서');
    runs.discardDraft(b);
    await end(a, { status: 'success', approvalNo: APPROVAL });
    assert.deepEqual([seen(c), host.started()], [[['preparing', null]], [a, c]]);
  });

  it('시작할 수 없는 값의 건은 차례에 세우지 않고 누른 자리에서 까닭을 돌려준다', async () => {
    const { host, runs, queue, ask, end, log } = wired();
    const a = await ask('A상사에 10만원 세금계산서');
    const b = runs.createDraft(CPS[1]!, 0, null, '용역').id;
    assert.throws(() => queue.queueIfBusy(b), /amount_zero/);
    assert.deepEqual([runs.get(b)!.info ?? null, runs.get(b)!.starting ?? false], [null, false]);
    await end(a, { status: 'success', approvalNo: APPROVAL });
    assert.deepEqual([host.started(), log.filter((x) => /failed/.test(x))], [[a], []]);
  });

  it('차례가 된 건이 시작을 기다리는 사이 다른 일이 먼저 돌면, 자리를 지키다가 그 일이 끝난 뒤 시작한다', async () => {
    const other: { id?: string } = {};
    const w = wired(async (id) => {
      if (id !== other.id && other.id && w.runs.get(other.id)!.status === 'draft') await w.runs.prepare(other.id);
    });
    const { host, runs, ask, end, seen } = w;
    const a = await ask('A상사에 10만원 세금계산서');
    const b = await ask('B상사에 20만원 세금계산서');
    other.id = runs.createDraft(CPS[2]!, 300_000, null, '용역').id;
    await end(a, { status: 'success', approvalNo: APPROVAL });
    assert.deepEqual(seen(other.id, b), [['preparing', null], ['draft', QUEUED_NOTE]]);
    await end(other.id, { status: 'success', approvalNo: APPROVAL });
    assert.deepEqual([seen(b), host.started()], [[['preparing', null]], [a, other.id, b]]);
  });
});
