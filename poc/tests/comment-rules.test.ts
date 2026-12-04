import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compare, count, readBaseline, RULES, scan } from '../scripts/comment-check.mjs';

describe('새 주석을 더하지 않는다', () => {
  it('파일마다 // 주석이 기준선보다 늘지 않는다', () => {
    const hits = scan();
    const { worse } = compare(count(hits), readBaseline());
    const lines = worse.flatMap((w) => [`${w.file}: ${w.base} → ${w.now}`, ...hits.filter((h) => h.file === w.file).map((h) => `  ${h.file}:${h.line}  ${h.text}`)]);
    assert.deepEqual(lines, [], `${RULES['line-comment']}\n${lines.join('\n')}`);
  });
});
