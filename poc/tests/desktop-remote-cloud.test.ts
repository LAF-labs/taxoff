import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { CLOUD_ORIGIN, CLOUD_WS_HOST, Egress, cloudHeaders, cloudRequestCheck, cloudSocketCheck } from '@sax/net';
import { VD_PURPOSES, b64, deviceAuthHeaders, ed25519Keygen, relayRoomPath, relayUrl, softSigner, uuid4, wsRelayClient, x25519Keygen } from '../packages/remote/src/index.ts';
import { cloudPorts, type CloudPorts, type DeviceAuth } from '../apps/desktop/src/remote-cloud.ts';
import { DeviceManager, type DeviceManagerSession } from '../apps/desktop/src/remote-devices.ts';
import { MockMailSender, startAccount } from '../services/account/src/index.ts';
import { startRelay } from '../services/relay/src/index.ts';
import { ed25519Private, ed25519RawPublic } from '../services/shared/src/index.ts';

const hex = () => randomBytes(32).toString('hex');
const INSTALL = randomBytes(32).toString('base64');

/** 개발 스택의 mock PASS로 로그인한다(ADR-080). 이메일 앞부분을 이름으로 쓰니 같은 이메일은 같은 계정이다. */
async function passLogin(account: CloudPorts['account'], origin: string, email: string, install = INSTALL): Promise<{ session: string; accountId: string }> {
  const { passId, url, windowKey } = await account.startPass(install);
  const txn = url.slice(url.lastIndexOf('/') + 1);
  const back = await fetch(`${origin}/v1/pass/return`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: `sax_pass_window=${windowKey}` }, body: new URLSearchParams({ txn, name: email.split('@')[0]!.replace(/[^a-z0-9]/g, '') }).toString() });
  assert.equal(back.status, 200);
  return account.redeemPass(passId);
}

async function stack() {
  const front = http.createServer();
  await new Promise<void>((r) => front.listen(0, '127.0.0.1', r));
  const port = (front.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;
  const seed = hex();
  const internal = hex();
  const mail = new MockMailSender();
  const common = { INTERNAL_TOKEN: internal, INTERNAL_CALL_KEY: internal, SAX_SQLITE_FILE: ':memory:', LIMIT_ID_KEY: hex(), HOST: '127.0.0.1', PORT: '0' };
  const account = await startAccount(
    {
      ...common,
      TOKEN_SIGNING_SEED: seed,
      PASS_PROVIDER: 'mock',
      PASS_CI_KEY: hex(),
      ACCOUNT_PUBLIC_ORIGIN: origin,
      BILLING_RETURN_URL: `${origin}/done`,
      PG_PROVIDER: 'mock',
      MAIL_PROVIDER: 'mock',
    },
    { mail },
  );
  const relay = await startRelay({ ...common, QUEUE_KEY: hex(), RELAY_PUBLIC_ORIGIN: origin, ACCOUNT_INTERNAL_URL: account.url, RELAY_ROOMS: '1', RELAY_LIVE: '1', TOKEN_PUBLIC_KEYS: `k1:${ed25519RawPublic(ed25519Private(Buffer.from(seed, 'hex'))).toString('base64')}` });
  const upstream = (p: string) => new URL(p.startsWith('/v1/mailboxes') || p.startsWith('/v1/rooms') ? relay.url : account.url);
  front.on('request', (req, res) => {
    const u = upstream(new URL(req.url ?? '/', 'http://x').pathname);
    const up = http.request({ host: u.hostname, port: u.port, method: req.method, agent: false, path: req.url, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on('error', () => res.writeHead(502).end());
    req.pipe(up);
  });
  front.on('upgrade', (req, sock, head) => {
    const u = upstream(new URL(req.url ?? '/', 'http://x').pathname);
    const up = connect(Number(u.port), u.hostname, () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      up.write(lines.join('\r\n') + '\r\n\r\n');
      if (head.length) up.write(head);
      up.pipe(sock);
      sock.pipe(up);
    });
    up.on('error', () => sock.destroy());
    sock.on('error', () => up.destroy());
  });
  return {
    origin,
    host: `127.0.0.1:${port}`,
    mail,
    close: async () => {
      front.closeAllConnections();
      front.close();
      await Promise.all([account.close(), relay.close()]);
    },
  };
}

describe('기기 토큰 거절: 키가 바뀐 것과 시계가 틀린 것을 가른다', () => {
  const vd = softSigner(ed25519Keygen().secretKey, VD_PURPOSES);
  const denied = (serverTime?: number) => cloudPorts({ env: 'prod', egress: { cloud: async () => ({ status: 401, json: { error: 'account.dpop_invalid' }, ...(serverTime === undefined ? {} : { serverTime }) }) } as unknown as Egress }).account.deviceToken(uuid4(), vd);

  it('서버 시각과 맞는데 거절되면 account.device_key_replaced', async () => {
    await assert.rejects(denied(Date.now()), { code: 'account.device_key_replaced' });
  });

  it('시계가 1분 넘게 틀리거나 서버 시각을 모르면 account.dpop_invalid 그대로(다시 로그인해도 풀리지 않는다)', async () => {
    await assert.rejects(denied(Date.now() + 5 * 60_000), { code: 'account.dpop_invalid' });
    await assert.rejects(denied(), { code: 'account.dpop_invalid' });
  });
});

describe('egress 계정·릴레이 목적지(cloud.ts): 메서드·경로 정확히 일치, origin 고정', () => {
  it('운영 origin은 https://tax.laf-co.com 하나, 경로·메서드는 표대로만', () => {
    assert.deepEqual(cloudRequestCheck('POST', `${CLOUD_ORIGIN}/v1/pass/start`), { route: 'pass.start', kind: 'prod' });
    assert.deepEqual(cloudRequestCheck('DELETE', `${CLOUD_ORIGIN}/v1/mailboxes/${'a'.repeat(43)}`), { route: 'mailboxes.delete', kind: 'prod' });
    assert.deepEqual(cloudRequestCheck('GET', 'http://localhost:8787/v1/devices'), { route: 'devices.list', kind: 'dev' });
    for (const [m, u] of [
      ['GET', `${CLOUD_ORIGIN}/v1/pass/start`],
      ['POST', `${CLOUD_ORIGIN}/v1/pass/start/`],
      ['POST', `${CLOUD_ORIGIN}/v1/pass/start?x=1`],
      ['POST', `${CLOUD_ORIGIN}/v1/pass/start#f`],
      ['POST', `${CLOUD_ORIGIN}/v1/x/../pass/start`],
      ['POST', `${CLOUD_ORIGIN}/v1/pass/%73tart`],
      ['POST', `${CLOUD_ORIGIN}//v1/pass/start`],
      ['POST', `${CLOUD_ORIGIN}/v1/me`],
      ['GET', `${CLOUD_ORIGIN}/internal/v1/devices/x`],
      ['DELETE', `${CLOUD_ORIGIN}/v1/mailboxes/${'a'.repeat(42)}`],
    ]) assert.equal(cloudRequestCheck(m!, u!), 'path', `${m} ${u}`);
    for (const u of ['https://evil.example/v1/pass/start', 'http://tax.laf-co.com/v1/pass/start', 'https://tax.laf-co.com.evil.example/v1/pass/start', 'https://user@tax.laf-co.com/v1/pass/start', 'http://10.0.0.1:8787/v1/pass/start', 'http://localhost/v1/pass/start', 'https://tax.laf-co.com:443/v1/pass/start']) {
      assert.equal(cloudRequestCheck('POST', u), 'origin', u);
    }
  });

  it('WSS는 룸 호스트의 룸 참가·라이브 우편함만, 헤더는 인증·DPoP·우편함 토큰만', () => {
    const room = 'A'.repeat(22);
    assert.deepEqual(cloudSocketCheck(`wss://${CLOUD_WS_HOST}/v1/rooms/${room}`), { route: 'rooms.join', kind: 'prod' });
    assert.deepEqual(cloudSocketCheck(`wss://${CLOUD_WS_HOST}/v1/mailboxes/${'b'.repeat(43)}/live`), { route: 'mailboxes.live', kind: 'prod' });
    assert.deepEqual(cloudSocketCheck(`ws://localhost:8787/v1/rooms/${room}`), { route: 'rooms.join', kind: 'dev' });
    for (const u of [`ws://${CLOUD_WS_HOST}/v1/rooms/${room}`, `wss://tax.laf-co.com/v1/rooms/${room}`, `wss://${CLOUD_WS_HOST}/v1/rooms/${room}?t=1`, `wss://${CLOUD_WS_HOST}/v1/mailboxes/${'b'.repeat(43)}`, `wss://${CLOUD_WS_HOST}/v1/rooms`]) {
      assert.equal(cloudSocketCheck(u), null, u);
    }
    assert.deepEqual(cloudHeaders({ Authorization: 'DPoP x', DPoP: 'y', 'X-Mbx-Write': 'z' }), { authorization: 'DPoP x', dpop: 'y', 'x-mbx-write': 'z' });
    for (const h of [{ cookie: 'a' }, { host: 'x' }, { 'x-forwarded-for': '1.2.3.4' }, { authorization: 'a\r\nx: y' }, { authorization: 'a', Authorization: 'b' }]) assert.equal(cloudHeaders(h), null, JSON.stringify(h));
  });

  it('개발 origin은 cloudDevLocal을 켠 egress만 연다. 운영 경로는 testOrigins로 받아 경로 이름만 감사 기록에 남기고, 리디렉션은 따르지 않는다', async () => {
    const hits: string[] = [];
    const srv = http.createServer((req, res) => {
      hits.push(`${req.method} ${req.url} ${req.headers['content-type'] ?? '-'} ${req.headers.cookie ?? '-'}`);
      if (req.url === '/v1/auth/logout') return void res.writeHead(302, { location: 'https://evil.example/' }).end();
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"loginId":"l","expiresInSec":600}');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    const prod = new Egress({ testOrigins: { cloud: base } });
    await assert.rejects(prod.cloud({ method: 'POST', url: `${base}/v1/pass/start`, body: '{}' }), { code: 'destination_not_allowed' });
    const r = await prod.cloud({ method: 'POST', url: `${CLOUD_ORIGIN}/v1/pass/start`, body: '{"email":"a@b.c"}' });
    assert.deepEqual([r.status, r.json], [200, { loginId: 'l', expiresInSec: 600 }]);
    assert.ok(Math.abs(r.serverTime! - Date.now()) < 60_000, '서버가 답한 시각을 함께 준다');
    await assert.rejects(prod.cloud({ method: 'POST', url: `${CLOUD_ORIGIN}/v1/auth/logout`, body: '{}' }), { code: 'network' }, '302는 따르지 않는다');
    await assert.rejects(prod.cloud({ method: 'POST', url: `${CLOUD_ORIGIN}/v1/pass/start`, body: '{}', headers: { cookie: 'a' } }), { code: 'header_not_allowed' });
    await assert.rejects(prod.cloud({ method: 'POST', url: `${CLOUD_ORIGIN}/v1/pass/start`, body: 'not json' }), { code: 'path_not_allowed' });
    await assert.rejects(prod.cloud({ method: 'GET', url: `${CLOUD_ORIGIN}/v1/device-list`, body: '{}' }), { code: 'path_not_allowed' });
    await assert.rejects(prod.cloud({ method: 'POST', url: `${CLOUD_ORIGIN}/v1/pass/start`, body: JSON.stringify({ x: 'a'.repeat(70_000) }) }), { code: 'path_not_allowed' });
    const tampered = new Egress({ testOrigins: { cloud: base }, env: { NODE_TLS_REJECT_UNAUTHORIZED: '0' } });
    await assert.rejects(tampered.cloud({ method: 'POST', url: `${CLOUD_ORIGIN}/v1/pass/start`, body: '{}' }), { code: 'egress_env_tampered' });
    assert.throws(() => tampered.openCloudSocket(`wss://${CLOUD_WS_HOST}/v1/rooms/${'A'.repeat(22)}`), { code: 'egress_env_tampered' });
    assert.throws(() => prod.openCloudSocket(`ws://127.0.0.1:1/v1/rooms/${'A'.repeat(22)}`), { code: 'destination_not_allowed' });
    assert.deepEqual(prod.audit.map((a) => `${a.dest} ${a.path} ${a.status}`), ['cloud pass.start 200', 'cloud auth.logout error']);
    assert.ok(hits.every((h) => h.endsWith(' -')), '쿠키 등 호출자 헤더는 나가지 않았다');
    srv.close();
  });
});

describe('계정 화면 경로(#224 계정 경로가 실제 앱에서 net.path로 거부되던 결함 수정)', () => {
  it('대조: main 계정·릴레이 클라이언트가 부르는 모든 (메서드, 경로)가 CLOUD_ROUTES에 있다(메서드를 더하면 이 표도 채워야 통과)', async () => {
    const seen: Array<{ method: string; url: string; route: string }> = [];
    const recorder = {
      cloud: async (req: { method: string; url: string; body?: string }) => {
        const c = cloudRequestCheck(req.method, req.url);
        assert.equal(req.body !== undefined, req.method === 'POST' || req.method === 'PUT', `${req.method} ${req.url}: Egress는 POST·PUT에 본문이 없으면 보내지 않는다`);
        seen.push({ method: req.method, url: req.url, route: typeof c === 'object' ? c.route : c });
        return { status: 599, json: null };
      },
      openCloudSocket: () => {
        throw new Error('no');
      },
    } as unknown as Egress;
    const ports = cloudPorts({ egress: recorder, env: 'prod' });
    const vd = softSigner(ed25519Keygen().secretKey, VD_PURPOSES);
    const auth: DeviceAuth = async () => ({});
    const args: Record<string, unknown[]> = {
      startPass: ['A'.repeat(43)],
      redeemPass: ['P'.repeat(43)],
      putPassShare: [auth, 'A'.repeat(43), 'B'.repeat(43)],
      deletePassShare: [auth],
      releasePass: [auth, { session: 'sxs1.s', Tx: 'A'.repeat(43) }],
      logout: ['sxs1.s'],
      enrollDesktop: ['sxs1.s', { deviceId: uuid4(), platform: 'windows', name: 'PC', Sx: 'x', Vx: 'y' }],
      deviceToken: [uuid4(), vd],
      enrollPhone: [auth, { deviceId: uuid4(), role: 'mobile', platform: 'ios', name: '폰', Sx: 'x', Vx: 'y', roomId: 'r' }],
      devices: [auth],
      stopDevice: [auth, uuid4()],
      leaveDevice: [auth],
      issueLock: [auth],
      acquireIssueLock: [auth],
      renewIssueLock: [auth, 'L'.repeat(43)],
      releaseIssueLock: [auth, 'L'.repeat(43)],
      wakePhone: [auth, uuid4(), 'approve'],
      sendInvoiceMail: [auth, { to: 'b@example.com', supplierEmail: null, supplierName: '가나다', buyerName: 'A상사', approvalNo: '20261123-41000012-00000123', issueDate: '2026-11-23', total: 1100, pdf: new TextEncoder().encode('%PDF-1.4') }],
      sendFeedback: [auth, { appVersion: '0.1.42', note: '느려요', shot: null, logs: null }],
      billing: [auth],
      billingCheckout: [auth],
      billingCancel: [auth],
      billingRefund: [auth],
      accountDeletion: [auth],
      requestAccountDelete: [auth],
      cancelAccountDelete: [auth],
      changePhone: [auth, 'P'.repeat(43)],
      wantsBusiness: [auth],
      putBusiness: [auth, '1234500001'],
    };
    const methods = Object.keys(ports.account);
    assert.deepEqual(methods.filter((m) => !(m in args)), [], '새 계정 메서드는 이 대조 표에 넣는다');
    for (const m of methods) {
      const before = seen.length;
      await (ports.account as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[m]!(...args[m]!).catch(() => {});
      assert.equal(seen.length, before + 1, `${m}는 요청 하나`);
    }
    const relayArgs: Record<string, unknown[]> = { createRoom: [auth, randomBytes(16)], registerMailbox: [auth, randomBytes(32), randomBytes(32), randomBytes(32)], deleteMailbox: [auth, randomBytes(32), randomBytes(32)] };
    assert.deepEqual(Object.keys(ports.relay).filter((m) => !(m in relayArgs)), []);
    for (const m of Object.keys(ports.relay)) await (ports.relay as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[m]!(...relayArgs[m]!).catch(() => {});
    const q = ports.mailboxQueue!(randomBytes(32), { read: randomBytes(32), write: randomBytes(32) }, auth);
    const before = seen.length;
    await q.listPage().catch(() => {});
    await q.ack(3).catch(() => {});
    await q.putBundle('b').catch(() => {});
    assert.deepEqual(seen.slice(before).map((x) => [x.method, x.route]), [['GET', 'mailboxes.envelopes'], ['POST', 'mailboxes.ack'], ['PUT', 'mailboxes.bundle']]);
    const bad = seen.filter((x) => x.route === 'path' || x.route === 'origin');
    assert.deepEqual(bad, [], '허용 목록 밖으로 나가는 호출');
  });
});

describe('cloudPorts(개발 스택 모양, 실제 계정·릴레이 서비스)', () => {
  let s: Awaited<ReturnType<typeof stack>>;
  let ports: CloudPorts;
  const egress = new Egress({ cloudDevLocal: true });
  before(async () => {
    s = await stack();
    ports = cloudPorts({ egress, env: 'dev', dev: { accountOrigin: s.origin, relayHost: s.host } });
  });
  after(async () => s.close());

  it('구성: 운영은 고정 origin·룸 호스트, 개발은 localhost만', () => {
    const prod = cloudPorts({ egress: new Egress(), env: 'prod' });
    assert.equal(prod.relayHost, CLOUD_WS_HOST);
    assert.equal(prod.insecureLocal, false);
    assert.equal(ports.insecureLocal, true);
    assert.throws(() => cloudPorts({ egress, env: 'dev', dev: { accountOrigin: 'http://10.0.0.2:8787', relayHost: '10.0.0.2:8787' } }), { code: 'config.cloud_dev' });
    assert.throws(() => cloudPorts({ egress, env: 'prod', dev: { accountOrigin: s.origin, relayHost: s.host } }), { code: 'config.cloud_dev' });
    assert.throws(() => cloudPorts({ egress, env: 'dev' }), { code: 'config.cloud_dev' });
  });

  it('PASS 로그인 → PC 등록 → 기기 토큰 → 룸·우편함, 오류는 서버 코드만', async () => {
    const { account, relay } = ports;
    const email = 'desk@example.com';
    const { session } = await passLogin(account, s.origin, email);
    const vd = softSigner(ed25519Keygen().secretKey, VD_PURPOSES);
    const deviceId = uuid4();
    const pc = { deviceId, platform: 'macos', name: 'PC', Sx: b64(x25519Keygen().publicKey), Vx: b64(vd.publicKey) };
    await account.enrollDesktop(session, pc);
    await account.enrollDesktop(session, pc);
    const tok = await account.deviceToken(deviceId, vd);
    assert.match(tok.token, /^sxd1\./);
    await assert.rejects(account.deviceToken(deviceId, softSigner(ed25519Keygen().secretKey, VD_PURPOSES)), { code: 'account.device_key_replaced' });
    const auth: DeviceAuth = async (htm, htu) => deviceAuthHeaders(tok.token, vd, htm, htu);
    await assert.rejects(account.devices(async (htm, htu) => ({ ...(await auth(htm, htu)), cookie: 'x' })), { code: 'net.header_not_allowed' });

    const roomId = randomBytes(16);
    const room = await relay.createRoom(auth, roomId);
    assert.ok(room.expiresAt > Date.now());
    const ph = { deviceId: uuid4(), role: 'mobile' as const, platform: 'ios' as const, name: '폰', Sx: b64(x25519Keygen().publicKey), Vx: b64(ed25519Keygen().publicKey), roomId: Buffer.from(roomId).toString('base64url') };
    await assert.rejects(account.enrollPhone(auth, ph), { code: 'relay.room_unavailable' });
    const client = wsRelayClient({ host: ports.relayHost, insecureLocal: ports.insecureLocal, open: ports.openSocket });
    const link = await client.joinRoom(roomId, 'desktop');
    link.close();
    assert.throws(() => ports.openSocket(relayUrl(ports.relayHost, '/v1/rooms', true)), { code: 'net.path_not_allowed' });
    assert.ok(relayRoomPath(roomId).length > 0);

    const mbx = randomBytes(32);
    const r = randomBytes(32);
    const w = randomBytes(32);
    await relay.registerMailbox(auth, mbx, r, w);
    await assert.rejects(relay.deleteMailbox(auth, mbx, randomBytes(32)), (e: Error & { code: string }) => /^relay\./.test(e.code) || /^account\./.test(e.code));
    await relay.deleteMailbox(auth, mbx, w);
    await assert.rejects(relay.registerMailbox(auth, mbx.subarray(0, 16), r, w), { code: 'request.param_rejected' });

    await account.logout(session);
    await assert.rejects(account.enrollDesktop(session, pc), { code: 'account.unauthorized' });
    const audit = JSON.stringify(egress.audit);
    for (const secret of [email, session, tok.token, Buffer.from(mbx).toString('base64url')]) assert.ok(!audit.includes(secret));
    assert.ok(egress.audit.some((a) => a.dest === 'cloud.ws' && a.path === 'rooms.join'));
  });

  it('기기 관리(remote-devices.ts, ADR-080 결정 4): 서버 목록을 보이고, 다른 PC는 멈추고, 마지막 PC는 나가지 못한다', async () => {
    const { account } = ports;
    const desk = async (name: string) => {
      const { session } = await passLogin(account, s.origin, 'devices@example.com');
      const vd = softSigner(ed25519Keygen().secretKey, VD_PURPOSES);
      const id = uuid4();
      await account.enrollDesktop(session, { deviceId: id, platform: 'macos', name, Sx: b64(x25519Keygen().publicKey), Vx: b64(vd.publicKey) });
      const tok = await account.deviceToken(id, vd);
      return { id, auth: (async (htm, htu) => deviceAuthHeaders(tok.token, vd, htm, htu)) as DeviceAuth };
    };
    const pc1 = await desk('사무실 PC');
    const pc2 = await desk('집 PC');
    const counts: number[] = [];
    const session: DeviceManagerSession = {
      deviceId: pc1.id,
      auth: pc1.auth,
      clearToken: () => {},
      setCounts: async (rows) => void counts.push(rows.filter((d) => d.role === 'desktop' && d.state === 'active').length),
    };
    const mgr = new DeviceManager({ client: account, session: () => session, dropPhone: async () => {} });

    const all = await mgr.list();
    assert.deepEqual(all.map((d) => [d.name, d.role, d.state, d.self]), [['사무실 PC', 'desktop', 'active', true], ['집 PC', 'desktop', 'active', false]]);
    assert.deepEqual(counts, [2]);
    await assert.rejects(mgr.unlink(pc1.id), { code: 'account.use_leave' });
    const after = await mgr.unlink(pc2.id);
    assert.deepEqual(after.map((d) => [d.name, d.state]), [['사무실 PC', 'active'], ['집 PC', 'suspended']]);
    assert.ok(after[1]!.deleteAfter! > Date.now());
    assert.equal(counts.at(-1), 1);
    await assert.rejects(mgr.leave(), { code: 'account.last_desktop' });
    assert.equal((await mgr.list()).find((d) => d.self)?.state, 'active');
  });

  it('PASS 조각과 함께 이 설치의 비밀을 맡기면, 이름만 아는 다른 설치는 이 계정에 들어오지 못한다(ADR-080 결정 8 개정)', async () => {
    const { account } = ports;
    const mine = await passLogin(account, s.origin, 'install@example.com');
    const vd = softSigner(ed25519Keygen().secretKey, VD_PURPOSES);
    const id = uuid4();
    await account.enrollDesktop(mine.session, { deviceId: id, platform: 'macos', name: 'PC', Sx: b64(x25519Keygen().publicKey), Vx: b64(vd.publicKey) });
    const tok = await account.deviceToken(id, vd);
    await account.putPassShare((async (htm, htu) => deviceAuthHeaders(tok.token, vd, htm, htu)) as DeviceAuth, b64(randomBytes(32)), INSTALL);
    assert.equal((await passLogin(account, s.origin, 'install@example.com')).accountId, mine.accountId);
    assert.notEqual((await passLogin(account, s.origin, 'install@example.com', randomBytes(32).toString('base64'))).accountId, mine.accountId);
  });

  it('egress가 cloudDevLocal을 켜지 않았으면 개발 스택에 닿지 않는다(net.destination_not_allowed)', async () => {
    const off = cloudPorts({ egress: new Egress(), env: 'dev', dev: { accountOrigin: s.origin, relayHost: s.host } });
    await assert.rejects(off.account.startPass('A'.repeat(43)), { code: 'net.destination_not_allowed' });
    assert.throws(() => off.openSocket(relayUrl(s.host, relayRoomPath(randomBytes(16)), true)), { code: 'net.destination_not_allowed' });
  });
});
