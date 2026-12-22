import fs from 'node:fs';
import path from 'node:path';
import { FIXTURE_PORTAL, LOGIN_END_STEP, loadPackage, APPROVAL_SUMMARIES, type LoadedPackage, type LoaderContext, type PackageFiles } from '@sax/engine/core';
import { BUNDLE_ALLOWLIST } from '@sax/model';
import { bundleOutcomes, loadPkg, signPackage, testKeys, type TestKeys } from './core-fixtures.ts';
import { LOGIN_IDS } from '../scripts/playbooks/hometax-certificate.ts';

export const CERT_PRODUCT_IDS = {
  'H-03': 'hometax.cert.biz_registration',
  'H-04': 'hometax.cert.taxpayment',
  'H-08': 'hometax.cert.vat_tax_base',
  'H-09': 'hometax.cert.financial_statements',
  'H-32': 'hometax.cert.closure',
} as const;
export type CertCode = keyof typeof CERT_PRODUCT_IDS;
export const LOOKUP_PRODUCT_ID = 'hometax.cert.issued_list';
export const fixtureCertId = (id: string) => id.replace(/^hometax\./, 'fixture.');

export function certFixtureFiles(productId: string, origin: string): PackageFiles {
  const host = new URL(origin).hostname;
  const text = JSON.stringify(loadPkg(productId)).replaceAll('https://hometax.go.kr', origin).replaceAll('"hometax.', '"fixture.');
  const f = JSON.parse(text) as PackageFiles;
  f.manifest.portal = FIXTURE_PORTAL;
  f.manifest.domains = [host];
  f.playbook.portal = FIXTURE_PORTAL;
  f.selectors.portal = FIXTURE_PORTAL;
  const lookup = f.manifest.kind === 'lookup';
  if (!lookup) {
    f.playbook.steps = f.playbook.steps.filter((s) => !LOGIN_IDS.has(s.id));
    delete (f.playbook as { closeLayers?: unknown }).closeLayers;
    delete (f.playbook as { closeWindows?: unknown }).closeWindows;
    f.manifest.bundlesUsed = f.manifest.bundlesUsed.filter((b) => b.id !== 'screen_state');
    f.selectors.commitEndpoints = [{ match: { method: 'POST', pathPattern: '^/cert/issue$' }, effect: 'issue_document', maxRequests: 1, encoding: 'form' }] as PackageFiles['selectors']['commitEndpoints'];
    f.selectors.knownEndpoints = [{ method: 'GET', pathPattern: '^/$' }, { method: 'GET', pathPattern: '^/websquare/.*$' }, { method: 'GET', pathPattern: '^/cert/doc$' }] as PackageFiles['selectors']['knownEndpoints'];
  } else {
    f.selectors.knownEndpoints = [{ method: 'GET', pathPattern: '^/websquare/.*$' }] as PackageFiles['selectors']['knownEndpoints'];
  }
  return f;
}

/** 저장소의 패키지 폴더(packages/engine/playbooks). */
export const PLAYBOOKS_DIR = path.resolve(import.meta.dirname, '../packages/engine/playbooks');
const readJson = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8')) as never;

/** <dir>/<id>/의 패키지 파일. */
export function readPackage(dir: string, id: string): PackageFiles {
  const at = (f: string) => readJson(path.join(dir, id, f));
  return { manifest: at('manifest.json'), playbook: at('playbook.json'), selectors: at('selectors.json'), strings: at('strings.ko.json') };
}

/** 폴더 안 홈택스 증명 플레이북 id(조회 패키지 빼고). */
export const certIdsIn = (dir: string): string[] =>
  fs.readdirSync(dir).filter((d) => d.startsWith('hometax.cert.') && fs.existsSync(path.join(dir, d, 'manifest.json')) && readPackage(dir, d).manifest.kind === 'playbook').sort();


/** 녹화 재생용(ADR-099): 패키지를 그대로, 홈택스 주소만 재생 서버로 돌리고 로그인 스텝(s10 앞)을 뺀다. */
export function replayCertFiles(productId: string, origin: string, dir = PLAYBOOKS_DIR): PackageFiles {
  const host = new URL(origin).hostname;
  const f = JSON.parse(JSON.stringify(readPackage(dir, productId)).replace(/https:\/\/(?:[a-z0-9-]+\.)*hometax\.go\.kr/g, origin).replaceAll('"hometax.', '"fixture.')) as PackageFiles;
  f.manifest.portal = FIXTURE_PORTAL;
  f.manifest.domains = [host];
  f.playbook.portal = FIXTURE_PORTAL;
  f.selectors.portal = FIXTURE_PORTAL;
  if (f.manifest.kind !== 'lookup') f.playbook.steps = f.playbook.steps.slice(Math.max(0, f.playbook.steps.findIndex((s) => s.id === LOGIN_END_STEP)));
  return f;
}

export interface LoadedCertFixture {
  docs: Map<string, LoadedPackage>;
  lookups: Map<string, LoadedPackage>;
  keys: TestKeys;
}

export function loadCertFixtures(origin: string, o: { keys?: TestKeys; mutate?: (f: PackageFiles) => void; replay?: boolean; packagesDir?: string } = {}): LoadedCertFixture {
  const keys = o.keys ?? testKeys();
  const two = keys.pkg.slice(0, 2);
  const ctx = (installedLookups: ReadonlyMap<string, LoadedPackage>): LoaderContext => ({
    roots: keys.roots, revoked: new Set(), bundleAllowlist: BUNDLE_ALLOWLIST, bundles: bundleOutcomes(), installedLookups,
    storedVersion: null, installedDigest: null, hold: false, policyFresh: true, now: Date.now(), approvalSummaries: APPROVAL_SUMMARIES,
  });
  const dir = o.packagesDir ?? PLAYBOOKS_DIR;
  const files = o.replay ? (id: string, at: string) => replayCertFiles(id, at, dir) : certFixtureFiles;
  const lr = loadPackage(signPackage(files(LOOKUP_PRODUCT_ID, origin), two), ctx(new Map()));
  if (!lr.ok) throw new Error(`fixture 조회 패키지: ${lr.code} ${JSON.stringify(lr.violations)}`);
  const lookups = new Map([[fixtureCertId(LOOKUP_PRODUCT_ID), lr.pkg]]);
  const docs = new Map<string, LoadedPackage>();
  for (const id of o.replay ? certIdsIn(dir) : Object.values(CERT_PRODUCT_IDS)) {
    const f = files(id, origin);
    o.mutate?.(f);
    const r = loadPackage(signPackage(f, two, [lr.pkg.manifestDigest]), ctx(lookups));
    if (!r.ok) throw new Error(`fixture ${id}: ${r.code} ${JSON.stringify(r.violations)}`);
    docs.set(f.manifest.id, r.pkg);
  }
  return { docs, lookups, keys };
}
