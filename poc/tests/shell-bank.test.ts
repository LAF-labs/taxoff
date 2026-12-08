import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bankBoardCards } from '../apps/desktop/src/bank-host.ts';
import { SHELL_METHODS, USER_ACTION_METHODS } from '../apps/desktop/src/ipc.ts';

describe('판 카드', () => {
  const base = { today: '2026-11-12', latestDay: '2026-11-11', stale: false, hasAccounts: true, unpaidCount: 3, overdueCount: 2, overdueTotal: 4_400_000, oldestOverdue: { cpName: 'A상사', writtenOn: '2026-10-05', daysOver: 8 }, reviewCount: 1 };
  it('받을 돈 카드 하나에 기한 지남(가장 오래된 곳)과 맞춰 볼 입금, 누르면 그 거르기로 연다', () => {
    const c = bankBoardCards(base);
    assert.deepEqual(c.map((x) => x.kind), ['unpaid']);
    assert.deepEqual(c[0]!.items.map((x) => x.label), ['기한 지난 받을 돈 2건, 440만원', '맞춰 볼 입금 1건']);
    assert.equal(c[0]!.items[0]!.label, '기한 지난 받을 돈 2건, 440만원');
    assert.equal(c[0]!.items[0]!.detail, '가장 오래된 곳 A상사, 8일 지남');
    assert.equal(c[0]!.items[0]!.tone, 'late');
    assert.deepEqual(c[0]!.items[0]!.target, { to: 'view', view: 'bank', filter: 'overdue' });
    assert.deepEqual(c[0]!.items[1]!.target, { to: 'view', view: 'bank', filter: 'review' });
    assert.deepEqual(bankBoardCards({ ...base, unpaidCount: 0 })[0]!.items.map((x) => x.id), ['bank-review']);
  });
  it('거래내역이 오래되면 금액 대신 "오래됐어요", 없으면 카드 없음', () => {
    assert.equal(bankBoardCards({ ...base, stale: true }).at(0)!.items[0]!.label, '거래내역이 오래됐어요');
    const none = bankBoardCards({ ...base, latestDay: null, stale: true }).at(0)!.items[0]!;
    assert.equal(none.label, '받을 돈 3건, 입금 확인 전');
    assert.equal(none.detail, '거래내역을 아직 올리지 않았어요');
    assert.doesNotMatch(none.detail + bankBoardCards({ ...base, stale: true }).at(0)!.items[0]!.detail, /\[/);
    assert.deepEqual(bankBoardCards({ ...base, unpaidCount: 0, reviewCount: 0 }), []);
  });
});

describe('렌더러 요청 표', () => {
  it('은행 메서드가 표에 있고, 파일 고르기 둘은 실제 입력 뒤에만', () => {
    for (const m of ['bank.overview', 'bank.addAccount', 'bank.accept', 'bank.undo', 'bank.pickStatement', 'bank.pickInvoices']) assert.ok(Object.hasOwn(SHELL_METHODS, m), m);
    assert.equal(USER_ACTION_METHODS['bank.pickStatement'], 3_000);
    assert.equal(USER_ACTION_METHODS['bank.pickInvoices'], 3_000);
  });
});
