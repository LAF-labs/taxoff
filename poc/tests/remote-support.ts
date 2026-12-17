import {
  DesktopPairing, MemoryRelay, MobilePairing, VD_PURPOSES, VM_PURPOSES, b64, ed25519Keygen, sha256Hash, softNoiseStatic,
  softSigner, toHex, uuid4, x25519Keygen, type DesktopKeys, type PhoneKeys,
} from '@sax/remote';

import { RemoteKillSwitch } from '../apps/desktop/src/remote-kill.ts';

export const RELAY = 'relay.sax.test';
export const TEST_ACCOUNT_ID = '0b6f8f9e-3c1d-4e2a-9b7c-5d4e3f2a1b0c';
export const DAY = 86_400_000;

export interface MockDesktop {
  keys: DesktopKeys;
  deviceId: string;
  accountId: string;
}

export async function mockDesktop(): Promise<MockDesktop> {
  const s = x25519Keygen();
  const vd = ed25519Keygen();
  const kv = x25519Keygen();
  const keys: DesktopKeys = {
    noise: softNoiseStatic(s.secretKey),
    vd: softSigner(vd.secretKey, VD_PURPOSES),
    kvPublic: () => kv.publicKey,
  };
  return { keys, deviceId: uuid4(), accountId: TEST_ACCOUNT_ID };
}

export interface MockPhone {
  keys: PhoneKeys;
  vm: ReturnType<typeof softSigner>;
}

export function mockPhone(name = '사장님 폰'): MockPhone {
  const s = x25519Keygen();
  const vm = ed25519Keygen();
  const km = x25519Keygen();
  return {
    keys: { noise: softNoiseStatic(s.secretKey), vmPub: vm.publicKey, kmPub: km.publicKey, deviceId: uuid4(), name, platform: 'ios' },
    vm: softSigner(vm.secretKey, VM_PURPOSES),
  };
}

export interface PairWorld {
  relay: MemoryRelay;
  desk: MockDesktop;
  phone: MockPhone;
  pc: DesktopPairing;
  mob: MobilePairing;
  enrolled: Enrolled[];
}

export interface Enrolled {
  deviceId: string;
  roomId: Uint8Array;
  phoneState: string;
}

export async function pairWorld(o: {
  relay?: MemoryRelay; desk?: MockDesktop; phone?: MockPhone; enrollFails?: boolean; now?: () => number; desktopName?: string;
} = {}): Promise<PairWorld> {
  const relay = o.relay ?? new MemoryRelay();
  relay.tokenHash = (t) => toHex(sha256Hash(t));
  const desk = o.desk ?? (await mockDesktop());
  const phone = o.phone ?? mockPhone();
  const enrolled: Enrolled[] = [];
  let mob: MobilePairing | null = null;
  const pc = new DesktopPairing({
    keys: desk.keys, deviceId: desk.deviceId, accountId: desk.accountId, relayHost: RELAY, now: o.now,
    enrollPhone: async (p) => {
      if (o.enrollFails) throw new Error('relay.room_unavailable');
      enrolled.push({ deviceId: p.deviceId, roomId: p.roomId, phoneState: mob?.state ?? 'none' });
    },
    registerMailbox: async (id, r, w) => relay.registerMailbox(id, toHex(sha256Hash(r)), toHex(sha256Hash(w))),
    desktopName: o.desktopName,
  });
  mob = new MobilePairing({
    keys: phone.keys, relayAllowlist: [RELAY], now: o.now,
    pairOkTimeoutMs: 5000,
  });
  return { relay, desk, phone, pc, mob, enrolled };
}

export async function pairOnce(w: PairWorld) {
  const { qr } = w.pc.offer();
  const pcLink = await w.relay.joinRoom(w.pc.roomId, 'desktop');
  const pcRun = w.pc.run(pcLink);
  if (!w.mob.scan(qr)) throw new Error(`scan failed: ${w.mob.failure}`);
  const phLink = await w.relay.joinRoom(w.mob.roomId, 'mobile');
  const phRun = w.mob.run(phLink);
  await pcRun;
  await until(() => w.mob.state === 'show_sas' || w.mob.state === 'failed');
  if (w.pc.state !== 'awaiting_sas') throw new Error(`pc state ${w.pc.state}`);
  const r = await w.pc.submitSas(w.mob.sas!);
  if (!r.ok) throw new Error('sas rejected');
  const m = await phRun;
  if (!m) throw new Error(`phone failed: ${w.mob.failure}`);
  return { pc: r.result, phone: m };
}

export async function until(f: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error('until: timeout');
    await new Promise((r) => setTimeout(r, 2));
  }
}

export const fakeJpeg = (n: number, seed = 7): Uint8Array => {
  const b = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    b[i] = x >>> 24;
  }
  b[0] = 0xff;
  b[1] = 0xd8;
  return b;
};

export const k32 = () => b64(new Uint8Array(32).map((_, i) => i + 1));

/** 서명 정책이 아무 폰 기능도 끄지 않은 PC. */
export const openKill = (): RemoteKillSwitch => new RemoteKillSwitch(async () => ({ minProtocolVersion: 0, disabledFeatures: [] }));
