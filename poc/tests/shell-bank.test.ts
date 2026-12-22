import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bankBoardItems } from '../apps/desktop/src/bank-host.ts';
import { SHELL_METHODS, USER_ACTION_METHODS } from '../apps/desktop/src/ipc.ts';

describe('알림함 받을 돈·입금 확인', () => {
  const base = { latestDay: '2026-11-11', stale: false, linkBlocked: null, unconfirmedCount: 0, overdueCount: 2, overdueTotal: 4_400_000, overdueIds: ['r1', 'r2'], reviewCount: 1, reviewIds: ['t1'] };
  it('기한 지난 돈은 받을 돈(빨강), 못 맞춘 입금은 입금 확인, 누르면 받을 돈 화면의 그 거르기', () => {
    const items = bankBoardItems(base);
    assert.deepEqual(items.map((x) => [x.kind, x.label, x.detail, x.tone]), [
      ['recv', '받을 돈', '기한이 지난 돈이 440만원 있어요.', 'late'],
      ['deposit', '입금 확인', '누가 보냈는지 모르는 입금이 1건 있어요.', null],
    ]);
    assert.deepEqual(items.map((x) => x.target), [{ to: 'view', view: 'bank', filter: 'overdue' }, { to: 'view', view: 'bank', filter: 'review' }]);
  });
  it('거래내역이 7일 넘게 멈춰 맞춰 보지 못한 돈이 있을 때만 "오래됐어요", 내역을 올린 적 없거나 할 일이 없으면 알림 없음', () => {
    assert.deepEqual(bankBoardItems({ ...base, stale: true, unconfirmedCount: 2, overdueCount: 0, reviewCount: 0 }).map((x) => [x.id, x.kind, x.detail]), [['bank-stale', 'recv', '거래내역이 오래됐어요. 새로 받아 주세요.']]);
    assert.deepEqual(bankBoardItems({ ...base, stale: true, unconfirmedCount: 0, overdueCount: 0, reviewCount: 0 }), []);
    assert.deepEqual(bankBoardItems({ ...base, latestDay: null, stale: true, unconfirmedCount: 3, overdueCount: 0, reviewCount: 0 }), []);
  });
  it('자동 통장을 다시 연결해야 하면 통장 알림 하나(인증서 만료는 그 말로), 누르면 계좌 관리, "오래됐어요"는 함께 띄우지 않는다', () => {
    const quiet = { ...base, stale: true, unconfirmedCount: 2, overdueCount: 0, reviewCount: 0 };
    assert.deepEqual(bankBoardItems({ ...quiet, linkBlocked: 'source.cert_expired' }).map((x) => [x.id, x.kind, x.label, x.detail, x.tone, x.target]), [['bank-link', 'bank', '통장', '인증서가 만료돼 통장 내역을 못 받고 있어요.', 'attention', { to: 'view', view: 'bank', tab: 'accounts' }]]);
    assert.deepEqual(bankBoardItems({ ...quiet, linkBlocked: 'source.not_remembered' }).map((x) => x.detail), ['통장 내역을 못 받고 있어요.']);
  });
});

describe('렌더러 요청 표', () => {
  it('은행 메서드가 표에 있고, 파일 고르기 둘은 실제 입력 뒤에만', () => {
    for (const m of ['bank.overview', 'bank.addAccount', 'bank.accept', 'bank.undo', 'bank.pickStatement', 'bank.pickInvoices']) assert.ok(Object.hasOwn(SHELL_METHODS, m), m);
    assert.equal(USER_ACTION_METHODS['bank.pickStatement'], 3_000);
    assert.equal(USER_ACTION_METHODS['bank.pickInvoices'], 3_000);
  });
});
