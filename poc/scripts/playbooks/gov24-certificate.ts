import type { PackageFiles, SelectorEntry, Step } from '@sax/engine/core';
import { fixJosa } from '../../packages/chat-core/src/fill.ts';
import { LOCALTAX_PURPOSE } from '../../packages/chat-core/src/cert-docs.ts';
import { withPriorCheck } from './hometax-certificate.ts';
import { ADDRESS_ASK, ADDRESS_ROWS, GOV24_CERTS, GOV24_SIGNED_BASELINE } from '@sax/engine';

export const GOV24_VERSION = '1.0.2';
export const GOV24_LOOKUP_ID = 'gov24.apply.history';
export const GOV24_LOOKUP_VERSION = '1.0.1';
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

type Radio = { css: string; value: string };
interface ResidentForm { kind: 'resident'; address: string; scope: Radio; receive: Radio }
interface LocalTaxForm { kind: 'localtax'; address: string; rrn: Radio; purpose: Radio; purposeText: string; receive: Radio }

export interface Gov24Doc {
  code: string;
  id: string;
  docType: string;
  name: string;
  cappBizCd: string;
  serviceName: string;
  seq: string;
  form: ResidentForm | LocalTaxForm;
}

const COMMIT_PATH = '^(/minwon/apply/[a-z]+)?/api/iwcas/apply(/v1\\.0)?/(aplyPrcs(Async|Kupload)?|stlmCvlcptAplyPrcs(Kupload)?)$';
/** 게시된 등본 1.0.0의 신청 주소. 새 판은 게시본의 신청 주소를 빼지 못한다(weakerThanSigned). 넓은 주소가 먼저라 한 신청은 한 항목에만 걸린다. */
const SIGNED_COPY_PATH = '^/minwon/apply/jumin/api/iwcas/apply/aplyPrcs$';
const FORMS: Readonly<Record<string, Pick<Gov24Doc, 'serviceName' | 'seq' | 'form'>>> = {
  'G-01': {
    serviceName: '주민등록표 등본 발급',
    seq: '',
    form: { kind: 'resident', address: 'I_35BDE6BE', scope: { css: '#I_404E8A61_0', value: '전체 발급' }, receive: { css: '#I_90424F3E_0', value: '온라인발급(본인출력)' } },
  },
  'G-02': {
    serviceName: '주민등록표 초본 발급',
    seq: '02',
    form: { kind: 'resident', address: 'I_4E3C084E', scope: { css: '#I_EE21134B_0', value: '전체 발급' }, receive: { css: '#I_BA67C64A_0', value: '온라인발급(본인출력)' } },
  },
  'G-03': {
    serviceName: '지방세 납세증명서 발급',
    seq: '',
    form: {
      kind: 'localtax', address: 'I_241B88E0', rrn: { css: '#I_462896A3_1', value: '일부표기' }, purpose: { css: '#I_D6AB841A_3', value: '그 밖의 목적' }, purposeText: 'I_1818DB9C',
      receive: { css: '#I_4754238D_0', value: '온라인발급(본인출력)' },
    },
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
const ADDR_OPEN = 'gov24.form.addressSearch';
const ADDR_QUERY = 'gov24.address.query';
const ADDR_GO = 'gov24.address.searchButton';
const ADDR_ROWS = ADDRESS_ROWS;
const ADDR_OFFICE = 'gov24.address.office';
const ADDR_BASE = 'gov24.form.address';
const ADDR_DETAIL = 'gov24.form.addressDetail';
const RRN = 'gov24.form.rrnDisclosure';
const PURPOSE = 'gov24.form.purpose';
const PURPOSE_TEXT = 'gov24.form.purposeText';
const SUBMIT = 'gov24.form.submit';
const ROWS = 'gov24.history.rows';
const ADDR_HINT = '도로명+건물번호, 지번을 입력하세요';
const OFFICE_TABLE = '관할처리기관 목록 게시판은 기관명 정보를 제공합니다.';
const HISTORY_TABLE = '온라인 신청민원 내역은 접수번호[신청일시], 민원 사무명, 부수, 처리상태 정보를 제공합니다.';

const SEARCH_ONLY = { by: 'gov24-docs', reason: '주소 검색 창의 검색어 칸이다. 검색에만 쓰고 신청 양식 값이 아니다(ADR-078)' };
const PRINT_REVIEW = { by: 'gov24-docs', reason: '신청 확인(verify committed) 뒤 이미 처리된 서류를 여는 단계다. 새 신청이 아니다(ADR-078)' };

const pageEntries = (): Record<string, Entry> => ({
  [ROOT]: { candidates: [css('#iw_wrap')], role: 'generic', namePattern: '^$', landmark: ROOT, commits: false },
  [SIGNED_IN]: { candidates: [role('button', '로그아웃')], role: 'button', namePattern: '^로그아웃$', landmark: ROOT, commits: false, navigationOnly: true },
});

const fixed = (c: string, fieldKey: string, value: string): Entry => ({
  candidates: [css(c), role('radio', value)], role: 'radio', namePattern: lit(value), landmark: FORM, commits: false, fieldKey, inputType: 'radio', allowedConstants: [value],
});
/** 정부24 주소 검색 창에는 id·name·aria가 없다(2026-12-21 실화면). */
const rowsIn = (item: string, name: string, button: string, nameBefore?: string): Entry => ({
  candidates: [css('#iw_container')], role: 'generic', namePattern: '^$', landmark: ROOT, commits: false,
  rows: { item, name, button, ...(nameBefore ? { nameBefore } : {}) },
});
const text = (c: string, name: string, fieldKey: string): Entry => ({ candidates: [css(c), role('textbox', name)], role: 'textbox', namePattern: lit(name), landmark: FORM, commits: false, fieldKey, inputType: 'text' });

function formEntries(doc: Gov24Doc): Record<string, Entry> {
  const f = doc.form;
  const common: Record<string, Entry> = {
    [FORM]: { candidates: [css('#iw_container')], role: 'generic', namePattern: '^$', landmark: FORM, commits: false },
    [RECEIVE]: fixed(f.receive.css, 'receiveMethod', f.receive.value),
    [SUBMIT]: {
      candidates: [css('#requestBtn'), role('button', '신청하기')], expect: { visible: true, enabled: true },
      role: 'button', namePattern: '^신청하기$', landmark: FORM, commits: true, commitEffect: 'issue_document',
    },
  };
  if (f.kind === 'resident') {
    return {
      [FORM]: common[FORM]!,
      [SERVICE]: { candidates: [css(`[aria-label="${doc.serviceName}(선택됨)"]`)], role: 'link', namePattern: lit(`${doc.serviceName}(선택됨)`), landmark: FORM, commits: false, fieldKey: 'certDoc', navigationOnly: true },
      [SIDO]: { candidates: [css(`[name="${f.address}_sido"]`)], role: 'combobox', namePattern: '^시도 선택$', landmark: FORM, commits: false, fieldKey: 'addressSido', inputType: 'select' },
      [SIGUNGU]: { candidates: [css(`[name="${f.address}_sigungu"]`)], role: 'combobox', namePattern: '^시군구 선택$', landmark: FORM, commits: false, fieldKey: 'addressSigungu', inputType: 'select' },
      [SCOPE]: fixed(f.scope.css, 'certScope', f.scope.value),
      [RECEIVE]: common[RECEIVE]!,
      [SUBMIT]: common[SUBMIT]!,
    };
  }
  return {
    ...common,
    [SERVICE]: { candidates: [role('heading', doc.serviceName)], role: 'heading', namePattern: lit(doc.serviceName), landmark: FORM, commits: false, fieldKey: 'certDoc' },
    [ADDR_OPEN]: { candidates: [{ ...role('button', '검색'), after: '기본주소' }], role: 'button', namePattern: '^검색$', landmark: FORM, commits: false, navigationOnly: true },
    [ADDR_QUERY]: { candidates: [role('textbox', ADDR_HINT)], role: 'textbox', namePattern: lit(ADDR_HINT), landmark: FORM, commits: false, fieldKey: '_ignore', reviewNote: SEARCH_ONLY, inputType: 'text' },
    [ADDR_GO]: rowsIn('.form-address .form-row', 'button', 'button'),
    [ADDR_ROWS]: rowsIn('ul.address-search-list > li', '.add-detail-txt', 'a.btn-address-item', '('),
    [ADDR_OFFICE]: {
      candidates: [role('table', OFFICE_TABLE)], role: 'table', namePattern: lit(OFFICE_TABLE), landmark: FORM, commits: false,
      rows: { item: 'tbody > tr', name: 'a', button: 'a' },
    },
    [ADDR_BASE]: text(`[name="${f.address}_address1"]`, '기본주소', 'addressBase'),
    [ADDR_DETAIL]: text(`[name="${f.address}_address2"]`, '상세주소', 'addressDetail'),
    [RRN]: fixed(f.rrn.css, 'rrnDisclosure', f.rrn.value),
    [PURPOSE]: fixed(f.purpose.css, 'purposeKind', f.purpose.value),
    [PURPOSE_TEXT]: text(`[name="${f.purposeText}"]`, '목적', 'purpose'),
  };
}

const historyEntries = (): Record<string, Entry> => ({
  [ROWS]: {
    candidates: [role('table', HISTORY_TABLE)], role: 'table', namePattern: lit(HISTORY_TABLE), landmark: ROOT, commits: false,
    rows: { item: 'tbody > tr', name: 'td:first-child', button: 'button[title="새 창 열림"]' }, reviewNote: PRINT_REVIEW,
  },
});

const dict = (entries: Record<string, Entry>, commits: readonly string[]) => ({
  portal: 'gov24',
  commitEndpoints: commits.map((pathPattern) => ({ match: { method: 'POST', host: 'plus.gov.kr', pathPattern }, effect: 'issue_document', maxRequests: 1, encoding: 'opaque' })),
  knownEndpoints: [{ method: 'POST', host: 'plus.gov.kr', pathPattern: '^/(minwon/apply/.*|api/iwcas/.*)$' }],
  entries: Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, { ...v, frame: 'main', lastVerified: VERIFIED }])),
});

const SUBMIT_READY = { id: 's19', type: 'wait', for: 'selector', value: SUBMIT, timeoutMs: 15000, onFail: { retry: 0, then: 'handoff' } } as Step;

function residentFill(f: ResidentForm): Step[] {
  return [
    { id: 's12', type: 'select', target: SCOPE, option: f.scope.value },
    { id: 's13', type: 'select', target: RECEIVE, option: f.receive.value },
    SUBMIT_READY,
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
  ] as Step[];
}

function localTaxFill(f: LocalTaxForm): Step[] {
  return [
    { id: 's13', type: 'wait', for: 'idle', timeoutMs: 15000, loopGuard: { max: 2 } },
    { id: 's14x', type: 'branch', on: { exists: ADDR_QUERY }, cases: { true: 's14z' }, default: 's14w' },
    { id: 's14h', type: 'handoff', reason: 'gov24.address', resumeAt: 's13', code: ADDRESS_ASK },
    { id: 's14m', type: 'handoff', reason: 'gov24.address', resumeAt: 's14r' },
    { id: 's14w', type: 'branch', on: { exists: ADDR_OPEN }, cases: { true: 's14' }, default: 's14m' },
    { id: 's14', type: 'click', target: ADDR_OPEN },
    { id: 's14a', type: 'wait', for: 'idle', timeoutMs: 15000 },
    { id: 's14y', type: 'branch', on: { exists: ADDR_QUERY }, cases: { true: 's14z' }, default: 's14m' },
    { id: 's14z', type: 'branch', on: { profileHas: 'addressSearch' }, cases: { true: 's14b' }, default: 's14h' },
    { id: 's14b', type: 'fill', target: ADDR_QUERY, value: '$profile.addressSearch' },
    { id: 's14c', type: 'pick', target: ADDR_GO, timeoutMs: 15000 },
    { id: 's14d', type: 'wait', for: 'idle', timeoutMs: 15000 },
    { id: 's14f', type: 'pick', target: ADDR_ROWS, by: '$profile.addressRoad', timeoutMs: 3000, ifNone: 's14h' },
    { id: 's14g', type: 'wait', for: 'idle', timeoutMs: 15000 },
    { id: 's14i', type: 'branch', on: { exists: ADDR_OFFICE }, cases: { true: 's14j' }, default: 's14m' },
    { id: 's14j', type: 'pick', target: ADDR_OFFICE, timeoutMs: 15000, ifNone: 's14m' },
    { id: 's14k', type: 'fill', target: ADDR_DETAIL, value: '$profile.addressDetail' },
    { id: 's14r', type: 'select', target: RRN, option: f.rrn.value },
    { id: 's15', type: 'select', target: PURPOSE, option: f.purpose.value },
    { id: 's15a', type: 'wait', for: 'selector', value: PURPOSE_TEXT, timeoutMs: 15000 },
    { id: 's15b', type: 'fill', target: PURPOSE_TEXT, value: '$inputs.purpose' },
    { id: 's16', type: 'select', target: RECEIVE, option: f.receive.value },
    SUBMIT_READY,
    { id: 's19a', type: 'assert', cond: { fieldsFilled: { fields: ['addressBase', 'rrnDisclosure', 'purposeKind', 'purpose', 'receiveMethod'] } }, code: 'assert.fields_missing' },
    { id: 's19b', type: 'readback', fields: ['certDoc', 'addressBase', 'addressDetail', 'rrnDisclosure', 'purposeKind', 'purpose', 'receiveMethod'] },
    {
      id: 's19f', type: 'assert', code: 'assert.input_mismatch', onFail: { retry: 0, then: 'abort' },
      cond: { all: [
        { readbackEquals: { fieldKey: 'certDoc', ref: '$inputs.certDoc' } },
        { readbackEquals: { fieldKey: 'rrnDisclosure', ref: '$inputs.rrnDisclosure' } },
        { readbackEquals: { fieldKey: 'purposeKind', ref: '$inputs.purposeKind' } },
        { readbackEquals: { fieldKey: 'purpose', ref: '$inputs.purpose' } },
        { readbackEquals: { fieldKey: 'receiveMethod', ref: '$inputs.receiveMethod' } },
      ] },
    },
  ] as Step[];
}

const REFUSED = 'cert.result.refused';
const CANCELLED = 'cert.result.cancelled';
const PRINT = 'cert.result.print';
const CLOSED = 'cert.result.closed';
/** 신청내역 한 행의 상태. 처리상태 칸에는 상태와 단추 글이 같이 적힌다(「처리완료 문서출력」). 남은 출력 횟수가 0이면 단추가 「열람문서」로 바뀌고, 그 창에는 출력 단추가 없어 낼 수 있는 서류를 받지 못하므로 끝난 신청이다. 접수, 처리중, 신청완료, 결제대기, 단추 없는 처리완료([문서생성중], [발급문서 등록중])는 아직 처리 중이다. */
const ROW_STATE = {
  receivedAt: 'approvalNo',
  refused: { column: 'status', patternRef: REFUSED },
  spent: { column: 'status', patternRef: CANCELLED },
  done: { column: 'status', patternRef: PRINT },
  closed: { column: 'status', patternRef: CLOSED },
} as const;

function steps(doc: Gov24Doc): Step[] {
  const url = applyUrl(doc.cappBizCd, doc.seq);
  return withPriorCheck([
    { id: 's0', type: 'checkpoint', name: 'session', expect: { exists: ROOT }, url: HOME_URL, sessionRequired: true, reentry: 'reload' },
    { id: 's2', type: 'branch', on: { exists: SIGNED_IN }, cases: { true: 's10' }, default: 's3' },
    { id: 's3', type: 'goto', url },
    { id: 's4', type: 'handoff', reason: 'login.simpleAuth', resumeAt: 's5', code: 'login.simple_auth' },
    { id: 's5', type: 'wait', for: 'selector', value: SIGNED_IN, timeoutMs: 60000, pace: 'slow', onFail: { retry: 0, then: 'handoff' } },
    { id: 's10', type: 'goto', url },
    { id: 's10w', type: 'wait', for: 'selector', value: SERVICE, timeoutMs: 30000 },
    { id: 's10a', type: 'checkpoint', name: 'form', expect: { exists: SERVICE }, url, sessionRequired: true, reentry: 'reload' },
    { id: 's11', type: 'wait', for: 'selector', value: SERVICE },
    { id: 's11t', type: 'assert', cond: { exists: SERVICE }, code: 'assert.input_mismatch', onFail: { retry: 0, then: 'handoff' } },
    ...(doc.form.kind === 'resident' ? residentFill(doc.form) : localTaxFill(doc.form)),
    { id: 's20', type: 'gate', card: 'gov24.confirm', authorizes: ['s21'], waitMs: 600000 },
    { id: 's21', type: 'submit', target: SUBMIT, intent: '$intent.id', verify: 's30', onFail: { retry: 0, then: 'handoff' } },
    {
      id: 's30', type: 'verify',
      lookup: {
        playbook: GOV24_LOOKUP_ID, match: { certDoc: '$readback.certDoc' },
        window: 'today', baseline: 'pre_gate_snapshot', notCommittedPolicy: { minElapsedMs: 60000, lookups: 2 }, bind: { approvalNo: 'issueNo', status: 'issueStatus' }, rowState: ROW_STATE,
      },
      on: { committed: 's30a', not_committed: 's10a', unknown: 'handoff' },
    },
    { id: 's30a', type: 'assert', cond: { not: { varMatches: { name: 'issueStatus', patternRef: REFUSED } } }, code: 'cert.not_issued', onFail: { retry: 0, then: 'abort' } },
    { id: 's30p', type: 'assert', cond: { varMatches: { name: 'issueStatus', patternRef: PRINT } }, code: 'cert.not_ready', onFail: { retry: 0, then: 'abort' } },
    { id: 's31', type: 'goto', url: HISTORY_URL },
    { id: 's31a', type: 'wait', for: 'selector', value: ROWS, timeoutMs: 30000 },
    { id: 's31b', type: 'pick', target: ROWS, by: '$vars.issueNo', timeoutMs: 30000, onFail: { retry: 0, then: 'abort' } },
    { id: 's32', type: 'save_pdf', strategy: 'original', docType: doc.docType, onFail: { retry: 0, then: 'abort' } },
    { id: 's34', type: 'end', status: 'success' },
  ] as Step[], 's30a');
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
        ...(doc.form.kind === 'resident'
          ? { scope: { type: 'enum', values: [doc.form.scope.value], default: doc.form.scope.value } }
          : { rrnDisclosure: { type: 'enum', values: [doc.form.rrn.value], default: doc.form.rrn.value }, purposeKind: { type: 'enum', values: [doc.form.purpose.value], default: doc.form.purpose.value }, purpose: { type: 'string', default: LOCALTAX_PURPOSE } }),
        receiveMethod: { type: 'enum', values: [doc.form.receive.value], default: doc.form.receive.value },
      },
      preconditions: [{ profileHas: 'bizNo' }],
      steps: steps(doc),
      postconditions: [{ varSet: 'issueNo' }, { artifact: 'pdf' }],
      pacing: { profile: 'interactive' },
    },
    selectors: dict({ ...pageEntries(), ...formEntries(doc), ...historyEntries() }, doc.id === GOV24_SIGNED_BASELINE ? [COMMIT_PATH, SIGNED_COPY_PATH] : [COMMIT_PATH]),
    strings: {
      'cert.title': `${doc.name} 발급`,
      'gov24.confirm': `${doc.name}${fixJosa(doc.name, '을 발급할까요?')}`,
      'login.simpleAuth': '간편인증으로 로그인해 주세요.',
      [REFUSED]: '^처리불가',
      [CANCELLED]: '^취소',
      [PRINT]: '^처리완료[\\s\\S]*문서출력',
      [CLOSED]: '^처리완료[\\s\\S]*(출력완료|열람문서|열람완료|기간만료|전자문서지갑)',
      ...(doc.form.kind === 'localtax' ? { 'gov24.address': '주소(영업소)를 넣어 주세요.' } : {}),
    },
  } as unknown as PackageFiles;
}

const LOOKUP_ROOT = 'gov24.history.root';
const SEARCH = 'gov24.history.searchButton';

export function gov24HistoryPackage(): PackageFiles {
  const entries: Record<string, Entry> = {
    [LOOKUP_ROOT]: { candidates: [css('#iw_container')], role: 'generic', namePattern: '^$', landmark: LOOKUP_ROOT, commits: false },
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
        { id: 's3', type: 'click', target: SEARCH },
        { id: 's4', type: 'wait', for: 'idle', timeoutMs: 15000 },
        { id: 's5', type: 'extract', name: 'rows', from: { a11y: { target: ROWS } } },
        { id: 's6', type: 'end', status: 'success' },
      ],
      postconditions: [],
    },
    selectors: dict(entries, []),
    strings: {
      'history.title': '서비스 신청 내역',
      'lookup.column.certDoc': '민원 사무명',
      'lookup.column.approvalNo': '접수번호[신청일시]',
      'lookup.column.status': '처리상태 툴팁 열기',
      'lookup.table.emptyText': '민원신청내역이 없습니다.',
      'lookup.table.complete': 'idle',
      'lookup.table.pageSize': '10',
    },
  } as unknown as PackageFiles;
}
