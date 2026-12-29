import { randomBytes } from 'node:crypto';
import { softNoiseStatic, softSigner, VD_PURPOSES, x25519Public, type DesktopKeys } from '@sax/remote';
import type { AccountClient } from '../dist/remote-ports.js';

export function fakeAccount() {
  const calls: string[] = [];
  let enrolled: string | null = null;
  const fail = (code: string) => Object.assign(new Error(code), { code });
  const client: AccountClient = {
    startPass: async () => (calls.push('pass'), { passId: 'P'.repeat(43), url: 'about:blank', expiresInSec: 600, windowKey: 'a'.repeat(64) }),
    redeemPass: async () => (calls.push('redeem'), { session: 'sxs1.fake', accountId: '00000000-0000-4000-8000-000000000001', created: true }),
    putPassShare: async () => {},
    deletePassShare: async () => {},
    releasePass: async () => {
      throw fail('net.not_in_e2e');
    },
    logout: async () => void calls.push('logout'),
    enrollDesktop: async (_s, b) => {
      calls.push('enroll_pc');
      enrolled = b.deviceId;
    },
    deviceToken: async () => {
      throw fail('net.not_in_e2e');
    },
    enrollPhone: async () => {},
    billing: async () => ({ entitlement: { state: 'trial' as const, until: null }, subscription: null }),
    billingCheckout: async () => ({ checkoutUrl: 'https://tax.laf-co.com/v1/billing/card?ref=cus_aaaaaaaaaaaaaaaaaaaaaaaa' }),
    billingCancel: async () => {},
    billingRefund: async () => ({ amountKrw: 0 }),
    devices: async () => [],
    stopDevice: async () => ({ deleteAfter: Date.now() + 30 * 86_400_000 }),
    leaveDevice: async () => {},
    issueLock: async () => ({ held: false, deviceId: null, expiresAt: null, mine: false }),
    acquireIssueLock: async () => ({ lockId: 'fake-lock-0000000000000000', expiresAt: Date.now() + 90_000 }),
    renewIssueLock: async () => ({ expiresAt: Date.now() + 90_000 }),
    releaseIssueLock: async () => {},
    wakePhone: async () => ({ sent: false }),
    sendInvoiceMail: async () => undefined,
    sendFeedback: async () => undefined,
    accountDeletion: async () => ({ deleteAfter: null }),
    requestAccountDelete: async () => ({ deleteAfter: Date.now() + 7 * 86_400_000 }),
    cancelAccountDelete: async () => {},
    changePhone: async () => void calls.push('phone'),
    wantsBusiness: async () => false,
    putBusiness: async () => {},
  };
  return { client, calls, enrolled: () => enrolled };
}

export function softKeys(): DesktopKeys {
  const k = () => new Uint8Array(randomBytes(32));
  const kv = k();
  return { noise: softNoiseStatic(k()), vd: softSigner(k(), VD_PURPOSES), kvPublic: () => x25519Public(kv) };
}
