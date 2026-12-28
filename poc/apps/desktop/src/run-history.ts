import { amendCurrent, amendStateText } from '@sax/chat-core';
import type { RunHistoryRow } from '@sax/engine';
import type { LogFields } from '@sax/platform';
import { NOTE, UNKNOWN_STOP_NOTE } from './shell-runs.ts';

export type PastKind = 'issued' | 'unsure' | 'not_issued' | 'stopped_before_gate';

export interface PastRun {
  runId: string;
  kind: PastKind;
  who: string | null;
  supply: number | null;
  tax: number | null;
  total: number | null;
  day: string | null;
  time: string | null;
  approvalNo: string | null;
  documentId: string | null;
  /** 받는 곳 메일은 홈택스가 보낸다. 앱은 확인하지 않고, 받는 이메일을 넣어 발급한 건은 보냄, 비우고 발급한 건은 보내지 않음으로 둔다. */
  mail: 'sent' | 'none' | null;
  note: string | null;
  /** 원장이 발급 안 됨으로 닫은 건. 창을 맡겼던 건이라도 더 확인할 것이 없다. */
  closed?: true;
  /** 이 발급분에 나간 수정세금계산서 상태 한 마디(ADR-058 결정 7): 취소됨, 고침, "550,000원 줄임". 없으면 null. */
  amend?: string | null;
  /** 수정분이면 당초분 승인번호 */
  /** 금액을 0원까지 줄여 더 고칠 것이 없다 */
  nothingLeft?: true;
  amendOf?: string;
}

export const INVOICE_PLAYBOOK = 'hometax.invoice.issue';
/** 수정세금계산서(ADR-058). 수정분도 발급 기록의 새 줄이다(금액은 부호가 있다). */
export const AMEND_PLAYBOOK = 'hometax.invoice.amend';
export const isInvoicePlaybook = (id: string) => id === INVOICE_PLAYBOOK || id === AMEND_PLAYBOOK;


const UNSURE_TEXT = '홈택스 자료를 받으면 앱이 알아서 정리해요. 정리될 때까지 다시 발급하지 마세요.';
const STOPPED_BEFORE_GATE_TEXT = '승인 전에 앱이 꺼져 멈췄어요. 아무것도 발급하지 않았어요.';
const NOT_COMMITTED_TEXT = '발급되지 않은 것으로 판정됐어요. 홈택스에는 아무것도 발급되지 않았어요.';
const INTERRUPTED_TEXT = '앱이 꺼져 멈췄어요. 아무것도 발급하지 않았어요.';

const AFTER_COMMIT = new Set(['mail.not_confirmed', 'save_pdf.failed', 'portal.blocked_after_commit', 'post_commit.error']);

const BY_LEDGER: Record<string, { kind: PastKind; note: (code: string | null) => string | null }> = {
  committed: { kind: 'issued', note: (c) => (c && AFTER_COMMIT.has(c) ? NOTE[c]! : null) },
  in_doubt: { kind: 'unsure', note: () => UNSURE_TEXT },
  armed: { kind: 'unsure', note: () => UNSURE_TEXT },
  dispatched: { kind: 'unsure', note: () => UNSURE_TEXT },
  observed_manual: { kind: 'unsure', note: () => UNSURE_TEXT },
  not_committed: { kind: 'not_issued', note: () => NOT_COMMITTED_TEXT },
};

function beforeArm(row: RunHistoryRow): { kind: PastKind; note: string } {
  if (row.status === 'interrupted') return row.gated ? { kind: 'stopped_before_gate', note: STOPPED_BEFORE_GATE_TEXT } : { kind: 'not_issued', note: INTERRUPTED_TEXT };
  return { kind: 'not_issued', note: (row.code && NOTE[row.code]) || UNKNOWN_STOP_NOTE };
}

const KST_MS = 9 * 3_600_000;

export function pastRun(row: RunHistoryRow): PastRun {
  const by = row.ledger === null || row.onlyWindow ? null : (BY_LEDGER[row.ledger] ?? BY_LEDGER.in_doubt!);
  const { kind, note } = by ? { kind: by.kind, note: by.note(row.code) } : beforeArm(row);
  const amend = kind === 'issued' ? amendStateText(row.amend) : null;
  const ms = Date.parse(row.startedAt);
  const kst = Number.isFinite(ms) ? new Date(ms + KST_MS).toISOString() : null;
  return {
    runId: row.runId,
    kind,
    who: row.counterpartyName,
    supply: row.supply,
    tax: row.tax,
    total: row.supply !== null && row.tax !== null ? row.supply + row.tax : null,
    day: kst?.slice(0, 10) ?? null,
    time: kst?.slice(11, 16) ?? null,
    approvalNo: kind === 'issued' ? row.approvalNo : null,
    documentId: kind === 'issued' ? row.documentId : null,
    mail: kind === 'issued' ? (row.recipientEmail === false ? 'none' : 'sent') : null,
    note,
    ...(row.ledger === 'not_committed' ? { closed: true as const } : {}),
    ...(amend ? { amend } : {}),
    ...(row.amend && row.supply !== null && row.tax !== null && amendCurrent({ supply: row.supply, tax: row.tax, adjusted: row.amend.adjusted }).total <= 0 ? { nothingLeft: true as const } : {}),
    ...(row.amendOf ? { amendOf: row.amendOf } : {}),
  };
}

export function pastRuns(rows: readonly RunHistoryRow[], onBad: (runId: unknown) => void = () => {}): PastRun[] {
  const out: PastRun[] = [];
  for (const r of rows) {
    try {
      if (isInvoicePlaybook(r.playbookId)) out.push(pastRun(r));
    } catch {
      onBad(r?.runId);
    }
  }
  return out;
}

export async function readPastRuns(rpc: (method: string, params: Record<string, unknown>) => Promise<unknown>, logEvent: (name: string, data: LogFields) => void, limit = 50): Promise<PastRun[]> {
  try {
    const r = await rpc('db.query.runs.history', { limit, invoices: true });
    return pastRuns(Array.isArray(r) ? (r as RunHistoryRow[]) : [], () => logEvent('main.past_row_skipped', {}));
  } catch (e) {
    logEvent('main.past_failed', { error: String((e as Error)?.message ?? e).slice(0, 80) });
    return [];
  }
}
