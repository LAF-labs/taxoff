import { CHAT_TEXT_MAX } from '@sax/chat-core';
import type { Db } from './open.ts';
import { ValidationError } from './repo.ts';

export type ChatSide = 'me' | 'app';

export const CHAT_CARD_STATUSES = ['done', 'stopped', 'failed', 'refused'] as const;
export type ChatCardStatus = (typeof CHAT_CARD_STATUSES)[number];

/** 끝난 발급 카드 한 장(ADR-075 결정 2, 2026-12-15 고침): 다시 켠 뒤 대화 기록에 한 줄로 그릴 만큼만. */
export interface ChatCard {
  id: string;
  status: ChatCardStatus;
  total: number | null;
  cert: { name: string | null; portal: string | null } | null;
  amend: { view: { title: string | null; icon: string | null } } | null;
  counterparty: { name: string | null } | null;
}

export interface ChatLogItem {
  seq: number;
  at: number;
  side: ChatSide;
  text: string;
  card?: ChatCard;
}

export interface ChatLogPage {
  items: ChatLogItem[];
  more: boolean;
}

export const CHAT_LOG_PAGE_MAX = 100;
const CHAT_CARD_MAX = 2000;

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const isCardStatus = (v: unknown): v is ChatCardStatus => CHAT_CARD_STATUSES.includes(v as ChatCardStatus);
function chatCard(v: unknown): ChatCard {
  const c = v as Partial<Record<keyof ChatCard, unknown>> | null;
  if (!c || typeof c !== 'object' || typeof c.id !== 'string' || !c.id || !isCardStatus(c.status)) throw new ValidationError('bad_chat_card');
  if (c.total !== null && c.total !== undefined && !Number.isFinite(c.total)) throw new ValidationError('bad_chat_card');
  const cert = c.cert as { name?: unknown; portal?: unknown } | null | undefined;
  const amend = c.amend as { view?: { title?: unknown; icon?: unknown } } | null | undefined;
  const cp = c.counterparty as { name?: unknown } | null | undefined;
  return {
    id: c.id,
    status: c.status,
    total: typeof c.total === 'number' ? c.total : null,
    cert: cert ? { name: str(cert.name), portal: str(cert.portal) } : null,
    amend: amend?.view ? { view: { title: str(amend.view.title), icon: str(amend.view.icon) } } : null,
    counterparty: cp ? { name: str(cp.name) } : null,
  };
}

export class ChatLogRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  append(side: ChatSide, text: string, at: number, card: unknown = null): ChatLogItem {
    if (side !== 'me' && side !== 'app') throw new ValidationError('bad_chat_side');
    if (typeof text !== 'string' || !text.trim() || text.length > CHAT_TEXT_MAX) throw new ValidationError('bad_chat_text');
    if (!Number.isSafeInteger(at) || at <= 0) throw new ValidationError('bad_chat_at');
    const kept = card === null || card === undefined ? null : chatCard(card);
    const json = kept ? JSON.stringify(kept) : null;
    if (json && json.length > CHAT_CARD_MAX) throw new ValidationError('bad_chat_card');
    const seq = Number(this.db.prepare('INSERT INTO chat_messages(at, side, text, card) VALUES(?, ?, ?, ?)').run(at, side, text, json).lastInsertRowid);
    return kept ? { seq, at, side, text, card: kept } : { seq, at, side, text };
  }

  page(before: number | null, limit: number): ChatLogPage {
    if (before !== null && !Number.isSafeInteger(before)) throw new ValidationError('bad_chat_before');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > CHAT_LOG_PAGE_MAX) throw new ValidationError('bad_chat_limit');
    const rows = this.db
      .prepare('SELECT seq, at, side, text, card FROM chat_messages WHERE seq < ? ORDER BY seq DESC LIMIT ?')
      .all(before ?? Number.MAX_SAFE_INTEGER, limit + 1) as Array<ChatLogItem & { card: string | null }>;
    const items = rows.slice(0, limit).reverse().map(({ card, ...it }) => (card ? { ...it, card: JSON.parse(card) as ChatCard } : it));
    return { items, more: rows.length > limit };
  }
}
