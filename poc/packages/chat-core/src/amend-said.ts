import type { AmendWhat } from './amend.ts';
import { PICKED, refused } from './rules.ts';
import { draftDate } from './draft-extra.ts';
import { SLOT_MONEY_PATHS, slotPattern } from './tables.ts';
import type { AgentAsk, Vat } from './tables.ts';

/**
 * 수정세금계산서에서 말한 금액의 뜻. new는 고친 뒤의 값("290만원으로 고쳐 줘"), less와 more는 줄이거나 늘린 만큼("10만원 줄여 줘"),
 * unclear는 사장님이 카드에서 넣을 금액이다.
 */
export type AmendAmountMeans = 'new' | 'less' | 'more' | 'unclear';

export interface AmendAmountSaid {
  means: AmendAmountMeans;
  /** 말에 부가세 포함, 별도가 있으면 그 값 */
  vat: Vat | null;
  /** 지금 한 말에 든 금액인가. 앞서 한 말의 금액을 모델이 다시 넘긴 것이면 false */
  now: boolean;
  /** 금액과 함께 계산서를 때나 차례로 불렀는가("지난달 계산서 90원으로"). 부른 것과 다른 계산서에는 이 금액을 채우지 않는다 */
  which?: true;
}

/**
 * 말 전체가 금액 하나와 분명한 동사 하나(거래처 이름, "계산서", 부가세 말은 있어도 된다)일 때만 뜻을 정한다. 나머지는 모두 unclear라 카드가 비어 있다.
 * 못 알아들은 말이 있어도 낱말을 늘리지 않는다. 틀린 금액보다 빈칸이 낫다.
 */
const LINE_MAX = 60;
const EARLIER = 6;
const WHO = String.raw`(?:\[NAME_\d+\](?:한테|에게)? )?(?:(?:세금)?계산서(?:에서|를)? )?`;
const ASK = '(?:줘|줘요|줧|주세요|주십시오)';
const AGREED = '기로 ?했(?:어|어요|다|습니다)';
const NEW = new RegExp(`^${WHO}(?:(금액|공급가액|합계)(?:을|를|만)? ?)?#원? ?으?로 ?(?:좀 )?(?:바꿔|고쳐|수정해|줄여|해) ?${ASK}$`, 'u');
const LESS = new RegExp(`^${WHO}#원?(?:만|을)? ?(?:좀 )?(?:(?:줄여|깎아|빼|낮춰|내려) ?${ASK}|(?:덜 ?받|깎|깎아 ?주)${AGREED})$`, 'u');
const MORE = new RegExp(`^${WHO}#원?(?:만|을)? ?(?:좀 )?(?:(?:올려|늘려) ?${ASK}|더 ?받${AGREED})$`, 'u');
const VAT_WORD = /(?:^| |(?<=[\]원]))(?:부가세|세금|vat) ?(포함|별도)(?:해서|이야|이에요|입니다)?(?= |$)/iu;

/** 고칠 계산서를 고르거나 고쳐 달라고만 한 말의 낱말. 앞뒤 말은 이것뿐이어야 한다. */
const NEUTRAL = new RegExp(
  `^(?:${[
    String.raw`\[NAME_\d+\](?:거|건|요)?`, String.raw`\[BIZNO_\d+\]`, '(?:세금)?계산서(?:를|요)?', String.raw`\d{1,2}월(?:에|달)?`, String.raw`\d{1,2}일(?:에|자|날|거)?`, '오늘', '어제', '이번', '지난', '달', '이번달', '지난달', '금액(?:을|만)?', '공급가액(?:을|이|만)?', '합계(?:를|가|만)?', '방금', '전에',
    '끊은', '발급한', '거', '건', '그거', '이거', '금액이', '틀렸어요?', '바뀌었어요?', '바뀐', '거야', '잘못', '끊었어요?', '적었어요?', '다시', '좀', `(?:고쳐|바꿔|수정해)(?:${ASK})?`, ASK, '수정', '첫', String.raw`(?:첫|두|세|네|\d)?번째(?:거|요)?`, '네', '응', '예', '아',
  ].join('|')})$`,
  'u',
);

const UNCLEAR = { means: 'unclear', vat: null } as const;
const plain = (line: string): string => line.replace(/[\s.!~,]+/g, ' ').trim();
const isNeutral = (line: string): boolean => {
  const said = line.split(PICKED)[0]!;
  return said.length <= LINE_MAX && plain(said).split(' ').every((w) => w === '' || NEUTRAL.test(w));
};

/** 어느 계산서인지 때나 차례로 부른 말(NEUTRAL 가운데) */
const WHICH = /방금|오늘|어제|이번|지난|첫|번째|\d ?[월일]/u;

/** 금액을 말한 마디. 앞에 붙은 "방금 발급한 계산서 공급가액을 잘못 적었어" 같은 말은 따로 한 말처럼 뗀다. 계산서를 고른 날짜가 아니면 바꿀 작성일일 수 있어 떼지 않는다. */
function amountPart(said: string): string {
  if (/\d ?일/u.test(said) && !picksByDate(said)) return said;
  const words = said.split(' ');
  for (let i = 0; i < words.length; i++) {
    const part = words.slice(i).join(' ');
    if ([LESS, MORE, NEW].some((verb) => verb.test(part))) return part;
    if (!NEUTRAL.test(words[i]!)) break;
  }
  return said;
}

/** near는 금액을 말한 말과 그 앞뒤 말. 합계나 공급가액 가운데 무엇을 말했는지는 여기서 본다. 줄이거나 늘릴 만큼이나 둘 다 말한 것은 어느 쪽 금액인지 몰라 비운다. */
function read(line: string, token: string, near: readonly string[]): { means: AmendAmountMeans; vat: Vat | null } {
  if (line.length > LINE_MAX) return UNCLEAR;
  const vatWord = VAT_WORD.exec(plain(line));
  const said = amountPart(plain(plain(line).replace(VAT_WORD, ' ')).replace(token, '#'));
  const vat = vatWord ? (vatWord[1] === '포함' ? 'included' : 'separate') : null;
  const fields = [...new Set(near.join(' ').match(/합계|공급가액/gu) ?? [])];
  const less = LESS.test(said);
  if (less || MORE.test(said)) return fields.length ? UNCLEAR : { means: less ? 'less' : 'more', vat };
  if (!NEW.test(said) || fields.length > 1) return UNCLEAR;
  const by = fields[0] === '합계' ? 'included' : fields[0] === '공급가액' ? 'separate' : null;
  return vat && by && vat !== by ? UNCLEAR : { means: 'new', vat: vat ?? by };
}

/** 도구 인자의 금액이 사장님 말의 금액 토큰이면 그 토큰. 장부 값 슬롯이면 null이다. */
export const amountToken = (v: unknown): string | null => (/^\s*(\[AMT_\d+\])\s*$/u.exec(String(v ?? ''))?.[1] ?? null);

/**
 * 사장님이 한 말들(가린 글, 오래된 것부터, 끝이 지금 한 말)에서 그 금액이 무슨 뜻인지 읽는다. PC와 폰 대화가 같이 쓴다.
 * token이 null이면 사장님이 말하지 않은 금액(장부에서 가져온 값)이다.
 */
export function amendAmountSaid(lines: readonly string[], token: string | null): AmendAmountSaid {
  const at = token === null ? -1 : lines.findLastIndex((line) => line.includes(token));
  if (token === null || at < 0) return { ...UNCLEAR, now: false };
  const near = lines.slice(Math.max(0, at - EARLIER));
  const settled = near.every((line, i) => i === Math.min(at, EARLIER) || isNeutral(line));
  return { ...(settled ? read(lines[at]!, token, near) : UNCLEAR), now: at === lines.length - 1, ...(WHICH.test(lines[at]!) ? { which: true as const } : {}) };
}

/**
 * 사장님 말에서 이 금액이 새로 끊을 금액 전부인가(order), 이미 있는 금액을 바꾸라는 말인가(change),
 * 새로 끊는지 고치는지 알 수 없거나 끊으라는 말 안의 깎거나 더할 만큼인가(part). upload는 "계산서 올려 줘"처럼 끊어 달라는 "올려"다. diff는 change가 "…으로 고쳐 줘"가 아니라 줄이고 늘릴 만큼이라는 뜻이다.
 */
export interface AmountRole {
  role: 'order' | 'change' | 'part' | 'upload';
  diff: boolean;
  /** 읽은 금액. 모델이 넘긴 금액이 없으면 그 말의 하나뿐인 금액이다. */
  token: string | null;
}

const ORDER = /끊어(?! ?준|졌)|끊자|끊을|발급(?! ?(?:한|했|된|됐|완료(?! ?해)))|발행(?! ?(?:한|했|된|됐|완료(?! ?해)))|만들어(?!진|졌)|청구해|보내 ?(?:줘|주)|써 ?(?:줘|주)|처럼|똑같이|새로|한 ?장|(?:계산서|(?<![가-힣])세계) ?(?:하나 ?|좀 ?)?(?:해|부탁|[ㄱ\u1100])/gu;
const AGAIN = /(?:수정|정정|재|다시) ?$/u;
const NEAR = 25;
const HAS_AMOUNT = /\[AMT_\d+\]/;
const CONJ = '(?:고(?= |$)|자|지|면|니|려고|기로 ?[했해하])';
/** 금액 바로 뒤에서 그 금액만큼 줄이거나 늘리라는 말. "올리브유", "깎기", "올려준 비용" 같은 품목은 아니다. */
const BY = new RegExp(
  `^원? ?(?:만|을|를|정도|씩|도)? ?(?:(?:거기서|금액에서|계산서에서|거에서|금액|가격|좀|그냥|안|한번|두번|꼭|더|덜) ?)*(?:${[
    `깎(?:아|으|${CONJ})`, '깍[아자]', '감하(?!자)', '(?:뺄|줄일|올릴|내릴|깎을|늘릴)(?:게|래|까)', '(?:뺐|줄였|올렸|내렸|깎았|늘렸)(?:어|습)', `(?:줄여|낮춰|높여|내려|올려|늘려|더해|제해|감해|까|얹어|보태|붙여|떨궈|덜어)(?= |$|줘|주|서|야|달|드)(?! ?(?:준|드린|놓은|진) )`,
    `(?:줄이|낮추|높이|내리|올리|늘리|더하|제하|얹|보태|붙이)${CONJ}`, `빼(?=줘|주|서|야|도|달|드| |$|${CONJ})`, '(?:깎은|뺀|줄인|올린|내린|더한) ?(?:금액|거로|걸로|값으로)',
    '(?:할인|에누리|디씨|dc|네고|차감|감액|공제|인상|환불|환급|반품|마이너스|플러스|다운|업)(?=$|이?요(?= |$)|해|하(?!자)|했|으?로(?= |$)|을| ?적용| ?(?:해|하|했|좀))', '(?:적게|많게|싸게|비싸게|낮게|높게)',
  ].join('|')})`,
  'iu',
);
/** 새로 끊으라는 말이 없을 때만 줄이거나 늘린 만큼으로 읽는 말("10만원 더", "10만원 추가요"). */
const BY_ALONE = /^원? ?(?:만|을|정도|씩)? ?(?:(?:더|덜)(?=$|요| |받|해|넣|붙|얹|나왔|줘)|추가(?=$|요|로|해|하| ?[해하])|취소(?=$|요|해|하| ?[해하])|차이(?=$|요| ?나(?= |$|네|요|서))|틀[렸려]|모자라|부족|넘게|돌려 ?[줬줘])|^원?도 ?(?:넣|추가|포함|해)/u;
const OTHER_FIELD = /품목|비고|메일|작성일|날짜|수량|번호|주소|상호/u;
const LESS_RECEIVED = /^원? ?(?:만|을)? ?(?:더|덜) ?받고/u;
const LESS_BEFORE = /(?:할인|에누리|디씨|dc|네고|마이너스|플러스)(?:액|은|을)? ?$|[-+]$/iu;
/** 물건이 돌아왔다는 말("100만원어치 반품", "반품 2개 5만원"). "반품비", "반품 택배비" 같은 품목은 아니다. */
const RETURNED = /(?<![가-힣])반품(?! ?(?:비|[가-힣]{1,6}[비료](?![가-힣])|없|안 |불가))/u;
const TO = /^원? ?(?:으로|로)(?= |$|[가-힣])/u;
const FIX = /^원? ?(?:으로|로) ?(?:좀 |다시 )?(?:바꿔|바꾸|고쳐|고치|수정|정정|변경|줄여|낮춰|내려|올려|깎아|인상)/u;
const GIVE = '(?:줘|줘요|주세요|주십시오|줄래|주실래요?|주면 ?돼)';
const GIVE_AND = '(?:주고|주시고)';
const TOTAL = '(?:금액|총액|합계|공급가액?|총)(?:은|는|을|를|만|이|가)?';
const ONES = ['첫|한', '두|둘', '세|셋', '네|넷', '다섯', '여섯', '일곱', '여덟', '아홉'];
const TENS = ['열', '스물|스무', '서른'];
/** 화면에 적힌 번호로 카드를 고르는 말("첫 번째 줄을", "열두 번째", "둘째 줄", "2번 줄") */
const ROW = String.raw`(?:(?:(?:${TENS.join('|')})(?: ?(?:${ONES.join('|')}))?|${ONES.join('|')}|\d{1,2})(?: ?번째|째(?= ?(?:줄|카드|거)))|\d{1,2}번(?= ?(?:줄|카드|거|은|는|을|를|\[)))`;
const NOT_THIS = String.raw`(?: ?(?:말고|아니고|아니라))`;
/** 열린 카드의 금액을 바꾸는 말은 이 꼴뿐이다: "(아니) (금액은) 290만원(으로 고쳐 줘)", "300만원 말고 290만원", "10만원 깎아서 290만원". */
const JUST_MADE = '(?:방금|아까) ?(?:거|건|것)';
const LEAD = String.raw`(?:(?:${JUST_MADE}(?:은|는|을|를)?|\[NAME_\d+\](?: ?(?:거|건|것))?(?:은|는|의)?|${ROW}(?: ?(?:줄|카드|계산서|거|건))?(?:은|는|이|을|를|의)?${NOT_THIS}?|아니(?:야|다|요|지)?|아뇨|아|음|그냥|근데|그럼|그러면|네|응|이거|그거|얘는?|원래|다시|이번엔?|전부|다 ?해서|(?:세금)?계산서(?:는|를)?|\[AMT_\d+\]원?(?:이|은|는)? ?(?:말고|아니고|아니라)|(?:(?:금액|가격|합계)[을를이가]? ?)?(?:잘못|틀[렸려])[가-힣]*(?: ?(?:말했|적었|썼|불렀)[가-힣]{1,3})?|(?:\[AMT_\d+\]원?(?:만|을)? ?)?(?:더 ?)?(?:깎아|빼|더해|할인해|추가해|줄여|올려|내려) ?(?:줘)?서) )`;
const TOTAL_BEFORE = new RegExp(String.raw`^(?:${LEAD}*(?:${TOTAL} ?)?|(?:.* )?(?:하고|바꾸고|고치고|이고|두고|빼고) ${TOTAL} ?|${LEAD}*품목(?:은|을)? .* 금액[은을] ?)$`, 'u');
const DAY_SAID = String.raw`(?:오늘|어제|(?:(?:\d{4}|\d{2})년? ?)?\d{1,2}(?:월 ?| ?[/-] ?| )\d{1,2}일?|\d{1,2}일)(?: ?날짜)?(?:자로|로|으로)`;
/** 금액 앞에서 카드의 다른 칸을 바꾸거나 그대로 두라는 말("날짜를 12월 26일로 하고", "품목은 볼펜으로 바꾸고", "오늘 날짜로 하고") */
const FIELD_BEFORE = new RegExp(String.raw`^${LEAD}*(?:(?:(?:작성일자?|날짜|품목|비고|이?메일)(?:은|는|을|를)? [^\[]+?|${DAY_SAID}) ?(?:하고|바꾸고|고치고|두고|해서|바꿔서|고쳐서) |(?:작성일자?|날짜)(?:은|는|을|를)? ${DAY_SAID} )`, 'u');
const FIELD_AFTER = new RegExp(`,? ?(?:품목|비고|메일|이메일|날짜|작성일|수량|${DAY_SAID})`, 'u');
/** "배송비 10만원 더해서 310만원으로"의 앞부분. 더하거나 뺄 것을 부른 말 하나까지만 받고, "개당", "단가"처럼 한 개 값을 부르거나 "볼펜은"처럼 다른 것과 가르는 말은 받지 않는다. */
const SUM_BEFORE = /^(?:\[NAME_\d+\](?:은|는|거|건)? )?(?!단가)(?:([가-힣]{1,10})(?<![은는이가도당씩]) )?\[AMT_\d+\]원?(?:만|을)? ?(?:더 ?)?(?:더해|추가해|포함해|합쳐|얹어|보태|붙여|넣어|빼|깎아|할인해|줄여) ?(?:줘)?서 $/u;
/** 금액 앞의 이 말은 그 금액이 줄이거나 늘릴 만큼이라는 뜻이다("추가로 10만원", "빼줘 10만원"). */
const PART_BEFORE = /(?:^| )(?:추가로?|더|덜|거기다가?|거기에|거기서|(?:깎아|빼|올려|내려|줄여|늘려) ?줘) $/u;
const TOTAL_AFTER = new RegExp(
  `^원?정? ?(?:(?:이?요|이?야|이다|이에요|예요|입니다|이래요?|인데|이 ?맞아요?|맞아요?|이면 ?돼요?|하면 ?돼요?|됐어요?|확정|오케이|이렇게|부탁(?:해|해요|드려요|합니다)?|만? ?받을게요?|받기로 ?했어요?)|(?:으로|로|에)?(?: ?(?:좀|다시))?(?: ?(?:해|하자|할게|맞춰|고쳐|바꿔|수정해?|변경해?|넣어|끊어|발급해?|발행해?|적어(?= ?줘| ?주)|바꾸고|고치고|하고|수정하고|변경하고)(?:서 ?(?:끊어|발급해|발행해|보내))?(?: ?${GIVE}| ?${GIVE_AND}| ?부탁(?:해|해요|드려요|합니다)?)?)?|(?:으로|로)? ?그대로(?:요|야|예요|이에요)?(?: ?(?:둬|두고|놔둬|하고|해)(?: ?${GIVE})?)?|(?:으로|로) ?(?:좀 )?(?:깎아|올려|내려|낮춰|줄여|늘려) ?${GIVE})$`,
  'u',
);

/** 부풀리라는 말일 수도, 홈택스에 올려 끊어 달라는 말일 수도 있는 "올려 줘"와, 새로 끊을 것일 수도 있는 "10만원 더", "10만원 추가" */
const UPLOAD = new RegExp(`^원? ?(?:만|을)? ?(?:좀 )?올려 ?${ASK}`, 'u');
const EITHER = /^원? ?(?:만|을)? ?(?:더(?=$|요| ?해| ?넣)|추가)/u;

/** 끊으라는 말마다 잘라 금액이 어느 말에 딸렸는지 본다("A상사 10만원 끊어주고 B상사 5만원 깎아줘"). */
export function clauses(line: string): Array<{ text: string; order: boolean }> {
  const out: Array<{ text: string; order: boolean }> = [];
  let from = 0;
  for (const m of line.matchAll(ORDER)) {
    if (AGAIN.test(line.slice(Math.max(0, m.index - 4), m.index))) continue;
    const to = m.index + m[0].length;
    out.push({ text: line.slice(from, to), order: true });
    from = to;
  }
  out.push({ text: line.slice(from), order: false });
  return out;
}

function roleIn(line: string, token: string): AmountRole {
  const all = clauses(line);
  const at = all.findIndex((c) => c.text.includes(token));
  const { text, order } = all[at]!;
  const rest = all.slice(at + 1).map((c) => c.text).join('');
  const amounts = amountsIn(text, order);
  if (amounts.length === 1 && UPLOAD.test(line.slice(line.indexOf(token) + token.length)) && line.includes('[NAME_') && !/에서|끊은|발급한|(?:거|건|것)(?= |에)/u.test(line)) {
    if (/새로/u.test(line) || (/이번 ?달/u.test(line) && !line.includes('계산서'))) return { role: 'upload', diff: true, token };
    if (line.includes('계산서')) return { role: 'part', diff: true, token };
  }
  const i = amounts.findIndex((m) => m.token === token);
  if (order) {
    const diff = amounts.slice(i).some((m) => m.diff) || (!rest.includes('[NAME_') && all.at(-1)!.order === false && amountsIn(all.at(-1)!.text, false).some((m) => m.diff));
    return { role: diff ? 'part' : 'order', diff, token };
  }
  const diff = amounts.slice(i).some((m) => m.diff) || RETURNED.test(text);
  const { after } = amounts[i]!;
  if (diff && EITHER.test(after)) return { role: 'part', diff, token };
  return { role: diff || amounts.some((m) => m.diff || FIX.test(m.after)) ? 'change' : 'order', diff, token };
}

function amountsIn(text: string, order: boolean): Array<{ token: string; after: string; diff: boolean }> {
  return [...text.matchAll(/\[AMT_\d+\]/g)].map((m, i, all) => {
    const end = m.index + m[0].length;
    const before = text.slice(i ? all[i - 1]!.index + all[i - 1]![0].length : 0, m.index);
    const after = text.slice(end, Math.min(all[i + 1]?.index ?? text.length, end + NEAR));
    const diff = !TO.test(after) && (LESS_BEFORE.test(before) || BY.test(after) || (order ? LESS_RECEIVED : BY_ALONE).test(after));
    return { token: m[0], after, diff };
  });
}

/** 고치려는 열린 카드. now는 지금 적힌 금액(비었으면 null), alone은 열린 카드가 이것뿐인가, row는 화면에 적힌 번호(없으면 null), others는 열린 다른 카드에 적힌 번호들, mine은 말에 나온 거래처 가운데 이 카드의 거래처가 있는가(나온 거래처가 없으면 null) */
export interface CardAmount {
  now: number | null;
  alone: boolean;
  valueOf: (token: string) => number | null;
  row: number | null;
  others: readonly number[];
  mine: (said: string) => boolean | null;
}

const CHANGES = /(\[AMT_\d+\])원?(?:어치)?(?:만|을|를|은|는)? ?(?:더 ?)?(?:(더하|더해|추가|포함|합치|합쳐|얹|보태|붙[이여]|넣|올[리려]|늘[리려])|빼|뺀|뺐|깎|깍|할인|에누리|네고|줄[이여]|내[리려]|낮[추춰]|덜)/gu;
const VAT_NAMED = /부가세|세금(?!계산서)|vat/iu;

/** 바꿀 만큼과 바꾼 뒤의 금액을 함께 말했는가("1만원 깎아서 4만원으로"). 바꾼 뒤의 금액이 카드 전체인지 물건 하나인지는 셈해 봐야 안다. */
export const saysChange = (lines: readonly string[], token: string): boolean => changesBeside(spokenLine((lines.at(-1) ?? '').split(PICKED)[0]!), token).length > 0;
const changesBeside = (line: string, token: string): RegExpExecArray[] => (line.includes(token) ? [...line.matchAll(CHANGES)].filter((m) => m[1] !== token) : []);

/** 카드에 적힌 금액에 말한 만큼 더하거나 뺀 값이 새 금액과 같은가. 부가세를 말하면 어느 금액으로 셈하는지 모르므로 아니다. */
function sumsUp(said: string, line: string, token: string, card: CardAmount): boolean {
  if (card.now === null || VAT_NAMED.test(said)) return false;
  let sum = card.now;
  for (const m of changesBeside(line, token)) {
    const by = card.valueOf(m[1]!);
    if (by === null) return false;
    sum += m[2] ? by : -by;
  }
  return sum === card.valueOf(token);
}

const JUST_MADE_SAID = new RegExp(`(?<![^ ])${JUST_MADE}`, 'u');
/** 방금 만든 카드를 가리킨 말인가("방금 거", "아까 건"). 열린 카드가 하나일 때만 그 카드다 */
export const saysJustMade = (line: string): boolean => JUST_MADE_SAID.test(spokenLine(line.split(PICKED)[0]!));
const ROW_SAID = new RegExp(`(?<![^ ])${ROW}(?: ?(?:줄|카드|계산서|거|건))?(?:은|는|이)?(${NOT_THIS})?`, 'gu');
const rowNo = (said: string): number => Number.parseInt(said, 10) || Math.max(0, TENS.findIndex((w) => new RegExp(`^(?:${w})`, 'u').test(said)) + 1) * 10 + ONES.findIndex((w) => new RegExp(`(?:${w}) ?(?:번째|째)`, 'u').test(said)) + 1;
/** 몇 번째 것인지 하나로 부른 말의 번호("두 번째 거", "2번이요"). 없거나 둘 이상이거나 빼는 말이면 null */
export function rowSaid(line: string): number | null {
  const [only, ...more] = [...line.matchAll(ROW_SAID)];
  if (only) return more.length || only[1] !== undefined ? null : rowNo(only[0]);
  return /^\d{1,2} ?번(?:이?요|이에요|으로)?[.! ]*$/u.test(line.trim()) ? Number.parseInt(line, 10) : null;
}

const NAME_REFUSED = new RegExp(`^\\[(?:NAME|BIZNO)_\\d+\\](?:은|는|이|가|을|를)?${NOT_THIS}`, 'u');
/** 번호나 거래처로 부른 카드가 이 카드인가. 거래처는 마지막에 부른 곳이다("A상사 말고 B상사 300원"의 B상사). 부르지 않았으면 null */
function picksCard(said: string, card: CardAmount): boolean | null {
  const rows = [...said.matchAll(ROW_SAID)].map((m) => ({ mine: rowNo(m[0]) === card.row, not: m[1] !== undefined }));
  const last = said.slice(Math.max(0, said.lastIndexOf('[NAME_'), said.lastIndexOf('[BIZNO_')));
  const mine = NAME_REFUSED.test(last) ? false : card.mine(last);
  if (rows.some((r) => r.not && r.mine)) return false;
  const named = rows.filter((r) => !r.not);
  return named.length ? mine !== false && named.some((r) => r.mine) : mine;
}
/** 앱이 물은 카드 가운데 하나를 누른 답("2번째 카드([NAME_1] [AMT_2])"). 단추에 적힌 금액이 이 카드의 금액이어야 이 카드다 */
const CHIP = /^\d+번째 카드\([^()]*?(\[AMT_\d+\])?\)$/;
function picksOther(said: string | undefined, card: CardAmount): boolean {
  if (said === undefined) return false;
  const chip = CHIP.exec(said.trim());
  if (chip && (chip[1] ? card.valueOf(chip[1]) : null) !== card.now) return true;
  if (card.row !== null) return picksCard(said, card) === false;
  return [...said.matchAll(ROW_SAID)].some((m) => m[1] === undefined && card.others.includes(rowNo(m[0]))) || picksCard(said.replace(ROW_SAID, ''), card) === false;
}

/** 이 금액을 말하면서 번호나 거래처로 다른 카드를 불렀는가. "1번은 30만원 2번은 50만원"이면 바로 앞에 부른 카드다. 앱이 물은 뒤 금액만 답했으면 바로 앞의 말이 부른 카드로 본다 */
export function saysOtherCard(lines: readonly string[], token: string, asked: AgentAsk | null, card: CardAmount): boolean {
  const line = lines.at(-1) ?? '';
  const all = line.slice(0, line.includes(token) ? line.lastIndexOf(token) : undefined);
  const near = all.slice(all.lastIndexOf('[AMT_') + 1);
  const before = picksCard(near, card) === null ? all : near;
  return picksOther((asked === 'amount' || asked === 'which_card') && picksCard(before, card) === null ? lines.at(-2) : before, card);
}

/**
 * 열린 새 계산서 카드의 금액을 이 금액으로 바꿔도 되는가. 지금 한 말이 새 금액을 분명히 말할 때만이고, 나머지는 얼마인지 묻는다.
 * 바꿀 만큼도 함께 말했으면("10만원 더해서 310만원으로") 셈이 카드 금액과 맞을 때만이다.
 * asked는 앱이 막 물은 것이다. 금액을 물었으면 줄이거나 늘릴 만큼만 아니면 앞뒤에 품목 이름이 와도 그 금액이다.
 * 번호나 거래처로 다른 카드를 불렀으면 아니다. 금액만 말했으면 바로 앞의 말이, 어느 카드인지 물었으면 그 답이 부른 카드로 본다.
 */
export function isDraftAmount(lines: readonly string[], token: string, asked: AgentAsk | null, card: CardAmount): boolean {
  if (amountRole(lines, [token]).diff) return false;
  const line = spokenLine((lines.at(-1) ?? '').split(PICKED)[0]!);
  const at = line.lastIndexOf(token);
  if (at < 0) {
    if (HAS_AMOUNT.test(line) && !CHIP.test(line)) return false;
    const was = lines.findLastIndex((x) => x.includes(token));
    if (was < 0 || was === lines.length - 1 || card.valueOf(token) === card.now) return true;
    if (picksOther(lines.at(-1), card) || !isDraftAmount(lines.slice(0, was + 1), token, null, card)) return false;
    return asked === 'which_card' || picksCard(lines[was]!, card) !== null || !picksOther(lines[was - 1], card);
  }
  if (saysChange(lines, token) && !sumsUp(lines.at(-1)!, line, token, card)) return false;
  if (asked === 'amount') return !PART_BEFORE.test(line.slice(0, at)) && !saysOtherCard(lines, token, asked, card);
  const own = SAYS_VAT.test(lines.at(-1)!) ? line : ownAsk(line, token);
  if (picksCard(line.slice(0, at), card) === false || saysOtherCard(lines, token, asked, card) || ordersOwn(own, HAS_NAME.test(own))) return false;
  const [before, after] = [own.slice(0, own.lastIndexOf(token)), own.slice(own.lastIndexOf(token) + token.length)];
  if (!card.alone && JUST_MADE_SAID.test(before)) return false;
  const field = FIELD_AFTER.exec(after);
  return before.length <= LINE_MAX && after.length <= LINE_MAX && (TOTAL_BEFORE.test(before) || TOTAL_BEFORE.test(withoutFields(before)) || (SUM_BEFORE.test(before) && TO.test(after)) || (/^\[AMT_\d+\]원?에서 $/u.test(before) && TO.test(after))) && TOTAL_AFTER.test((field ? after.slice(0, field.index) : after).trimEnd());
}

function withoutFields(before: string): string {
  const rest = before.replace(FIELD_BEFORE, '');
  return rest === before ? rest : withoutFields(rest);
}

const KEPT = /(?:금액|가격|합계|공급가액?|부가세|품목|비고|작성일자?|날짜|나머지|다른 ?(?:거|건|것))(?:은|는|을|를|도)? ?(?:다 |그냥 )?그대로/gu;
/** 카드를 고치라면서 값을 말하지 않은 말에서 되물을 칸. 그대로 두라는 칸은 묻지 않는다. 앱이 물을 칸이 없으면 null */
export function fieldToAsk(line: string): 'amount' | 'date' | 'item' | null {
  const said = plain(line).replace(KEPT, ' ');
  if (/금액|가격|합계|총액|단가|공급가/u.test(said)) return 'amount';
  if (/작성일|날짜/u.test(said)) return 'date';
  if (/품목/u.test(said)) return 'item';
  return said === plain(line) ? 'amount' : null;
}

/** "배송비 10만원 더해서 310만원으로"에서 더하거나 뺀 것의 이름. 카드의 품목이 아니다. */
export function summedItem(line: string): string | null {
  const said = spokenLine(line.split(PICKED)[0]!);
  return SUM_BEFORE.exec(said.slice(0, said.lastIndexOf('[AMT_')))?.[1] ?? null;
}

/** 열린 카드 하나를 두고 새 금액이 아닌 금액을 말했는가("배송비 10만원 넣어줘"). 모델이 금액을 빼고 품목만 넘겨도 카드를 고치지 않고 얼마인지 묻는다. */
export function leavesOutAmount(lines: readonly string[], asked: AgentAsk | null, card: CardAmount): boolean {
  const line = (lines.at(-1) ?? '').split(PICKED)[0]!;
  const token = line.match(/\[AMT_\d+\]/g)?.at(-1);
  return token !== undefined && !OTHER_FIELD.test(line) && !asksNew(line) && !isDraftAmount(lines, token, asked, card);
}

export const spokenLine = (line: string): string => plain(line).replace(/(?:부가세|세금|vat)[는를은]? ?(?:포함|별도|빼고)(?:해서|한|된)?(?=(?:으로|로)?(?: |$))/giu, ' ').replace(/ +/g, ' ').trim();

/**
 * lines는 사장님이 한 말들(가린 글, 끝이 지금 한 말), tokens는 모델이 넘긴 금액들이다. 새 계산서나 아직 안 끊은 카드에 금액을 넣기 전에 본다.
 * 지금 말이 거래처나 날짜만 고른 답이면 그 앞의 말을 본다.
 */
export function amountRole(lines: readonly string[], tokens: ReadonlyArray<string | null>): AmountRole {
  const said = lines.map(spokenLine);
  const given = tokens.filter((t): t is string => t !== null && said.some((line) => line.includes(t)));
  const at = said.findLastIndex((_, i) => !isNeutral(lines[i]!));
  const only = at < 0 ? [] : [...new Set(said[at]!.match(/\[AMT_\d+\]/g) ?? [])];
  const read = given.length
    ? given.map((t) => ({ i: said.findLastIndex((line) => line.includes(t)), t }))
    : only.map((t) => ({ i: at, t }));
  const roles = read.map(({ i, t }) => {
    const r = roleIn(said[i]!, t);
    return r.role === 'change' && i < at && asksOrder(lines[at]!) ? { ...r, role: 'part' as const } : r;
  });
  const hit = roles.find((r) => r.role === 'change') ?? roles.find((r) => r.role === 'part') ?? roles.find((r) => r.role === 'upload');
  if (!hit) return { role: 'order', diff: false, token: null };
  return given.length || only.length === 1 ? hit : { ...hit, token: null };
}

/**
 * 새 계산서를 만들라는 도구 앞에서 할 일. draft는 그대로, ask는 금액을 되묻기, amend는 이미 끊은 계산서를 고치는 카드다.
 * drafting은 고칠 새 계산서 카드가 열려 있거나 그 빈 칸을 앱이 막 물은 때다. 그때 "290만원으로 고쳐 줘"는 새 계산서의 금액이다.
 */
export function newInvoiceFor(role: AmountRole, drafting: boolean): 'draft' | 'ask' | 'amend' {
  if (role.role === 'order' || (drafting ? !role.diff : role.role === 'upload')) return 'draft';
  return drafting || role.role === 'part' ? 'ask' : 'amend';
}

/** 앱이 새 계산서의 빈 칸을 물었고 최근에 끊어 달라고 한 말이 있는가 */
export const fillingOrder = (lines: readonly string[], asked: string | null): boolean => asked !== null && asked !== 'counterparty' && lines.slice(-4, -1).some(asksOrder);

/** 새로 끊어 달라는 말인가. "수정 발급", "다시 끊어"는 아니다. */
export const asksOrder = (line: string): boolean => clauses(spokenLine(line)).some((c) => c.order);

const ANSWERS = 10;
const NEW_ONE = /새 ?(?:계산서|거|것|걸)|신규|따로|(?:고치는|수정하는|수정) ?(?:거|건|게)? ?(?:아니|말고)/u;
const FIX_PLAIN = /(?:계산서|금액).*(?:고쳐|바꿔|수정|정정|틀[렸려]|잘못)|금액.*(?:올려|내려)|(?:깎아|줄여|빼) ?(?:줘|주)|(?:할인|네고)(?:해|했)/u;
/** 이미 끊은 계산서가 있는 줄 알고 한 장 더 달라는 말 */
export const saidNew = (line: string): boolean => /새로|(?:^| )또 |(?:하나|한 ?[번건개장]) ?더/u.test(line) || NEW_ONE.test(line);
const ALSO = /(?:^| )추가로?(?= )|(?:\]원?(?:짜리|어치)?|계산서|거|것|건)도(?= )|(?<![\d가-힣])(?:두|세|네|[2-9]|[1-9]\d) ?(?:장|건)(?! ?짜리)/u;
/** 끊어 달라면서 한 장 더라고 한 말인가("하나 더", "또", "추가로", "300원짜리도", "두 장", 금액이 둘 이상). 줄이거나 늘릴 만큼 부른 금액은 세지 않는다 */
export const addsInvoice = (line: string): boolean => saidNew(line) || (asksOrder(line) && (ALSO.test(spokenLine(line)) || (wantedAmounts(line).length > 1 && !amountRole([line], []).diff)));
const TAKES_BACK = /잘못|실수|미안|죄송|(?:고쳐|바꿔|수정해|변경해|정정해|지워|취소해)(?:서| ?[줘주])|(?:취소하|지우)고/u;
/** 앞의 말을 물리거나 고치는 말인가("아니", "말고", "잘못 말했어", "300원으로 바꿔서") */
export const takesBack = (line: string): boolean => {
  const said = amountAsk(line);
  return refused(said) || TAKES_BACK.test(said) || new Set(said.match(/\[AMT_\d+\]/g)).size > wantedAmounts(said).length;
};
const HAS_NAME = /\[(?:NAME|BIZNO)_\d+\]/;
const NAMES = /\[(?:NAME|BIZNO)_\d+\]/gu;
const OWN_NAME = /(?:\[NAME_\d+\] ?)?\[(?:NAME|BIZNO)_\d+\][^[]*$/u;
const ASK_END = '[가-힣] ?(?:줘요?|주세요|주고|주시고)';
const ASKED = `(?:${ASK_END}|(?:바꾸|고치|수정하|변경하|정정하|지우|취소하)고)`;
const AFTER_ASK = new RegExp(`(?<=${ASKED}[ .,!~]+)`, 'u');
const ENDS_ASKED = new RegExp(`${ASKED}[ .,!~]*$`, 'u');
const SAYS_VAT = /부가세|세금(?!계산서)|vat|포함|별도/iu;
/**
 * 한 번에 두 가지를 시킨 말("A상사 300원으로 고쳐주고 B상사도 끊어줘")에서 이 금액으로 카드를 고치라는 부탁. 아니면 말 전체다.
 * 금액이 그 부탁에만 있고, 나머지 부탁은 다른 거래처를 부르거나 새로 끊으라는 딴 일이어야 한다. 같은 카드의 다른 칸을 함께 바꾸는 말("15만원으로 바꾸고 부가세 포함으로 해줘"),
 * 끊어 달라는 말이 이어진 말("25만원 끊어주고 B상사도 끊어줘"), 덧붙인 금액("계산서 끊어줘 300원으로")은 말 전체로 본다.
 */
function ownAsk(line: string, token: string): string {
  const parts = line.split(AFTER_ASK).filter((part) => part.trim());
  const [own, ...more] = parts.filter((part) => part.includes(token));
  if (own === undefined || more.length || !ENDS_ASKED.test(own) || asksOrder(own)) return line;
  return parts.every((part) => part === own || HAS_NAME.test(part) || asksOrder(part)) ? own : line;
}
/** 여러 부탁으로 나뉜 말에 한 장을 더 끊어 달라는 부탁이 있다. 고친 카드를 끊어 달라는 말("고쳐주고 끊어줘")은 아니다 */
export const ordersAnotherAmongAsks = (line: string): boolean => {
  const parts = line.split(AFTER_ASK).filter((part) => part.trim());
  return parts.length > 1 && parts.some((part) => asksOrder(part) && saidNew(part));
};
/** 앞의 금액과 같게 하라는 말 */
export const saysSameMoney = (line: string): boolean => /같은|똑같|동일|그대로/u.test(spokenLine(line.split(PICKED)[0]!));
const WHOLE_ASK = new RegExp(`${ASK_END}[ .,!~]*$`, 'u');
const SAYS_VALUE = /포함|별도|(?<!제대|새)로 ?(?:좀 |다시 )?(?:바꿔|바꾸|고쳐|고치|수정|정정|변경)/u;
const JOINED = /(?:서|로|된|한|포함|별도) $/u;
export function amountAsk(line: string): string {
  const [token, ...more] = wantedAmounts(line);
  if (token === undefined || more.length) return line;
  const at = line.lastIndexOf(token);
  const [own, ...then] = line.slice(at).split(AFTER_ASK);
  const parts = line.slice(0, at).split(AFTER_ASK);
  const last = parts.pop()!;
  const name = OWN_NAME.exec(last)?.index ?? 0;
  const called: string[] = last.slice(name).match(NAMES) ?? [];
  const aside = (part: string): boolean => {
    const names: string[] = part.match(NAMES) ?? [];
    const other = names.length > 0 && !names.some((x) => called.includes(x));
    return SAYS_VALUE.test(part) || OTHER_FIELD.test(part) || (other && (WHOLE_ASK.test(part) || refused(part) || TAKES_BACK.test(part)));
  };
  const first = [...parts, last.slice(0, name)];
  const kept = called.length ? first.filter((part) => JOINED.test(part) || !aside(part)) : first;
  return [...kept, last.slice(name), own, ...then.filter((part) => (called.length ? !HAS_NAME.test(part) && !TAKES_BACK.test(part) : !HAS_NAME.test(part) || !WHOLE_ASK.test(part)))].join('');
}
export const asksInTurn = (line: string): boolean => line.split(AFTER_ASK).length > 1;
export const asksTwice = (line: string): boolean => amountAsk(line) !== line || (wantedAmounts(line).length > 1 && asksInTurn(line));
/** 열린 카드를 두지 않고 새로 끊어 달라는 말인가. 거래처를 불렀으면(named) 끊어 달라고만 해도 그렇고, 앞의 말을 물리거나 고치는 말("아니", "말고", "잘못 말했어", "300원으로 바꿔서")이면 아니다 */
export function ordersOwn(line: string, named: boolean): boolean {
  if (addsInvoice(line)) return true;
  if (!named || takesBack(line)) return false;
  const last = wantedAmounts(line).at(-1);
  const after = last ? line.slice(line.lastIndexOf(last) + last.length) : '';
  return !FIX.test(after) && asksOrder(line);
}
const BILL = '(?:(?:(?:전자)?세금)?계산서(?:를)? ?)?';
const PLAIN_ORDER = new RegExp(String.raw`^\[(?:NAME|BIZNO)_\d+\] ?(?:에|에게|한테|앞으로)? ?${BILL}(?:# ?)?(?:부가세 ?(?:포함|별도) )?\[AMT_\d+\]원?(?:짜리)?(?:으로|로)? ?(?:부가세 ?(?:포함|별도)(?:으로|로|해서)? ?)?${BILL}(?:(?:하나|한 ?장|좀) ?)*(?:끊어|발급해?|발행해?|만들어)(?: ?${GIVE}| ?부탁(?:해|해요|드려요|합니다)?)?$`, 'u');
const DAY_ORDERED = new RegExp(`(?<![^ ])${DAY_SAID} `, 'u');
export const plainOrder = (line: string, item: string | null): boolean => PLAIN_ORDER.test((item ? plain(line).replace(item, '#') : plain(line)).replace(NAME_REFUSED, '').replace(DAY_ORDERED, '').trim());
/** 이 품목을 끊어 달라는 말인가("볼펜 300원 끊어줘"). "볼펜으로 해서 끊어줘"나 "아니 볼펜"은 품목을 고치는 말이다 */
export const ordersItem = (line: string, item: string): boolean => asksOrder(line) && !refused(line) && new RegExp(`${item.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?! ?(?:으로|로)(?![가-힣]))`, 'u').test(line);
const DONE = /고마|감사|됐어|됐습|수고|완료/u;
export const asksNew = (line: string): boolean => asksOrder(line) || saidNew(line);
const changes = (line: string): boolean => (HAS_AMOUNT.test(line) ? amountRole([line], []).diff : !OTHER_FIELD.test(line) && FIX_PLAIN.test(line)) && !asksNew(line);

/** 열린 카드가 없을 때 이미 끊은 계산서를 고쳐 달라는 말인가("A상사 290만원으로 바꿔 줘"). 더하라는 말인지 새로 끊으라는 말인지 모르면 아니다. */
export const fixesIssued = (line: string): boolean => !asksNew(line) && !OTHER_FIELD.test(line) && (HAS_AMOUNT.test(line) ? amountRole([line], []).role === 'change' : FIX_PLAIN.test(line));

/** 이미 끊은 계산서를 고치거나 취소하는 말. "수정세금계산서 끊어줘"처럼 끊어 달라고 끝나도 새 발급이 아니다. 낼 수 없는 사업자도 할 수 있다(ADR-090 결정 4) */
const CORRECTS = /수정(?! ?(?:테이프|액|펜|비|료|작업|건))|정정|취소(?! ?(?:수수료|료|위약금))|마이너스|반품(?! ?(?:비|배송|택배|운송))|환불|해제|(?:고[쳐치]|바[꿔꾸])(?! ?(?:준|드린|단))|잘못|틀[렸려린]|두 ?번|다시 ?(?:끊|발급|발행)/u;
/** 열린 카드의 칸을 바꾸라는 말인가("작성일 오늘로 바꿔줘", "300원으로 고쳐줘"). 새로 끊으라는 말은 아니다 */
export const fixesCard = (line: string): boolean => !asksNew(line) && /고[쳐치]|바[꿔꾸]|수정|변경/u.test(line);
export const correctsIssued = (line: string): boolean => fixesIssued(line) || CORRECTS.test(line);
/** 앞의 금액을 가리키는 말. 알림함의 발급 제안도 지난달 금액이다 */
const PAST_MONEY = /같은|똑같|동일|지난|저번|전번|전달|전에|이전|작년|그때|아까|그대로|처럼|만큼|하던|최근|마지막|평소|매달|매번|항상|원래|합계|미수|못 ?받은|남은|알림함|제안|그 ?(?:금액|걸|거|돈)/u;

/** 사장님이 앞의 금액을 쓰라고 했는가("지난번처럼", "같은 금액으로"). "응"처럼 이어서 답한 말이면 앞의 몇 마디와 앱이 방금 한 말도 본다. 아니면 앱이 지난 금액을 스스로 넣지 않는다 */
export const meansPastMoney = (lines: readonly string[], app: string | null): boolean =>
  PAST_MONEY.test(lines.at(-1)!) || (!asksOrder(lines.at(-1)!) && (lines.slice(-4, -1).some((line) => PAST_MONEY.test(line)) || PAST_MONEY.test(app ?? '')));

/** 모델이 넣은 금액이 사장님이 말한 것도 가리킨 것도 아닌가: 가리키지 않은 지난 금액, 셈한 값, 말한 적 없는 토큰. 카드에 넣지도 오류로 끝내지도 않고 얼마인지 묻는다. seen은 모델이 본 글이다 */
export function unsaidAmount(v: unknown, lines: readonly string[], app: string | null, seen: string, hasRef: (ref: string) => boolean): boolean {
  if (v === null || v === undefined) return false;
  const t = String(v).trim();
  const slot = slotPattern.exec(t);
  if (slot) return !hasRef(slot[1]!) || !SLOT_MONEY_PATHS.includes(slot[2]!) || !meansPastMoney(lines, app);
  return !/^\[AMT_\d+\]$/.test(t) || !seen.includes(t) || (!lines.some((line) => line.includes(t)) && !meansPastMoney(lines, app));
}

/**
 * 지금 한 말이 있는 계산서를 바꾸라는 말("10만원 더", "계산서 고쳐 줘")에 이어진 말인가. 다른 거래처를 부르면 끝나고,
 * 금액 없이 끊어 달라고 한 말에 답하던 중이었으면 아니다. 고맙다고 한 뒤 거래처를 다시 부르면 새 이야기다.
 */
export function followsChange(lines: readonly string[]): boolean {
  const now = lines.length - 1;
  const from = lines.findLastIndex((line, i) => i < now && (asksNew(line) || changes(line)));
  if (from < 0 || from < now - ANSWERS || asksNew(lines[from]!)) return false;
  const names = lines.slice(from).map((line) => line.match(/\[NAME_\d+\]/g) ?? []);
  const first: string[] = names.find((n) => n.length) ?? [];
  if (names.flat().some((x) => !first.includes(x))) return false;
  if (names.at(-1)!.length && lines.slice(from + 1, now).some((line) => !HAS_AMOUNT.test(line) && DONE.test(line))) return false;
  const order = lines.slice(0, from).findLastIndex(asksOrder);
  return order < from - EARLIER || order < 0 || /처럼|같이/u.test(lines[order]!) || lines.slice(order, from).some((line) => HAS_AMOUNT.test(line));
}

/** 바꾸라는 말 뒤에 금액만 답했는가. 그 금액은 고친 뒤의 금액이지 새로 끊을 금액이 아니다. 여러 번 답해도 그대로고, 새로 끊어 달라고 하면 아니다. */
export function answersChange(lines: readonly string[]): boolean {
  if (!followsChange(lines) || asksNew(lines.at(-1)!)) return false;
  const from = lines.findLastIndex((line, i) => i < lines.length - 1 && changes(line));
  return !changes(lines.at(-1)!) && lines.slice(from + 1).some((line) => HAS_AMOUNT.test(line));
}

/** 고쳐 달라는 말에 이번 말로 답한 금액 하나("금액 고쳐줘" 다음의 "290만원으로 해줘"). 없거나 둘이면 null */
export function changeAnswer(lines: readonly string[]): string | null {
  const own = [...new Set(lines.at(-1)!.match(/\[AMT_\d+\]/g) ?? [])];
  return own.length === 1 && followsChange(lines) && !asksNew(lines.at(-1)!) ? own[0]! : null;
}

/** "11월 5일 거"처럼 날짜로 계산서를 고른 말인가. 이런 날짜는 바꿀 작성일이 아니다. */
export const picksByDate = (line: string): boolean => /(?:\d ?일|오늘|어제)(?:자|에)? ?(?:거|건|것|꺼|계산서|끊은|발급한)(?!로)/u.test(line) && (line.match(/\d ?일/gu) ?? []).length < 2 && !/작성일|날짜|(?:일|오늘|어제)(?:자)?(?:로|으로)/u.test(line);

/**
 * 수정 카드에 넘길 날짜. 계산서를 부른 날짜면 null이다. to는 작성일로 하라고 분명히 말한 날짜("27일로", "작성일은 27일")이고,
 * to가 없으면 그날 끊은 계산서가 있을 때 카드가 작성일로 쓰지 않는다(settleDay).
 */
export function amendDay<T extends { monthOffset: number | null; day: string | null }>(line: string, date: T | null, today: string): (T & { to?: true }) | null {
  if (!date) return null;
  const d = draftDate(today, date.monthOffset, date.day);
  if (d === null || d === 'bad') return date;
  const away = (Date.parse(today) - Date.parse(d)) / 86_400_000;
  const day = `(?:(?<!\\d)0?${Number(d.slice(8, 10))} ?일${away === 0 ? '|오늘' : away === 1 ? '|어제' : ''})`;
  const says = (after: string) => new RegExp(after, 'u').test(line);
  if (says(`${day}(?:자| ?날짜)?(?:로|으로)(?! ?(?:끊은|끊었|된|돼|되어|나간|찍|(?:발급|발행)[한했된됐]|[가-힣]{1,6}(?<![줘고해서할꿀칠될낼]) ?(?:세금)?(?:계산서|거|건|것)))|(?:작성일|날짜)[^\\d]{0,12}(?:\\d+ ?년 ?)?(?:\\d+ ?월 ?)?${day}(?!자? ?(?:거|건|것|꺼|인|짜리|세금|계산서|\\[))`)) return { ...date, to: true };
  return picksByDate(line) || says(`${day}자? ?(?:\\[(?:NAME|AMT)_\\d+\\](?:짜리)? ?)*(?:세금)?계산서(?!로)`) ? null : date;
}

/** saidInvoiceDay가 "방금 발급한 것"에 주는 값. 어느 것인지는 발급 기록으로 정한다(ledger.ts justIssued) */
export const JUST_ISSUED = 'just_issued';
const JUST = /방금 ?(?:전에 ?)?(?:\[NAME_\d+\](?:에|한테|에게)? ?)?(?:발급|발행|끊)/u;
const REFUSED_DAY = /^(?:에|자)? ?[가-힣 ]{0,10}?(?:말고|아니|아닌|빼고|빼면|제외)/u;

const saysJustIssued = (line: string): boolean => {
  const at = JUST.exec(line);
  return at !== null && !REFUSED_DAY.test(line.slice(at.index + at[0].length));
};
/** 이번 말이 고칠 계산서를 날짜나 "방금 발급한"으로 새로 골랐는가 */
export const picksInvoice = (line: string): boolean => picksByDate(line) || saysJustIssued(line);

/**
 * "11월 5일 거", "지난달 5일 거"처럼 고른 계산서의 작성일이나 그 끝자리("2026-10-05", "-11-05", "-05").
 * 날짜로 고른 말이 아니거나, 그 날짜를 마다했거나("5일 거 말고"), 달과 해를 하나로 못 읽으면 null이고 카드에서 고른다.
 */
export function saidInvoiceDay(line: string, today: string): string | null {
  if (saysJustIssued(line)) return JUST_ISSUED;
  if (!picksByDate(line) || /다음 ?달|내년|(?:지난|저번|이번|다음) ?주/u.test(line)) return null;
  const m = /(?:(\d{1,2}) ?(?:월 ?|[./]))?(?<!\d)(\d{1,2}) ?일/u.exec(line);
  const near = m ?? /오늘|어제/u.exec(line);
  if (!near || REFUSED_DAY.test(line.slice(near.index + near[0].length))) return null;
  const [y, mo] = today.split('-').map(Number) as [number, number];
  if (!m) {
    const d = new Date(`${today}T00:00:00Z`);
    if (near[0] === '어제') d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  }
  const two = (n: number | string) => String(n).padStart(2, '0');
  const day = two(m[2]!);
  const back = /지지난 ?달|저저번 ?달|전전달/u.test(line) ? 2 : /지난 ?달|저번 ?달|전달/u.test(line) ? 1 : /이번 ?달|이달/u.test(line) ? 0 : null;
  const named = /(\d{4}|(?<!\d)\d{2}) ?년/u.exec(line)?.[1];
  const year = named ? Number(named.length === 2 ? `20${named}` : named) : /재작년/u.test(line) ? y - 2 : /작년|지난 ?해/u.test(line) ? y - 1 : /올해|금년/u.test(line) ? y : null;
  if (back !== null) return m[1] || year !== null ? null : `${new Date(Date.UTC(y, mo - 1 - back, 1)).toISOString().slice(0, 7)}-${day}`;
  if (year !== null) return m[1] ? `${year}-${two(m[1])}-${day}` : null;
  return `${m[1] ? `-${two(m[1])}` : ''}-${day}`;
}

/** 거래처를 부르지 않고 날짜만으로 고칠 계산서를 고른 말인가("11월 7일 발급한 계산서 수정해줘"). 그날 끊은 것이 하나면 앱이 그 계산서를 안다 */
export const fixesDay = (line: string, today: string): boolean => fixesIssued(line) && understood(line) && !/\[NAME_\d+\]/.test(line) && saidInvoiceDay(line, today) !== null;

const UNWANTED = /(\[AMT_\d+\])원?(?:짜리)?(?:이|가|은|는)? ?(?:말고|아니|빼고|에서)/gu;
/** 말에 든 금액 가운데 "말고", "아니고", "에서"로 물리친 것을 뺀 것("200원 말고 300원 끊어줘"의 300원) */
export const wantedAmounts = (line: string): string[] => {
  const not = new Set([...line.matchAll(UNWANTED)].map((m) => m[1]!));
  return [...new Set(line.match(/\[AMT_\d+\]/g) ?? [])].filter((tok) => !not.has(tok));
};

/** 말에 든 하나뿐인 금액. 모델이 금액을 빼고 넘겨도 사장님이 말한 금액은 카드에 간다 */
export function onlyAmount(line: string): string | null {
  const own = [...new Set(line.match(/\[AMT_\d+\]/g) ?? [])];
  return own.length === 1 ? own[0]! : null;
}
const understood = (line: string): boolean => {
  const own = onlyAmount(line);
  return own ? amendAmountSaid([line], own).means !== 'unclear' : isNeutral(line);
};

/** 말 전체를 알아들었는가("10원 줄여 줘", "금액 고쳐줘"). 목록에 없는 거래처나 다른 계산서를 부른 말은 아니다 */
export const plainFix = (line: string): boolean => understood(line) && !(onlyAmount(line) && /번째|\d ?월|지난|이번 ?달/u.test(line));

const COUNT = '(?<![\\d가-힣])(\\d{1,2}|두|세|네|다섯|여섯|일곱|여덟|아홉|열) ?(?:개(?!월)|장|건)';
/** 계산서를 센 수만 읽는다("계산서 3장", "다섯 개 취소해 줘"). "사과 10개 취소됐어"의 수는 아니다 */
const MANY = new RegExp(`계산서(?:를|들)? ?${COUNT}|${COUNT}(?:만|을|를)? ?(?:다|모두|전부|좀)? ?취소(?!됐|되|된)`, 'u');
const MANY_WORD = ['두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉', '열'];
/** 여러 장을 취소해 달라는 말이면 그 장 수, "모두"처럼 수가 없으면 0. 아니면 undefined. */
export function saysMany(line: string): number | undefined {
  if (!/취소/u.test(line)) return undefined;
  const n = /중에|중 ?(?:하나|한)|하나만|(?:^|\s)한 ?(?:개|장|건)/u.test(line) ? undefined : MANY.exec(line)?.slice(1).find((x) => x !== undefined);
  if (n !== undefined) return /\d/.test(n) ? (Number(n) > 1 ? Number(n) : undefined) : MANY_WORD.indexOf(n) + 2;
  return /(?:계산서|거|것)(?:들|를|을)? ?(?:모두|전부|싹|다(?= ?취소))/u.test(line) && !/(?:^|\s)(?:이|그|저|방금) ?(?:세금)?(?:계산서|거|것)/u.test(line) ? 0 : undefined;
}

const WHY: ReadonlyArray<[AmendWhat, RegExp]> = [
  ['deal_cancelled', /(?:거래|계약|주문)(?:가|이|은|는|를|을)? ?(?:취소|해제|해지|파기|무산) ?(?:됐|되었|된|돼서|했|한 ?거)|(?:거래|계약|주문)(?:가|이|은|는)? ?(?:깨졌|없던 ?일)/u],
  ['duplicate', /(?:두|2) ?번 ?(?:발급|발행|끊)(?:했|됐|되었|된|한|었|은)|(?:중복|이중)(?:으로)? ?(?:발급|발행|끊)/u],
  ['returned', /반품 ?(?:됐|되었|된|받았|받은|들어왔)|물건(?:을|이)? ?(?:돌려받았|돌아왔)/u],
];
/** 수정 사유를 분명히 말했으면 그 사유. 둘을 말했거나 묻거나 아니라고 한 말이면 undefined이고 카드에서 고른다. */
export function saysWhy(line: string): AmendWhat | undefined {
  const said = /[?？]|아니|아닌|않|말고|지 ?(?:마|말)|빼고|빼면/u.test(line) ? [] : WHY.filter(([, re]) => re.test(line));
  return said.length === 1 ? said[0]![0] : undefined;
}

/** 이미 끊은 계산서를 고치거나 취소해 달라고 시킨 말. 열린 카드가 있어도 계산서 고르기를 다시 연다. 방법을 묻는 말은 아니다. */
export const asksFix = (line: string): boolean => /계산서.*(?:(?:취소|수정|정정) ?(?:해(?!도)|할래|할게|좀|부탁|시켜)|고쳐 ?(?:줘|주)|바꿔 ?(?:줘|주))/u.test(line) && !/[?？]|어떻게|방법/u.test(line) && !asksNew(line);
