import { hkdfSync, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { retryingOnWindows } from '@sax/platform';
import { openGcm, sealGcm } from './column.ts';

const HEAD = Buffer.from('SAXF1', 'latin1');
const AAD = 'SAX-file-v1';
const SEAL_TMP = '.seal-';

export class FileCipherError extends Error {
  readonly code = 'db.file_unreadable';
  constructor() {
    super('db.file_unreadable');
  }
}

/** DB 키(32바이트)에서 보관 파일 키를 파생한다. info "SAX-file-v1". */
export function deriveFileKey(dbKey: Uint8Array): Uint8Array {
  if (dbKey.length !== 32) throw new Error('db key must be 32 bytes');
  return new Uint8Array(hkdfSync('sha256', dbKey, new Uint8Array(0), 'SAX-file-v1', 32));
}

/**
 * PC에 두는 사용자 파일(보관함 원본, 증빙 사진, 통장 파일, 앱이 만든 세금계산서 PDF)은 이 봉인으로만 디스크에 쓴다(ADR-081).
 * 결과는 제 크기의 새 메모리이고 키는 Buffer 풀 밖에 둔다. 풀 조각을 프로세스 밖으로 보내면 풀 전체(64KB)가 함께 복제된다.
 */
export class FileCipher {
  static readonly OVERHEAD = HEAD.length + 12 + 16;
  private readonly key = Buffer.alloc(32);
  constructor(key: Uint8Array) {
    if (key.length !== 32) throw new Error('file key must be 32 bytes');
    this.key.set(key);
  }

  static isSealed(head: Uint8Array): boolean {
    return head.length >= HEAD.length && HEAD.equals(head.subarray(0, HEAD.length));
  }

  seal(plain: Uint8Array): Uint8Array {
    return new Uint8Array(sealGcm(this.key, HEAD, plain, AAD));
  }

  open(blob: Uint8Array): Uint8Array {
    const plain = openGcm(this.key, HEAD, blob, AAD);
    if (!plain) throw new FileCipherError();
    return new Uint8Array(plain);
  }
}

async function headOf(file: string): Promise<Buffer> {
  const fh = await fs.open(file, 'r');
  try {
    const b = Buffer.alloc(HEAD.length);
    const { bytesRead } = await fh.read(b, 0, b.length, 0);
    return b.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

export interface SealResult {
  sealed: number;
  failed: Array<{ name: string; code: string }>;
}

/**
 * 봉인 전 판이 dir 바로 아래에 남긴 평문 파일을 제자리에서 봉한다(쓰고 fsync한 뒤 이름 바꾸기). 빈 파일과 .으로 시작하는 파일(쓰다 만 임시 파일, .DS_Store)은 둔다.
 * 파일 하나가 실패해도 나머지를 계속하고, 실패한 것은 failed로 돌려준다(다음에 켤 때 다시 한다).
 */
export async function sealPlainFiles(dir: string, seal: (plain: Buffer) => Uint8Array | Promise<Uint8Array>): Promise<SealResult> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  const out: SealResult = { sealed: 0, failed: [] };
  for (const e of entries) if (e.isFile() && e.name.startsWith(SEAL_TMP)) await fs.rm(path.join(dir, e.name), { force: true });
  for (const e of entries) {
    if (!e.isFile() || e.name.startsWith('.')) continue;
    const file = path.join(dir, e.name);
    const tmp = path.join(dir, `${SEAL_TMP}${randomUUID()}`);
    try {
      const head = await headOf(file);
      if (!head.length || FileCipher.isSealed(head)) continue;
      const fh = await fs.open(tmp, 'wx', 0o600);
      try {
        await fh.writeFile(await seal(await fs.readFile(file)));
        await fh.sync();
      } finally {
        await fh.close();
      }
      await retryingOnWindows(() => fs.rename(tmp, file));
      out.sealed++;
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      out.failed.push({ name: e.name, code: (err as NodeJS.ErrnoException).code ?? 'error' });
    }
  }
  if (out.sealed && process.platform !== 'win32') {
    const d = await fs.open(dir, 'r');
    await d.sync().finally(() => d.close());
  }
  return out;
}
