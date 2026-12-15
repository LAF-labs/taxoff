import { normalizePayerName } from '@sax/db';

export type Strength = 3 | 2 | 1;
export type NameSignal = 'cp_account' | 'alias' | 'holder' | 'assigned' | 'name' | 'rep' | 'prefix';
export type AmountFit = 'exact' | 'fee' | 'sum' | 'partial' | 'over';

const STRENGTH: Record<NameSignal, Strength> = { cp_account: 3, alias: 3, holder: 3, assigned: 3, name: 2, rep: 2, prefix: 1 };

export interface MatchCounterparty {
  key: string;
  name: string | null;
  rep: string | null;
  aliases: string[];
  holders: string[];
  accountHmacs: string[];
  humanConfirmed: boolean;
}

export interface MatchReceivable {
  id: string;
  cpKey: string;
  writtenOn: string;
  dueOn: string | null;
  remaining: number;
  /** 이 건에 붙은 돈 중 가장 늦은 거래일(또는 받은 날). 이보다 앞선 입금은 지금 남은 돈과 견주어 자동으로 붙이지 않는다 */
  paidThrough?: string | null;
}

export interface MatchTxn {
  id: string;
  day: string;
  amount: number;
  unallocated: number;
  payer: string | null;
  counterAccountHmac: string | null;
  assignedCpKey: string | null;
  /** 리포트 갈래가 기타다(내 계좌 사이, 이자, 카드, 세금, 급여, 사업과 무관이 아니다). 이런 줄만 이름 없이 금액으로 닫는다 */
  unclassified: boolean;
}

export interface Candidate {
  receivableIds: string[];
  cpKey: string;
  fit: AmountFit;
  signal: NameSignal | null;
  strength: Strength | 0;
  amounts: number[];
  feeGap: number;
  reason: string;
}

export interface MatchInput {
  counterparties: MatchCounterparty[];
  receivables: MatchReceivable[];
  txns: MatchTxn[];
  rejects: Set<string>;
  feeTolerance?: number;
  side?: Side;
}

export interface AutoMatch {
  txnId: string;
  receivableId: string;
  amount: number;
  signal: NameSignal | 'amount';
  feeGap?: number;
}

export interface MatchResult {
  auto: AutoMatch[];
  candidates: Map<string, Candidate[]>;
  /** 입금 들어옴(09 §6.3): 받을 돈 건 id → 들어온 입금. 받는 쪽만. 거래일 순으로 보며, 앞 입금이 이미 들어온 건은 빼고 첫 후보를 본다 */
  arrived: Map<string, Arrival>;
}

export const FEE_TOLERANCE = 1000;
const SUM_MAX_RECEIVABLES = 10;

export const addDays = (iso: string, d: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);

const NEAR_DAYS = 90;
const NAMED_DAYS = 400;
const ADVANCE_DAYS = 7;

function inWindow(day: string, back = NEAR_DAYS): (r: MatchReceivable) => boolean {
  const lo = addDays(day, -back);
  const hi = addDays(day, 30);
  return (r) => r.writtenOn <= hi && (r.dueOn ?? r.writtenOn) >= lo;
}

const won = (n: number) => `${n.toLocaleString('ko-KR')}원`;

export type Side = 'in' | 'out';

const SIGNAL_TEXT_OUT: Record<NameSignal, string> = {
  cp_account: '등록한 거래처 계좌로 보낸 돈이에요',
  alias: '기억해 둔 받는 분 이름이에요',
  holder: '받는 분이 거래처 계좌 예금주예요',
  assigned: '이 거래처 출금으로 정하셨어요',
  name: '받는 분 이름이 상호와 같아요',
  rep: '받는 분 이름이 대표자 이름과 같아요',
  prefix: '받는 분 이름이 상호 앞부분과 같아요(잘린 이름일 수 있어요)',
};

const SIGNAL_TEXT: Record<NameSignal, string> = {
  cp_account: '등록한 거래처 계좌에서 온 돈이에요',
  alias: '기억해 둔 입금자 이름이에요',
  holder: '거래처 계좌 예금주 이름이에요',
  assigned: '이 거래처 입금으로 정하셨어요',
  name: '입금자 이름이 상호와 같아요',
  rep: '입금자 이름이 대표자 이름과 같아요',
  prefix: '입금자 이름이 상호 앞부분과 같아요(잘린 이름일 수 있어요)',
};

interface CpIndex {
  cp: MatchCounterparty;
  nameNorm: string;
  nameRead: string;
  repNorm: string;
  aliasSet: Set<string>;
  holderSet: Set<string>;
  acctSet: Set<string>;
}

function indexCps(list: MatchCounterparty[]): Map<string, CpIndex> {
  const m = new Map<string, CpIndex>();
  for (const cp of list)
    m.set(cp.key, { cp, nameNorm: normalizePayerName(cp.name), nameRead: readLatin(normalizePayerName(cp.name)), repNorm: normalizePayerName(cp.rep), aliasSet: new Set(cp.aliases), holderSet: new Set(cp.holders), acctSet: new Set(cp.accountHmacs) });
  return m;
}

/** 줄 하나에 대해 거래처별 가장 센 이름 신호 */
function payerNames(raw: string | null): string[] {
  const whole = normalizePayerName(raw);
  if (!raw || !/[()]/.test(raw)) return [whole];
  return [...new Set([whole, ...raw.split(/[()]/).map((x) => normalizePayerName(x))])];
}

const fresh = (r: MatchReceivable, day: string) => !r.paidThrough || r.paidThrough <= day;
const dueGap = (r: MatchReceivable, day: string) => Math.abs(Date.parse(r.dueOn ?? r.writtenOn) - Date.parse(day));

const LATIN: Record<string, string> = { a: '에이', b: '비', c: '씨', d: '디', e: '이', f: '에프', g: '지', h: '에이치', i: '아이', j: '제이', k: '케이', l: '엘', m: '엠', n: '엔', o: '오', p: '피', q: '큐', r: '알', s: '에스', t: '티', u: '유', v: '브이', w: '더블유', x: '엑스', y: '와이', z: '제트' };
const readLatin = (x: string) => x.replace(/[a-z]/g, (ch) => LATIN[ch]!);

const CUT_LEGAL = /(?:주식회|주식|\(주|\(유)$/;

function payerVariants(raw: string | null): string[] {
  const names = payerNames(raw);
  const cut = raw && CUT_LEGAL.test(raw.trim()) ? payerNames(raw.trim().replace(CUT_LEGAL, '')) : [];
  return [...new Set([...names, ...cut])];
}

export function nameSignals(txn: MatchTxn, cps: Map<string, CpIndex>): Map<string, NameSignal> {
  const names = payerVariants(txn.payer);
  const out = new Map<string, NameSignal>();
  const put = (key: string, s: NameSignal) => {
    const cur = out.get(key);
    if (!cur || STRENGTH[s] > STRENGTH[cur]) out.set(key, s);
  };
  if (txn.assignedCpKey && cps.has(txn.assignedCpKey)) put(txn.assignedCpKey, 'assigned');
  for (const [key, c] of cps) {
    if (txn.counterAccountHmac && c.acctSet.has(txn.counterAccountHmac)) put(key, 'cp_account');
    for (const p of names) {
      if (p.length < 2) continue;
      if (c.aliasSet.has(p)) put(key, 'alias');
      if (c.holderSet.has(p)) put(key, 'holder');
      const pr = readLatin(p);
      if (c.nameNorm && (c.nameNorm === p || c.nameRead === pr)) put(key, 'name');
      if (c.repNorm && c.repNorm === p) put(key, 'rep');
      if (p.length >= 3) {
        const prefixOf = (x: string) => x.length > p.length && x.startsWith(p);
        if (prefixOf(c.nameNorm) || [...c.aliasSet].some(prefixOf) || [...c.holderSet].some(prefixOf)) put(key, 'prefix');
      }
      if (c.nameRead.length >= 3 && pr.length > c.nameRead.length && pr.startsWith(c.nameRead)) put(key, 'prefix');
    }
  }
  return out;
}

function sumRuns(list: MatchReceivable[], amount: number): MatchReceivable[][] {
  if (list.length < 2 || list.length > SUM_MAX_RECEIVABLES) return [];
  const out: MatchReceivable[][] = [];
  for (let i = 0; i < list.length; i++) {
    let s = 0;
    for (let j = i; j < list.length; j++) {
      s += list[j]!.remaining;
      if (s > amount) break;
      if (s === amount && j > i) out.push(list.slice(i, j + 1));
    }
  }
  return out;
}

function openFor(txn: MatchTxn, receivables: readonly MatchReceivable[], rejects: Set<string>, back = NEAR_DAYS): MatchReceivable[] {
  const fits = inWindow(txn.day, back);
  const tail = `|${txn.id}`;
  const rejected = new Set<string>();
  for (const k of rejects) if (k.endsWith(tail)) rejected.add(k.slice(0, -tail.length));
  return receivables.filter((r) => r.remaining > 0 && fits(r) && !rejected.has(r.id));
}

const FIT_RANK: Record<AmountFit, number> = { exact: 5, fee: 4, sum: 3, partial: 2, over: 1 };

/** 줄 하나의 후보(사람이 뗀 짝 제외). 앞이 가장 그럴듯함 */
export function candidatesFor(txn: MatchTxn, receivables: MatchReceivable[], cps: Map<string, CpIndex>, rejects: Set<string>, tol = FEE_TOLERANCE, side: Side = 'in'): Candidate[] {
  const amt = txn.unallocated;
  const isOut = side === 'out';
  const texts = isOut ? SIGNAL_TEXT_OUT : SIGNAL_TEXT;
  const who = isOut ? '받는 분' : '입금자';
  if (amt <= 0) return [];
  const sig = nameSignals(txn, cps);
  const near = inWindow(txn.day);
  const open = openFor(txn, receivables, rejects, NAMED_DAYS).filter((r) => sig.has(r.cpKey) || near(r));
  const byCp = new Map<string, MatchReceivable[]>();
  for (const r of open) byCp.set(r.cpKey, [...(byCp.get(r.cpKey) ?? []), r]);
  const out: Candidate[] = [];
  const exactAll = open.filter((r) => r.remaining === amt);
  for (const [key, list] of byCp) {
    const s = sig.get(key) ?? null;
    const st: Strength | 0 = s ? STRENGTH[s] : 0;
    const exact = list.filter((r) => r.remaining === amt);
    const why = s ? texts[s] : null;
    for (const r of exact) {
      if (st >= 1) out.push({ receivableIds: [r.id], cpKey: key, fit: 'exact', signal: s, strength: st, amounts: [amt], feeGap: 0, reason: `금액이 같고 ${why}` });
      else if (exactAll.length === 1) out.push({ receivableIds: [r.id], cpKey: key, fit: 'exact', signal: null, strength: 0, amounts: [amt], feeGap: 0, reason: txn.payer ? `금액은 같고 ${who} '${txn.payer}'는 처음 보는 이름이에요` : `금액은 같고 ${who} 이름이 없어요` });
      else out.push({ receivableIds: [r.id], cpKey: key, fit: 'exact', signal: null, strength: 0, amounts: [amt], feeGap: 0, reason: '금액이 같은 건이 여러 개예요. 작성일이 이른 건부터 보여 드려요' });
    }
    if (st < 1) continue;
    if (!exact.length)
      for (const r of list) {
        const gap = r.remaining - amt;
        if (gap > 0 && gap <= tol) out.push({ receivableIds: [r.id], cpKey: key, fit: 'fee', signal: s, strength: st, amounts: [amt], feeGap: gap, reason: `수수료 ${won(gap)}을 빼고 받은 것 같아요. ${why}` });
        else if (gap > tol) out.push({ receivableIds: [r.id], cpKey: key, fit: 'partial', signal: s, strength: st, amounts: [amt], feeGap: 0, reason: `일부 ${isOut ? '냄' : '받음'} ${won(amt)}, 남은 ${won(gap)}, ${why}` });
        else if (gap < 0) out.push({ receivableIds: [r.id], cpKey: key, fit: 'over', signal: s, strength: st, amounts: [r.remaining], feeGap: 0, reason: `남은 돈보다 ${won(-gap)} 많아요(${isOut ? '여러 건을 한 번에 냈거나 미리 낸 돈일 수 있어요' : '여러 건을 한 번에 보냈거나 먼저 보낸 돈일 수 있어요'}), ${why}` });
      }
    for (const run of sumRuns([...list].sort((a, b) => (a.writtenOn < b.writtenOn ? -1 : a.writtenOn > b.writtenOn ? 1 : 0)), amt))
      out.push({ receivableIds: run.map((r) => r.id), cpKey: key, fit: 'sum', signal: s, strength: st, amounts: run.map((r) => r.remaining), feeGap: 0, reason: `${run.length}건을 한 번에 ${isOut ? '낸' : '보낸'} 것 같아요. ${why}` });
  }
  const first = (c: Candidate) => open.find((r) => r.id === c.receivableIds[0])!.writtenOn;
  const gap = (c: Candidate) => dueGap(open.find((r) => r.id === c.receivableIds[0])!, txn.day);
  out.sort((a, b) => b.strength - a.strength || FIT_RANK[b.fit] - FIT_RANK[a.fit] || gap(a) - gap(b) || (first(a) < first(b) ? -1 : first(a) > first(b) ? 1 : 0) || (a.receivableIds[0]! < b.receivableIds[0]! ? -1 : 1));
  return out.slice(0, 3);
}

/**
 * 자동 확정(§6.3): 사람이 확인한 강한 이름에 같은 금액 건이 하나이거나, 이름이 없어도 그날까지 쓴 건 중 같은 금액이 하나뿐일 때.
 * 이름이 다른 거래처를 가리키거나, 합이 같은 묶음이 있거나, 뒤 입금으로 줄어든 남은 돈이면 닫지 않는다.
 */
export function autoOf(txn: MatchTxn, all: Candidate[], cps: Map<string, CpIndex>, recv: readonly MatchReceivable[], rejects: Set<string>): { receivableId: string; signal: NameSignal | 'amount' } | null {
  if (all.some((c) => c.fit === 'sum')) return null;
  const named = nameSignals(txn, cps);
  const settle = (id: string, signal: NameSignal | 'amount') => {
    const paidThrough = recv.find((r) => r.id === id)?.paidThrough;
    return paidThrough && paidThrough > txn.day ? null : { receivableId: id, signal };
  };
  const exact = all.filter((c) => c.fit === 'exact');
  const c = exact.length === 1 ? exact[0]! : null;
  const strongCps = [...named].filter(([, s]) => STRENGTH[s] === 3).map(([k]) => k);
  if (c?.signal && c.strength === 3 && strongCps.length === 1 && strongCps[0] === c.cpKey && cps.get(c.cpKey)?.cp.humanConfirmed) return settle(c.receivableIds[0]!, c.signal);
  if (!txn.unclassified) return null;
  const near = inWindow(txn.day);
  const ahead = addDays(txn.day, ADVANCE_DAYS);
  const same = openFor(txn, recv, rejects, NAMED_DAYS).filter((r) => r.remaining === txn.unallocated);
  const byName = same.filter((r) => named.has(r.cpKey) && r.writtenOn <= ahead);
  const pool = byName.length ? byName : same.filter((r) => near(r) && r.writtenOn <= txn.day);
  const keys = new Set(pool.map((r) => r.cpKey));
  if (keys.size !== 1 || [...named.keys()].some((k) => !keys.has(k))) return null;
  const cp = pool[0]!.cpKey;
  const nameless = !payerVariants(txn.payer).some((p) => p.length >= 2);
  if (!named.has(cp) && (pool.length !== 1 || (!nameless && txn.unallocated % 10_000 === 0))) return null;
  const nearest = pool.reduce((a, b) => (dueGap(b, txn.day) < dueGap(a, txn.day) || (dueGap(b, txn.day) === dueGap(a, txn.day) && b.writtenOn < a.writtenOn) ? b : a));
  return settle(nearest.id, named.get(cp) ?? 'amount');
}

const SPLIT_AHEAD_DAYS = 30;
const SPLIT_POOL = 12;

function splitsOf(parts: MatchTxn[], amount: number): MatchTxn[][] {
  const out: MatchTxn[][] = [];
  const n = parts.length;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const a = parts[i]!.unallocated + parts[j]!.unallocated;
      if (a === amount) out.push([parts[i]!, parts[j]!]);
      for (let k = j + 1; k < n && a < amount; k++) if (a + parts[k]!.unallocated === amount) out.push([parts[i]!, parts[j]!, parts[k]!]);
    }
  return out;
}

export interface Arrival {
  txnId: string;
  candidate: Candidate;
}

const ARRIVAL_FITS: ReadonlySet<AmountFit> = new Set(['exact', 'fee', 'sum']);

/**
 * 맞추기 한 번. 줄을 거래일 순서로 보며 자동 확정을 먼저 적용하고(남은 돈을 줄인다), 그 상태에서 남은 줄의 후보를 낸다.
 * 이미 사람이 붙이거나 표시한 것은 입력에서 빠져 있다(unallocated·remaining에 반영).
 */
export function runMatch(input: MatchInput): MatchResult {
  const cps = indexCps(input.counterparties);
  const side = input.side ?? 'in';
  const tol = side === 'out' ? 0 : (input.feeTolerance ?? FEE_TOLERANCE);
  const recv = input.receivables.map((r) => ({ ...r }));
  const txns = [...input.txns].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.id < b.id ? -1 : 1)).map((t) => ({ ...t }));
  const auto: AutoMatch[] = [];
  const take = (t: MatchTxn, r: MatchReceivable, amount: number, signal: NameSignal | 'amount') => {
    auto.push({ txnId: t.id, receivableId: r.id, amount, signal });
    r.remaining -= amount;
    r.paidThrough = r.paidThrough && r.paidThrough > t.day ? r.paidThrough : t.day;
    t.unallocated -= amount;
  };
  const onlyName = (t: MatchTxn, cpKey: string): NameSignal | null => {
    const named = nameSignals(t, cps);
    const s = named.get(cpKey);
    return s && named.size === 1 && STRENGTH[s] >= 2 ? s : null;
  };
  for (const t of txns) {
    if (t.unallocated <= 0) continue;
    const cands = candidatesFor(t, recv, cps, input.rejects, tol, side);
    const a = autoOf(t, cands, cps, recv, input.rejects);
    if (a) {
      take(t, recv.find((x) => x.id === a.receivableId)!, t.unallocated, a.signal);
      continue;
    }
    if (cands.some((c) => c.fit === 'exact')) continue;
    const settled = (c: Candidate) => c.receivableIds.every((id) => fresh(recv.find((x) => x.id === id)!, t.day));
    const sums = cands.filter((c) => c.fit === 'sum');
    const s = sums.length === 1 && settled(sums[0]!) ? onlyName(t, sums[0]!.cpKey) : null;
    if (s) for (const id of sums[0]!.receivableIds) take(t, recv.find((x) => x.id === id)!, recv.find((x) => x.id === id)!.remaining, s);
    const fees = cands.filter((c) => c.fit === 'fee');
    const f = !s && fees.length === 1 && settled(fees[0]!) ? onlyName(t, fees[0]!.cpKey) : null;
    if (f) {
      const r = recv.find((x) => x.id === fees[0]!.receivableIds[0])!;
      take(t, r, t.unallocated, f);
      auto[auto.length - 1]!.feeGap = r.remaining;
      r.remaining = 0;
    }
  }
  for (const r of [...recv].sort((a, b) => (a.writtenOn < b.writtenOn ? -1 : a.writtenOn > b.writtenOn ? 1 : 0))) {
    if (r.remaining <= 0) continue;
    const lo = addDays(r.writtenOn, -SPLIT_AHEAD_DAYS);
    const parts = txns.filter((t) => t.unallocated > 0 && t.unallocated < r.remaining && t.day >= lo && fresh(r, t.day) && !input.rejects.has(`${r.id}|${t.id}`) && onlyName(t, r.cpKey)).slice(0, SPLIT_POOL);
    const hits = splitsOf(parts, r.remaining);
    if (hits.length !== 1) continue;
    for (const t of hits[0]!) take(t, r, t.unallocated, onlyName(t, r.cpKey)!);
  }
  const candidates = new Map<string, Candidate[]>();
  const arrived = new Map<string, Arrival>();
  for (const t of txns) {
    if (t.unallocated <= 0) continue;
    const cands = candidatesFor(t, recv, cps, input.rejects, tol, side);
    candidates.set(t.id, cands);
    if (side !== 'in') continue;
    const c = (arrived.size ? candidatesFor(t, recv.filter((r) => !arrived.has(r.id)), cps, input.rejects, tol, side) : cands)[0];
    if (c?.signal && ARRIVAL_FITS.has(c.fit)) for (const id of c.receivableIds) arrived.set(id, { txnId: t.id, candidate: c });
  }
  return { auto, candidates, arrived };
}
