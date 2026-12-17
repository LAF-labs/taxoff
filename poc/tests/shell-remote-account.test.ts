import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { dirGuard, isUserSid, readDacl, windowsTool } from '@sax/platform';
import { b64 } from '@sax/remote';
import { PassInstall } from '../apps/desktop/src/pass-host.ts';
import { checkIdentity, DesktopAccount, RemoteIdentityFile } from '../apps/desktop/src/remote-account.ts';
import { ORIGIN, passLogin, softDesktopKeys, startDevStack, type DevStack } from './remote-dev-stack.ts';

const WHO = 'gyeonbon';

async function assertUserOnly(file: string): Promise<void> {
  if (process.platform !== 'win32') return assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const [name = '', me = ''] = execFileSync(windowsTool('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }).trim().split('","').map((f) => f.replace(/"/g, ''));
  const local = name.split('\\')[0]?.toLowerCase() === process.env.COMPUTERNAME?.toLowerCase();
  const sids = (await readDacl(file)).aces.map((a) => a.sid);
  assert.ok(sids.length > 0 && sids.every((x) => isUserSid(x, me, local) || x === 'SY'), `신원 파일 ACE: ${sids.join(', ')}`);
}

describe('데스크톱 계정: PASS로 받은 세션 → 첫 PC 등록 → 기기 토큰', () => {
  let root: string;
  let dir: string;
  let s: DevStack;
  let logs: Array<[string, Record<string, string | number>]>;
  const account = (keys = softDesktopKeys(), client: DevStack['client'] | null = s.client) =>
    new DesktopAccount({ client, keys: async () => keys, identity: new RemoteIdentityFile(dir), platform: 'windows', deviceName: 'Windows PC', now: s.clock.now, log: (n, d) => logs.push([n, d]) });
  const INSTALL = 'B'.repeat(43);
  const login = async () => passLogin(s.svc, WHO, INSTALL);
  const signIn = async (a: DesktopAccount) => {
    await a.init();
    const l = await login();
    return a.signIn(l.session, l.accountId);
  };

  before(async () => {
    root = await fsp.mkdtemp(path.join(await fsp.realpath(os.tmpdir()), 'sax-remote-acct-'));
  });
  after(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });
  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(root, 'u-'));
    assert.equal((await dirGuard().ensurePrivate(dir)).ok, true);
    s = await startDevStack();
    logs = [];
  });
  afterEach(() => s.close());

  it('처음: 받은 세션 → 이 PC 등록 → 신원 파일(비밀 없음) → 세션 로그아웃', async () => {
    const keys = softDesktopKeys();
    const a = account(keys);
    assert.equal((await a.init()).step, 'signed_out');
    const l = await login();
    const v = await a.signIn(l.session, l.accountId);
    assert.deepEqual(v, { step: 'signed_in', error: null, phones: 0 });
    assert.deepEqual(s.client.calls, ['POST /v1/devices/enroll', 'POST /v1/auth/logout']);
    const raw = fs.readFileSync(path.join(dir, 'remote-identity.json'), 'utf8');
    const id = checkIdentity(JSON.parse(raw))!;
    assert.ok(id);
    assert.equal(id.accountId, l.accountId);
    assert.equal(id.Vd, b64(keys.vd.publicKey));
    await assertUserOnly(path.join(dir, 'remote-identity.json'));
    for (const bad of ['session', 'sxd1.', l.session]) assert.ok(!raw.includes(bad), bad);
  });

  it('기기 토큰으로 계정 호출: 토큰은 캐시(15분)', async () => {
    const keys = softDesktopKeys();
    const a = account(keys);
    await signIn(a);
    const dev = a.device()!;
    const h1 = await dev.auth('GET', `${ORIGIN}/v1/devices`);
    assert.match(h1.Authorization!, /^DPoP sxd1\./);
    const r = await s.http({ method: 'GET', url: `${ORIGIN}/v1/devices`, headers: h1 });
    assert.equal(r.status, 200);
    await dev.auth('GET', `${ORIGIN}/v1/devices`);
    assert.equal(s.client.calls.filter((c) => c === 'POST /v1/device-tokens').length, 1, '토큰은 다시 받지 않는다');
    s.clock.advance(16 * 60_000);
    await dev.auth('GET', `${ORIGIN}/v1/devices`);
    assert.equal(s.client.calls.filter((c) => c === 'POST /v1/device-tokens').length, 2, '만료되면 새로 받는다');
  });

  it('다시 켜면 신원 파일로 바로 로그인 상태(네트워크 없음), 다른 금고 키면 쓰지 않는다', async () => {
    const keys = softDesktopKeys();
    await signIn(account(keys));
    const n = s.client.calls.length;
    assert.equal((await account(keys).init()).step, 'signed_in');
    assert.equal(s.client.calls.length, n);
    assert.equal((await account(softDesktopKeys()).init()).step, 'signed_out');
    assert.deepEqual(logs.at(-1), ['main.account_identity', { result: 'key_mismatch' }]);
  });

  it('PASS 설치 비밀: 다시 켜도 같은 파일이면 같은 값, 읽지 못하는 파일은 새 설치로 바꾼다', async () => {
    const seal = { seal: (b: Uint8Array) => `t:${b64(b)}`, open: (v: string) => new Uint8Array(Buffer.from(v.startsWith('t:') ? v.slice(2) : '', 'base64')) };
    const file = path.join(dir, 'base.pass-install');
    const seen: string[] = [];
    const first = await new PassInstall(file, seal, (r) => seen.push(r)).tag();
    assert.match(first, /^[A-Za-z0-9+/]{43}=$/);
    await assertUserOnly(file);
    assert.equal(await new PassInstall(file, seal, (r) => seen.push(r)).tag(), first);
    await fsp.writeFile(file, 'broken');
    const next = await new PassInstall(file, seal, (r) => seen.push(r)).tag();
    assert.notEqual(next, first);
    assert.deepEqual(seen, ['created', 'replaced']);
    assert.ok(!(await fsp.readFile(file, 'utf8')).includes(first), '파일에는 봉인한 값만');
  });

  it('계정 없는 빌드', async () => {
    const none = account(softDesktopKeys(), null);
    assert.equal((await none.init()).step, 'unavailable');
    await assert.rejects(none.signIn('sxs1.x', '00000000-0000-4000-8000-000000000001'), /account_unavailable/);
  });

  it('[로그아웃](설정 > 계정): 신원 파일·기기 토큰을 지우고 로그인 전으로(이메일 칸은 채움), 다시 켜도 로그아웃', async () => {
    const seed = new Uint8Array(32).fill(9);
    const a = account(softDesktopKeys(seed));
    await signIn(a);
    assert.ok(a.device());
    const v = await a.signOut();
    assert.equal(v.step, 'signed_out');
    assert.equal(a.device(), null, '기기 범위 호출이 끊긴다');
    assert.ok(!fs.existsSync(path.join(dir, 'remote-identity.json')));
    assert.deepEqual(logs.at(-1), ['main.account_signout', { result: 'ok' }]);
    assert.equal((await account(softDesktopKeys(seed)).init()).step, 'signed_out', '다시 켜도 로그아웃');
  });

  it('로그아웃 뒤 다시 로그인하면 금고가 묶인 같은 기기 번호로 등록하고, 연결을 끊었던 번호도 PASS 확인으로 되살아난다', async () => {
    const a = account(softDesktopKeys(new Uint8Array(32).fill(7)));
    await signIn(a);
    const first = a.device()!.deviceId;
    await a.signOut();
    const l = await login();
    await a.signIn(l.session, l.accountId, first);
    assert.equal(a.device()!.deviceId, first);
    assert.equal(((await s.svc.listDevices(l.accountId)) as Array<{ state: string }>).filter((d) => d.state === 'active').length, 1, '같은 PC가 두 번 올라가지 않는다');
    await s.client.putPassShare(a.device()!.auth, 'A'.repeat(43), INSTALL);
    await a.signOut();
    await (s.svc as unknown as { db: { run(q: string, p: unknown[]): Promise<number> } }).db.run("UPDATE devices SET state = 'revoked' WHERE device_id = $1", [first]);
    const l2 = await login();
    await a.signIn(l2.session, l2.accountId, first, true);
    assert.equal(a.device()!.deviceId, first);
    assert.deepEqual(((await s.svc.listDevices(l.accountId)) as Array<{ deviceId: string; state: string }>).map((d) => [d.deviceId, d.state]), [[first, 'active']]);
    const l4 = await login();
    const sealed = await s.client.releasePass(a.device()!.auth, { session: l4.session, Tx: b64(softDesktopKeys().noise.publicKey) });
    assert.ok(sealed.enc && sealed.ct, '되살아난 PC는 끊기 전에 맡긴 PASS 조각을 그대로 받는다');
    await a.signOut();
    await (s.svc as unknown as { db: { run(q: string, p: unknown[]): Promise<number> } }).db.run("UPDATE devices SET state = 'suspended' WHERE device_id = $1", [first]);
    const l6 = await login();
    await a.signIn(l6.session, l6.accountId, first, true);
    const l7 = await login();
    const again = await s.client.releasePass(a.device()!.auth, { session: l7.session, Tx: b64(softDesktopKeys().noise.publicKey) });
    assert.ok(again.enc && again.ct, '정지됐던 PC도 같은 기기 키로 되살리면 PASS 조각을 그대로 받는다');
    const other = account(softDesktopKeys(new Uint8Array(32).fill(8)), s.client);
    await other.init();
    const l3 = await login();
    await other.signIn(l3.session, l3.accountId, first);
    assert.equal(other.device()!.deviceId, first, '같은 번호가 다른 기기 키로 오면 다시 설치한 같은 PC라 키를 바꾼다');
    assert.deepEqual(((await s.svc.listDevices(l.accountId)) as Array<{ deviceId: string; state: string }>).map((d) => [d.deviceId, d.state]), [[first, 'active']], '기기 자리가 늘지 않는다');
    const l5 = await login();
    await assert.rejects(s.client.releasePass(other.device()!.auth, { session: l5.session, Tx: b64(softDesktopKeys().noise.publicKey) }), (e: { code?: string }) => e.code === 'account.unlock_pass_off', '이전 키의 PASS 조각은 지운다');
  });

  it('폰 연결을 닫은 빌드(운영 룸 호스트·폰 앱 출시 전): 로그인 뷰에 pairable:false, 렌더러는 [폰 연결]을 빼고, main은 pair_unavailable', async () => {
    const a = new DesktopAccount({ client: s.client, keys: async () => softDesktopKeys(), identity: new RemoteIdentityFile(dir), platform: 'windows', deviceName: 'Windows PC', pairing: false, now: s.clock.now });
    const v = await signIn(a);
    assert.equal(v.step, 'signed_in');
    assert.equal(v.pairable, false);
    const read = (f: string) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    assert.match(read('apps/desktop/static/shell/shell.js'), /pairRow: \(\) => \(state\.account\?\.pairable === false \? null : pairRow\(\)\)/);
    assert.match(read('apps/desktop/src/shell-app.ts'), /if \(opts\.remote\?\.pairing === false\) throw new Error\('pair_unavailable'\);/);
  });

  it('[로그아웃] 배선: 실제 입력 3초, 발급 실행 중이면 거부, 진행 중인 폰 연결을 그만둔다, 렌더러는 설정 > 계정의 [로그아웃] → 로그인 게이트', () => {
    const read = (f: string) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    const src = read('apps/desktop/src/shell-app.ts');
    assert.match(src, /'account\.signOut': async \(\) => \{\s*needGesture\(3_000\);\s*await accountInit\(\);\s*if \(runs\.anyActive\(\)\) throw new Error\('run_active'\);\s*pairReset\(\);/);
    const shell = read('apps/desktop/static/shell/shell.js');
    assert.match(shell, /setLink\('로그아웃', devices\.askSignOut, \{ 'data-act': 'account-signout' \}\)/);
    assert.match(shell, /setAccount\(await call\('account\.signOut', \{\}\)\);\s*state\.login = null;\s*render\(\);/);
  });

  it('로그에 세션·토큰이 없다', async () => {
    const a = account();
    await a.init();
    const l = await login();
    await a.signIn(l.session, l.accountId);
    const t = JSON.stringify(logs);
    for (const bad of [l.session, l.accountId, 'sxd1.']) assert.ok(!t.includes(bad), bad);
    assert.deepEqual(logs, [['main.account_enroll', { result: 'ok' }]]);
  });
});

describe('셸 배선(소스 검사)', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '../apps/desktop/src/shell-app.ts'), 'utf8');
  const js = fs.readFileSync(path.join(import.meta.dirname, '../apps/desktop/static/shell/shell-account.js'), 'utf8');
  it('PASS 시작과 지우고 새로 시작은 실제 입력 뒤 3초 안에만, 지우기는 확인 값 하나(ADR-080 결정 6)', async () => {
    const { SHELL_METHODS, USER_ACTION_METHODS } = await import('../apps/desktop/src/ipc.ts');
    assert.equal(USER_ACTION_METHODS['account.pass'], 3_000);
    assert.equal(USER_ACTION_METHODS['account.wipe'], 3_000);
    assert.deepEqual(Object.keys(SHELL_METHODS['account.pass']), []);
    assert.deepEqual(Object.keys(SHELL_METHODS['account.wipe']), ['confirm']);
    assert.match(src, /'account\.pass': async \(\) => \{\s*needGesture\(3_000\);/);
    assert.match(src, /'account\.wipe': async \(p\) => \{\s*needGesture\(3_000\);/);
    assert.match(src, /'pair\.submit': async \(p\) => \{[^}]*?needTyping\(3_000\);/);
    assert.equal((src.match(/needTyping\(/g) ?? []).length, 1, 'pair.submit 하나뿐');
    assert.match(src, /if \(isTypingKey\(i\)\) typing\.note\(performance\.now\(\)\);/);
    assert.match(src, /if \(isGestureKey\(i\)\) gesture\.note\(performance\.now\(\)\);/);
  });
  it('금고 키 연결이 없으면 계정 클라이언트도 쓰지 않는다(unavailable), 키는 금고 control로만', () => {
    assert.match(src, /client: opts\.remote\?\.keys \? \(opts\.remote\.cloud\?\.account \?\? null\) : null/);
    assert.match(src, /f\(\(m, p\) => host\.control\(m, p\)\)/);
  });
  it('로그인 화면은 HTML로 그리지 않고, 오류 코드를 그대로 보이지 않는다', () => {
    assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML|outerHTML/);
    assert.match(js, /ERR\[code\] \?\?/);
  });
});
