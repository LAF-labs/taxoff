import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LockHost, type LockView } from '../apps/desktop/src/lock-host.ts';
import { MemoryItemStore, MemoryWrapper } from '../packages/vault/src/keychain/backend.ts';
import { HumanSecretVault } from '../packages/vault/src/keychain/human.ts';
import { LockControl } from '../packages/vault/src/keychain/lock-control.ts';

const OLD = '123456';
const NEW = '654321';
const log = { event() {} };
const settle = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};

async function pc(items = new MemoryItemStore(), wrapper = new MemoryWrapper(), clock = { t: 1_000_000 }) {
  const now = () => clock.t;
  const v = new HumanSecretVault({ backend: { items, wrapper }, log, now });
  v.lock.reportIdle(0);
  await v.ready();
  let win: { mode: 'pin_enter' | 'pin_create'; reqId: string } | null = null;
  const seen = { changed: 0, views: [] as LockView[] };
  const control: LockControl = new LockControl({
    human: v,
    log,
    now,
    emit: (name, data) => {
      if (name === 'vault.state') void host.onVaultState();
      if (name === 'lock.pin') void host.onPinEvent(data as never);
    },
  });
  const host: LockHost = new LockHost({
    control: (m, p) => control.handle(m, p ?? {}),
    cloud: () => null,
    push: (view) => void seen.views.push(view),
    pinWindow: (w) => void (win = w),
    pinChanged: () => void seen.changed++,
    log: () => {},
    now,
  });
  const type = async (method: string, params: Record<string, string>) => {
    assert.ok(win, '금고 창이 떠 있어야 한다');
    let out: unknown;
    await control.onWindow({ postMessage: (m: { result?: unknown; error?: string }) => void (out = m.result ?? m.error) } as never, win, { t: 'rpc', id: 1, method, params } as never);
    await settle();
    return out;
  };
  const opensWith = async (pin: string) => {
    const copy = new MemoryItemStore();
    for (const [k, val] of items.items) copy.items.set(k, Uint8Array.from(val));
    const other = new HumanSecretVault({ backend: { items: copy, wrapper }, log, now });
    await other.ready();
    return (await other.lk.unlockPin(pin)).ok;
  };
  return { v, host, seen, type, opensWith, clock, items, wrapper, window: () => win };
}

async function withPin() {
  const p = await pc();
  await p.v.lk.setPin(OLD);
  await p.host.refresh();
  assert.equal(p.host.locked, false);
  return p;
}

describe('설정에서 PIN 바꾸기', () => {
  it('지금 PIN을 맞힌 뒤에만 새 PIN 칸이 뜨고, 두 번 넣으면 새 PIN으로만 열린다', async () => {
    const p = await withPin();
    await p.host.startChange();
    assert.deepEqual([p.host.view().change, p.host.view().locked, p.host.view().step, p.window()?.mode], [true, true, 'pin', 'pin_enter']);

    assert.deepEqual(await p.type('pin.enter', { pin: '000000' }), { ok: false, reason: 'wrong', pinLeft: 4 });
    assert.deepEqual([p.host.view().step, p.host.view().pinLeft, p.window()?.mode], ['pin', 4, 'pin_enter']);

    assert.deepEqual(await p.type('pin.enter', { pin: OLD }), { ok: true });
    assert.deepEqual([p.host.view().step, p.host.view().change, p.window()?.mode], ['repin', true, 'pin_create']);

    await p.type('pin.again', {});
    assert.equal(p.host.view().pinStage, 'again');
    assert.deepEqual(await p.type('pin.create', { pin: NEW, again: NEW }), { ok: true });
    assert.deepEqual([p.host.view().change, p.host.view().locked, p.seen.changed, p.window()], [false, false, 1, null]);
    assert.equal(await p.opensWith(NEW), true);
    assert.equal(await p.opensWith(OLD), false);
  });

  it('번호 바꾸기는 지금 PIN을 맞힌 뒤에만 이어지고 PIN은 그대로다', async () => {
    const p = await withPin();
    let went = 0;
    await p.host.startChange(() => void went++);
    await p.type('pin.enter', { pin: '000000' });
    assert.equal(went, 0);
    await p.type('pin.enter', { pin: OLD });
    assert.deepEqual([went, p.host.view().change, p.host.view().locked, p.window(), p.seen.changed], [1, false, false, null, 0]);
    await p.host.startChange(() => void went++);
    p.host.cancelChange();
    await p.host.startChange();
    await p.type('pin.enter', { pin: OLD });
    assert.deepEqual([went, p.host.view().step], [1, 'repin']);
    p.host.cancelChange();
    assert.equal(await p.opensWith(OLD), true);
  });

  it('취소하면 어느 단계에서든 설정으로 돌아가고 PIN은 그대로다', async () => {
    const p = await withPin();
    await p.host.startChange();
    p.host.cancelChange();
    assert.deepEqual([p.host.view().change, p.host.view().locked, p.window()], [false, false, null]);

    await p.host.startChange();
    await p.type('pin.enter', { pin: OLD });
    await p.type('pin.again', {});
    p.host.cancelChange();
    assert.deepEqual([p.host.view().change, p.host.view().locked, p.host.view().step, p.window(), p.seen.changed], [false, false, 'start', null, 0]);
    assert.equal(await p.opensWith(OLD), true);
  });

  it('지금 PIN을 5번 틀리면 금고를 잠그고 PASS로만 열게 한다', async () => {
    const p = await withPin();
    await p.host.startChange();
    for (let i = 0; i < 5; i++) {
      if (!p.window()) await p.host.openPin();
      await p.type('pin.enter', { pin: '000000' });
    }
    const v = p.host.view();
    assert.deepEqual([v.change, v.locked, v.step], [false, true, 'blocked']);
    assert.equal(p.v.lock.check().open, false);
  });

  it('PIN이 있으면 열려 있어도 지금 PIN을 맞히기 전에는 새 PIN 칸이 뜨지 않고, 잠금을 풀려고 맞힌 PIN으로도 안 된다', async () => {
    const p = await withPin();
    assert.equal(await p.host.createPin(), false);
    assert.equal(p.window(), null);
    await p.host.lockNow();
    await p.host.openPin();
    assert.deepEqual(await p.type('pin.enter', { pin: OLD }), { ok: true });
    assert.equal(p.host.locked, false);
    assert.equal(await p.host.createPin(), false);
    assert.notEqual(p.window()?.mode, 'pin_create');
    assert.equal(await p.opensWith(OLD), true);
  });

  it('PIN이 없는 PC(가입)는 바로 새 PIN을 만든다', async () => {
    const p = await pc();
    await p.host.refresh();
    assert.equal(await p.host.createPin(), true);
    assert.equal(p.window()?.mode, 'pin_create');
    assert.deepEqual(await p.type('pin.create', { pin: NEW, again: NEW }), { ok: true });
    assert.equal(await p.opensWith(NEW), true);
  });

  it('잠겨 있거나 PIN이 없으면 시작하지 않는다', async () => {
    const none = await pc();
    await none.host.refresh();
    await none.host.startChange();
    assert.equal(none.host.view().change, false);

    const p = await withPin();
    await p.host.lockNow();
    await p.host.startChange();
    assert.deepEqual([p.host.view().change, p.host.view().step], [false, 'start']);
  });
});

describe('자동 잠금 시간', () => {
  it('고른 분만큼 안 쓰면 잠기고, 앱을 다시 켜도 고른 값이 남는다', async () => {
    const p = await withPin();
    assert.equal(p.host.view().idleMin, 15);
    await p.host.setIdleMin(5);
    assert.equal(p.host.view().idleMin, 5);
    assert.equal(p.v.lock.reportIdle(299).open, true);
    assert.equal(p.v.lock.reportIdle(300).open, false);

    const again = await pc(p.items, p.wrapper, p.clock);
    await again.host.refresh();
    assert.equal(again.host.view().idleMin, 5);
    assert.equal((await again.v.lk.unlockPin(OLD)).ok, true);
    await again.v.opened({ ok: true, via: 'pin', scope: 'screen' });
    assert.equal(again.v.lock.reportIdle(299).open, true);
    assert.equal(again.v.lock.reportIdle(300).open, false);
  });

  it('보기에 없는 값과 잠긴 동안의 바꿈은 받지 않는다', async () => {
    const p = await withPin();
    await assert.rejects(p.host.setIdleMin(0), /bad_params/);
    await assert.rejects(p.host.setIdleMin(600), /bad_params/);
    await p.host.lockNow();
    await p.host.setIdleMin(60);
    assert.equal(p.host.view().idleMin, 15);
  });
});
