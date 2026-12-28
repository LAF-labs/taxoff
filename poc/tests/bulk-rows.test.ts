import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseKrw, partiesNamed, splitOf } from '@sax/chat-core';
import { bulkRoute, issueRowsFrom, readBulkText, statusTargets, type BulkRow, type IssueRow } from '../apps/desktop/src/bulk-issue.ts';
import { editRow, issuePayload, makeBatch, parseAmountInput, parseDateInput, partiesNamed as screenNamed, rowIssues, vatFits } from '../apps/desktop/static/shell/bulk-model.js';
import { bulkPlan, type BulkStartRow } from '../packages/engine/src/bulk-run.ts';
import { isBulkRows } from '../packages/engine/src/core/bulk.ts';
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
    assert.deepEqual(rowIssues({ ...base, supply: 1000, vat: 100, item: '6204' }, cps, TODAY), ['item_missing'], '글자가 없는 품목은 카드에서 평소 품목으로 바뀐다');
    const b = makeBatch([{ key: 'r1', line: 2, name: '거래처1', bizNo: BUYER, date: TODAY, item: '용역', supply: 0, vat: 100, taxable: true, fileIssues: [] }], cps, TODAY, 'b1');
    assert.equal(b.rows[0].on, false, '체크가 꺼진 채로 시작한다');
  });

  it('목록 화면: 거래처를 목록에 있는 다른 이름으로 고치면 그 거래처로 발급하고, 모르는 이름이면 앞 거래처로 발급하지 않고 묻는다', () => {
    const other = SUPPLIER.bizNo;
    const cps = [{ id: 'cp1', name: '거래처1', bizNo: BUYER, item: '용역' }, { id: 'cp2', name: '거래처2', bizNo: other, item: '용역' }];
    for (const [name, sent, issues] of [['거래처2', [['거래처2', other, 'cp2']], []], ['거래처1 강남점', [], ['bizno_missing']]] as const) {
      const b = makeBatch([{ key: 'r1', line: 2, name: '거래처1', bizNo: BUYER, date: TODAY, item: '용역', supply: 1000, vat: 100, taxable: true, fileIssues: [] }], cps, TODAY, 'b1');
      editRow(b, b.rows[0], 'name', name, cps);
      assert.deepEqual([issuePayload(b).map((r: { name: string; bizNo: string; cpId: string }) => [r.name, r.bizNo, r.cpId]), b.rows[0].issues], [sent, issues]);
    }
    const b = makeBatch([{ key: 'r1', line: 2, name: '새거래처', bizNo: BUYER, date: TODAY, item: '용역', supply: 1000, vat: 100, taxable: true, fileIssues: [] }], cps.slice(1), TODAY, 'b1');
    for (const name of ['거래처2', '새거래처']) editRow(b, b.rows[0], 'name', name, cps.slice(1));
    assert.deepEqual([b.rows[0].bizNo, b.rows[0].issues], [BUYER, []], '잘못 고쳤다가 되돌리면 파일의 번호로 돌아온다');
    const two = [{ id: 'cp1', name: '(주)마루', bizNo: BUYER, item: '용역' }, { id: 'cp2', name: '유한회사 마루', bizNo: other, item: '용역' }];
    const m = makeBatch([{ key: 'r1', line: 2, name: '마루', bizNo: BUYER, date: TODAY, item: '용역', supply: 1000, vat: 100, taxable: true, fileIssues: [] }], two, TODAY, 'b1');
    editRow(m, m.rows[0], 'name', '유한회사 마루', two);
    assert.equal(m.rows[0].bizNo, other, '상호가 같아도 법인 표기를 고치면 그 거래처다');
    for (const name of ['거래처2', '모르는 곳']) editRow(b, b.rows[0], 'name', name, cps.slice(1));
    assert.deepEqual([b.rows[0].issues, issuePayload(b)], [['bizno_missing'], []], '다른 거래처로 고친 줄은 모르는 이름이 되어도 처음 번호로 발급하지 않는다');
  });

  it('목록 화면: 같은 이름 거래처가 여럿이면 거래처 칸에 친 사업자번호로 정한다', () => {
    const cps = [{ id: 'cp1', name: '일호유통', bizNo: '6495800524', item: '용역' }, { id: 'cp2', name: '일호유통', bizNo: BUYER, item: '용역' }, { id: 'cp3', name: '가온', bizNo: SUPPLIER.bizNo, item: '용역' }];
    const rowOf = (x: object = {}) => makeBatch([{ key: 'r1', line: 2, name: '일호유통', bizNo: null, date: TODAY, item: '용역', supply: 1000, vat: 100, taxable: true, fileIssues: [], ...x }], cps, TODAY, 'b1');
    const typed = (values: string[], x: object = {}) => {
      const b = rowOf(x);
      for (const v of values) editRow(b, b.rows[0], 'name', v, cps);
      const r = b.rows[0];
      return [r.name, r.bizNo, r.cpId, r.on, ...r.issues];
    };
    assert.deepEqual(rowOf().rows[0].issues, ['cp_ambiguous']);
    for (const v of ['649-58-00524', '6495800524', '일호유통 649-58-00524', '일호유통(６４９－５８－００５２４)', '649-58-00524 일호유통', '가온 649-58-00524']) assert.deepEqual(typed([v]), ['일호유통', '6495800524', 'cp1', true], v);
    assert.deepEqual(typed(['649-58-00524', '123-45-67891']), ['일호유통', BUYER, 'cp2', true]);
    assert.deepEqual(typed(['649-58-00524'], { bizNo: BUYER }), ['일호유통', '6495800524', 'cp1', true], '파일에 번호가 있어도 친 번호로 바꾼다');
    for (const v of ['649-58-00525', '일호유통 649-58-00525', '649-58-0052']) assert.deepEqual(typed([v], { bizNo: BUYER }), [v, null, null, false, 'bizno_invalid'], v);
    assert.deepEqual(typed(['649-58-00525', '649-58-00524']), ['일호유통', '6495800524', 'cp1', true]);
    assert.deepEqual(typed(['649-58-00524', '가온']), ['가온', SUPPLIER.bizNo, 'cp3', true]);
    assert.deepEqual(typed(['649-58-00524', '가온', '모르는 곳']), ['모르는 곳', null, null, false, 'bizno_missing']);
    assert.deepEqual(typed(['새거래처 124-81-00998']), ['새거래처', '1248100998', null, true], '목록에 없는 곳은 파일에 번호가 적힌 줄과 같다');
    assert.deepEqual(typed(['124-81-00999', '1248100998']), ['일호유통', '1248100998', null, true], '틀린 번호를 이름으로 남기지 않는다');
    assert.deepEqual(typed(['124-81-00998', '새거래처'], { name: '' }), ['새거래처', '1248100998', null, true]);
    assert.deepEqual(rowOf({ fileIssues: ['bizno_invalid'] }).rows[0].issues, ['bizno_invalid'], '번호를 잘못 적은 줄은 이름이 아니라 번호를 말한다');
    const gaon = { name: '가온', bizNo: SUPPLIER.bizNo };
    assert.deepEqual(typed(['일호유통'], gaon), ['일호유통', null, null, false, 'cp_ambiguous'], '이름을 고친 줄에 앞 거래처의 번호를 남기지 않는다');
    assert.deepEqual(typed(['일호유통', '649-58-00524'], gaon), ['일호유통', '6495800524', 'cp1', true]);
    assert.deepEqual(typed(['일호유통', '가온'], gaon), ['가온', SUPPLIER.bizNo, 'cp3', true]);
    assert.deepEqual(typed(['일호유통'], { name: '일호유통 강남점', bizNo: BUYER }), ['일호유통', BUYER, 'cp2', true], '줄의 번호가 그중 하나면 그 번호다');
    assert.deepEqual(typed([], { name: '가온', bizNo: BUYER }), ['가온', null, null, false, 'bizno_invalid'], '파일의 이름과 번호가 다른 거래처면 묻는다');
    assert.deepEqual(typed(['일호유통'], { name: '가온', bizNo: BUYER }), ['일호유통', BUYER, 'cp2', true]);
  });

  it('목록 화면: 파일에 같은 건이 또 있는 줄은 고쳤다가 되돌리면 이유가 다시 붙고 체크가 꺼진다', () => {
    const cps = [{ id: 'cp1', name: '거래처1', bizNo: BUYER, item: '용역' }, { id: 'cp2', name: '거래처2', bizNo: SUPPLIER.bizNo, item: '용역' }];
    for (const [field, other, first, item] of [['name', '거래처2', '거래처1', '용역'], ['item', '용역비', '용역', '용역'], ['item', '용역비', '용역', ''], ['supply', 2000, 1000, '용역'], ['date', '2026-11-23', TODAY, '용역']] as const) {
      const b = makeBatch([{ key: 'r1', line: 3, name: '거래처1', bizNo: BUYER, date: TODAY, item, supply: 1000, vat: 100, taxable: true, fileIssues: ['duplicate_in_file'] }], cps, TODAY, 'b1');
      editRow(b, b.rows[0], field, other, cps);
      assert.equal(b.rows[0].issues.includes('duplicate_in_file'), false, field);
      editRow(b, b.rows[0], field, first, cps);
      assert.deepEqual([b.rows[0].issues, issuePayload(b)], [['duplicate_in_file'], []], field);
    }
  });

  it('금액 칸은 "30만원"처럼 억과 만으로 쓴 금액도 대화와 같은 값으로 읽고, 모르는 글은 읽지 않는다', () => {
    const eok = ['', '1억', '1.5억', '12.25억'];
    const man = ['', '30만', '3백만', '1.5천만', '2,000만', '1.5만', '150만5000', '150만 5천'];
    for (const e of eok) for (const m of man) for (const won of ['', '원']) if (e || m) assert.equal(parseAmountInput(`${e} ${m}${won}`) ?? null, parseKrw(`${e}${m.replace(' ', '')}${won}`), `${e} ${m}${won}`);
    assert.deepEqual(['', '300,000원', '-1,000'].map(parseAmountInput), [null, 300_000, -1000]);
    for (const t of ['12abc', '30만 5', '1억 2천', '삼십만원', '만', '1.234만', '20260만원', '30만원 40만원', '1,5만', '1,5만원', '3 0 만원', '3만,500']) assert.equal(parseAmountInput(t), undefined, t);
  });

  it('목록 화면: 값을 바꾸지 않고 나온 칸은 아무것도 바꾸지 않는다', () => {
    const cps = [{ id: 'cp1', name: '거래처1', bizNo: BUYER, item: '용역' }];
    const b = makeBatch([{ key: 'r1', line: 2, name: '거래처1', bizNo: BUYER, date: TODAY, item: '', supply: 90_909, vat: 9_091, taxable: true, fileIssues: ['amount_mismatch'] }], cps, TODAY, 'b1');
    const before = structuredClone(b);
    for (const f of ['supply', 'vat', 'name', 'item', 'date'] as const) editRow(b, b.rows[0], f, b.rows[0][f], cps);
    assert.deepEqual(b, before);
    editRow(b, b.rows[0], 'supply', 1_000, cps);
    assert.deepEqual([b.rows[0].vat, b.rows[0].issues], [100, []]);
  });

  it('목록 화면의 이름과 부가세 규칙은 대화와 같다', () => {
    const names = ['가나', '(주)가나', '㈜가나', '주식회사 가나', '가나 주식회사', '（주） 가나', '유한회사 가나', '(유)가나', '가나테크', '유한회사 가나테크', 'ABC', 'abc', '한빛 상사', '한빛상사', '(주)', ''];
    const cps = names.map((name) => ({ name }));
    for (const said of names) for (const list of [cps, cps.slice(1), cps.slice(6), cps.slice(9)]) assert.deepEqual(screenNamed(said, list), partiesNamed(said, list), said);
    for (let supply = 1; supply < 3000; supply++) for (let vat = 0; vat < 310; vat++) if (vatFits(supply, vat) !== (splitOf(supply, vat) !== null)) assert.fail(`${supply} ${vat}`);
  });

  it('붙여 넣은 표: 법인 표기가 달라도 한 곳이면 찾고, 상호가 같은 곳이 둘이면 묻는다', () => {
    const cps = [{ id: 'cp1', name: '유한회사 가나테크', bizNo: BUYER, item: '용역' }, { id: 'cp2', name: '(주)마루', bizNo: SUPPLIER.bizNo, item: '용역' }, { id: 'cp3', name: '유한회사 마루', bizNo: '1248100998', item: '용역' }];
    const read = readBulkText(`거래처\t합계\n가나테크\t100,000\n(유)가나테크\t300,000\n주식회사 마루\t110,000\n마루\t110,000`, TODAY) as { rows: BulkRow[] };
    const b = makeBatch(read.rows, cps, TODAY, 'b1');
    const seen = [2, 3, 4, 5].map((line) => b.rows.find((r: { line: number }) => r.line === line));
    assert.deepEqual(seen.map((r) => [r.cpId, r.supply + r.vat, r.issues]), [['cp1', 100_000, []], ['cp1', 300_000, []], ['cp2', 110_000, []], [null, 110_000, ['cp_ambiguous', 'duplicate_in_file', 'item_missing']]]);
    assert.deepEqual(statusTargets(read.rows, cps).sort(), [BUYER, SUPPLIER.bizNo].sort());
    const sent = issueRowsFrom(JSON.stringify(issuePayload(b)), TODAY);
    assert.equal(sent.ok && bulkRoute(sent.rows, TODAY), 'each');
    assert.deepEqual(sent.ok && sent.rows.map((r) => splitOf(r.supply, r.vat)), [{ amount: 100_000, vat: 'included' }, { amount: 272_728, vat: 'separate' }, { amount: 100_000, vat: 'separate' }]);
  });

  it('붙여 넣은 표: 법인 표기가 어긋나면 다른 곳이고, 한 곳을 두 가지로 적은 같은 건은 한 번만 켠다', () => {
    const cps = [{ id: 'cp1', name: '유한회사 마루', bizNo: BUYER, item: '용역' }];
    const read = (s: string) => makeBatch((readBulkText(`거래처\t품목\t금액\n${s}`, TODAY) as { rows: BulkRow[] }).rows, cps, TODAY, 'b1').rows.map((r: { name: string; cpId: string | null; issues: string[] }) => [r.name, r.cpId, ...r.issues]);
    assert.deepEqual(read('(주)마루\t컵\t100,000'), [['(주)마루', null, 'bizno_missing']]);
    assert.deepEqual(read('마루\t컵\t100,000\n(유)마루\t컵\t100,000'), [['(유)마루', 'cp1', 'duplicate_in_file'], ['마루', 'cp1']]);
  });

  it('모르는 품목은 거래처의 품목으로 채우지 않고 묻는다', () => {
    const cps = [{ id: 'cp1', name: '가온', bizNo: BUYER, item: '용역' }];
    const batch = makeBatch((readBulkText('가온\t\t10,000\n가온\t컵\t20,000\n가온\t\t40,000', TODAY) as { rows: BulkRow[] }).rows, cps, TODAY, 'b1');
    assert.deepEqual(batch.rows.map((r) => [r.item, r.issues, r.on]), [['', ['item_missing'], false], ['용역', [], true], ['용역', [], true]]);
    editRow(batch, batch.rows[0]!, 'item', '컵', cps);
    assert.deepEqual([batch.rows[0]!.item, batch.rows[0]!.issues, batch.rows[0]!.on], ['컵', [], true]);
  });

  it('붙여 넣은 표도 금액 칸이 둘이면 묻고, 고른 칸으로 다시 읽는다', () => {
    const text = '거래처\t품목\t10월 금액\t11월 금액\n가온\t컵\t500,000\t100,000';
    const asked = readBulkText(text, TODAY);
    assert.deepEqual(asked.kind === 'pick' && [asked.sheet, asked.party], ['text', { role: 'name', index: 0 }]);
    const byNumber = readBulkText(`11월 매출 장부\n사업자번호\t품목\t10월 금액\t11월 금액\n${BUYER}\t컵\t500,000\t100,000`, TODAY);
    assert.deepEqual(byNumber.kind === 'pick' && [byNumber.party, byNumber.sample[0]], [{ role: 'biz_no', index: 0 }, ['사업자번호', '품목', '10월 금액', '11월 금액']]);
    const inWon = readBulkText(`사업자번호\t품목\t10월 금액\t11월 금액\n${BUYER}\t컵\t500,000원\t100,000원`, TODAY);
    assert.deepEqual(inWon.kind === 'pick' && inWon.party, { role: 'biz_no', index: 0 });
    const byBoth = readBulkText(`사업자번호\t이름\t품목\t10월 금액\t11월 금액\n${BUYER}\t가온\t컵\t500,000\t100,000`, TODAY);
    assert.deepEqual(byBoth.kind === 'pick' && byBoth.party, null, '이름 칸이 따로 있어 보이면 거래처 칸을 묻는다');
    const r = readBulkText(text, TODAY, 'supply', { sheet: 'text', headerRow: 0, columns: { name: 0, supply: 3 } });
    assert.deepEqual(r.kind === 'rows' && r.rows.map((x) => [x.name, x.item, x.supply, x.vat]), [['가온', '컵', 100_000, 10_000]]);
    assert.equal(readBulkText('안녕하세요\n내일 봬요', TODAY).kind, 'none');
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
});
