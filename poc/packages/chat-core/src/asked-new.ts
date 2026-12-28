import type { Redactor } from '@sax/redaction';
import { amountRole, asksNew, fixesIssued, fixesTo, onlyAmount, saidNew } from './amend-said.ts';
import { saidCounterparties, type AskedNew, type ChatRecord, type CounterpartyAsk } from './rules.ts';

/** 카드가 이미 열린 거래처에 새 계산서를 또 끊자는 말인가. 아니면 그 카드를 고치는 말이다. 새로 끊자고 했거나, 새로 끊을 계산서의 빈 칸을 물은 뒤의 답일 때다 */
export function wantsAnother(s: AskedNew, user: string, counterpartyId: string): boolean {
  const token = onlyAmount(user);
  if (token !== null && fixesTo(user, token) && !saidNew(user) && asksNew(user)) return false;
  return asksNew(user) || (s.askedNew !== null && (s.askedNew.counterpartyId ?? counterpartyId) === counterpartyId && amountRole([user], []).role !== 'change');
}

/** 열린 카드를 고치려는 모델에게서, 이번 말의 금액으로 새 계산서를 또 끊자는 말이면 그 거래처와 금액. card는 고치려는 카드의 거래처다 */
export function ordersAnother(red: Redactor, s: AskedNew, user: string, recs: readonly ChatRecord[], card: string | undefined): { counterpartyId: string; token: string } | null {
  const token = onlyAmount(user);
  const named = new Set(saidCounterparties(red, user, recs).flat());
  const id = named.size ? (named.size === 1 ? [...named][0]! : null) : ((s.asked === 'amount' && s.askedNew?.counterpartyId) || (card ?? null));
  return token !== null && id !== null && wantsAnother(s, user, id) ? { counterpartyId: id, token } : null;
}

/**
 * 빈 칸을 물으며 턴을 끝낼 때, 그 칸이 새로 끊을 계산서의 것인가. wanting은 이 턴에 빈 칸이 남아 카드를 못 만든 거래처들,
 * onCard는 열린 카드의 칸을 물었는가, open은 열린 카드의 거래처들이다. 거래처 화면의 단추로 고른 말은 새로 끊자는 말이다.
 */
export function newInvoiceAsked(red: Redactor, s: AskedNew & Pick<CounterpartyAsk, 'picked'>, user: string, recs: readonly ChatRecord[], turn: { wanting: ReadonlySet<string>; onCard: boolean; open: Iterable<string> }): AskedNew['askedNew'] {
  const one = (ids: ReadonlySet<string>): AskedNew['askedNew'] => ({ counterpartyId: ids.size === 1 ? [...ids][0]! : null });
  if (turn.wanting.size) return one(turn.wanting);
  if (turn.onCard || fixesIssued(user)) return null;
  const said = new Set(saidCounterparties(red, user, recs, true).flat());
  if (!asksNew(user) && !s.picked?.alone) return s.asked === null || !s.askedNew ? null : said.size === 1 ? one(said) : s.askedNew;
  return one(said.size ? said : new Set(turn.open));
}
