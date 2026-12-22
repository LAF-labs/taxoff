import type { QuickHint, QuickMiss, QuickRow } from './quick.ts';

/**
 * 은행마다 다른 거래내역 표 읽기(ADR-095 결정 12). 열은 머리글 이름으로 찾고, 못 찾거나 겹치면 엔진의 위치 찾기 모델(jev → deepseek)이
 * 가린 열 목록(머리글과 칸 모양만, 값 없음)에서 고른다. 값은 금고가 PC 안에서 읽는다.
 * 어느 쪽으로 찾았든 거래 시각으로 정한 순서에서 줄마다 "앞 줄 잔액 + 입금 - 출금 = 이 줄 잔액"이 맞아야 받는다.
 * 모델이 고른 열은 시각으로 순서를 정할 수 없으면(줄 하나, 모든 줄이 같은 시각) 받지 않는다.
 */
export const TABLE_SLOTS = {
  date: { role: 'column', describe: '거래내역 표에서 거래한 날짜(또는 날짜와 시각)가 든 열', namePattern: '일시|일자|날짜|거래일' },
  time: { role: 'column', describe: '거래내역 표에서 거래 시각만 든 열(날짜 열에 시각이 같이 있으면 없음)', namePattern: '시간|시각' },
  memo: { role: 'column', describe: '거래내역 표에서 거래 종류(적요, 구분)가 든 열', namePattern: '적요|구분|거래내용' },
  note: { role: 'column', describe: '거래내역 표에서 보낸 사람·받는 사람·기재 내용이 든 열', namePattern: '내용|보낸|받는|입금자|의뢰인|메모' },
  out: { role: 'column', describe: '거래내역 표에서 출금(찾으신, 지급) 금액 열', namePattern: '출금|찾으신|지급' },
  in: { role: 'column', describe: '거래내역 표에서 입금(맡기신) 금액 열', namePattern: '입금|맡기신' },
  balance: { role: 'column', describe: '거래내역 표에서 거래 뒤 잔액 열', namePattern: '잔액|잔고' },
} as const;
export type TableSlot = keyof typeof TABLE_SLOTS;
const REQUIRED: readonly TableSlot[] = ['date', 'out', 'in', 'balance'];

const HEAD_RE: Record<TableSlot, RegExp> = {
  date: /^(?:거래)?(?:일시|일자|날짜|일)$|^거래일시$/,
  time: /^(?:거래)?(?:시간|시각)$/,
  memo: /^(?:적요|구분|거래구분|거래내용)$/,
  note: /^(?:기재내용|내용|보낸분\/?받는분|받는분\/?보낸분|보낸분|받는분|입금자명?|의뢰인|거래처|통장메모|메모)$/,
  out: /^(?:출금|찾으신|지급)(?:액|금액)?$/,
  in: /^(?:입금|맡기신)(?:액|금액)?$/,
  balance: /^(?:거래후)?(?:잔액|잔고)$/,
};

const headKey = (s: string) => s.replace(/\s+/g, '').replace(/\((?:원|₩|KRW)\)$/i, '');
const colId = (i: number) => `col${i}`;

/** 칸 모양: 숫자 묶음은 9, 금액은 9,999, 글자는 가·a 한 개로. 값·이름·자릿수는 남지 않는다 */
export function cellShape(s: string): string {
  return s
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[0-9]{1,3}(?:,[0-9]{3})+/g, '¤')
    .replace(/[0-9]+/g, '9')
    .replace(/[가-힣]+/g, '가')
    .replace(/[A-Za-z]+/g, 'a')
    .replace(/[^¤9,가a .:\-/()+]/g, '')
    .replace(/¤/g, '9,999')
    .slice(0, 24);
}

/** 모델에 보낼 수 있는 열 목록: 머리글(은행이 붙인 이름)과 앞 세 줄의 칸 모양 */
export function tableListing(head: string[], rows: string[][]): QuickMiss['listing'] {
  return head.map((h, i) => {
    const shapes = [...new Set(rows.slice(0, 3).map((r) => cellShape(r[i] ?? '')))].join(' / ');
    return { n: i + 1, name: `${headKey(h).slice(0, 20)} | ${shapes || '(빈칸)'}`.slice(0, 40), id: colId(i) };
  });
}

export type TableColumns = Partial<Record<TableSlot, number>>;

/**
 * 머리글로 열을 찾는다. 힌트(모델이 고른 열 id)가 있으면 그 열을 쓴다. 한 열에 두 자리를 주지 않는다.
 * 구분과 적요가 같이 있으면(하나 빠른조회) 구분이 거래 종류, 적요가 보낸 사람이다.
 */
export function tableColumns(head: string[], hints: Partial<Record<TableSlot, QuickHint>>): { cols: TableColumns; missing: TableSlot[]; byHint: boolean } {
  const keys = head.map(headKey);
  const cols: TableColumns = {};
  let byHint = false;
  for (const slot of Object.keys(TABLE_SLOTS) as TableSlot[]) {
    const h = hints[slot];
    const fromHint = h && 'id' in h ? /^col([0-9]{1,2})$/.exec(h.id) : null;
    if (fromHint && Number(fromHint[1]) < head.length) {
      cols[slot] = Number(fromHint[1]);
      byHint = true;
      continue;
    }
    const hits = keys.flatMap((k, i) => (HEAD_RE[slot].test(k) ? [i] : []));
    if (hits.length === 1) cols[slot] = hits[0];
  }
  const kind = keys.flatMap((k, i) => (/^(?:구분|거래구분)$/.test(k) ? [i] : []));
  const summary = keys.indexOf('적요');
  const typeAndSummaryBothThere = cols.memo === undefined && cols.note === undefined && kind.length === 1 && summary >= 0 && !hints.memo && !hints.note;
  if (typeAndSummaryBothThere) {
    cols.memo = kind[0];
    cols.note = summary;
  }
  const used = Object.values(cols);
  const twice = new Set(used.filter((c, i) => used.indexOf(c) !== i));
  for (const slot of Object.keys(cols) as TableSlot[]) if (twice.has(cols[slot]!)) delete cols[slot];
  return { cols, missing: REQUIRED.filter((s) => cols[s] === undefined), byHint };
}

const money = (s: string, signed: boolean): number | null => {
  const v = s.replace(/[\s원₩]/g, '');
  if (v === '' || v === '-') return 0;
  if (!(signed ? /^[-+]?(?:[0-9]{1,3}(?:,[0-9]{3})*|[0-9]+)$/ : /^\+?(?:[0-9]{1,3}(?:,[0-9]{3})*|[0-9]+)$/).test(v)) return null;
  const n = Number(v.replace(/[,+]/g, ''));
  return Number.isSafeInteger(n) ? n : null;
};

const DATE = /^(\d{4})[.\-/]?(\d{2})[.\-/]?(\d{2})(?:\s*\(?\s*(\d{2})[.:](\d{2})(?:[.:](\d{2}))?\s*\)?)?$/;
const TIME = /^(\d{2})[.:](\d{2})(?:[.:](\d{2}))?$/;

/** 은행이 "조회된 내역이 없습니다" 한 줄만 주는 표. 칸이 머리글보다 적은 한 줄이다 */
export const NO_DATA = /(조회|거래)\S{0,3}\s*(거래)?\s*(내역|자료)[이은]?\s*(없|존재하지\s*않)/;

/** 줄 순서는 거래 시각으로 정한다. 시각이 앞뒤로 섞이면 표를 믿지 않고, 모든 줄의 시각이 같으면 순서를 모른다 */
export function rowOrder(rows: readonly QuickRow[]): 'oldest_first' | 'newest_first' | 'unknown' | 'mixed' {
  const up = rows.slice(1).every((r, i) => rows[i]!.at <= r.at);
  const down = rows.slice(1).every((r, i) => rows[i]!.at >= r.at);
  if (up && down) return 'unknown';
  return up ? 'oldest_first' : down ? 'newest_first' : 'mixed';
}

/**
 * 과거에서 최신으로 이웃 두 줄마다 "앞 줄 잔액 + 입금 - 출금 = 이 줄 잔액". 방향은 시각으로 정한 하나만 본다:
 * 최신순 표를 과거순으로 읽으면서 입금·출금을 바꿔 고른 열도 같은 금액이 되풀이되면 셈이 맞기 때문이다.
 */
export function balanceChainHolds(rows: readonly QuickRow[], order: 'oldest_first' | 'newest_first'): boolean {
  const list = order === 'oldest_first' ? rows : [...rows].reverse();
  return list.length >= 2 && list.slice(1).every((r, i) => list[i]!.balance + r.in - r.out === r.balance);
}

export type TableRead = { ok: true; rows: QuickRow[] } | { ok: false; reason: string; misses?: QuickMiss[] };

/**
 * 표 → 거래. 머리글로 찾은 열은 그대로 받고(우리은행처럼 실화면으로 확인한 열 이름), 모델이 고른 열은 잔액 셈이 맞을 때만 받는다.
 * 줄 하나라도 읽지 못하면 표 전체를 실패로 본다(줄을 조용히 빼지 않는다).
 */
export function readBankTable(head: string[], rows: string[][], hints: Partial<Record<TableSlot, QuickHint>>, from: string, to: string): TableRead {
  if (rows.length === 1 && rows[0]!.length < head.length && NO_DATA.test(rows[0]!.join(' '))) return { ok: true, rows: [] };
  const { cols, missing, byHint } = tableColumns(head, hints);
  const misses = (slots: readonly TableSlot[]): TableRead => {
    const listing = tableListing(head, rows);
    return { ok: false, reason: 'site_changed', misses: slots.map((slot) => ({ slot: slot as QuickMiss['slot'], ...TABLE_SLOTS[slot], listing })) };
  };
  if (missing.length) return misses(missing);
  const out: QuickRow[] = [];
  for (const r of rows) {
    if (r.length !== head.length) return { ok: false, reason: 'site_changed' };
    const d = DATE.exec(r[cols.date!]!.trim());
    const t = cols.time !== undefined ? TIME.exec(r[cols.time]!.trim()) : null;
    if (!d || (cols.time !== undefined && !t)) return byHint ? misses(['date', 'time']) : { ok: false, reason: 'site_changed' };
    const o = money(r[cols.out!]!, false);
    const i = money(r[cols.in!]!, false);
    const bal = money(r[cols.balance!]!, true);
    if (o === null || i === null || bal === null || r[cols.balance!]!.trim() === '') return byHint ? misses(['out', 'in', 'balance']) : { ok: false, reason: 'site_changed' };
    const day = `${d[1]}-${d[2]}-${d[3]}`;
    if (day < from || day > to) return { ok: false, reason: 'site_changed' };
    const hh = t ? [t[1], t[2], t[3] ?? '00'] : [d[4] ?? '00', d[5] ?? '00', d[6] ?? '00'];
    out.push({ at: `${day} ${hh[0]}:${hh[1]}:${hh[2]}`, memo: cols.memo !== undefined ? r[cols.memo]! : '', note: cols.note !== undefined ? r[cols.note]! : '', out: o, in: i, balance: bal });
  }
  const order = rowOrder(out);
  if (order === 'mixed') return { ok: false, reason: 'site_changed' };
  if (order === 'unknown') {
    if (byHint) return { ok: false, reason: 'site_changed' };
    const either = out.length < 2 || balanceChainHolds(out, 'oldest_first') || balanceChainHolds(out, 'newest_first');
    return either ? { ok: true, rows: out } : { ok: false, reason: 'site_changed' };
  }
  return balanceChainHolds(out, order) ? { ok: true, rows: out } : misses(['out', 'in', 'balance']);
}
