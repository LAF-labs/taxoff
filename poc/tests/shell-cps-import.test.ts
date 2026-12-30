import assert from 'node:assert/strict';
import { it } from 'node:test';

type Cps = { state: string; background?: boolean; total?: number; names?: string[]; error?: string | null } | null;
interface CpsImport { start: (askPw: boolean, cert: boolean) => Promise<void>; sync: (p: unknown) => Promise<void> }
const { createCpsImport, CPS_FAILED } = (await import('../apps/desktop/static/shell/shell-cps-import.js' as string)) as { createCpsImport: (ctx: object) => CpsImport; CPS_FAILED: string };

const gate = <T>() => {
  let open!: (v: T) => void;
  const done = new Promise<T>((r) => (open = r));
  return { done, open };
};
const settle = () => new Promise((r) => setImmediate(r));
const partner = (failed = 0) => ({ kinds: [{ kind: 'partner_list', done: 1, total: 1, failed }] });
const cps = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `거래처${i + 1}` }));

function world() {
  let state: Cps = null;
  let reads = 0;
  const toasts: string[] = [];
  const run = gate<{ result: string } | null>();
  const list = gate<Array<{ name: string }> | null>();
  const api = createCpsImport({
    call: (m: string) => {
      if (m === 'bank.reportSync') return run.done;
      if (m !== 'counterparties.list') return Promise.resolve({});
      reads++;
      return list.done.then((v) => v ?? Promise.reject(new Error('list_failed')));
    },
    errText: String, toast: (t: string) => toasts.push(t), get: () => state, put: (v: Cps) => (state = v), redraw() {}, moveOn: async () => true, reportBusy: () => false, listShown() {},
  });
  return { api, run, list, toasts, state: () => state, reads: () => reads };
}

it('거래처 목록을 다 받고 장부를 읽는 사이에 받기가 끝나도 실패라고 하지 않고 가져온 수를 알린다', async () => {
  const w = world();
  const started = w.api.start(true, true);
  await settle();
  void w.api.sync(partner());
  w.run.open({ result: 'done' });
  await settle();
  assert.deepEqual(w.toasts, []);
  assert.equal(w.state()?.state, 'working');
  w.list.open(cps(3));
  await started;
  await settle();
  assert.deepEqual(w.toasts, ['홈택스 거래처 3곳을 가져왔어요']);
  assert.equal(w.state(), null);
  assert.equal(w.reads(), 1);
});

it('홈택스에 등록한 거래처가 없으면 없다고 알린다', async () => {
  const w = world();
  const started = w.api.start(true, true);
  await settle();
  void w.api.sync(partner());
  w.run.open({ result: 'done' });
  w.list.open([]);
  await started;
  await settle();
  assert.deepEqual(w.toasts, ['홈택스에 등록한 거래처가 없어요']);
});

it('진행 알림을 못 받았어도 받기가 잘 끝났으면 장부를 읽어 알린다', async () => {
  const w = world();
  const started = w.api.start(true, true);
  await settle();
  w.run.open({ result: 'done' });
  w.list.open(cps(2));
  await started;
  assert.deepEqual(w.toasts, ['홈택스 거래처 2곳을 가져왔어요']);
});

it('거래처 목록 단계가 실패하면 실패를 한 번만 알리고 장부를 읽지 않는다', async () => {
  const w = world();
  const started = w.api.start(true, true);
  await settle();
  await w.api.sync(partner(1));
  w.run.open({ result: 'done' });
  await started;
  await settle();
  assert.deepEqual(w.toasts, [CPS_FAILED]);
  assert.equal(w.reads(), 0);
});

it('받기가 실패로 끝나거나 장부를 읽지 못하면 실패를 알린다', async () => {
  const failed = world();
  const a = failed.api.start(true, true);
  await settle();
  failed.run.open({ result: 'failed' });
  await a;
  assert.deepEqual(failed.toasts, [CPS_FAILED]);

  const unread = world();
  const b = unread.api.start(true, true);
  await settle();
  void unread.api.sync(partner());
  unread.run.open({ result: 'done' });
  unread.list.open(null);
  await b;
  await settle();
  assert.deepEqual(unread.toasts, [CPS_FAILED]);
});

it('자리를 내주느라 멈춘 것은 실패로 알리지 않는다', async () => {
  const w = world();
  const started = w.api.start(true, true);
  await settle();
  w.run.open({ result: 'yielded' });
  await started;
  assert.deepEqual(w.toasts, []);
  assert.equal(w.state(), null);
});

it('거래처 단계에서 기다리는 중이면 끝난 뒤 가져온 곳 수와 이름 네 곳을 보인다', async () => {
  const w = world();
  const started = w.api.start(true, false);
  await settle();
  void w.api.sync(partner());
  w.run.open({ result: 'done' });
  await settle();
  assert.equal(w.state()?.state, 'working');
  w.list.open(cps(5));
  await started;
  await settle();
  assert.equal(w.state()?.state, 'done');
  assert.equal(w.state()?.total, 5);
  assert.deepEqual(w.state()?.names, ['거래처1', '거래처2', '거래처3', '거래처4']);
  assert.deepEqual(w.toasts, []);
});
