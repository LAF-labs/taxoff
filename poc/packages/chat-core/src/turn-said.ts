import { amountAsk, amountRole, asksInTurn, leavesOutAmount, wantedAmounts } from './amend-said.ts';
import { VAT_PLAINLY_RE, BARE_VAT_RE, PICKED, VAT_NAMED_RE } from './rules.ts';

const saidVat = (line: string): boolean => VAT_NAMED_RE.test(line) || BARE_VAT_RE.test(line.trim());

/** 열린 카드의 부가세를 바꿔도 되는가. 사장님이 부가세를 말했거나 앱이 부가세나 금액을 물은 답일 때만이다(금액을 물을 때 부가세 포함인지도 함께 묻는다). 다른 칸을 물은 뒤면 그 앞의 말도 본다 */
export const vatSaid = (lines: readonly string[], asked: string | null): boolean => asked === 'vat' || (asked === 'amount' && /포함|별도/u.test(lines.at(-1) ?? '')) || lines.slice(asked === null ? -1 : -2).some((line) => saidVat(line.split(PICKED)[0]!));

/** 새 카드의 부가세를 사장님이 말했는가. lines는 이 거래처를 두고 한 말들이다. 아니면 모델이 넘긴 부가세를 쓰지 않는다 */
export const newCardVatSaid = (lines: readonly string[], asked: string | null): boolean => vatSaid(lines, asked) || lines.some((line) => saidVat(line.split(PICKED)[0]!));

const VAT_REFUSED = /말고|아니[라고]|(?:포함|별도|따로)(?:은|는|이|가|을|를|도)? ?(?:안|않|아[닌니]|하지|못|빼|없)/u;
const VAT_NEAR = /(?:부가(?:가치)?세|부과세|v\.?a\.?t\.?|세금(?! ?계산서)|세액)[는를은도이]? ?(포함|별도|따로)/giu;
/** 사장님 말에서 앱이 읽은 부가세. 모델이 빠뜨렸거나 부가세 칸이 없는 도구를 불렀을 때 쓴다. 부가세를 말한 마지막 줄만 보고("배송비 포함 20만원"은 부가세가 아니다), 포함과 별도를 둘 다 말했거나 마다했거나 여러 거래처를 함께 부른 줄이면 null */
/** 포함이나 별도 바로 뒤에서 그 말을 마다하거나 물었는가. 뒤의 다른 말("포함으로 끊어줄래?", "포함 아니면 안 돼", "포함인 거 알지?")은 아니다 */
const VAT_DENIED = /^[가-힣]{0,2}(?: ?(?:거|건|것|게|금액|가격)[은는이가도]?)? ?(?:안 ?[된돼되]|않|아니(?!면)|아님|아닌)/u;
const VAT_ASKED = /^(?!해)[가-힣]{0,3}(?<![지죠])(?: ?거(?![지죠])[가-힣]{1,2})? ?[?？]|^인지/u;
function vatHeard(lines: readonly string[], asked: string | null): 'separate' | 'included' | 'not separate' | 'not included' | 'doubted' | null {
  const answers = (i: number) => i === lines.length - 1 && asked === 'vat';
  const at = lines.findLastIndex((line, i) => saidVat(line.split(PICKED)[0]!) || (answers(i) && /포함|별도/u.test(line)));
  const line = lines[at]?.split(PICKED)[0] ?? '';
  if (asksInTurn(line) || wantedAmounts(line).length > 1) return null;
  const said = amountAsk(line);
  if (new Set(said.match(/\[(?:NAME|BIZNO)_\d+\](?! ?\[BIZNO_)/g)).size > 1) return null;
  const near = [...said.matchAll(VAT_NEAR)].map((m) => m[1]!);
  const words = new Set(near.length ? near : BARE_VAT_RE.test(said.trim()) || answers(at) ? (said.match(/포함|별도/gu) ?? []) : []);
  if (words.size !== 1) return null;
  const [word] = words;
  const after = said.slice(said.lastIndexOf(word!) + word!.length);
  const kind = word === '포함' ? 'included' : 'separate';
  if (VAT_ASKED.test(after) || (VAT_DENIED.test(after) && /[?？]\s*$/u.test(after))) return 'doubted';
  if (VAT_DENIED.test(after)) return `not ${kind}`;
  return VAT_REFUSED.test(said) || !VAT_PLAINLY_RE.test(after) ? null : kind;
}

export function vatOf(lines: readonly string[], asked: string | null): 'separate' | 'included' | null {
  const heard = vatHeard(lines, asked);
  return heard === 'separate' || heard === 'included' ? heard : null;
}

/** 카드에 넣을 부가세. 모델이 넘긴 값이 먼저지만, 사장님이 마다한 쪽이거나("포함 아니에요"의 포함) 물은 말이면("포함이야?") 모델 값도 쓰지 않고 비워 둔다 */
export function vatTold(model: 'separate' | 'included' | null, lines: readonly string[], asked: string | null): 'separate' | 'included' | null {
  const heard = vatHeard(lines, asked);
  return heard === 'doubted' || heard === `not ${model}` ? null : (model ?? vatOf(lines, asked));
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
  return amountRole([line], []).diff || (oneCard && !/\?|얼마|받았|들어왔|입금/u.test(line) && leavesOutAmount(lines, null, { now: null, alone: true, valueOf: () => null, row: null, others: [], mine: () => null }));
}
