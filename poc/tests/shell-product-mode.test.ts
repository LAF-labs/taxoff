import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

const src = fs.readFileSync(new URL('../apps/desktop/src/shell-app.ts', import.meta.url), 'utf8');

describe('제품 모드: 견본 데이터 없음', () => {
  it('레지스트리 동기화(제품만): 기동 때 기다리지 않고 한 번, 15분마다, 절전 복귀, 실행 직전(15분 넘었으면 최대 10초)', () => {
    assert.match(src, /const REGISTRY_EVERY_MS = 15 \* 60_000;/);
    assert.match(src, /if \(fixture\) return Promise\.resolve\(\);\s*return \(registryInflight \?\?= host\s*\.rpc\('registry\.sync', \{\}\)/);
    assert.match(src, /void registrySync\('boot'\);/);
    assert.match(src, /setInterval\(\(\) => void registrySync\('timer'\), REGISTRY_EVERY_MS\)/);
    assert.match(src, /const onResume = \(\) => \{[^}]*?\n\s*void registrySync\('resume'\)\.then\(/);
    assert.match(src, /await registryFresh\(\);\s*(?:\/\/[^\n]*\n\s*)*await waitReverify\(\);\s*if \(warm\) \{\s*runs\.say\(id, WARM_WAIT_NOTE\);\s*await stopWarm\(\);\s*runs\.unsay\(id, WARM_WAIT_NOTE\);\s*\}[\s\S]{0,400}?const r = await runs\.prepare\(id\);/);
    assert.match(src, /setTimeout\(r, 10_000\)/);
    assert.match(src, /clearInterval\(registryTimer\);/);
  });
});
