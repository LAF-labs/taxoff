import { PICKED } from './rules.ts';

/**
 * 이미 끊은 계산서를 취소하거나 고칠 말인가. 모델이 새 계산서를 만들라고 불러도 이런 말이면 새 카드를 만들지 않는다(같은 금액이 한 장 더 나간다).
 * 고치는 말이 계산서나 금액에 붙었을 때만이다. "취소 수수료", "디자인 수정비", "반품 배송비"는 새로 끊을 일이다.
 */
const WORK = '(?! ?(?:비|료|작업|건|수수료|위약금|배송|택배|운송|대행|준|드린|단))';
const BILL = '(?:전자 ?)?(?:세금 ?)?계산서';
const JOSA = '(?:을|를|은|는|이|가)? ?(?:다 ?|좀 ?|전부 ?)?';
/** 앞말이 거래처, 금액, 날짜일 때다. "로고 수정 계산서", "예약 취소 계산서"는 아니다 */
const ALONE = '(?<=(?:^|[\\]원일자달거꺼요좀]|짜리|어치|이번|저번) ?)';
const TAKE_BACK = '(?:취소|반품|환불|해제)';
const EXPLICIT = new RegExp(`마이너스(?! ?통장)|(?:수정|정정|취소|반품|환불|해제)분|(?:수정|정정)(?:전자)?세금계산서|${ALONE}(?:수정|정정|취소|반품|환불|해제) ?(?:${BILL}|발급|발행|끊)`, 'u');
/** 값만 고치는 말. 아직 안 끊은 카드가 열려 있으면 그 카드 이야기일 수 있다 */
const EDITS = new RegExp(`(?:금액|공급가액?|세액|작성일|날짜|\\[AMT_\\d+\\]원?(?:으로|로))${JOSA}(?:고[쳐치]|바[꿔꾸]|틀[렸려]|(?:수정|정정|취소) ?(?:해|하|한|할|했|된|됐|돼))`, 'u');
const CANCELS = new RegExp(
  [
    `(?:계산서|끊은 ?[거걸것건]|끊었던 ?[거걸것건]|발급한 ?[거걸것건])${JOSA}(?:수정|정정|취소|반품|환불|해제|고[쳐치]|바[꿔꾸]|틀[렸려린])${WORK}`,
    `(?:취소|정정|반품|환불)(?:하고|해 ?주고|해서|한 ?다음|한 ?뒤|시키고)(?=.*(?:다시|새로|(?:으로|로) ?(?:끊|발급|발행)))`,
    '잘못 ?(?:끊|발급|발행|보낸|보냈|나간|나갔|적은|적었|썼)', '두 ?번 ?(?:끊었|끊긴|끊겼|끊은|발급(?=[했됐된])|발행(?=[했됐된])|나갔|나간)',
  ].join('|'),
  'u',
);
const TAKEN_BEFORE = new RegExp(`(\\[AMT_\\d+\\])원?(?:짜리|어치)?(?:를|을)? ?(?=${TAKE_BACK}${WORK})`, 'gu');
const NEW_ONE = /새로|신규|새 ?계산서|따로|(?:하나|한 ?[번건개장]) ?더/u;
const UNDONE = /(?:취소|정정|반품|환불)(?:하고|해|했|됐|돼|된|한 |시[키켜])/u;
const AMOUNT = /\[AMT_\d+\]/gu;
const BILLS = /끊|계산서|발급|발행|만들|처럼|똑같|같은/u;
const THANKS = /고마|감사|수고|완료/u;
const LOOK_BACK = 4;

const amountsIn = (line: string): string[] => line.match(AMOUNT) ?? [];

/** 한 말에 거래처가 여럿이면 이 거래처를 부른 데부터 다음 거래처 앞까지다. 다른 거래처만 부른 말이면 비운다 */
function ownPart(line: string, who: string | null): string {
  const said = line.split(PICKED)[0]!;
  const names = [...said.matchAll(/\[NAME_\d+\]/gu)];
  if (who === null || !names.length || (new Set(names.map((m) => m[0])).size === 1 && names[0]![0] === who)) return said;
  return names.map((m, i) => (m[0] === who ? said.slice(i ? m.index : 0, names[i + 1]?.index) : '')).join(' ').trim();
}

/**
 * 지금 만들 카드가 어느 말에서 나왔는지 거슬러 본다. "A상사", "300만원"처럼 거래처나 빈 칸만 답한 말이면 그 앞의 말까지다.
 * lines는 사장님이 한 말들(가린 글, 끝이 지금 한 말), who는 모델이 넘긴 거래처 토큰, asked는 앱이 막 빈 칸을 물었는지다.
 */
function behind(lines: readonly string[], who: string | null, asked: boolean): string[] {
  const out: string[] = [];
  for (let i = lines.length - 1; i >= 0 && out.length <= LOOK_BACK; i--) {
    const line = lines[i]!.split(PICKED)[0]!;
    if (out.length && THANKS.test(line)) break;
    out.push(ownPart(lines[i]!, who));
    const bare = !BILLS.test(line) && !(amountsIn(line).length && /\[NAME_\d+\]/u.test(line));
    const answers = out.length === 1 && asked && !(amountsIn(line).length && BILLS.test(line));
    if (!bare && !answers) break;
  }
  return NEW_ONE.test(out[0] ?? '') && !UNDONE.test(out[0]!) ? [] : out;
}

/** open은 아직 안 끊은 카드가 그 거래처의 것(own)이나 다른 거래처의 것(other)으로 열려 있는지다 */
export const cancelsIssued = (lines: readonly string[], who: string | null, asked: boolean, open: 'own' | 'other' | null): boolean =>
  behind(lines, who, asked).some((line) => EXPLICIT.test(line) || (open !== 'own' && CANCELS.test(line)) || (open === null && EDITS.test(line)));

/**
 * 취소하거나 돌려받은 일의 금액 토큰. 모델이 넘긴 금액(없으면 말한 금액 모두)과 "300만원짜리 취소해서"처럼 그 말 바로 앞의 금액이다.
 * 이미 끊은 계산서의 금액과 같으면 그 계산서를 취소할 말이고, "취소 수수료 30만원"처럼 다르면 새로 끊을 일이다.
 */
export function cancelAmounts(lines: readonly string[], who: string | null, asked: boolean, given: string | null): string[] {
  return [...new Set(behind(lines, who, asked).flatMap((line, _i, all) => {
    if (!new RegExp(TAKE_BACK, 'u').test(all.join(' '))) return [];
    const said = amountsIn(line);
    return [...(given === null ? said : said.filter((t) => t === given)), ...[...line.matchAll(TAKEN_BEFORE)].map((m) => m[1]!)];
  }))];
}
