import fs from 'node:fs';
import path from 'node:path';

const seen = new Map();
for (const log of process.argv.slice(2)) {
  for (const [, f, sec] of fs.readFileSync(log, 'utf8').matchAll(/파일 시간 (\S+\.test\.ts) (\d+)초/g)) seen.set(f, [...(seen.get(f) ?? []), Number(sec)]);
}
if (!seen.size) throw new Error('로그에 "파일 시간" 줄이 없다. scripts/run-tests.mjs로 돈 CI 잡 로그를 모두 준다');
const mean = (xs) => Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);
const out = Object.fromEntries([...seen].map(([f, xs]) => [f, mean(xs)]).sort((a, b) => b[1] - a[1]));
fs.writeFileSync(path.resolve(import.meta.dirname, '..', 'tests', 'test-durations.json'), JSON.stringify(out, null, 1) + '\n');
console.log(`파일 ${seen.size}개 기록, 합 ${Object.values(out).reduce((a, b) => a + b, 0)}초`);
