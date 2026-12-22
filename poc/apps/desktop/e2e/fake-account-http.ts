import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AccountClient } from '../dist/remote-ports.js';

type Route = (c: AccountClient, b: Record<string, unknown>, session: string, origin: string) => Promise<[number, unknown]>;

const R: Record<string, Route> = {
  'POST /v1/pass/start': async (c, b, _s, origin) => {
    const r = await c.startPass(String(b.tag));
    return [200, { ...r, url: `${origin}/v1/pass/page/${r.passId}` }];
  },
  'POST /v1/pass/redeem': async (c, b) => {
    const r = await c.redeemPass(String(b.passId));
    return [200, { ...r, expiresInSec: 3600 }];
  },
  'POST /v1/auth/logout': async (c, _b, s) => (await c.logout(s), [204, null]),
  'POST /v1/device-tokens': async (c, b) => [200, await c.deviceToken(String(b.deviceId), null as never, b.scopes as string[] | undefined)],
  'POST /v1/issue-lock/acquire': async (c) => [200, await c.acquireIssueLock(null as never)],
  'POST /v1/issue-lock/renew': async (c, b) => [200, await c.renewIssueLock(null as never, String(b.lockId))],
  'POST /v1/issue-lock/release': async (c, b) => (await c.releaseIssueLock(null as never, String(b.lockId)), [204, null]),
  'POST /v1/devices/enroll': async (c, b, s) => (await c.enrollDesktop(s, b as never), [201, { state: 'active' }]),
};

export async function serveAccount(client: AccountClient): Promise<{ origin: string; hits: string[]; cookies: string[]; srv: http.Server; close(): void }> {
  const hits: string[] = [];
  const cookies: string[] = [];
  const srv = http.createServer((req, res) => {
    const key = `${req.method} ${req.url}`;
    hits.push(key);
    if (req.headers.cookie) cookies.push(`${key} ${req.headers.cookie}`);
    const chunks: Buffer[] = [];
    req.on('data', (d: Buffer) => chunks.push(d));
    req.on('end', () => {
      const route = R[key];
      const send = (status: number, body: unknown) => {
        if (body === null) return void res.writeHead(status).end();
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      };
      if (!route) return send(404, { error: 'request.not_found' });
      let body: Record<string, unknown>;
      try {
        body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>) : {};
      } catch {
        return send(400, { error: 'request.param_rejected' });
      }
      const session = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
      route(client, body, session, `http://127.0.0.1:${(srv.address() as AddressInfo).port}`).then(
        ([status, b]) => send(status, b),
        (e: { code?: string }) => send(e.code === 'account.unauthorized' ? 401 : 400, { error: e.code ?? 'server.unknown' }),
      );
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return { origin: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, hits, cookies, srv, close: () => srv.close() };
}
