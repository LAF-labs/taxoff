import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { PORTALS, policyFreshness, runPermit, type Policy, type PortalMode } from '@sax/engine/core';
import { POLICY_EXAMPLE } from './core-fixtures.ts';

const policy = structuredClone(POLICY_EXAMPLE) as unknown as Policy;
const expiresAt = Date.parse(policy.expiresAt);
const mode = fc.constantFrom<PortalMode>('auto', 'assisted', 'postprocess');

describe('속성: 정책 만료', () => {
  it('정책이 만료된 지 얼마가 지나도 PC가 돌릴 수 있는 일은 만료 전과 같다(#83)', () => {
    fc.assert(
      fc.property(fc.constantFrom(...PORTALS), fc.dictionary(fc.constantFrom(...PORTALS), mode), fc.boolean(), fc.integer({ min: 0, max: 3 * 365 * 24 }), (portal, ceiling, killed, hoursAfter) => {
        const status = { portalModeCeiling: ceiling, killPlaybooks: killed ? ['h01.issue'] : [] };
        const late = runPermit(status, portal, 'h01.issue', { policy, freshness: policyFreshness(policy, expiresAt + hoursAfter * 3_600_000) });
        assert.deepEqual(late, runPermit(status, portal, 'h01.issue', { policy, freshness: 'fresh' }));
      }),
    );
  });
});
