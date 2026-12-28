import type { Redactor } from '@sax/redaction';
import { clauses, spokenLine } from './amend-said.ts';
import { parseKrw, PICKED, saidCounterparties, type ChatRecord } from './rules.ts';

interface SaidOrder {
  /** 거래처를 부른 토큰. 부르지 않았으면 null */
  name: string | null;
  amount: string | null;
}

const TOKEN = /\[(NAME|BIZNO|AMT)_\d+\]/g;
/** 금액을 셈하거나 견주는 말. 섞이면 금액마다 계산서 한 장이라고 볼 수 없다 */
const RECKONS = /부가세|세액|합계|합쳐|합치|합해|합산|총|해서|공급가|단가|개당|깎|빼|뺀|할인|더해|더한|추가|말고|아니|대신|원래|[그이]?중에?(?: |$)|에서|보다|까지|부터|받[고은아]|입금|들어|보낸|냈|잔액|미수|같은|처럼|만큼|남은|만원대/u;
const WORDS = '(?:(?![가-힣]*(?:는데|니까|어서|아서|지만|으면|다가|했|었|았|던)(?: |$))[가-힣A-Za-z]+ ){0,4}';
const JOIN = '(?:이?랑|하고|이고|그리고|및|와|과|도)?';
const GAP: Record<string, RegExp> = {
  'NAME>NAME': new RegExp(`^${JOIN} $`, 'u'),
  'NAME>AMT': new RegExp(`^(?:에게|에|한테|께|은|는|거|건)? ${WORDS}$`, 'u'),
  'AMT>': new RegExp(`^원?(?:짜리|어치|씩)? ?(?:하나|[가-힣\\d]{1,3} ?[장건개])?${JOIN} (?:그리고 )?${WORDS}$`, 'u'),
};

/** 끊어 달라고 줄줄이 부른 말("A상사 20만원, B상사 30만원", "200원짜리 하나랑 300원짜리 하나")에서 읽은 계산서들. 그 꼴이 아닌 토막은 읽지 않는다 */
function saidOrders(user: string): SaidOrder[] {
  const parts = clauses(spokenLine(user.split(PICKED)[0]!));
  const out: SaidOrder[] = [];
  let names: string[] = [];
  for (const { text } of parts.some((c) => c.order) ? parts.filter((c) => c.order) : parts) {
    const toks = [...text.matchAll(TOKEN)].map((m) => ({ tok: m[0], kind: m[1] === 'AMT' ? 'AMT' : 'NAME', from: m.index, to: m.index + m[0].length }));
    const amounts = toks.some((x) => x.kind === 'AMT');
    const listed = toks.every((x, i) => {
      const next = toks[i + 1];
      return !next || GAP[x.kind === 'AMT' ? 'AMT>' : `NAME>${next.kind}`]!.test(text.slice(x.to, next.from));
    });
    if (!listed || (amounts && RECKONS.test(text))) {
      names = toks.findLast((x) => x.kind === 'NAME') ? [toks.findLast((x) => x.kind === 'NAME')!.tok] : names;
      continue;
    }
    if (!amounts) {
      out.push(...toks.map((x) => ({ name: x.tok, amount: null })));
      if (toks.length) names = toks.map((x) => x.tok);
      continue;
    }
    for (const [i, x] of toks.entries()) {
      if (x.kind === 'AMT') out.push(...(names.length ? names : [null]).map((name) => ({ name, amount: x.tok })));
      else names = toks[i - 1]?.kind === 'NAME' ? [...names, x.tok] : [x.tok];
    }
  }
  return out;
}

/** 끊어 달라고 부른 계산서 가운데 카드를 만들지 못한 것을 알리는 말. made는 거래처마다 카드에 넣은 금액들이다. 다 만들었거나 말을 나눠 읽을 수 없으면 null */
export function leftOverText(red: Redactor, user: string, recs: readonly ChatRecord[], made: ReadonlyMap<string, ReadonlySet<number>>): string | null {
  const orders = saidOrders(user).map((o) => ({ ...o, ids: o.name === null ? [...made.keys()] : saidCounterparties(red, o.name, recs).flat() })).filter((o) => o.ids.length);
  const left = orders.flatMap((o) => {
    const got = o.ids.filter((id) => made.has(id));
    if (!got.length) return [o.name!];
    const won = o.amount === null ? null : parseKrw(red.map.valueOf(o.amount) ?? '');
    const several = new Set(orders.filter((x) => x.ids.some((id) => got.includes(id))).map((x) => x.amount)).size > 1;
    return several && won !== null && !got.some((id) => made.get(id)!.has(won)) ? [o.amount!] : [];
  });
  return left.length ? `${[...new Set(left)].join(', ')} 계산서는 아직 못 만들었어요. 다시 말씀해 주세요.` : null;
}
