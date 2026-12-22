import type { PriorRow } from '../core/verify.ts';
import { kstDay } from '../policy.ts';

/** 이 PC가 낸 신청 하나(원장 행). ref는 홈택스 접수번호이고, 결과를 못 본 신청은 null이다. */
export interface OwnApplication {
  ref: string | null;
  armedAt: string;
  baselineRefs: readonly string[] | null;
  /** 이번 요청과 같은 내용(서류, 연도 같은 칸)으로 낸 신청인가. */
  same: boolean;
}

export type Standing<O> =
  /** 새로 신청하지 않고 이 행을 받거나 그 상태로 끝낸다. */
  | { t: 'found'; row: PriorRow; tied: Array<{ own: O; ref: string }> }
  /** 앞서 낸 신청이 없다. lost는 이 PC가 오늘 낸 같은 신청인데 다 읽은 목록 어디에도 없는 것이다. */
  | { t: 'none'; tied: Array<{ own: O; ref: string }>; lost: O[] }
  /** 오늘 낸 같은 신청이 있는데 목록에서 가려내지 못했다. */
  | { t: 'unseen'; tied: Array<{ own: O; ref: string }> };

/** 홈택스 접수일시와 이 PC 시계가 어긋날 수 있는 만큼(앞), 신청부터 접수까지 걸릴 수 있는 만큼(뒤). */
const TIE_BEFORE_MS = 5 * 60_000;
const TIE_AFTER_MS = 10 * 60_000;
/** 신청하고 이만큼 지나기 전에는 목록에 없어도 접수되지 않은 것으로 보지 않는다(verify notCommittedPolicy.minElapsedMs와 같다). */
const ABSENT_AFTER_MS = 60_000;
/** 접수되지 않은 신청으로 원장에 적기 전에 목록을 잇달아 다 읽어야 하는 횟수(verify notCommittedPolicy.lookups와 같다). */
export const LOST_LOOKUPS = 2;

const receivedMs = (at: string): number => Date.parse(`${at.replace(' ', 'T')}+09:00`);

/** 신청 전 목록에 없었고 신청한 때에 접수된 행인가. 시각이 없는 목록이면 날짜만 본다. */
const fits = (r: PriorRow, o: OwnApplication): boolean => {
  if (o.baselineRefs?.includes(r.ref)) return false;
  const [at, armed] = [receivedMs(r.receivedAt), Date.parse(o.armedAt)];
  if (Number.isNaN(at)) return r.receivedAt.slice(0, 10) === kstDay(armed);
  return at - armed >= -TIE_BEFORE_MS && at - armed <= TIE_AFTER_MS;
};

/** 우리 신청과 목록의 행을 짝짓는다. 접수번호를 모르는 신청은 같은 서류 행 가운데 맞는 것이 서로 하나뿐일 때만 짝이다. */
function tie<O extends OwnApplication>(rows: readonly PriorRow[], own: readonly O[]): Map<string, O> {
  const out = new Map<string, O>();
  for (const o of own) if (o.ref) out.set(o.ref, o);
  const free = rows.filter((r) => r.named && !out.has(r.ref));
  const lost = own.filter((o) => !o.ref);
  for (const o of lost) {
    const mine = free.filter((r) => fits(r, o));
    if (mine.length === 1 && lost.filter((x) => fits(mine[0]!, x)).length === 1) out.set(mine[0]!.ref, o);
  }
  return out;
}

/**
 * 새로 신청하기 전에 홈택스 신청 목록에서 앞서 낸 같은 신청을 찾는다(ADR-103).
 * - 처리 중: 언제 낸 것이든 그 행이다. 하나가 끝나기 전에 또 신청하지 않는다.
 * - 거절: 오늘 낸 것이고 그 뒤에 처리된 같은 신청이 없으면 그 행이다. 다음 날부터는 다시 신청할 수 있다.
 * - 받을 수 있음: 이 PC가 오늘 같은 내용으로 냈고 아직 아무도 받아 가지 않았으면 그 행이다.
 * 이 PC가 다른 내용으로 낸 신청은 보지 않는다. 누가 낸 것인지 모르는 행은 같은 신청일 수 있으므로 처리 중과 거절에서는 본다.
 * 이 PC가 오늘 낸 같은 신청이 목록에 보이지 않으면 신청하지 않는다(unseen). 접수번호를 모르는 신청만, 그때 접수된 다른 행이 하나도 없을 때 접수되지 않은 것으로 본다.
 * onlyCheck: 새로 신청하지 않을 실행이다. 목록에 남아 있는 앞선 신청이면 며칠 전 것도 본다.
 */
export function certStanding<O extends OwnApplication>(i: { rows: readonly PriorRow[]; more: boolean; own: readonly O[]; now: number; onlyCheck: boolean }): Standing<O> {
  const by = tie(i.rows, i.own);
  const tied = [...by].flatMap(([ref, own]) => (own.ref ? [] : [{ own, ref }]));
  const today = kstDay(i.now);
  const recent = (r: PriorRow) => i.onlyCheck || r.receivedAt.slice(0, 10) === today;
  let settled = false;
  for (const row of i.rows) {
    const own = by.get(row.ref);
    if (own ? !own.same : !row.named) continue;
    if (row.state === 'processing' || (!settled && recent(row) && (row.state === 'refused' || (row.state === 'done' && own)))) return { t: 'found', row, tied };
    settled = true;
  }
  const listed = new Set(i.rows.flatMap((r) => by.get(r.ref) ?? []));
  const oldest = i.rows.at(-1);
  const absent = (o: O): boolean => {
    const armed = Date.parse(o.armedAt);
    if (o.ref || i.now - armed < ABSENT_AFTER_MS) return false;
    if (i.more && !(oldest && receivedMs(oldest.receivedAt) < armed - TIE_BEFORE_MS)) return false;
    return !i.rows.some((r) => !by.has(r.ref) && fits(r, o));
  };
  const missing = i.own.filter((o) => o.same && !listed.has(o) && kstDay(Date.parse(o.armedAt)) === today);
  if (!missing.every(absent)) return { t: 'unseen', tied };
  return { t: 'none', tied, lost: missing };
}
