import { amendCurrent, amendStateText, CERT_DOCS, certDocByCode, type CertPortal } from '@sax/chat-core';
import type { RunHistoryRow } from '@sax/engine';
import type { LogFields } from '@sax/platform';
import { CERT_LOOKED, CERT_MISSING_NOTE, CERT_NO_REASON, CERT_REFUSED, CERT_REFUSED_NOTE, NOTE, portalWords, UNKNOWN_STOP_NOTE } from './shell-runs.ts';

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

const kstOf = (startedAt: string): { day: string | null; time: string | null } => {
  const ms = Date.parse(startedAt);
  const kst = Number.isFinite(ms) ? new Date(ms + KST_MS).toISOString() : null;
  return { day: kst?.slice(0, 10) ?? null, time: kst?.slice(11, 16) ?? null };
};

export function pastRun(row: RunHistoryRow): PastRun {
  const by = row.ledger === null || row.onlyWindow ? null : (BY_LEDGER[row.ledger] ?? BY_LEDGER.in_doubt!);
  const { kind, note } = by ? { kind: by.kind, note: by.note(row.code) } : beforeArm(row);
  const amend = kind === 'issued' ? amendStateText(row.amend) : null;
  return {
    runId: row.runId,
    kind,
    who: row.counterpartyName,
    supply: row.supply,
    tax: row.tax,
    total: row.supply !== null && row.tax !== null ? row.supply + row.tax : null,
    ...kstOf(row.startedAt),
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

export type PastDocKind = PastKind | 'applied';

/** 지난 증명서 실행. 세금계산서가 아니라 거래처, 금액, 승인번호가 없다. 앱을 다시 켠 뒤에도 활동 기록에 보인다 */
export interface PastDoc {
  runId: string;
  kind: PastDocKind;
  name: string;
  portal: CertPortal;
  day: string | null;
  time: string | null;
  documentId: string | null;
  note: string | null;
}

/**
 * 증명서는 이 실행이 문서함에 넣은 서류가 있으면 발급 완료다. 없으면 지금도 참인 말만 한다(ADR-104):
 * 포털이 거절했거나 신청 전에 멈췄으면 발급 안 함, 신청이 나갔는지 모르면 확인 필요, 신청이 나갔으면 신청함.
 * 서류가 이 실행에 달려 있지 않은 까닭(받지 못했다, 받고 지웠다, 같은 파일이 이미 있었다)은 기록으로 가를 수 없다.
 * 그래서 신청하지 않고 찾아 받기만 한 실행이 서류 없이 잘 끝난 줄은 말할 것이 없어 넣지 않는다.
 */
function docEnd(row: RunHistoryRow): { kind: PastDocKind; note: string | null } | null {
  if (row.documentId !== null) return { kind: 'issued', note: null };
  const refused = row.code ? CERT_REFUSED[row.code] : undefined;
  if (refused) return { kind: 'not_issued', note: refused === CERT_NO_REASON ? CERT_REFUSED_NOTE : `${CERT_REFUSED_NOTE} ${refused}` };
  const by = row.ledger === null ? null : (BY_LEDGER[row.ledger] ?? BY_LEDGER.in_doubt!);
  if (by?.kind === 'not_issued') return { kind: 'not_issued', note: by.note(row.code) };
  if (by?.kind === 'unsure' || (!by && row.status === 'in_doubt')) return { kind: 'unsure', note: CERT_MISSING_NOTE };
  if (by) return { kind: 'applied', note: null };
  if (CERT_LOOKED.has(row.code ?? '')) return { kind: 'not_issued', note: CERT_MISSING_NOTE };
  if (row.status === 'success' || row.status === 'completed_with_issues') return null;
  return beforeArm(row);
}

/** 증명서 목록에 없는 플레이북(발급목록 조회 같은 앱 속 일)과 말할 것이 없는 실행은 활동 기록에 넣지 않는다 */
export function pastDoc(row: RunHistoryRow): PastDoc | null {
  const def = certDocByCode(row.playbookId);
  if (!def) return null;
  const end = docEnd(row);
  if (!end) return null;
  return { runId: row.runId, kind: end.kind, name: def.name, portal: def.portal, ...kstOf(row.startedAt), documentId: row.documentId, note: end.note === null ? null : portalWords(def.portal, end.note) };
}

export function pastDocs(rows: readonly RunHistoryRow[], onBad: (runId: unknown) => void = () => {}): PastDoc[] {
  const out: PastDoc[] = [];
  for (const r of rows) {
    try {
      const d = pastDoc(r);
      if (d) out.push(d);
    } catch {
      onBad(r?.runId);
    }
  }
  return out;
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

const CERT_PLAYBOOKS = CERT_DOCS.map((d) => d.playbookId);

/** 최근 증명서 실행을 limit건까지 읽는다. 세금계산서 실행에 밀려 빠지지 않게 증명서 플레이북 안에서 센다 */
export async function readPastDocs(rpc: (method: string, params: Record<string, unknown>) => Promise<unknown>, logEvent: (name: string, data: LogFields) => void, limit = 50): Promise<PastDoc[]> {
  try {
    const r = await rpc('db.query.runs.history', { limit, playbooks: CERT_PLAYBOOKS });
    return pastDocs(Array.isArray(r) ? (r as RunHistoryRow[]) : [], () => logEvent('main.past_row_skipped', {}));
  } catch (e) {
    logEvent('main.past_failed', { error: String((e as Error)?.message ?? e).slice(0, 80) });
    return [];
  }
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
