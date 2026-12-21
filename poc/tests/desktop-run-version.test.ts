import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { recordRuns, runVersion } from '../apps/desktop/src/run-version.ts';

describe('앱 판(레지스트리 minAppVersion·폰 hello)', () => {
  it('패키지된 앱은 SAX_DEV_APP_VERSION을 무시하고, 개발 빌드는 x.y.z 형식만 받는다', () => {
    const real = () => '0.0.0';
    assert.equal(runVersion(true, { SAX_DEV_APP_VERSION: '9.9.9' }, () => '0.1.35'), '0.1.35');
    assert.equal(runVersion(false, { SAX_DEV_APP_VERSION: '0.1.35' }, real), '0.1.35');
    assert.equal(runVersion(false, {}, real), '0.0.0');
    for (const bad of ['0.1', '0.1.35-beta', ' 0.1.35', 'v0.1.35']) assert.equal(runVersion(false, { SAX_DEV_APP_VERSION: bad }, real), '0.0.0', bad);
  });

  it('실홈택스 녹화(ADR-097)는 개발판에서 SAX_RECORD=1일 때만 켜고, 설치본은 무엇을 줘도 녹화하지 않는다', () => {
    assert.equal(recordRuns(false, { SAX_RECORD: '1' }), true);
    for (const v of ['', '0', 'true', 'yes']) assert.equal(recordRuns(false, { SAX_RECORD: v }), false, v);
    assert.equal(recordRuns(true, { SAX_RECORD: '1' }), false);
  });
});
