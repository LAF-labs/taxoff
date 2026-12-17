import { randomBytes } from 'node:crypto';
import type { EventLog, PortLike } from '@sax/platform';
import type { InboundMessage, LockWindowBind } from '../protocol.ts';
import type { HumanSecretVault } from './human.ts';
import { PIN_RE, type UnlockResult } from './lockkey.ts';
import { IDLE_LOCK_MINUTES, VAULT_IDLE_LOCK_SEC } from './session.ts';

/**
 * 잠금 화면과 설정 > 잠금이 부르는 control 메서드(lock.*)와 PIN 금고 창(ADR-080 결정 2, 3, 5).
 * 바이너리 값은 base64로 오간다. 사람 비밀(LK, PIN)은 control로 나가지 않는다. Sp는 서버에 맡기는 조각이라 main이 올린다.
 */

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const PIN_WINDOW_TTL_MS = 600_000;

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
function bytes(v: unknown, min: number, max: number): Uint8Array {
  if (typeof v !== 'string' || !B64.test(v)) throw new Error('bad_params');
  const b = new Uint8Array(Buffer.from(v, 'base64'));
  if (b.length < min || b.length > max) throw new Error('bad_params');
  return b;
}
const id = (v: unknown): string => {
  if (typeof v !== 'string' || !ID_RE.test(v)) throw new Error('bad_params');
  return v;
};

export interface LockControlOptions {
  human: HumanSecretVault;
  log: EventLog;
  emit: (name: 'vault.state' | 'lock.pin', data: Record<string, unknown>) => void;
  now?: () => number;
}

export class LockControl {
  private readonly o: LockControlOptions;
  private readonly now: () => number;
  private pin: { reqId: string; mode: 'pin_enter' | 'pin_create'; at: number } | null = null;
  /** 이 시각까지 새 PIN을 받는다. PASS로 열었거나, 열린 채로 지금 PIN을 맞혔을 때 정한다. */
  private pinCreateUntil = 0;

  constructor(o: LockControlOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
  }

  private get lk() {
    return this.o.human.lk;
  }

  /** 열렸으면 세션을 열고 main에 알린다. */
  private async settle(r: UnlockResult): Promise<UnlockResult> {
    await this.o.human.opened(r);
    if (r.ok) this.o.emit('vault.state', { open: true, scope: r.scope });
    return r;
  }

  private openScreen(): boolean {
    const v = this.o.human.lock.check();
    return v.open && v.scope === 'screen';
  }

  /** 새 PIN은 PIN이 아직 없을 때(가입), PASS로 연 뒤, 열린 채로 지금 PIN을 맞힌 뒤에만 받는다(ADR-080 결정 2). */
  private async mayCreatePin(): Promise<boolean> {
    return this.now() < this.pinCreateUntil || !(await this.lk.state()).pin;
  }

  async state(): Promise<Record<string, unknown>> {
    await this.o.human.ready();
    const s = await this.lk.state();
    const v = this.o.human.lock.check();
    return {
      ...s,
      open: v.open,
      scope: v.open ? v.scope : null,
      reason: v.open ? null : v.reason,
      idleMin: (await this.lk.idleMin()) ?? VAULT_IDLE_LOCK_SEC / 60,
    };
  }

  async handle(method: string, p: Record<string, unknown>): Promise<unknown> {
    await this.o.human.ready();
    switch (method) {
      case 'lock.state':
        return this.state();
      case 'lock.identity': {
        if (!this.lk.isOpen) return { result: 'needs_open' };
        return { result: await this.lk.setIdentity(id(p.deviceId)) };
      }
      case 'lock.now':
        this.pinCreateUntil = 0;
        return this.o.human.lock.lockNow();
      case 'lock.idleSet': {
        const min = IDLE_LOCK_MINUTES.find((m) => m === p.min);
        if (!min) throw new Error('bad_params');
        if (!this.openScreen()) return { ok: false, reason: 'needs_open' };
        await this.lk.setIdleMin(min);
        this.o.human.lock.setIdleLock(min * 60);
        return { ok: true };
      }
      case 'lock.pinArm': {
        if (p.mode !== 'enter' && p.mode !== 'create') throw new Error('bad_params');
        if (p.mode === 'create' && !this.openScreen()) return { ok: false, reason: 'needs_open' };
        if (p.mode === 'create' && !(await this.mayCreatePin())) return { ok: false, reason: 'needs_pin' };
        const reqId = randomBytes(16).toString('hex');
        this.pin = { reqId, mode: p.mode === 'create' ? 'pin_create' : 'pin_enter', at: this.now() };
        return { ok: true, reqId };
      }
      case 'lock.passShare': {
        if (!this.openScreen()) return { ok: false, reason: 'needs_open' };
        return { ok: true, sp: b64(await this.lk.preparePass()) };
      }
      case 'lock.passCommit':
        return { ok: await this.lk.commitPass(bytes(p.sp, 32, 32)) };
      case 'lock.passBegin':
        return { tx: b64(this.lk.passBegin()) };
      case 'lock.passOpen': {
        const r = await this.lk.unlockPassSealed(bytes(p.enc, 32, 32), bytes(p.ct, 48, 48));
        if (r.ok) this.pinCreateUntil = this.now() + PIN_WINDOW_TTL_MS;
        await this.settle(r);
        return r.ok ? { ok: true, scope: r.scope, nextShare: r.nextShare ? b64(r.nextShare) : null } : r;
      }
    }
    throw new Error('not_implemented');
  }

  hasWindow(b: LockWindowBind): boolean {
    const p = this.pin;
    return !!p && p.reqId === b.reqId && p.mode === b.mode && this.now() - p.at < PIN_WINDOW_TTL_MS;
  }

  /** PIN 금고 창 하나와 주고받는다. */
  async onWindow(port: PortLike, b: LockWindowBind, msg: InboundMessage): Promise<void> {
    if (msg?.t !== 'rpc') return;
    const reply = (result: unknown) => port.postMessage({ t: 'rpc', id: msg.id, result });
    const fail = (error: string) => port.postMessage({ t: 'rpc', id: msg.id, error });
    if (!this.hasWindow(b)) return fail('expired');
    try {
      return await this.onPinWindow(b, msg, reply, fail);
    } catch (e) {
      this.o.log.event('vault.pin_failed', { reason: e instanceof Error ? e.message.slice(0, 60) : 'unknown' });
      return fail('failed');
    }
  }

  private async onPinWindow(b: LockWindowBind, msg: Extract<InboundMessage, { t: 'rpc' }>, reply: (r: unknown) => void, fail: (e: string) => void): Promise<void> {
    const pin = typeof msg.params?.pin === 'string' ? msg.params.pin.slice(0, 16) : '';
    if (b.mode === 'pin_enter' && msg.method === 'pin.enter') {
      const verify = this.openScreen();
      const r = await this.settle(await this.lk.unlockPin(pin));
      if (r.ok && verify) this.pinCreateUntil = this.now() + PIN_WINDOW_TTL_MS;
      if (r.ok || r.reason === 'pin_blocked') this.pin = null;
      if (r.ok) this.o.emit('lock.pin', { reqId: b.reqId, ok: true });
      if (!r.ok && r.reason === 'pin_blocked') this.o.emit('vault.state', { open: false, pinBlocked: true });
      else if (!r.ok) this.o.emit('lock.pin', { reqId: b.reqId, left: r.pinLeft ?? 0 });
      return reply(r.ok ? { ok: true } : { ok: false, reason: r.reason, pinLeft: r.pinLeft ?? 0 });
    }
    if (b.mode === 'pin_create' && msg.method === 'pin.again') {
      this.o.emit('lock.pin', { reqId: b.reqId, stage: 'again' });
      return reply({ ok: true });
    }
    if (b.mode === 'pin_create' && msg.method === 'pin.create') {
      const again = typeof msg.params?.again === 'string' ? msg.params.again.slice(0, 16) : '';
      if (!PIN_RE.test(pin)) return reply({ ok: false, reason: 'bad_pin' });
      if (pin !== again) {
        this.o.emit('lock.pin', { reqId: b.reqId, stage: 'first', mismatch: true });
        return reply({ ok: false, reason: 'mismatch' });
      }
      if (!this.openScreen()) return reply({ ok: false, reason: 'needs_open' });
      if (!(await this.mayCreatePin())) return reply({ ok: false, reason: 'needs_pin' });
      await this.lk.setPin(pin);
      this.pinCreateUntil = 0;
      this.pin = null;
      this.o.emit('lock.pin', { reqId: b.reqId, set: true });
      return reply({ ok: true });
    }
    return fail('denied');
  }
}
