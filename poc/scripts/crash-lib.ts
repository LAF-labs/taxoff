import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const POC = path.resolve(import.meta.dirname, '..');
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until<T>(what: string, fn: () => Promise<T | false | null | undefined>, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await sleep(150);
  }
}
const request = (port: number, p: string, body?: unknown): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method: body === undefined ? 'GET' : 'POST', agent: false }, (res) => {
      let t = '';
      res.on('data', (c: Buffer) => (t += c.toString('utf8')));
      res.on('end', () => resolve(t));
      res.on('error', reject);
    });
    r.on('error', reject);
    r.end(body === undefined ? undefined : JSON.stringify(body));
  });

export interface FakeState { gateway: boolean; loggedIn: boolean; stage: string; screen: string | null; held: string | null; hits: Record<string, number>; invoices: Array<{ no: string; to: string; total: string }>; certs: Array<{ doc: string; no: string; printed: number }> }
export interface Fake { info: string; ctl(cmd: string): Promise<FakeState>; close(): void }
function firstLine(c: ChildProcess, re: RegExp, show: boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    let buf = '';
    c.stdout!.on('data', (d: Buffer) => {
      const t = d.toString('utf8');
      if (show) process.stdout.write(t.replace(/^/gm, '    | '));
      buf += t;
      const m = re.exec(buf);
      if (m) resolve(m[1]!);
    });
    c.once('exit', (code) => reject(new Error(`exit ${code}: ${buf.slice(-400)}`)));
  });
}
export async function startFake(dir: string, clock?: string): Promise<Fake> {
  mkdirSync(dir, { recursive: true });
  const c = spawn(process.execPath, ['--conditions=development', path.join(POC, 'tests/crash-world.ts'), dir], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, ...(clock ? { CRASH_CLOCK: clock } : {}) } });
  const info = await firstLine(c, /^(\{.*\})$/m, false);
  const { ctl } = JSON.parse(info) as { ctl: number };
  return { info, ctl: async (cmd) => JSON.parse(await request(ctl, cmd)) as FakeState, close: () => c.kill('SIGKILL') };
}

export interface AppProc { cmd<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>; kill(): Promise<void> }
export async function startApp(o: { home: string; name?: string; clock?: string; fake: Fake; env?: Record<string, string>; verbose?: boolean }): Promise<AppProc> {
  const root = path.join(o.home, `SovereignAX-crash${o.name ? `-${o.name}` : ''}`);
  const env: Record<string, string | undefined> = { ...process.env, HOME: o.home, CRASH_ROOT: root, CRASH_HOMETAX: o.fake.info, SAX_DEV_GATEWAY: (JSON.parse(o.fake.info) as { gateway: string }).gateway, SAX_DEV_PACKAGES: path.join(POC, 'packages/engine/playbooks'), SAX_DEV_APP_VERSION: '999.0.0', ...(o.clock ? { CRASH_CLOCK: o.clock } : {}), ...o.env };
  for (const k of Object.keys(env)) if (/proxy|^NODE_|SSL_|CA_/i.test(k)) delete env[k];
  const electron = [path.join(POC, 'node_modules/.bin/electron'), path.join(POC, 'apps/desktop/e2e-dist/crash-shell.js')];
  const linux = os.platform() === 'linux';
  if (linux) env.ELECTRON_DISABLE_SANDBOX = '1';
  const argv = linux ? ['xvfb-run', '-a', '-s', '-screen 0 1440x900x24', ...electron] : electron;
  const c = spawn(argv[0]!, argv.slice(1), { env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const gone = new Promise<void>((r) => c.once('exit', () => r()));
  const port = Number(await firstLine(c, /CRASH_PORT (\d+)/, o.verbose === true));
  return {
    cmd: async (cmd, args = {}) => {
      const r = JSON.parse(await request(port, '/', { cmd, args })) as { v?: never; e?: string };
      if (r.e) throw new Error(`${cmd}: ${r.e}`);
      return r.v as never;
    },
    kill: async () => {
      try {
        process.kill(-c.pid!, 'SIGKILL');
      } catch {
        c.kill('SIGKILL');
      }
      await gone;
      await sleep(300);
    },
  };
}
