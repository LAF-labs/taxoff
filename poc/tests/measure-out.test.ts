import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, it } from 'node:test';
import { COMMITTED_DIR, LOCAL_DIR } from './measure-out.ts';

describe('측정 산출물 출력 위치', () => {
  it('기본 출력 폴더는 git이 무시한다', () => {
    const probe = path.join(LOCAL_DIR, 'probe.json');
    assert.doesNotThrow(() => execFileSync('git', ['check-ignore', '-q', probe], { cwd: path.dirname(COMMITTED_DIR), stdio: 'pipe' }));
  });
});
