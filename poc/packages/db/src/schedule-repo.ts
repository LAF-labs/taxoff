import type { Db } from './open.ts';
import { ValidationError } from './repo.ts';

const need = (ok: boolean, code: string): void => {
  if (!ok) throw new ValidationError(code);
};

/** 설정 키(D07 §2 끝: 프로필마다) */
export const DAEMON_SETTING_KEYS = {
  reminderDay: (profileId: string) => `profile.${profileId}.bundle.reminderDay`,
  halfYearWithholding: (profileId: string) => `profile.${profileId}.payroll.halfYearWithholding`,
} as const;
/** bundle.reminderDay 기본값(설정 전): 매달 5일 */
export const DEFAULT_REMINDER_DAY = 5;

export interface DaemonSettings {
  reminderDay: number;
  halfYearWithholding: boolean;
}

export interface DaemonProfileInputs {
  profileId: string;
  settings: DaemonSettings;
  bundleSentPeriods: string[];
  cardFetchedOn: string | null;
}

const kstDay = (iso: string): string => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 10);

/** 데몬 설정 읽기·쓰기. 값은 정수·불리언만 */
export class DaemonSettingsRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  private read(key: string): unknown {
    const v = this.db.prepare('SELECT value_json FROM settings WHERE key = ?').pluck().get(key) as string | undefined;
    if (v === undefined) return undefined;
    try {
      return JSON.parse(v) as unknown;
    } catch {
      return undefined;
    }
  }

  private write(key: string, value: unknown): void {
    if (value === undefined) this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
    else this.db.prepare('INSERT INTO settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json').run(key, JSON.stringify(value));
  }

  get(profileId: string): DaemonSettings {
    const k = DAEMON_SETTING_KEYS;
    const day = this.read(k.reminderDay(profileId));
    const half = this.read(k.halfYearWithholding(profileId));
    const int = (v: unknown, lo: number, hi: number): v is number => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
    return {
      reminderDay: int(day, 1, 28) ? day : DEFAULT_REMINDER_DAY,
      halfYearWithholding: half === true,
    };
  }

  set(profileId: string, patch: { reminderDay?: number | null; halfYearWithholding?: boolean | null }): DaemonSettings {
    const k = DAEMON_SETTING_KEYS;
    const int = (v: number | null | undefined, lo: number, hi: number, code: string) => need(v === undefined || v === null || (Number.isInteger(v) && v >= lo && v <= hi), code);
    int(patch.reminderDay, 1, 28, 'bad_reminder_day');
    need(patch.halfYearWithholding === undefined || patch.halfYearWithholding === null || typeof patch.halfYearWithholding === 'boolean', 'bad_half_year');
    this.db.transaction(() => {
      if (patch.reminderDay !== undefined) this.write(k.reminderDay(profileId), patch.reminderDay ?? undefined);
      if (patch.halfYearWithholding !== undefined) this.write(k.halfYearWithholding(profileId), patch.halfYearWithholding ?? undefined);
    })();
    return this.get(profileId);
  }
}

/** 데몬 ProfileSnapshot 중 db에서 바로 읽는 칸. 엔진은 missing(@sax/bundle missingReport)만 더한다 */
export function daemonProfileInputs(db: Db, profileId: string): DaemonProfileInputs {
  const sent = db
    .prepare(`SELECT DISTINCT period FROM bundle_exports WHERE profile_id = ? AND sent_marked_at IS NOT NULL AND period NOT LIKE 'payroll:%' ORDER BY period`)
    .pluck()
    .all(profileId) as string[];
  const last = db.prepare('SELECT completed_at FROM card_fetches WHERE profile_id = ? ORDER BY completed_at DESC LIMIT 1').pluck().get(profileId) as string | undefined;
  return {
    profileId,
    settings: new DaemonSettingsRepo(db).get(profileId),
    bundleSentPeriods: sent,
    cardFetchedOn: last ? kstDay(last) : null,
  };
}
