import fs from 'node:fs/promises';
import type { AddressTurn } from '@sax/engine';
import { retryingOnWindows } from '@sax/platform';
import { certChoices, certDocByCode, certInputsFor, CERT_PERIOD_VALUE, CERT_PICK_KEYS, splitOf, type CertCode, type Vat } from '@sax/chat-core';
import { AMEND_PLAYBOOK, CERT_PLAYBOOK, checkIssueRequest, COUNTERPARTY_SAVE, ISSUE_PLAYBOOK, parseAmendInputs, parseCounterpartySave, parseVatDefault, ulid, VAT_DEFAULT_PLAYBOOK, type VatDefault, type CmdAckBody, type CmdRejectReason, type CmdRunBody, type PhoneAmendRequest, type PhoneCounterpartySave, type PhoneIssueRequest, type RunEventBody, type RunPhase } from '@sax/remote';
import { kstToday } from './approval-gate.ts';
import { issueUnsure } from './issue-check.ts';
import type { RemoteFeature } from './remote-kill.ts';
import type { Counterparty, RunView } from './shell-model.ts';
import { ADDRESS_ASK } from './shell-runs.ts';

const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const APPROVAL_NO = /^[0-9-]{8,40}$/;
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const CMD_KEEP = 500;
const ENDS_KEEP = 50;
/** 연결 하나가 하루에 받아 주는 폰 명령(평소 쓰임보다 훨씬 높게). 넘으면 그날은 pc_busy. */
export const PHONE_CMDS_PER_DAY = 200;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseIssueInputs(inputs: unknown): PhoneIssueRequest | null {
  if (!isObj(inputs) || !isObj(inputs.counterpart) || !isObj(inputs.amounts) || !Array.isArray(inputs.items) || inputs.items.length !== 1 || !isObj(inputs.items[0])) return null;
  const allowed = new Set(['counterpart', 'amounts', 'items', 'issueDay']);
  if (Object.keys(inputs).some((k) => !allowed.has(k))) return null;
  const to = inputs.counterpart;
  const keys = Object.keys(to).sort().join();
  const byRef = keys === 'counterpartyRef' && typeof to.counterpartyRef === 'string';
  const byNo = keys === 'bizNo,name' && typeof to.bizNo === 'string' && typeof to.name === 'string';
  if (!byRef && !byNo) return null;
  const r = {
    ...(byRef ? { counterpartyRef: to.counterpartyRef } : { newCounterparty: { bizNo: to.bizNo, name: to.name } }),
    supply: inputs.amounts.supply,
    tax: inputs.amounts.tax,
    item: inputs.items[0].name,
    day: inputs.issueDay,
  };
  if (typeof r.item !== 'string' || typeof r.day !== 'string' || typeof r.supply !== 'number' || typeof r.tax !== 'number') return null;
  const req = r as PhoneIssueRequest;
  if (checkIssueRequest(req)) return null;
  const line = inputs.items[0];
  if (line.supply !== req.supply || line.tax !== req.tax) return null;
  return req;
}

/** 폰이 고른 증명서 값: 고를 수 있는 칸은 그 서류의 선택지 안, 나머지 칸은 PC가 정하는 값과 같아야 한다. */
export function certPhoneInputs(def: NonNullable<ReturnType<typeof certDocByCode>>, given: unknown, today: string): Record<string, string> | null {
  if (!isObj(given)) return null;
  const base = certInputsFor(def, '', today);
  const choices = certChoices(def);
  for (const [k, v] of Object.entries(given)) {
    if (typeof v !== 'string') return null;
    const pick = (CERT_PICK_KEYS as readonly string[]).includes(k) ? (choices[k as (typeof CERT_PICK_KEYS)[number]] ?? def.extraValues?.[k]) : undefined;
    const period = Object.hasOwn(base, k) ? CERT_PERIOD_VALUE[k] : undefined;
    if (pick ? !pick.includes(v) : period ? !period.test(v) : base[k] !== v) return null;
  }
  return { ...base, ...(given as Record<string, string>) };
}

export function phaseOf(r: RunView): RunPhase {
  if (r.status === 'done') return 'done';
  if (r.status === 'stopped' || r.discarded || (r.status === 'attention' && r.endedAt !== undefined)) return 'stopped';
  if (r.status === 'waiting') return 'approve';
  if (r.status === 'draft') return 'prepare';
  const i = r.steps.findIndex((s) => s.state === 'now' || s.state === 'attention');
  const at = i >= 0 ? i : Math.max(0, r.steps.filter((s) => s.state === 'done').length);
  return (['login', 'prepare', 'prepare', 'readback', 'approve', 'issue', 'verify', 'verify'] as const)[Math.min(at, 7)]!;
}

export function eventOf(r: RunView, runId: string, cmdId: string, at: number, approveCode?: string): RunEventBody {
  const phase = phaseOf(r);
  const turn = phase !== 'done' && phase !== 'stopped' && r.status === 'turn' && !!r.handoff;
  const ev: RunEventBody = { runId, cmdId, at, event: phase === 'done' || phase === 'stopped' ? 'end' : turn ? 'turn' : 'phase', phase, status: r.status };
  if (turn) ev.code = turnCode(r.handoff!, r);
  if (turn && r.handoff!.code === 'login.simple_sent' && r.simpleAuth) ev.deadline = r.simpleAuth.deadline;
  if (phase === 'verify' && Number.isSafeInteger(r.verifyAttempt) && r.verifyAttempt! >= 1) ev.attempt = Math.min(r.verifyAttempt!, 99);
  if (phase === 'done' && r.result && APPROVAL_NO.test(r.result.approvalNo) && Number.isSafeInteger(r.total) && (r.total >= 0 || !!r.amend)) {
    ev.result = { approvalNo: r.result.approvalNo, total: r.total, emailSent: r.result.mailTo !== '' };
    if (UUID4.test(r.result.docId)) ev.result.docId = r.result.docId;
  }
  if (phase === 'stopped' && r.inDoubt) {
    ev.code = 'in_doubt';
    if (r.check) ev.deadline = r.check.over ? Math.min(r.endedAt ?? at, at) : r.check.until;
  } else if (phase === 'stopped' && r.certEnd) ev.code = r.certEnd.kind === 'missing' && r.endCode !== 'cert.not_applied' ? 'in_doubt' : 'not_issued';
  else if (phase === 'stopped' && r.endCode === 'package.app_old' && !r.result) ev.code = 'app_old';
  else if (phase === 'stopped' && r.endCode && !r.result) ev.code = r.endCode;
  else if (phase === 'stopped' && (r.redo || r.handoffEnd || r.discarded) && !r.result) ev.code = 'not_issued';
  if (phase === 'approve' && approveCode) ev.code = approveCode;
  return ev;
}

const TURN_CODE = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+){1,3}$/;
/**
 * 간편인증 사장님의 홈택스 로그인 차례. 플레이북은 인증서 로그인 실패와 같은 코드(login.simple_auth)로 넘기지만 뜻이 다르다.
 * 폰은 이 코드로 인증서 실패 글 대신 "간편인증으로 홈택스에 로그인해 주세요"를 보인다(PC 카드와 같다).
 */
export const SIMPLE_USER_TURN = 'login.simple_user';
const SIMPLE_ASK_TURNS: ReadonlySet<string> = new Set(['login.simple_auth', 'login.simple_ask', SIMPLE_USER_TURN]);
const CERT_TURN: ReadonlySet<string> = new Set([...SIMPLE_ASK_TURNS, 'login.simple_sent']);
const SA_REQ = /^sa1:req:([a-z]{2,10})(?:-(s|k|l|sa|ka|la))?:(\d{8}):(01\d{8,9}):([^:]{1,20})$/;
export function parseSimpleAnswer(v: unknown): { op: 'request'; d: { provider: string; birth: string; phone: string; name: string; carrier?: string } } | { op: 'complete' } | null {
  if (v === 'sa1:done') return { op: 'complete' };
  const m = typeof v === 'string' ? SA_REQ.exec(v) : null;
  return m ? { op: 'request', d: { provider: m[1]!, birth: m[3]!, phone: m[4]!, name: m[5]!, ...(m[2] ? { carrier: m[2].toUpperCase() } : {}) } } : null;
}

export function parseAddressAnswer(v: unknown): { op: 'find'; search: string } | { op: 'pick'; row: number; detail: string } | { op: 'stop' } | null {
  if (v === 'ad1:stop') return { op: 'stop' };
  const m = typeof v === 'string' ? /^ad1:(?:find:(.+)|pick:(\d{1,2}):(.*))$/u.exec(v) : null;
  if (!m) return null;
  return m[1] === undefined ? { op: 'pick', row: Number(m[2]), detail: m[3]! } : { op: 'find', search: m[1] };
}

function turnCode(h: NonNullable<RunView['handoff']>, r?: RunView): string {
  if (h.code === 'login.simple_sent' && r?.simpleAuth && /^[a-z]{2,10}$/.test(r.simpleAuth.provider)) return `login.simple_sent.${r.simpleAuth.provider}`;
  if (h.code === 'login.simple_auth' && h.simpleUser) return SIMPLE_USER_TURN;
  if (h.code && TURN_CODE.test(h.code) && h.code.length <= 40) return h.code;
  return `turn.${h.kind ?? 'other'}`;
}

export class CmdLog {
  #file: string;
  #rows: Promise<Array<{ cmdId: string; runId: string; at: number }>> | null = null;
  #write: Promise<void> = Promise.resolve();
  constructor(file: string) {
    this.#file = file;
  }
  #load(): Promise<Array<{ cmdId: string; runId: string; at: number }>> {
    this.#rows ??= this.#read().catch((e: unknown) => {
      this.#rows = null;
      throw e;
    });
    return this.#rows;
  }
  async #read(): Promise<Array<{ cmdId: string; runId: string; at: number }>> {
    let text: string;
    try {
      text = await fs.readFile(this.#file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
    let cmds: unknown;
    try {
      cmds = (JSON.parse(text) as { cmds?: unknown }).cmds;
    } catch {
      cmds = null;
    }
    if (!Array.isArray(cmds)) {
      await fs.rename(this.#file, `${this.#file}.corrupt`);
      throw new Error('cmd_log.corrupt');
    }
    return cmds.filter((x): x is { cmdId: string; runId: string; at: number } => isObj(x) && typeof x.cmdId === 'string' && ULID.test(x.cmdId) && typeof x.runId === 'string' && ULID.test(x.runId) && Number.isSafeInteger(x.at));
  }
  async get(cmdId: string): Promise<string | null> {
    return (await this.#load()).find((x) => x.cmdId === cmdId)?.runId ?? null;
  }
  async put(cmdId: string, runId: string, at: number): Promise<void> {
    const run = async () => {
      const next = [...(await this.#load()), { cmdId, runId, at }].slice(-CMD_KEEP);
      const tmp = `${this.#file}.tmp`;
      await fs.writeFile(tmp, JSON.stringify({ v: 1, cmds: next }), { mode: 0o600 });
      await retryingOnWindows(() => fs.rename(tmp, this.#file));
      this.#rows = Promise.resolve(next);
    };
    this.#write = this.#write.then(run, run);
    await this.#write;
  }
}

export interface CmdResumeBody {
  runId: string;
}

export interface PhoneIssuePorts {
  counterparty: (ref: string) => Counterparty | null;
  /** 폰이 보낸 거래처 넣기, 고치기(ADR-066). 저장한 거래처 ID, 고칠 거래처가 없으면 'unknown', 값이 맞지 않으면 'invalid'. */
  putCounterparty?: (s: PhoneCounterpartySave, o: { blanksOnly: boolean }) => Promise<string | 'unknown' | 'invalid'>;
  createDraft: (cp: Counterparty, amount: number, vat: Vat, item: string) => RunView;
  /** 폰에서 바꾼 금액 부가세 기본값(prefs.v1). 저장한 뒤 바뀐 사본이 폰에 간다. */
  setVatDefault?: (vat: VatDefault) => Promise<void>;
  /** 폰이 고른 수정세금계산서(ADR-058 결정 8): 승인번호로 당초분을 찾아 사유와 값을 채운 수정 카드를 만든다. 당초분이 없으면 null. */
  createAmend?: (r: PhoneAmendRequest) => Promise<RunView | null>;
  createCert?: (code: CertCode, inputs: Record<string, string>) => RunView;
  certOffered?: (code: CertCode) => boolean;
  prepare: (id: string) => Promise<unknown>;
  anyActive: () => boolean;
  retryCert?: (id: string) => Promise<unknown>;
  checkIssue?: (id: string) => void;
  simpleAuth?: (id: string, op: 'request' | 'complete', d?: { provider: string; name: string; birth: string; phone: string; carrier?: string }) => Promise<unknown>;
  address?: {
    read: (id: string) => Promise<AddressTurn | null>;
    find: (id: string, search: string) => Promise<AddressTurn | null>;
    pick: (id: string, road: string, detail: string) => Promise<unknown>;
    stop: (id: string) => Promise<unknown>;
  };
  /** 서명 정책 킬스위치(D08 §9.8). secret_relay가 꺼지면 폰에 간편인증 정보를 묻지도 받지도 않는다. */
  allows?: (f: RemoteFeature) => boolean;
  get: (id: string) => RunView | undefined;
  onDraft?: (run: RunView) => void;
  held?: (run: RunView) => void;
  keyHolder?: (pairId: string) => boolean;
  cmds: Pick<CmdLog, 'get' | 'put'>;
  approver?: (pairId: string) => boolean;
  approveCode?: (shellRunId: string) => string | undefined;
  now?: () => number;
  log?: (name: string, data?: Record<string, string | number | boolean>) => void;
  wake?: (pairId: string, kind: 'update') => unknown;
  changed?: () => void;
}

export function wakeWorthy(ev: RunEventBody): boolean {
  if (ev.event === 'end') return ev.code !== 'in_doubt';
  if (ev.event === 'turn') return true;
  return ev.phase === 'approve' && typeof ev.code === 'string' && ev.code.startsWith('pc_');
}

export interface PhoneSink {
  send(type: 'cmd.ack', body: CmdAckBody): unknown;
  send(type: 'run.event', body: RunEventBody): unknown;
}

export interface PhoneRun {
  id: string;
  pairId: string;
  cmdId: string;
  runId: string;
  fromPc?: boolean;
  end?: RunEventBody;
}

interface Tracked extends Omit<PhoneRun, 'id'> {
  last: string;
  simpleReq?: string;
  address?: { reqId: string; rows: string[] };
  rev: number;
  deniedByPhone?: boolean;
  /** 끝(완료·멈춤)을 이미 알렸다. 뒤이어 오는 메일 결과로는 다시 깨우지 않는다. */
  doneTold?: boolean;
}

export class PhoneIssue {
  #o: PhoneIssuePorts;
  #sinks = new Map<string, PhoneSink>();
  #pickers = new Set<string>();
  #runs = new Map<string, Tracked>();
  #queue: Promise<void> = Promise.resolve();
  #today = new Map<string, { day: string; n: number }>();
  constructor(o: PhoneIssuePorts) {
    this.#o = o;
  }
  #now(): number {
    return (this.#o.now ?? Date.now)();
  }
  #log(result: string): void {
    this.#o.log?.('main.phone_issue', { result });
  }
  #usedToday(pairId: string): number {
    const u = this.#today.get(pairId);
    return u?.day === kstToday(this.#now()) ? u.n : 0;
  }

  attach(pairId: string, sink: PhoneSink, can: { address?: boolean } = {}): void {
    this.#sinks.set(pairId, sink);
    if (can.address) this.#pickers.add(pairId);
    else this.#pickers.delete(pairId);
    for (const [id, t] of this.#runs) {
      if (t.pairId !== pairId) continue;
      const r = this.#o.get(id);
      if (r) this.#emit(r, t, true);
      else if (t.end) this.#sendEnd(id, t);
    }
  }
  detach(pairId: string, sink: PhoneSink): void {
    if (this.#sinks.get(pairId) === sink) this.#sinks.delete(pairId);
  }

  saved(): PhoneRun[] {
    const all = [...this.#runs].map(([id, t]): PhoneRun => ({ id, pairId: t.pairId, cmdId: t.cmdId, runId: t.runId, ...(t.fromPc ? { fromPc: true } : {}), ...(t.end ? { end: t.end } : {}) }));
    return [...all.filter((x) => !x.end), ...all.filter((x) => x.end).slice(-ENDS_KEEP)];
  }

  restore(list: PhoneRun[]): void {
    for (const { id, ...x } of list) {
      if (this.#runs.has(id)) continue;
      const t: Tracked = { ...x, last: '', rev: Math.floor(this.#now() / 1000), ...(x.end && x.end.code !== 'in_doubt' ? { doneTold: true } : {}) };
      this.#runs.set(id, t);
    }
  }

  dropGone(): void {
    for (const [id, t] of this.#runs) {
      if (this.#o.get(id)) continue;
      if (t.end) this.#sendEnd(id, t);
      else this.#runs.delete(id);
    }
    this.#o.changed?.();
  }

  #track(id: string, t: Tracked): void {
    this.#runs.set(id, t);
    this.#o.changed?.();
  }

  #sendEnd(id: string, t: Tracked): void {
    const sink = this.#sinks.get(t.pairId);
    if (!sink) return;
    try {
      sink.send('run.event', { ...t.end!, at: this.#now(), rev: ++t.rev });
    } catch {
      return this.#log('event_send_failed');
    }
    this.#runs.delete(id);
    this.#o.changed?.();
  }

  update(r: RunView): void {
    const t = this.#runs.get(r.id);
    if (t && !((r.replaced || r.restarting) && phaseOf(r) === 'stopped')) this.#emit(r, t, false);
  }

  relink(from: string, to: string): void {
    const t = this.#runs.get(from);
    if (!t) return;
    this.#runs.delete(from);
    t.doneTold = false;
    this.#track(to, t);
    const r = this.#o.get(to);
    if (r) this.#emit(r, t, false);
  }

  trackedOf(shellRunId: string): { pairId: string; runId: string } | null {
    const t = this.#runs.get(shellRunId);
    return t ? { pairId: t.pairId, runId: t.runId } : null;
  }

  adopt(shellRunId: string, pairId: string): { pairId: string; runId: string } {
    const t: Tracked = { pairId, cmdId: ulid(this.#now()), runId: ulid(this.#now()), last: '', rev: 0, fromPc: true };
    this.#track(shellRunId, t);
    return { pairId, runId: t.runId };
  }

  release(shellRunId: string): void {
    if (this.#runs.get(shellRunId)?.fromPc) this.#runs.delete(shellRunId);
  }

  deniedByPhone(shellRunId: string): void {
    const t = this.#runs.get(shellRunId);
    if (t) t.deniedByPhone = true;
  }

  poke(shellRunId: string): void {
    const t = this.#runs.get(shellRunId);
    const r = t && this.#o.get(shellRunId);
    if (t && r) this.#emit(r, t, false);
  }

  #emit(r: RunView, t: Tracked, force: boolean): void {
    const ev = eventOf(r, t.runId, t.cmdId, this.#now(), this.#o.approveCode?.(r.id));
    if (r.checkOnly && ev.event !== 'end') return;
    const key = `${ev.event}:${ev.phase}:${ev.attempt ?? ''}:${ev.result ? `r${ev.result.emailSent ?? ''}` : ''}:${ev.phase === 'approve' || ev.event !== 'phase' ? (ev.code ?? '') : ''}:${ev.event === 'end' ? (ev.deadline ?? '') : ''}`;
    const settled = ev.event === 'end' && ev.code !== 'in_doubt';
    if (!force && key === t.last) return;
    t.last = key;
    t.end = settled || r.certEnd ? ev : undefined;
    if (t.end) this.#o.changed?.();
    const sink = this.#sinks.get(t.pairId);
    if (!sink) {
      if (!force && (wakeWorthy(ev) || r.certEnd) && !(t.deniedByPhone && ev.event === 'end') && !t.doneTold) this.#o.wake?.(t.pairId, 'update');
      if (settled) t.doneTold = true;
      return;
    }
    ev.rev = ++t.rev;
    try {
      sink.send('run.event', ev);
      if (ev.event === 'turn' && SIMPLE_ASK_TURNS.has(ev.code ?? '') && this.#relaysHuman()) {
        t.simpleReq ??= ulid(this.#now());
        (sink.send as unknown as (ty: string, b: object) => unknown)('human.request', { runId: t.runId, stepId: 's7e', reqId: t.simpleReq, kind: 'manual', prompt: 'simple_auth', ttl: 600 });
      }
      if (ev.event === 'turn' && ev.code === ADDRESS_ASK) void this.#askAddress(r.id, t);
    } catch {
      this.#log('event_send_failed');
      return;
    }
    if (settled) t.doneTold = true;
    if (!settled || r.settling) return;
    this.#runs.delete(r.id);
    this.#o.changed?.();
  }

  async resume(pairId: string, sink: PhoneSink, body: CmdResumeBody): Promise<boolean> {
    const at = [...this.#runs].find(([, t]) => t.pairId === pairId && t.runId === body?.runId);
    if (!at) return (this.#log('resume_unknown'), false);
    const [id, t] = at;
    const r = this.#o.get(id);
    const ok = !!r && !!this.#o.retryCert && r.status === 'turn' && CERT_TURN.has(r.handoff?.code ?? '') && !r.handoff!.afterGate;
    if (ok) {
      try {
        await this.#o.retryCert!(id);
        this.#log('resume_cert');
        return true;
      } catch {
        // 다시 시도하지 못했다: 지금 상태를 다시 보낸다
      }
    }
    if (r && issueUnsure(r) && r.check?.over && this.#o.checkIssue) {
      this.#log('resume_check');
      this.#sinks.set(pairId, sink);
      this.#o.checkIssue(id);
      return true;
    }
    this.#log('resume_refused');
    this.#sinks.set(pairId, sink);
    if (r) this.#emit(r, t, true);
    return false;
  }

  async #askAddress(id: string, t: Tracked, turn?: AddressTurn | null): Promise<void> {
    if (!this.#o.address || !this.#pickers.has(t.pairId)) return;
    try {
      const a = turn ?? (await this.#o.address.read(id));
      if (!a) return;
      if (turn || !t.address || t.address.rows.join('\n') !== a.rows.join('\n')) t.address = { reqId: ulid(this.#now()), rows: a.rows };
      const address = { search: a.search, rows: a.rows, detail: a.detail, ...(a.road ? { road: a.road } : {}) };
      const sink = this.#sinks.get(t.pairId);
      if (!sink) return;
      (sink.send as unknown as (ty: string, b: object) => unknown).call(sink, 'human.request', { runId: t.runId, stepId: 's14h', reqId: t.address.reqId, kind: 'manual', prompt: 'address', ttl: 600, address });
    } catch {
      this.#log('address_send_failed');
    }
  }

  async #answerAddress(pairId: string, body: { runId?: unknown; reqId?: unknown }, a: NonNullable<ReturnType<typeof parseAddressAnswer>>): Promise<boolean> {
    const at = [...this.#runs].find(([, x]) => x.pairId === pairId && x.runId === body.runId && !!x.address);
    const r = at && this.#o.get(at[0]);
    if (!at || !this.#o.address || r?.status !== 'turn' || r.handoff?.code !== ADDRESS_ASK) return (this.#log('address_unknown'), false);
    const [id, t] = at;
    try {
      if (a.op === 'stop') await this.#o.address.stop(id);
      else if (a.op === 'find') await this.#askAddress(id, t, await this.#o.address.find(id, a.search));
      else {
        const road = t.address!.reqId === body.reqId ? t.address!.rows[a.row] : undefined;
        if (!road) throw new Error('address.not_listed');
        await this.#o.address.pick(id, road, a.detail);
      }
      this.#log(`address_${a.op}`);
      return true;
    } catch {
      this.#log('address_failed');
      await this.#askAddress(id, t);
      return false;
    }
  }

  #relaysHuman(): boolean {
    return !!this.#o.simpleAuth && this.#o.allows?.('secret_relay') !== false;
  }

  async human(pairId: string, sink: PhoneSink, body: { runId?: unknown; reqId?: unknown; value?: unknown }): Promise<boolean> {
    const address = parseAddressAnswer(body?.value);
    if (address) return this.#answerAddress(pairId, body, address);
    const at = [...this.#runs].find(([, x]) => x.pairId === pairId && x.runId === body?.runId && !!x.simpleReq && x.simpleReq === body?.reqId);
    if (!at || !this.#relaysHuman()) return (this.#log('human_unknown'), false);
    const [id, t] = at;
    const a = parseSimpleAnswer(body.value);
    const r = this.#o.get(id);
    if (a && r && r.status === 'turn' && CERT_TURN.has(r.handoff?.code ?? '')) {
      try {
        await this.#o.simpleAuth!(id, a.op, a.op === 'request' ? a.d : undefined);
        this.#log(a.op === 'request' ? 'simple_requested' : 'simple_completed');
        return true;
      } catch {
        // 아래에서 실패를 알린다
      }
    }
    this.#log('simple_failed');
    this.#sinks.set(pairId, sink);
    try {
      sink.send('run.event', { runId: t.runId, cmdId: t.cmdId, at: this.#now(), event: 'turn', phase: 'login', status: 'turn', code: 'login.simple_failed' });
    } catch {
      // 다음 세션에서 지금 상태를 다시 보낸다
    }
    const now = this.#o.get(id);
    if (now) this.#emit(now, t, true);
    return false;
  }

  async handle(pairId: string, sink: PhoneSink, body: CmdRunBody): Promise<CmdAckBody> {
    const turn = this.#queue.then(() => this.#decide(pairId, body));
    this.#queue = turn.then(
      () => undefined,
      () => undefined,
    );
    const ack = await turn;
    if (ack.state !== 'rejected') this.#today.set(pairId, { day: kstToday(this.#now()), n: this.#usedToday(pairId) + 1 });
    try {
      sink.send('cmd.ack', ack);
    } catch {
      this.#log('ack_send_failed');
    }
    this.#log(ack.state === 'rejected' ? ack.reason! : ack.state);
    return ack;
  }

  async #decide(pairId: string, body: CmdRunBody): Promise<CmdAckBody> {
    const reject = (reason: CmdRejectReason, runId?: string): CmdAckBody => ({ cmdId: body.cmdId, state: 'rejected', reason, ...(runId ? { runId } : {}) });
    if (this.#usedToday(pairId) >= PHONE_CMDS_PER_DAY) {
      this.#log('daily_cap');
      return reject('pc_busy');
    }
    if (body.playbookId === COUNTERPARTY_SAVE && this.#o.putCounterparty) return this.#save(pairId, body, reject);
    if (body.playbookId === VAT_DEFAULT_PLAYBOOK && this.#o.setVatDefault) {
      const vat = parseVatDefault(body.inputs);
      if (!vat) return reject('input_invalid');
      await this.#o.setVatDefault(vat);
      return { cmdId: body.cmdId, state: 'saved' };
    }
    if (body.playbookId === AMEND_PLAYBOOK && this.#o.createAmend) return this.#decideAmend(pairId, body, reject);
    if (CERT_PLAYBOOK.test(body.playbookId) && this.#o.createCert) return this.#decideCert(pairId, body, reject);
    if (body.playbookId !== ISSUE_PLAYBOOK) return reject('playbook_unavailable');
    const seen = await this.#o.cmds.get(body.cmdId);
    if (seen) return reject('duplicate', seen);
    const req = parseIssueInputs(body.inputs);
    const said = req && splitOf(req.supply, req.tax);
    if (!req || !said || req.day !== kstToday(this.#now())) return reject('input_invalid');
    let cp: Counterparty | null;
    if (req.newCounterparty) {
      if (!this.#o.putCounterparty) return reject('counterparty_unknown');
      const ref = await this.#o.putCounterparty({ bizNo: req.newCounterparty.bizNo, name: req.newCounterparty.name }, { blanksOnly: this.#o.keyHolder?.(pairId) !== true });
      if (ref === 'invalid') return reject('input_invalid');
      cp = ref === 'unknown' ? null : this.#o.counterparty(ref);
    } else cp = this.#o.counterparty(req.counterpartyRef!);
    if (!cp) return reject('counterparty_unknown');
    if (this.#o.anyActive()) return reject('pc_busy');
    const runId = ulid(this.#now());
    const draft = this.#o.createDraft(cp, said.amount, said.vat, req.item.trim());
    await this.#o.cmds.put(body.cmdId, runId, this.#now());
    return this.#start(pairId, body, runId, draft);
  }

  async #decideAmend(pairId: string, body: CmdRunBody, reject: (reason: CmdRejectReason, runId?: string) => CmdAckBody): Promise<CmdAckBody> {
    const seen = await this.#o.cmds.get(body.cmdId);
    if (seen) return reject('duplicate', seen);
    const req = parseAmendInputs(body.inputs);
    if (!req) return reject('input_invalid');
    if (this.#o.anyActive()) return reject('pc_busy');
    let draft: RunView | null;
    try {
      draft = await this.#o.createAmend!(req);
    } catch {
      return reject('input_invalid');
    }
    if (!draft) return reject('counterparty_unknown');
    const runId = ulid(this.#now());
    await this.#o.cmds.put(body.cmdId, runId, this.#now());
    return this.#start(pairId, body, runId, draft);
  }

  async #decideCert(pairId: string, body: CmdRunBody, reject: (reason: CmdRejectReason, runId?: string) => CmdAckBody): Promise<CmdAckBody> {
    const seen = await this.#o.cmds.get(body.cmdId);
    if (seen) return reject('duplicate', seen);
    const def = certDocByCode(body.playbookId);
    if (!def || def.personalLogin || this.#o.certOffered?.(def.code) === false) return reject('playbook_unavailable');
    const inputs = certPhoneInputs(def, body.inputs, kstToday(this.#now()));
    if (!inputs) return reject('input_invalid');
    if (this.#o.anyActive()) return reject('pc_busy');
    const runId = ulid(this.#now());
    const draft = this.#o.createCert!(def.code, inputs);
    await this.#o.cmds.put(body.cmdId, runId, this.#now());
    if (this.#o.keyHolder?.(pairId) !== true) return this.#hold(pairId, body, runId, draft);
    return this.#start(pairId, body, runId, draft);
  }

  #hold(pairId: string, body: CmdRunBody, runId: string, draft: RunView): CmdAckBody {
    this.#track(draft.id, { pairId, cmdId: body.cmdId, runId, last: '', rev: 0 });
    this.#o.onDraft?.(draft);
    this.#o.held?.(draft);
    return { cmdId: body.cmdId, state: 'pc_only', runId };
  }

  #start(pairId: string, body: CmdRunBody, runId: string, draft: RunView): CmdAckBody {
    const t: Tracked = { pairId, cmdId: body.cmdId, runId, last: '', rev: 0 };
    this.#track(draft.id, t);
    this.#o.onDraft?.(draft);
    setImmediate(() => {
      this.#o.prepare(draft.id).catch(() => {
        this.#log('prepare_blocked');
        const r = this.#o.get(draft.id);
        if (r) this.#emit(r, t, true);
      });
    });
    return { cmdId: body.cmdId, state: draft.cert || this.#o.approver?.(pairId) ? 'accepted' : 'pc_only', runId };
  }

  /** 거래처 넣기, 고치기. 같은 명령이 실시간과 큐로 두 번 와도 같은 거래처 ID를 돌려준다(등록번호로 찾는다). */
  async #save(pairId: string, body: CmdRunBody, reject: (reason: CmdRejectReason) => CmdAckBody): Promise<CmdAckBody> {
    const s = parseCounterpartySave(body.inputs);
    if (!s) return reject('input_invalid');
    // 이미 받은 고치기는 다시 적용하지 않는다: 늦게 온 큐 사본이 그 뒤의 고침을 되돌리지 않게.
    if (s.ref && (await this.#o.cmds.get(body.cmdId))) return { cmdId: body.cmdId, state: 'saved', ref: s.ref };
    const ref = await this.#o.putCounterparty!(s, { blanksOnly: this.#o.keyHolder?.(pairId) !== true });
    if (ref === 'invalid') return reject('input_invalid');
    if (ref === 'unknown') return reject('counterparty_unknown');
    if (s.ref) await this.#o.cmds.put(body.cmdId, ulid(this.#now()), this.#now());
    return { cmdId: body.cmdId, state: 'saved', ref };
  }
}
