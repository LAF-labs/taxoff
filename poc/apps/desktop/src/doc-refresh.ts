import { CERT_DOCS, needsPersonalLogin } from '@sax/chat-core';
import type { DocRefresh, DocumentView } from '@sax/engine';
import type { RunView } from './shell-model.ts';

export type { DocRefresh };

export const REFRESH_MONTHS = 3;

export interface CertRow {
  code: string;
  name: string;
  docIds: string[];
  on: boolean;
  dueOn: string | null;
  due: boolean;
  failedToday: boolean;
  failure: string | null;
}

export function addMonths(day: string, months: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

type VaultDoc = Pick<DocumentView, 'id' | 'docType' | 'issuedOn' | 'createdAt'>;

export function certRows(list: readonly DocRefresh[], docs: readonly VaultDoc[], today: string, soleProprietor: boolean): CertRow[] {
  return CERT_DOCS.filter((def) => def.portal === 'hometax' && !needsPersonalLogin(def, soleProprietor)).flatMap((def) => {
    const mine = docs.filter((d) => d.docType === def.docType).sort((a, b) => (b.issuedOn ?? '').localeCompare(a.issuedOn ?? '') || b.createdAt.localeCompare(a.createdAt));
    const r = list.find((x) => x.code === def.code);
    if (!mine.length && !r) return [];
    const fileOn = mine.find((d) => d.issuedOn && d.issuedOn <= today)?.issuedOn ?? null;
    const lastOn = [fileOn, r?.issuedOn ?? null].filter((d): d is string => !!d).sort().at(-1) ?? null;
    const dueOn = r ? (lastOn ? addMonths(lastOn, REFRESH_MONTHS) : today) : null;
    return [{
      code: def.code,
      name: def.name,
      docIds: mine.map((d) => d.id),
      on: !!r,
      dueOn,
      due: !!dueOn && dueOn <= today,
      failedToday: r?.failedOn === today,
      failure: r?.failedOn && r.failedOn > (fileOn ?? '') ? (r.failure ?? null) : null,
    }];
  });
}

export function keepIssuedOn(list: readonly DocRefresh[], docType: string, issuedOn: string | null): DocRefresh[] | null {
  const code = CERT_DOCS.find((def) => def.docType === docType)?.code;
  const r = list.find((x) => x.code === code);
  if (!r || !issuedOn || (r.issuedOn && r.issuedOn >= issuedOn)) return null;
  return list.map((x) => (x === r ? { ...x, issuedOn } : x));
}

export function nextToRun(rows: readonly CertRow[]): CertRow | null {
  return rows.filter((s) => s.on && s.due && !s.failedToday).sort((a, b) => a.dueOn!.localeCompare(b.dueOn!))[0] ?? null;
}

export type RefreshEnd = { ok: true } | { ok: false; failure: string; wait: boolean };

/** wait: 신청이 나갔는데 PDF를 못 받았다(ADR-062, ADR-104). 다음 날 또 신청하지 않고 석 달 뒤로 미룬다. */
export function refreshEndOf(r: Pick<RunView, 'status' | 'stoppedNote' | 'replaced' | 'inDoubt' | 'certEnd'>): RefreshEnd | null {
  if (r.replaced) return null;
  if (r.status === 'done') return { ok: true };
  if (r.status === 'attention' || r.status === 'stopped') return { ok: false, failure: (r.stoppedNote ?? '').slice(0, 200) || 'stopped', wait: r.inDoubt === true || !!r.certEnd };
  return null;
}

export const refreshEndKey = (r: Pick<RunView, 'status' | 'inDoubt'>): string => `${r.status}:${r.inDoubt === true}`;

export function settleRefresh(list: readonly DocRefresh[], code: string, end: RefreshEnd, today: string): DocRefresh[] {
  return list.map((x) => {
    if (x.code !== code) return x;
    const kept = !end.ok && end.wait ? { issuedOn: today } : x.issuedOn ? { issuedOn: x.issuedOn } : {};
    return end.ok ? { code, purpose: x.purpose, submitTo: x.submitTo, ...kept } : { ...x, ...kept, failedOn: today, failure: end.failure };
  });
}
