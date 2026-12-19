import { NOTIFY_KEYS, type NotifyKey } from '@sax/chat-core';

export { NOTIFY_KEYS, type NotifyKey };

export interface NotifyPrefs {
  off: NotifyKey[];
  last: Partial<Record<NotifyKey, string>>;
}

export const NOTIFY_LAST_MAX = 200;
export const emptyNotifyPrefs = (): NotifyPrefs => ({ off: [], last: {} });
export const isNotifyKey = (v: unknown): v is NotifyKey => (NOTIFY_KEYS as readonly unknown[]).includes(v);

export function notifyPrefs(v: unknown): NotifyPrefs | null {
  if (typeof v !== 'object' || v === null) return null;
  const { off, last } = v as Record<string, unknown>;
  if (!Array.isArray(off) || !off.every(isNotifyKey) || typeof last !== 'object' || last === null || Array.isArray(last)) return null;
  const entries = Object.entries(last);
  if (!entries.every(([k, t]) => isNotifyKey(k) && typeof t === 'string' && t.length > 0 && t.length <= NOTIFY_LAST_MAX)) return null;
  return { off: [...new Set(off)], last: Object.fromEntries(entries) };
}
