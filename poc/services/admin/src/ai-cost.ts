import { aiCostByAccount, aiCostByDay, aiRecordedFrom, aiTotals, type SpendCap } from '@sax/svc-gateway';
import { kstDay, type Sql } from '@sax/svc-shared';

const TOP = 5;
const DAYS = 30;
const usd = (microUsd: number): number => microUsd / 1e6;
const thisMonth = (now: number) => ({ fromDay: `${kstDay(now).slice(0, 7)}-01`, toDay: kstDay(now) });
const lastMonth = (now: number) => {
  const toDay = kstDay(Date.parse(`${thisMonth(now).fromDay}T00:00:00+09:00`) - 1);
  return { fromDay: `${toDay.slice(0, 7)}-01`, toDay };
};

/** 이번 달 회원마다 쓴 달러. 쓰지 않은 회원은 없다 */
export async function monthByMember(gateway: Sql, now: number): Promise<Map<string, number>> {
  return new Map([...(await aiCostByAccount(gateway, thisMonth(now)))].map(([id, micro]) => [id, usd(micro)]));
}

/** 첫 화면: 오늘과 상한, 이번 달 합계, 지금 체험 중인 회원의 이번 달 합계, 많이 쓴 회원. since는 기록이 시작된 날 */
export async function homeAi(gateway: Sql, now: number, cap: SpendCap, membersOf: (ids: string[]) => Promise<Array<{ id: string; name: string; trial: boolean }>>) {
  const totals = await aiTotals(gateway, now, cap);
  const month = await monthByMember(gateway, now);
  const spent = (await membersOf([...month.keys()])).map((m) => ({ ...m, usd: month.get(m.id) ?? 0 }));
  return {
    usd: usd(totals.todayMicroUsd),
    capUsd: usd(totals.capMicroUsd),
    monthUsd: usd(totals.monthMicroUsd),
    trialMonthUsd: spent.reduce((a, m) => a + (m.trial ? m.usd : 0), 0),
    top: spent.filter((m) => m.usd > 0).sort((a, b) => b.usd - a.usd).slice(0, TOP).map((m) => ({ id: m.id, name: m.name, usd: m.usd })),
    since: await aiRecordedFrom(gateway),
  };
}

export async function memberAi(gateway: Sql, now: number, id: string) {
  const last = lastMonth(now);
  const month = thisMonth(now);
  const recent = kstDay(now - (DAYS - 1) * 24 * 3600_000);
  const days = await aiCostByDay(gateway, id, { fromDay: last.fromDay < recent ? last.fromDay : recent, toDay: month.toDay });
  const sum = (from: string, to: string) => usd(days.reduce((a, d) => a + (d.day >= from && d.day <= to ? d.chatMicroUsd + d.taskMicroUsd : 0), 0));
  return {
    aiUsd: sum(month.fromDay, month.toDay),
    ai: {
      lastMonthUsd: sum(last.fromDay, last.toDay),
      days: days.filter((d) => d.day >= recent).map((d) => ({ day: d.day, chatUsd: usd(d.chatMicroUsd), taskUsd: usd(d.taskMicroUsd), calls: d.calls })),
      since: await aiRecordedFrom(gateway),
    },
  };
}
