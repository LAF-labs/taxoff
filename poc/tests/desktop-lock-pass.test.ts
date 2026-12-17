import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LockHost, PASS_SHARE_RETRY_MS, type UnlockCloud } from '../apps/desktop/src/lock-host.ts';
import { hpkeSealBase } from '../packages/vault/src/crypto/ops.ts';
import { MemoryItemStore, MemoryWrapper } from '../packages/vault/src/keychain/backend.ts';
import { HumanSecretVault } from '../packages/vault/src/keychain/human.ts';
import { LockControl } from '../packages/vault/src/keychain/lock-control.ts';
import { UNLOCK_PASS_SEAL_INFO, unlockPassSealAad } from '../packages/vault/src/keychain/lockkey.ts';

const PC = 'pc-device-1';
const PIN = '123456';
const log = { event() {} };
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const settle = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};

type Outcome = 'ok' | 'lost_request' | 'lost_ack';
type Plan = Partial<Record<'delete' | 'put', Outcome[]>>;

/** 계정 서버가 가진 이 PC의 조각. 요청마다 닿음, 요청이 사라짐, 닿았는데 답이 사라짐 가운데 하나다. */
function server() {
  const st = { sp: null as string | null, plan: {} as Plan, calls: [] as string[], holdPut: false, held: null as null | (() => void) };
  const step = async (name: 'delete' | 'put', apply: () => void) => {
    st.calls.push(name);
    const o = st.plan[name]?.shift() ?? 'ok';
    if (o !== 'lost_request') apply();
    if (name === 'put' && st.holdPut) {
      st.holdPut = false;
      await new Promise<void>((r) => (st.held = r));
    }
    if (o !== 'ok') throw Object.assign(new Error(o), { code: 'net.offline' });
  };
  const cloud = (): UnlockCloud => ({
    deviceId: PC,
    putPassShare: (sp) => step('put', () => void (st.sp = sp)),
    deletePassShare: () => step('delete', () => void (st.sp = null)),
    releasePass: async ({ Tx }) => {
      if (!st.sp) throw Object.assign(new Error('off'), { code: 'account.unlock_pass_off' });
      const tx = new Uint8Array(Buffer.from(Tx, 'base64'));
      const s = hpkeSealBase(tx, new TextEncoder().encode(UNLOCK_PASS_SEAL_INFO), unlockPassSealAad(PC, tx), new Uint8Array(Buffer.from(st.sp, 'base64')));
      return { enc: b64(s.enc), ct: b64(s.ct) };
    },
  });
  return { st, cloud };
}

async function pc(items: MemoryItemStore, wrapper: MemoryWrapper, cloud: UnlockCloud, clock: { t: number }) {
  const now = () => clock.t;
  const v = new HumanSecretVault({ backend: { items, wrapper }, log, now });
  v.lock.reportIdle(0);
  await v.ready();
  const control = new LockControl({ human: v, log, emit: () => {}, now });
  const steps: string[] = [];
  let win: { mode: string } | null = null;
  const host = new LockHost({
    control: (m, p) => control.handle(m, p ?? {}),
    cloud: () => cloud,
    push: () => {},
    pinWindow: (w) => void (win = w),
    log: (_n, d) => void steps.push(`${String(d?.step)}:${String(d?.result)}`),
    now,
  });
  return { v, host, steps, window: () => win };
}

/** 가입을 마친 PC: 계정 기기 번호에 묶이고 PIN이 있으며 열려 있다. PASS 사본은 아직 없다. */
async function signedUp(cloud: UnlockCloud) {
  const items = new MemoryItemStore();
  const wrapper = new MemoryWrapper();
  const clock = { t: 1_000_000 };
  const p = await pc(items, wrapper, cloud, clock);
  await p.host.identity(PC);
  await p.v.lk.setPin(PIN);
  const use = (ms: number) => {
    for (let t = 0; t < ms; t += 60_000) {
      clock.t += 60_000;
      p.v.lock.reportIdle(0);
    }
  };
  return { ...p, items, wrapper, use };
}

/** 이 PC 장부를 그대로 복사한 PC에서 PIN을 잊었다고 하고 PASS로 열어 본다(서버도 복사해 원래 시험은 그대로 둔다). */
async function passOpens(items: MemoryItemStore, wrapper: MemoryWrapper, sp: string | null): Promise<boolean> {
  const copy = new MemoryItemStore();
  for (const [k, v] of items.items) copy.items.set(k, Uint8Array.from(v));
  const s = server();
  s.st.sp = sp;
  const p = await pc(copy, wrapper, s.cloud(), { t: 2_000_000 });
  await p.host.refresh();
  assert.equal(p.host.locked, true);
  const opened = await p.host.openByPass('pass-session');
  if (opened) assert.equal(p.window()?.mode, 'pin_create', 'PASS로 열면 지금 PIN 없이 새 PIN을 만든다');
  return opened;
}

describe('PASS 사본 맡기기(ADR-080 결정 5): 서버가 조각을 가지고 있으면 PASS로 열린다', () => {
  it('받았다는 답을 못 받은 조각이 서버에 남은 채 다시 맡기다 요청이 사라져도 PASS로 연다', async () => {
    const s = server();
    const p = await signedUp(s.cloud());
    s.st.plan = { put: ['lost_ack'] };
    await p.host.refresh();
    await settle();
    assert.ok(s.st.sp);
    assert.equal(await passOpens(p.items, p.wrapper, s.st.sp), true);

    for (const plan of [{ put: ['lost_request'] }, { delete: ['lost_request'] }, { delete: ['lost_ack'] }, { put: ['lost_ack'] }, {}] as Plan[]) {
      const label = JSON.stringify(plan);
      p.use(PASS_SHARE_RETRY_MS);
      s.st.plan = structuredClone(plan);
      await p.host.refresh();
      await settle();
      if (s.st.sp) assert.equal(await passOpens(p.items, p.wrapper, s.st.sp), true, `다시 맡기기 ${label} 뒤`);
    }
    assert.equal((await p.v.lk.state()).pass, true);
    assert.ok(p.steps.includes('clear:net.offline'));
  });

  it('처음 맡기는 답을 기다리는 사이 PASS로 열어 새 조각을 만들었으면, 늦게 온 답은 새 조각의 사본을 쓰던 사본으로 바꾸지 않는다', async () => {
    const s = server();
    const p = await signedUp(s.cloud());
    s.st.holdPut = true;
    await p.host.refresh();
    await settle();
    const first = s.st.sp;
    assert.ok(first);
    p.v.lock.lockNow();
    await p.host.refresh();
    const opened = p.host.openByPass('pass-session');
    await settle();
    s.st.plan = { put: ['lost_request'] };
    s.st.held?.();
    assert.equal(await opened, true);
    assert.equal(s.st.sp, first, '새 조각은 서버에 닿지 않았다');
    assert.equal(await passOpens(p.items, p.wrapper, s.st.sp), true);
    assert.ok(p.steps.includes('share:stale'));
  });
});
