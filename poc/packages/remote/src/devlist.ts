import { b64, fromB64 } from './bytes.ts';
import { CTX } from './contexts.ts';
import { ed25519Verify } from './crypto.ts';
import type { VdSigner } from './keys.ts';

export async function signKv(vd: VdSigner, kvPub: Uint8Array): Promise<string> {
  return b64(await vd.sign(CTX.kv, kvPub));
}
export function verifyKv(vdPub: Uint8Array, kvPub: Uint8Array, sigB64: string): boolean {
  try {
    return ed25519Verify(vdPub, CTX.kv, kvPub, fromB64(sigB64));
  } catch {
    return false;
  }
}
