import type { Vat } from './tables.ts';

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
const NEW = new RegExp(`^${WHO}(?:(금액|공급가액|합계)(?:을|를|만)? ?)?#원? ?으?로 ?(?:좀 )?(?:바꿔|고쳐|수정해|줄여) ?${ASK}$`, 'u');
const LESS = new RegExp(`^${WHO}#원?(?:만|을)? ?(?:좀 )?(?:(?:줄여|깎아|빼|낮춰|내려) ?${ASK}|(?:덜 ?받|깎|깎아 ?주)${AGREED})$`, 'u');
const MORE = new RegExp(`^${WHO}#원?(?:만|을)? ?(?:좀 )?(?:(?:올려|늘려) ?${ASK}|더 ?받${AGREED})$`, 'u');
const VAT_WORD = /(?:^| |(?<=[\]원]))(?:부가세|세금|vat) ?(포함|별도)(?:해서|이야|이에요|입니다)?(?= |$)/iu;

/** 고칠 계산서를 고르거나 고쳐 달라고만 한 말의 낱말. 앞뒤 말은 이것뿐이어야 한다. */
const NEUTRAL = new RegExp(
  `^(?:${[
    String.raw`\[NAME_\d+\](?:거|건|요)?`, '(?:세금)?계산서(?:를|요)?', String.raw`\d{1,2}월(?:에|달)?`, String.raw`\d{1,2}일(?:에|자|날|거)?`, '오늘', '어제', '이번', '지난', '달', '이번달', '지난달',
    '끊은', '발급한', '거', '건', '그거', '이거', '금액이', '틀렸어요?', '바뀌었어요?', '바뀐', '거야', '잘못', '끊었어요?', '다시', '좀', `(?:고쳐|바꿔|수정해)(?:${ASK})?`, ASK, '수정', '첫', String.raw`(?:첫|두|세|네|\d)?번째(?:거|요)?`, '네', '응', '예', '아',
  ].join('|')})$`,
  'u',
);

const UNCLEAR = { means: 'unclear', vat: null } as const;
const plain = (line: string): string => line.replace(/[\s.!~,]+/g, ' ').trim();
const isNeutral = (line: string): boolean => line.length <= LINE_MAX && plain(line).split(' ').every((w) => w === '' || NEUTRAL.test(w));

function read(line: string, token: string): { means: AmendAmountMeans; vat: Vat | null } {
  if (line.length > LINE_MAX) return UNCLEAR;
  const vatWord = VAT_WORD.exec(plain(line));
  const said = plain(plain(line).replace(VAT_WORD, ' ')).replace(token, '#');
  const vat = vatWord ? (vatWord[1] === '포함' ? 'included' : 'separate') : null;
  if (LESS.test(said)) return { means: 'less', vat };
  if (MORE.test(said)) return { means: 'more', vat };
  const priced = NEW.exec(said);
  if (!priced) return UNCLEAR;
  const by = priced[1] === '합계' ? 'included' : priced[1] === '공급가액' ? 'separate' : null;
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
  const settled = lines.slice(Math.max(0, at - EARLIER)).every((line, i) => i === Math.min(at, EARLIER) || isNeutral(line));
  return { ...(settled ? read(lines[at]!, token) : UNCLEAR), now: at === lines.length - 1 };
}
