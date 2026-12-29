import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

const read = (f: string) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

describe('화면 문구에 내부 코드·개발 용어가 없다(시연 전용 분기 밖)', () => {
  it('오류 토스트는 코드를 그대로 보이지 않는다: 화면 표 → 공통 표 → 일반 문장', () => {
    const shell = read('apps/desktop/static/shell/shell.js');
    assert.match(shell, /const human = \(e, table = \{\}\) => \{\s*const c = errText\(e\);\s*return table\[c\] \|\| COMMON_ERR\[c\] \|\| GENERIC_ERR;\s*\};/);
    assert.doesNotMatch(shell, /toast\(errText\([a-z]+\)\)/);
    assert.doesNotMatch(shell, /\?\? errText\(/);
    assert.doesNotMatch(shell, /\|\| errText\(/);
    assert.doesNotMatch(shell, /: errText\(e\)\);/);
  });
});
