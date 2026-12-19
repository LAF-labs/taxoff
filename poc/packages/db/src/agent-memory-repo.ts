import { AGENT_MEMORY_BODY_MAX, AGENT_MEMORY_MAX, MEMORY_DUE_KEEP_DAYS, MEMORY_LAYERS, MEMORY_UNDATED_KEEP_DAYS, type MemoryLayer } from '@sax/chat-core';
import type { Db } from './open.ts';
import { ValidationError } from './repo.ts';

/** 대화 기억 노트 한 줄(ADR-088 결정 3). body는 사장님 말을 값으로 바꾼 글이고, due는 상황 노트의 날이다 */
export interface AgentMemoryNote {
  id: number;
  layer: MemoryLayer;
  body: string;
  due: string | null;
  updatedAt: number;
}

const DAY_MS = 86_400_000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const COLUMNS = 'id, layer, body, due, updated_at AS updatedAt';

export class AgentMemoryRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  /** 선호 노트 먼저, 그다음 상황 노트, 쓴 차례대로 */
  list(): AgentMemoryNote[] {
    return this.db.prepare(`SELECT ${COLUMNS} FROM agent_memory ORDER BY layer = 'situation', id`).all() as AgentMemoryNote[];
  }

  get(id: number): AgentMemoryNote | null {
    return (this.db.prepare(`SELECT ${COLUMNS} FROM agent_memory WHERE id = ?`).get(id) as AgentMemoryNote | undefined) ?? null;
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM agent_memory').get() as { n: number }).n;
  }

  /** id가 null이면 새로 쓰고, 있으면 그 노트를 바꾼다. 상한을 넘는 새 노트는 받지 않는다(memory_full) */
  write(n: { id: number | null; layer: MemoryLayer; body: string; due: string | null; at: number }): AgentMemoryNote {
    if (!(MEMORY_LAYERS as readonly string[]).includes(n.layer)) throw new ValidationError('bad_memory_layer');
    const body = typeof n.body === 'string' ? n.body.trim() : '';
    if (!body || [...body].length > AGENT_MEMORY_BODY_MAX) throw new ValidationError('bad_memory_body');
    if (n.due !== null && (n.layer !== 'situation' || !ISO_DAY.test(n.due))) throw new ValidationError('bad_memory_due');
    if (!Number.isSafeInteger(n.at) || n.at <= 0) throw new ValidationError('bad_memory_at');
    if (n.id !== null) {
      const changed = this.db.prepare('UPDATE agent_memory SET layer = ?, body = ?, due = ?, updated_at = ? WHERE id = ?').run(n.layer, body, n.due, n.at, n.id).changes;
      if (!changed) throw new ValidationError('no_such_note');
      return this.get(n.id)!;
    }
    if (this.count() >= AGENT_MEMORY_MAX) throw new ValidationError('memory_full');
    const id = Number(this.db.prepare('INSERT INTO agent_memory(layer, body, due, updated_at) VALUES(?, ?, ?, ?)').run(n.layer, body, n.due, n.at).lastInsertRowid);
    return this.get(id)!;
  }

  forget(id: number): boolean {
    return this.db.prepare('DELETE FROM agent_memory WHERE id = ?').run(id).changes > 0;
  }

  forgetAll(): number {
    return Number(this.db.prepare('DELETE FROM agent_memory').run().changes);
  }

  /** 지난 상황 노트를 지운다: 말한 날 뒤 7일이 지났거나, 날 없이 쓴 지 90일이 지난 것. 선호 노트는 두고 */
  sweep(today: string, now: number): number {
    if (!ISO_DAY.test(today)) throw new ValidationError('bad_memory_today');
    const cutoff = new Date(Date.parse(`${today}T00:00:00Z`) - MEMORY_DUE_KEEP_DAYS * DAY_MS).toISOString().slice(0, 10);
    const old = now - MEMORY_UNDATED_KEEP_DAYS * DAY_MS;
    return Number(this.db.prepare(`DELETE FROM agent_memory WHERE layer = 'situation' AND ((due IS NOT NULL AND due < ?) OR (due IS NULL AND updated_at < ?))`).run(cutoff, old).changes);
  }
}
