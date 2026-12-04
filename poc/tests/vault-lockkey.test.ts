import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LockKeyStore, MemoryItemStore, MemoryWrapper, type KeychainBackend } from '@sax/vault';

const log = { event() {} };
const PC = 'pc-device-1';

function setup(opts: { wrapper?: MemoryWrapper; items?: MemoryItemStore } = {}) {
  let t = 1_000_000;
  const items = opts.items ?? new MemoryItemStore();
  const backend: KeychainBackend = { items, wrapper: opts.wrapper ?? new MemoryWrapper() };
  const s = new LockKeyStore({ backend, log, now: () => t });
  const create = async () => {
    await s.create();
    await s.setIdentity(PC);
  };
  return { s, create, items, backend, tick: (ms: number) => (t += ms) };
}

describe('잠금 열쇠(LockKeyStore)', () => {
  it('사본이 하나도 없으면 잠그지 않는다', async () => {
    const { s, create } = setup();
    await create();
    assert.equal(await s.lock(), false);
    assert.equal(s.isOpen, true);
  });

  it('PIN으로 열고, 틀리면 잠긴 그대로다', async () => {
    const { s, create } = setup();
    await create();
    await s.setPin('123456');
    assert.equal(await s.lock(), true);
    assert.deepEqual(await s.unlockPin('000000'), { ok: false, reason: 'wrong', pinLeft: 4 });
    assert.equal(s.isOpen, false);
    assert.deepEqual(await s.unlockPin('123456'), { ok: true, via: 'pin', scope: 'screen' });
  });

  it('PIN을 두다 꺼져 첫 사본이 남아도, PIN으로 연 뒤에는 지운다', async () => {
    const { s, create, items } = setup();
    await create();
    const device = items.items.get('lk/device');
    assert.ok(device);
    await s.setPin('123456');
    await items.set('lk/device', device);
    await s.lock();
    assert.equal((await s.unlockPin('123456')).ok, true);
    await s.ensureDevice();
    assert.equal(items.items.has('lk/device'), false);
  });

  it('예전 판의 생체인식 사본은 처음 열 때 지운다', async () => {
    const { s, create, items } = setup();
    await create();
    await items.set('lk/local', new Uint8Array(8));
    await s.dropRetired();
    assert.equal(items.items.has('lk/local'), false);
  });
});
