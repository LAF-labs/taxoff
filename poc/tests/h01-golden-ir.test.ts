import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import type { GateRequest, RunEvent, RunService } from '@sax/engine';
import type { H01Fixture } from '../apps/desktop/src/h01-fixture.ts';
import { C, goldenRuns, SUPPLIER, type Side } from './h01-golden-setup.ts';

describe('IR 조율기만의 길(가짜 H-01 페이지): 다시 승인, 발급 잠금, 미리 로그인', () => {
  const t = goldenRuns();
  const { sides, next, gateFor, endOf, approval, observe } = t;
  let fx: H01Fixture;
  before(() => {
    ({ fx } = t.live());
  });

  const ledgerIs = (s: Side, runId: string, state: string) => next(() => (s.runs.inspect(runId).ledger === state ? true : undefined));

  it('[IR ①] 발급 안 됨 → s11로 돌아가 두 번째 게이트: 카드에 $dup.priorNotCommitted, 첫 승인으로는 못 넘고 새 승인으로만 발급한다', async () => {
    const s = sides.ir;
    let first: GateRequest | null = null;
    const sourced = s.sourced;
    const o = await observe(s, 'C', 910_000, async (req, runId, runs) => {
      first = req!;
      assert.deepEqual(runs.answer(approval(req!)), { ok: true });
      const again = await gateFor(s, runId, 1);
      fx.knobs.failIssue = false;
      assert.notEqual(again.reqId, first.reqId, '새 게이트 요청');
      assert.ok(again.fields.some((f) => f.fieldKey === '$dup.priorNotCommitted' && f.value === 'true'), '이전 시도는 발급되지 않았다는 표시');
      assert.ok(!first.fields.some((f) => f.fieldKey === '$dup.priorNotCommitted'), '첫 카드에는 없다');
      assert.equal(runs.answer(approval(first)).ok, false, '첫 승인 근거를 다시 써도 두 번째 게이트는 열리지 않는다');
      assert.deepEqual(runs.answer(approval(again)), { ok: true });
    }, { firstGateMs: 60_000, knob: { set: () => (fx.knobs.failIssue = true), reset: () => (fx.knobs.failIssue = false) } });
    assert.deepEqual([o.status, o.ledger, o.posts, o.approvalNo], ['success', 'committed', 2, true], JSON.stringify(o));
    assert.equal(o.steps.filter((x) => x === 's20').length, 2, '게이트 두 번');
    assert.equal(o.steps.filter((x) => x === 's21').length, 2, '제출 두 번(각각 새 승인 뒤)');
    assert.equal(s.sourced - sourced, 1, '패키지는 실행 시작에 한 번 고르고, 재게이트는 같은 패키지로 이어간다');
  });

  it('[IR ②] 승인 뒤 화면 값이 바뀌면 클릭하지 않고 s11로 돌아가, 바뀐 화면을 다시 채운 값으로 다시 승인받는다', async () => {
    const s = sides.ir;
    const o = await observe(s, 'C', 720_000, async (req, runId, runs) => {
      assert.deepEqual(runs.answer(approval(req!)), { ok: true });
      fx.knobs.mutate = { field: 'splAmt', value: '7000001' };
      await ledgerIs(s, runId, 'not_committed');
      fx.knobs.mutate = null;
      const again = await gateFor(s, runId, 1);
      assert.notEqual(again.reqId, req!.reqId);
      assert.ok(again.fields.some((f) => f.fieldKey === 'supplyAmount' && f.value === '720000'), '카드는 다시 읽은 값');
      assert.deepEqual(runs.answer(approval(again)), { ok: true });
    }, { knob: { set: () => {}, reset: () => (fx.knobs.mutate = null) } });
    assert.deepEqual([o.status, o.ledger, o.posts], ['success', 'committed', 1], JSON.stringify(o));
    assert.ok(o.journal.includes('checkpoint.reentry'));
  });

  type LockAns = { ok: true } | { ok: false; code: string };
  const fakeLock = (plan: { acquire?: LockAns[]; renew?: LockAns[] } = {}) => {
    const calls: string[] = [];
    const take = (name: 'acquire' | 'renew'): LockAns => (calls.push(name), plan[name]?.shift() ?? { ok: true });
    return { calls, port: { acquire: async () => take('acquire'), renew: async () => take('renew'), release: () => void calls.push('release'), close: () => {} } };
  };
  const handoffOf = (s: Side, runId: string, nth = 0) => next(() => s.events.filter((e) => e.runId === runId && e.type === 'handoff')[nth] as Extract<RunEvent, { type: 'handoff' }> | undefined);

  it('[IR 발급 잠금] 게이트 앞(발급목록 기준선 전)에 잡고, 커밋 직전에 갱신하고, 끝나면 놓는다', async () => {
    const s = sides.ir;
    const lock = fakeLock();
    let atGate: string[] = [];
    const o = await observe(s, 'C', 931_000, async (req, _runId, runs) => {
      atGate = [...lock.calls];
      assert.deepEqual(runs.answer(approval(req!)), { ok: true });
    }, { deps: { issueLock: lock.port } });
    assert.deepEqual([o.status, o.ledger, o.posts], ['success', 'committed', 1], JSON.stringify(o));
    assert.deepEqual(atGate, ['acquire'], '승인 카드가 뜨기 전에 잡았고 아직 갱신은 없다');
    assert.deepEqual(lock.calls, ['acquire', 'renew', 'release']);
    assert.ok(o.journal.indexOf('gate.requested') > -1 && !o.journal.includes('issue.lock_refused'));
  });

  it('[IR 발급 잠금] 다른 PC가 잡고 있으면 승인 카드를 열지 않고 기다렸다가, 풀리면 이어서 승인을 받는다', async () => {
    const s = sides.ir;
    const lock = fakeLock({ acquire: [{ ok: false, code: 'issue.locked_elsewhere' }, { ok: false, code: 'issue.locked_elsewhere' }] });
    const sent = s.events.length;
    const o = await observe(s, 'C', 932_000, async (req, runId, runs) => {
      assert.equal(lock.calls.filter((c) => c === 'acquire').length, 3, '두 번 막히고 세 번째에 잡았다');
      assert.ok(s.events.slice(sent).some((e) => e.runId === runId && e.type === 'phase' && e.phase === 'gate' && e.state === 'now' && e.code === 'issue.locked_elsewhere'), '기다리는 까닭을 승인 단계에 보인다');
      assert.deepEqual(runs.answer(approval(req!)), { ok: true });
    }, { deps: { issueLock: lock.port, issueLockRetryMs: 50, issueLockWaitMs: 30_000 } });
    assert.deepEqual([o.status, o.ledger, o.posts], ['success', 'committed', 1], JSON.stringify(o));
    assert.ok(o.journal.includes('issue.lock_wait') && o.journal.includes('issue.lock_wait_done'));
  });

  it('[IR 발급 잠금] 끝까지 못 잡으면(다른 PC 발급 중·확인 못 함) 승인 카드·제출 없이 사람 차례로 멈추고 잠금 요청을 거둔다. [이어서]면 다시 잡고 승인을 받는다', async () => {
    const s = sides.ir;
    for (const code of ['issue.locked_elsewhere', 'issue.lock_unavailable'] as const) {
      let free = false;
      const calls: string[] = [];
      const port = {
        acquire: async (): Promise<LockAns> => (calls.push('acquire'), free ? { ok: true } : { ok: false, code }),
        renew: async (): Promise<LockAns> => (calls.push('renew'), { ok: true }),
        release: () => void calls.push('release'),
        close: () => {},
      };
      const sentGates = s.gateMsgs.length;
      const o = await observe(s, 'C', code === 'issue.lock_unavailable' ? 934_000 : 933_000, async (_req, runId, runs) => {
        const hd = await handoffOf(s, runId);
        assert.deepEqual([hd.phase, hd.code], ['gate', code]);
        assert.equal(s.gateMsgs.slice(sentGates).filter((m) => m.t === 'gate.request').length, 0, '승인 카드를 띄우지 않았다');
        assert.equal(runs.inspect(runId).ledger, 'in_doubt', '사람에게 맡긴 동안은 발급됐는지 모름으로 둔다');
        assert.equal(calls.at(-1), 'release', '기다리는 동안 다른 PC를 막지 않는다');
        if (code === 'issue.lock_unavailable') assert.deepEqual(calls, ['acquire', 'release'], '확인을 못 하면 다시 해 보지 않고 바로 멈춘다');
        else assert.ok(calls.filter((c) => c === 'acquire').length >= 2, '상한까지 다시 잡아 본다');
        calls.length = 0;
        free = true;
        assert.deepEqual(runs.resume(runId), { ok: true });
        const req = await gateFor(s, runId);
        assert.deepEqual(runs.answer(approval(req)), { ok: true });
      }, { noGate: true, deps: { issueLock: port, issueLockRetryMs: 20, issueLockWaitMs: 300 } });
      assert.deepEqual([o.status, o.ledger, o.posts], ['success', 'committed', 1], JSON.stringify(o));
      assert.deepEqual(calls, ['acquire', 'renew', 'release']);
    }
  });

  it('[IR 발급 잠금] 승인한 뒤 커밋 직전 갱신이 안 되면 발급 버튼을 누르지 않는다: 사람 차례. [이어서]면 게이트 앞부터 새 승인을 받아야 발급한다', async () => {
    const s = sides.ir;
    const lock = fakeLock({ renew: [{ ok: false, code: 'issue.lock_lost' }] });
    const o = await observe(s, 'C', 935_000, async (req, runId, runs) => {
      const posts = fx.posts();
      assert.deepEqual(runs.answer(approval(req!)), { ok: true });
      const hd = await handoffOf(s, runId);
      assert.equal(hd.code, 'issue.lock_lost');
      assert.equal(fx.posts(), posts, '제출 요청이 나가지 않았다');
      assert.equal(runs.inspect(runId).ledger, 'in_doubt', '사람에게 맡긴 동안은 발급됐는지 모름으로 둔다');
      assert.deepEqual(lock.calls, ['acquire', 'renew', 'release']);
      assert.deepEqual(runs.resume(runId), { ok: true });
      const again = await gateFor(s, runId, 1);
      assert.notEqual(again.reqId, req!.reqId, '새 게이트 요청');
      assert.equal(fx.posts(), posts);
      assert.equal(runs.answer(approval(req!)).ok, false, '앞 승인으로는 넘지 못한다');
      assert.deepEqual(runs.answer(approval(again)), { ok: true });
    }, { deps: { issueLock: lock.port } });
    assert.deepEqual([o.status, o.ledger, o.posts], ['success', 'committed', 1], JSON.stringify(o));
    assert.deepEqual(lock.calls, ['acquire', 'renew', 'release', 'acquire', 'renew', 'release']);
    assert.ok(o.journal.includes('submit.not_entered'));
  });

  describe('[IR 발급 잠금] 승인 뒤 잠금을 잃고 사람에게 맡긴 사이', () => {
    const byHand = '20261101-41000012-77000001';
    const handed = async (supply: number, issued: boolean, then: (runs: RunService, runId: string, issue: () => void) => unknown, issuedSupply = supply, verifyMaxMs?: number) => {
      const s = sides.ir;
      const lock = fakeLock({ renew: [{ ok: false, code: 'issue.lock_lost' }] });
      let run = '';
      const o = await observe(s, 'C', supply, async (req, runId, runs) => {
        run = runId;
        assert.deepEqual(runs.answer(approval(req!)), { ok: true });
        assert.equal((await handoffOf(s, runId)).code, 'issue.lock_lost');
        const issue = () => fx.issued.push({ approvalNo: `${byHand.slice(0, -6)}${supply}`, supplierBizNo: SUPPLIER.bizNo, counterpartBizNo: C.bizNo, counterpartName: C.name, counterpartEmail: C.email, itemName: '경영 컨설팅', supplyAmount: String(issuedSupply), taxAmount: String(issuedSupply / 10), issueDate: req!.fields.find((f) => f.fieldKey === 'issueDate')!.value });
        if (issued) issue();
        await then(runs, runId, issue);
      }, { verifyMaxMs, deps: { issueLock: lock.port }, knob: { set: () => {}, reset: () => (fx.knobs.status = null) } });
      const asked = s.gateMsgs.filter((m) => m.t === 'gate.request' && m.req.runId === run).length;
      const rows = s.db.prepare('SELECT state, verify_ref, baseline_refs FROM irreversible_log WHERE run_id = ?').all(run) as Array<{ state: string; verify_ref: string | null; baseline_refs: string | null }>;
      const end = s.events.find((e) => e.runId === run && e.type === 'end') as Extract<RunEvent, { type: 'end' }>;
      assert.equal(o.posts, 0);
      return { o, asked, rows, end, ref: `${byHand.slice(0, -6)}${supply}` };
    };

    it('직접 발급하고 [이어서]: 발급목록에서 그 건을 찾아 새 승인을 묻지 않고 끝낸다', async () => {
      const r = await handed(936_000, true, (runs, id) => runs.resume(id));
      assert.deepEqual([r.end.status, r.end.approvalNo, r.asked], ['success', r.ref, 1], JSON.stringify(r.o));
      assert.deepEqual(r.rows.map((x) => [x.state, x.verify_ref]), [['committed', r.ref]]);
    });

    it('직접 발급하고 [직접 발급함]: 찾은 승인번호로 끝낸다', async () => {
      const r = await handed(937_000, true, (runs, id) => runs.manualDone(id));
      assert.deepEqual([r.end.status, r.end.approvalNo, r.asked], ['success', r.ref, 1], JSON.stringify(r.o));
    });

    it('직접 발급하고 [중지]: 발급 안 됨이 아니라 찾은 승인번호로 끝낸다', async () => {
      const r = await handed(938_000, true, (runs, id) => runs.stop(id));
      assert.deepEqual([r.end.status, r.end.approvalNo, r.asked], ['completed_with_issues', r.ref, 1], JSON.stringify(r.o));
      assert.deepEqual(r.rows.map((x) => [x.state, x.verify_ref]), [['committed', r.ref]]);
    });

    it('발급목록에 늦게 올라와도 [이어서] 뒤 새 승인을 거두고 그 승인번호로 끝낸다', async () => {
      const r = await handed(942_000, false, async (runs, id, issue) => {
        runs.resume(id);
        await next(() => sides.ir.events.find((e) => e.runId === id && e.type === 'phase' && e.phase === 'verify' && e.state === 'done'));
        issue();
      });
      assert.deepEqual([r.end.status, r.end.approvalNo, r.o.closed.at(-1)], ['success', r.ref, 'aborted'], JSON.stringify(r.o));
      assert.deepEqual(r.rows.map((x) => [x.state, x.verify_ref]), [['not_committed', null], ['committed', r.ref]]);
    });

    it('발급하지 않고 [중지]: 발급목록에 없는 것을 보고 멈춘다', async () => {
      const r = await handed(939_000, false, (runs, id) => runs.stop(id));
      assert.deepEqual([r.end.status, r.end.code, r.rows.map((x) => x.state)], ['stopped', 'run.stopped', ['not_committed']], JSON.stringify(r.o));
    });

    for (const [how, supply, back] of [['이어서', 943_000, 'resume'], ['중지', 944_000, 'stop']] as const) {
      it(`금액을 고쳐 직접 발급하고 [${how}]: 발급 안 됨으로 정하지 않고 새 승인도 묻지 않는다`, async () => {
        const r = await handed(supply, true, (runs, id) => runs[back](id), supply - 500_000);
        assert.deepEqual([r.end.status, r.asked, r.rows.map((x) => x.state)], ['in_doubt', 1, ['in_doubt']], JSON.stringify(r.o));
      });
    }

    it('직접 발급하고 [중지]했는데 발급목록을 못 보면 결과 모름으로 남겨 나중에 다시 확인한다', async () => {
      const r = await handed(941_000, true, (runs, id) => {
        fx.knobs.status = { path: '/invoice/list', code: 500 };
        return runs.stop(id);
      }, 941_000, 3_000);
      assert.deepEqual([r.end.status, r.rows.map((x) => x.state)], ['in_doubt', ['in_doubt']], JSON.stringify(r.o));
      assert.ok(r.rows[0]!.baseline_refs, '승인 때 본 발급목록을 함께 남긴다');
    });
  });

  it('[IR ③] 초안에 이메일이 없는데 포털이 주소를 다시 채우면 s19f(assert.input_mismatch)에서 멈춘다: 게이트 요청·제출·원장 행 없음', async () => {
    const s = sides.ir;
    const sent = s.gateMsgs.length;
    const o = await observe(s, 'A', 124_000, async () => {}, { extra: { email: '' }, noGate: true, knob: { set: () => (fx.knobs.refillEmail = 'late@asangsa.example'), reset: () => (fx.knobs.refillEmail = null) } });
    assert.deepEqual([o.status, o.code, o.posts, o.ledger, o.gate], ['failed', 'assert.input_mismatch', 0, null, null]);
    assert.equal(s.gateMsgs.slice(sent).filter((m) => m.t === 'gate.request').length, 0, '승인하지 않은 주소로는 카드도 띄우지 않는다');
  });

  it('미리 로그인(IR): 발급 화면까지만 가고 끝난다. 입력·게이트·원장 행이 없고, 이어지는 실행은 그대로 돈다', async () => {
    const s = sides.ir;
    const runId = 'warm-1';
    assert.deepEqual(s.runs.startWarm({ runId }), { runId });
    assert.throws(() => s.runs.startWarm({ runId: 'warm-2' }), /busy/);
    const end = await endOf(s, runId);
    assert.deepEqual([end.status, end.code], ['stopped', 'warm.ready']);
    const t = s.traces.get(runId) ?? [];
    assert.ok(t.includes('s11'), `form 체크포인트까지 감: ${t.join(',')}`);
    assert.ok(!t.includes('s12') && !t.includes('s20'), `입력·게이트는 하지 않음: ${t.join(',')}`);
    assert.equal(s.gateMsgs.some((m) => m.t === 'gate.request' && m.req.runId === runId), false);
    assert.equal(s.runs.inspect(runId).ledger, null);
  });
});
