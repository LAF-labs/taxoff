/** 한국 시간 오늘(UTC+9, 서머타임 없음) */
export function kstToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
}
