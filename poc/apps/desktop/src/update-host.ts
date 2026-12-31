import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { retryingOnWindowsSync } from '@sax/platform';
import path from 'node:path';
import {
  CHANNELS,
  decideUpdate,
  DEFAULT_POLICY,
  INITIAL_STATE,
  installGate,
  matchFeed,
  needsStaleNotice,
  SECURITY_CODES,
  verifyDownloadedFile,
  type Channel,
  type Decision,
  type FeedInfo,
  type InstallContext,
  type LogHeadMark,
  type ReleaseFile,
  type Revocation,
  type Transparency,
  type TrustRoot,
  type UpdateCode,
  type UpdatePlatform,
  type UpdatePolicy,
  type UpdaterState,
  type VerifiedRelease,
} from '@sax/updater';

type UpdateLog = (name: string, data?: Record<string, string | number | boolean>) => void;

export interface UpdateSources {
  latest(channel: Channel): Promise<Uint8Array>;
  registry(): Promise<{ trust: TrustRoot; revocation: Revocation }>;
  transparency(bytes: Uint8Array, channel: Channel, seen: { get(): LogHeadMark | null; set(head: LogHeadMark): void }): Promise<Transparency>;
}

export interface UpdateInstaller {
  check(release: VerifiedRelease, installer: ReleaseFile): Promise<FeedInfo | null>;
  download(stop?: AbortSignal): Promise<string[]>;
  discard(file: string): Promise<void>;
  /** 받아 둔 판을 옆으로 옮긴다. electron-updater는 새 판을 받기 시작하거나 받다가 실패하면 받아 둔 판을 지운다. 돌려주는 함수가 되돌려 놓는다. */
  setAside(file: string): Promise<() => Promise<void>>;
  /** 옆으로 옮겨 둔 판을 지운다. */
  tidy(file: string): Promise<void>;
  install(): void;
  installOnQuit(): void;
}

interface UpdateTimers {
  setInterval(f: () => void, ms: number): unknown;
  clearInterval(h: unknown): void;
}

export interface UpdateHostOptions {
  sources: UpdateSources;
  installer: UpdateInstaller;
  channel: Channel;
  platform: UpdatePlatform;
  installedVersion: string;
  stateFile: string;
  policy: UpdatePolicy;
  idle: () => InstallContext;
  onStale?: () => void;
  onReady?: (ready: boolean) => void;
  away?: () => boolean;
  log?: UpdateLog;
  now?: () => number;
  timers?: UpdateTimers;
  checkEveryMs?: number;
  installRetryMs?: number;
}

export type CheckOutcome =
  | { result: 'busy' }
  | { result: 'source_failed' }
  | { result: 'hold'; code: UpdateCode; security: boolean }
  | { result: 'none'; reason: 'up_to_date' | 'rollout_wait' | 'no_installer' }
  | { result: 'feed_failed' }
  | { result: 'feed_mismatch' }
  | { result: 'download_failed' }
  | { result: 'bad_download'; code: UpdateCode }
  | { result: 'downloaded'; installed: boolean };

export interface UpdateHost {
  check(): Promise<CheckOutcome>;
  ready(): boolean;
  requestInstall(): Promise<'installing' | 'waiting' | 'none'>;
  /** 지금 [업데이트]를 누르면 발급이 끝날 때까지 기다리는지(확인 모달 문구를 고른다) */
  installWaits(): boolean;
  /** 받아 둔 판을 다시 확인하고 설치를 맡겼으면 true. false면 설치하지 않았다(앱은 그냥 끝내면 된다). */
  installOnQuit(): Promise<boolean>;
  stop(): void;
}

export function updatePolicy(o: { testBuild: boolean; setting?: { requireTransparency?: unknown } | null; log?: UpdateLog }): UpdatePolicy {
  const off = o.setting?.requireTransparency === false;
  if (off && !o.testBuild) {
    o.log?.('main.update_policy_ignored', { field: 'requireTransparency' });
    return DEFAULT_POLICY;
  }
  if (off) o.log?.('main.update_transparency_off', { testBuild: true });
  return off ? { requireTransparency: false } : DEFAULT_POLICY;
}

interface UpdaterFile {
  v: 1;
  installId: string;
  installedAt: number;
  channels: Partial<Record<Channel, UpdaterState>>;
  staleNotifiedAt: number | null;
  logHead?: LogHeadMark | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const SEEN_RE = { version: /^\d{1,6}\.\d{1,6}\.\d{1,6}$/, digest: /^[0-9a-f]{64}$/ };

const isHead = (v: unknown): boolean => v === undefined || v === null || (isObj(v) && Number.isSafeInteger(v.treeSize) && (v.treeSize as number) >= 1 && typeof v.rootHash === 'string' && SEEN_RE.digest.test(v.rootHash));

function isState(v: unknown): v is UpdaterState {
  if (!isObj(v) || !(v.lastSuccessAt === null || isNum(v.lastSuccessAt))) return false;
  const h = v.highestSeen;
  return h === null || (isObj(h) && typeof h.version === 'string' && SEEN_RE.version.test(h.version) && typeof h.filesDigest === 'string' && SEEN_RE.digest.test(h.filesDigest));
}

export class UpdaterStateFile {
  private readonly file: string;
  private readonly now: () => number;
  constructor(file: string, now: () => number = Date.now) {
    this.file = file;
    this.now = now;
  }
  load(log?: UpdateLog): UpdaterFile {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') log?.('main.update_state_reset', { why: 'unreadable' });
      return this.fresh();
    }
    if (
      isObj(raw) && raw.v === 1 && typeof raw.installId === 'string' && /^[0-9a-f-]{36}$/.test(raw.installId) && isNum(raw.installedAt) &&
      (raw.staleNotifiedAt === null || isNum(raw.staleNotifiedAt)) && isHead(raw.logHead) && isObj(raw.channels) &&
      Object.entries(raw.channels).every(([k, s]) => (CHANNELS as readonly string[]).includes(k) && isState(s))
    ) {
      return raw as unknown as UpdaterFile;
    }
    log?.('main.update_state_reset', { why: 'shape' });
    return this.fresh();
  }
  save(s: UpdaterFile): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(s));
    retryingOnWindowsSync(() => fs.renameSync(tmp, this.file));
  }
  private fresh(): UpdaterFile {
    const s: UpdaterFile = { v: 1, installId: randomUUID(), installedAt: this.now(), channels: {}, staleNotifiedAt: null };
    this.save(s);
    return s;
  }
}

const DAY_MS = 24 * 3600_000;

/** 릴리스 키가 폐기됐거나, 뿌리 변경 릴리스에서 폐기되지 않은 루트 서명이 2개보다 적다. */
export function signedByRevoked(release: Pick<VerifiedRelease, 'releaseKeyId' | 'rootKeyIds'>, revoked: ReadonlySet<string>): boolean {
  if (revoked.has(release.releaseKeyId)) return true;
  return release.rootKeyIds.length > 0 && release.rootKeyIds.filter((k) => !revoked.has(k)).length < 2;
}

export function pickInstaller(files: readonly string[], want: ReleaseFile): string | null {
  const name = want.url.startsWith('https://') ? path.posix.basename(new URL(want.url).pathname) : want.url;
  return files.find((f) => path.basename(f) === name) ?? files[0] ?? null;
}

export function startUpdateHost(o: UpdateHostOptions): UpdateHost {
  const log = o.log ?? (() => {});
  const now = o.now ?? Date.now;
  const store = new UpdaterStateFile(o.stateFile, now);
  let file = store.load(log);
  let inflight: Promise<CheckOutcome> | null = null;
  let pending: { path: string; want: ReleaseFile; release: VerifiedRelease } | null = null;
  let replacing: { stop: AbortController; done: Promise<unknown> } | null = null;
  let installed = false;
  let wanted = false;

  const stale = () => {
    const st = file.channels[o.channel] ?? INITIAL_STATE;
    const t = now();
    if (!needsStaleNotice(st, file.installedAt, t)) return;
    if (file.staleNotifiedAt !== null && t - file.staleNotifiedAt < DAY_MS) return;
    file = { ...file, staleNotifiedAt: t };
    store.save(file);
    log('main.update_stale_notice');
    o.onStale?.();
  };

  const saveState = (st: UpdaterState) => {
    file = { ...file, channels: { ...file.channels, [o.channel]: st } };
    store.save(file);
  };

  const seenHead = {
    get: () => file.logHead ?? null,
    set: (logHead: LogHeadMark) => {
      file = { ...file, logHead };
      store.save(file);
    },
  };

  const decide = async (doc: unknown, reg: { trust: TrustRoot; revocation: Revocation }, transparency: Transparency): Promise<Decision> =>
    decideUpdate({
      doc, channel: o.channel, trust: reg.trust, revocation: reg.revocation, installedVersion: pending?.release.manifest.version ?? o.installedVersion, platform: o.platform,
      state: file.channels[o.channel] ?? INITIAL_STATE, deviceId: file.installId, transparency, now: now(), policy: o.policy,
    });

  const drop = () => {
    pending = null;
    o.onReady?.(false);
  };

  /** 설치 직전: 받은 파일을 다시 해시하고, 그 릴리스에 서명한 키를 지금 폐기 목록으로 다시 본다. 파일이나 키가 틀리면 파일을 버린다. 뿌리 변경 릴리스는 목록이 낡아도 루트 2-of-3으로 본다. */
  const recheck = async (p: NonNullable<typeof pending>): Promise<boolean> => {
    let code: UpdateCode | null = null;
    const v = await verifyDownloadedFile(p.path, p.want);
    if (!v.ok) code = v.code;
    else {
      const rev = await o.sources.registry().then((r) => r.revocation, () => null);
      if (!rev || (!rev.fresh && p.release.rootKeyIds.length === 0)) code = 'registry.revocation_stale';
      else if (signedByRevoked(p.release, rev.keyIds)) code = 'registry.key_revoked';
    }
    if (code === null) return true;
    log('main.update_held', { code, security: SECURITY_CODES.has(code), at: 'install' });
    if (code !== 'registry.revocation_stale' && pending === p) {
      drop();
      await o.installer.discard(p.path);
    }
    return false;
  };

  const installNow = async (by: 'user' | 'away' | 'quit'): Promise<boolean> => {
    if (!pending || installed) return false;
    installed = true;
    replacing?.stop.abort();
    await replacing?.done;
    const p = pending as typeof pending | null;
    const ok = p !== null && (await recheck(p)) && (by === 'quit' || installGate(o.idle()).install);
    if (!ok) {
      installed = false;
      return false;
    }
    log('main.update_install', { by });
    if (by === 'quit') o.installer.installOnQuit();
    else o.installer.install();
    return true;
  };

  const tryInstall = async (): Promise<boolean> => {
    if (!pending || installed || !(wanted || o.away?.() === true)) return false;
    const g = installGate(o.idle());
    if (!g.install) {
      log('main.update_install_deferred', { reason: g.reason });
      return false;
    }
    return installNow(wanted ? 'user' : 'away');
  };

  const requestInstall = async (): Promise<'installing' | 'waiting' | 'none'> => {
    if (!pending || installed) return 'none';
    wanted = true;
    if (await tryInstall()) return 'installing';
    return pending ? 'waiting' : 'none';
  };

  const installOnQuit = (): Promise<boolean> => installNow('quit');

  const download = async (release: VerifiedRelease, want: ReleaseFile, stop?: AbortSignal): Promise<CheckOutcome> => {
    let info: FeedInfo | null;
    try {
      info = await o.installer.check(release, want);
    } catch {
      log('main.update_check', { result: 'feed_failed' });
      return { result: 'feed_failed' };
    }
    if (!info || !matchFeed(release, info, want).ok) {
      log('main.update_held', { code: 'update.feed_mismatch', security: true });
      return { result: 'feed_mismatch' };
    }
    let files: string[];
    try {
      files = await o.installer.download(stop);
    } catch {
      log('main.update_check', { result: 'download_failed' });
      return { result: 'download_failed' };
    }
    const got = pickInstaller(files, want);
    const v = got ? await verifyDownloadedFile(got, want) : ({ ok: false, code: 'update.digest_mismatch' } as const);
    if (!v.ok) {
      for (const f of files) await o.installer.discard(f);
      log('main.update_held', { code: v.code, security: SECURITY_CODES.has(v.code) });
      return { result: 'bad_download', code: v.code };
    }
    pending = { path: got!, want, release };
    await o.installer.tidy(got!);
    log('main.update_check', { result: 'downloaded' });
    o.onReady?.(true);
    return { result: 'downloaded', installed: false };
  };

  /** 받아 둔 판보다 새 판을 받는다. 받지 못했거나 그 사이 설치해야 하면 받아 둔 판으로 돌아간다. */
  const replace = async (old: NonNullable<typeof pending>, release: VerifiedRelease, want: ReleaseFile, stop: AbortSignal): Promise<void> => {
    let putBack: () => Promise<void>;
    try {
      putBack = await o.installer.setAside(old.path);
    } catch {
      log('main.update_check', { result: 'download_failed' });
      return;
    }
    if ((await download(release, want, stop)).result === 'downloaded') return;
    try {
      await putBack();
      if ((await download(old.release, old.want)).result === 'downloaded') return;
    } catch {
      log('main.update_check', { result: 'restore_failed' });
    }
    drop();
  };

  const look = async (): Promise<CheckOutcome> => {
    let bytes: Uint8Array;
    let reg: { trust: TrustRoot; revocation: Revocation };
    try {
      [bytes, reg] = await Promise.all([o.sources.latest(o.channel), o.sources.registry()]);
    } catch {
      log('main.update_check', { result: 'source_failed' });
      return { result: 'source_failed' };
    }
    let doc: unknown;
    try {
      doc = JSON.parse(Buffer.from(bytes).toString('utf8'));
    } catch {
      doc = undefined;
    }
    let d = await decide(doc, reg, 'unverified');
    if (d.action === 'hold' && d.code === 'update.transparency_unverified') {
      const t: Transparency = await o.sources.transparency(bytes, o.channel, seenHead).catch(() => 'unverified' as const);
      if (t !== 'unverified') d = await decide(doc, reg, t);
    }
    saveState(d.state);
    if (d.action === 'hold') {
      log('main.update_held', { code: d.code, security: d.security });
      return { result: 'hold', code: d.code, security: d.security };
    }
    if (d.action === 'none') {
      log('main.update_check', { result: d.reason });
      return { result: 'none', reason: d.reason };
    }
    if (!pending) return download(d.release, d.file);
    if (installed) return { result: 'busy' };
    const stop = new AbortController();
    replacing = { stop, done: replace(pending, d.release, d.file, stop.signal) };
    try {
      await replacing.done;
    } finally {
      replacing = null;
    }
    return { result: 'downloaded', installed: false };
  };

  const checkOnce = async (): Promise<CheckOutcome> => {
    const out = await look();
    return pending ? { result: 'downloaded', installed: await tryInstall() } : out;
  };

  const check = (): Promise<CheckOutcome> => {
    if (installed) return Promise.resolve({ result: 'busy' });
    inflight ??= (async () => {
      try {
        return await checkOnce();
      } finally {
        inflight = null;
        stale();
      }
    })();
    return inflight;
  };

  const timers = o.timers ?? { setInterval: (f, ms) => setInterval(f, ms), clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>) };
  const hCheck = timers.setInterval(() => void check(), o.checkEveryMs ?? 15 * 60_000);
  const hInstall = timers.setInterval(() => void tryInstall(), o.installRetryMs ?? 60_000);
  return {
    check,
    ready: () => pending !== null && !installed,
    requestInstall,
    installWaits: () => pending !== null && !installed && !installGate(o.idle()).install,
    installOnQuit,
    stop: () => {
      timers.clearInterval(hCheck);
      timers.clearInterval(hInstall);
    },
  };
}
