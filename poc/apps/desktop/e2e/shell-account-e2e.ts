import './os-guard.js';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, nativeTheme } from 'electron';
import { appPaths, prepareLayout } from '@sax/platform';
import { Egress } from '@sax/net';
import { cloudPorts } from '../dist/remote-cloud.js';
import { serveAccount } from './fake-account-http.js';
import { fakeAccount, softKeys } from './fake-account.js';
import { overlayBounds } from '../dist/secret-window.js';
import { registerShellSchemes, startShell, type Shell } from '../dist/shell-app.js';

registerShellSchemes();
if (process.env.SAX_E2E_THEME === 'light' || process.env.SAX_E2E_THEME === 'dark') nativeTheme.themeSource = process.env.SAX_E2E_THEME;
const ROOT = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'sax-e2e-acct-'));
process.once('exit', () => rmSync(ROOT, { recursive: true, force: true, maxRetries: 2 }));
app.on('window-all-closed', () => {});

const OWNER = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: Array<{ name: string; ok: boolean; detail?: unknown }> = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(detail)}`}`);
};
let S: Shell | undefined;
const js = <T = unknown>(code: string): Promise<T> => S!.win.webContents.executeJavaScript(code) as Promise<T>;
async function until(what: string, fn: () => Promise<boolean>, ms = 15_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn().catch(() => false)) return true;
    await sleep(50);
  }
  console.log(`  (timeout: ${what})`);
  return false;
}
async function press(sel: string) {
  S!.win.webContents.sendInputEvent({ type: 'mouseUp', x: 1, y: 1, button: 'left', clickCount: 1 });
  await sleep(30);
  const ok = await js<boolean>(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b || b.disabled) return false; b.click(); return true; })()`);
  if (!ok) throw new Error(`no button ${sel}`);
}
const callErr = (m: string, p: unknown) => js<string>(`window.sax.call(${JSON.stringify(m)}, ${JSON.stringify(p)}).then(() => 'ok', (e) => String(e.message).replace(/^.*Error: /, ''))`);
const acctScreen = () => js<string | null>(`document.querySelector('[data-acct-screen]')?.dataset.acctScreen ?? null`);
const lockStep = () => js<string | null>(`document.querySelector('[data-lock]')?.dataset.lock ?? null`);
const wipeStep = () => js<string | null>(`document.querySelector('[data-wipe]')?.dataset.wipe ?? null`);
const pinWin = () => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && /\/pin-(enter|create)\.html(\?|$)/.test(w.webContents.getURL()));
const pinReady = () => until('pin window', async () => !!pinWin() && (await pinWin()!.webContents.executeJavaScript(`document.getElementById('cells').children.length === 6`)));
const overCells = () =>
  until('pin window over cells', async () => {
    const w = pinWin();
    const r = await js<{ x: number; y: number; w: number; h: number } | null>(`(() => { const b = document.querySelector('.pin-cells')?.getBoundingClientRect(); return b ? { x: b.left, y: b.top, w: b.width, h: b.height } : null; })()`);
    if (!w || !r) return false;
    const c = S!.win.getContentBounds();
    const b = w.getBounds();
    const want = overlayBounds({ x: c.x + r.x, y: c.y + r.y, width: r.w, height: r.h });
    return Math.abs(b.x - want.x) <= 2 && Math.abs(b.y - want.y) <= 2 && Math.abs(b.width - want.width) <= 2 && Math.abs(b.height - want.height) <= 2;
  });
async function typePin(digits: string) {
  const w = pinWin();
  if (!w) throw new Error('no pin window');
  w.focus();
  await w.webContents.executeJavaScript(`document.getElementById('pin').focus()`);
  for (const d of digits) {
    w.webContents.insertText(d);
    await sleep(40);
  }
}
async function shot(name: string, w?: BrowserWindow) {
  const dir = process.env.SAX_E2E_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await sleep(1_500);
  writeFileSync(path.join(dir, `${name}.png`), (await (w ?? S!.win).webContents.capturePage()).toPNG());
}

async function main() {
  await prepareLayout(ROOT);
  app.setPath('userData', appPaths(ROOT).userData);
  const acct = fakeAccount();
  let who = OWNER;
  let passGate: Promise<void> | null = null;
  let passPending = false;
  acct.client.redeemPass = async () => {
    if (passPending) throw Object.assign(new Error('pending'), { code: 'account.pass_pending' });
    return (await passGate, acct.calls.push('redeem'), { session: 'sxs1.fake', accountId: who, created: who === OWNER });
  };
  const front = await serveAccount(acct.client);
  const egress = new Egress({ cloudDevLocal: true });
  const keys = softKeys();
  const cloud = cloudPorts({ egress, env: 'dev', dev: { accountOrigin: front.origin, relayHost: '127.0.0.1:9' } });
  let relaunched = 0;
  S = await startShell({ engine: { root: ROOT, portal: { kind: 'hometax' } }, remote: { cloud, keys: async () => keys }, profiles: { base: path.join(ROOT, 'profiles'), relaunch: () => void relaunched++ }, show: !!process.env.SAX_E2E_SHOTS, daemon: false, width: 1440, height: 820 });
  S.win.webContents.on('console-message', (e) => {
    if (e.level === 'error') console.log(`  [renderer] ${e.message}`);
  });
  await S.ready;
  await until('renderer ready', async () => (await js('document.body.dataset.ready')) === '1', 60_000);

  check('소개 화면에서는 가입 화면이 덮지 않는다', (await acctScreen()) === null && (await js<boolean>(`!!document.querySelector('[data-onb=skip]')`)));
  await press('[data-onb=skip]');
  check('소개를 넘기면 약관 화면 없이 바로 가입 PASS 화면(닫기 없음, 앱 틀 inert)', await until('gate', async () => (await acctScreen()) === 'pass' && js<boolean>(`!!document.querySelector('[data-login-gate]') && !document.querySelector('[data-act=account-close]') && document.querySelector('#app').inert`)));
  check('제목 "서비스 이용을 위해 본인확인을 부탁드려요", 약관 두 링크, 단추 [동의하고 본인 확인], 이메일 칸 없음', await js<boolean>(`document.querySelector('#acct-title').textContent === '서비스 이용을 위해 본인확인을 부탁드려요' && [...document.querySelectorAll('#modal [data-legal]')].map((b) => b.dataset.legal).join() === 'terms,privacy' && document.querySelector('[data-act=account-pass]').textContent === '동의하고 본인 확인' && !document.querySelector('#modal input')`));
  check('누르기 전에는 약관 동의가 없다', (await js<string | null>(`document.querySelector('section.onb')?.dataset.onboarding ?? null`)) === 'terms');
  await shot('a1-signup-pass');
  await sleep(3_100);
  check('PASS는 실제 입력 뒤에만', (await callErr('account.pass', {})) === 'gesture_required');

  const passWin = () => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().startsWith(`${front.origin}/v1/pass/page/`));
  const closePass = async (at: string, act: string, back: () => Promise<boolean>) => {
    passPending = true;
    await press(`[data-act=${act}]`);
    check(`${at}: 본인 확인 창이 뜬다`, await until('pass window', async () => !!passWin()));
    const w = passWin()!;
    check(`${at}: 창에 닫기가 있다(맥은 시트가 아니다)`, w.isClosable() && w.isModal() === (process.platform !== 'darwin'));
    await sleep(2_000);
    check(`${at}: 확인을 기다리는 동안 앱은 본인 확인 중이다`, await js<boolean>(`document.querySelector('[data-act=${act}]').disabled`));
    S!.win.show();
    for (const n of [1, 2]) {
      S!.win.hide();
      check(`${at}: 본체 창을 숨기면 같이 숨는다(${n}번째)`, await until('pass hidden', async () => !S!.win.isVisible() && !w.isVisible()));
      await sleep(500);
      check(`${at}: 숨은 동안 혼자 다시 뜨지 않는다(${n}번째)`, !w.isVisible());
      S!.win.show();
      check(`${at}: 본체 창을 다시 띄우면 같이 뜬다(${n}번째)`, await until('pass shown again', async () => S!.win.isVisible() && w.isVisible()));
    }
    w.close();
    check(`${at}: 창을 닫으면 앞 화면으로 돌아가고 다시 누를 수 있다`, await until('pass closed', async () => !passWin() && (await back()) && js<boolean>(`!document.querySelector('[data-act=${act}]').disabled && !document.querySelector('.acct-err')`)));
    passPending = false;
  };
  await closePass('가입', 'account-pass', async () => (await acctScreen()) === 'pass');

  let openGate!: () => void;
  passGate = new Promise((r) => (openGate = r));
  await press('[data-act=account-pass]');
  check('PASS 창이 계정 서버 주소로 뜬다', await until('pass window', async () => !!passWin()));
  const pw = passWin()!;
  check('PASS 창은 시작한 확인의 창 키 쿠키를 계정 서버에만 낸다', front.cookies.some((c) => c.startsWith('GET /v1/pass/page/') && c.endsWith(`sax_pass_window=${'a'.repeat(64)}`)), front.cookies);
  check('PASS 창은 위치·알림 같은 권한을 받지 못한다', (await pw.webContents.executeJavaScript(`Promise.all(['geolocation', 'notifications'].map((name) => navigator.permissions.query({ name }).then((r) => r.state)))`)).join() === 'denied,denied');
  await pw.webContents.executeJavaScript(`location.href = 'https://example.com/'`);
  await sleep(800);
  check('PASS 창은 다른 사이트로 넘어가지 않는다', pw.webContents.getURL().startsWith(`${front.origin}/v1/pass/page/`), pw.webContents.getURL());
  await pw.webContents.executeJavaScript(`location.href = '${front.origin}/v1/pass/page/next'`);
  check('같은 계정 서버 안에서는 넘어간다', await until('same-site nav', async () => pw.webContents.getURL() === `${front.origin}/v1/pass/page/next`), pw.webContents.getURL());
  openGate();
  passGate = null;
  check('[동의하고 본인 확인] → PIN 만들기 화면', await until('pin', async () => (await acctScreen()) === 'pin', 20_000), await js(`document.querySelector('#modal .acct-err')?.textContent ?? document.querySelector('#toast')?.textContent`));
  check('[동의하고 본인 확인]이 약관·AI 동의를 남기고 사업자번호 단계로 간다', (await js<string | null>(`document.querySelector('section.onb')?.dataset.onboarding ?? null`)) === 'welcome');
  check('PASS 확인은 제품 클라이언트와 Egress 허용 목록을 지났다', front.hits.includes('POST /v1/pass/start') && egress.audit.some((x) => x.path === 'pass.redeem' && x.status === 200), front.hits);
  await shot('a2-pin-create');
  await press('[data-act=account-pin-cells]');
  check('PIN 칸을 누르면 금고 창이 뜬다(본체 렌더러에는 입력 칸이 없다)', (await pinReady()) && (await js<boolean>(`!document.querySelector('#modal input')`)));
  check('금고 창이 화면의 PIN 칸 위에 꼭 맞게 뜬다(가입)', await overCells(), pinWin()?.getBounds());
  await shot('a2-pin-create-window', pinWin());
  await typePin('123456');
  check('6자리 → "한 번 더 눌러 주세요"', await until('pin2', async () => (await acctScreen()) === 'pin2' && (await js<string>(`document.querySelector('#acct-title').textContent`)) === '한 번 더 눌러 주세요'));
  await shot('a3-pin-again');
  await shot('a3-pin-again-window', pinWin());
  await typePin('654321');
  check('두 번이 다르면 처음 칸으로, "두 번 넣은 PIN이 달라요"', await until('mismatch', async () => (await acctScreen()) === 'pin' && js<boolean>(`!!document.querySelector('[data-pin-mismatch]')`)));
  await typePin('123456');
  await until('pin2 again', async () => (await acctScreen()) === 'pin2');
  await typePin('123456');
  check('같은 PIN 두 번 → 가입이 끝나고 사업자번호 화면', await until('signup done', async () => (await acctScreen()) === null && (await js<string | null>(`document.querySelector('section.onb')?.dataset.onboarding ?? null`)) === 'welcome', 20_000));
  check('금고에 PIN이 있다', await js<boolean>(`window.sax.call('lock.view', {}).then((v) => v.pin === true)`));

  S.win.webContents.sendInputEvent({ type: 'mouseUp', x: 1, y: 1, button: 'left', clickCount: 1 });
  await sleep(30);
  await js(`window.sax.call('lock.now', {})`);
  check('잠그면 "잠겨 있어요"와 [PIN으로 열기], [다른 계정으로 로그인]', await until('locked', async () => (await lockStep()) === 'start' && js<boolean>(`!!document.querySelector('[data-act=lock-pin]') && !!document.querySelector('[data-act=lock-switch]')`)));
  await shot('b1-lock-first');
  await press('[data-act=lock-pin]');
  check('[PIN으로 열기] → PIN 칸과 금고 창', (await until('pin step', async () => (await lockStep()) === 'pin')) && (await pinReady()));
  check('금고 창이 화면의 PIN 칸 위에 꼭 맞게 뜬다(잠금)', await overCells(), pinWin()?.getBounds());
  S.win.setBounds({ ...S.win.getBounds(), width: 1280 });
  check('본체 창 크기가 바뀌면 금고 창이 PIN 칸을 따라간다', await overCells(), pinWin()?.getBounds());
  await shot('b2-pin-enter');
  await shot('b2-pin-enter-window', pinWin());
  await typePin('000000');
  check('틀리면 "PIN이 맞지 않아요"와 남은 횟수', await until('wrong', async () => js<boolean>(`document.querySelector('[data-lock] .lk-h')?.textContent === 'PIN이 맞지 않아요' && /\\d번 더 틀리면 문자로 확인해야 해요/.test(document.querySelector('[data-lock] .lk-sub')?.textContent ?? '')`)));
  await shot('b3-wrong-pin');
  await shot('b3-wrong-pin-window', pinWin());
  await typePin('123456');
  check('맞는 PIN → 열린다', await until('opened', async () => (await lockStep()) === null && !(await js<boolean>(`document.body.classList.contains('is-locked')`))));

  S.win.webContents.sendInputEvent({ type: 'mouseUp', x: 1, y: 1, button: 'left', clickCount: 1 });
  await sleep(30);
  await js(`window.sax.call('lock.now', {})`);
  await until('locked again', async () => (await lockStep()) === 'start');
  await js(`window.sax.call('lock.step', { step: 'pass' })`);
  await until('pass step', async () => (await lockStep()) === 'pass');
  await closePass('PIN을 잊었을 때', 'lock-pass', async () => (await lockStep()) === 'pass' && js<boolean>(`!!document.querySelector('[data-act=lock-back]')`));
  await press('[data-act=lock-back]');
  await until('back to start', async () => (await lockStep()) === 'start');
  await press('[data-act=lock-pin]');
  await pinReady();
  await typePin('123456');
  check('PIN을 잊었을 때: 창을 닫은 뒤에도 쓰던 PIN으로 열린다', await until('old pin', async () => (await lockStep()) === null));
  S.win.webContents.sendInputEvent({ type: 'mouseUp', x: 1, y: 1, button: 'left', clickCount: 1 });
  await sleep(30);
  await js(`window.sax.call('lock.now', {})`);
  await until('locked for wrong pins', async () => (await lockStep()) === 'start');
  await press('[data-act=lock-pin]');
  await pinReady();
  for (let i = 0; i < 5 && pinWin(); i++) {
    await typePin('000000');
    await sleep(800);
  }
  check('5번 틀리면 "PIN을 5번 틀렸어요"와 [PASS로 확인]', await until('blocked', async () => (await lockStep()) === 'blocked' && js<boolean>(`!!document.querySelector('[data-act=lock-pass]')`)));
  await shot('b4-blocked');

  await js(`window.sax.call('lock.step', { step: 'pass' })`);
  check('PIN을 잊었을 때 PASS 화면', await until('pass step', async () => (await lockStep()) === 'pass'));
  await shot('c1-forgot-pin-pass');

  who = OTHER;
  await press('[data-act=lock-pass]');
  check('다른 계정으로 PASS → "다른 계정이 쓰던 PC예요"(지워지는 것 다섯, 남는 것 공동인증서)', await until('wipe warn', async () => (await wipeStep()) === 'warn' && js<boolean>(`(() => { const t = document.querySelector('[data-wipe]').innerText; return t.includes('로그인하면 이 PC의 기록이 지워져요') && (t.match(/지워져요/g) ?? []).length === 6 && t.includes('남아요') && !!document.querySelector('[data-act=account-wipe]') && !!document.querySelector('[data-act=account-wipe-cancel]'); })()`), 20_000));
  await shot('w1-wipe-warn');
  await press('[data-act=account-wipe-cancel]');
  check('[그만두기] → 잠금 화면으로, 지우지 않는다', await until('wipe cancel', async () => (await wipeStep()) === null && (await lockStep()) !== null) && relaunched === 0);
  await js(`window.sax.call('lock.step', { step: 'pass' })`);
  await until('pass step again', async () => (await lockStep()) === 'pass');
  await press('[data-act=lock-pass]');
  await until('wipe warn again', async () => (await wipeStep()) === 'warn', 20_000);
  await press('[data-act=account-wipe]');
  check('[지우고 로그인] → "이 PC를 새로 준비하고 있어요", 앱을 다시 켠다', await until('wipe working', async () => (await wipeStep()) === 'working' && relaunched === 1));
  await shot('w2-wipe-working');

  check('렌더러에 세션과 PIN이 없다', !/sxs1|123456/.test(await js<string>(`document.body.innerHTML`)));
  check('화면 글에 가운데점이 없다', !(await js<string>(`document.body.innerText`)).includes('·'));
}

app.whenReady().then(async () => {
  try {
    await main();
  } catch (e) {
    check('e2e 예외 없음', false, (e as Error).stack);
  }
  await S?.close().catch(() => {});
  console.log(`${results.filter((r) => r.ok).length}/${results.length} ok`);
  app.exit(results.length && results.every((r) => r.ok) ? 0 : 1);
});
