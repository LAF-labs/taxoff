import { EMAIL_SHAPE, isValidBizNo, type TaxKind } from '@sax/db';
import { certDocByCode } from '@sax/chat-core';
import { TERMS_VERSION } from './terms-notice.ts';

export const ONB_STEPS = ['terms', 'welcome', 'biz-number', 'biz-find', 'biz-confirm', 'auth', 'model', 'telemetry', 'tasks', 'counterparties', 'summary', 'customers', 'phone', 'first', 'done'] as const;
export type OnbStep = (typeof ONB_STEPS)[number];

export const ONB_CHOICES = {
  terms: ['agree'],
  welcome: ['upload', 'number', 'submit', 'forgot', 'later'],
  'biz-number': ['submit', 'back', 'forgot', 'later'],
  'biz-find': ['stop'],
  'biz-confirm': ['confirm', 'confirm_unverified', 'edit', 'recheck', 'later'],
  auth: ['simple', 'cert', 'fincert', 'unsure', 'later', 'rescan'],
  model: ['agree'],
  telemetry: ['on', 'off'],
  tasks: ['submit', 'later'],
  counterparties: ['done', 'later'],
  summary: ['ok'],
  customers: ['done', 'started', 'later'],
  phone: ['done', 'later'],
  first: ['try', 'later'],
} as const satisfies Record<Exclude<OnbStep, 'done'>, readonly string[]>;
type OnbChoice = (typeof ONB_CHOICES)[keyof typeof ONB_CHOICES][number];
export const ONB_ALL_CHOICES = [...new Set(Object.values(ONB_CHOICES).flat())] as OnbChoice[];

export const TRY_FIRST_REQUEST = '세금계산서 발급해 줘';

export const CONSENT_KINDS = ['terms', 'model', 'telemetry'] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];

interface ConsentNotice {
  kind: ConsentKind;
  key: `consent.${ConsentKind}`;
  version: string;
  title: string;
  lines: string[];
  draft: string | null;
  links?: readonly { doc: 'terms' | 'privacy'; label: string }[];
  rows?: readonly { title: string; text: string }[];
}

const TERMS_ROWS = [
  { title: '홈택스 정보는 이 PC에만', text: '비밀번호, 인증서, 거래처는 서버로 보내지 않아요' },
  { title: '대화는 가린 뒤 AI로', text: '이름과 번호를 가린 문장만 AI 모델로 해석해요' },
  { title: '발급은 승인한 것만', text: '세무 신고와 상담은 하지 않아요' },
] as const;

const DRAFT = 'F-06 초안 전 문구';
const V = 'f06-pre.1';
export const CONSENT_NOTICES: Readonly<Record<ConsentKind, ConsentNotice>> = {
  terms: {
    kind: 'terms',
    key: 'consent.terms',
    version: TERMS_VERSION,
    title: '내 정보는 이 PC에만 둬요',
    rows: TERMS_ROWS,
    lines: TERMS_ROWS.map((r) => `${r.title}. ${r.text}`),
    draft: DRAFT,
    links: [
      { doc: 'terms', label: '이용약관' },
      { doc: 'privacy', label: '개인정보 처리방침' },
    ],
  },
  model: {
    kind: 'model',
    key: 'consent.model',
    version: 'f06-pre.2',
    title: '문장 해석에 쓰는 모델(국외 이전)',
    lines: ['입력한 문장을 해석할 때 이름/번호를 가린 문장만 모델에 보내요. 비밀번호/보안카드 번호는 보내지 않아요.', '아래 곳에서 처리하고, 보관 기간은 표에 적힌 대로예요.', '대화는 모델로 해석해요. 동의해야 앱을 쓸 수 있어요.'],
    draft: DRAFT,
  },
  telemetry: {
    kind: 'telemetry',
    key: 'consent.telemetry',
    version: V,
    title: '사용 기록 보내기(선택)',
    lines: ['오류 종류와 단계별 걸린 시간만 보내요. 서류/금액/거래처/사업자번호는 보내지 않아요.', '기본은 꺼져 있어요.'],
    draft: DRAFT,
  },
};

interface ModelProcessor {
  name: string;
  role: string;
  country: string;
  retention: string;
}
export interface ConsentConfig {
  processorsVersion: string;
  processors: ModelProcessor[];
}

export const CONSENT_CONFIG: ConsentConfig = {
  processorsVersion: '2026-11-30',
  processors: [
    { name: 'OpenAI', role: '요청 해석', country: '미국, EU, UAE', retention: '최대 30일' },
    { name: 'OpenRouter', role: '모델 중계', country: '미국', retention: '보관하지 않음' },
    { name: '모델 공급사', role: '응답과 화면 판정', country: '미국 등', retention: '공급사 정책' },
  ],
};

export interface AppConsentRecord {
  v: 1;
  kind: ConsentKind;
  noticeKey: string;
  noticeVersion: string;
  processorsVersion?: string;
  choice: 'agreed' | 'declined';
  at: string;
  via: 'onboarding';
}

export interface BizFields {
  name: string;
  bizNo: string;
  rep: string;
  bizType: string;
  bizItem: string;
  address: string;
  email: string;
}
export const BIZ_FIELD_KEYS = ['name', 'bizNo', 'rep', 'bizType', 'bizItem', 'address', 'email'] as const satisfies ReadonlyArray<keyof BizFields>;
export const BIZ_FIELD_MAX: Record<(typeof BIZ_FIELD_KEYS)[number], number> = { name: 100, bizNo: 20, rep: 100, bizType: 100, bizItem: 100, address: 200, email: 320 };
export const emailOk = (s: string) => s === '' || EMAIL_SHAPE.test(s);
export const BIZ_NAME_NOTICE = '상호가 비어 있어요. [고칠게요]에서 상호를 넣어 주세요.';
export const BIZ_NOT_FOUND_NOTICE = '이 인증서로는 사업자번호를 찾지 못했어요.';
const EMPTY_BIZ: BizFields = { name: '', bizNo: '', rep: '', bizType: '', bizItem: '', address: '', email: '' };

export interface BizCheck {
  status: 'active' | 'suspended' | 'closed' | 'unknown';
  label: string;
  taxType: string | null;
  source: '국세청 조회';
}

const TAX_KIND_LABEL: Record<TaxKind, string> = { general: '일반과세자', simple: '간이과세자', simple_invoice: '간이과세자(세금계산서 발급사업자)', exempt: '면세사업자' };

export function bizCheckOf(x: { statusCode?: unknown; taxKind?: TaxKind | null }): BizCheck {
  const taxType = x.taxKind ? TAX_KIND_LABEL[x.taxKind] : null;
  if (x.statusCode === '01') return { status: 'active', label: '계속사업자', taxType, source: '국세청 조회' };
  if (x.statusCode === '02') return { status: 'suspended', label: '휴업자', taxType, source: '국세청 조회' };
  if (x.statusCode === '03') return { status: 'closed', label: '폐업자', taxType, source: '국세청 조회' };
  return { status: 'unknown', label: '국세청에 없는 번호', taxType: null, source: '국세청 조회' };
}

export interface NpkiCert {
  id: string;
  owner: string;
  usage: string;
  expiresOn: string;
  usable?: boolean;
  why?: 'no_key' | 'expired';
  kind?: 'corp' | 'personal';
}

export type AuthKind = 'simple' | 'cert' | 'fincert';
export const AUTH_SIGN_METHOD: Record<AuthKind, 'simple_auth' | 'cert'> = { simple: 'simple_auth', cert: 'cert', fincert: 'cert' };
const defaultCertId = (certs: ReadonlyArray<{ id: string; usable?: boolean }>): string | null => certs.find((c) => c.usable !== false)?.id ?? null;
export const AUTH_LABEL: Record<AuthKind, string> = { simple: '사업자 간편인증', cert: '공동인증서', fincert: '금융인증서' };
const RETIRED_STEP = 'delegation';
const RETIRED_AUTH = 'card';

export const ONB_TASKS: ReadonlyArray<{ id: string; label: string; now: boolean }> = [
  { id: 'H-01', label: '세금계산서 발급/메일 전송', now: true },
  { id: 'H-03', label: certDocByCode('H-03')!.label, now: true },
  { id: 'H-04', label: certDocByCode('H-04')!.label, now: true },
  { id: 'H-02', label: '발급한 세금계산서 조회/PDF 보관', now: false },
  { id: 'H-10', label: '사실증명', now: false },
  { id: 'G-01', label: '주민등록 등/초본(직접 발급 안내)', now: false },
];
const NOW_TASKS = new Set(ONB_TASKS.filter((t) => t.now).map((t) => t.id));

export type SkipItem = 'biz' | 'auth' | 'tasks' | 'counterparties';
const SKIP_LABEL: Record<SkipItem, string> = { biz: '사업자 등록 마치기', auth: '발급 인증 고르기', tasks: '맡길 업무 고르기', counterparties: '거래처 등록하기' };

export type RedoItem = 'biz' | 'auth' | 'customers';
export interface OnbState {
  step: OnbStep;
  biz: BizFields | null;
  check: BizCheck | null;
  notice: string | null;
  auth: AuthKind | null;
  certId: string | null;
  certs: NpkiCert[];
  explain: boolean;
  consents: Partial<Record<ConsentKind, { version: string; choice: 'agreed' | 'declined'; at: string }>>;
  tasks: string[];
  skipped: SkipItem[];
  log: Array<{ step: OnbStep; text: string }>;
  resumeStep: OnbStep | null;
  redo: RedoItem | null;
  redoFrom: number | null;
  redoPrev: { auth: AuthKind; certId: string | null } | null;
}

export function parseOnbState(x: unknown): OnbState | null {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return null;
  const o = { ...(x as Record<string, unknown>) };
  const retired = o.step === RETIRED_STEP || o.resumeStep === RETIRED_STEP || o.auth === RETIRED_AUTH;
  if (o.step === RETIRED_STEP) o.step = 'auth';
  if (o.resumeStep === RETIRED_STEP) o.resumeStep = 'auth';
  if ((o.redoPrev as { auth?: unknown } | null | undefined)?.auth === RETIRED_AUTH) o.redoPrev = null;
  if (Array.isArray(o.log)) o.log = o.log.map((l) => ((l as { step?: unknown } | null)?.step === RETIRED_STEP ? { ...(l as object), step: 'auth' } : l));
  if (typeof o.step !== 'string' || !(ONB_STEPS as readonly string[]).includes(o.step)) return null;
  const strs = (v: unknown) => Array.isArray(v) && v.every((t) => typeof t === 'string');
  if (!strs(o.tasks) || !strs(o.skipped) || !(o.skipped as string[]).every((t) => Object.hasOwn(SKIP_LABEL, t))) return null;
  if (!Array.isArray(o.log) || !o.log.every((l) => typeof l === 'object' && l !== null && typeof (l as { text?: unknown }).text === 'string')) return null;
  if (typeof o.consents !== 'object' || o.consents === null || Array.isArray(o.consents)) return null;
  if (o.redo !== undefined && o.redo !== null && o.redo !== 'biz' && o.redo !== 'auth' && o.redo !== 'customers') return null;
  if (o.redoFrom !== undefined && o.redoFrom !== null && !(Number.isSafeInteger(o.redoFrom) && (o.redoFrom as number) >= 0)) return null;
  if (o.redoPrev !== undefined && o.redoPrev !== null) {
    const r = o.redoPrev as Record<string, unknown>;
    if (typeof r !== 'object' || Array.isArray(r) || typeof r.auth !== 'string' || !Object.hasOwn(AUTH_LABEL, r.auth) || !(r.certId === null || typeof r.certId === 'string')) return null;
  }
  if (o.resumeStep !== undefined && o.resumeStep !== null && !(typeof o.resumeStep === 'string' && (ONB_STEPS as readonly string[]).includes(o.resumeStep))) return null;
  const base = initialOnbState();
  const picked = Object.fromEntries(Object.keys(base).filter((k) => Object.hasOwn(o, k)).map((k) => [k, o[k]]));
  const s = { ...base, ...structuredClone(picked) } as OnbState;
  const GONE: readonly OnbStep[] = ['telemetry', 'tasks', 'counterparties'];
  if (GONE.includes(s.step)) s.step = 'summary';
  if (s.resumeStep && GONE.includes(s.resumeStep)) s.resumeStep = 'summary';
  if (retired) {
    Object.assign(s, { auth: null, certId: null, notice: null, explain: false });
    delete (s.consents as Record<string, unknown>)[RETIRED_STEP];
  }
  return s;
}

export const initialOnbState = (): OnbState => ({ step: 'terms', biz: null, check: null, notice: null, auth: null, certId: null, certs: [], explain: false, consents: {}, tasks: [], skipped: [], log: [], resumeStep: null, redo: null, redoFrom: null, redoPrev: null });

export interface OnbProfile {
  kind: 'business';
  displayName: string;
  bizNo: string;
  repName: string | null;
  bizType: string | null;
  bizItem: string | null;
  address: string | null;
  email: string | null;
  signMethod: 'simple_auth' | 'cert' | null;
  certId: string | null;
}

export type BizFindResult = { result: 'found'; biz: BizFields } | { result: 'none' | 'password' | 'stopped' | 'failed'; code?: string };

export interface OnboardingPorts {
  recognizeBizCert(): Promise<BizFields | null>;
  checkBizNo(bizNo: string): Promise<BizCheck>;
  findCerts(): Promise<NpkiCert[]>;
  consentConfig(): Promise<ConsentConfig>;
  recordConsent(rec: AppConsentRecord): Promise<void>;
  saveProfile(p: OnbProfile, authOnly?: boolean): Promise<void>;
  save(s: OnbState): Promise<void>;
  pairing?: boolean;
}

export interface OnbAnswer {
  step: OnbStep;
  choice: OnbChoice;
  fields?: Partial<BizFields>;
  certId?: string;
  tasks?: Record<string, boolean>;
}

interface OnbResult {
  state: OnbState;
  request?: string;
}

const onlyDigits = (s: string) => s.replace(/[^0-9]/g, '');
const clip = (s: unknown, n: number) => (typeof s === 'string' ? s.trim().slice(0, n) : '');

export interface OnbView extends OnbState {
  consent: ConsentNotice | null;
  config: ConsentConfig | null;
  tasksCatalog: typeof ONB_TASKS;
}
const CONSENT_STEP: Partial<Record<OnbStep, ConsentKind>> = { terms: 'terms', model: 'model', telemetry: 'telemetry' };

export class OnboardingFlow {
  private s: OnbState;
  private busy = false;
  private readonly ports: OnboardingPorts;
  private readonly now: () => Date;
  constructor(ports: OnboardingPorts, initial: OnbState | null = null, now: () => Date = () => new Date()) {
    this.ports = ports;
    this.now = now;
    const saved = initial ? { ...initialOnbState(), ...structuredClone(initial) } : initialOnbState();
    this.s = reaskModel(saved.step === 'phone' ? { ...saved, step: this.phoneStep() } : saved);
    if (this.s.resumeStep === 'phone') this.s.resumeStep = this.phoneStep();
  }

  get state(): OnbState {
    return structuredClone(this.s);
  }
  get done(): boolean {
    return this.s.step === 'done';
  }
  modelAllowed(): boolean {
    return this.s.consents.model?.choice === 'agreed';
  }

  missing(): Array<'biz' | 'auth'> {
    const s = this.s;
    return [...(!s.biz || s.skipped.includes('biz') ? (['biz'] as const) : []), ...(!s.auth || s.skipped.includes('auth') ? (['auth'] as const) : [])];
  }

  async reopen(want: RedoItem): Promise<OnbResult> {
    if (this.s.step !== 'done') throw new Error('onboarding_not_done');
    const item = want === 'customers' ? (this.missing()[0] ?? want) : want;
    const change = item === 'auth' && !this.missing().includes('auth');
    if (item !== 'customers' && !change && !this.missing().includes(item)) throw new Error('nothing_to_reopen');
    if (this.busy) throw new Error('busy');
    this.busy = true;
    const before = structuredClone(this.s);
    try {
      this.s.redo = item;
      this.s.redoFrom = this.s.log.length;
      this.s.redoPrev = change && this.s.auth ? { auth: this.s.auth, certId: this.s.certId } : null;
      this.s.notice = null;
      if (item === 'biz') this.s.step = 'welcome';
      else if (item === 'customers') this.s.step = 'customers';
      else await this.toAuth();
      await this.ports.save(this.state);
      return { state: this.state };
    } catch (e) {
      this.s = before;
      throw e;
    } finally {
      this.busy = false;
    }
  }

  async syncBiz(biz: BizFields): Promise<void> {
    if (this.s.step !== 'done') throw new Error('onboarding_open');
    if (!isValidBizNo(biz.bizNo)) throw new Error('bad_biz_no');
    const before = structuredClone(this.s);
    try {
      if (this.s.biz?.bizNo !== biz.bizNo) this.s.check = null;
      this.s.biz = { ...EMPTY_BIZ, ...biz };
      this.unskip('biz');
      await this.ports.save(this.state);
    } catch (e) {
      this.s = before;
      throw e;
    }
  }

  async found(certId: string, r: BizFindResult): Promise<OnbResult> {
    if (this.s.step !== 'biz-find') throw new Error('stale_step');
    if (this.busy) throw new Error('busy');
    this.busy = true;
    const before = structuredClone(this.s);
    try {
      const s = this.s;
      s.notice = null;
      if (r.result === 'found') {
        const c = s.certs.find((x) => x.id === certId);
        if (!c) throw new Error('bad_cert');
        s.auth = 'cert';
        s.certId = c.id;
        this.unskip('auth');
        this.say(`${AUTH_LABEL.cert}, ${c.owner}`);
        await this.setBiz(r.biz);
      } else if (r.result === 'stopped') this.stopFind();
      else if (r.result !== 'password') {
        s.step = 'welcome';
        s.notice = BIZ_NOT_FOUND_NOTICE;
      }
      await this.ports.save(this.state);
      return { state: this.state };
    } catch (e) {
      this.s = before;
      throw e;
    } finally {
      this.busy = false;
    }
  }

  async view(): Promise<OnbView> {
    const kind = CONSENT_STEP[this.s.step] ?? null;
    return { ...this.state, consent: kind ? CONSENT_NOTICES[kind] : null, config: this.s.step === 'model' || this.s.step === 'terms' ? await this.ports.consentConfig() : null, tasksCatalog: ONB_TASKS };
  }

  /** 대화 카드의 인증 고르기: 처음 설정을 다시 열지 않고 홈택스 로그인 방법만 바꾼다. 인증서는 지금 이 PC에서 찾은 쓸 수 있는 것만 */
  async changeAuth(kind: 'simple' | 'cert', certId: string | null): Promise<OnbResult> {
    if (this.s.step !== 'done') throw new Error('onboarding_open');
    if (!this.s.biz || this.s.skipped.includes('biz')) throw new Error('biz_missing');
    if (this.busy) throw new Error('busy');
    this.busy = true;
    const before = structuredClone(this.s);
    try {
      const s = this.s;
      if (kind === 'cert') {
        s.certs = await this.ports.findCerts();
        const c = s.certs.find((x) => x.id === certId);
        if (!c || c.usable === false) throw new Error('bad_cert');
        s.certId = c.id;
      } else s.certId = null;
      s.auth = kind;
      this.unskip('auth');
      await this.saveProfile(true);
      await this.ports.save(this.state);
      return { state: this.state };
    } catch (e) {
      this.s = before;
      throw e;
    } finally {
      this.busy = false;
    }
  }

  async answer(a: OnbAnswer): Promise<OnbResult> {
    if (this.s.step === 'done') throw new Error('onboarding_done');
    if (a.step !== this.s.step) throw new Error('stale_step');
    const allowed = ONB_CHOICES[this.s.step] as readonly string[];
    if (!allowed.includes(a.choice)) throw new Error('bad_choice');
    if (this.busy) throw new Error('busy');
    this.busy = true;
    const before = structuredClone(this.s);
    try {
      const request = await this.apply(a);
      await this.ports.save(this.state);
      return { state: this.state, request };
    } catch (e) {
      this.s = before;
      throw e;
    } finally {
      this.busy = false;
    }
  }

  private at = () => this.now().toISOString();
  private say(text: string) {
    this.s.log.push({ step: this.s.step, text });
  }
  private skip(item: SkipItem) {
    if (!this.s.skipped.includes(item)) this.s.skipped.push(item);
  }
  private unskip(item: SkipItem) {
    this.s.skipped = this.s.skipped.filter((x) => x !== item);
  }
  private async consent(kind: ConsentKind, choice: 'agreed' | 'declined', processorsVersion?: string) {
    const n = CONSENT_NOTICES[kind];
    const at = this.at();
    await this.ports.recordConsent({ v: 1, kind, noticeKey: n.key, noticeVersion: n.version, ...(processorsVersion ? { processorsVersion } : {}), choice, at, via: 'onboarding' });
    this.s.consents[kind] = { version: n.version, choice, at };
  }
  private async toAuth() {
    this.s.step = 'auth';
    this.s.certs = await this.ports.findCerts().catch(() => []);
  }
  private stopFind() {
    this.say('그만둘게요');
    this.s.step = 'welcome';
  }
  private async laterBiz() {
    if (!this.s.redo) throw new Error('bad_choice');
    this.say('나중에 할게요');
    this.skip('biz');
    await this.afterBiz(true);
  }
  private async afterBiz(skipped: boolean) {
    const s = this.s;
    if (!s.redo) return s.auth && !s.skipped.includes('auth') ? this.afterAuth() : this.toAuth();
    if (skipped) return this.endRedo();
    if (s.auth && !s.skipped.includes('auth')) s.step = 'summary';
    else await this.toAuth();
  }
  private async afterAuth(skipped = false) {
    const s = this.s;
    if (s.redo && skipped && s.redo === 'auth') return this.endRedo();
    if (!s.redo && s.consents.model?.choice !== 'agreed') {
      s.step = 'model';
      return;
    }
    await this.finish();
  }
  private async finish() {
    const s = this.s;
    if (!s.tasks.length && !s.skipped.includes('tasks')) s.tasks = ONB_TASKS.filter((t) => t.now).map((t) => t.id);
    await this.saveProfile();
    if (s.redo) this.endRedo();
    else s.step = this.afterSetup();
  }
  private phoneStep(): OnbStep {
    return this.ports.pairing === false ? 'first' : 'phone';
  }
  private afterSetup(): OnbStep {
    const s = this.s;
    return s.auth && s.biz && !s.skipped.includes('auth') && !s.skipped.includes('biz') ? 'customers' : this.phoneStep();
  }
  private async saveProfile(authOnly = this.s.redo === 'auth') {
    const s = this.s;
    if (!s.biz || s.skipped.includes('biz')) return;
    await this.ports.saveProfile({
      kind: 'business',
      displayName: s.biz.name || s.biz.bizNo,
      bizNo: s.biz.bizNo,
      repName: s.biz.rep || null,
      bizType: s.biz.bizType || null,
      bizItem: s.biz.bizItem || null,
      address: s.biz.address || null,
      email: s.biz.email || null,
      signMethod: s.auth ? AUTH_SIGN_METHOD[s.auth] : null,
      certId: s.auth === 'cert' ? (s.certId ?? defaultCertId(s.certs)) : null,
    }, authOnly);
  }
  private useDefaultCert() {
    const s = this.s;
    s.auth = 'cert';
    s.certId = defaultCertId(s.certs);
    this.unskip('auth');
  }
  private endRedo() {
    this.s.step = 'done';
    this.s.redo = null;
    this.s.redoPrev = null;
  }

  private async apply(a: OnbAnswer): Promise<string | undefined> {
    const s = this.s;
    s.notice = null;
    switch (s.step) {
      case 'terms': {
        await this.consent('terms', 'agreed');
        const cfg = await this.ports.consentConfig();
        await this.consent('model', 'agreed', cfg.processorsVersion);
        this.say('동의하고 시작할게요');
        s.step = 'welcome';
        return;
      }
      case 'welcome':
      case 'biz-number':
        if (a.choice === 'back') {
          s.step = 'welcome';
          return;
        }
        if (a.choice === 'later') return void (await this.laterBiz());
        if (a.choice === 'forgot') {
          this.say('사업자번호가 기억이 안 나요');
          s.step = 'biz-find';
          s.certs = await this.ports.findCerts().catch(() => []);
          return;
        }
        if (a.choice === 'number') {
          this.say('사업자번호로 입력할게요');
          s.step = 'biz-number';
          return;
        }
        if (a.choice === 'upload') {
          this.say('사업자등록증 올리기');
          const got = await this.ports.recognizeBizCert();
          if (!got) {
            s.step = 'biz-number';
            s.notice = '등록증을 읽지 못했어요. 사업자번호로 입력해 주세요.';
            return;
          }
          await this.setBiz(got);
          return;
        }
        {
          const no = onlyDigits(clip(a.fields?.bizNo, BIZ_FIELD_MAX.bizNo));
          if (!isValidBizNo(no)) throw new Error('bad_biz_no');
          const name = clip(a.fields?.name, BIZ_FIELD_MAX.name);
          this.say(`${name ? `${name}, ` : ''}${no.slice(0, 3)}-${no.slice(3, 5)}-${no.slice(5)}`);
          await this.setBiz({ ...EMPTY_BIZ, name, bizNo: no });
        }
        return;
      case 'biz-find':
        this.stopFind();
        return;
      case 'biz-confirm':
        if (a.choice === 'later') return void (await this.laterBiz());
        if (a.choice === 'edit') {
          const cur = s.biz ?? { ...EMPTY_BIZ };
          const next = { ...cur };
          for (const k of BIZ_FIELD_KEYS) if (a.fields && typeof a.fields[k] === 'string') next[k] = clip(a.fields[k], BIZ_FIELD_MAX[k]);
          next.bizNo = onlyDigits(next.bizNo);
          if (!isValidBizNo(next.bizNo)) throw new Error('bad_biz_no');
          if (!emailOk(next.email)) throw new Error('bad_email');
          if (next.bizNo !== cur.bizNo || s.check?.status === 'unknown') await this.setBiz(next);
          else s.biz = next;
          return;
        }
        if (a.choice === 'recheck') {
          if (!s.biz || s.check?.status !== 'unknown') throw new Error('bad_choice');
          if (!isValidBizNo(s.biz.bizNo)) throw new Error('bad_biz_no');
          await this.setBiz(s.biz);
          return;
        }
        if (a.choice === 'confirm_unverified') {
          if (!s.biz || !isValidBizNo(s.biz.bizNo)) throw new Error('bad_biz_no');
          if (s.check?.status !== 'unknown') throw new Error('bad_choice');
          if (!s.biz.name.trim()) throw new Error('name_required');
          this.say('맞습니다');
          this.unskip('biz');
          await this.afterBiz(false);
          return;
        }
        if (s.biz && !isValidBizNo(s.biz.bizNo)) throw new Error('bad_biz_no');
        if (!s.biz || s.check?.status !== 'active') throw new Error('biz_inactive');
        if (!s.biz.name.trim()) throw new Error('name_required');
        this.say('맞아요');
        this.unskip('biz');
        await this.afterBiz(false);
        return;
      case 'auth':
        if (a.choice === 'rescan') {
          s.certs = await this.ports.findCerts().catch(() => s.certs);
          return;
        }
        if (a.choice === 'unsure') {
          this.say('잘 모르겠어요');
          this.useDefaultCert();
          await this.afterAuth();
          return;
        }
        if (a.choice === 'later') {
          if (s.redo === 'auth' && s.redoPrev) {
            this.say('지금 인증 그대로 둘게요');
            s.auth = s.redoPrev.auth;
            s.certId = s.redoPrev.certId;
            this.endRedo();
            return;
          }
          this.say('나중에 할게요');
          s.auth = null;
          s.certId = null;
          this.skip('auth');
          await this.afterAuth(true);
          return;
        }
        if (a.choice === 'cert') {
          const c = s.certs.find((x) => x.id === a.certId);
          if (!c || c.usable === false) throw new Error('bad_cert');
          s.certId = c.id;
        } else s.certId = null;
        {
          const kind = a.choice as AuthKind;
          s.auth = kind;
          this.unskip('auth');
          this.say(kind === 'cert' ? `${AUTH_LABEL[kind]}, ${s.certs.find((x) => x.id === s.certId)?.owner ?? ''}` : AUTH_LABEL[kind]);
          await this.afterAuth();
        }
        return;
      case 'model': {
        const cfg = await this.ports.consentConfig();
        await this.consent('model', 'agreed', cfg.processorsVersion);
        this.say('동의해요');
        if (s.resumeStep) {
          s.step = s.resumeStep;
          s.resumeStep = null;
        } else await this.finish();
        return;
      }
      case 'telemetry':
        await this.consent('telemetry', a.choice === 'on' ? 'agreed' : 'declined');
        this.say(a.choice === 'on' ? '켤게요' : '끄고 계속할게요');
        s.step = 'tasks';
        return;
      case 'tasks': {
        if (a.choice === 'later') {
          this.say('나중에 할게요');
          this.skip('tasks');
          s.step = 'summary';
          return;
        }
        const picked = Object.entries(a.tasks ?? {})
          .filter(([id, on]) => on && NOW_TASKS.has(id))
          .map(([id]) => id);
        if (!picked.length) throw new Error('no_tasks');
        s.tasks = ONB_TASKS.filter((t) => picked.includes(t.id)).map((t) => t.id);
        this.unskip('tasks');
        this.say(ONB_TASKS.filter((t) => s.tasks.includes(t.id)).map((t) => t.label).join(', '));
        s.step = s.tasks.includes('H-01') ? 'counterparties' : 'summary';
        return;
      }
      case 'counterparties':
        if (a.choice === 'later') {
          this.say('나중에 할게요');
          this.skip('counterparties');
        } else {
          this.say('다 했어요');
          this.unskip('counterparties');
        }
        s.step = 'summary';
        return;
      case 'summary':
        await this.saveProfile();
        this.say('확인했어요');
        if (s.redo) this.endRedo();
        else s.step = this.afterSetup();
        return;
      case 'customers':
        this.say(a.choice === 'done' ? '거래처를 가져왔어요' : a.choice === 'started' ? '거래처는 뒤에서 가져와요. 끝나면 알려 드릴게요' : '나중에 할게요');
        if (a.choice !== 'later') this.unskip('counterparties');
        else this.skip('counterparties');
        if (s.redo) this.endRedo();
        else s.step = this.phoneStep();
        return;
      case 'phone':
        this.say(a.choice === 'done' ? '연결했어요' : '나중에 할게요');
        s.step = 'first';
        return;
      case 'first':
        this.say(a.choice === 'try' ? '지금 해 볼게요' : '시작할게요');
        s.step = 'done';
        return a.choice === 'try' ? TRY_FIRST_REQUEST : undefined;
    }
    return;
  }


  private async setBiz(f: BizFields) {
    const s = this.s;
    s.biz = { ...EMPTY_BIZ, ...f, bizNo: onlyDigits(f.bizNo) };
    if (!emailOk(s.biz.email)) s.biz.email = '';
    if (!isValidBizNo(s.biz.bizNo)) {
      s.check = null;
      s.notice = '읽은 사업자번호가 맞지 않아요. [고칠게요]에서 번호를 확인해 주세요.';
      s.step = 'biz-confirm';
      return;
    }
    s.check = await this.ports.checkBizNo(s.biz.bizNo).catch((): BizCheck => ({ status: 'unknown', label: '조회하지 못했어요', taxType: null, source: '국세청 조회' }));
    if (!s.biz.name) s.notice = BIZ_NAME_NOTICE;
    s.step = 'biz-confirm';
  }
}

export function reaskModel(s: OnbState): OnbState {
  const at = ONB_STEPS.indexOf(s.step);
  if (at <= ONB_STEPS.indexOf('model') || s.consents.model?.choice === 'agreed') return s;
  return { ...s, resumeStep: s.step, step: 'model', notice: null };
}

export function onboardingTodos(s: OnbState | null): Array<{ id: SkipItem; label: string; view: 'biz' | 'cps' }> {
  if (!s || s.step !== 'done') return [];
  return s.skipped.map((id) => ({ id, label: SKIP_LABEL[id], view: id === 'counterparties' ? 'cps' : 'biz' }));
}
