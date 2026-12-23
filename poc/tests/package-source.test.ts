import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { HOMETAX_PORTAL } from '@sax/engine';
import { loadPackage, type LoadedPackage, type PackageFiles } from '@sax/engine/core';
import { BUNDLE_ALLOWLIST } from '@sax/model';
import { devIrSource } from '../packages/engine/src/package-source.ts';
import { bundleOutcomes, loadPkg, signPackage, testKeys } from './core-fixtures.ts';

const ISSUE = 'hometax.invoice.issue';
const LOOKUP = 'hometax.invoice.lookup';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sax-dev-packages-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** 게시된 판: 발급이 쓰는 조회 패키지의 판이 published다. */
function installed(published: string): { loadInstalled(): { ok: true; pkg: LoadedPackage; lookups: Map<string, LoadedPackage>; events: string[] } } {
  const keys = testKeys();
  const load = (files: PackageFiles, lookups: Map<string, LoadedPackage>): LoadedPackage => {
    const r = loadPackage(signPackage(files, keys.pkg.slice(0, 2), files.manifest.lookupsUsed.map((l) => lookups.get(l.id)!.manifestDigest)), {
      roots: keys.roots, revoked: new Set(), bundleAllowlist: BUNDLE_ALLOWLIST, bundles: bundleOutcomes(), installedLookups: lookups, storedVersion: null, installedDigest: null, hold: false, policyFresh: true, now: Date.now(),
    });
    assert.ok(r.ok, JSON.stringify(r));
    return r.pkg;
  };
  const lookup = loadPkg(LOOKUP);
  lookup.manifest.version = lookup.playbook.version = published;
  const issue = loadPkg(ISSUE);
  for (const l of issue.manifest.lookupsUsed) if (l.id === LOOKUP) l.version = published;
  const lookups = new Map([[LOOKUP, load(lookup, new Map())]]);
  const pkg = load(issue, lookups);
  return { loadInstalled: () => ({ ok: true, pkg, lookups, events: [] }) };
}

function local(edit: (lookup: PackageFiles) => void = () => {}): string {
  const root = fs.mkdtempSync(path.join(dir, 'p-'));
  for (const id of [ISSUE, LOOKUP]) {
    const files = loadPkg(id);
    if (id === LOOKUP) edit(files);
    fs.mkdirSync(path.join(root, id));
    for (const [name, x] of Object.entries({ manifest: files.manifest, playbook: files.playbook, selectors: files.selectors, 'strings.ko': files.strings })) fs.writeFileSync(path.join(root, id, `${name}.json`), JSON.stringify(x));
  }
  return root;
}

describe('개발판이 폴더의 패키지로 돈다(SAX_DEV_PACKAGES)', () => {
  const now = loadPkg(LOOKUP).manifest.version;
  const source = (published: string, root: string) => {
    const registry = installed(published);
    return { registry, got: devIrSource(registry, { id: ISSUE, portal: HOMETAX_PORTAL, dir: root })() };
  };

  it('발급이 아직 게시되지 않은 조회 판을 쓰면 같은 폴더의 조회로 돈다', () => {
    const { got } = source('1.0.0', local());
    assert.ok(got.ok, JSON.stringify(got));
    assert.equal(got.ir.lookupPackages?.get(LOOKUP)?.files.manifest.version, now);
  });

  it('같은 판이 게시돼 있으면 게시본을 쓴다', () => {
    const { registry, got } = source(now, local());
    assert.ok(got.ok, JSON.stringify(got));
    assert.equal(got.ir.lookupPackages?.get(LOOKUP), registry.loadInstalled().lookups.get(LOOKUP));
  });

  it('폴더의 조회가 게시본에 없는 주소로 가거나 판이 다르면 쓰지 않는다', () => {
    for (const edit of [(f: PackageFiles) => void f.manifest.domains.push('evil.example'), (f: PackageFiles) => void (f.manifest.version = '9.9.9')])
      assert.deepEqual(source('1.0.0', local(edit)).got, { ok: false, code: 'rehearsal.lookup_mismatch' });
  });
});
