import { amountRole, leavesOutAmount } from './amend-said.ts';
import { PICKED } from './rules.ts';

const VAT_NAMED = /부가(?! ?(?:서비스|상품|기능))|부과세|v\.?a\.?t|10 ?(?:%|프로|퍼센트) ?(?:포함|별도|붙|더)|(?<![가-힣])세[전후]|브이에이티|[텍택]스|세액|세금(?! ?계산서)|(?<![가-힣])세 ?(?:포함|별도|따로)|(?<![가-힣])부[포별](?=[함도]|으?로|[이예]|$|[^가-힣 ]| (?:[^가-힣]|끊|떼|발[행급]|보내|작성|만들|써|해|부탁|계산서|세금))|공급가|영세율|면세/iu;
/** 무엇을 두고 한 말인지 없이 "포함", "별도", "따로"라고만 한 말("아니 포함으로", "30만원 별도", "끊어줘 포함으로"). 앞에 다른 물건이 오면("배송비 포함") 아니다 */
const BARE_VAT = /(?:^|\][가-힣]*[ ,.(]*|(?:^|[ ,.(])(?:아니|아냐|아뇨|아니야|아니요|네|예|응|어|그냥|그럼|그러면|그건|그거|그게|이거|이건|이게|저거|금액|가격|전부|모두|다|(?:끊어|떼어?|발[행급] ?해|작성 ?해|보내|만들어|써|(?<!(?:추가|포함|합산) )해) ?(?:줘요?|주세요|줄래요?|드려요|드립니다)|부탁[가-힣]*)[은는이가도]?[ ,.]+)(?:포함|별도)/u;
const saidVat = (line: string): boolean => VAT_NAMED.test(line) || BARE_VAT.test(line.trim());

/** 열린 카드의 부가세를 바꿔도 되는가. 사장님이 부가세를 말했거나 앱이 부가세나 금액을 물은 답일 때만이다(금액을 물을 때 부가세 포함인지도 함께 묻는다). 다른 칸을 물은 뒤면 그 앞의 말도 본다 */
export const vatSaid = (lines: readonly string[], asked: string | null): boolean => asked === 'vat' || (asked === 'amount' && /포함|별도/u.test(lines.at(-1) ?? '')) || lines.slice(asked === null ? -1 : -2).some((line) => saidVat(line.split(PICKED)[0]!));

/** 새 카드의 부가세를 사장님이 말했는가. lines는 이 거래처를 두고 한 말들이다. 아니면 모델이 넘긴 부가세를 쓰지 않는다 */
export const newCardVatSaid = (lines: readonly string[], asked: string | null): boolean => vatSaid(lines, asked) || lines.some((line) => saidVat(line.split(PICKED)[0]!));

/** 기억에 적어 둔 부가세("[NAME_1]는 부가세 포함"). 이 거래처를 적은 줄이 먼저고, 거래처가 없는 줄이 다음이다. 포함과 별도가 함께 있거나 줄끼리 다르면 모르는 것이다 */
export function rememberedVat(memory: string, isCp: (name: string) => boolean): 'separate' | 'included' | null {
  const lines = memory.split('\n').filter((line) => saidVat(line) && /포함|별도/u.test(line));
  const names = (line: string) => line.match(/\[NAME_\d+\]/g) ?? [];
  const own = lines.filter((line) => names(line).some(isCp));
  const said = (own.length ? own : lines.filter((line) => !names(line).length)).map((line) => (line.includes('포함') === line.includes('별도') ? null : line.includes('포함') ? 'included' : 'separate'));
  return new Set(said).size === 1 ? said[0]! : null;
}

/** 모델이 쓸 수 없는 답을 낸 턴을 "얼마로 할까요?"로 끝낼 말인가. 있는 금액에 더하거나 빼라는 말과, 열린 카드 하나를 두고 새 금액인지 알 수 없게 부른 금액이다. 받은 돈을 묻는 말은 아니다 */
export function asksForAmount(lines: readonly string[], oneCard: boolean): boolean {
  const line = lines.at(-1) ?? '';
  if (!/\[AMT_\d+\]/.test(line)) return false;
  return amountRole([line], []).diff || (oneCard && !/\?|얼마|받았|들어왔|입금/u.test(line) && leavesOutAmount(lines, null, { now: null, valueOf: () => null, row: null, others: [], mine: () => null }));
}
