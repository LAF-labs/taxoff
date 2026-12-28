import type { CommittedReason, Ledger, LedgerRow } from '@sax/db';
import type { EventLog } from '@sax/platform';
import type { Page } from 'playwright-core';
import { amendChain, withLinks, type AmendLinks } from '../amend-state.ts';
import { stringPattern } from '../core/conds.ts';
import { normalizeName } from '../core/constants.ts';
import { systemClock, type PageReader } from '../core/page.ts';
import { domValue } from '../core/readback.ts';
import { resolveTarget } from '../core/resolve.ts';
import { newScope } from '../core/scope.ts';
import type { SelectorDict, StepOf, Strings } from '../core/types.ts';
import { judgeReverify, resolveMatch, verifyOfIrreversible } from '../core/verify.ts';
import { openLookupPopup } from '../driver/lookup.ts';
import { IrLookupPort } from '../driver/lookup-ir.ts';
import { PortalClock } from '../driver/portal-clock.ts';
import { PlaywrightPageReader } from '../driver/reader.ts';
import { RunEnforcer } from '../enforcer.ts';
import { kstDay, type RateGuard } from '../policy.ts';
import type { PortalConfig } from '../portal.ts';
import type { RunInputsSummary } from '../run-history.ts';
import type { SignalDict } from '../signals.ts';
import type { IrPackage } from './service-ir.ts';

const REVERIFY_MAX_ROWS = 5;
const REVERIFY_BUDGET_MS = 60_000;
const FORM_WAIT_MS = 30_000;
const UNLISTED_AFTER_MS = 60 * 60_000;
const SESSION_USER = 'hometax.header.userInfo';
const LOGIN_LINK = 'hometax.header.loginLink';
const LOGGED_OUT = 'login.loggedOut';

const SKIPS = ['package', 'no_baseline', 'sibling', 'inputs', 'later'] as const;
type Skip = (typeof SKIPS)[number];

/** checked: 이번에 조회한 행, unknown = checked − committed − notCommitted, skipped: 후보였지만 조회하지 않은 행. */
export type ReverifyCounts = { checked: number; committed: number; notCommitted: number; unknown: number; skipped: number };
export type ReverifyResult = ({ ok: true } & ReverifyCounts) | ({ ok: false; code: string } & ReverifyCounts);

/** 실행이 끝난 뒤 in_doubt 행을 정리한 결과. settle은 원장에 적고 저널·실행 알림까지 남긴 뒤 true, 이미 정리된 행이면 false다. */
export type Settlement = { state: 'committed'; reason: CommittedReason; ref: string } | { state: 'not_committed'; reason: 'sale_list' | 'verify' | 'window' };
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
  bizNo: string;
  log: EventLog;
  now: number;
  again: boolean;
  endedAt(runId: string): string | null;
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

/** 지금 홈택스에 로그인된 사업자 번호: 발급 화면을 새 창으로 열어, 홈택스가 공급자 칸에 채운 번호를 읽고 창을 닫는다. 쓰던 화면은 떠나지 않는다. 읽지 못하면 null. */
export async function loggedInBizNo(page: Page, ir: IrPackage, policy: RunEnforcer): Promise<string | null> {
  const { playbook, selectors } = ir.pkg.files;
  const form = playbook.steps.find((s): s is StepOf<'checkpoint'> => s.type === 'checkpoint' && s.name === 'form');
  const key = form && 'textMatches' in form.expect ? form.expect.textMatches.target : '';
  const entry = selectors.entries[key];
  if (!form?.url || !entry || !(await policy.beforeAction('navigate')).ok) return null;
  const popup = await openLookupPopup(page, form.url, 10_000).catch(() => null);
  if (!popup) return null;
  const reader = new PlaywrightPageReader(popup);
  try {
    for (const until = systemClock.now() + FORM_WAIT_MS; systemClock.now() < until; await systemClock.sleep(500)) {
      const r = await resolveTarget(reader, selectors, key);
      const shown = r.ok ? digitsOf(await domValue(reader, entry, r.t.el)) : '';
      if (shown.length === 10) return shown;
    }
    return null;
  } catch {
    return null;
  } finally {
    await reader.dispose().catch(() => {});
    await popup.close().catch(() => {});
  }
}

/** 앱은 누르지 않았고 홈택스 창만 맡긴 줄. 기준선이 없으면 맡기기 전에 목록을 읽지 못한 것이라, 목록에 있는 건이 이 줄의 건인지 알 수 없다. */
const onlyWindow = (row: LedgerRow): boolean => row.reason === 'window';

function skipOf(i: ReverifyInput, ir: IrPackage, row: LedgerRow, since: string): Skip | null {
  if (row.packageDigest !== ir.pkg.manifestDigest) return 'package';
  if (!row.baselineRefs && !onlyWindow(row)) return 'no_baseline';
  if (i.ledger.unboundSibling(row, since)) return 'sibling';
  return null;
}

/** 맡긴 창이 닫힌 지 얼마나 됐나. 실행이 끝난 때를 모르면 아직 열려 있는 것으로 본다. */
function closedFor(i: ReverifyInput, row: LedgerRow): number {
  const ended = Date.parse(i.endedAt(row.runId) ?? '');
  return Number.isFinite(ended) ? i.now - Math.max(ended, Date.parse(row.armedAt)) : -1;
}

export async function reverifyInDoubt(i: ReverifyInput): Promise<ReverifyResult> {
  const today = kstDay(i.now);
  const since = new Date(Date.parse(`${today}T00:00:00+09:00`)).toISOString();
  const skipped = Object.fromEntries(SKIPS.map((k) => [k, 0])) as Record<Skip, number>;
  const batch: Array<{ row: LedgerRow; want: Want; b0: ReadonlySet<string> | null; ir: IrPackage }> = [];
  for (const ir of i.irs) {
    for (const row of i.ledger.inDoubt(ir.pkg.files.manifest.id, since, today, i.again)) {
      const why = skipOf(i, ir, row, since);
      const want = why ? null : wantOf(i, ir, row);
      if (why || !want) skipped[why ?? 'inputs']++;
      else if (batch.length >= REVERIFY_MAX_ROWS) skipped.later++;
      else batch.push({ row, want, b0: row.baselineRefs && new Set(row.baselineRefs), ir });
    }
  }
  const n: ReverifyCounts = { checked: 0, committed: 0, notCommitted: 0, unknown: 0, skipped: Object.values(skipped).reduce((a, b) => a + b, 0) };
  const done = (code?: string, extra: Record<string, string> = {}): ReverifyResult => {
    n.unknown = n.checked - n.committed - n.notCommitted;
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
  const portalClock = new PortalClock(i.page.context(), files.manifest.domains, systemClock);
  /** 목록은 지금 로그인된 사업자가 오늘(포털 날짜) 발급한 것만 보여 준다. 그날 맡긴 이 사업자의 줄이 아니면 목록에 없는 것이 근거가 아니다. */
  let mine: Promise<boolean> | null = null;
  const listCovers = async (row: LedgerRow): Promise<boolean> =>
    kstDay(Date.parse(row.portalAt ?? row.armedAt)) === kstDay(portalClock.now() ?? systemClock.now()) &&
    (await (mine ??= loggedInBizNo(i.page, i.irs[0]!, enforcer).then((no) => {
      if (no !== i.bizNo) i.log.event('run.reverify_login', { result: no === null ? 'unreadable' : 'other_business' });
      return no === i.bizNo;
    })));
  const deps = new Map([...new Set(batch.map((b) => b.ir))].map((ir) => [ir, depsOf(ir)]));
  const taken = i.ledger.committedRefs();
  try {
    for (const { row, want, b0, ir } of batch) {
      if (systemClock.now() >= deadline) return done('reverify.time_cap');
      n.checked++;
      const j = await judgeReverify(deps.get(ir)!, want.step, want.match, new Set([...(b0 ?? []), ...taken]));
      if (j.result === 'failed') return done(enforcer.halted ?? 'reverify.lookup_failed', { lookup: j.code });
      i.ledger.markReverified(row, today);
      if (j.result === 'absent' && onlyWindow(row) && closedFor(i, row) >= want.step.lookup.notCommittedPolicy.minElapsedMs && (await listCovers(row))) {
        if (i.settle(row, { state: 'not_committed', reason: 'window' })) n.notCommitted++;
      } else if (j.result !== 'absent' && i.inputsOf(row.runId)?.amendOf) {
        n.skipped++;
      } else if (j.result === 'committed' && b0 && i.settle(row, { state: 'committed', reason: 'reverify', ref: j.ref })) {
        taken.add(j.ref);
        n.committed++;
      }
    }
    return done();
  } finally {
    portalClock.dispose();
  }
}

export interface SaleListRow {
  approvalNo: string;
  writtenOn: string;
  buyerBizNo: string;
  supply: number;
  tax: number;
  amendOf?: string | null | undefined;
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
  links?: AmendLinks;
  /** mine: 이 사업자의 목록인 것을 확인했다. 아니면 목록에 없는 것이 발급 안 됨의 근거가 아니다. */
  list: { from: string; to: string; rows: readonly SaleListRow[]; mine: boolean };
}

const digitsOf = (s: string) => s.replace(/\D/g, '');
const refOf = (s: string) => s.replace(/[^0-9A-Za-z]/g, '');

type SaleListVerdict = { state: 'committed'; ref: string } | { state: 'not_committed' } | null;

type Kin = 'own' | 'above' | 'other' | 'unknown';

function kinOf(r: SaleListRow, original: string, links: AmendLinks): Kin {
  if (!original) return r.amendOf ? 'other' : 'own';
  const { up, whole } = amendChain(r.approvalNo, links);
  if (up.includes(original)) return 'own';
  const above = amendChain(original, links).up;
  if (up.slice(1).some((no) => above.includes(no))) return 'above';
  return whole ? 'other' : 'unknown';
}

function saleListVerdict(rows: readonly SaleListRow[], want: Pick<SaleListCandidate, 'amendOf' | 'bizNo' | 'writtenOn' | 'issuedOn' | 'supply' | 'tax' | 'b0' | 'onlyWindow'>, links: AmendLinks, taken: ReadonlySet<string>, settled: boolean): SaleListVerdict {
  const unseen = rows.flatMap((r) => {
    const kin = want.b0.has(r.approvalNo) ? 'other' : kinOf(r, want.amendOf, links);
    return kin === 'other' ? [] : [{ ...r, kin }];
  });
  type Row = (typeof unseen)[number];
  const buyer = (r: Row) => r.buyerBizNo === want.bizNo;
  const day = (r: Row) => r.writtenOn === want.writtenOn;
  const amount = (r: Row) => r.supply === want.supply && r.tax === want.tax;
  const onDay = (r: Row) => r.approvalNo.startsWith(digitsOf(want.issuedOn));
  const same = unseen.filter((r) => buyer(r) && day(r) && amount(r));
  const fresh = same.filter((r) => !taken.has(r.approvalNo) && (r.kin === 'own' || (r.kin === 'above' && onDay(r))));
  if (fresh.length === 1) return { state: 'committed', ref: fresh[0]!.approvalNo };
  const original = rows.find((r) => r.approvalNo === want.amendOf);
  const minus = (r: Row) => r.kin === 'own' && want.supply > 0 && r.supply < 0 && (!original || (r.writtenOn === original.writtenOn && r.supply === -original.supply && r.tax === -original.tax));
  const later = (r: Row) => r.kin === 'own' && !!want.amendOf && r.approvalNo.slice(0, 8) >= digitsOf(want.issuedOn);
  const near = unseen.filter((r) => (want.onlyWindow ? [buyer(r), day(r), amount(r)].filter((x) => !x).length <= 1 || (buyer(r) && onDay(r)) || later(r) : (r.kin !== 'above' && buyer(r) && day(r)) || minus(r)));
  if (settled && !same.length && near.every((r) => taken.has(r.approvalNo))) return { state: 'not_committed' };
  return null;
}

interface SaleListCandidate {
  row: LedgerRow;
  amendOf: string;
  bizNo: string;
  writtenOn: string;
  issuedOn: string;
  sentAt: number;
  supply: number;
  tax: number;
  b0: ReadonlySet<string>;
  /** 맡기기 전 목록이 없어, 목록에 있는 건을 이 줄의 건으로 적을 수 없다. */
  blind: boolean;
  onlyWindow: boolean;
}

function saleListCandidates(i: SaleListPorts): SaleListCandidate[] {
  return i.ledger.openInDoubt().flatMap((row): SaleListCandidate[] => {
    const inp = i.inputsOf(row.runId);
    const blind = !row.baselineRefs;
    const bizNo = inp && (!blind || onlyWindow(row)) ? i.bizNoOf(row.runId, inp) : null;
    const started = inp ? Date.parse(inp.startedAt) : NaN;
    if (!inp || !bizNo || i.bizNoHmac(bizNo) !== row.cpBizNoHmac || !Number.isFinite(started)) return [];
    const sentAt = Date.parse(row.dispatchedAt ?? row.armedAt);
    return [{
      row, amendOf: refOf(inp.amendOf ?? ''), bizNo: digitsOf(bizNo), writtenOn: inp.issueDate ?? kstDay(started), issuedOn: kstDay(sentAt), sentAt, supply: inp.supply, tax: inp.tax,
      blind, onlyWindow: onlyWindow(row), b0: new Set([...(row.baselineRefs ?? []), ...(inp.amendOf ? [inp.amendOf] : [])].map(refOf)),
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
  const links = withLinks(i.links ?? new Map(), i.list.rows.map((r) => ({ ...r, total: r.supply + r.tax })));
  for (const c of saleListCandidates(i)) {
    const settled = i.list.mine && c.issuedOn < today && i.now - c.sentAt >= UNLISTED_AFTER_MS && covers(c.issuedOn) && covers(c.writtenOn);
    const v = saleListVerdict(i.list.rows, c, links, taken, settled);
    n.checked++;
    if (!v || (c.blind && v.state === 'committed') || !i.settle(c.row, v.state === 'committed' ? { state: 'committed', reason: 'sale_list', ref: v.ref } : { state: 'not_committed', reason: 'sale_list' })) continue;
    if (v.state === 'committed') {
      taken.add(v.ref);
      n.committed++;
    } else n.notCommitted++;
  }
  if (n.checked) i.log.event('run.sale_list_settle', n);
  return n;
}
