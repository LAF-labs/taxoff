import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startFixture, type Fixture } from './fixtures/server.ts';
import { startHarness, testPolicy, type Harness } from './harness.ts';
import { RawEngine, sleep } from './raw-engine.ts';

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];
const PAGE = `document.body.innerHTML = \`<div id=pop><form id=c049624Frm><input id=c049624accNo title=계좌번호>
<input type=password name=pwd id=c049624Pwd maxlength=4 class="text nppfs-npv" readonly=readonly nppfs-keypad-uuid=nppfs-keypad-pwd>
<input id=c049624Psnbizpeno7></form>
<div id=nppfs-keypad-pwd style="display:none"><div class=kpd-wrap>
${['모두지움', '버튼섞기', '닫기', ...DIGITS.slice(0, 9), '한개지움', '0', '확인'].map((l) => `<img alt="" aria-label="${l}" style="display:inline-block;width:40px;height:30px">`).join('')}
</div></div></div>\`;
const pw = document.getElementById('c049624Pwd'), kp = document.getElementById('nppfs-keypad-pwd');
pw.addEventListener('click', () => (kp.style.display = 'block'));
for (const k of kp.querySelectorAll('img')) k.addEventListener('click', () => { const l = k.getAttribute('aria-label'); if (/^\\d$/.test(l)) pw.value += l; if (l === '확인') kp.style.display = 'none'; });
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
  for (const waitMs of [0, 3_000]) {
    it(`사장님 답이 ${waitMs}ms 뒤에 와도 화면 키패드로 네 자리를 넣는다`, { timeout: 60_000 }, async () => {
      const runId = `r${waitMs}`;
      const scope = 'business-b0020-0123456789abcdef';
      await h.control.rpc('run.begin', { runId, trigger: 'local' });
      await eng.navigate(sid, `${fx.origin}/session`);
      assert.equal(await eng.evaluate(sid, PAGE), 'ok');
      const ops = (h.vault as unknown as { ops: { bankSecret: (r: unknown) => Promise<unknown> } }).ops;
      const needed = h.control.once('secret.needed', (d) => d.runId === runId);
      const res = ops.bankSecret({ runId, targetId, selector: '#c049624Pwd', kind: 'bank_account_password', scope, waitMs: 30_000 });
      await needed;
      await sleep(waitMs);
      await h.provide({ runId, kind: 'bank_account_password', scope }, '1234');
      const r = await res;
      assert.deepEqual(r, { ok: true, fresh: true });
    });
  }
});
