import fs from 'node:fs';
import path from 'node:path';

export const DEV_ONLY_RE = /(^|[-/])(demo|e2e|measure|fixture|smoke|synthetic|mock|qa)([-.]|$)|poc\d+-measure/;

export function reachable(distDir, entry) {
  const seen = new Set();
  const stack = [path.join(distDir, path.relative('dist', entry))];
  const RE = /(?:import|export)\s[^'"]*?from\s*['"](\.[^'"]+)['"]|import\s*\(\s*['"](\.[^'"]+)['"]\s*\)|import\s+['"](\.[^'"]+)['"]/g;
  while (stack.length) {
    const f = stack.pop();
    if (seen.has(f) || !fs.existsSync(f)) continue;
    seen.add(f);
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(RE)) stack.push(path.resolve(path.dirname(f), m[1] ?? m[2] ?? m[3]));
  }
  return seen;
}
