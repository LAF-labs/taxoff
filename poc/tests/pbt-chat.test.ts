import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import * as core from '@sax/chat-core';

const realDay = (y: number, m: number, d: number) => m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();

describe('속성: 대화 날짜', () => {
  it('달력에 없는 날짜를 말하면 없는 날짜로 보고, 있는 날짜는 그렇게 보지 않는다(#107)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2020, max: 2030 }),
        fc.integer({ min: 1, max: 13 }),
        fc.integer({ min: 1, max: 32 }),
        fc.constantFrom((y: number, m: number, d: number) => `${y}년 ${m}월 ${d}일로 발급해 줘`, (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')} 작성일로`),
        (y, m, d, say) => assert.equal(core.saidNoSuchDate(say(y, m, d), '2026-11-16'), !realDay(y, m, d), say(y, m, d)),
      ),
    );
  });

  it('연도 없이 "몇 월 며칠"이면 오늘이나 지난 날 가운데 가장 가까운 그 달로 본다(#107)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 31 }), fc.integer({ min: 2025, max: 2028 }), fc.integer({ min: 1, max: 12 }), (m, d, ty, tm) => {
        const today = `${ty}-${String(tm).padStart(2, '0')}-15`;
        const y = m <= tm ? ty : ty - 1;
        assert.equal(core.saidNoSuchDate(`${m}월 ${d}일 거 발급`, today), !realDay(y, m, d));
      }),
    );
  });
});
