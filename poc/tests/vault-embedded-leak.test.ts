import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { scanDir } from '@sax/vault';
import { electronBin } from './electron-bin.ts';
import type { EmbeddedLeakRun } from './vault-embedded-leak-child.ts';

const root = path.resolve(import.meta.dirname, '..');

describe('앱 안 브라우저 누출 스캐너(실제 Electron, 가짜 포털)', () => {
  it('금고가 친 비밀번호와 글자 칸에 친 값은 앱을 끈 뒤 데이터 폴더 어디에도 없다', async (t) => {
    const bin = await electronBin();
    if (!bin) {
      assert.ok(!process.env.CI, 'CI에 Electron 실행 파일이 없다');
      t.skip('Electron 실행 파일이 없다(오프라인 설치)');
      return;
    }
    const base = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sax-embedded-leak-'));
    const userData = path.join(base, 'user-data');
    const resultFile = path.join(base, 'run.json');
    try {
      const r = spawnSync(bin, ['--conditions=development', path.join(root, 'tests/vault-embedded-leak-child.ts'), userData, resultFile], { cwd: root, encoding: 'utf8', timeout: 90_000 });
      assert.equal(r.status, 0, `${r.stderr}\n${r.stdout}`.slice(-2_000));
      const run = JSON.parse(await fs.readFile(resultFile, 'utf8')) as EmbeddedLeakRun;
      const control = await scanDir(userData, [run.savedByPage]);
      assert.ok(control.findings.some((f) => f.source.includes('sax-hometax')), '페이지가 일부러 저장한 값은 찾는다');
      assert.deepEqual((await scanDir(userData, [run.typedByVault, run.typedInTextField])).findings, []);
    } finally {
      await fs.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });
});
