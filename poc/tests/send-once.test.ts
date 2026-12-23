import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { electronBin } from './electron-bin.ts';
import type { SendOnceRun } from './send-once-child.ts';

const root = path.resolve(import.meta.dirname, '..');

describe('발급 요청은 한 번만 나간다(실제 Electron)', () => {
  it('답 없이 연결이 끊겨도 앱 안 브라우저가 같은 요청을 다시 보내지 않는다', async (t) => {
    const bin = await electronBin();
    if (!bin) {
      assert.ok(!process.env.CI, 'CI에 Electron 실행 파일이 없다');
      t.skip('Electron 실행 파일이 없다(오프라인 설치)');
      return;
    }
    const base = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sax-send-once-'));
    const resultFile = path.join(base, 'run.json');
    try {
      const r = spawnSync(bin, ['--conditions=development', path.join(root, 'tests/send-once-child.ts'), path.join(base, 'user-data'), resultFile], { cwd: root, encoding: 'utf8', timeout: 90_000 });
      assert.equal(r.status, 0, `${r.stderr}\n${r.stdout}`.slice(-2_000));
      const run = JSON.parse(await fs.readFile(resultFile, 'utf8')) as SendOnceRun;
      assert.equal(run.free, 2, '지키지 않으면 Chromium이 한 번 더 보낸다(시험이 그 일을 재현한다)');
      assert.deepEqual(run.once, { fetch: 1, 'other-host': 1, 'sync-xhr': 1, form: 1, beside: 1 });
      assert.equal(run.guarded, true);
      assert.equal(run.slow, 'true', '먼저 나간 다른 요청은 끊지 않는다');
      assert.ok(run.afterCancel < 2_000, `기다리다 취소된 요청이 다음 요청을 늦추지 않는다(${run.afterCancel}ms)`);
      for (const agent of run.agents) assert.match(agent, /^Mozilla\/5\.0 \([^)]+\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/\d+\.0\.0\.0 Safari\/537\.36$/, '앱 이름이 무엇이든 크롬과 같은 이름을 보낸다');
      assert.equal(run.http, '1.1', 'HTTP/2는 새 연결에서도 답 없는 요청을 다시 보낸다');
    } finally {
      await fs.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });
});
