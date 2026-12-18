import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { APP_FEATURES, OPEN_SCREENS, PHONE_SCREENS, SOON_FEATURES } from '@sax/chat-core';
import { FEATURE_PROMPTS, featureSection, readFeatureSection } from '@sax/model';
import { SCREEN_TARGET } from '../apps/desktop/static/shell/shell-screens.js';

describe('앱 기능 표(APP_FEATURES)', () => {
  it('화면 이름은 겹치지 않고 도구 표의 목록과 같다', () => {
    const ids = APP_FEATURES.map((f) => f.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const id of ids) assert.match(id, /^[a-z][a-z_]*$/, id);
    assert.deepEqual([...OPEN_SCREENS, ...PHONE_SCREENS].sort(), APP_FEATURES.filter((f) => !('screen' in f)).map((f) => f.id).sort());
  });
  it('할 수 있는 일은 사장님 말로 적는다(앱 안 용어·가운데점 없이)', () => {
    for (const f of APP_FEATURES) {
      assert.ok(f.name.trim() && f.can.trim(), f.id);
      assert.doesNotMatch(f.can, /·/, f.id);
      assert.doesNotMatch(`${f.name} ${f.can}`, /ref|status|슬롯|토큰|장부|RPC/, f.id);
    }
  });
  it('아직 없는 것은 열 화면이 없다', () => {
    for (const name of SOON_FEATURES) assert.ok(!APP_FEATURES.some((f) => f.name === name), name);
  });
});

describe('셸 창이 renderer 묶음을 다 받는다', () => {
  it('static/shell이 서로 들여오는 파일은 모두 FILES에 있다(빠지면 화면이 빈 채로 뜬다)', () => {
    const dir = new URL('../apps/desktop/static/shell/', import.meta.url);
    const served = fs.readFileSync(new URL('../apps/desktop/src/shell-app.ts', import.meta.url), 'utf8');
    const missing: string[] = [];
    for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.js'))) {
      const text = fs.readFileSync(new URL(name, dir), 'utf8');
      for (const m of text.matchAll(/from '\.\/([\w.-]+\.js)'/g)) if (!served.includes(`'/${m[1]}':`)) missing.push(`${name} -> ${m[1]}`);
    }
    assert.deepEqual(missing, []);
  });
});

describe('기능 표와 머리말·셸이 어긋나지 않는다', () => {
  it('대화 머리말의 화면 토막이 표에서 나온 것과 같다(어긋나면 scripts/features-prompt.ts를 돌린다)', () => {
    for (const p of FEATURE_PROMPTS) assert.equal(readFeatureSection(p.file, p.use), featureSection(p.where, p.use), p.file.pathname);
  });
  it('PC 화면마다 셸이 열 곳을 알고, 모르는 이름은 없다', () => {
    assert.deepEqual(Object.keys(SCREEN_TARGET).sort(), [...OPEN_SCREENS].sort());
    for (const [id, t] of Object.entries(SCREEN_TARGET)) assert.equal([t.tab, t.view, t.guide, t.panel].filter(Boolean).length, 1, id);
  });
});
