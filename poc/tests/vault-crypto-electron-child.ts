import assert from 'node:assert/strict';
import { FileEventLog } from '@sax/platform';
import { constants as cc, generateKeyPairSync, publicEncrypt } from 'node:crypto';
import { codefPublicKey, hpkeOpenBase, hpkeSealBase, MemoryKeyStore, VaultCrypto, x25519FromSeed } from '@sax/vault';

assert.ok(process.versions.electron, 'Electron 런타임이 아니다');
const utf8 = (s: string) => new TextEncoder().encode(s);
const pc = () => new VaultCrypto({ keyStore: new MemoryKeyStore(), log: new FileEventLog(null, 'vault') });

const r = x25519FromSeed(new Uint8Array(32).fill(3));
const sealed = hpkeSealBase(r.pub, utf8('info'), utf8('aad'), utf8('TEST-PT'));
assert.deepEqual(hpkeOpenBase(r.priv, r.pub, sealed.enc, utf8('info'), utf8('aad'), sealed.ct), utf8('TEST-PT'));

const oldPc = pc();

const envAad = utf8('SAX-env-v1\u0001');
const q = hpkeSealBase((await oldPc.publicKeys()).qd, utf8('SAX-env-v1'), envAad, utf8('QUEUED'));
assert.deepEqual(await oldPc.hpkeOpen({ enc: q.enc, ct: q.ct, info: 'SAX-env-v1', aad: envAad }), utf8('QUEUED'));

assert.equal((await oldPc.noiseDH({ remotePub: r.pub, ctx: 'SAX-session-v1' })).length, 32);
assert.equal((await oldPc.signVd({ purpose: 'SAX-dpop-v1', msg: utf8('x') })).length, 64);
assert.equal((await oldPc.signAik({ purpose: 'SAX-acct-op-v1', msg: utf8('x') })).length, 64);

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const spki = rsa.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const codefKey = codefPublicKey(spki);
assert.ok(codefKey, 'CODEF 공개키(DER SPKI)를 읽지 못했다');
assert.ok(codefPublicKey(rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString()), 'CODEF 공개키(PEM)를 읽지 못했다');
assert.equal(publicEncrypt({ key: codefKey, padding: cc.RSA_PKCS1_PADDING }, utf8('TEST-PW')).length, 256);

process.stdout.write(`vault-crypto-electron ok ${process.versions.electron}\n`);
