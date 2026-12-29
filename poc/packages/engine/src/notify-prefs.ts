import { NOTIFY_KEYS, type NotifyKey } from '@sax/chat-core';

export { NOTIFY_KEYS, type NotifyKey };

export interface NotifyPrefs {
  off: NotifyKey[];
}

export const emptyNotifyPrefs = (): NotifyPrefs => ({ off: [] });
export const isNotifyKey = (v: unknown): v is NotifyKey => (NOTIFY_KEYS as readonly unknown[]).includes(v);

export function notifyPrefs(v: unknown): NotifyPrefs | null {
  if (typeof v !== 'object' || v === null) return null;
  const { off } = v as Record<string, unknown>;
  return Array.isArray(off) && off.every(isNotifyKey) ? { off: [...new Set(off)] } : null;
}
