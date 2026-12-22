import type { CommittedReason, Ledger, LedgerRow } from '@sax/db';
import type { EventLog } from '@sax/platform';
import type { Page } from 'playwright-core';
import { stringPattern } from '../core/conds.ts';
import { normalizeName } from '../core/constants.ts';
import { systemClock, type PageReader } from '../core/page.ts';
import { domValue } from '../core/readback.ts';
import { resolveTarget } from '../core/resolve.ts';
import { newScope } from '../core/scope.ts';
import type { SelectorDict, StepOf, Strings } from '../core/types.ts';
import { judgeReverify, resolveMatch, verifyOfIrreversible } from '../core/verify.ts';
import { IrLookupPort } from '../driver/lookup-ir.ts';
import { PlaywrightPageReader } from '../driver/reader.ts';
import { RunEnforcer } from '../enforcer.ts';
import { kstDay, type RateGuard } from '../policy.ts';
import type { PortalConfig } from '../portal.ts';
import type { RunInputsSummary } from '../run-history.ts';
import type { SignalDict } from '../signals.ts';
import type { IrPackage } from './service-ir.ts';

const REVERIFY_MAX_ROWS = 5;
const REVERIFY_BUDGET_MS = 60_000;
const UNLISTED_AFTER_MS = 60 * 60_000;
const SESSION_USER = 'hometax.header.userInfo';
const LOGIN_LINK = 'hometax.header.loginLink';
const LOGGED_OUT = 'login.loggedOut';

const SKIPS = ['package', 'no_baseline', 'sibling', 'inputs', 'later'] as const;
type Skip = (typeof SKIPS)[number];

/** checked: 이번에 조회한 행, unknown = checked − committed, skipped: 후보였지만 조회하지 않은 행. */
export type ReverifyCounts = { checked: number; committed: number; unknown: number; skipped: number };
export type ReverifyResult = ({ ok: true } & ReverifyCounts) | ({ ok: false; code: string } & ReverifyCounts);

/** 실행이 끝난 뒤 in_doubt 행을 정리한 결과. settle은 원장에 적고 저널·실행 알림까지 남긴 뒤 true, 이미 정리된 행이면 false다. */
export type Settlement = { state: 'committed'; reason: CommittedReason; ref: string } | { state: 'not_committed'; reason: 'sale_list' | 'verify' };
export type Settle = (row: LedgerRow, s: Settlement) => boolean;

interface ReverifyInput {
  page: Page;
  irs: readonly IrPackage[];
  portal: PortalConfig;
  ledger: Ledger;
  settle: Settle;
  rate: RateGuard;
  signals: SignalDict;
  profileId: string;
  log: EventLog;
  now: number;
  again: boolean;
  inputsOf(runId: string): (RunInputsSummary & { startedAt: string }) | null;
  bizNoOf(runId: string, inp: RunInputsSummary): string | null;
  bizNoHmac(bizNo: string): string;
  admit(): void;
}

interface Want {
  step: StepOf<'verify'>;
  match: Record<string, string>;
}

function wantOf(i: ReverifyInput, ir: IrPackage, row: LedgerRow): Want | null {
  const step = verifyOfIrreversible(ir.pkg.files.playbook, row.stepId);
  const inp = step ? i.inputsOf(row.runId) : null;
  const bizNo = inp ? i.bizNoOf(row.runId, inp) : null;
  const started = inp ? Date.parse(inp.startedAt) : NaN;
  if (!step || !inp || !bizNo || i.bizNoHmac(bizNo) !== row.cpBizNoHmac || !Number.isFinite(started)) return null;
  const amounts = { supply: String(inp.supply), tax: String(inp.tax), total: String(inp.supply + inp.tax) };
  const issueDate = inp.issueDate ?? kstDay(started);
  const scope = newScope({ inputs: { counterpart: { bizNo }, amounts, issueDate } });
  for (const [k, v] of Object.entries({ counterpartBizNo: bizNo, supplyAmount: amounts.supply, taxAmount: amounts.tax, totalAmount: amounts.total, issueDate })) scope.readback.set(k, v);
  const match = resolveMatch(scope, step.lookup.match);
  return match ? { step, match } : null;
}

export type PortalLogin = 'in' | 'out' | 'unknown';

/**
 * 홈택스 세션 확인이 정한 표시로만 가른다: 사용자 줄이 보이면 'in', 머리말 링크가 "로그인"이면 'out', 그 밖은 'unknown'.
 * 링크의 "로그아웃"은 화면 틀에 처음부터 들어 있고 머리말이 숨으면 글이 비어 읽혀서, 어느 쪽으로도 정하지 않는다.
 */
export async function portalLogin(reader: PageReader, dict: SelectorDict, strings: Strings): Promise<PortalLogin> {
  try {
    if (dict.entries[SESSION_USER] && (await resolveTarget(reader, dict, SESSION_USER)).ok) return 'in';
    const re = stringPattern(strings, LOGGED_OUT);
    const entry = dict.entries[LOGIN_LINK];
    if (!re || !entry) return 'unknown';
    const r = await resolveTarget(reader, dict, LOGIN_LINK);
    return r.ok && re.test(normalizeName(await domValue(reader, entry, r.t.el))) ? 'out' : 'unknown';
  } catch {
    return 'unknown';
  }
}

export async function pageLogin(page: Page, dict: SelectorDict, strings: Strings): Promise<PortalLogin> {
  if (page.isClosed()) return 'unknown';
  const reader = new PlaywrightPageReader(page);
  try {
    return await portalLogin(reader, dict, strings);
  } finally {
    await reader.dispose().catch(() => {});
  }
}

function skipOf(i: ReverifyInput, ir: IrPackage, row: LedgerRow, since: string): Skip | null {
  if (row.packageDigest !== ir.pkg.manifestDigest) return 'package';
  if (!row.baselineRefs) return 'no_baseline';
  if (i.ledger.unboundSibling(row, since)) return 'sibling';
  return null;
}

export async function reverifyInDoubt(i: ReverifyInput): Promise<ReverifyResult> {
  const today = kstDay(i.now);
  const since = new Date(Date.parse(`${today}T00:00:00+09:00`)).toISOString();
  const skipped = Object.fromEntries(SKIPS.map((k) => [k, 0])) as Record<Skip, number>;
  const batch: Array<{ row: LedgerRow; want: Want; b0: ReadonlySet<string>; ir: IrPackage }> = [];
  for (const ir of i.irs) {
    for (const row of i.ledger.inDoubt(ir.pkg.files.manifest.id, since, today, i.again)) {
      const why = skipOf(i, ir, row, since);
      const want = why ? null : wantOf(i, ir, row);
      if (why || !want) skipped[why ?? 'inputs']++;
      else if (batch.length >= REVERIFY_MAX_ROWS) skipped.later++;
      else batch.push({ row, want, b0: new Set(row.baselineRefs), ir });
    }
  }
  const n: ReverifyCounts = { checked: 0, committed: 0, unknown: 0, skipped: Object.values(skipped).reduce((a, b) => a + b, 0) };
  const done = (code?: string, extra: Record<string, string> = {}): ReverifyResult => {
    n.unknown = n.checked - n.committed;
    const why = Object.fromEntries(SKIPS.filter((k) => skipped[k]).map((k) => [`skip_${k}`, skipped[k]]));
    if (n.checked || n.skipped || code) i.log.event('run.reverify', { ...n, ...why, ...(code ? { stop: code } : {}), ...extra });
    return code ? { ok: false, code, ...n } : { ok: true, ...n };
  };
  if (!batch.length) return done();
  if (batch.some((b) => !b.ir.lookupPackages)) return done('reverify.no_lookup');
  const files = batch[0]!.ir.pkg.files;
  if ((await pageLogin(i.page, files.selectors, files.strings)) === 'out') return done('reverify.not_logged_in');
  try {
    i.admit();
  } catch (e) {
    return done((e as { code?: string }).code ?? 'policy.refused');
  }

  const enforcer = new RunEnforcer({
    guard: i.rate, clock: systemClock, mono: () => performance.now(), dict: i.signals, profileId: i.profileId,
    journal: (type, payload) => i.log.event('run.reverify_policy', { type, ...payload }),
  });
  const deadline = systemClock.now() + REVERIFY_BUDGET_MS;
  const depsOf = (ir: IrPackage) => ({
    lookup: new IrLookupPort({
      page: i.page, packages: ir.lookupPackages!, policy: enforcer, clock: systemClock, fixtureGrant: ir.fixtureGrant ?? null,
      events: { security: (code, key) => i.log.event('run.reverify_security', { code, key }), journal: (type, payload) => i.log.event('run.reverify_lookup', { type, ...payload }) },
    }),
    clock: systemClock, dict: ir.pkg.files.selectors, strings: ir.pkg.files.strings, lookups: i.portal.verify.lookups, intervalMs: i.portal.verify.intervalMs, deadline,
  });
  const deps = new Map([...new Set(batch.map((b) => b.ir))].map((ir) => [ir, depsOf(ir)]));
  const taken = i.ledger.committedRefs();
  for (const { row, want, b0, ir } of batch) {
    if (systemClock.now() >= deadline) return done('reverify.time_cap');
    n.checked++;
    const j = await judgeReverify(deps.get(ir)!, want.step, want.match, new Set([...b0, ...taken]));
    if (j.result === 'failed') return done(enforcer.halted ?? 'reverify.lookup_failed', { lookup: j.code });
    i.ledger.markReverified(row, today);
    if (j.result === 'unknown' || !i.settle(row, { state: 'committed', reason: 'reverify', ref: j.ref })) continue;
    taken.add(j.ref);
    n.committed++;
  }
  return done();
}

export interface SaleListRow {
  approvalNo: string;
  writtenOn: string;
  buyerBizNo: string;
  supply: number;
  tax: number;
}

interface SaleListPorts {
  ledger: Ledger;
  now: number;
  inputsOf(runId: string): (RunInputsSummary & { startedAt: string }) | null;
  bizNoOf(runId: string, inp: RunInputsSummary): string | null;
  bizNoHmac(bizNo: string): string;
}

interface SaleListSettleInput extends SaleListPorts {
  settle: Settle;
  log: EventLog;
  list: { from: string; to: string; rows: readonly SaleListRow[] };
}

const digitsOf = (s: string) => s.replace(/\D/g, '');
const refOf = (s: string) => s.replace(/[^0-9A-Za-z]/g, '');

type SaleListVerdict = { state: 'committed'; ref: string } | { state: 'not_committed' } | null;

function saleListVerdict(rows: readonly SaleListRow[], want: { bizNo: string; writtenOn: string; supply: number; tax: number }, b0: ReadonlySet<string>, taken: ReadonlySet<string>, settled: boolean): SaleListVerdict {
  const sameDay = rows.filter((r) => r.buyerBizNo === want.bizNo && r.writtenOn === want.writtenOn && !b0.has(r.approvalNo));
  const sameAmount = sameDay.filter((r) => r.supply === want.supply && r.tax === want.tax);
  const fresh = sameAmount.filter((r) => !taken.has(r.approvalNo));
  if (fresh.length === 1) return { state: 'committed', ref: fresh[0]!.approvalNo };
  if (settled && !sameAmount.length && sameDay.every((r) => taken.has(r.approvalNo))) return { state: 'not_committed' };
  return null;
}

interface SaleListCandidate {
  row: LedgerRow;
  bizNo: string;
  writtenOn: string;
  issuedOn: string;
  sentAt: number;
  supply: number;
  tax: number;
  b0: ReadonlySet<string>;
}

function saleListCandidates(i: SaleListPorts): SaleListCandidate[] {
  return i.ledger.openInDoubt().flatMap((row): SaleListCandidate[] => {
    const inp = i.inputsOf(row.runId);
    const bizNo = inp && row.baselineRefs ? i.bizNoOf(row.runId, inp) : null;
    const started = inp ? Date.parse(inp.startedAt) : NaN;
    if (!inp || !row.baselineRefs || !bizNo || i.bizNoHmac(bizNo) !== row.cpBizNoHmac || !Number.isFinite(started)) return [];
    const sentAt = Date.parse(row.dispatchedAt ?? row.armedAt);
    return [{
      row, bizNo: digitsOf(bizNo), writtenOn: inp.issueDate ?? kstDay(started), issuedOn: kstDay(sentAt), sentAt, supply: inp.supply, tax: inp.tax,
      b0: new Set([...row.baselineRefs, ...(inp.amendOf ? [inp.amendOf] : [])].map(refOf)),
    }];
  });
}

export function saleListNeeds(i: SaleListPorts): Array<{ writtenOn: string; issuedOn: string }> {
  return saleListCandidates(i).map(({ writtenOn, issuedOn }) => ({ writtenOn, issuedOn }));
}

export function settleInDoubtFromSaleList(i: SaleListSettleInput): { checked: number; committed: number; notCommitted: number } {
  const n = { checked: 0, committed: 0, notCommitted: 0 };
  const today = kstDay(i.now);
  const taken = new Set([...i.ledger.committedRefs()].map(refOf));
  const covers = (d: string) => i.list.from <= d && d <= i.list.to;
  for (const c of saleListCandidates(i)) {
    const settled = c.issuedOn < today && i.now - c.sentAt >= UNLISTED_AFTER_MS && covers(c.issuedOn) && covers(c.writtenOn);
    const v = saleListVerdict(i.list.rows, c, c.b0, taken, settled);
    n.checked++;
    if (!v || !i.settle(c.row, v.state === 'committed' ? { state: 'committed', reason: 'sale_list', ref: v.ref } : { state: 'not_committed', reason: 'sale_list' })) continue;
    if (v.state === 'committed') {
      taken.add(v.ref);
      n.committed++;
    } else n.notCommitted++;
  }
  if (n.checked) i.log.event('run.sale_list_settle', n);
  return n;
}
