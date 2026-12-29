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

export type AmendLinks = ReadonlyMap<string, string | null>;
type LinkRow = { approvalNo: string; amendOf?: string | null | undefined; total: number };
const bare = (no: string) => no.replace(/[^0-9A-Za-z]/g, '');

export function withLinks(known: AmendLinks, rows: readonly LinkRow[]): Map<string, string | null> {
  const out = new Map(known);
  for (const r of rows) if (r.amendOf || (r.amendOf === null && r.total > 0)) out.set(bare(r.approvalNo), r.amendOf && bare(r.amendOf));
  return out;
}

export function amendLinks(db: Db): Map<string, string | null> {
  const rows = db.prepare(`SELECT verify_ref AS approvalNo, NULL AS amendOf, 1 AS total FROM irreversible_log WHERE state = 'committed' AND verify_ref IS NOT NULL AND run_id NOT IN (SELECT run_id FROM invoice_amends)
    UNION ALL SELECT original_approval_no, NULL, 1 FROM invoice_amends WHERE state <> 'failed'
    UNION ALL SELECT approval_no, original_approval_no, 1 FROM invoice_amends WHERE approval_no IS NOT NULL
    UNION ALL SELECT approval_no, amend_of, total FROM receivables WHERE kind = 'sale' AND approval_no IS NOT NULL`).all() as LinkRow[];
  return withLinks(withLinks(new Map(), rows.filter((r) => !r.amendOf)), rows.filter((r) => r.amendOf));
}

export function amendChain(no: string, links: AmendLinks): { up: string[]; whole: boolean } {
  const up = [bare(no)];
  for (let of = links.get(up[0]!); of !== null; of = links.get(of)) {
    if (of === undefined || up.includes(of)) return { up, whole: false };
    up.push(of);
  }
  return { up, whole: true };
}

function cutsOf(db: Db): Map<string, string | null> {
  const rows = db.prepare(`SELECT approval_no AS no, amend_of AS amendOf, supply < 0 OR NOT EXISTS (SELECT 1 FROM receivables m WHERE m.kind = 'sale' AND m.amend_of = r.amend_of AND m.supply < 0 AND m.supply = coalesce((SELECT -o.supply FROM receivables o WHERE o.kind = 'sale' AND o.approval_no = r.amend_of), m.supply)) AS cut
      FROM receivables r WHERE kind = 'sale' AND amend_of IS NOT NULL AND approval_no IS NOT NULL
    UNION ALL SELECT approval_no, original_approval_no, what <> 'wrong_entry' FROM invoice_amends WHERE state <> 'failed' AND approval_no IS NOT NULL`).all() as Array<{ no: string; amendOf: string; cut: number }>;
  return new Map(rows.map((r) => [portalApprovalNo(r.no), r.cut ? portalApprovalNo(r.amendOf) : null]));
}

function amendedOf(no: string, cuts: ReadonlyMap<string, string | null>): string {
  const seen = new Set<string>();
  for (let of = portalApprovalNo(no); ; of = cuts.get(of)!) {
    if (!cuts.get(of) || seen.has(of)) return of;
    seen.add(of);
  }
}

/** 이 계산서가 수정분이면 그 당초 승인번호. reissued는 잘못 적음으로 새로 끊은 계산서다. 그것만 다시 고치거나 취소한다 */
export function amendmentOf(db: Db, approvalNo: string): { of: string; reissued: boolean } | null {
  const no = portalApprovalNo(approvalNo);
  const mine = new AmendRepo(db).all().find((a) => a.approvalNo && portalApprovalNo(a.approvalNo) === no);
  if (mine) return { of: mine.originalApprovalNo, reissued: mine.state === 'committed' && mine.blockKey === 'replace' };
  const rows = db.prepare(`SELECT approval_no AS no, amend_of AS amendOf, supply FROM receivables WHERE kind = 'sale' AND amend_of IS NOT NULL AND approval_no IS NOT NULL`).all() as Array<{ no: string; amendOf: string; supply: number | null }>;
  const amendOf = rows.find((r) => portalApprovalNo(r.no) === no)?.amendOf;
  if (!amendOf) return null;
  const cuts = cutsOf(db);
  const of = amendedOf(amendOf, cuts);
  const positive = rows.map((r) => ({ ...r, no: portalApprovalNo(r.no) })).filter((r) => amendedOf(r.amendOf, cuts) === of && (r.supply ?? 0) > 0 && !cuts.get(r.no)).map((r) => r.no);
  return { of: portalApprovalNo(amendOf), reissued: amendStates(db).get(of)?.replaced === true && positive.length === 1 && positive[0] === no };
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
  const rows = db.prepare(`SELECT profile_id AS pid, approval_no AS no, amend_of AS amendOf, supply, tax FROM receivables WHERE kind = 'sale' AND amend_of IS NOT NULL AND run_id IS NULL`).all() as Array<Sheet & { pid: string; no: string; amendOf: string }>;
  const original = db.prepare(`SELECT o.supply - (SELECT coalesce(sum(a.supply), 0) FROM receivable_adjusts a WHERE a.receivable_id = o.id) AS supply,
      o.tax - (SELECT coalesce(sum(a.tax), 0) FROM receivable_adjusts a WHERE a.receivable_id = o.id) AS tax
    FROM receivables o WHERE o.profile_id = ? AND o.kind = 'sale' AND o.approval_no = ?`);
  const cuts = cutsOf(db);
  const outside = new Map<string, { original: Sheet | null; sheets: Sheet[] }>();
  for (const r of rows) {
    if (mine.has(portalApprovalNo(r.no))) continue;
    const of = amendedOf(r.amendOf, cuts);
    const x = outside.get(of) ?? { original: (original.get(r.pid, bare(of)) as Sheet | undefined) ?? null, sheets: [] };
    x.sheets.push(r);
    outside.set(of, x);
  }
  for (const [of, x] of outside) out.set(of, foldSheets(x.original, x.sheets, out.get(of)));
  return out;
}
