import { PICKED } from './rules.ts';

/**
 * 이미 끊은 계산서를 취소하거나 고칠 말인가. 모델이 새 계산서를 만들라고 불러도 이 말이면 수정세금계산서 카드를 연다(같은 금액이 한 장 더 나간다).
 * 이 말들만이다: 취소분, 마이너스(음수, "-300만원"), 수정세금계산서. "반품 들어왔어"처럼 거래를 두고 한 말은 새로 끊을 말과 낱말로 가를 수 없다. 낱말을 늘리지 않는다.
 */
const BILL = '(?:전자 ?)?(?:세금 ?)?계산서';
/** 앞말이 거래처, 금액, 날짜, "지난번"일 때다. "로고 수정 계산서", "예약 취소분"은 아니다 */
const OWN = '(?<=(?:^|\\]|\\]원?(?:짜리|어치|에|에게|한테|에서|가|으?로| ?앞으로)?|\\d ?일(?:자)?|\\d ?월(?:분)?|(?:^| )(?:거|꺼|이번|저번|지난번|지난달|이번 ?달|오늘|빨리|얼른|좀|응|네|그럼)) ?)';
const NOT = '(?!.{0,6}(?:말고|아니))';
const ISSUE = '(?:끊(?:어(?! ?준)|자|을)|(?:발급|발행)(?! ?(?:대행|수수료|비용|교육|해 ?준)))';
const AMT = '\\[AMT_\\d+\\]원?(?:으로|어치|짜리)?';
const EXPLICIT = new RegExp(
  [
    `(?:마이너스|음수)(?:로)? ?(?:${AMT} ?)?(?:${BILL}(?!는|은)|${ISSUE}|처리(?! ?(?:다|는)? ?(?:했|됐|끝)))${NOT}`,
    `(?:^|[ \\]])[-−]${AMT}`,
    `(?:${OWN}|계산서 ?)취소분(?= ?(?:${BILL}(?!는|은)|${ISSUE}|\\[AMT|$))`,
    `(?:${OWN}수정 ?|수정)(?:전자 ?)?(?:세금 ?)?계산서(?:를|로)?(?= ?(?:$|[.!~]|\\[|하나|한 ?장|좀|빨리|얼른|다시|해|부탁|요|${ISSUE}))${NOT}`,
  ].join('|'),
  'u',
);
/** 결제나 영수증을 취소했다는 말. 계산서로 바꿔 끊어 달라는 말이라, 고치는 말을 찾기 전에 뺀다 */
const PAYMENT = /(?:카드|영수증|결제|승인|입금|이체)(?:로)?(?: ?(?:결제|매출|승인|(?:결제한|끊은|받은|발행한|발급한|긁은) ?[거걸것건]))?(?:을|를|은|는|이|가)? ?(?:다 ?|좀 ?|전부 ?)?(?:취소|환불|반품|정정)[가-힣]*/gu;
/** 새로 끊지 말라는 말 */
const NOT_NEW = /(?:새로|새 ?계산서|신규)[가-힣 ]{0,8}말고/gu;
export const aboutBills = (line: string): string => line.split(PICKED)[0]!.replace(PAYMENT, ' ').replace(NOT_NEW, ' ');

/** 이미 끊은 계산서를 취소하거나 고칠 말이 들어 있는가. 끊어 달라고 끝나도 새 발급이 아니다 */
export const saysCorrection = (line: string): boolean => EXPLICIT.test(aboutBills(line));

/** 벌써 두 장이 나갔다는 말("두번 발행했어", "똑같은 거 두 장 나갔어"). 두 장 만들어 달라는 말이 아니다 */
const DOUBLED = /(?:두|세|2|3) ?(?:번|장|건|개)(?:이나|씩)? ?(?:잘못 ?)?(?:나갔|나간|갔|들어갔|끊었|끊긴|끊겼|끊은|됐|됬|(?:발급|발행) ?(?:했|한|됐|됬|된))/u;

/** "두 장짜리 전단"은 물건을 말한 것이지 계산서 두 장이 아니다 */
export const saysSheets = (line: string): boolean => /(?:[두세네]|다섯|\d+) ?[장건번개] ?짜리/u.test(line) && !/(?:[두세네]|\d+) ?[장건번] ?(?!짜리)(?:씩|으로|로|끊|발급|발행|만들|해)/u.test(line);

const NEW_ONE = /새로|신규|새 ?계산서|따로|(?:하나|한 ?[번건개장]) ?더/u;
const UNDONE = /(?:취소|정정|반품|환불)(?:하고|해|했|됐|돼|된|한 |시[키켜])/u;
const AMOUNT = /\[AMT_\d+\]/gu;
const NAME = /\[NAME_\d+\]/u;
/** 거래처만 다시 부른 말. 새 이야기가 아니라 앞의 말에 답한 것이다 */
export const ONLY_NAME = /^\s*\[NAME_\d+\](?: ?(?:이요|요|이야|야|거|꺼))?[\s.!]*$/u;
const BILLS = /끊|계산서|발급|발행|만들|처럼|똑같|같은/u;
/** 앞의 일과 다른 일이라는 말 */
const OTHER_JOB = /처럼|똑같|같은|말고|아니|이번 ?달|이번엔|원래대로/u;
const THANKS = /고마|감사|수고|완료/u;
const LOOK_BACK = 4;

/** lines는 사장님이 한 말들(가린 글, 끝이 지금 한 말), cardAt은 앱이 세금계산서 카드나 취소할지 묻는 말로 답한 마지막 말의 자리(없으면 -1), asked는 앱이 막 빈 칸을 물었는지다. */
export interface OwnerTalk {
  lines: readonly string[];
  cardAt: number;
  /** 새 계산서 카드로 답한 마지막 말의 자리(없으면 -1). 고치는 카드나 물음만 있었으면 취소할지 새로 끊을지 아직 모른다 */
  newAt: number;
  asked: boolean;
  /** 취소할지 새로 끊을지 물어 답을 들은 자리(없으면 -1). 그 앞의 말로는 다시 묻지 않는다 */
  settledAt: number;
  /** 그 답이 취소하기였는가. 뒤이은 "응"이 새 카드가 되지 않게 그 자리를 취소할 말로 읽는다. 뒤에 금액을 말했으면 새 일이다 */
  cancelled: boolean;
}

const amountsIn = (line: string): string[] => line.match(AMOUNT) ?? [];

/** 한 말에 거래처가 여럿이면 이 거래처를 부른 데부터 다음 거래처 앞까지다. 다른 거래처만 부른 말이면 비운다 */
function ownPart(line: string, who: string | null): string {
  const said = aboutBills(line);
  const names = [...said.matchAll(/\[NAME_\d+\]/gu)];
  if (who === null || !names.length || (new Set(names.map((m) => m[0])).size === 1 && names[0]![0] === who)) return said;
  return names.map((m, i) => (m[0] === who ? said.slice(i ? m.index : 0, names[i + 1]?.index) : '')).join(' ').trim();
}

/**
 * 지금 만들 카드가 어느 말에서 나왔는지 거슬러 본다. "A상사", "300만원"처럼 거래처나 빈 칸만 답한 말이면 그 앞의 말까지다.
 * 카드로 답한 일은 끝난 일이라, 그 뒤에 새 일감이나 다른 금액을 말했으면 넘어가지 않는다. who는 모델이 넘긴 거래처 토큰이다.
 */
function behind({ lines: heard, cardAt, asked, settledAt, cancelled }: OwnerTalk, who: string | null): string[] {
  const lines = cancelled && !heard.slice(settledAt + 1).some((line) => amountsIn(line).length) ? heard.map((line, i) => (i === settledAt && i < heard.length - 1 ? '마이너스 계산서' : line)) : heard;
  const said = lines.map(aboutBills);
  const now = said.at(-1)!;
  if (NEW_ONE.test(now) && !UNDONE.test(now)) return [];
  const out: string[] = [];
  for (let i = said.length - 1; i >= 0 && out.length <= LOOK_BACK; i--) {
    const line = said[i]!;
    const later = said.slice(i + 1);
    if (later.length && THANKS.test(line)) break;
    if (i <= cardAt && later.length) {
      const amounts = later.flatMap(amountsIn);
      if (later.some((x) => OTHER_JOB.test(x) || (NAME.test(x) && !ONLY_NAME.test(x))) || (amounts.length && amountsIn(line).some((t) => !amounts.includes(t)))) break;
    }
    out.push(ownPart(lines[i]!, who));
    const amount = amountsIn(line).length > 0;
    const answers = !later.length && asked && !(amount && BILLS.test(line));
    if ((BILLS.test(line) || (amount && NAME.test(line))) && !answers) break;
  }
  return out;
}

export const cancelsIssued = (talk: OwnerTalk, who: string | null): boolean => behind(talk, who).some((line) => EXPLICIT.test(line));
/** 벌써 두 장이 나갔다고 한 말에서 나온 카드인가. 모델이 두 장을 부르더라도 새 카드는 한 장까지다 */
export const saysDoubled = (talk: OwnerTalk): boolean => behind(talk, null).some((line) => DOUBLED.test(line));

/** 거래를 되돌리는 말. 새로 끊을 일에도 쓰는 말이라 카드를 바꾸지 않고, 그 거래처에 살아 있는 계산서가 있을 때 한 번 묻기만 한다 */
const UNDOES = /취소|반품|환불|반송|반납|무르|물러|돌려 ?(?:받|줬|주)|되돌[려리]|돌아왔|캔슬|(?<!(?:문서|서류) ?)파기|파토|깨졌|철회|엎어졌|해지|해제|무효|없던|없었던|없애|감액|마이너스|음수|중복|이중|재 ?(?:발행|발급)/u;
/** 고치는 말은 작업에도 쓴다("홈페이지 수정"). 계산서나 그 금액, 끊은 일에 붙었을 때만 묻고, 아니면 말한 금액이 옛 계산서와 같을 때만 묻는다 */
const FIX = '(?:수정(?! ?(?:비|료|작업))|정정|고[쳐치]|바[꿔꾸]|틀[렸려린]|잘못|(?<!어)달라(?!고)|아니라|다시|삭제|지[워우]|회수)';
const FIXES = new RegExp(FIX, 'u');
const FIXES_BILL = new RegExp(
  [
    `(?:계산서|금액|공급가액?|단가|수량|가격|부가세|작성일|날짜|품목|상호|사업자 ?번호|거래처)(?:를|을|가|이|는|은|도|로)? ?.{0,8}${FIX}`,
    `(?:수정|정정|고쳐|바꿔|취소)(?:해)?서? ?(?:${AMT} ?)?(?:다시 ?)?(?:끊|발급|발행)`,
    '(?:잘못|다시) ?(?:끊|발급|발행|나갔|나간|보냈|보낸 ?(?:거|건|(?:세금 ?)?계산서))',
    '(?:잘못된|틀린|고칠|바꿀) ?(?:세금 ?)?계산서',
    '\\[AMT_\\d+\\]원?(?:이|가|짜리|으?로)? ?(?:아니라|틀렸|틀려|잘못|고쳐|바꿔|(?:수정|정정)(?:[하해]|[\\s.!~]*$))',
  ].join('|'),
  'u',
);

const ORDERS_NEW = /새로|신규|새 ?계산서|따로|(?:하나|한 ?[번건개장]) ?더 ?(?:끊어(?! ?졌)|끊자|(?:발급|발행) ?(?:해(?!졌|버렸)|하자|부탁)|만들어|해 ?(?:줘|주세요))/u;
/** "글자 수정"처럼 작업에도 쓰는 고치는 말 */
const JOB_FIX = /수정|정정|고[쳐치친]|바[꿔꾸뀐]/u;

/**
 * 그 거래처에 살아 있는 계산서가 있으면 물을 말인가(any). 고치는 말뿐이면 금액이 같은 계산서가 있을 때만이다(same).
 * heardFix는 모델이 이 거래처의 고치는 카드를 불렀는지다. 우리가 모르는 취소할 말("폐기해줘")일 수 있어, 새로 끊으라거나 취소가 아니라고 하지 않았으면 묻는다.
 */
export function mayCancel(talk: OwnerTalk, who: string | null, heardFix: boolean): 'any' | 'same' | null {
  const from = talk.settledAt + 1;
  const rest = { ...talk, lines: talk.lines.slice(from), cardAt: talk.cardAt - from, newAt: talk.newAt - from, cancelled: false };
  if (!rest.lines.length) return null;
  const heard = [...behind(rest, who), ...sinceCard(rest, who)];
  const said = heard.map(stillOpen);
  if (said.some(undoesBill)) return 'any';
  if (heardFix && !ORDERS_NEW.test(aboutBills(rest.lines.at(-1)!)) && !said.some((line, i) => line !== heard[i] || JOB_FIX.test(line))) return 'any';
  return said.some((line) => FIXES.test(line)) ? 'same' : null;
}

/** 취소나 수정이 아니라고 한 말, 벌써 했다는 말, 고맙다는 말은 지금 취소할 말이 아니다("취소 말고", "저번 계산서 취소했으니까", "날짜 고쳐줘서 고마워") */
const SAID_NOT = /(?:취소|반품|환불|마이너스|음수|수정|정정)(?:하지|하는|한|할)? ?(?:거|게|건|분|계산서)? ?(?:말고|마시고|아니고|아니라)/gu;
const SAID_DONE = /계산서(?:는|은|를|도)? ?(?:벌써 ?|이미 ?|다 ?)?(?:취소|수정|정정)(?:(?:했|됐)(?:으니까?|고)|했어서|돼서)/gu;
const SAID_THANKS = /[가-힣]+ ?(?:줘서|주셔서) ?(?:고마|감사)[가-힣]*/gu;
const stillOpen = (line: string): string => line.replace(SAID_NOT, ' ').replace(SAID_DONE, ' ').replace(SAID_THANKS, ' ');

/** 거래를 되돌리거나 계산서를 고치는 말. "배너 수정"처럼 작업을 말한 것은 아니다 */
const undoesBill = (line: string): boolean => UNDOES.test(line) || DOUBLED.test(line) || FIXES_BILL.test(line);
export const undoes = (line: string): boolean => undoesBill(stillOpen(aboutBills(line)));


/** 마지막 카드나 물음 뒤로 이 거래처를 두고 한 말. "반품됐어" 다음에 "300만원 계산서 끊어줘"라고 따로 말한 것도 본다. "그럼 계산서 끊어줘"처럼 거래처도 금액도 없는 말은 카드나 물음으로 답한 일까지, 금액만 답한 말은 고치는 카드와 답을 못 들은 물음까지 거슬러 본다 */
function sinceCard({ lines, cardAt, newAt }: OwnerTalk, who: string | null): string[] {
  if (NEW_ONE.test(aboutBills(lines.at(-1)!))) return [];
  const now = lines.at(-1)!;
  const start = NAME.test(now) ? cardAt + 1 : amountsIn(now).length ? newAt + 1 : 0;
  const near = lines.slice(Math.max(start, lines.length - 1 - LOOK_BACK));
  const other = near.findLastIndex((line) => THANKS.test(line) || (NAME.test(line) && who !== null && !line.includes(who)));
  return near.slice(other + 1).map((line) => ownPart(line, who));
}
