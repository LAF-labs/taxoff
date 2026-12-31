import type { DraftResultCard, OutsideSale, ReactionId, RouteStep, ChatStartParams, StepParams, StepResult, VatDue } from '@sax/engine';
import { kstToday } from './approval-gate.ts';
import type { AgentChatPorts, AgentPhase, BoardFacts, CashFlowValues, DraftCard, DraftExtraValues, DraftPatch, IssuedAmend, IssuedList, IssuedRow, ReceivableRow } from './agent-chat.ts';
import { amendCardMoved, type AmendSaid, type AmendSource } from '@sax/chat-core';
import { BACKGROUND_STOP, BOARD_AGAIN_MAX, BOARD_DOCS_MAX, BOARD_DONE_MAX, BOARD_REDO_MAX, BOARD_RUNNING_MAX, certDocOf, certInputsFor, needsPersonalLogin, type BackgroundJob, type BoardDone, type BoardRedo, type BoardRun, type BoardTabs, type CertCode, type InboxKind, type RunState, type StopWay } from '@sax/chat-core';
import type { ToolOutput } from '@sax/engine';
import { isInvoicePlaybook } from './run-history.ts';
import type { Vat } from '@sax/chat-core';
import { bizState, draftExtraOf, maybeIssued, partyOf, pastGate, sameDetail, sameInvoice, type Counterparty, type RunView } from './shell-model.ts';
import { emailOk } from './onboarding.ts';
import { invoiceDraftError } from './shell-runs.ts';

interface HistoryRow {
  playbookId: string;
  approvalNo: string | null;
  documentId?: string | null;
  recipientEmail?: boolean | null;
  counterpartyId: string | null;
  counterpartyName: string | null;
  supply: number | null;
  tax: number | null;
  issueDate?: string | null;
  item?: string | null;
  amend?: IssuedAmend | null;
  amendOf?: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export const AGENT_HISTORY_LIMIT = 200;

export interface AgentRuns {
  list(): RunView[];
  readonly counterparties: Counterparty[];
  createDraft(cp: Counterparty, amount: number, vat: Vat | null, item?: string | null, extra?: DraftExtraValues): RunView;
  updateDraft(id: string, patch: DraftPatch): RunView;
  discardDraft(id: string): RunView;
  /** 카드의 [중지]와 같다. 승인 전이면 홈택스에 아무것도 내지 않고 멈춘다. */
  stop?(id: string): Promise<RunView>;
  /** 묶음에서 차례를 기다리는 건인가 */
  batchWaiting?(r: RunView): boolean;
  createAmend?(originals: readonly AmendSource[], said: AmendSaid, named?: readonly string[]): RunView;
  vatDefault?(): Vat;
  sayAmend?(originals: readonly AmendSource[], said: AmendSaid, named?: readonly string[]): RunView | null;
  sayAmendCard?(id: string, said: AmendSaid): RunView;
  createCertDraft?(code: CertCode, inputs: Record<string, string>): RunView;
  certOffered?(code: CertCode): boolean;
  soleProprietor?(): boolean;
  takeBatchPlace?(from: string, to: string): void;
}

interface AgentWiring {
  rpc(method: string, params: Record<string, unknown>): Promise<unknown>;
  profileId(): string | null;
  runs: AgentRuns;
  setupMissing(): boolean;
  onCreated(run: RunView): void;
  onReplaced?(runId: string, by: string): void;
  /** 카드의 [다시 준비]. 다시 할 수 없으면 not_redoable·no_counterparty를 던진다 */
  redraft?(id: string): Promise<RunView>;
  onProgress(phase: AgentPhase): void;
  route?: boolean;
  onReaction?(reaction: ReactionId): void;
  receivables: () => Promise<ReceivableRow[] | null>;
  payables: () => Promise<ReceivableRow[] | null>;
  invoices: AgentChatPorts['invoices'];
  cashFlow: (month: string) => Promise<CashFlowValues | null>;
  vat: () => Promise<VatDue>;
  outsideSales: (counterpartyId?: string) => Promise<{ rows: OutsideSale[]; complete: boolean }>;
  /** 수정 발급 패키지를 받아 두었는지(레지스트리 동기화 결과). 없으면 대화 도구가 카드 대신 준비 중이라고 답한다. */
  amendReady?: () => boolean;
  setRemarks?: (ids: string[], remark: string | null) => Promise<void>;
  checkBiz?: (ids: string[]) => Promise<void>;
  documents?: AgentChatPorts['documents'];
  report?: AgentChatPorts['report'];
  reportPdf?: AgentChatPorts['reportPdf'];
  bizStatus?: AgentChatPorts['bizStatus'];
  myBusiness?: AgentChatPorts['myBusiness'];
  setting?: AgentChatPorts['setting'];
  reportSync?: AgentChatPorts['reportSync'];
  lockAfterTurn?: AgentChatPorts['lockAfterTurn'];
  again?: AgentChatPorts['again'];
  promise?: AgentChatPorts['promise'];
  depositMatch?: AgentChatPorts['depositMatch'];
  authChoices?: AgentChatPorts['authChoices'];
  canPair?: AgentChatPorts['canPair'];
  canChangePin?: AgentChatPorts['canChangePin'];
  bank?: AgentChatPorts['bank'];
  boardFacts?: () => Promise<MainBoardFacts>;
  background?: () => BackgroundJob[];
  stopBackground?: (job: BackgroundJob) => Promise<void>;
  now?: () => number;
}

export interface MainBoardFacts {
  payroll: boolean | null;
  /** again은 알림함 발급 제안의 거래처, docs는 발급 30일 지난 증명서 알림의 서류 */
  inbox: { count: Record<InboxKind, number>; again: string[]; docs: CertCode[] } | null;
  bank: boolean | null;
  phone: boolean;
  tabs: BoardTabs;
  certsToday: CertCode[];
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function issuedRows(rows: unknown): IssuedRow[] {
  if (!Array.isArray(rows)) return [];
  return (rows as HistoryRow[])
    .filter((r) => r && isInvoicePlaybook(r.playbookId) && typeof r.approvalNo === 'string' && r.approvalNo)
    .map((r) => {
      const at = Date.parse(r.finishedAt ?? r.startedAt);
      return {
        counterpartyId: typeof r.counterpartyId === 'string' ? r.counterpartyId : null,
        counterparty: typeof r.counterpartyName === 'string' ? r.counterpartyName : '이름 모름',
        date: Number.isFinite(at) ? kstToday(at) : '',
        total: isNum(r.supply) && isNum(r.tax) ? r.supply + r.tax : null,
        approvalNo: r.approvalNo,
        documentId: typeof r.documentId === 'string' ? r.documentId : null,
        mail: r.recipientEmail === false ? ('none' as const) : ('sent' as const),
        issueDate: typeof r.issueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.issueDate) ? r.issueDate : null,
        supply: isNum(r.supply) ? r.supply : null,
        tax: isNum(r.tax) ? r.tax : null,
        item: typeof r.item === 'string' ? r.item : null,
        amend: r.amend && typeof r.amend === 'object' ? r.amend : null,
        ...(typeof r.amendOf === 'string' && r.amendOf ? { amendOf: r.amendOf } : {}),
      };
    })
    .filter((r) => r.date);
}

const outsideRow = (v: OutsideSale): IssuedRow => ({
  counterpartyId: v.counterpartyId, counterparty: v.counterparty ?? '거래처', date: v.writtenOn, issueDate: v.writtenOn, total: v.total, supply: v.supply, tax: v.tax, item: v.item, approvalNo: v.approvalNo, amend: v.amend, ...(v.amendOf ? { amendOf: v.amendOf } : {}), outside: true,
});

/** 홈택스 준비 중이거나 승인 카드가 떠 있고 아직 승인하지 않은 건. 멈추면 아무것도 나가지 않는다. */
function beforeApproval(r: RunView): boolean {
  return ['preparing', 'turn', 'waiting'].includes(r.status) && !maybeIssued(r);
}

function runState(r: RunView): RunState {
  if (r.status === 'done') return 'saving';
  if (r.inDoubt) return r.status === 'attention' ? 'unsure' : 'checking';
  if (r.stopsNow) return 'checking';
  if (r.status === 'attention') return 'attention';
  if (pastGate(r)) return r.verifyAttempt ? 'checking' : 'issuing';
  return r.status === 'waiting' ? 'approval' : r.status === 'turn' ? 'turn' : 'preparing';
}

function stopWay(r: RunView): StopWay {
  if (r.status === 'done') return r.settling ? 'after_check' : 'ended';
  if (r.status === 'attention' || r.status === 'stopped') return 'ended';
  return pastGate(r) && !r.stopsNow ? 'after_check' : 'now';
}

const isCardRun = (r: RunView) => !r.cert && !r.amend && (r.status === 'draft' || beforeApproval(r));
const isBusy = (r: RunView) => r.status !== 'draft' && stopWay(r) !== 'ended';

function sameBusy(w: AgentWiring, same: (r: RunView) => boolean, running: (r: RunView) => boolean): { busy: 'running' | 'unsure' } | null {
  const runs = w.runs.list().filter(same);
  if (runs.some(running)) return { busy: 'running' };
  return runs.some((r) => r.status === 'attention' && r.inDoubt) ? { busy: 'unsure' } : null;
}

async function stopTasks(w: AgentWiring, ids: string[] | 'all'): Promise<ToolOutput['status']> {
  const list = w.runs.list();
  const targets = ids === 'all' ? [...list.filter(isBusy).map((r) => r.id), ...(w.background?.() ?? []).map((j) => `bg:${j}`)] : ids;
  const got = new Set<'stopped' | 'filed' | 'finishing' | 'ended' | 'unsure'>();
  for (const id of targets) {
    if (id.startsWith('bg:')) {
      const job = id.slice(3) as BackgroundJob;
      if (!(w.background?.() ?? []).includes(job)) got.add('ended');
      else if (BACKGROUND_STOP[job] === 'now' && w.stopBackground) {
        await w.stopBackground(job);
        got.add('stopped');
      } else got.add('finishing');
      continue;
    }
    const r = list.find((x) => x.id === id);
    const way = r ? stopWay(r) : 'ended';
    if (!r || way === 'ended') got.add(r?.inDoubt && !r.cert ? 'unsure' : 'ended');
    else if (!w.runs.stop) got.add('finishing');
    else {
      const filed = r.stopsNow === true;
      try {
        await w.runs.stop(r.id);
        got.add(way === 'after_check' ? 'finishing' : filed ? 'filed' : 'stopped');
      } catch (e) {
        if ((e as Error).message !== 'already_issuing') throw e;
        got.add('finishing');
      }
    }
  }
  const left = ids === 'all' && list.find((r) => w.runs.batchWaiting?.(r));
  const mate = left && list.find((r) => r.batch?.id === left.batch!.id && r.status !== 'draft');
  if (mate && w.runs.stop) {
    await w.runs.stop(mate.id);
    got.add('stopped').add('finishing');
  }
  if (got.has('stopped') || got.has('filed')) return got.has('finishing') ? 'task_partly' : got.has('filed') ? 'cert_stopped' : 'task_stopped';
  if (got.has('finishing')) return 'task_finishing';
  return got.has('unsure') || (ids === 'all' && list.some((r) => r.status === 'attention' && r.inDoubt && !r.cert)) ? 'task_unsure' : 'task_ended';
}

export async function boardOf(w: AgentWiring): Promise<BoardFacts> {
  const today = kstToday(w.now?.() ?? Date.now());
  const known = new Set(w.runs.counterparties.map((c) => c.id));
  const now = w.now?.() ?? Date.now();
  const cards = w.runs.list().filter((r) => !r.replaced && !r.restartedAs);
  const running = cards
    .filter((r) => !isCardRun(r) && !['draft', 'stopped'].includes(r.status) && (r.status !== 'done' || r.settling === true) && (r.cert || known.has(r.counterparty.id)))
    .map((r): BoardRun => {
      const stop = stopWay(r);
      const at = stop === 'ended' ? undefined : r.steps.find((x) => x.state === 'now');
      const progress = { id: r.id, state: runState(r), step: at?.label.slice(0, 40) ?? null, minutes: at && r.stepAt !== undefined ? Math.max(0, Math.floor((now - r.stepAt) / 60_000)) : 0, attempt: at ? (r.verifyAttempt ?? 0) : 0, stop };
      return r.cert ? { ...progress, kind: 'cert', doc: r.cert.code } : { ...progress, kind: r.amend ? 'amend' : 'invoice', counterpartyId: r.counterparty.id };
    });
  const redo = cards
    .filter((r) => (r.status === 'attention' || r.status === 'stopped') && !r.inDoubt && (r.cert ? !r.certEnd || (r.certEnd.kind === 'missing' && r.certEnd.again) : r.redo === true && partyOf(w.runs.counterparties, r.counterparty)) && r.endedAt !== undefined && kstToday(r.endedAt) === today)
    .sort((a, b) => a.endedAt! - b.endedAt!)
    .map((r): BoardRedo => (r.cert ? { id: r.id, kind: 'cert', doc: r.cert.code } : { id: r.id, kind: r.amend ? 'amend' : 'invoice', counterpartyId: partyOf(w.runs.counterparties, r.counterparty)!.id }));
  const facts = w.boardFacts ? await w.boardFacts() : { payroll: null, inbox: null, bank: null, phone: false, tabs: { front: null, behind: [] }, certsToday: [] };
  const got = (await w.rpc('db.query.runs.issued', {})) as { rows?: unknown } | null;
  const issuedToday = issuedRows(got?.rows).filter((r) => r.date === today && r.counterpartyId !== null && known.has(r.counterpartyId));
  const done: BoardDone[] = [...issuedToday.map((r): BoardDone => ({ kind: 'invoice', counterpartyId: r.counterpartyId! })), ...facts.certsToday.map((doc): BoardDone => ({ kind: 'cert', doc }))];
  return {
    payroll: facts.payroll,
    running: running.slice(-BOARD_RUNNING_MAX),
    runningMore: running.length > BOARD_RUNNING_MAX,
    background: w.background?.() ?? [],
    redo: redo.slice(-BOARD_REDO_MAX),
    inbox: facts.inbox && inboxOf(facts.inbox, known),
    links: { bank: facts.bank, issue: !w.setupMissing(), phone: facts.phone },
    done: done.slice(-BOARD_DONE_MAX),
    doneMore: done.length > BOARD_DONE_MAX,
    tabs: facts.tabs,
  };
}

async function retry(w: AgentWiring, runId: string): Promise<{ runId: string; open: boolean } | 'not_redoable' | 'setup'> {
  if (w.setupMissing()) return 'setup';
  const before = new Set(w.runs.list().map((r) => r.id));
  let run: RunView;
  try {
    run = await w.redraft!(runId);
  } catch (e) {
    if ((e as Error).message === 'not_redoable' || (e as Error).message === 'no_counterparty') return 'not_redoable';
    throw e;
  }
  const open = before.has(run.id);
  if (!open) w.onCreated(run);
  return { runId: run.id, open };
}

function inboxOf(inbox: NonNullable<MainBoardFacts['inbox']>, known: ReadonlySet<string>): NonNullable<BoardFacts['inbox']> {
  const all = [...new Set(inbox.again)];
  const again = all.filter((id) => known.has(id));
  const docs = [...new Set(inbox.docs)];
  return { count: inbox.count, again: again.slice(0, BOARD_AGAIN_MAX), docs: docs.slice(0, BOARD_DOCS_MAX), more: again.length < all.length || again.length > BOARD_AGAIN_MAX || docs.length > BOARD_DOCS_MAX };
}

export function draftCard(r: RunView): DraftCard {
  return { runId: r.id, counterpartyId: r.counterparty.id, amount: r.amount, vat: r.vatGuessed ? null : r.vat, item: r.item.trim() ? r.item : null, status: r.status, ...(r.batch ? { row: { batch: r.batch.id, no: r.batch.index + 1, of: r.batch.count } } : {}) };
}

export function agentPorts(w: AgentWiring): AgentChatPorts {
  const summary = (run: RunView): DraftResultCard => ({
    counterpartyId: run.counterparty.id, amount: run.amount, vat: run.vat, vatGuessed: run.vatGuessed,
    writeDate: run.writeDate, quantity: run.quantity ?? null, unitPrice: run.unitPrice ?? null,
    canPrepare: run.status === 'draft' && !w.setupMissing() && !invoiceDraftError(run),
  });
  const correctedBy = new Map<string, string>();
  return {
    step: (p: StepParams) => w.rpc('chat.step', p as unknown as Record<string, unknown>) as Promise<StepResult>,
    ...(w.route === false ? {} : { route: (p: ChatStartParams) => w.rpc('chat.route', p as unknown as Record<string, unknown>) as Promise<RouteStep> }),
    ...(w.onReaction ? { onReaction: w.onReaction } : {}),
    profileId: () => w.profileId(),
    board: () => boardOf(w),
    stopTasks: (ids) => stopTasks(w, ids),
    drafts: {
      list: () => w.runs.list().filter(isCardRun).map(draftCard),
      setupMissing: () => w.setupMissing(),
      create: (counterpartyId, amount, vat, item, extra) => {
        if (w.setupMissing()) return { setup: true };
        const cp = w.runs.counterparties.find((c) => c.id === counterpartyId);
        if (!cp) throw new Error('no_counterparty');
        const busy = sameBusy(w, (r) => !r.cert && !r.amend && r.counterparty.id === cp.id && r.amount === amount && (vat === null || r.vat === vat), (r) => stopWay(r) === 'after_check');
        if (busy) return busy;
        const run = extra ? w.runs.createDraft(cp, amount, vat, item, extra) : w.runs.createDraft(cp, amount, vat, item);
        w.onCreated(run);
        return { runId: run.id, card: summary(run) };
      },
      update: (runId, patch) => summary(w.runs.updateDraft(runId, patch)),
      redraft: (runId, patch) => {
        const old = w.runs.list().find((r) => r.id === runId && beforeApproval(r));
        const cp = old && w.runs.counterparties.find((c) => c.id === old.counterparty.id);
        if (!old || !cp) throw new Error('not_draft');
        const waiting = w.runs.list().find((r) => r.id === correctedBy.get(old.id) && r.status === 'draft');
        if (waiting) {
          const run = w.runs.updateDraft(waiting.id, patch);
          w.onReplaced?.(old.id, run.id);
          return { runId: run.id, card: summary(run), replaced: true };
        }
        const copy = w.runs.createDraft(cp, old.amount, old.vatGuessed ? null : old.vat, old.itemGuessed ? null : old.item, draftExtraOf(old));
        if (emailOk(old.email.value)) copy.email = { value: old.email.value };
        copy.remark = old.remark;
        const run = w.runs.updateDraft(copy.id, patch);
        if (sameInvoice(old, run) && sameDetail(old, run)) {
          w.runs.discardDraft(run.id);
          return { runId: old.id, card: summary(old) };
        }
        correctedBy.set(old.id, run.id);
        w.runs.takeBatchPlace?.(old.id, run.id);
        w.onReplaced?.(old.id, run.id);
        w.onCreated(run);
        return { runId: run.id, card: summary(run), replaced: true };
      },
      discard: async (runId) => {
        const r = w.runs.list().find((x) => x.id === runId);
        if (r?.status === 'draft') return void w.runs.discardDraft(runId);
        if (!r || !beforeApproval(r) || !w.runs.stop) throw new Error('not_draft');
        await w.runs.stop(runId);
      },
      ...(w.runs.createAmend ? {
        amend: (originals, said, named) => {
          if (w.setupMissing()) return { setup: true as const };
          const open = w.runs.sayAmend?.(originals, said, named);
          return open ? { runId: open.id, open: true as const } : { runId: w.runs.createAmend!(originals, said, named).id };
        },
        ...(w.runs.sayAmendCard ? {
          openAmends: () => w.runs.list().filter((r) => r.amend && r.status === 'draft' && !w.runs.batchWaiting?.(r)).map((r) => ({ runId: r.id, counterpartyId: r.counterparty.id, ...(r.starting ? { pressed: true as const } : {}) })),
          amendSay: (runId: string, said: AmendSaid) => {
            const was = w.runs.list().find((r) => r.id === runId)!.amend!;
            return amendCardMoved(was, w.runs.sayAmendCard!(runId, said).amend!);
          },
        } : {}),
        ...(w.amendReady ? { amendReady: w.amendReady } : {}),
        vatDefault: () => w.runs.vatDefault?.() ?? 'separate',
      } : {}),
      ...(w.runs.createCertDraft ? {
        openCerts: () => w.runs.list().flatMap((r) => (r.cert && r.status === 'draft' ? [{ runId: r.id, doc: r.cert.code }] : [])),
        cert: (doc: string, purpose: string | null, said: string) => {
          const def = certDocOf(doc);
          if (!def) return { none: true as const };
          if (needsPersonalLogin(def, w.runs.soleProprietor?.() === true)) return { personalLogin: true as const };
          if (w.runs.certOffered?.(def.code) === false) return { none: true as const };
          if (w.setupMissing()) return { setup: true as const };
          if (w.runs.list().some((r) => r.cert?.code === def.code && isBusy(r))) return { busy: 'running' as const };
          const run = w.runs.createCertDraft!(def.code, certInputsFor(def, purpose ?? '', kstToday(w.now?.() ?? Date.now()), `${doc} ${said}`));
          w.onCreated(run);
          return { runId: run.id };
        },
      } : {}),
    },
    issued: async (counterpartyId) => {
      const [got, outside] = await Promise.all([
        w.rpc('db.query.runs.issued', counterpartyId === undefined ? {} : { counterpartyId }) as Promise<{ rows?: unknown; complete?: unknown } | null>,
        w.outsideSales(counterpartyId),
      ]);
      const rows: IssuedList = [...issuedRows(got?.rows), ...outside.rows.map(outsideRow)];
      return got?.complete === false || !outside.complete ? Object.assign(rows, { complete: false as const }) : rows;
    },
    receivables: w.receivables,
    payables: w.payables,
    invoices: w.invoices,
    cashFlow: w.cashFlow,
    vat: w.vat,
    counterparties: () => w.runs.counterparties.map((c) => ({ id: c.id, name: c.name, item: c.item.trim() ? c.item : null, bizNo: c.bizNo, remark: c.remark || null, email: c.email || null, phone: c.phone || null, state: bizState(c.status), checkedOn: c.checkedOn || null })),
    ...(w.setRemarks ? { setRemarks: w.setRemarks } : {}),
    ...(w.checkBiz ? { checkBiz: w.checkBiz } : {}),
    ...(w.documents ? { documents: w.documents } : {}),
    ...(w.report ? { report: w.report } : {}),
    ...(w.reportPdf ? { reportPdf: w.reportPdf } : {}),
    ...(w.bizStatus ? { bizStatus: w.bizStatus } : {}),
    ...(w.myBusiness ? { myBusiness: w.myBusiness } : {}),
    ...(w.setting ? { setting: w.setting } : {}),
    ...(w.reportSync ? { reportSync: w.reportSync } : {}),
    ...(w.lockAfterTurn ? { lockAfterTurn: w.lockAfterTurn } : {}),
    ...(w.again ? { again: w.again } : {}),
    ...(w.redraft ? { retry: (runId: string) => retry(w, runId) } : {}),
    ...(w.promise ? { promise: w.promise } : {}),
    ...(w.depositMatch ? { depositMatch: w.depositMatch } : {}),
    ...(w.authChoices ? { authChoices: w.authChoices } : {}),
    ...(w.canPair ? { canPair: w.canPair } : {}),
    ...(w.canChangePin ? { canChangePin: w.canChangePin } : {}),
    ...(w.bank ? { bank: w.bank } : {}),
    today: () => kstToday(w.now?.() ?? Date.now()),
    onProgress: (phase) => w.onProgress(phase),
    ...(w.now ? { now: w.now } : {}),
  };
}
