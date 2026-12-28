import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { invoiceRoleOfHeader, parseAmountKo, parseInvoiceBatch, parseInvoiceDate, parseInvoiceText, type InvoiceBatchOptions } from '@sax/docparse';
import { encodeEucKr, writeXlsx, type FixtureCell } from '@sax/docparse/fixtures';
import { readSheetBytes } from '@sax/docparse/sandbox';

const TODAY = '2026-11-24';

/** 검증 숫자가 맞는 가상 사업자번호 */
function biz(seed: number): string {
  const nine = String(100000000 + seed * 7919).slice(0, 9);
  const w = [1, 3, 7, 1, 3, 7, 1, 3, 5];
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(nine[i]) * w[i]!;
  sum += Math.floor((Number(nine[8]) * 5) / 10);
  return nine + String((10 - (sum % 10)) % 10);
}
const dash = (b: string) => `${b.slice(0, 3)}-${b.slice(3, 5)}-${b.slice(5)}`;

const xlsx = async (rows: FixtureCell[][], name = '매출') => readSheetBytes(await writeXlsx([{ name, rows }]));

describe('여러 건 발급 표 읽기(ADR-059)', () => {
  it('금액과 날짜 칸: 한글 단위, 괄호 음수, 연도 없는 날짜', () => {
    assert.equal(parseAmountKo('2,400,000원'), 2400000);
    assert.equal(parseAmountKo('330만원'), 3300000);
    assert.equal(parseAmountKo('1억 2천만'), 120000000);
    assert.equal(parseAmountKo('1.5억'), 150000000);
    assert.equal(parseAmountKo('3백만'), 3000000);
    for (const [s, n] of [['만 3천', 13_000], ['1억2천', 120_000_000], ['10만오천원', 105_000], ['삼백만원', 3_000_000], ['240만원정', 2_400_000], ['-330만원', -3_300_000], ['2400천원', 2_400_000], ['100000만원', 1_000_000_000], ['1억2,000원', 100_002_000], ['5만900', 50_900]] as const) assert.equal(parseAmountKo(s), n, s);
    for (const s of ['3만5', '1억2천원', '삼백만', '30정']) assert.equal(parseAmountKo(s), null, `${s}: 한 가지로 읽히지 않으면 묻는다`);
    assert.equal(parseAmountKo('(3,000)'), -3000);
    assert.equal(parseAmountKo('자재 납품'), null);
    assert.equal(parseAmountKo('만'), null);
    assert.equal(parseInvoiceDate('11/24', TODAY), '2026-11-24');
    assert.equal(parseInvoiceDate('11월 3일', TODAY), '2026-11-03');
    assert.equal(parseInvoiceDate(20261120, TODAY), '2026-11-20');
    assert.equal(parseInvoiceDate('2026.11.20', TODAY), '2026-11-20');
    assert.equal(parseInvoiceDate('모름', TODAY), null);
    assert.equal(parseInvoiceDate('12/31', '2027-01-05'), '2026-12-31', '1월에 친 12월은 지난해');
    assert.equal(parseInvoiceDate('1월 5일', '2026-12-20'), '2027-01-05');
  });

  it('흔한 엑셀: 제목 줄 아래 머리글, 날짜 서식, 합계 줄은 뺀다', async () => {
    const out = await xlsx([
      ['11월 매출 내역'],
      [],
      ['거래처명', '사업자등록번호', '작성일자', '품목', '공급가액', '세액', '합계금액', '이메일'],
      ['한빛물산', dash(biz(1)), { date: '2026-11-24' }, '자재 납품', 2400000, 240000, 2640000, 'a@example.com'],
      ['가람건설', biz(2), { date: '2026-11-20' }, '11월 기성', 182000000, 18200000, 200200000, null],
      ['합계', null, null, null, 184400000, 18440000, 202840000],
    ]);
    const p = parseInvoiceBatch(out, { today: TODAY });
    assert.equal(p.rows.length, 2);
    assert.deepEqual(p.rows.map((r) => r.issues), [[], []]);
    assert.deepEqual(p.rows[0], {
      line: 4, bizNo: biz(1), subBizNo: null, name: '한빛물산', ceo: null, email: 'a@example.com', address: null, bizType: null, bizItem: null, date: '2026-11-24', dateSource: 'cell', taxType: 'taxable',
      supply: 2400000, vat: 240000, total: 2640000, lines: [{ item: '자재 납품', spec: null, qty: null, unitPrice: null, supply: 2400000, vat: 240000, memo: null }], memo: null, issues: [],
    });
    assert.equal(p.amountBasis, 'supply');
    assert.deepEqual(p.totals, { count: 2, ready: 2, parties: 2, supply: 184400000, vat: 18440000, total: 202840000 });
    assert.deepEqual(p.period, { from: '2026-11-20', to: '2026-11-24' });
    assert.equal(p.mapping?.headerRow, 2);
  });

  it('합계만 있는 표는 공급가액과 세액으로 나누고, 금액 하나뿐이면 공급가액으로 보고 알린다', async () => {
    const a = parseInvoiceBatch(await xlsx([['상호', '청구금액(VAT포함)'], ['나래소프트', 990000], ['다온식품', '13,695,000원']]), { today: TODAY });
    assert.deepEqual(a.rows.map((r) => [r.supply, r.vat, r.total, r.date, r.dateSource]), [[900000, 90000, 990000, TODAY, 'default'], [12450000, 1245000, 13695000, TODAY, 'default']]);
    assert.equal(a.amountBasis, 'total');
    const c = parseInvoiceText('상호\t합계\n나래소프트\t300,000\n다온식품\t100,000\n반품\t-300,000', { today: TODAY });
    assert.deepEqual(c.rows.map((r) => [r.supply, r.vat]), [[272_728, 27_272], [90_909, 9_091], [-272_728, -27_272]]);
    const b = parseInvoiceBatch(await xlsx([['업체', '금액'], ['나래소프트', '90만원']]), { today: TODAY });
    assert.deepEqual([b.rows[0]!.supply, b.rows[0]!.vat, b.rows[0]!.total], [900000, 90000, 990000]);
    assert.equal(b.amountBasis, 'assumed_supply');
    assert.ok(b.warnings.includes('amount_basis_assumed'));
  });

  it('세금계산서 금액을 부가세 포함으로 정한 사장님은 금액 하나뿐인 칸을 합계로 보고, 공급가액 칸이 있으면 그대로 둔다', async () => {
    const opts = { today: TODAY, looseAmount: 'total' as const };
    const a = parseInvoiceBatch(await xlsx([['업체', '금액'], ['나래소프트', 550000]]), opts);
    assert.deepEqual([a.rows[0]!.supply, a.rows[0]!.vat, a.rows[0]!.total, a.rows[0]!.issues, a.amountBasis], [500000, 50000, 550000, [], 'assumed_total']);
    assert.ok(a.warnings.includes('amount_basis_assumed'));
    const t = parseInvoiceText('나래소프트\t550000\n다온식품\t1,100,000', opts);
    assert.deepEqual(t.rows.map((r) => [r.supply, r.vat, r.total]), [[500000, 50000, 550000], [1000000, 100000, 1100000]]);
    const s = parseInvoiceBatch(await xlsx([['업체', '공급가액'], ['나래소프트', 550000]]), opts);
    assert.deepEqual([s.rows[0]!.supply, s.rows[0]!.total, s.amountBasis], [550000, 605000, 'supply']);
  });

  it('금액 칸과 합계 칸이 함께 있으면 금액이 공급가액이고 세액은 합계와의 차이(합계를 1.1로 나누지 않는다)', async () => {
    const p = parseInvoiceBatch(await xlsx([['거래처', '사업자번호', '품목', '금액', '합계'], ['가나상사', biz(41), '컨설팅', 10007, 11007]]), { today: TODAY });
    assert.deepEqual([p.rows[0]!.supply, p.rows[0]!.vat, p.rows[0]!.total, p.rows[0]!.issues, p.amountBasis], [10007, 1000, 11007, [], 'supply']);
  });

  it('수량과 단가만 있으면 곱해서 공급가액, 영세율은 세액 0', async () => {
    const p = parseInvoiceBatch(await xlsx([['거래처', '품명', '규격', '수량', '단가', '과세구분'], ['동서기계', '베어링', 'B-12', 40, 920000, '과세'], ['마루전자', '수출 부품', null, 3, 2450000, '영세율']]), { today: TODAY });
    assert.deepEqual(p.rows.map((r) => [r.supply, r.vat, r.taxType]), [[36800000, 3680000, 'taxable'], [7350000, 0, 'zero']]);
    assert.deepEqual(p.rows[0]!.lines[0], { item: '베어링', spec: 'B-12', qty: 40, unitPrice: 920000, supply: 36800000, vat: 3680000, memo: null });
  });

  it('수량과 단가를 곱한 값이 금액 칸과 다르면 금액 칸을 쓰고 확인할 건으로 둔다. 부가세를 더한 금액이면 같은 값이다', async () => {
    const p = parseInvoiceBatch(await xlsx([['거래처', '품목', '수량', '단가', '금액'], ['동서기계', '원두', 10, 10000, 90000], ['마루전자', '원두', 10, 10000, 100000], ['보람인쇄', '원두', 10, 10000, 110000]]), { today: TODAY });
    assert.deepEqual(p.rows.map((r) => [r.supply, r.total, r.issues]), [[90000, 99000, ['amount_mismatch']], [100000, 110000, []], [100000, 110000, []]]);
    const off = parseInvoiceBatch(await xlsx([['거래처', '품목', '수량', '단가', '할인금액'], ['동서기계', '원두', 10, 10000, 5000]]), { today: TODAY });
    assert.equal(off.rows[0]!.supply, 100000);
  });

  it('확인할 건: 틀린 사업자번호, 빈 금액, 안 맞는 합계, 미래 날짜, 같은 줄 두 번', async () => {
    const p = parseInvoiceBatch(await xlsx([
      ['거래처', '사업자번호', '일자', '품목', '공급가액', '부가세', '합계'],
      ['대한테크', dash(biz(1).slice(0, 9) + String((Number(biz(1)[9]) + 1) % 10)), '2026-11-24', '유지보수', 3000000, 300000, 3300000],
      ['세진유통', biz(3), '2026-11-24', '물류 대행', 5200000, 520000, 5720000],
      ['세진유통', biz(3), '2026-11-24', '물류 대행', 5200000, 520000, 5720000],
      ['우림상사', biz(4), '2026-11-24', '자재 납품', null, null, null],
      ['보람인쇄', biz(5), '2026-11-24', '인쇄물', 1800000, 180000, 1990000],
      ['미래포장', biz(6), '2026-12-01', '포장재', 2150000, 215000, 2365000],
      ['새솔기획', biz(7), '날짜 미정', '기획', 4000000, 400000, 4400000],
      [null, null, '2026-11-24', '이름 없음', 100000, 10000, 110000],
    ]), { today: TODAY });
    assert.deepEqual(p.rows.map((r) => r.issues), [['bizno_invalid'], [], ['duplicate_in_file'], ['amount_missing'], ['amount_mismatch'], ['date_future'], ['date_invalid'], ['party_filled_down']]);
    assert.equal(p.totals.ready, 1);
    assert.equal(p.totals.total, 5720000);
  });

  it('병합 칸으로 거래처가 첫 줄에만 있으면 아래 줄에 내려 채우고 확인할 건으로 둔다', async () => {
    const p = parseInvoiceBatch(await xlsx([['거래처', '품목', '공급가액'], ['한빛물산', '자재', 1000000], [null, '운반비', 200000]]), { today: TODAY });
    assert.deepEqual(p.rows.map((r) => [r.name, r.supply, r.issues]), [['한빛물산', 1000000, []], ['한빛물산', 200000, ['party_filled_down']]]);
  });

  it('홈택스 일괄 양식: 공급자 칸은 읽지 않고 공급받는자와 품목 줄을 읽는다', async () => {
    const head = ['종류', '작성일자', '공급자등록번호', '공급자상호', '공급자성명', '공급받는자등록번호', '공급받는자종사업장번호', '공급받는자상호', '공급받는자성명', '공급받는자이메일1', '공급가액', '세액', '비고', '일자1', '품목1', '규격1', '수량1', '단가1', '공급가액1', '세액1', '품목비고1', '일자2', '품목2', '규격2', '수량2', '단가2', '공급가액2', '세액2', '품목비고2', '영수청구'];
    const p = parseInvoiceBatch(await xlsx([
      head,
      ['01', '20261124', biz(9), '우리가게', '김가상', biz(1), '0001', '한빛물산', '이대표', 'han@example.com', 2400000, 240000, '11월분', '24', '자재', 'A', 2, 1000000, 2000000, 200000, null, '24', '운반비', null, 1, 400000, 400000, 40000, null, '02'],
      ['02', '20261124', biz(9), '우리가게', '김가상', biz(2), null, '가람건설', '박대표', null, 5000000, 0, null, '24', '수출 자재', null, null, null, 5000000, 0, null, null, null, null, null, null, null, null, null, '02'],
    ]), { today: TODAY });
    assert.deepEqual(p.rows.map((r) => r.issues), [[], []]);
    const a = p.rows[0]!;
    assert.deepEqual([a.bizNo, a.subBizNo, a.name, a.ceo, a.email, a.date, a.supply, a.vat, a.total, a.memo, a.taxType], [biz(1), '0001', '한빛물산', '이대표', 'han@example.com', '2026-11-24', 2400000, 240000, 2640000, '11월분', 'taxable']);
    assert.deepEqual(a.lines.map((l) => [l.item, l.qty, l.unitPrice, l.supply, l.vat]), [['자재', 2, 1000000, 2000000, 200000], ['운반비', 1, 400000, 400000, 40000]]);
    assert.deepEqual([p.rows[1]!.taxType, p.rows[1]!.vat, p.rows[1]!.total], ['zero', 0, 5000000]);
  });

  it('머리글이 없는 표는 칸 내용으로 열을 짐작한다', async () => {
    const p = parseInvoiceBatch(await xlsx([
      ['한빛물산', dash(biz(1)), '2026-11-24', '자재 납품', 2400000, 240000, 2640000],
      ['가람건설', dash(biz(2)), '2026-11-20', '11월 기성', 182000000, 18200000, 200200000],
      ['나래소프트', dash(biz(3)), '2026-11-24', '월 구독', 900000, 90000, 990000],
    ]), { today: TODAY });
    assert.ok(p.warnings.includes('header_inferred'));
    assert.equal(p.mapping?.headerRow, -1);
    assert.deepEqual(p.rows.map((r) => [r.name, r.bizNo, r.date, r.lines[0]?.item, r.supply, r.vat, r.total, r.issues.length]), [
      ['한빛물산', biz(1), '2026-11-24', '자재 납품', 2400000, 240000, 2640000, 0],
      ['가람건설', biz(2), '2026-11-20', '11월 기성', 182000000, 18200000, 200200000, 0],
      ['나래소프트', biz(3), '2026-11-24', '월 구독', 900000, 90000, 990000, 0],
    ]);
  });

  it('모르는 머리글은 머리글 줄로 보고 건너뛴다', async () => {
    const p = parseInvoiceBatch(await xlsx([['A사 목록', '얼마'], ['한빛물산', 2400000], ['가람건설', 182000000]]), { today: TODAY });
    assert.deepEqual(p.rows.map((r) => [r.name, r.supply]), [['한빛물산', 2400000], ['가람건설', 182000000]]);
    assert.equal(p.mapping?.headerRow, 0);
  });

  it('사람이나 모델이 고른 열(mapping)을 그대로 쓴다', async () => {
    const out = await xlsx([['A', 'B', 'C'], ['2,640,000', '한빛물산', '메모'], ['990,000', '나래소프트', null]]);
    const p = parseInvoiceBatch(out, { today: TODAY, mapping: { sheet: '매출', headerRow: 0, columns: { name: 1, total: 0 } } });
    assert.deepEqual(p.rows.map((r) => [r.name, r.supply, r.vat, r.total]), [['한빛물산', 2400000, 240000, 2640000], ['나래소프트', 900000, 90000, 990000]]);
  });

  it('사람이 금액 칸만 골라도 머리글에서 읽은 번호, 날짜, 품목과 위에 적은 단위는 그대로다', async () => {
    const out = await xlsx([['거래처', '사업자번호', '작성일', '품목', '결제금액', '청구금액'], ['가온', biz(1), '2026-11-20', '컵', 30000, 30000]]);
    assert.ok(parseInvoiceBatch(out, { today: TODAY }).warnings.includes('header_not_found'));
    const r = parseInvoiceBatch(out, { today: TODAY, mapping: { sheet: '매출', headerRow: 0, columns: { name: 0, supply: 4 } } }).rows[0]!;
    assert.deepEqual([r.bizNo, r.date, r.lines[0]?.item, r.supply], [biz(1), '2026-11-20', '컵', 30_000]);
    const unit = parseInvoiceBatch(await xlsx([['단위: 천원'], ['가온', '1,000'], ['나래', '2,000']]), { today: TODAY, mapping: { sheet: '매출', headerRow: -1, columns: { name: 0, supply: 1 } } });
    assert.deepEqual(unit.rows.slice(1).map((x) => x.supply), [1_000_000, 2_000_000]);
  });

  it('CSV(EUC-KR)와 읽을 열이 없는 표', async () => {
    const csv = encodeEucKr(['거래처,사업자번호,공급가액,세액', `라온디자인,${dash(biz(8))},"4,000,000","400,000"`].join('\r\n'));
    const p = parseInvoiceBatch(await readSheetBytes(csv), { today: TODAY });
    assert.deepEqual([p.rows[0]!.name, p.rows[0]!.bizNo, p.rows[0]!.total], ['라온디자인', biz(8), 4400000]);
    assert.ok(p.warnings.includes('encoding_euc_kr'));
    const none = parseInvoiceBatch(await xlsx([['메모'], ['안녕하세요'], ['내일 봬요']]), { today: TODAY });
    assert.ok(none.warnings.includes('header_not_found'));
    assert.equal(none.rows.length, 0);
    assert.deepEqual(none.sample[0], ['메모']);
  });

  it('붙여 넣은 글: 엑셀 복사(탭), 마크다운 표, 빈칸으로 띄운 줄, 쉼표', () => {
    const tab = parseInvoiceText(`거래처\t공급가액\t세액\n한빛물산\t2,400,000\t240,000\n가람건설\t182,000,000\t18,200,000`, { today: TODAY });
    assert.deepEqual(tab.rows.map((r) => [r.name, r.total]), [['한빛물산', 2640000], ['가람건설', 200200000]]);
    const md = parseInvoiceText(`| 거래처 | 합계 |\n|---|---|\n| 한빛물산 | 2,640,000 |\n| 나래소프트 | 990,000 |`, { today: TODAY });
    assert.deepEqual(md.rows.map((r) => [r.name, r.supply, r.total]), [['한빛물산', 2400000, 2640000], ['나래소프트', 900000, 990000]]);
    const loose = parseInvoiceText(`한빛물산 ${dash(biz(1))} 11/24 자재 납품 2,400,000\n가람 건설 ${dash(biz(2))} 11/20 11월 기성 1억 8200만\n나래소프트 ${dash(biz(3))} 11/24 월 구독 90만원`, { today: TODAY });
    assert.deepEqual(loose.rows.map((r) => [r.name, r.bizNo, r.date, r.lines[0]?.item, r.supply, r.issues.length]), [
      ['한빛물산', biz(1), '2026-11-24', '자재 납품', 2400000, 0],
      ['가람 건설', biz(2), '2026-11-20', '11월 기성', 182000000, 0],
      ['나래소프트', biz(3), '2026-11-24', '월 구독', 900000, 0],
    ]);
    const comma = parseInvoiceText(`한빛물산, 3,300,000\n대한테크, 5,500,000`, { today: TODAY });
    assert.deepEqual(comma.rows.map((r) => [r.name, r.supply]), [['한빛물산', 3300000], ['대한테크', 5500000]]);
  });

  it('300줄 파일', async () => {
    const rows: FixtureCell[][] = [['거래처', '사업자번호', '작성일', '품목', '공급가액']];
    for (let i = 0; i < 300; i++) rows.push([`거래처${i}`, biz(100 + i), '2026-11-24', '월 임대료', 1000000 + i * 1000]);
    const p = parseInvoiceBatch(await xlsx(rows), { today: TODAY });
    assert.equal(p.totals.ready, 300);
    assert.equal(p.totals.parties, 300);
    assert.equal(p.totals.supply, 300 * 1000000 + (299 * 300 / 2) * 1000);
  });

  it('열 고르기 기본값', () => {
    assert.equal(invoiceRoleOfHeader('공급받는자 등록번호'), 'biz_no');
    assert.equal(invoiceRoleOfHeader('공급자 등록번호'), null);
    assert.equal(invoiceRoleOfHeader('금액(부가세 별도)'), 'supply');
    assert.equal(invoiceRoleOfHeader('금액(VAT 포함)'), 'total');
    assert.equal(invoiceRoleOfHeader('거래처 담당자'), null);
  });
  it('탭으로 나뉜 표는 위아래에 쉼표 든 글이 있어도 칸과 금액이 그대로다', () => {
    const table = `한빛물산\t${biz(1)}\t용역\t1,234,567\n두리상사\t${biz(2)}\t용역\t2,345,678`;
    const head = '거래처\t사업자번호\t품목\t공급가액\n';
    for (const text of [`${head}${table}\n공급가액 합계 3,580,245원\n부가세 합계 358,024원`, `${table}\n감사합니다, 잘 부탁드려요`, `안녕하세요, 사장님\n이번 달, 발행분이에요\n${head}${table}`]) {
      const p = parseInvoiceText(text, { today: TODAY });
      assert.deepEqual(p.rows.slice(0, 2).map((r) => [r.name, r.bizNo, r.supply]), [['한빛물산', biz(1), 1_234_567], ['두리상사', biz(2), 2_345_678]], text);
      assert.deepEqual([p.totals.ready, p.rows.slice(2).every((r) => r.supply === null)], [2, true], text);
    }
  });

  it('머리글의 부가세 말, 이름이 비슷한 칸, 소계 줄, 단위, 머리글 없는 표를 말없이 틀리게 읽지 않는다', () => {
    const read = (s: string) => {
      const p = parseInvoiceText(s, { today: TODAY });
      return p.warnings.includes('header_not_found') ? '묻기' : p.rows.map((r) => `${r.name} ${r.lines[0]?.item ?? ''} ${r.supply}+${r.vat}`).join(' / ');
    };
    const money = (heads: string, cells: string) => read(`거래처\t품목\t${heads}\n가온\t컵\t${cells}`).replace('가온 컵 ', '');
    for (const h of ['금액(VAT포함)', '금액(세금포함)', '공급가액(부가세 포함)', '합계(공급가액+세액)', '공급대가', '합계']) assert.equal(money(h, '110,000'), '100000+10000', h);
    for (const h of ['합계(VAT별도)', '청구금액(부가세 별도)', '금액(VAT 미포함)', '금액', '공급가액 합계']) assert.equal(money(h, '110,000'), '110000+11000', h);
    assert.equal(money('합계', '200,000'), '181819+18181');
    assert.equal(money('계', '110,000'), '100000+10000');
    assert.equal(money('수량\t단가(VAT포함)\t금액', '10\t11,000\t110,000'), '100000+10000');
    assert.equal(money('금액\t부가세', '110,000\t포함'), '100000+10000');
    for (const no of ['미포함', '비포함', '포함 안 함', '별도']) assert.equal(money('금액\t부가세', `110,000\t${no}`), '110000+11000', no);
    assert.equal(money('전월금액\t금액(원)', '500,000\t100,000'), '100000+10000');
    assert.equal(money('10월 금액\t11월 금액', '500,000\t100,000'), '묻기');
    assert.equal(money('10월 금액\t11월 금액\t합계', '500,000\t100,000\t600,000'), '묻기');
    assert.equal(money('공급가액\t합계금액\t합계', '2,000\t2,500\t2,500'), '2000+500', '합계가 둘이어도 공급가액과 맞춰 본다');
    assert.equal(money('명세전표일자\t공급가액', '2026-11-20\t2,000'), '2000+200');
    assert.equal(money('공급가액\t세액\t청구 총계\t1,100,000', '100,000\t10,000'), '100000+10000', '머리글 줄의 숫자');
    assert.equal(money('공급가액\t세액\t비고', '100,000\t10,000\t합계'), '100000+10000', '비고의 합계는 합계 줄이 아니다');
    assert.equal(read('거래처\t품목\t금액\t담당자\n고객센터\t서비스 대금\t\t메일 확인\n나래\t컵\t20,000\t'), '고객센터 서비스 대금 null+null / 나래 컵 20000+2000', '금액이 빈 첫 줄은 머리글이 아니다');
    assert.equal(money('공급가액(천원)', '1,000'), '1000000+100000');
    assert.equal(money('작성일자\t납품일\t공급가액', '2026-11-20\t2026-10-05\t1,000'), '1000+100');
    assert.equal(parseInvoiceText('거래처\t작성일자\t납품일\t금액\n가온\t2026-11-20\t2026-10-05\t1,000', { today: TODAY }).rows[0]!.date, '2026-11-20');
    assert.equal(money('수량\t공급가액(수량x단가)', '10\t100,000'), '100000+10000');
    assert.equal(read('거래처ID\t거래처명\t거래처구분\t품목\t금액\n1001\t가온\t면세사업자\t컵\t100,000'), '가온 컵 100000+10000');
    assert.equal(read('NO\t거래처\t품목\t금액\n1\t가온\t컵\t100,000\n소계\t가온\t2건\t100,000'), '가온 컵 100000+10000');
    assert.equal(read('거래처\t금액\t발행방식\n가온\t100,000\t합계\n나래\t200,000\t건별'), '가온  100000+10000 / 나래  200000+20000');
    const unit = (above: string, head = '공급가액') => read(`${above}\n거래처\t품목\t${head}\n가온\t컵\t100`);
    for (const u of ['단위: 천원', '(금액 단위 천원)', '단위:\t천원']) assert.equal(unit(u), '가온 컵 100000+10000', u);
    for (const u of ['결제단위 만원 이상', '단위: 만원 절사']) assert.equal(unit(u), '가온 컵 null+null', `${u}: 금액의 단위인지 몰라 묻는다`);
    assert.equal(unit('단위: 천원', '공급가액(원)'), '가온 컵 null+null', '칸과 표 위의 단위가 다르면 묻는다');
    for (const total of ['100,000', '110,000']) assert.equal(money('수량\t공급가\t금액', `10\t10,000\t${total}`), '100000+10000', '공급가가 단가다');
    assert.equal(read('거래처\t품목\t금액\n\t\t합계\t공급가액\t세액\n가온\t컵\t110,000\t100,000\t10,000'), '가온 컵 100000+10000', '두 줄 머리글');
    assert.equal(read('주식회사 가온\t금액 조정\t110,000\n나래\t컵\t200,000'), '주식회사 가온 금액 조정 110000+11000 / 나래 컵 200000+20000');
    assert.equal(read('거래처번호\t거래처명\t품목코드\t품명 및 규격\t공급가액\n1001\t가온\tA-1\t컵 10개\t100,000'), '가온 컵 10개 100000+10000');
    assert.equal(read('거래처\t품목\t금액\n가온\t컵\t100,000\n가온\t계\t100,000'), '가온 컵 100000+10000');
    assert.equal(read('1\t가온\t컵\t10\t10,000\t100,000\n2\t나래\t컵\t20\t10,000\t200,000'), '가온 컵 100000+10000 / 나래 컵 200000+20000');
    assert.equal(read('가온\t컵\t100,000\t261124\n나래\t컵\t200,000\t261124'), '묻기');
    assert.equal(read('1\t가온\t컵\t３０，０００\t３，０００\t３３，０００\n2\t나래\t컵\t１０，０００\t１，０００\t１１，０００'), '가온 컵 30000+3000 / 나래 컵 10000+1000', '전각 숫자');
    assert.equal(read('가온\t02-123-4567\t컵\t100,000\n나래\t02-123-4567\t컵\t200,000'), '가온 컵 100000+10000 / 나래 컵 200000+20000', '전화번호는 품목이 아니다');
  });

  it('빈칸이나 |로 띄운 표는 머리글 열에 맞추고, 어느 칸인지 모를 숫자는 금액을 비운다', () => {
    const read = (s: string) => parseInvoiceText(s, { today: TODAY }).rows.map((r) => `${r.name}/${r.lines[0]?.item ?? ''} ${r.date.slice(5)} ${r.supply}+${r.vat}`);
    assert.deepEqual(read('거래처 | 품목 | 금액\n가람 | 용역 | 30,000\n나래 | 컵 | 10,000'), ['가람/용역 11-24 30000+3000', '나래/컵 11-24 10000+1000']);
    assert.deepEqual(read('거래처 날짜 품목 금액\n가람 11월 3일 용역 30,000\n나래 11월 4일 컵 10,000'), ['가람/용역 11-03 30000+3000', '나래/컵 11-04 10000+1000']);
    assert.deepEqual(read('순번 거래처 공급 가액\n1 가람 100,000\n2 나래 1억 2천만원'), ['가람/ 11-24 100000+10000', '나래/ 11-24 120000000+12000000']);
    assert.deepEqual(read('거래처  수량  단가  금액\n가람  3  10,000  30,000\n나래  2  5,000  10,000'), ['가람/ 11-24 30000+3000', '나래/ 11-24 10000+1000']);
    const gap = ['가람/ 11-24 30000+3000', '나래/ 11-24 10000+1000', '다온/ 11-24 null+null'];
    assert.deepEqual(read('거래처 공급가액 세액 합계\n가람 30,000 3,000 33,000\n나래 10,000 1,000 11,000\n다온 11,000'), gap);
    assert.deepEqual(read('거래처  작성일  품목  수량  공급가액  세액\n가람  20261103  6204  3개  30,000  -'), ['가람/6204 11-03 30000+3000'], '칸 수가 머리글과 같으면 차례대로');
    const total = parseInvoiceText('NO  거래처  품목  공급가액\n1  가람  컵  30,000\n2  나래  컵  10,000', { today: TODAY, looseAmount: 'total' });
    assert.deepEqual(total.rows.map((r) => [r.name, r.supply]), [['가람', 30_000], ['나래', 10_000]], '모르는 머리글이 있어도 공급가액은 공급가액이다');
    const lost = parseInvoiceText('거래처 작성일 품목 수량 공급가액\n가람 11/3 컵 2 20,000\n나래 병 20,000', { today: TODAY }).rows[1]!;
    assert.deepEqual([lost.supply, lost.date, lost.issues], [null, null, ['amount_missing', 'date_invalid', 'item_missing']], '못 맞춘 줄의 날짜를 오늘로 두지 않는다');
    assert.deepEqual(read('가람 30,000 3,000 33,000\n나래 10,000 1,000 11,000\n다온 20,000 22,000'), gap, '머리글이 없어도');
  });

  it('머리글이 없거나 칸이 빈 표에서 품목인지 금액인지 모를 칸은 비워 두고 묻는다', () => {
    const read = (s: string) => parseInvoiceText(s, { today: TODAY }).rows.map((r) => `${r.name}/${r.issues.includes('item_missing') ? '?' : ''}${r.lines[0]?.item ?? ''} ${r.date?.slice(5)} ${r.supply}+${r.vat}`).join(' | ');
    assert.equal(read('가온\t6204\t50,000\n나래\t자재 납품\t70,000'), '가온/6204 11-24 50000+5000 | 나래/자재 납품 11-24 70000+7000');
    assert.equal(read('가온\t6204\t610\t61\t671'), '가온/ 11-24 610+61');
    assert.equal(read('가온\t\t10,000\n나래\t컵\t20,000\n다온\t\t30,000'), '가온/ 11-24 10000+1000 | 나래/? 11-24 20000+2000 | 다온/ 11-24 30000+3000');
    assert.equal(read('가온\t박대표\t컵\t10,000\n나래\t박대표\t병\t20,000'), '가온/? 11-24 10000+1000 | 나래/? 11-24 20000+2000');
    assert.equal(read('가온\t2026-11-20\t컵\t10,000\n나래\t\t병\t20,000'), '가온/컵 11-20 10000+1000 | 나래/병 undefined 20000+2000', '윗줄에만 날짜가 있으면 날짜를 묻는다');
    assert.equal(read('가온 2026-11-20 컵 10,000\n나래 병 20,000\n다온 2026-11-21 LED 30,000 급함'), '가온/컵 11-20 10000+1000 | 나래 병/ undefined 20000+2000 | 다온/LED 11-21 30000+3000');
    assert.equal(read('거래처   품목   공급가액\n가온   컵   33800   2\n나래   LED 3'), '가온/컵 11-24 33800+3380 | 나래/LED 3 11-24 null+null');
    assert.equal(read('거래처 사업자번호 품목 공급가액\n가온 124-81-00998 컵 33,800\n나래 101-86-31210 LED 3'), '가온/컵 11-24 33800+3380 | 나래/LED 11-24 null+null');
    assert.equal(parseInvoiceText('가온\t6204\t5,320\n나래\t6205\t\n다온\t컵\t', { today: TODAY }).rows.length, 0, '품목 번호를 금액으로 읽지 않는다');
  });

  it('두 줄 머리글의 윗줄, 부가세 칸의 "별도"를 읽고, 천원 표의 ₩는 묻고, 거래처가 있는 줄은 비고가 "합계"여도 빼지 않는다', () => {
    const read = (s: string, o: Partial<InvoiceBatchOptions> = {}) => parseInvoiceText(s, { today: TODAY, ...o }).rows.map((r) => `${r.name}/${r.lines[0]?.item ?? ''} ${r.supply}+${r.vat} ${r.issues.join()}`.trim()).join(' | ');
    assert.equal(read('단위: 천원\n거래처\t공급가액\n가온\t₩1,000,000\n나래\tKRW 20,000\n다온\t30'), '가온/ null+null amount_missing | 나래/ null+null amount_missing | 다온/ 30000+3000');
    assert.equal(read('이름\t품목\t금액(천원)\n가온\t컵\t1,500\n나래\t컵\t2,500'), '가온/컵 1500000+150000 | 나래/컵 2500000+250000');
    for (const head of ['금액1(천원)', '공급가액 2026 (천원)', '금액(단위: 1천원)', '금액 천원']) assert.equal(read(`거래처\t품목\t${head}\n가온\t컵\t1,500`), `가온/컵 1500000+150000${/2026/.test(head) ? ' amount_mismatch' : ''}`, head);
    assert.equal(read('가온\t컵\t약 50만원\n나래\t컵\t200,000\n다온\t컵\t300,000'), '가온/컵 null+null amount_missing | 나래/컵 200000+20000 | 다온/컵 300000+30000', '금액을 못 읽은 첫 줄도 빼지 않는다');
    assert.equal(read('단위: 천원\n거래처\t공급가액\t합계\n가온\t1,000\t₩1,200,000'), '가온/ null+null amount_missing');
    assert.equal(read('거래처\t단가(천원)\t\t\n\t\t공급가액\t세액\n가온\t\t1,000,000\t100,000'), '가온/ 1000000+100000');
    assert.equal(read('거래처\t품목\t금액(천원)\t\t\n\t\t공급가액\t세액\t합계\n가온\t컵\t1,000\t100\t1,100'), '가온/컵 1000000+100000');
    assert.equal(read('거래처\t품목\t금액(VAT포함)\t\n\t\t금액\t비고\n가온\t컵\t110,000\t'), '가온/컵 100000+10000');
    assert.equal(read('거래처\t품목\t금액(VAT포함)\t\t\n\t\t금액\t세액\t계\n가온\t컵\t100,000\t10,000\t110,000'), '가온/컵 100000+10000');
    assert.equal(read('거래처\t품목\t금액\t부가세\n가온\t컵\t110,000\t별도\n나래\t컵\t110,000\t포함', { looseAmount: 'total' }), '가온/컵 110000+11000 | 나래/컵 100000+10000');
    assert.equal(read('거래처\t품목\t금액\t비고\n가온\t\t100,000\t합계\n나래\t컵\t200,000\t\n\t2건\t300,000\t합계\n\t접시\t50,000\t\n\t\t300,000\t합계'), '가온/ 100000+10000 item_missing | 나래/컵 200000+20000 | null/2건 300000+30000 party_missing | 나래/접시 50000+5000 party_filled_down');
    assert.equal(read('거래처\t거래명세서 금액(VAT포함)\n가온\t110,000'), '가온/ 100000+10000');
    assert.equal(read('가온\t컵\t김대리\t50,000\t70,000\n나래\t컵\t박대리\t20,000\t90,000', { mapping: { sheet: 'text', headerRow: -1, columns: { name: 0, supply: 4 } } }), '가온/ 70000+7000 item_missing | 나래/ 90000+9000 item_missing');
  });

  it('단위: "천원"이라고만 적은 것은 곱하고, 절사 안내처럼 단위인지 모를 말은 천 배로도 그대로도 읽지 않고 묻는다', () => {
    const read = (s: string) => parseInvoiceText(s, { today: TODAY }).rows.map((r) => `${r.name} ${r.supply} ${r.issues.join()}`.trim()).join(' | ');
    const head = (h: string, v = '1,500') => read(`거래처\t품목\t${h}\n가온\t컵\t${v}`);
    const above = (line: string) => read(`${line}\n거래처\t품목\t금액\n가온\t컵\t1,500`);
    for (const h of ['금액(천원)', '금액(천)', '금액(천원단위)', '금액(천원/VAT별도)']) assert.equal(head(h), '가온 1500000', h);
    for (const h of ['금액(천원 미만 절사)', '금액(원, 천원 미만 버림)', '금액(1,000원)', '금액(억원)']) assert.equal(head(h), '가온 null amount_missing', h);
    for (const u of ['단위: 천원', '(단위/천원)', '단위(천원)', '(단위: 개, 천원)', '(단위: 천원, 천원 미만 절사)']) assert.equal(above(u), '가온 1500000', u);
    for (const u of ['견적 내역 (절사 단위: 천원)', '※ 최소 결제 단위: 1만원', '12월 매출 (천원)', '(단위: 1,000원)']) assert.equal(above(u), '가온 null amount_missing', u);
    for (const u of ['※ 천원 미만은 버렸습니다', '원단위 절사', '(단위: 원)', '천원상회 12월 매출']) assert.equal(above(u), '가온 1500', u);
    assert.equal(head('금액(만원)', '5백'), '가온 null amount_missing');
    assert.equal(head('금액(만원)', '50만원'), '가온 500000');
    assert.equal(read('거래처\t품목\t금액\n가온\t컵\t1,500\n\t\t(단위: 천원)'), '가온 1500000');
  });

  it('쉼표 표: 따옴표 없이 쓴 "1,500,000"은 머리글과 칸 수가 맞을 때만 잇고, 아니면 묻는다', async () => {
    const show = (p: ReturnType<typeof parseInvoiceText>) => p.rows.map((r) => `${r.name}/${r.lines[0]?.item ?? ''} ${r.supply}+${r.vat} ${r.issues.join()}`.trim()).join(' | ');
    const both = async (s: string, want: string) => {
      assert.equal(show(parseInvoiceText(s, { today: TODAY })), want, s);
      assert.equal(show(parseInvoiceBatch(await readSheetBytes(new TextEncoder().encode(s)), { today: TODAY })), want, `${s}(파일)`);
    };
    await both('거래처, 품목, 금액\n가온, 컵, 1,500,000\n나래, 접시, 2,500,000', '가온/컵 1500000+150000 | 나래/접시 2500000+250000');
    await both('거래처,품목,금액\n가온,컵,1,500,000\n나래,접시,"2,500"\n다온,판,900', '가온/컵 1500000+150000 | 나래/접시 2500+250 | 다온/판 900+90');
    await both('거래처,금액,합계\n가온,"100,000","110,000"', '가온/ 100000+10000');
    await both('거래처,금액,품목\n가온,1,500,000,컵', '가온/컵 1500000+150000');
    await both('거래처,품목,공급가액,세액\n가온,컵,1,500,000,150,000\n나래,접시,500000,50000', '가온/컵 1500000+150000 | 나래/접시 500000+50000');
    await both('거래처,금액,비고\n가온,1,500', '가온/ null+null amount_missing');
    await both('거래처,품목,수량,금액\n가온,컵,접시,3,500000', '가온/컵 null+null amount_missing');
    await both('순번,코드,거래처,품목,금액\n1,101,가온,컵,1500000', '가온/컵 1500000+150000');
    await both('거래처,품목,수량,단가\n가온,컵,10,500\n나래,접시,2,1,500', '가온/컵 5000+500 | 나래/접시 null+null amount_missing');
    await both('거래처,품목,단가,수량,금액\n가온,컵,500,100,50000', '가온/컵 50000+5000');
    assert.equal(show(parseInvoiceText('거래처, 공급가액, 세액\n가온, 1,500,000, 150,000', { today: TODAY })), '가온/ 1500000+150000', '칸마다 띄워 쓰면 어디까지가 한 금액인지 안다');
    await both('거래처,품목,금액,비고\n가온,컵,1,500,000 원\n나래,컵,₩ 1,500,000\n다온,컵,1,500,000.00\n라온,컵,1,500,000원정,메모', '가온/컵 null+null amount_missing | 나래/컵 null+null amount_missing | 다온/컵 null+null amount_missing | 라온/컵 1500000+150000');
    await both('거래처,품목,금액\n가온,컵,500,101', '가온/컵 null+null amount_missing');
    await both('거래처,수량,단가,금액\n가온,10,500,5000,메모\n나래,10,500,5000', '가온/ null+null amount_missing | 나래/ 5000+500');
    await both('거래처,품목,수량,공급가액,세액\n나래,컵,3,900,90,', '나래/컵 null+null amount_missing');
    await both('거래처,부가세,공급가\n가온,89,900원,', '가온/ null+null amount_missing');
    await both('거래처,합계,부가세,공급가액\n가온,666,600,60,600,', '가온/ 606000+60600');
    await both('거래처,품목,합계,수량,단가,과세구분\n가온,책,5000,10,500,면세', '가온/책 null+null amount_missing');
    await both('거래처,품목,금액,비고\n가온,컵,5000,\n,접시,1,500', '가온/컵 5000+500 | 가온/접시 null+null amount_missing,party_filled_down');
    const form = parseInvoiceText('사업자번호,상호,공급가액,세액,품목1,수량1,단가1,공급가액1,세액1,품목2,수량2,단가2,공급가액2,세액2\n,가온,5000,500,컵,10,500,5000,500,,,,,', { today: TODAY }).rows[0]!;
    assert.deepEqual([form.supply, form.vat, form.issues, form.lines.map((l) => [l.item, l.qty, l.unitPrice])], [5000, 500, [], [['컵', 10, 500]]]);
    const bare = '한빛물산,3,300,000\n가람건설,5,500,000';
    assert.equal(parseInvoiceText(bare, { today: TODAY }).rows.length, 0, '3원으로 읽지 않는다');
    assert.equal(show(parseInvoiceText(bare, { today: TODAY, mapping: { sheet: 'text', headerRow: -1, columns: { name: 0, supply: 1 } } })).split(' | ').length, 2, '열을 골라도 줄을 빼지 않는다');
    assert.equal(show(parseInvoiceText('거래처\t품목\t금액\t코드\n가온\t컵\t150\t500', { today: TODAY })), '가온/컵 150+15', '탭으로 나눈 표는 잇지 않는다');
  });

  it('빈칸으로 띄운 표에서 모르는 머리글을 앞 머리글에 붙여 칸을 밀지 않고, 자리를 못 찾은 줄을 말없이 빼지 않는다', () => {
    const read = (s: string) => parseInvoiceText(s, { today: TODAY }).rows.map((r) => `${r.name ?? ''} ${r.supply} ${r.issues.length ? '묻기' : '켬'}`);
    assert.deepEqual(read('거래처   품목   잔액   금액\n가온   컵   702,000   924\n나래   접시   830,000   693'), ['가온 924 켬', '나래 693 켬']);
    assert.deepEqual(read('거래처   품목   배송비   금액\n가온   컵   3,000   924'), ['가온 924 묻기']);
    assert.deepEqual(read('거래처   배송비   단가   수량   비고\n가온   3000   68000   379박스   확인'), ['가온 null 묻기']);
    assert.deepEqual(read('거래처   품목   수량   단가   금액   잔액\n가온   볼트   29   4,900   134,995   0'), ['가온 134995 묻기']);
    assert.deepEqual(read('품목   거래처   규격   금액\n컵   가온   500ml   9,000\n접시   나래   800').map((x) => x.split(' ')[2]), ['켬', '묻기']);
    assert.deepEqual(read('품목 거래처 금액\n용역비 가온 657,000원(할인)\n컵 나래 854'), [' null 묻기', ' null 묻기']);
    assert.deepEqual(read('업체명,품명,수량,단가,비고\n가람건설,공사,1,413,14094원/개'), ['가람건설 null 묻기']);
  });
  it('어느 칸이 이번 금액인지 모르면 열을 묻고, 세액 칸의 글과 매입 줄은 그대로 넘기지 않는다', () => {
    const read = (s: string) => parseInvoiceText(s, { today: TODAY }).rows.map((r) => `${r.name} ${r.supply}+${r.vat} ${r.issues.join()}`.trim()).join(' | ');
    for (const s of ['거래처\t품목\t금액\t\n\t\t전월\t당월\n가온\t컵\t1,000,000\t2,000,000', '거래처\t매입\t\t매출\t\n\t수량\t금액\t수량\t금액\n가온\t10\t1,000,000\t5\t2,000,000', '거래처\t품목\t수량\t매입단가\t판매단가\n가온\t컵\t10\t3,000\t5,000', '거래처\t품목\t금액\t부가세(별도)\n가온\t컵\t1,000,000\t100,000']) {
      const p = parseInvoiceText(s, { today: TODAY });
      assert.deepEqual([p.rows.length, p.mapping, p.warnings.includes('header_not_found')], [0, null, true], s);
    }
    assert.equal(read('거래처\t품목\t공급가액\t세액\n가온\t컵\t1,000,000\t면세\n다온\t컵\t1,000,000\t50,000원(일부면세)\n라온\t컵\t1,000,000\t'), '가온 1000000+null vat_unusual | 다온 1000000+null vat_unusual | 라온 1000000+100000');
    assert.equal(read('한빛물산 55만원 부가세포함\n가람건설 110만원 (VAT 포함)'), '한빛물산 500000+50000 | 가람건설 1000000+100000');
    assert.equal(read('거래처\t품목\t금액\t비고\n가온\t컵\t1,100,000\t부가세 포함 여부 확인'), '가온 1100000+null vat_unusual');
    assert.equal(read('구분\t거래처\t금액\n매출\t가온\t1,500,000\n매입\t나래\t2,500,000'), '가온 1500000+150000 | 나래 null+null amount_missing');
    assert.equal(read('거래처\t청구금액\t입금액\n가온\t\t840,000\n나래\t711,700\t'), '가온 840000+84000 amount_mismatch | 나래 647000+64700', '빈 청구금액을 입금액으로 채운 채 넘기지 않는다');
    assert.equal(read('거래처\t품목\t수량\t금액\n\t\t(개)\t(천원)\n가온\t컵\t10\t1,000'), '가온 null+null amount_missing');
    assert.equal(read('거래처\t품목\t금액\n\t컵\t무료\n가온\t컵\t1,000,000'), '가온 1000000+100000', '이름이 빈 첫 줄은 머리글이 아니다');
    assert.equal(read('거래처\t품목\t금액(천원 미만 절사)\n가온\t컵\t1500\n\t접시\t2500'), '가온 null+null amount_missing | 가온 null+null amount_missing,party_filled_down', '금액을 못 읽은 줄도 빼지 않는다');
    assert.equal(read('거래처\t품목\t금액\n가온\t기장료(부가세 신고 포함)\t1,000,000\n나래\t세금계산서 포함 자문\t1,000,000\n다온\t컵(부가세 포함)\t1,100,000'), '가온 1000000+100000 | 나래 1000000+100000 | 다온 1000000+100000');
    assert.equal(read('거래처\t품목\t수량\t단가\t금액\t비고\n가온\t컵\t10\t10,000\t110,000\t부가세 포함\n나래\t컵\t10\t11,000\t110,000\t부가세 포함\n다온\t컵\t10\t10,000\t100,000\t부가세 별도 청구'), '가온 100000+10000 | 나래 100000+10000 | 다온 100000+10000');
    assert.equal(read('사업단위: 천안공장\n거래처\t품목\t금액\n가온\t컵\t1,000'), '가온 1000+100');
    for (const h of ['월일', '입금일자']) assert.equal(parseInvoiceText(`${h}\t거래처\t금액\t작성일자\n11/5\t가온\t1,000\t11/20`, { today: TODAY }).rows[0]?.date, '2026-11-20', h);
    assert.equal(parseInvoiceText('거래처\t생산월일\t금액\t작성일자\n가온\t11/1\t1,000\t12/1', { today: TODAY }).rows[0]?.date, '2026-12-01');
    for (const h of ['월일', '날자']) assert.equal(parseInvoiceText(`${h}\t거래처\t금액\n11/5\t가온\t1,500,000`, { today: TODAY }).rows[0]?.date, '2026-11-05', h);
  });

  it('제목 줄이 있는 탭 파일과 줄 끝이 \\r인 파일도 읽는다', async () => {
    const read = async (s: string) => parseInvoiceBatch(await readSheetBytes(new TextEncoder().encode(s)), { today: TODAY }).rows.map((r) => [r.name, r.supply]);
    const want = [['가람', 1_000_000], ['나래', 200_000]];
    assert.deepEqual(await read('11월, 발행분\n거래처\t공급가액\n가람\t1,000,000\n나래\t200,000'), want);
    assert.deepEqual(await read('거래처,공급가액\r가람,"1,000,000"\r나래,200000'), want);
    assert.deepEqual(await read('거래처,품목,공급가액\n가람,"a\tb\tc\td\te\tf",1000000\n나래,컵,200000'), want);
    assert.deepEqual(await read('거래처,공급가액\n\t가람,\t1000000\n\t나래,\t200000'), want, '값 앞에 탭을 붙인 쉼표 파일');
    assert.deepEqual(await read('거래처,공급가액\n\t가람\t,\t1000000\t\n\t나래\t,\t200000\t'), want, '값 앞뒤에 탭을 붙인 쉼표 파일');
    assert.deepEqual(await read('11월, 발행분\n거래처\t공급가액\t\n가람, 주식회사\t1000000\t\n나래, 주식회사\t200000\t'), [['가람, 주식회사', 1_000_000], ['나래, 주식회사', 200_000]]);
  });

  it('경계값: 0원, 음수, 빈 칸, 공백만 있는 줄, 없는 날짜, 5000줄 상한', () => {
    const p = parseInvoiceText([
      '거래처\t사업자등록번호\t작성일자\t품목\t공급가액\t세액\t합계',
      `날짜없음\t${biz(6)}\t\t자재\t1000\t100\t1100`,
      `영원상사\t${biz(1)}\t2026-11-20\t자재\t0\t0\t0`,
      `세액만\t${biz(2)}\t2026-11-20\t자재\t0\t100\t100`,
      `반품상사\t${biz(3)}\t2026-11-20\t자재\t-1,000\t-100\t-1,100`,
      `빈금액\t${biz(4)}\t2026-11-20\t자재\t\t\t`,
      `줄표금액\t${biz(5)}\t2026-11-20\t자재\t-\t-\t-`,
      `없는날\t${biz(7)}\t2026-13-40\t자재\t1000\t100\t1100`,
      '   \t   \t  \t  \t \t \t ',
    ].join('\n'), { today: TODAY });
    assert.deepEqual(p.rows.map((r) => [r.name, r.supply, r.vat, r.issues]), [
      ['날짜없음', 1000, 100, []],
      ['영원상사', 0, 0, ['amount_zero']],
      ['세액만', 0, 100, ['amount_zero', 'vat_unusual']],
      ['반품상사', -1000, -100, ['amount_negative']],
      ['빈금액', null, null, ['amount_missing']],
      ['줄표금액', null, null, ['amount_missing']],
      ['없는날', 1000, 100, ['date_invalid']],
    ]);
    assert.deepEqual([p.rows[0]!.date, p.rows[0]!.dateSource], [TODAY, 'default'], '빈 날짜는 오늘');
    assert.deepEqual([p.totals.count, p.totals.ready, p.totals.total], [7, 1, 1100], '확인할 건은 합계에 넣지 않는다');

    const many = Array.from({ length: 5001 }, (_, i) => `한빛물산\t${1000 + i}`);
    const big = parseInvoiceText(['거래처\t공급가액', ...many].join('\n'), { today: TODAY });
    assert.equal(big.rows.length, 5000);
    assert.ok(big.warnings.includes('sheet_truncated'));
  });
});

describe('시트가 여럿인 엑셀 파일', () => {
  const head = ['거래처', '품목', '금액'];
  const oct = { name: '10월', rows: [head, ['가온', '컵', 1_000_000]] };
  const nov = { name: '11월', rows: [head, ['가온', '컵', 900_000]] };
  const cover = { name: '표지', rows: [['월별 매출'], ['작성', '김대리']] };
  const bare = (x: typeof oct) => ({ name: x.name, rows: [...x.rows.slice(1), ['나래', '컵', 50_000]] });
  const [right, ask] = [[[900_000, 0]], [[1_000_000, 1]]];
  const cases: Array<[why: string, sheets: Array<typeof oct & { hidden?: boolean }>, activeTab: number | undefined, want: number[][]]> = [
    ['저장할 때 열려 있던 시트를 읽는다', [oct, nov], 1, right],
    ['열려 있던 시트에 열이 적어도 그 시트를 읽는다', [{ name: '매입', rows: [[...head, '비고'], ['다온', '원단', 1_000_000, '']] }, nov], 1, right],
    ['열려 있던 시트를 모르면 묻는다', [oct, nov], undefined, ask],
    ['열려 있던 표지 말고 표가 둘이면 묻는다', [cover, oct, nov], 0, ask],
    ['열려 있던 표지 말고 표가 하나면 그 표를 읽는다', [cover, nov], 0, right],
    ['빈 시트는 표가 아니다', [{ name: 'Sheet1', rows: [] }, nov], undefined, right],
    ['숨긴 시트는 표가 아니다', [{ ...oct, hidden: true }, nov], undefined, right],
    ['머리글이 없어도 열려 있던 시트를 읽는다', [bare(oct), bare(nov)], 1, [[900_000, 0], [50_000, 0]]],
    ['머리글이 없고 열려 있던 시트를 모르면 묻는다', [bare(oct), bare(nov)], undefined, [[1_000_000, 1], [50_000, 1]]],
  ];
  for (const [why, sheets, activeTab, want] of cases) it(why, async () => {
    const p = parseInvoiceBatch(await readSheetBytes(await writeXlsx(sheets, [], { activeTab })), { today: TODAY });
    assert.deepEqual(p.rows.map((r) => [r.supply, r.issues.length]), want);
  });
});
