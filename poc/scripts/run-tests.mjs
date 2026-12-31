import fs from 'node:fs';
import path from 'node:path';
import { run as runTests } from 'node:test';
import { spec } from 'node:test/reporters';

const root = path.resolve(import.meta.dirname, '..');
for (const k of Object.keys(process.env)) if (/^(NODE_OPTIONS|NODE_EXTRA_CA_CERTS|NODE_USE_ENV_PROXY|https?_proxy|all_proxy)$/i.test(k)) delete process.env[k];
const files = [];
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.test.ts')) files.push(path.relative(root, p));
  }
};
walk(root);
const filter = process.argv.slice(2);
const chosen = filter.length ? files.filter((f) => filter.some((x) => f.includes(x))) : files;
const concurrency = process.env.SAX_TEST_CONCURRENCY || '1';
const norm = (f) => f.split(path.sep).join('/');
const durations = JSON.parse(fs.readFileSync(path.join(root, 'tests', 'test-durations.json'), 'utf8'));
const weight = (f) => durations[norm(f)] ?? 2;
const pick = (list, spec) => {
  const m = /^(\d+)\/(\d+)$/.exec(spec);
  if (!m || +m[1] < 1 || +m[1] > +m[2]) throw new Error(`SAX_TEST_SHARD=${spec}: i/n 꼴이어야 한다`);
  const [i, n] = [+m[1], +m[2]];
  const load = Array(n).fill(0);
  const out = [];
  for (const f of [...list].sort((a, b) => weight(b) - weight(a) || (norm(a) < norm(b) ? -1 : 1))) {
    const k = load.indexOf(Math.min(...load));
    load[k] += weight(f);
    if (k === i - 1) out.push(f);
  }
  console.log(`잡 ${i}/${n}: 파일 ${out.length}개, 예상 ${load[i - 1]}초(합, 동시 실행 전)`);
  return out;
};
const run = process.env.SAX_TEST_SHARD ? pick(chosen, process.env.SAX_TEST_SHARD) : chosen;
if (!run.length) process.exit(0);
if (run.some((f) => fs.readFileSync(path.join(root, f), 'utf8').includes('electron-bin'))) await import('electron').catch(() => {});
const waiting = new Set(run.map((f) => path.join(root, f)));
const seconds = new Map();
let ok = false;
const results = runTests({
  cwd: root,
  files: run,
  concurrency: Number(concurrency),
  timeout: Number(process.env.SAX_TEST_TIMEOUT_MS || 900000),
  execArgv: ['--conditions=development', '--test-force-exit', '--import=data:text/javascript,process.stdout._handle?.setBlocking?.(true)'],
});
results.on('test:summary', (s) => {
  if (!s.file) return void (ok = s.success);
  const file = path.resolve(root, s.file);
  waiting.delete(file);
  seconds.set(norm(path.relative(root, file)), Math.round(s.duration_ms / 1000));
});
results.compose(spec).pipe(process.stdout);
results.on('end', () => {
  const slow = [...seconds].filter(([, sec]) => sec >= 3).sort((a, b) => b[1] - a[1]);
  for (const [f, sec] of slow) console.log(`파일 시간 ${f} ${sec}초`);
  const stale = slow.filter(([f, sec]) => sec > 60 && sec > weight(f) * 2);
  if (process.env.SAX_TEST_SHARD && stale.length) console.log(`::warning::tests/test-durations.json이 낡아 잡이 고르게 나뉘지 않는다. scripts/test-durations.mjs로 새로 적는다: ${stale.map(([f, sec]) => `${f} ${weight(f)}→${sec}초`).join(', ')}`);
  for (const f of waiting) console.error(`✖ 시험 결과를 끝까지 보내지 않은 파일: ${path.relative(root, f)}`);
  process.exitCode = ok && !waiting.size ? 0 : 1;
});
