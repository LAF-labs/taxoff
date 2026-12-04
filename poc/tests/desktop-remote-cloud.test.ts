import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { CLOUD_ORIGIN, CLOUD_WS_HOST, Egress, cloudHeaders, cloudRequestCheck, cloudSocketCheck } from '@sax/net';
import {
  AIK_PURPOSES,
  VD_PURPOSES,
  b64,
  certNotAfter,
  deviceAuthHeaders,
  ed25519Keygen,
  addDevice,
  initialDeviceList,
  issueCert,
  jcsBytes,
  relayRoomPath,
  relayUrl,
  softNoiseStatic,
  softSigner,
  uuid4,
  verifyAcctClaim,
  verifyDeviceList,
  wsRelayClient,
  x25519Keygen,
  type DesktopKeys,
} from '../packages/remote/src/index.ts';
import { cloudPorts, type CloudPorts, type DeviceAuth } from '../apps/desktop/src/remote-cloud.ts';
import { DeviceManager, type DeviceManagerSession } from '../apps/desktop/src/remote-devices.ts';
import { MockMailSender, startAccount } from '../services/account/src/index.ts';
import { startRelay } from '../services/relay/src/index.ts';
import { ed25519Private, ed25519RawPublic } from '../services/shared/src/index.ts';

const hex = () => randomBytes(32).toString('hex');

/** 개발 스택의 mock PASS로 로그인한다(ADR-080). 이메일 앞부분을 이름으로 쓰니 같은 이메일은 같은 계정이다. */
async function passLogin(account: CloudPorts['account'], origin: string, email: string): Promise<{ session: string; accountId: string }> {
  const { passId, url } = await account.startPass();
  const txn = url.slice(url.lastIndexOf('/') + 1);
  const back = await fetch(`${origin}/v1/pass/return`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ txn, name: email.split('@')[0]!.replace(/[^a-z0-9]/g, '') }).toString() });
  assert.equal(back.status, 200);
  return account.redeemPass(passId);
}

async function stack() {
  const front = http.createServer();
  await new Promise<void>((r) => front.listen(0, '127.0.0.1', r));
  const port = (front.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;
  const seed = hex();
  const acctClaimSeed = hex();
  const internal = hex();
  const mail = new MockMailSender();
  const common = { INTERNAL_TOKEN: internal, INTERNAL_CALL_KEY: internal, SAX_SQLITE_FILE: ':memory:', LIMIT_ID_KEY: hex(), HOST: '127.0.0.1', PORT: '0' };
  const account = await startAccount(
    {
      ...common,
      TOKEN_SIGNING_SEED: seed,
      ACCT_CLAIM_SIGNING_KEY: acctClaimSeed,
      KEY_ESCROW_KEY: randomBytes(32).toString('hex'),
      PASS_PROVIDER: 'mock',
      PASS_CI_KEY: hex(),
      CODE_MAC_KEY: hex(),
      ACCOUNT_PUBLIC_ORIGIN: origin,
      WEBAUTHN_RP_ID: '127.0.0.1',
      WEBAUTHN_ORIGINS: origin,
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
    const up = http.request({ host: u.hostname, port: u.port, method: req.method, path: req.url, headers: req.headers }, (r) => {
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
    acctClaimPub: ed25519RawPublic(ed25519Private(Buffer.from(acctClaimSeed, 'hex'))),
    close: async () => {
      front.closeAllConnections();
      front.close();
      await Promise.all([account.close(), relay.close()]);
    },
  };
}

describe('egress 계정·릴레이 목적지(cloud.ts): 메서드·경로 정확히 일치, origin 고정', () => {
  it('운영 origin은 https://tax.laf-co.com 하나, 경로·메서드는 표대로만', () => {
    assert.deepEqual(cloudRequestCheck('POST', `${CLOUD_ORIGIN}/v1/pass/start`), { route: 'pass.start', kind: 'prod' });
    assert.deepEqual(cloudRequestCheck('DELETE', `${CLOUD_ORIGIN}/v1/mailboxes/${'a'.repeat(43)}`), { route: 'mailboxes.delete', kind: 'prod' });
    assert.deepEqual(cloudRequestCheck('GET', 'http://localhost:8787/v1/device-list'), { route: 'deviceList.get', kind: 'dev' });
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
    assert.deepEqual(r, { status: 200, json: { loginId: 'l', expiresInSec: 600 } });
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
      cloud: async (req: { method: string; url: string }) => {
        const c = cloudRequestCheck(req.method, req.url);
        seen.push({ method: req.method, url: req.url, route: typeof c === 'object' ? c.route : c });
        return { status: 599, json: null };
      },
      openCloudSocket: () => {
        throw new Error('no');
      },
    } as unknown as Egress;
    const ports = cloudPorts({ egress: recorder, env: 'prod' });
    const aik = softSigner(ed25519Keygen().secretKey, AIK_PURPOSES);
    const vd = softSigner(ed25519Keygen().secretKey, VD_PURPOSES);
    const cert = await issueCert(aik, { device_id: uuid4(), role: 'desktop', Sx: x25519Keygen().publicKey, Vx: vd.publicKey, not_after: certNotAfter() });
    const auth: DeviceAuth = async () => ({});
    const list = await initialDeviceList(aik, { deviceId: uuid4(), role: 'desktop', noisePub: x25519Keygen().publicKey, signPub: vd.publicKey, registeredAt: Date.now() });
    const args: Record<string, unknown[]> = {
      startPass: [],
      redeemPass: ['P'.repeat(43)],
      putPassShare: [auth, 'A'.repeat(43)],
      deletePassShare: [auth],
      releasePass: [auth, { session: 'sxs1.s', Tx: 'A'.repeat(43) }],
      logout: ['sxs1.s'],
      deviceList: ['sxs1.s'],
      pinFirstDesktop: ['sxs1.s', { aikPub: b64(aik.publicKey), deviceList: list, platform: 'windows', name: 'PC' }],
      deviceToken: [cert, vd],
      acctClaim: [auth],
      enrollPhone: [auth, { deviceId: uuid4(), role: 'mobile', platform: 'ios', name: '폰', Sx: 'x', Vx: 'y', roomId: 'r' }],
      putDeviceList: [auth, list],
      devices: [auth],
      leaveDevice: [auth],
      deviceListByDevice: [auth],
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

  it('PASS 로그인 → 첫 PC 등록 → 기기 토큰 → acct-claim·기기 목록·룸·우편함, 오류는 서버 코드만', async () => {
    const { account, relay } = ports;
    const email = 'desk@example.com';
    const { session } = await passLogin(account, s.origin, email);
    assert.deepEqual(await account.deviceList(session), { aikPub: null, deviceList: null });

    const sk = x25519Keygen();
    const vd = ed25519Keygen();
    const aik = ed25519Keygen();
    const keys: DesktopKeys = { noise: softNoiseStatic(sk.secretKey), vd: softSigner(vd.secretKey, VD_PURPOSES), aik: softSigner(aik.secretKey, AIK_PURPOSES), kvPublic: () => x25519Keygen().publicKey };
    const deviceId = uuid4();
    const list = await initialDeviceList(keys.aik, { deviceId, role: 'desktop', noisePub: keys.noise.publicKey, signPub: keys.vd.publicKey, registeredAt: Date.now() - 86_400_000 });
    assert.deepEqual(await account.pinFirstDesktop(session, { aikPub: b64(keys.aik.publicKey), deviceList: list, platform: 'macos', name: 'PC' }), { deviceId });
    await assert.rejects(account.pinFirstDesktop(session, { aikPub: b64(keys.aik.publicKey), deviceList: list, platform: 'macos', name: 'PC' }), { code: 'account.aik_already_pinned' });
    assert.equal((await account.deviceList(session)).aikPub, b64(keys.aik.publicKey));

    const cert = await issueCert(keys.aik, { device_id: deviceId, role: 'desktop', Sx: keys.noise.publicKey, Vx: keys.vd.publicKey, not_after: certNotAfter() });
    const tok = await account.deviceToken(cert, keys.vd);
    assert.match(tok.token, /^sxd1\./);
    await assert.rejects(account.deviceToken(cert, softSigner(ed25519Keygen().secretKey, VD_PURPOSES)), (e: Error & { code: string }) => /^account\./.test(e.code));
    const auth: DeviceAuth = async (htm, htu) => deviceAuthHeaders(tok.token, keys.vd, htm, htu);

    const claim = await account.acctClaim(auth);
    await assert.rejects(account.acctClaim(async (htm, htu) => ({ ...(await auth(htm, htu)), cookie: 'x' })), { code: 'net.header_not_allowed' });
    const v = verifyAcctClaim(b64(jcsBytes(claim)), { accountKeys: [s.acctClaimPub], aikPub: keys.aik.publicKey });
    assert.equal(v.ok, true, JSON.stringify(v));
    await account.putDeviceList(auth, { ...list, listVersion: 1 }).then(
      () => assert.fail('같은 버전은 거부'),
      (e: Error & { code: string }) => assert.equal(e.code, 'account.list_version_stale'),
    );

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
    await assert.rejects(account.deviceList(session), { code: 'account.unauthorized' });
    const audit = JSON.stringify(egress.audit);
    for (const secret of [email, session, tok.token, Buffer.from(mbx).toString('base64url')]) assert.ok(!audit.includes(secret));
    assert.ok(egress.audit.some((a) => a.dest === 'cloud.ws' && a.path === 'rooms.join'));
  });

  it('기기 관리(remote-devices.ts, ADR-048 결정 6): 폰 끊기는 AIK 폐기로 바로, 스스로 나간 폰은 목록을 맞춘 뒤 새 폰을 받는다, 마지막 PC는 나가지 못한다', async () => {
    const { account } = ports;
    const { session } = await passLogin(account, s.origin, 'devices@example.com');
    const keys = { noise: softNoiseStatic(x25519Keygen().secretKey), vd: softSigner(ed25519Keygen().secretKey, VD_PURPOSES), aik: softSigner(ed25519Keygen().secretKey, AIK_PURPOSES) };
    const pcId = uuid4();
    let list = await initialDeviceList(keys.aik, { deviceId: pcId, role: 'desktop', noisePub: keys.noise.publicKey, signPub: keys.vd.publicKey, registeredAt: Date.now() });
    await account.pinFirstDesktop(session, { aikPub: b64(keys.aik.publicKey), deviceList: list, platform: 'macos', name: '사무실 PC' });
    const tok = await account.deviceToken(await issueCert(keys.aik, { device_id: pcId, role: 'desktop', Sx: keys.noise.publicKey, Vx: keys.vd.publicKey, not_after: certNotAfter() }), keys.vd);
    const auth: DeviceAuth = async (htm, htu) => deviceAuthHeaders(tok.token, keys.vd, htm, htu);
    const phone = async (name: string) => {
      const p = { id: uuid4(), noise: x25519Keygen(), vd: softSigner(ed25519Keygen().secretKey, VD_PURPOSES) };
      const r = await fetch(`${s.origin}/v1/devices/enroll`, { method: 'POST', headers: { authorization: `Bearer ${session}`, 'content-type': 'application/json' }, body: JSON.stringify({ deviceId: p.id, role: 'mobile', platform: 'ios', name, Sx: b64(p.noise.publicKey), Vx: b64(p.vd.publicKey) }) });
      assert.equal(r.status, 201);
      list = await addDevice(keys.aik, list, { deviceId: p.id, role: 'mobile', noisePub: p.noise.publicKey, signPub: p.vd.publicKey, registeredAt: Date.now() });
      await account.putDeviceList(auth, list);
      return p;
    };
    const p1 = await phone('폰 하나');
    const p2 = await phone('폰 둘');
    const dropped: string[] = [];
    const session2: DeviceManagerSession = {
      deviceId: pcId,
      get deviceList() {
        return list;
      },
      auth,
      clearToken: () => {},
      setDeviceList: async (l) => void (list = l),
    };
    const mgr = new DeviceManager({ client: account, session: () => session2, aik: async () => keys.aik, dropPhone: async (id) => void dropped.push(id) });

    const all = await mgr.list();
    assert.deepEqual(all.map((d) => [d.name, d.role, d.state, d.self, d.listed]), [['사무실 PC', 'desktop', 'active', true, true], ['폰 하나', 'mobile', 'active', false, true], ['폰 둘', 'mobile', 'active', false, true]]);
    assert.ok(!JSON.stringify(all).includes(b64(p1.vd.publicKey)), '키는 렌더러로 가지 않는다');

    const after = await mgr.unlink(p1.id);
    assert.deepEqual(after.map((d) => d.name), ['사무실 PC', '폰 둘']);
    assert.deepEqual(dropped, [p1.id]);
    assert.deepEqual(list.revoked.map((r) => r.device_id), [p1.id]);
    assert.ok(verifyDeviceList(list, keys.aik.publicKey).ok);
    const c1 = await issueCert(keys.aik, { device_id: p1.id, role: 'mobile', Sx: p1.noise.publicKey, Vx: p1.vd.publicKey, not_after: certNotAfter() });
    await assert.rejects(account.deviceToken(c1, p1.vd), (e: Error & { code: string }) => /^account\./.test(e.code));
    assert.deepEqual((await mgr.unlink(p1.id)).map((d) => d.name), ['사무실 PC', '폰 둘']);
    await assert.rejects(mgr.unlink(pcId), { code: 'account.use_leave' });

    const c2 = await issueCert(keys.aik, { device_id: p2.id, role: 'mobile', Sx: p2.noise.publicKey, Vx: p2.vd.publicKey, not_after: certNotAfter() });
    const t2 = await account.deviceToken(c2, p2.vd);
    assert.ok(t2.scopes.includes('devices'));
    const leaveUrl = `${s.origin}/v1/devices/self/leave`;
    assert.equal((await fetch(leaveUrl, { method: 'POST', headers: await deviceAuthHeaders(t2.token, p2.vd, 'POST', leaveUrl) })).status, 204);
    assert.ok(list.entries.some((e) => e.entry.device_id === p2.id));
    const stale = list;
    assert.equal(await mgr.reconcile(), 1);
    assert.ok(!list.entries.some((e) => e.entry.device_id === p2.id));
    assert.deepEqual(list.revoked.map((r) => r.device_id), [p1.id, p2.id]);
    assert.ok(dropped.includes(p2.id), '스스로 나간 폰의 연결 기록도 지운다');
    assert.equal(await mgr.reconcile(), 0);
    assert.ok(stale.listVersion < list.listVersion);
    const p3 = await phone('새 폰');
    assert.deepEqual((await mgr.list()).map((d) => d.name), ['사무실 PC', '새 폰']);
    assert.ok(p3.id);

    await assert.rejects(mgr.leave(), { code: 'account.last_desktop' });
    assert.equal((await mgr.list()).find((d) => d.self)?.state, 'active');
  });

  it('egress가 cloudDevLocal을 켜지 않았으면 개발 스택에 닿지 않는다(net.destination_not_allowed)', async () => {
    const off = cloudPorts({ egress: new Egress(), env: 'dev', dev: { accountOrigin: s.origin, relayHost: s.host } });
    await assert.rejects(off.account.startPass(), { code: 'net.destination_not_allowed' });
    assert.throws(() => off.openSocket(relayUrl(s.host, relayRoomPath(randomBytes(16)), true)), { code: 'net.destination_not_allowed' });
  });
});
