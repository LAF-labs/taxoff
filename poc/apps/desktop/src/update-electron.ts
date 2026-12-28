import fs from 'node:fs/promises';
import path from 'node:path';
import { retryingOnWindows } from '@sax/platform';
import type { Channel, FeedInfo, ReleaseFile, VerifiedRelease } from '@sax/updater';
import type { UpdateInstaller } from './update-host.ts';

interface VerifiedUpdateInfo extends FeedInfo {
  files: Array<{ url: string; sha512: string; size: number }>;
  path: string;
  sha512: string;
  releaseDate: string;
}

function updateInfoOf(release: VerifiedRelease, installer: ReleaseFile): VerifiedUpdateInfo {
  const m = release.manifest;
  return {
    version: m.version,
    files: m.files.map((f) => ({ url: f.url, sha512: f.sha512, size: f.size })),
    path: installer.url,
    sha512: installer.sha512,
    releaseDate: m.releaseDate,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ProviderBase = abstract new (runtimeOptions: any) => object;

interface VerifiedFeedConfig {
  provider: 'custom';
  url: string;
  info(): VerifiedUpdateInfo | null;
}

function verifiedFeed(Base: ProviderBase) {
  return class VerifiedFeed extends Base {
    readonly cfg: VerifiedFeedConfig;
    constructor(cfg: VerifiedFeedConfig, _updater: unknown, runtimeOptions: unknown) {
      super(runtimeOptions);
      this.cfg = cfg;
    }
    async getLatestVersion(): Promise<VerifiedUpdateInfo> {
      const i = this.cfg.info();
      if (!i) throw new Error('update.no_verified_release');
      return i;
    }
    resolveFiles(info: VerifiedUpdateInfo): Array<{ url: URL; info: VerifiedUpdateInfo['files'][number] }> {
      const base = new URL(this.cfg.url);
      return info.files.map((f) => ({ url: new URL(f.url, base), info: f }));
    }
  };
}

interface CancelToken {
  cancel(): void;
}

export interface AppUpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowDowngrade: boolean;
  allowPrerelease: boolean;
  disableDifferentialDownload: boolean;
  autoRunAppAfterInstall: boolean;
  setFeedURL(o: VerifiedFeedConfig & { updateProvider: unknown }): void;
  checkForUpdates(): Promise<{ updateInfo: FeedInfo; isUpdateAvailable?: boolean; cancellationToken?: CancelToken } | null>;
  downloadUpdate(token?: CancelToken): Promise<string[]>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
}

export function feedUrl(origin: string, channel: Channel, o: { loopback?: boolean } = {}): string {
  const u = new URL(origin);
  const local = o.loopback === true && u.protocol === 'http:' && u.hostname === '127.0.0.1';
  if ((u.protocol !== 'https:' && !local) || u.pathname !== '/' || u.search || u.hash || u.username || u.password) throw new Error('update.feed_origin_invalid');
  return `${u.origin}/releases/${channel}/`;
}

export function electronInstaller(u: AppUpdaterLike, o: { origin: string; channel: Channel; Provider: ProviderBase; loopback?: boolean; relaunch?: boolean }): UpdateInstaller {
  u.autoDownload = false;
  u.autoInstallOnAppQuit = false;
  u.allowDowngrade = false;
  u.allowPrerelease = false;
  u.disableDifferentialDownload = true;
  u.autoRunAppAfterInstall = false;
  let next: VerifiedUpdateInfo | null = null;
  let token: CancelToken | undefined;
  const keptDir = (file: string) => `${path.dirname(file)}-ready`;
  u.setFeedURL({ provider: 'custom', updateProvider: verifiedFeed(o.Provider), url: feedUrl(o.origin, o.channel, { loopback: o.loopback }), info: () => next });
  return {
    async check(release, installer) {
      next = updateInfoOf(release, installer);
      const r = await u.checkForUpdates();
      if (!r || r.isUpdateAvailable === false) return null;
      token = r.cancellationToken;
      return r.updateInfo;
    },
    async download(stop) {
      const cancel = () => token?.cancel();
      if (stop?.aborted) cancel();
      stop?.addEventListener('abort', cancel, { once: true });
      return u.downloadUpdate(token).finally(() => stop?.removeEventListener('abort', cancel));
    },
    async setAside(file) {
      const dir = path.dirname(file);
      const kept = keptDir(file);
      await fs.rm(kept, { recursive: true, force: true });
      await retryingOnWindows(() => fs.rename(dir, kept));
      return async () => {
        await fs.mkdir(dir, { recursive: true });
        for (const f of await fs.readdir(kept)) await retryingOnWindows(() => fs.rename(path.join(kept, f), path.join(dir, f)));
      };
    },
    tidy: (file) => fs.rm(keptDir(file), { recursive: true, force: true }).catch(() => {}),
    async discard(file) {
      await fs.rm(file, { force: true }).catch(() => {});
    },
    install() {
      u.autoRunAppAfterInstall = o.relaunch !== false;
      u.quitAndInstall(true, o.relaunch !== false);
    },
    installOnQuit() {
      u.autoRunAppAfterInstall = false;
      u.quitAndInstall(true, false);
    },
  };
}
