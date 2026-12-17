import { sign, type KeyObject } from 'node:crypto';
import { timestampBody } from '@sax/engine/core';
import { epochKey } from './epoch.ts';
import type { LogKind, LoggedDoc, TransparencyLog } from './log.ts';
import type { Store } from './store.ts';
import {
  CHANNELS,
  contentDigest,
  releaseStampContent,
  verifyIndex,
  verifyPolicy,
  verifyRelease,
  verifyRevoked,
  verifyStatus,
  type Channel,
  type RegistryIndex,
  type RegistryStatus,
  type ReleaseManifest,
  type RevokedKeys,
  type SignedPolicy,
  type TrustRoot,
} from './verify.ts';

const H = 3600_000;

/** 재서명 뒤 유효 기간(팀장 결정: 폐기 목록 24시간, status·정책 48시간, 인덱스 48시간 ADR-043). 남은 기간이 절반 아래로 떨어지면 다시 서명한다 */
export const RESIGN_TTL = { revoked_keys: 24 * H, status: 48 * H, policy: 48 * H, index: 48 * H, release: 7 * 24 * H } as const;
/** 헤드 timestamp가 이보다 오래되면 같은 트리에 다시 서명한다(cron 매시) */
export const HEAD_MAX_AGE_MS = 30 * 60_000;

export type ResignOutcome = 'resigned' | 'fresh' | 'missing' | 'changed' | `rejected:${string}`;
export interface ResignReport {
  restored: string[];
  revoked_keys: ResignOutcome;
  status: ResignOutcome;
  policy: ResignOutcome;
  index: Record<Channel, ResignOutcome>;
  release: Record<Channel, ResignOutcome>;
  head: 'resigned' | 'fresh';
}

export interface ResignDeps {
  store: Store;
  trust: TrustRoot;
  log: TransparencyLog;
  signer: { keyId: string; key: KeyObject };
  now: () => number;
  onEvent?: (e: string) => void;
}

const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z');

type Freshness = { monotonic: number; issuedAt: string; expiresAt: string; timestamp: unknown };

/** 같은 내용에 새 issuedAt·expiresAt·timestamp. 내용 다이제스트는 저장본과 같다(재서명 정의) */
export function restamp<T extends Freshness>(doc: T, ttlMs: number, now: number, signer: ResignDeps['signer']): T {
  const issuedAt = iso(now);
  const expiresAt = iso(now + ttlMs);
  const digest = contentDigest(doc);
  const sig = sign(null, timestampBody(digest, { monotonic: doc.monotonic, issuedAt, expiresAt }), signer.key).toString('base64url');
  return { ...doc, issuedAt, expiresAt, timestamp: { keyId: signer.keyId, alg: 'ed25519', sig } };
}

/** 릴리스: 같은 내용(판·파일·주소·사람 서명)에 새 issuedAt·expiresAt·timestamp(releaseStampContent) */
export function restampRelease(doc: ReleaseManifest, ttlMs: number, now: number, signer: ResignDeps['signer']): ReleaseManifest {
  const fresh = { ...doc, issuedAt: iso(now), expiresAt: iso(now + ttlMs) };
  return { ...fresh, timestamp: { keyId: signer.keyId, alg: 'ed25519', sig: sign(null, releaseStampContent(fresh), signer.key).toString('base64url') } };
}

const parse = <T>(b: Buffer | undefined): T | null => {
  if (!b) return null;
  try {
    return JSON.parse(b.toString('utf8')) as T;
  } catch {
    return null;
  }
};

const codeOf = (e: unknown): string => {
  const c = (e as { code?: unknown })?.code;
  return typeof c === 'string' ? c : 'error';
};

const BASELINE_MISMATCH = 'registry.baseline_mismatch';

export async function resignAll(d: ResignDeps): Promise<ResignReport> {
  const now = d.now();
  const k = (rel: string) => epochKey(d.trust.keyEpoch, rel);
  const due = (doc: Freshness, ttl: number) => Date.parse(doc.expiresAt) - now < ttl / 2;

  const restored: string[] = [];
  for (const r of await d.log.docs()) {
    if ((await d.store.get(r.path))?.equals(r.bytes)) continue;
    await d.store.put(r.path, r.bytes);
    restored.push(r.path);
    d.onEvent?.('registry.bucket_restored');
  }

  const base = async (key: string): Promise<LoggedDoc | null> => {
    const b = await d.log.baseline(key, await d.store.get(key));
    if (b !== 'mismatch') return b;
    d.onEvent?.(BASELINE_MISMATCH);
    throw Object.assign(new Error(BASELINE_MISMATCH), { code: BASELINE_MISMATCH });
  };

  const publish = async (kind: LogKind, targets: { key: string; at: number }[], next: unknown): Promise<ResignOutcome> => {
    const text = JSON.stringify(next);
    for (const t of targets) {
      if (!(await d.log.appendDoc(kind, t.key, text, t.at))) return 'changed';
      await d.store.put(t.key, Buffer.from(text, 'utf8'));
    }
    return 'resigned';
  };

  const revokedSet = async () => new Set(parse<RevokedKeys>((await base(k('registry/revoked_keys.json')))?.bytes)?.revoked.map((r) => r.keyId) ?? []);

  const one = async (name: keyof typeof RESIGN_TTL, fn: () => Promise<ResignOutcome>): Promise<ResignOutcome> => {
    try {
      const r = await fn();
      if (r === 'resigned') d.onEvent?.(`registry.resigned_${name}`);
      if (r.startsWith('rejected:')) d.onEvent?.('registry.resign_rejected');
      return r;
    } catch (e) {
      d.onEvent?.('registry.resign_rejected');
      return `rejected:${codeOf(e)}`;
    }
  };

  const revoked_keys = await one('revoked_keys', async () => {
    const key = k('registry/revoked_keys.json');
    const b = await base(key);
    const cur = parse<RevokedKeys>(b?.bytes);
    if (!cur || !b) return 'missing';
    if (!due(cur, RESIGN_TTL.revoked_keys)) return 'fresh';
    const next = restamp(cur, RESIGN_TTL.revoked_keys, now, d.signer);
    verifyRevoked(next, d.trust, cur, now);
    return publish('revoked_keys', [{ key, at: b.index }], next);
  });

  const status = await one('status', async () => {
    const key = k('registry/status.json');
    const b = await base(key);
    const cur = parse<RegistryStatus>(b?.bytes);
    if (!cur || !b) return 'missing';
    if (!due(cur, RESIGN_TTL.status)) return 'fresh';
    const next = restamp(cur, RESIGN_TTL.status, now, d.signer);
    verifyStatus(next, d.trust, await revokedSet(), cur, now);
    return publish('status', [{ key, at: b.index }], next);
  });

  const policy = await one('policy', async () => {
    const curKey = k('policy/current.json');
    const b = await base(curKey);
    const cur = parse<SignedPolicy>(b?.bytes);
    if (!cur || !b) return 'missing';
    if (!due(cur, RESIGN_TTL.policy)) return 'fresh';
    const verKey = k(`policy/${cur.version}.json`);
    const vb = await base(verKey);
    const ver = parse<SignedPolicy>(vb?.bytes);
    if (!ver || !vb || ver.monotonic !== cur.monotonic || contentDigest(ver) !== contentDigest(cur)) return 'rejected:registry.version_rollback';
    const next = restamp(cur, RESIGN_TTL.policy, now, d.signer);
    verifyPolicy(next, d.trust, await revokedSet(), cur, now);
    return publish(
      'policy',
      [
        { key: verKey, at: vb.index },
        { key: curKey, at: b.index },
      ],
      next,
    );
  });

  const index = {} as Record<Channel, ResignOutcome>;
  for (const channel of CHANNELS) {
    index[channel] = await one('index', async () => {
      const key = k(`registry/${channel}/index.json`);
      const b = await base(key);
      const cur = parse<RegistryIndex>(b?.bytes);
      if (!cur || !b) return 'missing';
      if (!due(cur, RESIGN_TTL.index)) return 'fresh';
      const next = restamp(cur, RESIGN_TTL.index, now, d.signer);
      verifyIndex(next, channel, d.trust, await revokedSet(), cur, now);
      return publish('index', [{ key, at: b.index }], next);
    });
  }

  const release = {} as Record<Channel, ResignOutcome>;
  for (const channel of CHANNELS) {
    release[channel] = await one('release', async () => {
      const key = k(`releases/${channel}/latest.json`);
      const b = await base(key);
      const cur = parse<ReleaseManifest>(b?.bytes);
      if (!cur || !b) return 'missing';
      if (!due(cur as unknown as Freshness, RESIGN_TTL.release)) return 'fresh';
      const next = restampRelease(cur, RESIGN_TTL.release, now, d.signer);
      verifyRelease(next, channel, d.trust, await revokedSet(), cur, now);
      return publish('release', [{ key, at: b.index }], next);
    });
  }

  const head = (await d.log.refreshHead(HEAD_MAX_AGE_MS)) ? 'resigned' : 'fresh';
  if (head === 'resigned') d.onEvent?.('registry.resigned_head');
  return { restored, revoked_keys, status, policy, index, release, head };
}
