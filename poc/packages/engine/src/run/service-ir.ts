import { portalApprovalNo, type Db, type GateRepo, type Ledger, type LedgerState } from '@sax/db';
import type { RunToken } from '@sax/model';
import { Redactor } from '@sax/redaction';
import { registerLedgerRecords } from '../ledger-records.ts';
import type { Page, Request } from 'playwright-core';
import type { SimpleAuthIdentity } from '@sax/platform';
import { pageSimpleAuth, type SimpleAuthPort } from './simple-auth.ts';
import { isFixtureGrant, type FixtureOriginGrant, type LoadedPackage } from '../core/loader.ts';
import { systemClock, type ActResult, type Clock } from '../core/page.ts';
import { OTHER_DOCUMENT, PDF_ARTIFACT, type PdfPort, type SavePdfDeps } from '../core/savepdf.ts';
import type { CertPaperPort, FiledBy, PaperVerdict } from './cert-paper.ts';
import { bulkHandlers, type BulkPort } from '../core/bulk-steps.ts';
import { reportHandlers, type ReportPort, type ReportSink } from '../core/report-steps.ts';
import { compileRe2 } from '../core/re2.ts';
import { EndpointClassifier } from '../commitguard/endpoints.ts';
import { newScope } from '../core/scope.ts';
import { resolveTarget } from '../core/resolve.ts';
import { BASIC_HANDLERS, stepEnv, type Handlers, type Outcome } from '../core/steps.ts';
import { untilStop } from '../core/stop.ts';
import { targetDiagnosis } from '../core/diagnose.ts';
import { FallbackChain } from '../core/fallback.ts';
import { runLocalDict } from '../core/locate.ts';
import { HealMemory, healableKeys } from '../core/heal-memory.ts';
import { DbHealStore, DbJsonStore, agentPathKey } from './heal-store.ts';
import { AgentPathMemory, type AgentPathFile } from './agent-path.ts';
import { DecisionFirstLocateModel, GatewayLocateModel, type LocateResponder } from './locate-port.ts';
import { GatewayAgentModel, GatewayJudgeModel, GatewayVisionModel } from './agent-port.ts';
import { BrowserAgent } from './browser-agent.ts';
import { portalLogin } from './reverify.ts';
import { PageJudge } from './judge.ts';
import { GateTokens, wmaxMs } from '../core/token.ts';
import type { RunStateName, VerifyResult } from '../core/machine.ts';
import type { PlaybookIR, Step, StepOf } from '../core/types.ts';
import { semanticViolations } from '../core/validate.ts';
import { flatten, primaryCommitSteps } from '../core/cfg.ts';
import { judgeVerify, matchOnInputs, pause, priorHandler, takeBaseline, VerifyBook, verifyOfIrreversible, type PriorChoice, type PriorOptions, type PriorRow, type VerifyDeps } from '../core/verify.ts';
import { GuardedActuator } from '../core/actuator.ts';
import { PlaywrightActuator } from '../driver/actuator.ts';
import { IrLookupPort } from '../driver/lookup-ir.ts';
import { CERT_ALERT_MSG_CSS, CERT_ALERT_OK_CSS, CERT_FRAME_CSS, CertSecretPort, type SecretTurnEvent } from '../driver/cert-secret.ts';
import type { SecretVault } from '../driver/secret.ts';
import { PopupLookupPort } from '../driver/lookup.ts';
import { PlaywrightPageReader } from '../driver/reader.ts';
import { rowNames } from '../core/pick.ts';
import { ADDRESS_ASK, ADDRESS_ROWS, type AddressTurn, type CertAddress } from '../cert.ts';
import { PlaywrightScreenSource } from '../driver/screen.ts';
import { PortalClock } from '../driver/portal-clock.ts';
import { wireRun, type RunWiring } from '../driver/wire.ts';
import { RunEnforcer } from '../enforcer.ts';
import type { GateField, GatePortMessage, GateRequest } from '../gate.ts';
import type { Judge } from '../l0/judge.ts';
import { kstDay, type RateGuard } from '../policy.ts';
import type { LookupDef, PortalConfig } from '../portal.ts';
import type { RunStatus } from '../run-end.ts';
import { SIGNAL_DICT, type SignalDict } from '../signals.ts';
import { ISSUE_LOCK_LOST, ISSUE_LOCK_RETRY_MS, ISSUE_LOCK_UNAVAILABLE, ISSUE_LOCK_WAIT_MS, ISSUE_LOCKED_ELSEWHERE, type IssueLockPort } from '../issue-lock.ts';
import { readbackCard } from './card.ts';
import { PORTAL_EXISTING, RunController, thrownCause, type HumanPort, type RunOutcome } from './controller.ts';
import { bundleInfoFrom, DecideRunner } from './decide.ts';
import { LedgerCommitPort } from './ledger-port.ts';
import { BundleCatalog } from '@sax/model';
import type { ArmRow } from '@sax/db';
import type { RunPermit } from '../core/permit.ts';

const DEFAULT_SIGN_METHOD = 'cert';

/** RunService가 IR 경로에 주는 패키지와 포트. 제품은 레지스트리 로더가, 시험은 fixture 빌더가 만든다. */
export interface IrPackage {
  pkg: LoadedPackage;
  local?: { digest: string };
  lookupPackages?: ReadonlyMap<string, LoadedPackage>;
  lookupDefs?: ReadonlyMap<string, LookupDef>;
  fixtureGrant?: FixtureOriginGrant | null;
  judge?: Pick<Judge, 'decide'>;
  runToken?: RunToken;
  runTokenFor?: (runId: string) => Promise<RunToken>;
  verifyTiming?: { minElapsedMs: number; lookups: number; maxMs: number };
  pdf?: PdfPort;
  /** 홈택스 일괄발급(ADR-063): upload·grid_check 스텝의 금고 포트. */
  bulk?: BulkPort;
  /** 월 리포트 홈택스 자동 받기(ADR-068 결정 6): report_sync 스텝의 금고 포트. */
  report?: ReportPort;
  secret?: { vault: SecretVault; targetId(): string };
  locate?: LocateResponder;
  simpleAuth?: SimpleAuthPort;
}

/** 실행 시작 패키지 공급 결과(RunServiceDeps.irSource). */
export type IrSourceResult = { ok: true; ir: IrPackage } | { ok: false; code: string };

/** 게이트 예약 키와 원장 행 재료(RunService가 H01과 같은 함수로 만든다). */
export interface GateHistory {
  reserved: GateField[];
  row: (x: { stepId: string; reqId: string; actionHash: string }) => ArmRow;
}

export interface IrRunInput {
  runId: string;
  intentId: string;
  packageDigest: string;
  page: Page;
  /** 이 이름의 체크포인트를 지나면 실행을 끝낸다(미리 로그인). */
  stopAfterCheckpoint?: string;
  /** 이 실행 직전에 미리 열어 둔 발급 화면 URL(그 뒤 다른 실행이 없었을 때만). */
  freshUrl?: { url: string; landed: string };
  ir: IrPackage;
  portal: PortalConfig;
  rate: RateGuard;
  profile: { id: string; bizNo: string; signMethod: string | null; certName?: string | null; address?: (CertAddress & { settled: boolean }) | null };
  keepAddress?: (a: CertAddress) => void;
  profileWrite?: (field: 'certName', value: string) => Promise<boolean>;
  kind?: 'invoice' | 'cert' | 'report';
  rehearsal?: boolean;
  /** 신청 목록에서 앞서 낸 같은 신청을 고른다(prior 스텝). 없으면 늘 새로 신청한다. */
  prior?: (r: Parameters<PriorOptions['choose']>[0]) => Exclude<PriorChoice, PriorRow> | (PriorRow & { filed: FiledBy });
  /** 이 앱이 눌러 냈는지 분명하지 않은 신청의 원본을 읽는다(prior 스텝이 있는 증명서). 부탁한 것과 다르면 keep으로 따로 보관한다. */
  paper?: { read(f: { fileId: string; docType: string }): Promise<PaperVerdict>; keep: CertPaperPort['keep'] };
  inputs: Record<string, unknown>;
  /** report_sync가 읽은 구간을 넘길 곳(ADR-068 결정 6). 없으면 report_sync 스텝이 없는 실행이다. */
  reportSink?: ReportSink;
  /** 지금 로그인된 사업자 번호를 읽는다(월 리포트 받기). 없으면 보지 않는다. */
  loggedInBizNo?: (page: Page, policy: RunEnforcer) => Promise<string | null>;
  db: Db;
  heal?: boolean;
  vision?: boolean;
  decision?: boolean;
  ledger: Ledger;
  gates: GateRepo;
  history: (rb: Readonly<Record<string, string>>, card: string, listed: boolean) => GateHistory | null;
  issuedElsewhere?: (listed: ReadonlySet<string>) => string[];
  /** 승인 카드를 띄운 동안과 승인 뒤 누르기 전에 한 번씩 더 보는 것. ok가 아니면 발급하지 않는다 */
  /** 당초분을 줄이거나 없애는 장만 나간다. 같은 금액의 다른 장이 있어도 beforeFiling이 이 당초분을 확인했으면 같은 건이 아니다 */
  takesBack?: boolean;
  beforeFiling?: (page: Page, policy: RunEnforcer, signal: AbortSignal) => Promise<ActResult>;
  ownSheet?: (approvalNo: string, page: Page, policy: RunEnforcer) => Promise<boolean>;
  readbackFixed?: (values: ReadonlyMap<string, string>, card: string) => void;
  manualRow: (stepId: string) => ArmRow | null;
  journal: (type: string, payload?: Record<string, string | number | boolean>) => void;
  diag?: (code: string, fields: Record<string, string | number | boolean>, data: unknown) => void;
  phase: (phase: string, state: 'now' | 'done' | 'attention', code?: string) => void;
  postGate: (m: GatePortMessage) => void;
  waiting: (reqId: string) => void;
  /** 스텝 시작·끝(시간 분해 기록에만 쓴다). */
  stepTimed?: (name: string, stepId: string) => void;
  /** 정책 지연으로 쉬기로 한 시간(ms). 시간 분해 기록에만 쓴다. */
  paced?: (ms: number) => void;
  baselineFinished?: () => void;
  baselineDiagnosticFailed?: (stepId: string) => void;
  gateWaitMs?: number;
  clock?: Clock;
  signals?: SignalDict;
  permit?: () => RunPermit;
  trace?: (e: { name: string; stepId: string; type: string; code?: string }) => void;
  handoff?: (h: { phase: string; code?: string; stepId: string | null; formOpen?: boolean }) => void;
  human?: HumanPort;
  issueLock?: IssueLockPort;
  issueLockWaitMs?: number;
  issueLockRetryMs?: number;
  handoffCapMs?: number;
  lifetimeMs?: number;
  secretEvent?: (e: SecretTurnEvent) => void;
  portalNotice?: (n: { stepId: string; key: string; text: string; ok: boolean }) => void;
  secretTtlMs?: number;
  lookupSnap?: (popup: Page, at: { stepId: string; code: string }) => Promise<void>;
  lookupClose?: (popup: Page) => Promise<void>;
}

/** 되읽은 값 가운데 모델로 가기 전에 가릴 이름(장부에 없는 홈택스 표기도 가린다, D06 §4). */
const READBACK_NAME_FIELDS = ['supplierName', 'supplierRepName', 'counterpartName', 'counterpartRepName'] as const;

/** 사람 대기 한 번의 상한(부장 결정 2026-11-11). */
/** 미리 로그인 실행이 발급 화면에 닿아 스스로 끝난 코드. */
export const WARM_DONE = 'warm.ready';
export const HANDOFF_CAP_MS = 30 * 60_000;
/** 실행 전체 수명 상한(대기 포함). 넘으면 사람 대기 중이면 run.handoff_timeout, 서명 차례면 verify(부장 결정 2026-11-11). */
export const RUN_LIFETIME_MS = 2 * 60 * 60_000;
/** 정부24는 상세주소가 비면 신청을 받지 않는다. 동/호가 없는 집은 이렇게 적는다(ADR-078). */
const NO_DETAIL = '-';
const addressVars = (a: CertAddress, settled: boolean) => ({ addressSearch: a.search, addressRoad: settled ? a.road : '', addressDetail: settled ? a.detail || NO_DETAIL : '' });
type HandoffCommand = 'resume' | 'manual' | 'stop' | 'cap' | 'halted';
const LISTED_SINCE = 'verify.listed_since';
/** 승인 게이트의 발급목록 조회(읽기만 한다)가 실패하면 다시 읽는 횟수. 그래도 못 읽으면 verify.baseline_missing으로 넘긴다. */
const BASELINE_RETRIES = 2;

export interface IrRunResult {
  status: RunStatus;
  code?: string;
  maintenanceUntil?: string;
  approvalNo?: string;
  /** 홈택스 일괄발급(ADR-063): grid_check issued가 읽은 줄 순서의 승인번호. */
  approvalNos?: string[];
  mailConfirmed?: boolean;
  state: RunStateName;
  stoppedAt?: StoppedAt;
  /** save_pdf가 문서함에 넣은 문서 */
  documentId?: string;
  /** 이 앱이 신청하지 않았고, 부탁한 증명서를 아직 못 찾았다. 신청 목록부터 다시 본다. ref는 원본이 부탁한 것과 달랐던 접수번호. */
  again?: { ref: string | null };
  filed?: FiledBy;
}

export interface StoppedAt {
  stepId: string;
  type: string;
  target?: string;
}

/** 스텝 id → 종류·대상(target·value가 셀렉터 키인 wait). */
export function stoppedAtOf(ir: PlaybookIR, stepId: string | null): StoppedAt | undefined {
  if (!stepId) return undefined;
  const s = flatten(ir.steps).info.get(stepId)?.step as (Step & { target?: unknown; for?: unknown; value?: unknown }) | undefined;
  if (!s) return { stepId, type: 'unknown' };
  const on = s.type === 'branch' ? (s as StepOf<'branch'>).on : undefined;
  const condTarget = on && 'textMatches' in on ? on.textMatches.target : on && 'exists' in on ? on.exists : undefined;
  const target = typeof s.target === 'string' ? s.target : s.type === 'wait' && s.for === 'selector' && typeof s.value === 'string' ? s.value : condTarget;
  return { stepId, type: s.type, ...(target ? { target } : {}) };
}

/** H-01 IR 스텝 → 진행 표시 단계(H01 TS 플레이북과 같은 단계 이름, 승인 바·진행 줄이 쓴다). */
export const PHASE_OF: Readonly<Record<string, string>> = {
  s0: 'login', s1: 'login', s2: 'login', s3: 'login', s4: 'login', s5: 'login', s6: 'login', s90: 'login', s91: 'login', s92: 'login', s93: 'login',
  s4a: 'login', s4b: 'login', s4c: 'login', s4d: 'login', s4e: 'login', s4f: 'login', s4g: 'login', s4h: 'login',
  s8: 'login', s8a: 'login', s8b: 'login',
  s7: 'login', s7a: 'login', s7b: 'login', s7c: 'login', s7d: 'login', s7e: 'login', s7f: 'login', s7g: 'login',
  s10: 'form', s11: 'form',
  s12: 'input', s13: 'input', s14: 'input', s15: 'input', s16: 'input', s17: 'input', s18: 'input',
  s19: 'readback', s19a: 'readback', s19b: 'readback', s19c: 'readback', s19d: 'readback', s19f: 'readback', s19e: 'readback',
  s20: 'gate', s21: 'sign', s30: 'verify', s32: 'verify', s32b: 'verify', s33: 'mail', s34: 'mail', s35: 'mail',
};

/**
 * 민원증명 IR 스텝 → 진행 표시 단계(H-01과 같은 단계 이름). 스텝 id가 서류마다 달라(H-04 s10 goto·s11 checkpoint, H-09 메뉴 클릭) 종류와 순서로 정한다.
 * 양식 진입(s10)부터 첫 end까지: 입력 칸 전(신청 목록 읽기 포함) = form, select·fill = input, 그 뒤 게이트 전 = readback, gate, submit = sign, 그 뒤 = verify,
 * verify 다음의 첫 goto부터(출력·PDF) = mail. 신청 목록에서 처리 중인 앞 신청을 기다리는 동안도 verify다.
 * 로그인 구간(s0~s6)과 캡차(s90~)는 단계를 내지 않는다(H-01 IR과 같음).
 */
export function certPhases(ir: PlaybookIR): Record<string, string> {
  const out: Record<string, string> = {};
  let started = false;
  let input = false;
  let committed = false;
  let verified = false;
  let fetching = false;
  for (const s of ir.steps) {
    if (s.id === 's10') started = true;
    if (!started) continue;
    if (s.type === 'end') break;
    let p: string;
    if (s.type === 'gate') p = 'gate';
    else if (s.type === 'submit') {
      p = 'sign';
      committed = true;
    } else if (committed) {
      if (s.type === 'verify') verified = true;
      else if (verified && s.type === 'goto') fetching = true;
      p = fetching ? 'mail' : 'verify';
    } else if (s.type === 'select' || s.type === 'fill') {
      p = 'input';
      input = true;
    } else p = input ? 'readback' : 'form';
    out[s.id] = p;
  }
  return out;
}

const STATUS_OF: Partial<Record<RunStateName, RunStatus>> = {
  Completed: 'success', CompletedWithIssues: 'completed_with_issues', Failed: 'failed', HandedOff: 'handoff', InDoubt: 'in_doubt', Paused: 'handoff', Interrupted: 'failed',
};

function abortedStatus(code: string | null): RunStatus {
  if (code === 'gate.expired') return 'expired';
  if (code === 'run.aborted' || code === 'gate.denied' || code === 'run.stopped') return 'stopped';
  return 'failed';
}

function runCopy(ir: PlaybookIR, gateWaitMs: number | undefined, timing: IrPackage['verifyTiming']): PlaybookIR {
  if (gateWaitMs === undefined && !timing) return ir;
  return {
    ...ir,
    steps: ir.steps.map((s): Step => {
      if (s.type === 'gate' && gateWaitMs !== undefined) return { ...s, waitMs: gateWaitMs };
      if (s.type === 'verify' && timing) {
        const lookup = { ...s.lookup, notCommittedPolicy: { minElapsedMs: timing.minElapsedMs, lookups: timing.lookups } };
        if (lookup.maxMs !== undefined) lookup.maxMs = timing.maxMs;
        return { ...s, lookup };
      }
      return s;
    }),
  };
}

export class IrRun {
  private readonly i: IrRunInput;
  private controller: RunController | null = null;
  private enforcer: RunEnforcer | null = null;
  private actuator: GuardedActuator | null = null;
  private wiring: RunWiring | null = null;
  private history: GateHistory | null = null;
  private stopRequested = false;
  private checking = false;
  private formStarted = false;
  private mail: boolean | undefined;
  private verified = false;
  private closeAs: 'stopped' | 'signal' | null = null;
  private answered: string | null = null;
  gateReq: GateRequest | null = null;
  gateDeadline = 0;
  armed = false;
  private denied: Extract<RunPermit, { ok: false }> | null = null;
  private downgradeSent = false;
  private cmdWake: ((c: HandoffCommand) => void) | null = null;
  private waitingState: RunStateName | null = null;
  private waitingCode: string | null = null;
  private setAddress: ((a: CertAddress, settled: boolean) => void) | null = null;
  private asked: CertAddress | null = null;
  private completing: Promise<{ ok: boolean; code?: string }> | null = null;
  private addressTurn: AddressTurn | null = null;
  private addressOpened: ((t: AddressTurn | null) => void) | null = null;
  private lockAsked = false;
  private readonly secretAbort = new AbortController();
  private readonly stopAbort = new AbortController();

  constructor(i: IrRunInput) {
    this.i = i;
  }

  get notice(): string | null {
    return this.actuator?.notice ?? null;
  }

  get halted(): string | null {
    return this.enforcer?.halted ?? null;
  }

  get downgraded(): Extract<RunPermit, { ok: false }> | null {
    return this.denied;
  }

  private denial(): Extract<RunPermit, { ok: false }> | null {
    if (!this.denied) {
      const p = this.i.permit?.();
      if (p && !p.ok) {
        this.denied = p;
        this.i.journal('run.downgraded', { code: p.code });
      }
    }
    return this.denied;
  }

  recheck(): boolean {
    if (this.downgradeSent || !this.controller || !this.denial()) return false;
    this.downgradeSent = true;
    this.controller.downgrade();
    return true;
  }

  approve(reqId: string, actionHash: string, by: 'local' | 'remote' = 'local'): { ok: boolean; code?: string } {
    if (!this.controller) return { ok: false, code: 'no_open_gate' };
    const r = this.controller.answerGate({ reqId, decision: 'approved', by, actionHash });
    if (r.ok) this.answered = reqId;
    return r;
  }

  stop(): void {
    this.stopRequested = true;
    this.secretAbort.abort();
    if (this.cmdWake) return this.cmdWake('stop');
    if (!this.denyOpenGate('stopped')) this.controller?.abort();
    this.stopAbort.abort();
  }

  private orStop<T>(p: Promise<T>, v: T): Promise<T> {
    return untilStop(p, this.stopAbort.signal, v);
  }

  private localGuard(h: HumanPort): HumanPort {
    if (!this.i.ir.local) return h;
    return {
      request: (r) => h.request(r),
      secret: (r) => {
        if (!this.formStarted) return h.secret(r);
        this.i.journal('rehearsal.secret_refused', { stepId: r.stepId });
        return Promise.resolve({ code: 'rehearsal.secret_after_form' });
      },
      ...(h.afterLoginConfirm ? { afterLoginConfirm: h.afterLoginConfirm.bind(h) } : {}),
      closed: (reqId, why) => h.closed(reqId, why),
    };
  }

  get waiting(): boolean {
    return this.cmdWake !== null || (this.controller?.signTurnOpen ?? false);
  }

  command(c: 'resume' | 'manual'): { ok: boolean; code?: string } {
    if (this.controller?.signTurnOpen) {
      if (c !== 'resume') return { ok: false, code: 'sign.turn_resume_only' };
      return this.controller.finishSignTurn() ? { ok: true } : { ok: false, code: 'not_handed_off' };
    }
    if (!this.cmdWake) return { ok: false, code: 'not_handed_off' };
    if (c === 'manual' && this.waitingState !== 'HandedOff') return { ok: false, code: 'not_handed_off' };
    this.cmdWake(c);
    return { ok: true };
  }

  async simpleAuth(op: 'request' | 'complete', d?: SimpleAuthIdentity): Promise<{ ok: boolean; code?: string }> {
    if (this.waitingState !== 'HandedOff' || this.waitingCode !== 'login.simple_auth' || !this.cmdWake) return { ok: false, code: 'not_simple_turn' };
    const port = this.i.ir.simpleAuth ?? pageSimpleAuth(this.i.page);
    if (op === 'request') {
      if (!d) return { ok: false, code: 'simple.input' };
      const r = await port.request(d);
      this.i.journal('run.simple_auth', { op, ok: r.ok, ...(r.ok ? {} : { code: r.code }) });
      return r;
    }
    this.completing ??= port.complete().then((r) => {
      this.i.journal('run.simple_auth', { op, ok: r.ok, ...(r.ok ? {} : { code: r.code }) });
      return r.ok ? this.command('resume') : r;
    }).finally(() => (this.completing = null));
    return this.completing;
  }

  get address(): AddressTurn | null {
    return this.cmdWake ? this.addressTurn : null;
  }

  async findAddress(search: string): Promise<AddressTurn | null> {
    if (!this.address) return null;
    this.asked = { search, road: '', detail: '' };
    this.setAddress!(this.asked, false);
    const opened = new Promise<AddressTurn | null>((resolve) => (this.addressOpened = resolve));
    this.command('resume');
    return opened;
  }

  pickAddress(road: string, detail: string): { ok: boolean; code?: string } {
    const turn = this.address;
    if (!turn) return { ok: false, code: 'not_handed_off' };
    if (!turn.rows.includes(road)) return { ok: false, code: 'address.not_listed' };
    this.asked = { search: turn.search, road, detail };
    this.setAddress!(this.asked, true);
    this.i.keepAddress?.(this.asked);
    return this.command('resume');
  }

  private showAddress(t: AddressTurn | null): void {
    this.addressOpened?.(t);
    this.addressOpened = null;
  }

  private waitCommand(ms: number): Promise<HandoffCommand> {
    return new Promise((resolve) => {
      const t = setTimeout(() => wake('cap'), ms);
      const wake = (c: HandoffCommand) => {
        clearTimeout(t);
        this.cmdWake = null;
        resolve(c);
      };
      this.cmdWake = wake;
      if (this.stopRequested) wake('stop');
      else if (this.halted || this.i.page.isClosed()) wake('halted');
    });
  }

  private async takeIssueLock(clock: Clock): Promise<ActResult> {
    const lock = this.i.kind === 'cert' || this.i.kind === 'report' ? undefined : this.i.issueLock;
    if (!lock) return { ok: true };
    const until = clock.now() + (this.i.issueLockWaitMs ?? ISSUE_LOCK_WAIT_MS);
    let waited = false;
    for (;;) {
      this.lockAsked = true;
      const r = await this.orStop(lock.acquire().catch((): ActResult => ({ ok: false, code: ISSUE_LOCK_UNAVAILABLE })), { ok: false, code: 'run.aborted' } as ActResult);
      if (this.stopRequested) {
        this.dropIssueLock();
        return { ok: false, code: 'run.aborted' };
      }
      if (r.ok) {
        if (waited) {
          this.i.journal('issue.lock_wait_done', {});
          this.i.phase('gate', 'now');
        }
        return r;
      }
      if (r.code !== ISSUE_LOCKED_ELSEWHERE || clock.now() >= until) {
        this.i.journal('issue.lock_refused', { code: r.code });
        this.dropIssueLock();
        return r;
      }
      if (!waited) {
        this.i.journal('issue.lock_wait', {});
        this.i.phase('gate', 'now', ISSUE_LOCKED_ELSEWHERE);
      }
      waited = true;
      await this.orStop(clock.sleep(Math.min(this.i.issueLockRetryMs ?? ISSUE_LOCK_RETRY_MS, Math.max(0, until - clock.now()))), undefined);
    }
  }

  private dropIssueLock(): void {
    if (!this.lockAsked) return;
    this.lockAsked = false;
    this.i.issueLock?.release();
  }

  private resumable(out: RunOutcome): boolean {
    if (out.state !== 'HandedOff' && out.state !== 'Paused') return false;
    return out.code !== 'gate.expired' && !this.denied && !this.halted && !this.stopRequested && !this.i.page.isClosed();
  }

  halt(code: string): void {
    if (this.armed) return;
    this.secretAbort.abort();
    this.denyOpenGate('signal');
    this.enforcer?.haltFor(code);
    this.cmdWake?.('halted');
  }

  private readonly pageGone = (): void => {
    this.secretAbort.abort();
    this.controller?.pageGone();
    if (this.stopRequested) return;
    this.halt('browser.closed');
    this.cmdWake?.('halted');
  };

  private denyOpenGate(as: 'stopped' | 'signal'): boolean {
    const r = this.gateReq;
    if (!r || !this.controller) return false;
    this.closeAs ??= as;
    return this.controller.answerGate({ reqId: r.reqId, decision: 'denied', by: 'local', actionHash: r.actionHash }).ok;
  }

  async run(): Promise<IrRunResult> {
    const i = this.i;
    const { pkg } = i.ir;
    const files = pkg.files;
    const dict = runLocalDict(pkg.selectors);
    const domains = files.manifest.domains;
    const clock = i.clock ?? systemClock;
    const ir = runCopy(files.playbook, i.gateWaitMs, isFixtureGrant(i.ir.fixtureGrant) ? i.ir.verifyTiming : undefined);
    const analysis = semanticViolations(files).analysis;
    const heal = i.heal === false ? null : new HealMemory({ store: new DbHealStore(i.db, files.manifest.id), pkg: pkg.selectors, healable: healableKeys(ir, pkg.selectors, analysis.irreversible), now: () => clock.now(), journal: i.journal });
    const seeded = heal?.seed(dict) ?? new Map<string, string>();
    const paths = i.heal === false ? null : new AgentPathMemory(new DbJsonStore<AgentPathFile>(i.db, agentPathKey(files.manifest.id)), { now: () => clock.now(), journal: i.journal });
    const page = i.page;
    const reader = new PlaywrightPageReader(page);
    const portalClock = new PortalClock(page.context(), domains, clock);
    const portalAhead = () => (portalClock.now() ?? clock.now()) - clock.now();

    const enforcer = new RunEnforcer({
      guard: i.rate, clock, mono: () => performance.now(), dict: i.signals ?? SIGNAL_DICT[i.portal.kind], profileId: i.profile.id,
      journal: i.journal, stopRequested: () => this.stopRequested && !this.checking, ...(i.paced ? { onPace: i.paced } : {}),
      onLatch: () => {
        this.denyOpenGate('signal');
        this.controller?.abort();
      },
    });
    this.enforcer = enforcer;
    const raw = new PlaywrightActuator({ page, reader, afterNavigation: () => enforcer.settled(), ...(i.freshUrl ? { freshUrl: i.freshUrl, onFresh: () => i.journal('goto.prewarmed') } : {}), onError: (op, why) => i.journal('actuator.why', { stepId: curStep ?? '', op, ...why }), onBoxClick: (r) => i.journal('actuator.box_click', { stepId: curStep ?? '', ...r }) });
    let pageJudge: PageJudge | null = null;
    let agent: BrowserAgent | null = null;
    let curStep: string | null = null;
    const warmCp = i.stopAfterCheckpoint ? ir.steps.find((x) => x.type === 'checkpoint' && x.name === i.stopAfterCheckpoint) : undefined;
    const warmStop = warmCp?.id ?? null;
    let warmed = false;
    const act = new GuardedActuator({
      driver: raw, reader, dict, domains, policy: enforcer,
      events: { security: (code, key) => i.journal('security.event', { code, key }), journal: i.journal },
      commitArmed: (k) => this.controller?.commitArmed(k) ?? false, armedConfirm: () => this.controller?.armedConfirm() ?? null, fixtureGrant: i.ir.fixtureGrant ?? null,
      dialogJudge: (kind, notice) => pageJudge?.onDialog(kind, notice) ?? Promise.resolve(null),
      armedConfirmSeen: (accepted) => this.controller?.noteArmedConfirm(accepted),
    });
    this.actuator = act;
    const closeWindows = (ir.closeWindows ?? []).flatMap((k) => {
      try {
        return [compileRe2(files.strings[k]!)];
      } catch {
        return [];
      }
    });
    this.wiring = await wireRun({ page, reader, enforcer, actuator: act, domains, ...(closeWindows.length ? { closeWindows, journal: i.journal } : {}) });

    const p = i.profile;
    const address = p.address;
    const scope = newScope({ inputs: i.inputs, profile: { bizNo: p.bizNo, signMethod: p.signMethod ?? DEFAULT_SIGN_METHOD, ...(p.certName ? { certName: p.certName } : {}), ...(address ? addressVars(address, address.settled) : {}) }, intentId: i.intentId });
    let tokenP: Promise<RunToken> | null = null;
    const runToken = (): Promise<RunToken> => {
      tokenP ??= (i.ir.runTokenFor ? i.ir.runTokenFor(i.runId) : Promise.resolve(i.ir.runToken ?? (i.runId as RunToken))).catch((e: unknown) => {
        tokenP = null;
        throw e;
      });
      return tokenP;
    };
    const redactor = new Redactor({ runId: i.runId });
    registerLedgerRecords(redactor, i.db);
    const addReadName = (v: string | undefined) => v && redactor.addName(v);
    for (const v of [address?.road, address?.detail]) addReadName(v);
    this.setAddress = (a, settled) => {
      for (const v of [a.search, a.road, a.detail]) addReadName(v);
      scope.profile = { ...scope.profile, ...addressVars(a, settled) };
    };
    const day = { spent: false };
    const locateBudget = { spent: false, day };
    const pageAiBudget = { spent: false, day };
    const locatePort = i.ir.locate ? { responder: i.ir.locate, redactor, runToken, journal: i.journal, budget: locateBudget } : null;
    const locate = locatePort ? { model: i.decision === false ? new GatewayLocateModel(locatePort) : new DecisionFirstLocateModel(locatePort, new GatewayLocateModel(locatePort)), journal: i.journal } : undefined;
    const layers = ir.closeLayers?.targets ?? [];
    let layersDone = layers.length === 0;
    const closeLayers = async (): Promise<void> => {
      for (const k of layers) {
        const r = await resolveTarget(reader, dict, k).catch(() => null);
        if (!r?.ok) continue;
        const c = await act.click(r.t).catch(() => ({ ok: false as const, code: 'step.port_error' }));
        i.journal('layer.closed', { target: k, ok: c.ok });
      }
    };
    const env = stepEnv({ page: reader, act, clock, dict, strings: files.strings, scope, domains, fixtureGrant: i.ir.fixtureGrant ?? null, irreversible: analysis.irreversible });
    if (i.profileWrite) env.profileWrite = i.profileWrite;
    env.journal = i.journal;
    if (i.portalNotice) env.dialogShown = i.portalNotice;
    if (i.ir.locate) {
      const port = { responder: i.ir.locate, redactor, runToken, journal: i.journal, budget: pageAiBudget };
      const screen = { page: reader, dict, act, frame: 'main', journal: i.journal };
      agent = new BrowserAgent({ ...screen, ir, scope, irreversible: analysis.irreversible, model: new GatewayAgentModel(port), ...(paths ? { paths, pkg: pkg.selectors } : {}), ...(i.vision === false ? {} : { vision: new GatewayVisionModel(port) }) });
      pageJudge = new PageJudge({
        ...screen, ir, irreversible: analysis.irreversible, model: new GatewayJudgeModel(port), agent, ...(locate ? { locate } : {}),
        lastNotice: () => act.notice, currentStep: () => curStep,
      });
    }
    const fallback = new FallbackChain({ ir, dict, page: reader, irreversible: analysis.irreversible, ...(locate ? { locate } : {}), ...(pageJudge ? { judge: pageJudge } : {}), ...(heal ? { memory: heal, seeded } : {}), ...(agent && paths ? { replay: agent } : {}), ...(agent && i.vision !== false ? { vision: agent } : {}), journal: i.journal });
    const book = new VerifyBook();
    const vpol = i.portal.verify;
    const verifyDeps: VerifyDeps = {
      lookup: i.ir.lookupPackages
        ? new IrLookupPort({
          page, packages: i.ir.lookupPackages, policy: enforcer, clock, fixtureGrant: i.ir.fixtureGrant ?? null,
          events: { security: (code, key) => i.journal('security.event', { code, key }), journal: i.journal },
          ...(i.lookupSnap ? { onFail: i.lookupSnap } : {}),
          ...(i.lookupClose ? { beforeClose: i.lookupClose } : {}),
        })
        : new PopupLookupPort({ page, origin: i.portal.origin, defs: i.ir.lookupDefs ?? new Map(), policy: enforcer, domains }),
      book, page: reader, clock, dict, strings: files.strings, scope,
      policy: () => ({ minElapsedMs: vpol.minElapsedMs, lookups: vpol.lookups, maxMs: vpol.maxMs }),
      intervals: { firstMs: vpol.intervalMs, capMs: vpol.intervalMs },
      portalNow: () => portalClock.now(),
    };
    const decide = i.ir.judge
      ? new DecideRunner({
        screen: new PlaywrightScreenSource({ page, reader, dict }), redactor, judge: i.ir.judge,
        runToken, bundle: bundleInfoFrom(BundleCatalog.load()), journal: i.journal,
      })
      : null;
    const sv = i.ir.secret;
    let once = false;
    const sendOnce = async (on: boolean): Promise<boolean> => {
      if (!sv || (!on && !once)) return true;
      const r = await sv.vault.rpc<{ ok?: unknown; guarded?: unknown }>('browser.sendOnce', { on }).catch(() => null);
      i.journal('send_once.set', { on, ok: r?.ok === true, guarded: r?.guarded === true });
      once = on && r?.ok === true;
      return r?.ok === true;
    };
    const commit = new LedgerCommitPort({
      db: i.db, ledger: i.ledger, intentId: i.intentId, ir, dict,
      row: (x) => this.history?.row(x) ?? null,
      manualRow: i.manualRow,
      inTx: () => enforcer.markCommitted(),
      pageUrl: () => page.url(),
      verifyRef: (v) => book.ref(v) ?? null,
      baseline: (v) => book.baseline(v),
      portalAt: (at) => (portalClock.now() === null ? null : at + portalAhead()),
      filedBy: () => filed,
      guard: {
        arm: async () => ((await sendOnce(true)) ? { ok: true } : { ok: false, code: 'commit_guard.arm_refused' }),
        disarm: async () => void (await sendOnce(false)),
      },
      journal: i.journal,
    });
    const ps = files.strings;
    if (sv && (ps['popup.hide'] || ps['popup.window.close'])) {
      void sv.vault
        .rpc('popups.configure', { hide: ps['popup.hide'] ?? '', idPrefix: ps['popup.hide.idPrefix'] ?? '', cookie: ps['popup.hide.cookie'] ?? '', closeUrl: ps['popup.window.close'] ?? '' })
        .then((r) => i.journal('popups.configured', { ok: (r as { ok?: unknown } | null)?.ok === true }), () => i.journal('popups.configured', { ok: false }));
    }
    const secretPort = sv
      ? new CertSecretPort({
        vault: sv.vault, targetId: sv.targetId, dict, strings: files.strings, journal: i.journal, signal: this.secretAbort.signal,
        page: {
          alertText: async () => {
            for (const l of [page.frameLocator(CERT_FRAME_CSS).first().locator(CERT_ALERT_MSG_CSS), page.locator(CERT_ALERT_MSG_CSS)]) {
              const msg = l.visible().first();
              if (await msg.isVisible().catch(() => false)) return await msg.innerText({ timeout: 1_000 }).catch(() => '');
            }
            return '';
          },
          certFrame: () => page.locator(CERT_FRAME_CSS).first().isVisible(),
          dismissAlert: async () => {
            for (const l of [page.frameLocator(CERT_FRAME_CSS).first().locator(CERT_ALERT_OK_CSS), page.locator(CERT_ALERT_OK_CSS)]) {
              const ok = l.first();
              if (!(await ok.isVisible().catch(() => false))) continue;
              await ok.click({ timeout: 2_000 }).catch(() => {});
              await ok.waitFor({ state: 'hidden', timeout: 2_000 }).catch(() => {});
            }
          },
        },
        ...(i.secretEvent ? { event: i.secretEvent } : {}),
      })
      : null;
    const handlers: Handlers = {
      ...BASIC_HANDLERS, ...(i.ir.bulk ? bulkHandlers(i.ir.bulk, i.runId) : {}), ...(i.ir.report && i.reportSink ? reportHandlers(i.ir.report, i.reportSink, i.runId, i.loggedInBizNo && { bizNo: i.profile.bizNo.replace(/\D/g, ''), read: () => i.loggedInBizNo!(page, enforcer) }, this.stopAbort.signal) : {}), decide: decide ? decide.handler : async (): Promise<Outcome> => ({ t: 'fail', code: 'decide.unavailable' }),
      prior: priorHandler(verifyDeps, ir, {
        choose: (r) => {
          const x = i.prior?.(r) ?? null;
          if (x && 'filed' in x) filed = x.filed;
          return x;
        },
        signal: this.stopAbort.signal,
        onRead: (r) => {
          i.journal('prior.read', r);
          if (r.result === 'processing') enter('verify');
        },
      }),
    };
    const kind = i.kind ?? 'invoice';
    let phase: string | null = null;
    const enter = (p: string) => {
      if (p === phase) return;
      const before = phase ?? (kind === 'cert' ? 'login' : null);
      if (before) i.phase(before, 'done');
      phase = p;
      i.phase(p, 'now');
    };
    const lock = kind === 'invoice' ? i.issueLock : undefined;
    const phaseOf: Readonly<Record<string, string>> = kind === 'cert' ? certPhases(ir) : PHASE_OF;
    const loginSteps = new Set(ir.steps.slice(0, Math.max(0, ir.steps.findIndex((s) => s.id === 's10'))).map((s) => s.id));
    const commitSteps = primaryCommitSteps(ir.steps);
    let formRow = false;
    const ledgerStates = (): LedgerState[] => (formRow ? [] : commitSteps.flatMap((x) => {
      const r = i.ledger.get(i.intentId, x);
      return r ? [r.state] : [];
    }));
    const sole = kind !== 'report' && !i.rehearsal && commitSteps.length === 1 ? commitSteps[0]! : null;
    const soleVerify = sole ? verifyOfIrreversible(ir, sole) : null;
    let shownNo = '';
    const own = i.ownSheet && { own: async (no: string) => portalApprovalNo(no) === shownNo || i.ownSheet!(no, page, enforcer) };
    let approved = false;
    let approvedList: ReadonlySet<string> | undefined;
    let elsewhere = false;
    let handedBackAt: number | null = null;
    let clicked = false;
    let formOpened = false;
    let formTurn = false;
    let blind = false;
    let handed: { at: number; day: string } | null = null;
    let filedInTurn = false;
    const commitPaths = new EndpointClassifier(dict.commitEndpoints.map(({ match: { method, host, pathPattern }, ...e }) => ({ ...e, match: { method, pathPattern, ...(host ? { host } : {}) } })), [], domains);
    const portalDay = (at: number) => kstDay(at + portalAhead());
    const portalTurn = (at = clock.now()) => ({ at, day: portalDay(at) });
    const covers = () => {
      const pressed = soleVerify ? book.dispatch(soleVerify.id) : undefined;
      const since = handed?.day ?? (pressed ? portalDay(pressed.at) : null);
      return kind === 'cert' || since === null || since === portalDay(clock.now());
    };
    const byInput = () => (soleVerify && !(kind === 'cert' ? scope.readback.has('certDoc') : approved) ? { match: matchOnInputs(soleVerify.lookup.match) } : {});
    const soleGate = ir.steps.find((s): s is StepOf<'gate'> => s.type === 'gate' && s.authorizes[0] === sole) ?? null;
    const settleMs = Math.max(soleVerify?.lookup.notCommittedPolicy.minElapsedMs ?? 0, vpol.minElapsedMs);
    let unknownRow = false;
    let filed: FiledBy = 'app';
    let otherPaper = false;
    let seenInList = false;
    const handOver = (): boolean => {
      filed = ledgerStates().some((x) => x !== 'not_committed') ? 'unsure' : 'hand';
      formRow = false;
      return commit.handedOver(sole!, { blind, ...(kind === 'cert' || !handed ? {} : { at: handed.at }) });
    };
    const closeUnknown = (): boolean => {
      unknownRow = true;
      return handOver();
    };
    const nothingByHand = () => {
      if (formRow) {
        formRow = false;
        commit.ledgerEffect('ledger.not_committed{window}', sole);
      }
      formOpened = formTurn = filedInTurn = blind = false;
      handed = null;
    };
    const pdfCheck = async (f: { stepId: string; fileId: string; docType: string }): ReturnType<NonNullable<SavePdfDeps['check']>> => {
      if (filed === 'app') return { ok: true };
      const verdict = await this.orStop(i.paper!.read(f), 'unknown' as PaperVerdict);
      i.journal('cert.paper', { stepId: f.stepId, filed, verdict });
      if (verdict === 'same' || (verdict === 'unknown' && filed === 'unsure')) return { ok: true };
      if (!(await i.paper!.keep(f.fileId, { docType: f.docType }).catch(() => false))) {
        i.journal('save_pdf.failed', { stepId: f.stepId, stage: 'keep', reason: 'not_kept' });
        return { ok: false, code: 'save_pdf.failed' };
      }
      otherPaper = true;
      return { ok: false, code: OTHER_DOCUMENT };
    };
    const sinceFirst = (): boolean => {
      const first = book.firstListed(soleVerify!.id);
      if (!first) return false;
      book.setBaseline(soleVerify!.id, first);
      book.setNear(soleVerify!.id, first);
      return true;
    };
    const claimListed = (): ActResult => {
      const added = book.listedSince(soleVerify!.id);
      if (!added.length) return { ok: true };
      unknownRow = !added.some((n) => book.baseline(soleVerify!.id)?.has(n));
      seenInList = true;
      sinceFirst();
      return { ok: false, code: handOver() ? LISTED_SINCE : 'verify.baseline_missing' };
    };
    const readList = async (signal: AbortSignal, claim = true): Promise<ActResult> => {
      const r = await takeBaseline(verifyDeps, ir, soleGate!, signal, byInput().match);
      return r.ok && claim ? claimListed() : r;
    };
    const byOthers = (ids: ReadonlySet<string>): string[] => i.issuedElsewhere?.(ids) ?? [...ids];
    const noneListed = () => {
      const first = book.firstListed(soleVerify!.id);
      return !!first && !byOthers(first).length && !book.listedSince(soleVerify!.id).length;
    };
    const emptyList = async (signal?: AbortSignal): Promise<VerifyResult> => {
      await pause(clock, Math.max(0, (handedBackAt ?? clock.now()) + settleMs - clock.now()), signal);
      const r = await takeBaseline(verifyDeps, ir, soleGate!, signal, byInput().match);
      return r.ok && noneListed() && covers() ? 'not_committed' : 'unknown';
    };
    const issuedByHand = async (v: StepOf<'verify'>, evenIfStopped = false): Promise<VerifyResult> => {
      i.phase('verify', 'now');
      if (unknownRow) return 'unknown';
      this.checking = true;
      const signal = kind === 'cert' && !evenIfStopped ? this.stopAbort.signal : undefined;
      const look = blind ? emptyList(signal) : judgeVerify(verifyDeps, v, {
        ...(handedBackAt === null || (kind === 'cert' && clicked) ? {} : { handedBackAt }),
        ...(signal ? { signal } : {}),
        ...byInput(),
        ...own,
        covers,
      }).then((j) => j.result);
      const result = await look.finally(() => (this.checking = false));
      if (result === 'not_committed') {
        approved = blind = filedInTurn = false;
        handed = null;
        i.phase('verify', 'done');
      }
      return result;
    };

    const readAgain = async (signal: AbortSignal, read: () => Promise<ActResult>): Promise<ActResult> => {
      let result = await read();
      for (let again = 0; again < BASELINE_RETRIES && !result.ok && result.code === 'verify.baseline_missing' && !signal.aborted; again++) result = await read();
      return result;
    };
    const readListAgain = async (signal: AbortSignal, claim = true): Promise<ActResult> => {
      const r = await readAgain(signal, () => readList(signal, false));
      return r.ok && claim ? claimListed() : r;
    };
    const gateBaseline = async (g: StepOf<'gate'>, signal: AbortSignal): Promise<ActResult> => {
      const result = await readAgain(signal, () => takeBaseline(verifyDeps, ir, g, signal));
      if (!result.ok) return result;
      i.baselineFinished?.();
      if (!sole || !soleVerify || !book.baseline(soleVerify.id)) return result;
      if (handed && !covers()) return { ok: false, code: closeUnknown() ? LISTED_SINCE : 'verify.baseline_missing' };
      if (kind === 'cert' || formOpened) {
        const claim = kind === 'cert' || formTurn;
        const same = claim ? claimListed() : result;
        if (!same.ok) return same;
        const wait = handedBackAt === null ? 0 : handedBackAt + settleMs - clock.now();
        if (wait > 0) {
          await pause(clock, wait, signal);
          const later = await readListAgain(signal, claim);
          if (!later.ok) return later;
        }
        if (kind === 'cert') {
          nothingByHand();
          return result;
        }
      }
      const listed = book.baseline(soleVerify.id)!;
      if (approvedList && [...listed].some((n) => !approvedList!.has(n))) {
        book.setBaseline(soleVerify.id, approvedList);
        return { ok: false, code: handOver() ? LISTED_SINCE : 'verify.baseline_missing' };
      }
      const shown = this.history?.reserved.find((f) => f.fieldKey === '$dup.businessKey')?.value.split(',') ?? [];
      const unknown = shown.includes('committed') ? [] : (i.issuedElsewhere?.(listed) ?? []);
      if (!unknown.length) {
        nothingByHand();
        return result;
      }
      elsewhere = true;
      i.journal(PORTAL_EXISTING, { stepId: g.id, count: String(unknown.length) });
      i.phase('gate', 'now');
      return { ok: false, code: PORTAL_EXISTING };
    };

    const lifetimeEnd = clock.now() + (i.lifetimeMs ?? RUN_LIFETIME_MS);
    const lifeLeft = () => Math.max(0, lifetimeEnd - clock.now());
    const capMs = i.handoffCapMs ?? HANDOFF_CAP_MS;
    const c = new RunController({
      runId: i.runId, intentId: i.intentId, packageDigest: i.packageDigest, ir, handlers, env,
      handoffTimeoutMs: capMs + 60_000,
      signTurnMs: () => Math.min(capMs, lifeLeft()),
      signTurn: {
        opened: (r) => i.handoff?.({ phase: 'sign', code: 'sign.waiting', stepId: r.stepId }),
        closed: () => {},
      },
      interp: { retries: { stepMax: 3, backoff: 'equal_jitter', baseMs: 800, capMs: 10_000 }, retryFloorMs: 0, escalate: (s, cause) => fallback.eligible(s, cause), fastEscalate: (s, cause, attempt) => fallback.fastEscalate(s, cause, attempt), stop: this.stopAbort.signal },
      recover: (stop) => {
        paths?.failed(stop.at, stop.cause ?? stop.code ?? 'step.failed');
        return this.orStop(fallback.recover(stop.at, stop.cause ?? stop.code), false);
      },
      allowed: () => !this.denial(),
      hardStop: () => this.denial()?.hardStop ?? false,
      beforeStep: async (s) => {
        if (warmed) return { ok: false, code: WARM_DONE };
        curStep = s.id;
        if (s.type === 'gate' || s.id === ir.closeLayers?.until) layersDone = true;
        if (!layersDone) await closeLayers();
        if (this.recheck()) return { ok: true };
        const p = phaseOf[s.id];
        if (p && !(kind === 'cert' && s.type === 'gate')) enter(p);
        if (s.id === ir.steps[0]?.id) return { ok: true };
        const quiet = (s.type === 'goto' && raw.willSkipGoto(s.url)) || (s.type === 'press' && s.key === 'Tab');
        return enforcer.beforeStep(quiet ? 'wait' : s.type);
      },
      stepEvent: (name, d) => {
        i.stepTimed?.(name, d.stepId);
        if (name === 'step.started' && d.type === 'fill') this.formStarted = true;
        i.trace?.({ name, stepId: d.stepId, type: d.type, ...(d.code ? { code: d.code } : {}) });
        if (name === 'step.finished' && d.type === 'checkpoint' && !d.code) enforcer.reached();
        if (name === 'step.finished' && d.type === 'checkpoint' && !d.code && d.stepId === warmStop) warmed = true;
        if (name === 'step.finished' && !d.code) {
          fallback.confirmed(d.stepId);
          paths?.confirmed(d.stepId);
        }
        if (name === 'step.finished' && d.type === 'readback') for (const k of READBACK_NAME_FIELDS) addReadName(scope.readback.get(k));
      },
      clock, gates: i.gates, tokens: new GateTokens(i.runId), ledgerStates,
      card: (g) => {
        const rb = readbackCard(scope, g.card);
        if (!rb) return null;
        const h = i.history(rb, g.card, elsewhere);
        elsewhere = false;
        if (!h) return null;
        this.history = h;
        i.readbackFixed?.(scope.readback, g.card);
        return { readback: rb, reserved: h.reserved };
      },
      preGate: async (g): Promise<ActResult> => {
        const safe = decide?.safeForGate() ?? { ok: true as const };
        if (!safe.ok) return safe;
        if (this.stopRequested) return { ok: false, code: 'run.aborted' };
        if (kind !== 'cert') return this.takeIssueLock(clock);
        const listed = await gateBaseline(g, this.stopAbort.signal).catch((e: unknown): ActResult => {
          i.journal('verify.baseline_threw', { stepId: g.id, ...thrownCause(e) });
          return { ok: false, code: 'verify.baseline_missing' };
        });
        if (listed.ok) enter('gate');
        return listed;
      },
      ...(kind === 'cert' ? {} : {
        baseline: async (g: StepOf<'gate'>, signal: AbortSignal): Promise<ActResult> => {
          const r = await gateBaseline(g, signal);
          if (!i.beforeFiling || !(r.ok || r.code === PORTAL_EXISTING)) return r;
          const stop = AbortSignal.any([signal, this.stopAbort.signal]);
          const more = await readAgain(stop, () => i.beforeFiling!(page, enforcer, stop));
          if (!more.ok) return more;
          if (!r.ok && !i.takesBack) return r;
          if (!r.ok) {
            elsewhere = false;
            nothingByHand();
          }
          return { ok: true };
        },
      }),
      baselineAfterApproval: !!i.issuedElsewhere,
      baselineDiagnosticFailed: i.baselineDiagnosticFailed,
      ...(lock ? { beforeCommit: async (): Promise<ActResult> => (this.lockAsked ? lock.renew().catch((): ActResult => ({ ok: false, code: ISSUE_LOCK_LOST })) : { ok: false, code: ISSUE_LOCK_LOST }) } : {}),
      ...(kind === 'cert' && soleVerify && soleGate ? { beforeCommit: () => readListAgain(this.stopAbort.signal) } : {}),
      wmaxMs: (x) => wmaxMs(analysis, x, 30_000),
      commitWindowMs: 600_000,
      gate: {
        publish: (req) => {
          const r = req;
          this.gateReq = r;
          this.gateDeadline = Date.now() + r.waitMs;
          i.postGate({ t: 'gate.request', req: r });
          i.waiting(r.reqId);
        },
        closed: (reqId, why) => {
          this.gateReq = null;
          if (why === 'approved') {
            approved = true;
            approvedList = soleVerify ? book.baseline(soleVerify.id) : undefined;
          }
          if (why === 'approved' || reqId === this.answered) return;
          const reason = this.closeAs && (why === 'denied' || why === 'aborted') ? this.closeAs : why;
          i.postGate({ t: 'gate.closed', runId: i.runId, reqId, reason });
        },
      },
      human: this.localGuard(i.human ?? {
        request: () => {},
        secret: secretPort ? (r) => secretPort.secret(r) : async () => 'ttl',
        ...(secretPort ? { afterLoginConfirm: (r: { runId: string; stepId: string }) => secretPort.afterLoginConfirm(r), afterSignConfirm: (r: { runId: string; stepId: string; done?: () => boolean }) => secretPort.afterSignConfirm(r) } : {}),
        closed: () => {},
      }),
      ...(i.secretTtlMs !== undefined ? { secretTtlMs: i.secretTtlMs } : {}),
      reentry: { navigate: async (u) => void (await act.goto(u)), loggedIn: async () => (await portalLogin(reader, dict, files.strings)) !== 'out' },
      verifyStep: async (v, o) => {
        const j = await judgeVerify(verifyDeps, v, {
          ...o,
          ...(v === soleVerify ? own : {}),
          covers,
          ...(kind === 'invoice' ? {} : { signal: this.stopAbort.signal, ...byInput() }),
          onPass: (p) => i.journal('verify.pass', { stepId: v.id, ...p }),
        });
        this.verified = true;
        if (kind === 'invoice' && v.id === 's33') this.mail = j.result === 'committed';
        return j;
      },
      ...(sole && soleVerify ? { inDoubtStep: () => sole, verify: () => issuedByHand(soleVerify) } : {}),
      commit,
      ...(i.ir.pdf ? { pdf: i.ir.pdf } : {}),
      ...(i.paper ? { pdfCheck } : {}),
      ...(kind === 'invoice' ? {} : { pdfStop: this.stopAbort.signal }),
      verifyBook: book,
      journal: (type, payload) => {
        if (type === 'signflow.done_seen' && typeof payload?.approvalNo === 'string') shownNo = portalApprovalNo(payload.approvalNo);
        if (type !== 'run.started') i.journal(type, payload);
      },
      onEffect: (effect, at) => {
        if (effect.startsWith('ledger.')) commit.ledgerEffect(effect, at);
        if (effect.startsWith('ledger.committed') || effect.startsWith('ledger.not_committed')) this.dropIssueLock();
        if (effect.startsWith('ledger.not_committed')) {
          this.armed = false;
          if (page.isClosed()) this.pageGone();
        }
      },
    });
    this.controller = c;
    const arm = commit.arm.bind(commit);
    commit.arm = (a) => {
      const r = arm(a);
      if (r.ok) {
        this.armed = true;
        filed = 'app';
      }
      return r;
    };

    let out: RunOutcome;
    let again: IrRunResult['again'];
    page.once('crash', this.pageGone);
    page.once('close', this.pageGone);
    try {
      if (page.isClosed()) this.pageGone();
      out = await c.start();
      while (this.resumable(out)) {
        this.dropIssueLock();
        if (out.code === LISTED_SINCE) {
          out = await c.resume({ samePackageDigest: true });
          continue;
        }
        if (sole && soleVerify && approved && out.state === 'HandedOff') {
          if (ledgerStates().length) clicked = true;
          handed ??= portalTurn(book.dispatch(soleVerify.id)?.at);
          blind = !book.baseline(soleVerify.id) && !ledgerStates().some((x) => x !== 'not_committed');
          book.forgetDispatch(soleVerify.id);
          handOver();
        }
        const left = Math.min(capMs, lifeLeft());
        const turnPhase = phaseOf[out.at ?? ''] ?? (loginSteps.has(out.at ?? '') ? 'login' : phase ?? 'login');
        this.waitingState = out.state;
        this.waitingCode = out.code ?? null;
        const at = stoppedAtOf(ir, out.at ?? null);
        i.journal('run.handoff', { stepId: out.at ?? '', state: out.state, code: out.code ?? '', ...(at?.target ? { target: at.target } : {}), ...(out.at ? { fallback: fallback.tried(out.at) } : {}) });
        if (i.diag && at?.target && (out.code === 'step.identity_mismatch' || out.code === 'step.selector_miss' || out.code === 'step.timeout')) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const d = await Promise.race([targetDiagnosis(reader, dict, at.target).catch(() => null), new Promise<null>((r) => (timer = setTimeout(() => r(null), 10_000)))]).finally(() => clearTimeout(timer));
          i.diag('run.handoff_target', { stepId: out.at ?? '', code: out.code, target: at.target, read: !!d }, d);
        }
        const rbStep = out.at ? flatten(ir.steps).info.get(out.at)?.step : undefined;
        if (i.diag && rbStep?.type === 'readback' && (out.code === 'step.identity_mismatch' || out.code === 'step.selector_miss' || out.code === 'step.timeout')) {
          for (const f of rbStep.fields) {
            for (const key of Object.keys(dict.entries).filter((k) => dict.entries[k]!.fieldKey === f || dict.entries[k]!.readbackOf === f)) {
              const r = await resolveTarget(reader, dict, key).catch(() => null);
              if (r?.ok) continue;
              let timer: ReturnType<typeof setTimeout> | undefined;
              const d = await Promise.race([targetDiagnosis(reader, dict, key).catch(() => null), new Promise<null>((res) => (timer = setTimeout(() => res(null), 10_000)))]).finally(() => clearTimeout(timer));
              i.diag('run.handoff_target', { stepId: out.at ?? '', code: r?.code ?? 'step.port_error', target: key, field: f, read: !!d }, d);
            }
          }
        }
        const asksAddress = out.code === ADDRESS_ASK;
        const atLogin = loginSteps.has(out.at ?? '');
        const appHolds = atLogin || asksAddress;
        const guarded = !!soleVerify && !!soleGate && !approved && (!atLogin || !!book.firstListed(soleVerify.id));
        const lockTurn = out.code === ISSUE_LOCKED_ELSEWHERE || out.code === ISSUE_LOCK_UNAVAILABLE;
        if (guarded && !book.firstListed(soleVerify.id)) await readList(this.stopAbort.signal);
        const first = guarded && sinceFirst();
        const turn = portalTurn();
        if (guarded && !appHolds) {
          handed ??= turn;
          formOpened = true;
          formTurn ||= !lockTurn;
          blind ||= !first;
          if (kind !== 'cert' && !formRow && !ledgerStates().some((x) => x !== 'not_committed')) formRow = commit.handedOver(sole!, { blind, at: handed.at });
        }
        if (kind !== 'report' && !atLogin) await sendOnce(true);
        if (asksAddress) {
          const known = this.asked ?? p.address;
          const rows = await rowNames(env, ADDRESS_ROWS).catch((): string[] => []);
          rows.forEach(addReadName);
          this.addressTurn = { search: known?.search ?? '', rows, road: known && rows.includes(known.road) ? known.road : null, detail: known?.detail ?? '' };
        } else this.addressTurn = null;
        i.handoff?.({ phase: turnPhase, ...(out.code ? { code: out.code } : {}), stepId: out.at, ...(guarded && !appHolds ? { formOpen: true } : {}) });
        enforcer.pauseClock();
        const onRequest = (r: Request) => {
          if (appHolds && soleGate && commitPaths.classify({ url: r.url(), method: r.method() }).kind === 'commit') filedInTurn = true;
        };
        page.context().on('request', onRequest);
        const waiting = left > 0 ? this.waitCommand(left) : Promise.resolve('cap' as const);
        this.showAddress(this.address);
        const cmd = await waiting.finally(() => page.context().off('request', onRequest));
        if (appHolds && filedInTurn) {
          handed ??= turn;
          blind ||= !first;
        }
        enforcer.resumeClock();
        this.waitingState = null;
        this.waitingCode = null;
        if (cmd === 'manual') handedBackAt = null;
        else if (!asksAddress || filedInTurn) handedBackAt = clock.now();
        if (cmd === 'stop') {
          c.abort();
          out = { state: c.state.name, at: out.at, code: 'run.aborted' };
          break;
        }
        if (cmd === 'halted') break;
        if (cmd === 'cap') {
          i.journal('run.handoff_timeout', { stepId: out.at ?? '' });
          out = { ...out, code: 'run.handoff_timeout' };
          break;
        }
        i.journal('run.resumed', { stepId: out.at ?? '', how: cmd });
        if (cmd === 'resume' && guarded && !lockTurn && !(asksAddress && !filedInTurn)) {
          const now = await readList(this.stopAbort.signal);
          if ((blind && !(now.ok && noneListed())) || !covers()) closeUnknown();
          blind = false;
        } else if (cmd === 'manual' && sole) {
          seenInList = false;
          filed = ledgerStates().some((x) => x !== 'not_committed') ? 'unsure' : 'hand';
          formRow = false;
        }
        out = cmd === 'manual' ? await c.attestManualCommit() : await c.resume({ samePackageDigest: true });
      }
      const byHand = !!i.paper && (filed as FiledBy) === 'hand';
      formRow = false;
      const row = sole && kind !== 'cert' ? i.ledger.get(i.intentId, sole) : null;
      const onlyWindow = row?.state === 'in_doubt' ? row.reason === 'window' : (formOpened || filedInTurn) && !ledgerStates().some((x) => x !== 'not_committed');
      const canLook = out.state !== 'InDoubt' && !this.halted && !page.isClosed();
      if (soleVerify && (onlyWindow || (canLook && ledgerStates().includes('in_doubt')))) {
        if (onlyWindow && !approved) sinceFirst();
        const r = canLook ? await issuedByHand(soleVerify, onlyWindow) : 'unknown';
        if (onlyWindow && r !== 'not_committed') handOver();
        if (r !== 'unknown' && ledgerStates().includes('in_doubt')) commit.ledgerEffect(r === 'not_committed' && onlyWindow ? 'ledger.not_committed{window}' : `ledger.${r}`, sole);
        if (r === 'committed') out = { state: 'CompletedWithIssues', at: null, code: 'save_pdf.failed' };
        if (r === 'committed' && byHand) again = { ref: null };
      }
      if (otherPaper) again = { ref: scope.vars.get('issueNo') ?? null };
      if (byHand && seenInList && (out.state === 'InDoubt' || ledgerStates().includes('in_doubt'))) {
        commit.ledgerEffect('ledger.not_committed', sole);
        if (out.state === 'InDoubt') {
          out = { state: 'Failed', at: out.at, code: 'cert.earlier_unconfirmed' };
          again = { ref: null };
        }
      }
    } finally {
      this.showAddress(null);
      await sendOnce(false);
      page.off('crash', this.pageGone);
      page.off('close', this.pageGone);
      c.dispose();
      this.dropIssueLock();
      if (phase) i.phase(phase, 'done');
      enforcer.finish({ userStopped: this.stopRequested });
      await this.wiring?.dispose().catch(() => {});
      raw.dispose();
      portalClock.dispose();
      await reader.dispose().catch(() => {});
    }
    if (this.mail === undefined && kind === 'invoice' && scope.vars.get('approvalNo')) this.mail = typeof i.inputs.email === 'string' && i.inputs.email !== '';
    const r = this.result(out, kind === 'cert' ? scope.vars.get('issueNo') : scope.vars.get('approvalNo'), ir, kind);
    const many = scope.vars.get('approvalNos');
    const documentId = scope.artifacts.get(PDF_ARTIFACT);
    return { ...r, ...(typeof many === 'string' && many ? { approvalNos: many.split(',') } : {}), ...(documentId ? { documentId } : {}), ...(again ? { again } : {}), ...(i.paper ? { filed } : {}) };
  }

  private result(out: RunOutcome, approvalNo: string | undefined, ir: PlaybookIR, kind: 'invoice' | 'cert' | 'report'): IrRunResult {
    const halted = this.halted;
    let status = out.state === 'Aborted' ? abortedStatus(out.code) : (STATUS_OF[out.state] ?? 'failed');
    let code = out.code ?? undefined;
    if (code === 'gate.expired') status = 'expired';
    if (this.closeAs === 'stopped' && (code === 'gate.denied' || code === 'run.aborted')) code = 'gate.stopped';
    else if (this.stopRequested && code === 'run.aborted') code = 'run.stopped';
    if (halted && status !== 'success' && status !== 'completed_with_issues' && status !== 'in_doubt') {
      const stopped = this.stopRequested && halted === 'portal.maintenance';
      code = stopped ? 'run.stopped' : halted;
      status = stopped ? 'stopped' : halted === 'portal.maintenance' ? 'failed' : halted.startsWith('portal.') && halted !== 'portal.blocked' ? 'handoff' : 'failed';
    }
    const until = code === 'portal.maintenance' ? this.enforcer?.maintenanceUntil : null;
    if (this.denied && (status === 'handoff' || status === 'completed_with_issues') && (!code || code === 'run.state_stop')) code = this.denied.code;
    if (status === 'completed_with_issues' && this.mail === false && !code) code = 'mail.not_confirmed';
    const stoppedAt = status === 'success' ? undefined : stoppedAtOf(ir, out.at);
    return {
      status, state: out.state,
      ...(code ? { code } : {}),
      ...(stoppedAt ? { stoppedAt } : {}),
      ...(approvalNo ? { approvalNo } : {}),
      ...(this.verified && kind === 'invoice' ? { mailConfirmed: this.mail ?? false } : {}),
      ...(until ? { maintenanceUntil: until } : {}),
    };
  }
}
