import assert from 'node:assert/strict';
import { it } from 'node:test';
import './fake-dom.ts';

interface Cert { id: string; usable?: boolean }
interface Onb { certs: Cert[]; redo?: string | null; redoPrev?: { auth: string; certId: string | null } | null }
const { firstAuthPick } = (await import('../apps/desktop/static/shell/shell-onboarding.js' as string)) as { firstAuthPick: (o: Onb, find?: boolean) => string | null };

const certs: Cert[] = [{ id: 'personal' }, { id: 'company' }];

it('처음 고를 때는 쓸 수 있는 첫 인증서, 인증서가 없으면 간편인증을 골라 둔다', () => {
  assert.equal(firstAuthPick({ certs }), 'personal');
  assert.equal(firstAuthPick({ certs: [{ id: 'old', usable: false }, { id: 'company' }] }), 'company');
  assert.equal(firstAuthPick({ certs: [] }), 'simple');
  assert.equal(firstAuthPick({ certs: [] }, true), null);
});

it('[바꾸기]로 다시 열면 지금 쓰는 인증을 골라 둔다', () => {
  assert.equal(firstAuthPick({ certs, redo: 'auth', redoPrev: { auth: 'cert', certId: 'company' } }), 'company');
  assert.equal(firstAuthPick({ certs, redo: 'auth', redoPrev: { auth: 'simple', certId: null } }), 'simple');
});

it('지금 쓰던 인증서를 이 PC에서 못 쓰게 됐으면 쓸 수 있는 첫 인증서를 골라 둔다', () => {
  assert.equal(firstAuthPick({ certs, redo: 'auth', redoPrev: { auth: 'cert', certId: 'gone' } }), 'personal');
  assert.equal(firstAuthPick({ certs: [{ id: 'personal' }, { id: 'company', usable: false }], redo: 'auth', redoPrev: { auth: 'cert', certId: 'company' } }), 'personal');
});

it('다른 것을 다시 여는 중이면(인증을 바꾸는 것이 아니면) 처음 고를 때와 같다', () => {
  assert.equal(firstAuthPick({ certs, redo: 'biz', redoPrev: null }), 'personal');
});
