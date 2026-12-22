import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import * as remote from '@sax/remote';

const line = (label: string) => ({ label, amount: 0 });
const doc = (months: Array<{ sales: number | null; purchase: number | null }>): remote.ReportDoc => ({
  bizName: '시험상회',
  bizNo: null,
  period: '2026년 11월',
  made: '2026년 11월 24일 20:52',
  bankTo: null,
  hometaxTo: null,
  sales: [],
  salesTotal: line('매출'),
  purchase: [],
  purchaseTotal: line('매입'),
  bank: { in: 0, out: 0, net: 0, ownOut: 0 },
  months: months.map((m, i) => ({ label: `${i + 1}월`, on: true, in: 0, out: 0, ...m })),
  partnersSale: null,
  partnersPurchase: null,
  itemsSale: null,
  bankOut: [],
  bankIn: [],
  balances: [],
  balanceDay: null,
});
const tickLabels = (html: string) => [...html.matchAll(/<text x="\d+" y="[\d.]+" text-anchor="end" font-size="9"[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]!);

describe('속성: 리포트 PDF 차트', () => {
  it('세로 눈금 글은 서로 다르고, 0 다음 눈금은 1만 이상이다(0원뿐인 달 포함, #67)', () => {
    const amount = fc.oneof(fc.constant(0), fc.constant(null), fc.integer({ min: 0, max: 99_999 }), fc.integer({ min: 0, max: 9e12 }));
    fc.assert(
      fc.property(fc.array(fc.record({ sales: amount, purchase: amount }), { minLength: 1, maxLength: 12 }), (months) => {
        const ticks = tickLabels(remote.reportDocHtml(doc(months)));
        assert.ok(ticks.length >= 2, `눈금: ${ticks}`);
        assert.equal(new Set(ticks).size, ticks.length, `겹친 눈금: ${ticks}`);
        assert.equal(ticks[0], '0');
        assert.match(ticks[1]!, /[만억조]$/, `첫 눈금: ${ticks[1]}`);
      }),
    );
  });
});
