import { kstDay, type Sql } from '@sax/svc-shared';
import { GATEWAY, WEEKLY, limitWeek } from './constants.ts';

const DAY_MS = 24 * 3600_000;

export interface DayRange {
  fromDay: string;
  toDay: string;
}

/** 하루 전체 상한의 재료: 바닥 금액과 회원 한 명의 한 주 한도(마이크로 달러) */
export interface SpendCap {
  floorMicroUsd: number;
  weeklyMicroUsd: number;
}

const monthStart = (now: number): string => `${kstDay(now).slice(0, 7)}-01`;

export async function recordUsage(q: Sql, u: { accountId: string; now: number; kind: 'chat' | 'task'; inputTokens: number; outputTokens: number; costMicroUsd: number }): Promise<void> {
  await q.run(
    'INSERT INTO usage_by_day (account_id, day, kind, calls, input_tokens, output_tokens, cost_micro_usd) VALUES ($1, $2, $3, 1, $4, $5, $6) ON CONFLICT (account_id, day, kind) DO UPDATE SET calls = usage_by_day.calls + 1, input_tokens = usage_by_day.input_tokens + $4, output_tokens = usage_by_day.output_tokens + $5, cost_micro_usd = usage_by_day.cost_micro_usd + $6',
    [u.accountId, kstDay(u.now), u.kind, u.inputTokens, u.outputTokens, u.costMicroUsd],
  );
}

export async function weekChatCost(db: Sql, accountId: string, now: number): Promise<number> {
  const r = await db.one<{ c: number | null }>("SELECT SUM(cost_micro_usd) AS c FROM usage_by_day WHERE account_id = $1 AND kind = 'chat' AND day >= $2", [accountId, limitWeek(now).week]);
  return Number(r?.c ?? 0);
}

export async function monthTokens(db: Sql, accountId: string, now: number): Promise<number> {
  const r = await db.one<{ t: number | null }>('SELECT SUM(input_tokens + output_tokens) AS t FROM usage_by_day WHERE account_id = $1 AND day >= $2', [accountId, monthStart(now)]);
  return Number(r?.t ?? 0);
}

export async function todayCost(db: Sql, now: number): Promise<number> {
  const r = await db.one<{ c: number | null }>('SELECT SUM(cost_micro_usd) AS c FROM usage_by_day WHERE day = $1', [kstDay(now)]);
  return Number(r?.c ?? 0);
}

/**
 * 모든 회원을 합친 하루 상한. 어제까지 30일 안에 AI를 쓴 회원마다 하루치 주간 한도(1/7)의 두 배씩 잡고, 바닥 금액보다 작아지지 않는다.
 * 오늘 쓴 회원은 세지 않는다: 하루에 계정이 몰려 생겨도 그날 상한은 그대로이고, 값은 하루 동안 바뀌지 않는다.
 */
export async function dailyCap(db: Sql, now: number, cap: SpendCap): Promise<number> {
  const r = await db.one<{ n: number }>('SELECT COUNT(DISTINCT account_id) AS n FROM usage_by_day WHERE day >= $1 AND day < $2', [kstDay(now - GATEWAY.capMemberDays * DAY_MS), kstDay(now)]);
  return Math.max(cap.floorMicroUsd, Math.floor((Number(r?.n ?? 0) * cap.weeklyMicroUsd * 2) / 7));
}

/** 기간(KST 날짜, 양 끝 포함)에 회원마다 쓴 금액. 쓰지 않은 회원은 없다 */
export async function aiCostByAccount(db: Sql, r: DayRange): Promise<Map<string, number>> {
  const rows = await db.all<{ account_id: string; c: number }>('SELECT account_id, SUM(cost_micro_usd) AS c FROM usage_by_day WHERE day >= $1 AND day <= $2 GROUP BY account_id', [r.fromDay, r.toDay]);
  return new Map(rows.map((x) => [x.account_id, Number(x.c)]));
}

/** 한 회원의 날짜별 금액과 호출 수(최근 날부터). 쓰지 않은 날은 없다 */
export async function aiCostByDay(db: Sql, accountId: string, r: DayRange): Promise<Array<{ day: string; chatMicroUsd: number; taskMicroUsd: number; calls: number }>> {
  const rows = await db.all<{ day: string; chat: number; task: number; calls: number }>(
    "SELECT day, SUM(CASE WHEN kind = 'chat' THEN cost_micro_usd ELSE 0 END) AS chat, SUM(CASE WHEN kind = 'task' THEN cost_micro_usd ELSE 0 END) AS task, SUM(calls) AS calls FROM usage_by_day WHERE account_id = $1 AND day >= $2 AND day <= $3 GROUP BY day ORDER BY day DESC",
    [accountId, r.fromDay, r.toDay],
  );
  return rows.map((x) => ({ day: x.day, chatMicroUsd: Number(x.chat), taskMicroUsd: Number(x.task), calls: Number(x.calls) }));
}

export async function aiTotals(db: Sql, now: number, cap: SpendCap): Promise<{ todayMicroUsd: number; monthMicroUsd: number; capMicroUsd: number }> {
  const month = await db.one<{ c: number | null }>('SELECT SUM(cost_micro_usd) AS c FROM usage_by_day WHERE day >= $1', [monthStart(now)]);
  return { todayMicroUsd: await todayCost(db, now), monthMicroUsd: Number(month?.c ?? 0), capMicroUsd: await dailyCap(db, now, cap) };
}

/** 기록이 시작된 날. 이보다 앞선 날이 든 기간의 합계는 일부만 센 값이다 */
export async function aiRecordedFrom(db: Sql): Promise<string | null> {
  return (await db.one<{ d: string | null }>('SELECT MIN(day) AS d FROM usage_by_day'))?.d ?? null;
}

export async function sweepUsage(db: Sql, now: number): Promise<void> {
  await db.run('DELETE FROM usage_by_day WHERE day < $1', [kstDay(now - GATEWAY.usageRetentionDays * DAY_MS)]);
}

export const weeklyBudgetMicroUsd = (w: { krw: number; krwPerUsd: number } = WEEKLY): number => (w.krw / w.krwPerUsd) * 1_000_000;

const amount = (body: unknown, key: string): number | null => {
  const v = (body as { data?: Record<string, unknown> } | null)?.data?.[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};

/**
 * OpenRouter 잔액(달러)과 이 키의 이번 달 청구액. 키가 없으면 null, 읽지 못한 값은 그 칸만 null이다(조직 계정은 보통 키로 잔액을 읽지 못한다).
 * OpenRouter의 한 달은 UTC라 매월 1일 한국 시간 9시에 바뀐다.
 */
export async function openRouterAccount(env: NodeJS.ProcessEnv, fetchFn: typeof fetch = fetch): Promise<{ balanceUsd: number | null; monthUsd: number | null } | null> {
  const key = env.OPENROUTER_API_KEY;
  if (!key) return null;
  const read = async (path: string): Promise<unknown> => {
    try {
      const res = await fetchFn(`https://openrouter.ai/api/v1/${path}`, { headers: { authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(8_000) });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  };
  const [credits, own] = await Promise.all([read('credits'), read('key')]);
  const bought = amount(credits, 'total_credits');
  const used = amount(credits, 'total_usage');
  return { balanceUsd: bought === null || used === null ? null : bought - used, monthUsd: amount(own, 'usage_monthly') };
}
