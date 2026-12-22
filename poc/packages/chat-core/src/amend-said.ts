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
  /** 같이 말한 지금 금액의 토큰("300만원에서 10만원 빼 줘"의 300만원). 고른 계산서의 금액과 다르면 채우지 않는다. */
  was: string | null;
  /** 지금 한 말에 든 금액인가. 앞서 한 말의 금액을 모델이 다시 넘긴 것이면 false */
  now: boolean;
}

/**
 * 금액을 말한 줄이 아래 문형 하나에 남김없이 맞고 바로 앞뒤 말도 아는 말뿐일 때만 뜻을 정한다. 모르는 낱말이 하나라도 있으면
 * ("배송비를", "마이너스", "할인 전") unclear다. 못 알아들은 말이 있다고 낱말을 늘리지 말고, 늘릴 때는 어느 자리에 와도 금액의 뜻이 그대로인지 본다.
 * 문형에서 #은 읽을 금액, $는 같이 말한 다른 금액, @는 "부가세 포함으로"의 "으로"다.
 * 되풀이하는 낱말은 한 글을 두 가지로 자를 수 없게 쓴다("6월 3일"이 한 낱말이면서 두 낱말이면 긴 줄에서 앱이 멈춘다).
 */
const any = (...of: readonly string[]): string => `(?:${of.join('|')})`;
const words = (...of: readonly string[]): string => `(?:${any(...of)}(?=[\\s.,!~\\[#$]|$)|[\\s.,!~])*`;

const PAST = '(?:어|어요|다|네|네요|습니다|음)';
const ASK = any('줘(?:요|라)?', '줧', '주세요', '주십시오', '주라', '줄래(?:요)?', '달래(?:요)?', '달라고\\s?(?:해|했어)(?:요)?', '야\\s?(?:해|돼|겠어)(?:요)?', `주기로\\s?했${PAST}`);
const BILL = '(?:세금\\s?)?계산서';
const DAY = any('오늘', '어제', '그제', '(?:이번|지난|저번)\\s?(?:달|주)', '\\d{1,2}월(?:\\s?\\d{1,2}일|(?!\\s?\\d{1,2}일))', '\\d{1,2}일');
const ISSUED = any('발급한', '발행한', '끊은');
const ISSUED_ONE = `${ISSUED}\\s?${any('거', '것', '건', BILL)}`;
const CORRECT = `(?:다시\\s?)?${any('고쳐', '바꿔', '수정(?:해|\\s?발급해|\\s?발행해)?', '정정(?:해|\\s?발급해|\\s?발행해)?')}`;

const FILLER = ['아', '어', '음', '네', '예', '응', '저기', '그럼', '그냥', '좀', '요', '부탁해(?:요)?', '부탁드려요', '부탁드립니다', '[ㅋㅎㅠㅜ^]+'];
const WHICH = ['(?:아까\\s?)?(?:그거|그건|이거|이건)(?:\\s?맞는데)?', `\\[NAME_\\d+\\](?:에서|에게|한테|에|가|이|은|는|\\s?거|\\s?건)?`, `(?:${any('이번', '그', '이', '저')}\\s?)?${BILL}(?:에서|를|을|가|에|는|은)?`, `${ISSUED_ONE}(?:에서|를|을|은|는)?`, `${DAY}(?:에|자|날)?`];
const WRONG = [
  `금액[이은]?\\s?${any(`틀렸${PAST}`, `틀리게\\s?나갔${PAST}`, `잘못\\s?됐${PAST}`, `바뀌었${PAST}`, '바뀐\\s?거야')}`,
  `(?:금액[이은을]?\\s?)?잘못\\s?(?:끊었|적었|썼|나갔|발급했|들어갔)${PAST}`,
];
const before = words(...FILLER, ...WHICH, ...WRONG, '@');
const filler = words(...FILLER);
const after = words(...FILLER, ...WRONG);

const PRICE = '(?:금액|공급가액|공급가|합계|총액)(?:만|은|을|를)?\\s?';
const TO = '원?\\s?(?:으로|로)';
const IS = any('이야', '야', '이에요', '예요', '입니다', '이요', '요');
const WENT_OUT = `(?:${BILL}[를가]?\\s?)?(?:잘못\\s?)?(?:끊었|발급했|발행했|나갔|적었|썼)`;
const NOT_THAT = `\\$원?\\s?${any('이\\s?아니라', '이\\s?아니고', '아니라', '아니고', '말고')}\\s?`;
const FORMER = `\\$원?\\s?${any('을', '를', '에서', `(?:짜리\\s?)?${BILL}(?:를|에서)?`, '짜리(?:를|에서)?', `(?:으로|로)\\s?${ISSUED_ONE}(?:를|을)?`, `(?:으로|로)\\s?${WENT_OUT}는데`)}\\s?`;
const PUT = any(CORRECT, '(?:다시\\s?)?(?:끊어|발급해|발행해|해)');
const NEW_SAID = [
  `(?:${NOT_THAT}|${before}${FORMER})?${before}(?:${PRICE})?#${TO}(?:\\s?${PUT}\\s?${ASK}${after}|(?:\\s?${CORRECT})?${filler})`,
  `(?:${before}${FORMER})?${before}(?:${PRICE})?#${TO}\\s?${any('줄여', '낮춰', '내려', '올려', '늘려')}\\s?${ASK}${after}`,
  `${before}(?:${PRICE})?#원?\\s?@\\s?${CORRECT}\\s?${ASK}${after}`,
  `${before}${PRICE}#원?(?:${IS})?${filler}`,
  `${NOT_THAT}#원?(?:${IS})?${filler}`,
  `(?:원래\\s?)?#원?\\s?인데\\s?\\$${TO}\\s?${WENT_OUT}${PAST}${filler}`,
];

const AMOUNT = `(?:${before}${FORMER})?${before}#원?(?:어치|만큼|만|을|를)?${words('더', '좀', '조금', '정도', '물건', `${BILL}에서`)}`;
const AGREED = `기로\\s?했${PAST}`;
const LESS_SAID = [
  `${AMOUNT}${any('깎아', '줄여', '낮춰', '내려', '빼', '할인해', '차감해', '감액해', '환불해')}(?:\\s?${ASK}${after}|${filler})`,
  `${AMOUNT}${any('깎', '줄이', '낮추', '내리', '빼', '할인하', '차감하', '감액하', '환불하', '돌려주', '덜\\s?받')}${AGREED}${after}`,
  `${AMOUNT}${any('할인해\\s?줬', '환불해\\s?줬', '깎아\\s?줬', '돌려\\s?줬', '덜\\s?받았', '반품\\s?(?:들어왔|왔|됐|받았)')}${PAST}${filler}`,
  `${before}#원?어치\\s?${any('반품', '취소')}(?:해\\s?${ASK}|${filler})`,
  `${before}${any('할인', '반품', '환불')}\\s?#원?(?:${IS})?${filler}`,
  `${before}#원?\\s?${any('할인', '반품', '환불')}${filler}`,
];
const MORE_SAID = [
  `${AMOUNT}${any('올려', '늘려', '더해', '추가해', '인상해', '증액해')}(?:\\s?${ASK}${after}|${filler})`,
  `${AMOUNT}${any('올리', '늘리', '더하', '추가하', '인상하', '증액하', '더\\s?받')}${AGREED}${after}`,
];

/** 붙여 넣은 긴 글은 문형에 대보지 않는다. */
const LINE_MAX = 200;
const whole = (of: readonly string[]): { test(said: string): boolean } => {
  const re = new RegExp(`^${any(...of)}$`, 'u');
  return { test: (said) => said.length <= LINE_MAX && re.test(said) };
};
const NEW = whole(NEW_SAID);
const LESS = whole(LESS_SAID);
const MORE = whole(MORE_SAID);
/** 고칠 계산서를 고르거나 고쳐 달라고만 한 말. 뒤따르는 금액의 뜻을 바꾸지 않는다. */
const NEUTRAL = whole([
  words(...FILLER, ...WHICH, ...WRONG, `(?:금액[을만]?\\s?)?${CORRECT}\\s?${ASK}`, `(?:작성일|날짜)(?:은|는|를|을)?\\s?${DAY}(?:로|으로)?(?:\\s?해\\s?${ASK})?`, `${any('첫', '두', '세', '네', '다섯', '\\d')}\\s?번째(?:\\s?거)?`),
]);
const CANCELLED = whole([`${words(...FILLER, ...WHICH)}취소(?:해\\s?${ASK})?${filler}`]);
const NAMES_ONE = new RegExp(`\\[NAME_\\d+\\]|${BILL}`, 'u');
/** "A상사가 10만원 깎아 줬어"처럼 거래처가 한 일은 누구 돈이 줄었는지 알 수 없다. 해 달라고 한 말만 읽는다. */
const THEY_DID = /\[NAME_\d+\]\s?[가이]\s(?!.*달[래라])/u;
/** 앞서 줄이고 늘리는 이야기를 했으면 뒤의 "20만원으로"가 새 금액인지 그 차이를 고친 말인지 알 수 없다. */
const ABOUT_DIFFERENCE = /깎|할인|줄[여이일였인]|낮|내[려리린렸]|빼|뺀|뺐|빠|차감|감액|덜|더|반품|돌려|환불|환입|올[려리린렸]|늘|추가|인상|증액|마이너스|차액|차이|에누리|디씨|dc|적게|많이|일부/iu;
const EARLIER = 6;

const VAT_WORD = /\(?(?:부가세|세금|vat)[는를은]?\s?(?:포함|별도|빼고)(?:해서|해|한|된|이야|이에요|입니다|이요)?\)?(으로|로)?(?=[\s.,!~]|$)/giu;
const spoken = (line: string, token: string | null): string =>
  line
    .replace(VAT_WORD, (_, to?: string) => (to ? '@' : ''))
    .replace(/\[AMT_\d+\]/g, (t) => (t === token ? '#' : '$'))
    .replace(/\s+/g, ' ')
    .trim();

/** 앞서 한 말이 금액의 뜻을 바꾸지 않는가. 고칠 계산서를 말한 줄까지, 그리고 그 바로 앞줄까지 아는 말뿐이어야 한다. */
function settledBefore(lines: readonly string[], at: number): boolean {
  const onlyPrice = /금액만\s?\[AMT_/u.test(lines[at]!);
  const from = lines.findLastIndex((line, i) => i <= at && NAMES_ONE.test(line));
  return lines.slice(Math.max(0, from - 1), at).every((line) => {
    const past = spoken(line, null);
    return NEUTRAL.test(past) || (onlyPrice && CANCELLED.test(past));
  });
}

function meansOf(lines: readonly string[], at: number, token: string): AmendAmountMeans {
  const said = spoken(lines[at]!, token);
  if (THEY_DID.test(said) || !settledBefore(lines, at) || !lines.slice(at + 1).every((line) => NEUTRAL.test(spoken(line, null)))) return 'unclear';
  if (LESS.test(said)) return 'less';
  if (MORE.test(said)) return 'more';
  return NEW.test(said) && !lines.slice(Math.max(0, at - EARLIER), at).some((line) => ABOUT_DIFFERENCE.test(line)) ? 'new' : 'unclear';
}

function vatOf(lines: readonly string[], token: string): Vat | null {
  for (const line of [...lines].reverse()) {
    const included = /(?:부가세|세금|vat)[는를은]?\s?포함/iu.test(line) || new RegExp(String.raw`(?:합계|총액)[은을를만]?\s?\[${token.slice(1, -1)}\]`, 'u').test(line);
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
 * token이 null이면 사장님이 말하지 않은 금액(장부에서 가져온 값)이다.
 */
export function amendAmountSaid(lines: readonly string[], token: string | null): AmendAmountSaid {
  const at = token === null ? -1 : lines.findLastIndex((line) => line.includes(token));
  if (token === null || at < 0) return { means: 'unclear', vat: null, was: null, now: false };
  return {
    means: meansOf(lines, at, token),
    vat: vatOf(lines.slice(at), token),
    was: lines[at]!.match(/\[AMT_\d+\]/g)!.find((t) => t !== token) ?? null,
    now: at === lines.length - 1,
  };
}
