import assert from 'node:assert/strict';
import { it } from 'node:test';

type Cps = { state: string; background?: boolean; total?: number; kept?: number; names?: string[]; error?: string | null } | null;
interface CpsImport { start: (askPw: boolean, cert: boolean) => Promise<void>; sync: (p: unknown) => Promise<void>; secret: (ev: { state: string; reqId: string; wrong?: boolean }) => void }
const { createCpsImport, CPS_FAILED } = (await import('../apps/desktop/static/shell/shell-cps-import.js' as string)) as { createCpsImport: (ctx: object) => CpsImport; CPS_FAILED: string };

const gate = <T>() => {
  let open!: (v: T) => void;
  const done = new Promise<T>((r) => (open = r));
  return { done, open };
};
const settle = () => new Promise((r) => setImmediate(r));
const partner = (failed = 0) => ({ kinds: [{ kind: 'partner_list', done: 1, total: 1, failed }] });
type Row = { id: string; name: string };
const cps = (n: number, from = 1): Row[] => Array.from({ length: n }, (_, i) => ({ id: `cp${from + i}`, name: `거래처${from + i}` }));

/** had: 가져오기 전 장부(null이면 읽지 못함). reads는 받은 뒤에 장부를 읽은 횟수만 센다 */
function world(had: Row[] | null = []) {
  let state: Cps = null;
  let reads = 0;
  let asked = false;
  const toasts: string[] = [];
  const run = gate<{ result: string } | null>();
  const list = gate<Row[] | null>();
  const api = createCpsImport({
    call: (m: string) => {
      if (m === 'bank.reportSync') return run.done;
      if (m !== 'counterparties.list') return Promise.resolve({});
      if (!asked) return (asked = true), had ? Promise.resolve(had) : Promise.reject(new Error('list_failed'));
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

it('장부에 이미 있던 거래처는 가져온 수에 넣지 않는다. 새로 들어온 곳만 세고, 없으면 없다고 알린다', async () => {
  const some = world(cps(26));
  const a = some.api.start(true, true);
  await settle();
  some.run.open({ result: 'done' });
  some.list.open([...cps(26), ...cps(2, 27)]);
  await a;
  assert.deepEqual(some.toasts, ['홈택스 거래처 2곳을 가져왔어요']);

  const none = world(cps(26));
  const b = none.api.start(true, true);
  await settle();
  none.run.open({ result: 'done' });
  none.list.open(cps(26));
  await b;
  assert.deepEqual(none.toasts, ['새로 가져온 거래처가 없어요']);
});

it('거래처 화면에서 다시 가져오면 새로 들어온 곳의 수와 이름만 보이고, 없으면 그대로 있는 곳 수를 알린다', async () => {
  const w = world(cps(3));
  const started = w.api.start(false, false);
  await settle();
  w.run.open({ result: 'done' });
  w.list.open([...cps(2, 4), ...cps(3)]);
  await started;
  await settle();
  assert.deepEqual([w.state()?.state, w.state()?.total, w.state()?.kept, w.state()?.names], ['done', 2, 3, ['거래처4', '거래처5']]);

  const same = world(cps(3));
  const again = same.api.start(false, false);
  await settle();
  same.run.open({ result: 'done' });
  same.list.open(cps(3));
  await again;
  await settle();
  assert.deepEqual([same.state()?.state, same.state()?.total, same.state()?.kept, same.state()?.names], ['done', 0, 3, []]);
});

it('가져오기 전에 장부를 읽지 못하면 시작하지 않고 실패를 알린다(몇 곳이 새것인지 셀 수 없다)', async () => {
  const w = world(null);
  let synced = false;
  void w.run.done.then(() => (synced = true));
  await w.api.start(false, false);
  assert.deepEqual([w.state()?.state, w.state()?.error], ['ask', 'failed']);
  assert.equal(synced, false);
  assert.equal(w.reads(), 0);
});

it('다른 받기가 물은 인증서 비밀번호에 답해 이어 갈 때도 그때의 장부를 적어 두고 새로 들어온 곳만 센다', async () => {
  const w = world(cps(4));
  w.api.secret({ state: 'open', reqId: 'q1' });
  assert.deepEqual([w.state()?.state, w.state()?.error], ['ask', null]);
  await w.api.start(false, false);
  assert.equal(w.state()?.state, 'working');
  void w.api.sync(partner());
  w.list.open([...cps(4), ...cps(1, 5)]);
  await settle();
  assert.deepEqual([w.state()?.state, w.state()?.total, w.state()?.kept, w.state()?.names], ['done', 1, 4, ['거래처5']]);
});
