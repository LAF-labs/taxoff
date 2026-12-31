import { normalizePayerName } from '@sax/db';

export type Strength = 3 | 2 | 1;
export type NameSignal = 'cp_account' | 'alias' | 'holder' | 'assigned' | 'name' | 'rep' | 'prefix' | 'longer';
export type AmountFit = 'exact' | 'fee' | 'sum' | 'lump' | 'partial' | 'over';

const STRENGTH: Record<NameSignal, Strength> = { cp_account: 3, alias: 3, holder: 3, assigned: 3, name: 2, rep: 2, prefix: 1, longer: 1 };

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
  receiptOn?: string | null;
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
  released?: boolean;
  /** 사람이 어느 건과도 별개라고 했다(ADR-111). 자동으로도 후보로도 내지 않는다 */
  apart?: boolean;
  askOnly?: boolean;
  listedAs?: readonly string[];
  leansTo?: readonly string[];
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
  held?: boolean;
}

export interface HandPaid extends Pick<MatchReceivable, 'id' | 'cpKey' | 'writtenOn' | 'dueOn' | 'receiptOn'> {
  amount: number;
  on: string;
}

export interface MatchInput {
  counterparties: MatchCounterparty[];
  receivables: MatchReceivable[];
  handPaid?: readonly HandPaid[];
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
  splits: SplitSuggestion[];
}

export interface SplitSuggestion {
  named: boolean;
  receivableId: string;
  txnIds: string[];
}

export const FEE_TOLERANCE = 1000;
const FEE_MIN_RATIO = 10;
const SUM_MAX_RECEIVABLES = 10;
const SUMS_MAX = 10_000;

export const addDays = (iso: string, d: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);

const NEAR_DAYS = 90;
const NAMED_DAYS = 400;
const ADVANCE_DAYS = 7;
const AHEAD_DAYS = 30;
export const ASK_AHEAD_DAYS: Record<Side, number> = { in: 60, out: AHEAD_DAYS };
const RECEIPT_NEAR_DAYS = 5;

function inWindow(day: string, back = NEAR_DAYS, ahead = AHEAD_DAYS): (r: Pick<MatchReceivable, 'writtenOn' | 'dueOn' | 'receiptOn'>) => boolean {
  const lo = addDays(day, -back);
  const hi = addDays(day, ahead);
  return (r) => r.writtenOn <= hi && (r.dueOn ?? r.writtenOn) >= lo && nearReceipt(r.receiptOn, day);
}

export const nearReceipt = (receiptOn: string | null | undefined, day: string): boolean => !receiptOn || (day >= addDays(receiptOn, -RECEIPT_NEAR_DAYS) && day <= addDays(receiptOn, RECEIPT_NEAR_DAYS));

const KRW = new Intl.NumberFormat('ko-KR');
const won = (n: number) => `${KRW.format(n)}원`;

export type Side = 'in' | 'out';

const SIGNAL_TEXT_OUT: Record<NameSignal, string> = {
  cp_account: '등록한 거래처 계좌로 보낸 돈이에요',
  alias: '기억해 둔 받는 분 이름이에요',
  holder: '받는 분이 거래처 계좌 예금주예요',
  assigned: '이 거래처 출금으로 정하셨어요',
  name: '받는 분 이름이 상호와 같아요',
  rep: '받는 분 이름이 대표자 이름과 같아요',
  prefix: '받는 분 이름이 상호 앞부분과 같아요(잘린 이름일 수 있어요)',
  longer: '받는 분 이름이 상호 앞부분과 같아요(잘린 이름일 수 있어요)',
};

const SIGNAL_TEXT: Record<NameSignal, string> = {
  cp_account: '등록한 거래처 계좌에서 온 돈이에요',
  alias: '기억해 둔 입금자 이름이에요',
  holder: '거래처 계좌 예금주 이름이에요',
  assigned: '이 거래처 입금으로 정하셨어요',
  name: '입금자 이름이 상호와 같아요',
  rep: '입금자 이름이 대표자 이름과 같아요',
  prefix: '입금자 이름이 상호 앞부분과 같아요(잘린 이름일 수 있어요)',
  longer: '입금자 이름이 상호 앞부분과 같아요(잘린 이름일 수 있어요)',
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
const dayGap = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b));
const dueGap = (r: Pick<MatchReceivable, 'dueOn' | 'writtenOn'>, day: string) => dayGap(r.dueOn ?? r.writtenOn, day);

const LATIN: Record<string, string> = { a: '에이', b: '비', c: '씨', d: '디', e: '이', f: '에프', g: '지', h: '에이치', i: '아이', j: '제이', k: '케이', l: '엘', m: '엠', n: '엔', o: '오', p: '피', q: '큐', r: '알', s: '에스', t: '티', u: '유', v: '브이', w: '더블유', x: '엑스', y: '와이', z: '제트' };
const readLatin = (x: string) => x.replace(/[a-z]/g, (ch) => LATIN[ch]!);

const CUT_LEGAL = /(?:주식회|주식|\(주|\(유)$/;

function payerVariants(raw: string | null): string[] {
  const names = payerNames(raw);
  const cut = raw && CUT_LEGAL.test(raw.trim()) ? payerNames(raw.trim().replace(CUT_LEGAL, '')) : [];
  return [...new Set([...names, ...cut])];
}

const TAIL_WORDS = ['년분?', '월분?', '차', '회분?', '대표자?', '사장님?', '경리부?', '본사', '본점', '님', '드림', '주식?', '대금', '요금', '결제', '입금', '송금', '이체', '정산', '외상', '거래', '잔금', '잔액', '선금', '선급금', '중도금', '계약금', '착수금', '기성금', '미수금', '보증금', '수수료', '월세', '식대', '세금', '부가세', 'vat', '포함', '세금계산서', '계산서', '감사', '감사합니다', '입니다'];
const TAIL_COSTS = ['물품', '공사', '납품', '거래', '외상', '자재', '용역', '운송', '운반', '배송', '물류', '택배', '인쇄', '광고', '컨설팅', '관리', '임대', '임차', '수리', '제작', '설치', '디자인', '전기', '통신', '수도', '가스', '이용', '사용', '서비스'];
const NAME_TAIL = new RegExp(`^(?:\\d+|${TAIL_WORDS.join('|')}|(?:${TAIL_COSTS.join('|')})(?:대금|대|비용|비|요금|료))+$`);

/** 입금한 사람이 거래처와 다르면 통장에 찍힌 그 이름. 같거나(상호에 '대금' 같은 꼬리말이 붙은 것도 같다) 이름이 없으면 null */
export function otherPayer(payer: string | null, cpName: string | null): string | null {
  const own = readLatin(normalizePayerName(cpName));
  const names = payerVariants(payer).filter((p) => p.length >= 2).map(readLatin);
  const same = (p: string) => p === own || (!!own && p.startsWith(own) && NAME_TAIL.test(p.slice(own.length)));
  return payer && names.length && !names.some(same) ? payer.trim() : null;
}

export function nameSignals(txn: MatchTxn, cps: Map<string, CpIndex>): Map<string, NameSignal> {
  const names = payerVariants(txn.payer)
    .filter((p) => p.length >= 2)
    .map((p) => ({ p, pr: readLatin(p) }));
  const out = new Map<string, NameSignal>();
  const put = (key: string, s: NameSignal) => {
    const cur = out.get(key);
    if (!cur || STRENGTH[s] > STRENGTH[cur]) out.set(key, s);
  };
  if (txn.assignedCpKey && cps.has(txn.assignedCpKey)) put(txn.assignedCpKey, 'assigned');
  for (const [key, c] of cps) {
    if (txn.counterAccountHmac && c.acctSet.has(txn.counterAccountHmac)) put(key, 'cp_account');
    for (const { p, pr } of names) {
      if (c.aliasSet.has(p)) put(key, 'alias');
      if (c.holderSet.has(p)) put(key, 'holder');
      if (c.nameNorm && (c.nameNorm === p || c.nameRead === pr)) put(key, 'name');
      if (c.repNorm && c.repNorm === p) put(key, 'rep');
      if (p.length >= 3) {
        const prefixOf = (x: string) => x.length > p.length && x.startsWith(p);
        if (prefixOf(c.nameNorm) || [...c.aliasSet].some(prefixOf) || [...c.holderSet].some(prefixOf)) put(key, 'prefix');
      }
      const tail = c.nameRead.length >= 2 && pr.length > c.nameRead.length && pr.startsWith(c.nameRead) ? pr.slice(c.nameRead.length) : '';
      if (tail && (NAME_TAIL.test(tail) || [c.repNorm, ...c.holderSet, ...c.aliasSet].some((x) => readLatin(x).startsWith(tail.replace(/^대표자?/, '') || tail)))) put(key, 'prefix');
      else if (tail && c.nameRead.length >= 3) put(key, 'longer');
    }
  }
  return out;
}

function sumRuns(list: MatchReceivable[], amount: number): MatchReceivable[][] {
  if (list.length < 2) return [];
  return list.length > SUM_MAX_RECEIVABLES ? lumpOf(list, amount) : runsOf(list, amount);
}

function lumpOf(list: MatchReceivable[], amount: number): MatchReceivable[][] {
  const months = [...new Set(list.map((r) => r.writtenOn.slice(0, 7)))].map((m) => list.filter((r) => r.writtenOn.startsWith(m))).filter((m) => m.length > 1 && m.reduce((n, r) => n + r.remaining, 0) === amount);
  if (months.length) return months.length === 1 ? months : [];
  const runs = runsOf(list, amount);
  return runs.length === 1 ? runs : [];
}

function runsOf(list: MatchReceivable[], amount: number): MatchReceivable[][] {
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

function setsFor(list: readonly MatchReceivable[], amount: number): number {
  const parts = list.map((r) => r.remaining).filter((v) => v < amount);
  let rest = parts.reduce((n, v) => n + v, 0);
  const ways = new Map<number, number>();
  let found = 0;
  for (const v of parts) {
    found += ways.get(amount - v) ?? 0;
    if (found > 1) return 2;
    rest -= v;
    for (const [sum, n] of [...ways, [0, 1] as const]) {
      const next = sum + v;
      if (next < amount && next + rest >= amount) ways.set(next, Math.min(2, (ways.get(next) ?? 0) + n));
    }
    if (ways.size > SUMS_MAX) return Infinity;
  }
  return found;
}

function smallSet(list: readonly MatchReceivable[], amount: number): boolean {
  const parts = list.map((r) => r.remaining).filter((v) => v < amount);
  const has = (from: number, left: number) => {
    const seen = new Set<number>();
    for (let k = from; k < parts.length; k++) {
      if (seen.has(left - parts[k]!)) return true;
      seen.add(parts[k]!);
    }
    return false;
  };
  return has(0, amount) || parts.some((v, i) => has(i + 1, amount - v));
}

const knownAs = (txn: MatchTxn, sig: ReadonlyMap<string, NameSignal>): Set<string> => new Set([...(txn.listedAs ?? []), ...[...sig].filter(([, s]) => STRENGTH[s] >= 2).map(([k]) => k)]);
const guessed = (txn: MatchTxn, sig: ReadonlyMap<string, NameSignal>, cpKey: string): boolean => {
  const s = sig.get(cpKey);
  if (s === 'longer') return true;
  const known = knownAs(txn, sig);
  return s === 'prefix' && known.size > 0 && !known.has(cpKey);
};
const paysOther = (txn: MatchTxn, cpKey: string) => [txn.listedAs, txn.leansTo].some((ks) => !!ks?.length && !ks.includes(cpKey));

function openFor(txn: MatchTxn, receivables: readonly MatchReceivable[], rejected: ReadonlySet<string>, back = NEAR_DAYS, ahead = AHEAD_DAYS): MatchReceivable[] {
  const fits = inWindow(txn.day, back, ahead);
  return receivables.filter((r) => r.remaining > 0 && fits(r) && !rejected.has(r.id));
}

const FIT_RANK: Record<AmountFit, number> = { exact: 6, fee: 5, sum: 4, lump: 3, partial: 2, over: 1 };

/** 줄 하나의 후보(사람이 뗀 짝 제외). 앞이 가장 그럴듯함 */
function candidatesFor(txn: MatchTxn, receivables: MatchReceivable[], sig: Map<string, NameSignal>, rejected: ReadonlySet<string>, tol = FEE_TOLERANCE, side: Side = 'in', ahead = AHEAD_DAYS): Candidate[] {
  const amt = txn.unallocated;
  const isOut = side === 'out';
  const texts = isOut ? SIGNAL_TEXT_OUT : SIGNAL_TEXT;
  const who = isOut ? '받는 분' : '입금자';
  if (amt <= 0) return [];
  const near = inWindow(txn.day, NEAR_DAYS, ahead);
  const open = openFor(txn, receivables, rejected, NAMED_DAYS, ahead).filter((r) => sig.has(r.cpKey) || near(r));
  const byCp = new Map<string, MatchReceivable[]>();
  for (const r of open) byCp.set(r.cpKey, [...(byCp.get(r.cpKey) ?? []), r]);
  const soon = addDays(txn.day, AHEAD_DAYS);
  const out: Candidate[] = [];
  const exactAll = open.filter((r) => r.remaining === amt);
  const known = knownAs(txn, sig);
  for (const [key, all] of byCp) {
    const s = sig.get(key) ?? null;
    const st: Strength | 0 = s ? STRENGTH[s] : 0;
    const exact = all.filter((r) => r.remaining === amt);
    const why = s ? texts[s] : null;
    for (const r of exact) {
      if (!s && (!txn.unclassified || (known.size && !known.has(key)))) continue;
      if (st >= 1) out.push({ receivableIds: [r.id], cpKey: key, fit: 'exact', signal: s, strength: st, amounts: [amt], feeGap: 0, reason: `금액이 같고 ${why}` });
      else if (exactAll.length === 1) out.push({ receivableIds: [r.id], cpKey: key, fit: 'exact', signal: null, strength: 0, amounts: [amt], feeGap: 0, reason: txn.payer ? `금액은 같고 ${who} '${txn.payer}'는 처음 보는 이름이에요` : `금액은 같고 ${who} 이름이 없어요` });
      else out.push({ receivableIds: [r.id], cpKey: key, fit: 'exact', signal: null, strength: 0, amounts: [amt], feeGap: 0, reason: '금액이 같은 건이 여러 개예요. 작성일이 이른 건부터 보여 드려요' });
    }
    if (st < 1) continue;
    const list = all.filter((r) => r.writtenOn <= soon);
    const runs = sumRuns([...list].sort((a, b) => (a.writtenOn < b.writtenOn ? -1 : a.writtenOn > b.writtenOn ? 1 : 0)), amt);
    if (!exact.some((r) => r.writtenOn <= soon))
      for (const r of list) {
        const gap = r.remaining - amt;
        if (gap > 0 && gap <= tol && r.remaining >= gap * FEE_MIN_RATIO) out.push({ receivableIds: [r.id], cpKey: key, fit: 'fee', signal: s, strength: st, amounts: [amt], feeGap: gap, reason: `수수료 ${won(gap)}을 빼고 받은 것 같아요. ${why}` });
        else if (gap > 0) out.push({ receivableIds: [r.id], cpKey: key, fit: 'partial', signal: s, strength: st, amounts: [amt], feeGap: 0, reason: `일부 ${isOut ? '냄' : '받음'} ${won(amt)}, 남은 ${won(gap)}, ${why}` });
        else if (gap < 0 && !runs.length) out.push({ receivableIds: [r.id], cpKey: key, fit: 'over', signal: s, strength: st, amounts: [r.remaining], feeGap: 0, reason: `남은 돈보다 ${won(-gap)} 많아요(${isOut ? '여러 건을 한 번에 냈거나 미리 낸 돈일 수 있어요' : '여러 건을 한 번에 보냈거나 먼저 보낸 돈일 수 있어요'}), ${why}` });
      }
    for (const run of runs)
      out.push({ receivableIds: run.map((r) => r.id), cpKey: key, fit: list.length > SUM_MAX_RECEIVABLES ? 'lump' : 'sum', signal: s, strength: st, amounts: run.map((r) => r.remaining), feeGap: 0, reason: `${run.length}건을 한 번에 ${isOut ? '낸' : '보낸'} 것 같아요. ${why}` });
  }
  const byId = new Map(open.map((r) => [r.id, r]));
  const first = (c: Candidate) => byId.get(c.receivableIds[0]!)!.writtenOn;
  const rank = (c: Candidate) => (c.fit === 'exact' && first(c) > soon ? FIT_RANK.lump : FIT_RANK[c.fit]);
  const gap = (c: Candidate) => dueGap(byId.get(c.receivableIds[0]!)!, txn.day);
  out.sort((a, b) => b.strength - a.strength || rank(b) - rank(a) || gap(a) - gap(b) || (first(a) < first(b) ? -1 : first(a) > first(b) ? 1 : 0) || (a.receivableIds[0]! < b.receivableIds[0]! ? -1 : 1));
  return out;
}

/**
 * 자동 확정(§6.3). 받을 돈: 이름이 가리키는 거래처에 같은 금액 건이 하나뿐일 때만. 나머지는 사람에게 묻는다.
 * 낼 돈: 사람이 확인한 강한 이름에 같은 금액 건이 하나이거나, 이름이 없어도 그날까지 쓴 건 중 같은 금액이 하나뿐일 때.
 * 이름이 다른 거래처를 가리키거나, 합이 같은 묶음이 있거나, 뒤 입금으로 줄어든 남은 돈이면 닫지 않는다.
 */
function autoOf(txn: MatchTxn, all: Candidate[], named: Map<string, NameSignal>, cps: Map<string, CpIndex>, recv: readonly MatchReceivable[], rejected: ReadonlySet<string>, side: Side): { receivableId: string; signal: NameSignal | 'amount' } | null {
  if (all.some((c) => c.fit === 'sum' || c.fit === 'lump')) return null;
  const settle = (id: string, signal: NameSignal | 'amount') => {
    const paidThrough = recv.find((r) => r.id === id)?.paidThrough;
    return paidThrough && paidThrough > txn.day ? null : { receivableId: id, signal };
  };
  const exact = all.filter((c) => c.fit === 'exact');
  const c = exact.length === 1 ? exact[0]! : null;
  const strongCps = [...named].filter(([, s]) => STRENGTH[s] === 3).map(([k]) => k);
  const ahead = addDays(txn.day, ADVANCE_DAYS);
  const late = side === 'in' && !!c && recv.some((r) => r.id === c.receivableIds[0] && r.writtenOn > ahead);
  if (!late && c?.signal && c.strength === 3 && strongCps.length === 1 && strongCps[0] === c.cpKey && cps.get(c.cpKey)?.cp.humanConfirmed) return settle(c.receivableIds[0]!, c.signal);
  if (!txn.unclassified) return null;
  const near = inWindow(txn.day);
  const same = openFor(txn, recv, rejected, NAMED_DAYS).filter((r) => r.remaining === txn.unallocated);
  const byName = same.filter((r) => named.has(r.cpKey) && r.writtenOn <= ahead);
  const pool = byName.length ? byName : same.filter((r) => near(r) && r.writtenOn <= txn.day);
  const keys = new Set(pool.map((r) => r.cpKey));
  if (keys.size !== 1 || [...named.keys()].some((k) => !keys.has(k))) return null;
  const cp = pool[0]!.cpKey;
  if (side === 'in' && (!named.has(cp) || pool.length !== 1)) return null;
  if (txn.askOnly || guessed(txn, named, cp)) return null;
  if (!named.has(cp) && paysOther(txn, cp)) return null;
  const nameless = !payerVariants(txn.payer).some((p) => p.length >= 2);
  if (!named.has(cp) && (pool.length !== 1 || (!nameless && txn.unallocated % 10_000 === 0))) return null;
  const nearest = pool.reduce((a, b) => (dueGap(b, txn.day) < dueGap(a, txn.day) || (dueGap(b, txn.day) === dueGap(a, txn.day) && b.writtenOn < a.writtenOn) ? b : a));
  return settle(nearest.id, named.get(cp) ?? 'amount');
}

/** 사람이 직접 받았다고 적은 건의 돈일 수 있는 줄. 다른 건을 닫지 않는다. true면 그 건의 돈으로 보고 묻지도 않는다(계산서보다 많이 이르고 적은 날과도 멀면 false) */
function heldByHand(txns: readonly MatchTxn[], handPaid: readonly HandPaid[], sigOf: (t: MatchTxn) => ReadonlyMap<string, NameSignal>, rejectedOf: (t: MatchTxn) => ReadonlySet<string>, side: Side): Map<string, boolean> {
  const pairs = txns.flatMap((t) => {
    if (!t.unclassified || t.unallocated <= 0) return [];
    const sig = sigOf(t);
    const near = inWindow(t.day, NEAR_DAYS, ASK_AHEAD_DAYS[side]);
    return handPaid
      .filter((h) => h.amount === t.unallocated && (sig.size ? sig.has(h.cpKey) : !paysOther(t, h.cpKey)) && near(h) && t.day <= addDays(h.on, RECEIPT_NEAR_DAYS) && !rejectedOf(t).has(h.id))
      .map((h) => ({ id: t.id, h, far: t.day === h.on ? -1 : dueGap(h, t.day), known: sig.size, close: h.writtenOn <= addDays(t.day, ADVANCE_DAYS) || dayGap(h.on, t.day) <= RECEIPT_NEAR_DAYS }));
  });
  const held = new Map<string, boolean>();
  const used = new Set<HandPaid>();
  for (const { id, h, close } of pairs.sort((a, b) => a.far - b.far || b.known - a.known)) {
    if (held.has(id) || used.has(h)) continue;
    held.set(id, close);
    used.add(h);
  }
  return held;
}

const CHOICES = 3;
const CHOICES_MAX = 12;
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

/** 그날에 가까운 것부터 SPLIT_POOL개. ts는 날짜순이고 돌려줄 때도 날짜순이다 */
function nearest(ts: readonly MatchTxn[], day: string, from: string, to: string, ok: (t: MatchTxn) => boolean): MatchTxn[] {
  let lo = 0;
  let hi = ts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ts[mid]!.day < day) lo = mid + 1;
    else hi = mid;
  }
  const before: MatchTxn[] = [];
  const after: MatchTxn[] = [];
  for (let i = lo - 1, j = lo; before.length + after.length < SPLIT_POOL; ) {
    const a = i >= 0 && ts[i]!.day >= from ? ts[i]! : null;
    const b = j < ts.length && ts[j]!.day <= to ? ts[j]! : null;
    if (a && (!b || dayGap(a.day, day) <= dayGap(b.day, day))) {
      if (ok(a)) before.push(a);
      i--;
    } else if (b) {
      if (ok(b)) after.push(b);
      j++;
    } else break;
  }
  return [...before.reverse(), ...after];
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
  const rows = [...input.txns].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.id < b.id ? -1 : 1)).map((t) => ({ ...t }));
  const txns = rows.filter((t) => !t.apart);
  const sigs = new Map(rows.map((t) => [t.id, nameSignals(t, cps)]));
  const sigOf = (t: MatchTxn) => sigs.get(t.id)!;
  const fits = new Map(txns.map((t) => [t.id, inWindow(t.day, NEAR_DAYS, ASK_AHEAD_DAYS[side])]));
  const byId = new Map(recv.map((r) => [r.id, r]));
  const recvAt = new Map(recv.map((r, i) => [r.id, i]));
  const recvByCp = new Map<string, MatchReceivable[]>();
  for (const r of recv) recvByCp.set(r.cpKey, [...(recvByCp.get(r.cpKey) ?? []), r]);
  const byRemaining = new Map<number, Set<MatchReceivable>>();
  const setRemaining = (r: MatchReceivable, v: number) => {
    byRemaining.get(r.remaining)?.delete(r);
    r.remaining = v;
    byRemaining.set(v, (byRemaining.get(v) ?? new Set()).add(r));
  };
  for (const r of recv) byRemaining.set(r.remaining, (byRemaining.get(r.remaining) ?? new Set()).add(r));
  const rejectedBy = new Map<string, Set<string>>();
  for (const k of input.rejects) {
    const cut = k.lastIndexOf('|');
    rejectedBy.set(k.slice(cut + 1), (rejectedBy.get(k.slice(cut + 1)) ?? new Set()).add(k.slice(0, cut)));
  }
  const NONE: ReadonlySet<string> = new Set();
  const rejectedOf = (t: MatchTxn) => rejectedBy.get(t.id) ?? NONE;
  /** 이 줄의 후보가 될 수 있는 건: 이름이 가리키는 거래처의 건과 남은 돈이 줄 금액과 같은 건. 나머지는 후보가 되지 않는다. 입력 순서를 지킨다 */
  const poolOf = (t: MatchTxn, skip?: ReadonlyMap<string, unknown>) => {
    const pool = new Set(byRemaining.get(t.unallocated));
    for (const k of sigOf(t).keys()) for (const r of recvByCp.get(k) ?? []) pool.add(r);
    return [...pool].filter((r) => !skip?.has(r.id)).sort((a, b) => recvAt.get(a.id)! - recvAt.get(b.id)!);
  };
  const soleCp = new Map<string, MatchTxn[]>();
  const nameless: MatchTxn[] = [];
  for (const t of txns) {
    const named = sigOf(t);
    if (named.size === 1) soleCp.set([...named.keys()][0]!, [...(soleCp.get([...named.keys()][0]!) ?? []), t]);
    else if (!named.size && t.unclassified) nameless.push(t);
  }
  const held = heldByHand(rows, input.handPaid ?? [], sigOf, rejectedOf, side);
  const auto: AutoMatch[] = [];
  const take = (t: MatchTxn, r: MatchReceivable, amount: number, signal: NameSignal | 'amount') => {
    auto.push({ txnId: t.id, receivableId: r.id, amount, signal });
    setRemaining(r, r.remaining - amount);
    r.paidThrough = r.paidThrough && r.paidThrough > t.day ? r.paidThrough : t.day;
    t.unallocated -= amount;
  };
  const onlyName = (t: MatchTxn, cpKey: string): NameSignal | null => {
    const named = sigOf(t);
    const s = named.get(cpKey);
    return s && named.size === 1 && STRENGTH[s] >= 2 ? s : null;
  };
  const openOf = (t: MatchTxn, cpKey: string) => {
    const hi = addDays(t.day, AHEAD_DAYS);
    return (recvByCp.get(cpKey) ?? []).filter((r) => r.remaining > 0 && r.writtenOn <= hi && !rejectedOf(t).has(r.id));
  };
  const setsOf = (t: MatchTxn, cpKey: string) => setsFor(openOf(t, cpKey), t.unallocated);
  const alone = (t: MatchTxn, cpKey: string) => {
    const sets = setsOf(t, cpKey);
    if (sets !== Infinity) return sets === 0;
    const open = openOf(t, cpKey);
    return !!onlyName(t, cpKey) && open.filter((r) => r.remaining === t.unallocated).length === 1 && !smallSet(open, t.unallocated);
  };
  const oneFits = (t: MatchTxn, r: MatchReceivable) => {
    if (sigOf(t).size) return [...new Set([r.cpKey, ...sigOf(t).keys()])].every((k) => alone(t, k));
    const same = [...(byRemaining.get(t.unallocated) ?? [])].filter((x) => x.writtenOn <= t.day && !rejectedOf(t).has(x.id));
    return same.length === 1 && [...recvByCp.keys()].every((k) => alone(t, k));
  };
  const partsFor = (r: MatchReceivable) => {
    const lo = addDays(r.writtenOn, -AHEAD_DAYS);
    return (soleCp.get(r.cpKey) ?? []).filter((t) => t.unallocated > 0 && t.unallocated < r.remaining && t.day >= lo && fresh(r, t.day) && !rejectedOf(t).has(r.id) && onlyName(t, r.cpKey));
  };
  const byWritten = [...recv].sort((a, b) => (a.writtenOn < b.writtenOn ? -1 : a.writtenOn > b.writtenOn ? 1 : 0));
  let before: number;
  do {
    before = auto.length;
    for (const t of txns) {
      if (t.unallocated <= 0 || t.released || held.has(t.id) || (side === 'in' && rejectedOf(t).size)) continue;
      const pool = poolOf(t);
      const cands = candidatesFor(t, pool, sigOf(t), rejectedOf(t), tol, side);
      const a = autoOf(t, cands, sigOf(t), cps, pool, rejectedOf(t), side);
      if (a && oneFits(t, byId.get(a.receivableId)!)) {
        take(t, byId.get(a.receivableId)!, t.unallocated, a.signal);
        continue;
      }
      if (side === 'in' || cands.some((c) => c.fit === 'exact')) continue;
      const key = [...sigOf(t).keys()][0];
      if (!key || !onlyName(t, key)) continue;
      const settled = (c: Candidate) => c.receivableIds.every((id) => fresh(byId.get(id)!, t.day));
      const sums = cands.filter((c) => c.fit === 'sum');
      const fees = cands.filter((c) => c.fit === 'fee');
      if (sums.length !== 1 && fees.length !== 1) continue;
      const sets = setsOf(t, key);
      const s = sets === 1 && sums.length === 1 && settled(sums[0]!) && !openOf(t, key).some((r) => r.remaining > t.unallocated) ? onlyName(t, key) : null;
      if (s) for (const id of sums[0]!.receivableIds) take(t, byId.get(id)!, byId.get(id)!.remaining, s);
      const f = sets === 0 && fees.length === 1 && settled(fees[0]!) ? onlyName(t, key) : null;
      if (f) {
        const r = byId.get(fees[0]!.receivableIds[0]!)!;
        take(t, r, t.unallocated, f);
        auto[auto.length - 1]!.feeGap = r.remaining;
        setRemaining(r, 0);
      }
    }
    for (const r of side === 'in' ? [] : byWritten) {
      if (r.remaining <= 0) continue;
      const parts = partsFor(r).filter((t) => !t.released && !held.has(t.id));
      const hits = parts.length > SPLIT_POOL ? [] : splitsOf(parts, r.remaining);
      if (hits.length !== 1 || hits[0]!.some((t) => setsOf(t, r.cpKey) > 0)) continue;
      const elsewhere = recvByCp.get(r.cpKey)!.some((o) => {
        if (o === r || o.remaining <= 0) return false;
        const ps = partsFor(o);
        return hits[0]!.some((t) => ps.includes(t)) && (ps.length > SPLIT_POOL || splitsOf(ps, o.remaining).some((ts) => ts.some((t) => hits[0]!.includes(t))));
      });
      if (elsewhere) continue;
      for (const t of hits[0]!) take(t, r, t.unallocated, onlyName(t, r.cpKey)!);
    }
  } while (auto.length > before);
  const candidates = new Map<string, Candidate[]>(rows.flatMap((t) => (t.apart && t.unallocated > 0 ? [[t.id, []]] : [])));
  const arrived = new Map<string, Arrival>();
  for (const t of txns) {
    if (t.unallocated <= 0) continue;
    const cands = candidatesFor(t, poolOf(t), sigOf(t), rejectedOf(t), tol, side, ASK_AHEAD_DAYS[side]);
    const alike = cands.filter((c) => c.fit === cands[0]!.fit && (c.fit === 'exact' || c.fit === 'fee')).length;
    candidates.set(t.id, cands.slice(0, Math.min(CHOICES_MAX, Math.max(CHOICES, alike))).map((c) => (held.get(t.id) ? { ...c, held: true } : c)));
    if (side !== 'in') continue;
    const cs = arrived.size ? candidatesFor(t, poolOf(t, arrived), sigOf(t), rejectedOf(t), tol, side, ASK_AHEAD_DAYS[side]) : cands;
    const c = cs[0];
    if (!c?.signal || t.askOnly || held.has(t.id) || guessed(t, sigOf(t), c.cpKey) || !ARRIVAL_FITS.has(c.fit)) continue;
    if (c.receivableIds.some((id) => byId.get(id)!.writtenOn > addDays(t.day, ADVANCE_DAYS))) continue;
    if (cs.some((x) => x.cpKey !== c.cpKey && x.fit === c.fit && x.strength === c.strength)) continue;
    if (c.fit === 'exact' ? !oneFits(t, byId.get(c.receivableIds[0]!)!) : setsOf(t, c.cpKey) !== (c.fit === 'sum' ? 1 : 0)) continue;
    for (const id of c.receivableIds) arrived.set(id, { txnId: t.id, candidate: c });
  }
  const splits: SplitSuggestion[] = [];
  if (side === 'in') {
    const taken = new Set([...arrived.values()].map((a) => a.txnId));
    const bySender = new Map<string, MatchTxn[]>();
    for (const t of txns) {
      if (t.unallocated <= 0) continue;
      const sender = normalizePayerName(t.payer);
      const ts = bySender.get(sender);
      if (ts) ts.push(t);
      else bySender.set(sender, [t]);
    }
    const strangers = new Set(nameless.map((t) => normalizePayerName(t.payer)));
    const senders = [...bySender].flatMap(([sender, ts]) => (ts.length > 1 && strangers.has(sender) ? [ts] : []));
    const found = new Map<MatchReceivable, MatchTxn[][]>();
    for (const r of recv) {
      if (r.remaining <= 0 || arrived.has(r.id)) continue;
      const lo = addDays(r.writtenOn, -ASK_AHEAD_DAYS[side]);
      const hi = addDays(r.dueOn ?? r.writtenOn, NEAR_DAYS);
      const ok = (t: MatchTxn) => t.unallocated > 0 && t.unallocated < r.remaining && fits.get(t.id)!(r) && (!sigOf(t).size || sigOf(t).has(r.cpKey)) && fresh(r, t.day) && !paysOther(t, r.cpKey) && !taken.has(t.id) && !held.has(t.id) && !rejectedOf(t).has(r.id) && !candidates.get(t.id)?.some((c) => c.fit === 'exact' && byId.get(c.receivableIds[0]!)!.writtenOn <= addDays(t.day, AHEAD_DAYS));
      const hits = new Map([soleCp.get(r.cpKey) ?? [], ...senders].flatMap((ts) => splitsOf(nearest(ts, r.writtenOn, lo, hi, ok), r.remaining)).map((ts) => [ts.map((t) => t.id).join(), ts]));
      if (hits.size) found.set(r, [...hits.values()]);
    }
    const claims = new Map<string, number>();
    for (const hits of found.values()) for (const t of new Set(hits.flat())) claims.set(t.id, (claims.get(t.id) ?? 0) + 1);
    for (const [r, hits] of found) {
      if (hits.length !== 1 || hits[0]!.some((t) => claims.get(t.id) !== 1)) continue;
      splits.push({ named: hits[0]!.every((t) => sigOf(t).has(r.cpKey)), receivableId: r.id, txnIds: hits[0]!.map((t) => t.id) });
    }
  }
  return { auto, candidates, arrived, splits };
}
