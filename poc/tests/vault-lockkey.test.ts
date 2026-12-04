import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import { LockKeyStore, MemoryItemStore, MemoryWrapper, MockHello, UnavailableHello, p256HpkeOpenWithZ, p256HpkeSeal, type KeychainBackend } from '@sax/vault';

const log = { event() {} };
const enc = new TextEncoder();
const PC = 'pc-device-1';

function setup(opts: { hello?: boolean; wrapper?: MemoryWrapper; items?: MemoryItemStore } = {}) {
  let t = 1_000_000;
  const items = opts.items ?? new MemoryItemStore();
  const hello = opts.hello ? new MockHello() : new UnavailableHello();
  const backend: KeychainBackend = { items, wrapper: opts.wrapper ?? new MemoryWrapper(), hello };
  const aik = new Uint8Array(randomBytes(32));
  const s = new LockKeyStore({ backend, log, now: () => t });
  const create = async () => {
    await s.create();
    await s.setIdentity(PC, aik);
  };
  return { s, create, items, hello, backend, aik, tick: (ms: number) => (t += ms) };
}

describe('P-256 봉인(폰 사본)', () => {
  it('받는 쪽이 돌려준 Z로 열리고, 다른 AAD나 다른 Z로는 안 열린다', () => {
    const ux = createECDH('prime256v1');
    const pub = new Uint8Array(ux.generateKeys());
    const pt = new Uint8Array(randomBytes(32));
    const info = enc.encode('i');
    const { enc: e, ct } = p256HpkeSeal(pub, info, enc.encode('a'), pt);
    const z = new Uint8Array(ux.computeSecret(e));
    assert.deepEqual(p256HpkeOpenWithZ(z, pub, e, info, enc.encode('a'), ct), pt);
    assert.throws(() => p256HpkeOpenWithZ(z, pub, e, info, enc.encode('b'), ct), /open_failed/);
    assert.throws(() => p256HpkeOpenWithZ(new Uint8Array(32).fill(7), pub, e, info, enc.encode('a'), ct), /open_failed/);
  });

  it('곡선 위에 없는 공개키는 거부한다', () => {
    const bad = new Uint8Array(65).fill(1);
    bad[0] = 4;
    assert.throws(() => p256HpkeSeal(bad, enc.encode('i'), enc.encode('a'), new Uint8Array(32)), /bad_point/);
  });
});

describe('잠금 열쇠(LockKeyStore)', () => {
  it('사본이 하나도 없으면 잠그지 않는다', async () => {
    const { s, create } = setup();
    await create();
    assert.equal(await s.lock(), false);
    assert.equal(s.isOpen, true);
  });

  it('이 PC 생체인식으로 열고, 취소하면 잠긴 그대로다', async () => {
    const { s, create, hello } = setup({ hello: true });
    await create();
    await s.setLocal(true);
    await s.lock();
    (hello as MockHello).next = 'cancel';
    assert.deepEqual(await s.unlockLocal({ task: '', portal: '' }), { ok: false, reason: 'cancelled' });
    (hello as MockHello).next = 'approve';
    assert.deepEqual(await s.unlockLocal({ task: '', portal: '' }), { ok: true, via: 'local', scope: 'screen' });
  });

  it('생체인식이 없는 PC에는 이 PC 사본을 만들지 않는다', async () => {
    const { s, create } = setup();
    await create();
    await assert.rejects(s.setLocal(true), /hello_unavailable/);
    assert.equal((await s.state()).local, false);
  });
});

describe('잠금 열쇠: 이 PC 생체인식 끄기', () => {
  it('이 PC 생체인식을 끄면 다시 만들지 않는다', async () => {
    const { s, create } = setup({ hello: true });
    await create();
    assert.equal(await s.ensureLocal(), true);
    await s.setLocal(false);
    assert.equal(await s.ensureLocal(), false);
    assert.deepEqual([(await s.state()).local, (await s.state()).localOff], [false, true]);
  });
});
