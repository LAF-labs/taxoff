import { createHash, createPublicKey, verify as edVerify } from 'node:crypto';
import { jcs } from './jcs.ts';
import type { Transparency } from './decide.ts';
import type { Channel } from './manifest.ts';
import { epochPath, type TrustRoot } from './verify.ts';

/** 레지스트리 GET(대상 = 경로 + 쿼리). 200이면 JSON.parse한 값, 그 밖은 null. */
export interface LogReader {
  get(target: string): Promise<unknown | null>;
}

/** 앱이 전에 확인한 로그 헤드(ADR-037 결정 4 (가)). 새 헤드는 이 헤드와 일관성 증명이 맞아야 쓴다. */
export interface LogHeadMark {
  treeSize: number;
  rootHash: string;
}

/** 확인을 마친 릴리스 항목. 캐시 키는 latest.json 바이트의 sha256 hex다. */
export interface LoggedRelease {
  leafIndex: number;
  leafHash: string;
}

const TREE_HEAD_CONTEXT = 'SAX-tree-head-v1';
const DEFAULT_MAX_SCAN = 256;
const MAX_PATH = 64;

interface Head {
  treeSize: number;
  rootHash: string;
  timestamp: number;
}
interface Entry {
  path: string;
  sha256: string;
}

const HEX64 = /^[0-9a-f]{64}$/;
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');
const sha = (...parts: Uint8Array[]): Buffer => createHash('sha256').update(Buffer.concat(parts)).digest();
const node = (l: Uint8Array, r: Uint8Array): Buffer => sha(Buffer.from([1]), l, r);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const exactKeys = (o: Record<string, unknown>, keys: readonly string[]) => jcs(Object.keys(o).sort()) === jcs([...keys].sort());
const safeInt = (v: unknown, min: number): v is number => Number.isSafeInteger(v) && (v as number) >= min;

function edOk(pubB64: string, msg: Buffer, sigB64u: string): boolean {
  const raw = Buffer.from(pubB64, 'base64');
  if (raw.length !== 32 || raw.toString('base64') !== pubB64) return false;
  const sig = Buffer.from(sigB64u, 'base64url');
  if (sig.length !== 64 || sig.toString('base64url') !== sigB64u) return false;
  try {
    return edVerify(null, msg, createPublicKey({ key: Buffer.concat([SPKI_ED25519, raw]), format: 'der', type: 'spki' }), sig);
  } catch {
    return false;
  }
}

function parseHead(v: unknown, trust: TrustRoot): Head | null {
  if (!isObj(v) || !exactKeys(v, ['rootHash', 'signature', 'timestamp', 'treeSize'])) return null;
  const { treeSize, rootHash, timestamp, signature: s } = v;
  if (!safeInt(treeSize, 1) || !safeInt(timestamp, 0) || typeof rootHash !== 'string' || !HEX64.test(rootHash)) return null;
  if (!isObj(s) || !exactKeys(s, ['alg', 'keyId', 'sig']) || s.alg !== 'ed25519' || typeof s.keyId !== 'string' || typeof s.sig !== 'string') return null;
  const pinned = trust.keys.timestamp ?? {};
  if (!Object.hasOwn(pinned, s.keyId)) return null;
  const msg = Buffer.from(TREE_HEAD_CONTEXT + jcs({ treeSize, rootHash, timestamp }), 'utf8');
  return edOk(pinned[s.keyId]!, msg, s.sig) ? { treeSize, rootHash, timestamp } : null;
}

function parseConsistency(v: unknown, from: number, to: number): Buffer[] | null {
  if (!isObj(v) || !exactKeys(v, ['from', 'proof', 'to']) || v.from !== from || v.to !== to) return null;
  if (!Array.isArray(v.proof) || v.proof.length > MAX_PATH || !v.proof.every((h) => typeof h === 'string' && HEX64.test(h))) return null;
  return v.proof.map((h: string) => Buffer.from(h, 'hex'));
}

function consistent(first: LogHeadMark, second: LogHeadMark, proof: readonly Buffer[]): boolean {
  const r1 = Buffer.from(first.rootHash, 'hex');
  const r2 = Buffer.from(second.rootHash, 'hex');
  if (!proof.length) return false;
  let path = [...proof];
  if ((first.treeSize & (first.treeSize - 1)) === 0) path = [r1, ...path];
  let fn = first.treeSize - 1;
  let sn = second.treeSize - 1;
  while (fn & 1) {
    fn >>= 1;
    sn >>= 1;
  }
  let fr = path[0]!;
  let sr = path[0]!;
  for (const c of path.slice(1)) {
    if (sn === 0) return false;
    if (fn & 1 || fn === sn) {
      fr = node(c, fr);
      sr = node(c, sr);
      if (!(fn & 1)) {
        while (!(fn & 1) && fn !== 0) {
          fn >>= 1;
          sn >>= 1;
        }
      }
    } else {
      sr = node(sr, c);
    }
    fn >>= 1;
    sn >>= 1;
  }
  return fr.equals(r1) && sr.equals(r2) && sn === 0;
}

/** 전에 본 헤드와 새 헤드가 한 로그인가(RFC 9162 §2.1.4.2). 증명을 못 받으면 unverified, 어긋나면 head_mismatch. */
async function matchesSeen(reader: LogReader, seen: LogHeadMark, head: LogHeadMark): Promise<Transparency | null> {
  if (seen.treeSize === head.treeSize) return seen.rootHash === head.rootHash ? null : 'head_mismatch';
  const [a, b] = seen.treeSize < head.treeSize ? [seen, head] : [head, seen];
  const proof = parseConsistency(await reader.get(`/registry/log/proof/consistency?from=${a.treeSize}&to=${b.treeSize}`), a.treeSize, b.treeSize);
  if (!proof) return 'unverified';
  return consistent(a, b, proof) ? null : 'head_mismatch';
}

function parseRecord(v: unknown, n: number): { entry: Entry; leafHash: string } | null {
  if (!isObj(v) || !exactKeys(v, ['entry', 'index', 'leafHash']) || v.index !== n || typeof v.leafHash !== 'string') return null;
  const e = v.entry;
  if (!isObj(e) || !exactKeys(e, ['kind', 'loggedAt', 'path', 'sha256', 'v']) || e.v !== 1) return null;
  if (typeof e.kind !== 'string' || typeof e.path !== 'string' || typeof e.sha256 !== 'string' || !HEX64.test(e.sha256) || !safeInt(e.loggedAt, 0)) return null;
  const leafHash = sha(Buffer.from([0]), Buffer.from(jcs(e), 'utf8')).toString('hex');
  return leafHash === v.leafHash ? { entry: { path: e.path, sha256: e.sha256 }, leafHash } : null;
}

function inclusionRoot(leafHash: Buffer, index: number, treeSize: number, path: readonly Buffer[]): Buffer | null {
  if (index < 0 || index >= treeSize) return null;
  let fn = index;
  let sn = treeSize - 1;
  let r = leafHash;
  for (const p of path) {
    if (sn === 0) return null;
    if (fn % 2 === 1 || fn === sn) {
      r = node(p, r);
      if (fn % 2 === 0) {
        while (fn % 2 === 0 && fn !== 0) {
          fn = Math.floor(fn / 2);
          sn = Math.floor(sn / 2);
        }
      }
    } else {
      r = node(r, p);
    }
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  return sn === 0 ? r : null;
}

function parseProof(v: unknown, leafIndex: number, treeSize: number): Buffer[] | null {
  if (!isObj(v) || !exactKeys(v, ['leafIndex', 'path', 'treeSize']) || v.leafIndex !== leafIndex || v.treeSize !== treeSize) return null;
  if (!Array.isArray(v.path) || v.path.length > MAX_PATH || !v.path.every((h) => typeof h === 'string' && HEX64.test(h))) return null;
  return v.path.map((h: string) => Buffer.from(h, 'hex'));
}

/**
 * latest.json 바이트가 로그에 실린 그 채널의 최신 릴리스 항목이고, 포함 증명이 핀 키로 서명된 헤드 루트에 닿는가. 던지지 않는다.
 * 같은 경로의 가장 새 항목이 다른 바이트면 unverified다(CDN 지연이나 옛 매니페스트 재생). 캐시가 있어도 그 뒤 항목은 다시 읽어 이 규칙을 지킨다.
 * seen이 있으면 새 헤드가 전에 본 헤드와 일관성 증명으로 이어져야 하고, 이어지면 더 큰 헤드를 기억한다.
 */
export async function checkReleaseLogged(o: {
  reader: LogReader;
  trust: TrustRoot;
  channel: Channel;
  bytes: Uint8Array;
  maxScan?: number;
  cache?: Map<string, LoggedRelease>;
  seen?: { get(): LogHeadMark | null; set(head: LogHeadMark): void };
}): Promise<Transparency> {
  try {
    const head = parseHead(await o.reader.get('/registry/log/head.json'), o.trust);
    if (!head) return 'unverified';
    const seen = o.seen?.get() ?? null;
    const off = seen ? await matchesSeen(o.reader, seen, head) : null;
    if (off) return off;
    if (!seen || head.treeSize > seen.treeSize) o.seen?.set({ treeSize: head.treeSize, rootHash: head.rootHash });
    const digest = sha(o.bytes).toString('hex');
    const path = epochPath(o.trust.keyEpoch, `/releases/${o.channel}/latest.json`).slice(1);
    const hit = o.cache?.get(digest);
    const known = hit && hit.leafIndex < head.treeSize ? hit : undefined;
    const floor = Math.max(0, head.treeSize - (o.maxScan ?? DEFAULT_MAX_SCAN));
    let found: LoggedRelease | undefined;
    for (let n = head.treeSize - 1; n >= floor; n--) {
      if (known && n === known.leafIndex) {
        found = known;
        break;
      }
      const rec = parseRecord(await o.reader.get(`/registry/log/entries/${n}.json`), n);
      if (!rec) return 'unverified';
      if (rec.entry.path !== path) continue;
      if (rec.entry.sha256 !== digest) return 'unverified';
      found = { leafIndex: n, leafHash: rec.leafHash };
      break;
    }
    if (!found) return 'unverified';
    const proof = parseProof(await o.reader.get(`/registry/log/proof/inclusion?leaf=${found.leafHash}&size=${head.treeSize}`), found.leafIndex, head.treeSize);
    if (!proof) return 'unverified';
    const root = inclusionRoot(Buffer.from(found.leafHash, 'hex'), found.leafIndex, head.treeSize, proof);
    if (!root) return 'unverified';
    if (root.toString('hex') !== head.rootHash) return 'head_mismatch';
    o.cache?.set(digest, found);
    return 'verified';
  } catch {
    return 'unverified';
  }
}
