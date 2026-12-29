import assert from 'node:assert/strict';
import { it } from 'node:test';
import { FakeEl, shownText } from './fake-dom.ts';

type El = InstanceType<typeof FakeEl>;
interface Bulk { onPaste: (e: object) => void; send: (text: string) => Promise<boolean>; modal: () => El | null; close: () => void }
const { createBulk } = (await import('../apps/desktop/static/shell/shell-bulk.js' as string)) as { createBulk: (ctx: object) => Bulk };
const OLD = '1234567891';
const NEW = '2208162517';
const OTHER = '3128651236';
const cp = (id: string, name: string, bizNo: string) => ({ id, name, bizNo, item: '용역' });

async function opened(names: string[], book: ReturnType<typeof cp>[]) {
  Object.assign(FakeEl.prototype, { closest: () => null, focus() {}, blur() {}, remove(this: { gone?: boolean }) { this.gone = true; } });
  const sent: Array<Array<{ name: string; bizNo: string }>> = [];
  const thread: El[] = [];
  const now = { book };
  const rows = names.map((name, i) => ({ key: `r${i + 1}`, line: i + 2, name, bizNo: null, date: '2026-11-24', item: '용역', supply: 100000, vat: 10000, taxable: true, fileIssues: [] }));
  const bulk = createBulk({
    call: async (m: string, p: { rows: string }) => {
      if (m === 'bulk.read') return { kind: 'rows', source: 'text', rows, assumed: null };
      if (m === 'bulk.issue') sent.push(JSON.parse(p.rows));
      return m === 'bulk.issue' ? { kind: 'started' } : {};
    },
    errText: String, human: String, toast() {}, appendThread: (el: El) => thread.push(el), placeAt() {}, importDoc() {}, renderModal() {},
    today: () => '2026-11-24', cps: () => now.book,
    composer: { chipSlot: new FakeEl('div'), input: { focus() {} }, refresh() {} },
  });
  const press = (act: string) => {
    const walk = (el: El & { gone?: boolean }): El | null => (el.gone ? null : el.attrs['data-act'] === act ? el : (el.children.filter((c) => c instanceof FakeEl) as El[]).reduce<El | null>((hit, c) => hit ?? walk(c), null));
    const modal = bulk.modal();
    (modal ? [modal] : thread).reduce<El | null>((hit, el) => hit ?? walk(el), null)!.on.click!({});
  };
  bulk.onPaste({ clipboardData: { files: [], getData: () => '거래처\t공급가액\n거래처1\t100000' }, preventDefault() {} });
  await bulk.send('');
  return { now, press, sent, close: bulk.close, list: () => shownText(bulk.modal()!) };
}

it('표를 넣은 뒤 거래처를 지우고 맞는 번호로 다시 넣으면 지운 번호로 발급하지 않는다', async () => {
  const t = await opened(['거래처1'], [cp('cp1', '거래처1', OLD)]);
  t.press('bulk-issue');
  t.now.book = [cp('cp2', '거래처1', NEW)];
  t.press('bulk-approve');
  assert.equal(t.sent.length, 0, '값이 바뀌어 승인 카드를 다시 띄운다');
  t.press('bulk-approve');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(t.sent.map((x) => x.map((r) => r.bizNo)), [[NEW]]);
});

it('목록에 없던 거래처를 넣고 오면 그 줄을 더 묻지 않는다', async () => {
  const t = await opened(['새거래처'], [cp('cp1', '거래처1', OLD)]);
  t.press('bulk-check');
  assert.ok(t.list().includes('사업자번호가 없어요'));
  t.close();
  t.now.book = [cp('cp1', '거래처1', OLD), cp('cp2', '새거래처', OTHER)];
  t.press('bulk-check');
  t.press('bulk-list-issue');
  t.press('bulk-approve');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(t.sent.map((x) => x.map((r) => [r.name, r.bizNo])), [[['새거래처', OTHER]]]);
});
