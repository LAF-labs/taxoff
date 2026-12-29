import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import * as core from '@sax/chat-core';

const realDay = (y: number, m: number, d: number) => m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();

describe('작성일로 말한 다른 날짜', () => {
  it('오늘이 아닌 날짜를 말했는지 읽는다. 금액, 기간, 오늘은 아니다', () => {
    const today = '2026-12-22';
    for (const line of ['12/5 300만원', '12.5 300만원', '12/5일자로 300만원', '12월 5일자로', '26.12.5', '261205 300만원', '20251222 300만원', '5일자로 끊어줘', '5일 300만원', '지난달 말일로', '지난달 날짜로', '11월로 끊어줘', '어제 날짜로', '십이월 오일']) assert.ok(core.saidOtherDay(line, today), line);
    for (const line of ['300만원', '12/22 300만원', '12월 22일자로', '261222', '22일자로', '오늘 날짜로', '12/5 말고 오늘 날짜로', '12.5만원', '10-20만원', '2.5톤 30만원', '1/2인치', '3-4호기', '3일치 30만원', '1/2일치 30만원', '지난달처럼 끊어줘', '11월분 관리비', '1,205,000원', '251205원']) assert.ok(!core.saidOtherDay(line, today), line);
    assert.ok(!core.saidOtherDay('12월 5일자로', '2026-12-05', today));
    assert.ok(core.saidOtherDay('12월 5일자로', '2026-11-05', today));
  });

  it('작성일은 하나로 읽히고 발급할 수 있는 날일 때만 앱이 정한다', () => {
    const today = '2026-12-22';
    for (const line of ['[NAME_1] 12/5 [AMT_1]', '[NAME_1] 261205 [AMT_1]', '261205 [NAME_1] [AMT_1]', '[NAME_1]에 12월 5일자로 [AMT_1] 끊어줘', '[NAME_1] 디자인 12/5로 끊어줘', '[NAME_1] 12/5일자로 [AMT_1] 끊어줘', '[NAME_1] 12.5일 [AMT_1]', '[NAME_1] [AMT_1] 작성일 12/5', '[NAME_1] (12/5) [AMT_1]', '[NAME_1] 26.12.5 [AMT_1]']) assert.equal(core.saidWriteDate(line, today), '2026-12-05', line);
    for (const line of ['[NAME_1] 251205 [AMT_1]', '[NAME_1] 12월 5일 [AMT_1] 입금됐어 계산서 끊어줘', '[NAME_1] [AMT_1] 계산서 끊어줘 입금 날짜는 12월 5일', '[NAME_1] 12월 5일자 견적서대로 [AMT_1] 끊어줘', '[NAME_1] 12월 5일 계산서는 취소하고 [AMT_1] 새로 끊어줘', '[NAME_1] 12.5 [AMT_1]', '[NAME_1] 10-12 [AMT_1]', '[NAME_1] 10-20일 [AMT_1]', '[NAME_1] 12/30 [AMT_1]', '[NAME_1] 1/5 [AMT_1]', '[NAME_1] 12/1~12/5 [AMT_1]', '[NAME_1] 12/1 [AMT_1] [NAME_2] 12/5 [AMT_2]', '[NAME_1] 12/5 [AMT_1] [NAME_2] [AMT_2]', '[NAME_1] [AMT_1] 12/5까지 입금', '[NAME_1] 12/5 거처럼 [AMT_1]', '[NAME_1] 5일자로 [AMT_1]', '[NAME_1] 디자인 [ACCT_1] [AMT_1]', '[NAME_1] 2/30 [AMT_1]']) assert.equal(core.saidWriteDate(line, today), null, line);
    assert.equal(core.saidWriteDate('[NAME_1] 12/28 [AMT_1]', '2027-01-05'), '2026-12-28');
  });
});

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
