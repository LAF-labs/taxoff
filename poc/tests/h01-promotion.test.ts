import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const POC = path.resolve(import.meta.dirname, '..');
const SRC = path.join(POC, 'packages/engine/src');

describe('h01 공용 부분 이동(승격 점검 (라))', () => {
  it('h01 밖 엔진 소스에서 h01을 import하는 곳은 runs.ts(RunService)와 공개 index.ts뿐이다', () => {
    const users: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== 'h01') walk(p);
        } else if (/\.ts$/.test(e.name) && /from '\.{1,2}\/(?:\.\.\/)*h01\//.test(fs.readFileSync(p, 'utf8'))) users.push(path.relative(SRC, p).split(path.sep).join('/'));
      }
    };
    walk(SRC);
    assert.deepEqual(users.sort(), ['index.ts', 'runs.ts']);
  });
});
