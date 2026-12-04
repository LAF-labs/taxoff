import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { shortWon as docShortWon } from '@sax/remote';

const { shortWon: screenShortWon } = await import('../apps/desktop/static/shell/shell-views.js');

const CASES: Array<[number, string]> = [
  [0, '0원'],
  [-100, '−100원'],
  [8_000, '8,000원'],
  [10_000, '1만원'],
  [-12_340_000, '−1,234만원'],
  [99_994_999, '9,999만원'],
  [99_995_000, '1억원'],
  [123_456_789_012, '1,235억원'],
  [999_960_000_000, '1조원'],
  [1_250_000_000_000, '1.3조원'],
];

describe('짧은 금액(화면과 PDF가 같은 글)', () => {
  it('1만원 아래는 원 그대로, 반올림이 1만이 되면 윗 단위로 올리고, 빼기는 −', () => {
    for (const [v, want] of CASES) {
      assert.equal(screenShortWon(v), want, `화면 ${v}`);
      assert.equal(docShortWon(v), want, `PDF ${v}`);
    }
  });
});
