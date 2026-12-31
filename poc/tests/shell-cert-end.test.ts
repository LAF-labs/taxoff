import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import type { CertCode } from '@sax/chat-core';
import { eventOf } from '../apps/desktop/src/phone-issue.ts';
import type { RunView } from '../apps/desktop/src/shell-model.ts';
import { pendingWork } from '../apps/desktop/src/run-resume.ts';
import { ShellRuns } from '../apps/desktop/src/shell-runs.ts';
import { FakeEl, shownText, type FakeNode } from './fake-dom.ts';

const V = await import('../apps/desktop/static/shell/shell-views.js');

class FakeHost extends EventEmitter {
  readonly calls: string[] = [];
  readonly starts: Array<Record<string, unknown>> = [];
  async control(): Promise<unknown> {
    return {};
  }
  async rpc(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    this.calls.push(method);
    if (method === 'run.startCert') this.starts.push(params);
    return method === 'run.stop' ? { stopped: true } : {};
  }
}

const act = new Proxy({ stepsOpen: null, supplier: () => '가나다컴퍼니' } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => {}) });
const buttons = (n: FakeNode): string[] => (n instanceof FakeEl ? [...(n.tagName === 'button' ? [n.textContent] : []), ...n.children.flatMap(buttons)] : []);
const card = (r: RunView) => {
  const el = V.taskCard(structuredClone(r), act) as FakeNode;
  return { text: shownText(el), buttons: buttons(el) };
};
const tick = () => new Promise<void>((r) => setImmediate(() => setImmediate(r)));
const LINE = '사용 용도 대출, 제출처 금융기관';

async function started(code: CertCode = 'H-09', src: Record<string, unknown> = {}) {
  const host = new FakeHost();
  const docs: unknown[] = [];
  const runs = new ShellRuns(host as never, { counterparties: () => [], auth: () => '공동인증서', ...src } as never);
  runs.on('doc', (d) => docs.push(d));
  const id = runs.createCertDraft(code, { purpose: '대출', submitTo: '금융기관' }).id;
  await runs.prepare(id);
  const phase = (p: string, state = 'now') => host.emit('run', { runId: id, type: 'phase', phase: p, state });
  const end = (e: Record<string, unknown>) => {
    host.emit('run', { runId: id, type: 'end', ...e });
    return runs.get(id)!;
  };
  const signing = () => {
    for (const p of ['login', 'form', 'input', 'readback', 'gate']) phase(p, 'done');
    runs.get(id)!.status = 'waiting';
    phase('sign');
  };
  const issuing = () => {
    signing();
    phase('sign', 'done');
    phase('verify');
  };
  return { host, runs, id, docs, phase, end, signing, issuing, run: () => runs.get(id)! };
}

describe('증명서 실행의 끝(ADR-104)', () => {
  it('확인 중과 받는 중 카드에 [중지]가 있고, 누르면 바로 멈춘다', async () => {
    const t = await started();
    t.signing();
    await assert.rejects(t.runs.stop(t.id), /already_issuing/, '신청하기를 누르는 동안은 멈추지 않는다');
    t.phase('sign', 'done');
    t.phase('verify');
    assert.deepEqual(card(t.run()).text.slice(0, 5), ['표준재무제표증명', '확인 중', LINE, '발급 목록 확인 중, 1~2분 걸려요', '5/5']);
    assert.deepEqual(card(t.run()).buttons, ['중지']);
    t.phase('verify', 'done');
    t.phase('mail');
    const c = card(t.run());
    assert.ok(c.text.includes('받는 중') && c.text.includes('홈택스에서 증명서 받는 중'), c.text.join('|'));
    assert.deepEqual(c.buttons, ['중지']);
    await t.runs.stop(t.id);
    assert.ok(t.host.calls.includes('run.stop'));
    t.phase('mail', 'done');
    const r = t.end({ status: 'stopped', code: 'run.stopped_after_apply', approvalNo: '1-2026-1' });
    assert.deepEqual([r.status, r.stoppedNote, r.certEnd, r.stopsNow, r.fetching], ['stopped', '멈췄어요. 증명서는 받지 않았어요.', undefined, undefined, undefined]);
    assert.deepEqual(t.docs, []);
  });

  it('앞서 낸 신청을 찾아 기다리거나 받다가 멈춰도 같은 글이다', async () => {
    const t = await started();
    t.phase('form');
    t.phase('verify');
    assert.equal(t.run().status, 'preparing');
    assert.ok(card(t.run()).text.includes('확인 중'));
    assert.deepEqual(card(t.run()).buttons, ['중지']);
    assert.equal(t.end({ status: 'stopped', code: 'run.stopped' }).stoppedNote, '멈췄어요. 증명서는 받지 않았어요.');
  });

  it('PDF를 받아야 발급 완료다. 거절은 이유를, 못 받은 것은 [다시 발급]을 보인다', async () => {
    const refused = (reason: string) => ['홈택스에서 발급할 수 없대요.', reason];
    const cases: Array<[Record<string, unknown>, string[], string[]]> = [
      [{ status: 'completed_with_issues', code: 'cert.not_issued', approvalNo: '1' }, refused('이유는 홈택스가 알려 주지 않았어요.'), []],
      [{ status: 'failed', code: 'cert.not_issued', approvalNo: '1', portalNotice: '다른 안내' }, refused('이유는 홈택스가 알려 주지 않았어요.'), []],
      [{ status: 'failed', code: 'portal.personal_login_required', portalNotice: '개인사업자는 이용 불가' }, refused('개인사업자는 대표자 개인 인증서로 받아야 해요.'), []],
      [{ status: 'completed_with_issues', code: 'cert.not_ready', approvalNo: '1' }, ['증명서를 받지 못했어요.'], ['다시 발급']],
      ...['cert.not_ready', 'cert.earlier_unconfirmed', 'cert.not_applied'].map((code): [Record<string, unknown>, string[], string[]] => [{ status: 'failed', code }, ['증명서를 받지 못했어요.'], ['다시 발급']]),
      [{ status: 'in_doubt', code: 'verify.unknown' }, ['증명서를 받지 못했어요.'], ['다시 발급']],
    ];
    for (const [e, text, btns] of cases) {
      const t = await started();
      t.issuing();
      const r = t.end(e);
      const c = card(r);
      assert.deepEqual([c.text, c.buttons], [['표준재무제표증명', LINE, ...text, ...btns], btns], JSON.stringify(e));
      assert.equal(r.result, null);
      assert.deepEqual(t.docs, [], '문서함에 넣지 않는다');
      assert.equal(eventOf(r, 'r', 'c', 0).code, btns.length && e.code !== 'cert.not_applied' ? 'in_doubt' : 'not_issued');
      if (btns.length) assert.equal(t.runs.redraft(t.id).cert!.code, 'H-09');
      else assert.throws(() => t.runs.redraft(t.id), /not_redoable/);
    }
    const g = await started('G-02');
    g.issuing();
    assert.deepEqual(card(g.end({ status: 'failed', code: 'cert.not_issued', approvalNo: '1' })).text.slice(-2), ['정부24에서 발급할 수 없대요.', '이유는 정부24가 알려 주지 않았어요.']);
    const t = await started();
    t.issuing();
    const r = t.end({ status: 'success', approvalNo: '1', documentId: 'doc-1' });
    assert.deepEqual([r.status, r.result!.noFile, r.certEnd, t.docs.length], ['done', false, undefined, 1]);
    assert.ok(card(r).text.includes('표준재무제표증명 발급 완료'));
  });

  it('목록에서 본 신청의 증명서를 못 받으면 앱이 바로 한 번만 더 찾아 받는다. 새로 신청하지 않고, 또 못 받으면 [다시 발급]만 남는다', async () => {
    for (const code of ['cert.result_page_moved', 'save_pdf.failed', 'step.timeout']) {
      const t = await started();
      t.issuing();
      const r = t.end({ status: 'completed_with_issues', code, approvalNo: '1' });
      assert.deepEqual(card(r).text, ['표준재무제표증명', '새로 다시 시작했어요'], code);
      await tick();
      const next = t.runs.list().find((x) => x.resumedFrom === t.id)!;
      assert.deepEqual([next.checkOnly, next.status, next.cert!.inputs], ['session', 'preparing', r.cert!.inputs]);
      assert.deepEqual(t.host.starts.map((s) => [s.runId, s.checkOnly]), [[t.id, undefined], [next.id, true]]);
      t.host.emit('run', { runId: next.id, type: 'end', status: 'failed', code: 'login.failed' });
      await tick();
      const c = card(t.runs.get(next.id)!);
      assert.deepEqual([c.text.slice(-2), c.buttons, t.host.starts.length], [['증명서를 받지 못했어요.', '다시 발급'], ['다시 발급'], 2], code);
      const user = t.runs.redraft(next.id);
      assert.equal(user.checkOnly, undefined, '[다시 발급]은 여느 발급이다');
    }
    const t = await started();
    t.issuing();
    t.end({ status: 'completed_with_issues', code: 'save_pdf.failed', approvalNo: '1' });
    await tick();
    const next = t.runs.list().find((x) => x.resumedFrom === t.id)!;
    t.host.emit('run', { runId: next.id, type: 'end', status: 'success', approvalNo: '1', documentId: 'doc-1' });
    assert.deepEqual([t.runs.get(next.id)!.status, t.docs.length], ['done', 1]);
  });

  it('처리 중이거나 목록을 못 봤으면 10분 뒤에 한 번 찾아 받는다. 폰 승인이 있어야 하거나 사장님이 먼저 눌렀으면 하지 않는다', async (c) => {
    c.mock.timers.enable({ apis: ['setTimeout'] });
    for (const [end, alone, starts] of [
      [{ status: 'completed_with_issues', code: 'cert.not_ready', approvalNo: '1' }, ['ready'], 2],
      [{ status: 'in_doubt', code: 'verify.unknown' }, ['wait', 'ready'], 2],
      [{ status: 'completed_with_issues', code: 'cert.not_ready', approvalNo: '1' }, ['person'], 1],
      [{ status: 'failed', code: 'cert.not_applied' }, ['ready'], 1],
      [{ status: 'failed', code: 'portal.blocked' }, ['ready'], 1],
    ] as const) {
      const answers = [...alone];
      const t = await started('H-09', { certAlone: async () => answers.shift() ?? 'ready' });
      t.issuing();
      t.end(end);
      c.mock.timers.tick(9 * 60_000);
      await tick();
      assert.equal(t.host.starts.length, 1, '10분 전에는 하지 않는다');
      for (let i = 0; i < 4; i++) {
        c.mock.timers.tick(61_000);
        await tick();
      }
      assert.deepEqual([t.host.starts.length, t.host.starts[1]?.checkOnly], [starts, starts === 2 ? true : undefined], JSON.stringify([end, alone]));
    }
    const t = await started();
    t.issuing();
    t.end({ status: 'completed_with_issues', code: 'cert.not_ready', approvalNo: '1' });
    const mine = t.runs.redraft(t.id);
    await t.runs.prepare(mine.id);
    t.host.emit('run', { runId: mine.id, type: 'end', status: 'stopped', code: 'run.stopped' });
    c.mock.timers.tick(11 * 60_000);
    await tick();
    assert.equal(t.host.starts.length, 2);
  });

  it('잠겨 있거나 다른 일을 하는 채로 12시간이 지나면 더 찾지 않는다', async (c) => {
    c.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    let asked = 0;
    let alone: 'ready' | 'wait' = 'wait';
    const t = await started('H-09', { certAlone: async () => (asked++, alone) });
    t.issuing();
    t.end({ status: 'completed_with_issues', code: 'cert.not_ready', approvalNo: '1' });
    for (let i = 0; i < 12 * 60; i++) {
      c.mock.timers.tick(60_000);
      await tick();
    }
    const last = asked;
    assert.ok(last > 600, String(last));
    alone = 'ready';
    for (let i = 0; i < 30; i++) {
      c.mock.timers.tick(60_000);
      await tick();
    }
    assert.ok(asked <= last + 1, String(asked));
    assert.deepEqual([t.host.starts.length, t.run().certEnd], [1, { kind: 'missing', again: true }]);
  });

  it('앱을 다시 켜면 받지 못한 증명서의 카드를 이름과 함께 놓고, 새로 신청하지 않고 한 번만 찾아 받는다', async (c) => {
    c.mock.timers.enable({ apis: ['setTimeout'] });
    const t = await started('H-09', { certAlone: async () => 'ready' });
    const kept = () => pendingWork(t.runs.list(), () => false, () => undefined, (r) => t.runs.followed(r.id)).certs;
    assert.deepEqual(kept(), [], '신청 전');
    t.issuing();
    assert.deepEqual(kept().map((x) => [x.from, x.code]), [[t.id, 'H-09']]);
    t.end({ status: 'completed_with_issues', code: 'cert.not_ready', approvalNo: '1' });
    const certs = kept();
    assert.equal(certs.length, 1);

    const host = new FakeHost();
    const runs = new ShellRuns(host as never, { counterparties: () => [], auth: () => '공동인증서', certAlone: async () => 'ready' } as never);
    runs.restoreCerts(certs);
    const first = runs.list()[0]!;
    assert.deepEqual(card(first).text, ['표준재무제표증명', LINE, '증명서를 받지 못했어요.', '다시 발급']);
    const again = () => pendingWork(runs.list(), () => false, () => undefined, (r) => runs.followed(r.id)).certs;
    c.mock.timers.tick(6_000);
    await tick();
    assert.deepEqual(host.starts.map((s) => s.checkOnly), [true]);
    const run = runs.list().find((r) => r.resumedFrom === first.id)!;
    host.emit('run', { runId: run.id, type: 'end', status: 'failed', code: 'cert.not_ready' });
    c.mock.timers.tick(60 * 60_000);
    await tick();
    assert.deepEqual([runs.get(run.id)!.certEnd, host.starts.length, again()], [{ kind: 'missing', again: true }, 1, []]);
  });

  it('찾아 받기 전이나 받는 중에 앱이 또 꺼져도 그 증명서 카드는 다음에 켤 때 돌아온다', async (c) => {
    c.mock.timers.enable({ apis: ['setTimeout'] });
    const runs = new ShellRuns(new FakeHost() as never, { counterparties: () => [], auth: () => '공동인증서', certAlone: async () => 'ready' } as never);
    const kept = () => pendingWork(runs.list(), () => false, () => undefined, (r) => runs.followed(r.id)).certs.map((x) => [x.code, x.madeAt]);
    runs.restoreCerts([{ from: 'run-old', madeAt: 1, code: 'H-09', inputs: { purpose: '대출', submitTo: '금융기관' } }]);
    assert.deepEqual(kept(), [['H-09', 1]], '받기 전');
    c.mock.timers.tick(6_000);
    await tick();
    assert.deepEqual([runs.list().at(-1)!.checkOnly, kept()], ['restart', [['H-09', 1]]], '받는 중');
  });

  it('[중지]한 증명서, 거절된 증명서, 받을 신청이 없던 증명서는 다시 켠 뒤에 찾지 않는다', async () => {
    for (const e of [{ status: 'stopped', code: 'run.stopped_after_apply' }, { status: 'completed_with_issues', code: 'cert.not_issued', approvalNo: '1' }, { status: 'failed', code: 'cert.not_applied' }, { status: 'success', approvalNo: '1', documentId: 'd' }]) {
      const t = await started();
      t.issuing();
      t.end(e);
      assert.deepEqual(pendingWork(t.runs.list(), () => false, () => undefined).certs, [], JSON.stringify(e));
    }
  });

  it('신청 전에 멈춘 실행은 여느 실행처럼 [다시 준비]로 끝난다', async () => {
    const t = await started();
    t.phase('form');
    const r = t.end({ status: 'failed', code: 'step.selector_miss' });
    assert.deepEqual([r.certEnd, r.redo], [undefined, true]);
    assert.deepEqual(card(r).buttons, ['다시 준비']);
  });

  it('홈택스가 신청을 받지 않아 엔진이 양식부터 다시 채우면 새 승인 카드를 띄운다(발급 중에 갇히지 않는다)', async () => {
    const t = await started();
    const gate = () => t.host.emit('gate', { runId: t.id, reqId: 'q', gateStepId: 's20', docType: 'cert', fields: [], exp: Date.now() + 60_000 });
    t.issuing();
    t.phase('verify', 'done');
    t.phase('form');
    assert.deepEqual([t.run().status, t.run().stopsNow, t.run().steps[6]!.state], ['preparing', undefined, 'todo']);
    gate();
    assert.equal(t.run().status, 'waiting');
  });

  it('찾아 받은 것이 부탁한 증명서가 아니면 문서함 목록만 새로 그리고, 준비 중으로 돌아가 새 승인 카드를 띄운다', async () => {
    const t = await started();
    let reloads = 0;
    t.runs.on('docs', () => reloads++);
    t.phase('form');
    t.phase('verify');
    t.phase('verify', 'done');
    t.phase('mail');
    assert.equal(card(t.run()).text[1], '받는 중');
    t.host.emit('run', { runId: t.id, type: 'kept' });
    t.phase('mail', 'done');
    t.phase('form');
    assert.deepEqual([reloads, t.docs, t.run().status, t.run().stopsNow, t.run().fetching, t.run().steps[6]!.state], [1, [], 'preparing', undefined, undefined, 'todo']);
    assert.ok(!card(t.run()).text.includes('받는 중'));
    t.host.emit('gate', { runId: t.id, reqId: 'q', gateStepId: 's20', docType: 'cert', fields: [], exp: Date.now() + 60_000 });
    assert.equal(t.run().status, 'waiting');
  });

  it('엔진이 확인 중에 꺼지면 받지 못함으로 끝난다', async () => {
    const t = await started();
    t.issuing();
    t.host.emit('exit', 'engine');
    assert.deepEqual(t.run().certEnd, { kind: 'missing', again: true });
  });

  it('정부24도 못 받은 서류에 [다시 발급]을 주고, 폰 승인이 필요한 정부24에는 혼자 다시 들어가지 않는다', async (t) => {
    const a = await started('G-02', { certAlone: async () => 'ready' });
    a.issuing();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const r = a.end({ status: 'in_doubt', code: 'verify.unknown' });
    assert.deepEqual([r.certEnd, card(r).buttons], [{ kind: 'missing', again: true }, ['다시 발급']]);
    t.mock.timers.tick(3_600_000);
    await tick();
    assert.equal(a.host.starts.length, 1);
    const b = await started('G-02');
    b.issuing();
    assert.equal(b.end({ status: 'failed', code: 'cert.not_issued' }).stoppedNote, '정부24에서 발급할 수 없대요.');
  });
});
