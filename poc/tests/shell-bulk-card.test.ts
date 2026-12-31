import assert from 'node:assert/strict';
import { it } from 'node:test';
import { FakeEl, shownText } from './fake-dom.ts';

type El = InstanceType<typeof FakeEl>;
interface Bulk { onPaste: (e: object) => void; send: (text: string) => Promise<boolean>; modal: () => El | null; close: () => void }
const { createBulk } = (await import('../apps/desktop/static/shell/shell-bulk.js' as string)) as { createBulk: (ctx: object) => Bulk };
const cp = (i: number) => ({ id: `cp${i}`, name: `거래처${i}`, bizNo: ['1234567891', '2208162517', '3128651236'][i - 1]!, item: '용역' });

async function opened(names: string[], book = [cp(1), cp(2), cp(3)]) {
  Object.assign(FakeEl.prototype, { closest: () => null, focus() {}, blur() {}, remove(this: { gone?: boolean }) { this.gone = true; } });
  const thread: El[] = [];
  const rows = names.map((name, i) => ({ key: `r${i + 1}`, line: i + 2, name, bizNo: null, date: '2026-11-24', item: '용역', supply: 100000 * (i + 1), vat: 10000 * (i + 1), taxable: true, fileIssues: [] }));
  const bulk = createBulk({
    call: async (m: string) => (m === 'bulk.read' ? { kind: 'rows', source: 'text', rows, assumed: null } : m === 'bulk.issue' ? { kind: 'started' } : {}),
    errText: String, human: String, toast() {}, appendThread: (el: El) => thread.push(el), placeAt() {}, importDoc() {}, renderModal() {},
    today: () => '2026-11-24', cps: () => book,
    composer: { chipSlot: new FakeEl('div'), input: { focus() {} }, refresh() {} },
  });
  const all = (root: El & { gone?: boolean }, act: string): El[] => (root.gone ? [] : [...(root.attrs['data-act'] === act ? [root] : []), ...(root.children.filter((c) => c instanceof FakeEl) as El[]).flatMap((c) => all(c, act))]);
  const press = (act: string, nth = 0) => {
    const modal = bulk.modal();
    const hit = (modal ? [modal] : thread).flatMap((el) => all(el, act))[nth];
    assert.ok(hit, `no ${act} #${nth}`);
    hit.on.click!({});
  };
  bulk.onPaste({ clipboardData: { files: [], getData: () => '거래처\t공급가액\n거래처1\t100000' }, preventDefault() {} });
  await bulk.send('');
  const has = (root: El, attr: string): boolean => attr in root.attrs || (root.children.filter((c) => c instanceof FakeEl) as El[]).some((c) => has(c, attr));
  return { press, close: bulk.close, card: () => shownText(thread.find((el) => has(el, 'data-bulk-card'))!).join(' | ') };
}

it('묶음 카드는 발급할 줄만 세고 더한다: 줄을 빼면 건수, 줄, 합계가 단추와 같은 수가 되고 뺀 줄은 "1건 뺌" 한 줄로 남는다', async () => {
  const t = await opened(['거래처1', '거래처2', '거래처3']);
  assert.match(t.card(), /세금계산서 3건/);
  assert.match(t.card(), /모두 \| 600,000 \| 660,000/);
  assert.match(t.card(), /3건 발급하기/);
  assert.doesNotMatch(t.card(), /뺌/);

  t.press('bulk-list');
  t.press('bulk-toggle', 1);
  t.close();
  const card = t.card();
  assert.match(card, /세금계산서 2건/);
  assert.match(card, /거래처1/);
  assert.match(card, /거래처3/);
  assert.doesNotMatch(card, /거래처2/);
  assert.match(card, /모두 \| 400,000 \| 440,000/);
  assert.match(card, /1건 뺌/);
  assert.match(card, /2건 발급하기/);
});

it('발급을 시작하기 전에는 아직 확인할 줄도 카드에 보인다(뺀 줄로 세지 않는다)', async () => {
  const t = await opened(['거래처1', '새거래처']);
  const card = t.card();
  assert.match(card, /세금계산서 2건/);
  assert.match(card, /새거래처/);
  assert.match(card, /확인할 1건이 있어요/);
  assert.doesNotMatch(card, /뺌/);
});

it('확인할 줄을 남긴 채 발급하면 시작한 카드에는 발급한 줄만 남는다', async () => {
  const t = await opened(['거래처1', '새거래처']);
  t.press('bulk-check');
  t.press('bulk-list-issue');
  t.press('bulk-approve');
  await new Promise((r) => setImmediate(r));
  const card = t.card();
  assert.match(card, /세금계산서 1건/);
  assert.match(card, /거래처1/);
  assert.doesNotMatch(card, /새거래처/);
  assert.match(card, /모두 \| 100,000 \| 110,000/);
  assert.match(card, /1건 뺌/);
});
