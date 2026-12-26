import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { LocateResponder } from '@sax/engine';
import type { Db } from '@sax/db';
import { drift, KEY, REAL_ID } from './h01-real-agentpath.ts';
import { realDryRun, type Outcome } from './h01-real-dryrun.ts';

const show = (o: Outcome) => `${o.end?.status}/${o.end?.code} steps=${o.steps.join(',')} journal=${o.journal.join(',')}`;

function fakeGateway(): LocateResponder & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async respond(t, req) {
      calls.push(t.id);
      const usage = { inputTokens: 1, outputTokens: 1 };
      if (t.id !== 'selector_repair') return { status: 'incomplete', toolCalls: [], replay: [], usage, reason: 'test:off' } as never;
      const text = String((req.messages[0]!.content[0] as { text: string }).text);
      const line = text.split('\n').find((l) => l.includes('edtLsatNmTop'));
      const id = line?.match(/#(\S+)/)?.[1];
      if (!id) return { status: 'completed', output: { outcome: 'not_found', risk_flags: [], candidates: [] }, toolCalls: [], replay: [], usage } as never;
      return { status: 'completed', output: { outcome: 'repaired', risk_flags: [], candidates: [{ kind: 'css', value: `#${id}`, name: '' }] }, toolCalls: [], replay: [], usage } as never;
    },
  };
}

const HEAL_ROW = 'heal.v1.hometax.invoice.issue';

describe('발급 사다리 0원 칸: 고친 선택자 기억(가짜 홈택스 예행)', () => {
  it('1회차 모델로 고침 → 기억, 2회차 같은 어긋남은 모델 0번·폴백 0번으로 끝까지', async () => {
    let saved: string | undefined;
    const g1 = fakeGateway();
    const o1 = await realDryRun({
      loggedIn: true, patchIssue: drift, locate: g1, maxMs: 300_000,
      afterRun: (db: Db) => {
        saved = db.prepare('SELECT value_json FROM settings WHERE key = ?').pluck().get(HEAL_ROW) as string | undefined;
      },
    });
    assert.equal(o1.end?.status, 'success', show(o1));
    assert.ok(o1.journal.includes('locate.found'), show(o1));
    assert.ok(o1.journal.includes('heal.learned'), show(o1));
    assert.ok(g1.calls.filter((c) => c === 'selector_repair').length >= 1);
    assert.ok(saved && JSON.parse(saved).entries[KEY].cand.value === `#${REAL_ID}`, saved);

    const g2 = fakeGateway();
    const o2 = await realDryRun({
      loggedIn: true, patchIssue: drift, locate: g2, maxMs: 300_000,
      beforeRun: (db: Db) => void db.prepare('INSERT INTO settings (key, value_json) VALUES (?, ?)').run(HEAL_ROW, saved!),
    });
    assert.equal(o2.end?.status, 'success', show(o2));
    assert.ok(o2.journal.includes('heal.seeded'), show(o2));
    assert.deepEqual(g2.calls, [], '2회차 모델 호출 없음');
    for (const ev of ['locate.asked', 'fallback.refind', 'fallback.checkpoint', 'judge.applied']) assert.ok(!o2.journal.includes(ev), `${ev} 없음: ${show(o2)}`);
    assert.ok(!o2.steps.some((s) => s.includes('!')), `실패한 스텝 없음: ${o2.steps.join(',')}`);
  });
});
