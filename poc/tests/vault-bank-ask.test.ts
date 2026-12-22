import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { startFixture, type Fixture } from './fixtures/server.ts';
import { startHarness, testPolicy, type Harness } from './harness.ts';
import { RawEngine, sleep } from './raw-engine.ts';

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];
const page = (keypadAfterMs: number | null, enter: string | null = 'hide') => `document.body.innerHTML = \`<div id=pop><form id=c049624Frm><input id=c049624accNo title=계좌번호>
<input type=password name=pwd id=c049624Pwd maxlength=4 class="text nppfs-npv" nppfs-keypad-uuid=nppfs-keypad-pwd>
<input id=c049624Psnbizpeno7></form>
<div id=nppfs-keypad-pwd style="display:none"><div class=kpd-wrap>
${['모두지움', '버튼섞기', '닫기', ...DIGITS.slice(0, 9), '한개지움', '0', '확인'].map((l) => `<img alt="" aria-label="${l}" style="display:inline-block;width:40px;height:30px">`).join('')}
</div></div></div>\`;
const pw = document.getElementById('c049624Pwd'), kp = document.getElementById('nppfs-keypad-pwd');
pw.addEventListener('beforeinput', (e) => { if (e.data && e.data.length === 1 && pw.value.length % 2 === 1) e.preventDefault(); });
let on = false;
${keypadAfterMs === null ? '' : `setTimeout(() => { on = true; pw.setAttribute('readonly', 'readonly'); }, ${keypadAfterMs});`}
const hide = () => { kp.style.display = 'none'; pw.removeAttribute('readonly'); };
pw.addEventListener('focus', () => { if (on) { pw.setAttribute('readonly', 'readonly'); kp.style.display = 'block'; } });
document.getElementById('c049624accNo').addEventListener('focus', hide);
window.__submitted = 0;
document.getElementById('c049624Frm').addEventListener('submit', (e) => { e.preventDefault(); window.__submitted++; });
window.npVCtrl = { hideAll: hide, keypadObject: ${enter === null ? '[]' : `[{ _element: pw, isUseYn: () => on, _keypadinfo: { keypadUuid: 'x1', enter: ${JSON.stringify(enter)} } }]`} };
for (const k of kp.querySelectorAll('img')) k.addEventListener('click', () => { const l = k.getAttribute('aria-label'); if (/^\\d$/.test(l)) pw.value += l; if (l === '확인') { if (${JSON.stringify(enter)} === 'hide') hide(); else document.getElementById('c049624Frm').requestSubmit(); } });
'ok'`;

describe('은행 계좌 비밀번호를 앱 입력 창으로 물을 때(우리 기업 빠른조회 칸 모양, 읽기 전용 + 화면 키패드)', () => {
  let fx: Fixture;
  let h: Harness;
  let eng: RawEngine;
  let sid: string;
  let targetId: string;
  before(async () => {
    fx = await startFixture();
    h = await startHarness({ appCert: true, policy: testPolicy({ secretHosts: { cert_password: ['127.0.0.1'], portal_password: ['127.0.0.1'], bank_account_password: ['127.0.0.1'] } }) });
    eng = new RawEngine(h.client);
    await h.client.rpc('browser.launch');
    ({ sessionId: sid, targetId } = await eng.attachRunPage());
    await h.vault.profileChecked();
  });
  after(async () => {
    await h.close();
    await fx.close();
  });
  const ops = () => (h.vault as unknown as { ops: { bankSecret: (r: unknown) => Promise<unknown> } }).ops;
  const scope = 'business-b0020-0123456789abcdef';
  const open = async (runId: string, keypadAfterMs: number | null, enter: string | null = 'hide') => {
    await h.control.rpc('run.begin', { runId, trigger: 'local' });
    await eng.navigate(sid, `${fx.origin}/session`);
    assert.equal(await eng.evaluate(sid, page(keypadAfterMs, enter)), 'ok');
  };
  const typeWith = async (runId: string, enter: string | null) => {
    await open(runId, 0, enter);
    const needed = h.control.once('secret.needed', (d) => d.runId === runId);
    const res = ops().bankSecret({ runId, targetId, selector: '#c049624Pwd', kind: 'bank_account_password', scope, waitMs: 30_000 });
    await needed;
    await h.provide({ runId, kind: 'bank_account_password', scope }, '1234');
    assert.deepEqual(await res, { ok: true, fresh: true });
    const t = h.vault.relay!.targets.get(targetId)!;
    const r = await h.vault.relay!.send<{ result: { value?: unknown } }>('Runtime.evaluate', { expression: `JSON.stringify([window.__submitted, getComputedStyle(document.getElementById('nppfs-keypad-pwd')).display])`, returnByValue: true }, t.vaultSession);
    return JSON.parse(String(r.result.value)) as [number, string];
  };
  const logged = (code: string) =>
    fs
      .readdirSync(h.paths.logs)
      .flatMap((f) => fs.readFileSync(`${h.paths.logs}/${f}`, 'utf8').split('\n'))
      .filter((l) => l.includes(`"${code}"`))
      .map((l) => JSON.parse(l) as Record<string, unknown>);

  for (const [keypadAfterMs, answerAfterMs] of [
    [0, 0],
    [0, 3_000],
    [1_500, 0],
  ] as const) {
    it(`키패드가 ${keypadAfterMs}ms 뒤에 붙고 사장님 답이 ${answerAfterMs}ms 뒤에 와도 화면 키패드로 네 자리를 넣는다`, { timeout: 60_000 }, async () => {
      const runId = `r${keypadAfterMs}-${answerAfterMs}`;
      await open(runId, keypadAfterMs);
      const needed = h.control.once('secret.needed', (d) => d.runId === runId);
      const res = ops().bankSecret({ runId, targetId, selector: '#c049624Pwd', kind: 'bank_account_password', scope, waitMs: 30_000 });
      await needed;
      await sleep(answerAfterMs);
      await h.provide({ runId, kind: 'bank_account_password', scope }, '1234');
      assert.deepEqual(await res, { ok: true, fresh: true });
    });
  }

  for (const when of ['묻기 전', '묻는 동안', '답한 뒤 첫 누름 전', '초점이 있는 채로 묻기 전'] as const) {
    it(`은행 화면이 키패드를 숨겨 readonly가 떨어져도(${when}) 키패드 칸으로 보고 다시 열어 네 자리를 넣는다(2026-12-22 실화면 nppfs hide)`, { timeout: 60_000 }, async () => {
      const runId = `r-hide-${when.length}`;
      await open(runId, 0);
      await sleep(50);
      if (when === '묻기 전') await eng.evaluate(sid, `document.getElementById('c049624Pwd').focus(); document.getElementById('c049624accNo').focus(); 'ok'`);
      if (when === '초점이 있는 채로 묻기 전') await eng.evaluate(sid, `document.getElementById('c049624Pwd').focus(); npVCtrl.hideAll(); 'ok'`);
      const needed = h.control.once('secret.needed', (d) => d.runId === runId);
      const res = ops().bankSecret({ runId, targetId, selector: '#c049624Pwd', kind: 'bank_account_password', scope, waitMs: 30_000 });
      await needed;
      const t = h.vault.relay!.targets.get(targetId)!;
      const inPage = (expression: string) => h.vault.relay!.send<{ result: { value?: unknown } }>('Runtime.evaluate', { expression, returnByValue: true }, t.vaultSession);
      if (when === '묻는 동안') await inPage('npVCtrl.hideAll()');
      if (when === '답한 뒤 첫 누름 전') await inPage(`document.getElementById('c049624Pwd').focus()`);
      await Promise.all([h.provide({ runId, kind: 'bank_account_password', scope }, '1234'), when === '답한 뒤 첫 누름 전' ? inPage('npVCtrl.hideAll()') : null]);
      assert.deepEqual(await res, { ok: true, fresh: true });
      assert.equal((await inPage(`document.getElementById('c049624Pwd').value`)).result.value, '1234');
    });
  }

  it('키패드가 끝내 붙지 않는 일반 칸이면 비밀번호를 묻지도 넣지도 않고 까닭을 남긴다(2026-12-22 앱 안 브라우저에서 네 글자가 덜 들어갔다)', { timeout: 60_000 }, async () => {
    const runId = 'r-plain';
    await open(runId, null);
    let asked = false;
    void h.control.once('secret.needed', (d) => d.runId === runId).then(() => (asked = true));
    const before = logged('vault.type_failed').length;
    assert.deepEqual(await ops().bankSecret({ runId, targetId, selector: '#c049624Pwd', kind: 'bank_account_password', scope, waitMs: 30_000 }), { ok: false, reason: 'typing_failed' });
    assert.equal(asked, false);
    assert.deepEqual(
      logged('vault.type_failed')
        .slice(before)
        .map((e) => e.step),
      ['not_keypad'],
    );
    assert.equal(await eng.evaluate(sid, `document.getElementById('c049624Pwd').value.length`), 0);
  });

  it('사장님이 입력 창을 닫으면 기다리지 않고 바로 취소로 끝나고 칸은 비어 있다(2026-12-22 창이 닫힌 뒤에도 5분을 돌았다)', { timeout: 60_000 }, async () => {
    const runId = 'r-cancel';
    const bind = { runId, kind: 'bank_account_password', scope };
    await open(runId, 0);
    const needed = h.control.once('secret.needed', (d) => d.runId === runId);
    const res = ops().bankSecret({ ...bind, targetId, selector: '#c049624Pwd', waitMs: 40_000 });
    await needed;
    assert.deepEqual(await h.control.rpc('secret.appCancel', { ...bind, runId: 'r-other' }), { ok: false });
    const at = Date.now();
    assert.deepEqual(await h.control.rpc('secret.appCancel', bind), { ok: true });
    assert.deepEqual(await res, { ok: false, reason: 'cancelled' });
    assert.ok(Date.now() - at < 5_000);
    assert.deepEqual(await h.control.rpc('secret.appCancel', bind), { ok: false });
    await assert.rejects(h.client.rpc('secret.appCancel', bind), /denied|not allowed|rpc_denied/i);
    const t = h.vault.relay!.targets.get(targetId)!;
    const r = await h.vault.relay!.send<{ result: { value?: unknown } }>('Runtime.evaluate', { expression: `document.getElementById('c049624Pwd').value.length`, returnByValue: true }, t.vaultSession);
    assert.equal(r.result.value, 0);
  });

  it('키패드 [확인]이 키패드만 닫는 화면(우리 기업: enter "hide")이면 다 넣은 뒤 [확인]으로 닫는다', { timeout: 60_000 }, async () => {
    assert.deepEqual(await typeWith('r-enter-hide', 'hide'), [0, 'none']);
  });

  it('키패드 [확인]이 양식을 보내는 화면이거나 설정을 못 읽으면 [확인]을 누르지 않는다: 은행이 [조회] 전에 값을 받으면 안 된다', { timeout: 60_000 }, async () => {
    const before = logged('vault.keypad_done_skipped').length;
    assert.deepEqual(await typeWith('r-enter-submit', ''), [0, 'block']);
    assert.deepEqual(await typeWith('r-enter-unknown', null), [0, 'block']);
    assert.deepEqual(
      logged('vault.keypad_done_skipped')
        .slice(before)
        .map((e) => e.enter),
      ['', 'unknown'],
    );
  });

  const stored = { kind: 'bank_account_password', scope } as const;
  let kept = false;
  const remember = async () => {
    if (kept) return;
    await typeWith('r-keep', 'hide');
    assert.deepEqual(await h.vault['dispatch']('typist.authOk', { runId: 'r-keep', ...stored }), { saved: true });
    kept = true;
  };
  const inPage = async (expression: string) => (await h.vault.relay!.send<{ result: { value?: unknown } }>('Runtime.evaluate', { expression, returnByValue: true }, h.vault.relay!.targets.get(targetId)!.vaultSession)).result.value;
  const SCREENS = {
    '창이 미끄러져 올라오는 중': `document.getElementById('pop').animate([{ transform: 'translateY(300px)' }, { transform: 'none' }], { duration: 700 });`,
    '은행 스크립트가 첫 누름을 놓침': `{ let n = 0; window.addEventListener('focus', (e) => { if (e.target.id === 'c049624Pwd' && n++ === 0) e.stopImmediatePropagation(); }, true); }`,
    '안내 창이 칸을 잠깐 덮음': `{ const c = document.createElement('div'); c.style.cssText = 'position:fixed;inset:0;z-index:9;background:#fff'; c.onclick = () => (window.__covered = 1); document.body.append(c); setTimeout(() => c.remove(), 1500); }`,
  };

  for (const [what, script] of Object.entries(SCREENS)) {
    it(`기억한 비밀번호를 화면이 뜨자마자 넣을 때 ${what}이어도 키패드를 열어 네 자리를 한 번 넣는다(2026-12-22 실화면: 두 번째 받기에서 키패드가 안 열렸다)`, { timeout: 60_000 }, async () => {
      await remember();
      const runId = `r-stored-${what.length}`;
      await open(runId, 0);
      await inPage(script);
      const before = logged('vault.keypad_open').length;
      assert.deepEqual(await ops().bankSecret({ runId, targetId, selector: '#c049624Pwd', ...stored, waitMs: 1_000, storedOnly: true }), { ok: true, fresh: false });
      assert.deepEqual([await inPage(`document.getElementById('c049624Pwd').value`), await inPage('window.__submitted'), await inPage('window.__covered || 0')], ['1234', 0, 0]);
      const [e] = logged('vault.keypad_open').slice(before);
      assert.deepEqual([e!.opened, e!.taps, e!.hit], [true, /놓침/.test(what) ? 2 : 1, true]);
    });
  }

  it('키패드가 끝내 안 열리면 한 글자도 넣지 않고, 까닭을 값 없이 남긴다', { timeout: 60_000 }, async () => {
    await remember();
    await open('r-dead', 0);
    await inPage(`window.addEventListener('focus', (e) => { if (e.target.id === 'c049624Pwd') e.stopImmediatePropagation(); }, true)`);
    const before = logged('vault.keypad_open').length;
    assert.deepEqual(await ops().bankSecret({ runId: 'r-dead', targetId, selector: '#c049624Pwd', ...stored, waitMs: 1_000, storedOnly: true }), { ok: false, reason: 'typing_failed' });
    assert.equal(await inPage(`document.getElementById('c049624Pwd').value.length + window.__submitted`), 0);
    const [e] = logged('vault.keypad_open').slice(before);
    assert.deepEqual([e!.opened, e!.taps, e!.visible, typeof e!.since_load, /^\d+x\d+$/.test(String(e!.field))], [false, 4, true, 'number', true]);
  });

  it('사람 없이 도는 하루 한 번 받기(daemon 실행)도 기억한 비밀번호를 움직이는 창의 키패드로 넣는다', { timeout: 60_000 }, async () => {
    await remember();
    await h.control.rpc('run.begin', { runId: 'r-daily', trigger: 'daemon', playbook: 'bank.quickStatement', profile: 'business' });
    await eng.navigate(sid, `${fx.origin}/session`);
    assert.equal(await eng.evaluate(sid, page(0)), 'ok');
    await inPage(SCREENS['창이 미끄러져 올라오는 중']);
    let asked = false;
    void h.control.once('secret.needed', (d) => d.runId === 'r-daily').then(() => (asked = true));
    assert.deepEqual(await ops().bankSecret({ runId: 'r-daily', targetId, selector: '#c049624Pwd', ...stored, waitMs: 1_000, storedOnly: true }), { ok: true, fresh: false });
    assert.deepEqual([await inPage(`document.getElementById('c049624Pwd').value`), asked], ['1234', false]);
  });

  it('대표 생년월일은 화면 칸 없이 앱 입력 창으로 묻고, 날짜가 아니면 invalid, 닫으면 취소로 끝난다', { timeout: 60_000 }, async () => {
    const birth = (h.vault as unknown as { ops: { bankBirth: (r: unknown) => Promise<unknown> } }).ops;
    const kind = 'bank_owner_birth';
    const bankScope = 'business-b0020';
    const ask = async (runId: string, then: () => Promise<unknown>) => {
      await open(runId, 0);
      const needed = h.control.once('secret.needed', (d) => d.runId === runId && d.kind === kind);
      const r = birth.bankBirth({ runId, targetId, scope: bankScope, waitMs: 30_000, storedOnly: false });
      await needed;
      await then();
      return r;
    };
    assert.deepEqual(await ask('r-birth-bad', () => h.provide({ runId: 'r-birth-bad', kind, scope: bankScope }, '991399')), { ok: false, reason: 'invalid' });
    assert.deepEqual(await ask('r-birth-close', () => h.control.rpc('secret.appCancel', { runId: 'r-birth-close', kind, scope: bankScope })), { ok: false, reason: 'cancelled' });
    assert.deepEqual(await ask('r-birth-ok', () => h.provide({ runId: 'r-birth-ok', kind, scope: bankScope }, '900101')), { ok: true, birth: '900101' });
    assert.deepEqual(await h.vault['dispatch']('typist.authOk', { runId: 'r-birth-ok', kind, scope: bankScope }), { saved: true });
    await h.control.rpc('run.begin', { runId: 'r-birth-again', trigger: 'local' });
    const again = { runId: 'r-birth-again', targetId, scope: bankScope, waitMs: 1_000, storedOnly: true };
    assert.deepEqual(await birth.bankBirth(again), { ok: true, birth: '900101' });
    await h.vault.human.markSuspect(kind, bankScope);
    assert.deepEqual(await birth.bankBirth(again), { ok: false, reason: 'needs_user' });
    await h.vault.human.markSuspect(kind, bankScope, false);
    assert.deepEqual(await birth.bankBirth(again), { ok: true, birth: '900101' });
  });
});
