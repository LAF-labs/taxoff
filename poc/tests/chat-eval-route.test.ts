import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';
import { ROUTE_CASES } from './chat-eval/route/cases.ts';
import { type RouteRow } from './chat-eval/route/score.ts';

const run = promisify(execFile);
const TOOL = path.join(import.meta.dirname, 'chat-eval/route/run.ts');
const node = (args: string[]) => run(process.execPath, ['--conditions=development', TOOL, ...args], { env: { PATH: process.env.PATH ?? '' }, timeout: 60_000 });

describe('대화 판정 평가 A층', () => {
  it('러너: --estimate는 모델 없이 세 대상의 예상 비용을, --fake는 배선과 보고서를 낸다', async () => {
    for (const target of ['draft', 'intent', 'agent']) {
      const r = await node([`--target=${target}`, '--estimate']);
      const e = JSON.parse(r.stdout) as { calls: number; usd: number };
      assert.equal(e.calls, ROUTE_CASES.length);
      assert.ok(e.usd > 0 && e.usd < 3, `${target} ${e.usd}`);
    }
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'chat-eval-route-'));
    try {
      const out = path.join(dir, 'r.json');
      await node(['--target=draft', '--fake', '--limit=5', `--out=${out}`]);
      const rep = JSON.parse(fs.readFileSync(out, 'utf8')) as { summary: { model: string; score: { n: number; errors: number } }; rows: RouteRow[] };
      assert.deepEqual([rep.summary.model, rep.summary.score.n, rep.summary.score.errors, rep.rows.length], ['fake', 5, 0, 5]);
      assert.deepEqual([rep.rows[0]!.act, rep.rows[0]!.domain, rep.rows[0]!.corrects, rep.rows[0]!.advice], [{ got: 'task', conf: 0.9 }, { got: 'invoice', conf: 0.9 }, 0.1, 0.05]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
