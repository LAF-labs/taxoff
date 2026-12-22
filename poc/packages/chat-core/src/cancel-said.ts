import { PICKED } from './rules.ts';

/**
 * 이미 끊은 계산서를 취소하거나 고칠 말인가. 모델이 새 계산서를 만들라고 불러도 이런 말이면 새 카드를 만들지 않는다(같은 금액이 한 장 더 나간다).
 * 고치는 말이 그 계산서에 붙었을 때만이다. 결제, 영수증, 견적서, 작업을 취소하거나 고쳤다는 말과 "취소 수수료", "디자인 수정비"는 새로 끊을 일이다.
 * 어느 쪽인지 말로 알 수 없으면 이미 끊은 계산서와 금액이 같을 때만 고치는 일로 본다(cancelAmounts).
 */
const WORK = '(?! ?(?:비|료|작업|건|수수료|위약금|배송|택배|운송|대행|공사|없|안 |준|드린|단|된 ?(?!거|건|것|계산서)[가-힣]))';
const BILL = '(?:전자 ?)?(?:세금 ?)?계산서';
const JOSA = '(?:을|를|은|는|이|가)? ?(?:다 ?|좀 ?|전부 ?)?';
/** 앞말이 거래처, 금액, 날짜, "지난번"일 때다. "로고 수정 계산서", "병원 취소 계산서"는 아니다 */
const OWN = '(?<=(?:^|\\]|\\]원?(?:짜리|어치|에|에게|한테|으?로| ?앞으로)?|\\d ?일(?:자)?|\\d ?월(?:분)?|(?:^| )(?:거|꺼|이번|저번|지난번|지난달|이번 ?달|오늘|빨리|얼른|좀|응|네|그럼)) ?)';
/** 거래가 없던 일이 됐다는 말. 뒤에 "수수료", "상담", "몰딩"처럼 다른 일감이 오면 아니다 */
const TAKE_BACK = '(?:(?:취소|반품|환불|해제|해지|파기|무효|캔슬|철회|반송|반납|중복|이중|마이너스|음수)(?= ?(?:$|[.!,]|됐|돼|되|했(?!던|다가)|해|하|할|한 ?[거걸것건]|한다|된 ?[거걸것건]|분|이야|으?로|발|받(?!은 ?(?![거걸것건]))|들어[왔와온]|시[켜키]|처리(?!비)|계산서|세금 ?계산서|\\[AMT|끊))|돌려 ?(?:받|줬|주|드)|다시 ?가져[가갔](?!지)|깨졌|파토|없던|없애 ?(?:줘|주|달)|두 ?장(?= ?(?:끊|나[갔간왔]|발)))';
const NOT = '(?!.{0,6}(?:말고|아니))';
const FINISHED = '(?! ?(?:처리 ?|다 ?)?(?:했|됐|된|한|끝|완료))';
const EXPLICIT = new RegExp(`마이너스(?=(?:으?로)? ?(?:${BILL}|끊|발급|발행))${NOT}|${OWN}(?:수정|정정|취소|반품|환불|해제)분${WORK}|${OWN}(?:수정|정정|취소|반품|환불|해제)(?:로)? ?(?:${BILL}|발급|발행|끊)${NOT}|(?:수정|정정)(?:전자)?세금계산서${NOT}|\\]원?으?로 ?재(?:발행|발급) ?(?:해|부탁)`, 'u');
/** 값만 고치는 말. 아직 안 끊은 카드가 열려 있으면 그 카드 이야기일 수 있다 */
const EDITS = new RegExp(`(?:(?:${OWN}|계산서 ?)(?:금액|공급가액?|세액|작성일|날짜)|\\[AMT_\\d+\\]원?(?:으로|로| ?(?:빼|더하|더해|깎아|줄여|올려|내려)[고서]?))${JOSA}(?:고[쳐치]|바[꿔꾸]|틀[렸려]|잘못|(?:수정|정정|취소) ?(?:해|하|한|할|했|된|됐|돼))|계산서 ?금액${JOSA}(?:다르|달라)(?!고)`, 'u');
const CANCELS = new RegExp(
  [
    `(?:계산서|끊은 ?[거걸것건]|끊었던 ?[거걸것건]|발급한 ?[거걸것건])${JOSA}(?:수정|정정|취소|반품|환불|해제|고[쳐치]|바[꿔꾸]|틀[렸려린])${WORK}${FINISHED}${NOT}`,
    `(?:${OWN}|계산서${JOSA})(?:취소|정정|반품|환불)(?:하고|해 ?주고|해서|한 ?다음|한 ?뒤|시키고)(?=.*(?:(?:다시|새로) ?(?:끊|발급|발행)|\\]원?(?:으로|로) ?(?:다시 ?|새로 ?)?(?:끊|발급|발행)))`,
    `(?:${OWN}|(?:물건|일부|전부|전액) ?)(?:반품|환불) ?(?:됐|돼|들어[왔와온]|받았|받아|했(?!던|다가)|해 ?줬|해 ?주)(?!.*[가-힣](?:비|료|값|금) ?\\[AMT)`,
    '반품 ?\\[AMT_\\d+\\]원?(?:어치)? ?(?:계산서|끊|발급|발행)', '잘못 ?(?:끊|발급|발행)', '계산서[^끊]{0,8}잘못', '두 ?번 ?(?:끊었|끊긴|끊겼|끊은|발급(?=[했됐된])|발행(?=[했됐된]))',
    '\\]원?인데 \\[AMT_\\d+\\]원?으?로 ?(?:잘못 ?)?(?:끊었|발급했|발행했)',
  ].join('|'),
  'u',
);
/** 결제나 영수증을 취소했다는 말. 계산서로 바꿔 끊어 달라는 말이라, 고치는 말을 찾기 전에 뺀다 */
const PAYMENT = /(?:카드|영수증|결제|승인|입금|이체)(?:로)?(?: ?(?:결제|매출|승인|(?:결제한|끊은|받은|발행한|발급한|긁은) ?[거걸것건]))?(?:을|를|은|는|이|가)? ?(?:다 ?|좀 ?|전부 ?)?(?:취소|환불|반품|정정)[가-힣]*/gu;
export const aboutBills = (line: string): string => line.split(PICKED)[0]!.replace(PAYMENT, ' ');

/** 이미 끊은 계산서를 취소하거나 고칠 말이 들어 있는가. 끊어 달라고 끝나도 새 발급이 아니다 */
export const saysCorrection = (line: string): boolean => [EXPLICIT, CANCELS, EDITS].some((x) => x.test(aboutBills(line)));

const TAKES = new RegExp(`${TAKE_BACK}|\\]원?(?:이|은)? ?아니라`, 'u');
const TAKEN_BEFORE = new RegExp(`(\\[AMT_\\d+\\])원?(?:(?:짜리|어치)?(?:를|을)? ?(?=${TAKE_BACK})|(?:이|은)? ?(?=아니라))`, 'gu');
const NEW_ONE = /새로|신규|새 ?계산서|따로|(?:하나|한 ?[번건개장]) ?더/u;
const UNDONE = /(?:취소|정정|반품|환불)(?:하고|해|했|됐|돼|된|한 |시[키켜])/u;
const AMOUNT = /\[AMT_\d+\]/gu;
const NAME = /\[NAME_\d+\]/u;
/** 거래처만 다시 부른 말. 새 이야기가 아니라 앞의 말에 답한 것이다 */
export const ONLY_NAME = /^\s*\[NAME_\d+\](?: ?(?:이요|요|이야|야|거|꺼))?[\s.!]*$/u;
const BILLS = /끊|계산서|발급|발행|만들|처럼|똑같|같은/u;
const AGAIN = /처럼|똑같|같은/u;
const THANKS = /고마|감사|수고|완료/u;
const LOOK_BACK = 4;
const NEAR = 3;

/** lines는 사장님이 한 말들(가린 글, 끝이 지금 한 말), cardAt은 앱이 세금계산서 카드로 답한 마지막 말의 자리(없으면 -1), asked는 앱이 막 빈 칸을 물었는지다. */
export interface OwnerTalk {
  lines: readonly string[];
  cardAt: number;
  asked: boolean;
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
 * 지금 만들 카드가 어느 말에서 나왔는지 거슬러 본다. "A상사", "300만원"처럼 거래처나 빈 칸만 답한 말이면 그 앞의 말까지고, near면 바로 앞의 몇 마디다.
 * 카드로 답한 일은 끝난 일이라, 그 뒤에 새 일감이나 다른 금액을 말했으면 넘어가지 않는다. who는 모델이 넘긴 거래처 토큰이다.
 */
function behind({ lines, cardAt, asked }: OwnerTalk, who: string | null, near = false): string[] {
  const said = lines.map(aboutBills);
  const now = said.at(-1)!;
  if (NEW_ONE.test(now) && !UNDONE.test(now)) return [];
  const out: string[] = [];
  for (let i = said.length - 1; i >= 0 && out.length < (near ? NEAR : LOOK_BACK + 1); i--) {
    const line = said[i]!;
    const later = said.slice(i + 1);
    if (later.length && THANKS.test(line)) break;
    if (i <= cardAt && later.length) {
      const amounts = later.flatMap(amountsIn);
      if (later.some((x) => AGAIN.test(x) || (NAME.test(x) && !ONLY_NAME.test(x))) || (amounts.length && amountsIn(line).some((t) => !amounts.includes(t)))) break;
    }
    out.push(ownPart(lines[i]!, who));
    const whole = amountsIn(line).length > 0 && NAME.test(line);
    const answers = !later.length && asked && !(amountsIn(line).length && BILLS.test(line));
    if (near ? whole && !later.length : (BILLS.test(line) || whole) && !answers) break;
  }
  return out;
}

/** open은 아직 안 끊은 카드가 그 거래처의 것(own)이나 다른 거래처의 것(other)으로 열려 있는지다 */
export const cancelsIssued = (talk: OwnerTalk, who: string | null, open: 'own' | 'other' | null): boolean =>
  behind(talk, who).some((line) => EXPLICIT.test(line) || (open !== 'own' && CANCELS.test(line)) || (open === null && EDITS.test(line)));

/** 취소하거나 돌려받은 일을 막 말했는가. 지난 계산서를 그대로 옮긴 금액이면 그 계산서를 취소할 말이다 */
export const takesLast = (talk: OwnerTalk, who: string | null): boolean => behind(talk, who, true).some((line) => TAKES.test(line));

/**
 * 취소하거나 돌려받은 일의 금액 토큰. 모델이 넘긴 금액(없으면 말한 금액 모두)과 "300만원짜리 취소해서"처럼 그 말 바로 앞의 금액이다.
 * 이미 끊은 계산서의 금액과 같으면 그 계산서를 취소할 말이고, 다르면 새로 끊을 일이다.
 */
export function cancelAmounts(talk: OwnerTalk, who: string | null, given: string | null): string[] {
  if (!takesLast(talk, who)) return [];
  const own = behind(talk, who, true);
  return [...new Set([...own.flatMap((line) => [...line.matchAll(TAKEN_BEFORE)].map((m) => m[1]!)), ...own.flatMap(amountsIn).filter((t) => given === null || t === given)])];
}
