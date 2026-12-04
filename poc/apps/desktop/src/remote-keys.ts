import { AIK_PURPOSES, CTX, VD_PURPOSES, type AikPurpose, type DesktopKeys, type HpkeOpenFn, type NoiseCtx, type VdPurpose } from '@sax/remote';
import { CRYPTO_MSG_MAX, type VaultPublicKeys } from '@sax/vault';
import type { VaultKeysFactory } from './remote-ports.ts';

export type VaultControl = Parameters<VaultKeysFactory>[0];

export type VaultDesktopKeys = DesktopKeys & {
  hpkeOpen: HpkeOpenFn;
  qdPublic: Uint8Array;
};

const NOISE_CTX: readonly NoiseCtx[] = [CTX.pair, CTX.session];
const HPKE_INFO = CTX.env;
export class VaultKeysError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

const bytes32 = (v: unknown): Uint8Array => {
  if (!(v instanceof Uint8Array) || v.length !== 32) throw new VaultKeysError('vault.bad_result');
  return new Uint8Array(v);
};
const field = (r: unknown, k: 'shared' | 'sig' | 'pt'): Uint8Array => {
  const v = (r as Record<string, unknown> | null)?.[k];
  if (!(v instanceof Uint8Array)) throw new VaultKeysError('vault.bad_result');
  return v;
};
const msgOk = (m: unknown): Uint8Array => {
  if (!(m instanceof Uint8Array) || m.length > CRYPTO_MSG_MAX) throw new VaultKeysError('vault.bad_params');
  return m;
};

export async function vaultDesktopKeys(control: VaultControl): Promise<VaultDesktopKeys> {
  const pk = (await control('crypto.publicKeys')) as Partial<VaultPublicKeys> | null;
  if (!pk || typeof pk !== 'object') throw new VaultKeysError('vault.bad_result');
  const noisePub = bytes32(pk.noiseStatic);
  const vdPub = bytes32(pk.vd);
  const aikPub = bytes32(pk.aik);
  const kvPub = bytes32(pk.kv);
  const qdPub = bytes32(pk.qd);
  return {
    noise: {
      publicKey: noisePub,
      async dh(remotePub, ctx) {
        if (!NOISE_CTX.includes(ctx) || !(remotePub instanceof Uint8Array) || remotePub.length !== 32) throw new VaultKeysError('vault.bad_params');
        const shared = field(await control('crypto.noiseDH', { remotePub, ctx }), 'shared');
        if (shared.length !== 32) throw new VaultKeysError('vault.bad_result');
        return shared;
      },
    },
    vd: {
      publicKey: vdPub,
      async sign(purpose: VdPurpose, msg) {
        if (!VD_PURPOSES.includes(purpose)) throw new VaultKeysError('purpose_not_allowed');
        const sig = field(await control('crypto.signVd', { purpose, msg: msgOk(msg) }), 'sig');
        if (sig.length !== 64) throw new VaultKeysError('vault.bad_result');
        return sig;
      },
    },
    aik: {
      publicKey: aikPub,
      async sign(purpose: AikPurpose, msg) {
        if (!AIK_PURPOSES.includes(purpose)) throw new VaultKeysError('purpose_not_allowed');
        const sig = field(await control('crypto.signAik', { purpose, msg: msgOk(msg) }), 'sig');
        if (sig.length !== 64) throw new VaultKeysError('vault.bad_result');
        return sig;
      },
    },
    kvPublic: () => kvPub.slice(),
    qdPublic: qdPub,
    async hpkeOpen(r) {
      if (!(r.info instanceof Uint8Array) || new TextDecoder().decode(r.info) !== HPKE_INFO) throw new VaultKeysError('vault.bad_params');
      return field(await control('crypto.hpkeOpen', { enc: r.enc, ct: msgOk(r.ct), info: HPKE_INFO, aad: r.aad }), 'pt');
    },
  };
}

vaultDesktopKeys satisfies VaultKeysFactory;
