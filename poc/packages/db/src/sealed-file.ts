import { hkdfSync, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { retryingOnWindows } from '@sax/platform';
import { openGcm, sealGcm } from './column.ts';

const HEAD_V1 = Buffer.from('SAXF1', 'latin1');
const AAD_V1 = 'SAX-file-v1';
const HEAD = Buffer.from('SAXF2', 'latin1');
const aad = (label: string) => `SAX-file-v2|${label}`;
const SEAL_TMP = '.seal-';
const LABEL = /^[\x21-\x7e]{1,200}$/;

/** 문서함 파일(documents 행)의 봉인 이름표. 행의 sha256(평문)에 묶는다 */
export const docFileLabel = (sha256: string): string => `doc|${sha256}`;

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

const starts = (b: Uint8Array, head: Buffer) => b.length >= head.length && head.equals(b.subarray(0, head.length));

/**
 * PC에 두는 사용자 파일(보관함 원본, 증빙 사진, 통장 파일, 앱이 만든 세금계산서 PDF)은 이 봉인으로만 디스크에 쓴다(ADR-081).
 * 봉인은 용도와 정체를 담은 이름표(label)에 묶인다. 다른 이름표로 봉한 파일은 열리지 않는다. SAXF1(이름표 없는 예전 봉인)은 openLegacy로만 연다.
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
    return starts(head, HEAD) || starts(head, HEAD_V1);
  }

  static isLegacy(head: Uint8Array): boolean {
    return starts(head, HEAD_V1);
  }

  seal(plain: Uint8Array, label: string): Uint8Array {
    if (!LABEL.test(label)) throw new Error('bad file label');
    return new Uint8Array(sealGcm(this.key, HEAD, plain, aad(label)));
  }

  open(blob: Uint8Array, label: string): Uint8Array {
    const plain = LABEL.test(label) ? openGcm(this.key, HEAD, blob, aad(label)) : null;
    if (!plain) throw new FileCipherError();
    return new Uint8Array(plain);
  }

  openLegacy(blob: Uint8Array): Uint8Array {
    const plain = openGcm(this.key, HEAD_V1, blob, AAD_V1);
    if (!plain) throw new FileCipherError();
    return new Uint8Array(plain);
  }
}

async function headOf(file: string): Promise<Buffer> {
  const fh = await fs.open(file, 'r');
  try {
    const b = Buffer.alloc(Math.max(HEAD.length, HEAD_V1.length));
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
 * 예전 판이 dir 바로 아래에 남긴 파일을 제자리에서 이름표에 묶어 다시 쓴다(쓰고 fsync한 뒤 이름 바꾸기). 평문은 plain, SAXF1 봉인은 legacy로 받아 봉한 바이트를 돌려준다. null이면 그 파일은 둔다.
 * 빈 파일과 .으로 시작하는 파일(쓰다 만 임시 파일, .DS_Store)은 둔다. 파일 하나가 실패해도 나머지를 계속하고, 실패한 것은 failed로 돌려준다(다음에 켤 때 다시 한다).
 */
export async function sealPlainFiles(dir: string, reseal: (raw: Buffer, kind: 'plain' | 'legacy', name: string) => Uint8Array | null | Promise<Uint8Array | null>): Promise<SealResult> {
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
      if (!head.length || (FileCipher.isSealed(head) && !FileCipher.isLegacy(head))) continue;
      const sealed = await reseal(await fs.readFile(file), FileCipher.isLegacy(head) ? 'legacy' : 'plain', e.name);
      if (!sealed) continue;
      const fh = await fs.open(tmp, 'wx', 0o600);
      try {
        await fh.writeFile(sealed);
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
