import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import { retryingOnWindows } from '@sax/platform';
import path from 'node:path';
import type { AccountClient } from './remote-ports.ts';

/** PASS로 확인한 계정과 그 계정의 한 번용 세션(ADR-080 결정 1, 5). */
export interface PassCheck {
  session: string;
  accountId: string;
  created: boolean;
}

/** 확인을 시작한 창만 계정 서버에 내는 쿠키 이름(계정 서버 API `POST /v1/pass/start`의 windowKey). */
export const PASS_WINDOW_COOKIE = 'sax_pass_window';

/** 대행사 창. 사람이 닫으면 closed가 끝난다. */
export interface PassWindow {
  closed: Promise<void>;
  close(): void;
}

interface WaitPassOptions {
  client: Pick<AccountClient, 'startPass'>;
  install: string;
  open: (url: string, windowKey: string) => PassWindow;
  pollMs?: number;
}

export interface RunPassOptions extends WaitPassOptions {
  client: Pick<AccountClient, 'startPass' | 'redeemPass'>;
  log: (name: string, data: Record<string, string | number>) => void;
}

const PASS_POLL_MS = 1_500;
const codeOf = (e: unknown): string => String((e as { code?: unknown } | null)?.code ?? 'account.failed');
const TRANSIENT = new Set(['net.network', 'net.timeout', 'server.internal', 'server.unknown']);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 확인을 마친 계정을 돌려준다. 사람이 마치지 않고 창을 닫았으면 null이다. */
export async function runPass(o: RunPassOptions): Promise<PassCheck | null> {
  const r = await waitPass(o, (passId) => o.client.redeemPass(passId));
  o.log('main.pass', { result: r === null ? 'closed' : r.created ? 'created' : 'found' });
  return r;
}

/**
 * 대행사 창을 열고, 사람이 휴대폰으로 확인을 마칠 때까지 finish로 서버에 결과를 묻는다. 확인을 마치면 창을 닫고 그 답을 돌려준다.
 * 사람이 창을 닫으면 마지막으로 한 번 더 묻고, 그때도 아직이면 null이다.
 */
export async function waitPass<T>(o: WaitPassOptions, finish: (passId: string) => Promise<T>): Promise<T | null> {
  const { passId, url, expiresInSec, windowKey } = await o.client.startPass(o.install);
  const expiresAt = Date.now() + expiresInSec * 1000;
  const win = o.open(url, windowKey);
  let closed = false;
  void win.closed.then(() => (closed = true));
  try {
    for (;;) {
      const last = closed;
      try {
        return await finish(passId);
      } catch (e) {
        const code = codeOf(e);
        if (code !== 'account.pass_pending' && !(TRANSIENT.has(code) && !last && Date.now() < expiresAt)) throw e;
      }
      if (last) return null;
      await Promise.race([sleep(o.pollMs ?? PASS_POLL_MS), win.closed]);
    }
  } finally {
    if (!closed) win.close();
  }
}

type Seal = { seal(b: Uint8Array): string; open(v: string): Uint8Array };

/** 이 PC 앱 설치의 비밀(ADR-080 결정 8 개정 2026-12-17). 계정 폴더를 바꿔도 같고, 읽지 못하면 새 설치로 친다. */
export class PassInstall {
  readonly file: string;
  readonly #seal: Seal;
  readonly #log: (result: string) => void;
  #tag: Promise<string> | null = null;
  constructor(file: string, seal: Seal, log: (result: string) => void) {
    this.file = file;
    this.#seal = seal;
    this.#log = log;
  }
  tag(): Promise<string> {
    return (this.#tag ??= this.#load().catch((e: unknown) => {
      this.#tag = null;
      throw e;
    }));
  }
  #open(v: string): Uint8Array | null {
    try {
      const b = this.#seal.open(v.trim());
      return b.length === 32 ? b : null;
    } catch {
      return null;
    }
  }
  /** 이 기기 번호의 PASS 조각을 이 설치 비밀과 함께 맡겼다는 표시. 파일에는 비밀과 기기 번호의 해시만 둔다(ADR-080 결정 8 개정 2026-12-19). */
  async sharedWith(deviceId: string): Promise<boolean> {
    const kept = await fs.readFile(`${this.file}.shared`, 'utf8').then((v) => v.trim(), (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
    return kept !== null && kept === (await this.#sharedKey(deviceId));
  }
  async markShared(deviceId: string): Promise<void> {
    const file = `${this.file}.shared`;
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, await this.#sharedKey(deviceId), { mode: 0o600 });
    await retryingOnWindows(() => fs.rename(tmp, file));
  }
  async #sharedKey(deviceId: string): Promise<string> {
    return createHash('sha256').update('SAX-pass-shared-v1').update('\u0000').update(await this.tag()).update('\u0000').update(deviceId).digest('hex');
  }
  async #load(): Promise<string> {
    const kept = await fs.readFile(this.file, 'utf8').then((v) => v, (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
    const opened = kept === null ? null : this.#open(kept);
    if (opened) return Buffer.from(opened).toString('base64');
    const b = randomBytes(32);
    await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, this.#seal.seal(b), { mode: 0o600 });
    await retryingOnWindows(() => fs.rename(tmp, this.file));
    this.#log(kept === null ? 'created' : 'replaced');
    return b.toString('base64');
  }
}

const PENDING_TTL_MS = 30 * 60_000;

/**
 * 다른 계정으로 새로 시작할 때 PASS 결과를 새 폴더로 넘긴다(앱을 다시 켠 뒤 다시 확인하지 않게). 세션은 OS 보호 저장소로 봉인하고, 읽으면 지운다.
 */
export class PendingPassFile {
  readonly file: string;
  readonly #seal: Seal;
  constructor(dir: string, seal: Seal) {
    this.file = path.join(dir, 'pass-pending.json');
    this.#seal = seal;
  }
  async save(c: PassCheck, now = Date.now()): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const body = JSON.stringify({ sealed: this.#seal.seal(new TextEncoder().encode(JSON.stringify(c))), expiresAt: now + PENDING_TTL_MS });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, body, { mode: 0o600 });
    await retryingOnWindows(() => fs.rename(tmp, this.file));
  }
  async take(now = Date.now()): Promise<PassCheck | null> {
    let raw: string;
    try {
      raw = await fs.readFile(this.file, 'utf8');
    } catch {
      return null;
    }
    await fs.rm(this.file, { force: true });
    try {
      const o = JSON.parse(raw) as { sealed?: unknown; expiresAt?: unknown };
      if (typeof o.sealed !== 'string' || typeof o.expiresAt !== 'number' || o.expiresAt <= now) return null;
      const c = JSON.parse(new TextDecoder().decode(this.#seal.open(o.sealed))) as Partial<PassCheck>;
      return typeof c.session === 'string' && typeof c.accountId === 'string' ? { session: c.session, accountId: c.accountId, created: c.created === true } : null;
    } catch {
      return null;
    }
  }
}
