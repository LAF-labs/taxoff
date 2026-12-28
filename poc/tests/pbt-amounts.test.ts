import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { chatInput, fixJosa, parseKrw, registerChatRecords } from '@sax/chat-core';
import { Redactor } from '@sax/redaction';
import * as remote from '@sax/remote';
import * as shell from '../apps/desktop/src/shell-model.ts';

const views = await import('../apps/desktop/static/shell/shell-views.js');

const GROUPS: Array<[number, string]> = [[1e12, '조'], [1e8, '억'], [1e4, '만'], [1, '']];
const comma = (n: number) => n.toLocaleString('en-US');
const unitWon = (n: number) => {
  const parts: string[] = [];
  let rest = n;
  for (const [u, name] of GROUPS) {
    const q = Math.floor(rest / u);
    rest -= q * u;
    if (q) parts.push(`${comma(q)}${name}`);
  }
  return `${parts.join(' ')}원`;
};
const amount = fc.integer({ min: 1, max: 9_000_000_000_000_000 });
const spoken = fc.oneof(
  amount.map((n) => ({ n, text: `${comma(n)}원` })),
  amount.map((n) => ({ n, text: unitWon(n) })),
  fc.integer({ min: 1, max: 9_000 }).chain((jo) => fc.integer({ min: 0, max: 9_999 }).map((eok) => ({ n: jo * 1e12 + eok * 1e8, text: `${comma(jo)}조${eok ? ` ${comma(eok)}억` : ''}원` }))),
);

const SINO = '영일이삼사오육칠팔구';
const gap = fc.constantFrom('', '', ' ');
const joined = (parts: string[], gaps: string[]) => parts.reduce((a, b, i) => a + gaps[i % gaps.length]! + b);
/** 1~9999를 숫자와 한글을 섞어 쓴 글("2백오십", "천2백", "백20") */
const underMan = (n: number) =>
  fc.record({ plain: fc.boolean(), ko: fc.array(fc.boolean(), { minLength: 4, maxLength: 4 }), cut: fc.integer({ min: 0, max: 5 }), gaps: fc.array(gap, { minLength: 3, maxLength: 3 }) }).map(({ plain, ko, cut, gaps }) => {
    if (plain) return String(n);
    const parts: string[] = [];
    let rest = n;
    for (const [i, [unit, word]] of ([[1000, '천'], [100, '백'], [10, '십']] as const).entries()) {
      if (parts.length && i === cut) break;
      const q = Math.floor(rest / unit);
      rest %= unit;
      if (q) parts.push(`${q === 1 ? '' : ko[i] ? SINO[q] : q}${word}`);
    }
    if (rest) parts.push(rest < 10 && ko[3] ? SINO[rest]! : String(rest));
    return joined(parts, gaps);
  });
const typed = fc.record({ man: fc.integer({ min: 1, max: 9_999 }), rest: fc.constantFrom(0, 0, 500, 3_000, 5_500, 9_900), a: gap, b: gap }).chain(({ man, rest, a, b }) =>
  fc.tuple(underMan(man), rest ? underMan(rest) : fc.constant('')).map(([m, r]) => ({ n: man * 1e4 + rest, text: `${man === 1 ? '' : m + a}만${r && b + r}원` })));
const amountsRead = (line: string, names = ['A상사', 'B상사']): Array<number | null> => {
  const red = new Redactor({ chatSessionId: 'pbt' });
  const t = chatInput(line);
  registerChatRecords(red, t, names.map((name, i) => ({ recordId: `cp:${i}`, names: [name], emails: [], bizNos: [] })));
  return [...red.apply(t, { frame: 'none' }).redacted.matchAll(/\[AMT_\d+\]/g)].map(([tok]) => parseKrw(red.map.valueOf(tok)!));
};

const parseShort = (s: string) => {
  const m = /^(−?)([\d,.]+)([만억조]?)원$/.exec(s);
  assert.ok(m, `모양: ${s}`);
  const unit = { '': 1, 만: 1e4, 억: 1e8, 조: 1e12 }[m[3] as '' | '만' | '억' | '조'];
  return { sign: m[1] ? -1 : 1, head: Number(m[2]!.replace(/,/g, '')), unit, value: (m[1] ? -1 : 1) * Number(m[2]!.replace(/,/g, '')) * unit };
};

describe('속성: 금액 글', () => {
  it('짧은 금액은 0이 아닌 값에 0이나 −0을 쓰지 않고, 앞 숫자는 1만 미만, 부호와 크기를 지킨다(#117)', () => {
    fc.assert(
      fc.property(fc.integer({ min: -9e15, max: 9e15 }), (v) => {
        const screen = views.shortWon(v);
        assert.equal(remote.shortWon(v), screen);
        const p = parseShort(screen);
        if (v === 0) return assert.equal(screen, '0원');
        assert.equal(p.sign, Math.sign(v));
        assert.ok(p.head > 0 && p.head < 1e4, screen);
        assert.ok(Math.abs(p.value - v) <= Math.max(0.05 * Math.abs(v), 0.5), `${v} → ${screen}`);
      }),
    );
  });

  it('조가 든 금액도 말한 그대로 원 단위로 읽는다(#105)', () => {
    fc.assert(fc.property(spoken, ({ n, text }) => assert.equal(parseKrw(text), n, text)));
  });

  it('조가 든 금액의 숫자는 하나도 모델로 가지 않는다(#105)', () => {
    fc.assert(
      fc.property(spoken, fc.constantFrom('', '일호유통에 ', '이번 달 매출 '), fc.constantFrom('', ' 발급해 줘', '으로 해 줘'), ({ text }, pre, post) => {
        const red = new Redactor({ chatSessionId: 'pbt' });
        const t = chatInput(`${pre}${text}${post}`);
        registerChatRecords(red, t, []);
        const out = String(red.apply(t, { frame: 'none' }).redacted).replace(/\[[A-Z]+_\d+\]/g, '');
        assert.doesNotMatch(out, /\d/, `${t} → ${out}`);
      }),
    );
  });

  it('숫자와 한글을 섞거나 띄어 쓴 금액은 말한 값 그대로 읽거나 묻는다. 다른 값으로 읽거나 둘로 나누지 않는다', () => {
    fc.assert(
      fc.property(typed, fc.constantFrom('A상사 ', 'A상사에 ', '금액은 ', '금액이 ', '12월 5일자로 ', '볼트 3개 ', '123-45-67890 '), fc.constantFrom('', ' 끊어줘', '으로 해 줘', '짜리 두 장'), ({ n, text }, pre, post) => {
        const line = `${pre}${text}${post}`;
        const got = amountsRead(line);
        assert.ok(got.length === 1 && (got[0] === n || (got[0] === null && /(?:^| )(?:[이칠]|[이삼]? ?십 ?일|\d{2,}) [십백천만]/.test(text))), `${line} → ${got.join(', ')}`);
      }),
      { numRuns: 1000 },
    );
  });

  it('금액 옆의 날짜, 개수, 번호, 다른 금액은 금액에 붙이지 않는다', () => {
    for (const [line, want] of [
      ['A상사 10만원 B상사 백20만원', [100_000, 1_200_000]], ['A상사 10만원 20만원', [100_000, 200_000]], ['100만, 200만', [1_000_000, 2_000_000]], ['공급가 100만 부가세 10만', [1_000_000, 100_000]],
      ['5일 백20만원', [1_200_000]], ['이십오일 백만원', [1_000_000]], ['12/5 10만원', [100_000]], ['2026-12-05 10만원', [100_000]], ['50만 12월 5일자로', [500_000]],
      ['볼트 백개 20만원', [200_000]], ['볼트 수량 3 10만원', [100_000]], ['20만 5장', [200_000]], ['50만 3 박스', [500_000]], ['302호 10만원', [100_000]],
      ['010-1234-5678 10만원', [100_000]], ['123-45-67890 50만원', [500_000]], ['금액이 20만원', [200_000]], ['금액이20만원', [200_000]], ['이 20만원은 뭐야', [200_000]], ['라온상사20만원', [200_000]],
      ['A상사 500,000 월세 끊어줘', [500_000]], ['A상사 1,500,000 월 임대료', [1_500_000]], ['A상사 1,000,000 일회용 컵', [1_000_000]], ['A상사 300,000 12월 5일자로', [300_000]],
      ['A상사 1억 이천만원으로 12월 5일자로', [120_000_000]], ['A상사 3만 오천 이사 비용', [35_000]], ['A상사 삼만 오천원 이사 비용', [35_000]], ['A상사 백만 십이월 오일자로', [1_000_000]],
      ['A상사 2026.12 3백만원 끊어줘', [3_000_000]], ['A상사 2026-12 1,500,000원 끊어줘', [1_500_000]], ['A상사 300,000 백 10개', [null]], ['A상사 1억 2 끊어줘', [null]],
      ['A상사 3만5000 개발비 끊어줘', [35_000]], ['A상사 120만 5000 월세 끊어줘', [1_205_000]], ['A상사 1억2000 장비 대여', [120_000_000]], ['A상사 볼펜 50만 2000개 끊어줘', [500_000]], ['A상사 50만 2026년 달력', [500_000]],
      ['A상사 110-123-456789 3백만원 끊어줘', [3_000_000]], ['A상사 계좌 123456-78-901234 300 만원 끊어줘', [3_000_000]], ['A상사 1002-345-678901 30,000 끊어줘', [30_000]], ['A상사 110-123-456789 1.5억원 끊어줘', [150_000_000]],
      ['A상사 1억 이천 원단 끊어줘', [120_000_000]], ['A상사 300만 장비 대여', [3_000_000]], ['A상사 300만 개발비 끊어줘', [3_000_000]], ['A상사 볼펜 50만 1,000개 끊어줘', [500_000]], ['A상사 3만 1,000cc 오일 끊어줘', [30_000]],
      ['A상사 5만원짜리 의자 백이십 개', [50_000]], ['A상사 의자 1,000 개 5만원', [50_000]], ['A상사 의자 10000개 5만원', [50_000]], ['A상사 전단지 만이천 장 30만원', [300_000]], ['A상사 500,000 건 끊어줘', [500_000]],
      ['A상사 150,000w 끊어줘', [150_000]], ['A상사 천막 1,000m2 5만원', [50_000]], ['A상사 이천 원이야', [2_000]],
      ['A상사 3만 5000 박스 끊어줘', [null]], ['A상사 1억2000 세대 청소', []], ['A상사 40만 백 포장 끊어줘', [null]], ['A상사 50만 7080 콘서트', [null]], ['A상사 삼만 오천 칠 공사', [null]],
      ['A상사 550,000 가구 납품 끊어줘', [550_000]], ['A상사 50만 가구 납품', [500_000]], ['A상사 삼백만 가구 끊어줘', [3_000_000]], ['A상사 330,000건 끊어줘', [330_000]], ['A상사 880,000 회로 설계', [880_000]], ['A상사 880,000 대가 청구', [880_000]], ['A상사 30만 회로 설계', [300_000]], ['A상사 30만 대가 청구', [300_000]], ['A상사 300만 건 끊어줘', [3_000_000]], ['A상사 1,500,000 2025-123456 끊어줘', [1_500_000]],
      ['A상사 500,000 매도 수수료', [500_000]], ['A상사 50,000 박스 제작 끊어줘', [50_000]], ['A상사 이번 달 550,000 세트 메뉴', [550_000]], ['A상사 의자 1,000개로 5만원', [50_000]],
      ['A상사,30만원', [300_000]], ['A상사,300,000원 끊어줘', [300_000]], ['A상사,300000 영상', [300_000]], ['A상사, 1 100 000원 끊어줘', [1_100_000]], ['A상사 1234,50000', []], ['50만원,30만원,20만원', [500_000, 300_000, 200_000]], ['A상사 1,5만원', [null]],
      ['테헤란로 123,50만원 끊어줘', [500_000]], ['신한 110-123-456789,30만원', [300_000]], ['010-1234-5678,30만원', [300_000]],
      ['A상사 3,000,000, 부가세 별도', [3_000_000]], ['A상사 3000000. 끊어줘', [3_000_000]],
      ['A상사 전단지 30만 오천 장 끊어줘', [null]], ['A상사 볼펜 오십만 천 개 끊어줘', [null]], ['A상사 전단지 오천 장 삼십만 끊어줘', [300_000]], ['A상사 35만 오천원에 이사 비용', [355_000]], ['A상사 300만원만 이사 비용', [3_000_000]], ['A상사 3만원이야 사장님', [30_000]],
      ['A상사 12만5000 26.12.28 끊어줘', [125_000]], ['A상사 99만8600 26-12-05 볼트', [998_600]], ['A상사 12만5000 110-123-456789', [125_000]], ['A상사 15,000 110-1234567 끊어줘', [15_000]],
    ] as const) assert.deepEqual(amountsRead(line), want, line);
  });

  it('거래처 이름이나 그와 한 글자 다른 말이 한글 금액 안에 있어도 금액은 통째로 읽는다', () => {
    for (const [name, line, want] of [
      ['삼백집', 'A상사 삼백오십만 오천원 끊어줘', 3_505_000], ['삼백집', '삼백집 삼백오십만원 끊어줘', 3_500_000], ['(주)천사', 'A상사 이천사백만 오천원 끊어줘', 24_005_000], ['백구', 'A상사 이백구십만 오천원 끊어줘', 2_905_000],
      ['천일상사', 'A상사 팔천일백사십삼만 사천원 끊어줘', 81_434_000], ['(주)삼천리', 'A상사 삼천오백만원 끊어줘', 35_000_000],
      ['삼천리', 'A상사 명함 12만삼천원 끊어줘', 123_000], ['오복원', 'A상사 명함 12만오천원 끊어줘', 125_000], ['천지원', 'A상사 간판 1억 천만원 끊어줘', 110_000_000], ['천지원', 'A상사 간판 천만원 끊어줘', 10_000_000], ['삼천리', '3만오천에 A상사 명함', 35_000],
      ['천일', '천일, 30만원 끊어줘', 300_000], ['천일', '천일원단 30만원 끊어줘', 300_000], ['365', '365, 30만원 끊어줘', 300_000],
    ] as const) assert.deepEqual(amountsRead(line, ['A상사', name]), [want], line);
  });

  it('날짜 바로 뒤의 금액은 날짜를 붙여 읽지 않는다. 어디부터 금액인지 알 수 없으면 값을 정하지 않는다', () => {
    const dates = ['12/5', '12/15', '1/3', '12.5', '12. 5', '12-5', '12월5일', '12월 5일자로', '5일', '12/5에', '26.12.5', '26. 12. 5', '26/12/5', '26-12-5', '2026.12.5', '2026-12-05', '20261205', '261205', '251205', '12/5~12/8', '(12/5)', 'M10', '볼트 5'];
    const amounts = [['300만원', 3_000_000], ['300만', 3_000_000], ['3000만원', 30_000_000], ['3백만원', 3_000_000], ['백20만원', 1_200_000], ['55만 5천원', 555_000], ['300,000원', 300_000], ['300 000원', 300_000], ['5000원', 5_000]] as const;
    for (const d of dates) for (const [a, n] of amounts) for (const gap of [' ', '']) {
      const line = `A상사 ${d}${gap}${a} 끊어줘`;
      const got = amountsRead(line);
      if (gap && !/^(?:M10|볼트 5|12\.5)$/.test(d)) assert.deepEqual(got, [n], line);
      else if (!/^(?:M10|볼트 5|(?:20)?2[56]1205|2026-12-05|12\.5|12\. 5)$/.test(d)) assert.ok(got.every((v) => v === n || v === null), `${line} → ${got.join(', ')}`);
    }
    for (const line of ['12/5300만원', '12-5300만원', '12.5300만원', '26.12.5300만원', '12. 5300만원', '12.5 백만원', '12.5백20만원', '12.55만5천원', '12. 5.3백만원', '12.053,000,000원', '10~20만원', '볼트 5 300원']) assert.deepEqual(amountsRead(line), [null], line);
    for (const [line, n] of [['550 000원', 550_000], ['1 100 000원', 1_100_000], ['55 0000원', 550_000], ['12.5만원', 125_000], ['1.5천원', 1_500], ['3.5백만원', 3_500_000], ['12000만원', 120_000_000]] as const) assert.deepEqual(amountsRead(line), [n], line);
  });

  it('다른 금액과 함께 붙여 쓴 날짜 여섯 자리와 여덟 자리는 금액이 아니다. "원"이 붙거나 혼자 있으면 금액이다', () => {
    for (const day of ['251205', '261205', '20251205']) for (const line of [`A상사 ${day}에 300만원`, `A상사 ${day}일자로 300만원 끊어줘`, `A상사 300만원 ${day}`, `A상사 300만원 ${day}로 끊어줘`, `A상사 (${day}) 300만원`, `${day} A상사 디자인 작업비 300만원`, `A상사 ${day} 3,000,000`]) assert.deepEqual(amountsRead(line), [3_000_000], line);
    for (const [line, want] of [['A상사 251205원', [251_205]], ['A상사 251205 끊어줘', [251_205]], ['A상사 300000', [300_000]], ['A상사 251205원 B상사 300만원', [251_205, 3_000_000]], ['A상사 251305 300만원', [251_305, 3_000_000]], ['A상사 251205 300만원 B상사 251210 200만원', [3_000_000, 2_000_000]]] as const) assert.deepEqual(amountsRead(line), want, line);
  });

  it('두 가지로 읽히는 금액은 값을 정하지 않는다', () => {
    for (const line of ['이 백만원', '십일 만원', '3만 5', '1 20만원', '1,5만원', '1,00,000원', '1.500만원', '1억 2천원', '백200만원', '10만20만원', '라온상사백만원', '금액이백20만원', '3만.5천원', '3만,5천원', '3만·5천', '12십만원', '12 백만원', '칠 백만원', '도구십만원', '300에 30만원', '강남대로 12 백만원']) assert.deepEqual(amountsRead(line), [null], line);
  });

  it('한글 이름 뒤 조사는 받침에 맞는 한 꼴만 쓴다(#109)', () => {
    const syllable = fc.integer({ min: 0xac00, max: 0xd7a3 }).map((c) => String.fromCharCode(c));
    const word = fc.array(syllable, { minLength: 1, maxLength: 6 }).map((xs) => xs.join(''));
    const pair = fc.constantFrom(['으로', '로'], ['은', '는'], ['이', '가'], ['을', '를'], ['과', '와'], ['이에요', '예요']);
    const want = (w: string, [withF, noF]: string[]) => {
      const jong = (w.charCodeAt(w.length - 1) - 0xac00) % 28;
      return withF === '으로' ? (jong === 0 || jong === 8 ? noF : withF) : jong === 0 ? noF : withF;
    };
    fc.assert(
      fc.property(word, pair, fc.boolean(), (w, p, askFirst) => {
        assert.equal(fixJosa(w, `${askFirst ? p[0] : p[1]} 거래처`), `${want(w, p)} 거래처`);
        assert.equal(views.josa(w, askFirst ? p[0] : p[1]), `${w}${want(w, p)}`);
        assert.ok(shell.UNKNOWN_CP_TEXT(w).startsWith(`${w}${want(w, ['은', '는'])} `), shell.UNKNOWN_CP_TEXT(w));
      }),
    );
  });
});
