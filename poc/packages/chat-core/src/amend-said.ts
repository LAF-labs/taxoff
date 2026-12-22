import type { Vat } from './tables.ts';

/**
 * 수정세금계산서에서 말한 금액의 뜻. new는 고친 뒤의 값("290만원으로"), less와 more는 줄이거나 늘린 만큼("10만원 줄여 줘"),
 * unclear는 어느 쪽인지 말에 없어 사장님이 카드에서 넣을 금액이다.
 */
export type AmendAmountMeans = 'new' | 'less' | 'more' | 'unclear';

export interface AmendAmountSaid {
  means: AmendAmountMeans;
  /** 말에 부가세 포함, 별도가 있으면 그 값 */
  vat: Vat | null;
  /** 지금 한 말에 든 금액인가. 앞서 한 말의 금액을 모델이 다시 넘긴 것이면 false */
  now: boolean;
}

const AMOUNT = /\[AMT_\d+\](?! ?(?:개|장|건|번|명|박스))/g;
const LESS = '깎|할인|줄(?:여|이|일|였|인)|낮(?:춰|추|춘|췄)|내(?:려(?!\\s?받)|리|린|렸|릴)|빼(?!\\s?먹)|뺀|뺄|뺐|차감|감액|덜\\s?받|반품|돌려\\s?(?:받|주|줘|줬)|환불|환입|취소';
const MORE = '올(?:려|리|린|렸|릴)|늘(?:려|리|린|렸|릴)|더\\s?받(?!았)|더(?:해|하)|추가|인상|증액|얹';
const CHANGE = new RegExp(`(${LESS})|(${MORE})`, 'gu');
const ANY_CHANGE = new RegExp(`${LESS}|${MORE}`, 'u');
const VAT_WORD = /\(?(?:부가세|세금|vat)[는를은]?\s?(?:포함|별도|빼고|까지)(?:해서|해|한|된)?\)?(으로|로)?/giu;
/** "290만원 부가세 포함으로"의 "으로"가 금액이 아니라 부가세에 붙은 자리 */
const VAT_TO = '@';
const BETWEEN = /^(?:원|어치|만큼|정도|쯤|만|을|를|은|는|\s|더|좀|조금|다시|물건|(?:(?:이번|그|거기|이|저)\s?)?(?:세금)?계산서(?:에서|에)|(?:금액|거기)에서|\[NAME_\d+\](?:에서|에게|에|한테)?)*$/u;
const TO = /^원?\s?(?:정도|쯤)?\s?(?:으로|로)/u;
const ISSUED = /끊(?:었|긴|겼|은|어\s?(?:버|놓|졌))|적(?:었|혔|힌|혀|은)|썼|쓴|발급(?:했|됐|한|된)|발행(?:했|됐|한|된)|보냈|보낸|나갔|나간|들어(?:갔|간)|넣었|넣은|청구했|청구한|돼\s?있|되어\s?있|잘못|실수/u;
const ASKED = /(?:줘(?!서|야|도)|줧|주세요|주라|줄래|달라|기로)/u;
const TAKEN_BACK = /지\s?(?:말|마|않|못)|(?<![가-힣])[안못]\s|않|없|아니|아닌|말고|다가|\?/u;
const NOT_THAT_MUCH = /원래|그대로|도로|되돌|(?<![가-힣])[덜또]\s|전부|나머지|모두/u;
const FORMER = /^원?\s?(?:에서|부터|짜리|말고|이?\s?아니|이었|였|이?던|인데|을|를|(?:세금)?계산서)/u;
const JUST_THIS = /^원?\s?(?:이야|이에요|예요|입니다|이요|요|이?\s?맞[가-힣]*|이?(?:어야|여야)[가-힣\s]*)?\s?(?:(?:고쳐|바꿔|수정|정정|해)(?:해)?\s?(?:줘|줘요|주세요|줄래|주라)?)?[\s.!~,]*$/u;
const PRICE_WORD = /(?:금액|가격|공급가액?|합계|총액)(?:만|은|을|를)?\s?$/u;
const LESS_NOUN = /(?:할인|반품|환불|감액)(?:액|\s?금액)?(?:은|이|을)?\s?$/u;
const MORE_NOUN = /(?:추가|증액|인상)(?:액|\s?금액)?(?:은|이|을)?\s?$/u;
const NOT_THE_PRICE = /(?:부가세|세액|세금|단가|개당|하나당|한\s?개에?|장당|매달|매월)(?:만|를|을|는|은|가|이)?\s?$/u;
const EACH = /^원?\s?씩/u;

const alreadyIssued = (after: string): boolean => ISSUED.test(after.split(ASKED)[0]!);

interface Mention {
  token: string;
  before: string;
  after: string;
}

function mentionsOf(said: string): Mention[] {
  const line = said.replace(VAT_WORD, (_, to?: string) => (to ? VAT_TO : ''));
  const at = [...line.matchAll(AMOUNT)];
  return at.map((m, i) => ({
    token: m[0],
    before: line.slice(i ? at[i - 1]!.index + at[i - 1]![0].length : 0, m.index),
    after: line.slice(m.index + m[0].length, at[i + 1]?.index ?? line.length),
  }));
}

const saysNew = (m: Mention): boolean => (TO.test(m.after) || (m.after.replace(/^원?\s?/u, '').startsWith(VAT_TO) && !ANY_CHANGE.test(m.after))) && !alreadyIssued(m.after);

function changeOf(m: Mention): 'less' | 'more' | null {
  const found = [...m.after.matchAll(CHANGE)];
  if (found.length > 1) return null;
  const hit = found[0];
  if (!hit) {
    if (TAKEN_BACK.test(m.after) || NOT_THAT_MUCH.test(m.after) || alreadyIssued(m.after)) return null;
    return LESS_NOUN.test(m.before) ? 'less' : MORE_NOUN.test(m.before) ? 'more' : null;
  }
  const rest = m.after.slice(hit.index + hit[0].length);
  if (!BETWEEN.test(m.after.slice(0, hit.index)) || TAKEN_BACK.test(rest) || NOT_THAT_MUCH.test(rest) || alreadyIssued(rest)) return null;
  return hit[1] ? 'less' : 'more';
}

function meansOf(m: Mention, others: readonly Mention[], earlier: readonly string[]): AmendAmountMeans {
  if (NOT_THE_PRICE.test(m.before) || EACH.test(m.after)) return 'unclear';
  const priced = PRICE_WORD.test(m.before);
  const maybeCorrecting = earlier.slice(-2).some((line) => ANY_CHANGE.test(line) && (!priced || line.includes('[AMT_')));
  if (saysNew(m)) {
    if (others.some(saysNew) || TAKEN_BACK.test(m.after) || LESS_NOUN.test(m.before) || MORE_NOUN.test(m.before)) return 'unclear';
    return maybeCorrecting && !ANY_CHANGE.test(m.after) ? 'unclear' : 'new';
  }
  if (!others.every((x) => FORMER.test(x.after) || (TO.test(x.after) && alreadyIssued(x.after)))) return 'unclear';
  const change = changeOf(m);
  if (change) return change;
  if (maybeCorrecting || ANY_CHANGE.test(m.before) || ANY_CHANGE.test(m.after)) return 'unclear';
  if (JUST_THIS.test(m.after) && (priced || others.length > 0)) return 'new';
  return /^원?\s?인데/u.test(m.after) && others.length > 0 && others.every((x) => TO.test(x.after)) ? 'new' : 'unclear';
}

function vatOf(lines: readonly string[], token: string): Vat | null {
  for (const line of [...lines].reverse()) {
    const included = /(?:부가세|세금|vat)[는를은]?\s?(?:포함|까지)/iu.test(line) || new RegExp(String.raw`(?:합계|총액)[은는이가을를]?\s?\[${token.slice(1, -1)}\]`, 'u').test(line);
    const separate = /(?:부가세|세금|vat)[는를은]?\s?(?:별도|빼고)|공급가/iu.test(line);
    if (included !== separate) return included ? 'included' : 'separate';
    if (included) return null;
  }
  return null;
}

/** 도구 인자의 금액이 사장님 말의 금액 토큰이면 그 토큰. 장부 값 슬롯이면 null이다. */
export const amountToken = (v: unknown): string | null => (/^\s*(\[AMT_\d+\])\s*$/u.exec(String(v ?? ''))?.[1] ?? null);

/**
 * 사장님이 한 말들(가린 글, 오래된 것부터, 끝이 지금 한 말)에서 그 금액이 무슨 뜻인지 읽는다. PC와 폰 대화가 같이 쓴다.
 * 고친 뒤의 값이나 줄이고 늘린 만큼이라고 말에 드러날 때만 그렇게 읽는다. token이 null이면 사장님이 말하지 않은 금액(장부에서 가져온 값)이다.
 */
export function amendAmountSaid(lines: readonly string[], token: string | null): AmendAmountSaid {
  const at = token === null ? -1 : lines.findLastIndex((line) => line.includes(token));
  if (token === null || at < 0) return { means: 'unclear', vat: null, now: false };
  const said = mentionsOf(lines[at]!);
  const own = said.filter((m) => m.token === token);
  const later = lines.slice(at + 1);
  const readable = own.length === 1 && !later.some((line) => ANY_CHANGE.test(line) || /\[AMT_/u.test(line));
  return {
    means: readable ? meansOf(own[0]!, said.filter((m) => m.token !== token), lines.slice(0, at)) : 'unclear',
    vat: vatOf(lines.slice(at), token),
    now: at === lines.length - 1,
  };
}
