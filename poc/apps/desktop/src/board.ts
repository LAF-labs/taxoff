
import { bigWon } from '@sax/remote';

export type BoardKind = 'invoice' | 'receipt' | 'accountant' | 'doc' | 'unpaid';
export const BOARD_KINDS: ReadonlyArray<{ kind: BoardKind; title: string }> = [
  { kind: 'invoice', title: '발급할 세금계산서' },
  { kind: 'receipt', title: '받아야 할 증빙' },
  { kind: 'accountant', title: '세무사에게 줄 것' },
  { kind: 'doc', title: '서류' },
];

type BoardTarget =
  | { to: 'doc'; id: string }
  | { to: 'again'; counterpartyId: string }
  | { to: 'view'; view: 'docs' | 'cps' | 'bundle' | 'card' | 'payroll' | 'bank'; filter?: string };

export interface BoardItem {
  id: string;
  kind: BoardKind;
  label: string;
  detail: string;
  due: string | null;
  tone: 'attention' | 'late' | null;
  target: BoardTarget;
  at?: string;
}

export interface BoardCard {
  kind: BoardKind;
  title: string;
  items: BoardItem[];
  due: string | null;
}

export interface Board {
  month: string;
  cards: BoardCard[];
  setup: BoardSetup[];
}
export interface BoardSetup {
  id: string;
  label: string;
  view: 'biz' | 'cps' | 'chrome' | 'security';
}

export interface IssuedInvoice {
  cpId: string;
  who: string;
  date: string;
  total: number;
  supply: number | null;
  item: string | null;
}
export interface PartnerSale {
  counterpartyId: string;
  recent: Array<{ day: string; total: number; supply: number | null; item: string | null }>;
}
export function issuedFromSales(sales: PartnerSale[], cps: Array<{ id: string; name: string }>): IssuedInvoice[] {
  const names = new Map(cps.map((c) => [c.id, c.name]));
  return sales.flatMap((s) => {
    const who = names.get(s.counterpartyId);
    return who ? s.recent.filter((r) => r.total > 0).map((r) => ({ cpId: s.counterpartyId, who, date: r.day, total: r.total, supply: r.supply, item: r.item })) : [];
  });
}

export function lastMonthIssued(issued: IssuedInvoice[], month: string): IssuedInvoice[] {
  const lastMonth = addMonths(month, -1);
  const thisMonth = new Set(issued.filter((x) => monthOf(x.date) === month).map((x) => x.cpId));
  const prev = new Map<string, IssuedInvoice>();
  for (const x of issued) if (monthOf(x.date) === lastMonth && !thisMonth.has(x.cpId) && (!prev.has(x.cpId) || prev.get(x.cpId)!.date < x.date)) prev.set(x.cpId, x);
  return [...prev.values()].sort((a, b) => a.date.localeCompare(b.date) || a.who.localeCompare(b.who));
}
export interface BoardRun {
  id: string;
  status: string;
  who: string;
}
export interface BoardDoc {
  id: string;
  name: string;
  issuedOn: string | null;
}
export interface BundleSlot {
  name: string;
  state: 'missing' | 'done' | 'na';
  receipt?: boolean;
}
export interface BoardInput {
  today: string;
  reminderDay: number;
  issued: IssuedInvoice[];
  runs: BoardRun[];
  docs: BoardDoc[];
  bundle: { month: string; slots: BundleSlot[]; sentOn: string | null } | null;
  cardFetchedOn: string | null;
  setup?: BoardSetup[];
  cardEnabled?: boolean;
  money?: BoardCard[];
}

const DOC_OLD_DAYS = 30;
const DOC_NOTICE_DAYS = 7;
export const ACTIVE_RUN = new Set(['draft', 'preparing', 'turn', 'waiting', 'issuing', 'attention']);

const pad = (n: number) => String(n).padStart(2, '0');
const parse = (d: string) => {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  return { y, m, day };
};
export function dayOf(month: string, day: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${pad(Math.min(Math.max(1, Math.trunc(day)), last))}`;
}
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${pad((t % 12) + 1)}`;
}
const monthOf = (d: string) => d.slice(0, 7);
export function daysBetween(a: string, b: string): number {
  const x = parse(a);
  const y = parse(b);
  return Math.round((Date.UTC(y.y, y.m - 1, y.day) - Date.UTC(x.y, x.m - 1, x.day)) / 86_400_000);
}

export function invoiceSortDue(month: string): string {
  return dayOf(addMonths(month, 1), 10);
}

const objectJosa = (w: string) => {
  const last = /[가-힣](?=[^가-힣]*$)/.exec(w)?.[0];
  return last && (last.charCodeAt(0) - 0xac00) % 28 > 0 ? '을' : '를';
};

export function buildBoard(input: BoardInput): Board {
  const month = monthOf(input.today);
  const items: BoardItem[] = [];

  const invoiceDue = invoiceSortDue(month);
  const busy = new Set(input.runs.filter((x) => ACTIVE_RUN.has(x.status)).map((x) => x.who));
  for (const x of lastMonthIssued(input.issued, month)) {
    if (busy.has(x.who)) continue;
    const detail = `${x.who}에 지난달처럼 ${bigWon(x.total)} 발급할까요?`;
    items.push({ id: `cp:${month}:${x.who}`, kind: 'invoice', label: '세금계산서', detail, due: invoiceDue, tone: null, target: { to: 'again', counterpartyId: x.cpId } });
  }

  const reminder = dayOf(month, input.reminderDay);
  const b = input.bundle;
  if (b && !b.sentOn) {
    const due = dayOf(addMonths(b.month, 1), input.reminderDay);
    const bMonth = `${Number(b.month.slice(5, 7))}월`;
    for (const s of b.slots.filter((x) => x.receipt && x.state === 'missing')) {
      items.push({ id: `receipt:${s.name}`, kind: 'receipt', label: s.name, detail: `${bMonth} 꾸러미에 넣을 것`, due, tone: null, target: { to: 'view', view: 'bundle' } });
    }
    const missing = b.slots.filter((x) => x.state === 'missing').length;
    items.push({
      id: `bundle:${b.month}`,
      kind: 'accountant',
      label: `${bMonth} 세무사 꾸러미`,
      detail: missing ? `빠진 것 ${missing}개, 미리보고 보내기` : '다 모였어요. 미리보고 보내기',
      due,
     
      tone: missing && daysBetween(input.today, due) < 0 ? 'attention' : null,
      target: { to: 'view', view: 'bundle' },
    });
  }
  if (input.cardEnabled !== false && (!input.cardFetchedOn || monthOf(input.cardFetchedOn) < month)) {
    const ago = input.cardFetchedOn ? `마지막 최신화 ${daysBetween(input.cardFetchedOn, input.today)}일 전` : '아직 가져온 적 없어요';
    items.push({ id: 'card', kind: 'accountant', label: '사업용 카드 내역', detail: ago, due: b && !b.sentOn ? dayOf(addMonths(b.month, 1), input.reminderDay) : reminder, tone: null, target: { to: 'view', view: 'card' } });
  }

  const newest = new Map<string, BoardDoc & { issuedOn: string }>();
  for (const d of input.docs) if (d.issuedOn && (newest.get(d.name)?.issuedOn ?? '') < d.issuedOn) newest.set(d.name, { ...d, issuedOn: d.issuedOn });
  for (const d of newest.values()) {
    const age = daysBetween(d.issuedOn, input.today);
    if (age < DOC_OLD_DAYS || age >= DOC_OLD_DAYS + DOC_NOTICE_DAYS) continue;
    items.push({ id: `doc:${d.id}`, kind: 'doc', label: '서류', detail: `${d.name}${objectJosa(d.name)} 발급한 지 ${DOC_OLD_DAYS}일이 지났어요.`, due: d.issuedOn, tone: null, target: { to: 'doc', id: d.id } });
  }

  const order = new Map(BOARD_KINDS.map((k, i) => [k.kind, i]));
  const byDue = (a: { due: string | null }, b: { due: string | null }) => (a.due === b.due ? 0 : a.due === null ? 1 : b.due === null ? -1 : a.due.localeCompare(b.due));
  const cards: BoardCard[] = BOARD_KINDS.map(({ kind, title }) => {
    const list = items.filter((x) => x.kind === kind).sort((a, b) => byDue(a, b) || a.label.localeCompare(b.label, 'ko'));
    return { kind, title, items: list, due: list[0]?.due ?? null };
  })
    .filter((c) => c.items.length)
    .sort((a, b) => byDue(a, b) || order.get(a.kind)! - order.get(b.kind)!);

  return {
    month,
    cards: [...cards, ...(input.money ?? [])],
    setup: (input.setup ?? []).map((x) => ({ ...x })),
  };
}

export type BoardSeen = Record<string, { at: string; gone?: true }>;
const seenKey = (scope: string, it: Pick<BoardItem, 'id' | 'detail'>) => `${scope}:${it.id}|${it.detail}`;

export function stampSeen(board: Board, seen: Readonly<BoardSeen>, scope: string, now: string): { board: Board; seen: BoardSeen } {
  const next: BoardSeen = Object.fromEntries(Object.entries(seen).filter(([k]) => !k.startsWith(`${scope}:`)));
  const cards = board.cards
    .map((c) => ({
      ...c,
      items: c.items.flatMap((it) => {
        const key = seenKey(scope, it);
        const s = (next[key] = seen[key] ?? { at: now });
        return s.gone ? [] : [{ ...it, at: s.at }];
      }),
    }))
    .filter((c) => c.items.length);
  return { board: { ...board, cards }, seen: next };
}

export function dismissSeen(seen: Readonly<BoardSeen>, scope: string, shown: ReadonlyArray<Pick<BoardItem, 'id' | 'detail'>>, ids: ReadonlyArray<string>): BoardSeen {
  const next: BoardSeen = { ...seen };
  for (const it of shown.filter((x) => ids.includes(x.id))) {
    const key = seenKey(scope, it);
    if (next[key]) next[key] = { ...next[key], gone: true };
  }
  return next;
}

export function dueLabel(today: string, due: string): string {
  const n = daysBetween(today, due);
  return n === 0 ? '오늘' : n > 0 ? `D-${n}` : `${-n}일 지남`;
}
