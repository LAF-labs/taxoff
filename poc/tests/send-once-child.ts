import { generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import http2 from 'node:http2';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { MessageChannel } from 'node:worker_threads';
import { app, BaseWindow, session } from 'electron';
import { wrapPort } from '@sax/platform';
import { EmbeddedBrowser, keepDrawingWhenHidden } from '../apps/desktop/src/embedded-browser.ts';
import { onlyHttp1 } from '../apps/desktop/src/send-once.ts';
import { startHarness } from './harness.ts';
import { RawEngine, sleep } from './raw-engine.ts';

export interface SendOnceRun {
  guarded: boolean;
  free: number;
  once: Record<string, number>;
  slow: string;
  /** 앞 요청을 기다리다 취소된 요청이 있은 뒤, 다음 요청이 나가는 데 걸린 시간(ms) */
  afterCancel: number;
  /** HTTP/2도 받는 서버와 쓴 HTTP 판 */
  http: string;
  /** 누리집이 받은 브라우저 이름(화면이 읽는 값과 요청 머리말) */
  agents: string[];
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

const der = (tag: number, ...parts: Uint8Array[]): Buffer => {
  const b = Buffer.concat(parts);
  return Buffer.concat([Buffer.from(b.length < 128 ? [tag, b.length] : b.length < 256 ? [tag, 0x81, b.length] : [tag, 0x82, b.length >> 8, b.length & 255]), b]);
};
function selfSigned(): { key: string; cert: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const alg = der(0x30, Buffer.from('06082a8648ce3d040302', 'hex'));
  const name = der(0x30, der(0x31, der(0x30, Buffer.from('0603550403', 'hex'), der(0x0c, Buffer.from('test')))));
  const until = der(0x30, der(0x17, Buffer.from('200101000000Z')), der(0x17, Buffer.from('491231000000Z')));
  const body = der(0x30, der(0xa0, Buffer.from('020102', 'hex')), Buffer.from('020101', 'hex'), alg, name, until, name, publicKey.export({ type: 'spki', format: 'der' }));
  const cert = der(0x30, body, alg, der(0x03, Buffer.from([0]), sign('sha256', body, privateKey)));
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, cert: `-----BEGIN CERTIFICATE-----\n${cert.toString('base64')}\n-----END CERTIFICATE-----\n` };
}

async function httpUsed(): Promise<string> {
  const srv = http2.createSecureServer({ ...selfSigned(), allowHTTP1: true }, (req, res) => void res.end(req.httpVersion));
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const ses = session.fromPartition('http-used');
  ses.setCertificateVerifyProc((_r, cb) => cb(0));
  const v = await (await ses.fetch(`https://127.0.0.1:${(srv.address() as AddressInfo).port}/`)).text();
  await ses.closeAllConnections();
  srv.close();
  return v;
}

async function press(): Promise<SendOnceRun> {
  let issued = 0;
  let agent = '';
  const srv = http.createServer((req, res) => {
    agent = String(req.headers['user-agent']);
    req.resume().on('end', () => {
      res.setHeader('access-control-allow-origin', '*').setHeader('access-control-allow-headers', 'content-type');
      if (req.method === 'POST') {
        issued++;
        setTimeout(() => (req.url === '/held' ? res.end() : req.socket.destroy()), req.url === '/held' ? 500 : 30);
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
  await eng.navigate(sessionId, `http://127.0.0.1:${port}/`);
  const agents = [String(await inPage('return navigator.userAgent')), agent];
  const free = await pressed('fetch', false);
  const once: Record<string, number> = {};
  for (const how of Object.keys(PRESSES)) once[how] = await pressed(how, true);
  const { guarded } = await h.client.rpc<{ guarded: boolean }>('browser.sendOnce', { on: true });
  const slow = String(await inPage(`const s = fetch('/slow').then((r) => r.ok, () => false); await new Promise((r) => setTimeout(r, 200)); await fetch('/issue', ${POST}).catch(() => {}); return await s`));
  const afterCancel = Number(await inPage(`const c = new AbortController(); const a = fetch('/held', ${POST}); setTimeout(() => c.abort(), 200); await fetch('/issue', { ...${POST}, signal: c.signal }).catch(() => {}); await a; const t = performance.now(); await fetch('/held', ${POST}); await fetch('/held', ${POST}); return performance.now() - t`));
  await h.vault.shutdown();
  srv.closeAllConnections();
  srv.close();
  return { guarded, free, once, slow, afterCancel, http: await httpUsed(), agents };
}

app.setName('@sax/desktop');
app.setPath('userData', userData);
app.commandLine.appendSwitch('no-proxy-server');
keepDrawingWhenHidden();
onlyHttp1(app);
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
