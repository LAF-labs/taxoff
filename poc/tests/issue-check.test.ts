import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { CHECK_MS, CHECK_TRIES, IssueCheck, LAST_CHECK_MS } from '../apps/desktop/src/issue-check.ts';
import { PhoneIssue } from '../apps/desktop/src/phone-issue.ts';
import type { PastKind } from '../apps/desktop/src/run-history.ts';
import { pendingWork, resumePlan, RunResumeStore } from '../apps/desktop/src/run-resume.ts';
import type { Counterparty, RunView } from '../apps/desktop/src/shell-model.ts';
import { ShellRuns } from '../apps/desktop/src/shell-runs.ts';
import type { RunEventBody } from '@sax/remote';
import { settleInDoubtFromSaleList } from '../packages/engine/src/run/reverify.ts';

const CP: Counterparty = { id: 'cp-a', name: 'A상사', bizNo: '2148651233', rep: '김가나', email: 'tax@asangsa.example', phone: '', item: '컨설팅', remark: '', status: '계속사업자', checkedOn: '', lastIssuedOn: null, addedSeq: 1 };
const MIN = 60_000;
const NO = '20261222-10000001-00000001';

class FakeHost extends EventEmitter {
  asked: string[] = [];
  async control(): Promise<unknown> {
    return {};
  }
  async rpc(method: string): Promise<unknown> {
    this.asked.push(method);
    return {};
  }
}

class Pc {
  now = Date.parse('2026-12-22T05:00:00Z');
  looks: Array<{ at: number; human: boolean }> = [];
  answer: () => Promise<string> = async () => 'failed';
  locked = false;
  kind: PastKind = 'unsure';
  kept: string | null = null;
  asleep = false;
  host = new FakeHost();
  runs!: ShellRuns;
  check!: IssueCheck;
  phone!: PhoneIssue;
  told: RunEventBody[] = [];
  woken = 0;
  #timers = new Set<{ at: number; fn: () => void }>();

  boot(): void {
    this.#timers.clear();
    const timers = this.#timers;
    const runs = new ShellRuns(this.host, { counterparties: () => [CP], auth: () => '공동인증서' }, () => this.now);
    const store = new RunResumeStore({ save: async (v) => void (this.kept = v), take: async () => this.kept });
    const check = new IssueCheck({
      runs: () => runs.list(),
      set: (id, c) => runs.setCheck(id, c),
      busy: () => this.locked,
      look: (human) => {
        this.looks.push({ at: this.now, human });
        return this.answer();
      },
      now: () => this.now,
      later: (fn, ms) => {
        const t = { at: this.now + ms, fn };
        timers.add(t);
        return () => void timers.delete(t);
      },
    });
    const save = () => void store.save({ ...pendingWork(runs.list(), () => false, () => CP), phone: phone.saved() }, this.now);
    const phone: PhoneIssue = new PhoneIssue({
      counterparty: () => null,
      createDraft: () => assert.fail(),
      prepare: async () => {},
      anyActive: () => false,
      cmds: { get: async () => null, put: async () => {} },
      get: (id) => runs.get(id),
      checkIssue: (id) => void check.again(id, false),
      changed: save,
      wake: () => void this.woken++,
      now: () => this.now,
    });
    runs.on('restart', (x: { from: string; to: string }) => phone.relink(x.from, x.to));
    runs.on('update', (r: RunView) => {
      save();
      phone.update(r);
      if (r.inDoubt && !r.check) check.tick();
    });
    Object.assign(this, { runs, check, phone });
  }

  connect(): void {
    this.phone.attach('p', { send: (_type: string, body: object) => void this.told.push(body as RunEventBody) });
  }

  get left(): Array<string | number> {
    const e = this.told.at(-1)!;
    return [e.phase, e.code ?? '', ...(e.deadline === undefined ? [] : [Math.max(0, e.deadline - e.at)])];
  }

  async reopen(): Promise<void> {
    await this.pass(0);
    const kept = this.kept;
    this.host.removeAllListeners();
    this.boot();
    this.kept = kept;
    const work = await new RunResumeStore({ save: async () => {}, load: async () => kept }).load(this.now);
    const ids = work.approved.map((a) => a.from);
    const { items, unsure } = resumePlan(work, ids.map((runId) => ({ runId, kind: this.kind, approvalNo: this.kind === 'issued' ? NO : null })));
    this.phone.restore(work.phone ?? []);
    this.runs.restoreCerts(work.certs);
    this.runs.restoreUnsure(unsure);
    if (items.length) this.runs.restore(items);
    this.phone.dropGone();
    this.check.back();
  }

  async pass(ms: number): Promise<void> {
    const end = this.now + ms;
    for (;;) {
      for (let i = 0; i < 20; i++) await Promise.resolve();
      const next = this.asleep ? undefined : [...this.#timers].filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.#timers.delete(next);
      this.now = Math.max(this.now, next.at);
      next.fn();
    }
    this.now = end;
  }

  get run(): RunView {
    return this.runs.list().at(-1)!;
  }

  get shown(): string {
    const r = this.run;
    return r.inDoubt ? (r.check?.over ? '확인 못 함' : '확인 중') : r.status;
  }
}

async function unsure(): Promise<Pc> {
  const pc = new Pc();
  pc.boot();
  const d = pc.runs.createDraft(CP, 100_000, 'separate', null);
  await pc.runs.prepare(d.id);
  Object.assign(pc.run, { status: 'issuing' });
  pc.host.emit('run', { runId: d.id, type: 'end', status: 'in_doubt', code: 'verify.unknown' });
  return pc;
}

describe('발급됐는지 확인 중은 반드시 끝난다', () => {
  for (const [name, answer] of [
    ['홈택스가 안 열림', async () => 'failed'],
    ['로그인이 안 됨', async () => 'password_wrong'],
    ['발급목록은 봤지만 이 건이 없음', async () => 'read'],
  ] as const) {
    it(`${name}: 세 번 보고 확인 못 함으로 끝나고, 스스로 더 보거나 다시 발급하지 않는다`, async () => {
      const pc = await unsure();
      pc.answer = answer;
      const start = pc.now;
      await pc.pass(CHECK_MS - 1);
      assert.deepEqual([pc.shown, pc.looks.length], ['확인 못 함', CHECK_TRIES]);
      assert.ok(pc.looks.at(-1)!.at - start < CHECK_MS);
      await pc.pass(24 * 60 * MIN);
      assert.equal(pc.looks.length, CHECK_TRIES);
      assert.deepEqual(pc.host.asked, ['run.start']);
      assert.throws(() => pc.runs.redraft(pc.run.id), /not_redoable/);
    });
  }

  it('조회가 끝나지 않고 매달려도 10분이면 확인 못 함이고, 늦게 온 답은 그대로 반영한다', async () => {
    const pc = await unsure();
    pc.answer = () => new Promise(() => {});
    await pc.pass(CHECK_MS - 1);
    assert.deepEqual([pc.shown, pc.looks.length], ['확인 중', 1]);
    await pc.pass(1);
    assert.equal(pc.shown, '확인 못 함');
    pc.host.emit('run', { runId: pc.run.id, type: 'settled', state: 'committed', approvalNo: NO });
    assert.deepEqual([pc.shown, pc.run.result?.approvalNo], ['done', NO]);
  });

  it('발급하던 중에 이미 확인하던 시간도 10분에 넣어 센다', async () => {
    const pc = new Pc();
    pc.boot();
    const d = pc.runs.createDraft(CP, 100_000, 'separate', null);
    await pc.runs.prepare(d.id);
    pc.run.status = 'issuing';
    const start = pc.now;
    pc.host.emit('run', { runId: d.id, type: 'phase', phase: 'verify', state: 'now' });
    await pc.pass(5 * MIN);
    pc.host.emit('run', { runId: d.id, type: 'end', status: 'in_doubt', code: 'verify.unknown' });
    await pc.pass(CHECK_MS - 5 * MIN);
    assert.deepEqual([pc.shown, pc.looks.length], ['확인 못 함', CHECK_TRIES]);
    assert.ok(pc.run.check!.until <= start + CHECK_MS);
  });

  it('PC가 잠겨 있으면 10분 뒤 확인 못 함이고, 풀면 딱 한 번 더 본다', async () => {
    const pc = await unsure();
    pc.locked = true;
    await pc.pass(CHECK_MS);
    assert.deepEqual([pc.shown, pc.looks.length], ['확인 못 함', 0]);
    for (let i = 0; i < 3; i++) {
      pc.locked = false;
      pc.check.back(20_000);
      await pc.pass(LAST_CHECK_MS);
      assert.deepEqual([pc.shown, pc.looks.length], ['확인 못 함', 1]);
      pc.locked = true;
      await pc.pass(60 * MIN);
    }
  });

  it('PC가 잠들었다 깨어나면 한 번만 더 보고 끝난다', async () => {
    const pc = await unsure();
    await pc.pass(10_000);
    assert.equal(pc.looks.length, 1);
    for (let i = 0; i < 3; i++) {
      pc.asleep = true;
      await pc.pass(8 * 60 * MIN);
      pc.asleep = false;
      pc.check.back(20_000);
      await pc.pass(LAST_CHECK_MS);
      assert.deepEqual([pc.shown, pc.looks.length], ['확인 못 함', 2]);
    }
  });

  it('앱을 몇 번을 껐다 켜도 횟수를 이어 세어 세 번을 넘지 않는다', async () => {
    const pc = await unsure();
    const seen: string[] = [];
    for (let i = 0; i < 6; i++) {
      await pc.pass(5_000);
      seen.push(pc.shown);
      await pc.reopen();
    }
    assert.equal(pc.looks.length, CHECK_TRIES);
    assert.deepEqual(seen.slice(2), ['확인 못 함', '확인 못 함', '확인 못 함', '확인 못 함']);
  });

  it('보기도 전에 꺼지기를 되풀이하거나 오래 꺼 두어도 끝난다', async () => {
    const pc = await unsure();
    for (let i = 0; i < 6; i++) {
      await pc.pass(1_000);
      await pc.reopen();
      pc.now += 4 * MIN;
    }
    await pc.pass(LAST_CHECK_MS);
    assert.equal(pc.shown, '확인 못 함');
    assert.ok(pc.looks.length <= CHECK_TRIES);
    const before = pc.looks.length;
    await pc.reopen();
    await pc.pass(60 * MIN);
    assert.deepEqual([pc.shown, pc.looks.length], ['확인 못 함', before]);
  });

  it('승인한 뒤 꺼진 건은 다시 켜면 확인 중으로 돌아와 같은 건으로 끝난다', async () => {
    for (const [kind, shown] of [['issued', 'done'], ['not_issued', 'stopped'], ['unsure', '확인 중']] as const) {
      const pc = await unsure();
      const { id, writeDate } = pc.run;
      pc.kind = kind;
      pc.now += 20 * 60 * MIN;
      await pc.reopen();
      assert.deepEqual([pc.runs.list().length, pc.run.id, pc.run.writeDate, pc.run.total, pc.shown], [1, id, writeDate, 110_000, shown]);
      assert.equal(pc.run.result?.approvalNo, kind === 'issued' ? NO : undefined);
      await pc.pass(LAST_CHECK_MS);
      assert.equal(pc.shown, kind === 'unsure' ? '확인 못 함' : shown);
      assert.deepEqual(pc.host.asked, ['run.start']);
    }
  });

  it('[다시 확인]은 사람이 누를 때마다 한 번만 보고 다시 끝난다', async () => {
    const pc = await unsure();
    await pc.pass(CHECK_MS);
    for (const n of [1, 2]) {
      const said = pc.check.again(pc.run.id);
      assert.equal(pc.shown, '확인 중');
      await pc.pass(0);
      assert.deepEqual([await said, pc.shown, pc.looks.length], ['failed', '확인 못 함', CHECK_TRIES + n]);
      await pc.pass(60 * MIN);
      assert.equal(pc.looks.length, CHECK_TRIES + n);
    }
    assert.deepEqual(pc.looks.map((x) => x.human), [false, false, false, true, true]);
    pc.answer = async () => (pc.host.emit('run', { runId: pc.run.id, type: 'settled', state: 'not_committed' }), 'done');
    const said = pc.check.again(pc.run.id);
    await pc.pass(0);
    assert.deepEqual([await said, pc.shown, pc.run.redo], ['read', 'stopped', true]);
  });

  it('폰에도 끝나는 때를 보내고, 폰의 [다시 확인]은 끝난 뒤에만 로그인 창 없이 한 번 본다', async () => {
    const pc = await unsure();
    const { runId } = pc.phone.adopt(pc.run.id, 'p');
    pc.connect();
    assert.deepEqual(pc.left, ['stopped', 'in_doubt', CHECK_MS]);
    const ask = () => pc.phone.resume('p', { send: () => undefined }, { runId });
    await ask();
    await pc.pass(0);
    assert.equal(pc.looks.length, 0);
    pc.connect();
    await pc.pass(CHECK_MS);
    assert.deepEqual([pc.left, pc.looks.length], [['stopped', 'in_doubt', 0], CHECK_TRIES]);
    pc.phone.resume('p', { send: (_t: string, b: object) => void pc.told.push(b as RunEventBody) }, { runId });
    assert.deepEqual(pc.left, ['stopped', 'in_doubt', CHECK_MS]);
    await pc.pass(0);
    assert.deepEqual([pc.left, pc.looks.length, pc.looks.at(-1)!.human], [['stopped', 'in_doubt', 0], CHECK_TRIES + 1, false]);
  });

  it('PC를 껐다 켜도 폰이 맡긴 건은 같은 번호로 이어지고, 폰이 꺼져 못 받은 결과도 한 번 전한다', async () => {
    const pc = await unsure();
    const { runId } = pc.phone.adopt(pc.run.id, 'p');
    pc.connect();
    await pc.pass(1_000);
    await pc.reopen();
    pc.connect();
    pc.kind = 'issued';
    await pc.pass(1_000);
    await pc.reopen();
    await pc.reopen();
    const before = pc.told.length;
    pc.connect();
    assert.deepEqual([pc.told.length - before, pc.left, pc.told.at(-1)!.result?.approvalNo], [1, ['done', ''], NO]);
    assert.deepEqual([new Set(pc.told.map((e) => `${e.runId} ${e.cmdId}`)).size, pc.told[0]!.runId], [1, runId]);
    assert.ok(pc.told.every((e, i) => i === 0 || e.rev! > pc.told[i - 1]!.rev!), JSON.stringify(pc.told.map((e) => e.rev)));
    await pc.reopen();
    pc.connect();
    assert.equal(pc.told.length - before, 1);
  });

  const certRun = async () => {
    const pc = new Pc();
    pc.boot();
    const { runId } = pc.phone.adopt(pc.runs.createCertDraft('H-03', {}).id, 'p');
    pc.run.status = 'issuing';
    pc.runs.emit('update', pc.run);
    return { pc, runId, end: (e: object) => pc.host.emit('run', { runId: pc.run.id, type: 'end', ...e }), step: (phase: string) => pc.host.emit('run', { runId: pc.run.id, type: 'phase', phase, state: 'now' }) };
  };
  const MISSED = { status: 'completed_with_issues', code: 'cert.not_ready', approvalNo: '1' };
  const SAVED = { status: 'success', approvalNo: '1', documentId: 'doc-1' };

  it('폰이 맡긴 증명서를 아직 못 받았으면 폰에 발급 안 됨이 아니라 확인 필요로 알리고, 앱이 나중에 받으면 같은 번호로 완료만 보낸다', async (c) => {
    c.mock.timers.enable({ apis: ['setTimeout'] });
    const { pc, runId, end, step } = await certRun();
    pc.connect();
    end(MISSED);
    assert.deepEqual(pc.left, ['stopped', 'in_doubt']);
    const n = pc.told.length;
    c.mock.timers.tick(10 * MIN);
    await pc.pass(0);
    assert.deepEqual([pc.host.asked.at(-1), pc.run.checkOnly], ['run.startCert', 'session']);
    step('login');
    step('verify');
    pc.connect();
    assert.equal(pc.told.length, n);
    end(SAVED);
    assert.deepEqual([pc.told.length, pc.left, new Set(pc.told.map((e) => e.runId))], [n + 1, ['done', ''], new Set([runId])]);
    assert.ok(pc.told.at(-1)!.rev! > pc.told.at(-2)!.rev!);

    for (const e of [{ status: 'completed_with_issues', code: 'cert.not_issued', approvalNo: '1' }, { status: 'failed', code: 'cert.not_applied' }]) {
      const x = await certRun();
      x.pc.connect();
      x.end(e);
      assert.deepEqual(x.pc.left, ['stopped', 'not_issued'], e.code);
    }
  });

  it('폰이 꺼져 있으면 증명서를 못 받은 때와 받은 때에 한 번씩 깨우고, PC를 몇 번 껐다 켜도 마지막 결과가 간다', async (c) => {
    c.mock.timers.enable({ apis: ['setTimeout'] });
    const { pc, end } = await certRun();
    end(MISSED);
    assert.equal(pc.woken, 1);
    c.mock.timers.tick(10 * MIN);
    await pc.pass(0);
    end(SAVED);
    assert.equal(pc.woken, 2);
    pc.connect();
    assert.deepEqual([pc.told.length, pc.left], [1, ['done', '']]);

    const x = await certRun();
    await x.pc.reopen();
    await x.pc.reopen();
    assert.deepEqual(x.pc.runs.list().map((r) => r.certEnd), [{ kind: 'missing', again: true }]);
    x.pc.connect();
    assert.deepEqual([x.pc.told.map((e) => e.runId), x.pc.left], [[x.runId], ['stopped', 'in_doubt']]);
  });

  it('폰이 맡긴 증명서도 PC를 껐다 켠 뒤 같은 번호로 끝나고, 앱이 찾아 받으면 그 결과가 간다', async (c) => {
    c.mock.timers.enable({ apis: ['setTimeout'] });
    for (const connected of [true, false]) {
      const { pc, runId, end } = await certRun();
      await pc.reopen();
      if (connected) {
        pc.connect();
        assert.deepEqual(pc.left, ['stopped', 'in_doubt']);
      }
      c.mock.timers.tick(5_000);
      await pc.pass(0);
      assert.equal(pc.host.asked.at(-1), 'run.startCert');
      end(SAVED);
      if (!connected) pc.connect();
      assert.deepEqual([pc.told.map((e) => e.runId), pc.left], [connected ? [runId, runId] : [runId], ['done', '']]);
    }
  });

  it('승인 전에 꺼졌다 이어 하는 건도 폰에서 같은 건으로 보인다', async () => {
    const pc = await unsure();
    const { runId } = pc.phone.adopt(pc.run.id, 'p');
    Object.assign(pc.run, { status: 'waiting', inDoubt: false, endedAt: undefined });
    pc.runs.emit('update', pc.run);
    await pc.reopen();
    assert.deepEqual([pc.phone.trackedOf(pc.run.id), pc.run.status], [{ pairId: 'p', runId }, 'draft']);
  });
});

describe('매출 목록에 없는 건을 발급 안 됨으로 정리하기', () => {
  it('밤 11시 59분에 승인한 건은 날짜가 바뀌었다고 바로 발급 안 됨으로 두지 않고, 한 시간이 지난 목록에도 없을 때 정리한다', () => {
    const sent = Date.parse('2026-12-31T23:59:30+09:00');
    const read = (now: string, rows: Array<{ approvalNo: string; writtenOn: string; buyerBizNo: string; supply: number; tax: number }> = []) => {
      const said: string[] = [];
      settleInDoubtFromSaleList({
        ledger: { openInDoubt: () => [{ runId: 'run-a', baselineRefs: [], cpBizNoHmac: 'h', dispatchedAt: null, armedAt: new Date(sent).toISOString() }], committedRefs: () => new Set() } as never,
        now: Date.parse(now),
        inputsOf: () => ({ supply: 100_000, tax: 10_000, startedAt: new Date(sent - MIN).toISOString() }) as never,
        bizNoOf: () => CP.bizNo,
        bizNoHmac: () => 'h',
        settle: (_row, s) => said.push(s.state) > 0,
        log: { event: () => {} } as never,
        list: { from: '2026-12-31', to: '2027-01-01', rows, mine: true },
      });
      return said;
    };
    assert.deepEqual(read('2027-01-01T00:00:20+09:00'), []);
    assert.deepEqual(read('2027-01-01T00:00:20+09:00', [{ approvalNo: NO, writtenOn: '2026-12-31', buyerBizNo: CP.bizNo, supply: 100_000, tax: 10_000 }]), ['committed']);
    assert.deepEqual(read('2027-01-01T01:00:00+09:00'), ['not_committed']);
  });
});
