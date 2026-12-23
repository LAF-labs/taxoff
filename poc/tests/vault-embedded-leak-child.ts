import fs from 'node:fs/promises';
import path from 'node:path';
import { MessageChannel } from 'node:worker_threads';
import { app, BaseWindow } from 'electron';
import { wrapPort } from '@sax/platform';
import { testSecret } from '@sax/vault';
import { EmbeddedBrowser, keepDrawingWhenHidden } from '../apps/desktop/src/embedded-browser.ts';
import { startFixture } from './fixtures/server.ts';
import { startHarness } from './harness.ts';
import { RawEngine, sleep } from './raw-engine.ts';

export interface EmbeddedLeakRun {
  typedByVault: string;
  typedInTextField: string;
  savedByPage: string;
}

const [userData, resultFile] = process.argv.slice(-2) as [string, string];

async function typeAndLeak(): Promise<EmbeddedLeakRun> {
  const run: EmbeddedLeakRun = { typedByVault: testSecret('TEST-EMB'), typedInTextField: testSecret('TEST-TXT'), savedByPage: testSecret('TEST-CTL') };
  const fx = await startFixture();
  const h = await startHarness({ root: path.join(userData, 'vault') });
  const browser = new MessageChannel();
  h.vault.attachPort('browser', wrapPort(browser.port1, 'node'));
  const embedded = new EmbeddedBrowser({ win: new BaseWindow({ width: 1300, height: 900, show: false }), log: h.log, post: (m) => browser.port2.postMessage(m) });
  browser.port2.on('message', (m) => embedded.feed(m));
  const eng = new RawEngine(h.client);
  await h.client.rpc('browser.launch');
  const { sessionId, targetId } = await eng.attachRunPage();
  const page = h.vault.relay!.targets.get(targetId)!;
  const inPage = async (expression: string): Promise<unknown> =>
    (await h.vault.relay!.send<{ result: { value?: unknown } }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, page.vaultSession)).result.value;

  await h.control.rpc('run.begin', { runId: 'emb', trigger: 'local' });
  await eng.navigate(sessionId, `${fx.origin}/login`);
  await inPage(`document.getElementById('pw').focus()`);
  const fill = { runId: 'emb', targetId, frame: 'main', element: '#pw', secret: { kind: 'portal_password', scope: 'personal' }, slot: { secretKind: 'portal_password', purpose: 'login' } };
  const needed = h.control.once('secret.needed', (d) => d.runId === 'emb');
  await h.client.rpc('typist.fill', fill);
  await needed;
  await h.provide({ runId: 'emb', kind: 'portal_password', scope: 'personal' }, run.typedByVault);
  const closed = h.client.once('secret_window.closed', (d) => d.targetId === targetId);
  await h.client.rpc('typist.fill', fill);
  await closed;
  await inPage(`document.getElementById('note').focus()`);
  await h.vault.relay!.send('Input.insertText', { text: run.typedInTextField }, page.vaultSession);
  const typed = await inPage(`[document.getElementById('pw').value, document.getElementById('note').value]`);
  if (JSON.stringify(typed) !== JSON.stringify([run.typedByVault, run.typedInTextField])) throw new Error('page did not receive the typed values');
  await inPage(`(() => {
    const v = document.getElementById('pw').value;
    document.title = v;
    document.body.append(v);
    history.replaceState(null, '', '#' + v);
    localStorage.setItem('control', ${JSON.stringify(run.savedByPage)});
    const child = document.getElementById('child').contentDocument;
    child.getElementById('cpw').value = v;
    child.querySelector('form').submit();
  })()`);
  await sleep(2_000);
  await inPage(`document.getElementById('f').submit()`);
  await sleep(1_000);
  await h.vault.shutdown();
  await fx.close();
  return run;
}

app.setPath('userData', userData);
keepDrawingWhenHidden();
app.on('window-all-closed', () => {});
void app.whenReady().then(typeAndLeak).then(
  async (run) => {
    await fs.writeFile(resultFile, JSON.stringify(run));
    app.quit();
  },
  (e: Error) => {
    console.error(e.stack);
    app.exit(1);
  },
);
