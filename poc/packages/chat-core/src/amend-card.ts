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
  /** 취소해 달라고 한 장 수. 0이면 "모두" */
  many?: number;
  /** 분명히 말한 사유. 계산서를 고르면 미리 골라 둔다 */
  what?: AmendWhat;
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
  /** originals 앞에서부터 말로 부른 것의 수. 목록에서 위에 따로 보인다 */
  named?: number;
  pick: number | null;
  /** 여러 장 고르기를 켰을 때 체크한 자리 */
  ticks?: number[];
  /** 체크한 여러 장으로 정했다. 사유는 전부 취소뿐이다 */
  set?: true;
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
  which: Array<{ date: string; item: string; total: number; tag: string | null; off: boolean; on: boolean }>;
  /** which 앞에서부터 말로 부른 것의 수 */
  named: number;
  original: { date: string; item: string; total: number } | null;
  /** 원래 계산서를 다시 고를 수 있는가 */
  repick: boolean;
  /** 여러 장 고르기를 켤 수 있는가(고를 수 있는 것이 둘 이상이고 거래처가 하나) */
  canMany: boolean;
  /** 여러 장 고르기: 고른 장 수와 취소할 금액. picked는 정한 뒤의 목록이다 */
  many: { count: number; total: number; picked: Array<{ date: string; item: string; total: number }> } | null;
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

/** 한 번에 취소할 수 있는 장 수. PC의 묶음 승인 상한과 같다(ADR-059) */
export const AMEND_MANY_MAX = 10;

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
  return card.pick === null ? null : (card.originals[card.pick] ?? null);
}

/** 여러 장으로 정한 카드의 당초분들. 아니면 빈 목록이다 */
export const amendCardMany = (card: Pick<AmendCard, 'originals' | 'ticks' | 'set'>): AmendSource[] => (card.set ? card.ticks!.map((i) => card.originals[i]!) : []);

export function amendCardPlan(card: AmendCard): AmendPlan | null {
  const o = amendCardOriginal(card);
  return o && card.what && card.values ? amendPlan(o, card.what, card.values, card.today) : null;
}

const closed = (o: AmendSource): boolean => o.cancelled === true || o.replaced === true || amendCurrent(o).total <= 0;
const reduced = (o: AmendSource): boolean => !!o.adjusted && (o.adjusted.supply !== 0 || o.adjusted.tax !== 0);
/** 여러 장 고르기에 넣을 수 있는가. 금액을 이미 고친 것은 전부 취소로 낼 수 없고, 앞서 낸 수정이 확인되지 않은 것은 아직 다시 낼 수 없어 한 장씩 한다 */
const tickable = (o: AmendSource): boolean => !closed(o) && !reduced(o) && !o.unconfirmed;
const manyOk = (os: readonly AmendSource[]): boolean => new Set(os.map((o) => o.counterpartyId)).size === 1 && os.filter(tickable).length > 1;
const sum = (ns: readonly number[]): number => ns.reduce((a, b) => a + b, 0);
const line = (o: AmendSource) => ({ date: o.issueDate, item: o.item });

function viewOf(card: Omit<AmendCard, 'view'>): AmendView {
  const o = amendCardOriginal(card);
  const all = amendCardMany(card);
  const one = o ?? all[0] ?? null;
  const what = one ? card.what : null;
  const v = card.values;
  const plans = what && v ? (o ? [o] : all).map((x) => amendPlan(x, what, v, card.today)) : [];
  const plan = plans.find((p) => !p.ready) ?? plans[0] ?? null;
  const ask = what ? ASKS[what] : null;
  const ticked = card.ticks?.map((i) => card.originals[i]!) ?? [];
  const groups = AMEND_GROUPS.map((g) => g.filter((w) => !card.set || AMEND_FULL_CANCEL.has(w)).map((w) => ({ what: w, label: AMEND_LABEL[w], hint: AMEND_HINT[w] })));
  return {
    title: titleOf(one ? one.counterpartName : nameOf(card.originals), what),
    icon: what && AMEND_FULL_CANCEL.has(what) ? 'cancel' : 'pencil',
    stage: !one ? 'which' : !what ? 'what' : 'values',
    which: one ? [] : card.originals.map((x, i) => ({ ...line(x), total: x.supply + x.tax, tag: amendStateText({ cancelled: x.cancelled === true || amendCurrent(x).total <= 0, replaced: x.replaced === true, adjusted: x.adjusted ?? { supply: 0, tax: 0 } }), off: card.ticks ? !tickable(x) : closed(x), on: card.ticks?.includes(i) === true })),
    named: card.named ?? 0,
    original: o ? { ...line(o), total: o.supply + o.tax } : null,
    repick: card.originals.length > 1,
    canMany: manyOk(card.originals),
    many: card.ticks ? { count: ticked.length, total: plans.length ? -sum(plans.map((p) => p.main.total)) : sum(ticked.map((x) => amendCurrent(x).total)), picked: all.map((x, i) => ({ ...line(x), total: plans[i] ? -plans[i].main.total : amendCurrent(x).total })) } : null,
    groups,
    groupLabels: AMEND_GROUP_LABEL,
    label: what ? AMEND_LABEL[what] : null,
    rows:
      ask && v && one
        ? ask.rows
            .filter(() => !card.set || AMEND_DATE[what!] !== 'original')
            .map((f) => ({
              field: f,
              label: ROW_LABEL[f],
              value: f === 'issueDate' ? mdText(AMEND_DATE[what!] === 'original' ? one.issueDate : v.issueDate) : f === 'counterpartBizNo' ? bizNoText(v.counterpartBizNo) : v.item,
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

const withView = (c: Omit<AmendCard, 'view'>): AmendCard => {
  const o = amendCardOriginal(c);
  const card = o && c.what && AMEND_FULL_CANCEL.has(c.what) && reduced(o) ? { ...c, ...rewhat(o, c, c.what, c.today) } : c;
  return { ...card, view: viewOf(card) };
};

/** 말로 부른 것을 앞에 둔다. 부른 것이 없거나 전부면 그대로다. */
function nameFirst(os: readonly AmendSource[], named: ReadonlySet<string>): Pick<AmendCard, 'originals' | 'named'> {
  const top = os.filter((o) => named.has(o.approvalNo));
  return top.length && top.length < os.length ? { originals: [...top, ...os.filter((o) => !named.has(o.approvalNo))], named: top.length } : { originals: [...os] };
}
/** 말한 날 끊은 것들의 승인번호. 날을 말하지 않았으면 빈 목록이다 */
export const onDay = (os: readonly AmendSource[], issued: string | null | undefined): string[] => (issued ? os.filter((o) => [o.issueDate, o.issuedOn].some((d) => d?.endsWith(issued))).map((o) => o.approvalNo) : []);

/** 장 수를 말했으면 여러 장 고르기로 연다. 고를 수 있는 것이 꼭 그만큼일 때만 미리 체크한다. */
function ticksFor(c: Pick<AmendCard, 'originals' | 'named'>, many: number | undefined): Pick<AmendCard, 'ticks'> {
  if (many === undefined || !manyOk(c.originals)) return {};
  const at = c.originals.flatMap((o, i) => (tickable(o) && i < (c.named || c.originals.length) ? [i] : []));
  return { ticks: at.length === many && many <= AMEND_MANY_MAX ? at : [] };
}

/**
 * 대화에서 찾은 당초분(최신이 앞)으로 카드를 만든다. 말 한마디로 한 장이 정해져도 계산서는 사장님이 고른다(대표 2026-12-28). 사유도 비워 둔다(결정 2).
 * named는 말로 부른 계산서의 승인번호다.
 */
export function amendCardNew(originals: readonly AmendSource[], said: AmendSaid, today: string, named: readonly string[] = []): AmendCard {
  if (!originals.length) throw new Error('amend.not_amendable');
  const list = nameFirst(originals, new Set([...named, ...onDay(originals, said.issued)]));
  return withView({ ...list, pick: null, ...ticksFor(list, said.many), what: null, values: null, said: settleDay(originals, said), today });
}

/** 사장님이 이미 그 계산서에서 누른 단추로 온 카드(폰 기록의 [고치기], 문서함의 [고치기]). */
export const amendCardOf = (o: AmendSource, today: string): AmendCard => withView({ originals: [o], pick: 0, what: null, values: null, said: {}, today });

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
  return withView({ ...card, what, values: { ...values }, today });
}

const AMOUNT_WHATS: ReadonlySet<AmendWhat> = new Set(['wrong_entry', 'amount_changed', 'returned']);
/**
 * 사유를 (다시) 고른다. 새 사유의 기본값을 채우되, 앞 사유에서 사장님이 고친 날짜와 금액은 새 사유에도 그 칸이 있으면 그대로 둔다
 * (대표 2026-11-24: 사유를 잘못 골랐을 수 있으니 고른 뒤에도 바꿀 수 있어야 한다).
 */
function valuesFor(o: AmendSource, card: Pick<AmendCard, 'what' | 'values' | 'said'>, what: AmendWhat, today: string): AmendValues {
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

/**
 * 사유를 고른 카드의 사유와 값. 금액을 이미 고친 계산서는 홈택스의 전부 취소(당초 금액 전액의 음수)로 남은 금액을 맞출 수 없어,
 * 거래 취소나 두 번 발급을 고르면 실제로 나갈 "금액이 바뀌었어요" 0원으로 둔다.
 */
function rewhat(o: AmendSource, card: Pick<AmendCard, 'what' | 'values' | 'said'>, what: AmendWhat, today: string): Pick<AmendCard, 'what' | 'values'> {
  const zero = AMEND_FULL_CANCEL.has(what) && reduced(o);
  const as = zero ? 'amount_changed' : what;
  return { what: as, values: { ...valuesFor(o, card, as, today), ...(zero ? { supply: 0, tax: 0 } : {}) } };
}

/** 계산서를 골랐고 사유를 분명히 말했으면 그 사유를 골라 둔다. 카드에서 바꿀 수 있다. */
function sayWhy(card: AmendCard, what: AmendWhat | undefined): AmendCard {
  const o = amendCardOriginal(card) ?? amendCardMany(card)[0];
  return !o || !what || what === card.what || (card.set && !AMEND_FULL_CANCEL.has(what)) ? card : withView({ ...card, ...rewhat(o, card, what, card.today) });
}

/** 날이 바뀌었을 수 있을 때(준비 직전) 오늘만 새로 정해 다시 계산한다. 고친 값은 그대로다. */
export function amendCardToday(card: AmendCard, today: string): AmendCard {
  return withView({ ...card, today });
}

/** 이 말이 가리키는 거래처의 수정 카드인가. 거래처가 같아도 서로 다른 계산서를 집어 부른 것이면 다른 카드다("첫 번째는 90만원으로, 두 번째는 80만원으로"). */
export function amendCardFits(card: AmendCard, originals: readonly AmendSource[], named: readonly string[] = []): boolean {
  const o = amendCardOriginal(card);
  if (new Set([...card.originals, ...originals].map((x) => x.counterpartyId)).size !== 1 || !(o ? [o] : card.originals).some((x) => originals.some((y) => y.approvalNo === x.approvalNo))) return false;
  const has = (o ? [o] : card.originals.slice(0, card.named ?? 0)).map((x) => x.approvalNo);
  const want = originals.filter((x) => named.includes(x.approvalNo)).map((x) => x.approvalNo);
  return !has.length || !want.length || want.length === originals.length || has.sort().join() === want.sort().join();
}

/** 카드의 계산서들을 새로 읽은 것으로 바꾼다. 고르거나 체크한 계산서가 그 사이 취소되거나 고쳐졌으면 다시 고르게 한다. */
export function amendCardFresh(card: AmendCard, now: readonly AmendSource[]): AmendCard {
  const at = (n: string) => now.findIndex((x) => x.approvalNo === n);
  const same = now.length === card.originals.length && card.originals.every((o) => at(o.approvalNo) >= 0);
  const originals = same ? card.originals.map((o) => now[at(o.approvalNo)]!) : [...now];
  const state = (o: AmendSource | undefined) => o && JSON.stringify([!!o.cancelled, !!o.replaced, !!o.unconfirmed, o.adjusted?.supply ?? 0, o.adjusted?.tax ?? 0]);
  const to = (i: number) => originals.findIndex((o) => o.approvalNo === card.originals[i]!.approvalNo);
  const moved = (card.pick === null ? (card.ticks ?? []) : [card.pick]).some((i) => state(card.originals[i]) !== state(originals[to(i)]));
  const next: AmendCard = { ...card, originals, ...(card.ticks ? { ticks: moved ? [] : card.ticks.map(to).sort((a, b) => a - b) } : {}), pick: card.pick === null || moved ? null : to(card.pick), ...(moved ? { what: null, values: null } : {}) };
  if (moved) delete next.set;
  if (!same) delete next.named;
  return withView(next);
}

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

/** 고른 것과 다른 날이나 장 수를 말했으면 목록을 다시 연다. */
function relist(was: AmendCard, said: AmendSaid, named: readonly string[]): AmendCard {
  const at = [...onDay(was.originals, said.issued), ...named.filter((n) => was.originals.some((o) => o.approvalNo === n))];
  const o = amendCardOriginal(was);
  if (said.many === undefined && (!at.length || (o && at.includes(o.approvalNo)))) return was;
  const list = at.length ? nameFirst(was.originals, new Set(at)) : { originals: was.originals, named: was.named };
  return withView({ ...list, pick: null, ...ticksFor(list, said.many), what: null, values: null, said: was.said, today: was.today });
}

/**
 * 이미 띄운 카드에 새로 말한 값을 더한다("금액만 120만"). 고른 계산서와 사유, 카드에서 고친 다른 값은 그대로다.
 * 금액을 말했는데 채울 수 없으면 앞서 채운 금액을 남기지 않고 지금 금액으로 되돌려 사장님이 넣게 한다.
 */
export function amendCardSay(was: AmendCard, words: AmendSaid, today: string = was.today, named: readonly string[] = []): AmendCard {
  const heard = settleDay(was.originals, words);
  const card = sayWhy({ ...relist(was, words, named), today }, words.what);
  const what = words.what ?? card.said.what;
  const others: AmendSaid = { ...(heard.issueDate ? { issueDate: heard.issueDate } : {}), ...(heard.item ? { item: heard.item } : {}) };
  const said: AmendSaid = heard.repeated && sameMoney(card.said, heard) ? others : !heard.repeated && heard.delta && moneyMoved(card, today) ? { ...others, unclear: true } : heard;
  const { issueDate, item } = card.said;
  const told: AmendSaid = !tellsMoney(said) ? { ...card.said, ...said } : { ...(issueDate ? { issueDate } : {}), ...(item ? { item } : {}), ...said };
  const next = { ...card, said: { ...told, ...(what ? { what } : {}) }, today };
  const o = amendCardOriginal(card) ?? amendCardMany(card)[0];
  if (!o || !card.what || !card.values) return withView(next);
  const v = saidFor(o, card.what, said);
  const put = amendStart(o, card.what, today, v);
  const money = tellsMoney(said) ? { supply: put.supply, tax: put.tax } : {};
  return withView({ ...next, values: { ...card.values, ...money, ...(v.issueDate ? { issueDate: put.issueDate } : {}), ...(v.item ? { item: put.item } : {}) } });
}

/**
 * 열린 카드가 있는데 그 거래처의 계산서를 다시 고치거나 취소해 달라고 했다. 새로 말한 값이 있으면 카드에 더하고, 없으면 계산서 고르기부터 다시 연다.
 * now는 새로 읽은 그 거래처의 계산서들이다.
 */
export function amendCardAgain(was: AmendCard, now: readonly AmendSource[], said: AmendSaid, today: string, named: readonly string[] = []): AmendCard {
  if (tellsMoney(said) || said.item || said.issueDate || said.what) return amendCardSay(amendCardFresh(was, now), said, today, named);
  const kept = { ...was.said };
  delete kept.issued;
  delete kept.many;
  return amendCardNew(now, { ...kept, ...said }, today, named);
}

/** 새로 말한 값대로 카드가 바뀌었는가. 말을 알아듣지 못해 처음 금액으로 되돌린 것은 아니다. */
export function amendCardMoved(was: AmendCard, now: AmendCard): boolean {
  const [a, b] = [was.values, now.values];
  return !now.said.unclear && !!a && !!b && (a.supply !== b.supply || a.tax !== b.tax || a.issueDate !== b.issueDate || a.item !== b.item);
}

export type AmendPatch =
  | { pick: number }
  | { many: boolean }
  | { tick: number }
  /** 체크한 것으로 정한다 */
  | { set: true }
  /** 계산서를 다시 고른다 */
  | { reopen: true }
  | { what: string }
  | { repick: true }
  | { field: AmendField; value: string | number };

/** 카드에서 누른 것 하나를 반영한다. 값이 맞지 않으면 bad_* 오류를 던지고 카드는 그대로다. */
export function amendCardUpdate(card: AmendCard, p: AmendPatch, today: string = card.today): AmendCard {
  const { set, ticks, ...rest } = card;
  const base = { ...card, today };
  const open = { ...rest, today, pick: null, what: null, values: null };
  const ok = (i: number, can: (o: AmendSource) => boolean) => !!card.originals[i] && can(card.originals[i]);
  if ('pick' in p) {
    if (!ok(p.pick, (o) => !closed(o))) throw new Error('bad_pick');
    return sayWhy(withView({ ...open, pick: p.pick }), card.said.what);
  }
  if ('reopen' in p) return withView({ ...open, ...(ticks ? { ticks } : {}) });
  if ('many' in p && p.many && !manyOk(card.originals)) throw new Error('bad_pick');
  if ('many' in p) return withView({ ...open, ...(p.many ? { ticks: [] } : {}) });
  if ('tick' in p) {
    if (!ticks || set || !ok(p.tick, tickable)) throw new Error('bad_pick');
    const on = ticks.includes(p.tick) ? ticks.filter((i) => i !== p.tick) : [...ticks, p.tick].sort((a, b) => a - b);
    if (on.length > AMEND_MANY_MAX) throw new Error('too_many');
    return withView({ ...open, ticks: on });
  }
  if ('set' in p) {
    if (!ticks?.length || !ticks.every((i) => ok(i, tickable))) throw new Error('bad_pick');
    return sayWhy(withView(ticks.length === 1 ? { ...open, pick: ticks[0]! } : { ...open, ticks, set: true }), card.said.what);
  }
  if ('repick' in p) return withView({ ...base, what: null, values: null });
  const o = amendCardOriginal(card) ?? amendCardMany(card)[0];
  if (!o) throw new Error('bad_pick');
  if ('what' in p) {
    if (!isAmendWhat(p.what) || (set && !AMEND_FULL_CANCEL.has(p.what))) throw new Error('bad_what');
    return withView({ ...base, ...rewhat(o, card, p.what, today) });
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
