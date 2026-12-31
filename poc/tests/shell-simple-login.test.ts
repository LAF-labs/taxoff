import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { interpret, SIGN_LABEL, type Counterparty, type RunView } from '../apps/desktop/src/shell-model.ts';
import { CERT_FAILED_TWICE, HANDOFF_LOGIN, ShellRuns } from '../apps/desktop/src/shell-runs.ts';
import { FakeEl, type FakeNode } from './fake-dom.ts';

const V = await import('../apps/desktop/static/shell/shell-views.js');
const act = new Proxy({ stepsOpen: new Set<string>(), supplier: () => '가나다컴퍼니' } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => {}) });
const buttons = (n: FakeNode): FakeEl[] => (n instanceof FakeEl ? [...(n.tagName === 'button' ? [n] : []), ...n.children.flatMap(buttons)] : []);
const cardButtons = (r: RunView) => buttons(V.taskCard(r, act) as FakeNode).map((b) => ({ label: b.textContent, act: b.attrs['data-act'], primary: b.className.includes('sx-btn-primary') }));

const CPS: Counterparty[] = [{ id: 'cp-a', name: 'A상사', bizNo: '2148651233', rep: '이에이', email: 'tax@asangsa.example', item: '경영 컨설팅', status: '계속사업자', checkedOn: '', lastIssuedOn: null }];
const SIMPLE_NOTE = '이름/휴대폰 번호를 넣고 휴대폰에서 인증을 승인한 뒤 [이어서]를 눌러 주세요. 30분 안에 마치지 않으면 멈춰요.';

class FakeHost extends EventEmitter {
  readonly calls: Array<[string, unknown]> = [];
  async control(): Promise<unknown> {
    return {};
  }
  async rpc(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    this.calls.push([method, params]);
    return {};
  }
}
const tick = () => new Promise((r) => setImmediate(r));

async function loginTurn(auth: string) {
  const host = new FakeHost();
  const runs = new ShellRuns(host, { counterparties: () => CPS, auth: () => auth, prepare: async (id: string) => runs.prepare(id) } as never);
  const restarts: Array<{ from: string; to: string }> = [];
  runs.on('restart', (x) => restarts.push(x));
  const d = interpret('A상사에 16만원 세금계산서', null, 'business', runs);
  assert.ok(d.kind === 'draft');
  await runs.prepare(d.run.id);
  host.emit('run', { runId: d.run.id, type: 'handoff', phase: 'login', code: 'login.simple_auth' });
  return { host, runs, restarts, id: d.run.id };
}

describe('홈택스 간편인증 로그인 차례', () => {
  it('간편인증을 쓰는 사장님: 인증서로 다시 시도하지 않고 바로 차례로 보이며, 인증서가 안 됐다는 말과 [인증서로 다시 시도]가 없다', async () => {
    const { host, runs, restarts, id } = await loginTurn(SIGN_LABEL.simple_auth);
    const r = runs.get(id)!;
    assert.equal(r.status, 'turn');
    assert.ok(!host.calls.some(([m]) => m === 'run.stop'), '멈추고 다시 준비하지 않는다');
    assert.deepEqual(r.turn, { text: HANDOFF_LOGIN.text, note: SIMPLE_NOTE });
    assert.doesNotMatch(`${r.turn!.text} ${r.turn!.note}`, /인증서/);
    assert.equal(r.handoff?.simpleUser, true);
    const b = cardButtons(r);
    assert.ok(!b.some((x) => x.act === 'retry-cert'), JSON.stringify(b));
    assert.deepEqual(b.find((x) => x.act === 'resume'), { label: '이어서', act: 'resume', primary: true });
    await assert.rejects(runs.retryCert(id), /not_cert_turn/);
    await tick();
    assert.equal(restarts.length, 0);
  });

  it('공동인증서를 쓰는 사장님: 전처럼 한 번 다시 로그인해 보고, 또 안 되면 인증서가 두 번 안 됐다고 알리며 [인증서로 다시 시도]가 있다', async () => {
    const { host, runs, restarts, id } = await loginTurn(SIGN_LABEL.cert);
    assert.equal(runs.get(id)!.status, 'preparing');
    assert.ok(host.calls.some(([m]) => m === 'run.stop'));
    host.emit('run', { runId: id, type: 'end', status: 'stopped', code: 'run.stopped' });
    await tick();
    await tick();
    assert.equal(restarts.length, 1);
    const again = restarts[0]!.to;
    host.emit('run', { runId: again, type: 'handoff', phase: 'login', code: 'login.simple_auth' });
    const r = runs.get(again)!;
    assert.equal(r.status, 'turn');
    assert.deepEqual(r.turn, CERT_FAILED_TWICE);
    assert.equal(r.handoff?.simpleUser, undefined);
    const b = cardButtons(r);
    assert.deepEqual(b.find((x) => x.act === 'retry-cert'), { label: '인증서로 다시 시도', act: 'retry-cert', primary: true });
    assert.deepEqual(b.find((x) => x.act === 'resume'), { label: '간편인증 마치고 이어서', act: 'resume', primary: false });
  });
});
