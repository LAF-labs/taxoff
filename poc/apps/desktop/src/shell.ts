import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { activeAppRoot, appPaths, defaultAppRoot, DEV_APP_DIR_NAME, FileEventLog, finishWipe, isOwnerless, newProfile, ownerUnknown, pendingWipes, prepareLayout, startOver, type PreparedLayout } from '@sax/platform';
import { keychainServiceFor } from '@sax/vault';
import { CLOUD_ORIGIN, Egress, REGISTRY_ORIGIN } from '@sax/net';
import type { TrustRoot } from '@sax/updater';
import { app, dialog, utilityProcess } from 'electron';
import { childEnv } from './child-env.ts';
import { CrashHost } from './crash-host.ts';
import { BUILD_WARN_TEXT, isBuildInfo, isTestBuild, packagedProblems } from './harden.ts';
import { RemoteIdentityFile } from './remote-account.ts';
import { productRemote } from './remote-wiring.ts';
import { registerShellSchemes, startShell, type Shell, type UpdateWiring } from './shell-app.ts';

registerShellSchemes();
let refused = false;
const readBuildInfo = (): unknown => {
  try {
    return JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'build-info.json'), 'utf8'));
  } catch {
    return null;
  }
};
const problems = app.isPackaged ? packagedProblems({ isPackaged: true, appPath: app.getAppPath(), execPath: process.execPath, localAppData: process.env.LOCALAPPDATA ?? '', buildInfo: readBuildInfo() }) : [];
if (problems.some((p) => p.startsWith('fatal:'))) {
  dialog.showErrorBox('택스오프', `설치 상태를 확인하지 못해 열지 않았어요(${problems.filter((p) => p.startsWith('fatal:')).join(', ')}). 설치 파일로 다시 설치해 주세요.`);
  refused = true;
  app.exit(1);
}
const buildBadges = problems.filter((p) => p.startsWith('warn:')).map((p) => BUILD_WARN_TEXT[p.slice(5)] ?? p.slice(5));
const updateWiring = (): UpdateWiring | undefined => {
  if (!app.isPackaged) return undefined;
  const info = readBuildInfo();
  const testBuild = isTestBuild(info);
  const channel = isBuildInfo(info) ? info.channel : 'stable';
  const feed = testBuild ? process.env.SAX_UPDATE_FEED : undefined;
  if (!feed) return { channel, origin: REGISTRY_ORIGIN, egress: new Egress({ env: process.env }), testBuild };
  if (!/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/.test(feed)) return undefined;
  let trust: TrustRoot;
  try {
    trust = JSON.parse(fs.readFileSync(process.env.SAX_UPDATE_TRUST ?? '', 'utf8')) as TrustRoot;
  } catch {
    return undefined;
  }
  return { channel, origin: feed, egress: new Egress({ env: process.env, testOrigins: { registry: feed } }), trust, loopback: true, relaunch: false, testBuild };
};
const base = app.isPackaged ? defaultAppRoot() : defaultAppRoot(process.platform, DEV_APP_DIR_NAME);
const primary = !refused && app.requestSingleInstanceLock();
const picked = activeAppRoot(base);
const unknownOwner = primary && ownerUnknown({ base, root: picked, known: (await new RemoteIdentityFile(appPaths(picked).userData).load())?.accountId ?? null });
const root = unknownOwner ? newProfile(base) : picked;
if (unknownOwner) startOver(base, picked, root);
/** 지우기로 한 폴더와 주인 없는 지금 폴더(ADR-080 결정 6). 키체인 항목을 먼저 지우고, 다 지운 폴더만 지운다. 못 지우면 다음에 켤 때 다시 한다. */
const wipes: Array<{ root: string; what: 'folder' | 'leftover' }> = primary ? [...pendingWipes(base).map((r) => ({ root: r, what: 'folder' as const })), ...(isOwnerless(root) ? [{ root, what: 'leftover' as const }] : [])] : [];
const WIPE_KEYCHAIN_TIMEOUT_MS = 30_000;
const wipeKeychains = (services: string[]): Promise<Map<string, { items: number } | { error: string }>> =>
  new Promise((resolve) => {
    const out = new Map<string, { items: number } | { error: string }>();
    const child = utilityProcess.fork(createRequire(import.meta.url).resolve('@sax/vault/wipe'), services.map((s) => `--service=${s}`), { serviceName: 'sax-vault-wipe', stdio: 'ignore', env: childEnv(), execArgv: [] });
    const hung = setTimeout(() => child.kill(), WIPE_KEYCHAIN_TIMEOUT_MS);
    child.on('message', (m: { t?: string; results?: Array<{ service: string; items?: number; error?: string }> }) => {
      if (m?.t !== 'wiped') return;
      for (const r of m.results ?? []) out.set(r.service, typeof r.items === 'number' ? { items: r.items } : { error: String(r.error ?? 'unknown') });
      child.kill();
      resolve(out);
    });
    child.on('exit', () => {
      clearTimeout(hung);
      resolve(out);
    });
  });
const runWipes = async (log: FileEventLog): Promise<void> => {
  if (!wipes.length) return;
  const done = await wipeKeychains(wipes.map((w) => keychainServiceFor(w.root)));
  for (const w of wipes) {
    const r = done.get(keychainServiceFor(w.root)) ?? { error: 'no_answer' };
    if ('error' in r) {
      log.event('main.profile_wipe_failed', { what: w.what, error: r.error });
      continue;
    }
    if (w.what === 'folder') {
      try {
        finishWipe(base, w.root);
      } catch (e) {
        log.event('main.profile_wipe_failed', { what: w.what, error: (e as NodeJS.ErrnoException).code ?? 'error' });
        continue;
      }
    }
    if (w.what === 'folder' || r.items > 0) log.event('main.profile_wiped', { what: w.what, items: r.items });
  }
};
const prepared: PreparedLayout | null = refused ? null : await prepareLayout(root).catch(() => null);
if (refused) {
  // 설치 점검에서 멈췄다
} else if (!prepared?.root.ok) {
  dialog.showErrorBox('저장소 권한', '앱 폴더를 사용자 전용으로 준비하지 못해 열지 않았어요.');
  refused = true;
  app.exit(1);
} else {
  const layoutLog = new FileEventLog(prepared.paths.logs, 'main');
  for (const name of prepared.setAside) layoutLog.event('main.layout_set_aside', { name });
  if (unknownOwner) layoutLog.event('main.profile_wipe', { step: 'unknown_owner', result: 'start_over' });
  const paths = appPaths(root);
  app.setPath('userData', paths.userData);
  app.setPath('logs', paths.logs);
  app.setPath('crashDumps', paths.crashDumps);
}
const betaCrash = (): CrashHost | null => {
  const info = readBuildInfo();
  if (refused || !prepared || !app.isPackaged || !isBuildInfo(info) || info.channel !== 'beta' || isTestBuild(info)) return null;
  const egress = new Egress({ env: process.env });
  const log = new FileEventLog(prepared.paths.logs, 'main');
  const crash = new CrashHost({
    ctx: { platform: process.platform === 'win32' ? 'win' : 'mac', build: 'beta', app: app.getVersion(), os: `${process.platform === 'win32' ? 'Windows' : 'macOS'} ${process.getSystemVersion()}` },
    installFile: path.join(prepared.paths.logs, 'crash-install.json'),
    post: async (body) => (await egress.cloud({ method: 'POST', url: `${CLOUD_ORIGIN}/v1/crash-reports`, body })).status,
    log: (code, fields) => log.event(code, fields),
  });
  process.on('uncaughtExceptionMonitor', (e) => crash.report('pc.main.uncaught', e));
  process.on('unhandledRejection', (e) => crash.report('pc.main.unhandled', e));
  let quitting = false;
  app.on('window-all-closed', () => (quitting = true));
  app.on('before-quit', () => (quitting = true));
  app.on('render-process-gone', (_e, _wc, d) => !quitting && d.reason !== 'clean-exit' && crash.report('pc.renderer.gone', null, `${d.reason}:${d.exitCode}`));
  app.on('child-process-gone', (_e, d) => !quitting && d.reason !== 'clean-exit' && crash.report('pc.child.gone', null, `${d.type}:${d.reason}:${d.exitCode}`));
  return crash;
};
const crash = betaCrash();
if (!refused && !primary) {
  refused = true;
  app.exit(0);
}
let shell: Shell | null = null;
app.on('second-instance', () => {
  const w = shell?.win;
  if (!w || w.isDestroyed()) return;
  if (w.isMinimized()) w.restore();
  w.show();
  w.focus();
});
app.on('window-all-closed', () => {
  void (shell?.close() ?? Promise.resolve()).finally(() => app.quit());
});
let markStarted!: (s: Shell) => void;
export const started = new Promise<Shell>((r) => (markStarted = r));
void app.whenReady().then(async () => {
  if (refused) return;
  try {
    if (prepared) await runWipes(new FileEventLog(prepared.paths.logs, 'main'));
    const profiles = {
      base,
      relaunch: () => {
        app.relaunch();
        app.quit();
      },
    };
    shell = await startShell({ engine: { root, portal: { kind: 'hometax' } }, buildBadges, remote: productRemote({ isPackaged: app.isPackaged, env: process.env }), update: updateWiring(), ...(crash ? { crash } : {}), externalChrome: !app.isPackaged && process.env.SAX_EXTERNAL_CHROME === '1', profiles, daemon: false });
    markStarted(shell);
    await shell.ready;
  } catch (e) {
    console.error('shell start failed:', (e as Error).message);
    await shell?.close().catch(() => {});
    app.exit(1);
  }
});
