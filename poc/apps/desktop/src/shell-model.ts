import { amendCardOriginal, type AmendCard } from '@sax/chat-core';
import { BIZNO_OK_STATUS, type ChatCard, type ChatCardStatus } from '@sax/db';
import { cleanItem, fixJosa, type Vat } from '@sax/chat-core';
import { normalizeForRedaction } from '@sax/redaction';
import type { DraftExtraValues } from './agent-chat.ts';
import { kstToday } from './approval-gate.ts';
import type { IssueCheckState } from './issue-check.ts';
import { CERT_DOCS_SHOWN, certDocByCode, certDocOf, certInputsFor, needsPersonalLogin, personalLoginText, PORTAL_NAME, type CertCode, type CertPickKey, type CertPortal } from '@sax/chat-core';

const pad = (n: number) => String(n).padStart(2, '0');
export const dayOffset = (n: number) => kstToday(Date.now() + n * 86_400_000);
export const hm = (d = new Date()) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

export interface Profile {
  kind: 'business' | 'personal';
  name: string;
  bizNo?: string;
  rep?: string;
  bizType?: string;
  bizItem?: string;
  address?: string;
  email: string;
  auth: string;
  nameMissing?: boolean;
  fromHometax?: Array<'name' | 'rep' | 'bizType' | 'bizItem' | 'address' | 'email'>;
  placeholder?: boolean;
}

export const SIGN_LABEL: Readonly<Record<'cert' | 'simple_auth', string>> = { simple_auth: '사업자 간편인증', cert: '공동/금융인증서' };

export const NO_AUTH = '발급 인증 미설정';

export function setupMissing(b: Profile): Array<'biz' | 'auth'> {
  return [...(!b.bizNo ? (['biz'] as const) : []), ...(!b.auth || b.auth === NO_AUTH ? (['auth'] as const) : [])];
}
export const SETUP_LABEL = { biz: '사업자 등록 마치기', auth: '발급 인증 고르기', chrome: 'Chrome 설치하기', security: '보안 프로그램 설치하기' } as const;
export type SetupItem = keyof typeof SETUP_LABEL;
export function setupText(work: 'invoice' | 'cert', missing: ReadonlyArray<SetupItem>): string {
  const what = work === 'invoice' ? '세금계산서를 발급하려면' : '증명서를 발급하려면';
  const chrome = missing.includes('chrome');
  const head =
    missing.includes('biz') && missing.includes('auth')
      ? `${what} 먼저 사업자 정보와 발급 인증을 등록해 주세요. 지금은 둘 다 비어 있어요.`
      : missing.includes('biz')
        ? `${what} 먼저 사업자 정보(사업자번호)를 등록해 주세요.`
        : missing.includes('auth')
          ? `${what} 먼저 발급할 때 쓸 인증(공동인증서/간편인증)을 골라 주세요.`
          : null;
  const sec = missing.includes('security') ? '홈택스 공동인증서 프로그램(MagicLine4NX)도 켜 주세요.' : '';
  if (!chrome) return head ? `${head}${sec ? ` ${sec}` : ''}` : `${what} 먼저 홈택스 공동인증서 프로그램(MagicLine4NX)을 설치하거나 켜 주세요.`;
  return head ? `${head} Chrome도 설치해 주세요.${sec ? ` ${sec}` : ''}` : `${what} 먼저 이 PC에 Chrome을 설치해 주세요. 홈택스 작업은 Chrome 창에서 해요.${sec ? ` ${sec}` : ''}`;
}

export interface Counterparty {
  id: string;
  name: string;
  bizNo: string;
  rep: string;
  email: string;
  phone: string;
  item: string;
  remark: string;
  status: string;
  checkedOn: string;
  lastIssuedOn: string | null;
  addedSeq: number;
}

export type BizState = 'active' | 'paused' | 'closed' | 'unregistered' | 'mismatch';
const BIZ_CODE: Readonly<Record<string, BizState>> = { '01': 'active', '02': 'paused', '03': 'closed' };
export function bizState(status: string): BizState | null {
  if (status === BIZNO_OK_STATUS) return 'active';
  if (status === 'invalid') return 'mismatch';
  if (status === 'status:unregistered') return 'unregistered';
  return BIZ_CODE[/^(?:status|valid):(0[123])$/.exec(status)?.[1] ?? ''] ?? null;
}

export interface Doc {
  id: string;
  name: string;
  kind: '세금계산서' | '증명서' | '직접 추가';
  /** 세금계산서를 받은 거래처. 이름이 같은 곳이 있어 이름으로 찾지 않는다. */
  counterpartyId?: string;
  docName: string;
  profile: 'business' | 'personal';
  issuedOn: string | null;
  /** 앱이 발급한 서류의 발급 시각(HH:MM, 이 PC 시간). 문서함 발급일을 분까지 보인다(대표 11-24). */
  issuedAt?: string;
  source: '앱이 발급' | '직접 발급' | '직접 추가';
  noFile?: boolean;
  deleted?: boolean;
  /** 보관한 원본의 확장자(pdf, jpg, hwp …). */
  ext?: string;
  addedOn?: string;
  purpose?: string;
  runId?: string;
  code?: CertCode;
  portal?: string;
  vault?: {
    needsUser: boolean;
    reasons: string[];
    suggested: { issuedOn?: string };
    docType: string;
    textSource: 'text' | 'ocr' | 'scan';
    docNo: string | null;
    issuer: string | null;
    subjectName: string | null;
    subjectBizNo: string | null;
    subjectMismatch: boolean;
  };
}

export const QUICK: Array<{ label: string; text: string; soon?: boolean; cert?: CertCode }> = [
  { label: '세금계산서 발급', text: '세금계산서 ' },
  ...CERT_DOCS_SHOWN.map((d) => ({ label: d.label, text: `${d.name} 발급해 줘`, cert: d.code })),
];

const SMALL: Record<string, number> = { 천: 1e3, 백: 1e2, 십: 10 };
const BIG: Record<string, number> = { 만: 1e4, 억: 1e8 };

function parseSegment(seg: string): number | null {
  let total = 0;
  let group = 0;
  let num: number | null = null;
  let eok = false;
  for (const tok of seg.matchAll(/(\d[\d,]*(?:\.\d+)?)|([억천백십만])/g)) {
    if (tok[1]) {
      if (num !== null) return null;
      num = Number(tok[1].replace(/,/g, ''));
      continue;
    }
    const u = tok[2]!;
    if (u in SMALL) group += (num ?? 1) * SMALL[u]!;
    else total += (group + (num ?? 0) || 1) * BIG[u]!;
    if (u === '억') eok = true;
    if (!(u in SMALL)) group = 0;
    num = null;
  }
  if (eok && (group || num)) return null;
  total += group + (num ?? 0);
  const unit = /[억천백십만]/.test(seg) || seg.includes('원');
  if (!unit && !(seg.includes(',') || total >= 10_000)) return null;
  return Number.isFinite(total) && total > 0 && total <= 1e12 ? Math.round(total) : null;
}

export function parseAmount(t: string): number | null {
  for (const m of t.matchAll(/\d[\d,.\s억천백십만]*원?/g)) {
    const v = parseSegment(m[0]);
    if (v !== null) return v;
  }
  return null;
}

export type Reply =
  | { kind: 'draft'; run: RunView; text?: string }
  | { kind: 'say'; text: string; chips?: Array<{ label: string; text: string }>; ask?: NonNullable<Pending['asked']>; addCp?: { name: string } }
  | { kind: 'g24'; doc: G24Doc };

/** 정부24에서 발급하는 서류(앱이 정부24 안내로 잇는다). 홈택스 증명서는 cert-docs.ts다. */
export const G24_DOCS = [
  { doc: '주민등록표 초본', match: /초본/ },
  { doc: '지방세 납세증명서', match: /지방세\s*(?:납세|완납|납부\s*(?:증명|확인))/ },
  { doc: '지방세 세목별 과세증명서', match: /세목별/ },
  { doc: '건강보험 자격득실확인서', match: /자격\s*득실/ },
  { doc: '토지대장', match: /토지\s*대장/ },
  { doc: '건축물대장', match: /건축물\s*대장/ },
] as const;
export type G24Doc = (typeof G24_DOCS)[number]['doc'];
export const g24DocOf = (text: string): G24Doc | null => G24_DOCS.find((d) => d.match.test(text))?.doc ?? null;

export interface Pending {
  cp: Counterparty | null;
  asked: 'amount' | 'counterparty' | 'item' | null;
  amount: number | null;
  item: string | null;
  vat: Vat | null;
}
export const emptyPending = (): Pending => ({ cp: null, asked: null, amount: null, item: null, vat: null });

export const ASK_ITEM_TEXT = (cp: string) => `${cp}에 어떤 품목으로 발급할까요? 예: 컨설팅 용역`;
const ITEM_STOP = /^(?:전자)?(?:세금)?계산서|^발급|^발행|^작성|^끊|^보내|^메일|^이메일|^해(?:\s?줘|주세요|요|라|줄래|주라|줘요)?$|^해줘|^줘|^주세요|^부탁|^좀$|^부가세|^vat$|^포함|^별도|^공급가|^합계|^금액|^이번|^이달|^오늘|^어제|^내일|^지난번|^같게|^같은|^그대로|^건$|^원$|^취소|^그만|^아니|^됐어|^몰라|^네$|^응$|^예$/i;
const PARTICLE = /(?:으로|로|에게|한테|에서|에|을|를|은|는|이|가|의|도|만|과|와|짜리)$/;
export function extractItem(text: string, cpName: string | null): string | null {
  let s = cpName ? text.replace(cpName, ' ') : text;
  const said = /품목(?:은|는|을|를)?\s*[:：]?\s*(.+)$/.exec(s);
  if (said) s = said[1]!;
  s = s.replace(/\d[\d,.\s억천백십만]*원?/g, ' ').replace(/[,.!?~"'“”‘’()[\]]/g, ' ');
  const keep: string[] = [];
  for (const tok of s.split(/\s+/)) {
    if (!tok) continue;
    const w = tok.replace(PARTICLE, '');
    if (!w || ITEM_STOP.test(tok) || ITEM_STOP.test(w)) continue;
    keep.push(w);
  }
  return keep.length ? cleanItem(keep.join(' ')) : null;
}

export interface Drafts {
  readonly pending: Pending;
  readonly counterparties: Counterparty[];
  createDraft(cp: Counterparty, amount: number, vat: Vat | null, item?: string | null): RunView;
  createCertDraft(code: CertCode, inputs: Record<string, string>): RunView;
  certOffered(code: CertCode): boolean;
  soleProprietor(): boolean;
}

export interface Parsed {
  intent: 'invoice' | 'cert' | 'filing' | 'other';
  counterparties: string[];
  amount: number | null;
  vat: Vat | null;
  item: string | null;
  cert?: CertCode | null;
}

export function parseRegex(text: string, counterparties: Counterparty[]): Parsed {
  const t = text.trim();
  const named = counterparties.filter((c) => t.includes(c.name));
  const certDoc = certDocOf(t);
  const intent: Parsed['intent'] = certDoc
    ? 'cert'
    : /신고|세액\s*계산/.test(t)
      ? 'filing'
      : /계산서/.test(t)
        ? 'invoice'
        : 'other';
  return {
    intent,
    cert: certDoc?.code ?? null,
    counterparties: named.map((c) => c.name),
    amount: parseAmount(named.length === 1 ? t.replace(named[0]!.name, ' ') : t),
    vat: /(부가세|VAT)\s*포함/i.test(t) ? 'included' : /(부가세|VAT)\s*별도/i.test(t) ? 'separate' : null,
    item: intent === 'invoice' ? (named.length === 1 ? extractItem(t, named[0]!.name) : null) : intent === 'other' && named.length <= 1 ? extractItem(t, named[0]?.name ?? null) : null,
  };
}

const CP_ANSWER_TAIL = /\s*(?:(?:으로|로|에게|한테|에)\s*(?:해\s?(?:줘|주세요|요)|발급해\s?(?:줘|주세요)|끊어\s?(?:줘|주세요))|에게|한테|에|이요|이에요|예요|입니다|요)$/;
const CP_NAME_MAX = 60;
export function cpNameFromAnswer(text: string): string | null {
  const t = text
    .trim()
    .replace(/[.!?~。]+$/, '')
    .replace(CP_ANSWER_TAIL, '')
    .trim();
  if (!t || t.length > CP_NAME_MAX || t.split(/\s+/).length > 3) return null;
  if (!/[가-힣A-Za-z]/.test(t) || /\d{3,}|계산서|증명|등본|초본|[<>]/.test(t) || ITEM_STOP.test(t)) return null;
  return t;
}
export const NO_CP_TEXT = '먼저 거래처를 추가해 주세요. 거래처를 넣으면 이어서 발급할게요.';
export const UNKNOWN_CP_TEXT = (name: string) => `${name}${fixJosa(name, '은')} 거래처 목록에 없어요. 거래처를 추가하면 이어서 발급할게요.`;

export function answersPending(parsed: Parsed, runs: Drafts, text?: string): boolean {
  const asked = runs.pending.asked;
  const named = runs.counterparties.filter((c) => parsed.counterparties.includes(c.name));
  const unknownCp = asked === 'counterparty' && named.length === 0 && parsed.amount === null && text !== undefined && cpNameFromAnswer(text) !== null;
  return (asked === 'amount' && parsed.amount !== null) || (asked === 'counterparty' && named.length === 1) || (asked === 'item' && parsed.item !== null) || unknownCp;
}

export const EMPTY_REQUEST_TEXT = '세금계산서 발급이나 지난 발급, 매출을 말해 주세요.';
export const CERT_OTHER_TEXT = '그 서류는 홈택스 밖에서 발급하는 거라 아직 준비 중이에요. 홈택스 증명서는 이름만 말하면 바로 발급해요.';
const objectJosa = (w: string) => ((w.charCodeAt(w.length - 1) - 0xac00) % 28 > 0 ? '을' : '를');

export function interpret(text: string, vat: Vat | null, profile: Profile['kind'], runs: Drafts, parsed: Parsed = parseRegex(text, runs.counterparties)): Reply {
  const pending = runs.pending;
  const asked = pending.asked;
  pending.asked = null;
  if (parsed.intent === 'filing') return { kind: 'say', text: '신고와 세액 계산은 하지 않아요. 세금계산서 발급과 지난 발급 확인은 도와드릴 수 있어요.' };
  const named = runs.counterparties.filter((c) => parsed.counterparties.includes(c.name));
  const cpNamed = named.length === 1 ? named[0]! : null;
  const amountNamed = parsed.amount;
  if (asked === 'counterparty' && named.length === 0 && amountNamed === null && parsed.intent === 'other' && profile === 'business') {
    const name = cpNameFromAnswer(text);
    if (name) {
      pending.asked = 'counterparty';
      return { kind: 'say', text: UNKNOWN_CP_TEXT(name), chips: runs.counterparties.map((c) => ({ label: c.name, text: c.name })), ask: 'counterparty', addCp: { name } };
    }
  }
  const invoice = parsed.intent === 'invoice' || (asked === 'amount' && amountNamed !== null) || (asked === 'counterparty' && cpNamed !== null) || (asked === 'item' && parsed.item !== null);
  if (invoice) {
    if (profile !== 'business') return { kind: 'say', text: '세금계산서는 사업자 프로필로 발급해요. 위에서 사업자로 바꿔 주세요.' };
    const cont = asked !== null && !(parsed.intent === 'invoice' && (named.length > 0 || amountNamed !== null));
    const cp = cpNamed ?? (cont && (asked === 'amount' || asked === 'item') ? pending.cp : null);
    const amount = amountNamed ?? (cont && (asked === 'counterparty' || asked === 'item') ? pending.amount : null);
    const item = parsed.item ?? (cont ? pending.item : null);
    const vatSaid = parsed.vat ?? (cont ? pending.vat : null);
    if (!cp) {
      Object.assign(pending, { cp: null, asked: 'counterparty', amount, item, vat: vatSaid });
      if (!runs.counterparties.length) return { kind: 'say', text: NO_CP_TEXT, ask: 'counterparty', addCp: { name: '' } };
      return { kind: 'say', text: '어느 거래처에 발급할까요?', chips: (named.length > 1 ? named : runs.counterparties).map((c) => ({ label: c.name, text: c.name })), ask: 'counterparty' };
    }
    if (!amount) {
      Object.assign(pending, { cp, asked: 'amount', amount: null, item, vat: vatSaid });
      return { kind: 'say', text: `${cp.name}에 얼마를 발급할까요? 예: 부가세 별도 300만원`, ask: 'amount' };
    }
    if (!item && !cleanItem(cp.item ?? '')) {
      Object.assign(pending, { cp, asked: 'item', amount, item: null, vat: vatSaid });
      return { kind: 'say', text: ASK_ITEM_TEXT(cp.name), ask: 'item' };
    }
    Object.assign(pending, emptyPending());
    return { kind: 'draft', run: runs.createDraft(cp, amount, vat ?? vatSaid, item) };
  }
  if (parsed.intent === 'cert') {
    const doc = parsed.cert ? certDocByCode(parsed.cert) : null;
    if (doc && needsPersonalLogin(doc, runs.soleProprietor())) return { kind: 'say', text: personalLoginText(doc) };
    if (!doc || !runs.certOffered(doc.code)) {
      const g24 = g24DocOf(text);
      return g24 ? { kind: 'g24', doc: g24 } : { kind: 'say', text: CERT_OTHER_TEXT };
    }
    if (profile !== 'business') return { kind: 'say', text: '증명서는 사업자 프로필로 발급해요. 위에서 사업자로 바꿔 주세요.' };
    const inputs = certInputsFor(doc, text, kstToday(Date.now()));
    return { kind: 'draft', run: runs.createCertDraft(doc.code, inputs), text: `${doc.name}${objectJosa(doc.name)} ${PORTAL_NAME[doc.portal]}에서 발급해요.` };
  }
  return { kind: 'say', text: EMPTY_REQUEST_TEXT, chips: QUICK.filter((q) => !q.soon) };
}

export type RunStatus = 'draft' | 'preparing' | 'turn' | 'waiting' | 'issuing' | 'done' | 'stopped' | 'attention';

/**
 * 발급 건 화면 상태가 갈 수 있는 다음 상태. ShellRuns는 이 표에 있는 전이만 한다.
 * 자기 자신으로 가는 줄은 상태는 그대로 두고 다른 값만 바꾸는 경우다(손 넘김이 이어짐, 확인 중 멈춤 등).
 */
export const RUN_STATUS_NEXT: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  draft: ['preparing', 'attention', 'stopped'],
  preparing: ['preparing', 'turn', 'waiting', 'done', 'attention', 'stopped'],
  turn: ['turn', 'preparing', 'waiting', 'issuing', 'done', 'attention', 'stopped'],
  waiting: ['turn', 'preparing', 'issuing', 'done', 'attention', 'stopped'],
  issuing: ['turn', 'preparing', 'done', 'attention', 'stopped'],
  attention: ['attention', 'preparing', 'done', 'stopped'],
  done: ['done'],
  stopped: ['stopped'],
};

/** 승인을 지났다(발급 중이거나, 승인을 보냈거나, 승인 뒤 단계에서 사람 손을 기다린다). 여기서 멈추면 발급됐을 수 있다. */
export const pastGate = (r: Pick<RunView, 'status' | 'approvedPending' | 'handoff'>): boolean => r.status === 'issuing' || r.approvedPending === true || r.handoff?.afterGate === true;
export const maybeIssued = (r: Pick<RunView, 'status' | 'approvedPending' | 'handoff' | 'handUnchecked'>): boolean => pastGate(r) || r.handUnchecked === true;
export type StepState = 'todo' | 'now' | 'done' | 'attention';

export type SentTo = 'gateway.decide' | 'gateway.run_tokens' | 'gateway.respond';

export function sentFromGateway(paths: readonly string[]): SentTo[] {
  const m: Record<string, SentTo> = { '/v1/run-tokens': 'gateway.run_tokens', '/v1/decide': 'gateway.decide', '/v1/respond': 'gateway.respond' };
  const got = new Set(paths.map((p) => m[p]).filter((x): x is SentTo => !!x));
  return (['gateway.run_tokens', 'gateway.decide', 'gateway.respond'] as const).filter((x) => got.has(x));
}

interface CertRun {
  code: CertCode;
  playbookId: string;
  name: string;
  docType: string;
  portal: CertPortal;
  inputs: Record<string, string>;
  choices: Partial<Record<CertPickKey, readonly string[]>>;
}

export type RunView = RunViewBase & RunKind;
export type RunKind = { doc: 'H-01'; cert: null } | { doc: 'cert'; cert: CertRun };

export interface RunViewBase {
  id: string;
  status: RunStatus;
  createdAt: string;
  madeAt: number;
  counterparty: { id: string; name: string; bizNo: string };
  email: { value: string };
  amount: number;
  vat: Vat;
  vatGuessed: boolean;
  supply: number;
  tax: number;
  total: number;
  otherTotal?: number;
  item: string;
  itemGuessed: boolean;
  remark?: string;
  redo?: boolean;
  endCode?: string;
  browserClosed?: boolean;
  /** 사장님이 멈추라고 했고 엔진이 아직 멈추는 중이다. 그사이 앱이 꺼져도 다시 켜서 이어 하지 않는다. */
  stopAsked?: boolean;
  endedAt?: number;
  discarded?: boolean;
  handoffEnd?: boolean;
  maintenance?: { until: string | null };
  restartedAs?: string;
  dupToday?: boolean;
  /** 이 사업자의 평소 매출보다 훨씬 큰 금액(shell-runs bigAmount). 막지 않고 한 번 더 보게 한다 */
  bigAmount?: boolean;
  noChrome?: boolean;
  rehearsal?: boolean;
  batch?: { id: string; index: number; count: number; approved?: boolean; halted?: boolean; skipped?: boolean };
  resumedFrom?: string;
  /** 새로 신청하지 않고 앞서 낸 신청의 증명서만 찾아 받는 실행(ADR-104). restart는 앱을 다시 켠 뒤의 것이고, 다시 켜도 또 하지 않는다. */
  checkOnly?: 'session' | 'restart';
  certRetryOf?: string;
  /** 승인 전 일시 오류로 멈춘 앞 시도를 앱이 스스로 한 번 다시 한 실행(앞 시도의 id). 여기서 또 멈추면 다시 하지 않는다. */
  autoRetryOf?: string;
  simpleAuth?: { provider: string; deadline: number };
  writeDate: string;
  writeDateSet?: boolean;
  quantity?: number;
  unitPrice?: number;
  issueDateLate?: boolean;
  issueDateHeld?: boolean;
  auth: string;
  steps: Array<{ label: string; state: StepState; note?: string }>;
  turn: { text: string; note: string } | null;
  confirmed: boolean;
  result: { approvalNo: string; mailTo: string; docId: string; doneAt: string; mailConfirmed: boolean; noFile?: boolean } | null;
  stoppedNote?: string;
  /** PDF 없이 끝난 증명서(ADR-104). refused: 홈택스가 발급하지 않았다. reason은 카드에만 쓴다. missing: 받지 못했다. again이면 다시 해도 두 번 신청하지 않는다. */
  certEnd?: { kind: 'refused'; reason: string } | { kind: 'missing'; again: boolean };
  warnings: string[];
  /** 사장님이 알아야 할 문제(주의 면). 진행 알림은 여기에 넣지 않고 info에 넣는다. */
  notices?: string[];
  /** 앱이 이 건으로 지금 하는 일이나 방금 한 일 한 줄. 카드에 주의 면이 아니라 조용한 줄로 보인다. */
  info?: string;
  /** 앱이 이 작성 카드를 곧 시작한다(미리 로그인, 지난 발급 확인, 앞 건 기다림). 그동안 카드는 진행으로 보이고 [준비] 단추가 없다. */
  starting?: boolean;
  /** 맥이나 PC가 잠들었다 깨어나 앱이 스스로 다시 시작한 실행. 여기서 또 멈추면 다시 하지 않는다. */
  wakeRestart?: boolean;
  replaced?: boolean;
  restarting?: boolean;
  portalChecks?: Array<{ step: number; text: string; ok: boolean }>;
  retry?: 'extension';
  approvedPending?: boolean;
  /** 발급은 확정돼 완료로 보이지만 엔진이 PDF 저장·메일 확인을 마저 하는 중. 그동안 새 실행을 시작하지 않는다. */
  settling?: boolean;
  sent?: SentTo[];
  inDoubt?: boolean;
  check?: IssueCheckState;
  verifyAttempt?: number;
  /** 신청을 보낸 뒤지만 [중지]하면 바로 멈춘다(증명서를 확인하거나 받는 중). */
  stopsNow?: boolean;
  /** 증명서 PDF를 받는 중 */
  fetching?: boolean;
  /** 지금 단계(steps의 now)가 시작된 시각(ms) */
  stepAt?: number;
  regate?: { reason: 'paused' | 'date_changed' | 'value_changed'; note: string };
  /** simpleUser: 간편인증을 쓰는 사장님의 홈택스 로그인 차례(인증서로 해 보고 실패한 것이 아니다). 카드는 인증서로 다시 하라고 권하지 않는다 */
  handoff?: { phase: string; afterGate: boolean; kind?: 'login' | 'sign' | 'other'; code?: string; simpleUser?: true } | null;
  handUnchecked?: boolean;
  attest?: { state: 'ready' | 'sent' | 'refused'; note: string } | null;
  /** 수정세금계산서 카드(ADR-058). 있으면 이 실행은 hometax.invoice.amend이고, 금액은 나가는 장의 부호 있는 값이다. */
  amend?: AmendCard;
}

export const draftExtraOf = (r: Pick<RunViewBase, 'writeDate' | 'writeDateSet' | 'quantity' | 'unitPrice'>): DraftExtraValues => ({
  ...(r.writeDateSet ? { writeDate: r.writeDate } : {}),
  ...(r.quantity && r.unitPrice ? { quantity: r.quantity, unitPrice: r.unitPrice } : {}),
});

export function partyOf(book: readonly Counterparty[], was: RunView['counterparty']): Counterparty | undefined {
  const same = book.find((c) => c.id === was.id);
  const name = normalizeForRedaction(was.name);
  const named = same ? [same] : book.filter((c) => normalizeForRedaction(c.name) === name);
  return named.length === 1 ? named[0] : undefined;
}

function keptEnd(r: RunView): ChatCardStatus | null {
  if (r.replaced || r.discarded) return null;
  if (r.status === 'done' || r.status === 'stopped') return r.status;
  if (r.status !== 'attention' || r.endedAt === undefined || r.restarting || r.restartedAs) return null;
  if (r.certEnd) return r.certEnd.kind === 'refused' ? 'refused' : null;
  return r.redo && !r.maintenance?.until ? 'failed' : null;
}

export function chatCardOf(r: RunView): { text: string; card: ChatCard } | null {
  const status = keptEnd(r);
  if (!status) return null;
  const title = r.cert ? r.cert.name : r.amend ? r.amend.view.title : `${r.counterparty.name} 세금계산서`;
  const end = { done: '발급 완료', stopped: '중지함', failed: '발급 안 됨', refused: `${PORTAL_NAME[r.cert?.portal ?? 'hometax']}에서 발급할 수 없대요` }[status];
  return {
    text: `${title} ${end}`,
    card: {
      id: r.id,
      status,
      total: r.cert ? null : r.total,
      cert: r.cert ? { name: r.cert.name, portal: r.cert.portal } : null,
      amend: r.amend ? { view: { title: r.amend.view.title, icon: r.amend.view.icon } } : null,
      counterparty: { name: r.counterparty.name },
    },
  };
}

export const originalOf = (r: RunView) => r.amend && amendCardOriginal(r.amend)?.approvalNo;
export const sameInvoice = (a: RunView, b: RunView): boolean =>
  !a.cert && !b.cert && a.counterparty.id === b.counterparty.id && a.supply === b.supply && a.tax === b.tax && a.item === b.item && a.vat === b.vat && a.email.value === b.email.value && originalOf(a) === originalOf(b);

export const sameDetail = (a: RunView, b: RunView): boolean => {
  if (a.amend || b.amend) {
    const of = (c: AmendCard | undefined) => c && JSON.stringify([amendCardOriginal(c)?.approvalNo, c.what, c.values]);
    return of(a.amend) === of(b.amend);
  }
  return a.writeDate === b.writeDate && a.quantity === b.quantity && a.unitPrice === b.unitPrice && (a.remark ?? '') === (b.remark ?? '');
};

export interface DocStore {
  readonly docs: Doc[];
}

export function emptyDocStore(): DocStore {
  return { docs: [] };
}

/** 이 거래처에 마지막으로 발급한 날. 지금 켜진 앱이 발급한 것만 본다 */
export const lastDocDay = (docs: readonly Doc[], counterpartyId: string): string | null =>
  docs.reduce<string | null>((day, d) => (d.counterpartyId === counterpartyId && d.issuedOn && (!day || d.issuedOn > day) ? d.issuedOn : day), null);
