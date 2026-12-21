import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { loadTheme, saveTheme } from '../apps/desktop/src/theme-pref.ts';
import { SHELL_METHODS } from '../apps/desktop/src/ipc.ts';

describe('화면 테마 저장', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sax-theme-'));
  const file = path.join(dir, 'sub', 'theme.json');

  it('파일이 없으면 시스템을 따른다', () => {
    assert.equal(loadTheme(file), 'system');
  });

  it('고른 테마를 저장하고 다시 읽는다', () => {
    saveTheme(file, 'dark');
    assert.equal(loadTheme(file), 'dark');
    saveTheme(file, 'light');
    assert.equal(loadTheme(file), 'light');
  });

  it('깨졌거나 모르는 값이면 시스템으로 돌아간다', () => {
    fs.writeFileSync(file, '{"theme":"blue"}');
    assert.equal(loadTheme(file), 'system');
    fs.writeFileSync(file, 'not json');
    assert.equal(loadTheme(file), 'system');
  });

  it('IPC는 세 값만 받는다', () => {
    assert.deepEqual(SHELL_METHODS['theme.set'].theme.of, ['system', 'light', 'dark']);
  });
});
