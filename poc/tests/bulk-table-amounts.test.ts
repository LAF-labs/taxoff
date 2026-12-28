import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readBulkText } from '../apps/desktop/src/bulk-issue.ts';
import { makeBatch } from '../apps/desktop/static/shell/bulk-model.js';

const TODAY = '2026-12-28';
const CPS = [
  ['가온', '1000079199'], ['나래', '1000158380'], ['다온', '1000237572'], ['한빛물산', '1000316763'], ['가람건설', '1000395958'],
].map(([name, bizNo], i) => ({ id: `cp${i}`, name, bizNo, item: '용역' }));

type Right = { supply: number; vat: number } | 'ask';

/** 묻지 않고 켜 둔 줄은 표에 적힌 금액이어야 한다. 읽을 수 없으면 묻거나 줄에 표시해야 한다 */
function readsRightOrAsks(table: string, right: Record<string, Right>): void {
  const read = readBulkText(table, TODAY, 'supply');
  if (read.kind !== 'rows') return;
  const rows = makeBatch(read.rows, CPS, TODAY, 'b').rows;
  assert.deepEqual(rows.map((r: { name: string }) => r.name).sort(), Object.keys(right).sort(), '줄을 조용히 빼지 않는다');
  for (const r of rows) {
    if (!r.on || r.issues.length) continue;
    const want = right[r.name]!;
    assert.deepEqual({ supply: r.supply, vat: r.vat }, want === 'ask' ? '묻거나 표시해야 한다' : want, r.name);
  }
}

describe('붙여 넣은 표: 묻지 않고 켜 둔 줄의 금액은 표에 적힌 금액이다', () => {
  it('머리글의 "천원 미만 절사"는 단위가 아니다', () => {
    readsRightOrAsks('거래처\t품목\t금액(천원 미만 절사)\n가온\t컵\t1,500,000', { 가온: { supply: 1_500_000, vat: 150_000 } });
  });

  it('표 위의 "절사 단위: 천원"은 단위가 아니다', () => {
    readsRightOrAsks('견적 내역 (절사 단위: 천원)\n거래처\t품목\t금액\n가온\t컵\t1,500,000', { 가온: { supply: 1_500_000, vat: 150_000 } });
  });

  it('쉼표로 나눈 줄에 머리글이 있어도 금액의 쉼표에서 자르지 않는다', () => {
    readsRightOrAsks('거래처, 품목, 금액\n가온, 컵, 1,500,000\n나래, 접시, 2,500,000', { 가온: { supply: 1_500_000, vat: 150_000 }, 나래: { supply: 2_500_000, vat: 250_000 } });
  });

  it('금액 아래 전월과 당월이 나뉘면 어느 쪽인지 묻는다', () => {
    readsRightOrAsks('거래처\t품목\t금액\t\n\t\t전월\t당월\n한빛물산\t자재\t1,000,000\t2,000,000', { 한빛물산: 'ask' });
  });

  it('매입과 매출 아래 수량과 금액이 나뉘면 매출 금액이거나 묻는다', () => {
    readsRightOrAsks('거래처\t매입\t\t매출\t\n\t수량\t금액\t수량\t금액\n가온\t10\t1,000,000\t5\t2,000,000', { 가온: { supply: 2_000_000, vat: 200_000 } });
  });

  it('제목 줄의 (천원)을 단위로 읽거나 묻는다', () => {
    readsRightOrAsks('12월 매출 (천원)\n거래처\t품목\t금액\n가온\t컵\t1,500', { 가온: { supply: 1_500_000, vat: 150_000 } });
  });

  it('(단위: 1,000원)을 단위로 읽거나 묻는다', () => {
    readsRightOrAsks('(단위: 1,000원)\n거래처\t품목\t금액\n가온\t컵\t1,500', { 가온: { supply: 1_500_000, vat: 150_000 } });
  });

  it('머리글 아래 단위 줄의 (천원)을 단위로 읽거나 묻는다', () => {
    readsRightOrAsks('거래처\t품목\t수량\t금액\n\t\t(개)\t(천원)\n가온\t컵\t10\t1,000', { 가온: { supply: 1_000_000, vat: 100_000 } });
  });

  it('금액(만원) 칸의 "5백"은 500만원이거나 묻는다', () => {
    readsRightOrAsks('거래처\t품목\t금액(만원)\n가온\t컵\t5백', { 가온: { supply: 5_000_000, vat: 500_000 } });
  });

  it('세액 칸의 "면세", "50,000원(일부면세)"를 빈칸으로 보고 10%를 붙이지 않는다', () => {
    readsRightOrAsks('거래처\t품목\t공급가액\t세액\n다온\t컵\t1,000,000\t면세\n나래\t접시\t1,000,000\t50,000원(일부면세)', { 다온: 'ask', 나래: 'ask' });
  });

  it('매입단가와 판매단가가 같이 있으면 판매단가로 셈하거나 묻는다', () => {
    readsRightOrAsks('거래처\t품목\t수량\t매입단가\t판매단가\n가온\t컵\t10\t3,000\t5,000', { 가온: { supply: 50_000, vat: 5_000 } });
  });

  it('줄에 적힌 "부가세포함", "(VAT 포함)"은 그 금액이 합계다', () => {
    readsRightOrAsks('한빛물산 55만원 부가세포함\n가람건설 110만원 (VAT 포함)', { 한빛물산: { supply: 500_000, vat: 50_000 }, 가람건설: { supply: 1_000_000, vat: 100_000 } });
  });
});
