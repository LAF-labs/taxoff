import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readBankTable } from '../packages/vault/src/bank/table.ts';

const head = ['날짜', '적요', '찾은돈', '넣은돈', '잔액'];
const right = { out: { id: 'col2' }, in: { id: 'col3' } };
const swapped = { out: { id: 'col3' }, in: { id: 'col2' } };
const read = (rows: string[][], hints = {}, h = head) => readBankTable(h, rows, hints, '2026-11-01', '2026-12-31');

describe('은행 거래내역 표 읽기(ADR-095 결정 12)', () => {
  const twoDeposits = [
    ['2026.12.10', '입금', '', '100,000', '300,000'],
    ['2026.12.01', '입금', '', '100,000', '200,000'],
  ];

  it('모델이 입금·출금 열을 맞게 고르면 입금으로 받는다', () => {
    const r = read(twoDeposits, right);
    assert.equal(r.ok, true);
    assert.deepEqual(r.ok && r.rows.map((x) => [x.in, x.out]), [[100000, 0], [100000, 0]]);
  });

  it('최신순 표에서 같은 금액 입금이 되풀이돼도 입금·출금을 바꿔 고른 열은 받지 않는다', () => {
    const r = read(twoDeposits, swapped);
    assert.equal(r.ok, false);
    assert.deepEqual(!r.ok && r.misses?.map((m) => m.slot), ['out', 'in', 'balance']);
    const three = [['2026.12.20', '입금', '', '100,000', '400,000'], ...twoDeposits];
    assert.equal(read(three, swapped).ok, false);
  });

  it('과거순 표에서도 입금·출금을 바꿔 고른 열은 받지 않는다', () => {
    assert.equal(read([...twoDeposits].reverse(), right).ok, true);
    assert.equal(read([...twoDeposits].reverse(), swapped).ok, false);
  });

  it('시각으로 순서를 정할 수 없으면 모델이 고른 열은 받지 않고, 머리글로 찾은 열은 받는다', () => {
    const sameDay = [
      ['2026.12.10', '입금', '', '100,000', '300,000'],
      ['2026.12.10', '입금', '', '100,000', '200,000'],
    ];
    assert.deepEqual(read(sameDay, right), { ok: false, reason: 'site_changed' });
    assert.deepEqual(read(sameDay.slice(0, 1), right), { ok: false, reason: 'site_changed' });
    const named = ['거래일자', '적요', '출금액', '입금액', '잔액'];
    assert.equal(read(sameDay, {}, named).ok, true);
    assert.equal(read(sameDay.slice(0, 1), {}, named).ok, true);
  });

  it('시각이 앞뒤로 섞인 표는 받지 않는다', () => {
    const mixed = [
      ['2026.12.05', '입금', '', '100,000', '300,000'],
      ['2026.12.10', '입금', '', '100,000', '400,000'],
      ['2026.12.01', '입금', '', '100,000', '200,000'],
    ];
    assert.deepEqual(read(mixed, {}, ['거래일자', '적요', '출금액', '입금액', '잔액']), { ok: false, reason: 'site_changed' });
  });

  it('"조회된 내역이 없습니다" 한 줄은 머리글을 몰라도 빈 결과다', () => {
    assert.deepEqual(read([['조회된 내역이 없습니다.']]), { ok: true, rows: [] });
  });
});
