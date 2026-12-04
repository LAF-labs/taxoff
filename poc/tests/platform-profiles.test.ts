import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { activeAppRoot, admission, appPaths, setProfileOwner } from '../packages/platform/src/index.ts';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sax-profiles-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

let n = 0;
const base = () => path.join(tmp, `case${++n}`, 'SovereignAX');
const ledger = (root: string) => {
  fs.mkdirSync(appPaths(root).db, { recursive: true });
  fs.writeFileSync(path.join(appPaths(root).db, 'db.sqlite'), 'ledger');
};
const ownerJson = (root: string, body: string) => {
  fs.mkdirSync(appPaths(root).userData, { recursive: true });
  fs.writeFileSync(path.join(appPaths(root).userData, 'owner.json'), body);
};

describe('PC 주인(ADR-080 결정 6): PASS로 확인한 계정을 이 폴더에 들이나', () => {
  it('주인 계정 ID(owner.json, 없으면 이 PC가 기억한 계정)와 같으면 들이고, 다르면 묻는다', () => {
    const b = base();
    const root = activeAppRoot(b);
    setProfileOwner(root, { accountId: A });
    assert.equal(admission({ base: b, root, accountId: A, known: null }), 'owner');
    assert.equal(admission({ base: b, root, accountId: B, known: A }), 'other');
    const r2 = activeAppRoot(base());
    assert.equal(admission({ base: null, root: r2, accountId: A, known: A }), 'owner');
    assert.equal(admission({ base: null, root: r2, accountId: B, known: A }), 'other');
  });

  it('주인 계정을 모르는데 누군가 쓰던 폴더(예전 판의 이메일 주인, 깨진 주인 파일, 장부가 있는 예전 폴더)는 먼저 묻는다', () => {
    for (const body of [JSON.stringify({ email: 'owner@example.com' }), '{']) {
      const b = base();
      const root = activeAppRoot(b);
      ledger(root);
      ownerJson(root, body);
      assert.equal(admission({ base: b, root, accountId: A, known: null }), 'unknown', body);
    }
    const b = base();
    ledger(b);
    const root = activeAppRoot(b);
    assert.equal(root, b, '장부가 있는 예전 폴더를 그대로 쓴다');
    assert.equal(admission({ base: b, root, accountId: A, known: null }), 'unknown');
  });

  it('새 설치의 폴더는 가입 전에 장부 파일이 생겼어도 묻지 않고 들인다', () => {
    const b = base();
    const root = activeAppRoot(b);
    assert.notEqual(root, b);
    ledger(root);
    assert.equal(admission({ base: b, root, accountId: A, known: null }), 'empty');
  });
});
