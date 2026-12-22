import { isIsoDay, type AmendCard, type Vat } from '@sax/chat-core';
import type { DraftExtraValues } from './agent-chat.ts';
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
}

export interface ResumeWork {
  items: ResumeItem[];
  approved: ResumeApproved[];
}

interface ResumePort {
  save(value: string | null): Promise<unknown>;
  take(): Promise<unknown>;
}

const running = (r: RunView) => ['preparing', 'turn', 'waiting', 'issuing'].includes(r.status);

export function pendingWork(list: RunView[], batchWaiting: (r: RunView) => boolean, book: (counterpartyId: string) => Pick<Counterparty, 'email' | 'remark'> | undefined): ResumeWork {
  const mine = list.filter((r) => !r.rehearsal && !r.cert);
  const next = mine.some(running) ? undefined : mine.find((r) => r.status === 'draft' && r.starting && !r.batch);
  const itemOf = (r: RunView): ResumeItem => ({
    from: r.id,
    madeAt: r.madeAt,
    ...(r.status === 'draft' && r !== next && !batchWaiting(r) ? { draft: true } : {}),
    ...(r.amend ? { amend: r.amend } : {}),
    counterpartyId: r.counterparty.id,
    amount: r.amount,
    vat: r.vatGuessed ? null : r.vat,
    item: r.itemGuessed ? null : r.item,
    ...draftExtraOf(r),
    ...(r.email.value !== (book(r.counterparty.id)?.email ?? '') ? { email: r.email.value } : {}),
    ...((r.remark ?? '') !== (book(r.counterparty.id)?.remark ?? '') ? { remark: r.remark ?? '' } : {}),
    ...(r.batch ? { batch: r.batch.id, index: r.batch.index } : {}),
  });
  const items = mine.filter((r) => (running(r) && !maybeIssued(r)) || (r.status === 'draft' && !r.batch?.skipped && !r.batch?.halted)).map(itemOf);
  const approved = mine
    .filter((r) => running(r) && maybeIssued(r))
    .map((r) => ({ from: r.id, name: r.counterparty.name, total: r.total, handed: r.handUnchecked === true, item: itemOf(r) }));
  return { items, approved };
}

export function resumePlan(work: ResumeWork, past: readonly Pick<PastRun, 'runId' | 'kind'>[]): { items: ResumeItem[]; unsure: ResumeApproved[] } {
  const kind = new Map(past.map((p) => [p.runId, p.kind]));
  const sent = (id: string) => kind.get(id) === 'issued' || kind.get(id) === 'unsure';
  const unsent = (a: ResumeApproved) => a.handed === false && kind.has(a.from) && !sent(a.from);
  return {
    items: [...work.items.filter((it) => !sent(it.from)), ...work.approved.flatMap((a) => (a.item && unsent(a) ? [a.item] : []))],
    unsure: work.approved.filter((a) => !unsent(a) && kind.get(a.from) !== 'issued'),
  };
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
const approvedOk = (x: unknown): x is ResumeApproved => {
  const o = x as Partial<ResumeApproved> | null;
  return !!o && typeof o.from === 'string' && typeof o.name === 'string' && Number.isSafeInteger(o.total) && (o.item === undefined || itemOk(o.item));
};

export class RunResumeStore {
  private readonly port: ResumePort;
  private last = '';
  private chain: Promise<void> = Promise.resolve();
  constructor(port: ResumePort) {
    this.port = port;
  }

  save(work: ResumeWork, now: number): Promise<void> {
    const same = work.items.length || work.approved.length ? JSON.stringify(work) : '';
    if (same === this.last) return this.chain;
    this.last = same;
    const body = same ? JSON.stringify({ v: 2, at: now, ...work }) : '';
    this.chain = this.chain
      .then(() => this.port.save(body || null))
      .then(
        () => undefined,
        async () => {
          this.last = '';
          await this.port.save(null).catch(() => {});
        },
      );
    return this.chain;
  }

  async take(now: number): Promise<ResumeWork> {
    await this.chain;
    const raw = await this.port.take().catch(() => null);
    this.last = '';
    const empty = { items: [], approved: [] };
    if (typeof raw !== 'string') return empty;
    let f: { v?: unknown; at?: unknown; items?: unknown; approved?: unknown };
    try {
      f = JSON.parse(raw) as typeof f;
    } catch {
      return empty;
    }
    const at = f?.at;
    if (f?.v !== 2 || typeof at !== 'number' || now - at > KEEP_MS || now < at) return empty;
    const aged = (it: ResumeItem): ResumeItem => ({ ...it, madeAt: it.madeAt ?? at, ...(now - at > CONTINUE_MS ? { draft: true } : {}) });
    return {
      items: (Array.isArray(f.items) ? f.items.filter(itemOk) : []).map(aged).filter((it) => now - it.madeAt <= KEEP_MS),
      approved: (Array.isArray(f.approved) ? f.approved.filter(approvedOk) : []).map((a) => ({ ...a, ...(a.item ? { item: aged(a.item) } : {}) })),
    };
  }
}
