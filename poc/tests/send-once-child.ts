import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { MessageChannel } from 'node:worker_threads';
import { app, BaseWindow } from 'electron';
import { wrapPort } from '@sax/platform';
import { EmbeddedBrowser, keepDrawingWhenHidden } from '../apps/desktop/src/embedded-browser.ts';
import { startHarness } from './harness.ts';
import { RawEngine, sleep } from './raw-engine.ts';

export interface SendOnceRun {
  guarded: boolean;
  free: number;
  once: Record<string, number>;
  slow: string;
}

const [userData, resultFile] = process.argv.slice(-2) as [string, string];
const POST = `{ method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } }`;
const PRESSES: Record<string, string> = {
  fetch: `await fetch('/issue', ${POST}).catch(() => {})`,
  'other-host': `await fetch('OTHER/issue', ${POST}).catch(() => {})`,
  'sync-xhr': `const x = new XMLHttpRequest(); x.open('POST', '/issue', false); try { x.send('{}'); } catch {}`,
  form: `const f = document.createElement('form'); f.method = 'post'; f.action = '/issue'; f.target = 'in'; document.body.append(f); f.submit()`,
  beside: `const p = fetch('/issue', ${POST}).catch(() => {}); await Promise.all(['/a', '/b', '/c'].map((u) => fetch(u))); await p`,
};

async function press(): Promise<SendOnceRun> {
  let issued = 0;
  const srv = http.createServer((req, res) => {
    req.resume().on('end', () => {
      res.setHeader('access-control-allow-origin', '*').setHeader('access-control-allow-headers', 'content-type');
      if (req.method === 'POST') {
        issued++;
        setTimeout(() => req.socket.destroy(), 30);
      } else setTimeout(() => res.setHeader('content-type', 'text/html').end('<body>ok<iframe name="in"></iframe></body>'), req.url === '/slow' ? 3_000 : 0);
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as AddressInfo).port;
  const h = await startHarness({ root: path.join(userData, 'vault') });
  const browser = new MessageChannel();
  h.vault.attachPort('browser', wrapPort(browser.port1, 'node'));
  const embedded = new EmbeddedBrowser({ win: new BaseWindow({ width: 1300, height: 900, show: false }), log: h.log, post: (m) => browser.port2.postMessage(m) });
  browser.port2.on('message', (m) => embedded.feed(m));
  const eng = new RawEngine(h.client);
  await h.client.rpc('browser.launch');
  const { sessionId, targetId } = await eng.attachRunPage();
  const page = h.vault.relay!.targets.get(targetId)!;
  const inPage = async (code: string): Promise<unknown> =>
    (await h.vault.relay!.send<{ result: { value?: unknown } }>('Runtime.evaluate', { expression: `(async () => { ${code} })()`, returnByValue: true, awaitPromise: true }, page.vaultSession)).result.value;
  const pressed = async (how: string, on: boolean): Promise<number> => {
    const code = PRESSES[how]!.replace('OTHER', `http://localhost:${port}`);
    await eng.navigate(sessionId, `http://127.0.0.1:${port}/`);
    await inPage(`await fetch('/warm'); await fetch('http://localhost:${port}/warm')`);
    await h.client.rpc('browser.sendOnce', { on });
    issued = 0;
    await inPage(code);
    await sleep(1_000);
    await h.client.rpc('browser.sendOnce', { on: false });
    return issued;
  };
  const free = await pressed('fetch', false);
  const once: Record<string, number> = {};
  for (const how of Object.keys(PRESSES)) once[how] = await pressed(how, true);
  const { guarded } = await h.client.rpc<{ guarded: boolean }>('browser.sendOnce', { on: true });
  const slow = String(await inPage(`const s = fetch('/slow').then((r) => r.ok, () => false); await new Promise((r) => setTimeout(r, 200)); await fetch('/issue', ${POST}).catch(() => {}); return await s`));
  await h.vault.shutdown();
  srv.closeAllConnections();
  srv.close();
  return { guarded, free, once, slow };
}

app.setPath('userData', userData);
app.commandLine.appendSwitch('no-proxy-server');
keepDrawingWhenHidden();
app.on('window-all-closed', () => {});
void app.whenReady().then(press).then(
  async (run) => {
    await fs.writeFile(resultFile, JSON.stringify(run));
    app.quit();
  },
  (e: Error) => {
    console.error(e.stack);
    app.exit(1);
  },
);
