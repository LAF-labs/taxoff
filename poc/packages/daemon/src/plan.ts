import type { MissingReport } from '@sax/bundle';
import { assertSafePayload, TITLE_KEY, type DaemonNotification } from './notification.ts';
import { addMonths, daysBetween, dayOf, isDate, lastDayOf, MONTH_RE } from './time.ts';
import { DEFAULT_WINDOW, type RunWindow } from './window.ts';

/** 프로필 하나의 데몬 입력. 엔진 읽기 전용 질의로 모은다(main은 DB 키가 없다, D10 §3) */
export interface ProfileSnapshot {
  profileId: string;
  settings: {
    reminderDay: number;
    halfYearWithholding: boolean;
  };
  bundleSentPeriods: readonly string[];
  missing: MissingReport | null;
  cardFetchedOn: string | null;
}

export interface PlannedNotification {
  notification: DaemonNotification;
  window: RunWindow;
  priority: number;
}

export interface Plan {
  notifications: PlannedNotification[];
}

/**
 * 오늘 기준 꾸러미 알림 정보. 알림 달이 아니면 null.
 * 반기납부면 1월(지난해 7~12월)·7월(1~6월)에만 알린다. period는 꾸러미 달(알림 달의 전달)이다.
 */
export function bundlePeriod(today: string, reminderDay: number, halfYear: boolean): { period: string; remindOn: string; until: string } | null {
  const month = today.slice(0, 7);
  if (halfYear && !['01', '07'].includes(month.slice(5, 7))) return null;
  const remindOn = dayOf(month, Number.isFinite(reminderDay) ? reminderDay : 1);
  const until = lastDayOf(month);
  if (today < remindOn || today > until) return null;
  return { period: addMonths(month, -1), remindOn, until };
}

function push(out: PlannedNotification[], n: DaemonNotification, window: RunWindow, priority: number) {
  assertSafePayload(n.payload as unknown as Record<string, unknown>);
  out.push({ notification: n, window, priority });
}

/** 프로필 하나의 오늘 알림 후보 */
export function planNotifications(s: ProfileSnapshot, today: string): Plan {
  if (!isDate(today)) throw new Error('daemon.invalid_today');
  const out: PlannedNotification[] = [];
  const defaultWindow = (): RunWindow => ({ ...DEFAULT_WINDOW, days: [...DEFAULT_WINDOW.days] });

  const bp = bundlePeriod(today, s.settings.reminderDay, s.settings.halfYearWithholding);
  if (bp && MONTH_RE.test(bp.period)) {
    const firstOfMonth = `${today.slice(0, 7)}-01`;
    const key = `${s.profileId}:${bp.period}`;
    const missing = s.missing && s.missing.month === bp.period ? s.missing : null;
    if (!s.bundleSentPeriods.includes(bp.period)) {
      push(
        out,
        {
          id: `bundle.ready:${key}`,
          kind: 'bundle.ready',
          profileId: s.profileId,
          dueOn: bp.remindOn,
          title: TITLE_KEY['bundle.ready'],
          payload: { month: bp.period, halfYear: s.settings.halfYearWithholding },
          target: { to: 'view', view: 'bundle' },
        },
        defaultWindow(),
        100,
      );
    }
    const pr = missing?.payroll;
    if (pr) {
      push(
        out,
        {
          id: `payroll.unconfirmed:${key}`,
          kind: 'payroll.unconfirmed',
          profileId: s.profileId,
          dueOn: bp.remindOn,
          title: TITLE_KEY['payroll.unconfirmed'],
          payload: { month: bp.period, state: pr.state, employeesWithoutLine: Math.min(pr.employeesWithoutLine.length, 999) },
          target: { to: 'view', view: 'payroll' },
        },
        defaultWindow(),
        101,
      );
    }
    const fetched = isDate(s.cardFetchedOn) ? s.cardFetchedOn : null;
    if (!fetched || fetched < firstOfMonth) {
      push(
        out,
        {
          id: `card.stale:${key}`,
          kind: 'card.stale',
          profileId: s.profileId,
          dueOn: bp.remindOn,
          title: TITLE_KEY['card.stale'],
          payload: { daysSinceFetch: fetched ? Math.min(daysBetween(fetched, today), 999) : null },
          target: { to: 'view', view: 'card' },
        },
        defaultWindow(),
        102,
      );
    }
  }

  out.sort((a, b) => a.priority - b.priority || a.notification.id.localeCompare(b.notification.id));
  return { notifications: out };
}
