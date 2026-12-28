import type { Page } from 'playwright-core';
import { foldSheets } from '../amend-state.ts';
import { saleListPlan } from '../bank/hometax-sync.ts';
import type { ActResult } from '../core/page.ts';
import { readWhole, type ReportSinkItem } from '../core/report-steps.ts';
import { flattenSteps } from '../driver/lookup-ir.ts';
import { openLookupPopup } from '../driver/lookup.ts';
import type { RunEnforcer } from '../enforcer.ts';
import type { IrPackage } from './service-ir.ts';

type Row = Record<string, unknown>;
const key = (v: unknown) => (typeof v === 'string' ? v.replace(/[^0-9A-Za-z]/g, '') : '');
const won = (v: unknown) => (Number.isSafeInteger(v) ? (v as number) : null);

export interface AmendedOriginal {
  approvalNo: string;
  issueDate: string;
  bizNo: string;
  supply: number;
  tax: number;
  /** 이 계산서가 잘못 적음으로 새로 끊은 것이면 앞선 당초분 */
  amendOf: string | null;
  /** 앱이 아는, 이미 나간 금액 바뀜과 반품 수정분의 합 */
  adjusted: { supply: number; tax: number };
}

export interface SaleListInput {
  page: Page;
  ir: IrPackage;
  policy: RunEnforcer;
  runId: string;
  from: string;
  today: string;
  signal: AbortSignal;
}

/** 당초분을 쓴 날부터 오늘까지의 홈택스 매출 목록을 새 창에서 다 읽는다. 쓰던 작성 화면은 떠나지 않는다. 한 구간이라도 못 읽으면 null. */
export async function readSaleList(i: SaleListInput): Promise<ReportSinkItem[] | null> {
  const verify = [...flattenSteps(i.ir.pkg.files.playbook.steps)].find((s) => s.type === 'verify');
  const list = verify && i.ir.lookupPackages?.get(verify.lookup.playbook)?.files.playbook.steps[0];
  if (!i.ir.report || list?.type !== 'goto' || !(await i.policy.beforeAction('navigate', i.signal)).ok) return null;
  const popup = await openLookupPopup(i.page, list.url, 10_000, i.signal).catch(() => null);
  if (!popup) return null;
  try {
    const out: ReportSinkItem[] = [];
    for (const { from, to } of saleListPlan(i.from, i.today)) {
      const rows = i.signal.aborted ? null : await readWhole(i.ir.report, { runId: i.runId, stepId: 'amend_check', kind: 'sale_invoice', from, to, popup: true });
      if (!rows) return null;
      out.push({ kind: 'sale_invoice', from, to, rows });
    }
    return out;
  } finally {
    await popup.close().catch(() => {});
  }
}

/** 당초분에 이어진 수정분 전부. 홈택스 목록은 수정분의 당초 승인번호에 처음 계산서가 아니라 바로 앞 계산서를 적으므로, 수정분을 고친 수정분까지 따라간다 */
function chained(no: string, rows: readonly Row[]): Row[] {
  const nos = new Set([no]);
  const out = new Set<Row>();
  for (let more = true; more; ) {
    more = false;
    for (const r of rows) {
      if (out.has(r) || !r.amendOf || !nos.has(key(r.amendOf))) continue;
      out.add(r);
      if (key(r.approvalNo)) nos.add(key(r.approvalNo));
      more = true;
    }
  }
  return [...out];
}

/** 방금 읽은 홈택스 목록으로 본 당초분이 앱이 아는 그대로인가. 이미 고치거나 취소한 계산서를 또 고치지 않는다(홈택스는 막지 않는다, 실측 2026-12-23). */
export function amendedOnHometax(o: AmendedOriginal, rows: readonly Row[]): ActResult {
  const no = key(o.approvalNo);
  const originals = rows.filter((r) => key(r.approvalNo) === no);
  const [original] = originals;
  if (!original || originals.length > 1 || original.supply !== o.supply || original.tax !== o.tax || original.buyerBizNo !== o.bizNo) return { ok: false, code: 'assert.original_mismatch' };
  if (original.amendOf === undefined) return { ok: false, code: 'verify.baseline_missing' };
  if (key(original.amendOf) !== key(o.amendOf)) return { ok: false, code: 'assert.original_mismatch' };
  if (rows.some((r) => r.buyerBizNo === o.bizNo && !r.amendOf && (r.amendOf === undefined || (won(r.total) ?? -1) < 0))) return { ok: false, code: 'amend.unconfirmed' };
  const now = foldSheets(o, chained(no, rows).map((r) => ({ supply: won(r.supply), tax: won(r.tax) })));
  if (now.unconfirmed) return { ok: false, code: 'amend.unconfirmed' };
  if (now.replaced) return { ok: false, code: 'amend.already_replaced' };
  if (now.cancelled) return { ok: false, code: 'amend.already_cancelled' };
  if (now.adjusted.supply !== o.adjusted.supply || now.adjusted.tax !== o.adjusted.tax) return { ok: false, code: 'assert.original_mismatch' };
  return { ok: true };
}
