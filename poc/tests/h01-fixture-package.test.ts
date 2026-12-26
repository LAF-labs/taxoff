import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { connectRunBrowser, PlaywrightPageReader, type RunBrowser } from '@sax/engine';
import { resolveTarget } from '@sax/engine/core';
import { startH01Fixture, type H01Fixture } from '../apps/desktop/src/h01-fixture.ts';
import { startHarness, type Harness } from './harness.ts';
import { loadH01Fixture } from './h01-fixture-package.ts';

describe('fixture H-01 패키지: 가짜 페이지에서 셀렉터 해석(금고 중계 + Chrome)', () => {
  let h: Harness;
  let fx: H01Fixture;
  let run: RunBrowser;
  before(async () => {
    fx = await startH01Fixture({ registry: { '2208162517': '가상거래처' }, supplier: { bizNo: '1234567890', name: '가상공급자' } });
    h = await startHarness();
    run = await connectRunBrowser(h.client);
  });
  after(async () => {
    await run?.browser.close().catch(() => {});
    await h?.close();
    await fx?.close();
  });

  it('발급 화면의 셀렉터 16개가 모두 정확히 한 요소로 풀리고 역할·이름(R-A1)이 맞다', async () => {
    const { pkg } = loadH01Fixture(fx.origin);
    await run.page.goto(`${fx.origin}/invoice/issue`, { waitUntil: 'load' });
    const reader = new PlaywrightPageReader(run.page);
    try {
      const misses: string[] = [];
      for (const k of Object.keys(pkg.selectors.entries)) {
        const r = await resolveTarget(reader, pkg.selectors, k);
        if (!r.ok) misses.push(`${k}:${r.code}`);
      }
      assert.deepEqual(misses, []);
    } finally {
      await reader.release();
    }
  });

  it('css 후보가 없어져도 role 후보로 같은 요소에 닿는다(두 번째 길)', async () => {
    const { pkg } = loadH01Fixture(fx.origin);
    await run.page.goto(`${fx.origin}/invoice/issue`, { waitUntil: 'load' });
    const reader = new PlaywrightPageReader(run.page);
    try {
      const dict = structuredClone(pkg.selectors);
      for (const e of Object.values(dict.entries)) e.candidates = e.candidates.filter((c) => c.kind === 'role');
      const misses: string[] = [];
      for (const k of Object.keys(dict.entries)) {
        const r = await resolveTarget(reader, dict, k);
        if (!r.ok) misses.push(`${k}:${r.code}`);
      }
      assert.deepEqual(misses, []);
    } finally {
      await reader.release();
    }
  });
});
