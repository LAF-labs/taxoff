import './os-guard.js';
import './crash-clock.js';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { app, BrowserWindow, powerMonitor, session, utilityProcess, webContents } from 'electron';
import { Egress } from '@sax/net';
import { appPaths, prepareLayout } from '@sax/platform';
import { softNoiseStatic, softSigner, VD_PURPOSES, x25519Public } from '@sax/remote';
import { EMBEDDED_PARTITION } from '../dist/embedded-browser.js';
import { initialOnbState } from '../dist/onboarding.js';
import { summarize } from '../dist/approval-gate.js';
import { cloudPorts } from '../dist/remote-cloud.js';
import { registerShellSchemes, startShell, type Shell } from '../dist/shell-app.js';
import { serveAccount } from './fake-account-http.js';
import { fakeAccount } from './fake-account.js';

const ROOT = process.env.CRASH_ROOT!;
const HOMETAX = JSON.parse(process.env.CRASH_HOMETAX!) as { tls: number; fingerprint: string };
const SIGN = process.env.CRASH_SIGN ?? 'simple_auth';

app.commandLine.appendSwitch('host-resolver-rules', `MAP hometax.go.kr 127.0.0.1:${HOMETAX.tls}, MAP *.hometax.go.kr 127.0.0.1:${HOMETAX.tls}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`);
registerShellSchemes();
const CLOCK = process.env.CRASH_CLOCK;
if (CLOCK) {
  const fork = utilityProcess.fork.bind(utilityProcess);
  utilityProcess.fork = (entry, args = [], o = {}) => fork(path.join(import.meta.dirname, 'crash-child.js'), [entry, ...args], { ...o, env: { ...o.env, CRASH_CLOCK: CLOCK } });
}
app.on('window-all-closed', () => {});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let S: Shell;
let lockLost = false;
let front: Awaited<ReturnType<typeof serveAccount>>;
const js = <T = unknown>(code: string): Promise<T> => S.win.webContents.executeJavaScript(code) as Promise<T>;
async function until(what: string, fn: () => unknown, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await Promise.resolve().then(fn).catch(() => false)) return;
    await sleep(50);
  }
  throw new Error(`timeout: ${what}`);
}
const syncRenderer = () => js(`(() => { window.__D ??= Date; const R = window.__D; const ahead = ${Date.now()} - R.now(); const now = () => R.now() + ahead; window.Date = new Proxy(R, { construct: (t, a, n) => Reflect.construct(t, a.length ? a : [now()], n), get: (t, k) => (k === 'now' ? now : Reflect.get(t, k)) }); })()`);
const gesture = () => S.win.webContents.sendInputEvent({ type: 'mouseUp', x: 1, y: 1, button: 'left', clickCount: 1 });
async function press(sel: string): Promise<void> {
  gesture();
  await sleep(40);
  if (!(await js(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b || b.disabled) return false; b.click(); return true; })()`))) throw new Error(`no button ${sel}`);
}
const acctScreen = () => js<string | null>(`document.querySelector('[data-acct-screen]')?.dataset.acctScreen ?? null`);
const lockStep = () => js<string | null>(`document.querySelector('[data-lock]')?.dataset.lock ?? null`);
async function typePin(): Promise<void> {
  const pin = () => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && /\/pin-(enter|create)\.html(\?|$)/.test(w.webContents.getURL()));
  await until('pin window', async () => !!pin() && ((await pin()!.webContents.executeJavaScript(`document.getElementById('cells').children.length === 6`)) as boolean));
  const w = pin()!;
  w.focus();
  await w.webContents.executeJavaScript(`document.getElementById('pin').focus()`);
  for (const c of '123456') {
    void w.webContents.insertText(c);
    await sleep(40);
  }
}

const seed = (n: number) => new Uint8Array(createHash('sha256').update(`crash-${n}`).digest());

const commands: Record<string, (a: Record<string, never>) => Promise<unknown>> = {
  async setup() {
    await until('onboarding', () => js(`!!document.querySelector('[data-onb=skip]')`));
    await press('[data-onb=skip]');
    await until('pass', async () => (await acctScreen()) === 'pass');
    await press('[data-act=account-pass]');
    await until('pin', async () => (await acctScreen()) === 'pin');
    await press('[data-act=account-pin-cells]');
    await typePin();
    await until('pin2', async () => (await acctScreen()) === 'pin2');
    await typePin();
    await until('signup done', async () => (await acctScreen()) === null);
    await sleep(500);
    const prof = (await S.host.rpc('profile.upsert', { kind: 'business', displayName: '가나다컴퍼니', bizNo: '1234567891', repName: '김가나', bizType: '서비스업', bizItem: '경영 컨설팅', address: null, email: 'office@ganada.example', signMethod: SIGN, corpNo: null })) as { id: string };
    const load = (await S.host.rpc('onboarding.load', { profileKind: 'business' }).catch(() => null)) as { state?: object } | Array<{ state?: object }> | null;
    const state = { ...initialOnbState(), ...((Array.isArray(load) ? load[0]?.state : load?.state) ?? {}), step: 'done', auth: SIGN === 'cert' ? 'cert' : 'simple' };
    await S.host.rpc('onboarding.save', { profileKind: 'business', profileId: prof.id, step: 'done', state });
    await js(`window.sax.call('counterparty.save', { name: '에이상사', bizNo: '2148651233', email: 'tax@asangsa.example' })`);
    return S.host.rpc('registry.sync', {});
  },
  async unlock() {
    await until('lock', async () => (await lockStep()) !== null);
    if ((await lockStep()) === 'start') await press('[data-act=lock-pin]');
    await typePin();
    await until('unlocked', async () => (await lockStep()) === null);
    await S.ready;
    await until('renderer', async () => (await js('document.body.dataset.ready')) === '1');
  },
  async say(a: { text: string; owner?: boolean }) {
    if (a.owner) gesture();
    await sleep(a.owner ? 40 : 2_100);
    const had = new Set(S.runs.list().map((r) => r.id));
    await js(`(() => { const b = document.querySelector('#composer'); b.value = ${JSON.stringify(a.text)}; b.dispatchEvent(new Event('input')); document.querySelector('.sx-send').click(); })()`);
    await until('answer', async () => !(await js(`!!document.querySelector('[data-agent-progress]')`)) && (await js<number>(`document.querySelectorAll('.sx-thread > *').length`)) > 1, 30_000);
    return S.runs.list().find((r) => !had.has(r.id))?.id ?? null;
  },
  async draft(a: { cert?: string; amount?: number }) {
    if (a.cert) return S.runs.createCertDraft(a.cert as never, JSON.parse(String((a as { inputs?: string }).inputs))).id;
    const cp = ((await js(`window.sax.call('counterparties.list', {})`)) as Array<{ name: string }>)[0]!;
    return S.runs.createDraft(cp as never, a.amount ?? 100_000, null, '경영 컨설팅').id;
  },
  async prepare(a: { id: string }) {
    const sel = `[data-run="${a.id}"] [data-act=prepare]`;
    await until('card', () => js(`!!document.querySelector(${JSON.stringify(sel)})`), 5000);
    await press(sel);
  },
  async press(a: { sel: string }) {
    await press(a.sel);
  },
  async gesture() {
    gesture();
    await sleep(40);
  },
  async barText() {
    const { req } = S.bar as unknown as { req: { gate?: Parameters<typeof summarize>[0] } | null };
    return S.bar.snapshot().visible && req?.gate ? `${S.bar.snapshot().reqId!.slice(-6)} ${JSON.stringify(summarize(req.gate))}` : null;
  },
  async approve() {
    await until('approval bar', () => S.bar.snapshot().visible && S.bar.snapshot().armed && S.bar.snapshot().committed?.mode === 'armed', 90_000);
    const t = S.bar.snapshot().targets.approve;
    const p = { x: Math.floor(t.x + t.width / 2), y: Math.floor(t.y + t.height / 2) };
    const wc = S.bar.view.webContents;
    wc.sendInputEvent({ type: 'mouseEnter', ...p });
    wc.sendInputEvent({ type: 'mouseMove', ...p, movementX: 3, movementY: 1 });
    wc.sendInputEvent({ type: 'mouseDown', ...p, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', ...p, button: 'left', clickCount: 1 });
  },
  async secret(a: { text: string }) {
    const field = () => S.win.getChildWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('vault-field.html') && !w.webContents.isLoading());
    await until('secret ask', () => !!S.secretAsk() && !!field(), 180_000);
    const id = S.secretAsk()!.reqId;
    const wc = field()!.webContents;
    field()!.focus();
    await wc.executeJavaScript(`document.querySelector('input').focus()`);
    await wc.insertText(a.text);
    await sleep(200);
    await press(`[data-secret-ask="${id}"] button[type=submit]`);
    await until('secret taken', () => S.secretAsk()?.reqId !== id);
  },
  async account(a: { up: boolean }) {
    if (a.up && !front.srv.listening) await new Promise<void>((r) => front.srv.listen(Number(new URL(front.origin).port), '127.0.0.1', r));
    if (!a.up && front.srv.listening) {
      front.srv.close();
      front.srv.closeAllConnections();
    }
    return front.hits.length;
  },
  async lock(a: { lost: boolean }) {
    lockLost = a.lost;
  },
  async byHand(a: { sign: string }) {
    const page = webContents.getAllWebContents().find((w) => /hometax/.test(w.getURL()))!;
    const click = (sel: string) => until(sel, () => page.executeJavaScript(`(() => { const b = document.querySelector('${sel}'); if (!b) return false; b.click(); return true; })()`));
    await click('[id$=isnPreviewPopup_wframe_btnProcessView]');
    await click('[id$=UTEETZZA89_wframe_trigger20]');
    await click(`[id$=UTEETZZA08_wframe_${a.sign === 'cert' ? 'group596123' : 'group111'}] button`);
  },
  async killTab() {
    webContents.getAllWebContents().find((w) => /hometax/.test(w.getURL()))!.forcefullyCrashRenderer();
  },
  async freezeTab() {
    void webContents.getAllWebContents().find((w) => /hometax/.test(w.getURL()))!.executeJavaScript('for (;;);').catch(() => {});
  },
  async stop(a: { id: string }) {
    await S.runs.stop(a.id);
  },
  async state() {
    const past = (await S.host.rpc('db.query.runs.history', { limit: 20 }).catch((e: Error) => e.message)) as unknown;
    return {
      lock: await lockStep(),
      runs: S.runs.list().map((r) => ({ id: r.id, cert: r.cert?.code, status: r.status, step: r.steps.find((s) => s.state === 'now')?.label, turn: r.turn?.text, note: r.stoppedNote, info: r.info, inDoubt: r.inDoubt, check: r.check, result: r.result, resumedFrom: r.resumedFrom })),
      past,
      says: await js(`[...document.querySelectorAll('.sx-thread > *')].map((e) => e.innerText.trim()).filter(Boolean).slice(-6)`),
    };
  },
  async js(a: { code: string }) {
    return js(a.code);
  },
  async call(a: { method: string; params?: Record<string, unknown> }) {
    return S.host.rpc(a.method, a.params ?? {});
  },
  async tabs() {
    return Promise.all(webContents.getAllWebContents().filter((w) => /hometax/.test(w.getURL())).map(async (w) => ({ url: w.getURL(), frames: await Promise.all(w.mainFrame.framesInSubtree.map(async (f) => ({ url: f.url, text: await f.executeJavaScript(`document.body.innerText.slice(0, 300)`).catch((e: Error) => e.message) }))) })));
  },
  async shot(a: { file: string }) {
    writeFileSync(a.file, (await S.win.webContents.capturePage()).toPNG());
    if (S.bar.snapshot().visible) writeFileSync(a.file.replace(/\.png$/, '-bar.png'), (await S.bar.view.webContents.capturePage().catch(() => S.win.webContents.capturePage())).toPNG());
  },
} as never;

async function main(): Promise<void> {
  await app.whenReady();
  powerMonitor.getSystemIdleTime = () => 0;
  await prepareLayout(ROOT);
  app.setPath('userData', appPaths(ROOT).userData);
  session.fromPartition(EMBEDDED_PARTITION).setCertificateVerifyProc((r, cb) => {
    const got = Buffer.from(r.certificate.fingerprint.replace(/^sha256\//, ''), 'base64').toString('hex');
    cb(got === HOMETAX.fingerprint.replaceAll(':', '').toLowerCase() ? 0 : -2);
  });
  const vd = softSigner(seed(2), VD_PURPOSES);
  const account = { ...fakeAccount().client, renewIssueLock: async () => {
    if (lockLost) throw Object.assign(new Error('lock'), { code: 'account.issue_lock_lost' });
    return { expiresAt: Date.now() + 90_000 };
  }, deviceToken: async (deviceId: string, _dpop: unknown, scopes: readonly string[] = ['gateway']) => {
    const accountId = '00000000-0000-4000-8000-000000000001';
    const expiresAt = Date.now() + 15 * 60_000;
    const claims = { v: 1, typ: 'device', kid: 'crash', acc: accountId, dev: deviceId, role: 'desktop', scp: scopes, cnf: Buffer.from(vd.publicKey).toString('base64'), tier: 'paid', iat: Date.now(), exp: expiresAt, jti: 'crash' };
    return { token: `sxd1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${'A'.repeat(86)}`, expiresAt, scopes: [...scopes], accountId };
  } };
  front = await serveAccount(account);
  if (process.env.CRASH_ACCOUNT === 'down') await commands.account!({ up: false } as never);
  const cloud = cloudPorts({ egress: new Egress({ cloudDevLocal: true }), env: 'dev', dev: { accountOrigin: front.origin, relayHost: '127.0.0.1:9' } });
  const keys = { noise: softNoiseStatic(seed(1)), vd, kvPublic: () => x25519Public(seed(3)) };
  S = await startShell({ engine: { root: ROOT, portal: { kind: 'hometax' } }, remote: { cloud, keys: async () => keys }, profiles: { base: path.join(ROOT, 'profiles'), relaunch: () => {} }, show: process.env.CRASH_SHOW === '1', daemon: false, width: 1280, height: 820 });
  if (CLOCK) S.win.webContents.on('dom-ready', () => void syncRenderer());
  S.win.webContents.on('console-message', (e) => {
    if (e.level === 'error') console.log(`[renderer] ${e.message}`);
  });
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString('utf8')));
    req.on('end', () => {
      const { cmd, args } = JSON.parse(body) as { cmd: string; args: Record<string, never> };
      commands[cmd]!(args).then(
        (v) => res.end(JSON.stringify({ v })),
        (e: Error) => res.end(JSON.stringify({ e: e.message })),
      );
    });
  });
  server.listen(0, '127.0.0.1', () => console.log(`CRASH_PORT ${(server.address() as { port: number }).port}`));
}
main().catch((e: Error) => {
  console.log(`CRASH_FAIL ${e.stack}`);
  app.exit(1);
});
