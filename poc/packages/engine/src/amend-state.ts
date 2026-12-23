import { AmendRepo, portalApprovalNo, type Db } from '@sax/db';

/** 당초분 하나에 걸린 수정 상태(ADR-058 결정 7). 발급이 확정된 수정분만 센다. adjusted는 금액 바뀜, 반품 수정분의 합(음수)이다. */
export interface RunHistoryAmend {
  cancelled: boolean;
  replaced: boolean;
  /** 발급됐는지 아직 모르거나 금액을 읽지 못한 수정분이 있다. */
  unconfirmed: boolean;
  adjusted: Amounts;
}

interface Amounts {
  supply: number;
  tax: number;
}
type Sheet = { supply: number | null; tax: number | null };
const known = (s: Sheet | null): s is Amounts => !!s && Number.isSafeInteger(s.supply) && Number.isSafeInteger(s.tax);
const none = (): RunHistoryAmend => ({ cancelled: false, replaced: false, unconfirmed: false, adjusted: { supply: 0, tax: 0 } });

/** 홈택스 목록이 당초 승인번호로 이어 준 수정분들을 읽어 당초분의 상태로 만든다. from은 이미 아는 수정 상태다 */
export function foldSheets(original: Sheet | null, sheets: readonly Sheet[], from: RunHistoryAmend = none()): RunHistoryAmend {
  const out = { ...from, adjusted: { ...from.adjusted } };
  if (!sheets.length) return out;
  if (!known(original) || !sheets.every(known)) return { ...out, unconfirmed: true };
  if (sheets.some((s) => s.supply === -original.supply && s.tax === -original.tax)) {
    if (sheets.some((s) => s.supply + s.tax > 0)) out.replaced = true;
    else out.cancelled = true;
    return out;
  }
  for (const s of sheets) out.adjusted = { supply: out.adjusted.supply + s.supply, tax: out.adjusted.tax + s.tax };
  if (original.supply + original.tax + out.adjusted.supply + out.adjusted.tax <= 0) out.cancelled = true;
  return out;
}

/** 당초 승인번호별 수정 상태: 앱에서 낸 것과, 받은 홈택스 목록에 있는 앱 밖에서 낸 것 */
export function amendStates(db: Db): Map<string, RunHistoryAmend> {
  const out = new Map<string, RunHistoryAmend>();
  const mine = new Set<string>();
  for (const a of new AmendRepo(db).all()) {
    if (a.approvalNo) mine.add(portalApprovalNo(a.approvalNo));
    const m = out.get(a.originalApprovalNo) ?? none();
    if (a.state !== 'committed') m.unconfirmed = true;
    else if (a.blockKey === 'full_cancel') m.cancelled = true;
    else if (a.blockKey === 'replace') m.replaced = true;
    else m.adjusted = { supply: m.adjusted.supply + a.supply, tax: m.adjusted.tax + a.tax };
    out.set(a.originalApprovalNo, m);
  }
  const rows = db.prepare(`SELECT r.approval_no AS no, r.amend_of AS amendOf, r.supply, r.tax,
      o.supply - (SELECT coalesce(sum(a.supply), 0) FROM receivable_adjusts a WHERE a.receivable_id = o.id) AS oSupply,
      o.tax - (SELECT coalesce(sum(a.tax), 0) FROM receivable_adjusts a WHERE a.receivable_id = o.id) AS oTax
    FROM receivables r LEFT JOIN receivables o ON o.profile_id = r.profile_id AND o.kind = 'sale' AND o.approval_no = r.amend_of
    WHERE r.kind = 'sale' AND r.amend_of IS NOT NULL AND r.run_id IS NULL`).all() as Array<Sheet & { no: string; amendOf: string; oSupply: number | null; oTax: number | null }>;
  const outside = new Map<string, { original: Sheet; sheets: Sheet[] }>();
  for (const r of rows) {
    if (mine.has(portalApprovalNo(r.no))) continue;
    const of = portalApprovalNo(r.amendOf);
    const x = outside.get(of) ?? { original: { supply: r.oSupply, tax: r.oTax }, sheets: [] };
    x.sheets.push(r);
    outside.set(of, x);
  }
  for (const [of, x] of outside) out.set(of, foldSheets(x.original, x.sheets, out.get(of)));
  return out;
}
