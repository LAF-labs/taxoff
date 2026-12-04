import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { compare, count } from './design-check.mjs';

const POC = path.resolve(import.meta.dirname, '..');
export const BASELINE_PATH = path.join(POC, 'tests/comment-baseline.json');
export const RULES = {
  'line-comment': '새 // 주석을 더하지 않는다. 이름, 함수, 타입으로 읽히게 고친다. 바꿀 수 없는 바깥 사정의 이유와 린트 지시문만 남긴다.',
};
const SKIP_DIR = new Set(['node_modules', 'dist', 'e2e-dist', 'fixtures', 'scratch']);
const SOURCE = /\.(ts|tsx|js|mjs|cjs)$/;
const DIRECTIVE = /^\/\/\s*(eslint-|@ts-|prettier-ignore|#)|^\/\/\//;

const walk = (dir, out) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || SKIP_DIR.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (SOURCE.test(e.name) && !e.name.includes('.gen.')) out.push(p);
  }
};

function lineComments(file) {
  const text = fs.readFileSync(file, 'utf8');
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind);
  const seen = new Map();
  const take = (ranges) => {
    for (const r of ranges ?? []) if (r.kind === ts.SyntaxKind.SingleLineCommentTrivia) seen.set(r.pos, text.slice(r.pos, r.end));
  };
  const visit = (node) => {
    take(ts.getLeadingCommentRanges(text, node.getFullStart()));
    take(ts.getTrailingCommentRanges(text, node.getEnd()));
    ts.forEachChild(node, visit);
  };
  visit(sf);
  take(ts.getLeadingCommentRanges(text, sf.endOfFileToken.getFullStart()));
  return [...seen].filter(([, c]) => !DIRECTIVE.test(c)).map(([pos, c]) => ({ line: sf.getLineAndCharacterOfPosition(pos).line + 1, text: c.slice(0, 160) }));
}

export function scan() {
  const files = [];
  walk(POC, files);
  return files.sort().flatMap((f) => {
    const file = path.relative(POC, f).split(path.sep).join('/');
    return lineComments(f).map((c) => ({ rule: 'line-comment', file, ...c }));
  });
}

export const readBaseline = () => JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
export { compare, count };

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const hits = scan();
  const now = count(hits);
  const { worse, better } = compare(now, readBaseline());
  if (process.argv.includes('--update')) {
    for (const w of worse) console.error(`주석이 늘어 기준선을 쓰지 않았어요. ${w.file}: ${w.base} → ${w.now}`);
    if (worse.length) process.exit(1);
    fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(now, null, 2)}\n`);
    console.log(`기준선을 다시 썼어요: ${hits.length}곳`);
  } else {
    if (process.argv.includes('--list')) for (const h of hits) console.log(`${h.file}:${h.line}\t${h.text}`);
    for (const w of worse) {
      console.error(`${w.file}: ${w.base} → ${w.now}. ${RULES[w.rule]}`);
      for (const h of hits.filter((x) => x.file === w.file)) console.error(`  ${h.file}:${h.line}  ${h.text}`);
    }
    for (const b of better) console.log(`줄었어요 ${b.file}: ${b.base} → ${b.now}. node scripts/comment-check.mjs --update 로 기준선을 낮춰 주세요.`);
    if (worse.length) process.exit(1);
  }
}
