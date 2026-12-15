import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { appPaths } from './paths.ts';
import { retryingOnWindowsSync } from './windows-retry.ts';

/**
 * PC 주인은 한 계정이다(ADR-080 결정 6). 데이터 폴더의 `owner.json`에 주인 계정 ID를 적고, 다른 계정이 들어오면 그 폴더를 지우고 새 폴더로 시작한다.
 * 키체인 항목 이름도 폴더 이름을 따르므로(keychainServiceFor), 새 폴더는 예전 설치가 남긴 열쇠를 쓰지 않는다.
 * - base: 예전부터 쓰던 폴더(…/SovereignAX). 장부가 있으면 그대로 쓴다.
 * - 프로필: base 옆의 `<base 이름>-p<12자리>` 폴더. 새 설치와 지운 뒤의 새 시작은 여기서 한다.
 * - 지금 쓰는 폴더 이름은 `<base>.active`, 지울 폴더 이름은 `<base>.wipe` 파일에 둔다.
 */
export interface ProfileOwner {
  accountId: string;
}

const pointerFile = (base: string): string => `${base}.active`;
const profileRe = (base: string): RegExp => new RegExp(`^${path.basename(base).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-p[0-9a-f]{12}$`);
const ownerFile = (root: string): string => path.join(appPaths(root).userData, 'owner.json');
const wipeFile = (base: string): string => `${base}.wipe`;
const ACCOUNT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function newProfile(base: string): string {
  return path.join(path.dirname(base), `${path.basename(base)}-p${randomBytes(6).toString('hex')}`);
}

export function activate(base: string, root: string): void {
  fs.mkdirSync(path.dirname(base), { recursive: true });
  const tmp = `${pointerFile(base)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, path.basename(root), { mode: 0o600 });
  retryingOnWindowsSync(() => fs.renameSync(tmp, pointerFile(base)));
}

/** 앱을 켤 때 쓸 폴더. 고른 적이 없으면 장부가 있는 예전 폴더를, 그것도 없으면 새 프로필을 고른다. */
export function activeAppRoot(base: string): string {
  let name: string;
  try {
    name = fs.readFileSync(pointerFile(base), 'utf8').trim();
  } catch {
    name = '';
  }
  if (profileRe(base).test(name)) return path.join(path.dirname(base), name);
  const legacy = fs.existsSync(path.join(appPaths(base).db, 'db.sqlite'));
  if (legacy && name === path.basename(base)) return base;
  const root = legacy ? base : newProfile(base);
  activate(base, root);
  return root;
}

/** 주인 계정 ID. 예전 판이 적은 이메일 주인이나 깨진 파일은 주인 없음이다. */
export function profileOwner(root: string): ProfileOwner | null {
  try {
    const o = JSON.parse(fs.readFileSync(ownerFile(root), 'utf8')) as Partial<ProfileOwner> | null;
    return typeof o?.accountId === 'string' && ACCOUNT_ID_RE.test(o.accountId) ? { accountId: o.accountId } : null;
  } catch {
    return null;
  }
}

export function setProfileOwner(root: string, owner: ProfileOwner): void {
  if (!ACCOUNT_ID_RE.test(owner.accountId)) throw new Error('bad_account_id');
  const file = ownerFile(root);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ accountId: owner.accountId }), { mode: 0o600 });
  retryingOnWindowsSync(() => fs.renameSync(tmp, file));
}

/** 누군가 쓰던 폴더인데 주인 계정 ID를 모른다(예전 판이 이메일로 적은 주인, 깨진 주인 파일, 주인 없이 장부가 있는 예전 base 폴더). ADR-080 결정 9. */
export function ownerUnknown(o: { base: string | null; root: string; known: string | null }): boolean {
  if (profileOwner(o.root) || o.known) return false;
  return fs.existsSync(ownerFile(o.root)) || (o.root === o.base && fs.existsSync(path.join(appPaths(o.root).db, 'db.sqlite')));
}

/** PASS로 확인한 계정이 이 폴더의 주인인가(ADR-080 결정 6). 주인을 모르는 폴더는 누구 장부인지 모르니 다른 계정처럼 묻는다. */
export function admission(o: { base: string | null; root: string; accountId: string; known: string | null }): 'owner' | 'other' | 'unknown' | 'empty' {
  const owner = profileOwner(o.root)?.accountId ?? o.known;
  if (owner) return owner === o.accountId ? 'owner' : 'other';
  return ownerUnknown(o) ? 'unknown' : 'empty';
}

/** 주인도 장부도 없는 폴더. 그 폴더 이름의 키체인 항목은 예전 설치가 남긴 것이라 지켜야 할 데이터가 없다. */
export function isOwnerless(root: string): boolean {
  return !fs.existsSync(ownerFile(root)) && !fs.existsSync(path.join(appPaths(root).db, 'db.sqlite'));
}

function writeWipeList(base: string, names: Iterable<string>): void {
  const tmp = `${wipeFile(base)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify([...names]), { mode: 0o600 });
  retryingOnWindowsSync(() => fs.renameSync(tmp, wipeFile(base)));
}

/** 다른 계정으로 새로 시작한다: next 프로필을 고르고, 지금 폴더는 다음에 켤 때 지우도록 적는다. */
export function startOver(base: string, from: string, next: string): void {
  const names = new Set([...pendingWipes(base).map((r) => path.basename(r)), path.basename(from)]);
  fs.mkdirSync(path.dirname(base), { recursive: true });
  writeWipeList(base, names);
  activate(base, next);
}

/** 지우기로 한 폴더들(base 자신이나 base 옆 프로필만). */
export function pendingWipes(base: string): string[] {
  let names: unknown;
  try {
    names = JSON.parse(fs.readFileSync(wipeFile(base), 'utf8'));
  } catch {
    return [];
  }
  const ok = (n: unknown): n is string => typeof n === 'string' && (n === path.basename(base) || profileRe(base).test(n));
  return Array.isArray(names) ? names.filter(ok).map((n) => path.join(path.dirname(base), n)) : [];
}

/** 지우기로 한 폴더를 지운다. 폴더를 지운 뒤 목록에서 뺀다. 그 폴더의 키체인 항목은 부른 쪽이 먼저 지운다. */
export function finishWipe(base: string, root: string): void {
  fs.rmSync(root, { recursive: true, force: true });
  const left = pendingWipes(base).filter((r) => r !== root);
  if (left.length) writeWipeList(base, left.map((r) => path.basename(r)));
  else fs.rmSync(wipeFile(base), { force: true });
}
