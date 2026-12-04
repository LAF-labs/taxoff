import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const REPO = path.resolve(import.meta.dirname, '../..');
const ADR_DIR = path.join(REPO, 'sovereign-ax/design/adr');
const NEVER_USED = new Set([30, 65]);
const ROOT_DOCS = ['AGENTS.md', 'CLAUDE.md'];
const ROOT_BUDGET = 1600;
const OUR_REPOS = new Set(['taxoff', 'taxoff-mobile']);

const read = (rel: string): string => fs.readFileSync(path.join(REPO, rel), 'utf8');

describe('ADR 목록(adr/README.md)', () => {
  const files = fs.readdirSync(ADR_DIR).filter((f) => f.startsWith('ADR-'));
  const rows = [...read('sovereign-ax/design/adr/README.md').matchAll(/^\| \[ADR-(\d+)\]\(([^)]+)\) \|/gm)].map((m) => ({ id: Number(m[1]), file: m[2] }));

  it('ADR 파일마다 목록에 같은 번호의 줄이 하나 있다', () => {
    const bad = files.filter((f) => rows.filter((r) => r.file === f && f.startsWith(`ADR-${String(r.id).padStart(3, '0')}-`)).length !== 1);
    assert.deepEqual(bad, [], '새 ADR은 같은 PR에서 README 표에 한 줄을 더한다');
    assert.deepEqual(rows.map((r) => r.file).filter((f) => !files.includes(f)), [], '목록이 없는 파일을 가리킨다');
  });

  it('번호는 겹치지 않고, 새 번호는 마지막 다음 번호다', () => {
    const ids = files.map((f) => Number(/^ADR-(\d{3})-[a-z0-9-]+\.md$/.exec(f)?.[1] ?? NaN));
    assert.ok(ids.every(Number.isInteger), `파일 이름은 ADR-000-영문-소문자.md 꼴이다: ${files.filter((_, i) => !Number.isInteger(ids[i]))}`);
    assert.equal(new Set(ids).size, ids.length, '같은 번호의 ADR이 둘이다. 나중에 합쳐지는 쪽이 번호를 올린다');
    const gaps = Array.from({ length: Math.max(...ids) }, (_, i) => i + 1).filter((n) => !ids.includes(n) && !NEVER_USED.has(n));
    assert.deepEqual(gaps, [], '건너뛴 번호가 있다');
  });
});

describe('루트 에이전트 문서(AGENTS.md, CLAUDE.md)', () => {
  it('자동 검사가 못 잡는 것만 적어 짧게 둔다', () => {
    const bytes = ROOT_DOCS.reduce((n, f) => n + Buffer.byteLength(read(f)), 0);
    assert.ok(bytes <= ROOT_BUDGET, `${bytes}바이트 > ${ROOT_BUDGET}. 규칙을 더하려면 먼저 시험이나 검사로 만들 수 있는지 본다`);
  });

  it('가리키는 경로와 저장소가 모두 있다', () => {
    const missing: string[] = [];
    for (const f of ROOT_DOCS) {
      const text = read(f);
      for (const m of text.matchAll(/`([^`\s]+)`|\]\((?!https?:)([^)\s]+)\)|^@(\S+)$/gm)) {
        const ref = m[1] ?? m[2] ?? m[3];
        if (fs.existsSync(path.join(REPO, ref.split('/')[0])) && !fs.existsSync(path.join(REPO, ref))) missing.push(`${f}: ${ref}`);
      }
      for (const m of text.matchAll(/github\.com\/LAF-labs\/([\w.-]+)/g)) if (!OUR_REPOS.has(m[1])) missing.push(`${f}: 저장소 ${m[1]}`);
    }
    assert.deepEqual(missing, []);
  });
});
