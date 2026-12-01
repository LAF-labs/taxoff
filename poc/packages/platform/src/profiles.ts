import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { appPaths } from './paths.ts';

/**
 * 이 PC의 데이터 폴더 하나는 그 폴더에서 처음 로그인한 계정의 것이다. 키체인 항목 이름도 폴더 이름을 따르므로(keychainServiceFor),
 * 새 폴더는 예전 설치가 남긴 열쇠를 쓰지 않고, 다른 계정은 남의 폴더를 열지 않는다.
 * - base: 예전부터 쓰던 폴더(…/SovereignAX). 장부가 있으면 그대로 쓴다.
 * - 프로필: base 옆의 `<base 이름>-p<12자리>` 폴더. 새 설치와 다른 계정은 여기서 시작한다.
 * - 지금 쓰는 폴더 이름은 `<base>.active` 파일에 둔다.
 */
export interface ProfileOwner {
  email: string;
}

const pointerFile = (base: string): string => `${base}.active`;
const profileRe = (base: string): RegExp => new RegExp(`^${path.basename(base).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-p[0-9a-f]{12}$`);
const ownerFile = (root: string): string => path.join(appPaths(root).userData, 'owner.json');
const normEmail = (email: string): string => email.trim().toLowerCase();

const isDir = (p: string): boolean => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};
function profiles(base: string): string[] {
  const re = profileRe(base);
  let names: string[];
  try {
    names = fs.readdirSync(path.dirname(base));
  } catch {
    names = [];
  }
  return [base, ...names.filter((n) => re.test(n)).map((n) => path.join(path.dirname(base), n))].filter(isDir);
}

function newProfile(base: string): string {
  return path.join(path.dirname(base), `${path.basename(base)}-p${randomBytes(6).toString('hex')}`);
}

export function activate(base: string, root: string): void {
  fs.mkdirSync(path.dirname(base), { recursive: true });
  const tmp = `${pointerFile(base)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, path.basename(root), { mode: 0o600 });
  fs.renameSync(tmp, pointerFile(base));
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

export function profileOwner(root: string): ProfileOwner | null {
  try {
    const o = JSON.parse(fs.readFileSync(ownerFile(root), 'utf8')) as Partial<ProfileOwner> | null;
    return typeof o?.email === 'string' && o.email.includes('@') ? { email: normEmail(o.email) } : null;
  } catch {
    return null;
  }
}

export function setProfileOwner(root: string, owner: ProfileOwner): void {
  const file = ownerFile(root);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ email: normEmail(owner.email) }), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** 이 이메일 계정의 폴더. 없으면 아직 만들지 않은 새 프로필 경로를 돌려준다. */
export function rootForEmail(base: string, email: string): string {
  const want = normEmail(email);
  return profiles(base).find((r) => profileOwner(r)?.email === want) ?? newProfile(base);
}

export function sameEmail(a: string, b: string): boolean {
  return normEmail(a) === normEmail(b);
}
