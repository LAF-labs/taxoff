import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BizFind, type BizFindPorts } from '../apps/desktop/src/biz-find.ts';

type RunEv = { type?: string; runId?: string; status?: string; code?: string; biz?: unknown };
const BIZ = { bizNo: '1234567891', name: '가나다컴퍼니', rep: '김대표', address: '서울', bizType: '서비스', bizItem: '소프트웨어', email: 'tax@ganada.example' };

function harness(o: { found?: unknown; status?: string; handoff?: string; busy?: boolean; hold?: boolean } = {}) {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const listeners = new Set<(e: RunEv) => void>();
  const logs: Array<Record<string, unknown>> = [];
  const emit = (e: RunEv) => listeners.forEach((l) => l(e));
  const ports: BizFindPorts = {
    rpc: async (m, p) => {
      calls.push([m, p]);
      const runId = String(p.runId);
      if (m === 'run.startFind' && !o.hold)
        setTimeout(() => {
          if (o.handoff) return emit({ type: 'handoff', runId, code: o.handoff });
          if (o.found !== undefined) emit({ type: 'found', runId, biz: o.found });
          emit({ type: 'end', runId, status: o.status ?? 'success' });
        }, 0);
      if (m === 'run.stop') setTimeout(() => emit({ type: 'end', runId, status: 'stopped' }), 0);
      return {};
    },
    control: async (m, p) => {
      calls.push([m, p]);
      return {};
    },
    onRun: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    busy: () => o.busy ?? false,
    log: (_n, d) => logs.push(d),
  };
  return { find: new BizFind(ports), calls, logs, listeners };
}

describe('처음 설정의 사업자번호 찾기(공동인증서로 홈택스에서)', () => {
  it('금고 실행을 열고 엔진에 고른 인증서 이름으로 찾기를 시킨 뒤, 찾은 사업자를 돌려주고 금고 실행을 닫는다', async () => {
    const h = harness({ found: BIZ });
    assert.deepEqual(await h.find.run('가나다컴퍼니()0001234567891'), { result: 'found', biz: BIZ });
    assert.deepEqual(h.calls.map(([m]) => m), ['run.begin', 'run.startFind', 'run.end']);
    assert.deepEqual(h.calls[0]![1], { runId: h.calls[1]![1].runId, trigger: 'local' });
    assert.equal(h.calls[1]![1].certName, '가나다컴퍼니()0001234567891');
    assert.equal(h.calls[2]![1].runId, h.calls[1]![1].runId);
    assert.equal(h.listeners.size, 0);
    assert.equal(h.find.runId, null);
  });

  it('로그인은 됐는데 공급자 칸이 비었으면 none, 실행이 실패하면 failed(까닭을 남긴다)', async () => {
    assert.deepEqual(await harness({ found: null }).find.run('x'), { result: 'none' });
    const failed = harness({ status: 'failed' });
    assert.equal((await failed.find.run('x')).result, 'failed');
    assert.equal(failed.logs[0]?.result, 'failed');
  });

  it('홈택스가 비밀번호가 틀렸다고 하면 멈추고 password, 다른 손 차례도 멈추고 failed', async () => {
    const wrong = harness({ handoff: 'sign.password_wrong' });
    assert.deepEqual(await wrong.find.run('x'), { result: 'password', code: 'sign.password_wrong' });
    assert.ok(wrong.calls.some(([m]) => m === 'run.stop'));
    assert.deepEqual(await harness({ handoff: 'sign.password_retry_limit' }).find.run('x'), { result: 'failed', code: 'sign.password_retry_limit' });
  });

  it('[그만두기]는 실행을 멈추고 stopped. 다른 실행이 돌고 있으면 시작하지 않는다', async () => {
    const h = harness({ hold: true });
    const p = h.find.run('x');
    await new Promise((r) => setTimeout(r, 5));
    assert.ok(h.find.runId);
    await h.find.stop();
    assert.deepEqual(await p, { result: 'stopped' });
    const busy = harness({ busy: true });
    assert.deepEqual(await busy.find.run('x'), { result: 'failed', code: 'busy' });
    assert.deepEqual(busy.calls, []);
  });
});
