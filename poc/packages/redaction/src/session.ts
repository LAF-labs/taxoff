import { Redactor, type RedactorOptions } from './apply.ts';

const KST_MS = 9 * 3_600_000;
const DAY_MS = 86_400_000;
export const CHAT_SCOPE_IDLE_MS = 15 * 60 * 1000;
export const chatDayOf = (ms: number): number => Math.floor((ms + KST_MS) / DAY_MS);
export const nextChatDayAt = (ms: number): number => (chatDayOf(ms) + 1) * DAY_MS - KST_MS;

interface Entry {
  redactor: Redactor;
  profileId: string;
  lastActive: number;
}

export class ChatTokenMaps {
  private readonly items = new Map<string, Entry>();
  private readonly now: () => number;
  readonly discarded: { day: number; profile_switch: number; ended: number } = { day: 0, profile_switch: 0, ended: 0 };

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  get(chatSessionId: string, profileId: string, opts: RedactorOptions = {}): Redactor {
    const t = this.now();
    const cur = this.items.get(chatSessionId);
    if (cur) {
      const reason = cur.profileId !== profileId ? 'profile_switch' : chatDayOf(cur.lastActive) !== chatDayOf(t) ? 'day' : null;
      if (!reason) {
        cur.lastActive = t;
        return cur.redactor;
      }
      cur.redactor.map.clear();
      this.discarded[reason]++;
    }
    const redactor = new Redactor({ chatSessionId }, opts);
    this.items.set(chatSessionId, { redactor, profileId, lastActive: t });
    return redactor;
  }

  end(chatSessionId: string): void {
    const cur = this.items.get(chatSessionId);
    if (!cur) return;
    cur.redactor.map.clear();
    this.items.delete(chatSessionId);
    this.discarded.ended++;
  }

  sweep(): void {
    const t = this.now();
    for (const [id, e] of this.items) if (chatDayOf(e.lastActive) !== chatDayOf(t)) {
      e.redactor.map.clear();
      this.items.delete(id);
      this.discarded.day++;
    }
  }

  get size(): number {
    return this.items.size;
  }
}
