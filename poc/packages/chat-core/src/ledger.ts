import { splitVat, won } from './fill.ts';
import type { SummaryPeriod } from './tables.ts';

type Totaled = { total: number | null; supply?: number | null; amend?: { replaced: boolean } | null };

export const supplyOf = (total: number): number => splitVat(total, 'included').supply;

/** 줄에 공급가액이 적혀 있으면 그 값, 없을 때만 합계에서 10%를 떼어 구한다(영세율·세액을 올려 적은 계산서는 합계로 거꾸로 구하면 틀린다). */
export const supplyOfRow = (r: { total: number; supply?: number | null }): number => r.supply ?? supplyOf(r.total);

export function sumOf(rows: ReadonlyArray<Totaled>, field: 'supply' | 'total'): number | null {
  const standing = rows.filter((r) => !r.amend?.replaced);
  return standing.some((r) => r.total === null) ? null : standing.reduce((a, r) => a + (field === 'total' ? r.total! : supplyOfRow({ total: r.total!, supply: r.supply })), 0);
}

export function tally(rows: ReadonlyArray<Totaled>): string {
  const known = rows.filter((x) => x.total !== null);
  const gap = rows.length - known.length;
  return `${rows.length}건, 공급가 ${won(sumOf(known, 'supply')!)}, 합계 ${won(sumOf(known, 'total')!)}${gap ? `(금액 모르는 ${gap}건 빼고)` : ''}`;
}

export const newestFirst = <T extends { date: string }>(rows: readonly T[]): T[] => [...rows].sort((a, b) => b.date.localeCompare(a.date));

/** 방금 발급한 줄(rows는 newestFirst). 오늘 것이 아니거나, 오늘 앱 밖에서 낸 것도 있어 어느 쪽이 나중인지 모르면 null */
export function justIssued<T extends { date: string; outside?: true }>(rows: readonly T[], today: string): T | null {
  const [last] = rows;
  return last?.date === today && !rows.some((x) => x.date === today && x.outside) ? last : null;
}

export function monthOf(today: string, offset: number): string {
  const n = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1 + offset;
  return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;
}

export function periodMonths(today: string, offset: number, period: SummaryPeriod): string[] {
  const m = monthOf(today, offset);
  const year = m.slice(0, 4);
  const mo = Number(m.slice(5, 7));
  const first = period === 'year' ? 1 : period === 'quarter' ? Math.floor((mo - 1) / 3) * 3 + 1 : mo;
  const last = period === 'year' ? 12 : period === 'quarter' ? first + 2 : mo;
  return Array.from({ length: last - first + 1 }, (_, i) => `${year}-${String(first + i).padStart(2, '0')}`).filter((x) => x <= today.slice(0, 7));
}

export function periodLabel(months: readonly string[], period: SummaryPeriod): string {
  const m = months.at(-1)!;
  if (period === 'year') return `${m.slice(0, 4)}년`;
  if (period === 'quarter') return `${Math.floor((Number(m.slice(5, 7)) - 1) / 3) + 1}분기`;
  return `${Number(m.slice(5, 7))}월`;
}

export function salesOf<T extends Totaled & { date: string }>(issued: readonly T[], today: string, monthOffset: number): { title: string; rows: T[] } {
  const month = monthOf(today, monthOffset);
  const rows = newestFirst(issued.filter((x) => x.date.startsWith(`${month}-`)));
  return { title: `${Number(month.slice(5))}월 발급 ${tally(rows)}`, rows };
}
