import { X509Certificate } from 'node:crypto';
import { equal, fromB64, pxAttestChallenge } from '@sax/remote';

/** https://android.googleapis.com/attestation/root 의 RSA·P-384 루트 공개키(SPKI). */
export const ATTEST_ROOTS: readonly string[] = [
  'MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAr7bHgiuxpwHsK7Qui8xUFmOr75gvMsd/dTEDDJdSSxtf6An7xyqpRR90PL2abxM1dEqlXnf2tqw1Ne4Xwl5jlRfdnJLmN0pTy/4lj4/7tv0Sk3iiKkypnEUtR6WfMgH0QZfKHM1+di+y9TFRtv6y//0rb+T+W8a9nsNL/ggjnar86461qO0rOs2cXjp3kOG1FEJ5MVmFmBGtnrKpa73XpXyTqRxB/M0n1n/W9nGqC4FSYa04T6N5RIZGBN2z2MT5IKGbFlbC8UrW0DxW7AYImQQcHtGl/m00QLVWutHQoVJYnFPlXTcHYvASLu+RhhsbDmxMgJJ0mcDpvsC4PjvB+TxywElgS70vE0XmLD+OJtvsBslHZvPBKCOdT0MS+tgSOIfga+z1Z1g7+DVagf7quvmag8jfPioyKvxnK/EgsTUVi2ghzq8wm27ud/mIM7AY2qEORR8Go3TVB4HzWQgpZrt3i5MIlCaY504LzSRiigHCzAPlHws+W0rB5N+er5/2pJKnfBSDiCiFAVtCLOZ7gLiMm0jhO2B6tUXHI/+MRPjy02i59lINMRRev56GKtcd9qO/0kUJWdZTdA2XoS82ixPvZtXQpUpuL12ab+9EaDK8Z4RHJYYfCT3Q5vNAXaiWQ+8PTWm2QgBR/bkwSWc+NpUFgNPN9PvQi8WEg5UmAGMCAwEAAQ==',
  'MHYwEAYHKoZIzj0CAQYFK4EEACIDYgAEI9ojcU7fPlsFCjxy6IRqzgeOoK0b+YsV9FPQywiyw8EQRTkJ9u3qwfnI4DGoSLlBqClTXJfgfCcZvs60FikNMHnu4fkRzObfgDkU2KNXezT9/RQ+XvNslxPHrHCowhGr',
];

const KEY_DESCRIPTION_OID = '2b06010401d679020111';
const VM_KEY_OID = '2b06010401d67902011d01';
const TEE = 1;
const PURPOSE_SIGN_ONLY = '3103020102';
const ALGORITHM_EC = 3;
const ORIGIN_GENERATED = 0;
const AUTH_BIOMETRIC_ONLY = 2;
const BOOT_VERIFIED = 0;
const TAG = { purpose: 1, algorithm: 2, noAuthRequired: 503, userAuthType: 504, authTimeout: 505, origin: 702, rootOfTrust: 704 } as const;

export type PxAttestFault = 'attest_malformed' | 'attest_chain' | 'attest_key' | 'attest_challenge' | 'attest_level' | 'attest_policy' | 'attest_boot';

interface Tlv {
  tag: number;
  body: Uint8Array;
}

function tlvs(b: Uint8Array): Tlv[] {
  const out: Tlv[] = [];
  let p = 0;
  const byte = (): number => {
    if (p >= b.length) throw new Error('der: truncated');
    return b[p++]!;
  };
  const base128 = (first: number): number => {
    let n = 0;
    for (let x = first; ; x = byte()) {
      n = n * 128 + (x & 0x7f);
      if (n > 0xffff) throw new Error('der: tag too large');
      if (!(x & 0x80)) return n;
    }
  };
  while (p < b.length) {
    const first = byte();
    const tag = (first & 0x1f) === 0x1f ? base128(byte()) : first & 0x1f;
    let len = byte();
    if (len & 0x80) {
      const n = len & 0x7f;
      if (n < 1 || n > 3) throw new Error('der: bad length');
      len = 0;
      for (let i = 0; i < n; i++) len = len * 256 + byte();
    }
    if (p + len > b.length) throw new Error('der: truncated');
    out.push({ tag, body: b.subarray(p, p + len) });
    p += len;
  }
  return out;
}

const only = (b: Uint8Array): Tlv => {
  const all = tlvs(b);
  if (all.length !== 1) throw new Error('der: expected one value');
  return all[0]!;
};
const uint = (b: Uint8Array): number => {
  if (b.length < 1 || b.length > 6) throw new Error('der: bad integer');
  return b.reduce((n, x) => n * 256 + x, 0);
};

function extension(cert: X509Certificate, oid: string): Uint8Array | null {
  const tbs = tlvs(tlvs(only(cert.raw).body)[0]!.body);
  const extensions = tbs.at(-1);
  if (extensions?.tag !== 3) return null;
  for (const e of tlvs(only(extensions.body).body)) {
    const parts = tlvs(e.body);
    if (Buffer.from(parts[0]!.body).toString('hex') === oid) return parts.at(-1)!.body;
  }
  return null;
}

const samePub = (cert: X509Certificate, pub: Uint8Array): boolean => {
  const k = cert.publicKey.export({ format: 'jwk' });
  return k.crv === 'P-256' && equal(Buffer.concat([Buffer.of(4), Buffer.from(k.x!, 'base64url'), Buffer.from(k.y!, 'base64url')]), pub);
};

const spki = (cert: X509Certificate): string => cert.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');

function fault(chain: readonly string[], pub: Uint8Array, deviceId: string): PxAttestFault | null {
  const certs = chain.map((c) => new X509Certificate(fromB64(c)));
  const [leaf, ...issuers] = certs;
  if (!leaf || !issuers.length) return 'attest_chain';
  if (!issuers.every((issuer, i) => certs[i]!.verify(issuer.publicKey))) return 'attest_chain';
  if (!ATTEST_ROOTS.includes(spki(issuers.at(-1)!))) return 'attest_chain';
  const described = extension(leaf, KEY_DESCRIPTION_OID);
  if (!described || issuers.some((c) => extension(c, KEY_DESCRIPTION_OID) || extension(c, VM_KEY_OID))) return 'attest_chain';
  if (!samePub(leaf, pub)) return 'attest_key';

  const [, attestLevel, , keyLevel, challenge, , software, hardware] = tlvs(only(described).body).map((x) => x.body);
  if (!attestLevel || !keyLevel || !challenge || !software || !hardware) return 'attest_malformed';
  if (!equal(challenge, pxAttestChallenge(deviceId))) return 'attest_challenge';
  if (uint(attestLevel) !== TEE || uint(keyLevel) !== TEE) return 'attest_level';

  const hw = new Map(tlvs(hardware).map((x) => [x.tag, x.body]));
  const isInt = (tag: number, want: number): boolean => {
    const v = hw.get(tag);
    return !!v && uint(only(v).body) === want;
  };
  const signOnly = Buffer.from(hw.get(TAG.purpose) ?? []).toString('hex') === PURPOSE_SIGN_ONLY;
  const loose = [...tlvs(software), ...tlvs(hardware)].some((x) => x.tag === TAG.noAuthRequired || x.tag === TAG.authTimeout);
  if (loose || !signOnly || !isInt(TAG.algorithm, ALGORITHM_EC) || !isInt(TAG.origin, ORIGIN_GENERATED) || !isInt(TAG.userAuthType, AUTH_BIOMETRIC_ONLY)) return 'attest_policy';

  const root = hw.get(TAG.rootOfTrust);
  const [, locked, boot] = root ? tlvs(only(root).body).map((x) => x.body) : [];
  if (!locked || !boot || uint(locked) === 0 || uint(boot) !== BOOT_VERIFIED) return 'attest_boot';
  return null;
}

/** Android 승인 키의 Key Attestation 체인을 본다(ADR-107). 받을 수 있으면 null. */
export function pxAttestFault(chain: readonly string[], pub: Uint8Array, deviceId: string): PxAttestFault | null {
  try {
    return fault(chain, pub, deviceId);
  } catch {
    return 'attest_malformed';
  }
}
