import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const POC = path.resolve(import.meta.dirname, '..');

const DOT = '·';

const DIRS = [
  'apps/desktop/src',
  'apps/desktop/static/shell',
  'packages/chat-core/src',
  'packages/bundle/src',
  'packages/daemon/src',
  'packages/engine/src/bank',
  'packages/engine/src/issue',
  'packages/engine/src/codef',
];
const FILES = ['packages/engine/src/documents.ts', 'services/account/src/pg-toss.ts'];

const SKIP_FILES: Record<string, string> = {
  'apps/desktop/src/tokens.gen.ts': '디자인 토큰 생성물(설명 주석)',
  'apps/desktop/src/docparse-e2e.ts': '개발용 점검 이름(사용자에게 안 보임)',
};

const ALLOW_LINE: Array<{ file: string; re: RegExp; why: string }> = [
  { file: 'packages/chat-core/src/cert-docs.ts', re: /건강보험·국민연금공단제출용|소득·세액 공제확인서|출자금·예탁금 과세특례/, why: '홈택스가 주는 용도 선택지 값과 서류 정식 이름' },
  { file: 'apps/desktop/src/counterparty-book.ts', re: /split\(\/\[/, why: '거래처 이름 구분 문자를 읽는 정규식' },
  { file: 'packages/chat-core/src/reply-check.ts', re: /\[·ㆍ\]/, why: '모델이 쓴 가운데점을 쉼표로 바꾸는 정규식' },
  { file: 'packages/bundle/src/request-paste.ts', re: /PATTERN = new RegExp|\.split\(\/\\r\?\\n/, why: '붙여 넣은 글을 읽는 정규식' },
];

const walk = (dir: string, out: string[]): void => {
  for (const e of fs.readdirSync(path.join(POC, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) {
      if (e.name !== 'node_modules' && e.name !== 'dist') walk(rel, out);
    } else if (/\.(ts|tsx|js|mjs|html)$/.test(e.name)) out.push(rel);
  }
};

const isComment = (line: string): boolean => {
  const s = line.trimStart();
  return s.startsWith('//') || s.startsWith('*') || s.startsWith('/*');
};

const uiFiles = (): string[] => {
  const files: string[] = [...FILES];
  for (const d of DIRS) walk(d, files);
  assert.ok(files.length > 100, `점검 대상이 너무 적다: ${files.length}`);
  return files.filter((f) => !(f in SKIP_FILES));
};

const offending = (has: (line: string) => boolean, allow: typeof ALLOW_LINE): string[] => {
  const bad: string[] = [];
  for (const f of uiFiles()) {
    const lines = fs.readFileSync(path.join(POC, f), 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (!has(line) || isComment(line)) return;
      if (allow.some((a) => a.file === f && a.re.test(line))) return;
      bad.push(`${f}:${i + 1}: ${line.trim().slice(0, 100)}`);
    });
  }
  return bad;
};

const assertAllowUsed = (has: (line: string) => boolean, allow: typeof ALLOW_LINE): void => {
  for (const a of allow) {
    const hit = fs.readFileSync(path.join(POC, a.file), 'utf8').split('\n').some((l) => has(l) && !isComment(l) && a.re.test(l));
    assert.ok(hit, `${a.file}: 예외(${a.why})가 더는 필요 없다. 목록에서 지운다`);
  }
};

const hasDot = (line: string): boolean => line.includes(DOT);

describe('사용자에게 보이는 문구에 가운데점(·)을 쓰지 않는다', () => {
  it('화면·카드·표·알림 문구 파일에는 가운데점이 없다', () => {
    const bad = offending(hasDot, ALLOW_LINE);
    assert.deepEqual(bad, [], `가운데점은 공백, 쉼표, 줄바꿈, 슬래시 중 자연스러운 것으로 바꾼다:\n${bad.join('\n')}`);
  });

  it('예외 목록은 실제로 쓰이고 있다', () => {
    assertAllowUsed(hasDot, ALLOW_LINE);
    for (const f of Object.keys(SKIP_FILES)) assert.ok(fs.existsSync(path.join(POC, f)), `${f}가 없다`);
  });
});

const TEAR = /[떼뗐뗀뗄]/u;
const TEAR_ALLOW: typeof ALLOW_LINE = [
  { file: 'packages/chat-core/src/rules.ts', re: /_RE = \//, why: '사장님 말에서 발급 요청을 읽는 정규식' },
];
const hasTear = (line: string): boolean => TEAR.test(line);

describe('서류를 받는 일은 화면과 대화에서 "발급"이라 쓴다', () => {
  it('화면·카드·대화 문구 파일에 "떼기", "뗐어요" 꼴이 없다', () => {
    const bad = offending(hasTear, TEAR_ALLOW);
    assert.deepEqual(bad, [], `"떼다" 대신 "발급"으로 쓴다:\n${bad.join('\n')}`);
  });

  it('예외 목록은 실제로 쓰이고 있다', () => {
    assertAllowUsed(hasTear, TEAR_ALLOW);
  });
});
