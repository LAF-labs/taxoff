import type { PriorRow } from '../core/verify.ts';
import { kstDay } from '../policy.ts';

/** 이 PC가 낸 신청 하나(원장 행). ref는 접수번호이고, 결과를 못 본 신청은 null이다. */
export interface OwnApplication {
  ref: string | null;
  /** 낸 때(epoch ms). timed면 포털 시각이고, 아니면 맞는지 모르는 PC 시각이다. */
  sentAt: number;
  timed: boolean;
  /** 내기 바로 전에 읽은 목록의 접수번호. */
  baselineRefs: readonly string[] | null;
  /** 이번 요청과 같은 내용(서류, 연도 같은 칸)으로 낸 신청인가. */
  same: boolean;
}

export interface StandingInput<O> {
  rows: readonly PriorRow[];
  more: boolean;
  own: readonly O[];
  /** 사장님이 직접 냈다고 했는데 그때 목록에서 보지 못한 신청(같은 내용으로 부탁한 것만). */
  byHand: readonly O[];
  /** 지금(포털 시각, 모르면 PC 시각). */
  now: number;
  /** 사장님이 오늘 같은 증명서를 이 앱에 처음 맡긴 때(now와 같은 시계). */
  askedAt: number;
  /** 원본을 열어 보니 부탁한 것과 달랐던 접수번호. */
  others: ReadonlySet<string>;
  /** 연도나 기간을 고르는 증명서인가. 이 PC가 내지 않은 거절이 어느 연도의 것인지는 목록만으로 알 수 없다. */
  byYear: boolean;
  /** 새로 신청하지 않을 실행이다. 목록에 남아 있는 앞선 신청이면 며칠 전 것도 본다. */
  onlyCheck: boolean;
}

export type Standing<O> =
  /** 새로 신청하지 않고 이 행을 받거나 그 상태로 끝낸다. */
  | { t: 'found'; row: PriorRow; tied: Array<{ own: O; ref: string }> }
  /** 앞서 낸 신청이 없다. lost는 이 PC나 사장님이 오늘 낸 같은 신청인데 다 읽은 목록 어디에도 없는 것이다. */
  | { t: 'none'; tied: Array<{ own: O; ref: string }>; lost: O[] }
  /** 오늘 낸 같은 신청이 있는데 목록에서 가려내지 못했다. */
  | { t: 'unseen'; tied: Array<{ own: O; ref: string }> };

/** 시각을 잰 때와 접수 시각이 어긋날 수 있는 만큼(앞), 신청부터 접수까지 걸릴 수 있는 만큼(뒤). */
const TIE_BEFORE_MS = 5 * 60_000;
const TIE_AFTER_MS = 10 * 60_000;
/** 신청하고 이만큼 지나기 전에는 목록에 없어도 접수되지 않은 것으로 보지 않는다(verify notCommittedPolicy.minElapsedMs와 같다). */
const ABSENT_AFTER_MS = 60_000;
/** 접수되지 않은 신청으로 원장에 적기 전에 목록을 잇달아 다 읽어야 하는 횟수(verify notCommittedPolicy.lookups와 같다). */
export const LOST_LOOKUPS = 2;
/** 자정이 지나도 이만큼 안의 신청은 오늘 것으로 본다. 23시 59분에 낸 것을 0시 1분에 또 내지 않는다. */
export const SAME_DAY_GRACE_MS = 60 * 60_000;

/** 목록의 접수일시. 시각이 없는 목록이면 at은 null이다. */
const received = (r: PriorRow): { day: string; at: number | null } => {
  const at = Date.parse(`${r.receivedAt.replace(' ', 'T')}+09:00`);
  return { day: r.receivedAt.slice(0, 10), at: Number.isNaN(at) ? null : at };
};

const notBefore = (r: PriorRow, ms: number): boolean => {
  const { day, at } = received(r);
  return at === null ? day >= kstDay(ms) : at >= ms - TIE_BEFORE_MS;
};

const isToday = (ms: number, now: number): boolean => kstDay(ms) === kstDay(now) || now - ms < SAME_DAY_GRACE_MS;

/** 이 행이 그 신청일 수 있는가: 내기 전 목록에 없었고, 낸 때를 포털 시각으로 알면 그때 접수된 행이다. */
const mayBe = (r: PriorRow, o: OwnApplication): boolean => {
  if (o.baselineRefs?.includes(r.ref)) return false;
  if (!o.timed && o.baselineRefs) return true;
  const { day, at } = received(r);
  return at === null ? day === kstDay(o.sentAt) : at >= o.sentAt - TIE_BEFORE_MS && at <= o.sentAt + TIE_AFTER_MS;
};

/** 우리 신청과 목록의 행을 짝짓는다. 접수번호를 모르는 신청은 같은 서류 행 가운데 맞는 것이 서로 하나뿐일 때만 짝이다. */
function tie<O extends OwnApplication>(rows: readonly PriorRow[], own: readonly O[]): Map<string, O> {
  const out = new Map<string, O>();
  for (const o of own) if (o.ref) out.set(o.ref, o);
  const free = rows.filter((r) => r.named && !out.has(r.ref));
  const lost = own.filter((o) => !o.ref);
  for (const o of lost) {
    const mine = free.filter((r) => mayBe(r, o));
    if (mine.length === 1 && lost.filter((x) => mayBe(mine[0]!, x)).length === 1) out.set(mine[0]!.ref, o);
  }
  return out;
}

/**
 * 새로 신청하기 전에 포털 신청 목록에서 앞서 낸 같은 신청을 찾는다(ADR-104). 시각은 모두 포털 시각으로 잰다.
 * 이 PC가 같은 내용으로 낸 신청이 먼저다. 처리 중이거나(언제 낸 것이든) 오늘 냈고 받을 수 있으면, 더 새 행이 있어도 그 행이다.
 * 그런 것이 없으면 새 행부터 본다. 누가 낸 것인지 모르는 행은 연도 같은 내용을 알 수 없지만 같은 신청일 수 있다.
 * - 처리 중: 언제 낸 것이든 그 행이다. 하나가 끝나기 전에 또 신청하지 않는다.
 * - 거절: 오늘 낸 것이고 그 뒤에 처리된 같은 신청이 없으면 그 행이다. 다음 날부터는 다시 신청할 수 있다. 연도나 기간을 고르는 증명서면 보지 않는다.
 * - 받을 수 있음: 사장님이 오늘 이 증명서를 앱에 맡긴 뒤에 생긴 신청이면 그 행이다. 이 PC가 낸 신청일 수도 있으면 가려내지 못한 것이다(unseen).
 * 이 PC가 다른 내용으로 낸 신청과 원본을 열어 보니 다른 내용이던 신청은 보지 않는다. 누가 냈는지 모르는 행은 원본을 받아 내용을 본 뒤에만 건넨다(cert-paper).
 * 이 PC가 오늘 낸 같은 신청이 목록에 보이지 않으면 신청하지 않는다(unseen). 접수번호를 모르는 신청만, 그것일 수 있는 행이 하나도 없을 때 접수되지 않은 것으로 본다.
 * 사장님이 직접 냈다고 한 신청도 목록에 늦게 오를 수 있어 같은 시간을 기다린다. 부탁한 뒤에 생긴 같은 서류의 행이 있으면 그것이 그 신청이다.
 */
export function certStanding<O extends OwnApplication>(i: StandingInput<O>): Standing<O> {
  const by = tie(i.rows, i.own);
  const tied = [...by].flatMap(([ref, own]) => (own.ref ? [] : [{ own, ref }]));
  const recent = (r: PriorRow) => {
    const { day, at } = received(r);
    return i.onlyCheck || (at === null ? day === kstDay(i.now) : isToday(at, i.now));
  };
  const mine = i.rows.find((r) => by.get(r.ref)?.same && !i.others.has(r.ref) && (r.state === 'processing' || (r.state === 'done' && recent(r))));
  if (mine) return { t: 'found', row: mine, tied };
  const listed = new Set(i.rows.flatMap((r) => by.get(r.ref) ?? []));
  const missing = i.own.filter((o) => o.same && !listed.has(o) && isToday(o.sentAt, i.now));
  const lost = i.own.filter((o) => !o.ref && !listed.has(o));
  let settled = false;
  let unsure = false;
  for (const row of i.rows) {
    const own = by.get(row.ref);
    if ((own ? !own.same : !row.named || (i.byYear && row.state === 'refused')) || i.others.has(row.ref)) continue;
    const asked = !own && row.state === 'done' && notBefore(row, i.askedAt);
    const mixed = asked && (missing.some((o) => o.ref) || lost.some((o) => mayBe(row, o)));
    if (row.state === 'processing' || (!settled && recent(row) && !mixed && (row.state === 'refused' || asked))) return { t: 'found', row, tied };
    unsure ||= mixed;
    settled = true;
  }
  if (unsure) return { t: 'unseen', tied };
  const oldest = i.rows.at(-1);
  const readSince = (ms: number): boolean => !i.more || (!!oldest && !notBefore(oldest, ms));
  const waited = (o: O): boolean => i.now - o.sentAt >= ABSENT_AFTER_MS;
  const absent = (o: O): boolean => !o.ref && waited(o) && readSince(o.sentAt) && !i.rows.some((r) => !by.has(r.ref) && mayBe(r, o));
  const shown = (o: O): boolean => i.rows.some((r) => r.named && !by.has(r.ref) && !o.baselineRefs?.includes(r.ref) && notBefore(r, i.askedAt));
  const late = i.byHand.filter((o) => isToday(o.sentAt, i.now) && !shown(o));
  if (!missing.every(absent) || !late.every((o) => waited(o) && readSince(Math.min(o.sentAt, i.askedAt)))) return { t: 'unseen', tied };
  return { t: 'none', tied, lost: [...missing, ...late] };
}
