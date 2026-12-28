import { amountRole, leavesOutAmount } from './amend-said.ts';
import { BARE_VAT_RE, PICKED, VAT_NAMED_RE } from './rules.ts';

const saidVat = (line: string): boolean => VAT_NAMED_RE.test(line) || BARE_VAT_RE.test(line.trim());

/** 열린 카드의 부가세를 바꿔도 되는가. 사장님이 부가세를 말했거나 앱이 부가세나 금액을 물은 답일 때만이다(금액을 물을 때 부가세 포함인지도 함께 묻는다). 다른 칸을 물은 뒤면 그 앞의 말도 본다 */
export const vatSaid = (lines: readonly string[], asked: string | null): boolean => asked === 'vat' || (asked === 'amount' && /포함|별도/u.test(lines.at(-1) ?? '')) || lines.slice(asked === null ? -1 : -2).some((line) => saidVat(line.split(PICKED)[0]!));

/** 새 카드의 부가세를 사장님이 말했는가. lines는 이 거래처를 두고 한 말들이다. 아니면 모델이 넘긴 부가세를 쓰지 않는다 */
export const newCardVatSaid = (lines: readonly string[], asked: string | null): boolean => vatSaid(lines, asked) || lines.some((line) => saidVat(line.split(PICKED)[0]!));

const VAT_REFUSED = /말고|아니[라고]|(?:포함|별도|따로)(?:은|는|이|가|을|를|도)? ?(?:안|않|아[닌니]|하지|못|빼|없)/u;
const VAT_NEAR = /(?:부가(?:가치)?세|부과세|v\.?a\.?t\.?|세금(?! ?계산서)|세액)[는를은도이]? ?(포함|별도|따로)/giu;
/** 포함이나 별도 뒤에 값과 끊어 달라는 말만 남았다. "포함 전 금액", "포함이야?", "포함 아님"처럼 다른 말이 따르면 그렇다고 한 말인지 알 수 없다 */
const VAT_PLAINLY = /^(?:으로|로|이야|야|해서|된|한|임|입니다|이에요|예요|이요|요|이고|인데|인)?(?:[\s.,!~()]|금액|가격|으로|로|짜리|(?:세금 ?)?계산서|하나|한 ?[개장]|끊어|떼어?|발[행급]|작성|해|줘요?|주세요|줄래요?|부탁(?:해요?|합니다|드려요)?|\[[A-Z]+_\d+\](?:원|으로|로|에|은|는|이|가)?)*$/u;
/** 사장님 말에서 앱이 읽은 부가세. 모델이 빠뜨렸거나 부가세 칸이 없는 도구를 불렀을 때 쓴다. 부가세를 말한 마지막 줄만 보고("배송비 포함 20만원"은 부가세가 아니다), 포함과 별도를 둘 다 말했거나 마다했거나 여러 거래처를 함께 부른 줄이면 null */
export function vatOf(lines: readonly string[], asked: string | null): 'separate' | 'included' | null {
  const answers = (i: number) => i === lines.length - 1 && asked === 'vat';
  const at = lines.findLastIndex((line, i) => saidVat(line.split(PICKED)[0]!) || (answers(i) && /포함|별도/u.test(line)));
  const said = lines[at]?.split(PICKED)[0] ?? '';
  if (VAT_REFUSED.test(said) || new Set(said.match(/\[(?:NAME|BIZNO)_\d+\](?! ?\[BIZNO_)/g)).size > 1) return null;
  const near = [...said.matchAll(VAT_NEAR)].map((m) => m[1]!);
  const words = new Set(near.length ? near : BARE_VAT_RE.test(said.trim()) || answers(at) ? (said.match(/포함|별도/gu) ?? []) : []);
  if (words.size !== 1) return null;
  const [word] = words;
  return VAT_PLAINLY.test(said.slice(said.lastIndexOf(word!) + word!.length)) ? (word === '포함' ? 'included' : 'separate') : null;
}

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
