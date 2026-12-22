import { certDocByCode, PORTAL_NAME, type CertCode } from './cert-docs.ts';
import { koDate } from './fill.ts';

export const INBOX_KINDS = ['invoice', 'doc', 'recv', 'deposit', 'bank'] as const;
export type InboxKind = (typeof INBOX_KINDS)[number];
export const INBOX_LABEL: Record<InboxKind, string> = { invoice: '발급 제안', doc: '서류', recv: '받을 돈', deposit: '입금 확인', bank: '통장' };

export const RUN_STATES = ['draft', 'preparing', 'turn', 'approval', 'issuing', 'checking', 'saving', 'unsure', 'attention'] as const;
export type RunState = (typeof RUN_STATES)[number];
export const RUN_STATE_TEXT: Record<RunState, string> = {
  draft: '작성 중',
  preparing: '홈택스에 넣는 중',
  turn: '사장님 확인 기다림',
  approval: '승인 기다림',
  issuing: '발급 중',
  checking: '발급 결과 확인 중',
  saving: '발급됨, 서류 파일 받는 중',
  unsure: '멈춤, 발급됐는지 모름, 앱이 홈택스 발급목록에서 다시 확인함',
  attention: '멈춤, 확인 필요',
};

/** 멈추라고 하면: now는 바로 멈춘다(승인 전), after_check는 발급 요청을 이미 보내 확인이 끝나야 멈춘다, ended는 이미 멈춰 있다 */
export const STOP_WAYS = ['now', 'after_check', 'ended'] as const;
export type StopWay = (typeof STOP_WAYS)[number];
export interface BoardProgress {
  id: string;
  state: RunState;
  step: string | null;
  minutes: number;
  attempt: number;
  stop: StopWay;
}
export type BoardRun = BoardProgress & ({ kind: 'invoice' | 'amend'; counterpartyId: string } | { kind: 'cert'; doc: string });

/** 화면 카드 없이 앱이 뒤에서 하는 브라우저 일. reverify는 발급 결과 다시 확인, login은 미리 로그인 */
export const BACKGROUND_JOBS = ['report', 'reverify', 'login'] as const;
export type BackgroundJob = (typeof BACKGROUND_JOBS)[number];
export const BACKGROUND_TEXT: Record<BackgroundJob, string> = { report: '홈택스 자료 받기', reverify: '지난 발급 결과 다시 확인', login: '홈택스 미리 로그인' };
export const BACKGROUND_STOP: Record<BackgroundJob, StopWay> = { report: 'now', reverify: 'after_check', login: 'now' };
/** 한 단계에 이만큼 머물거나 발급 확인을 이만큼 되풀이하면 막힌 것으로 본다 */
export const STUCK_MINUTES = 5;
export const STUCK_ATTEMPTS = 3;
export const stuck = (r: Pick<BoardProgress, 'state' | 'minutes' | 'attempt'>): boolean =>
  !['turn', 'approval', 'unsure', 'attention'].includes(r.state) && (r.minutes >= STUCK_MINUTES || r.attempt >= STUCK_ATTEMPTS);
export type BoardDone = { kind: 'invoice'; counterpartyId: string } | { kind: 'cert'; doc: string };
/** 오늘 멈췄거나 실패했지만 같은 값으로 다시 할 수 있는 일(카드의 [다시 준비]와 같다) */
export type BoardRedo = { id: string } & ({ kind: 'invoice' | 'amend'; counterpartyId: string } | { kind: 'cert'; doc: string });
export interface BoardLinks {
  bank: boolean | null;
  issue: boolean;
  phone: boolean;
}

/** again은 지난달처럼 발급할 거래처, docs는 발급 30일 지난 증명서. more는 다 싣지 못한 줄이 있다는 뜻 */
export interface BoardInbox {
  ref: string;
  kinds: InboxKind[];
  again: string[];
  docs: CertCode[];
  more: boolean;
}

export const TAB_SITES = ['hometax', 'gov24', 'wetax'] as const;
export type TabSite = (typeof TAB_SITES)[number];
export const TAB_SITE_LABEL: Record<TabSite, string> = { ...PORTAL_NAME, wetax: '위택스' };
export interface BoardTabs {
  front: TabSite | null;
  behind: TabSite[];
}

export interface ChatBoard {
  payroll: boolean | null;
  running: BoardRun[];
  runningMore: boolean;
  background: BackgroundJob[];
  redo: BoardRedo[];
  inbox: BoardInbox | 'empty' | null;
  links: BoardLinks;
  done: BoardDone[];
  doneMore: boolean;
  tabs: BoardTabs;
}

export const BOARD_RUNNING_MAX = 6;
export const BOARD_DONE_MAX = 3;
export const BOARD_DEADLINES = 2;
export const BOARD_AGAIN_MAX = 10;
export const BOARD_REDO_MAX = 3;
export const BOARD_DOCS_MAX = 5;

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 128;
const isState = (v: unknown): v is RunState => (RUN_STATES as readonly unknown[]).includes(v);
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= 100_000;
const isBoolOrNull = (v: unknown) => v === null || typeof v === 'boolean';

export function validBoard(b: unknown): b is ChatBoard {
  if (!b || typeof b !== 'object') return false;
  const x = b as Record<string, unknown>;
  if (!isBoolOrNull(x.payroll) || typeof x.runningMore !== 'boolean' || typeof x.doneMore !== 'boolean') return false;
  const runs = x.running;
  const what = (r: Record<string, unknown>) => (r.kind === 'cert' ? typeof r.doc === 'string' && !!certDocByCode(r.doc) : (r.kind === 'invoice' || r.kind === 'amend') && isId(r.counterpartyId));
  if (!Array.isArray(runs) || runs.length > BOARD_RUNNING_MAX) return false;
  for (const r of runs as Array<Record<string, unknown>>) {
    if (!r || !isState(r.state) || !isId(r.id) || !(r.step === null || (typeof r.step === 'string' && r.step.length <= 40))) return false;
    if (!isCount(r.minutes) || !isCount(r.attempt) || !(STOP_WAYS as readonly unknown[]).includes(r.stop)) return false;
    if (!what(r)) return false;
  }
  const redo = x.redo;
  if (!Array.isArray(redo) || redo.length > BOARD_REDO_MAX || (redo as Array<Record<string, unknown>>).some((r) => !r || !isId(r.id) || !what(r))) return false;
  const bg = x.background;
  if (!Array.isArray(bg) || new Set(bg).size !== bg.length || bg.some((j) => !(BACKGROUND_JOBS as readonly unknown[]).includes(j))) return false;
  const inbox = x.inbox as Record<string, unknown> | 'empty' | null;
  const list = (v: unknown, max: number, ok: (e: unknown) => boolean) => Array.isArray(v) && v.length <= max && new Set(v).size === v.length && v.every(ok);
  if (inbox !== null && inbox !== 'empty' && (!inbox || typeof inbox.ref !== 'string' || !/^r[1-9]\d{0,5}$/.test(inbox.ref) || !Array.isArray(inbox.kinds) || !inbox.kinds.length || !list(inbox.kinds, INBOX_KINDS.length, (k) => (INBOX_KINDS as readonly unknown[]).includes(k)))) return false;
  if (inbox && inbox !== 'empty' && (!list(inbox.again, BOARD_AGAIN_MAX, isId) || !list(inbox.docs, BOARD_DOCS_MAX, (d) => typeof d === 'string' && !!certDocByCode(d)) || typeof inbox.more !== 'boolean')) return false;
  const links = x.links as Record<string, unknown> | null;
  if (!links || !isBoolOrNull(links.bank) || typeof links.issue !== 'boolean' || typeof links.phone !== 'boolean') return false;
  const tabs = x.tabs as Record<string, unknown> | null;
  const isSite = (t: unknown) => (TAB_SITES as readonly unknown[]).includes(t);
  if (!tabs || !(tabs.front === null || isSite(tabs.front)) || !list(tabs.behind, TAB_SITES.length, (t) => isSite(t) && t !== tabs.front)) return false;
  const done = x.done;
  if (!Array.isArray(done) || done.length > BOARD_DONE_MAX) return false;
  return (done as Array<Record<string, unknown>>).every((d) => (d?.kind === 'cert' ? typeof d.doc === 'string' && !!certDocByCode(d.doc) : d?.kind === 'invoice' && isId(d.counterpartyId)));
}

export type BizKind = 'individual' | 'corporate' | 'exempt' | 'exempt_corporate' | 'simple';
export type TaxDeadlineKind = 'vat' | 'vat_preliminary' | 'withholding' | 'income' | 'corporate' | 'biz_status';
export const TAX_DEADLINE_NAME: Record<TaxDeadlineKind, string> = {
  vat: '부가세 확정신고',
  vat_preliminary: '부가세 예정신고',
  withholding: '원천세 신고',
  income: '종합소득세 신고',
  corporate: '법인세 신고',
  biz_status: '사업장현황신고',
};

/** 관공서 공휴일(대체공휴일, 선거일 포함)과 근로자의 날. 우주항공청 월력요항이 나온 해만 둔다. 다음 해 월력요항이 나오면 더한다. */
const HOLIDAYS: ReadonlySet<string> = new Set([
  '2026-01-01', '2026-02-16', '2026-02-17', '2026-02-18', '2026-03-01', '2026-03-02', '2026-05-01', '2026-05-05', '2026-05-24', '2026-05-25', '2026-06-03',
  '2026-06-06', '2026-07-17', '2026-08-15', '2026-08-17', '2026-09-24', '2026-09-25', '2026-09-26', '2026-10-03', '2026-10-05', '2026-10-09', '2026-12-25',
  '2027-01-01', '2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09', '2027-03-01', '2027-05-01', '2027-05-03', '2027-05-05', '2027-05-13', '2027-06-06',
  '2027-07-17', '2027-07-19', '2027-08-15', '2027-08-16', '2027-09-14', '2027-09-15', '2027-09-16', '2027-10-03', '2027-10-04', '2027-10-09', '2027-10-11',
  '2027-12-25', '2027-12-27',
]);

/** 국세 기한. 그날이 토요일, 일요일, 공휴일이면 그다음 날이 기한이다(국세기본법 5조). */
export function dueDay(year: number, month: number, day: number): string {
  const d = new Date(Date.UTC(year, month - 1, day));
  const iso = () => d.toISOString().slice(0, 10);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6 || HOLIDAYS.has(iso())) d.setUTCDate(d.getUTCDate() + 1);
  return iso();
}

/**
 * 앞으로 13달 안의 세금 신고 기한. simpleInterim: 간이과세자가 올해 1~6월 작성일자로 세금계산서를 냈다.
 * 그러면 1~6월분을 7월 25일까지 신고한다(부가가치세법 66조, 예정부과기간 신고).
 */
export function taxDeadlines(today: string, biz: BizKind, payroll: boolean, simpleInterim = false): Array<{ kind: TaxDeadlineKind; date: string }> {
  const y0 = Number(today.slice(0, 4));
  const m0 = Number(today.slice(5, 7));
  const out: Array<{ kind: TaxDeadlineKind; date: string }> = [];
  const corporate = biz === 'corporate' || biz === 'exempt_corporate';
  const exempt = biz === 'exempt' || biz === 'exempt_corporate';
  for (let i = 0; i < 13; i++) {
    const y = y0 + Math.floor((m0 - 1 + i) / 12);
    const m = ((m0 - 1 + i) % 12) + 1;
    if (!exempt && (m === 1 || (m === 7 && biz !== 'simple'))) out.push({ kind: 'vat', date: dueDay(y, m, 25) });
    if ((biz === 'corporate' && (m === 4 || m === 10)) || (biz === 'simple' && simpleInterim && y === y0 && m === 7)) out.push({ kind: 'vat_preliminary', date: dueDay(y, m, 25) });
    if (payroll) out.push({ kind: 'withholding', date: dueDay(y, m, 10) });
    if (!corporate && m === 5) out.push({ kind: 'income', date: dueDay(y, m, 31) });
    if (corporate && m === 3) out.push({ kind: 'corporate', date: dueDay(y, m, 31) });
    if (biz === 'exempt' && m === 2) out.push({ kind: 'biz_status', date: dueDay(y, m, 10) });
  }
  return out.filter((d) => d.date >= today).sort((a, b) => a.date.localeCompare(b.date));
}

const DAY_MS = 86_400_000;
export function deadlineText(d: { kind: TaxDeadlineKind; date: string }, today: string): string {
  const left = Math.round((Date.parse(d.date) - Date.parse(today)) / DAY_MS);
  return `${TAX_DEADLINE_NAME[d.kind]} ${koDate(d.date, today)}(${left === 0 ? '오늘' : `${left}일 남음`})`;
}
