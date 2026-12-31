import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ColumnCipher, CounterpartyRepo, FileCipher, openDatabase, portalApprovalNo, ProfileRepo, RunRepo, syntheticBizNo, type Db } from '@sax/db';
import { parseBankStatement, parseHometaxIssueList, type Cell } from '@sax/docparse';
import { readCsv, type SheetOutput } from '@sax/docparse/sandbox';
import { BANK_WEB_PROVIDER, bankWebConnect, BankService, dueDate, rowKeys, runMatch, sourceRowCounts, sourceRowsToInput, SourceError, type OutsideSale, type ReceivableView, type RefreshJob, type SourceRow, type TxnSource, type TxnView } from '@sax/engine';
import { BANK_COMMANDS, BANK_READ_QUERIES, COMMANDS, MAIN_ONLY, READ_QUERIES } from '@sax/engine/protocol';
import { BankHost } from '../apps/desktop/src/bank-host.ts';
import { isPayout } from '../packages/engine/src/bank/cashflow.ts';

const sheet = (rows: Cell[][], name = 'Sheet1'): SheetOutput => ({
  format: 'xlsx', encoding: null, sheets: [{ name, hidden: false, rows, hiddenRows: 0 }],
  flags: { formulas: 0, externalLinks: false, macros: false, connections: false, embedded: false, hiddenSheets: 0, truncated: false, formulaLikeText: 0 },
});
const approval = (i: number) => `20261001410000${String(10000000 + i).slice(-8)}00`.slice(0, 24);

describe('은행 거래내역 파일 읽기(docparse bank-v1)', () => {
  it('국민 모양: 거래일시·적요·기재내용·찾으신금액·맡기신금액·잔액, 앞쪽 계좌번호는 끝 4자리만', () => {
    const out = sheet([
      ['국민은행 거래내역조회'],
      ['계좌번호 : 123456-01-987654', null, '조회기간 : 2026.10.01 ~ 2026.11.11'],
      ['거래일시', '적요', '기재내용', '찾으신금액', '맡기신금액', '잔액', '거래점'],
      ['2026.11.03 14:22:05', '타행이체', '에이상사', '0', '3,300,000', '5,300,000', '강남'],
      ['2026.11.04 09:10:00', '체크카드', '편의점', '12,000', '0', '5,288,000', '본점'],
      ['합계', null, null, '12,000', '3,300,000'],
    ]);
    const r = parseBankStatement(out);
    assert.equal(r.rows.length, 2);
    assert.deepEqual(r.rows[0], { occurredAt: '2026-11-03 14:22:05', day: '2026-11-03', direction: 'in', amount: 3_300_000, balance: 5_300_000, payer: '에이상사', memo: '타행이체', counterAccount: null });
    assert.equal(r.rows[1]!.direction, 'out');
    assert.equal(r.accountLast4, '7654');
    assert.equal(r.bankHint, '국민');
    assert.deepEqual(r.period, { from: '2026-11-03', to: '2026-11-04' });
    assert.ok(r.signature?.includes('맡기신금액'));
    assert.ok(!JSON.stringify(r).includes('123456'), '계좌번호 전체가 결과에 없다');
  });

  it('최신순 파일도 오래된 줄부터 읽어, 시각 없는 같은 날 줄의 마지막이 그날의 마지막 거래다', () => {
    const r = parseBankStatement(sheet([
      ['거래일', '입금액', '출금액', '잔액'],
      ['20261106', '', '1000', '8000'],
      ['20261106', '2000', '', '9000'],
      ['20261105', '7000', '', '7000'],
    ]));
    assert.deepEqual(r.rows.map((x) => x.balance), [7000, 9000, 8000]);
  });

  it('신한 모양: 거래일자 + 시간 칸, 내용 = 입금자. 입금자명은 입금 금액 칸이 되지 않는다', () => {
    const r = parseBankStatement(sheet([
      ['거래일자', '시간', '적요', '출금액', '입금액', '내용', '잔액', '거래점'],
      ['2026-11-05', '10:01', '인터넷', '', '1,100,000', '김철수', '9,000,000', '신한'],
    ]));
    assert.equal(r.rows[0]!.occurredAt, '2026-11-05 10:01');
    assert.equal(r.rows[0]!.payer, '김철수');
    assert.equal(r.rows[0]!.amount, 1_100_000);
    const r2 = parseBankStatement(sheet([['거래일', '입금자명', '입금액', '출금액'], ['20261106', '나상회', '50000', '']]));
    assert.equal(r2.rows[0]!.payer, '나상회');
    assert.equal(r2.rows[0]!.day, '2026-11-06');
  });

  it('금액 한 칸 + 구분 칸, 모르는 서식은 사람이 고른 열(mapping)로 읽는다', () => {
    const r = parseBankStatement(sheet([['일자', '구분', '거래금액', '상대'], ['2026.11.07', '입금', '700,000', '다상사'], ['2026.11.07', '출금', '20,000', '가게']]));
    assert.deepEqual(r.rows.map((x) => [x.direction, x.amount]), [['in', 700_000], ['out', 20_000]]);
    for (const head of ['거래구분', '거래종류', '입출금구분', '입금/출금', '적요']) {
      const p = parseBankStatement(sheet([['일자', head, '거래금액', '잔액'], ['2026.11.07', '입금', '700,000', '1,000,000'], ['2026.11.07', '출금', '20,000', '980,000']]));
      assert.deepEqual(p.rows.map((x) => [x.direction, x.amount]), [['in', 700_000], ['out', 20_000]], head);
    }
    const two = parseBankStatement(sheet([['일자', '입금/출금', '거래구분', '거래금액'], ['2026.11.07', '출금', '카드', '20,000'], ['2026.11.07', '입금', '이자입금', '300'], ['2026.11.08', '입금', '타행이체', '700,000']]));
    assert.deepEqual(two.rows.map((x) => [x.direction, x.amount]), [['out', 20_000], ['in', 300], ['in', 700_000]]);
    const allIn = parseBankStatement(sheet([['일자', '거래유형', '거래금액'], ['2026.11.07', '이자입금', '300'], ['2026.11.08', '급여', '700,000']]));
    assert.deepEqual([allIn.totals.in, allIn.skipped], [700_300, 0]);
    const odd = sheet([['A', 'B', 'C', 'D'], ['2026/11/08', 'x', '45,000', '라상회']]);
    assert.ok(parseBankStatement(odd).warnings.includes('header_not_found'));
    const m = parseBankStatement(odd, { sheet: 'Sheet1', headerRow: 0, columns: { date: 0, in: 2, payer: 3 } });
    assert.equal(m.rows[0]!.amount, 45_000);
    assert.equal(m.rows[0]!.payer, '라상회');
  });

  it('CSV(UTF-8, 쉼표)도 같은 길로 읽는다', () => {
    const csv = new TextEncoder().encode('거래일시,적요,보낸분/받는분,입금,출금,잔액\n2026-11-09 08:00,이체,"마상사",220000,,1000000\n');
    const r = parseBankStatement(readCsv(csv));
    assert.equal(r.rows[0]!.payer, '마상사');
    assert.equal(r.rows[0]!.amount, 220_000);
  });

  it('지급(원)·입금(원) 머리글의 출금 줄, 부호 붙은 거래금액(+100,000)도 읽는다', () => {
    const a = parseBankStatement(sheet([['No.', '거래일시', '적요', '기재내용', '지급(원)', '입금(원)', '거래후 잔액(원)'], [1, '2026.11.03 10:00:00', '타행이체', '가나상사', 0, 100000, 1100000], [2, '2026.11.04 11:00:00', '인터넷', '다라상사', 30000, 0, 1070000]]));
    assert.deepEqual([a.totals.inCount, a.totals.outCount, a.skipped], [1, 1, 0]);
    const b = parseBankStatement(sheet([['거래일시', '적요', '거래금액', '거래후잔액'], ['2026-11-03 10:00', '입금', '+100,000', '1,100,000'], ['2026-11-04 10:00', '출금', '-30,000', '1,070,000']]));
    assert.deepEqual([b.totals.in, b.totals.out, b.skipped], [100000, 30000, 0]);
  });
});

describe('홈택스 발급 목록 엑셀(docparse hometax-issue-list-v1)', () => {
  it('한 줄 머리글(공급자·공급받는자 같은 이름 두 번): 두 번째가 공급받는자, 같은 승인번호는 한 번', () => {
    const buyer = syntheticBizNo(31);
    const me = syntheticBizNo(30);
    const r = parseHometaxIssueList(sheet([
      ['작성일자', '승인번호', '발급일자', '전송일자', '등록번호', '상호', '대표자명', '등록번호', '상호', '대표자명', '합계금액', '공급가액', '세액', '품목명'],
      ['2026-10-05', '20261005-41000000-12345678', '2026-10-05', '2026-10-06', me, '하늘상회', '김하늘', `${buyer.slice(0, 3)}-${buyer.slice(3, 5)}-${buyer.slice(5)}`, '(주)에이상사', '이에이', '3,300,000', '3,000,000', '300,000', '컨설팅'],
      ['2026-10-05', '20261005-41000000-12345678', '2026-10-05', '2026-10-06', me, '하늘상회', '김하늘', buyer, '(주)에이상사', '이에이', '3,300,000', '3,000,000', '300,000', '컨설팅'],
    ]));
    assert.equal(r.rows.length, 1);
    assert.equal(r.duplicates, 1);
    assert.deepEqual(r.rows[0], { approvalNo: '202610054100000012345678', writtenOn: '2026-10-05', issuedOn: '2026-10-05', supplierBizNo: me, supplierName: '하늘상회', supplierRep: '김하늘', buyerBizNo: buyer, buyerName: '(주)에이상사', buyerRep: '이에이', item: '컨설팅', total: 3_300_000, supply: 3_000_000, tax: 300_000 });
  });

  it('두 줄 머리글(위: 공급자 / 공급받는자)', () => {
    const buyer = syntheticBizNo(32);
    const r = parseHometaxIssueList(sheet([
      ['작성일자', '승인번호', '공급자', null, '공급받는자', null, null, '합계금액', '공급가액', '세액'],
      [null, null, '등록번호', '상호', '등록번호', '상호', '대표자명', null, null, null],
      ['20261010', '202610104100000099990000', syntheticBizNo(30), '하늘상회', buyer, '비상사', '박비', 1_100_000, 1_000_000, 100_000],
    ]));
    assert.equal(r.rows.length, 1);
    assert.equal(r.rows[0]!.buyerBizNo, buyer);
    assert.equal(r.rows[0]!.buyerName, '비상사');
    assert.equal(r.rows[0]!.total, 1_100_000);
  });

  it('품목일자·품목명·품목규격 칸이 함께 있으면 품목은 품목명', () => {
    const me = syntheticBizNo(30);
    const buyer = syntheticBizNo(31);
    const head = ['작성일자', '승인번호', '발급일자', '전송일자', '공급자사업자등록번호', '종사업장번호', '상호', '대표자명', '주소', '공급받는자사업자등록번호', '종사업장번호', '상호', '대표자명', '주소', '합계금액', '공급가액', '세액', '전자세금계산서분류', '전자세금계산서종류', '발급유형', '비고', '영수/청구 구분', '공급자 이메일', '공급받는자 이메일1', '공급받는자 이메일2', '품목일자', '품목명', '품목규격', '품목수량', '품목단가', '품목공급가액', '품목세액', '품목비고'];
    const row: Cell[] = ['2026-10-05', '20261005-41000000-12345678', '2026-10-05', '2026-10-06', me, null, '하늘상회', '김하늘', '서울', buyer, null, '(주)에이상사', '이에이', '부산', 3300000, 3000000, 300000, '세금계산서', '일반', '건별발급', null, '청구', 'a@example.com', 'b@example.com', null, '20261005', '컨설팅', null, 1, 3000000, 3000000, 300000, null];
    assert.equal(parseHometaxIssueList(sheet([head, row])).rows[0]!.item, '컨설팅');
  });
});

describe('맞추기 규칙(09 §6, 순수 함수)', () => {
  const cp = (key: string, o: Partial<Parameters<typeof runMatch>[0]['counterparties'][number]> = {}) => ({ key, name: null, rep: null, aliases: [], holders: [], accountHmacs: [], humanConfirmed: false, ...o });
  const tx = (id: string, day: string, amount: number, payer: string | null) => ({ id, day, amount, unallocated: amount, payer, counterAccountHmac: null, assignedCpKey: null, unclassified: true });

  it('받을 돈은 이름이 없거나 처음 보는 이름이면 늘 묻는다. 낼 돈은 이름이 없어도 그날까지 쓴 건 중 같은 금액이 하나면 자동. 처음 보는 이름은 만 원 단위가 아닐 때만. 같은 금액이 둘, 계산서보다 먼저 낸 돈, 다른 거래처 이름, 내 계좌 사이·이자 같은 줄은 묻는다', () => {
    const r1 = { id: 'r1', cpKey: 'A', writtenOn: '2026-10-05', dueOn: '2026-11-04', remaining: 3_300_000 };
    const run = (receivables: Array<typeof r1>, t: ReturnType<typeof tx>, side: 'in' | 'out' = 'out') => runMatch({ counterparties: [cp('A', { name: 'A상사' }), cp('B', { name: '비상사' })], receivables, txns: [t], rejects: new Set(), side });
    for (const payer of [null, '김철수']) for (const remaining of [3_300_000, 3_303_000]) {
      const ask = run([{ ...r1, remaining }], tx('t1', '2026-11-03', remaining, payer), 'in');
      assert.deepEqual([ask.auto.length, ask.arrived.size, ask.candidates.get('t1')!.map((c) => c.receivableIds[0])], [0, 0, ['r1']], `${payer} ${remaining}`);
    }
    for (const [day, n] of [['2026-08-06', 1], ['2026-08-05', 0]] as const) assert.equal(run([r1], tx('t1', day, 3_300_000, '이서빈'), 'in').candidates.get('t1')!.length, n, `계산서보다 먼저 ${day}에 들어온 돈`);
    assert.deepEqual(run([r1], tx('t1', '2026-11-03', 3_300_000, null)).auto, [{ txnId: 't1', receivableId: 'r1', amount: 3_300_000, signal: 'amount' }]);
    assert.equal(run([r1], tx('t1', '2026-11-03', 3_300_000, '김철수')).auto.length, 0, '처음 보는 이름의 만 원 단위 금액은 가족·지인 송금일 수 있어 묻는다');
    assert.equal(run([{ ...r1, remaining: 3_303_000 }], tx('t1', '2026-11-03', 3_303_000, '김철수')).auto.length, 1, '처음 보는 이름도 끝자리까지 같으면');
    assert.equal(run([r1, { ...r1, id: 'r2', cpKey: 'B', writtenOn: '2026-10-20' }], tx('t1', '2026-11-03', 3_300_000, null)).auto.length, 0);
    assert.equal(run([r1, { ...r1, id: 'r2', writtenOn: '2026-11-10' }], tx('t1', '2026-11-03', 3_300_000, null)).auto[0]!.receivableId, 'r1', '입금 뒤에 쓴 건은 세지 않는다');
    assert.equal(run([{ ...r1, writtenOn: '2026-11-10' }], tx('t1', '2026-11-03', 3_300_000, null)).auto.length, 0);
    assert.equal(run([r1], tx('t1', '2026-11-03', 3_300_000, '비상사')).auto.length, 0);
    assert.equal(run([r1], { ...tx('t1', '2026-11-03', 3_300_000, null), unclassified: false }).auto.length, 0);
  });

  it('자동 확정: 강한 이름 + 같은 금액 + 창 안 + 후보 하나 + 사람이 확정한 적 있음. 같은 거래처의 같은 금액 건이 둘이면 받을 돈은 묻고 낼 돈은 기한이 가까운 건', () => {
    const base = { counterparties: [cp('A', { name: 'A상사', aliases: ['김철수'], humanConfirmed: true })], rejects: new Set<string>() };
    const one = runMatch({ ...base, receivables: [{ id: 'r1', cpKey: 'A', writtenOn: '2026-10-05', dueOn: '2026-11-04', remaining: 500_000 }], txns: [tx('t1', '2026-11-03', 500_000, '김철수')] });
    assert.deepEqual(one.auto, [{ txnId: 't1', receivableId: 'r1', amount: 500_000, signal: 'alias' }]);
    const two = (side: 'in' | 'out') => runMatch({ ...base, side, receivables: [{ id: 'r1', cpKey: 'A', writtenOn: '2026-10-05', dueOn: '2026-11-04', remaining: 500_000 }, { id: 'r2', cpKey: 'A', writtenOn: '2026-10-20', dueOn: '2026-11-19', remaining: 500_000 }], txns: [tx('t1', '2026-11-03', 500_000, '김철수')] });
    assert.deepEqual(two('out').auto.map((a) => a.receivableId), ['r1']);
    assert.deepEqual([two('in').auto.length, two('in').candidates.get('t1')!.map((c) => c.receivableIds[0])], [0, ['r1', 'r2']]);
    const early = (day: string) => runMatch({ ...base, receivables: [{ id: 'r1', cpKey: 'A', writtenOn: '2026-10-05', dueOn: '2026-11-04', remaining: 500_000 }], txns: [tx('t1', day, 500_000, '김철수')] });
    assert.deepEqual([early('2026-09-28').auto.length, early('2026-09-27').auto.length, early('2026-09-27').candidates.get('t1')!.length], [1, 0, 1], '계산서보다 7일 넘게 먼저 들어온 돈은 이름이 맞아도 묻는다');
  });

  it('자동 확정은 다른 맞는 묶음이 없을 때만(§6.3 4·5): 같은 금액 한 장과 합이 같은 두 장, 뒤에 들어온 돈을 먼저 붙여 줄어든 남은 돈', () => {
    const base = { counterparties: [cp('A', { name: 'A상사', aliases: ['김철수'], humanConfirmed: true })], rejects: new Set<string>() };
    const both = runMatch({ ...base, receivables: [
      { id: 'old1', cpKey: 'A', writtenOn: '2026-10-05', dueOn: '2026-11-04', remaining: 1_100_000 },
      { id: 'old2', cpKey: 'A', writtenOn: '2026-10-20', dueOn: '2026-11-19', remaining: 1_100_000 },
      { id: 'new', cpKey: 'A', writtenOn: '2026-11-25', dueOn: '2026-12-25', remaining: 2_200_000 },
    ], txns: [tx('t1', '2026-11-28', 2_200_000, '김철수')] });
    assert.equal(both.auto.length, 0);
    assert.deepEqual(both.candidates.get('t1')!.map((c) => [c.fit, c.receivableIds.join()]), [['exact', 'new'], ['sum', 'old1,old2']], '사람이 둘 중 고른다');
    const left = (paidThrough: string) => runMatch({ ...base, receivables: [{ id: 'r1', cpKey: 'A', writtenOn: '2026-10-05', dueOn: '2026-11-04', remaining: 75_000, paidThrough }], txns: [tx('t1', '2026-11-11', 75_000, '김철수')] });
    assert.equal(left('2026-12-03').auto.length, 0, '12-03 입금을 붙여 남은 75,000원이다. 11-11 입금 때 남은 돈은 이보다 많았다');
    assert.equal(left('2026-12-03').candidates.get('t1')![0]!.receivableIds[0], 'r1');
    assert.equal(left('2026-11-01').auto.length, 1, '앞서 받은 돈의 나머지는 그대로 자동');
  });

  it('상호가 한 거래처를 가리키면 같은 금액은 자동. 받을 돈의 수수료를 뺀 돈·합산·나눠 낸 돈은 묻고, 낼 돈은 자동. 이름이 약하면 후보, 창 밖·뗀 짝은 미지정', () => {
    const cps = [cp('A', { name: '(주)에이상사', humanConfirmed: true })];
    const recv = [{ id: 'r1', cpKey: 'A', writtenOn: '2026-10-05', dueOn: '2026-11-04', remaining: 1_000_000 }, { id: 'r2', cpKey: 'A', writtenOn: '2026-10-20', dueOn: '2026-11-19', remaining: 2_000_000 }];
    const run = (txns: Array<ReturnType<typeof tx>>, rejects = new Set<string>(), side: 'in' | 'out' = 'in') => runMatch({ counterparties: cps, receivables: recv, rejects, txns, side });
    assert.deepEqual(run([tx('t1', '2026-11-03', 1_000_000, '에이상사')]).auto.map((a) => a.signal), ['name']);
    const fee = run([tx('t2', '2026-11-03', 999_500, '에이상사')]);
    assert.deepEqual([fee.auto.length, [...fee.arrived].map(([id, a]) => [id, a.candidate.fit, a.candidate.feeGap])], [0, [['r1', 'fee', 500]]]);
    const lump = [tx('t3', '2026-11-05', 3_000_000, '에이상사')];
    assert.deepEqual([run(lump).auto.length, [...run(lump).arrived.keys()]], [0, ['r1', 'r2']]);
    assert.deepEqual(run(lump, undefined, 'out').auto.map((a) => a.receivableId), ['r1', 'r2']);
    const parts = [tx('t6', '2026-11-05', 1_200_000, '에이상사'), tx('t7', '2026-11-20', 800_000, '에이상사')];
    assert.deepEqual([run(parts).auto.length, run(parts).splits], [0, [{ named: true, receivableId: 'r2', txnIds: ['t6', 't7'] }]]);
    assert.deepEqual(run(parts, undefined, 'out').auto.map((a) => [a.txnId, a.receivableId]), [['t6', 'r2'], ['t7', 'r2']]);
    const weak = run([tx('t8', '2026-11-03', 999_500, '에이상')]);
    assert.equal(weak.auto.length, 0);
    assert.deepEqual([weak.candidates.get('t8')![0]!.fit, weak.candidates.get('t8')![0]!.feeGap], ['fee', 500]);
    assert.deepEqual(run([tx('t4', '2028-01-10', 1_000_000, '에이상사')]).candidates.get('t4'), [], '창 밖은 미지정');
    assert.deepEqual(run([tx('t5', '2026-11-03', 1_000_000, '모르는분')], new Set(['r1|t5'])).candidates.get('t5'), [], '뗀 짝은 다시 내지 않는다');
  });

  it('여러 건을 한 번에 낸 돈은 맞는 묶음이 하나뿐일 때만 낼 돈은 닫고 받을 돈은 입금 들어옴으로 묻는다. 떨어진 달끼리도 맞거나, 큰 건의 일부일 수 있거나, 건이 많아 다 못 보면 닫지 않는다', () => {
    const open = (...amounts: number[]) => amounts.map((remaining, i) => {
      const day = new Date(Date.UTC(2026, 6, 5 + i * 9)).toISOString().slice(0, 10);
      return { id: `r${i}`, cpKey: 'A', writtenOn: day, dueOn: day, remaining };
    });
    for (const side of ['in', 'out'] as const) {
      const run = (receivables: ReturnType<typeof open>, amount: number) => {
        const o = runMatch({ counterparties: [cp('A', { name: '가람상사' })], receivables, txns: [tx('t', '2026-11-03', amount, '가람상사')], rejects: new Set(), side });
        return { auto: o.auto.map((x) => x.receivableId), arrived: [...o.arrived.keys()], candidates: o.candidates.get('t')?.length ?? 0 };
      };
      const none = (r: ReturnType<typeof run>) => assert.deepEqual([r.auto, r.arrived, r.candidates > 0], [[], [], true], side);
      const sum = run(open(110_000, 220_000, 300_000), 330_000);
      assert.deepEqual(side === 'in' ? [sum.auto, sum.arrived] : [sum.arrived, sum.auto], [[], ['r0', 'r1']]);
      none(run(open(110_000, 220_000, 440_000, 220_000), 330_000));
      none(run(open(110_000, 220_000, 220_000, 110_000), 330_000));
      const part = run(open(110_000, 220_000, 1_100_000), 330_000);
      assert.deepEqual([part.auto, part.arrived], [[], side === 'in' ? ['r0', 'r1'] : []]);
      none(run(open(110_000, 440_000, 220_000, 330_000), 330_000));
      none(run(open(110_000, 220_000, ...Array.from({ length: 9 }, () => 300_000)), 330_000));
      none(run([...open(...Array.from({ length: 11 }, () => 100_000)), { ...open(200_000)[0]!, id: 'one' }], 200_000));
      const regular = Array.from({ length: 30 }, (_, i) => ({ ...open(100_003 + i * i * 7_919)[0]!, id: `r${i}` }));
      assert.deepEqual(run(regular, regular[20]!.remaining).auto, ['r20'], '밀린 건이 많아 다 못 더해도 이름이 맞고 그 금액이 한 건뿐이고 두세 건 묶음이 없으면 닫는다');
      assert.deepEqual(run([...regular, { ...regular[0]!, id: 'two', remaining: regular[3]!.remaining + regular[5]!.remaining }], regular[3]!.remaining + regular[5]!.remaining).auto, [], '다 못 더할 때 두 건 묶음이 있으면 닫지 않는다');
      const nameless = (receivables: Array<ReturnType<typeof open>[number]>, amount: number, payer: string | null) => runMatch({ counterparties: [cp('A', { name: '가람상사' }), cp('B', { name: '나래상사' })], receivables, txns: [tx('t', '2026-10-20', amount, payer)], rejects: new Set(), side }).auto.map((x) => x.receivableId);
      const [a, b, both] = open(330_000, 223_300, 553_300);
      assert.deepEqual(nameless([both!], 553_300, null), side === 'in' ? [] : ['r2']);
      for (const payer of [null, '홍길동']) for (const cpKey of ['A', 'B']) assert.deepEqual(nameless([{ ...a!, cpKey }, { ...b!, cpKey }, both!], 553_300, payer), [], '이름 없는 돈은 어느 거래처든 두 건 묶음이 맞으면 닫지 않는다');
      assert.deepEqual(nameless([both!, { ...both!, id: 'old', cpKey: 'B', writtenOn: '2026-01-05', dueOn: '2026-02-04' }], 553_300, null), [], '이름 없는 돈은 오래된 건까지 그 금액이 하나뿐일 때만 닫는다');
      assert.deepEqual(run(open(330_000), 330_000).auto, ['r0'], '한 건을 한 번에 낸 돈은 그대로 닫는다');
      assert.deepEqual(run(open(330_000, 330_000, 330_000), 330_000).auto.length, side === 'in' ? 0 : 1);
    }
  });

  it('이름 없이 나눠 들어온 돈: 합이 남은 돈과 같은 묶음이 하나뿐이면 묶음으로 내놓고 자동으로 붙이지 않는다. 다른 건에도 맞는 묶음이면 내놓지 않는다', () => {
    const cps = [cp('A', { name: '다온식품' }), cp('B', { name: '비상사' })];
    const r1 = { id: 'r1', cpKey: 'A', writtenOn: '2026-11-25', dueOn: '2026-12-25', remaining: 11_000_000 };
    const txns = [tx('t1', '2026-11-20', 1_000_000, null), tx('t2', '2026-11-28', 10_000_000, null)];
    const one = runMatch({ counterparties: cps, receivables: [r1], txns, rejects: new Set() });
    assert.deepEqual([one.auto, one.arrived.size, one.splits], [[], 0, [{ named: false, receivableId: 'r1', txnIds: ['t1', 't2'] }]]);
    assert.deepEqual(runMatch({ counterparties: cps, receivables: [r1, { ...r1, id: 'r2', cpKey: 'B' }], txns, rejects: new Set() }).splits, [], '두 건 어디에도 맞으면 사람이 고른다');
    assert.deepEqual(runMatch({ counterparties: cps, receivables: [r1], txns, rejects: new Set(['r1|t2']) }).splits, [], '뗀 짝은 다시 묶지 않는다');
  });

  it('계산서보다 먼저 두 번에 나눠 들어온 돈은 60일 전까지 묶어서 묻는다', () => {
    const go = (writtenOn: string, dueOn: string) => runMatch({ counterparties: [cp('A', { name: '노란목공' })], receivables: [{ id: 'r1', cpKey: 'A', writtenOn, dueOn, remaining: 6_600_000 }], txns: [tx('t1', '2026-09-24', 6_000_000, '주식회사 노란목공'), tx('t2', '2026-09-26', 600_000, '주식회사 노란목공')], rejects: new Set() });
    assert.deepEqual([go('2026-10-29', '2026-11-28').auto.length, go('2026-10-29', '2026-11-28').splits.map((x) => x.txnIds)], [0, [['t1', 't2']]]);
    assert.deepEqual(go('2026-11-24', '2026-12-24').splits, []);
    const strangers = Array.from({ length: 14 }, (_, i) => tx(`s${i}`, '2026-09-01', 10_000 + i, `손님${i}`));
    const crowded = runMatch({ counterparties: [cp('A', { name: '노란목공' })], receivables: [{ id: 'r1', cpKey: 'A', writtenOn: '2026-10-29', dueOn: '2026-11-28', remaining: 6_600_000 }], txns: [...strangers, tx('t1', '2026-11-24', 6_000_000, '박영희'), tx('t2', '2026-11-26', 600_000, '박영희')], rejects: new Set() });
    const later = runMatch({ counterparties: [cp('A', { name: '노란목공' })], receivables: [{ id: 'r1', cpKey: 'A', writtenOn: '2026-10-29', dueOn: '2026-11-28', remaining: 6_600_000 }, { id: 'r2', cpKey: 'A', writtenOn: '2026-12-01', dueOn: '2026-12-31', remaining: 600_000 }], txns: [tx('t1', '2026-10-03', 6_000_000, '노란목공'), tx('t2', '2026-10-05', 600_000, '노란목공')], rejects: new Set() });
    assert.deepEqual(later.splits.map((x) => x.receivableId), ['r1'], '한 달 넘게 뒤에 쓴 같은 금액 계산서가 묶음을 가리지 않는다');
    assert.deepEqual(crowded.splits.map((x) => x.txnIds), [['t1', 't2']], '앞서 들어온 다른 사람의 돈이 많아도 찾는다');
  });

  it('한 달 넘게 뒤에 쓴 계산서는 가까운 계산서의 후보를 가리지 않고, 같은 금액 건이 넷이면 넷 다 낸다', () => {
    const bill = (id: string, writtenOn: string, remaining: number) => ({ id, cpKey: 'A', writtenOn, dueOn: writtenOn, remaining });
    const go = (receivables: Array<ReturnType<typeof bill>>, t: ReturnType<typeof tx>) => runMatch({ counterparties: [cp('A', { name: '노란목공' })], receivables, txns: [t], rejects: new Set() });
    const fee = go([bill('r10', '2026-10-01', 1_000_000), bill('r12', '2026-12-10', 999_500)], tx('t', '2026-11-03', 999_500, '노란목공'));
    assert.deepEqual([[...fee.arrived.keys()], fee.candidates.get('t')!.map((c) => [c.receivableIds[0], c.fit])], [['r10'], [['r10', 'fee'], ['r12', 'exact']]]);
    const four = go(['08', '09', '10', '11'].map((m) => bill(`r${m}`, `2026-${m}-01`, 1_100_000)), tx('t', '2026-11-20', 1_100_000, '노란목공'));
    assert.deepEqual([four.auto.length, four.candidates.get('t')!.map((c) => c.receivableIds[0])], [0, ['r11', 'r10', 'r09', 'r08']]);
  });

  it('사람이 별개라고 한 입금은 같은 금액 건이 몇 개든 닫지도, 다시 내지도 않는다', () => {
    const receivables = ['08', '09', '10', '11'].map((m) => ({ id: `r${m}`, cpKey: 'A', writtenOn: `2026-${m}-01`, dueOn: `2026-${m}-28`, remaining: 1_100_000 }));
    for (const rs of [receivables, receivables.slice(3)]) {
      const o = runMatch({ counterparties: [cp('A', { name: '노란목공' })], receivables: rs, txns: [{ ...tx('t1', '2026-11-10', 1_100_000, '노란목공'), apart: true }], rejects: new Set() });
      assert.deepEqual([o.auto.length, o.arrived.size, o.splits.length, o.candidates.get('t1')], [0, 0, 0, []]);
    }
  });

  it('직접 받았다고 적은 건의 입금: 적은 날의 입금을 그 건의 돈으로 보고, 아니라고 한 짝은 빼고, 한꺼번에 고르기에서 뺀다', () => {
    const hand = { id: 'oct', cpKey: 'A', writtenOn: '2026-10-01', dueOn: '2026-10-31', amount: 1_320_000, on: '2026-10-12' };
    const go = (txns: Array<ReturnType<typeof tx>>, rejects: string[] = []) => runMatch({ counterparties: [cp('A', { name: '노란목공' })], receivables: [{ id: 'sep', cpKey: 'A', writtenOn: '2026-09-01', dueOn: '2026-10-01', remaining: 1_320_000 }], handPaid: [hand], txns, rejects: new Set(rejects) });
    const both = go([tx('t1', '2026-09-11', 1_320_000, '노란목공'), tx('t2', '2026-10-12', 1_320_000, '노란목공')]);
    assert.deepEqual(both.auto.map((a) => [a.txnId, a.receivableId]), [['t1', 'sep']]);
    const one = go([tx('t2', '2026-10-12', 1_320_000, '노란목공')]);
    assert.deepEqual([one.auto.length, one.candidates.get('t2')!.map((c) => [c.receivableIds[0], c.held])], [0, [['sep', true]]]);
    const split = runMatch({ counterparties: [cp('A', { name: '노란목공' })], receivables: [{ id: 'sep', cpKey: 'A', writtenOn: '2026-09-01', dueOn: '2026-10-01', remaining: 1_320_000 }], handPaid: [hand], txns: [tx('t1', '2026-09-11', 1_320_000, '노란목공'), { ...tx('t2', '2026-10-12', 1_320_000, '노란목공'), apart: true }], rejects: new Set() });
    assert.deepEqual(split.auto.map((a) => [a.txnId, a.receivableId]), [['t1', 'sep']], '별개라고 한 입금도 적은 건의 돈으로 센다');
    const denied = go([tx('t2', '2026-10-12', 1_320_000, '노란목공')], ['oct|t2']);
    assert.deepEqual([denied.auto.length, [...denied.arrived.keys()]], [0, ['sep']], '한 건을 아니라고 한 입금은 다른 건을 닫지 않고 묻는다');
    const own = go([tx('t1', '2026-09-11', 1_320_000, '노란목공')]);
    assert.deepEqual([own.auto.length, own.arrived.size, own.candidates.get('t1')!.map((c) => [c.receivableIds[0], c.held])], [0, 0, [['sep', undefined]]], '적은 건을 쓰기 한참 전, 적은 날과도 먼 입금은 묻는다');
    const twins = go([tx('t1', '2026-10-12', 1_320_000, '박영희'), tx('t2', '2026-10-12', 1_320_000, '노란목공')]);
    assert.deepEqual([twins.auto.length, twins.candidates.get('t2')![0]!.held], [0, true], '같은 날 같은 금액이면 이름이 맞는 입금을 그 건의 돈으로 본다');
  });

  it('남의 돈으로 닫지 않는다: 상호보다 긴 이름은 후보만, 아는 다른 거래처의 돈은 금액이 같아도 후보로도 내지 않고, 똑같이 맞는 두 거래처는 고르지 않는다', () => {
    const r = { id: 'r1', cpKey: 'A', writtenOn: '2026-11-01', dueOn: '2026-12-01', remaining: 1_234_500 };
    const go = (payer: string, more: { listedAs?: string[]; leansTo?: string[] } = {}, cps = [cp('A', { name: '한빛상사', rep: '김민수' })], rs = [r]) => {
      const m = runMatch({ counterparties: cps, receivables: rs, txns: [{ ...tx('t', '2026-11-10', 1_234_500, payer), ...more }], rejects: new Set() });
      return [m.auto.length, m.arrived.size, (m.candidates.get('t') ?? []).length];
    };
    for (const payer of ['한빛상사물류', '한빛상사건설', '한빛상사 강남점']) assert.deepEqual(go(payer), [0, 0, 1], payer);
    for (const payer of ['한빛상', '한빛상사', '한빛상사김민수', '한빛상사 11월분', '한빛상사 12월', '한빛상사 물품대금', '한빛상사공사대금', '한빛상사 부가세']) assert.equal(go(payer)[0], 1, payer);
    assert.deepEqual(go('처음보는곳'), [0, 0, 1]);
    assert.deepEqual(go('한빛상', { listedAs: ['B'] }), [0, 0, 1], '다른 거래처의 상호 그대로면 잘린 이름으로 닫지 않는다');
    assert.deepEqual(go('한빛상사', {}, undefined, [{ ...r, writtenOn: '2026-12-01', dueOn: '2026-12-31' }]), [0, 0, 1], '3주 뒤에 쓴 계산서는 후보로만 낸다');
    assert.deepEqual(go('나래기획', { listedAs: ['B'] }), [0, 0, 0]);
    assert.deepEqual(go('나래기획', { leansTo: ['B'] }), [0, 0, 1]);
    assert.deepEqual(go('김민수', {}, [cp('A', { name: '한빛상사', rep: '김민수' }), cp('B', { name: '두빛상사', rep: '김민수' })], [r, { ...r, id: 'r2', cpKey: 'B' }]), [0, 0, 2]);
  });

  it('세금 환급금과 플랫폼 정산금은 입금자 글 전체가 그 이름일 때만이다. 이름이 섞인 가게와 부가세를 적은 손님은 보통 입금이다', () => {
    const payout = (payer: string) => isPayout({ direction: 'in', payer });
    for (const p of ['국세환급금', '강남세무서', '부가세환급', '(주)우아한형제들', '쿠팡 정산대금', '네이버']) assert.equal(payout(p), true, p);
    for (const p of ['박영희 부가세', '국세 상사', '세무서 앞 식당', '네이버 부동산', '옥션 마트', '쿠팡 풀필먼트']) assert.equal(payout(p), false, p);
  });

  it('낼 돈(출금): 규칙은 같고 근거 문구가 "받는 분"이다. 수수료 맞춤은 없다(이체 수수료는 따로 찍힌다)', () => {
    const base = { counterparties: [cp('S', { name: '에스자재' })], rejects: new Set<string>(), side: 'out' as const };
    const exact = runMatch({ ...base, receivables: [{ id: 'p1', cpKey: 'S', writtenOn: '2026-10-20', dueOn: '2026-11-19', remaining: 1_100_000 }], txns: [tx('t1', '2026-11-10', 1_100_000, '에스자재')] });
    assert.deepEqual(exact.auto.map((a) => a.receivableId), ['p1']);
    const early = runMatch({ ...base, receivables: [{ id: 'p1', cpKey: 'S', writtenOn: '2026-11-25', dueOn: '2026-12-25', remaining: 1_100_000 }], txns: [tx('t1', '2026-11-10', 1_100_000, '에스자재')] });
    assert.match(early.candidates.get('t1')![0]!.reason, /받는 분 이름이 상호와 같아요/);
    const less = runMatch({ ...base, receivables: [{ id: 'p1', cpKey: 'S', writtenOn: '2026-10-20', dueOn: '2026-11-19', remaining: 1_100_000 }], txns: [tx('t1', '2026-11-10', 1_099_500, '에스자재')] });
    assert.equal(less.candidates.get('t1')![0]!.fit, 'partial', '500원 적게 낸 것은 수수료가 아니라 일부 냄');
    assert.match(less.candidates.get('t1')![0]!.reason, /일부 냄/);
  });

  it('결제 조건 → 받기로 한 날', () => {
    assert.equal(dueDate('2026-10-05', { kind: 'days', n: 30 }), '2026-11-04');
    assert.equal(dueDate('2026-01-31', { kind: 'next_month_day', d: 31 }), '2026-02-28');
    assert.equal(dueDate('2026-12-10', { kind: 'month_end' }), '2027-01-31');
    assert.equal(dueDate('2026-12-10', { kind: 'none' }), null);
  });

  it('줄 열쇠: 같은 줄은 같은 열쇠, 같은 값이 둘이면 순번으로 가른다', () => {
    const row = { occurredAt: '2026-11-03', direction: 'in' as const, amount: 1000, balance: null, payer: 'x' };
    const k = rowKeys([row, row]);
    assert.notEqual(k[0], k[1]);
    assert.deepEqual(rowKeys([row, row]), k);
  });
});

describe('BankService(엔진, 실제 DB)', () => {
  let dir: string;
  let db: Db;
  let pid: string;
  let svc: BankService;
  let now = new Date('2026-11-12T01:00:00Z');
  const cipher = new ColumnCipher(new Uint8Array(randomBytes(32)));
  const call = <T>(m: string, p: Record<string, unknown> = {}) => svc.handle(m, { profileId: pid, ...p }) as Promise<T>;
  const code = (p: Promise<unknown>, c: string) => assert.rejects(p, (e: Error & { code?: string }) => e.code === c, c);
  type Overview = { summary: Record<string, unknown>; unpaid: ReceivableView[]; received: ReceivableView[]; review: TxnView[] };
  const me = syntheticBizNo(40);
  const aBiz = syntheticBizNo(41);
  const bBiz = syntheticBizNo(42);
  let acct: string;
  let aId: string;

  before(() => {
    dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-bank-'));
    db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
    pid = new ProfileRepo(db).upsert({ kind: 'business', displayName: '하늘상회', bizNo: me, corpNo: null, repName: '김하늘', bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
    svc = new BankService(db, cipher, new Uint8Array(randomBytes(32)), { vaultDir: path.join(dir, 'vault'), files: new FileCipher(new Uint8Array(32)), now: () => now });
  });
  after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('프로토콜: 은행 메서드는 모두 main 전용 목록(READ_QUERIES·COMMANDS 밖)에 따로 있다', () => {
    for (const m of [...BANK_READ_QUERIES, ...BANK_COMMANDS]) {
      assert.ok(!(READ_QUERIES as readonly string[]).includes(m) && !(COMMANDS as readonly string[]).includes(m) && !(MAIN_ONLY as readonly string[]).includes(m), m);
    }
  });

  it('내 계좌: 번호는 봉인 칸 + 끝 4자리, 같은 번호 두 번 금지, [보기]로만 전체', async () => {
    await code(call('bank.addAccount', { bank: '국민', number: '123456-01-987654' }), 'consent_required');
    await call('bank.consent', { version: '09-v1' });
    const a = await call<{ id: string; last4: string }>('bank.addAccount', { bank: '국민', number: '123456-01-987654', alias: '주거래' });
    acct = a.id;
    assert.equal(a.last4, '7654');
    assert.ok(!JSON.stringify(a).includes('123456'));
    const raw = db.prepare('SELECT * FROM bank_accounts').get() as Record<string, unknown>;
    assert.ok(!Buffer.from(raw.number_enc as Uint8Array).toString('latin1').includes('987654'), '봉인 칸에 평문 없음');
    await code(call('bank.addAccount', { bank: '국민', number: '12345601987654' }), 'duplicate_account');
    await code(call('bank.addAccount', { bank: '국민', number: '12' }), 'bad_account_number');
    assert.deepEqual(await call('bank.revealAccount', { id: acct }), { number: '12345601987654' });
  });

  it('홈택스 목록 → 받을 돈 건(거래처 없으면 만듦), 내가 공급받는자인 줄(매입)은 받을 돈이 아니라 낼 돈으로 간다', async () => {
    const rows = [
      { approvalNo: approval(1), writtenOn: '2026-10-05', supplierBizNo: me, buyerBizNo: aBiz, buyerName: '(주)에이상사', buyerRep: '이에이', item: '컨설팅', total: 3_300_000, supply: 3_000_000, tax: 300_000 },
      { approvalNo: approval(2), writtenOn: '2026-10-10', supplierBizNo: me, buyerBizNo: bBiz, buyerName: '비상사', buyerRep: '박비', item: '납품', total: 1_100_000, supply: 1_000_000, tax: 100_000 },
      { approvalNo: approval(3), writtenOn: '2026-10-11', supplierBizNo: bBiz, buyerBizNo: me, buyerName: '하늘상회', buyerRep: '김하늘', item: '매입', total: 55_000, supply: 50_000, tax: 5_000 },
    ];
    const r = await call<{ created: number; purchase: number; newCounterparties: number; documentId: string }>('bank.importInvoices', { rows, file: { bytes: new TextEncoder().encode('fake list'), ext: 'xlsx', displayName: '/x/목록.xlsx' } });
    assert.equal(r.created, 2);
    assert.equal(r.purchase, 1);
    assert.equal(r.newCounterparties, 2, '매입 줄의 공급자(비상사)는 이미 만든 거래처를 쓴다');
    const again = await call<{ created: number; merged: number }>('bank.importInvoices', { rows: rows.slice(0, 2) });
    assert.deepEqual([again.created, again.merged], [0, 2], '같은 승인번호는 합친다');
    aId = new CounterpartyRepo(db).byBizNo(aBiz)!.id;
    const o = await call<Overview>('db.query.bank.overview');
    assert.equal(o.unpaid.length, 2);
    assert.equal(o.unpaid.find((v) => v.cpName === '(주)에이상사')!.dueOn, '2026-11-04');
    assert.equal(o.summary.stale, true);
    assert.deepEqual(o.unpaid.map((v) => v.status), ['unknown', 'unknown'], '거래내역이 없으면 못 받음이 아니라 확인 못 함');
    assert.equal(o.summary.overdueCount, 0, '모르는 상태에서 기한 지남이라고 하지 않는다');
    const pay = (o as unknown as { payables: { unpaid: ReceivableView[] } }).payables.unpaid;
    assert.deepEqual(pay.map((v) => [v.cpName, v.total]), [['비상사', 55_000]]);
  });

  it('거래내역 넣기 → 계산서보다 먼저 들어온 돈은 후보 → [맞아요] → 별칭 제안 → 다음 달은 자동, 다시 올려도 같은 결과', async () => {
    const rows = [
      { occurredAt: '2026-10-03 14:22', day: '2026-10-03', direction: 'in', amount: 3_300_000, balance: 5_300_000, payer: '김철수', memo: '타행' },
      { occurredAt: '2026-11-04 09:00', day: '2026-11-04', direction: 'out', amount: 12_000, balance: 5_288_000, payer: '편의점', memo: '카드' },
      { occurredAt: '2026-11-05 10:00', day: '2026-11-05', direction: 'in', amount: 777, balance: 5_288_777, payer: '이자', memo: '결산' },
    ];
    const r = await call<{ newCount: number; match: { auto: number; review: number; unknown: number } }>('bank.importTxns', { accountId: acct, rows, file: { bytes: new TextEncoder().encode('fake bank'), ext: 'csv' } });
    assert.equal(r.newCount, 3);
    assert.deepEqual(r.match, { auto: 0, review: 1, unknown: 0 }, '이자로 나뉘는 입금은 묻지 않는다');
    const again = await call<{ newCount: number; duplicateCount: number }>('bank.importTxns', { accountId: acct, rows });
    assert.deepEqual([again.newCount, again.duplicateCount], [0, 3]);
    let o = await call<Overview>('db.query.bank.overview');
    const t = o.review.find((x) => x.amount === 3_300_000)!;
    assert.equal(t.candidates[0]!.cpName, '(주)에이상사');
    assert.match(t.candidates[0]!.reason, /처음 보는 이름/);
    const acc = await call<{ aliasOffer: { name: string; counterpartyId: string; conflict: boolean } }>('bank.accept', { txnId: t.id, receivableIds: t.candidates[0]!.receivableIds });
    assert.deepEqual(acc.aliasOffer, { name: '김철수', counterpartyId: aId, conflict: false });
    await call('bank.addAlias', { counterpartyId: aId, name: acc.aliasOffer.name, source: 'learned' });
    o = await call<Overview>('db.query.bank.overview');
    assert.equal(o.received.length, 1);
    assert.equal(o.received[0]!.via, 'manual');
    assert.equal(o.summary.latestDay, '2026-11-05');
    assert.equal(o.summary.stale, false);
    await call('bank.importInvoices', { rows: [{ approvalNo: approval(4), writtenOn: '2026-11-06', supplierBizNo: me, buyerBizNo: aBiz, buyerName: '(주)에이상사', total: 2_200_000 }] });
    const r2 = await call<{ match: { auto: number } }>('bank.importTxns', { accountId: acct, rows: [{ occurredAt: '2026-11-10', day: '2026-11-10', direction: 'in', amount: 2_200_000, balance: null, payer: '김 철수', memo: null }] });
    assert.equal(r2.match.auto, 1);
    o = await call<Overview>('db.query.bank.overview');
    const auto = o.received.find((v) => v.total === 2_200_000)!;
    assert.equal(auto.via, 'auto');
  });

  it('떼기 → 다시 후보로 내지 않음 → 되돌리기, 받았음 표시(현금) → 되돌리기, 기록이 남는다', async () => {
    let o = await call<Overview>('db.query.bank.overview');
    const auto = o.received.find((v) => v.total === 2_200_000)!;
    const d = await call<{ allocs: Array<{ id: string; removedAt: string | null; decidedBy: string }>; events: Array<{ seq: number; action: string; actor: string }> }>('db.query.bank.receivable', { id: auto.id });
    const live = d.allocs.find((a) => !a.removedAt)!;
    assert.equal(live.decidedBy, 'auto');
    const det = await call<{ seq: number }>('bank.detach', { allocId: live.id });
    o = await call<Overview>('db.query.bank.overview');
    assert.ok(o.unpaid.some((v) => v.id === auto.id), '뗀 건은 다시 못 받은 돈');
    const free = o.review.find((x) => x.amount === 2_200_000)!;
    assert.ok(!free.candidates.some((c) => c.receivableIds.includes(auto.id)), '뗀 짝은 후보가 아니다');
    await call('bank.undo', { seq: det.seq });
    await code(call('bank.undo', { seq: det.seq }), 'already_undone');
    o = await call<Overview>('db.query.bank.overview');
    assert.ok(o.received.some((v) => v.id === auto.id), '되돌리면 다시 받음');
    const b = o.unpaid.find((v) => v.cpName === '비상사')!;
    const mk = await call<{ seq: number }>('bank.markReceived', { receivableId: b.id, method: 'cash', memo: '현장' });
    o = await call<Overview>('db.query.bank.overview');
    const bv = o.received.find((v) => v.id === b.id)!;
    assert.equal(bv.offAccount, 'cash');
    await call('bank.undo', { seq: mk.seq });
    o = await call<Overview>('db.query.bank.overview');
    assert.ok(o.unpaid.some((v) => v.id === b.id));
    const ev = await call<{ events: Array<{ action: string }> }>('db.query.bank.receivable', { id: auto.id });
    assert.deepEqual(ev.events.map((e) => e.action), ['attach', 'detach', 'undo']);
  });

  it('[이 거래처 입금으로] + 기억하기 → 별칭, 다른 거래처 별칭과 겹치면 기억하지 않는다. 상관없는 입금', async () => {
    const o0 = await call<Overview>('db.query.bank.overview');
    const b = o0.unpaid.find((v) => v.cpName === '비상사')!;
    await call('bank.importTxns', { accountId: acct, rows: [{ occurredAt: '2026-10-08', day: '2026-10-08', direction: 'in', amount: 1_100_000, balance: null, payer: '박비대표', memo: null }] });
    let o = await call<Overview>('db.query.bank.overview');
    const t = o.review.find((x) => x.payer === '박비대표')!;
    const r = await call<{ conflict: boolean; aliasId: string | null; auto: boolean }>('bank.assignTxn', { txnId: t.id, counterpartyId: b.counterpartyId, remember: true });
    assert.equal(r.conflict, false);
    assert.ok(r.aliasId);
    assert.equal(r.auto, true, '그 거래처의 같은 금액 건이 하나라 받음');
    assert.ok((await call<Overview>('db.query.bank.overview')).received.some((v) => v.id === b.id));
    const clash = await call<{ conflict: boolean }>('bank.assignTxn', { txnId: t.id, counterpartyId: aId, remember: true });
    assert.equal(clash.conflict, true);
    assert.ok(!o.review.some((x) => x.amount === 777), '이자는 맞춰 볼 입금에 없다');
    await call('bank.importTxns', { accountId: acct, rows: [{ occurredAt: '2026-11-12', day: '2026-11-12', direction: 'in', amount: 50_000, balance: null, payer: '모르는분', memo: null }] });
    o = await call<Overview>('db.query.bank.overview');
    const stray = o.review.find((x) => x.payer === '모르는분')!;
    assert.deepEqual(stray.candidates, []);
    await call('bank.ignoreTxn', { txnId: stray.id, reason: 'other' });
    o = await call<Overview>('db.query.bank.overview');
    assert.ok(!o.review.some((x) => x.id === stray.id));
    const rep = await call<{ bankLines: { in: Record<string, { amount: number } | undefined> } }>('db.query.bank.report', { month: '2026-11', months: 1 });
    assert.equal(rep.bankLines.in.interest?.amount, 777);
    assert.ok((rep.bankLines.in.other?.amount ?? 0) >= 50_000, '상관없음을 눌러도 리포트 통장 들어온 돈에 남는다');
  });

  it('대화 도구 receivables: 아직 받지 않은 건만, 금액은 남은 돈, 계좌가 없으면 null(not_set_up)', async () => {
    const host = (rpc: (m: string, p?: Record<string, unknown>) => Promise<unknown>) =>
      new BankHost({ rpc, profileId: async () => pid, pick: async () => null, readSheet: async () => { throw new Error('unused'); }, log: () => {} });
    const rows = await host((m, p) => svc.handle(m, p ?? {})).receivables();
    const o = await call<Overview>('db.query.bank.overview');
    assert.deepEqual(rows, o.unpaid.filter((v) => v.status !== 'arrived').map((v) => ({ counterpartyId: v.counterpartyId, counterparty: v.cpName, date: v.writtenOn, total: v.remaining, supply: Math.round((v.remaining * (v.total - (v.tax ?? 0))) / v.total), ...(v.status === 'unknown' ? { unconfirmed: true } : {}) })));
    assert.ok(rows!.every((r) => r.counterparty !== '(주)에이상사' && r.counterparty !== '비상사'), '다 받은 건은 없다');
    assert.equal(await host(async () => ({ accounts: [], unpaid: [] })).receivables(), null);
  });

  it('원장(H-01 committed) 건을 받을 돈으로 들이고, 같은 승인번호의 홈택스 건과 하나로 합친다', async () => {
    const runId = 'run-ledger-1';
    new RunRepo(db).create({ id: runId, playbookId: 'hometax.invoice.issue', playbookVersion: '1', packageDigest: 'd', profileId: pid, trigger: 'local', inputsHash: 'i' });
    db.prepare('UPDATE runs SET inputs_json_enc = ? WHERE id = ?').run(cipher.seal(JSON.stringify({ v: 1, counterpartyId: aId, supply: 500_000, tax: 50_000 }), `runs.inputs_json_enc|${runId}`), runId);
    const ap = approval(9);
    db.prepare(`INSERT INTO irreversible_log (intent_id, step_id, attempt, run_id, business_key, playbook_id, inputs_hash, package_digest, action_hash, state, armed_at, device_id, verify_ref)
      VALUES ('i1', 's1', 1, ?, 'bk', 'hometax.invoice.issue', 'ih', 'pd', 'ah', 'committed', '2026-11-11T09:00:00Z', 'dev', ?)`).run(runId, `${ap.slice(0, 8)}-${ap.slice(8, 16)}-${ap.slice(16)}`);
    let o = await call<Overview>('db.query.bank.overview');
    const led = o.unpaid.find((v) => v.total === 550_000)!;
    assert.deepEqual(led.sources, ['ledger']);
    assert.equal(led.writtenOn, '2026-11-11');
    await call('bank.importInvoices', { rows: [{ approvalNo: ap, writtenOn: '2026-11-11', supplierBizNo: me, buyerBizNo: aBiz, buyerName: '(주)에이상사', item: '자문', total: 550_000 }] });
    o = await call<Overview>('db.query.bank.overview');
    const merged = o.unpaid.filter((v) => v.total === 550_000);
    assert.equal(merged.length, 1);
    assert.deepEqual(merged[0]!.sources, ['ledger', 'hometax']);
    assert.equal(merged[0]!.item, '자문');
  });

  it('수정세금계산서(ADR-058)를 받을 돈에 한 번만 반영한다: 반품은 당초분을 줄이고, 잘못 적음은 당초분을 지우고 새 장을 둔다', async () => {
    const issue = (runId: string, n: number | string, o: { supply: number; tax: number; item?: string; issueDate?: string }, amend?: { of: string; what: string }) => {
      new RunRepo(db).create({ id: runId, playbookId: 'hometax.invoice.issue', playbookVersion: '1', packageDigest: 'd', profileId: pid, trigger: 'local', inputsHash: 'i' });
      db.prepare('UPDATE runs SET inputs_json_enc = ? WHERE id = ?').run(cipher.seal(JSON.stringify({ v: 1, counterpartyId: aId, ...o }), `runs.inputs_json_enc|${runId}`), runId);
      const ap = typeof n === 'string' ? n : approval(n);
      db.prepare(`INSERT INTO irreversible_log (intent_id, step_id, attempt, run_id, business_key, playbook_id, inputs_hash, package_digest, action_hash, state, armed_at, device_id, verify_ref)
        VALUES (?, 's1', 1, ?, ?, 'hometax.invoice.issue', 'ih', 'pd', 'ah', 'committed', '2026-11-12T09:00:00Z', 'dev', ?)`).run(`i-${runId}`, runId, `bk-${runId}`, `${ap.slice(0, 8)}-${ap.slice(8, 16)}-${ap.slice(16)}`);
      if (amend)
        db.prepare(`INSERT INTO invoice_amends (run_id, intent_id, original_approval_no, what, block_key, issue_date, supply, tax, item, cp_biz_no, state, approval_no, created_at, updated_at)
          VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 'committed', ?, '2026-11-12T09:00:00Z', '2026-11-12T09:00:00Z')`).run(runId, `i-${runId}`, amend.of, amend.what, o.issueDate ?? '2026-11-12', o.supply, o.tax, o.item ?? '', aBiz, ap);
      return `${ap.slice(0, 8)}-${ap.slice(8, 16)}-${ap.slice(16)}`;
    };
    const orig = issue('run-amend-orig', `${approval(21).slice(0, 16)}AB12CD34`, { supply: 1_234_000, tax: 123_400, item: '부품 외 2건', issueDate: '2026-11-03' });
    let o = await call<Overview>('db.query.bank.overview');
    const first = o.unpaid.find((v) => v.total === 1_357_400)!;
    assert.equal(first.item, '부품 외 2건', '앱 발급 품목은 실행 입력에서 온다');
    assert.equal(first.writtenOn, '2026-11-03', '작성일자는 실행 입력의 작성일자');
    issue('run-amend-ret', 22, { supply: -300_000, tax: -30_000, item: '반품', issueDate: '2026-11-12' }, { of: orig, what: 'returned' });
    o = await call<Overview>('db.query.bank.overview');
    assert.ok(o.unpaid.some((v) => v.id === first.id && v.total === 1_027_400), '반품만큼 당초분이 줄었다');
    assert.ok(!o.unpaid.some((v) => v.total < 0), '음수 줄은 만들지 않는다');
    await call('bank.rematch');
    o = await call<Overview>('db.query.bank.overview');
    assert.equal(o.unpaid.find((v) => v.id === first.id)!.total, 1_027_400, '다시 계산해도 한 번만 반영');

    const orig2 = issue('run-amend-orig2', 23, { supply: 400_000, tax: 40_000, item: '설치' });
    issue('run-amend-fix', 24, { supply: 450_000, tax: 45_000, item: '설치' }, { of: orig2, what: 'wrong_entry' });
    o = await call<Overview>('db.query.bank.overview');
    assert.ok(!o.unpaid.some((v) => v.total === 440_000), '잘못 적은 당초분은 받을 돈에서 빠진다');
    assert.equal(o.unpaid.filter((v) => v.total === 495_000).length, 1, '고친 새 장 하나만 남는다');
    const ap2 = orig2.replace(/-/g, '');
    await call('bank.importInvoices', { rows: [{ approvalNo: ap2, writtenOn: '2026-11-12', supplierBizNo: me, buyerBizNo: aBiz, buyerName: '(주)에이상사', item: '설치', total: 440_000 }] });
    o = await call<Overview>('db.query.bank.overview');
    assert.ok(!o.unpaid.some((v) => v.total === 440_000), '홈택스 목록이 당초분을 처음 금액으로 다시 실어 와도 되살아나지 않는다');

    const r = await call<{ partners: { sale: { top: Array<{ name: string; amount: number }> } }; items: { sale: { top: Array<{ name: string | null; amount: number }> } }; sales: { invoices: { amount: number } } }>('db.query.bank.report', { month: '2026-11', months: 1 });
    const cf = await call<{ month: { accrual: { salesInvoices: number } } }>('db.query.bank.cashflow', { month: '2026-11' });
    assert.equal(r.sales.invoices.amount, cf.month.accrual.salesInvoices, '리포트와 돈 흐름은 같은 숫자');
    assert.ok(r.items.sale.top.some((x) => x.name === '부품' && x.amount === 1_027_400), '품목은 "외 n건"을 떼고 묶는다');

    const byHand = approval(25);
    await call('bank.importInvoices', { rows: [{ approvalNo: byHand, writtenOn: '2026-11-10', supplierBizNo: me, buyerBizNo: aBiz, buyerName: '(주)에이상사', item: '점검', supply: 600_000, tax: 60_000, total: 660_000 }] });
    const no = `${byHand.slice(0, 8)}-${byHand.slice(8, 16)}-${byHand.slice(16)}`;
    issue('run-amend-hand', 26, { supply: -100_000, tax: -10_000, item: '점검' }, { of: no, what: 'amount_changed' });
    o = await call<Overview>('db.query.bank.overview');
    assert.ok(o.unpaid.some((v) => v.total === 550_000), '홈택스에서 직접 낸 계산서도 앱에서 고친 만큼 받을 돈이 줄어든다');
    const sales = await call<{ rows: OutsideSale[] }>('db.query.bank.outsideSales');
    assert.deepEqual(sales.rows.filter((v) => v.approvalNo === no).map((v) => [v.supply, v.tax, v.amend]), [[600_000, 60_000, { cancelled: false, replaced: false, unconfirmed: false, adjusted: { supply: -100_000, tax: -10_000 } }]], '당초 금액은 그대로고 고친 만큼은 따로 센다');

    const sheet = (n: number, item: string, supply: number, amendOf?: number) => ({ approvalNo: approval(n), writtenOn: '2026-11-12', supplierBizNo: me, buyerBizNo: aBiz, buyerName: '(주)에이상사', item, supply, tax: supply / 10, total: supply + supply / 10, ...(amendOf ? { amendOf: approval(amendOf) } : {}) });
    const twins = [sheet(41, '보수', 700_000), sheet(42, '보수', 700_000)];
    await call('bank.importInvoices', { rows: twins });
    issue('run-amend-twin', 43, { supply: -700_000, tax: -70_000, item: '보수' }, { of: portalApprovalNo(approval(41)), what: 'deal_cancelled' });
    await call('bank.importInvoices', { rows: [...twins, sheet(43, '보수', -700_000, 41), sheet(44, '보수', -700_000, 42)] });
    const after = await call<{ rows: OutsideSale[] }>('db.query.bank.outsideSales');
    assert.equal(after.rows.find((v) => v.approvalNo === portalApprovalNo(approval(42)))?.amend?.cancelled, true, '같은 날 같은 금액 둘 가운데 하나는 앱에서, 이것은 홈택스에서 직접 취소했다');

    const raised = [sheet(45, '증축', 300_000), sheet(46, '증축', 100_000, 45)];
    await call('bank.importInvoices', { rows: raised });
    issue('run-amend-raised', 47, { supply: -400_000, tax: -40_000, item: '증축' }, { of: portalApprovalNo(approval(45)), what: 'deal_cancelled' });
    await call('bank.importInvoices', { rows: [...raised, sheet(47, '증축', -400_000, 45)] });
    o = await call<Overview>('db.query.bank.overview');
    assert.deepEqual(o.unpaid.filter((v) => v.item === '증축' && v.remaining).map((v) => v.remaining), [], '홈택스에서 직접 올린 만큼까지 앱에서 취소하면 받을 돈이 남지 않는다');
  });

  it('계좌를 지우면 그 입출금과 맞춤이 함께 지워지고 건은 못 받음으로 돌아간다', async () => {
    now = new Date('2026-11-30T01:00:00Z');
    const s = await call<{ stale: boolean }>('db.query.bank.summary');
    assert.equal(s.stale, true, '기준일이 7일 넘게 지나면 확인 못 함');
    const r = await call<{ removedAllocs: number }>('bank.deleteAccount', { id: acct });
    assert.ok(r.removedAllocs >= 2);
    const o = await call<Overview>('db.query.bank.overview');
    assert.equal(o.received.length, 0);
  });
});

describe('자동 확정·입금 들어옴과 입금 순서(09 §6.3)', () => {
  let dir: string;
  let db: Db;
  let pid: string;
  let svc: BankService;
  const me = syntheticBizNo(70);
  const call = <T>(m: string, p: Record<string, unknown> = {}) => svc.handle(m, { profileId: pid, ...p }) as Promise<T>;
  type Overview = { unpaid: ReceivableView[]; received: ReceivableView[]; review: TxnView[] };

  before(() => {
    dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-order-'));
    db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
    pid = new ProfileRepo(db).upsert({ kind: 'business', displayName: '하늘상회', bizNo: me, corpNo: null, repName: '김하늘', bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
    svc = new BankService(db, new ColumnCipher(new Uint8Array(randomBytes(32))), new Uint8Array(randomBytes(32)), { vaultDir: path.join(dir, 'vault'), files: new FileCipher(new Uint8Array(32)), now: () => new Date('2026-12-08T01:00:00Z') });
  });
  after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('나중 입금을 사람이 먼저 붙여 남은 돈이 앞선 입금과 같아져도 앞선 입금은 자동으로 닫지 않는다', async () => {
    await call('bank.consent', { version: '09-v1' });
    const acct = (await call<{ id: string }>('bank.addAccount', { bank: '우리', number: '1002-123-457890' })).id;
    await call('bank.importInvoices', { rows: [{ approvalNo: approval(200), writtenOn: '2026-10-05', supplierBizNo: me, buyerBizNo: syntheticBizNo(71), buyerName: '에이상사', total: 825_000, tax: 75_000, receipt: '청구' }] });
    const t = (day: string, amount: number) => ({ occurredAt: `${day} 10:00`, day, direction: 'in', amount, balance: null, payer: '에이상사', memo: '타행이체' });
    await call('bank.importTxns', { accountId: acct, period: { from: '2026-10-01', to: '2026-12-07' }, rows: [t('2026-11-11', 75_000), t('2026-11-20', 75_000), t('2026-12-03', 750_000)] });
    let o = await call<Overview>('db.query.bank.overview');
    const late = o.review.find((x) => x.amount === 750_000)!;
    const acc = await call<{ aliasOffer: { name: string; counterpartyId: string } }>('bank.accept', { txnId: late.id, receivableIds: late.candidates[0]!.receivableIds });
    await call('bank.addAlias', { counterpartyId: acc.aliasOffer.counterpartyId, name: acc.aliasOffer.name, source: 'learned' });
    o = await call<Overview>('db.query.bank.overview');
    assert.deepEqual(o.received, [], '11-11 75,000원이 남은 75,000원에 자동으로 붙지 않는다');
    assert.deepEqual(o.unpaid.map((v) => [v.remaining, v.status]), [[75_000, 'arrived']], '닫지 않고 입금 들어옴으로 두어 사람이 본다');
  });

  it('직접 받았다고 적은 건의 입금은 같은 거래처의 다른 건을 닫지 않고, 대화에서 묻지도 않는다. 적은 건 하나에 입금 하나만 그렇게 본다', async () => {
    const acct = (await call<{ id: string }>('bank.addAccount', { bank: '국민', number: '123-45-678902' })).id;
    const inv = (i: number, writtenOn: string) => ({ approvalNo: approval(230 + i), writtenOn, supplierBizNo: me, buyerBizNo: syntheticBizNo(74), buyerName: '노란목공', total: 1_320_000, tax: 120_000, receipt: '청구' });
    await call('bank.importInvoices', { rows: [inv(1, '2026-09-01'), inv(2, '2026-10-01'), inv(3, '2026-11-01')] });
    const mine = async () => {
      const o = await call<Overview>('db.query.bank.overview');
      const asks = o.review.filter((x) => x.payer === '노란목공');
      return { left: o.unpaid.filter((v) => v.cpName === '노란목공').map((v) => v.writtenOn), asks: asks.map((x) => x.day), held: asks.every((x) => x.candidates.every((c) => c.held)) };
    };
    const byMonth = async (month: string) => (await call<Overview>('db.query.bank.overview')).unpaid.find((v) => v.cpName === '노란목공' && v.writtenOn.startsWith(month))!.id;
    await call('bank.markReceived', { receivableId: await byMonth('2026-10'), method: 'cash', on: '2026-10-12' });
    const t = (day: string) => ({ occurredAt: `${day} 10:00`, day, direction: 'in', amount: 1_320_000, balance: null, payer: '노란목공', memo: '타행이체' });
    await call('bank.importTxns', { accountId: acct, period: { from: '2026-09-01', to: '2026-11-05' }, rows: [t('2026-10-12')] });
    assert.deepEqual(await mine(), { left: ['2026-09-01', '2026-11-01'], asks: ['2026-10-12'], held: true });
    await call('bank.exclude', { receivableId: await byMonth('2026-09'), reason: '숨김' });
    await call('bank.importTxns', { accountId: acct, period: { from: '2026-11-06', to: '2026-12-07' }, rows: [t('2026-11-11')] });
    assert.deepEqual((await mine()).left, []);
  });

  it('매달 같은 금액을 내는 거래처는 그날까지 쓴 같은 금액 건이 하나라 달마다 그달 건으로 받는다', async () => {
    const acct = (await call<{ id: string }>('bank.addAccount', { bank: '국민', number: '123-45-678901' })).id;
    const inv = (i: number, writtenOn: string) => ({ approvalNo: approval(210 + i), writtenOn, supplierBizNo: me, buyerBizNo: syntheticBizNo(72), buyerName: '푸른건설', total: 1_100_000, tax: 100_000, receipt: '청구' });
    await call('bank.importInvoices', { rows: [inv(1, '2026-09-01'), inv(2, '2026-10-01'), inv(3, '2026-11-01')] });
    const t = (day: string) => ({ occurredAt: `${day} 10:00`, day, direction: 'in', amount: 1_100_000, balance: null, payer: '푸른건설', memo: '타행이체' });
    await call('bank.importTxns', { accountId: acct, period: { from: '2026-09-01', to: '2026-12-07' }, rows: [t('2026-09-11'), t('2026-10-12'), t('2026-11-11')] });
    const o = await call<Overview>('db.query.bank.overview');
    assert.deepEqual(o.unpaid.filter((v) => v.cpName === '푸른건설'), []);
    assert.deepEqual(o.received.filter((v) => v.cpName === '푸른건설').map((v) => [v.writtenOn, v.status, v.via]).reverse(), [['2026-09-01', 'received', 'auto'], ['2026-10-01', 'received', 'auto'], ['2026-11-01', 'received', 'auto']]);
    assert.deepEqual(o.review.filter((x) => x.payer === '푸른건설'), [], '둘째 달부터 확인할 입금으로 묻지 않는다');
  });
});

describe('거래처를 정한 입금(09 §6.5)', () => {
  let tmp: string;
  let db: Db;
  let pid: string;
  let svc: BankService;
  const me = syntheticBizNo(60);
  const call = <T = unknown>(m: string, p: Record<string, unknown> = {}) => svc.handle(m, { profileId: pid, ...p }) as Promise<T>;
  type Overview = { unpaid: ReceivableView[]; review: TxnView[] };
  const seen = async (payer: string) => {
    const t = (await call<Overview>('db.query.bank.overview')).review.find((x) => x.payer === payer);
    return t ? t.candidates.length : null;
  };
  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sax-bank-assign-'));
    db = openDatabase(path.join(tmp, 'sax.db'), randomBytes(32));
    pid = new ProfileRepo(db).upsert({ kind: 'business', displayName: '하늘상회', bizNo: me, corpNo: null, repName: '김하늘', bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
    svc = new BankService(db, new ColumnCipher(new Uint8Array(randomBytes(32))), new Uint8Array(randomBytes(32)), { vaultDir: path.join(tmp, 'vault'), files: new FileCipher(new Uint8Array(32)), now: () => new Date('2026-11-12T01:00:00Z') });
  });
  after(() => {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('맞춰 볼 건이 어느 길로 없어져도 남은 돈은 다시 보인다. 처음부터 맞출 건이 없는 거래처로 정한 줄은 끝난 일이다', async () => {
    await call('bank.consent', { version: '09-v1' });
    const acct = (await call<{ id: string }>('bank.addAccount', { bank: '국민', number: '12345601987654' })).id;
    const ways = ['받음', '숨김', '아니요', '떼기', '다른입금'];
    const rows = ways.map((w, i) => ({ approvalNo: approval(60 + i), writtenOn: '2026-10-05', supplierBizNo: me, buyerBizNo: syntheticBizNo(61 + i), buyerName: `${w}상사`, total: 1_100_000 + i * 110_000 }));
    await call('bank.importInvoices', { rows });
    const txn = (payer: string, amount: number, day = '2026-11-03') => ({ occurredAt: day, day, direction: 'in', amount, balance: null, payer, memo: null });
    await call('bank.importTxns', { accountId: acct, rows: [...ways.map((w, i) => txn(`${w}손님`, 700_000 + i * 1_000)), txn('빈손님', 333_000)] });
    const o = await call<Overview>('db.query.bank.overview');
    const cpOf = (w: string) => new CounterpartyRepo(db).byBizNo(syntheticBizNo(61 + ways.indexOf(w)))!.id;
    const inv = (w: string) => o.unpaid.find((v) => v.cpName === `${w}상사`)!;
    const dep = (w: string) => o.review.find((t) => t.payer === `${w}손님`)!;
    for (const w of ways) {
      await call('bank.assignTxn', { txnId: dep(w).id, counterpartyId: cpOf(w) });
      assert.equal(await seen(`${w}손님`), 1, w);
    }
    const mark = await call<{ seq: number }>('bank.markReceived', { receivableId: inv('받음').id, method: 'cash' });
    await call('bank.exclude', { receivableId: inv('숨김').id, reason: 'other' });
    await call('bank.reject', { txnId: dep('아니요').id, receivableId: inv('아니요').id });
    await call('bank.accept', { txnId: dep('떼기').id, receivableIds: [inv('떼기').id] });
    const alloc = (await call<{ allocs: Array<{ id: string }> }>('db.query.bank.receivable', { id: inv('떼기').id })).allocs[0]!;
    await call('bank.detach', { allocId: alloc.id });
    await call('bank.importTxns', { accountId: acct, rows: [txn('다른입금상사', inv('다른입금').total, '2026-11-05')] });
    for (const w of ways) assert.equal(await seen(`${w}손님`), 0, w);
    await call('bank.undo', { seq: mark.seq });
    assert.equal(await seen('받음손님'), 1, '되돌리면 정한 거래처의 후보가 다시 나온다');

    await call('bank.assignTxn', { txnId: dep('숨김').id, counterpartyId: cpOf('숨김') });
    await call('bank.assignTxn', { txnId: dep('빈').id, counterpartyId: cpOf('숨김') });
    assert.deepEqual([await seen('숨김손님'), await seen('빈손님')], [null, null]);
    await call('bank.importInvoices', { rows: [{ ...rows[1]!, approvalNo: approval(70), writtenOn: '2026-11-01' }] });
    assert.equal(await seen('빈손님'), 1, '계산서가 생기면 후보');
    const later = (await call<Overview>('db.query.bank.overview')).unpaid.find((v) => v.writtenOn === '2026-11-01')!;
    await call('bank.markReceived', { receivableId: later.id, method: 'cash' });
    assert.equal(await seen('빈손님'), 0);
  });
});

describe('입금 들어옴(09 §6.3 개정 2026-12-08)', () => {
  let dir: string;
  let db: Db;
  let pid: string;
  let svc: BankService;
  const me = syntheticBizNo(60);
  const call = <T>(m: string, p: Record<string, unknown> = {}) => svc.handle(m, { profileId: pid, ...p }) as Promise<T>;
  type Overview = { summary: { unpaidTotal: number; reviewCount: number }; unpaid: ReceivableView[]; received: ReceivableView[]; review: TxnView[]; excluded: ReceivableView[]; splits: Array<{ receivableId: string; txnIds: string[] }> };

  before(() => {
    dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-arrived-'));
    db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
    pid = new ProfileRepo(db).upsert({ kind: 'business', displayName: '하늘상회', bizNo: me, corpNo: null, repName: '김하늘', bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
    svc = new BankService(db, new ColumnCipher(new Uint8Array(randomBytes(32))), new Uint8Array(randomBytes(32)), { vaultDir: path.join(dir, 'vault'), files: new FileCipher(new Uint8Array(32)), now: () => new Date('2026-12-08T01:00:00Z') });
  });
  after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('이름과 금액이 맞으면 받음, 수수료를 빼고 들어온 돈은 상호 앞부분이 맞으면 입금 들어옴, 처음 보는 이름은 묻는다. 리포트 통장과 모르는 입금도 같은 판단을 쓴다. [아니에요]면 다시 받을 돈', async () => {
    await call('bank.consent', { version: '09-v1' });
    const acct = (await call<{ id: string }>('bank.addAccount', { bank: '우리', number: '1002-123-451234' })).id;
    const inv = (i: number, name: string, writtenOn: string, total: number) => ({ approvalNo: approval(100 + i), writtenOn, supplierBizNo: me, buyerBizNo: syntheticBizNo(60 + i), buyerName: name, total, tax: Math.round(total / 11), receipt: '청구' });
    await call('bank.importInvoices', { rows: [inv(1, '에이상사', '2026-11-03', 3_300_000), inv(2, '가나식자재', '2026-11-05', 1_353_000), inv(3, '다물산', '2026-11-06', 993_000)] });
    const t = (day: string, amount: number, payer: string) => ({ occurredAt: `${day} 10:00`, day, direction: 'in', amount, balance: null, payer, memo: '타행이체' });
    await call('bank.importTxns', { accountId: acct, period: { from: '2026-11-01', to: '2026-12-07' }, rows: [t('2026-12-03', 3_300_000, '에이상사'), t('2026-12-05', 1_352_500, '가나식'), t('2026-12-06', 993_000, '김모름')] });
    let o = await call<Overview>('db.query.bank.overview');
    assert.deepEqual(Object.fromEntries(o.unpaid.map((v) => [v.cpName, v.status])), { 가나식자재: 'arrived', 다물산: 'unpaid' }, '에이상사만 바로 받음');
    assert.equal(o.summary.unpaidTotal, 993_000);
    const damul = { txnId: o.review[0]!.id, receivableId: o.unpaid.find((v) => v.cpName === '다물산')!.id };
    assert.deepEqual(o.review.map((x) => [x.payer, x.candidates.map((c) => c.receivableIds[0])]), [['김모름', [damul.receivableId]]]);
    await call('bank.apart', { txnIds: [damul.txnId] });
    assert.deepEqual((await call<Overview>('db.query.bank.overview')).review.map((x) => x.candidates), [[]], '별개라고 하면 후보로 다시 내지 않는다');
    const attached = await call<{ seqs: number[] }>('bank.attach', damul);
    await call('bank.undo', { seq: attached.seqs[0]! });
    assert.deepEqual((await call<Overview>('db.query.bank.overview')).review.map((x) => x.candidates), [[]], '붙인 것을 되돌려도 별개 그대로다');
    const assigned = await call<{ auto: boolean }>('bank.assignTxn', { txnId: damul.txnId, counterpartyId: o.unpaid.find((v) => v.cpName === '다물산')!.counterpartyId });
    assert.equal(assigned.auto, true, '거래처를 정하면 다시 맞춘다');
    const rep = await call<{ bankLines: { in: Record<string, { amount: number } | undefined> } }>('db.query.bank.report', { month: '2026-12', months: 1 });
    assert.equal(rep.bankLines.in.receivable?.amount, 5_645_500, '리포트 통장 들어온 돈: 받을 돈 갈래');
    const cf = await call<{ month: { unknown: { inTotal: number } } }>('db.query.bank.cashflow', { month: '2026-12' });
    assert.equal(cf.month.unknown.inTotal, 0, '어디서 온 돈인지 모르는 입금에 넣지 않는다');
    const g = o.unpaid.find((v) => v.cpName === '가나식자재')!;
    await call('bank.reject', { txnId: g.arrival!.txnId, receivableId: g.id });
    o = await call<Overview>('db.query.bank.overview');
    assert.equal(o.unpaid.find((v) => v.cpName === '가나식자재')!.status, 'unpaid');
    assert.equal(o.summary.unpaidTotal, 1_353_000);
  });

  it('한 번에 맞추기: 입금 들어옴과 나눠 들어온 입금을 한 번에 붙이고, 되돌리면 모두 풀린다. 숨긴 건은 숨긴 날과 함께 숨김 목록에', async () => {
    const acct = (await call<{ id: string }>('bank.addAccount', { bank: '국민', number: '123-45-678901' })).id;
    const inv = (i: number, name: string, writtenOn: string, total: number) => ({ approvalNo: approval(200 + i), writtenOn, supplierBizNo: me, buyerBizNo: syntheticBizNo(80 + i), buyerName: name, total, tax: Math.round(total / 11), receipt: '청구' });
    await call('bank.importInvoices', { rows: [inv(1, '라온디자인', '2026-11-20', 2_222_000), inv(2, '마루식품', '2026-11-25', 11_000_000), inv(3, '바다상사', '2026-11-26', 4_300_000)] });
    const t = (day: string, amount: number, payer: string | null) => ({ occurredAt: `${day} 11:00`, day, direction: 'in', amount, balance: null, payer, memo: '타행이체' });
    await call('bank.importTxns', { accountId: acct, period: { from: '2026-11-01', to: '2026-12-07' }, rows: [t('2026-12-01', 2_221_500, '라온디자'), t('2026-11-27', 1_000_000, null), t('2026-11-29', 10_000_000, null)] });
    let o = await call<Overview>('db.query.bank.overview');
    const raon = o.unpaid.find((v) => v.cpName === '라온디자인')!;
    const maru = o.unpaid.find((v) => v.cpName === '마루식품')!;
    assert.deepEqual([raon.status, maru.status], ['arrived', 'unpaid'], '나눠 들어온 돈은 사람이 맞다고 하기 전까지 받을 돈');
    assert.deepEqual(o.splits.map((x) => x.receivableId), [maru.id]);
    assert.equal(o.summary.reviewCount, 3, '입금 들어옴 하나, 나눠 들어온 묶음 하나, 앞에서 아니라고 한 가나식 입금 하나');
    const r = await call<{ seqs: number[] }>('bank.acceptMany', { items: [{ txnId: raon.arrival!.txnId, receivableIds: [raon.id], closeFee: true }, ...o.splits[0]!.txnIds.map((txnId) => ({ txnId, receivableIds: [maru.id] }))] });
    o = await call<Overview>('db.query.bank.overview');
    assert.deepEqual(['라온디자인', '마루식품'].map((n) => o.unpaid.some((v) => v.cpName === n)), [false, false]);
    for (const seq of [...r.seqs].reverse()) await call('bank.undo', { seq });
    o = await call<Overview>('db.query.bank.overview');
    assert.deepEqual(['라온디자인', '마루식품'].map((n) => o.unpaid.find((v) => v.cpName === n)?.status), ['arrived', 'unpaid']);
    await call('bank.exclude', { receivableId: o.unpaid.find((v) => v.cpName === '바다상사')!.id, reason: '숨김' });
    o = await call<Overview>('db.query.bank.overview');
    assert.deepEqual(o.excluded.map((v) => [v.cpName, v.excludedOn]), [['바다상사', '2026-12-08']]);
  });

  it('통장 사이에 빠진 날이 있으면 그 전에 쓴 계산서는 못 받음이 아니라 확인 못 함', async () => {
    const inv = (i: number, name: string, writtenOn: string, total: number) => ({ approvalNo: approval(300 + i), writtenOn, supplierBizNo: me, buyerBizNo: syntheticBizNo(90 + i), buyerName: name, total, tax: Math.round(total / 11), receipt: '청구' });
    await call('bank.importInvoices', { rows: [inv(1, '하늘공방', '2026-11-10', 1_234_000), inv(2, '구름상회', '2026-11-25', 2_345_000)] });
    const before = (await call<Overview>('db.query.bank.overview')).unpaid.filter((v) => v.status === 'unpaid');
    const acct = (await call<{ id: string }>('bank.addAccount', { bank: '신한', number: '110-123-456789' })).id;
    const t = (day: string) => ({ occurredAt: `${day} 09:00`, day, direction: 'out', amount: 1_000, balance: null, payer: '수수료', memo: null });
    await call('bank.importTxns', { accountId: acct, period: { from: '2026-11-01', to: '2026-11-15' }, rows: [t('2026-11-15')] });
    await call('bank.importTxns', { accountId: acct, period: { from: '2026-11-21', to: '2026-12-07' }, rows: [t('2026-12-07')] });
    const after = new Map((await call<Overview>('db.query.bank.overview')).unpaid.map((v) => [v.id, v.status]));
    const early = before.filter((v) => v.writtenOn < '2026-11-21');
    assert.ok(early.length && early.length < before.length);
    assert.deepEqual(before.map((v) => after.get(v.id)), before.map((v) => (v.writtenOn < '2026-11-21' ? 'unknown' : 'unpaid')));
  });

  it('대화 입금 맞추기 카드: 입금 들어온 건과 그 입금을 먼저, 그다음 가장 오래된 건. 카드 값 그대로 붙이면 다 받거나 일부 받고, 현금으로 닫으면 마지막으로 받은 날', async () => {
    const host = (rpc: (m: string, p?: Record<string, unknown>) => Promise<unknown>) =>
      new BankHost({ rpc, profileId: async () => pid, pick: async () => null, readSheet: async () => { throw new Error('unused'); }, log: () => {} });
    const bank = host((m, p) => svc.handle(m, { profileId: pid, ...p }));
    const acct = (await call<{ id: string }>('bank.addAccount', { bank: '농협', number: '301-0123-4567-81' })).id;
    const inv = (i: number, writtenOn: string, total: number) => ({ approvalNo: approval(400 + i), writtenOn, supplierBizNo: me, buyerBizNo: syntheticBizNo(97), buyerName: '사과농원', total, tax: Math.round(total / 11), receipt: '청구' });
    await call('bank.importInvoices', { rows: [inv(1, '2026-12-01', 1_100_000), inv(2, '2026-12-02', 550_000)] });
    const t = (day: string, amount: number, payer: string) => ({ occurredAt: `${day} 14:00`, day, direction: 'in', amount, balance: null, payer, memo: '타행이체' });
    await call('bank.importTxns', { accountId: acct, period: { from: '2026-12-01', to: '2026-12-07' }, rows: [t('2026-12-04', 1_099_500, '사과농'), t('2026-12-05', 300_000, '박모름')] });
    const o = await call<Overview>('db.query.bank.overview');
    const [a, b] = ['2026-12-01', '2026-12-02'].map((d) => o.unpaid.find((v) => v.cpName === '사과농원' && v.writtenOn === d)!);
    assert.deepEqual([a!.status, b!.status], ['arrived', 'unpaid']);
    const cp = a!.counterpartyId!;
    const first = await bank.depositMatch(cp, '사과농원');
    assert.ok(first && first !== 'none');
    assert.deepEqual([first.receivableId, first.total, first.remaining], [a!.id, 1_100_000, 1_100_000]);
    assert.ok(first.deposits.length <= 3);
    assert.deepEqual(first.deposits[0], { txnId: a!.arrival!.txnId, day: '2026-12-04', payer: '사과농', account: '농협 6781', amount: 1_099_500, accept: { ids: [a!.id], closeFee: true }, full: true });
    const d0 = first.deposits[0]!;
    await call('bank.accept', { txnId: d0.txnId, receivableIds: d0.accept!.ids, closeFee: d0.accept!.closeFee });
    const second = await bank.depositMatch(cp, '사과농원');
    assert.ok(second && second !== 'none');
    assert.equal(second.receivableId, b!.id, '다 받은 건은 빠지고 남은 건');
    const small = second.deposits.find((d) => d.amount === 300_000)!;
    assert.deepEqual([small.accept, small.full], [null, false]);
    await call('bank.attach', { txnId: small.txnId, receivableId: b!.id });
    const third = await bank.depositMatch(cp, '사과농원');
    assert.ok(third && third !== 'none');
    assert.deepEqual([third.receivableId, third.total, third.remaining], [b!.id, 550_000, 250_000]);
    await call('bank.markReceived', { receivableId: b!.id, method: 'cash' });
    assert.deepEqual(await bank.depositMatch(cp, '사과농원'), { receivedOn: '2026-12-08' });
    assert.equal(await bank.depositMatch('cp-none', '없는상회'), 'none');
    const acct2 = (await call<{ id: string }>('bank.addAccount', { bank: '하나', number: '123-456789-01107' })).id;
    const pear = (i: number, writtenOn: string, total: number) => ({ approvalNo: approval(410 + i), writtenOn, supplierBizNo: me, buyerBizNo: syntheticBizNo(98), buyerName: '배농원', total, tax: Math.round(total / 11), receipt: '청구' });
    await call('bank.importInvoices', { rows: [pear(1, '2026-11-01', 1_100_000), pear(2, '2026-11-15', 550_000)] });
    await call('bank.importTxns', { accountId: acct2, period: { from: '2026-11-01', to: '2026-12-07' }, rows: [t('2026-11-20', 550_000, '배농원'), t('2026-12-05', 1_100_000, '배농원')] });
    const pears = (await call<Overview>('db.query.bank.overview')).received.filter((v) => v.cpName === '배농원');
    assert.deepEqual(pears.map((v) => [v.writtenOn, v.lastReceivedOn]), [['2026-11-15', '2026-11-20'], ['2026-11-01', '2026-12-05']], '먼저 발급한 건을 나중에 받았다');
    assert.deepEqual(await bank.depositMatch(pears[0]!.counterpartyId!, '배농원'), { receivedOn: '2026-12-05' }, '발급일이 아니라 받은 날로 가장 늦은 날');
    assert.equal(await host(async () => ({ accounts: [], unpaid: [], review: [] })).depositMatch(cp, '사과농원'), null);
  });
});

describe('낼 돈(11 §2): 매입 건·출금 맞추기·내 쪽 결제 조건', () => {
  let dir: string;
  let db: Db;
  let pid: string;
  let svc: BankService;
  const now = new Date('2026-11-12T01:00:00Z');
  const cipher = new ColumnCipher(new Uint8Array(randomBytes(32)));
  const call = <T>(m: string, p: Record<string, unknown> = {}) => svc.handle(m, { profileId: pid, ...p }) as Promise<T>;
  const code = (p: Promise<unknown>, c: string) => assert.rejects(p, (e: Error & { code?: string }) => e.code === c, c);
  type Side = { unpaid: ReceivableView[]; paid: ReceivableView[]; review: TxnView[]; defaultTerms: unknown };
  type Overview = { summary: Record<string, unknown> & { payable: Record<string, number> }; unpaid: ReceivableView[]; review: TxnView[]; payables: Side };
  const me = syntheticBizNo(50);
  const sBiz = syntheticBizNo(51);
  const cBiz = syntheticBizNo(52);
  let acct: string;
  let sId: string;

  before(async () => {
    dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-pay-'));
    db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
    pid = new ProfileRepo(db).upsert({ kind: 'business', displayName: '하늘상회', bizNo: me, corpNo: null, repName: '김하늘', bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
    svc = new BankService(db, cipher, new Uint8Array(randomBytes(32)), { vaultDir: path.join(dir, 'vault'), files: new FileCipher(new Uint8Array(32)), now: () => now });
    await call('bank.consent', { version: '09-v1' });
    acct = (await call<{ id: string }>('bank.addAccount', { bank: '신한', number: '110-222-333444' })).id;
  });
  after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('수취 목록의 매입 줄 → 낼 돈 건(거래처 = 공급자), 받을 돈 목록에는 없다. 같은 승인번호가 매출로 다시 오면 합치지 않는다', async () => {
    const rows = [
      { approvalNo: approval(21), writtenOn: '2026-10-20', supplierBizNo: sBiz, supplierName: '에스자재', supplierRep: '최에스', buyerBizNo: me, buyerName: '하늘상회', item: '자재', total: 1_100_000, supply: 1_000_000, tax: 100_000, receipt: '청구' },
      { approvalNo: approval(22), writtenOn: '2026-10-25', supplierBizNo: me, buyerBizNo: cBiz, buyerName: '씨상사', total: 330_000 },
    ];
    const r = await call<{ created: number; purchase: number; purchaseCreated: number; newCounterparties: number; payMatch: { auto: number; review: number; unknown: number } }>('bank.importInvoices', { rows });
    assert.deepEqual([r.created, r.purchase, r.purchaseCreated, r.newCounterparties], [1, 1, 1, 2]);
    sId = new CounterpartyRepo(db).byBizNo(sBiz)!.id;
    assert.equal(new CounterpartyRepo(db).get(sId)!.repName, '최에스');
    const o = await call<Overview>('db.query.bank.overview');
    assert.deepEqual(o.unpaid.map((v) => v.cpName), ['씨상사']);
    assert.deepEqual(o.payables.unpaid.map((v) => [v.cpName, v.total, v.dueOn, v.status]), [['에스자재', 1_100_000, '2026-11-19', 'unknown']]);
    const bad = await call<{ skipped: number; created: number }>('bank.importInvoices', { rows: [{ ...rows[0], supplierBizNo: me, buyerBizNo: sBiz }] });
    assert.deepEqual([bad.skipped, bad.created], [1, 0]);
  });

  it('내 쪽 결제 조건은 받을 조건과 따로: 거래처 조건·기본 조건', async () => {
    await call('bank.setPayTerms', { counterpartyId: sId, side: 'out', terms: { kind: 'month_end' } });
    let o = await call<Overview>('db.query.bank.overview');
    assert.equal(o.payables.unpaid[0]!.dueOn, '2026-11-30');
    assert.deepEqual(await call('db.query.bank.counterparty', { counterpartyId: sId }).then((x) => (x as { terms: unknown }).terms), null, '받을 조건은 그대로 비어 있다');
    await call('bank.setPayTerms', { counterpartyId: sId, side: 'out', terms: null });
    await call('bank.setDefaultTerms', { kind: 'purchase', terms: { kind: 'days', n: 10 } });
    o = await call<Overview>('db.query.bank.overview');
    assert.equal(o.payables.unpaid[0]!.dueOn, '2026-10-30');
    assert.deepEqual(o.payables.defaultTerms, { kind: 'days', n: 10 });
    assert.deepEqual(o.defaultTerms, { kind: 'days', n: 30 }, '받을 돈 기본 조건은 그대로');
    await code(call('bank.setDefaultTerms', { kind: 'refund', terms: null }), 'bad_kind');
  });

  it('계산서보다 먼저 나간 출금은 후보(받는 분 문구) → [맞아요] → 낸 돈. 입금은 낼 돈에 붙지 않는다. 요약에 안 낸 돈', async () => {
    const rows = [
      { occurredAt: '2026-10-10 11:00', day: '2026-10-10', direction: 'out', amount: 1_100_000, balance: 4_000_000, payer: '에스자재', memo: '이체' },
      { occurredAt: '2026-10-10 12:00', day: '2026-10-10', direction: 'in', amount: 1_100_000, balance: 5_100_000, payer: '에스자재', memo: '반품' },
    ];
    // 거래내역 구간이 매입 계산서(10월 20일)보다 앞서야 안 낸 돈으로 본다. 그 전 출금은 앱이 못 봤다.
    const r = await call<{ match: { review: number; unknown: number }; payMatch: { auto: number; review: number; unknown: number } }>('bank.importTxns', { accountId: acct, rows, period: { from: '2026-10-01', to: '2026-11-10' } });
    assert.deepEqual(r.payMatch, { auto: 0, review: 1, unknown: 0 });
    let o = await call<Overview>('db.query.bank.overview');
    assert.equal(o.summary.payable.overdueCount, 1, '기본 10일이 지났다');
    assert.equal(o.summary.payable.overdueTotal, 1_100_000);
    assert.equal(o.summary.payable.reviewCount, 1);
    assert.ok(!o.review.some((t) => t.direction === 'out'), '받을 돈 쪽 확인할 입금에 출금이 섞이지 않는다');
    const out = o.payables.review.find((t) => t.direction === 'out')!;
    assert.match(out.candidates[0]!.reason, /받는 분 이름이 상호와 같아요/);
    const inbound = o.review.find((t) => t.direction === 'in' && t.amount === 1_100_000)!;
    await code(call('bank.attach', { txnId: inbound.id, receivableId: o.payables.unpaid[0]!.id }), 'not_outgoing');
    await code(call('bank.attach', { txnId: out.id, receivableId: o.unpaid[0]!.id }), 'not_incoming');
    await call('bank.accept', { txnId: out.id, receivableIds: out.candidates[0]!.receivableIds });
    o = await call<Overview>('db.query.bank.overview');
    assert.equal(o.payables.paid.length, 1);
    assert.equal(o.payables.unpaid.length, 0);
    assert.equal(o.summary.payable.unpaidCount, 0);
  });

  it('다음 달: 사람이 확인한 받는 분 이름(별칭) + 확정한 적 있음 → 자동. 계좌 밖으로 낸 돈은 [냈음 표시]', async () => {
    await call('bank.addAlias', { counterpartyId: sId, name: '에스자재(주)최에스' });
    await call('bank.importInvoices', { rows: [
      { approvalNo: approval(23), writtenOn: '2026-11-05', supplierBizNo: sBiz, supplierName: '에스자재', buyerBizNo: me, total: 440_000 },
      { approvalNo: approval(24), writtenOn: '2026-11-06', supplierBizNo: sBiz, supplierName: '에스자재', buyerBizNo: me, total: 77_000 },
    ] });
    const r = await call<{ payMatch: { auto: number } }>('bank.importTxns', { accountId: acct, rows: [{ occurredAt: '2026-11-11', day: '2026-11-11', direction: 'out', amount: 440_000, balance: null, payer: '에스자재(주)최에스', memo: null }] });
    assert.equal(r.payMatch.auto, 1);
    let o = await call<Overview>('db.query.bank.overview');
    assert.equal(o.payables.paid.find((v) => v.total === 440_000)!.via, 'auto');
    const small = o.payables.unpaid.find((v) => v.total === 77_000)!;
    await call('bank.markReceived', { receivableId: small.id, method: 'cash', on: '2026-11-11' });
    o = await call<Overview>('db.query.bank.overview');
    assert.equal(o.payables.paid.find((v) => v.id === small.id)!.offAccount, 'cash');
  });
});

describe('거래내역 원천: 파일 | 자동 연결(가짜 원천)', () => {
  let dir: string;
  let db: Db;
  let pid: string;
  let svc: BankService;
  let acct: string;
  const cipher = new ColumnCipher(new Uint8Array(randomBytes(32)));
  const call = <T>(m: string, p: Record<string, unknown> = {}) => svc.handle(m, { profileId: pid, ...p }) as Promise<T>;
  const code = (p: Promise<unknown>, c: string) => assert.rejects(p, (e: Error & { code?: string }) => e.code === c, c);
  const txnCount = () => Number(db.prepare('SELECT count(*) FROM bank_txns WHERE account_id = ?').pluck().get(acct));
  const fake = { rows: [] as SourceRow[], fail: null as string | null, gate: null as Promise<void> | null, calls: [] as Array<{ number: string; from: string; to: string }> };
  const source: TxnSource = {
    kind: 'auto',
    provider: 'fakesrc',
    async fetch(account, range, { onProgress }) {
      fake.calls.push({ number: account.number, ...range });
      onProgress?.({ state: 'requested', jobs: 2 });
      onProgress?.({ state: 'running', done: 1, jobs: 2 });
      if (fake.gate) await fake.gate;
      if (fake.fail) throw new SourceError(fake.fail);
      return { rows: fake.rows, range };
    },
  };
  const settle = async (): Promise<RefreshJob> => {
    for (let i = 0; i < 200; i++) {
      const j = await call<RefreshJob | null>('db.query.bank.refreshStatus', { accountId: acct });
      if (j && (j.state === 'done' || j.state === 'failed')) return j;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('refresh did not settle');
  };
  type Acct = { id: string; linkState: string; linkProvider: string | null; linkError: string | null; canRefresh: boolean };
  const account = async () => (await call<Acct[]>('db.query.bank.accounts')).find((a) => a.id === acct)!;

  before(async () => {
    dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-bank-src-'));
    db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
    pid = new ProfileRepo(db).upsert({ kind: 'business', displayName: '하늘상회', bizNo: syntheticBizNo(50), corpNo: null, repName: '김하늘', bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
    svc = new BankService(db, cipher, new Uint8Array(randomBytes(32)), { vaultDir: path.join(dir, 'vault'), files: new FileCipher(new Uint8Array(32)), now: () => new Date('2026-11-12T01:00:00Z') });
    await call('bank.consent', { version: '09-v1' });
    acct = (await call<{ id: string }>('bank.addAccount', { bank: '우리', number: '1002-000-111222' })).id;
  });
  after(() => {
    svc.dispose();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('원천 행 → 넣기 줄: 입금자는 적요 칸 중 이름인 첫 칸(거래 구분 낱말 칸은 건너뜀), 입출금이 같이 있으면 두 줄', () => {
    const out = sourceRowsToInput('fakesrc', [
      { sourceId: 't1', occurredAt: '2026-11-10 09:30:00', deposit: 5000, withdrawal: 0, balance: 10_000, remarks: [null, ' 김철수 ', '타행'], memo: null },
      { sourceId: null, occurredAt: '2026-11-10', deposit: 100, withdrawal: 200, balance: null, remarks: ['대체입금', '박영희'], memo: '메모' },
      { sourceId: 'empty', occurredAt: '11/10', deposit: 0, withdrawal: 0, balance: null, remarks: [], memo: null },
    ]);
    assert.equal(out.length, 3);
    assert.deepEqual([out[0]!.payer, out[0]!.memo, out[0]!.occurredAt, out[0]!.direction], ['김철수', '타행', '2026-11-10 09:30:00', 'in']);
    assert.match(String(out[0]!.sourceKey), /^[0-9a-f]{32}:in$/);
    assert.deepEqual([out[1]!.payer, out[1]!.memo, out[2]!.direction, out[2]!.sourceKey], ['박영희', '대체입금 메모', 'out', null]);
    assert.throws(() => sourceRowsToInput('fakesrc', [{ sourceId: 'bad', occurredAt: '11/10', deposit: 1, withdrawal: 0, balance: null, remarks: [], memo: null }]), (e: Error & { code?: string }) => e.code === 'source.bad_rows', '돈이 오간 줄의 날짜를 못 읽으면 빼지 않고 실패한다');
  });

  it('받은 줄에서 빠진 까닭과 잔액이 끊긴 곳은 수만 센다', () => {
    const row = (at: string, deposit: number, withdrawal: number, balance: number | null) => ({ sourceId: null, occurredAt: at, deposit, withdrawal, balance, remarks: ['가나상사'], memo: null });
    const rows = [row('2026-12-01 09:00:00', 1_000, 0, 1_000), row('2026-12-02 09:00:00', 500, 0, 1_500), row('2026-12-02 09:00:00', 0, 200, 1_300), row('2026-12-03 09:00:00', 0, 0, 1_300)];
    const whole = { read: 4, no_amount: 1, no_date: 0, no_balance: 0, balance_breaks: 0 };
    assert.deepEqual(sourceRowCounts(rows), whole);
    assert.deepEqual(sourceRowCounts([...rows].reverse()), whole, '은행이 새 줄부터 줘도 같다');
    assert.deepEqual(sourceRowCounts([rows[0]!, rows[3]!, row('', 0, 0, null)]), { read: 3, no_amount: 1, no_date: 1, no_balance: 1, balance_breaks: 1 });
  });

  it('연결 상태: 처음은 파일만, 파일만 계좌는 최신화할 수 없고 원천이 꽂히지 않으면 못 쓴다', async () => {
    let a = await account();
    assert.deepEqual([a.linkState, a.linkProvider, a.canRefresh], ['file_only', null, false]);
    await code(call('bank.refresh', { accountId: acct }), 'source.not_linked');
    await code(call('bank.setLink', { accountId: acct, state: 'auto_connected' }), 'bad_provider');
    await call('bank.setLink', { accountId: acct, state: 'auto_connected', provider: 'fakesrc' });
    a = await account();
    assert.deepEqual([a.linkState, a.canRefresh], ['auto_connected', false]);
    await code(call('bank.refresh', { accountId: acct }), 'source.not_available');
    svc.registerSource(source);
    assert.equal((await account()).canRefresh, true);
  });

  it('파일로 넣은 줄과 같은 거래는 자동 원천이 다시 넣지 않고, 원천 id가 같은 줄은 두 번 들어가지 않는다', async () => {
    await call('bank.importTxns', { accountId: acct, rows: [
      { occurredAt: '2026-11-03', day: '2026-11-03', direction: 'in', amount: 3_300_000, balance: 5_300_000, payer: '김철수', memo: null },
      { occurredAt: '2026-11-04', day: '2026-11-04', direction: 'out', amount: 12_000, balance: 5_288_000, payer: '편의점', memo: null },
    ] });
    fake.rows = [
      { sourceId: 'x1', occurredAt: '2026-11-03 14:22:10', deposit: 3_300_000, withdrawal: 0, balance: 5_300_000, remarks: ['김철수'], memo: null },
      { sourceId: 'x2', occurredAt: '2026-11-04 09:00:00', deposit: 0, withdrawal: 12_000, balance: 5_288_000, remarks: ['편의점'], memo: null },
      { sourceId: 'x3', occurredAt: '2026-11-11 10:00:00', deposit: 770_000, withdrawal: 0, balance: 6_058_000, remarks: ['이에이'], memo: null },
    ];
    const started = await call<RefreshJob>('bank.refresh', { accountId: acct });
    assert.equal(started.state, 'requested');
    assert.deepEqual(started.range, { from: '2025-11-12', to: '2026-11-12' }, '자동으로 12개월을 받은 적이 없으면 12개월 전부터');
    const j = await settle();
    assert.equal(j.state, 'done');
    assert.deepEqual([j.result!.rows, j.result!.newCount, j.result!.duplicateCount], [3, 1, 2]);
    assert.equal(txnCount(), 3);
    assert.equal(fake.calls[0]!.number, '1002000111222', '원천은 계좌번호 전체를 받는다');
    assert.ok(!JSON.stringify(j).includes('1002000111222'), '진행 상태에 계좌번호 없음');
    fake.rows = [{ ...fake.rows[2]!, occurredAt: '2026-11-11 10:00:01' }];
    assert.deepEqual((await call<RefreshJob>('bank.refresh', { accountId: acct })).range, { from: '2026-11-10', to: '2026-11-12' }, '그 뒤로는 마지막 거래일 하루 전부터');
    assert.equal((await settle()).result!.newCount, 0);
    assert.equal(txnCount(), 3);
    const imp = db.prepare("SELECT source, provider FROM bank_imports WHERE source = 'auto' LIMIT 1").get() as { source: string; provider: string };
    assert.deepEqual({ ...imp }, { source: 'auto', provider: 'fakesrc' });
    const back = await call<{ newCount: number }>('bank.importTxns', { accountId: acct, rows: [{ occurredAt: '2026-11-11', day: '2026-11-11', direction: 'in', amount: 770_000, balance: 6_058_000, payer: '이에이', memo: null }] });
    assert.equal(back.newCount, 0);
  });

  it('진행 상태를 낸다, 이미 도는 중이면 같은 진행을 돌려준다', async () => {
    let open!: () => void;
    fake.gate = new Promise((r) => (open = r));
    fake.rows = [];
    const a = await call<RefreshJob>('bank.refresh', { accountId: acct });
    await new Promise((r) => setTimeout(r, 5));
    const mid = await call<RefreshJob>('db.query.bank.refreshStatus', { accountId: acct });
    assert.deepEqual([mid.state, mid.done, mid.jobs], ['running', 1, 2]);
    assert.equal((await call<RefreshJob>('bank.refresh', { accountId: acct })).id, a.id);
    assert.equal(typeof (await call('db.query.bank.overview')), 'object', '수집 중에도 다른 명령은 막히지 않는다');
    open();
    fake.gate = null;
    assert.equal((await settle()).state, 'done');
  });

  it('원천이 실패해도 이미 들인 줄은 그대로, 계좌는 자동 오류(코드)로 남고 다음 성공에 돌아온다', async () => {
    const before = txnCount();
    fake.fail = 'source.cert_expired';
    await call('bank.refresh', { accountId: acct });
    const j = await settle();
    assert.deepEqual([j.state, j.code], ['failed', 'source.cert_expired']);
    assert.equal(txnCount(), before);
    let a = await account();
    assert.deepEqual([a.linkState, a.linkError, a.canRefresh], ['auto_error', 'source.cert_expired', true]);
    fake.fail = null;
    fake.rows = [];
    await call('bank.refresh', { accountId: acct });
    assert.equal((await settle()).state, 'done');
    a = await account();
    assert.deepEqual([a.linkState, a.linkError], ['auto_connected', null]);
    await call('bank.setLink', { accountId: acct, state: 'file_only' });
    a = await account();
    assert.deepEqual([a.linkState, a.linkProvider, a.canRefresh], ['file_only', null, false]);
    await code(call('bank.refresh', { accountId: acct }), 'source.not_linked');
  });
});

describe('은행 누리집 하루 한 번 받기(ADR-095 결정 7·10): 은행에 간 받기는 사람이 눌렀든 실패했든 센다', () => {
  let dir: string;
  let db: Db;
  let pid: string;
  let svc: BankService;
  let acct: string;
  let now = new Date('2026-12-22T02:18:00Z');
  const key = new Uint8Array(randomBytes(32));
  const cipher = new ColumnCipher(new Uint8Array(randomBytes(32)));
  const hmac = new Uint8Array(randomBytes(32));
  const visits: Array<{ unattended: boolean }> = [];
  const fake = { fail: null as string | null, lease: true };
  const source: TxnSource = {
    kind: 'auto',
    provider: 'bankweb',
    needsRun: true,
    runsWhileLocked: true,
    async fetch(_account, range, { unattended }) {
      visits.push({ unattended: unattended === true });
      if (fake.fail) throw new SourceError(fake.fail);
      return { rows: [], range };
    },
  };
  const open = () => {
    const s = new BankService(db, cipher, hmac, { vaultDir: path.join(dir, 'vault'), files: new FileCipher(new Uint8Array(32)), now: () => now, runLease: async () => (fake.lease ? { runId: 'bank-run', release() {} } : null) });
    s.registerSource(source);
    return s;
  };
  const call = <T>(m: string, p: Record<string, unknown> = {}) => svc.handle(m, { profileId: pid, ...p }) as Promise<T>;
  const settle = async (): Promise<RefreshJob> => {
    for (let i = 0; i < 200; i++) {
      const j = await call<RefreshJob | null>('db.query.bank.refreshStatus', { accountId: acct });
      const a = (await call<Array<{ id: string; linkCheckedAt: string | null }>>('db.query.bank.accounts')).find((x) => x.id === acct)!;
      if (j && (j.state === 'done' || j.state === 'failed') && a.linkCheckedAt === now.toISOString()) return j;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('refresh did not settle');
  };
  const later = (ms: number) => (now = new Date(now.getTime() + ms));
  const daily = () => call<{ started: number }>('bank.autoRefresh', { firstOpen: false, locked: false });

  before(async () => {
    dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-bank-daily-'));
    db = openDatabase(path.join(dir, 'db.sqlite'), key);
    pid = new ProfileRepo(db).upsert({ kind: 'business', displayName: '하늘상회', bizNo: syntheticBizNo(60), corpNo: null, repName: '김하늘', bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
    svc = open();
    await call('bank.consent', { version: '09-v1' });
    acct = (await call<{ id: string }>('bank.addAccount', { bank: '우리', number: '1002-000-333444' })).id;
  });
  after(() => {
    svc.dispose();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('맥 12-22 순서: [넣기]로 연결 → 사람이 연 받기가 은행에 갔다가 실패 → 20초 뒤 하루 한 번 받기는 은행에 다시 가지 않는다. 20시간 뒤에 간다', async () => {
    await call('bank.setLink', { accountId: acct, state: 'auto_connected', provider: 'bankweb' });
    fake.fail = 'source.unavailable';
    later(7_000);
    await call('bank.refresh', { accountId: acct });
    assert.equal((await settle()).code, 'source.unavailable');
    assert.deepEqual(visits, [{ unattended: false }]);
    later(20_000);
    assert.deepEqual(await daily(), { started: 0 });
    later(19 * 60 * 60_000);
    assert.deepEqual(await daily(), { started: 0 });
    assert.equal(visits.length, 1);
    later(60 * 60_000);
    fake.fail = null;
    assert.deepEqual(await daily(), { started: 1 });
    assert.equal((await settle()).state, 'done');
    assert.deepEqual(visits.at(-1), { unattended: true });
  });

  it('실행을 못 열어(source.bank_busy) 은행에 가지 않은 받기는 세지 않는다', async () => {
    later(21 * 60 * 60_000);
    fake.lease = false;
    await call('bank.refresh', { accountId: acct });
    const visited = visits.length;
    for (let i = 0; i < 200 && (await call<RefreshJob>('db.query.bank.refreshStatus', { accountId: acct })).state !== 'failed'; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal((await call<RefreshJob>('db.query.bank.refreshStatus', { accountId: acct })).code, 'source.bank_busy');
    fake.lease = true;
    later(60_000);
    assert.deepEqual(await daily(), { started: 1 });
    await settle();
    assert.equal(visits.length, visited + 1);
  });

  const reopen = () => {
    svc.dispose();
    db.close();
    db = openDatabase(path.join(dir, 'db.sqlite'), key);
    svc = open();
  };

  it('자동 받기가 다른 일에 막히고(source.bank_busy) 10분 전에 앱을 꺼도 그날 다시 켜면 받는다. 받고 나면 껐다 켜도 그날은 다시 가지 않는다', async () => {
    later(21 * 60 * 60_000);
    const visited = visits.length;
    for (const block of ['lease', 'vault'] as const) {
      fake.lease = block !== 'lease';
      fake.fail = block === 'vault' ? 'source.bank_busy' : null;
      const checked = (await call<Array<{ id: string; linkCheckedAt: string | null }>>('db.query.bank.accounts')).find((x) => x.id === acct)!.linkCheckedAt;
      assert.deepEqual(await daily(), { started: 1 }, block);
      for (let i = 0; i < 200 && (await call<RefreshJob>('db.query.bank.refreshStatus', { accountId: acct })).state !== 'failed'; i++) await new Promise((r) => setTimeout(r, 5));
      await new Promise((r) => setTimeout(r, 20));
      assert.equal((await call<Array<{ id: string; linkCheckedAt: string | null }>>('db.query.bank.accounts')).find((x) => x.id === acct)!.linkCheckedAt, checked, block);
      later(3 * 60_000);
      reopen();
    }
    fake.lease = true;
    fake.fail = null;
    assert.deepEqual(await daily(), { started: 1 });
    assert.equal((await settle()).state, 'done');
    assert.equal(visits.length, visited + 2);
    later(3 * 60_000);
    reopen();
    assert.deepEqual(await daily(), { started: 0 });
  });

  it('새벽에 받았으면 20시간이 지나도 한국 날짜가 바뀔 때까지 다시 가지 않는다', async () => {
    now = new Date(Math.ceil((now.getTime() + 24 * 60 * 60_000) / 86_400_000) * 86_400_000 + 15 * 60 * 60_000 + 5 * 60_000);
    assert.deepEqual(await daily(), { started: 1 });
    await settle();
    later(21 * 60 * 60_000);
    assert.deepEqual(await daily(), { started: 0 });
    later(3 * 60 * 60_000);
    assert.deepEqual(await daily(), { started: 1 });
    await settle();
  });

  it('계좌 비밀번호가 틀리면 자동 받기는 다시 가지 않는다. 앱을 다시 켜도, 며칠이 지나도', async () => {
    later(21 * 60 * 60_000);
    fake.fail = 'source.pw_wrong';
    await call('bank.refresh', { accountId: acct });
    assert.equal((await settle()).code, 'source.pw_wrong');
    const visited = visits.length;
    later(21 * 60 * 60_000);
    assert.deepEqual(await daily(), { started: 0 });
    svc.dispose();
    db.close();
    db = openDatabase(path.join(dir, 'db.sqlite'), key);
    svc = open();
    for (let d = 0; d < 3; d++) {
      later(24 * 60 * 60_000);
      assert.deepEqual(await daily(), { started: 0 });
      assert.deepEqual(await call('bank.autoRefresh', { firstOpen: false, locked: true }), { started: 0 });
    }
    assert.equal(visits.length, visited);
  });
});

describe('은행 누리집 연결은 첫 받기가 끝나야 연결된다(2026-12-22 비밀번호를 못 넣은 계좌가 "자동으로 가져와요"로 보였다)', () => {
  let dir: string;
  let db: Db;
  let pid: string;
  let svc: BankService;
  const now = new Date('2026-12-22T03:30:00Z');
  const fake = { fail: 'source.typing_failed' as string | null };
  const source: TxnSource = {
    kind: 'auto',
    provider: BANK_WEB_PROVIDER,
    needsRun: true,
    runsWhileLocked: true,
    async fetch(_account, range) {
      if (fake.fail) throw new SourceError(fake.fail);
      return { rows: [], range };
    },
  };
  const call = <T>(m: string, p: Record<string, unknown> = {}) => svc.handle(m, { profileId: pid, ...p }) as Promise<T>;
  const account = async (id: string) => (await call<Array<{ id: string; linkState: string; linkError: string | null }>>('db.query.bank.accounts')).find((a) => a.id === id)!;
  const settle = async (id: string): Promise<RefreshJob> => {
    for (let i = 0; i < 200; i++) {
      const j = await call<RefreshJob | null>('db.query.bank.refreshStatus', { accountId: id });
      if (j && (j.state === 'done' || j.state === 'failed')) return j;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('refresh did not settle');
  };
  const linkOf = async (id: string, state: string) => {
    for (let i = 0; i < 200 && (await account(id)).linkState !== state; i++) await new Promise((r) => setTimeout(r, 5));
    return account(id);
  };

  before(async () => {
    dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-bank-connect-'));
    db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
    pid = new ProfileRepo(db).upsert({ kind: 'business', displayName: '하늘상회', bizNo: syntheticBizNo(61), corpNo: null, repName: '김하늘', bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
    svc = new BankService(db, new ColumnCipher(new Uint8Array(randomBytes(32))), new Uint8Array(randomBytes(32)), { vaultDir: path.join(dir, 'vault'), files: new FileCipher(new Uint8Array(32)), now: () => now, runLease: async () => ({ runId: 'bank-run', release() {} }) });
    svc.registerSource(source);
    await call('bank.consent', { version: '09-v1' });
  });
  after(() => {
    svc.dispose();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('첫 받기가 실패하면 "다시 연결이 필요해요"로 남고 하루 한 번 받기는 은행에 가지 않는다. 같은 계좌로 다시 하면 번호를 다시 묻지 않고 그 계좌를 쓴다', async () => {
    const r = await bankWebConnect(svc, pid, { bank: '우리은행', account: '1002-000-555666' });
    assert.ok(r.ok);
    const id = r.accountId;
    assert.equal((await settle(id)).code, 'source.typing_failed');
    const failed = await linkOf(id, 'auto_error');
    assert.deepEqual([failed.linkState, failed.linkError], ['auto_error', 'source.needs_user']);
    assert.deepEqual(await call('bank.autoRefresh', { firstOpen: false, locked: false }), { started: 0 });
    fake.fail = null;
    assert.deepEqual(await bankWebConnect(svc, pid, { bank: '우리은행', accountId: id }), { ok: true, accountId: id });
    assert.equal((await settle(id)).state, 'done');
    assert.equal((await linkOf(id, 'auto_connected')).linkState, 'auto_connected');
    assert.equal((await call<unknown[]>('db.query.bank.accounts')).length, 1);
  });

  it('이미 받고 있던 계좌를 다시 이어도 연결된 그대로 둔다. 없는 계좌 id는 받지 않는다', async () => {
    const [a] = await call<Array<{ id: string }>>('db.query.bank.accounts');
    assert.deepEqual(await bankWebConnect(svc, pid, { bank: '우리은행', account: '1002000555666' }), { ok: true, accountId: a!.id });
    assert.equal((await account(a!.id)).linkState, 'auto_connected');
    await settle(a!.id);
    assert.deepEqual(await bankWebConnect(svc, pid, { bank: '우리은행', accountId: 'nope' }), { ok: false, code: 'bad_account' });
  });
});
