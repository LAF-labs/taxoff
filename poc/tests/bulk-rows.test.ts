import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EventEmitter } from 'node:events';
import { bulkRoute, goneRows, issueRowsFrom, type IssueRow } from '../apps/desktop/src/bulk-issue.ts';
import type { Counterparty } from '../apps/desktop/src/shell-model.ts';
import { NOTE, ShellRuns } from '../apps/desktop/src/shell-runs.ts';
import { applyStatus, editRow, issuePayload, makeBatch, parseDateInput, REASON, rowIssues, setOn } from '../apps/desktop/static/shell/bulk-model.js';
import { bulkPlan, type BulkStartRow } from '../packages/engine/src/bulk-run.ts';
import { BULK_ROWS_PER_RUN, isBulkRows } from '../packages/engine/src/core/bulk.ts';
import { businessKey } from '../packages/engine/src/h01/playbook.ts';
import { RunEnd } from '../packages/engine/src/run-end.ts';

const TODAY = '2026-11-24';
const BUYER = '1234567891';
const SUPPLIER = { bizNo: '2148651233', displayName: '가나다컴퍼니', repName: '김가나' };

const row = (i: number, x: Partial<IssueRow> = {}): IssueRow => ({ key: `r${i}`, name: `거래처${i}`, bizNo: BUYER, cpId: null, date: TODAY, item: '용역', supply: 1000 + i, vat: Math.floor((1000 + i) / 10), taxable: true, ...x });
const issue = (rows: unknown[]) => issueRowsFrom(JSON.stringify(rows), TODAY);
const start = (i: number, x: Partial<BulkStartRow> = {}): BulkStartRow => ({ buyer: { bizNo: BUYER, name: `거래처${i}`, repName: '박대표' }, writeDate: TODAY, item: '용역', supply: 1000 + i, tax: Math.floor((1000 + i) / 10), ...x });
const plan = (rows: unknown) => bulkPlan(SUPPLIER, rows, TODAY, businessKey);
const code = (f: () => unknown) => {
  try {
    f();
    return 'ok';
  } catch (e) {
    return e instanceof RunEnd ? e.code : `${(e as Error).name}`;
  }
};

describe('여러 건 발급 경계값(ADR-059, ADR-063)', () => {
  it('main 다시 검사: 공급가액 0원은 부가세가 있어도 받지 않는다(엔진 bulkPlan과 같은 규칙)', () => {
    assert.equal(issue([row(1, { supply: 0, vat: 0 })]).ok, false);
    assert.deepEqual(issue([row(1, { supply: 0, vat: 100 })]), { ok: false, code: 'bulk.bad_row' });
    assert.equal(code(() => plan([start(1, { supply: 0, tax: 100 })])), 'bulk.bad_amount:1');
    assert.equal(issue([row(1, { supply: 1, vat: 0 })]).ok, true, '1원은 받는다');
  });

  it('main 다시 검사: 음수, 원 아래, 면세 부가세, 빈 품목, 앞날, 없는 날짜, 같은 key', () => {
    for (const x of [{ supply: -1 }, { vat: -1 }, { supply: 1.5 }, { taxable: false, vat: 1 }, { item: '  ' }, { name: '' }, { bizNo: '1234567890' }, { date: '2026-11-25' }, { date: '2026-02-30' }, { date: '2026-13-40' }, { date: '' }]) {
      assert.deepEqual(issue([row(1, x)]), { ok: false, code: 'bulk.bad_row' }, JSON.stringify(x));
    }
    assert.deepEqual(issue([row(1), row(1)]), { ok: false, code: 'bulk.bad_row' });
    assert.deepEqual(issue([]), { ok: false, code: 'bulk.no_rows' });
    assert.deepEqual(issueRowsFrom('[', TODAY), { ok: false, code: 'bulk.bad_rows' });
  });

  it('main 다시 검사: 5000건까지 받고 5001건은 받지 않는다', () => {
    const rows = Array.from({ length: 5001 }, (_, i) => row(i));
    const ok = issue(rows.slice(0, 5000));
    assert.equal(ok.ok && ok.rows.length, 5000);
    assert.deepEqual(issue(rows), { ok: false, code: 'bulk.too_many' });
  });

  it('홈택스 길: 오늘 과세 10건까지는 건별, 11건이나 지난날, 면세, 부가세가 10%가 아니면 일괄발급', () => {
    const ten = Array.from({ length: 10 }, (_, i) => row(i));
    assert.equal(bulkRoute(ten, TODAY), 'each');
    assert.equal(bulkRoute([...ten, row(10)], TODAY), 'sheet');
    assert.equal(bulkRoute([row(1, { date: '2026-11-23' })], TODAY), 'sheet');
    assert.equal(bulkRoute([row(1, { taxable: false, vat: 0 })], TODAY), 'sheet');
    assert.equal(bulkRoute([row(1, { vat: 0 })], TODAY), 'sheet');
  });

  it('엔진 한 묶음: 50건까지, 51건과 빈 묶음은 시작하지 않는다', () => {
    assert.equal(BULK_ROWS_PER_RUN, 50);
    const fifty = Array.from({ length: 50 }, (_, i) => start(i));
    const p = plan(fifty);
    assert.deepEqual([p.count, p.rows.length, p.first], ['50', 50, '거래처0']);
    assert.equal(p.total, fifty.reduce((n, r) => n + r.supply + r.tax, 0).toLocaleString('en-US'));
    assert.equal(code(() => plan([...fifty, start(50)])), 'bulk.bad_rows');
    assert.equal(code(() => plan([])), 'bulk.bad_rows');
    assert.equal(isBulkRows(p.rows), true);
    assert.equal(isBulkRows([...p.rows, p.rows[0]]), false);
  });

  it('엔진 한 묶음: 줄 번호를 붙여 막는다(0원, 음수, 없는 날짜, 기한 지남, 같은 줄, 공급자 자신)', () => {
    assert.equal(code(() => plan([start(1), start(2, { supply: 0 })])), 'bulk.bad_amount:2');
    assert.equal(code(() => plan([start(1, { tax: -1 })])), 'bulk.bad_amount:1');
    assert.equal(code(() => plan([start(1, { supply: 1.5 })])), 'bulk.bad_amount:1');
    assert.equal(code(() => plan([start(1, { writeDate: '2026-02-30' })])), 'bulk.bad_date:1');
    assert.equal(code(() => plan([start(1, { writeDate: '2026-13-40' })])), 'bulk.bad_date:1', '없는 달도 RangeError가 아니라 bad_date');
    assert.equal(code(() => plan([start(1, { writeDate: '2026-11-25' })])), 'bulk.bad_date:1');
    assert.equal(code(() => plan([start(1, { writeDate: '2026-09-01' })])), 'bulk.issue_late:1');
    assert.equal(code(() => plan([start(1, { item: ' ' })])), 'bulk.item_missing:1');
    assert.equal(code(() => plan([start(1), start(1)])), 'bulk.duplicate_rows');
    assert.equal(code(() => plan([start(1, { buyer: { bizNo: SUPPLIER.bizNo, name: '나', repName: '나' } })])), 'bulk.bad_bizno:1');
    assert.equal(code(() => plan([start(1, { buyer: { bizNo: BUYER, name: '가'.repeat(36), repName: '박' } })])), 'bulk.too_long:1', '상호 70바이트 넘으면 자르지 않고 막는다');
  });

  it('목록 화면: 연도 없이 친 날짜는 오늘에 가까운 해다(1월에 친 12월은 지난날)', () => {
    assert.equal(parseDateInput('12/31', '2027-01-05'), '2026-12-31');
    assert.equal(parseDateInput('1월 5일', '2026-12-20'), '2027-01-05');
    assert.equal(parseDateInput('11/24', '2026-11-30'), '2026-11-24');
  });

  it('목록 화면: 공급가액 0원은 부가세가 있어도 고쳐야 넣는 건이다', () => {
    const cps = [{ id: 'cp1', name: '거래처1', bizNo: BUYER, item: '용역' }];
    const base = { key: 'r1', line: 2, name: '거래처1', fileBizNo: BUYER, bizNo: BUYER, cpId: null, date: TODAY, item: '용역', taxable: true, fileIssues: [] as string[] };
    assert.deepEqual(rowIssues({ ...base, supply: 0, vat: 100 }, cps, TODAY), ['amount_zero']);
    assert.deepEqual(rowIssues({ ...base, supply: 0, vat: 0 }, cps, TODAY), ['amount_zero']);
    assert.deepEqual(rowIssues({ ...base, supply: -1, vat: 0 }, cps, TODAY), ['amount_negative']);
    assert.deepEqual(rowIssues({ ...base, supply: null, vat: null }, cps, TODAY), ['amount_missing']);
    const b = makeBatch([{ key: 'r1', line: 2, name: '거래처1', bizNo: BUYER, date: TODAY, item: '용역', supply: 0, vat: 100, taxable: true, fileIssues: [] }], cps, TODAY, 'b1');
    assert.equal(b.rows[0].on, false, '체크가 꺼진 채로 시작한다');
  });

  it('목록 화면: 10건까지 체크된 줄은 main이 건별 길로 받는다(지난날, 영세율, 부가세 10% 아님은 뺀 채 시작)', () => {
    const cps = [{ id: 'cp1', name: '거래처1', bizNo: BUYER, item: '용역' }];
    const file = (key: string, x: object) => ({ key, line: 2, name: '거래처1', bizNo: BUYER, date: TODAY, item: '용역', supply: 1000, vat: 100, taxable: true, fileIssues: [] as string[], ...x });
    const rows = [file('ok', {}), file('past', { date: '2026-11-23' }), file('zero', { taxable: false, vat: 0 }), file('vat0', { vat: 0 }), file('vat101', { vat: 101 })];
    const b = makeBatch(rows, cps, TODAY, 'b1');
    const why = Object.fromEntries(b.rows.map((r: { key: string; issues: string[]; on: boolean }) => [r.key, [r.on, ...r.issues]]));
    assert.deepEqual(why, { ok: [true], past: [false, 'date_past'], zero: [false, 'zero_rate'], vat0: [false, 'vat_unusual'], vat101: [false, 'vat_unusual'] });
    const sent = issueRowsFrom(JSON.stringify(issuePayload(b)), TODAY);
    assert.equal(sent.ok && bulkRoute(sent.rows, TODAY), 'each');
    const past = b.rows.find((r: { key: string }) => r.key === 'past');
    editRow(b, past, 'date', TODAY, cps);
    assert.equal(past.on, true, '오늘로 고치면 다시 켜진다');
    const fixed = issueRowsFrom(JSON.stringify(issuePayload(b)), TODAY);
    assert.equal(fixed.ok && bulkRoute(fixed.rows, TODAY), 'each');
  });

  it('표를 붙인 뒤 지운 거래처는 새로 만들지 않고 까닭과 함께 뺀다. 처음 보는 번호는 그대로 새 거래처로 넣는다', () => {
    const cp = (id: string, name: string, bizNo: string) => ({ id, name, bizNo, item: '용역' });
    const [kept, erased] = [cp('cp1', '거래처1', BUYER), cp('cp2', '거래처2', '2148651233')];
    const file = (key: string, name: string, bizNo: string | null) => ({ key, line: 2, name, bizNo, date: TODAY, item: '용역', supply: 1000, vat: 100, taxable: true, fileIssues: [] as string[] });
    const b = makeBatch([file('a', '거래처1', BUYER), file('b', '거래처2', erased.bizNo), file('c', '거래처2', null), file('new', '새 거래처', '1018204396')], [kept, erased], TODAY, 'b1');
    assert.equal(b.rows.every((r: { on: boolean }) => r.on), true);
    const sent = issueRowsFrom(JSON.stringify(issuePayload(b)), TODAY);
    assert.ok(sent.ok);
    assert.deepEqual(goneRows(sent.rows, [kept, erased]), []);
    assert.deepEqual(goneRows(sent.rows, [kept]).map((r) => r.key), ['b', 'c'], 'main도 지운 거래처의 건을 받지 않는다');

    for (let i = 0; i < 2; i++) {
      applyStatus(b, {}, [kept]);
      const off = b.rows.filter((r: { on: boolean }) => !r.on);
      assert.deepEqual(off.map((r: { key: string; issues: Array<keyof typeof REASON> }) => [r.key, REASON[r.issues[0]!]]), [['b', '거래처 목록에 없어요'], ['c', '거래처 목록에 없어요']]);
      assert.equal(setOn(b, off[0], true), false, '거래처를 다시 넣기 전에는 켤 수 없다');
      assert.deepEqual(issuePayload(b).map((r: { key: string }) => r.key), ['a', 'new']);
    }
    applyStatus(b, {}, [kept, erased]);
    assert.deepEqual(b.rows.map((r: { issues: string[] }) => r.issues), [[], [], [], []], '다시 넣으면 풀린다');
  });

  it('차례로 발급하는 사이에 거래처를 지우면 그 건은 시작하지 않고, 다음 건으로 간다', async () => {
    const cp = (n: number): Counterparty => ({ id: `cp${n}`, name: `거래처${n}`, bizNo: BUYER, rep: '', email: `tax${n}@buyer.example`, item: '용역', status: '계속사업자', checkedOn: '', lastIssuedOn: null });
    let cps = [cp(1), cp(2), cp(3)];
    const started: string[] = [];
    const host = Object.assign(new EventEmitter(), { control: async () => ({}), rpc: async (m: string, p: { counterpartyId?: string }) => (m === 'run.start' && started.push(p.counterpartyId!), {}) });
    const runs = new ShellRuns(host as never, { counterparties: () => cps, auth: () => '공동인증서' });
    const [first, second] = cps.map((c) => runs.createDraft(c, 1000, 'separate', '용역'));
    runs.makeBatch(runs.list().map((r) => r.id));
    await runs.prepare(first!.id);
    cps = cps.filter((c) => c.id !== 'cp2');
    host.emit('run', { runId: first!.id, type: 'end', status: 'success', approvalNo: '20261124-10000001-00000001' });
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(started, ['cp1', 'cp3']);
    assert.deepEqual([second!.status, second!.batch?.skipped, second!.notices], ['draft', true, [NOTE.counterparty_missing]]);
  });
});
