import { PICKED } from './rules.ts';

/**
 * 이미 끊은 계산서를 취소하거나 고칠 말인가. 모델이 새 계산서를 만들라고 불러도 이 말이면 수정세금계산서 카드를 연다(같은 금액이 한 장 더 나간다).
 * 이 말들만이다: 취소분, 마이너스(음수, "-300만원"), 수정세금계산서. "반품 들어왔어"처럼 거래를 두고 한 말은 새로 끊을 말과 낱말로 가를 수 없다. 낱말을 늘리지 않는다.
 */
const BILL = '(?:전자 ?)?(?:세금 ?)?계산서';
/** 앞말이 거래처, 금액, 날짜, "지난번"일 때다. "로고 수정 계산서", "예약 취소분"은 아니다 */
const OWN = '(?<=(?:^|\\]|\\]원?(?:짜리|어치|에|에게|한테|에서|가|으?로| ?앞으로)?|\\d ?일(?:자)?|\\d ?월(?:분)?|(?:^| )(?:거|꺼|이번|저번|지난번|지난달|이번 ?달|오늘|빨리|얼른|좀|응|네|그럼)) ?)';
const NOT = '(?!.{0,6}(?:말고|아니))';
const ISSUE = '(?:끊(?:어|자|을)|(?:발급|발행)(?! ?(?:대행|수수료|비용|교육)))';
const AMT = '\\[AMT_\\d+\\]원?(?:으로|어치|짜리)?';
const EXPLICIT = new RegExp(
  [
    `(?:마이너스|음수)(?:로)? ?(?:${AMT} ?)?(?:${BILL}|${ISSUE}|처리)${NOT}`,
    `(?:^|[ \\]])[-−]${AMT}`,
    `(?:${OWN}|계산서 ?)취소분(?= ?(?:${BILL}|${ISSUE}|\\[AMT|$))`,
    `(?:${OWN}수정 ?|수정)(?:전자 ?)?(?:세금 ?)?계산서(?:를|로)?(?= ?(?:$|[.!~]|\\[|하나|한 ?장|좀|빨리|얼른|다시|해|부탁|요|${ISSUE}))${NOT}`,
  ].join('|'),
  'u',
);
/** 결제나 영수증을 취소했다는 말. 계산서로 바꿔 끊어 달라는 말이라, 고치는 말을 찾기 전에 뺀다 */
const PAYMENT = /(?:카드|영수증|결제|승인|입금|이체)(?:로)?(?: ?(?:결제|매출|승인|(?:결제한|끊은|받은|발행한|발급한|긁은) ?[거걸것건]))?(?:을|를|은|는|이|가)? ?(?:다 ?|좀 ?|전부 ?)?(?:취소|환불|반품|정정)[가-힣]*/gu;
export const aboutBills = (line: string): string => line.split(PICKED)[0]!.replace(PAYMENT, ' ');

/** 이미 끊은 계산서를 취소하거나 고칠 말이 들어 있는가. 끊어 달라고 끝나도 새 발급이 아니다 */
export const saysCorrection = (line: string): boolean => EXPLICIT.test(aboutBills(line));

/** 벌써 두 장이 나갔다는 말("두번 발행했어", "똑같은 거 두 장 나갔어"). 두 장 만들어 달라는 말이 아니다 */
const DOUBLED = /(?:두|세|2|3) ?(?:번|장|건|개)(?:이나|씩)? ?(?:잘못 ?)?(?:나갔|나간|갔|들어갔|끊었|끊긴|끊겼|끊은|됐|됬|(?:발급|발행) ?(?:했|한|됐|됬|된))/u;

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
  asked: boolean;
  /** 취소할지 새로 끊을지 물어 답을 들은 자리(없으면 -1). 그 앞의 말로는 다시 묻지 않는다 */
  settledAt: number;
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
function behind({ lines, cardAt, asked }: OwnerTalk, who: string | null): string[] {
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

/** 취소나 고침일 수도 있는 말. 새로 끊을 일에도 쓰는 말이라 이 말로 카드를 바꾸지 않고, 그 거래처에 살아 있는 계산서가 있을 때 한 번 묻기만 한다 */
const MAYBE = /취소|반품|환불|반송|반납|무르|물러|돌려 ?(?:받|줬|주)|돌아왔|캔슬|파기|파토|깨졌|해지|해제|무효|없던|없었던|없애|감액|마이너스|음수|수정|정정|고[쳐치]|바[꿔꾸]|틀[렸려린]|잘못|(?<!어)달라(?!고)|아니라|중복|이중|재 ?(?:발행|발급)|다시/u;
export function mayCancel(talk: OwnerTalk, who: string | null): boolean {
  const from = talk.settledAt + 1;
  const rest = { ...talk, lines: talk.lines.slice(from), cardAt: talk.cardAt - from };
  return rest.lines.length > 0 && [...behind(rest, who), ...sinceCard(rest, who)].some((line) => MAYBE.test(line) || DOUBLED.test(line));
}

/** 마지막 카드나 물음 뒤로 이 거래처를 두고 한 말. "반품됐어" 다음에 "300만원 계산서 끊어줘"라고 따로 말한 것도 본다 */
function sinceCard({ lines, cardAt }: OwnerTalk, who: string | null): string[] {
  if (NEW_ONE.test(lines.at(-1)!)) return [];
  const near = lines.slice(Math.max(cardAt + 1, lines.length - 1 - LOOK_BACK));
  const other = near.findLastIndex((line) => THANKS.test(line) || (NAME.test(line) && who !== null && !line.includes(who)));
  return near.slice(other + 1).map((line) => ownPart(line, who));
}
