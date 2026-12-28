import { createHmac, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { AmendRepo, APPROVAL_NO_RE, BIZNO_OK_STATUS, BulkRepo, cleanRemark, deviceId, GateRepo, Ledger, LedgerError, noTaxInvoice, portalApprovalNo, RunJournal, RunRepo, type ArmRow, type Db, type LedgerRow, type PortalProfileKey, type Profile } from '@sax/db';
import type { DiagValue, EventLog } from '@sax/platform';

import type { Page } from 'playwright-core';
import type { DataService } from './data-service.ts';
import { AMEND_CARD, BULK_CARD, buildGateRequest, cbor, jcs, LOCAL_APPROVAL_TTL_MS, PRESENCE_ACCEPTED, remotePresenceRefusal, sha256hex, type GateField, type GatePortMessage, type GateRequest, type LocalApproval, type ReadbackKey } from './gate.ts';
import { businessKey, canonicalEmail, H01, packageDigest, type Phase } from './h01/playbook.ts';
import { portalProblems, type PortalConfig } from './portal.ts';
import { H01Runner, type Readback, type RunInputs } from './h01/runner.ts';
import { RunEnd, type RunStatus } from './run-end.ts';
import type { IssueLockPort } from './issue-lock.ts';
import { SIGNAL_DICT, type SignalDict } from './signals.ts';
import { amendBlockKey, amendPlan, isAmendWhat, issueDateRule, type AmendOriginal, type AmendValues, type AmendWhat } from '@sax/chat-core';
import { kstDay, policyFor, RateGuard, RunPolicy, runPortalConfig, type Clock, type PolicyStatus, type RatePolicy } from './policy.ts';
import { IrRun, WARM_DONE, type GateHistory, type IrPackage, type IrRunInput, type IrRunResult, type IrSourceResult, type StoppedAt } from './run/service-ir.ts';
import { type AddressTurn, CERT_CARDS, type CertAddress, certBusinessKey, certByHandKey, certInputs, type CertStartParams, GOV24_CERTS, gov24Address } from './cert.ts';
import { certByYear, readCertPaper, type CertPaperPort, type FiledBy } from './run/cert-paper.ts';
import type { HumanPort } from './run/controller.ts';
import type { SimpleAuthIdentity } from '@sax/platform';
import { amendChain, amendLinks, amendStates, amendmentOf, withLinks } from './amend-state.ts';
import { amendedOnHometax, readSaleList, type AmendedOriginal } from './run/amend-check.ts';
import type { ActResult } from './core/page.ts';
import { ratePolicyFrom, runSignalDict, type RunEnforcer } from './enforcer.ts';
import type { SecretTurnEvent } from './driver/cert-secret.ts';
import { waitForLookupPopupCleanup } from './driver/lookup.ts';
import { primaryCommitSteps } from './core/cfg.ts';
import type { RunPermit } from './core/permit.ts';
import { certStanding, LOST_LOOKUPS, SAME_DAY_GRACE_MS } from './run/cert-standing.ts';
import { packageParts } from './core/package-parts.ts';
import type { PackageFiles, Policy } from './core/types.ts';
import { parseIssueKey, type IssueKey } from './issue/types.ts';
import { RunTiming } from './run-timing.ts';
import { RunRecorder, type RecordProfile } from './record/recorder.ts';
import { REHEARSAL_DONE, REHEARSAL_HANDOFF, rehearsalSnap, RehearsalReport, watchDialogs } from './rehearsal.ts';
import { inDoubtPlan, type SyncStep } from './bank/hometax-sync.ts';
import { loggedInBizNo, pageLogin, reverifyInDoubt, saleListNeeds, settleInDoubtFromSaleList, type ReverifyResult, type SaleListRow, type Settlement } from './run/reverify.ts';
import type { RunInputsSummary } from './run-history.ts';
import { BULK_PLAYBOOK_ID, bulkPlan, type BulkPlan, type BulkStartParams } from './bulk-run.ts';
import { isReportPlan, type ReportPlanItem, type ReportSink, type ReportSinkItem } from './core/report-steps.ts';

const AI_LOG = /^(locate|fallback|judge|heal|agentpath)\.|^agent\.(start|end|no_plan)$|^(page_judge|browser_agent)\.unavailable$|^actuator\.(why|box_click)$|^branch\.settled$|^portal\.maintenance$/;

type Denied = Extract<RunPermit, { ok: false }>;


export interface StartParams {
  runId: string;
  counterpartyId: string;
  supply: number;
  tax: number;
  itemName: string;
  email?: string | null;
  remark?: string | null;
  issueKey?: string;
  rehearsal?: boolean;
  issueDate?: string;
}

/** 수정세금계산서 플레이북 id(ADR-058). */
export const AMEND_PLAYBOOK_ID = 'hometax.invoice.amend';
/** 홈택스 수정 미리보기 창의 수정사유 글(2026-11-25 실측). 사유 선택 화면의 단추 줄 이름과 다르다. 내국신용장은 2차. */
const AMEND_PREVIEW_REASON: Partial<Record<AmendWhat, string>> = {
  wrong_entry: '기재사항 착오정정', duplicate: '착오에 의한 이중발급', amount_changed: '공급가액 변동', deal_cancelled: '계약의 해제', returned: '환입',
};
/** 홈택스가 수정 작성 화면의 비고에 채우는 글(2026-11-25 실측). 당초 작성일로 쓰는 사유는 승인번호만 적는다. */
function amendRemark(what: AmendWhat, approvalNo: string, issueDate: string): string {
  const no = `당초 승인번호 (${approvalNo})`;
  return what === 'wrong_entry' || what === 'duplicate' ? no : `당초 작성일자 (${issueDate.replaceAll('-', '')}), ${no}`;
}
/** 월 리포트 홈택스 자동 받기 패키지(ADR-068 결정 6). 읽기 전용이다. */
export const REPORT_PLAYBOOK_ID = 'hometax.report.sync';

/**
 * 수정세금계산서 시작(ADR-058). 원본은 앱이 아는 당초분(승인번호, 작성일자, 거래처, 금액, 품목)이고, 사유(what)는 카드에서 사장님이 누른 값,
 * values는 카드에서 고친 "고친 뒤"의 값이다. 차액, 부호, 나갈 장은 엔진이 chat-core amendPlan으로 다시 계산한다(카드와 같은 식).
 */
export interface AmendStartParams {
  runId: string;
  original: { approvalNo: string; issueDate: string; issuedOn?: string | null; counterpartyId: string; supply: number; tax: number; item: string };
  what: string;
  values: AmendValues;
  rehearsal?: boolean;
}

/** 발급 사다리의 홈택스 밖 칸(API·직접 발급)이 쓰는 초안. start와 같은 검증을 지난다. */
export type IssueDraft = Omit<StartParams, 'runId' | 'issueKey'> & { issueKey: IssueKey };

/** prepareIssue 결과: 원장 행 재료와, 게이트를 소비하고 무장하는 함수(한 트랜잭션, Ledger.consumeAndArm). */
export interface PreparedIssue {
  row: ArmRow;
  profileId: string;
  inputs: RunInputs;
  supplierBizNo: string;
  arm(reqId: string): void;
}

export type RunEvent =
  | { runId: string; type: 'phase'; phase: Phase; state: 'now' | 'done' | 'attention'; code?: string }
  | { runId: string; type: 'waiting'; reqId: string }
  | ({ runId: string; type: 'secret' } & SecretTurnEvent)
  | { runId: string; type: 'notice'; stepId: string; key: string; text: string; ok: boolean }
  | { runId: string; type: 'end'; status: RunStatus; code?: string; approvalNo?: string; approvalNos?: string[]; mailConfirmed?: boolean; portalNotice?: string; stoppedAt?: StoppedAt; maintenanceUntil?: string; documentId?: string }
  | { runId: string; type: 'handoff'; phase: Phase; code?: string; formOpen?: boolean }
  /** 발급이 확정됐다(승인번호 있음). PDF 저장·메일 발송 확인은 이어서 하고, 그 결과는 end로 온다. */
  | { runId: string; type: 'issued'; approvalNo: string }
  /** 끝난 실행의 확인 못 한 발급(in_doubt)을 앱이 발급목록이나 매출 목록으로 정리했다. */
  | { runId: string; type: 'settled'; state: 'committed'; approvalNo: string }
  | { runId: string; type: 'settled'; state: 'not_committed' }
  /** 부탁한 것과 다른 증명서를 문서함에 따로 넣었다. 실행은 이어진다. */
  | { runId: string; type: 'kept' }
  | { runId: string; type: 'progress'; done: number; ok: boolean }
  | { runId: string; type: 'found'; biz: FoundBiz | null };

export const FOUND_BIZ_KEYS = ['bizNo', 'name', 'rep', 'address', 'bizType', 'bizItem', 'email'] as const;
export type FoundBiz = Record<(typeof FOUND_BIZ_KEYS)[number], string>;
const FIND_PROFILE_ID = 'onboarding-find';
function foundBiz(row: Record<string, unknown> | undefined): FoundBiz | null {
  if (!row || typeof row.bizNo !== 'string' || !/^[0-9]{10}$/.test(row.bizNo)) return null;
  return Object.fromEntries(FOUND_BIZ_KEYS.map((k) => [k, typeof row[k] === 'string' ? (row[k] as string).slice(0, 200) : ''])) as FoundBiz;
}

const WARM_CHECKPOINT = 'form';
/** 미리 열어 둔 발급 화면을 그대로 쓰는 시간. 지나면 다시 연다. */
const PREWARM_FRESH_MS = 60 * 60_000;

interface PendingGate {
  req: GateRequest;
  rb: Readback;
  rbHash: string;
  deadline: number;
  timer: NodeJS.Timeout;
  resolve: () => void;
  reject: (e: RunEnd) => void;
  history: { cpBizNoHmac: string; recipientEmailHmac: string | null; businessKey: string };
}

/** 처리결과 조회가 보여 주는 기간(1주일)보다 하루 넉넉하게 우리 신청을 찾는다. */
const CERT_LIST_MS = 8 * 24 * 3_600_000;
/** 한 실행이 신청 목록부터 다시 보는 횟수의 상한. */
const CERT_PASSES = 5;

interface ActiveRun {
  runId: string;
  intentId: string;
  inputsHash: string;
  packageDigest: string;
  stop: boolean;
  startupAbort: AbortController;
  halt: RunEnd | null;
  armed: boolean;
  gate: PendingGate | null;
  token: { reqId: string; mac: Buffer; exp: number; used: boolean } | null;
  pendingArm: { req: GateRequest; history: PendingGate['history'] } | null;
  policy: RunPolicy | null;
  ir: IrRun | null;
  issueKey: IssueKey | null;
  pkg: IrPackage | null;
  /** 원장에 줄을 남기는 주 비가역 스텝(패키지 IR의 게이트가 허가하는 것, 코드 H01은 s21) */
  commitSteps: readonly string[];
  playbookId: string;
  downgraded: Denied | null;
  portal: PortalConfig;
  rate: RateGuard;
  signals: SignalDict;
  rehearsal: RehearsalReport | null;
  /** 미리 로그인 실행: 발급 화면(form 체크포인트)에 닿으면 스스로 끝난다. 입력·승인·발급은 없다. */
  warm: boolean;
  timing: RunTiming;
  rec: RunRecorder | null;
  page: Page | null;
  kind: 'invoice' | 'cert' | 'report';
  /** byHandKey: 직접 낸 신청의 업무 키(신청 목록을 먼저 읽는 패키지만). others: 이 실행이 원본을 열어 보니 부탁한 것과 달랐던 접수번호. */
  cert: { inputs: Record<string, string>; businessKey: string; byHandKey: string | null; byYear: boolean; checkOnly: boolean; others: Set<string> } | null;
  /** 월 리포트 홈택스 자동 받기(ADR-068 결정 6): 받기 계획 입력. */
  report?: { inputs: { plan: ReportPlanItem[] }; read: number } | null;
  find?: { biz: FoundBiz | null } | null;
  /** 수정세금계산서 실행이면 사유와 원본, 플레이북 입력에 더할 값. */
  amend?: { what: AmendWhat; originalApprovalNo: string; original: AmendedOriginal; extra: Record<string, string>; sheet: { counterpartyId: string; supply: number; tax: number; issueDate: string; item: string; amendOf: string } } | null;
  /** 홈택스 일괄발급 한 묶음(ADR-063): 검사한 줄과 플레이북 입력. */
  bulk?: { plan: BulkPlan; inputs: Record<string, unknown> } | null;
}

export interface RunServiceDeps {
  db: Db;
  data: DataService;
  ledgerKey: Uint8Array;
  portal: PortalConfig;
  /** 서명 패키지가 portal 말고 더 돌 수 있는 포털(패키지 manifest.portal로 고른다). 포털마다 요청률 장부가 따로다. */
  packagePortals?: readonly PortalConfig[];
  page: () => Promise<Page>;
  /** 이미 열려 있는 실행 페이지(없으면 null). 미리 열어 두기는 브라우저를 새로 띄우지 않는다. */
  openPage?: () => Page | null;
  log: EventLog;
  postGate: (m: GatePortMessage) => void;
  issueLock?: IssueLockPort;
  issueLockWaitMs?: number;
  issueLockRetryMs?: number;
  gateWaitMs?: number;
  policy?: RatePolicy;
  clock?: Clock;
  engine?: 'h01' | 'ir';
  ir?: IrPackage;
  irSource?: () => IrSourceResult;
  rehearsalIrSource?: () => IrSourceResult | null;
  rehearsalSnapDir?: string;
  record?: { dir: string; app: string | null };
  certSource?: (playbookId: string) => IrSourceResult;
  certRehearsalSource?: (playbookId: string) => IrSourceResult | null;
  /** 이 앱이 신청하지 않은 증명서의 원본을 읽고 따로 보관하는 포트. */
  certPaper?: CertPaperPort;
  amendSource?: () => IrSourceResult;
  amendRehearsalSource?: () => IrSourceResult | null;
  bulkSource?: () => IrSourceResult;
  bulkRehearsalSource?: () => IrSourceResult | null;
  /** 월 리포트 홈택스 자동 받기(ADR-068 결정 6): hometax.report.sync 패키지와, 읽은 구간을 넘길 곳(BankService.hometaxSync, #542 뒤 연결). */
  reportSource?: () => IrSourceResult;
  reportSink?: ReportSink;
  permit?: (playbookId: string) => RunPermit;
  receivedPolicy?: () => Policy | null;
  closeBrowser?: () => Promise<void>;
  secretTtlMs?: number;
  trace?: (runId: string, e: { name: string; stepId: string; type: string; code?: string }) => void;
  handoffCapMs?: number;
  lifetimeMs?: number;
  human?: HumanPort;
  currentPage?: () => Page | null;
  runInputs?: (runId: string) => (RunInputsSummary & { startedAt: string }) | null;
}

const COMMIT_WINDOW_MS = 600_000;
const W_MAX_MS = 60_000;
const GATE_STEP = 's20';
const H01_COMMIT_STEP = 's21';
/** 승인 뒤 이 시간 동안은 거부([중지])가 이긴다(D03 §2 전이표 "거부 우선 창 2초"). */
export const DENY_PRIORITY_MS = 500;
const PRESENCE_OK = PRESENCE_ACCEPTED;

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export function ulid(now = Date.now()): string {
  let t = now;
  let time = '';
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const r = randomBytes(16);
  let rand = '';
  for (let i = 0; i < 16; i++) rand += CROCKFORD[r[i]! % 32];
  return time + rand;
}

export class RunService extends EventEmitter {
  private readonly d: RunServiceDeps;
  private readonly runs: RunRepo;
  private readonly gates: GateRepo;
  private readonly ledger: Ledger;
  private readonly journal: RunJournal;
  private readonly rate: RateGuard;
  private readonly sites: ReadonlyMap<string, { portal: PortalConfig; rate: RateGuard }>;
  private readonly deviceId: string;
  private active: ActiveRun | null = null;
  private prewarming: Promise<unknown> | null = null;
  private fresh: { url: string; landed: string; at: number } | null = null;
  private reverifying = false;
  private endUnwritten = false;

  private readonly engine: 'h01' | 'ir';

  constructor(d: RunServiceDeps) {
    super();
    this.d = d;
    this.engine = d.engine ?? 'ir';
    this.runs = new RunRepo(d.db);
    this.gates = new GateRepo(d.db);
    this.ledger = new Ledger(d.db);
    this.journal = new RunJournal(d.db);
    const received = d.receivedPolicy;
    const guard = (kind: PortalConfig['kind'], builtIn: RatePolicy) => new RateGuard(d.db, kind, builtIn, d.clock, received ? () => {
      const p = received();
      return p ? ratePolicyFrom(p, kind === 'fixture' ? 'hometax' : kind, 'interactive') : null;
    } : undefined);
    this.rate = guard(d.portal.kind, d.policy ?? policyFor(d.portal.kind));
    this.sites = new Map([
      [d.portal.kind, { portal: d.portal, rate: this.rate }],
      ...(d.packagePortals ?? []).map((portal) => [portal.kind, { portal, rate: guard(portal.kind, policyFor(portal.kind)) }] as const),
    ]);
    this.recover();
    this.deviceId = deviceId(d.db);
  }

  private recover(): void {
    const promoted = this.ledger.promoteInDoubt();
    const expired = this.gates.expireOpen();
    const interrupted = this.runs.interruptRunning();
    const settled = this.settleInterruptedInvoiceRows();
    if (promoted || expired || interrupted || settled) this.d.log.event('engine.recovered', { inDoubt: promoted, gatesExpired: expired, interrupted, invoiceRowsSettled: settled });
    this.endUnwritten = false;
  }

  private settleInterruptedInvoiceRows(): number {
    const stateOf = (runId: string) => {
      const states = this.ledger.statesByRun(runId);
      return states.includes('committed') ? 'committed' : states.some((st) => st !== 'not_committed') ? 'in_doubt' : 'failed';
    };
    const amends = new AmendRepo(this.d.db);
    const bulk = new BulkRepo(this.d.db);
    const amendRuns = amends.runningRunIds();
    const bulkRuns = bulk.runningRunIds();
    for (const runId of amendRuns) amends.finish(runId, stateOf(runId), this.ledger.committedRefOf(runId));
    for (const runId of bulkRuns) bulk.finish(runId, stateOf(runId), null);
    return amendRuns.length + bulkRuns.length;
  }

  private hmac(kind: 'bizno' | 'email' | 'cert' | 'bulk', v: string): string {
    return createHmac('sha256', this.d.ledgerKey).update(`SAX-ledger-${kind}\0${v}`).digest('hex');
  }

  private ev(e: RunEvent): void {
    const report = this.active?.runId === e.runId ? this.active.rehearsal : null;
    const timing = this.active?.runId === e.runId ? this.active.timing : null;
    if (timing && e.type === 'phase') timing.phase(e.phase, e.state);
    if (timing && (e.type === 'waiting' || e.type === 'handoff' || e.type === 'secret')) timing.human(true);
    if (report && e.type === 'phase') report.phase(e.phase, e.state);
    if (report && e.type === 'handoff') {
      report.handoff(e.phase, e.code);
      void this.snapThenStop(this.active!, { phase: e.phase, ...(e.code ? { code: e.code } : {}) });
    }
    this.emit('event', e);
  }

  start(p: StartParams): { runId: string; intentId: string } {
    if (this.active || this.reverifying) throw new RunEnd('failed', 'busy');
    const problems = this.engine === 'ir' ? portalProblems(this.d.portal).filter((x) => x === 'verify_below_floor') : portalProblems(this.d.portal);
    if (problems.length) {
      this.d.log.event('run.portal_not_ready', { kind: this.d.portal.kind, problems: problems.length });
      throw new RunEnd('failed', 'selector_placeholder');
    }
    if (typeof p.runId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(p.runId)) throw new RunEnd('failed', 'bad_run_id');
    const issueKey = p.issueKey === undefined ? null : parseIssueKey(p.issueKey);
    if (p.issueKey !== undefined && !issueKey) throw new RunEnd('failed', 'issue.bad_key');
    const { profile, inputs } = this.draft(p);
    if (!this.d.data.counterparties.listed(inputs.counterpart.id)) throw new RunEnd('failed', 'counterparty_missing');
    if (inputs.remark && this.engine !== 'ir') throw new RunEnd('failed', 'remark.unsupported');
    if (issueKey) this.refuseIssued(issueKey);
    const intentId = ulid();
    const inputsHash = sha256hex(jcs(inputs));
    const irPkg = this.engine === 'ir' ? this.packageForRun(p.rehearsal === true) : undefined;
    const playbookId = irPkg?.pkg.files.manifest.id ?? H01.id;
    const playbookVersion = irPkg?.pkg.files.manifest.version ?? H01.version;
    const digest = irPkg ? irPkg.pkg.manifestDigest : packageDigest(this.d.portal, profile.updatedAt);
    const a = this.launch({ runId: p.runId, intentId, inputsHash, irPkg, playbookId, playbookVersion, digest, profile, issueKey, rehearsal: p.rehearsal === true, kind: 'invoice', cert: null });
    void this.execute(a, inputs, profile);
    return { runId: p.runId, intentId };
  }

  /**
   * 미리 로그인: 기억해 둔 인증서 비밀번호로 로그인하고 발급 화면까지만 간다. 예행처럼 원장·발급 이력에 남지 않고 사람을 기다리지 않는다
   * (사람 차례가 나면 바로 멈춘다). 로그인 횟수·실행 횟수 정책은 보통 실행과 같이 센다.
   */
  startWarm(p: { runId: string }): { runId: string } {
    if (this.active || this.reverifying || this.prewarming) throw new RunEnd('failed', 'busy');
    if (this.engine !== 'ir') throw new Error('warm.unsupported');
    if (typeof p.runId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(p.runId)) throw new RunEnd('failed', 'bad_run_id');
    const profile = this.d.data.profiles.byKind('business');
    if (!profile?.bizNo) throw new RunEnd('failed', 'profile_missing');
    const irPkg = this.packageForRun(false);
    const m = irPkg.pkg.files.manifest;
    if (!irPkg.pkg.files.playbook.steps.some((x) => x.type === 'checkpoint' && x.name === WARM_CHECKPOINT)) throw new Error('warm.unsupported');
    const a = this.launch({
      runId: p.runId, intentId: ulid(), inputsHash: sha256hex('warm'), irPkg, playbookId: m.id, playbookVersion: m.version, digest: irPkg.pkg.manifestDigest, profile,
      issueKey: null, rehearsal: true, kind: 'invoice', cert: null,
    });
    a.warm = true;
    // 오래 쉰 뒤에는 화면에 남은 "로그아웃" 글자가 이미 죽은 세션일 수 있다. 그대로 시작하면 발급 화면을 30초 기다린 뒤에야 다시 로그인한다(실화면 2026-11-24, 86초).
    // 먼저 한 번 새로 고쳐 실제 로그인 상태를 보고 시작한다.
    const page = this.d.openPage?.() ?? null;
    const stale = page && !page.isClosed() && page.url().startsWith(`${this.d.portal.origin}/`) ? page : null;
    if (stale) this.rate.countNavigation();
    void (stale ? stale.reload({ waitUntil: 'load', timeout: 15_000 }).then(() => {}, () => {}) : Promise.resolve()).then(() => this.execute(a, null, profile));
    return { runId: p.runId };
  }

  startCert(p: CertStartParams): { runId: string; intentId: string } {
    if (this.active || this.reverifying) throw new RunEnd('failed', 'busy');
    if (this.engine !== 'ir') throw new RunEnd('failed', 'package.not_loaded');
    if (typeof p?.runId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(p.runId)) throw new RunEnd('failed', 'bad_run_id');
    if (typeof p.playbookId !== 'string' || !/^[a-z0-9_.]{1,80}$/.test(p.playbookId)) throw new RunEnd('failed', 'package.not_loaded');
    const profile = this.d.data.profiles.byKind('business');
    if (!profile?.bizNo) throw new RunEnd('failed', 'profile_missing');
    if (!profile.signMethod) throw new RunEnd('failed', 'profile_missing');
    const rehearsal = p.rehearsal === true;
    const irPkg = this.certPackageFor(p.playbookId, rehearsal);
    const files = irPkg.pkg.files;
    const site = this.siteOf(irPkg);
    if (portalProblems(site.portal).includes('verify_below_floor')) {
      this.d.log.event('run.portal_not_ready', { kind: site.portal.kind, problems: 1 });
      throw new RunEnd('failed', 'selector_placeholder');
    }
    if (files.manifest.id !== p.playbookId || !files.playbook.steps.some((s) => s.type === 'gate' && CERT_CARDS.has(s.card))) throw new RunEnd('failed', 'package.not_loaded');
    const listed = files.playbook.steps.some((s) => s.type === 'prior');
    if (p.checkOnly === true && !listed) throw new RunEnd('failed', 'package.not_loaded');
    const checked = certInputs(files.playbook.inputs, p.inputs);
    if (!checked.ok) {
      this.d.log.event('run.cert_input_refused', { playbook: p.playbookId, code: checked.code, field: checked.field });
      throw new RunEnd('failed', checked.code);
    }
    const inputs = checked.inputs;
    const intentId = ulid();
    const inputsHash = sha256hex(jcs({ playbookId: p.playbookId, inputs }));
    const businessKey = certBusinessKey({ playbookId: p.playbookId, bizNo: profile.bizNo, day: kstDay(this.rate.clock().now), inputs });
    const earlier = this.earlierCert({ playbookId: p.playbookId, inputsHash, businessKey, profile, listed });
    if (earlier) {
      this.d.log.event('run.cert_not_repeated', { playbook: p.playbookId, code: earlier });
      throw new RunEnd('failed', earlier);
    }
    const a = this.launch({
      runId: p.runId, intentId, inputsHash, irPkg, playbookId: files.manifest.id, playbookVersion: files.manifest.version, digest: irPkg.pkg.manifestDigest, profile,
      issueKey: null, rehearsal, kind: 'cert', cert: { inputs, businessKey, byHandKey: listed ? certByHandKey({ playbookId: p.playbookId, bizNo: profile.bizNo }) : null, byYear: files.playbook.steps.some((s) => s.type === 'save_pdf' && certByYear(s.docType)), checkOnly: p.checkOnly === true, others: new Set() },
    });
    void this.execute(a, null, profile);
    return { runId: p.runId, intentId };
  }

  startAmend(p: AmendStartParams): { runId: string; intentId: string } {
    if (this.active || this.reverifying) throw new RunEnd('failed', 'busy');
    if (this.engine !== 'ir') throw new RunEnd('failed', 'package.not_loaded');
    if (portalProblems(this.d.portal).includes('verify_below_floor')) throw new RunEnd('failed', 'selector_placeholder');
    if (typeof p?.runId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(p.runId)) throw new RunEnd('failed', 'bad_run_id');
    if (!isAmendWhat(p.what)) throw new RunEnd('failed', 'amend.bad_what');
    const what = p.what;
    const o = p.original;
    if (!o || typeof o.approvalNo !== 'string' || !APPROVAL_NO_RE.test(o.approvalNo)) throw new RunEnd('failed', 'amend.not_amendable');
    const profile = this.d.data.profiles.byKind('business');
    if (!profile?.bizNo || !profile.signMethod) throw new RunEnd('failed', 'profile_missing');
    const cp = this.d.data.counterparties.get(String(o.counterpartyId));
    if (!cp) throw new RunEnd('failed', 'counterparty_missing');
    const repo = new AmendRepo(this.d.db);
    const from = amendmentOf(this.d.db, o.approvalNo);
    if (from && !from.reissued) throw new RunEnd('failed', 'amend.not_amendable');
    const state = amendStates(this.d.db).get(o.approvalNo) ?? null;
    const original: AmendOriginal = {
      approvalNo: o.approvalNo, issueDate: o.issueDate, issuedOn: o.issuedOn ?? null, counterpartBizNo: cp.bizNo, counterpartName: cp.name, item: String(o.item ?? ''),
      supply: o.supply, tax: o.tax, ...state,
    };
    const v = p.values;
    const values: AmendValues = { issueDate: String(v?.issueDate ?? ''), supply: Number(v?.supply), tax: Number(v?.tax), item: String(v?.item ?? '').trim().slice(0, 100), counterpartBizNo: String(v?.counterpartBizNo ?? '').replace(/\D/g, '') };
    const plan = amendPlan(original, what, values, kstDay(this.rate.clock().now));
    if (!plan.ready) {
      this.d.log.event('run.amend_refused', { what, code: plan.blocks[0] ?? 'unknown' });
      throw new RunEnd('failed', `amend.${plan.blocks[0]}`);
    }
    const main = plan.main;
    const inputs: RunInputs = {
      counterpart: { id: cp.id, bizNo: what === 'wrong_entry' ? values.counterpartBizNo : cp.bizNo, name: cp.name },
      amounts: { supply: String(main.supply), tax: String(main.tax), total: String(main.total) },
      items: [{ name: what === 'wrong_entry' ? values.item : original.item }],
      issueDate: main.issueDate,
      email: cp.email ?? null,
    };
    const extra: Record<string, string> = {
      originalApprovalNo: o.approvalNo, what, reasonName: AMEND_PREVIEW_REASON[what] ?? '', direction: main.total > 0 ? 'increase' : 'decrease',
      originalBizNo: cp.bizNo, remark: amendRemark(what, o.approvalNo, o.issueDate),
      cancelTotal: String(plan.sheets.find((x) => x.kind === 'cancel' && what === 'wrong_entry')?.total ?? 0),
    };
    const rehearsal = p.rehearsal === true;
    const irPkg = this.amendPackageFor(rehearsal);
    if (irPkg.pkg.files.manifest.id !== AMEND_PLAYBOOK_ID || !irPkg.pkg.files.playbook.steps.some((s) => s.type === 'gate' && s.card === AMEND_CARD)) throw new RunEnd('failed', 'package.not_loaded');
    const intentId = ulid();
    const inputsHash = sha256hex(jcs({ amend: extra, inputs }));
    const blockKey = amendBlockKey(what);
    if (!rehearsal && !repo.open({ runId: p.runId, intentId, originalApprovalNo: o.approvalNo, what, blockKey, issueDate: main.issueDate, supply: main.supply, tax: main.tax, item: inputs.items[0]!.name, cpBizNo: inputs.counterpart.bizNo })) {
      throw new RunEnd('failed', blockKey === 'full_cancel' ? 'amend.already_cancelled' : 'amend.already_replaced');
    }
    let a: ActiveRun;
    try {
      a = this.launch({
        runId: p.runId, intentId, inputsHash, irPkg, playbookId: AMEND_PLAYBOOK_ID, playbookVersion: irPkg.pkg.files.manifest.version, digest: irPkg.pkg.manifestDigest, profile,
        issueKey: null, rehearsal, kind: 'invoice', cert: null,
      });
    } catch (e) {
      if (!rehearsal) repo.finish(p.runId, 'failed', null);
      throw e;
    }
    a.amend = { what, originalApprovalNo: o.approvalNo, original: { approvalNo: o.approvalNo, issueDate: o.issueDate, bizNo: cp.bizNo, supply: o.supply, tax: o.tax, amendOf: from?.of ?? null, adjusted: state?.adjusted ?? { supply: 0, tax: 0 } }, extra, sheet: { counterpartyId: cp.id, supply: main.supply, tax: main.tax, issueDate: main.issueDate, item: inputs.items[0]!.name, amendOf: o.approvalNo } };
    void this.execute(a, inputs, profile);
    return { runId: p.runId, intentId };
  }

  /**
   * 홈택스 일괄발급 한 묶음(50건까지, ADR-063). 줄은 bulkPlan이 다시 검사한다. 같은 계산서(사업 키)가 장부나 앞선 묶음에서 이미 확정됐거나
   * 결과를 모르면 시작하지 않는다(`bulk.duplicate:<줄>`). 승인 카드는 bulk.confirm 하나이고 PC 승인 바에서만 받는다.
   */
  startBulk(p: BulkStartParams): { runId: string; intentId: string } {
    if (this.active || this.reverifying) throw new RunEnd('failed', 'busy');
    if (this.engine !== 'ir') throw new RunEnd('failed', 'package.not_loaded');
    if (portalProblems(this.d.portal).includes('verify_below_floor')) throw new RunEnd('failed', 'selector_placeholder');
    if (typeof p?.runId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(p.runId)) throw new RunEnd('failed', 'bad_run_id');
    const profile = this.d.data.profiles.byKind('business');
    if (!profile?.bizNo || !profile.signMethod) throw new RunEnd('failed', 'profile_missing');
    if (noTaxInvoice(profile.taxKind)) throw new RunEnd('failed', `tax_kind.${profile.taxKind}`);
    const plan = bulkPlan(profile, p.rows, kstDay(this.rate.clock().now), businessKey);
    const repo = new BulkRepo(this.d.db);
    for (const [i, k] of plan.keys.entries()) {
      const states = [...this.ledger.statesByBusinessKey(k), ...repo.states(k)];
      if (states.some((st) => st === 'committed' || st === 'in_doubt' || st === 'armed' || st === 'dispatched' || st === 'running')) throw new RunEnd('failed', `bulk.duplicate:${i + 1}`);
    }
    const rehearsal = p.rehearsal === true;
    const irPkg = this.bulkPackageFor(rehearsal);
    if (irPkg.pkg.files.manifest.id !== BULK_PLAYBOOK_ID || !irPkg.pkg.files.playbook.steps.some((s) => s.type === 'gate' && s.card === BULK_CARD)) throw new RunEnd('failed', 'package.not_loaded');
    if (!irPkg.bulk) throw new RunEnd('failed', 'package.not_loaded');
    const inputs = { rows: plan.rows, supplier: plan.supplier, confirmCount: plan.count, confirmTotal: plan.total };
    const intentId = ulid();
    const inputsHash = sha256hex(jcs({ bulk: inputs }));
    const a = this.launch({
      runId: p.runId, intentId, inputsHash, irPkg, playbookId: BULK_PLAYBOOK_ID, playbookVersion: irPkg.pkg.files.manifest.version, digest: irPkg.pkg.manifestDigest, profile,
      issueKey: null, rehearsal, kind: 'invoice', cert: null,
    });
    a.bulk = { plan, inputs };
    if (!rehearsal) {
      try {
        repo.open(plan.rows.map((r, i) => ({ runId: p.runId, rowNo: i + 1, intentId, businessKey: plan.keys[i]!, cpBizNo: r.buyer.bizNo, issueDate: `${r.writeDate.slice(0, 4)}-${r.writeDate.slice(4, 6)}-${r.writeDate.slice(6, 8)}`, supply: r.supply, tax: r.tax, item: r.item })));
      } catch (e) {
        this.active = null;
        this.rate.unpinRun();
        this.runs.finish(p.runId, 'failed');
        throw e;
      }
    }
    void this.execute(a, null, profile);
    return { runId: p.runId, intentId };
  }

  /**
   * 월 리포트 홈택스 자동 받기 한 번(ADR-068 결정 6). 읽기 전용 패키지 hometax.report.sync로 로그인한 뒤 계획의 구간마다 금고가 조회 화면을 읽고
   * 받는 곳(reportSink)에 넘긴다. 승인 카드와 커밋이 없어 발급 한도를 쓰지 않고 발급 잠금도 잡지 않는다.
   */
  startReport(p: { runId: string; plan: unknown }): { runId: string; intentId: string } {
    if (this.active || this.reverifying) throw new RunEnd('failed', 'busy');
    if (this.engine !== 'ir') throw new RunEnd('failed', 'package.not_loaded');
    if (typeof p?.runId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(p.runId)) throw new RunEnd('failed', 'bad_run_id');
    if (!this.d.reportSink) throw new RunEnd('failed', 'report.no_sink');
    if (!isReportPlan(p.plan)) throw new RunEnd('failed', 'report.bad_plan');
    const profile = this.d.data.profiles.byKind('business');
    if (!profile?.bizNo || !profile.signMethod) throw new RunEnd('failed', 'profile_missing');
    const irPkg = this.reportPackageFor();
    const files = irPkg.pkg.files;
    if (files.manifest.id !== REPORT_PLAYBOOK_ID || !files.playbook.steps.some((s) => s.type === 'report_sync') || files.playbook.steps.some((s) => s.type === 'gate' || s.type === 'submit')) throw new RunEnd('failed', 'package.not_loaded');
    if (!irPkg.report) throw new RunEnd('failed', 'package.not_loaded');
    const inputs = { plan: p.plan.map((x) => ({ kind: x.kind, from: x.from, to: x.to })) };
    const intentId = ulid();
    const a = this.launch({
      runId: p.runId, intentId, inputsHash: sha256hex(jcs({ report: inputs })), irPkg, playbookId: REPORT_PLAYBOOK_ID, playbookVersion: files.manifest.version, digest: irPkg.pkg.manifestDigest, profile,
      issueKey: null, rehearsal: false, kind: 'report', cert: null, irreversible: false,
    });
    a.report = { inputs, read: 0 };
    void this.execute(a, null, profile);
    return { runId: p.runId, intentId };
  }

  startFind(p: { runId: string; certName: string }): { runId: string; intentId: string } {
    if (this.active || this.reverifying) throw new RunEnd('failed', 'busy');
    if (this.engine !== 'ir') throw new RunEnd('failed', 'package.not_loaded');
    if (typeof p?.runId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(p.runId)) throw new RunEnd('failed', 'bad_run_id');
    if (typeof p.certName !== 'string' || !p.certName.trim() || p.certName.length > 200) throw new RunEnd('failed', 'find.bad_cert');
    const irPkg = this.reportPackageFor();
    const files = irPkg.pkg.files;
    if (files.manifest.id !== REPORT_PLAYBOOK_ID || !files.playbook.steps.some((s) => s.type === 'report_sync') || files.playbook.steps.some((s) => s.type === 'gate' || s.type === 'submit')) throw new RunEnd('failed', 'package.not_loaded');
    if (!irPkg.report) throw new RunEnd('failed', 'package.not_loaded');
    const day = kstDay(this.rate.clock().now);
    const inputs = { plan: [{ kind: 'my_biz' as const, from: day, to: day }] };
    const now = new Date(this.rate.clock().now).toISOString();
    const profile: Profile = {
      id: FIND_PROFILE_ID, kind: 'business', displayName: '', bizNo: '', corpNo: null, repName: null, bizType: null, bizItem: null, address: null, email: null,
      signMethod: 'cert', keepSession: false, portalLoginId: null, certName: p.certName, taxKind: null, createdAt: now, updatedAt: now, fromPortal: [],
    };
    const intentId = ulid();
    const a = this.launch({
      runId: p.runId, intentId, inputsHash: sha256hex(jcs({ find: inputs })), irPkg, playbookId: REPORT_PLAYBOOK_ID, playbookVersion: files.manifest.version, digest: irPkg.pkg.manifestDigest, profile,
      issueKey: null, rehearsal: false, kind: 'report', cert: null, irreversible: false,
    });
    a.report = { inputs, read: 0 };
    a.find = { biz: null };
    void this.execute(a, null, profile);
    return { runId: p.runId, intentId };
  }

  private findSink(find: { biz: FoundBiz | null }): ReportSink {
    return {
      put: (_runId: string, x: ReportSinkItem) => {
        if (x.kind === 'my_biz') find.biz = foundBiz(x.rows?.[0]);
      },
    };
  }

  private reportPackageFor(): IrPackage {
    if (this.d.ir && this.d.ir.pkg.files.manifest.id === REPORT_PLAYBOOK_ID) return this.d.ir;
    const r = this.d.reportSource?.() ?? { ok: false as const, code: 'package.not_loaded' };
    if (r.ok) return r.ir;
    if (r.code === 'package.not_loaded') throw new RunEnd('failed', 'package.not_loaded');
    this.d.log.event('run.package_refused', { code: r.code, playbook: REPORT_PLAYBOOK_ID });
    if (r.code === 'registry.app_version_low') throw new RunEnd('failed', 'package.app_old');
    throw new RunEnd('failed', 'package.load_failed');
  }

  private bulkPackageFor(rehearsal: boolean): IrPackage {
    if (this.d.ir && this.d.ir.pkg.files.manifest.id === BULK_PLAYBOOK_ID) return this.d.ir;
    const local = rehearsal ? (this.d.bulkRehearsalSource?.() ?? null) : null;
    if (local?.ok) return local.ir;
    if (local) throw new RunEnd('failed', local.code);
    const r = this.d.bulkSource?.() ?? { ok: false as const, code: 'package.not_loaded' };
    if (r.ok) return r.ir;
    if (r.code === 'package.not_loaded') throw new RunEnd('failed', 'package.not_loaded');
    this.d.log.event('run.package_refused', { code: r.code, playbook: BULK_PLAYBOOK_ID });
    if (r.code === 'registry.app_version_low') throw new RunEnd('failed', 'package.app_old');
    throw new RunEnd('failed', 'package.load_failed');
  }

  /** 진행 중인 수정 실행의 나가는 장(실행 입력 요약으로 봉인해 발급 기록에 남긴다). */
  amendSheetOf(runId: string): { counterpartyId: string; supply: number; tax: number; issueDate: string; item: string; amendOf: string } | null {
    const a = this.active;
    return a && a.runId === runId && a.amend ? { ...a.amend.sheet } : null;
  }

  private amendPackageFor(rehearsal: boolean): IrPackage {
    if (this.d.ir && this.d.ir.pkg.files.manifest.id === AMEND_PLAYBOOK_ID) return this.d.ir;
    const local = rehearsal ? (this.d.amendRehearsalSource?.() ?? null) : null;
    if (local?.ok) return local.ir;
    if (local) throw new RunEnd('failed', local.code);
    const r = this.d.amendSource?.() ?? { ok: false as const, code: 'package.not_loaded' };
    if (r.ok) return r.ir;
    if (r.code === 'package.not_loaded') throw new RunEnd('failed', 'package.not_loaded');
    this.d.log.event('run.package_refused', { code: r.code, playbook: AMEND_PLAYBOOK_ID });
    if (r.code === 'registry.app_version_low') throw new RunEnd('failed', 'package.app_old');
    throw new RunEnd('failed', 'package.load_failed');
  }

  private launch(o: {
    runId: string; intentId: string; inputsHash: string; irPkg: IrPackage | undefined; playbookId: string; playbookVersion: string; digest: string; profile: Profile;
    issueKey: IssueKey | null; rehearsal: boolean; kind: ActiveRun['kind']; cert: ActiveRun['cert'];
    /** 발급 한도를 쓰는 실행인가. 없으면 예행이 아닌 실행은 쓴다. */
    irreversible?: boolean;
  }): ActiveRun {
    const { runId, intentId, inputsHash, irPkg, playbookId, playbookVersion, digest, profile, issueKey, rehearsal } = o;
    const site = this.siteOf(irPkg);
    const kind = site.portal.kind;
    const pm = this.d.permit?.(playbookId);
    if (pm && !pm.ok) {
      this.d.log.event('run.policy_refused', { kind, code: pm.code });
      throw new RunEnd('failed', pm.code);
    }
    const commitSteps = irPkg ? primaryCommitSteps(irPkg.pkg.files.playbook.steps) : [H01_COMMIT_STEP];
    if (commitSteps.some((x) => this.ledger.checkIntent(intentId, x, playbookId, inputsHash).kind !== 'new')) throw new RunEnd('failed', 'ledger.intent_not_new');
    try {
      site.rate.pinRun();
      this.d.db.transaction(() => {
        site.rate.admit(profile.id, { irreversible: o.irreversible ?? !rehearsal });
        this.runs.create({ id: runId, playbookId, playbookVersion, packageDigest: digest, profileId: profile.id, trigger: 'local', inputsHash });
      })();
    } catch (e) {
      site.rate.unpinRun();
      if (e instanceof RunEnd) this.d.log.event('run.policy_refused', { kind, code: e.code });
      throw e;
    }
    this.journal.append(runId, 'run.started', { intentId, portal: kind, conservative: this.rate.clock().conservative });
    if (issueKey) this.journal.append(runId, 'issue.rung', { issueKey, rung: 'hometax.auto' });
    if (rehearsal) this.journal.append(runId, 'run.rehearsal');
    if (irPkg) {
      const logPackage = (role: string, files: PackageFiles) => {
        const parts = packageParts(files);
        this.d.log.event('run.package', { runId, role, playbook: files.manifest.id, version: files.manifest.version, login: parts.login ?? '', own: parts.own, domain: files.manifest.domains[0] ?? '', local: !!irPkg.local });
      };
      logPackage('main', irPkg.pkg.files);
      for (const l of irPkg.lookupPackages?.values() ?? []) logPackage('lookup', l.files);
    }
    const gaps = (['block', 'extra_auth', 'captcha'] as const).filter((k) => !SIGNAL_DICT[kind].some((e) => e.kind === k));
    if (gaps.length) {
      this.journal.append(runId, 'run.signal_dict_empty', { kinds: gaps.join(',') });
      this.d.log.event('run.signal_dict_empty', { kind, kinds: gaps.join(',') });
    }
    const startPolicy = kind === 'hometax' ? (this.d.receivedPolicy?.() ?? null) : null;
    const portal = runPortalConfig(site.portal, startPolicy);
    this.active = {
      runId, intentId, inputsHash, packageDigest: digest, stop: false, startupAbort: new AbortController(), halt: null, armed: false, gate: null, token: null, pendingArm: null, policy: null, ir: null, issueKey, pkg: irPkg ?? null, commitSteps, playbookId, downgraded: null,
      portal, rate: site.rate, signals: this.runSignals(kind, () => this.ledger.statesByRun(runId).some((st) => st === 'armed' || st === 'dispatched'), startPolicy),
      page: null,
      warm: false,
      timing: new RunTiming(),
      rec: null,
      rehearsal: rehearsal ? new RehearsalReport(irPkg?.local ? `local:${playbookVersion}:${irPkg.local.digest.slice(0, 12)}` : `${irPkg ? 'registry' : 'h01'}:${playbookVersion}`) : null,
      kind: o.kind, cert: o.cert,
    };
    return this.active;
  }

  private draft(p: Omit<StartParams, 'runId' | 'issueKey'>): { profile: Profile; inputs: RunInputs } {
    const profile = this.d.data.profiles.byKind('business');
    if (!profile?.bizNo) throw new RunEnd('failed', 'profile_missing');
    if (noTaxInvoice(profile.taxKind)) throw new RunEnd('failed', `tax_kind.${profile.taxKind}`);
    const cp = this.d.data.counterparties.get(String(p.counterpartyId));
    if (!cp) throw new RunEnd('failed', 'counterparty_missing');
    const amt = (n: unknown) => (Number.isSafeInteger(n) && (n as number) >= 0 && (n as number) <= 1e15 ? (n as number) : null);
    const supply = amt(p.supply);
    const tax = amt(p.tax);
    if (supply === null || tax === null || supply === 0) throw new RunEnd('failed', 'bad_amount');
    const itemName = String(p.itemName ?? '').trim().slice(0, 100);
    if (!itemName) throw new RunEnd('failed', 'item_missing');
    const email = p.email === undefined ? cp.email : p.email ? String(p.email).trim() : null;
    const remark = cleanRemark(p.remark === undefined ? cp.remark : p.remark);
    const inputs: RunInputs = {
      counterpart: { id: cp.id, bizNo: cp.bizNo, name: cp.name },
      amounts: { supply: String(supply), tax: String(tax), total: String(supply + tax) },
      items: [{ name: itemName }],
      issueDate: this.issueDate(p.issueDate),
      email,
      ...(remark ? { remark } : {}),
    };
    return { profile, inputs };
  }

  private issueDate(v: unknown): string {
    const today = kstDay(this.rate.clock().now);
    if (v === undefined || v === null || v === today) return today;
    const t = String(v);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
    const real = m && new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).toISOString().slice(0, 10) === t;
    const rule = real ? issueDateRule(t, today) : null;
    if (rule !== 'ok' && rule !== 'late') throw new RunEnd('failed', 'bad_issue_date');
    return t;
  }

  private refuseIssued(issueKey: IssueKey): void {
    const rows = this.ledger.byIssueKey(issueKey);
    if (rows.some((r) => r.state === 'committed')) throw new RunEnd('failed', 'ledger.issue_committed');
    if (rows.some((r) => r.state !== 'not_committed')) throw new RunEnd('failed', 'ledger.issue_open');
  }

  prepareIssue(p: IssueDraft, o: { runId: string; stepId: string; playbookId: string }): PreparedIssue {
    const { profile, inputs } = this.draft(p);
    this.refuseIssued(p.issueKey);
    const row = this.draftRow(profile, inputs, { intentId: ulid(), runId: o.runId, stepId: o.stepId, playbookId: o.playbookId, inputsHash: sha256hex(jcs(inputs)), packageDigest: sha256hex(o.playbookId), issueKey: p.issueKey });
    return {
      row, profileId: profile.id, inputs, supplierBizNo: profile.bizNo!,
      arm: (reqId) => this.ledger.consumeAndArm(reqId, row),
    };
  }

  private draftRow(profile: Profile, inputs: RunInputs, o: { intentId: string; runId: string; stepId: string; playbookId: string; inputsHash: string; packageDigest: string; issueKey: IssueKey | null }): ArmRow {
    const rb = {
      supplierBizNo: profile.bizNo!, counterpartBizNo: inputs.counterpart.bizNo, supplyAmount: inputs.amounts.supply, taxAmount: inputs.amounts.tax,
      issueDate: inputs.issueDate, itemName: inputs.items[0]!.name,
    } as Readonly<Record<ReadbackKey, string>>;
    return {
      intentId: o.intentId, stepId: o.stepId, runId: o.runId, businessKey: businessKey(rb), playbookId: o.playbookId, inputsHash: o.inputsHash,
      packageDigest: o.packageDigest, actionHash: sha256hex(jcs({ playbookId: o.playbookId, stepId: o.stepId, inputsHash: o.inputsHash, issueKey: o.issueKey })),
      deviceId: this.deviceId, cpBizNoHmac: this.hmac('bizno', inputs.counterpart.bizNo),
      recipientEmailHmac: inputs.email ? this.hmac('email', canonicalEmail(inputs.email)) : null, issueKey: o.issueKey,
    };
  }

  private async startupPage(a: ActiveRun) {
    const signal = a.startupAbort.signal;
    await this.prewarming;
    signal.throwIfAborted();
    const freshUrl = this.fresh && a.portal.kind === this.d.portal.kind && Date.now() - this.fresh.at < PREWARM_FRESH_MS ? { url: this.fresh.url, landed: this.fresh.landed } : null;
    this.fresh = null;
    const page = await this.d.page();
    if (await waitForLookupPopupCleanup(page, signal)) return { page, freshUrl };
    signal.throwIfAborted();
    await this.discardLookupPage();
    signal.throwIfAborted();
    let replacement: Page;
    try {
      replacement = await this.d.page();
    } catch (e) {
      signal.throwIfAborted();
      this.d.log.event('lookup.popup_reconnect_failed', { runId: a.runId, err: e instanceof RunEnd ? e.code : (e as Error)?.name ?? 'unknown' });
      throw new RunEnd('failed', 'lookup.popup_cleanup_timeout');
    }
    if (replacement === page || replacement.isClosed()) throw new RunEnd('failed', 'lookup.popup_cleanup_timeout');
    return { page: replacement, freshUrl: null };
  }

  private async discardLookupPage(): Promise<void> {
    this.fresh = null;
    this.d.log.event('lookup.popup_cleanup_timeout');
    if (!this.d.closeBrowser) throw new RunEnd('failed', 'lookup.popup_cleanup_timeout');
    await this.d.closeBrowser();
  }

  private async execute(a: ActiveRun, inputs: RunInputs | null, profile: Profile): Promise<void> {
    let result: { status: RunStatus; code?: string; approvalNo?: string; approvalNos?: string[]; mailConfirmed?: boolean; stoppedAt?: StoppedAt; maintenanceUntil?: string; documentId?: string };
    let thrown: unknown;
    try {
      this.ev({ runId: a.runId, type: 'phase', phase: 'login', state: 'now' });
      const signal = a.startupAbort.signal;
      signal.throwIfAborted();
      let onStop!: () => void;
      const stopped = new Promise<never>((_, reject) => {
        onStop = () => reject(signal.reason);
        signal.addEventListener('abort', onStop, { once: true });
      });
      const { page, freshUrl } = await Promise.race([this.startupPage(a), stopped]).finally(() => signal.removeEventListener('abort', onStop));
      signal.throwIfAborted();
      if (a.halt) throw a.halt;
      a.page = page;
      if (a.rehearsal) watchDialogs(page);
      if (this.engine !== 'ir') a.policy = new RunPolicy(page, a.rate, a.portal, {
        profileId: profile.id,
        signals: a.signals,
        checkStop: () => this.checkStop(a),
        journal: (type, payload) => this.journal.append(a.runId, type, payload),
        onLatch: (end) => this.latched(a, end),
      });
      if (this.d.portal.login && this.engine !== 'ir') throw new RunEnd('failed', 'login.not_implemented');
      if (this.engine !== 'ir') this.ev({ runId: a.runId, type: 'phase', phase: 'login', state: 'done', code: 'login.session_assumed' });
      if (this.engine === 'ir') {
        result = await this.executeIr(a, page, inputs, profile, freshUrl);
      } else result = await new H01Runner(page, a.portal, inputs!, { bizNo: profile.bizNo! }, this.hooks(a), a.policy!).run();
    } catch (e) {
      thrown = e;
      result = { status: 'failed', code: 'engine.error' };
    }
    await a.policy?.finish({ userStopped: a.stop }).catch(() => {});
    const latched = a.policy?.latched ?? null;
    if (thrown !== undefined) {
      const end = latched ?? (thrown instanceof RunEnd ? thrown : null);
      result = end ? { status: end.status, code: end.code } : { status: 'failed', code: 'engine.error' };
      if (!end) this.d.log.event('run.error', { runId: a.runId, err: (thrown as Error)?.name ?? 'unknown' });
    } else if (latched?.status === 'failed') {
      result = { ...result, status: 'failed', code: latched.code };
    }
    if (latched) this.d.log.event('run.signal', { runId: a.runId, code: latched.code });
    const rows = a.commitSteps.flatMap((x) => {
      const r = this.ledger.get(a.intentId, x);
      const byHand = !!r && a.cert?.byHandKey === r.businessKey;
      return !r || (byHand && (r.state === 'committed' || r.state === 'not_committed')) ? [] : [r];
    });
    const unresolved = rows.filter((r) => r.state === 'armed' || r.state === 'dispatched' || r.state === 'observed_manual');
    const committed = rows.find((r) => r.state === 'committed');
    if (unresolved.length) result = { status: 'in_doubt', code: result.code ?? 'engine.error' };
    else if (rows.some((r) => r.state === 'in_doubt')) result = { ...result, status: 'in_doubt' };
    else if (committed && result.status !== 'success' && result.status !== 'completed_with_issues') {
      const code = latched?.status === 'failed' ? 'portal.blocked_after_commit' : 'post_commit.error';
      result = { ...result, status: 'completed_with_issues', code, approvalNo: committed.verifyRef ?? result.approvalNo };
    }
    if (a.cert && a.stop && (rows.length || result.documentId)) result = result.documentId ? { ...result, status: 'success', code: undefined } : { ...result, status: 'stopped', code: 'run.stopped_after_apply' };
    if (a.warm && result.code === WARM_DONE) {
      result = { status: 'stopped', code: WARM_DONE };
      const cp = a.pkg?.pkg.files.playbook.steps.find((x) => x.type === 'checkpoint' && x.name === WARM_CHECKPOINT);
      if (cp?.type === 'checkpoint' && cp.url && a.page && !a.page.isClosed()) this.fresh = { url: cp.url, landed: a.page.url(), at: Date.now() };
    } else if (a.rehearsal?.gateStep && !rows.length) result = { status: 'stopped', code: REHEARSAL_DONE };
    else if (a.rehearsal?.handedOff && !rows.length) result = { ...result, status: 'stopped', code: REHEARSAL_HANDOFF };
    this.d.log.event('run.timing', a.timing.fields(a.runId, { status: result.status, ...(result.code ? { code: result.code } : {}), playbook: a.playbookId }));
    if (a.rec) {
      await a.rec.close(result.status, result.code ?? null).catch(() => {});
      this.d.log.event('run.recorded', { runId: a.runId, playbook: a.playbookId });
    }
    if (a.rehearsal) this.d.log.event('run.rehearsal_report', a.rehearsal.fields(a.runId, { status: result.status, code: result.code, stepId: result.stoppedAt?.stepId }));
    if ((a.downgraded ?? a.ir?.downgraded)?.hardStop) await this.d.closeBrowser?.().catch(() => {});
    try {
      for (const r of unresolved) this.ledger.resolve(a.intentId, r.stepId, 'in_doubt');
      this.closeGate(a, 'run_ended');
      if (a.token && !a.armed && this.gates.withdraw(a.token.reqId, 'run_ended')) this.journal.append(a.runId, 'gate.withdrawn', { reqId: a.token.reqId });
      a.rate.unpinRun();
      this.runs.finish(a.runId, result.status);
      this.journal.append(a.runId, 'run.ended', { status: result.status, code: result.code ?? '', ...(result.mailConfirmed !== undefined ? { mailConfirmed: result.mailConfirmed } : {}), ...(result.stoppedAt ? { stepId: result.stoppedAt.stepId, stepType: result.stoppedAt.type, ...(result.stoppedAt.target ? { target: result.stoppedAt.target } : {}) } : {}) });
      if (result.stoppedAt) this.d.log.event('run.stopped_at', { runId: a.runId, status: result.status, code: result.code ?? '', stepId: result.stoppedAt.stepId, stepType: result.stoppedAt.type, target: result.stoppedAt.target ?? '', playbook: a.playbookId });
      if (a.bulk && !a.rehearsal) {
        const done = result.status === 'success' || result.status === 'completed_with_issues';
        const nos = done && result.approvalNos?.length === a.bulk.plan.rows.length ? result.approvalNos : null;
        new BulkRepo(this.d.db).finish(a.runId, done ? 'committed' : result.status === 'in_doubt' ? 'in_doubt' : 'failed', nos);
      }
      if (a.amend && !a.rehearsal) {
        const done = result.status === 'success' || result.status === 'completed_with_issues';
        new AmendRepo(this.d.db).finish(a.runId, done ? 'committed' : result.status === 'in_doubt' ? 'in_doubt' : 'failed', done ? (result.approvalNo ?? null) : null);
      }
      if (a.bulk && !a.rehearsal && ['success', 'completed_with_issues', 'in_doubt'].includes(result.status)) this.d.data.counterparties.restore(a.bulk.plan.rows.map((r) => r.buyer.bizNo));
      if (inputs && (result.status === 'success' || result.status === 'completed_with_issues')) {
        this.d.data.counterparties.markUsed(inputs.counterpart.id);
        if (a.kind === 'invoice' && !a.amend && !a.bulk && !a.rehearsal && this.d.data.counterparties.listed(inputs.counterpart.id)) this.d.data.counterparties.setRemark([inputs.counterpart.id], inputs.remark ?? null);
      }
    } catch (e) {
      this.endUnwritten = true;
      this.d.log.event('run.finish_failed', { runId: a.runId, err: (e as Error)?.name ?? 'unknown' });
    } finally {
      this.active = null;
      const notice = a.policy?.notice ?? a.ir?.notice;
      const showNotice = notice && (result.status === 'failed' || result.status === 'handoff' || result.status === 'in_doubt');
      if (a.find && (result.status === 'success' || result.status === 'completed_with_issues')) this.ev({ runId: a.runId, type: 'found', biz: a.find.biz });
      this.ev({ runId: a.runId, type: 'end', ...result, ...(showNotice ? { portalNotice: notice } : {}) });
    }
  }

  private siteOf(pkg: IrPackage | undefined): { portal: PortalConfig; rate: RateGuard } {
    const site = this.sites.get(pkg?.pkg.files.manifest.portal ?? this.d.portal.kind);
    if (!site) throw new RunEnd('failed', 'package.portal_mismatch');
    return site;
  }

  private runSignals(kind: PortalConfig['kind'], inCommit: () => boolean, startPolicy: Policy | null): SignalDict {
    const builtIn = SIGNAL_DICT[kind];
    const received = this.d.receivedPolicy;
    if (kind !== 'hometax' || !received) return builtIn;
    return runSignalDict({
      builtIn, atStart: startPolicy?.cooldown.blockSignalsAdd, current: () => received()?.cooldown.blockSignalsAdd,
      inCommit,
      onDropped: (where) => this.d.log.event('policy.block_signal_dropped', { where }),
    });
  }

  private packageForRun(rehearsal: boolean): IrPackage {
    if (this.d.ir) return this.d.ir;
    const local = rehearsal ? (this.d.rehearsalIrSource?.() ?? null) : null;
    if (local?.ok) return local.ir;
    if (local) {
      this.d.log.event('run.rehearsal_package_refused', { code: local.code });
      throw new RunEnd('failed', local.code);
    }
    const r = this.d.irSource?.() ?? { ok: false as const, code: 'package.not_loaded' };
    if (r.ok) return r.ir;
    if (r.code === 'package.not_loaded') throw new RunEnd('failed', 'package.not_loaded');
    this.d.log.event('run.package_refused', { code: r.code });
    if (r.code === 'registry.app_version_low') throw new RunEnd('failed', 'package.app_old');
    throw new RunEnd('failed', 'package.load_failed');
  }

  /**
   * 사장님이 직접 낸 신청은 어느 연도로, 번호를 가려 냈는지 목록에 없다. 원본이 부탁한 것과 다르면 따로 보관하고, 목록을 다시 읽는 데서부터
   * 부탁한 증명서를 이어서 찾는다. 목록에 없으면 새 승인 카드를 받고 신청한다(ADR-104).
   */
  private async executeIr(a: ActiveRun, first: Page, inputs: RunInputs | null, profile: Profile, freshUrl: { url: string; landed: string } | null): Promise<IrRunResult> {
    let r = await this.irPass(a, first, inputs, profile, freshUrl);
    for (let n = 1; r.again && !a.stop && !a.halt && !a.ir!.halted && !a.page!.isClosed() && n < CERT_PASSES; n++) {
      if (r.again.ref) a.cert!.others.add(r.again.ref);
      this.journal.append(a.runId, 'cert.pass_again', { n, other: r.again.ref !== null });
      a.ir = null;
      a.intentId = ulid();
      a.page = (await this.startupPage(a)).page;
      r = await this.irPass(a, a.page, inputs, profile, null);
    }
    a.armed = a.ir!.armed;
    return r.again && a.stop ? { ...r, status: 'stopped', code: 'run.stopped' } : r;
  }

  private async irPass(a: ActiveRun, page: Page, inputs: RunInputs | null, profile: Profile, freshUrl: { url: string; landed: string } | null): Promise<IrRunResult> {
    const ir = a.pkg!;
    const playbookId = ir.pkg.files.manifest.id;
    const cert = a.cert;
    const takesBack = !!a.amend && a.amend.sheet.supply + a.amend.sheet.tax < 0;
    const runInputs = inputs ? { ...irInputs(inputs), ...(a.amend?.extra ?? {}) } : a.bulk ? a.bulk.inputs : a.report ? a.report.inputs : { ...a.cert?.inputs };
    if (this.d.record && !a.rec && !a.warm && a.portal.kind !== 'gov24') {
      a.rec = new RunRecorder({
        dir: this.d.record.dir, runId: a.runId, flow: playbookId, version: ir.pkg.files.manifest.version, parts: packageParts(ir.pkg.files), app: this.d.record.app, inputs: runInputs,
        profile: { bizNo: profile.bizNo, corpNo: profile.corpNo, displayName: profile.displayName, repName: profile.repName, address: profile.address, email: profile.email, certName: profile.certName },
        counterparts: this.recordCounterparts(a, inputs),
      });
      await a.rec.attach(page);
    }
    const rec = a.rec;
    const run = new IrRun({
      runId: a.runId, intentId: a.intentId, packageDigest: a.packageDigest, page, ...(freshUrl ? { freshUrl } : {}), ir, portal: a.portal, signals: a.signals, rate: a.rate,
      profile: { id: profile.id, bizNo: profile.bizNo!, signMethod: profile.signMethod ?? null, certName: profile.certName ?? null, address: this.certAddress(profile) },
      keepAddress: (v) => this.d.data.profiles.setCertAddress(profile.id, v),
      profileWrite: async (field, value) => {
        if (field !== 'certName') return false;
        try {
          this.d.data.profiles.setCertName(profile.id, value);
          return true;
        } catch {
          return false;
        }
      },
      ...(this.d.permit ? { permit: () => this.d.permit!(playbookId) } : {}),
      kind: a.kind,
      ...(a.rehearsal ? { rehearsal: true } : {}),
      inputs: runInputs,
      ...(cert && !a.rehearsal ? { prior: this.certPrior(a, profile) } : {}),
      ...(cert?.byHandKey && !a.rehearsal ? {
        paper: {
          read: async (f) => readCertPaper(await this.d.certPaper?.text(f.fileId).catch(() => null) ?? null, { docType: f.docType, inputs: cert.inputs, bizNo: profile.bizNo!, corpNo: profile.corpNo }),
          keep: async (fileId, o) => {
            const kept = (await this.d.certPaper?.keep(fileId, o)) ?? false;
            if (kept) this.ev({ runId: a.runId, type: 'kept' });
            return kept;
          },
        },
      } : {}),
      ...(a.find ? { reportSink: this.findSink(a.find) } : a.report && this.d.reportSink ? { reportSink: this.settlingSink(this.d.reportSink), loggedInBizNo: (p, policy) => this.readLogin(p, policy) } : {}),
      ...(a.warm ? { stopAfterCheckpoint: WARM_CHECKPOINT } : {}),
      db: this.d.db, ledger: this.ledger, gates: this.gates,
      ...(inputs && !a.bulk ? {
        issuedElsewhere: (listed: ReadonlySet<string>) => {
          const known = new Set([...this.ledger.committedRefs(), ...(a.amend ? [a.amend.originalApprovalNo] : [])].map(portalApprovalNo));
          return [...listed].filter((n) => !known.has(portalApprovalNo(n)));
        },
      } : {}),
      ...(a.amend ? { takesBack, beforeFiling: (p, policy, signal) => this.amendStillSame(a, a.amend!.original, p, policy, signal), ownSheet: (no, p, policy) => this.ownSheet(a, no, p, policy) } : {}),
      history: (rb, card, listed) => {
        if (a.kind === 'cert') return CERT_CARDS.has(card) ? this.certHistory(a, profile, playbookId) : null;
        if (a.bulk || card === BULK_CARD) return a.bulk && card === BULK_CARD ? this.bulkHistory(a, playbookId) : null;
        if ((card !== 'invoice.confirm' && card !== AMEND_CARD) || (card === AMEND_CARD) !== !!a.amend || !inputs) return null;
        const h01 = rb as Readonly<Record<ReadbackKey, string>>;
        const history = {
          cpBizNoHmac: this.hmac('bizno', h01.counterpartBizNo),
          recipientEmailHmac: h01.counterpartEmail ? this.hmac('email', canonicalEmail(h01.counterpartEmail)) : null,
          businessKey: businessKey(h01),
        };
        const h = this.ledger.history({ ...history, intentId: a.intentId, ...(takesBack ? { amends: a.amend!.originalApprovalNo } : {}) });
        const reserved: GateField[] = [{ fieldKey: '$first.bizNo', value: String(h.firstBizNo) }, { fieldKey: '$first.email', value: String(h.firstEmail) }];
        // 일괄발급 줄(ADR-063)도 같은 사업 키로 본다. 일괄 줄의 running은 결과를 아직 모르는 것이라 in_doubt로 보인다.
        const dupStates = [...h.businessKeyStates, ...new BulkRepo(this.d.db).states(history.businessKey).map((st) => (st === 'running' ? 'in_doubt' : st))];
        if (listed) dupStates.push('committed');
        if (dupStates.length) reserved.push({ fieldKey: '$dup.businessKey', value: [...new Set(dupStates)].sort().join(',') });
        if (h.priorNotCommitted) reserved.push({ fieldKey: '$dup.priorNotCommitted', value: 'true' });
        if (a.amend) reserved.push({ fieldKey: '$amend.what', value: a.amend.what }, { fieldKey: '$amend.original', value: a.amend.originalApprovalNo });
        return {
          reserved,
          row: (x) => ({
            intentId: a.intentId, stepId: x.stepId, runId: a.runId, businessKey: history.businessKey, playbookId, inputsHash: a.inputsHash,
            packageDigest: a.packageDigest, actionHash: x.actionHash, deviceId: this.deviceId, cpBizNoHmac: history.cpBizNoHmac, recipientEmailHmac: history.recipientEmailHmac,
            issueKey: a.commitSteps.includes(x.stepId) ? a.issueKey : null,
          }),
        };
      },
      manualRow: (stepId) => {
        const x = { stepId, reqId: '', actionHash: sha256hex(jcs({ playbookId, stepId, inputsHash: a.inputsHash })) };
        if (cert) return { ...this.certHistory(a, profile, playbookId).row(x), ...(cert.byHandKey ? { businessKey: cert.byHandKey } : {}) };
        if (a.bulk) return this.bulkHistory(a, playbookId).row(x);
        return inputs ? this.draftRow(profile, inputs, { intentId: a.intentId, runId: a.runId, stepId, playbookId, inputsHash: a.inputsHash, packageDigest: a.packageDigest, issueKey: a.commitSteps.includes(stepId) ? a.issueKey : null }) : null;
      },
      journal: (type, payload) => {
        this.journal.append(a.runId, type, payload);
        rec?.journal(type);
        a.rehearsal?.journal(type);
        a.timing.journal(type);
        // 완료 알림: 홈택스 완료 창에 적힌 승인번호가 보이면 바로 보낸다. 발급 목록 확인 조회는 그 뒤에 이어진다(대표 결정 2026-11-23).
        const commitStep = typeof payload?.stepId === 'string' && a.commitSteps.includes(payload.stepId) ? payload.stepId : null;
        if (type === 'signflow.done_seen' && a.kind === 'invoice' && commitStep && typeof payload?.approvalNo === 'string') {
          this.ev({ runId: a.runId, type: 'issued', approvalNo: payload.approvalNo });
        }
        if ((type === 'report.read_ok' || type === 'report.read_failed') && a.report) {
          this.ev({ runId: a.runId, type: 'progress', done: ++a.report.read, ok: type === 'report.read_ok' });
        }
        if (type === 'ledger.committed' && a.kind === 'invoice' && commitStep) {
          const approvalNo = this.ledger.get(a.intentId, commitStep)?.verifyRef;
          if (approvalNo) this.ev({ runId: a.runId, type: 'issued', approvalNo });
        }
        // 서명 구간이 어디서 어긋났는지 로그만으로 보이게 한다(저널은 암호화된 DB에 있어 현장에서 못 읽는다). 값은 남기지 않는다.
        if (/^(signflow\.|sign\.turn_|human\.secret_)/.test(type)) {
          this.d.log.event('run.sign', { runId: a.runId, type, ...(typeof payload?.reason === 'string' ? { reason: payload.reason } : {}), ...(typeof payload?.code === 'string' ? { code_: payload.code } : {}), ...(typeof payload?.why === 'string' ? { why: payload.why } : {}), ...(typeof payload?.wrong === 'number' ? { wrong: payload.wrong } : {}), ...(typeof payload?.alert === 'string' ? { alert: payload.alert } : {}) });
        }
        if (type === 'lookup.step_failed' && payload) this.d.log.event('run.lookup_failed', { runId: a.runId, ...payload });
        if (type === 'verify.baseline_threw' && payload) this.d.log.event('run.baseline_threw', { runId: a.runId, ...payload });
        if (type === 'goto.prewarmed') this.d.log.event('run.goto_prewarmed', { runId: a.runId });
        if (type === 'readback.optional' && payload) this.d.log.event('run.readback_optional', { runId: a.runId, ...payload });
        if (type === 'readback.failed' && payload) this.d.log.event('run.readback_failed', { runId: a.runId, ...payload });
        if (type === 'lookup.table_failed' && payload) this.d.log.event('run.lookup_table_failed', { runId: a.runId, ...payload });
        if (type === 'run.handoff' && payload) this.d.log.event('run.handoff', { runId: a.runId, playbook: a.playbookId, ...payload });
        if (payload && AI_LOG.test(type)) {
          if (this.d.log.diag) this.d.log.diag(type, { runId: a.runId }, payload);
          else this.d.log.event(type, { runId: a.runId, ...payload });
        }
      },
      diag: (code, fields, data) => this.d.log.diag?.(code, { runId: a.runId, playbook: a.playbookId, ...fields }, data as DiagValue),
      phase: (phase, state, code) => this.ev({ runId: a.runId, type: 'phase', phase: phase as Phase, state, ...(code ? { code } : {}) }),
      postGate: (m) => this.gatePort(a, m),
      waiting: (reqId) => this.ev({ runId: a.runId, type: 'waiting', reqId }),
      paced: (ms) => a.timing.paced(ms),
      baselineFinished: () => a.timing.baselineFinished(),
      baselineDiagnosticFailed: (stepId) => this.d.log.event('run.baseline_diagnostic_failed', { runId: a.runId, stepId }),
      stepTimed: (name, stepId) => a.timing.step(name, stepId),
      ...(this.d.gateWaitMs !== undefined ? { gateWaitMs: this.d.gateWaitMs } : {}),
      ...(this.d.issueLock && !a.rehearsal ? { issueLock: this.d.issueLock } : {}),
      ...(this.d.issueLockWaitMs !== undefined ? { issueLockWaitMs: this.d.issueLockWaitMs } : {}),
      ...(this.d.issueLockRetryMs !== undefined ? { issueLockRetryMs: this.d.issueLockRetryMs } : {}),
      ...(this.d.trace || rec
        ? {
            trace: (e) => {
              rec?.step(e.name, e.stepId, e.type, e.code);
              this.d.trace?.(a.runId, e);
            },
          }
        : {}),
      handoff: (h) => this.ev({ runId: a.runId, type: 'handoff', phase: h.phase as Phase, ...(h.code ? { code: h.code } : {}), ...(h.formOpen ? { formOpen: true } : {}) }),
      ...(this.d.human ? { human: this.d.human } : {}),
      ...(this.d.handoffCapMs !== undefined ? { handoffCapMs: this.d.handoffCapMs } : {}),
      ...(this.d.lifetimeMs !== undefined ? { lifetimeMs: this.d.lifetimeMs } : {}),
      secretEvent: (e) => {
        if (a.warm && e.state === 'open') return this.stopSoon(a, 'warm.secret_needed');
        this.ev({ runId: a.runId, type: 'secret', ...e });
      },
      ...(rec ? { lookupClose: (p: Page) => rec.flush(p) } : {}),
      ...(a.rehearsal && this.d.rehearsalSnapDir ? { lookupSnap: (p: Page, at: { stepId: string; code: string }) => rehearsalSnap(p, this.d.rehearsalSnapDir!, `${a.runId}-lookup`, { phase: 'lookup', code: `${at.stepId}:${at.code}` }) } : {}),
      portalNotice: (n) => {
        if (inputs && n.ok && n.key === BIZNO_OK_KEY) this.fromPortal(a.runId, 'counterparty.verified', () => (this.d.data.counterparties.setVerification(inputs.counterpart.id, BIZNO_OK_STATUS), ['verifiedStatus']));
        this.ev({ runId: a.runId, type: 'notice', stepId: n.stepId, key: n.key, text: n.text, ok: n.ok });
      },
      readbackFixed: (rb, card) => {
        if (card !== 'invoice.confirm' || !inputs) return;
        const f = portalFill(rb);
        this.fromPortal(a.runId, 'profile.filled_from_portal', () => this.d.data.profiles.fillFromPortal(profile.id, f.profile));
        this.fromPortal(a.runId, 'counterparty.filled_from_portal', () => this.d.data.counterparties.fillFromPortal(inputs.counterpart.id, f.counterparty));
      },
      ...(this.d.secretTtlMs !== undefined ? { secretTtlMs: this.d.secretTtlMs } : {}),
    });
    a.ir = run;
    const r = await run.run();
    return r.filed === 'hand' && r.code === 'cert.not_issued' && cert!.byYear ? { ...r, again: { ref: null } } : r;
  }

  /** 직접 냈다고 한 신청을 목록에서 찾았거나, 충분히 기다려 다 읽은 목록에 없다. 이 앱이 낸 신청이 아니므로 그 실행의 결과로 알리지 않는다. */
  private closeByHand(row: LedgerRow): void {
    this.ledger.resolve(row.intentId, row.stepId, 'not_committed', 'verify');
  }

  private recordCounterparts(a: ActiveRun, inputs: RunInputs | null): RecordProfile[] {
    if (a.bulk) return a.bulk.plan.rows.map((r) => ({ bizNo: r.buyer.bizNo, displayName: r.buyer.name, repName: r.buyer.repName, email: r.buyer.email ?? null }));
    if (!inputs) return [];
    const cp = this.d.data.counterparties.get(inputs.counterpart.id);
    return [{ bizNo: inputs.counterpart.bizNo, displayName: inputs.counterpart.name, repName: cp?.repName ?? null, address: cp?.address ?? null, email: inputs.email ?? cp?.email ?? null, phone: cp?.phone ?? null }];
  }

  /** 일괄발급 승인(ADR-063): 묶음 전체 해시, 합계, 첫 거래처를 예약 키로 묶는다. 장부 줄은 묶음 하나를 의도 하나로 적는다. */
  private bulkHistory(a: ActiveRun, playbookId: string): GateHistory {
    const plan = a.bulk!.plan;
    const key = sha256hex(jcs({ bulk: plan.keys }));
    const cpBizNoHmac = this.hmac('bulk', plan.rowsHash);
    const reserved: GateField[] = [
      { fieldKey: '$bulk.total', value: plan.total },
      { fieldKey: '$bulk.rows', value: plan.rowsHash },
      { fieldKey: '$bulk.first', value: plan.first },
    ];
    return {
      reserved,
      row: (x) => ({
        intentId: a.intentId, stepId: x.stepId, runId: a.runId, businessKey: key, playbookId, inputsHash: a.inputsHash,
        packageDigest: a.packageDigest, actionHash: x.actionHash, deviceId: this.deviceId, cpBizNoHmac, recipientEmailHmac: null, issueKey: null,
      }),
    };
  }

  private certHistory(a: ActiveRun, profile: Profile, playbookId: string): GateHistory {
    const cert = a.cert!;
    const cpBizNoHmac = this.hmac('cert', profile.bizNo!.replace(/\D/g, ''));
    const h = this.ledger.history({ cpBizNoHmac, recipientEmailHmac: null, businessKey: cert.businessKey });
    const reserved: GateField[] = [];
    if (h.businessKeyStates.length) reserved.push({ fieldKey: '$dup.businessKey', value: [...new Set(h.businessKeyStates)].sort().join(',') });
    if (h.priorNotCommitted) reserved.push({ fieldKey: '$dup.priorNotCommitted', value: 'true' });
    return {
      reserved,
      row: (x) => ({
        intentId: a.intentId, stepId: x.stepId, runId: a.runId, businessKey: cert.businessKey, playbookId, inputsHash: a.inputsHash,
        packageDigest: a.packageDigest, actionHash: x.actionHash, deviceId: this.deviceId, cpBizNoHmac, recipientEmailHmac: null, issueKey: null,
      }),
    };
  }

  /**
   * 오늘 같은 서류를 같은 입력으로 이미 신청했으면 그 코드(새로 신청하지 않는다). 신청 목록을 먼저 읽는 패키지(listed, prior 스텝)는 앞 신청의 상태를
   * 목록에서 보므로 원본까지 받은 때만 여기서 막고, 읽지 않는 패키지는 원장만으로 막는다.
   */
  private earlierCert(x: { playbookId: string; inputsHash: string; businessKey: string; profile: Profile; listed: boolean }): string | null {
    if (x.listed) {
      const midnight = new Date(`${kstDay(this.rate.clock().now)}T00:00:00+09:00`).toISOString();
      return this.runs.savedDocument({ playbookId: x.playbookId, inputsHash: x.inputsHash, profileId: x.profile.id, sinceIso: midnight }) ? 'cert.already_issued_today' : null;
    }
    const states = this.ledger.statesByBusinessKey(x.businessKey);
    return states.includes('committed') ? 'cert.already_issued_today' : states.some((s) => s !== 'not_committed') ? 'cert.earlier_unconfirmed' : null;
  }

  /**
   * 신청 목록에서 앞서 낸 같은 신청을 고른다(certStanding). 결과 모름 신청의 원장도 정리한다: 목록에서 찾으면 committed,
   * 다 읽은 목록에 LOST_LOOKUPS번 잇달아 없으면 not_committed. 정부24 목록은 읽지 못한 때도 0건이나 일부만 보여, 없다고 적지 않고 그날은 다시 신청하지 않는다.
   */
  private certPrior(a: ActiveRun, profile: Profile): NonNullable<IrRunInput['prior']> {
    const cert = a.cert!;
    const cpBizNoHmac = this.hmac('cert', profile.bizNo!.replace(/\D/g, ''));
    let reads = 0;
    return (r) => {
      const pc = Date.now();
      const now = r.portalAt ?? pc;
      const ahead = now - pc;
      const today = Math.min(Date.parse(`${kstDay(now)}T00:00:00+09:00`), now - SAME_DAY_GRACE_MS);
      const asked = this.runs.firstStarted({ playbookId: a.playbookId, inputsHash: a.inputsHash, profileId: profile.id, sinceIso: new Date(today - ahead).toISOString() });
      const sent = this.ledger.sentSince(a.playbookId, new Date(pc - CERT_LIST_MS).toISOString()).filter((x) => x.cpBizNoHmac === cpBizNoHmac);
      const sentAt = (x: LedgerRow) => (x.portalAt ? Date.parse(x.portalAt) : Date.parse(x.armedAt) + ahead);
      const byHand = sent.filter((x) => x.businessKey === cert.byHandKey && x.state !== 'committed' && x.inputsHash === a.inputsHash);
      const own = sent
        .filter((x) => a.commitSteps.includes(x.stepId) && x.businessKey !== cert.byHandKey)
        .map((x) => ({ ref: x.verifyRef, sentAt: sentAt(x), timed: !!x.portalAt || r.portalAt !== null, baselineRefs: x.baselineRefs, same: x.inputsHash === a.inputsHash, row: x }));
      const said = byHand.map((x) => ({ ref: null, sentAt: sentAt(x), timed: false, baselineRefs: x.baselineRefs, same: true, row: x }));
      const st = certStanding({ rows: r.rows, more: r.more, own, byHand: said, now, askedAt: asked ? Date.parse(asked) + ahead : now, onlyCheck: cert.checkOnly, others: cert.others, byYear: cert.byYear });
      for (const x of st.tied) this.settle(x.own.row, { state: 'committed', reason: 'reverify', ref: x.ref });
      if (st.t === 'found') {
        for (const x of byHand) if (!x.baselineRefs?.includes(st.row.ref)) this.closeByHand(x);
        const mine = own.find((x) => x.ref === st.row.ref);
        const filed: FiledBy = mine ? (mine.row.reason === 'reverify' ? 'unsure' : 'app') : st.tied.some((x) => x.ref === st.row.ref) ? 'unsure' : 'hand';
        return { ...st.row, filed };
      }
      if (st.t === 'unseen' || (st.lost.length && GOV24_CERTS.some((d) => d.id === a.playbookId))) return { code: 'cert.earlier_unconfirmed' };
      if (st.lost.length && ++reads < LOST_LOOKUPS) return { again: true };
      for (const x of byHand) this.closeByHand(x);
      for (const x of st.lost) if (!byHand.includes(x.row)) this.settle(x.row, { state: 'not_committed', reason: 'verify' });
      return cert.checkOnly ? { code: 'cert.not_applied' } : null;
    };
  }

  private certPackageFor(playbookId: string, rehearsal: boolean): IrPackage {
    if (this.d.ir && this.d.ir.pkg.files.manifest.id === playbookId) return this.d.ir;
    const local = rehearsal ? (this.d.certRehearsalSource?.(playbookId) ?? null) : null;
    if (local?.ok) return local.ir;
    if (local) {
      this.d.log.event('run.rehearsal_package_refused', { code: local.code, playbook: playbookId });
      throw new RunEnd('failed', local.code);
    }
    const r = this.d.certSource?.(playbookId) ?? { ok: false as const, code: 'package.not_loaded' };
    if (r.ok) return r.ir;
    if (r.code === 'cert.unknown_doc') this.d.log.event('run.cert_unknown_doc', { playbook: playbookId });
    if (r.code === 'package.not_loaded' || r.code === 'cert.unknown_doc') throw new RunEnd('failed', 'package.not_loaded');
    this.d.log.event('run.package_refused', { code: r.code, playbook: playbookId });
    if (r.code === 'registry.app_version_low') throw new RunEnd('failed', 'package.app_old');
    throw new RunEnd('failed', 'package.load_failed');
  }

  private fromPortal(runId: string, type: string, write: () => readonly string[]): void {
    try {
      const keys = write();
      if (keys.length) this.journal.append(runId, type, { fields: keys.join(',') });
    } catch (e) {
      this.d.log.event('run.portal_fill_failed', { runId, type, err: (e as Error)?.message?.slice(0, 40) ?? 'unknown' });
    }
  }

  private checkStop(a: ActiveRun): void {
    if (!a.downgraded) {
      const p = this.d.permit?.(a.playbookId);
      if (p && !p.ok) this.downgradeH01(a, p);
    }
    if (a.halt) throw a.halt;
    if (a.stop) throw new RunEnd('stopped', 'run.stopped');
  }

  private hooks(a: ActiveRun) {
    return {
      phase: (phase: Phase, state: 'now' | 'done' | 'attention', code?: string) => this.ev({ runId: a.runId, type: 'phase', phase, state, code }),
      checkStop: () => this.checkStop(a),
      ...(this.d.trace ? { step: (stepId: string, type: string) => this.d.trace!(a.runId, { name: 'step.started', stepId, type }) } : {}),
      gate: (rb: Readback) => this.openGate(a, rb),
      arm: () => this.arm(a),
      dispatched: () => {
        this.ledger.dispatched(a.intentId, H01_COMMIT_STEP);
        this.journal.append(a.runId, 'ledger.dispatched');
      },
      resolve: (state: 'committed' | 'not_committed' | 'in_doubt', reason: 'pre_dispatch_mismatch' | 'identity_mismatch' | 'signal' | 'verify' | null, ref: string | null) => {
        this.ledger.resolve(a.intentId, H01_COMMIT_STEP, state, reason, ref);
        this.journal.append(a.runId, `ledger.${state}`, { reason: reason ?? '' });
      },
    };
  }

  private async openGate(a: ActiveRun, rb: Readback): Promise<{ readbackHash: string }> {
    this.checkStop(a);
    if (a.policy?.latched) throw a.policy.latched;
    const history = {
      cpBizNoHmac: this.hmac('bizno', rb.counterpartBizNo),
      recipientEmailHmac: rb.counterpartEmail ? this.hmac('email', canonicalEmail(rb.counterpartEmail)) : null,
      businessKey: businessKey(rb),
    };
    const h = this.ledger.history(history);
    const reserved: GateField[] = [{ fieldKey: '$first.bizNo', value: String(h.firstBizNo) }, { fieldKey: '$first.email', value: String(h.firstEmail) }];
    if (h.businessKeyStates.length) reserved.push({ fieldKey: '$dup.businessKey', value: [...new Set(h.businessKeyStates)].sort().join(',') });
    if (h.priorNotCommitted) reserved.push({ fieldKey: '$dup.priorNotCommitted', value: 'true' });
    const waitMs = this.d.gateWaitMs ?? (H01.steps.find((s) => s.id === GATE_STEP) as { waitMs: number }).waitMs;
    const req = buildGateRequest({ runId: a.runId, gateStepId: GATE_STEP, readback: rb, reserved, packageDigest: a.packageDigest, authorizes: [H01_COMMIT_STEP], intentId: a.intentId, waitMs });
    const rbHash = req.cardHashInputs.readbackHash;
    this.gates.open(req.reqId, a.runId);
    this.journal.append(a.runId, 'gate.requested', { reqId: req.reqId, first: h.firstBizNo, dup: h.businessKeyStates.length > 0 });
    const decided = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.gates.decide(req.reqId, 'expired', 'timeout')) this.journal.append(a.runId, 'gate.expired', { reqId: req.reqId });
        this.closeGate(a, 'expired');
        reject(new RunEnd('expired', 'gate.expired'));
      }, waitMs);
      a.gate = { req, rb, rbHash, deadline: Date.now() + waitMs, timer, resolve, reject, history };
    });
    this.gatePort(a, { t: 'gate.request', req });
    this.ev({ runId: a.runId, type: 'waiting', reqId: req.reqId });
    await decided;
    const until = Date.now() + DENY_PRIORITY_MS;
    while (Date.now() < until && !a.stop && !a.halt && !a.policy?.latched) await new Promise((r) => setTimeout(r, 50));
    const halt = a.policy?.latched ?? a.halt ?? (a.stop ? new RunEnd('stopped', 'gate.stopped') : null);
    if (halt) {
      if (this.gates.withdraw(req.reqId, a.stop ? 'local' : 'policy')) this.journal.append(a.runId, 'gate.withdrawn', { reqId: req.reqId });
      this.closeGate(a, a.stop ? 'stopped' : 'signal');
      throw halt;
    }
    const runKey = randomBytes(32);
    const exp = Date.now() + Math.min(COMMIT_WINDOW_MS, W_MAX_MS);
    const mac = createHmac('sha256', runKey).update(cbor({ runId: a.runId, gateStepId: GATE_STEP, actionHash: Buffer.from(req.actionHash, 'hex'), exp, nonce: randomBytes(16) })).digest();
    runKey.fill(0);
    a.token = { reqId: req.reqId, mac, exp, used: false };
    a.pendingArm = { req, history };
    return { readbackHash: rbHash };
  }

  private arm(a: ActiveRun): void {
    const t = a.token;
    const p = a.pendingArm;
    if (a.stop || a.halt) {
      if (t && this.gates.withdraw(t.reqId, a.stop ? 'local' : 'policy')) this.journal.append(a.runId, 'gate.withdrawn', { reqId: t.reqId });
      throw a.halt ?? new RunEnd('stopped', 'gate.stopped');
    }
    if (!t || !p || t.used || Date.now() > t.exp) throw new RunEnd('failed', 'token.invalid');
    t.used = true;
    t.mac.fill(0);
    try {
      this.d.db.transaction(() => {
        a.policy!.commit();
        this.ledger.consumeAndArm(p.req.reqId, {
          intentId: a.intentId, stepId: H01_COMMIT_STEP, runId: a.runId, businessKey: p.history.businessKey, playbookId: H01.id, inputsHash: a.inputsHash,
          packageDigest: a.packageDigest, actionHash: p.req.actionHash, deviceId: this.deviceId, cpBizNoHmac: p.history.cpBizNoHmac, recipientEmailHmac: p.history.recipientEmailHmac,
          issueKey: a.issueKey,
        });
      })();
    } catch (e) {
      if (e instanceof RunEnd) throw e;
      throw new RunEnd('failed', e instanceof LedgerError ? e.code : 'ledger.error');
    }
    a.armed = true;
    a.pendingArm = null;
    this.journal.append(a.runId, 'ledger.armed', { reqId: p.req.reqId });
  }

  private latched(a: ActiveRun, end: RunEnd): void {
    const g = a.gate;
    if (!g) return;
    if (this.gates.decide(g.req.reqId, 'denied', 'policy')) this.journal.append(a.runId, 'gate.denied', { reqId: g.req.reqId, by: 'policy' });
    this.closeGate(a, 'signal');
    g.reject(end);
  }

  private closeGate(a: ActiveRun, reason: string): void {
    const g = a.gate;
    if (!g) return;
    clearTimeout(g.timer);
    a.gate = null;
    this.gatePort(a, { t: 'gate.closed', runId: a.runId, reqId: g.req.reqId, reason });
  }

  private gatePort(a: ActiveRun, m: GatePortMessage): void {
    if (!a.rehearsal) return this.d.postGate(m);
    if (m.t !== 'gate.request' || a.rehearsal.gateStep) return;
    a.rehearsal.gateStep = m.req.gateStepId;
    this.journal.append(a.runId, 'rehearsal.gate_reached', { stepId: m.req.gateStepId });
    this.stopSoon(a, null);
  }

  private async snapThenStop(a: ActiveRun, at: { phase: string; code?: string }): Promise<void> {
    const dir = this.d.rehearsalSnapDir;
    if (dir && a.page && a.rehearsal && !a.rehearsal.snapped) {
      a.rehearsal.snapped = true;
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([rehearsalSnap(a.page, dir, a.runId, at).catch(() => {}), new Promise<void>((r) => (timer = setTimeout(r, 6_000)))]).finally(() => clearTimeout(timer));
    }
    this.stopSoon(a, 'rehearsal.handoff_stop');
  }

  private stopSoon(a: ActiveRun, journalType: string | null): void {
    if (journalType) this.journal.append(a.runId, journalType);
    setImmediate(() => {
      if (this.active !== a) return;
      try {
        this.stop(a.runId);
      } catch (e) {
        this.d.log.event('run.rehearsal_stop_failed', { runId: a.runId, error: e instanceof RunEnd ? e.code : 'error' });
      }
    });
  }

  answer(x: unknown): { ok: boolean; code?: string } {
    const a = this.active;
    const g = a?.gate;
    const ap = x as Partial<LocalApproval> | null;
    const reject = (code: string) => {
      this.d.log.event('gate.answer_rejected', { code });
      if (a) this.journal.append(a.runId, 'gate.answer_rejected', { code });
      return { ok: false, code };
    };
    if (a?.rehearsal) return reject('rehearsal');
    if (a?.ir) return this.answerIr(a, a.ir, ap, reject);
    if (!a || !g) return reject('no_open_gate');
    if (a.stop) return reject('stopped');
    if (!ap || typeof ap !== 'object' || ap.v !== 2) return reject('bad_version');
    if (ap.runId !== a.runId || ap.gateStepId !== g.req.gateStepId || ap.reqId !== g.req.reqId) return reject('wrong_gate');
    if (ap.approvalNonce !== g.req.approvalNonce) return reject('wrong_nonce');
    if (ap.actionHash !== g.req.actionHash) return reject('wrong_action');
    const now = Date.now();
    if (typeof ap.exp !== 'number' || ap.exp < now || ap.exp > now + LOCAL_APPROVAL_TTL_MS + 5_000) return reject('expired');
    if (now > g.deadline) return reject('gate_expired');
    if (!PRESENCE_OK.has(String(ap.presence)) || (ap.presence === 'click+batch' && g.req.docType !== 'H-01')) return reject('presence_unsupported');
    if (ap.presence === 'remote+px' && remotePresenceRefusal(g.req)) return reject('remote_not_allowed');
    if (typeof ap.mac !== 'string' || !ap.mac) return reject('no_mac');
    if (!this.gates.decide(g.req.reqId, 'approved', ap.presence === 'remote+px' ? 'remote' : 'local')) return reject('not_open');
    this.journal.append(a.runId, 'gate.approved', { reqId: g.req.reqId, presence: String(ap.presence) });
    clearTimeout(g.timer);
    a.gate = null;
    g.resolve();
    return { ok: true };
  }

  private answerIr(a: ActiveRun, run: IrRun, ap: Partial<LocalApproval> | null, reject: (code: string) => { ok: boolean; code?: string }): { ok: boolean; code?: string } {
    const req = run.gateReq;
    if (!req) return reject('no_open_gate');
    if (a.stop) return reject('stopped');
    if (!ap || typeof ap !== 'object' || ap.v !== 2) return reject('bad_version');
    if (ap.runId !== a.runId || ap.gateStepId !== req.gateStepId || ap.reqId !== req.reqId) return reject('wrong_gate');
    if (ap.approvalNonce !== req.approvalNonce) return reject('wrong_nonce');
    if (ap.actionHash !== req.actionHash) return reject('wrong_action');
    const now = Date.now();
    if (typeof ap.exp !== 'number' || ap.exp < now || ap.exp > now + LOCAL_APPROVAL_TTL_MS + 5_000) return reject('expired');
    if (now > run.gateDeadline) return reject('gate_expired');
    if (!PRESENCE_OK.has(String(ap.presence)) || (ap.presence === 'click+batch' && req.docType !== 'H-01')) return reject('presence_unsupported');
    if (ap.presence === 'remote+px' && remotePresenceRefusal(req)) return reject('remote_not_allowed');
    if (typeof ap.mac !== 'string' || !ap.mac) return reject('no_mac');
    const r = run.approve(req.reqId, req.actionHash, ap.presence === 'remote+px' ? 'remote' : 'local');
    if (r.ok) this.journal.append(a.runId, 'gate.presence', { reqId: req.reqId, presence: String(ap.presence) });
    return r.ok ? { ok: true } : reject('not_open');
  }

  answerFromRelay(method: string): never {
    this.d.log.event('security.gate_answer_from_relay', { method: method.slice(0, 40).replace(/[^A-Za-z0-9_.:-]/g, '_') });
    if (this.active) this.journal.append(this.active.runId, 'security.gate_answer_from_relay', {});
    throw new RunEnd('failed', 'forbidden_channel');
  }

  stop(runId: string): { stopped: boolean } {
    const a = this.active;
    if (!a || a.runId !== runId) return { stopped: false };
    if (a.cert && a.ir?.armed) {
      this.journal.append(a.runId, 'run.stop_after_apply', {});
      a.stop = true;
      a.ir.stop();
      return { stopped: true };
    }
    if (a.ir?.waiting) {
      this.journal.append(a.runId, 'run.stop_in_wait', { armed: a.ir.armed });
      a.stop = !a.ir.armed;
      a.ir.stop();
      return { stopped: !a.ir.armed };
    }
    if (a.armed || a.ir?.armed) throw new RunEnd('failed', 'already_issuing');
    a.stop = true;
    a.startupAbort.abort(new RunEnd('stopped', 'run.stopped'));
    if (a.ir) {
      a.ir.stop();
      return { stopped: true };
    }
    const g = a.gate;
    if (g) {
      if (this.gates.decide(g.req.reqId, 'denied', 'local')) this.journal.append(a.runId, 'gate.denied', { reqId: g.req.reqId });
      this.closeGate(a, 'stopped');
      g.reject(new RunEnd('stopped', 'gate.stopped'));
    }
    return { stopped: true };
  }

  resume(runId: string): { ok: boolean; code?: string } {
    const a = this.active;
    if (!a || a.runId !== runId || !a.ir) return { ok: false, code: 'not_handed_off' };
    const r = a.ir.command('resume');
    if (r.ok) this.journal.append(a.runId, 'run.resume_requested', {});
    return r;
  }

  async simpleAuth(runId: string, op: 'request' | 'complete', d?: SimpleAuthIdentity): Promise<{ ok: boolean; code?: string }> {
    const a = this.active;
    if (!a || a.runId !== runId || !a.ir) return { ok: false, code: 'not_handed_off' };
    const r = await a.ir.simpleAuth(op, d);
    this.journal.append(a.runId, 'run.simple_auth_requested', { op, ok: r.ok });
    return r;
  }

  address(runId: string): AddressTurn | null {
    return this.active?.runId === runId ? (this.active.ir?.address ?? null) : null;
  }

  async findAddress(runId: string, text: string): Promise<AddressTurn | null> {
    const search = text.normalize('NFC').replace(/\s+/g, ' ').trim();
    const a = this.active;
    if (!search || a?.runId !== runId || !a.ir) return null;
    this.journal.append(runId, 'run.address_find_requested', {});
    this.d.log.event('run.address_find_requested', { runId });
    return a.ir.findAddress(search);
  }

  pickAddress(runId: string, road: string, detail: string): { ok: boolean; code?: string } {
    const a = this.active;
    if (a?.runId !== runId || !a.ir) return { ok: false, code: 'not_handed_off' };
    const r = a.ir.pickAddress(road, detail.normalize('NFC').replace(/\s+/g, ' ').trim());
    this.journal.append(runId, 'run.address_picked', { ok: r.ok });
    this.d.log.event('run.address_picked', { runId, ok: r.ok });
    return r;
  }

  private certAddress(profile: Profile): (CertAddress & { settled: boolean }) | null {
    const kept = this.d.data.profiles.certAddress(profile.id);
    if (kept) return { ...kept, settled: false };
    const known = gov24Address(profile.address);
    return known && { ...known, settled: known.detail !== '' };
  }

  manualDone(runId: string): { ok: boolean; code?: string } {
    const a = this.active;
    if (!a || a.runId !== runId || !a.ir) return { ok: false, code: 'not_handed_off' };
    const r = a.ir.command('manual');
    if (r.ok) this.journal.append(a.runId, 'run.manual_done_requested', {});
    return r;
  }

  recheckPermit(): void {
    const a = this.active;
    if (!a) return;
    if (a.ir) return void a.ir.recheck();
    if (a.downgraded) return;
    const p = this.d.permit?.(a.playbookId);
    if (p && !p.ok) this.downgradeH01(a, p);
  }

  private downgradeH01(a: ActiveRun, p: Denied): void {
    a.downgraded = p;
    this.d.log.event('run.downgrade', { code: p.code, armed: a.armed });
    if (a.armed) {
      this.journal.append(a.runId, 'run.downgrade_deferred', { code: p.code });
      return;
    }
    this.journal.append(a.runId, 'run.downgraded', { code: p.code });
    if (a.halt) return;
    const end = new RunEnd('handoff', p.code);
    a.halt = end;
    const g = a.gate;
    if (g) {
      if (this.gates.decide(g.req.reqId, 'denied', 'policy')) this.journal.append(a.runId, 'gate.denied', { reqId: g.req.reqId, by: 'policy' });
      this.closeGate(a, 'stopped');
      g.reject(end);
    }
  }

  leakSuspected(): void {
    const a = this.active;
    this.d.log.event('vault.leak_suspected', { active: !!a, armed: !!a?.armed });
    if (!a) return;
    this.journal.append(a.runId, 'vault.leak_suspected', { armed: a.armed || !!a.ir?.armed });
    if (a.ir) return a.ir.halt('vault.leak_suspected');
    if (a.armed || a.halt) return;
    const end = new RunEnd('failed', 'vault.leak_suspected');
    a.halt = end;
    const g = a.gate;
    if (g) {
      if (this.gates.decide(g.req.reqId, 'denied', 'policy')) this.journal.append(a.runId, 'gate.denied', { reqId: g.req.reqId, by: 'policy' });
      this.closeGate(a, 'signal');
      g.reject(end);
    }
  }

  certInputsOf(runId: string): Readonly<Record<string, string>> | null {
    const a = this.active;
    return a && a.runId === runId && a.cert ? { ...a.cert.inputs } : null;
  }

  private settle(row: LedgerRow, s: Settlement): boolean {
    try {
      this.d.db.transaction(() => {
        if (s.state === 'committed') this.ledger.resolve(row.intentId, row.stepId, 'committed', s.reason, s.ref);
        else this.ledger.resolve(row.intentId, row.stepId, 'not_committed', s.reason);
        if (row.playbookId === AMEND_PLAYBOOK_ID) new AmendRepo(this.d.db).finish(row.runId, s.state === 'committed' ? 'committed' : 'failed', s.state === 'committed' ? portalApprovalNo(s.ref) : null);
      })();
    } catch (e) {
      if (e instanceof LedgerError) return false;
      throw e;
    }
    this.journal.append(row.runId, `ledger.${s.state}`, { reason: s.reason, stepId: row.stepId });
    this.ev(s.state === 'committed' ? { runId: row.runId, type: 'settled', state: 'committed', approvalNo: portalApprovalNo(s.ref) } : { runId: row.runId, type: 'settled', state: 'not_committed' });
    return true;
  }

  private bizNoOf(runId: string, inp: RunInputsSummary): string | null {
    if (inp.amendOf) return new AmendRepo(this.d.db).byRun(runId)?.cpBizNo ?? null;
    return this.d.data.counterparties.get(inp.counterpartyId)?.bizNo ?? null;
  }

  private salePorts() {
    return {
      ledger: this.ledger, now: this.rate.clock().now, inputsOf: (runId: string) => this.d.runInputs?.(runId) ?? null,
      bizNoOf: (runId: string, inp: RunInputsSummary) => this.bizNoOf(runId, inp), bizNoHmac: (bizNo: string) => this.hmac('bizno', bizNo),
    };
  }

  async reverify(again = false): Promise<ReverifyResult & { older: SyncStep[]; open: SyncStep[] }> {
    if (this.endUnwritten && !this.active) this.recover();
    const ports = this.salePorts();
    const today = kstDay(ports.now);
    const since = new Date(Date.parse(`${today}T00:00:00+09:00`)).toISOString();
    const needs = saleListNeeds(ports);
    const older = inDoubtPlan(needs.filter((n) => n.issuedOn < today), today);
    const due = this.ledger.openInDoubt().some((r) => r.armedAt >= since && (again || r.reverifyDay !== today));
    return { ...(due ? await this.reverifyToday(again) : { ok: true as const, checked: 0, committed: 0, notCommitted: 0, unknown: 0, skipped: 0 }), older, open: inDoubtPlan(needs, today) };
  }

  private async reverifyToday(again: boolean): Promise<ReverifyResult> {
    const none = { checked: 0, committed: 0, notCommitted: 0, unknown: 0, skipped: 0 };
    if (this.prewarming) await this.prewarming;
    if (this.active || this.reverifying) return { ok: false, code: 'busy', ...none };
    if (this.engine !== 'ir') return { ok: false, code: 'reverify.unsupported', ...none };
    const page = this.d.currentPage?.() ?? null;
    const profile = this.d.data.profiles.byKind('business');
    if (!page || page.isClosed()) return { ok: false, code: 'reverify.no_browser', ...none };
    if (!profile) return { ok: false, code: 'profile_missing', ...none };
    this.reverifying = true;
    try {
      const ir = this.packageForRun(false);
      const pm = this.d.permit?.(ir.pkg.files.manifest.id);
      if (pm && !pm.ok) {
        this.d.log.event('run.policy_refused', { kind: this.d.portal.kind, code: pm.code });
        return { ok: false, code: pm.code, ...none };
      }
      const amend = this.amendForReverify(ir);
      const startPolicy = this.d.portal.kind === 'hometax' ? (this.d.receivedPolicy?.() ?? null) : null;
      if (!(await waitForLookupPopupCleanup(page))) {
        await this.discardLookupPage();
        return { ok: false, code: 'reverify.no_browser', ...none };
      }
      return await reverifyInDoubt({
        page, irs: amend ? [ir, amend] : [ir], portal: runPortalConfig(this.d.portal, startPolicy), ledger: this.ledger, settle: (row, s) => this.settle(row, s), rate: this.rate,
        signals: this.runSignals(this.d.portal.kind, () => false, startPolicy), profileId: profile.id, bizNo: profile.bizNo ?? '', log: this.d.log, now: this.rate.clock().now, again,
        endedAt: (runId) => this.runs.finishedAt(runId),
        inputsOf: (runId) => this.d.runInputs?.(runId) ?? null,
        bizNoOf: (runId, inp) => this.bizNoOf(runId, inp),
        bizNoHmac: (bizNo) => this.hmac('bizno', bizNo),
        admit: () => {
          this.rate.pinRun();
          this.rate.admit(profile.id, { irreversible: false });
        },
      });
    } catch (e) {
      if (e instanceof RunEnd) return { ok: false, code: e.code, ...none };
      this.d.log.event('run.reverify_error', { err: (e as Error)?.name ?? 'unknown' });
      return { ok: false, code: 'engine.error', ...none };
    } finally {
      this.rate.unpinRun();
      this.reverifying = false;
    }
  }

  private amendForReverify(ir: IrPackage): IrPackage | null {
    let amend: IrPackage;
    try {
      amend = this.amendPackageFor(false);
    } catch {
      return null;
    }
    if (ir.pkg.files.manifest.id === AMEND_PLAYBOOK_ID || amend.pkg.files.manifest.id !== AMEND_PLAYBOOK_ID) return null;
    const pm = this.d.permit?.(AMEND_PLAYBOOK_ID);
    return pm && !pm.ok ? null : amend;
  }

  /** 홈택스 목록을 지금 다시 읽어, 이 계산서가 홈택스에서 이미 고쳐졌거나 앱이 아는 것과 다르면 발급하지 않는다. 다르면 읽은 목록을 장부에 넣어 다음부터 제대로 보인다. */
  private async amendStillSame(a: ActiveRun, original: AmendedOriginal, page: Page, policy: RunEnforcer, signal: AbortSignal): Promise<ActResult> {
    const read = await readSaleList({ page, ir: a.pkg!, policy, runId: a.runId, from: original.issueDate, today: kstDay(this.rate.clock().now), signal });
    if (signal.aborted) return { ok: false, code: 'run.stopped' };
    if (!read) return { ok: false, code: 'verify.baseline_missing' };
    const r = amendedOnHometax(original, read.flatMap((x) => x.rows ?? []));
    this.d.log.event('run.amend_checked', { runId: a.runId, ...(r.ok ? {} : { code: r.code }) });
    if (!r.ok && this.d.reportSink) {
      try {
        for (const x of read) await this.d.reportSink.put(a.runId, x);
      } catch {
        this.d.log.event('run.amend_list_not_saved', { runId: a.runId });
      }
    }
    return r;
  }

  private async ownSheet(a: ActiveRun, approvalNo: string, page: Page, policy: RunEnforcer): Promise<boolean> {
    const { originalApprovalNo, sheet } = a.amend!;
    const read = await readSaleList({ page, ir: a.pkg!, policy, runId: a.runId, from: sheet.issueDate, today: sheet.issueDate, signal: new AbortController().signal });
    const rows = (read ?? []).flatMap((x) => x.rows ?? []).map((r) => ({ approvalNo: String(r.approvalNo), amendOf: r.amendOf as string | null | undefined, total: Number(r.total) }));
    return amendChain(approvalNo, withLinks(amendLinks(this.d.db), rows)).up.includes(originalApprovalNo.replace(/-/g, ''));
  }

  private async readLogin(page: Page, policy: RunEnforcer): Promise<string | null> {
    const r = this.d.irSource?.();
    return r?.ok ? loggedInBizNo(page, r.ir, policy) : null;
  }

  private settlingSink(sink: ReportSink): ReportSink {
    return {
      put: async (runId, item) => {
        if (item.kind === 'sale_invoice' && item.rows) this.settleFromSaleList(item.from, item.to, item.rows, !!item.mine);
        await sink.put(runId, item);
      },
      ...(sink.done ? { done: (runId: string) => sink.done!(runId) } : {}),
    };
  }

  private settleFromSaleList(from: string, to: string, rows: ReadonlyArray<Record<string, unknown>>, mine: boolean): void {
    const me = this.d.data.profiles.byKind('business')?.bizNo;
    const suppliers = rows.flatMap((r) => (typeof r.supplierBizNo === 'string' && r.supplierBizNo ? [r.supplierBizNo] : []));
    if (suppliers.some((x) => x !== me)) return;
    const list = rows.flatMap((r): SaleListRow[] =>
      typeof r.approvalNo === 'string' && typeof r.writtenOn === 'string' && typeof r.buyerBizNo === 'string' && Number.isSafeInteger(r.supply) && Number.isSafeInteger(r.tax)
        ? [{ approvalNo: r.approvalNo, writtenOn: r.writtenOn, buyerBizNo: r.buyerBizNo, supply: r.supply as number, tax: r.tax as number, amendOf: r.amendOf === null || typeof r.amendOf === 'string' ? r.amendOf : undefined }]
        : [],
    );
    settleInDoubtFromSaleList({ ...this.salePorts(), settle: (row, s) => this.settle(row, s), log: this.d.log, links: amendLinks(this.d.db), list: { from, to, rows: list, mine: mine || suppliers.length > 0 } });
  }

  get activeRunId(): string | null {
    return this.active?.runId ?? null;
  }

  /** 앱이 홈택스 창을 쓰는 중인가. 사람에게 맡긴 동안은 아니다. */
  get driving(): boolean {
    return this.reverifying || this.prewarming !== null || (this.active !== null && !this.active.ir?.waiting);
  }

  /**
   * 쉬는 동안 발급 화면을 미리 열어 둔다. 플레이북의 form 체크포인트 URL로 한 번 이동할 뿐이고, 입력·클릭은 하지 않는다.
   * 실행 중이거나, 열린 포털 페이지가 없거나, 쿨다운·분당 네비게이션 상한에 걸리면 하지 않는다. 이동은 분당 네비게이션에 센다.
   */
  prewarm(o: { force?: boolean } = {}): Promise<{ result: string }> {
    const done = (result: string) => Promise.resolve({ result });
    if (this.engine !== 'ir' || this.d.portal.kind !== 'hometax') return done('unsupported');
    if (this.active || this.prewarming || this.reverifying) return done('busy');
    const page = this.d.openPage?.() ?? null;
    if (!page || page.isClosed()) return done('no_page');
    let files: IrPackage['pkg']['files'];
    try {
      files = this.packageForRun(false).pkg.files;
    } catch {
      return done('no_package');
    }
    const form = files.playbook.steps.find((x) => x.type === 'checkpoint' && x.name === 'form');
    const url = form?.type === 'checkpoint' ? form.url : undefined;
    if (!url) return done('no_form');
    const at = page.url();
    if (!at.startsWith(`${this.d.portal.origin}/`)) return done('elsewhere');
    if (!o.force && this.fresh && at === this.fresh.landed && Date.now() - this.fresh.at < PREWARM_FRESH_MS) return done('already');
    if (this.rate.status('').cooldownUntil || this.rate.navigationWaitMs() > 0) return done('rate');
    const go = (async () => {
      if (!(await waitForLookupPopupCleanup(page))) {
        await this.discardLookupPage();
        return 'failed';
      }
      const login = await pageLogin(page, files.selectors, files.strings);
      if (login === 'out') return 'logged_out';
      if (login === 'unknown') return 'login_unknown';
      if (this.active) return 'busy';
      this.rate.countNavigation();
      return page.goto(url, { waitUntil: 'load', timeout: 15_000 }).then(() => 'ok', () => 'failed');
    })().catch(() => 'failed');
    this.prewarming = go;
    return go.then((result) => {
      this.prewarming = null;
      if (result === 'ok') this.fresh = { url, landed: page.url(), at: Date.now() };
      this.d.log.event('run.prewarm', { result, ...(result === 'ok' ? { sameUrl: page.url() === url } : {}) });
      return { result };
    });
  }

  inspect(runId: string): { ledger: string | null; journal: string[]; policy: PolicyStatus } {
    const row = this.d.db.prepare('SELECT state FROM irreversible_log WHERE run_id = ? ORDER BY armed_at DESC, attempt DESC LIMIT 1').get(runId) as { state: string } | undefined;
    return { ledger: row?.state ?? null, journal: this.journal.types(runId), policy: this.rate.status(this.d.data.profiles.byKind('business')?.id ?? '') };
  }
}

/**
 * IR 실행 입력. 실화면 H-01은 이메일이 아이디·도메인 두 칸이고 품목 행의 일(日)을 따로 넣는다. 그래서 이메일 두 조각과 작성일자의 일을 더 준다
 * (값이 없으면 키를 넣지 않는다). 홈택스는 세액을 공급가액의 10%(원 미만 버림)로 채운다. 부가세 포함 금액을 나눈 값과 그 차액은 이와 1원 다를 수 있어, 그때만 `tax`로 넘겨 세액 칸에 넣게 한다. 더 다른 세액은 넘기지 않으므로 미리보기 대조에서 멈춘다. 공급받는자 성명·사업장 주소는 홈택스가 등록번호 [확인]으로 채운 값을 그대로 쓰므로 넘기지 않는다. 비고는 있을 때만 넘긴다.
 */
export function irInputs(inputs: RunInputs): Record<string, unknown> {
  const at = inputs.email ? inputs.email.lastIndexOf('@') : -1;
  return {
    counterpart: inputs.counterpart, amounts: inputs.amounts, items: inputs.items, issueDate: inputs.issueDate, issueDay: inputs.issueDate.slice(8, 10),
    ...(Math.abs(Number(inputs.amounts.tax) - Math.trunc(Number(inputs.amounts.supply) / 10)) === 1 ? { tax: inputs.amounts.tax } : {}),
    ...(inputs.email ? { email: inputs.email } : {}),
    ...(inputs.remark ? { remark: inputs.remark } : {}),
    ...(inputs.email && at > 0 ? { emailLocal: inputs.email.slice(0, at), emailDomain: inputs.email.slice(at + 1) } : {}),
  };
}

const BIZNO_OK_KEY = 'counterpart.bizNoOk';

/** readback 값 → 비어 있으면 채울 프로필(공급자)·거래처 칸. 패키지가 읽지 않은 칸은 빈 값이라 채우지 않는다. */
export function portalFill(rb: ReadonlyMap<string, string>): { profile: Partial<Record<PortalProfileKey, string>>; counterparty: { repName?: string; address?: string } } {
  const g = (k: string) => rb.get(k) ?? '';
  const id = g('supplierEmailId');
  const dom = g('supplierEmailDomain');
  return {
    profile: { displayName: g('supplierName'), repName: g('supplierRepName'), bizType: g('supplierBizType'), bizItem: g('supplierBizItem'), address: g('supplierAddress'), email: g('supplierEmail') || (id && dom ? `${id}@${dom}` : '') },
    counterparty: { repName: g('counterpartRepName'), address: g('counterpartAddress') },
  };
}
