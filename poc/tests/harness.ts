import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MessageChannel } from 'node:worker_threads';
import { FileEventLog, prepareLayout, tapPort, wrapPort, type AppPaths, type DirGuard } from '@sax/platform';
import { LeakCapture, MemoryKeyStore, RELAY_DENIED_METHODS, RELAY_DOMAIN_METHOD_ALLOWLIST, Vault, type HumanSecretVault, type RelayPolicy, type SecretInputBind } from '@sax/vault';
import { VaultClient } from '@sax/engine';

export const TEST_CHROME_ARGS = ['--headless=new', '--use-mock-keychain', '--enable-features=PageContentCache,AnnotatedPageContentExtraction'];

export function testPolicy(over: Partial<RelayPolicy> = {}): RelayPolicy {
  return {
    allowedHosts: ['127.0.0.1'],
    humanOnlyPages: [],
    secretHosts: { cert_password: ['127.0.0.1'], portal_password: ['127.0.0.1'] },
    domainMethods: RELAY_DOMAIN_METHOD_ALLOWLIST,
    deniedMethods: RELAY_DENIED_METHODS,
    keyDelayMs: 5,
    typistInput: 'insertText',
    ...over,
  };
}

export interface Harness {
  paths: AppPaths;
  vault: Vault;
  client: VaultClient;
  control: VaultClient;
  secretPort(bind?: SecretInputBind): VaultClient;
  provide(bind: SecretInputBind, secret: string): Promise<unknown>;
  log: FileEventLog;
  capture: LeakCapture;
  close(): Promise<void>;
}

/** 화면 프로세스를 모두 죽인다. Page.crash는 쓰지 않는다: CI 리눅스에서는 그렇게 죽은 탭을 Chrome이 4분 가까이 지나서야 알린다. */
export async function untilIdle(runs: { readonly activeRunId: string | null }): Promise<void> {
  for (const until = Date.now() + 30_000; runs.activeRunId; await new Promise((r) => setTimeout(r, 20))) {
    if (Date.now() > until) throw new Error(`실행이 끝나지 않음: ${runs.activeRunId}`);
  }
}

export async function stopLeftover(runs: { readonly activeRunId: string | null; stop(runId: string): unknown }): Promise<void> {
  if (!runs.activeRunId) return;
  try {
    runs.stop(runs.activeRunId);
  } catch (e) {
    if ((e as { code?: string }).code !== 'already_issuing') throw e;
  }
  await untilIdle(runs);
}

export async function killTabs(h: Harness): Promise<void> {
  const { processInfo } = await h.vault.relay!.send<{ processInfo: Array<{ type: string; id: number }> }>('SystemInfo.getProcessInfo', {});
  for (const p of processInfo.filter((x) => x.type === 'renderer')) {
    try {
      process.kill(p.id, 'SIGKILL');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
    }
  }
}

export async function startHarness(opts: { root?: string; policy?: RelayPolicy; headful?: boolean; appCert?: boolean; dirGuard?: DirGuard; launchTimeoutMs?: number; secretTtlMs?: number; human?: HumanSecretVault; pdf?: { maxBytes?: number; armTtlMs?: number; viewerWaitMs?: number } } = {}): Promise<Harness> {
  const root = opts.root ?? await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sax-poc-'));
  const { paths } = await prepareLayout(root);
  const log = new FileEventLog(paths.logs, 'vault');
  const capture = new LeakCapture();
  const vault = new Vault({ paths, log, keyStore: new MemoryKeyStore(), policy: opts.policy ?? testPolicy(), testChromeArgs: opts.headful ? ['--use-mock-keychain'] : TEST_CHROME_ARGS, certFromApp: opts.appCert === true, dirGuard: opts.dirGuard, launchTimeoutMs: opts.launchTimeoutMs, secretTtlMs: opts.secretTtlMs, human: opts.human, pdf: opts.pdf });
  const ch = new MessageChannel();
  vault.attachPort('engine', tapPort(wrapPort(ch.port1, 'node'), (dir, m) => capture.add(`ipc.engine.${dir}`, m)));
  const client = new VaultClient(wrapPort(ch.port2, 'node'));
  const ctl = new MessageChannel();
  vault.attachPort('control', tapPort(wrapPort(ctl.port1, 'node'), (dir, m) => capture.add(`ipc.control.${dir}`, m)));
  const channels = [ch, ctl];
  const secretPort = (bind?: SecretInputBind): VaultClient => {
    const sec = new MessageChannel();
    channels.push(sec);
    vault.attachPort('secretInput', wrapPort(sec.port1, 'node'), bind);
    return new VaultClient(wrapPort(sec.port2, 'node'));
  };
  return {
    paths,
    vault,
    client,
    control: new VaultClient(wrapPort(ctl.port2, 'node')),
    secretPort,
    provide: (bind, secret) => secretPort(bind).rpc('secret.provide', { bytes: new TextEncoder().encode(secret) }),
    log,
    capture,
    async close() {
      await vault.shutdown();
      for (const c of channels) {
        c.port1.close();
        c.port2.close();
      }
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}
