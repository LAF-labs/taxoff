import { certDocByCode, isIsoDay, type AmendCard, type CertCode, type Vat } from '@sax/chat-core';
import type { DraftExtraValues } from './agent-chat.ts';
import { issueUnsure, type IssueCheckState } from './issue-check.ts';
import type { PhoneRun } from './phone-issue.ts';
import type { PastRun } from './run-history.ts';
import { draftExtraOf, maybeIssued, type Counterparty, type RunView } from './shell-model.ts';

const CONTINUE_MS = 6 * 3_600_000;
const KEEP_MS = 3 * 24 * 3_600_000;

export interface ResumeItem extends DraftExtraValues {
  from: string;
  madeAt: number;
  draft?: true;
  amend?: AmendCard;
  counterpartyId: string;
  amount: number;
  vat: Vat | null;
  item: string | null;
  email?: string;
  remark?: string;
  batch?: string;
  index?: number;
}

interface ResumeApproved {
  from: string;
  name: string;
  total: number;
  handed: boolean;
  item?: ResumeItem;
  writeDate?: string;
  at?: number;
  check?: IssueCheckState;
}

export interface UnsureRun extends ResumeApproved {
  state: 'unsure' | 'committed' | 'not_committed';
  approvalNo: string | null;
}

/** 신청이 나갔을 수 있는데 아직 PDF를 못 받은 홈택스 증명서. 다시 켜면 새로 신청하지 않고 찾아 받는다(ADR-104). */
export interface ResumeCert {
  from: string;
  madeAt: number;
  code: CertCode;
  inputs: Record<string, string>;
}

export interface ResumeWork {
  items: ResumeItem[];
  approved: ResumeApproved[];
  certs: ResumeCert[];
  phone?: PhoneRun[];
}

interface ResumePort {
  save(value: string | null): Promise<unknown>;
  load(): Promise<unknown>;
}

const running = (r: RunView) => ['preparing', 'turn', 'waiting', 'issuing'].includes(r.status);
const going = (r: RunView) => running(r) && (maybeIssued(r) || !(r.replaced || r.stopAsked));
const waitsMaintenance = (r: RunView) => r.status === 'attention' && !!r.maintenance?.until && !r.restartedAs && !r.inDoubt && !r.batch;

/** 멈춘 뒤 같은 거래처, 금액, 품목, 작성일로 새로 부탁한 건. 앞 건까지 되살리면 두 번 발급할 수 있다 */
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const ordered = (x: RunView, was: RunView) =>
  x.madeAt > (was.endedAt ?? Infinity) && !(x.batch && x.batch.id === was.batch?.id) && (x.status !== 'stopped' || maybeIssued(x)) && x.counterparty.id === was.counterparty.id && x.total === was.total && x.item === was.item && x.writeDate === was.writeDate && same(x.amend?.originals, was.amend?.originals);

export function pendingWork(
  list: RunView[],
  batchWaiting: (r: RunView) => boolean,
  book: (counterpartyId: string) => Pick<Counterparty, 'email' | 'remark'> | undefined,
  followed: (r: RunView) => boolean = () => false,
): ResumeWork {
  const mine = list.filter((r) => !r.rehearsal && !r.cert);
  const failed = (r: RunView) => (waitsMaintenance(r) || (r.status === 'attention' && r.redo === true && !r.inDoubt)) && !followed(r) && !mine.some((x) => ordered(x, r));
  const next = mine.some(going) ? undefined : (mine.find((r) => r.status === 'draft' && r.starting && !r.batch) ?? mine.find((r) => waitsMaintenance(r) && failed(r)));
  const halted = new Set(mine.filter((r) => running(r) && !going(r)).flatMap((r) => (r.batch ? [r.batch.id] : [])));
  const queued = (r: RunView) => batchWaiting(r) && !halted.has(r.batch!.id);
  const itemOf = (r: RunView): ResumeItem => ({
    from: r.id,
    madeAt: r.madeAt,
    ...((r.status === 'draft' || failed(r)) && r !== next && !queued(r) ? { draft: true } : {}),
    ...(r.amend ? { amend: r.amend } : {}),
    counterpartyId: r.counterparty.id,
    amount: r.amount,
    vat: r.vatGuessed ? null : r.vat,
    item: r.itemGuessed ? null : r.item,
    ...draftExtraOf(r),
    ...(r.email.value !== (book(r.counterparty.id)?.email ?? '') ? { email: r.email.value } : {}),
    ...((r.remark ?? '') !== (book(r.counterparty.id)?.remark ?? '') ? { remark: r.remark ?? '' } : {}),
    ...(r.batch && !r.batch.skipped && !r.batch.halted && !halted.has(r.batch.id) && !failed(r) ? { batch: r.batch.id, index: r.batch.index } : {}),
  });
  const items = mine.filter((r) => !r.replaced && ((going(r) && !maybeIssued(r)) || failed(r) || r.status === 'draft')).map(itemOf);
  const approved = mine
    .filter((r) => (running(r) && maybeIssued(r)) || issueUnsure(r))
    .map((r) => ({ from: r.id, name: r.counterparty.name, total: r.total, handed: r.handUnchecked === true, item: { ...itemOf(r), vat: r.vat, item: r.item, email: r.email.value, remark: r.remark ?? '' }, writeDate: r.writeDate, ...(r.endedAt !== undefined ? { at: r.endedAt } : {}), ...(r.check ? { check: r.check } : {}) }));
  const certs = list
    .filter((r) => r.cert && !r.rehearsal && !followed(r))
    .filter((r) => (running(r) || r.status === 'draft' ? maybeIssued(r) || r.stopsNow || r.checkOnly : r.checkOnly !== 'restart' && r.certEnd?.kind === 'missing' && r.endCode !== 'cert.not_applied'))
    .map((r) => ({ from: r.id, madeAt: r.madeAt, code: r.cert!.code, inputs: { ...r.cert!.inputs } }));
  return { items, approved, certs };
}

export function resumePlan(work: Pick<ResumeWork, 'items' | 'approved'>, past: readonly Pick<PastRun, 'runId' | 'kind' | 'approvalNo' | 'closed'>[]): { items: ResumeItem[]; unsure: UnsureRun[] } {
  const row = new Map(past.map((p) => [p.runId, p]));
  const sent = (id: string) => row.get(id)?.kind === 'issued' || row.get(id)?.kind === 'unsure';
  const unsent = (a: ResumeApproved) => row.has(a.from) && !sent(a.from) && (a.handed === false || row.get(a.from)!.closed === true);
  const again = (a: ResumeApproved) => !!a.item && !a.check && unsent(a);
  const unsure = work.approved.filter((a) => !again(a)).map((a): UnsureRun => {
    const p = row.get(a.from);
    return { ...a, state: p?.kind === 'issued' && p.approvalNo ? 'committed' : unsent(a) ? 'not_committed' : 'unsure', approvalNo: p?.approvalNo ?? null };
  });
  const open = unsure.some((a) => a.state === 'unsure');
  const items = [...work.items.filter((it) => !sent(it.from)), ...work.approved.filter(again).map((a) => a.item!)];
  return { items: open ? items.map((it): ResumeItem => ({ ...it, draft: true })) : items, unsure };
}

const itemOk = (x: unknown): x is ResumeItem => {
  const o = x as Partial<ResumeItem> | null;
  return (
    !!o &&
    typeof o.from === 'string' &&
    typeof o.counterpartyId === 'string' &&
    (o.amend !== undefined ? Array.isArray(o.amend?.originals) && o.amend.originals.length > 0 : Number.isSafeInteger(o.amount) && o.amount! > 0) &&
    (o.vat === null || o.vat === 'separate' || o.vat === 'included') &&
    (o.item === null || typeof o.item === 'string') &&
    (o.email === undefined || typeof o.email === 'string') &&
    (o.remark === undefined || typeof o.remark === 'string') &&
    (o.writeDate === undefined || (typeof o.writeDate === 'string' && isIsoDay(o.writeDate))) &&
    (o.quantity === undefined || (Number.isSafeInteger(o.quantity) && o.quantity! > 0)) &&
    (o.unitPrice === undefined || (Number.isSafeInteger(o.unitPrice) && o.unitPrice! > 0)) &&
    (o.batch === undefined || typeof o.batch === 'string') &&
    (o.index === undefined || Number.isSafeInteger(o.index))
  );
};
const checkOk = (c: Partial<IssueCheckState> | null): boolean => !!c && Number.isSafeInteger(c.tries) && Number.isSafeInteger(c.until);
const approvedOk = (x: unknown): x is ResumeApproved => {
  const o = x as Partial<ResumeApproved> | null;
  return (
    !!o &&
    typeof o.from === 'string' &&
    typeof o.name === 'string' &&
    Number.isSafeInteger(o.total) &&
    (o.item === undefined || itemOk(o.item)) &&
    (o.writeDate === undefined || (typeof o.writeDate === 'string' && isIsoDay(o.writeDate))) &&
    (o.at === undefined || Number.isSafeInteger(o.at)) &&
    (o.check === undefined || checkOk(o.check))
  );
};

const phoneOk = (x: unknown): x is PhoneRun => {
  const o = x as Partial<PhoneRun> | null;
  return !!o && [o.id, o.pairId, o.cmdId, o.runId].every((v) => typeof v === 'string') && (o.end === undefined || (o.end?.runId === o.runId && Number.isSafeInteger(o.end?.at)));
};

const certOk = (x: unknown): x is ResumeCert => {
  const o = x as Partial<ResumeCert> | null;
  return !!o && typeof o.from === 'string' && typeof o.code === 'string' && !!certDocByCode(o.code) && !!o.inputs && typeof o.inputs === 'object' && Object.values(o.inputs).every((v) => typeof v === 'string');
};

export class RunResumeStore {
  private readonly port: ResumePort;
  /** 저장된 글. 무엇이 남아 있는지 모르면 null이고, 다음에 꼭 다시 쓴다 */
  private last: string | null = '';
  private chain: Promise<void> = Promise.resolve();
  constructor(port: ResumePort) {
    this.port = port;
  }

  save(work: ResumeWork, now: number): Promise<void> {
    const same = work.items.length || work.approved.length || work.certs.length || work.phone?.length ? JSON.stringify(work) : '';
    if (same === this.last) return this.chain;
    this.last = same;
    const body = same ? JSON.stringify({ v: 2, at: now, ...work }) : '';
    this.chain = this.chain
      .then(() => this.port.save(body || null))
      .then(
        () => undefined,
        async () => {
          this.last = null;
          await this.port.save(null).catch(() => {});
        },
      );
    return this.chain;
  }

  /** 읽은 기록은 되살린 카드를 다음에 저장할 때까지 그대로 둔다. 그 사이에 꺼져도 카드를 잃지 않는다 */
  async load(now: number): Promise<ResumeWork> {
    await this.chain;
    const raw = await this.port.load().catch(() => null);
    this.last = typeof raw === 'string' ? null : '';
    const empty: ResumeWork = { items: [], approved: [], certs: [] };
    if (typeof raw !== 'string') return empty;
    let f: { v?: unknown; at?: unknown; items?: unknown; approved?: unknown; certs?: unknown; phone?: unknown };
    try {
      f = JSON.parse(raw) as typeof f;
    } catch {
      return empty;
    }
    const at = f?.at;
    if (f?.v !== 2 || typeof at !== 'number' || now - at > KEEP_MS) return empty;
    const aged = (it: ResumeItem): ResumeItem => ({ ...it, madeAt: it.madeAt ?? at, ...(now < at || now - at > CONTINUE_MS ? { draft: true } : {}) });
    const phone = Array.isArray(f.phone) ? f.phone.filter(phoneOk).filter((x) => !x.end || now - x.end.at <= KEEP_MS) : [];
    return {
      items: (Array.isArray(f.items) ? f.items.filter(itemOk) : []).map(aged).filter((it) => now - it.madeAt <= KEEP_MS),
      approved: (Array.isArray(f.approved) ? f.approved.filter(approvedOk) : []).map((a) => ({ ...a, at: a.at ?? at, ...(a.item ? { item: aged(a.item) } : {}) })),
      certs: (Array.isArray(f.certs) ? f.certs.filter(certOk) : []).map((c) => ({ ...c, madeAt: c.madeAt ?? at })).filter((c) => now - c.madeAt <= KEEP_MS),
      ...(phone.length ? { phone } : {}),
    };
  }
}
