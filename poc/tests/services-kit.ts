import { generateKeyPairSync, randomBytes, randomUUID, type KeyObject } from 'node:crypto';
import { InternalAuth, MemoryNonceStore, athOf, b64u, ed25519RawPublic, jcs, makeDpop, signCtx, signInternalCall, type SigContext } from '../services/shared/src/index.ts';

export class Clock {
  t: number;
  constructor(t = Date.UTC(2026, 10, 10, 0, 0, 0)) {
    this.t = t;
  }
  now = (): number => this.t;
  advance(ms: number): void {
    this.t += ms;
  }
}

export const INTERNAL_KEY = randomBytes(32);
export const internalAuth = (now?: () => number) => new InternalAuth({ key: INTERNAL_KEY, nonces: new MemoryNonceStore(), now });
export const internalHeaders = (method: string, path: string, body?: unknown, now?: number) => ({ authorization: signInternalCall(INTERNAL_KEY, method, path, body === undefined ? '' : JSON.stringify(body), now) });

export const APP_INSTALL = Buffer.alloc(32, 7).toString('base64');

export const H = 3600_000;
export const D = 24 * H;

export interface EdKey {
  priv: KeyObject;
  raw: Buffer;
  b64: string;
}

export function edKey(): EdKey {
  const { privateKey } = generateKeyPairSync('ed25519');
  const raw = ed25519RawPublic(privateKey);
  return { priv: privateKey, raw, b64: raw.toString('base64') };
}

export const sigB64 = (ctx: SigContext, obj: unknown, k: EdKey): string => signCtx(ctx, obj, k.priv).toString('base64');

export interface Device {
  id: string;
  role: 'desktop' | 'mobile';
  S: EdKey;
  V: EdKey;
  registeredAt: number;
}

export function device(role: 'desktop' | 'mobile', registeredAt: number): Device {
  return { id: randomUUID(), role, S: edKey(), V: edKey(), registeredAt };
}

export function entry(aik: EdKey, d: Device, listVersion: number) {
  const e = { device_id: d.id, role: d.role, Sx: d.S.b64, Vx: d.V.b64, registered_at: d.registeredAt, list_version: listVersion };
  return { entry: e, aikSig: sigB64('SAX-devlist-v1', e, aik) };
}

export function revokeRec(aik: EdKey, id: string, at: number) {
  return { device_id: id, revoked_at: at, aikSig: sigB64('SAX-revoke-v1', { device_id: id, revoked_at: at }, aik) };
}

export function cert(aik: EdKey, d: Device, notAfter: number) {
  const c = { device_id: d.id, role: d.role, Sx: d.S.b64, Vx: d.V.b64, not_after: notAfter };
  return { cert: c, aikSig: sigB64('SAX-cert-v1', c, aik) };
}

export function acctOp(aik: EdKey, op: 'device.reactivate' | 'slot.rebind_rk', accountId: string, target: string, ts: number) {
  const o = { op, account_id: accountId, target, ts };
  return { op: o, aikSig: sigB64('SAX-acct-op-v1', o, aik) };
}

export function dpop(method: string, htu: string, tokenOrBound: string, k: EdKey, nowMs: number): string {
  return makeDpop({ htm: method, htu, iat: Math.floor(nowMs / 1000), jti: b64u(randomBytes(16)), ath: athOf(tokenOrBound) }, k.priv);
}

export interface Res {
  status: number;
  json: Record<string, unknown> & { error?: string };
  headers: Headers;
  text: string;
}

export function client(base: string) {
  return async function req(method: string, path: string, o: { body?: unknown; headers?: Record<string, string>; raw?: string } = {}): Promise<Res> {
    const headers: Record<string, string> = { ...(o.headers ?? {}) };
    let body: string | undefined;
    if (o.raw !== undefined) {
      body = o.raw;
      headers['content-type'] ??= 'application/json';
    } else if (o.body !== undefined) {
      body = JSON.stringify(o.body);
      headers['content-type'] = 'application/json';
    }
    const res = await fetch(base + path, { method, headers, body });
    const text = await res.text();
    let json: Record<string, unknown>;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      json = {};
    }
    return { status: res.status, json, headers: res.headers, text };
  };
}

export { jcs };
