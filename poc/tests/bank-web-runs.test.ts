import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BANK_WEB_HUMAN_TURN_MS } from '@sax/engine';
import { BankWebRuns } from '../apps/desktop/src/bank-web.ts';

function harness() {
  let now = Date.parse('2026-12-22T02:55:51Z');
  const s = { busy: true, began: [] as string[], ready: [] as Array<{ reqId: string; runId: string | null }>, logs: [] as Array<[string, Record<string, unknown>]> };
  const runs = new BankWebRuns({
    rpc: async (m, p) => {
      if (m === 'bankWeb.runReady') s.ready.push({ reqId: String(p.reqId), runId: (p.runId as string | null) ?? null });
      return { ok: true };
    },
    control: async (m, p) => {
      if (m === 'run.begin') s.began.push(String(p.trigger));
      return {};
    },
    busy: () => s.busy,
    ended: () => {},
    log: (n, d) => s.logs.push([n, d]),
    now: () => now,
    sleep: async (ms) => {
      now += ms;
      await Promise.resolve();
    },
  });
  return { s, runs, at: () => now, later: (ms: number) => (now += ms) };
}

describe('은행 받기 금고 실행(ADR-095 결정 10): 사람이 누른 받기는 다른 실행이 끝나기를 기다린다', () => {
  it('맥 12-22 순서: PIN으로 잠금을 풀자 리포트 받기가 돈다 → [넣기] → 리포트가 끝나면 그 받기가 스스로 열린다. busy로 끝나지 않는다', async () => {
    const { s, runs, later } = harness();
    const waiting = runs.onEvent({ phase: 'run_needed', reqId: 'r1', unattended: false });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    assert.deepEqual(s.ready, [], '다른 실행이 도는 동안 답하지 않는다');
    later(12_000);
    s.busy = false;
    await waiting;
    assert.deepEqual(s.began, ['local']);
    assert.equal(s.ready.length, 1);
    assert.match(String(s.ready[0]!.runId), /^bank-/);
    assert.ok(s.logs.some(([n, d]) => n === 'main.bank_web_turn' && d.ready === true));
  });

  it('기다리는 동안 두 번째 청이 와도 실행은 하나만 열린다(두 번째는 첫 실행 뒤 차례)', async () => {
    const { s, runs } = harness();
    const a = runs.onEvent({ phase: 'run_needed', reqId: 'a', unattended: false });
    const b = runs.onEvent({ phase: 'run_needed', reqId: 'b', unattended: false });
    s.busy = false;
    await Promise.all([a, b]);
    assert.equal(s.began.length, 1);
    assert.deepEqual(s.ready.map((r) => r.runId === null).sort(), [false, true], '두 번째는 첫 실행이 끝나기를 기다리다 busy')
  });

  it('사람 없이 도는 받기는 기다리지 않고 busy로 답한다', async () => {
    const { s, runs } = harness();
    await runs.onEvent({ phase: 'run_needed', reqId: 'd', unattended: true });
    assert.deepEqual(s.ready, [{ reqId: 'd', runId: null }]);
    assert.deepEqual(s.began, []);
  });

  it('다른 실행이 끝까지(BANK_WEB_HUMAN_TURN_MS) 안 끝나면 busy로 답한다', async () => {
    const { s, runs, at } = harness();
    const start = at();
    await runs.onEvent({ phase: 'run_needed', reqId: 'x', unattended: false });
    assert.deepEqual(s.ready, [{ reqId: 'x', runId: null }]);
    assert.ok(at() - start >= BANK_WEB_HUMAN_TURN_MS);
    assert.ok(s.logs.some(([n, d]) => n === 'main.bank_web_turn' && d.ready === false));
  });
});
