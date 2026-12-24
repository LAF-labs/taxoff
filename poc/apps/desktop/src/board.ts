
import { bigWon } from '@sax/remote';

export type BoardKind = 'invoice' | 'doc' | 'recv' | 'deposit' | 'bank';

type BoardTarget =
  | { to: 'doc'; id: string }
  | { to: 'again'; counterpartyId: string; draft: AgainDraft }
  | { to: 'againAll' }
  | { to: 'view'; view: 'bank'; filter?: string; tab?: 'accounts' };

export interface BoardItem {
  id: string;
  kind: BoardKind;
  label: string;
  detail: string;
  tone: 'attention' | 'late' | null;
  target: BoardTarget;
  at?: string;
  about?: string[];
  unread?: true;
}

export interface Board {
  month: string;
  items: BoardItem[];
  drafting?: BoardItem[];
  setup: BoardSetup[];
}
export interface BoardSetup {
  id: string;
  label: string;
  view: 'biz' | 'cps' | 'chrome' | 'security';
  unread?: true;
}

export interface IssuedInvoice {
  cpId: string;
  who: string;
  date: string;
  total: number;
  supply: number | null;
  item: string | null;
}
export interface AgainDraft {
  amount: number;
  vat: 'separate' | 'included';
  item: string | null;
}
export const againDraft = (x: IssuedInvoice): AgainDraft => ({ amount: x.supply ?? x.total, vat: x.supply !== null ? 'separate' : 'included', item: x.item });
export interface PartnerSale {
  counterpartyId: string;
  recent: Array<{ day: string; total: number; left: { total: number; supply: number | null }; tax: number | null; credited: number; item: string | null }>;
}
export function issuedFromSales(sales: PartnerSale[], cps: Array<{ id: string; name: string }>): IssuedInvoice[] {
  const names = new Map(cps.map((c) => [c.id, c.name]));
  return sales.flatMap((s) => {
    const who = names.get(s.counterpartyId);
    return who ? s.recent.filter((r) => r.total > 0 && r.credited < r.total && r.tax !== 0).map((r) => ({ cpId: s.counterpartyId, who, date: r.day, total: r.left.total, supply: r.left.supply, item: r.item })) : [];
  });
}

export function lastMonthIssued(issued: IssuedInvoice[], month: string): IssuedInvoice[] {
  const lastMonth = addMonths(month, -1);
  const thisMonth = new Set(issued.filter((x) => monthOf(x.date) === month).map((x) => x.cpId));
  const prev = new Map<string, IssuedInvoice>();
  for (const x of issued) if (monthOf(x.date) === lastMonth && !thisMonth.has(x.cpId) && (!prev.has(x.cpId) || prev.get(x.cpId)!.date < x.date)) prev.set(x.cpId, x);
  return [...prev.values()].sort((a, b) => a.date.localeCompare(b.date) || a.who.localeCompare(b.who));
}
/** 대화의 "지난달처럼", "지난번처럼": 이번 달에 그 거래처로 이미 발급했으면 this_month, 그 전 발급이 없으면 none, 있으면 그 전 마지막 발급(달은 묻지 않는다) */
export function againFor(issued: IssuedInvoice[], month: string, cpId: string): AgainDraft | 'none' | 'this_month' {
  const mine = issued.filter((x) => x.cpId === cpId);
  if (mine.some((x) => monthOf(x.date) === month)) return 'this_month';
  const last = mine.filter((x) => monthOf(x.date) < month).reduce<IssuedInvoice | null>((a, x) => (!a || a.date < x.date ? x : a), null);
  return last ? againDraft(last) : 'none';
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
export interface BoardInput {
  today: string;
  issued: IssuedInvoice[];
  runs: BoardRun[];
  docs: BoardDoc[];
  setup?: BoardSetup[];
  money?: BoardItem[];
}

const DOC_OLD_DAYS = 30;
const DOC_NOTICE_DAYS = 7;
export const ACTIVE_RUN = new Set(['draft', 'preparing', 'turn', 'waiting', 'issuing', 'attention']);

const pad = (n: number) => String(n).padStart(2, '0');
const parse = (d: string) => {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  return { y, m, day };
};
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

const objectJosa = (w: string) => {
  const last = /[가-힣](?=[^가-힣]*$)/.exec(w)?.[0];
  return last && (last.charCodeAt(0) - 0xac00) % 28 > 0 ? '을' : '를';
};

export function buildBoard(input: BoardInput): Board {
  const month = monthOf(input.today);
  const items: BoardItem[] = [];
  const drafting: BoardItem[] = [];

  const busy = new Set(input.runs.filter((x) => ACTIVE_RUN.has(x.status)).map((x) => x.who));
  const { day } = parse(input.today);
  const monthEnd = daysBetween(`${month}-01`, `${addMonths(month, 1)}-01`) === day;
  for (const x of lastMonthIssued(input.issued, month)) {
    if (parse(x.date).day > day && !monthEnd) continue;
    (busy.has(x.who) ? drafting : items).push({ id: `cp:${month}:${x.who}`, kind: 'invoice', label: '세금계산서', detail: `${x.who}에 지난달처럼 ${bigWon(x.total)} 발급할까요?`, tone: null, target: { to: 'again', counterpartyId: x.cpId, draft: againDraft(x) } });
  }

  const newest = new Map<string, BoardDoc & { issuedOn: string }>();
  for (const d of input.docs) if (d.issuedOn && (newest.get(d.name)?.issuedOn ?? '') < d.issuedOn) newest.set(d.name, { ...d, issuedOn: d.issuedOn });
  for (const d of [...newest.values()].sort((a, b) => a.issuedOn.localeCompare(b.issuedOn) || a.name.localeCompare(b.name, 'ko'))) {
    const age = daysBetween(d.issuedOn, input.today);
    if (age < DOC_OLD_DAYS || age >= DOC_OLD_DAYS + DOC_NOTICE_DAYS) continue;
    items.push({ id: `doc:${d.id}`, kind: 'doc', label: '서류', detail: `${d.name}${objectJosa(d.name)} 발급한 지 ${DOC_OLD_DAYS}일이 지났어요.`, tone: null, target: { to: 'doc', id: d.id } });
  }

  return { month, items: [...items, ...(input.money ?? [])], ...(drafting.length ? { drafting } : {}), setup: (input.setup ?? []).map((x) => ({ ...x })) };
}

const AGAIN_EACH_MAX = 3;
const AGAIN_ALL = 'cp:all';
const isAgain = (x: BoardItem) => x.target.to === 'again';

export function groupAgain(items: readonly BoardItem[]): BoardItem[] {
  const again = items.filter(isAgain);
  if (again.length <= AGAIN_EACH_MAX) return [...items];
  const at = again.map((x) => x.at ?? '').sort().at(-1);
  const all: BoardItem = { id: AGAIN_ALL, kind: 'invoice', label: '세금계산서', detail: `${again.length}곳에 지난달처럼 발급할까요?`, tone: null, target: { to: 'againAll' }, ...(at ? { at } : {}), ...(again.some((x) => x.unread) ? { unread: true as const } : {}) };
  return items.flatMap((x) => (x === again[0] ? [all] : isAgain(x) ? [] : [x]));
}
export const againCps = (items: readonly BoardItem[]): string[] => items.flatMap(({ target: t }) => (t.to === 'again' ? [t.counterpartyId] : []));
export const boardIds = (items: readonly BoardItem[], id: string): string[] => (id === AGAIN_ALL ? items.filter(isAgain).map((x) => x.id) : [id]);

type SeenEntry = { at: string; gone?: true; read?: true; about?: string[] };
export type BoardSeen = Record<string, SeenEntry>;
const setupKey = (scope: string, id: string) => `${scope}:setup:${id}`;
const unreadOf = (s: SeenEntry) => (s.read ? {} : { unread: true as const });
const seenKey = (scope: string, it: Pick<BoardItem, 'id' | 'detail' | 'about'>) => (it.about ? `${scope}:${it.id}` : `${scope}:${it.id}|${it.detail}`);
function seenNow(was: SeenEntry | undefined, about: string[] | undefined, now: string): SeenEntry {
  if (!about) return was ?? { at: now };
  const known = new Set(was?.about);
  return was && about.every((id) => known.has(id)) ? { ...was, about } : { at: now, about };
}

export function stampSeen({ drafting = [], ...board }: Board, seen: Readonly<BoardSeen>, scope: string, now: string): { board: Board; seen: BoardSeen } {
  const next: BoardSeen = Object.fromEntries(Object.entries(seen).filter(([k]) => !k.startsWith(`${scope}:`)));
  const items = board.items.flatMap((it) => {
    const key = seenKey(scope, it);
    const { about, ...shown } = it;
    const s = (next[key] = seenNow(seen[key], about, now));
    return s.gone ? [] : [{ ...shown, at: s.at, ...unreadOf(s) }];
  });
  for (const it of drafting) {
    const key = seenKey(scope, it);
    if (seen[key]) next[key] = seen[key];
  }
  const setup = board.setup.map((x) => {
    const key = setupKey(scope, x.id);
    return { ...x, ...unreadOf((next[key] = seen[key] ?? { at: now })) };
  });
  return { board: { ...board, items, setup }, seen: next };
}

type ShownItem = Pick<BoardItem, 'id' | 'detail'>;
const shownKey = (seen: Readonly<BoardSeen>, scope: string, it: ShownItem) => [`${scope}:${it.id}`, seenKey(scope, it)].find((k) => seen[k]);

/** 알림함을 열어 본 것: 보인 알림과 덜 끝난 설정을 읽음으로 적는다. 벨의 빨간 점은 읽지 않은 것이 있을 때만 켜진다 */
export function readSeen(seen: Readonly<BoardSeen>, scope: string, shown: ReadonlyArray<ShownItem>, setup: ReadonlyArray<Pick<BoardSetup, 'id'>>): BoardSeen {
  const next: BoardSeen = { ...seen };
  for (const key of [...shown.map((it) => shownKey(seen, scope, it)), ...setup.map((x) => setupKey(scope, x.id))]) if (key && next[key]) next[key] = { ...next[key], read: true };
  return next;
}

export function dismissSeen(seen: Readonly<BoardSeen>, scope: string, shown: ReadonlyArray<ShownItem>, ids: ReadonlyArray<string>): BoardSeen {
  const next: BoardSeen = { ...seen };
  for (const it of shown.filter((x) => ids.includes(x.id))) {
    const key = shownKey(next, scope, it);
    if (key) next[key] = { ...next[key]!, gone: true };
  }
  return next;
}
