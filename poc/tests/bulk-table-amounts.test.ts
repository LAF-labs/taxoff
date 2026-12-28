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

  it('쉼표로 갈라진 금액 뒤에 말이 붙어도 앞자리만 읽지 않는다', () => {
    for (const said of ['1,500,000원부가세별도', '1,500,000VAT별도', '1,500,000won', '1,500원입금예정', '+1,500']) readsRightOrAsks(`거래처,품목,금액,비고\n가온,컵,${said}`, { 가온: 'ask' });
    readsRightOrAsks('거래처,품목1,공급가액1,비고\n가온,컵,1,500,000', { 가온: { supply: 1_500_000, vat: 150_000 } });
  });

  it('머리글보다 칸이 많은 줄은 묻는다', () => {
    readsRightOrAsks('거래처,품목,금액,비고\n가온,컵,3,50000,메모', { 가온: 'ask' });
    readsRightOrAsks('거래처, 품목, 수량, 금액\n가온, 컵, 접시, 3, 500000\n나래, 컵, 3, 1,500,000', { 가온: 'ask', 나래: { supply: 1_500_000, vat: 150_000 } });
  });

  it('머리글 줄의 남는 칸에 적힌 단위를 읽거나 묻는다', () => {
    readsRightOrAsks('거래처\t품목\t금액\t(단위: 천원)\n가온\t컵\t1,500', { 가온: { supply: 1_500_000, vat: 150_000 } });
  });

  it('둘째 머리글 줄에 상호와 품목이 있어도 전월을 당월로 읽지 않는다', () => {
    readsRightOrAsks('거래처\t\t금액\t\n상호\t품목\t전월\t당월\n가온\t컵\t1,000,000\t2,000,000', { 가온: 'ask' });
  });

  it('단가가 둘이면 입금액을 판 금액으로 읽지 않는다', () => {
    readsRightOrAsks('거래처\t품목\t수량\t매입단가\t판매단가\t입금액\n가온\t컵\t2\t5,000\t4,000\t3,000', { 가온: 'ask' });
  });

  it('부가세 별도와 포함이 한 줄에 같이 있으면 묻는다', () => {
    readsRightOrAsks('거래처\t품목\t금액\t비고\n가온\t컵 (VAT별도)\t1,100,000\tVAT 포함\n나래\t컵\t1,100,000\tVAT 포함 / 부가세 별도\n다온\t컵\t1,100,000\t부가세 포함', { 가온: 'ask', 나래: 'ask', 다온: { supply: 1_000_000, vat: 100_000 } });
  });

  it('"365약국", "500ml"은 앞 칸과 이어진 금액이 아니다', () => {
    const [a, b] = [readBulkText('No,거래처,금액\n1,365약국,100000', TODAY, 'supply'), readBulkText('거래처,품목,수량,규격,단가,금액\n가온,컵,10,500ml,1000,10000', TODAY, 'supply')];
    assert.deepEqual([a, b].map((r) => (r.kind === 'rows' ? [r.rows[0]!.name, r.rows[0]!.supply] : r.kind)), [['365약국', 100_000], ['가온', 10_000]]);
  });

  it('발행금액 칸이 있어도 적힌 날짜를 읽고, 작성일자만 비면 묻는다', () => {
    const dates = (t: string) => { const r = readBulkText(t, TODAY, 'supply'); return r.kind === 'rows' ? r.rows.map((x) => x.date) : r.kind; };
    assert.deepEqual(dates('거래일자\t거래처\t발행금액\n2026-12-05\t가온\t1,100,000'), ['2026-12-05']);
    assert.deepEqual(dates('거래처\t거래일자\t작성일자\t금액\n가온\t2026-12-05\t\t1,000\n나래\t2026-12-05\t2026-12-06\t1,000'), [null, '2026-12-06']);
  });
});
