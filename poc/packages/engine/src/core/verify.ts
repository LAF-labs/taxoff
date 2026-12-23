import { FORCED_STOPS } from './interp.ts';
import { normalizeName } from './constants.ts';
import type { VerifyResult } from './machine.ts';
import type { Clock, PageReader } from './page.ts';
import { compileRe2 } from './re2.ts';
import { normalizeFor } from './readback.ts';
import { readRef, scalar, type RunScope } from './scope.ts';
import type { Handler } from './steps.ts';
import { untilStop } from './stop.ts';
import type { FailSignal, Lookup, PlaybookIR, Policy, RowPattern, RowStateRule, SelectorDict, Step, StepOf, Strings } from './types.ts';
import { flatten } from './cfg.ts';

/** 조회 행: 열 이름(fieldKey·approvalNo) → 화면 문구. */
export type LookupRow = Readonly<Record<string, string>>;

export interface LookupRequest {
  stepId: string;
  playbook: string;
  match: Readonly<Record<string, string>>;
  window: Lookup['window'];
  purpose: 'prior' | 'baseline' | 'verify' | 'reverify';
}

/** more: 목록이 한 화면을 넘어 최근 것만 읽었다(뒤에 더 있다). */
export type LookupResult = { ok: true; rows: readonly LookupRow[]; more?: boolean } | { ok: false; code: string };

export interface LookupPort {
  /** signal이 멈추면 부른 쪽은 이 답을 더 기다리지 않는다. 열던 창은 포트가 뒤에서 닫는다. */
  run(req: LookupRequest, signal?: AbortSignal): Promise<LookupResult>;
  /** 목록 확인(purpose prior, verify)이 끝났다: 되풀이해 쓰던 조회 창을 닫는다. */
  release?(): Promise<void>;
}

/** 승인번호 열(B 집합의 원소, bind의 원천). */
export const VERIFY_ID_COLUMN = 'approvalNo';
/** 조회가 이만큼 연속 실패하면 더 조회하지 않는다(H01Runner VERIFY_FAILS_IN_A_ROW). */
export const VERIFY_FAILS_IN_A_ROW = 3;
/** 다시 조회하는 간격: 첫 간격부터 두 배씩, 상한(D03 §5.6 10·20·40초). */
export const VERIFY_INTERVALS = Object.freeze({ firstMs: 10_000, capMs: 40_000 });
/**
 * 사후 부수효과 확인(baseline:none, 골든 s33 메일 발송)은 첫 조회 전과 조회 사이를 첫 간격의 이 배수로 둔다(운영 10초 → 30초).
 * 홈택스 메일 발송 결과는 발급 뒤 수십 초 걸려 생긴다(실화면 2026-11-17: 공급받는자 메일 도착 뒤 공급자 메일 41초). 곧바로·10초마다 조회하면
 * 조회 창만 여러 번 열린다(대표 실기기 피드백 2026-11-18 "발급 뒤 확인이 5~10번"). 상한(maxMs)과 판정 규칙은 그대로다.
 */
export const POST_EFFECT_SPACING = 3;

export interface VerifyJudgement {
  result: VerifyResult;
  ref?: string;
}

/** 실행 하나의 verify 기록: 기준선·클릭 시각·클릭 전 실패 신호·판정 근거. */
export class VerifyBook {
  private readonly baselines = new Map<string, ReadonlySet<string>>();
  private readonly nears = new Map<string, ReadonlySet<string>>();
  private readonly dispatches = new Map<string, { at: number; failBefore: ReadonlySet<string> }>();
  private readonly refs = new Map<string, string>();
  private readonly lists = new Map<string, { first: ReadonlySet<string>; last: ReadonlySet<string> }>();

  /** 이 실행이 읽은 목록: 신청은 전체(서류 이름과 상관없이), 계산서는 부탁한 건을 고쳐서 발급했을 수 있는 것까지(nearIds). 처음 읽은 것과 마지막에 읽은 것만 둔다. */
  setListed(verifyId: string, ids: ReadonlySet<string>): void {
    this.lists.set(verifyId, { first: this.lists.get(verifyId)?.first ?? ids, last: ids });
  }
  firstListed(verifyId: string): ReadonlySet<string> | undefined {
    return this.lists.get(verifyId)?.first;
  }
  /** 처음 읽은 뒤에 새로 생긴 신청. */
  listedSince(verifyId: string): string[] {
    const l = this.lists.get(verifyId);
    return l ? [...l.last].filter((n) => !l.first.has(n)) : [];
  }
  setBaseline(verifyId: string, ids: ReadonlySet<string>): void {
    this.baselines.set(verifyId, ids);
  }
  baseline(verifyId: string): ReadonlySet<string> | undefined {
    return this.baselines.get(verifyId);
  }
  setNear(verifyId: string, ids: ReadonlySet<string>): void {
    this.nears.set(verifyId, ids);
  }
  near(verifyId: string): ReadonlySet<string> | undefined {
    return this.nears.get(verifyId);
  }
  markDispatched(verifyId: string, at: number, failBefore: ReadonlySet<string>): void {
    this.dispatches.set(verifyId, { at, failBefore });
  }
  forgetDispatch(verifyId: string): void {
    this.dispatches.delete(verifyId);
  }
  dispatch(verifyId: string): { at: number; failBefore: ReadonlySet<string> } | undefined {
    return this.dispatches.get(verifyId);
  }
  setRef(verifyId: string, ref: string): void {
    this.refs.set(verifyId, ref);
  }
  ref(verifyId: string): string | undefined {
    return this.refs.get(verifyId);
  }
}

export interface VerifyDeps {
  lookup: LookupPort;
  book: VerifyBook;
  page: PageReader;
  clock: Clock;
  dict: SelectorDict;
  strings: Strings;
  scope: RunScope;
  policy: () => Policy['verify'];
  intervals?: { firstMs: number; capMs: number };
  /** 지금의 포털 시각(epoch ms), 모르면 null. */
  portalNow?: () => number | null;
}

const INPUT_OF: Readonly<Record<string, string>> = {
  '$readback.certDoc': '$inputs.certDoc',
  '$readback.counterpartBizNo': '$inputs.counterpart.bizNo',
  '$readback.issueDate': '$inputs.issueDate',
  '$readback.supplyAmount': '$inputs.amounts.supply',
  '$readback.taxAmount': '$inputs.amounts.tax',
};

/** 화면에서 되읽은 값 대신 부탁받은 값으로 찾는다. 승인 전에는 되읽은 값이 없거나 틀릴 수 있다. */
export const matchOnInputs = (match: Lookup['match']): Lookup['match'] => Object.fromEntries(Object.entries(match).map(([k, ref]) => [k, INPUT_OF[ref] ?? ref]));

/** 지금 보이고 문구 패턴(^…$)에 맞는 실패 신호 요소의 키(css + 정규화 문구). 문구 없는 항목은 V-03j″가 막는다. */
export async function failSignalKeys(page: PageReader, signals: readonly FailSignal[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const f of signals) {
    let re: RegExp;
    try {
      re = compileRe2(f.text);
    } catch {
      continue;
    }
    for (const el of await page.query({ kind: 'css', value: f.css }, 'main', null)) {
      if (!(await page.info(el)).visible) continue;
      const text = normalizeName(await page.text(el));
      if (re.test(text)) out.add(`${f.css}\u0000${text}`);
    }
  }
  return out;
}

const NAME_KEYS: ReadonlySet<string> = new Set(['certDoc']);
const NOT_LETTER = /[^\p{L}\p{N}]+/gu;
const matchKey = (dict: SelectorDict, k: string, v: string) => normalizeFor(dict, k, v).replace(NOT_LETTER, '');
const searchOf = (want: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(Object.entries(want).map(([k, v]) => [k, NAME_KEYS.has(k) ? v.normalize('NFKC').split(NOT_LETTER).reduce((a, b) => (b.length > a.length ? b : a), '') : v]));

/** match 참조를 해석한다. 하나라도 없으면 null(조회하지 않는다, fail-closed). */
export function resolveMatch(scope: RunScope, match: Lookup['match']): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const [k, ref] of Object.entries(match)) {
    const v = scalar(readRef(scope, ref));
    if (v === null || v.trim() === '') return null;
    out[k] = v;
  }
  return out;
}

const QUALIFIER = /\([^()]*\)\s*$/;
/** 서류 이름은 글자만 비교한다. 한쪽에만 끝 괄호가 있으면(양식 「납세증명서」, 목록 「납세증명서(국세완납증명)」) 괄호를 떼고 비교하고, 둘 다 있으면 괄호 안까지 같아야 한다. */
const sameName = (dict: SelectorDict, k: string, a: string, b: string): boolean => {
  const [x, y] = [a.normalize('NFKC'), b.normalize('NFKC')];
  if (matchKey(dict, k, x) === matchKey(dict, k, y)) return true;
  return QUALIFIER.test(x) !== QUALIFIER.test(y) && matchKey(dict, k, x.replace(QUALIFIER, '')) === matchKey(dict, k, y.replace(QUALIFIER, ''));
};
const sameValue = (dict: SelectorDict, k: string, a: string, b: string): boolean => (NAME_KEYS.has(k) ? sameName(dict, k, a, b) : normalizeFor(dict, k, a) === normalizeFor(dict, k, b));

/** match에 맞는 행을 승인번호별로(fieldKey 정규화 규칙으로 비교, 승인번호 없는 행은 뺀다). */
export function matchingRows(dict: SelectorDict, rows: readonly LookupRow[], want: Readonly<Record<string, string>>): Map<string, LookupRow[]> {
  const out = new Map<string, LookupRow[]>();
  for (const r of rows) {
    if (!Object.entries(want).every(([k, v]) => sameValue(dict, k, r[k] ?? '', v))) continue;
    const id = normalizeName(r[VERIFY_ID_COLUMN] ?? '');
    if (id) out.set(id, [...(out.get(id) ?? []), r]);
  }
  return out;
}

/** match에 맞는 행의 승인번호 집합. */
export function matchingIds(dict: SelectorDict, rows: readonly LookupRow[], want: Readonly<Record<string, string>>): Set<string> {
  return new Set(matchingRows(dict, rows, want).keys());
}

const EDITABLE: ReadonlyArray<ReadonlySet<string>> = [new Set(['counterpartBizNo']), new Set(['issueDate', 'supplyAmount', 'taxAmount'])];

/** 이 계산서를 사람이 고쳐서 발급한 것일 수 있는 행의 승인번호: 거래처가 같은 행, 그리고 거래처만 다르고 작성일자와 금액이 같은 행. */
export function nearIds(dict: SelectorDict, rows: readonly LookupRow[], want: Readonly<Record<string, string>>): Set<string> {
  const groups = EDITABLE.filter((g) => Object.keys(want).some((k) => g.has(k)));
  return new Set((groups.length ? groups : [new Set<string>()]).flatMap((g) => [...matchingIds(dict, rows, Object.fromEntries(Object.entries(want).filter(([k]) => !g.has(k))))]));
}

export type RowVerdict = 'sent' | 'not_sent' | 'unknown';

/**
 * 한 승인번호의 행들의 상태 문구 판정(rowVerdict): 하나라도 notSent면 not_sent(부정 우선), 아니면 하나라도 sent면 sent, 그 밖 unknown.
 * 문구는 NFKC·공백 제거 뒤 패턴에 건다. 패턴이 없거나 컴파일되지 않으면 unknown(V-01이 로드 때 막는다).
 */
export function rowVerdictOf(strings: Strings, rv: NonNullable<Lookup['rowVerdict']>, rows: readonly LookupRow[]): RowVerdict {
  const pat = (k: string): RegExp | null => {
    const p = strings[k];
    if (typeof p !== 'string') return null;
    try {
      return compileRe2(p);
    } catch {
      return null;
    }
  };
  const sent = pat(rv.sent);
  const notSent = pat(rv.notSent);
  if (!sent || !notSent) return 'unknown';
  const texts = rows.map((r) => (r[rv.column] ?? '').normalize('NFKC').replace(/\s+/g, ''));
  if (texts.some((t) => notSent.test(t))) return 'not_sent';
  return texts.some((t) => sent.test(t)) ? 'sent' : 'unknown';
}

export type RowState = 'refused' | 'spent' | 'done' | 'closed' | 'processing';

/** 신청 행 하나의 상태(rowState). 패턴이 없거나 컴파일되지 않으면 그 상태가 아니다(V-01이 로드 때 막는다). */
export function rowStateOf(strings: Strings, rule: RowStateRule, row: LookupRow): RowState {
  const hit = (p: RowPattern): boolean => {
    try {
      return compileRe2(strings[p.patternRef]!).test((row[p.column] ?? '').normalize('NFKC').replace(/\s+/g, ''));
    } catch {
      return false;
    }
  };
  return (['refused', 'spent', 'done', 'closed'] as const).find((k) => hit(rule[k])) ?? 'processing';
}

const PORTAL_TIME = /(\d{4})-?(\d{2})-?(\d{2}) (\d{2}:\d{2}:\d{2})/;
const portalTime = (text: string): string => {
  const m = PORTAL_TIME.exec(text);
  return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}` : text;
};

type Ids = { ok: true; ids: Set<string>; rows: Map<string, LookupRow[]>; near: Set<string>; raw: readonly LookupRow[]; more: boolean } | { ok: false; code: string };

export const LOOKUP_POPUP_EXPOSE_FAILED = 'lookup.popup_expose_failed';

async function lookupIds(d: VerifyDeps, s: StepOf<'verify'>, purpose: LookupRequest['purpose'], signal?: AbortSignal, match: Lookup['match'] = s.lookup.match): Promise<Ids> {
  const want = resolveMatch(d.scope, match);
  if (!want) return { ok: false, code: 'step.ref_unresolved' };
  const read = d.lookup.run({ stepId: s.id, playbook: s.lookup.playbook, match: searchOf(want), window: s.lookup.window, purpose }, signal).catch((): LookupResult => ({ ok: false, code: 'verify.lookup_failed' }));
  const r = await untilStop(read, signal, { ok: false, code: 'run.stopped' });
  if (!r.ok) return { ok: false, code: r.code };
  const rows = matchingRows(d.dict, r.rows, want);
  return { ok: true, ids: new Set(rows.keys()), rows, near: nearIds(d.dict, r.rows, want), raw: r.rows, more: r.more === true };
}

const released = (d: Pick<VerifyDeps, 'lookup'>, signal?: AbortSignal) => untilStop(Promise.resolve(d.lookup.release?.()), signal, undefined);

const idsOf = (rows: readonly LookupRow[]): Set<string> => new Set(rows.map((row) => normalizeName(row[VERIFY_ID_COLUMN] ?? '')).filter(Boolean));

const stopsPolling = (code: string) => FORCED_STOPS.get(code) === 'abort';

/**
 * 게이트 진입 전 기준선(B-07). 이 게이트가 허가하는 주 비가역 X의 verify가 pre_gate_snapshot일 때만 조회한다.
 * 실패하면 게이트를 열지 않는다: 차단 신호는 그 코드, 그 밖은 verify.baseline_missing(핸드오프).
 */
export async function takeBaseline(d: VerifyDeps, ir: PlaybookIR, g: StepOf<'gate'>, signal?: AbortSignal, match?: Lookup['match']): Promise<{ ok: true } | { ok: false; code: string }> {
  const v = verifyOfIrreversible(ir, g.authorizes[0] ?? '');
  if (!v || v.lookup.baseline !== 'pre_gate_snapshot') return { ok: true };
  const r = await lookupIds(d, v, 'baseline', signal, match);
  if (signal?.aborted) return { ok: false, code: 'run.stopped' };
  if (!r.ok) return { ok: false, code: stopsPolling(r.code) || r.code === LOOKUP_POPUP_EXPOSE_FAILED ? r.code : 'verify.baseline_missing' };
  d.book.setListed(v.id, 'supplyAmount' in v.lookup.match ? r.near : idsOf(r.raw));
  d.book.setBaseline(v.id, r.ids);
  d.book.setNear(v.id, r.near);
  return { ok: true };
}

/** 신청 목록에서 읽은 신청 하나(목록 순서, 최근이 먼저). */
export interface PriorRow {
  ref: string;
  /** 같은 서류로 읽혔는가. 목록이 서류 이름을 다르게 적으면 false다. */
  named: boolean;
  receivedAt: string;
  state: RowState;
  row: LookupRow;
}

/** more: 한 화면을 넘어 마지막 행보다 앞선 신청은 읽지 않았다. portalAt: 읽은 때의 포털 시각(epoch ms), 모르면 null. */
export type PriorRead = { ok: true; rows: PriorRow[]; more: boolean; portalAt: number | null } | { ok: false; code: string };

/** prior 스텝의 읽기: verify `of`의 조회로 목록을 읽어 모든 신청을 상태와 함께 준다. 승인 카드의 목록은 이 목록과 견준다. */
export async function readPrior(d: VerifyDeps, ir: PlaybookIR, s: StepOf<'prior'>, signal?: AbortSignal): Promise<PriorRead> {
  const v = flatten(ir.steps).info.get(s.of)?.step;
  if (v?.type !== 'verify' || !v.lookup.rowState) return { ok: false, code: 'step.ref_unresolved' };
  const rule = v.lookup.rowState;
  const r = await lookupIds(d, v, 'prior', signal, s.match);
  if (signal?.aborted) return { ok: false, code: 'run.stopped' };
  if (!r.ok) return { ok: false, code: r.code };
  d.book.setListed(v.id, idsOf(r.raw));
  const seen = new Set<string>();
  const rows = r.raw.flatMap((row): PriorRow[] => {
    const ref = normalizeName(row[VERIFY_ID_COLUMN] ?? '');
    if (!ref || seen.has(ref)) return [];
    seen.add(ref);
    return [{ ref, named: r.rows.has(ref), receivedAt: portalTime(normalizeName(row[rule.receivedAt] ?? '')), state: rowStateOf(d.strings, rule, row), row }];
  });
  return { ok: true, more: r.more, portalAt: d.portalNow?.() ?? null, rows };
}

/** prior가 고른 신청을 verify가 묶는 이름으로 $vars에 적는다. */
export function bindPrior(d: Pick<VerifyDeps, 'scope'>, ir: PlaybookIR, s: StepOf<'prior'>, p: PriorRow): void {
  const v = flatten(ir.steps).info.get(s.of)?.step;
  if (v?.type === 'verify') bindRow(d, v, p.ref, [p.row]);
}

/** 비가역 스텝 X의 verify 스텝. */
export function verifyOfIrreversible(ir: PlaybookIR, x: string): StepOf<'verify'> | null {
  const info = flatten(ir.steps).info;
  const xs = info.get(x)?.step as (Step & { verify?: unknown }) | undefined;
  const vid = xs && typeof xs.verify === 'string' ? xs.verify : null;
  const v = vid ? info.get(vid)?.step : undefined;
  return v?.type === 'verify' ? v : null;
}

/** 발급 확인 조회 한 번의 결과(verify.pass 기록). fresh는 기준선에 없던 맞는 건 수다. */
export interface VerifyPass {
  n: number;
  ok: boolean;
  fresh: number;
  elapsedMs: number;
  code?: string;
}

export interface VerifyOptions {
  confirmDeclined?: boolean;
  handedBackAt?: number;
  match?: Lookup['match'];
  /** 지금 읽은 목록이 발급했을 수 있는 때를 모두 보여 주는가. 아니면 목록에 없는 것이 커밋 없음의 근거가 아니다. */
  covers?: () => boolean;
  signal?: AbortSignal;
  onPass?: (p: VerifyPass) => void;
}

export const pause = (clock: Clock, ms: number, signal?: AbortSignal): Promise<void> => (signal?.aborted ? Promise.resolve() : untilStop(clock.sleep(ms), signal, undefined));

function bindRow(d: Pick<VerifyDeps, 'scope'>, s: StepOf<'verify'>, ref: string, rows: readonly LookupRow[]): void {
  for (const [column, name] of Object.entries(s.lookup.bind ?? {})) {
    if (column === VERIFY_ID_COLUMN) d.scope.vars.set(name, ref);
    else if (rows[0]?.[column] !== undefined) d.scope.vars.set(name, normalizeName(rows[0][column]));
  }
}

/**
 * D02 §4.4 판정. committed면 bind로 $vars에 묶고(승인번호, 그 행의 다른 열) book에 verify_ref를 적는다.
 * 클릭 기록(markDispatched)이 없으면 경과 시간은 이 판정을 시작한 때부터 재고, 클릭 뒤 새로 보인 실패 신호를 셀 수 없으므로 not_committed는 나오지 않는다.
 * confirmDeclined: 그 submit의 확인창을 거절했다. 실패 신호 대신 그것을 커밋 없음의 근거로 쓴다(조회 횟수와 경과 시간 조건은 같다).
 * handedBackAt: 앱은 누르지 않았고 사람에게 창을 맡겼다가 이때 돌려받았다. 그 뒤로 같은 횟수와 시간 동안 새 건이 없으면 커밋 없음이다.
 * 이때 고쳐서 발급했을 수 있는 새 건(nearIds)이 있으면 unknown이다.
 * covers가 false면 새 건이 없어도 커밋 없음이 아니라 unknown이다(발급목록은 오늘 것만 보여서, 날이 바뀌면 어제 발급한 건이 없다).
 * rowState가 있으면 새 건이 아직 처리 중일 때 더 지켜본다. 상한이나 멈춤까지 처리 중이면 그 행 그대로 committed다(신청은 접수됐다).
 * signal이 멈추면 다음 조회를 하지 않고, 처리 중인 새 건을 못 봤으면 unknown이다. onPass는 조회마다 부른다.
 */
export async function judgeVerify(d: VerifyDeps, s: StepOf<'verify'>, o: VerifyOptions = {}): Promise<VerifyJudgement> {
  return judge(d, s, o).finally(() => released(d, o.signal));
}

async function judge(d: VerifyDeps, s: StepOf<'verify'>, o: VerifyOptions): Promise<VerifyJudgement> {
  const pol = d.policy();
  const minElapsedMs = Math.max(s.lookup.notCommittedPolicy.minElapsedMs, pol.minElapsedMs);
  const lookups = Math.max(s.lookup.notCommittedPolicy.lookups, pol.lookups);
  const maxMs = s.lookup.baseline === 'none' && s.lookup.maxMs !== undefined ? s.lookup.maxMs : (pol.maxMs ?? 300_000);
  const iv = d.intervals ?? VERIFY_INTERVALS;
  const b0 = s.lookup.baseline === 'none' ? new Set<string>() : d.book.baseline(s.id);
  if (!b0) return { result: 'unknown' };
  const dispatch = d.book.dispatch(s.id);
  const t0 = dispatch?.at ?? d.clock.now();
  const postEffect = s.lookup.baseline === 'none';
  const stopped = () => o.signal?.aborted === true;
  let wait = postEffect ? Math.min(iv.firstMs * POST_EFFECT_SPACING, Math.floor(maxMs / 3)) : iv.firstMs;
  let zeros = 0;
  let fails = 0;
  let n = 0;
  let open: { ref: string; rows: readonly LookupRow[] } | null = null;
  const commit = (ref: string, rows: readonly LookupRow[]): VerifyJudgement => {
    bindRow(d, s, ref, rows);
    d.book.setRef(s.id, ref);
    return { result: 'committed', ref };
  };
  if (postEffect) await pause(d.clock, Math.min(wait, maxMs), o.signal);
  while (!stopped() && d.clock.now() - t0 < maxMs) {
    const r = await lookupIds(d, s, 'verify', o.signal, o.match);
    if (stopped()) break;
    const fresh = r.ok ? [...r.ids].filter((x) => !b0.has(x)) : [];
    o.onPass?.({ n: ++n, ok: r.ok, fresh: fresh.length, elapsedMs: d.clock.now() - t0, ...(r.ok ? {} : { code: r.code }) });
    if (!r.ok) {
      if (stopsPolling(r.code) || r.code === 'step.ref_unresolved') break;
      zeros = 0;
      if (++fails >= VERIFY_FAILS_IN_A_ROW) break;
    } else {
      fails = 0;
      const rv = s.lookup.rowVerdict;
      const verdict = fresh.length === 1 && rv ? rowVerdictOf(d.strings, rv, r.rows.get(fresh[0]!) ?? []) : null;
      if (verdict === 'not_sent') return { result: 'not_committed' };
      if (verdict === 'unknown') {
        zeros = 0;
      } else if (fresh.length === 1) {
        const ref = fresh[0]!;
        const rows = r.rows.get(ref) ?? [];
        if (!s.lookup.rowState || !rows[0] || rowStateOf(d.strings, s.lookup.rowState, rows[0]) !== 'processing') return commit(ref, rows);
        open = { ref, rows };
        zeros = 0;
      } else if (fresh.length > 1) return { result: 'unknown' };
      else zeros++;
      const covered = o.covers?.() !== false;
      if (o.handedBackAt !== undefined && zeros >= lookups && d.clock.now() - o.handedBackAt >= minElapsedMs) return { result: covered && [...r.near].every((n) => d.book.near(s.id)?.has(n)) ? 'not_committed' : 'unknown' };
      if (covered && dispatch && zeros >= lookups && d.clock.now() - t0 >= minElapsedMs) {
        // 커밋을 지키는 확인창(expectConfirm)을 엔진이 거절했다(ADR-063 결정 4). 새 건이 없으면 커밋 없음.
        if (o.confirmDeclined) return { result: 'not_committed' };
        const now = await failSignalKeys(d.page, s.failSignals ?? []).catch(() => new Set<string>());
        if ([...now].some((k) => !dispatch.failBefore.has(k))) return { result: 'not_committed' };
      }
    }
    await pause(d.clock, wait, o.signal);
    if (!postEffect) wait = Math.min(wait * 2, iv.capMs);
  }
  return open ? commit(open.ref, open.rows) : { result: 'unknown' };
}

export interface ReverifyDeps {
  lookup: LookupPort;
  clock: Clock;
  dict: SelectorDict;
  strings: Strings;
  lookups: number;
  intervalMs: number;
  deadline: number;
}

/** absent: 정한 횟수를 모두 읽었고 그때마다 고쳐서 발급했을 수 있는 새 건(nearIds)도 하나도 없었다. */
export type ReverifyJudgement = { result: 'committed'; ref: string } | { result: 'absent' } | { result: 'unknown' } | { result: 'failed'; code: string };

/**
 * 재시작 뒤 재확인(run.reverify). judgeVerify처럼 B₁ \ B₀를 센다. B₀는 무장할 때 원장 행에 적어 둔 기준선이고,
 * 이 PC의 다른 committed 행이 가진 승인번호도 함께 뺀다(exclude).
 * - 남은 것이 정확히 1건이고 rowVerdict가 없거나 sent면 committed. not_sent·결론 없음은 unknown이다.
 * - 2건 이상은 어느 건인지 모른다(unknown).
 * - 0건은 absent이거나 unknown이다. 앱이 눌렀던 건이면 absent도 부재 증거가 아니다(반영 지연). 부른 쪽은 창만 맡긴 건일 때만 not_committed로 적는다.
 * - 조회 실패는 failed(그 코드). 부른 쪽이 이번 호출을 멈추고 원장을 바꾸지 않는다.
 */
export async function judgeReverify(d: ReverifyDeps, s: StepOf<'verify'>, want: Readonly<Record<string, string>>, exclude: ReadonlySet<string>): Promise<ReverifyJudgement> {
  const lookups = Math.max(d.lookups, s.lookup.notCommittedPolicy.lookups);
  let absent = true;
  for (let i = 0; i < lookups; i++) {
    if (d.clock.now() >= d.deadline) return { result: 'unknown' };
    if (i) await d.clock.sleep(d.intervalMs);
    const r = await d.lookup.run({ stepId: s.id, playbook: s.lookup.playbook, match: searchOf(want), window: s.lookup.window, purpose: 'reverify' }).catch((): LookupResult => ({ ok: false, code: 'verify.lookup_failed' }));
    if (!r.ok) return { result: 'failed', code: r.code };
    const rows = matchingRows(d.dict, r.rows, want);
    const fresh = [...rows.keys()].filter((n) => !exclude.has(n));
    if (fresh.length > 1) return { result: 'unknown' };
    if ([...nearIds(d.dict, r.rows, want)].some((n) => !exclude.has(n))) absent = false;
    if (fresh.length === 0) continue;
    const ref = fresh[0]!;
    const rv = s.lookup.rowVerdict;
    const verdict = rv ? rowVerdictOf(d.strings, rv, rows.get(ref) ?? []) : 'sent';
    if (verdict === 'sent') return { result: 'committed', ref };
    if (verdict === 'not_sent') return { result: 'unknown' };
  }
  return { result: absent ? 'absent' : 'unknown' };
}

/** 실행 조율기 밖(커밋 구간이 아닌 verify)에서 쓰는 핸들러: 판정 → on[결과]. 커밋 구간은 RunController가 상태 머신에 결과를 넣는다. */
export function verifyHandler(d: VerifyDeps): Handler<'verify'> {
  return async (s) => {
    const j = await judgeVerify(d, s).catch((): VerifyJudgement => ({ result: 'unknown' }));
    return { t: 'jump', to: s.on[j.result] };
  };
}

/** prior가 읽은 목록에서 고른 것: 앞서 낸 신청의 행, 실행을 끝낼 코드, 없으면 null(새로 신청한다). */
/** again: 정하기 전에 목록을 한 번 더 읽는다. */
export type PriorChoice = PriorRow | { code: string } | { again: true } | null;

export interface PriorOptions {
  choose: (r: Extract<PriorRead, { ok: true }>) => PriorChoice;
  signal?: AbortSignal;
  onRead?: (r: { rows: number; named: number; more: boolean; result: string }) => void;
}

/** 신청 전 목록 확인. 고른 신청이 아직 처리 중이면 발급 확인과 같은 간격과 상한으로 지켜본 뒤 그 행으로 간다. */
export function priorHandler(d: VerifyDeps, ir: PlaybookIR, o: PriorOptions): Handler<'prior'> {
  const follow = async (s: StepOf<'prior'>) => {
    const t0 = d.clock.now();
    for (;;) {
      const r = await readPrior(d, ir, s, o.signal);
      if (!r.ok) return { t: 'fail' as const, code: r.code };
      const x = o.choose(r);
      o.onRead?.({ rows: r.rows.length, named: r.rows.filter((q) => q.named).length, more: r.more, result: x === null ? 'none' : 'again' in x ? 'again' : 'code' in x ? x.code : x.state });
      if (x === null) return { t: 'jump' as const, to: s.on.none };
      if ('code' in x) return { t: 'fail' as const, code: x.code };
      if (!('again' in x) && (x.state !== 'processing' || d.clock.now() - t0 >= (d.policy().maxMs ?? 300_000))) {
        bindPrior(d, ir, s, x);
        return { t: 'jump' as const, to: s.on.found };
      }
      await pause(d.clock, (d.intervals ?? VERIFY_INTERVALS).firstMs, o.signal);
    }
  };
  return (s) => follow(s).finally(() => released(d, o.signal));
}
