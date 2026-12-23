import fs from 'node:fs';
import path from 'node:path';
import type { PackageFiles, SelectorEntry, Step } from '@sax/engine/core';
import { INSTANT_CERTS } from '@sax/engine';

const SELECT_ONLY = '*only';

const H01_DIR = path.resolve(import.meta.dirname, '../../packages/engine/playbooks/hometax.invoice.issue');
export const H01_LOGIN_STEPS = ['s0', 's2', 's2a', 's3', 's4', 's4s', 's4a', 's4b', 's4c', 's8', 's8a', 's8b', 's4d', 's4e', 's4f', 's4g', 's4h', 's5', 's5a', 's6', 's6a', 's7', 's7a', 's7h', 's7i', 's7b', 's7c', 's7d', 's7e', 's7f', 's7j', 's7g'];
const H01_LOGIN_STRINGS = ['login.loggedIn', 'login.loggedOut', 'cert.passwordPrompt', 'cert.pickOne', 'login.certNoticeWindow', 'login.simpleAuth', 'popup.hide', 'popup.hide.idPrefix', 'popup.hide.cookie', 'popup.window.close'];
interface H01Login { steps: Step[]; entries: Record<string, SelectorEntry>; strings: Record<string, string>; closeWindows: string[]; closeLayers: { targets: string[]; until: string } }
let h01Cache: H01Login | null = null;
export function h01Login(): H01Login {
  if (h01Cache) return h01Cache;
  const read = (f: string) => JSON.parse(fs.readFileSync(path.join(H01_DIR, f), 'utf8'));
  const pb = read('playbook.json') as { steps: Step[]; closeWindows: string[]; closeLayers: { targets: string[]; until: string } };
  const sel = read('selectors.json') as { entries: Record<string, SelectorEntry> };
  const st = read('strings.ko.json') as Record<string, string>;
  const steps = H01_LOGIN_STEPS.map((id) => {
    const x = pb.steps.find((y) => y.id === id);
    if (!x) throw new Error(`H-01에 로그인 스텝이 없다: ${id}`);
    return x;
  });
  const keys = new Set<string>();
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') Object.values(x).forEach(walk);
    else if (typeof x === 'string' && Object.hasOwn(sel.entries, x)) keys.add(x);
  };
  walk(steps);
  walk(pb.closeLayers.targets);
  for (const k of [...keys]) for (let l = sel.entries[k]!.landmark; l && !keys.has(l); l = sel.entries[l]?.landmark) keys.add(l);
  const strings = Object.fromEntries(H01_LOGIN_STRINGS.map((k) => {
    if (!Object.hasOwn(st, k)) throw new Error(`H-01에 로그인 글이 없다: ${k}`);
    return [k, st[k]!];
  }));
  h01Cache = { steps, entries: Object.fromEntries([...keys].sort().map((k) => [k, sel.entries[k]!])), strings, closeWindows: pb.closeWindows, closeLayers: pb.closeLayers };
  return h01Cache;
}

export const CERT_VERSION = '1.0.5';
export const LOOKUP_ID = 'hometax.cert.issued_list';
/**
 * 1.0.1: 첫 주소를 메뉴가 여는 주소(상위 4315000000)로 고쳤다(ADR-062). 1.0.2: 민원 이름으로 찾지 않고 홈택스가 처음 보여 주는 최근 신청 목록을 읽는다.
 * 이름 검색은 표준재무제표증명을 0건으로 답한다(실화면 2026-12-22). 접수일시·행 단추 글·발급 수량 열을 더 읽는다(ADR-104).
 */
export const LOOKUP_VERSION = '1.0.2';
const VERIFIED = '2026-11-10';
const ZERO = '0'.repeat(64);
const SIGS = [
  { keyId: 'pkg-1', alg: 'ed25519', sig: 'A'.repeat(86) },
  { keyId: 'pkg-2', alg: 'ed25519', sig: 'B'.repeat(86) },
];
const DOMAINS = ['hometax.go.kr', '*.hometax.go.kr'];

interface TplEntry {
  entry: Omit<SelectorEntry, 'frame' | 'lastVerified' | 'candidates'> & { candidates?: SelectorEntry['candidates'] };
  capture?: string;
}

interface DocField {
  input: string;
  inputDef: { type: 'string' | 'enum'; required?: boolean; default?: string; values?: string[] };
  fieldKey: string;
  label: string;
  role: 'textbox' | 'combobox';
  css?: string;
  capture?: string;
  screenName?: string;
  namePattern?: string;
  screenOnly?: true;
}

/** 민원신청 처리결과 조회. 상위 메뉴는 4315000000이다(실화면 2026-11-24, 메뉴 클릭이 여는 주소와 같다. 4315050000을 상위로 쓰면 로그아웃됐다). */
export const RESULT_URL = 'https://hometax.go.kr/websquare/websquare.html?w2xPath=/ui/pp/index_pp.xml&tmIdx=43&tm2lIdx=4315000000&tm3lIdx=4315050000';
const menuUrl = (code: string) => `https://hometax.go.kr/websquare/websquare.html?w2xPath=/ui/pp/index_pp.xml&tmIdx=43&tm2lIdx=4315010000&tm3lIdx=${code}`;

export interface CertDoc {
  code: string;
  id: string;
  docType: string;
  name: string;
  title: string;
  confirm: string;
  fields: DocField[];
  menuCode: string;
  formTitle: string | null;
  submit: { name: string; css: string | null };
  version?: string;
  menuCapture?: string;
  formCapture?: string;
  css?: { language?: string; purpose?: string };
}

const HALF = ['1기', '2기'];


const objectJosa = (w: string) => {
  const c = w.replace(/\([^)]*\)$/, '').at(-1)!.charCodeAt(0) - 0xac00;
  return c >= 0 && c < 11172 && c % 28 > 0 ? '을' : '를';
};
const FORM_SEEN_CAPTURE = '사업자 로그인 양식 확인(2026-11-27): 제목, 공통 칸 id, 제출 단추. [작성완료] 뒤 신청 확인 레이어와 서류만의 칸(기간, 공개 여부) 기본값은 신청 사실이 있는 사업자로 확인';
const FORM_PERSONAL_CAPTURE = '사업자 로그인으로는 「해당 화면은 개인사업자는 이용할 수 없습니다」(2026-11-27). 대표자 개인 로그인 양식 전체';

const SEEN: Readonly<Record<string, Pick<CertDoc, 'formTitle'> & Partial<Pick<CertDoc, 'submit' | 'css'>>>> = {
  'H-31': { formTitle: '납부내역증명(납세사실증명)', submit: { name: '작성완료', css: '#mf_txppWframe_btn_apln' }, css: { language: '#mf_txppWframe_rad_type', purpose: '#mf_txppWframe_sbx_fctCerTypeCd' } },
  'H-32': { formTitle: '폐업사실증명 신청서' },
  'H-33': { formTitle: '휴업사실증명 신청서' },
  'H-34': { formTitle: '부가가치세 면세사업자 수입 금액증명 발급 신청' },
  'H-36': { formTitle: '사업자단위과세적용 종된사업장증명 신청' },
};

function instantDoc(d: (typeof INSTANT_CERTS)[number]): CertDoc {
  const seen = SEEN[d.code];
  return {
    code: d.code, id: d.id, docType: d.docType, name: d.name, title: `${d.name} 발급`, confirm: `${d.name}${objectJosa(d.name)} 발급할까요?`, fields: [],
    menuCode: d.menuCode, formTitle: null, formCapture: seen ? FORM_SEEN_CAPTURE : FORM_PERSONAL_CAPTURE,
    submit: { name: '작성완료', css: '#mf_txppWframe_btn_wrtCmpl' },
    ...seen,
  };
}

export const CERT_DOCS: readonly CertDoc[] = [
  {
    code: 'H-03', id: 'hometax.cert.biz_registration', docType: 'biz_registration_cert', name: '사업자등록증명',
    title: '사업자등록증명 발급', confirm: '사업자등록증명을 발급할까요?', fields: [],
    menuCode: '4315010800', formTitle: '사업자등록증명 발급 신청',
    submit: { name: '작성완료', css: '#mf_txppWframe_btn_wrtCmpl' }, version: '1.1.6',
  },
  {
    code: 'H-08', id: 'hometax.cert.vat_tax_base', docType: 'vat_tax_base_cert', name: '부가가치세 과세표준증명',
    title: '부가가치세 과세표준증명 발급', confirm: '부가가치세 과세표준증명을 발급할까요?',
    menuCode: '4315010500', formTitle: '부가가치세 과세표준증명원 접수', submit: { name: '신청하기', css: '#mf_txppWframe_btn_apln' }, version: '1.1.6',
    fields: [
      { input: 'periodStartYear', inputDef: { type: 'string', required: true }, fieldKey: 'taxPeriodStartYear', label: '과세기간 시작년도', screenName: '과세기간', namePattern: '^과세기간( 시작년도)?$', role: 'combobox', css: '#mf_txppWframe_sbx_txnrmStrtYear' },
      { input: 'periodStartHalf', inputDef: { type: 'enum', required: true, values: HALF }, fieldKey: 'taxPeriodStartHalf', label: '과세기간 시작년도 분기', role: 'combobox', css: '#mf_txppWframe_sbx_strtHt' },
      { input: 'periodEndYear', inputDef: { type: 'string', required: true }, fieldKey: 'taxPeriodEndYear', label: '과세기간 종료년도', role: 'combobox', css: '#mf_txppWframe_sbx_txnrmEndYear' },
      { input: 'periodEndHalf', inputDef: { type: 'enum', required: true, values: HALF }, fieldKey: 'taxPeriodEndHalf', label: '과세기간 종료년도 분기', role: 'combobox', css: '#mf_txppWframe_sbx_endHt' },
      { input: 'openDate', inputDef: { type: 'string' }, fieldKey: 'bizOpenDate', label: '발급희망개업일자', role: 'combobox', css: '#mf_txppWframe_sbx_bmanOfbDt', screenOnly: true },
    ],
  },
  {
    code: 'H-09', id: 'hometax.cert.financial_statements', docType: 'financial_statements_cert', name: '표준재무제표증명(개인/법인)',
    title: '표준재무제표증명 발급', confirm: '표준재무제표증명을 발급할까요?',
    fields: [
      { input: 'fiscalYear', inputDef: { type: 'string', required: true }, fieldKey: 'fiscalYear', label: '과세년도', role: 'textbox', css: '#mf_txppWframe_ibx_txyr' },
    ],
    menuCode: '4315011800', formTitle: '표준재무제표증명(개인/법인) 신청',
    submit: { name: '작성완료', css: '#mf_txppWframe_btn_wrtCmpl' }, version: '1.1.6',
  },
  ...INSTANT_CERTS.map(instantDoc),
];

const role = (r: string, name: string) => ({ kind: 'role' as const, role: r, name });
const lit = (s: string) => `^${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;

function pageEntries(): Record<string, TplEntry> {
  return {
    'hometax.page.root': { entry: { candidates: [{ kind: 'css', value: '#mf_wrap' }], role: 'generic', namePattern: '^$', landmark: 'hometax.page.root', commits: false } },
  };
}

const NAV_REVIEW = { by: 'engine-cert', reason: '상단 메뉴 이동(navigationOnly), 커밋 아님' };

function menuEntries(doc: CertDoc): Record<string, TplEntry> {
  return {
    'hometax.cert.menu.civil': {
      entry: { candidates: [role('link', '증명·등록·신청')], role: 'link', namePattern: '^증명·등록·신청$', landmark: 'hometax.page.root', commits: false, navigationOnly: true, reviewNote: NAV_REVIEW },
      capture: '상단 메뉴 「증명·등록·신청」 링크의 접근성 이름(R2 §4)',
    },
    'hometax.cert.menu.issue': {
      entry: { candidates: [role('link', '민원증명(발급)')], role: 'link', namePattern: '^민원증명\\(발급\\)$', landmark: 'hometax.page.root', commits: false, navigationOnly: true, reviewNote: NAV_REVIEW },
      capture: '「민원증명(발급)」(또는 「즉시발급 증명」) 하위 메뉴 이름(02 §5.1·R2 §4 표기가 다르다)',
    },
    'hometax.cert.menu.doc': {
      entry: { candidates: [role('link', doc.name)], role: 'link', namePattern: lit(doc.name), landmark: 'hometax.page.root', commits: false, navigationOnly: true },
      ...(doc.menuCapture ? { capture: doc.menuCapture } : {}),
    },
  };
}

const FORM = 'hometax.cert.form.root';
const TITLE = 'hometax.cert.form.title';

export const PURPOSES = ['입찰, 계약용', '수금용', '관공서제출용', '대출용', '여권또는비자신청용', '건강보험·국민연금공단제출용', '금융기관제출용', '신용카드발급용', '기타'];
export const SUBMIT_TO = ['금융기관', '관공서', '조합/협회', '거래처', '학교', '외교부/재외공관/재외동포청', '기타'];
const RECEIVE = '인터넷발급(프린터출력)';
const COPIES = '1매';
const ALERT = 'hometax.cert.alert';
const FORM_READY = 'hometax.cert.form.applicantBizNo';
const FORM_CHECKPOINT = 's10a';
const CONFIRM_LAYER = 'hometax.cert.confirm.root';
const CONFIRM_APPLY = 'hometax.cert.confirm.apply';
const CONFIRM_WAIT_MS = 30_000;

function formEntries(doc: CertDoc): Record<string, TplEntry> {
  const box = (name: string, r: string, fieldKey: string, inputType: SelectorEntry['inputType'], css: string | null, capture: string | undefined, extra: Partial<SelectorEntry> = {}): TplEntry => ({
    entry: { candidates: [...(css ? [{ kind: 'css' as const, value: css }] : []), role(r, name)], role: r, namePattern: lit(name), landmark: FORM, commits: false, fieldKey, ...(inputType ? { inputType } : {}), ...extra },
    ...(capture ? { capture } : {}),
  });
  const shown = (css: string, fieldKey: string, landmark: string, role = 'generic'): TplEntry => ({ entry: { candidates: [{ kind: 'css', value: css }], role, namePattern: '^$', landmark, commits: false, fieldKey, inputType: 'text' } });
  const radios = (css: string, fieldKey: string, extra: Partial<SelectorEntry> = {}): TplEntry => ({ entry: { candidates: [{ kind: 'css', value: css }], role: 'generic', namePattern: '^$', landmark: FORM, commits: false, fieldKey, inputType: 'radio', ...extra } });
  const out: Record<string, TplEntry> = {
    [FORM]: { entry: { candidates: [{ kind: 'css', value: '#mf_txppWframe' }], role: 'generic', namePattern: '^$', landmark: 'hometax.page.root', commits: false } },
    ...(doc.formTitle ? { [TITLE]: { entry: { candidates: [role('heading', doc.formTitle)], role: 'heading', namePattern: lit(doc.formTitle), landmark: FORM, commits: false } } } : {}),
    'hometax.cert.form.docName': shown('#mf_wfHeader_spn_third', 'certDoc', 'hometax.cert.form.docName', 'strong'),
    'hometax.cert.form.applicantBizNo': shown('#mf_txppWframe_pfm_UTECAAA0Z001_tbx_cvaAplnBscBsno', 'supplierBizNo', FORM, 'paragraph'),
    'hometax.cert.form.applicantName': shown('#mf_txppWframe_pfm_UTECAAA0Z001_tbx_cvaAplnBscTnm', 'supplierName', FORM, 'paragraph'),
    'hometax.cert.form.language': radios(doc.css?.language ?? '#mf_txppWframe_rad_englCvaAplnYn', 'certLanguage', { allowedConstants: ['한글증명'] }),
    'hometax.cert.form.purpose': box('사용용도', 'combobox', 'certPurpose', 'select', doc.css?.purpose ?? '#mf_txppWframe_sbx_cvaDcumUseUsgCd', undefined),
    'hometax.cert.form.submitTo': box('제출처', 'combobox', 'certSubmitTo', 'select', '#mf_txppWframe_sbx_cvaDcumSbmsOrgnClCd', undefined),
    'hometax.cert.form.rrnDisclosure': radios('#mf_txppWframe_pfm_UTECAAA0Z002_rad_cvaAplnRecptResNoOpYn', 'rrnDisclosure'),
    'hometax.cert.form.receiveMethod': box('수령방법', 'combobox', 'receiveMethod', 'select', '#mf_txppWframe_pfm_UTECAAA0Z002_sbx_cvaAplnRecptMthd', undefined, { allowedConstants: [RECEIVE] }),
    'hometax.cert.form.copies': box('발급희망수량', 'combobox', 'copies', 'select', '#mf_txppWframe_pfm_UTECAAA0Z002_sbx_cvaAplnRecptIsnHopeQty', undefined, { allowedConstants: [COPIES] }),
  };
  for (const f of doc.fields) out[`hometax.cert.form.${f.input}`] = box(f.screenName ?? f.label, f.role, f.screenOnly ? '_ignore' : f.fieldKey, f.role === 'textbox' ? 'text' : 'select', f.css ?? null, f.capture, { ...(f.namePattern ? { namePattern: f.namePattern } : {}), ...(f.screenOnly ? { allowedConstants: [SELECT_ONLY], reviewNote: { by: 'cert-docs', reason: `${f.label}: 화면이 정한 값, 선택지가 하나일 때만 고른다(*only)` } } : {}) });
  out['hometax.cert.form.issueButton'] = {
    entry: {
      candidates: [...(doc.submit.css ? [{ kind: 'css' as const, value: doc.submit.css }] : []), role('button', doc.submit.name)], expect: { visible: true, enabled: true },
      role: 'button', namePattern: lit(doc.submit.name), landmark: FORM, commits: true, commitEffect: 'issue_document',
    },
  };
  out[ALERT] = alertEntry();
  return out;
}

const dict = (entries: Record<string, TplEntry>, commit: boolean) => ({
  portal: 'hometax',
  commitEndpoints: [] as unknown[],
  knownEndpoints: commit ? [{ method: 'GET', pathPattern: '^/websquare/.*$' }, { method: 'GET', pathPattern: '^/MagicLine4XML/.*$' }, { method: 'POST', pathPattern: '^/wqAction\\.do$' }, { method: 'POST', pathPattern: '^/permission\\.do$' }] : [],
  entries: {
    ...h01Login().entries,
    ...Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, { ...v.entry, candidates: v.entry.candidates ?? [], frame: 'main', lastVerified: VERIFIED }])),
  },
});

const RESULT_ROWS = 'hometax.cert.result.rows';
const TAIL_START = 's30r';
const REFUSED = 'cert.result.refused';
/** 발급 확인과 신청 전 확인이 신청 행의 접수번호와 행 단추 글(출력·처리(발급)불가)을 묶는다. */
export const VERIFY_BIND = { approvalNo: 'issueNo', action: 'issueAction' } as const;
const RESULT_SCREEN = 'hometax.cert.result.screen';
const RESULT_FIRST_ROW = 'hometax.cert.result.firstRow';
const SCREEN_RESULT = 'cert.result.screen';
const SCREEN_ANY = 'cert.result.anyScreen';
const PRINT = 'cert.result.print';
const SPENT = 'cert.result.spent';
const CLOSED = 'cert.result.closed';
/** 처리결과 조회 한 행의 상태(실화면 2026-12-22 녹화 5개). 받은 증명은 발급 수량이 0/1에서 1/1이 되고, 거절된 신청도 처리상태는 처리완료다. */
export const ROW_STATE = {
  receivedAt: 'receivedAt',
  refused: { column: 'action', patternRef: REFUSED },
  spent: { column: 'issued', patternRef: SPENT },
  done: { column: 'action', patternRef: PRINT },
  closed: { column: 'status', patternRef: CLOSED },
} as const;
/** 신청 전 확인(prior)과 발급 뒤 구간이 쓰는 글: 행 단추, 발급 수량, 처리상태, 처리결과 조회 화면 이름(머리말 위치 표시)과 아무 화면 이름. */
export const TAIL_STRINGS: Readonly<Record<string, string>> = {
  [REFUSED]: '^(처리\\(발급\\)|처리|발급)불가$',
  [PRINT]: '^출력$',
  [SPENT]: '^[1-9][0-9]*/[0-9]+$',
  [CLOSED]: '^처리완료$',
  [SCREEN_RESULT]: '^민원신청 처리결과 조회$',
  [SCREEN_ANY]: '^.+$',
};

/**
 * 머리말 알림 레이어(div#mf_wfHeader_info<n>, 역할 없음)의 글. 메뉴 권한이 없으면 홈택스가 양식 대신 이 알림을 띄운다
 * (실화면 2026-12-22 납세증명서 「해당 화면은 개인사업자는 이용할 수 없습니다.」). 레이어 닫기 단추는 closeLayers 대상이라 양식 확인 뒤에만 닫힌다.
 */
function alertEntry(): TplEntry {
  return {
    entry: { candidates: [{ kind: 'css', value: '[id$="_wframe_tbx_message"]' }], expect: { visible: true }, role: 'paragraph', namePattern: '^$', landmark: ALERT, commits: false },
    capture: '보이는 알림 레이어 글 p#mf_wfHeader_info<n>_wframe_tbx_message(실화면 2026-12-22). 양식 전에는 이 레이어 하나만 뜬다',
  };
}
const WARN_LAYER = 'hometax.cert.result.warn.root';
const WARN_YES = 'hometax.cert.result.warn.yes';

/**
 * 발급 확인 뒤 원본 서류 PDF(ADR-062). 처리결과 조회에서 접수번호가 같은 행의 [출력] → 위변조 경고 「예」 → 홈택스가 연 원본 뷰어에서
 * 금고가 원본 PDF를 받는다(save_pdf original). 「예」가 발급수량을 쓰고 같은 건을 다시 열 수 없으므로(「이미 발급이 완료되었습니다」) 재시도하지 않는다.
 */
/**
 * 처리결과 조회 주소로 가서 어느 화면에 왔는지 본다: 결과 목록이 보이거나, 머리말 화면 이름이 다른 화면이면 기다림을 멈춘다.
 * 홈택스가 화면을 연 직후 스스로 다른 메뉴를 열 수 있다(실화면 2026-12-22 납부내역증명: 메뉴 정보를 받은 뒤 홈택스 스크립트가
 * 「발급 목록조회」(전자세금계산서)를 눌렀다). 그때 30초 동안 목록을 기다리지 않고 cert.result_page_moved로 바로 끝낸다.
 */
function resultList(id: string): Step[] {
  const landed = { any: [{ exists: RESULT_FIRST_ROW }, { all: [{ textMatches: { target: RESULT_SCREEN, patternRef: SCREEN_ANY } }, { not: { textMatches: { target: RESULT_SCREEN, patternRef: SCREEN_RESULT } } }] }] };
  return [
    { id, type: 'goto', url: RESULT_URL },
    { id: `${id}a`, type: 'wait', for: 'cond', until: landed, timeoutMs: 30000, onFail: { retry: 0, then: 'abort' } },
    { id: `${id}m`, type: 'assert', cond: { exists: RESULT_FIRST_ROW }, code: 'cert.result_page_moved', onFail: { retry: 0, then: 'abort' } },
  ] as Step[];
}

export function originalPdfTail(docType: string): Step[] {
  return [
    { id: TAIL_START, type: 'assert', cond: { not: { varMatches: { name: 'issueAction', patternRef: REFUSED } } }, code: 'cert.not_issued', onFail: { retry: 0, then: 'abort' } },
    { id: 's30p', type: 'assert', cond: { varMatches: { name: 'issueAction', patternRef: PRINT } }, code: 'cert.not_ready', onFail: { retry: 0, then: 'abort' } },
    ...resultList('s31'),
    { id: 's31b', type: 'pick', target: RESULT_ROWS, by: '$vars.issueNo', timeoutMs: 30000, onFail: { retry: 0, then: 'abort' } },
    { id: 's31c', type: 'wait', for: 'selector', value: WARN_YES, timeoutMs: 15000, onFail: { retry: 0, then: 'abort' } },
    { id: 's31d', type: 'click', target: WARN_YES, onFail: { retry: 0, then: 'abort' } },
    { id: 's32', type: 'save_pdf', strategy: 'original', docType, onFail: { retry: 0, then: 'abort' } },
    { id: 's34', type: 'end', status: 'success' },
  ] as Step[];
}

/**
 * 로그인 뒤 첫 이동(s10 goto) 앞에 신청 목록 확인을 둔다(ADR-104). 앞서 낸 같은 신청이 있으면 새로 신청하지 않고 발급 뒤 구간이 그 행을 받는다.
 * 이동은 s10g가 된다. 이미 있으면 그대로 둔다.
 */
export function withPriorCheck(steps: Step[], found = TAIL_START): Step[] {
  const at = steps.findIndex((s) => s.id === 's10');
  if (at < 0) throw new Error('s10이 없다');
  const go = steps[at]!.type === 'goto' ? { ...steps[at]!, id: 's10g' } : null;
  if (!go && steps[at + 1]?.id !== 's10g') throw new Error('s10이 이동이 아니다');
  const prior = { id: 's10', type: 'prior', of: 's30', match: { certDoc: '$inputs.certDoc' }, on: { found, none: 's10g' }, onFail: { retry: 0, then: 'abort' } } as Step;
  return [...steps.slice(0, at), prior, ...(go ? [go] : []), ...steps.slice(at + 1)];
}

const PRINT_REVIEW = { by: 'cert-docs', reason: '발급 확인(verify committed) 뒤 이미 발급된 증명의 원본 PDF를 받는 단계다. 새 신청이 아니다(ADR-062)' };

export function resultEntries(): Record<string, TplEntry> {
  return {
    [RESULT_ROWS]: {
      entry: {
        candidates: [{ kind: 'css', value: '#mf_txppWframe_gen_cvaInf' }], role: 'list', namePattern: '^$', landmark: 'hometax.page.root', commits: false,
        rows: { item: '#mf_txppWframe_gen_cvaInf > li', name: '[id$="_tbx_rcatNo"]', button: 'input[id$="_btn_cvaDcumGranMthdNm"]' }, reviewNote: PRINT_REVIEW,
      },
      capture: '민원신청 처리결과 조회 결과 목록(li 행, 접수번호 tbx_rcatNo, 행 단추 btn_cvaDcumGranMthdNm 「출력」). 최근 신청이 맨 위(실화면 2026-11-24)',
    },
    [RESULT_FIRST_ROW]: {
      entry: { candidates: [{ kind: 'css', value: '#mf_txppWframe_gen_cvaInf_0_tbx_rcatNo' }], role: 'link', namePattern: '^[0-9][0-9-]*$', landmark: 'hometax.page.root', commits: false },
      capture: '결과 목록 첫 행의 접수번호 링크 a#…_gen_cvaInf_0_tbx_rcatNo(href javascript:, title 「새창열림」, 글은 접수번호, 실화면 2026-12-22 녹화). 빈 목록 상자(ul)는 화면이 열리자마자 있으므로, 처리결과 조회에 왔다는 표시는 이 행이다',
    },
    [RESULT_SCREEN]: {
      entry: { candidates: [{ kind: 'css', value: '#mf_wfHeader_spn_third' }], role: 'strong', namePattern: '^$', landmark: 'hometax.page.root', commits: false, inputType: 'text' },
      capture: '머리말 위치 표시의 화면 이름 strong#mf_wfHeader_spn_third: 처리결과 조회면 「민원신청 처리결과 조회」, 홈택스가 옮긴 화면이면 그 이름(실화면 2026-12-22 「발급 목록조회」)',
    },
    [WARN_LAYER]: { entry: { candidates: [{ kind: 'css', value: '#mf_txppWframe_UTECAAP0A024' }], role: 'generic', namePattern: '^$', landmark: WARN_LAYER, commits: false } },
    [WARN_YES]: {
      entry: {
        candidates: [{ kind: 'css', value: '#mf_txppWframe_UTECAAP0A024_wframe_btn_yes' }, role('button', '예')], expect: { visible: true, enabled: true },
        role: 'button', namePattern: '^예$', landmark: WARN_LAYER, commits: false, reviewNote: PRINT_REVIEW,
      },
      capture: '「국세증명 위·변조 방지를 위한 경고 안내문」 레이어의 「예」. 누르면 원본 뷰어(clipreport.do) 창이 뜬다',
    },
  };
}

function steps(doc: CertDoc): Step[] {
  const docFill: Step[] = doc.fields.map((f, i) => (f.role === 'textbox'
    ? { id: `s16${String.fromCharCode(97 + i)}`, type: 'fill', target: `hometax.cert.form.${f.input}`, value: `$inputs.${f.input}` }
    : { id: `s16${String.fromCharCode(97 + i)}`, type: 'select', target: `hometax.cert.form.${f.input}`, option: f.screenOnly ? SELECT_ONLY : `$inputs.${f.input}` }) as Step);
  const asked = doc.fields.filter((f) => !f.screenOnly);
  const isDate = (f: DocField) => /Date$/.test(f.fieldKey);
  const docEq = asked.filter((f) => !isDate(f)).map((f) => ({ readbackEquals: { fieldKey: f.fieldKey, ref: `$inputs.${f.input}` } }));
  const dateEq: Step[] = asked.filter(isDate).map((f, i) => ({
    id: `s18${String.fromCharCode(97 + i)}`, type: 'assert', cond: { readbackEquals: { fieldKey: f.fieldKey, ref: `$inputs.${f.input}` } }, code: 'assert.input_mismatch', onFail: { retry: 0, then: 'abort' },
  }) as Step);
  return [
    ...h01Login().steps,
    { id: 's10', type: 'goto', url: menuUrl(doc.menuCode) },
    { id: FORM_CHECKPOINT, type: 'checkpoint', name: 'form', expect: { any: [{ exists: FORM_READY }, { exists: ALERT }] }, url: menuUrl(doc.menuCode), sessionRequired: true, reentry: 'reload' },
    { id: 's10x', type: 'assert', cond: { not: { textMatches: { target: ALERT, patternRef: 'cert.block.personalOnly' } } }, code: 'portal.personal_login_required', onFail: { retry: 0, then: 'abort' } },
    { id: 's11', type: 'wait', for: 'selector', value: FORM },
    ...(doc.formTitle ? [{ id: 's11t', type: 'assert', cond: { exists: TITLE }, code: 'assert.input_mismatch', onFail: { retry: 0, then: 'handoff' } } as Step] : []),
    { id: 's12', type: 'select', target: 'hometax.cert.form.language', option: '$inputs.certLanguage' },
    { id: 's13', type: 'select', target: 'hometax.cert.form.purpose', option: '$inputs.purpose' },
    { id: 's13b', type: 'select', target: 'hometax.cert.form.submitTo', option: '$inputs.submitTo' },
    { id: 's14', type: 'select', target: 'hometax.cert.form.rrnDisclosure', option: '$inputs.rrnDisclosure' },
    { id: 's15', type: 'select', target: 'hometax.cert.form.receiveMethod', option: RECEIVE },
    { id: 's15b', type: 'select', target: 'hometax.cert.form.copies', option: COPIES },
    ...docFill,
    { id: 's19a', type: 'assert', cond: { fieldsFilled: { fields: ['certDoc', 'certPurpose', 'certSubmitTo', 'rrnDisclosure', 'receiveMethod', 'copies', ...asked.map((f) => f.fieldKey)] } }, code: 'assert.fields_missing' },
    { id: 's19b', type: 'readback', fields: ['certDoc', 'supplierBizNo', 'supplierName', 'certLanguage', 'certPurpose', 'certSubmitTo', 'rrnDisclosure', 'receiveMethod', 'copies', ...asked.map((f) => f.fieldKey)] },
    { id: 's19c', type: 'assert', cond: { readbackEquals: { fieldKey: 'supplierBizNo', ref: '$profile.bizNo' } }, code: 'assert.supplier_mismatch', onFail: { retry: 0, then: 'abort' } },
    {
      id: 's19f', type: 'assert', code: 'assert.input_mismatch', onFail: { retry: 0, then: 'abort' },
      cond: { all: [
        { readbackEquals: { fieldKey: 'certDoc', ref: '$inputs.certDoc' } },
        { readbackEquals: { fieldKey: 'certLanguage', ref: '$inputs.certLanguage' } },
        { readbackEquals: { fieldKey: 'certPurpose', ref: '$inputs.purpose' } },
        { readbackEquals: { fieldKey: 'certSubmitTo', ref: '$inputs.submitTo' } },
        { readbackEquals: { fieldKey: 'rrnDisclosure', ref: '$inputs.rrnDisclosure' } },
        ...docEq,
      ] },
    },
    ...dateEq,
    { id: 's20', type: 'gate', card: 'cert.confirm', authorizes: ['s21'], waitMs: 600000 },
    { id: 's21', type: 'submit', target: 'hometax.cert.form.issueButton', intent: '$intent.id', verify: 's30', onFail: { retry: 0, then: 'handoff' } },
    {
      id: 's30', type: 'verify',
      lookup: {
        playbook: LOOKUP_ID,
        match: { certDoc: '$readback.certDoc' },
        window: 'today', baseline: 'pre_gate_snapshot', notCommittedPolicy: { minElapsedMs: 60000, lookups: 2 }, bind: VERIFY_BIND, rowState: ROW_STATE,
      },
      failSignals: [{ css: '#errorDialog', text: '^(발급|신청)(이|에) 실패했습니다.*$' }],
      on: { committed: TAIL_START, not_committed: 's10a', unknown: 'handoff' },
    },
    ...originalPdfTail(doc.docType),
  ] as Step[];
}

function inputs(doc: CertDoc): Record<string, unknown> {
  return {
    certDoc: { type: 'enum', values: [doc.name], default: doc.name },
    certLanguage: { type: 'enum', values: ['한글증명'], default: '한글증명' },
    purpose: { type: 'enum', required: true, values: PURPOSES },
    submitTo: { type: 'enum', required: true, values: SUBMIT_TO },
    rrnDisclosure: { type: 'enum', values: ['공개', '비공개'], default: '비공개' },
    ...Object.fromEntries(doc.fields.filter((f) => !f.screenOnly).map((f) => [f.input, f.inputDef])),
  };
}

const strings = (doc: CertDoc): Record<string, string> => ({
  'cert.title': doc.title,
  'cert.confirm': doc.confirm,
  ...h01Login().strings,
  'cert.block.personalOnly': '^.*해당 화면은 개인사업자는 이용할 수 없습니다\\..*$',
  ...TAIL_STRINGS,
});

function manifest(id: string, kind: 'playbook' | 'lookup', title: string, lookupsUsed: unknown[], bundles: unknown[], effects: string[], version = CERT_VERSION) {
  return {
    id, version, kind, portal: 'hometax', title, profileKinds: ['business'], engineRange: '>=1.0.0 <2.0.0', domains: DOMAINS, effects,
    bundlesUsed: bundles, lookupsUsed, contentDigests: { playbook: ZERO, selectors: ZERO, strings: ZERO }, createdAt: '2026-11-09T00:00:00+09:00', signatures: SIGS,
  };
}

export function certPackage(doc: CertDoc): PackageFiles {
  const entries = { ...pageEntries(), ...menuEntries(doc), ...formEntries(doc), ...resultEntries() };
  return withConfirmLayer({
    manifest: manifest(doc.id, 'playbook', 'cert.title', [{ id: LOOKUP_ID, version: LOOKUP_VERSION, digest: ZERO }], [], ['issue_document'], doc.version),
    playbook: {
      ir: 2, id: doc.id, version: doc.version ?? CERT_VERSION, portal: 'hometax', profileKinds: ['business'], effects: ['issue_document'], inputs: inputs(doc),
      preconditions: [{ profileHas: 'signMethod' }, { profileHas: 'bizNo' }],
      steps: withPriorCheck(steps(doc)),
      postconditions: [{ varSet: 'issueNo' }, { artifact: 'pdf' }],
      pacing: { profile: 'interactive' },
      closeWindows: h01Login().closeWindows,
      closeLayers: { targets: h01Login().closeLayers.targets, until: FORM_CHECKPOINT },
    },
    selectors: dict(entries, true),
    strings: strings(doc),
  } as unknown as PackageFiles, 'hometax.cert.form.issueButton');
}

const CONFIRM_SEEN = '실화면 2026-11-18 사업자등록증명, 2026-12-21 부가가치세 과세표준증명';

function confirmEntries(): Record<string, SelectorEntry> {
  const at = { frame: 'main', lastVerified: VERIFIED } as const;
  return {
    [CONFIRM_LAYER]: { candidates: [{ kind: 'css', value: '#mf_txppWframe_UTECAAA0A016' }], role: 'generic', namePattern: '^$', landmark: CONFIRM_LAYER, commits: false, ...at },
    [CONFIRM_APPLY]: {
      candidates: [{ kind: 'css', value: '#mf_txppWframe_UTECAAA0A016_wframe_btn_sbms' }, role('button', '신청하기')], expect: { visible: true, enabled: true },
      role: 'button', namePattern: '^신청하기$', landmark: CONFIRM_LAYER, commits: true, commitEffect: 'issue_document', ...at,
      reviewNote: { by: 'cert-docs', reason: `양식 단추가 연 신청 확인 레이어(UTECAAA0A016, 「…작성이 완료되었어요. 신청하시겠습니까?」)의 [신청하기]가 실제 신청이다(${CONFIRM_SEEN}). submit 무장 구간에서만 누른다` },
    },
  } as Record<string, SelectorEntry>;
}

/**
 * 민원증명 신청 확인 레이어. 양식 단추([작성완료]·[신청하기])가 레이어를 열고 레이어의 [신청하기]가 신청이다.
 * 승인 뒤 양식 단추를 submit하고 같은 무장 구간에서 레이어의 [신청하기]를 누른다(signFlow.openTargets). 이미 바뀌었으면 그대로 둔다.
 */
export function withConfirmLayer(f: PackageFiles, formButton: string): PackageFiles {
  const pb = f.playbook as unknown as { steps: Step[] };
  const sel = f.selectors as unknown as { entries: Record<string, SelectorEntry> };
  if (!sel.entries[formButton]?.commits) throw new Error(`${f.manifest.id}: 양식 단추 ${formButton}이 커밋 항목이 아니다`);
  for (const [k, e] of Object.entries(confirmEntries())) {
    delete sel.entries[k];
    sel.entries[k] = e;
  }
  const submit = pb.steps.find((s) => s.type === 'submit' && s.target === formButton);
  if (!submit) throw new Error(`${f.manifest.id}: ${formButton}을 누르는 submit이 없다`);
  Object.assign(submit, { signFlow: { method: '$profile.signMethod', openTargets: [CONFIRM_APPLY], maxWaitMs: CONFIRM_WAIT_MS } });
  return f;
}

export const LOGIN_IDS = new Set(['s1', 's90', 's91', 's92', 's93', ...H01_LOGIN_STEPS]);
const OLD_LOGIN_KEYS = ['hometax.nav.home', 'hometax.login.root', 'hometax.login.startButton', 'hometax.login.simpleAuthButton', 'hometax.captcha.image', 'hometax.captcha.input', 'hometax.captcha.submit'];

/** 손으로 쓴 H-04 패키지의 발급 뒤 구간을 원본 PDF 구간(originalPdfTail)으로 바꾼다. 이미 바뀌었으면 그대로 둔다. */
export function withOriginalPdf(f: PackageFiles, docType: string, docName: string, version: string): PackageFiles {
  const pb = f.playbook as unknown as { steps: Step[]; version: string };
  const at = pb.steps.findIndex((s) => s.id === TAIL_START || s.id === 's31');
  if (at < 0) throw new Error(`${f.manifest.id}: s31이 없다`);
  pb.steps = withPriorCheck([...pb.steps.slice(0, at), ...originalPdfTail(docType)]);
  const inputs = (pb as unknown as { inputs: Record<string, unknown> }).inputs;
  delete inputs.issueNo;
  inputs.certDoc = { type: 'enum', values: [docName], default: docName };
  const v = pb.steps.find((s) => s.type === 'verify' && s.lookup.playbook === LOOKUP_ID);
  if (v?.type !== 'verify') throw new Error(`${f.manifest.id}: ${LOOKUP_ID} 발급 확인이 없다`);
  v.lookup.bind = VERIFY_BIND;
  v.lookup.rowState = ROW_STATE;
  v.on.committed = TAIL_START;
  Object.assign(f.strings as Record<string, string>, TAIL_STRINGS);
  pb.version = version;
  f.manifest.version = version;
  f.manifest.lookupsUsed = f.manifest.lookupsUsed.map((l) => (l.id === LOOKUP_ID ? { ...l, version: LOOKUP_VERSION } : l));
  const sel = f.selectors as unknown as { entries: Record<string, SelectorEntry> };
  const used = new Set<string>();
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') Object.values(x).forEach(walk);
    else if (typeof x === 'string' && Object.hasOwn(sel.entries, x)) used.add(x);
  };
  walk(pb);
  for (const k of Object.keys(sel.entries)) if (/\.(result|doc)\./.test(k) && !used.has(k)) delete sel.entries[k];
  for (const [k, v] of Object.entries(resultEntries())) sel.entries[k] = { ...v.entry, candidates: v.entry.candidates ?? [], frame: 'main', lastVerified: '2026-11-24' } as SelectorEntry;
  return f;
}

/**
 * 양식 확인(checkpoint)은 양식 칸(ready)이나 머리말 알림이 보일 때까지 기다리고, 레이어 닫기(closeLayers)는 그 확인에서 멈춘다.
 * 빈 양식 틀(#mf_txppWframe)은 메뉴 권한 확인 전에 이미 있어 기준이 되지 못하고, 알림 닫기 단추는 closeLayers 대상이다(실화면 2026-12-22).
 */
export function withFormCheck(f: PackageFiles, checkpoint: string, ready: string): PackageFiles {
  const pb = f.playbook as unknown as { steps: Step[]; closeLayers?: { targets: string[]; until: string } };
  const cp = pb.steps.find((s) => s.id === checkpoint);
  if (cp?.type !== 'checkpoint') throw new Error(`${f.manifest.id}: ${checkpoint}가 checkpoint가 아니다`);
  cp.expect = { any: [{ exists: ready }, { exists: ALERT }] };
  if (pb.closeLayers) pb.closeLayers.until = checkpoint;
  const sel = f.selectors as unknown as { entries: Record<string, SelectorEntry> };
  sel.entries[ALERT] = { ...alertEntry().entry, candidates: alertEntry().entry.candidates ?? [], frame: 'main', lastVerified: '2026-12-22' } as SelectorEntry;
  return f;
}

export function withH01Login(f: PackageFiles): PackageFiles {
  const h = h01Login();
  const pb = f.playbook as unknown as { steps: Step[]; closeWindows?: string[]; closeLayers?: unknown };
  const end = pb.steps.findIndex((s) => s.id === 's10');
  if (end < 0) throw new Error(`${f.manifest.id}: 로그인 뒤 s10이 없다`);
  pb.steps = [...h.steps, ...pb.steps.slice(end).filter((s) => !LOGIN_IDS.has(s.id))];
  pb.closeWindows = h.closeWindows;
  pb.closeLayers = { targets: h.closeLayers.targets, until: 's12' };
  const sel = f.selectors as unknown as { entries: Record<string, SelectorEntry> };
  for (const k of OLD_LOGIN_KEYS) delete sel.entries[k];
  const own = JSON.stringify(pb.steps);
  for (const k of Object.keys(sel.entries)) if (k.startsWith('hometax.header.') && !Object.hasOwn(h.entries, k) && !own.includes(`"${k}"`)) delete sel.entries[k];
  sel.entries = { ...sel.entries, ...h.entries, 'hometax.page.root': { ...pageEntries()['hometax.page.root']!.entry, candidates: pageEntries()['hometax.page.root']!.entry.candidates!, frame: 'main', lastVerified: VERIFIED } as SelectorEntry };
  const st = f.strings as Record<string, string>;
  for (const k of ['captcha.prompt', 'hometax.login.successMarker']) delete st[k];
  Object.assign(st, h.strings);
  f.manifest.bundlesUsed = f.manifest.bundlesUsed.filter((b) => b.id !== 'screen_state' && (b.id !== 'form_ready' || pb.steps.some((s) => s.type === 'decide')));
  return f;
}

export function captureList(): string {
  const rows: string[] = [];
  const seen = new Set<string>();
  const add = (pkg: string, entries: Record<string, TplEntry>) => {
    for (const [k, v] of Object.entries(entries)) {
      if (!v.capture) continue;
      const key = `${k}|${v.capture}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(`| ${pkg} | \`${k}\` | ${v.capture} |`);
    }
  };
  rows.push(`| 공통 | \`${CONFIRM_APPLY}\` | [신청하기]을 누른 뒤: 전자서명 창이 뜨는지(뜨면 signFlow readyTarget·doneTarget을 더한다), wqAction actionId(HAR → commitEndpoints). 접수가 실제로 생기므로 사용자 승인 뒤 |`);
  for (const d of CERT_DOCS) {
    add(d.code, { ...menuEntries(d), ...formEntries(d) });
    if (d.formCapture) rows.push(`| ${d.code} | 양식 | ${d.name}: ${d.formCapture} |`);
  }
  return [
    '# 홈택스 즉시발급 민원증명(H-04를 뺀 전부) 실기기 캡처 목록',
    '',
    '`scripts/playbooks/hometax-certificate.ts`가 만든다(손으로 고치지 않는다). 셀렉터는 실제 화면과 대조하지 않았다. 아래 항목을 실기기에서 캡처(접근성 트리·스크린숏·HAR)해 채운다.',
    '',
    '2026-11-10 캡처(로그인 뒤 양식, 개인사업자 사업자 인증서)로 H-03·H-08의 칸 id·선택지·제출 버튼·메뉴 주소를 채웠다. 아래는 아직 남은 것이다.',
    '',
    '공통 흐름에서 확인할 것:',
    '- 민원증명 발급 로그인 수단(공동·금융인증서, 사업자용 간편인증 가능 여부, S16). 납세증명서·소득금액증명은 개인사업자 로그인으로 막힌다(대표자 개인 로그인 필요)',
    '- 양식 단추([작성완료]·[신청하기])는 신청 확인 레이어(UTECAAA0A016)를 연다. 레이어의 [신청하기]가 신청이다(`withConfirmLayer`). 그 뒤 전자서명 창이 뜨는지(뜨면 submit에 signFlow를 더한다)',
    '- 발급 요청의 `wqAction.do` actionId(HAR) → `commitEndpoints`',
    '- 발급 실패 안내의 요소와 문구 → verify `failSignals`(지금은 H-01과 같은 자리표시 `#errorDialog`)',
    '- PDF 경로: [출력]·[PDF 저장]·인쇄 대화상자 중 무엇이 되는지 → `save_pdf.strategy`(R2 §4는 과거 공식 「출력불가 프린터」)',
    '- 발급 확인 조회는 `hometax.cert.issued_list`(H-04와 공유, LAF-labs/taxoff#247)다. 그 화면(민원신청 처리결과 조회)의 캡처는 그 패키지 몫이고, 여기서는 결과 표에 민원명·용도·제출처·발급번호 열이 보이는지만 같이 본다(verify match 키 certDoc·certPurpose·certSubmitTo, bind issueNo, H-04와 같음)',
    '',
    '| 서류 | 셀렉터 | 캡처할 것 |',
    '|---|---|---|',
    ...rows,
    '',
  ].join('\n');
}
