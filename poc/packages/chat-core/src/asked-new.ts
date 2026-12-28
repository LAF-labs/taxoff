import type { Redactor } from '@sax/redaction';
import { addsInvoice, amountAsk, amountRole, asksNew, asksTwice, correctsIssued, fixesIssued, ordersItem, ordersOwn, plainOrder, wantedAmounts } from './amend-said.ts';
import { namesCard, saidCounterparties, type AskedNew, type ChatRecord, type CounterpartyAsk } from './rules.ts';

/** 이번 말이 이 카드의 거래처를 불렀는가. said는 모델이 넘긴 품목, card는 열린 카드에 사장님이 부른 품목이고 부르지 않았으면 null */
export interface CardSaid {
  named: boolean;
  said: string | null;
  card: string | null;
}

const sameItem = (a: string, b: string): boolean => {
  const [x, y] = [a.replace(/\s+/g, ''), b.replace(/\s+/g, '')];
  return x.includes(y) || y.includes(x);
};

/** 앱이 새로 끊을 계산서의 빈 칸을 물었고, 이번 말이 그 답인가 */
const answersNew = (s: AskedNew, user: string, counterpartyId: string): boolean =>
  s.askedNew !== null && (s.askedNew.counterpartyId ?? counterpartyId) === counterpartyId && amountRole([user], []).role !== 'change';

/**
 * 카드가 이미 열린 거래처에 새 계산서를 또 끊자는 말인가. 아니면 그 카드를 고치는 말이다. 거래처까지 불러 끊어 달라고 했거나("A상사 300원 끊어줘"),
 * 한 장 더라고 했거나, 카드와 다른 품목을 끊어 달라고 했거나, 앱이 물은 새 계산서의 빈 칸에 답했을 때다. 거래처 없이 한 말("300원 끊어줘")과
 * 앞의 말을 물리는 말("아니 A상사 300원 끊어줘")은 열린 카드를 두고 한 말이다.
 */
function asksAnother(s: AskedNew, user: string, counterpartyId: string, on: CardSaid): boolean {
  return ordersOwn(user, on.named) || (on.said !== null && on.card !== null && !sameItem(on.said, on.card) && ordersItem(user, on.said)) || answersNew(s, user, counterpartyId);
}

export function wantsAnother(red: Redactor, s: AskedNew, user: string, recs: readonly ChatRecord[], counterpartyId: string, on: Omit<CardSaid, 'named'>): boolean {
  const named = (line: string) => namesCard(saidCounterparties(red, line, recs), counterpartyId) === true;
  const ask = amountAsk(user);
  const line = named(user) && !named(ask) ? user : ask;
  return asksAnother(s, line, counterpartyId, { ...on, named: named(line) });
}

export function namedOrder(s: AskedNew, user: string, amount: string, on: Omit<CardSaid, 'named'> & { mine: boolean }): string | null {
  const names = user.match(/\[(?:NAME|BIZNO)_\d+\]/g) ?? [];
  if (wantedAmounts(user).join() !== amount || (s.asked === 'amount' && !s.askedNew)) return null;
  const item = on.said !== null && on.card !== null && sameItem(on.said, on.card) ? null : on.said;
  const again = on.mine && new Set(names).size === 1 && addsInvoice(user) && !asksTwice(user) && !correctsIssued(user);
  return plainOrder(user, item) || again ? (names.at(-1) ?? null) : null;
}

/** 앱이 새로 끊을 계산서의 금액을 물은 뒤 금액만 답한 말인가 */
function newAmountSaid(s: AskedNew, user: string): boolean {
  const id = s.asked === 'amount' ? s.askedNew?.counterpartyId : null;
  return !!id && wantedAmounts(user).length === 1 && !/\[(?:NAME|BIZNO)_\d+\]/.test(user) && !correctsIssued(user) && answersNew(s, user, id);
}

/** 계산서를 고치던 대화에 이어졌어도 새 계산서를 끊자는 말인가. 앱이 물은 새 계산서의 금액이거나, 거래처와 금액을 다 부르며 끊어 달라고 했다 */
export const ordersFresh = (s: AskedNew, user: string): boolean =>
  newAmountSaid(s, user) || (/\[(?:NAME|BIZNO)_\d+\]/.test(user) && wantedAmounts(user).length === 1 && ordersOwn(user, true));

/**
 * 빈 칸을 물으며 턴을 끝낼 때, 그 칸이 새로 끊을 계산서의 것인가. wanting은 이 턴에 빈 칸이 남아 카드를 못 만든 거래처들,
 * onCard는 열린 카드의 칸을 물었는가, open은 열린 카드의 거래처들이다. 모델이 어느 도구를 불렀든 사장님 말로 정한다. 카드가 열린 거래처의 "금액이 틀렸어"는
 * 그 카드의 이야기이고, "하나 더 끊어줘"는 새 계산서다. 거래처 화면의 단추로 고른 말은 새로 끊자는 말이고, 더하거나 뺄 만큼을 부른 말("10만원 더")은 있는 계산서의 이야기다.
 */
export function newInvoiceAsked(red: Redactor, s: AskedNew & Pick<CounterpartyAsk, 'picked'>, user: string, recs: readonly ChatRecord[], turn: { wanting: ReadonlySet<string>; onCard: boolean; open: Iterable<string> }): AskedNew['askedNew'] {
  const one = (ids: ReadonlySet<string>): AskedNew['askedNew'] => ({ counterpartyId: ids.size === 1 ? [...ids][0]! : null });
  if (!asksNew(user) && amountRole([user], []).diff) return null;
  const [open, said] = [new Set(turn.open), new Set(saidCounterparties(red, user, recs, true).flat())];
  const orders = asksNew(user) || s.askedNew !== null || s.picked?.alone;
  const wanting = new Set([...turn.wanting].filter((id) => !open.has(id) || (!fixesIssued(user) && (orders || said.has(id)))));
  if (wanting.size) return one(wanting);
  if (turn.wanting.size || (turn.onCard && !addsInvoice(user)) || fixesIssued(user)) return null;
  if (!asksNew(user) && !s.picked?.alone) return s.asked === null || !s.askedNew ? null : said.size === 1 ? one(said) : s.askedNew;
  const about = said.size ? said : open;
  return s.picked?.alone || ordersOwn(user, said.size > 0) || [...about].some((id) => !open.has(id)) || !about.size ? one(about) : null;
}
