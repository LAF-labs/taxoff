import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const VERSION = 0x01;
const IV = 12;
const TAG = 16;

export class ColumnCipherError extends Error {
  readonly code = 'db.column_unreadable';
  constructor() {
    super('db.column_unreadable');
  }
}

/** DB 키(32바이트)에서 컬럼 키를 파생한다. info "SAX-db-column-v1". */
export function deriveColumnKey(dbKey: Uint8Array): Uint8Array {
  if (dbKey.length !== 32) throw new Error('db key must be 32 bytes');
  return new Uint8Array(hkdfSync('sha256', dbKey, new Uint8Array(0), 'SAX-db-column-v1', 32));
}

/** AES-256-GCM: head ‖ iv ‖ 암호문 ‖ tag. head는 형식 표시이고 AAD에도 들어간다 */
export function sealGcm(key: Buffer, head: Buffer, plain: Uint8Array, aad: string): Buffer {
  const iv = randomBytes(IV);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad, 'utf8'));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([head, iv, body, c.getAuthTag()]);
}

/** sealGcm의 반대. head가 다르거나 키·AAD·내용이 맞지 않으면 null */
export function openGcm(key: Buffer, head: Buffer, blob: Uint8Array, aad: string): Buffer | null {
  const b = Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength);
  if (b.length < head.length + IV + TAG || !b.subarray(0, head.length).equals(head)) return null;
  try {
    const d = createDecipheriv('aes-256-gcm', key, b.subarray(head.length, head.length + IV));
    d.setAAD(Buffer.from(aad, 'utf8'));
    d.setAuthTag(b.subarray(b.length - TAG));
    return Buffer.concat([d.update(b.subarray(head.length + IV, b.length - TAG)), d.final()]);
  } catch {
    return null;
  }
}

const COLUMN_HEAD = Buffer.from([VERSION]);

export class ColumnCipher {
  private readonly key = Buffer.alloc(32);
  constructor(key: Uint8Array) {
    if (key.length !== 32) throw new Error('column key must be 32 bytes');
    this.key.set(key);
  }

  seal(plain: string, aad: string): Buffer {
    return sealGcm(this.key, COLUMN_HEAD, Buffer.from(plain, 'utf8'), aad);
  }

  open(blob: Uint8Array, aad: string): string {
    const plain = openGcm(this.key, COLUMN_HEAD, blob, aad);
    if (!plain) throw new ColumnCipherError();
    return plain.toString('utf8');
  }

  dispose(): void {
    this.key.fill(0);
  }
}
