import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { askWithoutPick, CHAT_AGENT_ASK_TEXT } from '@sax/chat-core';
import { Redactor } from '@sax/redaction';
import { syntheticBizNo } from '@sax/db';
import { isDraftAmount } from '../packages/chat-core/src/amend-said.ts';
import { saidEditDay } from '../packages/chat-core/src/draft-extra.ts';
import { leftOverText } from '../packages/chat-core/src/orders-said.ts';
import { choiceSaid, gluedName, pricedGoods } from '../packages/chat-core/src/rules.ts';
import { vatOf, vatTold } from '../packages/chat-core/src/turn-said.ts';

const table = <V>(rows: Array<[string, V]>, read: (said: string) => unknown) => assert.deepEqual(rows.map(([said]) => [said, read(said)]), rows);

describe('사장님 말에서 읽는 값', () => {
  it('열린 카드는 카드 금액이 분명한 말로만 고친다. 새로 끊을 금액일 수 있거나 배송비, 비고에 적을 돈이면 아니다', () => {
    const known = { now: 3_000_000, valueOf: (t: string) => (t === '[AMT_1]' ? 50_000 : null), mine: () => true, others: [], row: null, alone: true };
    table([
      ['배송비 [AMT_1] 넣어서 끊어줘', false],
      ['비고에 계약금 [AMT_1] 입금이라고 써줘', false],
      ['배송비 [AMT_1] 추가해서 발행해줘', false],
      ['선금 [AMT_1] 받았다고 써서 끊어줘', false],
      ['택배비 [AMT_1]도 포함해서 끊어줘', false],
      ['[AMT_1] 끊어줘', true],
      ['아니 볼펜 [AMT_1] 끊어줘', false],
      ['[AMT_1]짜리 볼펜 세금계산서 끊어줘', false],
      ['아니 [AMT_1]으로 끊어줘', true],
      ['품목은 볼펜으로 하고 [AMT_1] 끊어줘', true],
      ['볼펜으로 [AMT_1] 발행 부탁드려요', false],
      ['[AMT_1]짜리 하나 더 끊어줘', false],
      ['계산서 끊어줘 [AMT_1]으로', false],
      ['[AMT_1]으로 하고 끊어줘', false],
      ['끊어줘 배송비 [AMT_1]', false],
      ['방금 거 [AMT_1]으로 바꿔줘', true],
      ['[AMT_1]으로 고쳐주고 [NAME_2]도 끊어줘', true],
      ['[NAME_2] 끊어주고 [AMT_1]으로 고쳐줘', true],
      ['계산서 끊어주고 [AMT_1]으로', false],
    ], (said) => isDraftAmount([said], '[AMT_1]', null, known as never));
    table([
      ['방금 거 [AMT_1]으로 바꿔줘', false],
      ['[AMT_1]으로 바꿔줘', true],
    ], (said) => isDraftAmount([said], '[AMT_1]', null, { ...known, alone: false } as never));
  });

  it('두 곳 중 고른 말은 몇 번째 곳인지만 답한 말이다', () => {
    const shown = [{ name: '일호유통' }, { name: '일호유통' }];
    table([
      ['2월 2번째 주에 끊은거', null],
      ['두 번째 달 거', null],
      ['두 번째 계산서', null],
      ['두 번째 거', 1],
      ['두 번째', 1],
      ['2번이요', 1],
      ['두번째 곳으로 끊어줘', 1],
      ['네 첫 번째요', 0],
      ['두 번째 거로 해주세요', 1],
      ['2번째 거래처', 1],
      ['두 번째꺼요', 1],
      ['저는 두 번째요', 1],
      ['둘 중 첫 번째 거', 0],
    ], (said) => {
      const picked = choiceSaid(said, shown);
      return picked ? shown.indexOf(picked) : null;
    });
  });

  it('카드 날짜를 바꾸라는 말만 작성일이 된다. 회의나 잔금을 옮긴 날은 아니다', () => {
    table([
      ['회의를 12월 26일로 옮겼으니 금액 [AMT_1]으로 바꿔줘', null],
      ['납품일이 12월 26일로 바뀌었어', null],
      ['12월 26일로 바꿔줘', '2026-12-26'],
      ['날짜를 12월 26일로 하고 [AMT_1]으로', '2026-12-26'],
      ['12월 26일자로 [AMT_1]', '2026-12-26'],
      ['작성일은 12월 26일로 해줘', '2026-12-26'],
      ['12월 26일로', '2026-12-26'],
      ['아니 12월 26일이요', '2026-12-26'],
      ['그거 12월 26일로 끊어줘', '2026-12-26'],
      ['[NAME_1] 거 12월 26일로 고쳐줘', '2026-12-26'],
      ['계산서는 12월 26일로 부탁해요', '2026-12-26'],
      ['12월 26일 날짜로 바꿔줘', '2026-12-26'],
      ['잔금을 12월 26일로 미뤘어', null],
      ['발행일을 12월 26일로 바꿔줘', '2026-12-26'],
      ['12월 26일로 작성일 바꿔줘', '2026-12-26'],
      ['12월 26일로 발급된 거 고쳐줘', null],
      ['[NAME_1] [AMT_1] 12월 20일자로 끊어주고 [NAME_2] 품목은 간판으로 바꿔줘', null],
      ['[NAME_1] 오늘 날짜로 [AMT_1] 끊어주고 [NAME_2] 금액은 [AMT_2]으로 고쳐줘', null],
    ], (said) => saidEditDay(said, '2026-12-28', false));
  });

  it('같은 금액을 두 번 부르면 두 장이고, 한 번에 만들 수 있는 장수를 넘으면 묻는다', () => {
    const sheets = (said: string) => pricedGoods(said, '[AMT_1]')?.sheets ?? null;
    assert.equal(sheets('[NAME_1] [AMT_1]짜리 하나랑 [AMT_1]짜리 하나 끊어줘'), 2);
    assert.equal(sheets('[NAME_1] [AMT_1]짜리 하나랑 [AMT_2]짜리 하나 끊어줘'), 1);
    assert.equal(sheets('[NAME_1] [AMT_1]짜리 50장 [AMT_2]짜리 2장 끊어줘'), null);
    assert.deepEqual([1, 2].map((n) => sheets(`[NAME_1] [AMT_1]짜리 하나랑 [NAME_${n}] [AMT_1]짜리 하나 끊어줘`)), [2, 1]);
    assert.deepEqual(['[BIZNO_1]', '[BIZNO_2]', '[NAME_1]'].map((who) => sheets(`${who} [AMT_1]짜리 하나랑 [BIZNO_2] [AMT_1]짜리 하나 끊어줘`)), [1, 2, 1]);
  });

  it('"였어", "이었어요"는 이름에 붙은 말이지 더 긴 이름이 아니다', () => {
    for (const said of ['[NAME_1]가 아니라 [NAME_2]였어 [AMT_1]', '[NAME_2]이었어 [AMT_1]', '[NAME_2]였어요', '[NAME_2]였는데 [AMT_1]', '[NAME_2]야 [AMT_1]', '[NAME_1] 말고 [NAME_2]로']) assert.equal(gluedName(said, '[NAME_2]'), false, said);
    for (const said of ['[NAME_2]인물산 [AMT_1]', '[NAME_2]상회 [AMT_1]']) assert.equal(gluedName(said, '[NAME_2]'), true, said);
  });

  it('부가세는 부가세를 두고 한 말에서만 읽는다. 마다했거나 배송비를 말했거나 여러 거래처를 함께 부른 줄이면 비운다', () => {
    const rows: Array<[string[], 'amount' | 'vat' | null, 'separate' | 'included' | null]> = [
      [['[NAME_1] 부가세 포함 [AMT_1] 끊어줘'], null, 'included'],
      [['[NAME_1] 부가세 포함 안 된 금액으로 [AMT_1] 끊어줘'], null, null],
      [['[NAME_1] [AMT_1] 부가세 포함된 거 아니야 끊어줘'], null, null],
      [['[NAME_1] [AMT_1] 부가세 포함 전 금액이야 끊어줘'], null, null],
      [['[NAME_1] [AMT_1] 부가세 포함 아님 끊어줘'], null, null],
      [['[NAME_1] [AMT_1] 부가세 포함 X 끊어줘'], null, null],
      [['[NAME_1] [AMT_1] 부가세 포함시키지 마 끊어줘'], null, null],
      [['[NAME_1] [AMT_1] 부가세 포함이야? 끊어줘'], null, null],
      [['[NAME_1] [AMT_1] 부가세 포함인지는 모르겠어 끊어줘'], null, null],
      [['[NAME_1] [AMT_1] 부가세 포함하면 [AMT_2]인데 끊어줘'], null, null],
      [['[NAME_1] [AMT_1] 부가세 별도인 거 아니야 끊어줘'], null, null],
      [['[NAME_1] 부가세 포함해서 [AMT_1]으로 끊어줘'], null, 'included'],
      [['[NAME_1] [AMT_1] 끊어줘 부가세 포함이에요'], null, null],
      [['[NAME_1]에 [AMT_1] 부가세 별도로 끊어주세요'], null, 'separate'],
      [['[NAME_1] 끊어줘', '배송비 포함 [AMT_1]'], 'amount', null],
      [['[NAME_1] 부가세 포함으로 끊어줘', '배송비 포함 [AMT_1]'], 'amount', 'included'],
      [['[NAME_1] 끊어줘', '[AMT_1] 포함이요'], 'amount', 'included'],
      [['별도로 해줘'], 'vat', 'separate'],
      [['[NAME_1]는 부가세 포함 [AMT_1], [NAME_2]는 [AMT_2] 끊어줘'], null, null],
      [['[NAME_1] [AMT_1] 부가세 포함, [BIZNO_1] [AMT_2] 끊어줘'], null, null],
      [['[NAME_1] [BIZNO_1] [AMT_1] 부가세 포함, [NAME_1] [BIZNO_2] [AMT_2] 끊어줘'], null, null],
      [['[NAME_1] [BIZNO_1] [AMT_1] 부가세 포함 끊어줘'], null, 'included'],
      [['[NAME_1]는 부가세 포함으로 고쳐주고 [NAME_1] [AMT_1] 끊어줘'], null, null],
      [['[NAME_1] [AMT_1]이고 부가세 포함으로 끊어줘'], null, 'included'],
    ];
    assert.deepEqual(rows.map(([lines, asked]) => [lines, asked, vatOf(lines, asked)]), rows);
    for (const [model, line, kept] of [['included', '부가세 별도 아니고 포함이에요', 'included'], ['separate', '부가세 포함 아니에요', 'separate'], ['included', '부가세 포함 아니에요', null], ['included', '부가세 포함이야?', null]] as const) assert.equal(vatTold(model, [line], null), kept, line);
  });

  it('부탁한 계산서가 남았을 때만 남았다고 한다. 물건값, 견줄 거래처, 미룬 건은 남은 계산서가 아니다', () => {
    const books = ['A상사', 'B상사', '다라상사'].map((name, i) => ({ recordId: `cp:${'abc'[i]}`, names: [name], bizNos: [syntheticBizNo(300 + i)], deleted: false }));
    const left = (said: string, made: Record<string, number[]>, told?: Set<string>) => {
      const red = new Redactor({ chatSessionId: 'left' }, { names: [] });
      const masked = red.apply(said.replace(/A상사|B상사|다라상사/g, (n) => red.map.token('NAME', n)), { frame: 'none' }).redacted;
      const text = leftOverText(red, masked, books as never, new Map(Object.entries(made).map(([k, v]) => [k, new Set(v)])), told);
      return text && text.replace(/\[(?:NAME|AMT)_\d+\]/g, (k) => red.map.valueOf(k) ?? k).replace(/ 계산서는 아직.*/, '');
    };
    const rows: Array<[string, Record<string, number[]>, string | null]> = [
      ['다라상사 처럼 A상사 20만원 끊어줘', { a: [200000] }, null],
      ['B상사랑 똑같이 A상사 10만원 끊어줘', { a: [100000] }, null],
      ['A상사 10만원 끊어서 B상사 메일로 보내줘', { a: [100000] }, null],
      ['A상사 의자 5만원짜리 2개 10만원 끊어줘', { a: [100000, 50000] }, null],
      ['A상사 의자 5만원짜리 2개 10만원 끊어줘', { a: [100000] }, null],
      ['A상사 재료비 6만원 인건비 4만원 10만원 끊어줘', { a: [100000] }, null],
      ['A상사 볼펜 20만원 배송비 3만원 끊어줘', { a: [200000] }, null],
      ['A상사 볼펜 20만원이랑 배송비 3만원 끊어줘', { a: [230000] }, null],
      ['A상사 200원짜리 하나랑 300원짜리 하나 끊어줘', { a: [200] }, '300원'],
      ['A상사 20만원, B상사 30만원 끊어줘', { a: [200000] }, 'B상사'],
      ['A상사 10만원, 20만원 끊어줘', { a: [100000] }, '20만원'],
      ['A상사 10만원이랑 20만원 끊어줘', { a: [100000] }, '20만원'],
      ['A상사랑 B상사 20만원씩 끊어줘', { a: [200000] }, 'B상사'],
      ['A상사, B상사 지난달처럼 끊어줘', { a: [5] }, 'B상사'],
      ['A상사 20만원 끊고 B상사도 끊어줘', { a: [200000] }, 'B상사'],
      ['A상사 10만원짜리 하나랑 20만원짜리 하나랑 30만원짜리 하나 끊어줘', { a: [100000, 200000] }, '30만원'],
      ['A상사 20만원 끊어주고 B상사 30만원 끊어줘', { a: [200000] }, 'B상사'],
      ['A상사 말고 B상사 20만원 끊어줘', { b: [200000] }, null],
      ['A상사 5만원 5만원 10만원 끊어줘', { a: [100000] }, null],
      ['A상사 B상사 현장 10만원 끊어줘', { a: [100000] }, null],
      ['B상사 20만원 보류하고 A상사 10만원 끊어줘', { a: [100000] }, null],
      ['A상사 B상사 20만원씩 끊어줘', { a: [200000] }, 'B상사'],
      ['A상사, B상사 20만원 끊어줘', { a: [200000] }, 'B상사'],
      ['A상사 123-45-67891 20만원, B상사 30만원 끊어줘', { a: [200000] }, 'B상사'],
      ['A상사 200원짜리 하나 300원짜리 하나 끊어줘', { a: [200] }, '300원'],
      ['A상사 재료비 6만원이랑 인건비 4만원 끊어줘', { a: [100000] }, null],
    ];
    assert.deepEqual(rows.map(([said, made]) => [said, made, left(said, made)]), rows);
    assert.equal(left('A상사, B상사 지난달처럼 끊어줘', { a: [5] }, new Set(['b'])), null);
  });

  it('고를 것이 없으면 "골라 주세요"를 빼고 묻는다', () => {
    assert.equal(askWithoutPick('날짜를 골라 주세요.', 'date', CHAT_AGENT_ASK_TEXT), '작성일은 며칠로 할까요?');
    assert.equal(askWithoutPick('어느 거래처로 할까요? 아래에서 골라 주셔도 돼요.', 'counterparty', CHAT_AGENT_ASK_TEXT), '어느 거래처로 할까요?');
  });
});
