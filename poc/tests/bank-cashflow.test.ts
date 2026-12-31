import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ColumnCipher, CounterpartyRepo, FileCipher, openDatabase, portalApprovalNo, ProfileRepo, syntheticBizNo, type Db } from '@sax/db';
import { analyzeCashFlow, analyzeReport, BankService, categorizeTxn, hometaxReportSink, itemKey, rangesCover, reportLines, settledThrough, type CashFlowMonth, type CashFlowResult, type CfInput, type CfInvoice, type CfTxn, type OutsideSale, type ReportResult, vatNet } from '@sax/engine';
import { BANK_COMMANDS, BANK_READ_QUERIES } from '@sax/engine/protocol';

const tx = (id: string, day: string, direction: 'in' | 'out', amount: number, label: string, o: Partial<CfTxn> = {}): CfTxn => ({ id, accountId: 'a1', day, direction, amount, label, counterOwn: false, settled: 0, human: null, ...o });
const inv = (id: string, o: Partial<CfInvoice>): CfInvoice => ({ id, kind: 'sale', counterpartyKey: 'A', cpName: 'A상사', writtenOn: '2026-10-01', total: 1_000_000, remaining: 1_000_000, dueOn: '2026-10-31', state: 'open', settledOn: null, ...o });
const acct = (o: Partial<CfInput['accounts'][number]> = {}) => ({ id: 'a1', last4: '1111', bank: '국민', ranges: [{ from: '2026-01-01', to: '2026-11-15' }], coverTo: '2026-11-15', balance: 5_000_000, balanceDay: '2026-11-15', ...o });
const base = (o: Partial<CfInput> = {}): CfInput => ({
  today: '2026-11-16', month: '2026-11', accounts: [acct()], txns: [], invoices: [], cashSales: [], cardTxns: [], receipts: [], payroll: [], payees: [], rules: [], cardRanges: [], ...o,
});

describe('현금흐름 갈래(11 §3.3, 순수 함수)', () => {
  const none = new Map();
  it('사전: 세금·4대보험, 카드대금(출금)·카드매출 정산(입금), 이자. 나머지는 기타', () => {
    assert.equal(categorizeTxn(tx('1', '2026-11-10', 'out', 300_000, '국민건강보험 지역'), false, none, []), 'tax');
    assert.equal(categorizeTxn(tx('2', '2026-11-10', 'out', 800_000, '삼성카드 결제'), false, none, []), 'card_payment');
    assert.equal(categorizeTxn(tx('3', '2026-11-10', 'in', 420_000, '신한카드 가맹점'), false, none, []), 'card_sales');
    for (const pg of ['tosspayments', 'tosspayments F / B', 'TossPayments', 'KGINICIS', 'NICE PAY']) assert.equal(categorizeTxn(tx('3', '2026-11-10', 'in', 420_000, pg), false, none, []), 'card_sales', pg);
    assert.equal(categorizeTxn(tx('3', '2026-11-10', 'in', 420_000, 'toss'), false, none, []), 'other', '토스로 보낸 개인 송금은 카드 매출이 아니다');
    const auto = (direction: 'in' | 'out', label: string) => categorizeTxn(tx('3', '2026-11-10', direction, 420_000, label), false, none, []);
    for (const card of ['스마트로', '(주)스마트로', '스마트로주식회사', '스마트로 정산', 'KB국민카드', 'NH농협카드12345678', '우리비씨카드', '현대카드(주)0115', 'NHN KCP', 'NHN한국사이버결제', '네이버페이정산대금', '가맹점대금 신한카드 11월분', '신한카드 처음보는적요', '스마트로 테스트식당', '하나카드1234처음보는적요', '타행 KG이니시스 테스트']) assert.equal(auto('in', card), 'card_sales', card);
    for (const customer of ['스마트로봇', '스마트로직스', '우리카드제작', '우리카드제작 12월', '페이레터스', 'KG이니시스템', '카카오페이퍼', 'KSNETWORKS', 'nicepaypal', '홍길동스마트로']) assert.equal(auto('in', customer), 'other', customer);
    for (const card of ['삼성카드 결제', '롯데카드CMS', '현대카드 11/25 자동이체', '신한카드 처음보는적요']) assert.equal(auto('out', card), 'card_payment', card);
    for (const tax of ['국세', '국세청', '국세납부', '국세 처음보는적요', '국세(부가가치세)', '대전세무서', '북대전세무서 11월', '서울시지방세', '지방세0123', '국민연금공단', '국민건강보험공단', '건강보험료', '고용보험료', '산재보험료', '4대보험 국민연금', '근로복지공단', '부가세예정고지', '원천세 10월분', '위택스']) assert.equal(auto('out', tax), 'tax', tax);
    for (const interest of ['대출이자원가 대출결산', '대출이자지급 이자수입', '대출이자원가', '이자', '대출이자 12월분', '여신이자1234', '대출금이자자동이체']) assert.equal(auto('out', interest), 'interest', interest);
    for (const other of ['이자카야', '이자현', '대출원리금', '대출상환', '보증료출금 대체지급', '인증서발급 모바일']) assert.equal(auto('out', other), 'other', other);
    for (const supplier of ['우리카드제작', '국세상사', '부가세상', '위택스타일', '국민연금빌딩관리', '세무서앞식당']) assert.equal(auto('out', supplier), 'other', supplier);
    assert.equal(categorizeTxn(tx('4', '2026-11-10', 'in', 77, '결산이자'), false, none, []), 'interest');
    assert.equal(categorizeTxn(tx('5', '2026-11-10', 'out', 50_000, '김밥천국'), false, none, []), 'other');
  });
  it('사람이 정한 것이 먼저, 기억한 규칙, 내 계좌 사이, 급여(직원 이름 + 실지급액, 그달·전달)', () => {
    assert.equal(categorizeTxn(tx('1', '2026-11-10', 'out', 300_000, '국세', { human: 'unrelated' }), false, none, []), 'unrelated');
    assert.equal(categorizeTxn(tx('2', '2026-11-10', 'out', 90_000, '쿠팡'), false, new Map([['out|쿠팡', 'other' as const]]), []), 'other');
    assert.equal(categorizeTxn(tx('3', '2026-11-10', 'out', 90_000, '대표 개인'), false, new Map([['out|대표개인', 'unrelated' as const]]), []), 'unrelated');
    assert.equal(categorizeTxn(tx('4', '2026-11-10', 'out', 1_000_000, '아무개', { counterOwn: true }), false, none, []), 'own_transfer');
    const payees = [{ nameNorm: '이직원', month: '2026-10', net: 2_345_670 }];
    assert.equal(categorizeTxn(tx('5', '2026-11-05', 'out', 2_345_670, '이직원'), false, none, payees), 'payroll');
    assert.equal(categorizeTxn(tx('6', '2026-11-05', 'out', 2_345_000, '이직원'), false, none, payees), 'other', '금액이 다르면 급여로 보지 않는다');
    assert.equal(categorizeTxn(tx('7', '2026-11-05', 'out', 2_345_670, '이직원 10월급여', { payer: '이직원' }), false, none, payees), 'payroll', '적요가 붙어도 받는 분 이름으로 맞춘다');
  });
  it('홈택스 자료가 다 들어온 날(2026-11-25 실측 안내): 세금계산서와 현금영수증은 어제, 카드는 15일쯤 지난달, 판매대행은 분기 다음 달 17일쯤', () => {
    assert.equal(settledThrough('cash_receipt_in', '2026-11-01'), '2026-10-31');
    assert.equal(settledThrough('sale_invoice', '2026-11-25'), '2026-11-24');
    assert.equal(settledThrough('business_card', '2026-11-15'), '2026-09-30');
    assert.equal(settledThrough('business_card', '2026-11-16'), '2026-10-31');
    assert.equal(settledThrough('card_sales', '2026-10-17'), '2026-06-30', '3분기 판매대행 자료가 아직이다');
    assert.equal(settledThrough('card_sales', '2026-10-18'), '2026-09-30');
    assert.equal(settledThrough('card_sales', '2027-01-17'), '2026-09-30', '4분기는 다음 해 1월 18일부터');
    assert.equal(settledThrough('card_sales', '2027-01-18'), '2026-12-31');
  });
  it('구간 합이 빈틈없이 덮는가', () => {
    assert.equal(rangesCover([{ from: '2026-10-01', to: '2026-10-15' }, { from: '2026-10-16', to: '2026-10-31' }], '2026-10-01', '2026-10-31'), true);
    assert.equal(rangesCover([{ from: '2026-10-01', to: '2026-10-14' }, { from: '2026-10-16', to: '2026-10-31' }], '2026-10-01', '2026-10-31'), false);
    assert.equal(rangesCover([], '2026-10-01', '2026-10-31'), false);
  });
});

describe('현금흐름 지표(11 §3.4, 순수 함수)', () => {
  it('다른 계좌의 같은 날 같은 금액 입금·출금이라도 시각이 다르거나 후보가 둘 이상이면 내 계좌 사이로 보지 않는다', () => {
    const run = (txns: CfTxn[]) => analyzeCashFlow(base({ accounts: [acct(), acct({ id: 'a2', last4: '2222', bank: '신한' })], txns })).month.cash;
    const apart = run([tx('i', '2026-11-06', 'in', 2_000_000, '가나상사', { accountId: 'a2', at: '2026-11-06 10:00:00' }), tx('o', '2026-11-06', 'out', 2_000_000, '다라자재', { at: '2026-11-06 15:30:00' })]);
    assert.deepEqual([apart.in.total, apart.out.total], [2_000_000, 2_000_000]);
    const twice = run([tx('i', '2026-11-06', 'in', 2_000_000, '가', { accountId: 'a2' }), tx('o1', '2026-11-06', 'out', 2_000_000, '나'), tx('o2', '2026-11-06', 'out', 2_000_000, '다')]);
    assert.deepEqual([twice.in.total, twice.out.total], [2_000_000, 4_000_000]);
    const same = run([tx('i', '2026-11-06', 'in', 2_000_000, '내 국민', { accountId: 'a2', at: '2026-11-06 10:00:10' }), tx('o', '2026-11-06', 'out', 2_000_000, '내 신한', { at: '2026-11-06 10:00:40' })]);
    assert.deepEqual([same.in.total, same.out.total, same.excluded], [0, 0, 4_000_000]);
  });

  it('현금 기준: 받을 돈·낼 돈에 붙은 금액 + 나머지 갈래, 내 계좌 사이·사업과 무관은 뺀다', () => {
    const r = analyzeCashFlow(base({
      accounts: [acct(), acct({ id: 'a2', last4: '2222', bank: '신한' })],
      txns: [
        tx('i1', '2026-11-03', 'in', 3_300_000, '김철수', { settled: 3_300_000 }),
        tx('i2', '2026-11-04', 'in', 500_000, '모르는분'),
        tx('o1', '2026-11-05', 'out', 1_100_000, '에스자재', { settled: 1_000_000 }),
        tx('o2', '2026-11-06', 'out', 2_000_000, '내 신한', {}),
        tx('i3', '2026-11-06', 'in', 2_000_000, '내 국민', { accountId: 'a2' }),
        tx('o3', '2026-11-07', 'out', 40_000, '개인 용돈', { human: 'unrelated' }),
        tx('o4', '2026-10-31', 'out', 99_999, '지난달'),
      ],
    }));
    const m = r.month;
    assert.equal(m.complete, true);
    assert.deepEqual(m.cash.in, { total: 3_800_000, by: { receivable: 3_300_000, other: 500_000 }, n: { receivable: 1, other: 1 } });
    assert.deepEqual(m.cash.out, { total: 1_100_000, by: { payable: 1_000_000, other: 100_000 }, n: { payable: 1, other: 1 } });
    assert.equal(m.cash.net, 2_700_000);
    assert.equal(m.cash.excluded, 4_040_000, '내 계좌 사이 2,000,000 × 2 + 무관 40,000');
    assert.deepEqual([m.unknown.inTotal, m.unknown.outTotal, m.unknown.topIds[0]], [500_000, 100_000, 'i2']);
  });

  it('모르는 것은 0으로 세지 않는다: 그달을 덮지 못한 계좌, 현금매출 입력 안 함, 카드 조회 안 함, 회수율', () => {
    const r = analyzeCashFlow(base({
      month: '2026-10',
      accounts: [acct(), acct({ id: 'a2', last4: '2222', bank: '신한', ranges: [{ from: '2026-10-10', to: '2026-11-15' }] })],
      invoices: [inv('s1', { writtenOn: '2026-10-05', remaining: 0, state: 'settled', settledOn: '2026-10-25' })],
    }));
    assert.equal(r.month.complete, false);
    assert.deepEqual(r.month.missing.map((x) => x.last4), ['2222']);
    assert.equal(r.month.accrual.cashSales, null);
    assert.equal(r.month.accrual.card, null);
    assert.equal(r.month.accrual.payroll, null);
    assert.equal(r.month.collectionRate, null, '거래내역이 그달부터 덮지 못하면 회수율을 내지 않는다');
    const ok = analyzeCashFlow(base({ month: '2026-10', invoices: [inv('s1', { writtenOn: '2026-10-05', remaining: 0, state: 'settled', settledOn: '2026-10-25' }), inv('s2', { writtenOn: '2026-10-20' })] }));
    assert.equal(ok.month.collectionRate, 0.5);
    const none = analyzeCashFlow(base({ accounts: [] }));
    assert.deepEqual([none.month.hasAccounts, none.month.complete], [false, false]);
  });

  it('발생 기준: 세금계산서·현금매출·카드·영수증(카드와 짝이면 한 번만)·급여, 받을 돈에서 뺀 건도 매출에는 넣는다(홈택스에 낸 계산서 그대로, F8)', () => {
    const r = analyzeCashFlow(base({
      month: '2026-10',
      invoices: [inv('s1', { writtenOn: '2026-10-05', total: 2_200_000 }), inv('s2', { writtenOn: '2026-10-06', total: 9_999, state: 'excluded' }), inv('p1', { kind: 'purchase', writtenOn: '2026-10-07', total: 550_000 })],
      cashSales: [{ day: '2026-10-02', amount: 120_000 }, { day: '2026-10-03', amount: 80_000 }],
      cardRanges: [{ from: '2026-10-01', to: '2026-10-20' }, { from: '2026-10-21', to: '2026-11-10' }],
      cardTxns: [{ day: '2026-10-10', amount: 33_000, merchantBizNo: '1234567890' }, { day: '2026-10-12', amount: 10_000, merchantBizNo: null }, { day: '2026-10-13', amount: -10_000, merchantBizNo: null }],
      receipts: [{ day: '2026-10-11', amount: 33_000, merchantBizNo: '1234567890' }, { day: '2026-10-15', amount: 7_000, merchantBizNo: null }],
      payroll: [{ month: '2026-10', gross: 3_000_000, net: 2_700_000 }],
    }));
    assert.deepEqual(r.month.accrual, { salesInvoices: 2_209_999, cashSales: 200_000, purchaseInvoices: 550_000, invoicesKnown: { sale: false, purchase: false }, card: 33_000, receipts: 7_000, payroll: 3_000_000, cashReceiptsIn: null, cashReceiptsOut: null, cashReceiptsKnown: { in: false, out: false }, cardSales: null, cardSalesKnown: false });
  });

  it('지금 모습: 잔액, 앞으로 30일(기한 정해진 것만, 기한 지난 받을 돈은 넣지 않음), 묵은 받을 돈', () => {
    const r = analyzeCashFlow(base({
      invoices: [
        inv('s1', { dueOn: '2026-11-30', remaining: 400_000 }),
        inv('s2', { dueOn: '2026-10-01', remaining: 300_000 }),
        inv('s3', { dueOn: '2026-07-01', remaining: 200_000 }),
        inv('s4', { dueOn: null, remaining: 100_000 }),
        inv('s5', { state: 'unknown', remaining: 50_000 }),
        inv('p1', { kind: 'purchase', dueOn: '2026-12-01', remaining: 600_000 }),
        inv('p2', { kind: 'purchase', dueOn: '2026-11-01', remaining: 70_000 }),
        inv('p3', { kind: 'purchase', dueOn: '2027-02-01', remaining: 999 }),
        inv('p4', { kind: 'purchase', dueOn: null, remaining: 1 }),
      ],
    }));
    assert.deepEqual(r.snapshot.balance.total, 5_000_000);
    assert.deepEqual(r.snapshot.next30, { payOut: 600_000, payOverdue: 70_000, payIn: 400_000, noDuePay: 1, noDueRecv: 1 });
    assert.deepEqual(r.snapshot.aging, { notDue: 500_000, d0_30: 0, d31_60: 300_000, d61_90: 0, d90p: 200_000, unknown: 50_000 });
  });

  it('회수일: 금액 가중 평균, 거래처별(3건 이상), 최근 3건이 15일 넘게 늦어지면 알림', () => {
    const done = (id: string, w: string, s: string, total = 1_000_000) => inv(id, { writtenOn: w, settledOn: s, state: 'settled', remaining: 0, total });
    const r = analyzeCashFlow(base({
      invoices: [
        done('1', '2026-04-01', '2026-05-01'), done('2', '2026-05-01', '2026-05-31'), done('3', '2026-06-01', '2026-07-01'),
        done('4', '2026-07-01', '2026-08-20'), done('5', '2026-08-01', '2026-09-20'), done('6', '2026-09-01', '2026-10-21'),
        done('b1', '2026-09-01', '2026-09-11', 3_000_000), inv('b2', { counterpartyKey: 'B', cpName: '비상사', writtenOn: '2026-10-01', settledOn: '2026-10-11', state: 'settled', remaining: 0 }),
      ].map((v) => (v.id.startsWith('b') ? { ...v, counterpartyKey: 'B', cpName: '비상사' } : v)),
    }));
    const a = r.snapshot.collectDays.byCounterparty.find((c) => c.key === 'A')!;
    assert.deepEqual([a.count, a.priorDays, a.recentDays], [6, 30, 50]);
    assert.ok(!r.snapshot.collectDays.byCounterparty.some((c) => c.key === 'B'), '2건뿐인 거래처는 보이지 않는다');
    assert.equal(r.snapshot.collectDays.overall, Math.round((30 * 1e6 * 3 + 50 * 1e6 * 3 + 10 * 3e6 + 10 * 1e6) / 10e6));
    assert.ok(r.alerts.some((x) => x.kind === 'slowdown' && x.counterpartyKey === 'A' && x.recentDays === 50));
  });

  it('쏠림: 지난 3개월 매출 5건 이상일 때만, 1곳이 50%를 넘으면 분기 알림', () => {
    const few = analyzeCashFlow(base({ invoices: [inv('1', { writtenOn: '2026-11-01' })] }));
    assert.equal(few.snapshot.concentration.top1, null);
    const many = analyzeCashFlow(base({
      invoices: [
        inv('1', { writtenOn: '2026-09-05', total: 3_000_000 }), inv('2', { writtenOn: '2026-10-05', total: 3_000_000 }), inv('3', { writtenOn: '2026-11-05', total: 1_000_000 }),
        inv('4', { writtenOn: '2026-10-07', counterpartyKey: 'B', cpName: '비', total: 2_000_000 }), inv('5', { writtenOn: '2026-10-08', counterpartyKey: 'C', cpName: '씨', total: 1_000_000 }),
        inv('old', { writtenOn: '2026-08-31', counterpartyKey: 'D', total: 9_000_000 }),
      ],
    }));
    assert.deepEqual(many.snapshot.concentration.top1, { key: 'A', cpName: 'A상사', share: 0.7 });
    assert.equal(many.snapshot.concentration.top3Share, 1);
    assert.ok(many.alerts.some((x) => x.kind === 'concentration' && x.id === 'concentration:2026Q4'));
  });

  it('잔액 부족 알림: 잔액 + 들어올 돈 < 나갈 돈. 거래내역이 오래됐거나 잔액을 모르는 계좌가 있으면 내지 않는다', () => {
    const invoices = [inv('p1', { kind: 'purchase', dueOn: '2026-11-25', remaining: 6_000_000 }), inv('s1', { dueOn: '2026-11-20', remaining: 500_000 })];
    const r = analyzeCashFlow(base({ invoices }));
    assert.deepEqual(r.alerts.filter((x) => x.kind === 'shortfall'), [{ id: 'shortfall:2026-11-16', kind: 'shortfall', gap: 500_000 }]);
    const stale = analyzeCashFlow(base({ invoices, accounts: [acct({ ranges: [{ from: '2026-01-01', to: '2026-11-01' }], coverTo: '2026-11-01' })] }));
    assert.ok(!stale.alerts.some((x) => x.kind === 'shortfall'));
    const noBal = analyzeCashFlow(base({ invoices, accounts: [acct(), acct({ id: 'a2', balance: null, balanceDay: null })] }));
    assert.ok(!noBal.alerts.some((x) => x.kind === 'shortfall'));
  });

  it('모르는 입금이 그달 입금의 20%를 넘으면 알림(그달을 다 덮었을 때만)', () => {
    const txns = [tx('i1', '2026-11-03', 'in', 1_000_000, 'a', { settled: 1_000_000 }), tx('i2', '2026-11-04', 'in', 400_000, '모름')];
    assert.ok(analyzeCashFlow(base({ txns })).alerts.some((x) => x.kind === 'unknown_in' && x.share === 0.286));
    const part = analyzeCashFlow(base({ txns, accounts: [acct({ ranges: [{ from: '2026-11-03', to: '2026-11-15' }] })] }));
    assert.ok(!part.alerts.some((x) => x.kind === 'unknown_in'));
  });
});

describe('현금흐름 조회(엔진, 실제 DB)', () => {
  let dir: string;
  let db: Db;
  let pid: string;
  let svc: BankService;
  let acctId: string;
  const now = new Date('2026-11-16T01:00:00Z');
  const call = <T>(m: string, p: Record<string, unknown> = {}) => svc.handle(m, { profileId: pid, ...p }) as Promise<T>;
  const code = (p: Promise<unknown>, c: string) => assert.rejects(p, (e: Error & { code?: string }) => e.code === c, c);
  const me = syntheticBizNo(60);
  const approval = (i: number) => `20261001410000${String(10000000 + i).slice(-8)}00`.slice(0, 24);

  before(async () => {
    dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-cf-'));
    db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
    pid = new ProfileRepo(db).upsert({ kind: 'business', displayName: '하늘상회', bizNo: me, corpNo: null, repName: '김하늘', bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
    svc = new BankService(db, new ColumnCipher(new Uint8Array(randomBytes(32))), new Uint8Array(randomBytes(32)), { vaultDir: path.join(dir, 'vault'), files: new FileCipher(new Uint8Array(32)), now: () => now });
    await call('bank.consent', { version: '09-v1' });
    acctId = (await call<{ id: string }>('bank.addAccount', { bank: '국민', number: '123-45-678901' })).id;
  });
  after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('프로토콜: 새 조회·명령도 main 전용 은행 목록에 있다', () => {
    assert.ok((BANK_READ_QUERIES as readonly string[]).includes('db.query.bank.cashflow'));
    assert.ok((BANK_READ_QUERIES as readonly string[]).includes('db.query.bank.cashflowSeries'));
    assert.ok((BANK_COMMANDS as readonly string[]).includes('bank.categorize'));
  });

  it('거래내역·세금계산서·현금매출 → 그달 요약과 지금 모습. 통장 표시 원문은 결과에 없다', async () => {
    await call('bank.importInvoices', { rows: [
      { approvalNo: approval(1), writtenOn: '2026-11-02', supplierBizNo: me, buyerBizNo: syntheticBizNo(61), buyerName: '에이상사', total: 2_200_000 },
      { approvalNo: approval(2), writtenOn: '2026-11-03', supplierBizNo: syntheticBizNo(62), supplierName: '에스자재', buyerBizNo: me, total: 330_000 },
    ] });
    await call('bank.importTxns', { accountId: acctId, period: { from: '2026-11-01', to: '2026-11-15' }, rows: [
      { occurredAt: '2026-11-01 09:00', day: '2026-11-01', direction: 'in', amount: 1_000_000, balance: 1_000_000, payer: '김비밀', memo: null },
      { occurredAt: '2026-11-10 09:00', day: '2026-11-10', direction: 'out', amount: 180_000, balance: 820_000, payer: '국민연금공단', memo: '연금' },
      { occurredAt: '2026-11-11 09:00', day: '2026-11-11', direction: 'out', amount: 55_000, balance: 765_000, payer: '쿠팡', memo: null },
      { occurredAt: '2026-11-12 09:00', day: '2026-11-12', direction: 'out', amount: 66_000, balance: 699_000, payer: '쿠팡', memo: null },
    ] });
    db.prepare(`INSERT INTO cash_sales (profile_id, day, amount, entered_at) VALUES (?, '2026-11-05', 90000, '2026-11-05T10:00:00Z')`).run(pid);
    const r = await call<CashFlowResult>('db.query.bank.cashflow');
    assert.equal(r.month.month, '2026-11');
    assert.deepEqual(r.month.cash.out.by, { tax: 180_000, other: 121_000 });
    assert.equal(r.month.cash.in.total, 1_000_000);
    assert.deepEqual([r.month.accrual.salesInvoices, r.month.accrual.purchaseInvoices, r.month.accrual.cashSales], [2_200_000, 330_000, 90_000]);
    assert.equal(r.snapshot.balance.total, 699_000);
    assert.equal(r.snapshot.next30.payOut, 330_000);
    assert.ok(!JSON.stringify(r).includes('김비밀') && !JSON.stringify(r).includes('쿠팡'), '통장 표시 원문을 내지 않는다');
  });

  it('[갈래 정하기] + 기억: 같은 통장 표시는 다음부터 그 갈래, 되돌리기, 잘못된 값', async () => {
    const coupang = db.prepare(`SELECT id FROM bank_txns WHERE payer = '쿠팡' ORDER BY day`).pluck().all() as string[];
    const r = await call<{ seq: number; remembered: boolean }>('bank.categorize', { txnId: coupang[0], category: 'unrelated', remember: true });
    assert.equal(r.remembered, true);
    let cf = await call<CashFlowResult>('db.query.bank.cashflow');
    assert.deepEqual(cf.month.cash.out.by, { tax: 180_000 }, '두 줄 모두 분석에서 빠진다(한 줄은 규칙으로)');
    assert.equal(cf.month.cash.excluded, 121_000);
    await call('bank.undo', { seq: r.seq });
    cf = await call<CashFlowResult>('db.query.bank.cashflow');
    assert.equal(cf.month.cash.excluded, 0, '되돌리면 기억한 규칙도 사라져 두 줄이 다시 센다');
    assert.equal(db.prepare('SELECT count(*) FROM txn_category_rules').pluck().get(), 0);
    await code(call('bank.categorize', { txnId: coupang[0], category: 'loan' }), 'bad_category');
    await code(call('db.query.bank.cashflow', { month: '2026-13' }), 'bad_month');
    await code(call('db.query.bank.cashflow', { month: '2026-12' }), 'bad_month');
  });

  it('달마다 요약(기본 6개월, 오래된 달이 앞). 거래내역이 없는 달은 complete=false', async () => {
    const s = await call<{ months: CashFlowMonth[] }>('db.query.bank.cashflowSeries');
    assert.deepEqual(s.months.map((m) => m.month), ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11']);
    assert.deepEqual(s.months.map((m) => m.complete), [false, false, false, false, false, true]);
    await code(call('db.query.bank.cashflowSeries', { months: 13 }), 'bad_months');
  });

  it('월 리포트(ADR-068): 돈 흐름과 같은 숫자, 홈택스 자료를 받지 않은 칸은 확인 못 함, 겹쳐 받은 카드 내역은 한 번만', async () => {
    const run = (id: string) => db.prepare(`INSERT INTO runs (id, playbook_id, playbook_version, package_digest, profile_id, trigger, status, started_at, inputs_hash) VALUES (?, 'hometax.card.fetch', '1', 'd', ?, 'local', 'done', '2026-11-10T00:00:00Z', 'i')`).run(id, pid);
    // 사업용 카드는 다음 달 15일쯤 지난달 분이 다 들어온다. 11-16(한국)에 받은 10월은 덮고, 11월은 아직 모른다
    for (const [id, at] of [['card-1', '2026-11-15T15:30:00Z'], ['card-2', '2026-11-16T00:30:00Z']] as const) {
      run(id);
      db.prepare(`INSERT INTO card_fetches (run_id, profile_id, range_from, range_to, row_count, completed_at) VALUES (?, ?, '2026-10-01', '2026-11-16', 1, ?)`).run(id, pid, at);
      db.prepare(`INSERT INTO card_txns (id, profile_id, fetch_run_id, seq, used_on, merchant, amount, canceled) VALUES (?, ?, ?, 1, '2026-10-06', '문구점', 44000, 0)`).run(`${id}-t`, pid, id);
    }
    const oct = await call<CashFlowResult>('db.query.bank.cashflow', { month: '2026-10' });
    assert.equal(oct.month.accrual.card, 44_000, '두 번 받은 카드 내역을 두 번 세지 않는다');
    assert.equal((await call<ReportResult>('db.query.bank.report', { month: '2026-10', months: 1 })).purchase.card.amount, 44_000);
    let r = await call<ReportResult>('db.query.bank.report', { month: '2026-11', months: 1 });
    const cf = await call<CashFlowResult>('db.query.bank.cashflow', { month: '2026-11' });
    assert.equal(cf.month.accrual.card, null, '이번 달 카드 자료는 아직 홈택스에 다 들어오지 않았다');
    assert.equal(r.purchase.card.amount, cf.month.accrual.card);
    assert.equal(r.sales.invoices.amount, cf.month.accrual.salesInvoices);
    assert.equal(r.bank.in, cf.month.cash.in.total);
    assert.equal(r.bank.out, cf.month.cash.out.total);
    assert.equal(r.sales.cashReceipts.amount, null, '홈택스 현금영수증을 받지 않았으면 확인 못 함');
    // 홈택스 세금계산서 목록을 받은 적이 없으면 앱 발급분만 안다: 있으면 일부, 없으면 확인 못 함(2026-11-26 실기기, 앱 발급 6건만 매출 전체처럼 보임)
    assert.equal(cf.month.accrual.invoicesKnown.sale, false);
    assert.equal(r.sales.invoices.partial, r.sales.invoices.amount !== null);
    assert.equal(r.sales.total.partial, true);
    assert.ok(r.purchase.invoices.amount === null || r.purchase.invoices.partial);
    assert.ok(r.notes.some((n) => n.kind === 'hometax_stale' && n.lastAt === null));
    assert.deepEqual(r.series.map((m) => [m.month, m.inWindow]).slice(-2), [['2026-10', false], ['2026-11', true]]);

    db.prepare(`INSERT INTO hometax_syncs (id, profile_id, kind, range_from, range_to, row_count, trigger, finished_at) VALUES ('hs1', ?, 'cash_receipt_in', '2026-09-01', '2026-11-16', 1, 'unlock', '2026-11-16T00:00:00Z')`).run(pid);
    db.prepare(`INSERT INTO cash_receipts (id, profile_id, side, day, approval_no, amount, canceled, sync_id) VALUES ('cr1', ?, 'in', '2026-11-07', 'A1', 12000, 0, 'hs1'), ('cr2', ?, 'in', '2026-11-08', 'A2', 5000, 1, 'hs1')`).run(pid, pid);
    r = await call<ReportResult>('db.query.bank.report', { month: '2026-11', months: 3 });
    assert.deepEqual(r.sales.cashReceipts, { amount: 7_000, partial: false }, '취소거래는 그 금액만큼 빼고, 받은 구간이 기간을 덮는다');
    assert.ok(!r.notes.some((n) => n.kind === 'hometax_stale'), '오늘 받았으면 묵었다는 줄이 없다');
    assert.equal(r.series.length, 6);
    // 3개월은 달력 분기(대표 11-28): 11월을 고르면 4분기 10월부터 12월, 합계는 오늘이 든 달까지
    assert.equal(r.from, '2026-10-01');
    assert.equal(r.month, '2026-12');
    assert.equal((await call<ReportResult>('db.query.bank.report', { month: '2026-11', months: 3, rolling: true })).from, '2026-09-01', '폰 사본의 12달은 고른 달에서 끝나는 n개월');
    await code(call('db.query.bank.report', { months: 2 }), 'bad_months');
    await code(call('db.query.bank.report', { month: '2026-12' }), 'bad_month');
    assert.ok(!JSON.stringify(r).includes('김비밀') && !JSON.stringify(r).includes('쿠팡'), '통장 표시 원문을 내지 않는다');
  });

  it('홈택스 자동 받기(ADR-068 결정 6, 10): 받을 구간, 자연 키로 넣고 합치기, 실패는 덮음으로 치지 않는다', async () => {
    type Plan = { due: boolean; steps: Array<{ kind: string; from: string; to: string }> };
    type Sync = { rows: number; created: number; merged: number; skipped: number };
    assert.equal((await call<Plan>('db.query.bank.hometaxPlan')).due, false, '1시간 전에 받았고 앱을 켠 뒤 첫 풀기가 아니다');
    let plan = await call<Plan>('db.query.bank.hometaxPlan', { firstUnlock: true });
    assert.equal(plan.due, true);
    assert.deepEqual(plan.steps.filter((x) => x.kind === 'cash_receipt_in').map((x) => x.from), [
      '2025-11-01', '2025-12-01', '2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01', '2026-05-01', '2026-06-01', '2026-07-01', '2026-08-01', '2026-11-01',
    ], '받은 적 없는 달을 메우고, 오늘 받은 것은 어제까지 덮으니 이번 달을 다시');
    assert.deepEqual(plan.steps.findLast((x) => x.kind === 'cash_receipt_in'), { kind: 'cash_receipt_in', from: '2026-11-01', to: '2026-11-16' });
    assert.deepEqual(plan.steps.filter((x) => x.kind === 'sale_invoice').map((x) => [x.from, x.to]), [
      ['2025-11-01', '2026-01-31'], ['2026-02-01', '2026-04-30'], ['2026-05-01', '2026-07-31'], ['2026-08-01', '2026-10-31'], ['2026-11-01', '2026-11-16'],
    ], '처음이면 12개월 전 그 달 1일부터 3개월씩');
    assert.deepEqual(plan.steps.filter((x) => x.kind === 'card_sales').map((x) => [x.from, x.to]), [
      ['2025-10-01', '2025-12-31'], ['2026-01-01', '2026-03-31'], ['2026-04-01', '2026-06-30'], ['2026-07-01', '2026-09-30'], ['2026-10-01', '2026-11-16'],
    ], '카드 매출자료는 분기 단위');
    assert.equal(plan.steps.filter((x) => x.kind === 'business_card').length, 13, '사업용 카드는 달 단위, 2025-11부터');
    assert.deepEqual(plan.steps[0], { kind: 'partner_list', from: '2026-11-16', to: '2026-11-16' }, '거래처 목록은 기간 없이 맨 앞에 한 번');
    assert.equal(plan.steps.length, 5 + 5 + 11 + 13 + 5 + 13 + 1);

    const sync = (p: Record<string, unknown>) => call<Sync>('bank.hometaxSync', { trigger: 'unlock', from: '2026-08-17', to: '2026-11-16', ...p });
    const sale = { approvalNo: approval(31), writtenOn: '2026-11-09', supplierBizNo: me, buyerBizNo: syntheticBizNo(63), buyerName: '비상사', item: '컨설팅', supply: 1_000_000, tax: 100_000, total: 1_100_000 };
    const wrongList = { approvalNo: approval(32), writtenOn: '2026-11-09', supplierBizNo: syntheticBizNo(64), supplierName: '씨자재', buyerBizNo: me, total: 55_000 };
    const outside = { ...sale, approvalNo: approval(33), writtenOn: '2026-08-01' };
    const failed = db.prepare(`SELECT code FROM hometax_syncs WHERE kind = 'sale_invoice' ORDER BY finished_at DESC, rowid DESC LIMIT 1`).pluck();
    assert.equal((await sync({ kind: 'sale_invoice', rows: [sale, wrongList] })).created, 0);
    assert.equal(failed.get(), 'report.not_mine', '매출 목록에 내가 공급받는자인 줄이 있으면 구간 전체를 넣지 않는다(ADR-072 결정 2)');
    assert.equal((await sync({ kind: 'sale_invoice', rows: [sale, outside] })).created, 0);
    assert.equal(failed.get(), 'report.row_unusable', '받은 구간 밖 줄이 섞이면 구간 전체를 넣지 않는다');
    const first = await sync({ kind: 'sale_invoice', rows: [sale] });
    assert.deepEqual([first.rows, first.created, first.merged, first.skipped], [1, 1, 0, 0]);
    const again = await sync({ kind: 'sale_invoice', rows: [{ ...sale, item: '자문' }] });
    assert.deepEqual([again.created, again.merged], [0, 1], '두 번 받아도 늘지 않는다');
    assert.equal(db.prepare('SELECT count(*) FROM receivables WHERE approval_no = ?').pluck().get(approval(31)), 1);

    const cr = (no: string, amount: number) => ({ approvalNo: no, day: '2026-11-10', amount, supply: Math.round(amount / 1.1), tax: amount - Math.round(amount / 1.1), cpBizNo: syntheticBizNo(65), cpName: '문구점' });
    assert.equal((await sync({ kind: 'cash_receipt_out', rows: [cr('B000001', 22_000), cr('x', 5_000)] })).created, 0);
    assert.equal(db.prepare(`SELECT code FROM hometax_syncs WHERE kind = 'cash_receipt_out' ORDER BY finished_at DESC, rowid DESC LIMIT 1`).pluck().get(), 'report.row_unusable', '읽을 수 없는 줄이 섞이면 그 줄만 빼지 않고 구간 전체를 넣지 않는다');
    assert.equal((await sync({ kind: 'cash_receipt_out', rows: [cr('B000001', 22_000), { ...cr('B000003', 12_000), amount: '12,000' }] })).created, 0, '금액이 숫자가 아닌 줄도 그 줄만 빼지 않는다');
    assert.equal((await sync({ kind: 'cash_receipt_out', rows: [cr('B000009', 200_000_000_000)] })).created, 1, '1,000억이 넘어도 장부 한도 안의 금액은 받는다');
    assert.deepEqual(await sync({ kind: 'cash_receipt_out', rows: [cr('B000001', 22_000), cr('B000002', 11_000)] }).then((x) => [x.created, x.merged, x.skipped]), [2, 0, 0]);
    assert.deepEqual(await sync({ kind: 'cash_receipt_out', rows: [cr('B000001', 33_000)] }).then((x) => [x.created, x.merged]), [0, 1]);
    assert.deepEqual(await sync({ kind: 'cash_receipt_out', rows: [{ ...cr('B000001', 7_000), day: '2026-11-11' }] }).then((x) => [x.created, x.merged]), [1, 0], '승인번호가 같아도 날짜가 다르면 다른 영수증이다');
    assert.equal(db.prepare(`SELECT sum(amount) FROM cash_receipts WHERE side = 'out' AND approval_no = 'B000001'`).pluck().get(), 40_000);
    assert.deepEqual(await sync({ kind: 'card_sales', rows: [{ month: '2026-11', issuer: '신한', count: 3, amount: 150_000 }, { month: '2026-07', issuer: '신한', count: 1, amount: 1 }] }).then((x) => [x.created, x.skipped]), [1, 1], '받은 구간 밖의 달은 넣지 않는다');
    const r = await call<ReportResult>('db.query.bank.report', { month: '2026-11', months: 1 });
    assert.equal(r.sales.cardSales.amount, 150_000);
    assert.equal(r.sales.invoices.amount, 2_200_000 + 1_100_000);
    assert.equal(r.sales.invoices.partial, false, '11월 목록을 어제까지 덮어 받았으니 세금계산서 매출은 다 안다');
    assert.equal(r.purchase.invoices.amount === null || r.purchase.invoices.partial, true, '매입 목록은 받지 않았다');

    await sync({ kind: 'purchase_invoice', code: 'hometax.busy' });
    plan = await call<Plan>('db.query.bank.hometaxPlan', { firstUnlock: true });
    assert.equal(plan.steps.filter((x) => x.kind === 'purchase_invoice').length, 5, '실패한 받기는 덮음으로 치지 않아 다음에 같은 구간을 받는다');
    assert.deepEqual(plan.steps.filter((x) => x.kind === 'sale_invoice').map((x) => x.from), ['2025-11-01', '2026-02-01', '2026-05-01', '2026-08-01', '2026-11-01'], '받은 구간 앞의 빈 곳을 받고, 이번 달 세금계산서는 늦게 발급될 수 있어 달 처음부터 다시 받는다');

    db.prepare(`INSERT INTO runs (id, playbook_id, playbook_version, package_digest, profile_id, trigger, status, started_at, inputs_hash) VALUES ('sync-1', 'hometax.report.sync', '1', 'd', ?, 'local', 'done', '2026-11-16T00:30:00Z', 'i')`).run(pid);
    const card = (usedOn: string, amount: number) => ({ usedOn, merchant: '문구점', merchantBizNo: syntheticBizNo(66), cardLast4: '1234', approvalNo: '30001', amount, supplyAmount: null, vatAmount: null });
    const bc = await sync({ kind: 'business_card', runId: 'sync-1', from: '2026-11-01', rows: [card('2026-11-06', 50_000), card('2026-10-30', 1)] });
    assert.deepEqual([bc.created, bc.skipped], [1, 1]);
    assert.deepEqual(db.prepare(`SELECT fetch_run_id AS run, amount FROM card_txns WHERE used_on BETWEEN '2026-11-01' AND '2026-11-16'`).all(), [{ run: 'sync-1', amount: 50_000 }], '받은 구간의 줄을 새 회차로 바꾼다');
    assert.equal((await call<CashFlowResult>('db.query.bank.cashflow', { month: '2026-11' })).month.accrual.card, null, '이번 달 카드는 다음 달 15일쯤까지 모른다');
    await call('bank.importInvoices', { rows: [{ approvalNo: approval(39), writtenOn: '2026-11-05', supplierBizNo: syntheticBizNo(66), supplierName: '문구점', buyerBizNo: me, total: 50_000, receipt: '청구' }] });
    const paid = (await call<{ payables: { paid: Array<{ total: number; via: string | null }> } }>('db.query.bank.overview')).payables.paid;
    assert.deepEqual(paid.map((v) => [v.total, v.via]), [[50_000, 'card']], '사업용 카드로 낸 매입은 낼 돈에 남지 않는다(리포트 카드 합계에서 빼는 짝과 같다)');
    await code(sync({ kind: 'business_card', runId: 'sync-1', rows: [] }), 'already_synced');
    await code(sync({ kind: 'business_card', runId: 'nope', rows: [] }), 'bad_run');
    await code(sync({ kind: 'unknown', rows: [] }), 'bad_kind');
    await code(sync({ kind: 'sale_invoice', to: '2026-11-17', rows: [] }), 'bad_range');
    await code(sync({ kind: 'sale_invoice', trigger: 'daemon', rows: [] }), 'bad_trigger');
    await code(sync({ kind: 'sale_invoice', code: 'Bad Code' }), 'bad_code');
  });

  it('받는 곳(엔진 report_sync → 장부): 사업용 카드는 실행마다 모아 한 번, 가운데 달을 못 받으면 그 앞까지만', async () => {
    db.prepare(`INSERT INTO runs (id, playbook_id, playbook_version, package_digest, profile_id, trigger, status, started_at, inputs_hash) VALUES ('sync-2', 'hometax.report.sync', '1', 'd', ?, 'local', 'done', '2026-11-16T00:40:00Z', 'i')`).run(pid);
    const calls: string[] = [];
    const bank = { handle: (m: string, p: Record<string, unknown>) => (calls.push(`${String(p.kind)} ${String(p.from)} ${String(p.to)} ${p.code ? String(p.code) : `${(p.rows as unknown[]).length}줄`}`), svc.handle(m, p)) };
    const sink = hometaxReportSink({ bank, profileId: () => pid, triggerOf: (id) => (id === 'sync-2' ? 'human' : null) });
    const card = (usedOn: string, amount: number) => ({ usedOn, merchant: '꽃집', merchantBizNo: syntheticBizNo(67), cardLast4: '5678', approvalNo: `4${usedOn.slice(5, 7)}`, amount, supplyAmount: null, vatAmount: null });
    await sink.put('sync-2', { kind: 'business_card', from: '2026-08-01', to: '2026-08-31', rows: [card('2026-08-12', 30_000)] });
    await sink.put('sync-2', { kind: 'business_card', from: '2026-09-01', to: '2026-09-30', rows: [card('2026-09-12', 40_000)] });
    await sink.put('sync-2', { kind: 'business_card', from: '2026-10-01', to: '2026-10-31', code: 'report.period_not_set' });
    await sink.put('sync-2', { kind: 'business_card', from: '2026-11-01', to: '2026-11-16', rows: [card('2026-11-12', 50_000)] });
    await sink.put('sync-2', { kind: 'cash_receipt_in', from: '2026-11-01', to: '2026-11-16', rows: [] });
    assert.deepEqual(calls, ['business_card 2026-10-01 2026-10-31 report.period_not_set', 'cash_receipt_in 2026-11-01 2026-11-16 0줄'], '카드 달은 실패만 바로 남기고 받은 달은 모은다');
    await sink.done!('sync-2');
    assert.equal(calls.at(-1), 'business_card 2026-08-01 2026-09-30 2줄', '10월을 못 받아 9월까지만 넣는다. 11월은 다음 받기에서 다시');
    assert.deepEqual(db.prepare(`SELECT fetch_run_id AS run, used_on AS day, amount FROM card_txns WHERE fetch_run_id = 'sync-2' ORDER BY used_on`).all(), [{ run: 'sync-2', day: '2026-08-12', amount: 30_000 }, { run: 'sync-2', day: '2026-09-12', amount: 40_000 }]);
    assert.deepEqual(db.prepare(`SELECT DISTINCT trigger FROM hometax_syncs WHERE finished_at = ?`).pluck().all(now.toISOString()).includes('human'), true, '누가 시작했는지 남긴다');
    await sink.done!('sync-2');
    assert.equal(calls.length, 3, 'done은 한 번만 넣는다');
    await assert.rejects(Promise.resolve().then(() => sink.put('other', { kind: 'sale_invoice', from: '2026-11-01', to: '2026-11-16', rows: [] })), /report.no_context/, '누가 시작했는지 모르는 실행은 넣지 않는다');
  });
  it('앱 밖 매출(대화 발급 기록): 앱 실행으로 낸 줄은 빼고 홈택스에서 직접 낸 줄만, 새것부터, 거래처로 거른다', async () => {
    const cpB = new CounterpartyRepo(db).create({ name: '비상사', bizNo: syntheticBizNo(68), email: null }).id;
    await call('bank.importInvoices', { rows: [
      { approvalNo: approval(31), writtenOn: '2026-11-04', supplierBizNo: me, buyerBizNo: syntheticBizNo(61), buyerName: '에이상사', total: 330_000 },
      { approvalNo: approval(32), writtenOn: '2026-11-06', supplierBizNo: me, buyerBizNo: syntheticBizNo(68), buyerName: '비상사', total: 440_000 },
    ] });
    db.prepare(`UPDATE receivables SET run_id = 'run-app' WHERE approval_no = ?`).run(approval(31));
    const all = await call<{ rows: OutsideSale[]; complete: boolean }>('db.query.bank.outsideSales');
    assert.deepEqual(all.rows.map((r) => [r.writtenOn, r.counterparty, r.total]), [['2026-11-06', '비상사', 440_000], ['2026-11-02', '에이상사', 2_200_000]]);
    assert.equal(all.complete, true);
    const b = await call<{ rows: OutsideSale[] }>('db.query.bank.outsideSales', { counterpartyId: cpB });
    assert.deepEqual(b.rows.map((r) => [r.counterpartyId, r.total]), [[cpB, 440_000]]);
    assert.ok((BANK_READ_QUERIES as readonly string[]).includes('db.query.bank.outsideSales'));
    const sold = svc.soldOutside(pid);
    const linked = all.rows.flatMap((r) => (r.counterpartyId ? [r.counterpartyId] : []));
    assert.deepEqual([...sold.ids].sort(), [...new Set(linked)].sort(), '거래처에 이어진 줄은 그 거래처 ID로');
    assert.deepEqual([...sold.names].sort(), [...new Set(all.rows.flatMap((r) => (r.counterpartyId ? [] : [r.counterparty!])))].sort(), '이어지지 않은 줄은 적힌 상호로');
    assert.ok(sold.ids.has(cpB) && !sold.names.has('비상사'));
    assert.throws(() => svc.soldOutside('nope'), /profile_not_found/);
  });

  it('앱 밖 매출에는 승인번호와, 홈택스에서 직접 낸 수정분으로 본 수정 상태가 붙는다', async () => {
    const biz = syntheticBizNo(69);
    const cp = new CounterpartyRepo(db).create({ name: '한국상사', bizNo: biz, email: null }).id;
    const row = (n: number, supply: number | null, amendOf?: number) => ({ approvalNo: approval(n), writtenOn: '2026-11-07', supplierBizNo: me, buyerBizNo: biz, buyerName: '한국상사', supply, tax: supply === null ? null : supply / 10, total: supply === null ? -11_000 : supply + supply / 10, ...(amendOf ? { amendOf: approval(amendOf) } : {}) });
    await call('bank.importInvoices', { rows: [
      row(41, 100_000), row(42, 200_000), row(43, -200_000, 42), row(44, 300_000), row(45, -300_000, 44), row(46, 250_000, 44), row(47, 400_000), row(48, -50_000, 47), row(49, 500_000), row(50, null, 49),
      row(51, 600_000), row(52, 100_000, 51), row(53, -30_000, 52), row(54, 700_000), row(55, 100_000, 54), row(56, -800_000, 55),
    ] });
    const { rows } = await call<{ rows: OutsideSale[] }>('db.query.bank.outsideSales', { counterpartyId: cp });
    const no = (n: number) => portalApprovalNo(approval(n));
    const of = (n: number) => rows.find((r) => r.approvalNo === no(n))!;
    const adjusted = { supply: 0, tax: 0 };
    assert.equal(of(41).amend, null);
    assert.deepEqual(of(42).amend, { cancelled: true, replaced: false, unconfirmed: false, adjusted });
    assert.deepEqual(of(44).amend, { cancelled: false, replaced: true, unconfirmed: false, adjusted });
    assert.deepEqual(of(47).amend, { cancelled: false, replaced: false, unconfirmed: false, adjusted: { supply: -50_000, tax: -5_000 } });
    assert.deepEqual([of(51).amend?.adjusted, of(54).amend?.cancelled], [{ supply: 70_000, tax: 7_000 }, true], '올린 뒤 그 장을 고치거나 취소해도 당초 계산서에 모인다');
    assert.equal(of(49).amend?.unconfirmed, true, '금액을 모르는 수정분이 있으면 아는 척하지 않는다');
    assert.deepEqual([of(46).amendOf, of(42).supply, of(42).tax], [no(44), 200_000, 20_000]);
  });
});

describe('카드로 낸 매입과 다음 달 이체', () => {
  it('10월은 카드, 11월과 12월은 이체로 낸 매입처: 카드 자료가 이체보다 늦게 와도 이체는 제 달 계산서를 닫고 낼 돈에 남지 않는다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sax-card-wire-'));
    const db = openDatabase(path.join(dir, 'a.db'), new Uint8Array(randomBytes(32)));
    const [me, shop] = [syntheticBizNo(70), syntheticBizNo(62)];
    const pid = new ProfileRepo(db).upsert({ kind: 'business', displayName: '나', bizNo: me, corpNo: null, repName: '김', bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
    const svc = new BankService(db, new ColumnCipher(new Uint8Array(randomBytes(32))), new Uint8Array(randomBytes(32)), { vaultDir: path.join(dir, 'v'), files: new FileCipher(new Uint8Array(randomBytes(32))), now: () => new Date('2027-01-20T01:00:00Z') });
    const call = <T>(m: string, p: Record<string, unknown> = {}) => svc.handle(m, { profileId: pid, ...p }) as Promise<T>;
    await call('bank.consent', { version: '09-v1' });
    const { id: accountId } = await call<{ id: string }>('bank.addAccount', { bank: '국민', number: '123456-01-987654' });
    const months = ['2026-10', '2026-11', '2026-12'];
    await call('bank.importInvoices', { rows: months.map((ym, i) => ({ approvalNo: `20261001410000${10000001 + i}00`, writtenOn: `${ym}-10`, supplierBizNo: shop, supplierName: '가온자재', buyerBizNo: me, total: 330_000, receipt: '청구' })) });
    await call('bank.importTxns', { accountId, period: { from: '2026-10-01', to: '2027-01-19' }, rows: ['2026-12-11', '2026-11-11'].map((day, i) => ({ occurredAt: `${day} 10:00`, day, direction: 'out', amount: 330_000, balance: 1_000_000 + 330_000 * i, payer: '가온자재', memo: null })) });
    const books = async () => (await call<{ payables: { unpaid: Array<{ writtenOn: string }> } }>('db.query.bank.overview')).payables.unpaid.map((v) => v.writtenOn);
    assert.deepEqual(await books(), ['2026-12-10']);
    db.prepare(`INSERT INTO runs (id, playbook_id, playbook_version, package_digest, profile_id, trigger, status, started_at, inputs_hash) VALUES ('card', 'hometax.report.sync', '1', 'd', ?, 'local', 'done', '2027-01-20T00:30:00Z', 'i')`).run(pid);
    await call('bank.hometaxSync', { kind: 'business_card', trigger: 'unlock', runId: 'card', from: '2026-10-01', to: '2026-12-31', rows: [{ usedOn: '2026-10-10', merchant: '가온자재', merchantBizNo: shop, cardLast4: '1234', approvalNo: '30001', amount: 330_000, supplyAmount: null, vatAmount: null }] });
    assert.deepEqual(await books(), []);
    const closed = db.prepare('SELECT r.written_on, t.day FROM receivable_allocs a JOIN receivables r ON r.id = a.receivable_id JOIN bank_txns t ON t.id = a.txn_id WHERE a.removed_at IS NULL ORDER BY t.day').raw().all();
    assert.deepEqual(closed, [['2026-11-10', '2026-11-11'], ['2026-12-10', '2026-12-11']]);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('월 리포트(ADR-068, 순수 함수)', () => {
  const RECEIVED = (['sale_invoice', 'purchase_invoice'] as const).map((kind) => ({ kind, from: '2025-12-01', to: '2026-11-15' }));
  it('수정세금계산서로 0 아래가 된 거래처: 비율은 0 위 금액끼리 나눠 0~100%이고, 0 아래가 된 달과 마이너스 통장 잔액은 report.v4 폰 사본에 부호 그대로 싣는다', async () => {
    const input = {
      ...base({
        accounts: [acct({ balance: -1_200_000 })],
        invoices: [
          inv('a', { writtenOn: '2026-11-03', total: 1_100_000 }),
          inv('c', { writtenOn: '2026-11-04', total: 2_200_000, counterpartyKey: 'C', cpName: 'C테크' }),
          inv('b', { writtenOn: '2026-11-10', total: -4_400_000, remaining: 0, counterpartyKey: 'B', cpName: 'B물산' }),
        ],
        hometax: RECEIVED,
      }),
      hometaxLastAt: '2026-11-15T22:00:00Z',
    };
    const one = analyzeReport(input, '2026-11', 1);
    assert.deepEqual(one.partners.sale.top.map((p) => [p.name, p.amount, p.share]), [['C테크', 2_200_000, 0.667], ['A상사', 1_100_000, 0.333], ['B물산', -4_400_000, 0]], '합계가 0 아래여도 0 위 거래처의 몫은 보인다');
    assert.equal(one.partners.sale.total, -1_100_000);
    assert.equal(one.series.at(-1)!.sales.invoices.amount, -1_100_000);
    assert.equal(analyzeReport(input, '2026-11', 1, 1).partners.sale.rest!.share, 0.333, '묶인 줄도 같은 기준');
    const { copyReport } = await import('../apps/desktop/src/phone-copy.ts');
    const { decodeEnvelope, encodeEnvelope, makeEnvelope, ulid } = await import('@sax/remote');
    const byWindow = new Map(([1, 3, 6, 12] as const).map((w) => [w, analyzeReport(input, '2026-11', w)] as const));
    const v4 = copyReport(byWindow, null, true, true, null, true)!;
    const w1 = v4.windows.find((w) => w.months === 1)!;
    assert.deepEqual(w1.ps.rows.map((r) => [r.name, r.a, r.pct]), [['C테크', 2_200_000, 67], ['A상사', 1_100_000, 33], ['B물산', -4_400_000, 0]]);
    assert.equal(w1.ps.total, -1_100_000);
    assert.equal(v4.months.at(-1)!.sales.inv.a, -1_100_000);
    assert.equal(v4.balances[0]!.a, -1_200_000);
    const env = makeEnvelope('phone.copy', { asOf: 1, counterparties: [], report: v4 }, { pairId: ulid(), from: 'desktop', seq: 1 });
    assert.deepEqual(decodeEnvelope(encodeEnvelope(env))?.body, env.body);
    const v3 = copyReport(byWindow, null, true, true)!;
    assert.equal(v3.months.at(-1)!.sales.inv.a, null, '그 앞 폰은 0 아래를 받지 못해 확인 못 함');
    assert.equal(v3.balances[0]!.a, null);
  });

  it('report.v6 폰 사본의 앞 기간: PC가 비교하는 값이면 비교할 수 있다고 싣고, 이번 달 카드가 아직 없어 PC가 앞 기간에서 카드를 빼고 비교하면 p가 true다', async () => {
    const { copyReport } = await import('../apps/desktop/src/phone-copy.ts');
    const all = [{ from: '2026-01-01', to: '2026-12-31' }];
    const input = {
      ...base({
        today: '2026-11-16', accounts: [], cardRanges: all, cardTxns: [{ day: '2026-10-08', amount: 300_000 }],
        invoices: [inv('p', { kind: 'purchase', writtenOn: '2026-10-06', total: 700_000 }), inv('q', { kind: 'purchase', writtenOn: '2026-11-06', total: 770_000 }), inv('a', { writtenOn: '2026-10-05', total: 1_000_000 }), inv('b', { writtenOn: '2026-10-28', total: 5_000_000 }), inv('c', { writtenOn: '2026-11-05', total: 1_100_000 })],
      }),
      hometax: (['sale_invoice', 'purchase_invoice', 'cash_receipt_in', 'cash_receipt_out', 'card_sales'] as const).map((kind) => ({ kind, ...all[0]! })),
      hometaxLastAt: '2026-11-15T22:00:00Z',
    };
    const one = analyzeReport(input, '2026-11', 1);
    assert.deepEqual([one.prev.comparable, one.prev.cardless, one.change.sales?.diff, one.prev.purchase, one.change.purchase], [{ sales: true, purchase: true }, { sales: false, purchase: true }, 100_000, { amount: 700_000, partial: false }, { diff: 70_000, pct: 10 }], '10월 사업용 카드는 다 왔고 11월은 아직이라 매입은 카드를 빼고 비교한다');
    const w1 = copyReport(new Map([[1, one]]), null, true, true, analyzeReport(input, '2026-11', 12), true, true, true)!.windows.find((w) => w.months === 1)!;
    assert.deepEqual(w1.prev, { s: { a: 1_000_000, p: false }, p: { a: 700_000, p: true }, sd: { from: '2026-10-01', to: '2026-10-16' } });
  });
  it('내 다른 계좌로 보낸 돈: report.v7 폰 사본의 달 값 합이 PC 통장 카드와 같고, 받은 돈이 많은 달은 음수, 0인 달과 report.v6 폰에는 칸이 없다', async () => {
    const input = {
      ...base({
        txns: [
          tx('1', '2026-09-10', 'in', 100_000, '모름'),
          tx('2', '2026-10-10', 'in', 300_000, '내 계좌', { counterOwn: true }),
          tx('3', '2026-11-03', 'out', 1_000_000, '내 계좌', { counterOwn: true }),
          tx('4', '2026-11-04', 'in', 200_000, '내 계좌', { counterOwn: true }),
        ],
      }),
      hometaxLastAt: '2026-11-15T22:00:00Z',
    };
    const { copyReport } = await import('../apps/desktop/src/phone-copy.ts');
    const { decodeEnvelope, encodeEnvelope, makeEnvelope, ulid } = await import('@sax/remote');
    const byWindow = new Map(([1, 3, 6, 12] as const).map((w) => [w, analyzeReport(input, '2026-11', w)] as const));
    const v7 = copyReport(byWindow, null, true, true, null, true, true, true, true)!;
    assert.deepEqual(v7.months.slice(-3).map((m) => m.bank?.own), [undefined, -300_000, 800_000]);
    assert.equal(v7.months.reduce((s, m) => s + (m.bank?.own ?? 0), 0), byWindow.get(12)!.bank.ownOut);
    assert.deepEqual([v7.months.at(-1)!.bank!.in, v7.months.at(-1)!.bank!.out], [0, 0], '들어온 돈과 나간 돈에는 들지 않는다');
    const env = makeEnvelope('phone.copy', { asOf: 1, counterparties: [], report: v7 }, { pairId: ulid(), from: 'desktop', seq: 1 });
    assert.deepEqual(decodeEnvelope(encodeEnvelope(env))?.body, env.body);
    const v6 = copyReport(byWindow, null, true, true, null, true, true, true)!;
    assert.ok(v6.months.every((m) => !m.bank || !('own' in m.bank)));
    assert.deepEqual(v6.months.map((m) => m.bank?.in), v7.months.map((m) => m.bank?.in));
  });

  it('기간 합은 달마다 합과 같고, 거래처와 품목은 금액 큰 순, 앱 발급과 앱 밖 발급을 나눈다, 받을 돈에서 뺀 건은 매출에 들고 남은 돈에는 없다(F8)', async () => {
    const input = {
      ...base({
        txns: [tx('1', '2026-10-03', 'in', 300_000, '모름'), tx('2', '2026-11-03', 'in', 200_000, '모름'), tx('3', '2026-11-04', 'out', 50_000, '국세')],
        invoices: [
          inv('a', { writtenOn: '2026-10-02', total: 1_100_000, remaining: 0, state: 'settled', settledOn: '2026-11-01', item: '유지보수 외 1건', fromLedger: true }),
          inv('b', { writtenOn: '2026-11-02', total: 550_000, remaining: 550_000, item: '유지보수', fromLedger: false }),
          inv('c', { writtenOn: '2026-11-05', total: 330_000, remaining: 330_000, counterpartyKey: 'B', cpName: 'B물산', item: null, fromLedger: true }),
          inv('d', { writtenOn: '2026-11-06', total: 220_000, kind: 'purchase', counterpartyKey: 'S', cpName: 'S자재', item: '자재' }),
          inv('x', { writtenOn: '2026-11-07', total: 999_000, state: 'excluded' }),
        ],
        hometax: RECEIVED,
      }),
      hometaxLastAt: '2026-11-15T22:00:00Z',
    };
    const one = analyzeReport(input, '2026-11', 1);
    const three = analyzeReport(input, '2026-11', 3);
    const oct = analyzeCashFlow({ ...input, month: '2026-10' }).month;
    const nov = analyzeCashFlow({ ...input, month: '2026-11' }).month;
    assert.equal(one.sales.invoices.amount, nov.accrual.salesInvoices);
    assert.equal(three.sales.invoices.amount, oct.accrual.salesInvoices + nov.accrual.salesInvoices);
    assert.equal(three.bank.in, oct.cash.in.total + nov.cash.in.total);
    assert.equal(three.bank.net, three.bank.in - three.bank.out);
    assert.deepEqual(three.partners.sale.top.map((p) => [p.name, p.count, p.amount, p.remaining]), [['A상사', 3, 2_649_000, 550_000], ['B물산', 1, 330_000, 330_000]]);
    assert.deepEqual(three.partners.sale.split, { ledger: { count: 2, amount: 1_430_000 }, outside: { count: 2, amount: 1_549_000 } });
    assert.deepEqual(three.items.sale.top.map((p) => [p.name, p.count, p.amount]), [['유지보수', 2, 1_650_000], [null, 2, 1_329_000]]);
    assert.deepEqual(one.partners.purchase.top.map((p) => p.name), ['S자재']);
    assert.equal(one.bankLines.out.tax?.amount, 50_000);
    assert.equal(one.bankLines.in.other?.count, 1);
    assert.equal(three.series.filter((m) => m.inWindow).length, 3);
    assert.equal(analyzeReport(input, '2026-11', 12).series.length, 12);
    // 왜 늘었을까: 앞 3개월(6월부터 8월)에는 매출이 없어 이 기간 거래처와 품목이 모두 늘어난 쪽이다
    assert.ok(three.why.length > 0 && three.why.every((x) => x.delta > 0));
    assert.deepEqual(three.why.filter((x) => x.kind === 'partner').map((x) => x.delta), [...three.partners.sale.top.map((p) => p.amount)].sort((a, b) => b - a).slice(0, three.why.filter((x) => x.kind === 'partner').length));
    assert.ok(!one.notes.some((n) => n.kind === 'hometax_stale'), '하루 안에 받았으면 묵지 않았다');
    assert.equal(itemKey('  자재  납품 외 3건 '), '자재 납품');
    assert.equal(itemKey(' '), null);
    // 통장 갈래 목록은 리포트 숫자와 같은 줄로 이룬다(목록 합 = 갈래 금액)
    for (const [side, cat] of [['out', 'tax'], ['in', 'other']] as const) {
      const rows = reportLines(input, '2026-11', 1, side, cat);
      assert.equal(rows.reduce((a, r) => a + r.amount, 0), one.bankLines[side][cat]?.amount);
      assert.equal(rows.length, one.bankLines[side][cat]?.count);
    }
    // 전체 보기는 위 10곳 묶음과 같은 합계다
    const all = analyzeReport(input, '2026-11', 3, Infinity);
    assert.equal(all.partners.sale.rest, null);
    assert.equal(all.partners.sale.top.reduce((a, r) => a + r.amount, 0), three.partners.sale.total);
    assert.deepEqual(one.through, { bank: '2026-11-15', hometax: '2026-11-16' });
    // 거래처 줄은 기간과 상관없이 같은 12달의 달마다 금액과, 다 받은 계산서의 받기까지 날수를 싣는다(폰 거래처 시트)
    const a1 = one.partners.sale.top.find((p) => p.key === 'A')!;
    const a3 = three.partners.sale.top.find((p) => p.key === 'A')!;
    assert.deepEqual(a1.monthly, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1_100_000, 1_549_000]);
    assert.deepEqual(a3.monthly, a1.monthly);
    assert.equal(a3.days, 30);
    assert.equal(three.partners.sale.top.find((p) => p.key === 'B')!.days, null, '다 받은 것이 없으면 모른다(0일이 아니다)');
    assert.equal(three.items.sale.top[0]!.monthly, undefined, '품목 줄에는 싣지 않는다');
    // 폰 사본: 거래처의 12달과 날수는 기간 넷에서 한 번씩만 싣고 줄은 칸 번호로 가리킨다. 봉투 검증을 통과해 한 프레임에 실린다
    const { copyReport } = await import('../apps/desktop/src/phone-copy.ts');
    const { decodeEnvelope, encodeEnvelope, makeEnvelope, ulid } = await import('@sax/remote');
    const copy = copyReport(new Map(([1, 3, 6, 12] as const).map((w) => [w, analyzeReport(input, '2026-11', w)] as const)), { name: ' 가나상사 ', bizNo: '1234567890' })!;
    // 폰 PDF 머리: 사업장 이름과 번호(번호는 하이픈 모양으로), 잔액 줄은 읽은 날
    assert.deepEqual(copy.biz, { name: '가나상사', bizNo: '123-45-67890' });
    assert.deepEqual(copy.balances.map((b) => b.d ?? null), one.balance.accounts.filter((a) => /^\d{4}$/.test(a.last4)).map((a) => a.day));
    assert.equal(copyReport(new Map([[12, analyzeReport(input, '2026-11', 12)]]), null)!.biz, undefined, '이름이 없으면 싣지 않는다');
    assert.deepEqual(copy.pm, [{ m: a1.monthly, d: 30 }, { m: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 330_000], d: null }, { m: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 220_000], d: null }]);
    for (const w of copy.windows) {
      for (const r of w.ps.rows) assert.deepEqual(copy.pm![r.i!]!.m.at(-1), r.name === 'A상사' ? 1_549_000 : 330_000);
      assert.ok(w.is.rows.every((r) => r.i === undefined));
    }
    const env = makeEnvelope('phone.copy', { asOf: 1, counterparties: [], report: copy }, { pairId: ulid(), from: 'desktop', seq: 1 });
    assert.deepEqual(decodeEnvelope(encodeEnvelope(env))?.body, env.body);
    // 큰 사업장: 한 달 매출 2,060억은 report.v3 폰에 그대로, 그 앞 폰에는 확인 못 함(null)이다. 0으로 바꾸지 않는다
    const big = new Map(([1, 3, 6, 12] as const).map((w) => {
      const r = structuredClone(analyzeReport(input, '2026-11', w));
      r.series.at(-1)!.sales.invoices.amount = 206_074_894_089;
      r.partners.sale.total = 206_074_894_089;
      return [w, r] as const;
    }));
    const v3 = copyReport(big, null, true, true)!;
    assert.equal(v3.months.at(-1)!.sales.inv.a, 206_074_894_089);
    assert.equal(v3.windows[0]!.ps.total, 206_074_894_089);
    const bigEnv = makeEnvelope('phone.copy', { asOf: 1, counterparties: [], report: v3 }, { pairId: ulid(), from: 'desktop', seq: 1 });
    assert.deepEqual(decodeEnvelope(encodeEnvelope(bigEnv))?.body, bigEnv.body);
    const old = copyReport(big, null, true)!;
    assert.equal(old.months.at(-1)!.sales.inv.a, null);
    // report.v3: 작년 같은 달(받은 적 없으면 null)과 왜 늘었을까 줄을 싣고, 앞 폰에는 싣지 않는다
    assert.deepEqual(v3.months.at(-1)!.ly, { s: { a: null, p: false }, p: { a: null, p: false } });
    assert.ok(Array.isArray(v3.windows[0]!.why));
    assert.equal(old.months.at(-1)!.ly, undefined);
    assert.deepEqual(old.windows, [], '그 앞 폰이 받지 못하는 순위 금액은 0이 아니라 그 기간 순위를 싣지 않는다');
    assert.equal(copy.windows[0]!.why, undefined);
    const v4 = copyReport(new Map(([1, 3, 6, 12] as const).map((w) => [w, analyzeReport(input, '2026-11', w)] as const)), null, true, true, null, true)!;
    assert.deepEqual(v4.months.slice(-3).map((m) => m.arr), [undefined, { cs: '2027-01-18' }, { cs: '2027-01-18', bc: '2026-12-16' }], '카드 매출은 분기 끝 + 17일, 사업용 카드는 다음 달 16일(ADR-072)');
    assert.equal(analyzeReport(input, '2026-11', 1).arrivals.find((x) => x.kind === 'card_sales')!.expectedOn, '2027-01-18');
    assert.ok(copy.months.every((m) => m.arr === undefined));
    const v4Env = makeEnvelope('phone.copy', { asOf: 1, counterparties: [], report: v4 }, { pairId: ulid(), from: 'desktop', seq: 1 });
    assert.deepEqual(decodeEnvelope(encodeEnvelope(v4Env))?.body, v4Env.body);
  });

  it('부가세 칸은 대화와 같은 신고를 보인다: 지난 기간 신고 기한이 아직이면 그 기간, 지났으면 이번 기간', async () => {
    const { vatDue } = await import('../packages/engine/src/bank/report.ts');
    const at = (today: string, corporate = false) => ({ ...base({ today, invoices: [inv('a', { writtenOn: '2026-12-10', tax: 100_000 })] }), hometaxLastAt: `${today}T00:00:00Z`, corporate });
    const card = (today: string, corporate = false) => {
      const input = at(today, corporate);
      const r = analyzeReport(input, today.slice(0, 7), 1).vat;
      const chat = vatDue(input);
      assert.deepEqual([r.half, r.final, r.from, r.deadline, r.saleComplete, r.purchaseComplete, r.nextArrival, r.due], [chat.half, chat.final, chat.from, chat.deadline, chat.saleComplete, chat.purchaseComplete, chat.nextArrival, vatNet(chat)], today);
      return r;
    };
    const jan = card('2027-01-20');
    assert.deepEqual([jan.half, jan.from, jan.to, jan.deadline], [2, '2026-07-01', '2026-12-31', '2027-01-25'], '1월 25일까지는 2기');
    const after = card('2027-01-26');
    assert.deepEqual([after.half, after.from, after.to], [1, '2027-01-01', '2027-01-26']);
    const corp = card('2027-04-20', true);
    assert.deepEqual([corp.final, corp.from, corp.to], [false, '2027-01-01', '2027-03-31'], '법인 4월은 1기 예정');
    assert.equal(analyzeReport(at('2027-01-20'), '2026-11', 1).vat.to, '2026-11-30', '지난 달을 고르면 그 달까지');
  });

  it('현금영수증은 다음 받기 전 아침에도 받은 만큼 합계에 들고, 다시 받으면 한 번만 센다', () => {
    const kinds = ['sale_invoice', 'purchase_invoice', 'cash_receipt_in', 'cash_receipt_out', 'card_sales', 'business_card'] as const;
    const receipt = (day: string, amount: number) => ({ side: 'in' as const, day, amount });
    const sales = (today: string, through: string, cashReceipts: Array<ReturnType<typeof receipt>>) => {
      const r = analyzeReport({ ...base({ today, invoices: [inv('a', { writtenOn: '2026-12-02', total: 1_100_000 })], cashReceipts, hometax: kinds.map((kind) => ({ kind, from: '2026-01-01', to: through })) }), hometaxLastAt: `${through}T23:00:00Z` }, '2026-12', 1);
      return [r.sales.cashReceipts, r.sales.total.amount, r.prev.comparable.sales];
    };
    const received = [receipt('2026-12-10', 5_500_000)];
    assert.deepEqual(sales('2026-12-27', '2026-12-26', received), [{ amount: 5_500_000, partial: false }, 6_600_000, true]);
    assert.deepEqual(sales('2026-12-28', '2026-12-26', received), [{ amount: 5_500_000, partial: true }, 6_600_000, false]);
    assert.deepEqual(sales('2026-12-28', '2026-12-27', [...received, receipt('2026-12-27', 110_000)]), [{ amount: 5_610_000, partial: false }, 6_710_000, true]);
  });

  it('받지 못한 달은 합계와 순위에서 통째로 빼고 그 달을 말한다. 아직 들어올 때가 아닌 것은 빼지 않는다', async () => {
    const { copyReport } = await import('../apps/desktop/src/phone-copy.ts');
    const { reportDoc } = await import('../apps/desktop/src/report-pdf.ts');
    const daily = ['sale_invoice', 'purchase_invoice', 'cash_receipt_in', 'cash_receipt_out'] as const;
    const all = (from: string, to: string) => daily.map((kind) => ({ kind: kind as 'sale_invoice' | 'card_sales', from, to }));
    const saleOnly = (...ranges: Array<[string, string]>) => [...all('2026-01-01', '2026-12-27').slice(1), ...ranges.map(([from, to]) => ({ kind: 'sale_invoice' as const, from, to }))];
    const card = (...ranges: Array<[string, string]>) => [...all('2026-01-01', '2026-12-27'), ...ranges.map(([from, to]) => ({ kind: 'card_sales' as const, from, to }))];
    const invoices = [inv('a', { writtenOn: '2026-05-10', total: 3_000_000 }), inv('b', { writtenOn: '2026-12-10', total: 1_000_000 })];
    const cashReceipts = [{ side: 'in' as const, day: '2026-05-20', amount: 200_000 }];
    const input = (hometax: ReturnType<typeof all>, today = '2026-12-28') => ({ ...base({ today, invoices, cashReceipts, hometax }), hometaxLastAt: '2026-12-28T01:00:00Z' });
    const sales = (hometax: ReturnType<typeof all>, month: string, months: 1 | 3 | 6 | 12, today?: string) => {
      const r = analyzeReport(input(hometax, today), month, months);
      return [r.sales.total.amount, r.without.sales?.name ?? null, r.partners.sale.total];
    };
    const year = [4_200_000, null, 4_000_000];
    assert.deepEqual(sales(all('2026-01-01', '2026-12-27'), '2026-12', 12), year);
    assert.deepEqual(sales(all('2026-01-01', '2026-12-26'), '2026-12', 12), year, '어제분만 아직 못 받았다');
    assert.deepEqual(sales(all('2026-01-01', '2026-12-27'), '2026-12', 12, '2027-01-02'), year, '해가 바뀌고 아직 다시 받지 않았다');
    assert.deepEqual(sales(card(['2026-01-01', '2026-09-30']), '2026-12', 12), year, '10월부터의 카드 매출은 1월 18일에 다 들어온다');
    assert.deepEqual(sales(card(['2026-01-01', '2026-03-31']), '2026-12', 12), [1_000_000, '4~9월', 1_000_000]);
    const middle = saleOnly(['2026-01-01', '2026-01-31'], ['2026-03-01', '2026-03-31'], ['2026-07-01', '2026-12-27']);
    assert.deepEqual(sales(middle, '2026-12', 12), [1_000_000, '2월, 4~6월', 1_000_000]);
    assert.deepEqual(sales(middle, '2026-12', 6), [1_000_000, null, 1_000_000]);
    assert.deepEqual(sales(middle, '2026-05', 1), [200_000, '세금계산서', 3_000_000], '한 달만 보면 그 자료를 뺀 나머지다');
    assert.deepEqual(sales(middle, '2026-04', 1), [null, null, 0], '나머지도 없으면 합계를 모른다');
    assert.deepEqual(sales(saleOnly(['2026-01-06', '2026-12-27']), '2026-12', 12), [4_200_000, '1월', 4_000_000], '첫 달을 달 가운데부터 받았다');
    assert.deepEqual(sales(saleOnly(['2026-01-01', '2026-11-30']), '2026-12', 1), [null, null, 1_000_000], '이번 달을 못 받았다');
    assert.deepEqual(sales(saleOnly(['2026-01-01', '2026-12-24']), '2026-12', 12), year, '이번 달을 하루 이틀 못 받은 것은 다음 받기에서 들어온다');
    assert.deepEqual(sales(saleOnly(['2026-01-01', '2026-12-23']), '2026-12', 12), [3_200_000, '12월', 3_000_000], '다른 자료는 받는데 이 자료만 며칠째 못 받는다');
    assert.deepEqual(sales(saleOnly(), '2026-12', 12), [200_000, '세금계산서', 4_000_000], '한 번도 못 받은 자료');

    const year12 = analyzeReport(input(middle), '2026-12', 12);
    const quarter = analyzeReport(input(middle), '2026-09', 3);
    assert.deepEqual([year12.change.sales, quarter.change.sales, quarter.sales.total.amount, quarter.prev.sales.amount], [null, null, 0, null], '빠진 달이 든 기간과는 견주지 않는다');
    const noOctober = analyzeReport(input(saleOnly(['2026-01-01', '2026-09-30'], ['2026-11-01', '2026-12-27'])), '2026-12', 3);
    const doc = reportDoc(noOctober, { name: '나', bizNo: null, bankTo: null, hometaxTo: null }, Date.parse('2026-12-28T01:00:00Z'));
    assert.equal(noOctober.prev.sales.amount, 0);
    assert.deepEqual([doc.salesTrend, doc.headline, doc.salesRows], ['10월\u00a0빼고', '4분기 매출은 10월\u00a0빼고 100만원이에요', [{ label: '한 달 평균', amount: 500_000 }]], '앞 분기 줄은 없다');
    const noDecember = reportDoc(analyzeReport(input(saleOnly(['2026-01-01', '2026-11-30'])), '2026-12', 1), { name: '나', bizNo: null, bankTo: null, hometaxTo: null }, Date.parse('2026-12-28T01:00:00Z'));
    assert.deepEqual(noDecember.salesRows, [{ label: '지난달 1~28일', amount: 0 }, { label: '평균', amount: null }], '이번 달을 모르면 화면처럼 지난달만 보인다');
    const copy = copyReport(new Map(([1, 3, 6, 12] as const).map((n) => [n, n === 12 ? year12 : analyzeReport(input(middle), '2026-12', n)] as const)), null, true, true)!;
    assert.deepEqual(copy.months.filter((m) => Object.values(m.sales).every((l) => l.a === null)).map((m) => m.month), ['2026-02', '2026-04', '2026-05', '2026-06'], '폰에는 뺀 달을 모름으로 보낸다');
  });

  it('받는 도중이거나 한 자료만 하루 이틀 늦은 달은 빼지 않는다. 그 자료만 사흘이 넘도록 못 받으면 뺀다', () => {
    const daily = ['sale_invoice', 'purchase_invoice', 'cash_receipt_in', 'cash_receipt_out'] as const;
    const invoices = [inv('a', { writtenOn: '2026-10-10', total: 1_000_000 }), inv('b', { writtenOn: '2026-11-10', total: 1_000_000 }), inv('c', { writtenOn: '2026-11-10', total: 400_000, kind: 'purchase' })];
    const cashReceipts = [{ side: 'in' as const, day: '2026-11-12', amount: 55_000 }];
    const quarter = (today: string, saleTo: string, restTo: string, cards: Partial<Record<'card_sales' | 'business_card', string>> = {}) => {
      const hometax = [...daily.map((kind) => ({ kind, from: '2026-01-01', to: kind === 'sale_invoice' ? saleTo : restTo })), ...Object.entries(cards).map(([kind, to]) => ({ kind: kind as 'card_sales', from: '2026-01-01', to }))];
      const r = analyzeReport({ ...base({ today, invoices, cashReceipts, hometax }), hometaxLastAt: `${today}T01:00:00Z` }, today.slice(0, 7), 3);
      return [r.sales.total.amount, r.without.sales?.name ?? null, r.purchase.total.amount, r.without.purchase?.name ?? null];
    };
    const whole = [2_055_000, null, 400_000, null];
    assert.deepEqual(quarter('2026-12-01', '2026-11-30', '2026-11-29'), whole, '1일에 매출 목록만 먼저 받았다');
    assert.deepEqual(quarter('2026-12-02', '2026-12-01', '2026-11-30'), whole, '2일에 매출 목록만 먼저 받았다');
    assert.deepEqual(quarter('2026-12-03', '2026-12-02', '2026-11-29'), whole, '이틀째 나머지를 못 받았다');
    assert.deepEqual(quarter('2026-12-04', '2026-12-03', '2026-11-29'), [1_000_000, '11월', 0, '11월'], '나머지를 사흘 넘게 못 받았다');
    assert.deepEqual(quarter('2026-12-16', '2026-12-15', '2026-12-15', { business_card: '2026-10-31' }), whole, '카드가 다 들어오는 날 아직 카드를 못 받았다');
    assert.deepEqual(quarter('2026-12-19', '2026-12-18', '2026-12-18', { business_card: '2026-10-31' }), [2_055_000, null, 0, '11월']);
    const year = (today: string) => analyzeReport({ ...base({ today, invoices, hometax: [...daily.map((kind) => ({ kind, from: '2026-01-01', to: '2027-01-15' })), { kind: 'card_sales', from: '2026-01-01', to: '2026-09-30' }] }), hometaxLastAt: `${today}T01:00:00Z` }, '2026-12', 12).without.sales?.name ?? null;
    assert.deepEqual([year('2027-01-18'), year('2027-01-21')], [null, '10~12월'], '카드 매출이 다 들어오는 날과 사흘 뒤');
  });
});

describe('BankHost 대화 포트(낼 돈·돈 흐름 요약)', () => {
  it('invoices: 한 해 매출은 받지 못한 달을 줄까지 빼고 말하고, 거래처 하나의 매출은 세금계산서를 못 받은 달만 뺀다. 아직 안 들어온 달이 있는 카드 매출은 받은 만큼을 다 받은 것처럼 말하지 않는다', async () => {
    const { BankHost } = await import('../apps/desktop/src/bank-host.ts');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sax-chat-year-'));
    const db = openDatabase(path.join(dir, 'a.db'), new Uint8Array(randomBytes(32)));
    const [me, buyer] = [syntheticBizNo(70), syntheticBizNo(63)];
    const pid = new ProfileRepo(db).upsert({ kind: 'business', displayName: '나', bizNo: me, corpNo: null, repName: '김', bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
    const svc = new BankService(db, new ColumnCipher(new Uint8Array(randomBytes(32))), new Uint8Array(randomBytes(32)), { vaultDir: path.join(dir, 'v'), files: new FileCipher(new Uint8Array(randomBytes(32))), now: () => new Date('2026-12-28T01:00:00Z') });
    const sync = (p: Record<string, unknown>) => svc.handle('bank.hometaxSync', { profileId: pid, trigger: 'unlock', ...p });
    const sale = (day: string, i: number) => ({ approvalNo: `${day.replaceAll('-', '')}410000${10000001 + i}00`, writtenOn: day, supplierBizNo: me, buyerBizNo: buyer, buyerName: '비상사', item: '컨설팅', supply: 1_000_000, tax: 100_000, total: 1_100_000 });
    await sync({ kind: 'sale_invoice', from: '2026-01-01', to: '2026-03-31', rows: [sale('2026-02-10', 1)] });
    await sync({ kind: 'sale_invoice', from: '2026-04-01', to: '2026-06-30', code: 'hometax.busy' });
    await sync({ kind: 'sale_invoice', from: '2026-07-01', to: '2026-12-27', rows: [sale('2026-08-10', 2), sale('2026-12-10', 3)] });
    await svc.handle('bank.importInvoices', { profileId: pid, rows: [{ ...sale('2026-05-10', 4), receipt: '청구' }] });
    await sync({ kind: 'card_sales', from: '2026-01-01', to: '2026-09-30', rows: [{ month: '2026-03', issuer: '신한', count: 1, amount: 200_000 }] });
    await sync({ kind: 'cash_receipt_in', from: '2026-07-01', to: '2026-12-27', rows: [] });
    const host = new BankHost({ rpc: (m, p) => svc.handle(m, { profileId: pid, ...p }), profileId: async () => pid, pick: async () => null, readSheet: async () => { throw new Error('unused'); }, log: () => {} });
    const asked = async (ofPartner: boolean) => {
      const got = await host.invoices('sale', '2026-12', 12, ofPartner);
      return [got.without?.name, got.rows.map((x) => x.date).sort()];
    };
    assert.deepEqual(await asked(false), ['1~6월', ['2026-08-10', '2026-12-10']]);
    assert.deepEqual(await asked(true), ['4~6월', ['2026-02-10', '2026-08-10', '2026-12-10']]);
    await sync({ kind: 'cash_receipt_in', from: '2026-01-01', to: '2026-06-30', rows: [] });
    const year = await host.invoices('sale', '2026-12', 12, false);
    assert.deepEqual([year.without, year.book.total], [{ months: ['2026-04', '2026-05', '2026-06'], name: '4~6월' }, { amount: 3_500_000, partial: true }]);
    assert.deepEqual(year.rows.map((x) => x.date).sort(), ['2026-02-10', '2026-08-10', '2026-12-10']);
    assert.deepEqual(year.book.parts.map((x) => [x.name, x.line.amount]), [['세금계산서', 3_300_000], ['카드', null], ['현금영수증', 0], ['현금', null]]);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('payables: 아직 내지 않은 건만, 계좌가 없으면 null. cashFlowBrief: 계좌 끝 4자리·줄 id·거래처 열쇠가 없다', async () => {
    const { BankHost } = await import('../apps/desktop/src/bank-host.ts');
    const overview = { accounts: [{ id: 'a' }], payables: { unpaid: [{ counterpartyId: 'c1', cpName: '에스자재', writtenOn: '2026-11-03', total: 330_000, tax: 30_000, remaining: 330_000, dueOn: '2026-12-03', promisedOn: null }] } };
    const cf = analyzeCashFlow(base({
      accounts: [acct({ last4: '9876' })],
      txns: [tx('secret-id', '2026-11-04', 'in', 400_000, '모름')],
      invoices: [inv('1', { writtenOn: '2026-09-05', total: 3_000_000, counterpartyKey: 'cp-uuid' }), inv('2', { writtenOn: '2026-10-05', counterpartyKey: 'cp-uuid' }), inv('3', { writtenOn: '2026-10-06', counterpartyKey: 'cp-uuid' }), inv('4', { writtenOn: '2026-10-07', counterpartyKey: 'cp-uuid' }), inv('5', { writtenOn: '2026-10-08', counterpartyKey: 'B', total: 10 })],
    }));
    const host = new BankHost({ rpc: async (m) => (m === 'db.query.bank.overview' ? overview : cf), profileId: async () => 'p', pick: async () => null, readSheet: async () => { throw new Error('unused'); }, log: () => {} });
    assert.deepEqual(await host.payables(), [{ counterpartyId: 'c1', counterparty: '에스자재', date: '2026-11-03', total: 330_000, supply: 300_000, dueOn: '2026-12-03' }]);
    const brief = (await host.cashFlowBrief())!;
    assert.equal(brief.in.total, 400_000);
    assert.equal(brief.topCustomer?.counterparty, 'A상사');
    assert.ok(brief.alerts.some((a) => a.kind === 'concentration'));
    const text = JSON.stringify(brief);
    for (const bad of ['9876', 'secret-id', 'cp-uuid', '모름']) assert.ok(!text.includes(bad), bad);
    const none = new BankHost({ rpc: async () => ({ accounts: [], payables: { unpaid: [] }, month: { hasAccounts: false } }), profileId: async () => 'p', pick: async () => null, readSheet: async () => { throw new Error('unused'); }, log: () => {} });
    assert.equal(await none.payables(), null);
    assert.equal(await none.cashFlowBrief(), null);
  });
});
