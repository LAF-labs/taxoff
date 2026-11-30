import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { crashReport, type CrashContext, type CrashKind } from '@sax/redaction';

export const CRASH_PER_PROCESS = 20;

const kstDay = (ms: number) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);

function readJson(file: string): { day?: unknown; id?: unknown } | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as { day?: unknown; id?: unknown };
  } catch {
    return null;
  }
}

/** 설치마다 날마다 새로 뽑는 무작위 값. 같은 날 다시 켜도 같은 값이라 하루 안의 반복 오류를 묶어 볼 수 있다. */
export function dailyInstallId(file: string, now: number): string {
  const day = kstDay(now);
  const cur = readJson(file);
  if (cur?.day === day && typeof cur.id === 'string' && /^[0-9a-f]{16}$/.test(cur.id)) return cur.id;
  const id = randomBytes(8).toString('hex');
  fs.writeFileSync(file, JSON.stringify({ day, id }), { mode: 0o600 });
  return id;
}

export interface CrashSink {
  report(kind: CrashKind, err: unknown, code?: string): void;
}

/** 베타 판의 오류 보고. 같은 오류는 한 번만, 한 번 켠 동안 CRASH_PER_PROCESS건까지 보낸다. 보내기 실패는 로그에만 남긴다. */
export class CrashHost implements CrashSink {
  readonly #ctx: Omit<CrashContext, 'install'>;
  readonly #installFile: string;
  readonly #post: (body: string) => Promise<number>;
  readonly #log: (code: string, fields: Record<string, string | number>) => void;
  readonly #now: () => number;
  readonly #seen = new Set<string>();

  constructor(o: { ctx: Omit<CrashContext, 'install'>; installFile: string; post: (body: string) => Promise<number>; log: (code: string, fields: Record<string, string | number>) => void; now?: () => number }) {
    this.#ctx = o.ctx;
    this.#installFile = o.installFile;
    this.#post = o.post;
    this.#log = o.log;
    this.#now = o.now ?? Date.now;
  }

  report(kind: CrashKind, err: unknown, code = ''): void {
    if (this.#seen.size >= CRASH_PER_PROCESS) return;
    let install: string;
    try {
      install = dailyInstallId(this.#installFile, this.#now());
    } catch {
      return this.#log('main.crash_report_failed', { why: 'install_id' });
    }
    const r = crashReport({ ...this.#ctx, install }, kind, err, code);
    const key = [r.kind, r.name, r.message, r.code, r.frames[0] ?? ''].join('|');
    if (this.#seen.has(key)) return;
    this.#seen.add(key);
    this.#post(JSON.stringify(r)).then(
      (status) => status !== 202 && this.#log('main.crash_report_failed', { status }),
      (e: Error) => this.#log('main.crash_report_failed', { why: String((e as { code?: unknown }).code ?? e.name).slice(0, 40) }),
    );
  }
}
