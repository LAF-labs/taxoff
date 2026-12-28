import assert from 'node:assert/strict';
import { it } from 'node:test';
import { FakeEl, shownText } from './fake-dom.ts';

type El = InstanceType<typeof FakeEl>;
interface Bulk { onPaste: (e: object) => void; send: (text: string) => Promise<boolean>; modal: () => El | null }
const { createBulk } = (await import('../apps/desktop/static/shell/shell-bulk.js' as string)) as { createBulk: (ctx: object) => Bulk };
const BUYER = '1234567891';

it('표를 붙여 놓고 날이 바뀌면 줄의 날짜를 오늘로 다시 보고, 고치면 오늘 날짜로 발급한다', async () => {
  Object.assign(FakeEl.prototype, { closest: () => null, focus() {}, blur() {}, remove(this: { gone?: boolean }) { this.gone = true; } });
  let today = '2026-11-24';
  const sent: Array<Array<{ date: string }>> = [];
  const toasts: string[] = [];
  const thread: El[] = [];
  const rows = [{ key: 'r1', line: 2, name: '거래처1', bizNo: BUYER, date: today, item: '용역', supply: 100000, vat: 10000, taxable: true, fileIssues: [] }];
  const bulk = createBulk({
    call: async (m: string, p: { rows: string }) => {
      if (m === 'bulk.read') return { kind: 'rows', source: 'text', rows, assumed: null };
      if (m === 'bulk.issue') sent.push(JSON.parse(p.rows));
      return m === 'bulk.issue' ? { kind: 'started' } : {};
    },
    errText: String, human: String, toast: (t: string) => toasts.push(t), appendThread: (el: El) => thread.push(el), placeAt() {}, importDoc() {}, renderModal() {},
    today: () => today, cps: () => [{ id: 'cp1', name: '거래처1', bizNo: BUYER, item: '용역' }],
    composer: { chipSlot: new FakeEl('div'), input: { focus() {} }, refresh() {} },
  });
  const find = (pick: (el: El) => boolean): El | null => {
    const walk = (el: El & { gone?: boolean }): El | null => (el.gone ? null : pick(el) ? el : (el.children.filter((c) => c instanceof FakeEl) as El[]).reduce<El | null>((hit, c) => hit ?? walk(c), null));
    const modal = bulk.modal();
    return (modal ? [modal] : thread).reduce<El | null>((hit, el) => hit ?? walk(el), null);
  };
  const press = (act: string) => find((el) => el.attrs['data-act'] === act)!.on.click!({});
  bulk.onPaste({ clipboardData: { files: [], getData: () => '거래처\t공급가액\n거래처1\t100000' }, preventDefault() {} });
  await bulk.send('');
  press('bulk-issue');
  today = '2026-11-25';
  press('bulk-approve');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([sent.length, toasts], [0, ['발급할 건이 없어요']]);
  press('bulk-check');
  assert.ok(shownText(bulk.modal()!).includes('지난 날짜예요'));
  const date = find((el) => el.attrs['data-field'] === 'date') as El & { value: string };
  date.value = '11월 25일';
  date.on.change!({});
  press('bulk-list-issue');
  press('bulk-approve');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent.map((x) => x.map((r) => r.date)), [['2026-11-25']]);
});
