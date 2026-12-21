import type { PackageFiles, SelectorEntry, Step } from '@sax/engine/core';
import { fixJosa } from '../../packages/chat-core/src/fill.ts';
import { GOV24_CERTS } from '@sax/engine';

export const GOV24_VERSION = '1.0.0';
export const GOV24_LOOKUP_ID = 'gov24.apply.history';
export const GOV24_LOOKUP_VERSION = '1.0.0';
const VERIFIED = '2026-11-30';
const ZERO = '0'.repeat(64);
const SIGS = [
  { keyId: 'pkg-1', alg: 'ed25519', sig: 'A'.repeat(86) },
  { keyId: 'pkg-2', alg: 'ed25519', sig: 'B'.repeat(86) },
];
const DOMAINS = ['gov.kr', '*.gov.kr'];

const HOME_URL = 'https://plus.gov.kr/';
export const HISTORY_URL = 'https://plus.gov.kr/mypage/mbrAplySrvcList';
const applyUrl = (cappBizCd: string, seq: string) => `https://www.gov.kr/mw/AA040OfferMainFrm.do?capp_biz_cd=${cappBizCd}&HighCtgCD=A01010001&FAX_TYPE=N&img=02&selectedSeq=${seq}`;

export interface Gov24Doc {
  code: string;
  id: string;
  docType: string;
  name: string;
  cappBizCd: string;
  serviceName: string;
  seq: string;
  address: string;
  scope: { css: string; value: string };
  receive: { css: string; value: string };
}

const FORMS: Readonly<Record<string, Pick<Gov24Doc, 'serviceName' | 'seq' | 'address' | 'scope' | 'receive'>>> = {
  'G-01': {
    serviceName: '주민등록표 등본 발급',
    seq: '',
    address: 'I_35BDE6BE',
    scope: { css: '#I_404E8A61_0', value: '전체 발급' },
    receive: { css: '#I_90424F3E_0', value: '온라인발급(본인출력)' },
  },
  'G-02': {
    serviceName: '주민등록표 초본 발급',
    seq: '02',
    address: 'I_4E3C084E',
    scope: { css: '#I_EE21134B_0', value: '전체 발급' },
    receive: { css: '#I_BA67C64A_0', value: '온라인발급(본인출력)' },
  },
};

export const GOV24_DOCS: readonly Gov24Doc[] = GOV24_CERTS.map((d) => ({ code: d.code, id: d.id, docType: d.docType, name: d.name, cappBizCd: d.cappBizCd, ...FORMS[d.code]! }));

const lit = (s: string) => `^${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
const role = (r: string, name: string) => ({ kind: 'role' as const, role: r, name });
const css = (value: string) => ({ kind: 'css' as const, value });
type Entry = Omit<SelectorEntry, 'frame' | 'lastVerified'>;

const ROOT = 'gov24.page.root';
const SIGNED_IN = 'gov24.header.signedIn';
const FORM = 'gov24.form.root';
const SERVICE = 'gov24.form.service';
const SIDO = 'gov24.form.sido';
const SIGUNGU = 'gov24.form.sigungu';
const SCOPE = 'gov24.form.scope';
const RECEIVE = 'gov24.form.receiveMethod';
const SUBMIT = 'gov24.form.submit';
const ROWS = 'gov24.history.rows';
const HISTORY_TABLE = '온라인 신청민원 내역은 접수번호[신청일시], 민원 사무명, 부수, 처리상태 정보를 제공합니다.';

const PRINT_REVIEW = { by: 'gov24-docs', reason: '신청 확인(verify committed) 뒤 이미 처리된 서류를 여는 단계다. 새 신청이 아니다(ADR-078)' };

const pageEntries = (): Record<string, Entry> => ({
  [ROOT]: { candidates: [css('#iw_wrap')], role: 'generic', namePattern: '^$', landmark: ROOT, commits: false },
  [SIGNED_IN]: { candidates: [role('button', '로그아웃')], role: 'button', namePattern: '^로그아웃$', landmark: ROOT, commits: false, navigationOnly: true },
});

function formEntries(doc: Gov24Doc): Record<string, Entry> {
  const fixed = (c: string, fieldKey: string, value: string): Entry => ({
    candidates: [css(c)], role: 'radio', namePattern: lit(value), landmark: FORM, commits: false, fieldKey, inputType: 'radio', allowedConstants: [value],
  });
  return {
    [FORM]: { candidates: [css('#iw_container')], role: 'generic', namePattern: '^$', landmark: FORM, commits: false },
    [SERVICE]: { candidates: [css(`[aria-label="${doc.serviceName}(선택됨)"]`)], role: 'link', namePattern: lit(`${doc.serviceName}(선택됨)`), landmark: FORM, commits: false, fieldKey: 'certDoc', navigationOnly: true },
    [SIDO]: { candidates: [css(`[name="${doc.address}_sido"]`)], role: 'combobox', namePattern: '^시도 선택$', landmark: FORM, commits: false, fieldKey: 'addressSido', inputType: 'select' },
    [SIGUNGU]: { candidates: [css(`[name="${doc.address}_sigungu"]`)], role: 'combobox', namePattern: '^시군구 선택$', landmark: FORM, commits: false, fieldKey: 'addressSigungu', inputType: 'select' },
    [SCOPE]: fixed(doc.scope.css, 'certScope', doc.scope.value),
    [RECEIVE]: fixed(doc.receive.css, 'receiveMethod', doc.receive.value),
    [SUBMIT]: {
      candidates: [css('#requestBtn'), role('button', '신청하기')], expect: { visible: true, enabled: true },
      role: 'button', namePattern: '^신청하기$', landmark: FORM, commits: true, commitEffect: 'issue_document',
    },
  };
}

const historyEntries = (): Record<string, Entry> => ({
  [ROWS]: {
    candidates: [role('table', HISTORY_TABLE)], role: 'table', namePattern: lit(HISTORY_TABLE), landmark: ROOT, commits: false,
    rows: { item: 'tbody > tr', name: 'td:first-child', button: 'button.btn.xsm' }, reviewNote: PRINT_REVIEW,
  },
});

const dict = (entries: Record<string, Entry>, commit: boolean) => ({
  portal: 'gov24',
  commitEndpoints: commit ? [{ match: { method: 'POST', host: 'plus.gov.kr', pathPattern: '^/minwon/apply/jumin/api/iwcas/apply/aplyPrcs$' }, effect: 'issue_document', maxRequests: 1, encoding: 'opaque' }] : [],
  knownEndpoints: [{ method: 'POST', host: 'plus.gov.kr', pathPattern: '^/(minwon/apply/.*|api/iwcas/.*)$' }],
  entries: Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, { ...v, frame: 'main', lastVerified: VERIFIED }])),
});

function steps(doc: Gov24Doc): Step[] {
  const url = applyUrl(doc.cappBizCd, doc.seq);
  return [
    { id: 's0', type: 'checkpoint', name: 'session', expect: { exists: ROOT }, url: HOME_URL, sessionRequired: true, reentry: 'reload' },
    { id: 's2', type: 'branch', on: { exists: SIGNED_IN }, cases: { true: 's10' }, default: 's3' },
    { id: 's3', type: 'goto', url },
    { id: 's4', type: 'handoff', reason: 'login.simpleAuth', resumeAt: 's5', code: 'login.simple_auth' },
    { id: 's5', type: 'wait', for: 'selector', value: SUBMIT, timeoutMs: 60000, pace: 'slow', onFail: { retry: 0, then: 'handoff' } },
    { id: 's6', type: 'branch', on: { exists: SUBMIT }, cases: { true: 's11' }, default: 'handoff' },
    { id: 's10', type: 'goto', url },
    { id: 's10w', type: 'wait', for: 'selector', value: SUBMIT, timeoutMs: 30000 },
    { id: 's10a', type: 'checkpoint', name: 'form', expect: { exists: SUBMIT }, url, sessionRequired: true, reentry: 'reload' },
    { id: 's11', type: 'wait', for: 'selector', value: SUBMIT },
    { id: 's11t', type: 'assert', cond: { exists: SERVICE }, code: 'assert.input_mismatch', onFail: { retry: 0, then: 'handoff' } },
    { id: 's12', type: 'select', target: SCOPE, option: doc.scope.value },
    { id: 's13', type: 'select', target: RECEIVE, option: doc.receive.value },
    { id: 's19a', type: 'assert', cond: { fieldsFilled: { fields: ['addressSido', 'addressSigungu', 'certScope', 'receiveMethod'] } }, code: 'assert.fields_missing' },
    { id: 's19b', type: 'readback', fields: ['certDoc', 'addressSido', 'addressSigungu', 'certScope', 'receiveMethod'] },
    {
      id: 's19f', type: 'assert', code: 'assert.input_mismatch', onFail: { retry: 0, then: 'abort' },
      cond: { all: [
        { readbackEquals: { fieldKey: 'certDoc', ref: '$inputs.certDoc' } },
        { readbackEquals: { fieldKey: 'certScope', ref: '$inputs.scope' } },
        { readbackEquals: { fieldKey: 'receiveMethod', ref: '$inputs.receiveMethod' } },
      ] },
    },
    { id: 's20', type: 'gate', card: 'gov24.confirm', authorizes: ['s21'], waitMs: 600000 },
    { id: 's21', type: 'submit', target: SUBMIT, intent: '$intent.id', verify: 's30', onFail: { retry: 0, then: 'handoff' } },
    {
      id: 's30', type: 'verify',
      lookup: {
        playbook: GOV24_LOOKUP_ID, match: { certDoc: '$readback.certDoc' },
        window: 'today', baseline: 'pre_gate_snapshot', notCommittedPolicy: { minElapsedMs: 60000, lookups: 2 }, bind: { approvalNo: 'issueNo' },
      },
      on: { committed: 's31', not_committed: 's10a', unknown: 'handoff' },
    },
    { id: 's31', type: 'goto', url: HISTORY_URL },
    { id: 's31a', type: 'wait', for: 'selector', value: ROWS, timeoutMs: 30000 },
    { id: 's31b', type: 'pick', target: ROWS, by: '$vars.issueNo', timeoutMs: 30000, onFail: { retry: 0, then: 'abort' } },
    { id: 's32', type: 'save_pdf', strategy: 'original', docType: doc.docType, onFail: { retry: 0, then: 'abort' } },
    { id: 's34', type: 'end', status: 'success' },
  ] as Step[];
}

const manifest = (id: string, kind: 'playbook' | 'lookup', title: string, lookupsUsed: unknown[], effects: string[], version: string) => ({
  id, version, kind, portal: 'gov24', title, profileKinds: ['business'], engineRange: '>=1.0.0 <2.0.0', domains: DOMAINS, effects,
  bundlesUsed: [], lookupsUsed, contentDigests: { playbook: ZERO, selectors: ZERO, strings: ZERO }, createdAt: '2026-11-30T00:00:00+09:00', signatures: SIGS,
});

export function gov24Package(doc: Gov24Doc): PackageFiles {
  return {
    manifest: manifest(doc.id, 'playbook', 'cert.title', [{ id: GOV24_LOOKUP_ID, version: GOV24_LOOKUP_VERSION, digest: ZERO }], ['issue_document'], GOV24_VERSION),
    playbook: {
      ir: 2, id: doc.id, version: GOV24_VERSION, portal: 'gov24', profileKinds: ['business'], effects: ['issue_document'],
      inputs: {
        certDoc: { type: 'enum', values: [doc.serviceName], default: doc.serviceName },
        scope: { type: 'enum', values: [doc.scope.value], default: doc.scope.value },
        receiveMethod: { type: 'enum', values: [doc.receive.value], default: doc.receive.value },
      },
      preconditions: [{ profileHas: 'bizNo' }],
      steps: steps(doc),
      postconditions: [{ varSet: 'issueNo' }, { artifact: 'pdf' }],
      pacing: { profile: 'interactive' },
    },
    selectors: dict({ ...pageEntries(), ...formEntries(doc), ...historyEntries() }, true),
    strings: {
      'cert.title': `${doc.name} 발급`,
      'gov24.confirm': `${doc.name}${fixJosa(doc.name, '을 발급할까요?')}`,
      'login.simpleAuth': '간편인증으로 로그인해 주세요.',
    },
  } as unknown as PackageFiles;
}

const LOOKUP_ROOT = 'gov24.history.root';
const SEARCH_KEY = 'gov24.history.searchKey';
const SEARCH = 'gov24.history.searchButton';

export function gov24HistoryPackage(): PackageFiles {
  const entries: Record<string, Entry> = {
    [LOOKUP_ROOT]: { candidates: [css('#iw_container')], role: 'generic', namePattern: '^$', landmark: LOOKUP_ROOT, commits: false },
    [SEARCH_KEY]: { candidates: [role('textbox', '민원 사무명 입력')], role: 'textbox', namePattern: '^민원 사무명 입력$', landmark: LOOKUP_ROOT, commits: false, inputType: 'text' },
    [SEARCH]: { candidates: [role('button', '조회')], role: 'button', namePattern: '^조회$', landmark: LOOKUP_ROOT, commits: false, navigationOnly: true },
    [ROWS]: { candidates: [role('table', HISTORY_TABLE)], role: 'table', namePattern: lit(HISTORY_TABLE), landmark: LOOKUP_ROOT, commits: false },
  };
  return {
    manifest: manifest(GOV24_LOOKUP_ID, 'lookup', 'history.title', [], [], GOV24_LOOKUP_VERSION),
    playbook: {
      ir: 2, id: GOV24_LOOKUP_ID, version: GOV24_LOOKUP_VERSION, portal: 'gov24', profileKinds: ['business'], effects: [],
      inputs: { certDoc: { type: 'string', required: true }, window: { type: 'string', required: false } },
      steps: [
        { id: 's0', type: 'goto', url: HISTORY_URL },
        { id: 's1', type: 'wait', for: 'selector', value: SEARCH },
        { id: 's2', type: 'fill', target: SEARCH_KEY, value: '$inputs.certDoc' },
        { id: 's3', type: 'click', target: SEARCH },
        { id: 's4', type: 'wait', for: 'idle', timeoutMs: 15000 },
        { id: 's5', type: 'extract', name: 'rows', from: { a11y: { target: ROWS } } },
        { id: 's6', type: 'end', status: 'success' },
      ],
      postconditions: [],
    },
    selectors: dict(entries, false),
    strings: {
      'history.title': '서비스 신청 내역',
      'lookup.column.certDoc': '민원 사무명',
      'lookup.column.approvalNo': '접수번호[신청일시]',
      'lookup.table.complete': 'idle',
      'lookup.table.pageSize': '10',
    },
  } as unknown as PackageFiles;
}
