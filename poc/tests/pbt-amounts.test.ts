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
