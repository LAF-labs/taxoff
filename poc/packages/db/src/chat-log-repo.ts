import type { Db } from './open.ts';
import { ValidationError } from './repo.ts';

export type ChatSide = 'me' | 'app';

export interface ChatLogItem {
  seq: number;
  at: number;
  side: ChatSide;
  text: string;
}

export interface ChatLogPage {
  items: ChatLogItem[];
  more: boolean;
}

export const CHAT_LOG_TEXT_MAX = 4000;
export const CHAT_LOG_PAGE_MAX = 100;

export class ChatLogRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  append(side: ChatSide, text: string, at: number): ChatLogItem {
    if (side !== 'me' && side !== 'app') throw new ValidationError('bad_chat_side');
    if (typeof text !== 'string' || !text.trim() || text.length > CHAT_LOG_TEXT_MAX) throw new ValidationError('bad_chat_text');
    if (!Number.isSafeInteger(at) || at <= 0) throw new ValidationError('bad_chat_at');
    const seq = Number(this.db.prepare('INSERT INTO chat_messages(at, side, text) VALUES(?, ?, ?)').run(at, side, text).lastInsertRowid);
    return { seq, at, side, text };
  }

  page(before: number | null, limit: number): ChatLogPage {
    if (before !== null && !Number.isSafeInteger(before)) throw new ValidationError('bad_chat_before');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > CHAT_LOG_PAGE_MAX) throw new ValidationError('bad_chat_limit');
    const rows = this.db
      .prepare('SELECT seq, at, side, text FROM chat_messages WHERE seq < ? ORDER BY seq DESC LIMIT ?')
      .all(before ?? Number.MAX_SAFE_INTEGER, limit + 1) as ChatLogItem[];
    return { items: rows.slice(0, limit).reverse(), more: rows.length > limit };
  }
}
