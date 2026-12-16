import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CERT_FRAME_CSS, CERT_WAITING, CertSecretPort, MAX_WRONG, type CertSecretInput, type SecretTurnEvent, type SecretVault } from '@sax/engine';
import type { SelectorDict, SelectorEntry } from '@sax/engine/core';

type Json = Record<string, unknown>;
const entry = (o: Partial<SelectorEntry>): SelectorEntry => ({ role: 'textbox', namePattern: '^인증서 비밀번호$', landmark: 'p.root', candidates: [{ kind: 'css', value: '#certPw' }], frame: 'main', commits: false, lastVerified: '2026-11-11', ...o });
const WITH_PW: SelectorDict = { portal: 'hometax', commitEndpoints: [], knownEndpoints: [], entries: { 'f.certPw': entry({ secretKind: 'cert_password' } as Partial<SelectorEntry>), 'f.other': entry({}) } };
const NO_PW: SelectorDict = { portal: 'hometax', commitEndpoints: [], knownEndpoints: [], entries: { 'f.other': entry({}) } };

class FakeVault implements SecretVault {
  calls: Array<[string, Json]> = [];
  answers: Record<string, unknown> = { 'secretWindow.openForHuman': { ok: true }, 'secretWindow.requestClose': { ok: true } };
  ls = new Set<(d: Json) => void>();
  onOpen?: () => void;
  async rpc<T>(m: string, p: Json = {}): Promise<T> {
    this.calls.push([m, p]);
    if (m === 'secretWindow.openForHuman') queueMicrotask(() => this.onOpen?.());
    return this.answers[m] as T;
  }
  on(_n: string, fn: (d: Json) => void) {
    this.ls.add(fn);
    return () => this.ls.delete(fn);
  }
  close(targetId: string) {
    for (const f of [...this.ls]) f({ targetId });
  }
}

const tick = () => new Promise((r) => setImmediate(r));
const mk = (o: Partial<CertSecretInput> & { screen?: string[]; frame?: boolean } = {}) => {
  const vault = new FakeVault();
  const journal: Array<[string, unknown]> = [];
  const events: SecretTurnEvent[] = [];
  const timers: Array<() => void> = [];
  const fronts: number[] = [];
  const screen = o.screen ?? [];
  const abort = new AbortController();
  const port = new CertSecretPort({
    vault, targetId: () => 'T1', dict: WITH_PW, strings: {}, journal: (t, p) => journal.push([t, p]),
    page: { alertText: async () => screen.shift() ?? '', certFrame: async () => o.frame ?? false, dismissAlert: async () => {} },
    event: (e) => events.push(e), signal: abort.signal,
    setTimer: (fn) => (timers.push(fn), () => {}), sleep: async () => {}, settleMs: 0, ...o,
  });
  return { port, vault, journal, events, timers, fronts, abort };
};
const REQ = { runId: 'r1', stepId: 's4', ttlMs: 120_000 };

describe('CertSecretPort(공동인증서 비밀번호, B1·B2)', () => {
  it('사전의 cert_password 칸으로 금고 비밀 창을 연다(Chrome 창은 앞으로 올리지 않는다). 닫히면 done, 값은 엔진에 오지 않는다', async () => {
    const h = mk();
    h.vault.onOpen = () => h.vault.close('T1');
    assert.equal(await h.port.secret(REQ), 'done');
    assert.deepEqual(h.vault.calls, [['secretWindow.openForHuman', { runId: 'r1', targetId: 'T1', frame: 'main', element: '#certPw' }]]);
    assert.equal(h.fronts.length, 0, '실행 탭을 앞으로 올리지 않는다');
    assert.deepEqual(h.events, [{ state: 'open', stepId: 's4', ttlMs: 120_000 }, { state: 'closed', stepId: 's4', why: 'done' }]);
    assert.ok(!JSON.stringify(h.journal).includes('value'));
  });

  it('로그인 [확인] 뒤 인증서 창이 닫히면 typist.authOk(금고가 그때 기억), 창 안에 틀림 안내가 뜨면 wrong·typist.authFailed, 창이 그대로면 기억하지 않는다', async () => {
    const after = async (shown: { text?: string; open: boolean }) => {
      const screen: string[] = [];
      const st = { open: false };
      const h = mk({ page: { alertText: async () => screen.shift() ?? '', certFrame: async () => st.open, dismissAlert: async () => {} } });
      h.vault.onOpen = () => h.vault.close('T1');
      assert.equal(await h.port.secret(REQ), 'done');
      if (shown.text) screen.push(shown.text);
      st.open = shown.open;
      const r = await h.port.afterLoginConfirm({ runId: 'r1', stepId: 's4h' });
      return { r, h, auth: h.vault.calls.filter(([m]) => m.startsWith('typist.auth')) };
    };
    const AUTH = { runId: 'r1', kind: 'cert_password', scope: 'business' };

    const ok = await after({ open: false });
    assert.equal(ok.r, 'ok');
    assert.deepEqual(ok.auth, [['typist.authOk', AUTH]]);

    const wrong = await after({ text: '인증서 비밀번호가 맞지않습니다.\n<Caps Lock>키가 켜져 있는 지 확인하십시오.', open: true });
    assert.equal(wrong.r, 'wrong');
    assert.deepEqual(wrong.auth, [['typist.authFailed', AUTH]]);
    assert.ok(wrong.h.journal.some(([t, p]) => t === 'human.secret_password_wrong' && (p as Json).stepId === 's4h'));

    const open = await after({ open: true });
    assert.equal(open.r, 'ok');
    assert.deepEqual(open.auth, []);
    assert.ok(open.h.journal.some(([t]) => t === 'human.secret_login_unconfirmed'));
  });

  it('스텝 target이 있으면 그 칸을 쓴다', async () => {
    const h = mk();
    h.vault.onOpen = () => h.vault.close('T1');
    assert.equal(await h.port.secret({ ...REQ, target: 'f.other' }), 'done');
    assert.equal(h.vault.calls[0]![1].element, '#certPw');
    assert.equal(h.port.targetKey('f.other'), 'f.other');
    assert.equal(h.port.targetKey(), 'f.certPw');
  });

  it('TTL(120초)이 지나면 창 닫기를 요청하고 ttl(조율기 human.ttl_expired → 재개하면 창을 다시 연다)', async () => {
    const h = mk();
    const w = h.port.secret(REQ);
    await tick();
    h.timers.at(-1)!();
    assert.equal(await w, 'ttl');
    assert.deepEqual(h.vault.calls.at(-1), ['secretWindow.requestClose', { runId: 'r1', targetId: 'T1' }]);
    assert.deepEqual(h.events.at(-1), { state: 'closed', stepId: 's4', why: 'ttl' });
  });

  it('[중지]면 창 닫기를 요청하고 끝낸다(조율기는 중지를 먼저 본다)', async () => {
    const h = mk();
    const w = h.port.secret(REQ);
    await tick();
    h.abort.abort();
    assert.equal(await w, 'ttl');
    assert.equal(h.vault.calls.at(-1)![0], 'secretWindow.requestClose');
    assert.deepEqual(h.events.at(-1), { state: 'closed', stepId: 's4', why: 'aborted' });
    assert.ok(h.journal.some(([t]) => t === 'human.secret_aborted'));
  });

  it('홈택스 인증서 선택창(iframe#dscert, 다른 출처)이 떠 있으면 금고 창을 열지 않고 곧바로 human.cert_waiting(사람이 직접 넣는다, B3 사람 대기)', async () => {
    const h = mk({ frame: true });
    assert.deepEqual(await h.port.secret(REQ), { code: CERT_WAITING });
    assert.deepEqual(h.vault.calls, []);
    assert.equal(h.fronts.length, 0, 'Chrome 창을 앞으로 올리지 않는다(사람은 앱 패널에서 넣는다)');
    assert.deepEqual(h.journal, [['human.secret_manual', { stepId: 's4', reason: 'cert_frame' }]]);
    assert.deepEqual(h.events, [], '금고 창 안내는 없다(사람 대기는 handoff로 보인다)');
    assert.match(CERT_FRAME_CSS, /dscert/);
  });

  it('사전에 비밀번호 칸이 없으면 금고를 부르지 않고 human.cert_waiting', async () => {
    const h = mk({ dict: NO_PW });
    assert.deepEqual(await h.port.secret(REQ), { code: CERT_WAITING });
    assert.deepEqual(h.vault.calls, []);
    assert.deepEqual(h.journal[0], ['human.secret_manual', { stepId: 's4', reason: 'no_field' }]);
  });

  it('금고가 칸을 찾지 못하면(not_found) 사유를 남기고 human.cert_waiting', async () => {
    const h = mk();
    h.vault.answers['secretWindow.openForHuman'] = { ok: false, reason: 'not_found' };
    assert.deepEqual(await h.port.secret(REQ), { code: CERT_WAITING });
    assert.equal(h.vault.calls.length, 1);
    assert.ok(h.journal.some(([t, p]) => t === 'human.secret_manual' && (p as Json).reason === 'not_found'));
    assert.deepEqual(h.events, [], '창을 열지 못했으니 안내는 없다');
  });

  it('입력 뒤 화면에 틀린 비밀번호 안내가 보이면 sign.password_wrong, MAX_WRONG번째는 sign.password_retry_limit, 그 뒤로는 창을 열지 않는다', async () => {
    const screen: string[] = [];
    const h = mk({ screen });
    h.vault.onOpen = () => {
      screen.push('인증서 암호가 일치하지 않습니다. (남은 횟수 안내)');
      h.vault.close('T1');
    };
    for (let n = 1; n <= MAX_WRONG; n++) {
      const r = await h.port.secret(REQ);
      assert.deepEqual(r, { code: n < MAX_WRONG ? 'sign.password_wrong' : 'sign.password_retry_limit' });
      assert.deepEqual(h.events.at(-1), { state: 'closed', stepId: 's4', why: n < MAX_WRONG ? 'password_wrong' : 'retry_limit' });
    }
    const opened = h.vault.calls.length;
    assert.deepEqual(await h.port.secret(REQ), { code: 'sign.password_retry_limit' });
    assert.equal(h.vault.calls.length, opened, '한도 뒤에는 창을 다시 열지 않는다');
  });

  it('맞는 비밀번호(안내 없음)면 done. 포털 패턴 strings cert.passwordWrong이 있으면 그것으로 본다', async () => {
    const h = mk({ screen: ['로그인되었습니다'] });
    h.vault.onOpen = () => h.vault.close('T1');
    assert.equal(await h.port.secret(REQ), 'done');

    const kScreen: string[] = [];
    const k = mk({ strings: { 'cert.passwordWrong': '^오류코드 W-1$' }, screen: kScreen });
    k.vault.onOpen = () => {
      kScreen.push('오류코드 W-1');
      k.vault.close('T1');
    };
    assert.deepEqual(await k.port.secret(REQ), { code: 'sign.password_wrong' });
    assert.deepEqual(k.journal.find(([t]) => t === 'human.secret_password_wrong')?.[1], { stepId: 's4', wrong: 1, alert: '오류코드 W-1' });
  });

  it('넣기 전에 이미 떠 있던 틀림 안내는 이번 입력의 틀림으로 세지 않는다: 닫고 넣고, 닫히지 않으면 사람에게 넘긴다', async () => {
    const shown = { text: '인증서 암호가 일치하지 않습니다.' as string, dismissed: 0 };
    const page = { alertText: async () => shown.text, certFrame: async () => false, dismissAlert: async () => void (shown.dismissed++, (shown.text = '')) };
    const h = mk({ page });
    h.vault.onOpen = () => h.vault.close('T1');
    assert.equal(await h.port.secret(REQ), 'done');
    assert.equal(shown.dismissed, 1);
    assert.ok(!h.journal.some(([t]) => t === 'human.secret_password_wrong'));

    const stuck = mk({ page: { ...page, alertText: async () => '인증서 암호가 일치하지 않습니다.', dismissAlert: async () => {} } });
    assert.deepEqual(await stuck.port.secret(REQ), { code: CERT_WAITING });
    assert.deepEqual(stuck.journal.at(-1), ['human.secret_manual', { stepId: 's4', reason: 'alert_open' }]);
    assert.equal(stuck.vault.calls.length, 0, '창을 열지 않는다');
  });
});
