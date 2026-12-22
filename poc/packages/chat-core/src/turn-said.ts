import { amountRole, leavesOutAmount } from './amend-said.ts';
import { PICKED } from './rules.ts';

const VAT_SAID = /부가(?:가치)?세|부과세|vat|세액|세금 ?(?:은|는|까지)? ?(?:포함|별도|빼|넣|붙)|공급가|(?:^|\] ?)(?:포함|별도)|영세율|면세/iu;

/** 열린 카드의 부가세를 바꿔도 되는가. 사장님이 부가세를 말했거나 앱이 부가세나 금액을 물은 답일 때만이다(금액을 물을 때 부가세 포함인지도 함께 묻는다). 다른 칸을 물은 뒤면 그 앞의 말도 본다 */
export const vatSaid = (lines: readonly string[], asked: string | null): boolean => asked === 'vat' || (asked === 'amount' && /포함|별도/u.test(lines.at(-1) ?? '')) || lines.slice(asked === null ? -1 : -2).some((line) => VAT_SAID.test(line.split(PICKED)[0]!));

/** 모델이 쓸 수 없는 답을 낸 턴을 "얼마로 할까요?"로 끝낼 말인가. 있는 금액에 더하거나 빼라는 말과, 열린 카드 하나를 두고 새 금액인지 알 수 없게 부른 금액이다. 받은 돈을 묻는 말은 아니다 */
export function asksForAmount(lines: readonly string[], oneCard: boolean, asked: string | null): boolean {
  const line = lines.at(-1) ?? '';
  if (!/\[AMT_\d+\]/.test(line)) return false;
  return amountRole([line], []).diff || (oneCard && !/\?|얼마|받았|들어왔|입금/u.test(line) && leavesOutAmount(lines, asked === 'amount'));
}
