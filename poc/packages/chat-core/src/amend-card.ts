import {
  AMEND_DATE,
  AMEND_FULL_CANCEL,
  AMEND_GROUPS,
  AMEND_GROUP_LABEL,
  AMEND_HINT,
  AMEND_LABEL,
  amendCurrent,
  amendEditAmount,
  amendNotice,
  amendPlan,
  amendStart,
  amendTitle,
  isAmendWhat,
  type AmendOriginal,
  type AmendPlan,
  type AmendValues,
  type AmendWhat,
} from './amend.ts';
import { JUST_ISSUED, type AmendAmountSaid } from './amend-said.ts';
import { splitVat, won } from './fill.ts';
import type { Vat } from './tables.ts';

/**
 * 수정세금계산서 카드(ADR-058 결정 5)의 상태와 계산. PC(shell)와 폰이 같은 카드 상태를 쓴다. 카드 모양은 승인된 캔버스 "수정세금계산서 화면" PC 1~3이다.
 * 계산은 전부 chat-core amend.ts를 쓴다(엔진 startAmend와 같은 식). 이 모듈은 고른 계산서, 고른 사유, 고친 값을 들고 있다가 화면에 보일 값을 낸다.
 */

/** 말에서 읽은 수정 값. delta면 금액은 줄이거나 늘린 만큼이고, 아니면 고친 뒤의 값이다. unclear면 금액을 말했는데 무슨 뜻인지 몰라 채우지 않는다. */
export interface AmendSaid {
  issueDate?: string;
  /** issueDate를 작성일로 하라고 분명히 말했다 */
  dateTo?: true;
  supply?: number;
  tax?: number;
  item?: string;
  delta?: 'less' | 'more';
  /** 부가세 말 없이 말한 금액 그대로 */
  bare?: number;
  unclear?: true;
  /** 앞서 한 말의 금액을 다시 넘긴 것(새로 한 말이 아니다) */
  repeated?: true;
  /** 고를 계산서의 작성일 끝자리("-11-05", "-05") */
  issued?: string;
}

/** 말한 금액과 그 뜻을 카드에 넘길 값으로 바꾼다. fallback은 말에 없을 때 쓰는 부가세 별도/포함 설정이다. 모델이 준 부가세 값은 사장님이 하지 않은 말일 수 있어 받지 않는다. */
export function amendSaidMoney(amount: number, read: AmendAmountSaid, fallback: Vat): AmendSaid {
  const repeated = read.now ? {} : { repeated: true as const };
  if (read.means === 'unclear') return { unclear: true, ...repeated };
  const v = splitVat(amount, read.vat ?? fallback);
  return { supply: v.supply, tax: v.tax, ...(read.means === 'new' ? {} : { delta: read.means }), ...(read.vat ? {} : { bare: amount }), ...repeated };
}

/** 말한 날짜가 그날 끊은 계산서를 부른 것일 수 있으면 작성일로 쓰지 않는다. */
export function settleDay(rows: readonly { issueDate?: string | null; issuedOn?: string | null; date?: string }[], said: AmendSaid): AmendSaid {
  const { issueDate, ...rest } = said;
  return issueDate && !said.dateTo && rows.some((r) => [r.issueDate, r.issuedOn, r.date].includes(issueDate)) ? rest : said;
}

/**
 * 고치거나 취소할 수 있는 장인가. 수정분은 잘못 적음으로 새로 끊은 계산서만이고, 취소분과 금액만 바꾼 장은 아니다.
 * rows에 당초분이 없거나 어느 장이 새 계산서인지 하나로 정해지지 않으면 아니다.
 */
export function amendable(x: AmendRow, rows: readonly AmendRow[]): boolean {
  if (typeof x.supply !== 'number' || x.supply <= 0) return false;
  if (!x.amendOf) return true;
  return rows.some((r) => r.approvalNo === x.amendOf && r.amend?.replaced) && new Set(rows.filter((r) => r.amendOf === x.amendOf && (r.supply ?? 0) > 0).map((r) => r.approvalNo)).size === 1;
}
interface AmendRow {
  approvalNo?: string | null;
  amendOf?: string | null;
  supply?: number | null;
  amend?: { replaced: boolean } | null;
}

export interface AmendSource extends AmendOriginal {
  counterpartyId: string;
}

/** 고칠 수 있는 것이 하나뿐인데 사장님이 때나 차례로 부른 그 계산서인지 모르면, 말한 금액의 뜻을 비운다. 여러 장이면 사장님이 카드에서 고르므로 그대로다. */
export function heardFor(heard: AmendAmountSaid, open: readonly Pick<AmendSource, 'approvalNo' | 'issueDate' | 'issuedOn'>[], issued: string | null, just: string | null): AmendAmountSaid {
  const [o, ...more] = open;
  if (!heard.which || more.length) return heard;
  const named = !!o && !!issued && (issued === JUST_ISSUED ? o.approvalNo === just : [o.issueDate, o.issuedOn].some((d) => d?.endsWith(issued)));
  return named ? heard : { ...heard, means: 'unclear' };
}

export interface AmendCard {
  originals: AmendSource[];
  pick: number | null;
  what: AmendWhat | null;
  values: AmendValues | null;
  /** 대화에서 읽은 값(사유를 고르면 미리 채운다). */
  said: AmendSaid;
  today: string;
  view: AmendView;
}

export type AmendField = 'issueDate' | 'counterpartBizNo' | 'item' | 'supply' | 'tax' | 'total';

export interface AmendView {
  title: string;
  /** 제목 앞 아이콘: pencil(고치기) 또는 cancel(전부 취소) */
  icon: 'pencil' | 'cancel';
  stage: 'which' | 'what' | 'values';
  which: Array<{ date: string; item: string; total: number }>;
  original: { date: string; total: number } | null;
  groups: Array<Array<{ what: AmendWhat; label: string; hint: string }>>;
  /** groups와 같은 순서의 묶음 이름 */
  groupLabels: readonly string[];
  label: string | null;
  /** 값 줄(사유를 고른 뒤). edit이 false면 글자로만 보인다. */
  rows: Array<{ field: 'issueDate' | 'counterpartBizNo' | 'item'; label: string; value: string; edit: boolean }>;
  amounts: Array<{ field: 'supply' | 'tax' | 'total'; label: string; before: number; after: number }> | null;
  notice: string | null;
  ready: boolean;
}

const MAX_ORIGINALS = 5;

const nameOf = (os: readonly AmendSource[]) => {
  const names = [...new Set(os.map((o) => o.counterpartName))];
  return names.length === 1 ? names[0]! : '';
};
const titleOf = (name: string, what: AmendWhat | null) => amendTitle(name, what).trim();

/** 사유를 고른 뒤 묻는 값(홈택스에서 사람이 넣는 것만, ADR-058 결정 5 표). */
const ASKS: Readonly<Record<AmendWhat, { rows: Array<'issueDate' | 'counterpartBizNo' | 'item'>; amounts: boolean }>> = {
  wrong_entry: { rows: ['issueDate', 'counterpartBizNo', 'item'], amounts: true },
  duplicate: { rows: ['issueDate'], amounts: false },
  local_lc: { rows: [], amounts: false },
  amount_changed: { rows: ['issueDate'], amounts: true },
  deal_cancelled: { rows: ['issueDate'], amounts: false },
  returned: { rows: ['issueDate'], amounts: true },
};
const ROW_LABEL = { issueDate: '작성일', counterpartBizNo: '거래처 번호', item: '품목' } as const;
const AMOUNT_LABEL = { supply: '공급가액', tax: '부가세', total: '합계' } as const;

export const bizNoText = (v: string) => (/^\d{10}$/.test(v) ? `${v.slice(0, 3)}-${v.slice(3, 5)}-${v.slice(5)}` : v);
export const mdText = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? `${Number(d.slice(5, 7))}월 ${Number(d.slice(8, 10))}일` : d);

export function amendCardOriginal(card: Pick<AmendCard, 'originals' | 'pick'>): AmendSource | null {
  if (card.pick !== null) return card.originals[card.pick] ?? null;
  return card.originals.length === 1 ? card.originals[0]! : null;
}

export function amendCardPlan(card: AmendCard): AmendPlan | null {
  const o = amendCardOriginal(card);
  return o && card.what && card.values ? amendPlan(o, card.what, card.values, card.today) : null;
}

function viewOf(card: Omit<AmendCard, 'view'>): AmendView {
  const o = amendCardOriginal(card);
  const what = o ? card.what : null;
  const name = o ? o.counterpartName : nameOf(card.originals);
  const plan = o && what && card.values ? amendPlan(o, what, card.values, card.today) : null;
  const v = card.values;
  const ask = what ? ASKS[what] : null;
  return {
    title: titleOf(name, what),
    icon: what && AMEND_FULL_CANCEL.has(what) ? 'cancel' : 'pencil',
    stage: !o ? 'which' : !what ? 'what' : 'values',
    which: o ? [] : card.originals.map((x) => ({ date: x.issueDate, item: x.item, total: x.supply + x.tax })),
    original: o ? { date: o.issueDate, total: o.supply + o.tax } : null,
    groups: AMEND_GROUPS.map((g) => g.map((w) => ({ what: w, label: AMEND_LABEL[w], hint: AMEND_HINT[w] }))),
    groupLabels: AMEND_GROUP_LABEL,
    label: what ? AMEND_LABEL[what] : null,
    rows:
      ask && v && o
        ? ask.rows.map((f) => ({
            field: f,
            label: ROW_LABEL[f],
            value: f === 'issueDate' ? mdText(AMEND_DATE[what!] === 'original' ? o.issueDate : v.issueDate) : f === 'counterpartBizNo' ? bizNoText(v.counterpartBizNo) : v.item,
            edit: f !== 'issueDate' || AMEND_DATE[what!] !== 'original',
          }))
        : [],
    amounts:
      ask?.amounts && plan
        ? (['supply', 'tax', 'total'] as const).map((f) => ({ field: f, label: AMOUNT_LABEL[f], before: plan.before[f], after: plan.after[f] }))
        : null,
    notice: plan ? amendNotice(plan) : null,
    ready: !!plan?.ready,
  };
}

/** 말한 날짜에 끊은 계산서가 하나뿐이면 그 자리 */
function pickIssued(os: readonly AmendSource[], issued: string | undefined): number | null {
  const at = issued ? os.flatMap((o, i) => (o.issueDate.endsWith(issued) ? [i] : [])) : [];
  return at.length === 1 ? at[0]! : null;
}

const withView = (c: Omit<AmendCard, 'view'>): AmendCard => ({ ...c, view: viewOf(c) });

/** 대화에서 찾은 당초분(최신이 앞)으로 카드를 만든다. 사유는 비워 둔다(결정 2: 사장님이 카드에서 고른다). */
export function amendCardNew(originals: readonly AmendSource[], said: AmendSaid, today: string): AmendCard {
  const os = originals.slice(0, MAX_ORIGINALS);
  if (!os.length) throw new Error('amend.not_amendable');
  return withView({ originals: os, pick: os.length === 1 ? 0 : pickIssued(os, said.issued), what: null, values: null, said: settleDay(originals, said), today });
}

/**
 * 말에서 읽은 값을 고른 사유에 맞춘다. 줄이거나 늘린 만큼을 말했으면 금액 바뀜과 반품은 지금 남은 값에 더하고 빼 "고친 뒤" 값으로 바꾸고,
 * 다른 사유는 금액을 미리 채우지 않는다. 부가세가 없는 계산서(영세율, 면세)는 10%를 붙이지 않게 채우지 않는다.
 * 부가세 말 없이 말한 금액이 이 계산서의 공급가액과 합계 사이면 부가세를 넣은 값인지 뺀 값인지 알 수 없어 채우지 않는다.
 */
function saidFor(o: AmendSource, what: AmendWhat, said: AmendSaid): Partial<AmendValues> {
  const { delta, supply, tax, issueDate, item, bare } = said;
  const rest = { ...(issueDate ? { issueDate } : {}), ...(item ? { item } : {}) };
  const cur = amendCurrent(o);
  if (supply === undefined || (o.tax === 0 && o.supply >= 10)) return rest;
  if (bare !== undefined && bare >= Math.min(o.supply, cur.supply) && bare <= Math.max(o.supply + o.tax, cur.supply + cur.tax)) return rest;
  const vat = tax ?? Math.floor(supply / 10);
  if (!delta) return { ...rest, supply, tax: vat };
  if (what !== 'amount_changed' && !(what === 'returned' && delta === 'less')) return rest;
  const sign = delta === 'more' ? 1 : -1;
  const after = { supply: cur.supply + sign * supply, tax: cur.tax + sign * vat };
  return after.supply >= 0 && after.tax >= 0 ? { ...rest, ...after } : rest;
}

/** 폰이 보낸 수정(사유와 고친 뒤 값)을 그대로 카드에 둔다(ADR-058 결정 8). 막는 것은 카드 계산과 엔진이 다시 본다. */
export function amendCardWith(card: AmendCard, what: AmendWhat, values: AmendValues, today: string = card.today): AmendCard {
  if (!amendCardOriginal(card)) throw new Error('bad_pick');
  return withView({ originals: card.originals, pick: card.pick, what, values: { ...values }, said: card.said, today });
}

const AMOUNT_WHATS: ReadonlySet<AmendWhat> = new Set(['wrong_entry', 'amount_changed', 'returned']);
/**
 * 사유를 (다시) 고른다. 새 사유의 기본값을 채우되, 앞 사유에서 사장님이 고친 날짜와 금액은 새 사유에도 그 칸이 있으면 그대로 둔다
 * (대표 2026-11-24: 사유를 잘못 골랐을 수 있으니 고른 뒤에도 바꿀 수 있어야 한다).
 */
function rewhat(o: AmendSource, card: Pick<AmendCard, 'what' | 'values' | 'said'>, what: AmendWhat, today: string): AmendValues {
  const fresh = amendStart(o, what, today, saidFor(o, what, card.said));
  const prevWhat = card.what;
  const prev = card.values;
  if (!prevWhat || !prev || prevWhat === what) return fresh;
  const was = amendStart(o, prevWhat, today, saidFor(o, prevWhat, card.said));
  const out = { ...fresh };
  if (prev.issueDate !== was.issueDate && AMEND_DATE[what] !== 'original') out.issueDate = prev.issueDate;
  if ((prev.supply !== was.supply || prev.tax !== was.tax) && AMOUNT_WHATS.has(prevWhat) && AMOUNT_WHATS.has(what)) {
    out.supply = prev.supply;
    out.tax = prev.tax;
  }
  return out;
}

/** 날이 바뀌었을 수 있을 때(준비 직전) 오늘만 새로 정해 다시 계산한다. 고친 값은 그대로다. */
export function amendCardToday(card: AmendCard, today: string): AmendCard {
  return withView({ originals: card.originals, pick: card.pick, what: card.what, values: card.values, said: card.said, today });
}

/** 같은 계산서를 고치는 카드인가를 가르는 값(당초분 승인번호들) */
export const amendKey = (card: AmendCard): string => card.originals.map((x) => x.approvalNo).join();

const tellsMoney = (said: AmendSaid): boolean => said.supply !== undefined || !!said.unclear;
const sameMoney = (a: AmendSaid, b: AmendSaid): boolean => a.supply === b.supply && a.tax === b.tax && a.delta === b.delta && a.unclear === b.unclear;

/** 카드의 금액이 이미 말이나 손으로 바뀌었는가. 그러면 "10만원 깎아 줘"가 처음 금액에서인지 바뀐 금액에서인지 알 수 없다. */
function moneyMoved(card: AmendCard, today: string): boolean {
  if (card.said.supply !== undefined) return true;
  const o = amendCardOriginal(card);
  if (!o || !card.what || !card.values) return false;
  const start = amendStart(o, card.what, today);
  return card.values.supply !== start.supply || card.values.tax !== start.tax;
}

/**
 * 이미 띄운 카드에 새로 말한 값을 더한다("금액만 120만"). 고른 계산서와 사유, 카드에서 고친 다른 값은 그대로다.
 * 금액을 말했는데 채울 수 없으면 앞서 채운 금액을 남기지 않고 지금 금액으로 되돌려 사장님이 넣게 한다.
 */
export function amendCardSay(was: AmendCard, words: AmendSaid, today: string = was.today): AmendCard {
  const heard = settleDay(was.originals, words);
  const pick = pickIssued(was.originals, heard.issued);
  const card = pick === null || pick === was.pick ? was : amendCardUpdate(was, { pick }, today);
  const others: AmendSaid = { ...(heard.issueDate ? { issueDate: heard.issueDate } : {}), ...(heard.item ? { item: heard.item } : {}) };
  const said: AmendSaid = heard.repeated && sameMoney(card.said, heard) ? others : !heard.repeated && heard.delta && moneyMoved(card, today) ? { ...others, unclear: true } : heard;
  const { issueDate, item } = card.said;
  const told: AmendSaid = !tellsMoney(said) ? { ...card.said, ...said } : { ...(issueDate ? { issueDate } : {}), ...(item ? { item } : {}), ...said };
  const next = { originals: card.originals, pick: card.pick, what: card.what, values: card.values, said: told, today };
  const o = amendCardOriginal(card);
  if (!o || !card.what || !card.values) return withView(next);
  const v = saidFor(o, card.what, said);
  const put = amendStart(o, card.what, today, v);
  const money = tellsMoney(said) ? { supply: put.supply, tax: put.tax } : {};
  return withView({ ...next, values: { ...card.values, ...money, ...(v.issueDate ? { issueDate: put.issueDate } : {}), ...(v.item ? { item: put.item } : {}) } });
}

/** 새로 말한 값대로 카드가 바뀌었는가. 말을 알아듣지 못해 처음 금액으로 되돌린 것은 아니다. */
export function amendCardMoved(was: AmendCard, now: AmendCard): boolean {
  const [a, b] = [was.values, now.values];
  return !now.said.unclear && !!a && !!b && (a.supply !== b.supply || a.tax !== b.tax || a.issueDate !== b.issueDate || a.item !== b.item);
}

export type AmendPatch =
  | { pick: number }
  | { what: string }
  | { repick: true }
  | { field: AmendField; value: string | number };

/** 카드에서 누른 것 하나를 반영한다. 값이 맞지 않으면 bad_* 오류를 던지고 카드는 그대로다. */
export function amendCardUpdate(card: AmendCard, p: AmendPatch, today: string = card.today): AmendCard {
  const base = { originals: card.originals, pick: card.pick, what: card.what, values: card.values, said: card.said, today };
  if ('pick' in p) {
    if (!Number.isInteger(p.pick) || p.pick < 0 || p.pick >= card.originals.length) throw new Error('bad_pick');
    return withView({ ...base, pick: p.pick, what: null, values: null });
  }
  if ('repick' in p) return withView({ ...base, what: null, values: null });
  const o = amendCardOriginal(card);
  if (!o) throw new Error('bad_pick');
  if ('what' in p) {
    if (!isAmendWhat(p.what)) throw new Error('bad_what');
    return withView({ ...base, what: p.what, values: rewhat(o, card, p.what, today) });
  }
  if (!card.what || !card.values) throw new Error('bad_what');
  const v = card.values;
  const f = p.field;
  if (f === 'supply' || f === 'tax' || f === 'total') {
    const n = typeof p.value === 'number' ? p.value : NaN;
    if (!Number.isSafeInteger(n) || n < 0) throw new Error('bad_amount');
    return withView({ ...base, values: amendEditAmount(v, f, n) });
  }
  const s = String(p.value ?? '').trim();
  if (f === 'issueDate') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || AMEND_DATE[card.what] === 'original') throw new Error('bad_issue_date');
    return withView({ ...base, values: { ...v, issueDate: s } });
  }
  if (card.what !== 'wrong_entry') throw new Error('bad_field');
  if (f === 'counterpartBizNo') {
    const d = s.replace(/\D/g, '');
    if (!/^\d{10}$/.test(d)) throw new Error('bad_bizno');
    return withView({ ...base, values: { ...v, counterpartBizNo: d } });
  }
  if (!s || s.length > 100) throw new Error('item_required');
  return withView({ ...base, values: { ...v, item: s } });
}

/** 발급 기록의 수정 상태 한 마디(ADR-058 결정 7): 취소됨, 고침, "550,000원 줄임". 금액 바뀜과 반품은 합친 차액이다. */
export function amendStateText(a: { cancelled: boolean; replaced: boolean; adjusted: { supply: number; tax: number } } | null | undefined): string | null {
  if (!a) return null;
  if (a.cancelled) return '취소됨';
  if (a.replaced) return '고침';
  const t = a.adjusted.supply + a.adjusted.tax;
  return t < 0 ? `${won(-t)} 줄임` : t > 0 ? `${won(t)} 늘림` : null;
}
