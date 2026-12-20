import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import * as engine from '@sax/engine';
import type { SyncKind, SyncRecord } from '@sax/engine';

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
const plus = (d: string, n: number) => iso(ms(d) + n * DAY);
const monthDay = (d: string, monthsAfter: number, dayOfMonth: number) => {
  const t = new Date(ms(d));
  return iso(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + monthsAfter, dayOfMonth));
};
const quarterEndMonthOffset = (d: string) => 2 - ((Number(d.slice(5, 7)) - 1) % 3);

const weekday = (d: string) => {
  const w = new Date(ms(d)).getUTCDay();
  return w === 6 ? plus(d, 2) : w === 0 ? plus(d, 1) : d;
};
const invoiceFinal = (d: string) => plus(weekday(monthDay(d, 1, 10)), 1);
const finalOn: Record<SyncKind, (d: string) => string> = {
  sale_invoice: invoiceFinal,
  purchase_invoice: invoiceFinal,
  cash_receipt_in: (d) => plus(d, 1),
  cash_receipt_out: (d) => plus(d, 1),
  business_card: (d) => monthDay(d, 1, 16),
  card_sales: (d) => {
    const card = monthDay(d, 1, 16);
    const pg = monthDay(d, quarterEndMonthOffset(d) + 1, 18);
    return card > pg ? card : pg;
  },
};
const KINDS = Object.keys(finalOn) as SyncKind[];

const dayIn = (from: string, to: string) => fc.integer({ min: ms(from) / DAY, max: ms(to) / DAY }).map((n) => iso(n * DAY));
const today = dayIn('2026-01-01', '2028-12-31');
const history = (t: string) =>
  fc.array(
    fc.record({ kind: fc.constantFrom(...KINDS), a: dayIn(plus(t, -430), t), b: dayIn(plus(t, -430), t), late: fc.integer({ min: 0, max: 80 }), failed: fc.boolean() }).map(({ kind, a, b, late, failed }): SyncRecord => {
      const [from, to] = a < b ? [a, b] : [b, a];
      const done = plus(to, late) > t ? t : plus(to, late);
      return { kind, from, to, finishedAt: `${done}T03:00:00Z`, code: failed ? 'hometax_error' : null };
    }),
    { maxLength: 12 },
  );

describe('속성: 홈택스 받기 계획', () => {
  it('지난 12개월에서 성공한 받기가 다 들어온 뒤에 받지 못한 날은 모두 다시 받는다(#53 실패 구간, #57 늦은 발급)', () => {
    fc.assert(
      fc.property(today.chain((t) => fc.tuple(fc.constant(t), history(t))), ([t, records]) => {
        const plan = engine.syncPlan(records, t);
        const earliest = plus(monthDay(t, -12, Number(t.slice(8, 10))), 1);
        for (const kind of KINDS) {
          const steps = plan.filter((s) => s.kind === kind);
          for (let d = earliest; d <= t; d = plus(d, 1)) {
            const final = records.some((r) => r.kind === kind && r.code === null && r.from <= d && d <= r.to && finalOn[kind](d) <= r.finishedAt.slice(0, 10));
            if (!final) assert.ok(steps.some((s) => s.from <= d && d <= s.to), `${t} ${kind} ${d}를 받지 않는다`);
          }
        }
      }),
      { numRuns: 200 },
    );
  });

  it('1월 10일이 일요일이면 11일에 받은 12월 세금계산서는 아직 끝나지 않았다(11일까지 발급된다)', () => {
    const plan = (t: string) => engine.syncPlan([{ kind: 'purchase_invoice', from: '2026-12-01', to: t, finishedAt: `${t}T03:00:00Z`, code: null }], t).filter((s) => s.kind === 'purchase_invoice');
    assert.ok(plan('2027-01-11').some((s) => s.from <= '2026-12-31' && '2026-12-31' <= s.to));
    assert.ok(!plan('2027-01-12').some((s) => s.from <= '2026-12-31' && '2026-12-31' <= s.to));
  });

  it('받은 날 아직 다 들어오지 않은 구간이 앞에 비어 있어도 그 뒤 날을 빼먹지 않는다', () => {
    const t = '2026-11-30';
    const records: SyncRecord[] = [{ kind: 'sale_invoice', from: '2026-09-05', to: '2026-09-20', finishedAt: '2026-09-21T03:00:00Z', code: null }];
    const steps = engine.syncPlan(records, t).filter((s) => s.kind === 'sale_invoice');
    for (let d = '2026-09-05'; d <= t; d = plus(d, 1)) assert.ok(steps.some((s) => s.from <= d && d <= s.to), `${d}를 받지 않는다`);
  });

  it('카드 자료는 홈택스에 다 들어온 마지막 날까지를 들어왔다고 본다(#82 판매대행 분기 다음 달 18일)', () => {
    fc.assert(
      fc.property(today, fc.constantFrom<SyncKind>('business_card', 'card_sales'), (t, kind) => {
        let want = plus(t, -1);
        while (finalOn[kind](want) > t) want = plus(want, -1);
        assert.equal(engine.settledThrough(kind, t), want);
      }),
    );
  });
});
