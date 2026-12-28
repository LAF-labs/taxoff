import assert from 'node:assert/strict';
import { createHash, createPrivateKey, createPublicKey, randomBytes, sign } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it, type TestContext } from 'node:test';
import { jcs, type FeedInfo, type LogHeadMark, type ReleaseManifest, type Revocation, type Transparency, type TrustRoot, type VerifiedRelease } from '../packages/updater/src/index.ts';
import { electronInstaller, feedUrl, type AppUpdaterLike, type ProviderBase } from '../apps/desktop/src/update-electron.ts';
import { pickInstaller, startUpdateHost, updatePolicy, UpdaterStateFile, type UpdateHostOptions, type UpdateInstaller } from '../apps/desktop/src/update-host.ts';

const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');
const seedKey = (byte: number) => createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, Buffer.alloc(32, byte)]), format: 'der', type: 'pkcs8' });
const pubB64 = (byte: number) => (createPublicKey(seedKey(byte)).export({ format: 'der', type: 'spki' }) as Buffer).subarray(12).toString('base64');
const TRUST: TrustRoot = { keyEpoch: 1, keys: { root: { 'root-1': pubB64(0x11), 'root-2': pubB64(0x12), 'root-3': pubB64(0x13) }, release: { 'release-1': pubB64(0x61) }, timestamp: { 'timestamp-1': pubB64(0x51) } } };
const FRESH: Revocation = { keyIds: new Set(), fresh: true };
const NOW = Date.parse('2026-11-06T06:00:00Z');
const DAY = 24 * 3600_000;
const sha512 = (b: Uint8Array) => createHash('sha512').update(b).digest('base64');
const INSTALLER = Buffer.from('MZ fake installer bytes for shell-updater test');

function manifest(version = '1.2.0', over: Partial<ReleaseManifest> = {}, signer = 0x61): ReleaseManifest {
  const { issuedAt = '2026-11-05T00:00:00.000Z', expiresAt = '2026-11-12T00:00:00.000Z', ...rest } = over;
  const u = {
    channel: 'stable' as const,
    version,
    releaseDate: '2026-11-05T00:00:00.000Z',
    rolloutPercent: 100,
    files: [{ url: `SovereignAX-Setup-${version}.exe`, sha512: sha512(INSTALLER), size: INSTALLER.byteLength }],
    ...rest,
  };
  const ed = (content: unknown, seed: number) => sign(null, Buffer.from(jcs(content), 'utf8'), seedKey(seed)).toString('base64url');
  const stampContent = { contentDigest: createHash('sha256').update(jcs(u)).digest('hex'), issuedAt, expiresAt };
  return { ...u, signature: { keyId: 'release-1', alg: 'ed25519', sig: ed(u, signer) }, issuedAt, expiresAt, timestamp: { keyId: 'timestamp-1', alg: 'ed25519', sig: ed(stampContent, 0x51) } } as ReleaseManifest;
}
const feedOf = (m: ReleaseManifest): FeedInfo => ({ version: m.version, files: m.files.map((f) => ({ url: f.url, sha512: f.sha512, size: f.size })), path: m.files[0]!.url, sha512: m.files[0]!.sha512 });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sax-updater-host-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const dir = () => {
  const d = path.join(tmp, randomBytes(4).toString('hex'));
  fs.mkdirSync(d, { recursive: true });
  return d;
};

interface Rig {
  opts: UpdateHostOptions;
  calls: string[];
  logs: Array<[string, Record<string, unknown> | undefined]>;
  stale: number;
  set(o: Partial<{ doc: unknown; feed: FeedInfo | null; bytes: Buffer; transparency: Transparency; revocation: Revocation; latestFails: boolean; registryFails: boolean; idle: { runActive: boolean; commitZone: boolean; daemonRunning: boolean } }>): void;
  now: { t: number };
}

function rig(over: Partial<UpdateHostOptions> = {}, stateDir = dir()): Rig {
  const m = manifest();
  const st = { doc: m as unknown, feed: feedOf(m) as FeedInfo | null, bytes: INSTALLER, transparency: 'verified' as Transparency, revocation: FRESH, latestFails: false, registryFails: false, idle: { runActive: false, commitZone: false, daemonRunning: false } };
  const calls: string[] = [];
  const logs: Rig['logs'] = [];
  const now = { t: NOW };
  const r: Rig = {
    calls,
    logs,
    stale: 0,
    now,
    set: (o) => Object.assign(st, o),
    opts: undefined as unknown as UpdateHostOptions,
  };
  const installer: UpdateInstaller = {
    async check() {
      calls.push('check');
      return st.feed;
    },
    async download() {
      calls.push('download');
      const d = path.join(stateDir, 'pending');
      fs.mkdirSync(d, { recursive: true });
      const f = path.join(d, (st.doc as ReleaseManifest).files?.[0]?.url ?? 'x.exe');
      fs.writeFileSync(f, st.bytes);
      return [f, `${f}.blockmap`];
    },
    async discard(f) {
      calls.push(`discard:${path.basename(f)}`);
      fs.rmSync(f, { force: true });
    },
    setAside: async () => async () => {},
    tidy: async () => {},
    install() {
      calls.push('install');
    },
    installOnQuit() {
      calls.push('installOnQuit');
    },
  };
  r.opts = {
    sources: {
      latest: async (ch) => {
        calls.push(`latest:${ch}`);
        if (st.latestFails) throw new Error('net');
        return Buffer.from(JSON.stringify(st.doc));
      },
      registry: async () => {
        if (st.registryFails) throw new Error('engine');
        return { trust: TRUST, revocation: st.revocation };
      },
      transparency: async () => {
        calls.push('transparency');
        return st.transparency;
      },
    },
    installer,
    channel: 'stable',
    platform: 'win32',
    installedVersion: '1.1.0',
    stateFile: path.join(stateDir, 'updater-state.json'),
    policy: { requireTransparency: true },
    idle: () => st.idle,
    onStale: () => r.stale++,
    onReady: (ready) => calls.push(ready ? 'ready' : 'gone'),
    log: (n, d) => logs.push([n, d]),
    now: () => now.t,
    timers: { setInterval: () => 0, clearInterval: () => {} },
    ...over,
  };
  return r;
}
const readState = (r: Rig) => JSON.parse(fs.readFileSync(r.opts.stateFile, 'utf8'));

describe('update-host: 배선 순서 1~5', () => {
  it('검증 통과 → 피드 대조 → 받기 → sha512 재확인 → 준비 알림, 사장님이 누르면 관문 → 설치(한 번)', async () => {
    const r = rig();
    const h = startUpdateHost(r.opts);
    assert.equal(h.ready(), false);
    const out = await h.check();
    assert.deepEqual(out, { result: 'downloaded', installed: false });
    assert.deepEqual(r.calls, ['latest:stable', 'transparency', 'check', 'download', 'ready']);
    assert.equal(h.ready(), true);
    const s = readState(r);
    assert.equal(s.channels.stable.highestSeen.version, '1.2.0');
    assert.equal(s.channels.stable.lastSuccessAt, NOW);
    assert.deepEqual(await h.check(), { result: 'downloaded', installed: false });
    assert.equal(r.calls.filter((c) => c === 'download').length, 1);
    assert.equal(await h.requestInstall(), 'installing');
    assert.equal(h.ready(), false);
    assert.deepEqual(await h.check(), { result: 'busy' });
    assert.equal(await h.requestInstall(), 'none');
    assert.equal(await h.installOnQuit(), false);
    assert.equal(r.calls.filter((c) => c === 'install').length, 1);
  });

  it('받기 전에는 눌러도 설치하지 않는다', async () => {
    const r = rig();
    const h = startUpdateHost(r.opts);
    assert.equal(await h.requestInstall(), 'none');
    assert.equal(await h.installOnQuit(), false);
    assert.ok(!r.calls.includes('install') && !r.calls.includes('installOnQuit'));
  });

  it('앱을 끝낼 때 받아 둔 판을 다시 열지 않고 설치한다(한 번)', async () => {
    const r = rig();
    const h = startUpdateHost(r.opts);
    await h.check();
    assert.equal(await h.installOnQuit(), true);
    assert.equal(await h.installOnQuit(), false);
    assert.equal(await h.requestInstall(), 'none');
    assert.deepEqual(r.calls.filter((c) => c.startsWith('install')), ['installOnQuit']);
    assert.deepEqual(r.logs.find(([n]) => n === 'main.update_install')?.[1], { by: 'quit' });
  });

  it('자리를 비웠고(away) 관문이 열려 있으면 묻지 않고 설치한다', async () => {
    let away = false;
    const ticks: Array<() => void> = [];
    const r = rig({ away: () => away, timers: { setInterval: (f) => (ticks.push(f), ticks.length), clearInterval: () => {} } });
    const h = startUpdateHost(r.opts);
    const tick = async () => (ticks[1]!(), await new Promise((res) => setTimeout(res, 30)));
    assert.deepEqual(await h.check(), { result: 'downloaded', installed: false });
    await tick();
    assert.ok(!r.calls.includes('install'));
    away = true;
    r.set({ idle: { runActive: true, commitZone: false, daemonRunning: false } });
    await tick();
    assert.ok(!r.calls.includes('install'));
    r.set({ idle: { runActive: false, commitZone: false, daemonRunning: false } });
    await tick();
    assert.equal(r.calls.filter((c) => c === 'install').length, 1);
    assert.deepEqual(r.logs.find(([n]) => n === 'main.update_install')?.[1], { by: 'away' });
  });

  it('투명성 미확인(기본 정책) → 보류, 설치기에 닿지 않고 마지막 성공 시각을 올리지 않는다', async () => {
    const r = rig();
    r.set({ transparency: 'unverified' });
    const out = await startUpdateHost(r.opts).check();
    assert.deepEqual(out, { result: 'hold', code: 'update.transparency_unverified', security: false });
    assert.deepEqual(r.calls, ['latest:stable', 'transparency']);
    const s = readState(r);
    assert.equal(s.channels.stable.lastSuccessAt, null);
    assert.equal(s.channels.stable.highestSeen.version, '1.2.0');
  });

  it('투명성 헤드 불일치 → registry.head_mismatch 보류', async () => {
    const r = rig();
    r.set({ transparency: 'head_mismatch' });
    const out = await startUpdateHost(r.opts).check();
    assert.equal(out.result, 'hold');
    assert.equal((out as { code: string }).code, 'registry.head_mismatch');
    assert.ok(!r.calls.includes('check'));
  });

  it('투명성은 검증을 통과한 더 높은 버전에만 묻는다(위조·최신이면 묻지 않음)', async () => {
    const forged = rig();
    forged.set({ doc: manifest('1.2.0', {}, 0x62) });
    const o1 = await startUpdateHost(forged.opts).check();
    assert.equal((o1 as { code: string }).code, 'registry.signature_insufficient');
    assert.ok(!forged.calls.includes('transparency'));
    const same = rig({ installedVersion: '1.2.0' });
    assert.deepEqual(await startUpdateHost(same.opts).check(), { result: 'none', reason: 'up_to_date' });
    assert.ok(!same.calls.includes('transparency'));
  });

  it('시험 빌드 정책(requireTransparency false)은 투명성 없이 받는다', async () => {
    const r = rig({ policy: { requireTransparency: false } });
    r.set({ transparency: 'unverified' });
    const out = await startUpdateHost(r.opts).check();
    assert.deepEqual(out, { result: 'downloaded', installed: false });
    assert.ok(!r.calls.includes('transparency'));
  });

  it('원천 실패(latest.json·엔진 폐기 목록) → source_failed, 상태 그대로, 설치기 없음', async () => {
    for (const k of ['latestFails', 'registryFails'] as const) {
      const r = rig();
      const before = new UpdaterStateFile(r.opts.stateFile).load();
      r.set({ [k]: true });
      assert.deepEqual(await startUpdateHost(r.opts).check(), { result: 'source_failed' });
      assert.deepEqual(readState(r), before);
      assert.ok(!r.calls.includes('check'));
    }
  });

  it('폐기 목록이 낡았다 → registry.revocation_stale 보류', async () => {
    const r = rig();
    r.set({ revocation: { keyIds: new Set(), fresh: false } });
    const out = await startUpdateHost(r.opts).check();
    assert.equal((out as { code: string }).code, 'registry.revocation_stale');
    assert.ok(!r.calls.includes('check'));
  });

  it('electron-updater가 읽은 latest.yml이 다르면 받지 않는다(update.feed_mismatch, 보안 이벤트)', async () => {
    const r = rig();
    const m = manifest();
    r.set({ feed: { ...feedOf(m), sha512: sha512(Buffer.from('other')), files: [{ url: m.files[0]!.url, sha512: sha512(Buffer.from('other')), size: 5 }] } });
    assert.deepEqual(await startUpdateHost(r.opts).check(), { result: 'feed_mismatch' });
    assert.ok(!r.calls.includes('download'));
    assert.deepEqual(r.logs.find(([n]) => n === 'main.update_held')?.[1], { code: 'update.feed_mismatch', security: true });
    const r2 = rig();
    r2.set({ feed: null });
    assert.deepEqual(await startUpdateHost(r2.opts).check(), { result: 'feed_mismatch' });
  });

  it('받은 설치본 sha512가 다르면 받은 파일을 모두 지우고 설치하지 않는다. 다음 확인은 처음부터', async () => {
    const r = rig();
    r.set({ bytes: Buffer.alloc(INSTALLER.byteLength, 0x41) });
    const h = startUpdateHost(r.opts);
    assert.deepEqual(await h.check(), { result: 'bad_download', code: 'update.digest_mismatch' });
    assert.ok(!r.calls.includes('install'));
    assert.deepEqual(r.calls.filter((c) => c.startsWith('discard:')), ['discard:SovereignAX-Setup-1.2.0.exe', 'discard:SovereignAX-Setup-1.2.0.exe.blockmap']);
    assert.ok(!fs.existsSync(path.join(path.dirname(r.opts.stateFile), 'pending', 'SovereignAX-Setup-1.2.0.exe')));
    assert.equal(h.ready(), false);
    assert.equal(await h.requestInstall(), 'none');
    r.set({ bytes: INSTALLER });
    assert.deepEqual(await h.check(), { result: 'downloaded', installed: false });
    assert.equal(h.ready(), true);
  });

  it('설치 직전에 받은 파일을 다시 해시한다: 받은 뒤 파일이 바뀌면 지우고 설치하지 않으며, [업데이트] 단추도 거둔다(끝낼 때도)', async () => {
    for (const quit of [false, true]) {
      const r = rig();
      const h = startUpdateHost(r.opts);
      assert.deepEqual(await h.check(), { result: 'downloaded', installed: false });
      fs.writeFileSync(path.join(path.dirname(r.opts.stateFile), 'pending', 'SovereignAX-Setup-1.2.0.exe'), Buffer.alloc(INSTALLER.byteLength, 0x42));
      assert.equal(quit ? await h.installOnQuit() : await h.requestInstall(), quit ? false : 'none');
      assert.ok(!r.calls.some((c) => c.startsWith('install')));
      assert.deepEqual(r.calls.slice(-2), ['gone', 'discard:SovereignAX-Setup-1.2.0.exe']);
      assert.deepEqual(r.logs.find(([n]) => n === 'main.update_held')?.[1], { code: 'update.digest_mismatch', security: true, at: 'install' });
      assert.equal(h.ready(), false);
    }
  });

  it('설치 직전에 폐기 목록으로 다시 본다: 받은 뒤 릴리스 키가 폐기되면 지우고, 목록이 오래됐으면 지우지 않고 미룬다', async () => {
    const r = rig();
    const h = startUpdateHost(r.opts);
    assert.deepEqual(await h.check(), { result: 'downloaded', installed: false });
    const keyId = 'release-1';
    r.set({ revocation: { keyIds: new Set<string>(), fresh: false } });
    assert.equal(await h.installOnQuit(), false);
    assert.equal(h.ready(), true, '오래된 목록이면 파일을 남긴다');
    assert.deepEqual(r.logs.filter(([n]) => n === 'main.update_held').at(-1)?.[1], { code: 'registry.revocation_stale', security: false, at: 'install' });
    r.set({ revocation: { keyIds: new Set([keyId]), fresh: true } });
    assert.equal(await h.requestInstall(), 'none');
    assert.ok(!r.calls.some((c) => c.startsWith('install')));
    assert.deepEqual(r.logs.filter(([n]) => n === 'main.update_held').at(-1)?.[1], { code: 'registry.key_revoked', security: true, at: 'install' });
    assert.equal(h.ready(), false);
  });

  it('뿌리 변경 릴리스는 폐기 목록이 낡아도 루트 2-of-3으로 받고 설치 직전 확인도 통과한다(ADR-037 결정 6)', async () => {
    const rc = { keyEpoch: 2, changes: ['keyEpoch'] };
    const plain = manifest('1.2.0');
    const base = { channel: plain.channel, version: plain.version, releaseDate: plain.releaseDate, rolloutPercent: plain.rolloutPercent, files: plain.files };
    const signatures = [0x11, 0x12].map((seed, i) => ({ keyId: `root-${i + 1}`, alg: 'ed25519' as const, sig: sign(null, Buffer.from(jcs({ ...base, rootChange: rc }), 'utf8'), seedKey(seed)).toString('base64url') }));
    const bridge = manifest('1.2.0', { rootChange: { ...rc, signatures } } as Partial<ReleaseManifest>);
    const r = rig();
    r.set({ doc: bridge, feed: feedOf(bridge), revocation: { keyIds: new Set<string>(), fresh: false } });
    const h = startUpdateHost(r.opts);
    assert.deepEqual(await h.check(), { result: 'downloaded', installed: false });
    assert.equal(await h.installOnQuit(), true);
    const p = rig();
    p.set({ revocation: { keyIds: new Set<string>(), fresh: false } });
    assert.deepEqual(await startUpdateHost(p.opts).check(), { result: 'hold', code: 'registry.revocation_stale', security: false }, '보통 릴리스는 그대로 보류');
  });

  it('잘린 설치본은 size_mismatch(보안 이벤트 아님)', async () => {
    const r = rig();
    r.set({ bytes: INSTALLER.subarray(0, 10) });
    assert.deepEqual(await startUpdateHost(r.opts).check(), { result: 'bad_download', code: 'update.size_mismatch' });
    assert.deepEqual(r.logs.find(([n]) => n === 'main.update_held')?.[1], { code: 'update.size_mismatch', security: false });
  });

  it('실행 중·커밋 구간·데몬 실행 중에 누르면 기다렸다가, 유휴가 되면 한 번 설치한다', async () => {
    for (const busy of [{ runActive: true }, { commitZone: true }, { daemonRunning: true }]) {
      const r = rig();
      r.set({ idle: { runActive: false, commitZone: false, daemonRunning: false, ...busy } });
      const h = startUpdateHost(r.opts);
      assert.deepEqual(await h.check(), { result: 'downloaded', installed: false });
      assert.equal(await h.requestInstall(), 'waiting');
      assert.ok(r.logs.some(([n]) => n === 'main.update_install_deferred'));
      assert.deepEqual(await h.check(), { result: 'downloaded', installed: false });
      assert.equal(r.calls.filter((c) => c === 'download').length, 1);
      r.set({ idle: { runActive: false, commitZone: false, daemonRunning: false } });
      assert.deepEqual(await h.check(), { result: 'downloaded', installed: true });
      assert.equal(await h.requestInstall(), 'none');
      assert.equal(r.calls.filter((c) => c === 'install').length, 1);
      assert.deepEqual(r.logs.find(([n]) => n === 'main.update_install')?.[1], { by: 'user' });
    }
  });

  it('본 최고 버전은 재기동 뒤에도 남아 되감기를 막는다(registry.version_rollback)', async () => {
    const d = dir();
    const r1 = rig({ installedVersion: '1.3.0' }, d);
    r1.set({ doc: manifest('1.3.0') });
    assert.deepEqual(await startUpdateHost(r1.opts).check(), { result: 'none', reason: 'up_to_date' });
    const r2 = rig({ installedVersion: '1.1.0' }, d);
    r2.set({ doc: manifest('1.2.0') });
    const out = await startUpdateHost(r2.opts).check();
    assert.deepEqual(out, { result: 'hold', code: 'registry.version_rollback', security: true });
    assert.equal(readState(r2).channels.stable.highestSeen.version, '1.3.0');
  });

  it('본 로그 헤드는 재기동 뒤에도 남아 다음 확인이 그 헤드에서 이어 본다', async () => {
    const d = dir();
    const seen: (LogHeadMark | null)[] = [];
    const head = { treeSize: 7, rootHash: 'ab'.repeat(32) };
    for (let i = 0; i < 2; i++) {
      const r = rig({}, d);
      r.opts.sources.transparency = async (_b, _c, mem) => {
        seen.push(mem.get());
        mem.set(head);
        return 'unverified';
      };
      await startUpdateHost(r.opts).check();
    }
    assert.deepEqual(seen, [null, head]);
  });

  it('확인이 겹치면 두 번째는 진행 중인 확인의 결과를 받는다', async () => {
    const r = rig();
    const h = startUpdateHost(r.opts);
    const [a, b] = await Promise.all([h.check(), h.check()]);
    assert.deepEqual(b, a);
    assert.equal(a.result, 'downloaded');
    assert.equal(r.calls.filter((c) => c.startsWith('latest:')).length, 1);
  });

  it('14일 동안 확인 성공이 없으면 알림, 하루 한 번까지', async () => {
    const r = rig();
    r.set({ latestFails: true });
    const h = startUpdateHost(r.opts);
    await h.check();
    assert.equal(r.stale, 0);
    r.now.t = NOW + 15 * DAY;
    await h.check();
    await h.check();
    assert.equal(r.stale, 1);
    r.now.t = NOW + 16 * DAY + 1;
    await h.check();
    assert.equal(r.stale, 2);
    r.now.t += 2 * DAY;
    const fresh = manifest('1.2.0', { issuedAt: new Date(r.now.t - DAY).toISOString(), expiresAt: new Date(r.now.t + DAY).toISOString() });
    const r2 = rig({ installedVersion: '1.2.0', now: () => r.now.t, stateFile: r.opts.stateFile });
    r2.set({ doc: fresh });
    assert.deepEqual(await startUpdateHost(r2.opts).check(), { result: 'none', reason: 'up_to_date' });
    assert.equal(r2.stale, 0);
  });

  it('받아 둔 판이 기다리는 동안에도 확인하므로, 오래 기다려도 "확인하지 못했어요" 알림이 뜨지 않는다', async () => {
    const r = rig();
    const h = startUpdateHost(r.opts);
    await h.check();
    r.now.t = NOW + 15 * DAY;
    r.set({ doc: manifest('1.2.0', { issuedAt: new Date(r.now.t - DAY).toISOString(), expiresAt: new Date(r.now.t + DAY).toISOString() }) });
    assert.deepEqual(await h.check(), { result: 'downloaded', installed: false });
    assert.equal(r.stale, 0);
    assert.equal(r.calls.filter((c) => c === 'download').length, 1);
  });

  it('로그에는 결과·코드만(버전·경로·설치 id 없음)', async () => {
    const r = rig();
    r.set({ bytes: Buffer.alloc(3) });
    await startUpdateHost(r.opts).check();
    const s = JSON.stringify(r.logs);
    const st = readState(r);
    for (const bad of ['1.2.0', 'SovereignAX-Setup', tmp, st.installId]) assert.ok(!s.includes(bad), bad);
  });

  it('주기 타이머: 15분 확인 + 1분 설치 재시도, stop이 둘 다 끈다', () => {
    const set: number[] = [];
    const cleared: unknown[] = [];
    const r = rig({ timers: { setInterval: (_f, ms) => (set.push(ms), set.length), clearInterval: (h) => void cleared.push(h) } });
    startUpdateHost(r.opts).stop();
    assert.deepEqual(set, [15 * 60_000, 60_000]);
    assert.deepEqual(cleared, [1, 2]);
  });

  it('pickInstaller: 설치본 이름이 같은 파일, 없으면 첫 파일', () => {
    const f = { url: 'a.exe', sha512: '', size: 1 };
    assert.equal(pickInstaller(['/x/a.exe.blockmap', '/x/a.exe'], f), '/x/a.exe');
    assert.equal(pickInstaller(['/x/b.exe'], f), '/x/b.exe');
    assert.equal(pickInstaller([], f), null);
  });
});

describe('update-host: 정책·상태 파일', () => {
  it('제품 빌드는 투명성 끄기 설정을 무시하고 경고를 남긴다. 시험 빌드만 끌 수 있다', () => {
    const logs: string[] = [];
    const log = (n: string) => void logs.push(n);
    assert.deepEqual(updatePolicy({ testBuild: false, setting: { requireTransparency: false }, log }), { requireTransparency: true });
    assert.deepEqual(logs, ['main.update_policy_ignored']);
    assert.deepEqual(updatePolicy({ testBuild: true, setting: { requireTransparency: false }, log }), { requireTransparency: false });
    assert.deepEqual(updatePolicy({ testBuild: true }), { requireTransparency: true });
    assert.deepEqual(updatePolicy({ testBuild: true, setting: { requireTransparency: 'false' } }), { requireTransparency: true });
    assert.deepEqual(updatePolicy({ testBuild: false, setting: null }), { requireTransparency: true });
  });

  it('상태 파일: 없으면 만든다, 설치 id·처음 시각이 기동마다 같다, 깨졌으면 새로 시작하고 로그', () => {
    const f = path.join(dir(), 'updater-state.json');
    const a = new UpdaterStateFile(f, () => 1000).load();
    const b = new UpdaterStateFile(f, () => 2000).load();
    assert.equal(a.installId, b.installId);
    assert.equal(b.installedAt, 1000);
    assert.match(a.installId, /^[0-9a-f-]{36}$/);
    for (const bad of ['{', JSON.stringify({ ...a, channels: { stable: { highestSeen: { version: '1.0', filesDigest: 'x' }, lastSuccessAt: null } } }), JSON.stringify({ ...a, channels: { nightly: { highestSeen: null, lastSuccessAt: null } } }), JSON.stringify({ ...a, v: 2 })]) {
      fs.writeFileSync(f, bad);
      const logs: string[] = [];
      const c = new UpdaterStateFile(f, () => 3000).load((n) => void logs.push(n));
      assert.equal(logs[0], 'main.update_state_reset');
      assert.notEqual(c.installId, a.installId);
      assert.deepEqual(c.channels, {});
    }
  });
});

describe('update-electron: electron-updater 어댑터', () => {
  const fake = () => {
    const calls: unknown[] = [];
    const u: AppUpdaterLike = {
      autoDownload: true,
      autoInstallOnAppQuit: true,
      allowDowngrade: true,
      allowPrerelease: true,
      disableDifferentialDownload: false,
      autoRunAppAfterInstall: false,
      setFeedURL: (o) => void calls.push(['feed', o]),
      checkForUpdates: async () => ({ updateInfo: { version: '1.2.0', files: [] }, isUpdateAvailable: true }),
      downloadUpdate: async () => ['/p/a.exe'],
      quitAndInstall: (...a) => void calls.push(['quit', ...a]),
    };
    return { u, calls };
  };

  class Base {
    readonly runtime: unknown;
    constructor(runtime: unknown) {
      this.runtime = runtime;
    }
  }
  const verified = (m: ReleaseManifest): VerifiedRelease => ({ manifest: m, releaseKeyId: 'release-1', rootKeyIds: [], rootOnly: false });
  type Feed = { getLatestVersion(): Promise<FeedInfo>; resolveFiles(i: FeedInfo): Array<{ url: URL; info: unknown }> };
  const feedOfCall = (calls: unknown[]) => {
    const o = (calls[0] as [string, { updateProvider: new (cfg: unknown, u: unknown, r: unknown) => Feed }])[1];
    return new o.updateProvider(o, null, {});
  };

  it('자동 받기·종료 시 설치·다운그레이드·사전 릴리스·차등 받기를 끄고, 검증한 매니페스트만 공급자로 넘긴다', async () => {
    const { u, calls } = fake();
    const ins = electronInstaller(u, { origin: 'https://registry.example.test', channel: 'beta', Provider: Base });
    assert.deepEqual([u.autoDownload, u.autoInstallOnAppQuit, u.allowDowngrade, u.allowPrerelease, u.disableDifferentialDownload, u.autoRunAppAfterInstall], [false, false, false, false, true, false]);
    const local = fake();
    const localIns = electronInstaller(local.u, { origin: 'http://127.0.0.1:8082', channel: 'beta', Provider: Base, loopback: true, relaunch: false });
    localIns.install();
    assert.equal(local.u.autoRunAppAfterInstall, false);
    assert.deepEqual(local.calls[1], ['quit', true, false]);
    const cfg = (calls[0] as [string, Record<string, unknown>])[1];
    assert.equal(cfg.provider, 'custom');
    assert.equal(cfg.url, 'https://registry.example.test/releases/beta/');
    const feed = feedOfCall(calls);
    await assert.rejects(feed.getLatestVersion(), /update.no_verified_release/);
    const m = manifest('1.2.0');
    assert.deepEqual(await ins.check(verified(m), m.files[0]!), { version: '1.2.0', files: [] });
    assert.deepEqual(await feed.getLatestVersion(), { ...feedOf(m), releaseDate: m.releaseDate });
    assert.deepEqual(
      feed.resolveFiles(await feed.getLatestVersion()).map((f) => f.url.href),
      [`https://registry.example.test/releases/beta/${m.files[0]!.url}`],
    );
    assert.deepEqual(await ins.download(), ['/p/a.exe']);
    ins.install();
    assert.deepEqual(calls[1], ['quit', true, true]);
    assert.equal(u.autoRunAppAfterInstall, true);
    ins.installOnQuit();
    assert.deepEqual(calls[2], ['quit', true, false]);
    assert.equal(u.autoRunAppAfterInstall, false);
  });

  it('새 버전이 없다는 응답은 null', async () => {
    const { u } = fake();
    u.checkForUpdates = async () => ({ updateInfo: { version: '1.1.0', files: [] }, isUpdateAvailable: false });
    assert.equal(await electronInstaller(u, { origin: 'https://r.example.test', channel: 'stable', Provider: Base }).check(verified(manifest()), manifest().files[0]!), null);
    u.checkForUpdates = async () => null;
    assert.equal(await electronInstaller(u, { origin: 'https://r.example.test', channel: 'stable', Provider: Base }).check(verified(manifest()), manifest().files[0]!), null);
  });

  it('피드 origin은 https·경로 없음만, 시험 빌드 loopback만 http://127.0.0.1', () => {
    assert.equal(feedUrl('https://r.example.test', 'stable'), 'https://r.example.test/releases/stable/');
    for (const bad of ['http://r.example.test', 'http://127.0.0.1:8082', 'https://r.example.test/x', 'https://r.example.test/?a=1', 'https://u:p@r.example.test', 'file:///etc']) {
      assert.throws(() => feedUrl(bad, 'stable'), /update.feed_origin_invalid/, bad);
    }
    assert.equal(feedUrl('http://127.0.0.1:8082', 'stable', { loopback: true }), 'http://127.0.0.1:8082/releases/stable/');
    for (const bad of ['http://localhost:8082', 'http://10.0.0.1:8082', 'http://127.0.0.1:8082/x']) {
      assert.throws(() => feedUrl(bad, 'stable', { loopback: true }), /update.feed_origin_invalid/, bad);
    }
  });

  it('discard는 파일이 없어도 던지지 않는다', async () => {
    const { u } = fake();
    const ins = electronInstaller(u, { origin: 'https://r.example.test', channel: 'stable', Provider: Base });
    const f = path.join(dir(), 'gone.exe');
    fs.writeFileSync(f, 'x');
    await ins.discard(f);
    assert.ok(!fs.existsSync(f));
    await ins.discard(f);
  });
});

describe('받아 둔 1.2.0이 있는데 1.3.0이 나왔을 때(진짜 electron-updater, 가짜 서버와 Squirrel)', () => {
  const lib = createRequire(createRequire(path.join(import.meta.dirname, '../apps/desktop/package.json')).resolve('electron-updater'));
  const squirrel = Object.assign(new EventEmitter(), { feed: { url: '', headers: {} }, staged: '', setFeedURL: (f: { url: string; headers: Record<string, string> }) => void (squirrel.feed = f), checkForUpdates: () => {}, quitAndInstall: () => {} });
  const electron = lib.resolve('electron');
  lib.cache[electron] = { id: electron, filename: electron, loaded: true, exports: { autoUpdater: squirrel, net: { request: (o: http.RequestOptions) => http.request(o) }, session: { fromPartition: () => ({}) } } } as never;
  const { NsisUpdater, MacUpdater, Provider } = lib('./main.js') as Record<'NsisUpdater' | 'MacUpdater', new (feed: null, app: object) => AppUpdaterLike & { closeServerIfExists?(): void }> & { Provider: ProviderBase };
  const { ElectronHttpExecutor } = lib('./electronHttpExecutor.js') as { ElectronHttpExecutor: new () => object };
  type Trouble = 'cut' | 'wrong' | 'missing' | 'hang';

  const bytesOf = (file: string) => Buffer.from(`${file}\n`.repeat(4000));
  const release = (version: string) => manifest(version, { files: [`App-${version}.zip`, `App-Setup-${version}.exe`].map((url) => ({ url, sha512: sha512(bytesOf(url)), size: bytesOf(url).length })) });

  const open = async (t: TestContext, platform: 'win32' | 'darwin', trouble?: Trouble) => {
    const root = dir();
    const asked: string[] = [];
    const installed: string[] = [];
    const server = http.createServer((q, res) => {
      const file = path.basename(q.url!);
      const body = bytesOf(file);
      const how = file.includes('1.3.0') ? trouble : undefined;
      asked.push(file);
      if (how === 'missing') return void res.writeHead(404).end();
      res.writeHead(200, { 'content-length': body.length });
      if (how === 'wrong') return void res.end(Buffer.alloc(body.length));
      if (!how) return void res.end(body);
      res.write(body.subarray(0, 1000));
      if (how === 'cut') setTimeout(() => res.destroy(), 20);
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    fs.writeFileSync(path.join(root, 'app-update.yml'), 'updaterCacheDirName: cache\n');
    const app = { version: '1.1.0', name: 'x', isPackaged: true, appUpdateConfigPath: path.join(root, 'app-update.yml'), userDataPath: root, baseCachePath: root, whenReady: async () => {}, onQuit: () => {}, quit: () => void (platform === 'darwin' && installed.push(squirrel.staged)) };
    squirrel.removeAllListeners();
    squirrel.checkForUpdates = async () => {
      const { url } = (await (await fetch(squirrel.feed.url, { headers: squirrel.feed.headers })).json()) as { url: string };
      squirrel.staged = (await (await fetch(url)).text()).split('\n')[0]!;
      squirrel.emit('update-downloaded');
    };
    squirrel.quitAndInstall = () => void installed.push(squirrel.staged);
    const u = Object.assign(new (platform === 'win32' ? NsisUpdater : MacUpdater)(null, app), {
      httpExecutor: new ElectronHttpExecutor(),
      logger: null,
      spawnLog: async (file: string) => installed.push(fs.readFileSync(file, 'utf8').split('\n')[0]!) > 0,
    });
    t.after(() => {
      u.closeServerIfExists?.();
      server.closeAllConnections();
      server.close();
    });
    let doc = release('1.2.0');
    const r = rig({ platform, installer: electronInstaller(u, { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, channel: 'stable', Provider, loopback: true }) });
    r.opts.sources.latest = async () => Buffer.from(JSON.stringify(doc));
    const h = startUpdateHost(r.opts);
    assert.deepEqual(await h.check(), { result: 'downloaded', installed: false });
    doc = release('1.3.0');
    const until = async (ok: () => boolean) => {
      for (let i = 0; i < 500 && !ok(); i++) await new Promise((go) => setTimeout(go, 10));
      assert.ok(ok(), JSON.stringify({ asked, installed, logs: r.logs }));
    };
    return {
      h, asked, installed, until, root, calls: r.calls,
      left: () => fs.readdirSync(path.join(root, 'cache')).filter((f) => f.startsWith('pending')),
    };
  };
  const file = (platform: string, version: string) => (platform === 'win32' ? `App-Setup-${version}.exe` : `App-${version}.zip`);

  for (const platform of ['win32', 'darwin'] as const) {
    it(`${platform}: 새 판으로 바꿔 두고, 한 번 누르면 새 판을 깐다`, async (t) => {
      const s = await open(t, platform);
      assert.deepEqual(await s.h.check(), { result: 'downloaded', installed: false });
      assert.equal(await s.h.requestInstall(), 'installing');
      await s.until(() => s.installed.length > 0);
      assert.deepEqual([s.installed, s.left()], [[file(platform, '1.3.0')], ['pending']]);
    });

    it(`${platform}: 새 판을 받다가 끊기거나 틀린 파일이 오거나 파일이 없으면, 받아 둔 판이 그대로 깔린다`, async (t) => {
      for (const trouble of ['cut', 'wrong', 'missing'] as const) {
        const s = await open(t, platform, trouble);
        assert.deepEqual(await s.h.check(), { result: 'downloaded', installed: false }, trouble);
        assert.equal(s.h.ready(), true, trouble);
        assert.equal(await s.h.requestInstall(), 'installing', trouble);
        await s.until(() => s.installed.length > 0);
        assert.deepEqual(s.installed, [file(platform, '1.2.0')], trouble);
      }
    });

    it(`${platform}: 새 판을 받는 중에 누르거나 앱을 끝내면, 받기를 멈추고 받아 둔 판을 깐다`, async (t) => {
      for (const quit of [false, true]) {
        const s = await open(t, platform, 'hang');
        void s.h.check();
        await s.until(() => s.asked.includes(file(platform, '1.3.0')));
        assert.equal(s.h.ready(), true);
        assert.equal(quit ? await s.h.installOnQuit() : (await s.h.requestInstall()) === 'installing', true);
        await s.until(() => s.installed.length > 0);
        assert.deepEqual(s.installed, [file(platform, '1.2.0')]);
      }
    });

    it(`${platform}: 옮겨 둔 판을 되돌리지 못하면, 다시 내려받으며 기다리게 하지 않고 [업데이트] 단추를 거둔다`, async (t) => {
      const s = await open(t, platform, 'hang');
      void s.h.check();
      await s.until(() => s.asked.includes(file(platform, '1.3.0')));
      fs.rmSync(path.join(s.root, 'cache', 'pending-ready'), { recursive: true });
      assert.equal(await s.h.requestInstall(), 'none');
      assert.deepEqual([s.h.ready(), s.calls.at(-1), s.installed], [false, 'gone', []]);
      assert.deepEqual(s.asked, [file(platform, '1.2.0'), file(platform, '1.3.0')]);
    });
  }
});

describe('셸 배선(소스 검사)', () => {
  const src = (f: string) => fs.readFileSync(path.join(import.meta.dirname, '../apps/desktop/src', f), 'utf8');
  it('설치본·엔진 모드·원천이 있을 때만 켠다, electron-updater는 그때만 동적으로 불러온다', () => {
    const s = src('shell-app.ts');
    assert.match(s, /if \(!fixture && app\.isPackaged && opts\.update\) updater = await startAppUpdater\(opts\.update\);/);
    assert.match(s, /await import\('electron-updater'\)/);
    assert.doesNotMatch(s, /from 'electron-updater'/);
    assert.match(s, /updatePolicy\(\{ testBuild: w\.testBuild, setting: w\.setting/);
    assert.match(s, /commitZone: bar\.visible \|\| list\.some\(\(r\) => r\.status === 'issuing' \|\| r\.inDoubt === true\)/);
    assert.match(s, /updater\?\.stop\(\);/);
    assert.match(s, /void updater\?\.check\(\);/);
  });
  it('update-host는 Electron·electron-updater·네트워크를 직접 쓰지 않는다', () => {
    for (const f of ['update-host.ts', 'update-electron.ts']) {
      const s = src(f);
      assert.doesNotMatch(s, /from 'electron'|from 'electron-updater'|from 'node:(net|http|https|tls)'|fetch\(/, f);
    }
  });
  it('제품 진입점은 업데이트를 넘기고, 로컬 피드는 실계정 시험 빌드만 읽는다', () => {
    const s = src('shell.ts');
    assert.match(s, /update: updateWiring\(\)/);
    assert.match(s, /const feed = testBuild \? process\.env\.SAX_UPDATE_FEED : undefined;/);
    assert.match(s, /if \(!feed\) return \{ channel, origin: REGISTRY_ORIGIN, egress: new Egress\(\{ env: process\.env \}\), testBuild \};/);
  });
});
