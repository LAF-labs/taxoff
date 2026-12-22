import { amendCurrent } from './amend.ts';
import type { AmendSource } from './amend-card.ts';
import { koDate, won } from './fill.ts';

/** 취소하거나 고칠 말일 수도 있는데 모델이 새 계산서를 만들려 할 때, 그 거래처의 살아 있는 계산서를 대고 한 번 묻는다. */
export interface CancelAsk {
  text: string;
  /** approvalNo가 null이면 새로 발급하기 */
  picks: Array<{ label: string; approvalNo: string | null }>;
}

const PICKS_MAX = 3;
const CANCEL_LABEL = '취소하기';
const NEW_LABEL = '새로 발급하기';
/** 대화록에 남기는 말. 날짜와 금액은 화면에만 둔다 */
export const CANCEL_ASK_TEXT = '전에 발급한 계산서를 취소할까요?';
const spokenWon = (n: number): string => (n % 10_000 === 0 ? `${(n / 10_000).toLocaleString('en-US')}만원` : won(n));

/** said는 사장님이 말한 금액들. 그 금액의 계산서가 있으면 그것만 댄다. sameOnly면 그런 계산서가 없을 때 묻지 않는다. 살아 있는 계산서가 없으면 null이라 묻지 않는다 */
export function cancelAsk(sources: readonly AmendSource[], said: readonly number[], sameOnly: boolean, today: string): CancelAsk | null {
  const live = sources.filter((x) => !x.cancelled && !x.replaced && amendCurrent(x).total > 0).sort((a, b) => b.issueDate.localeCompare(a.issueDate) || b.approvalNo.localeCompare(a.approvalNo));
  const hit = live.flatMap((x) => {
    const shown = said.find((n) => n === amendCurrent(x).supply || n === amendCurrent(x).total);
    return shown === undefined ? [] : [{ x, shown }];
  });
  if (sameOnly && !hit.length) return null;
  const named = new Map<string, string>();
  for (const { x, shown } of hit.length ? hit : live.map((v) => ({ x: v, shown: amendCurrent(v).total }))) {
    const label = `${koDate(x.issueDate, today)} ${spokenWon(shown)}`;
    if (!named.has(label) && named.size < PICKS_MAX) named.set(label, x.approvalNo);
  }
  const rows = [...named].map(([label, approvalNo]) => ({ label, approvalNo }));
  if (!rows.length) return null;
  const fresh = { label: NEW_LABEL, approvalNo: null };
  return rows.length === 1
    ? { text: `${rows[0]!.label} 계산서를 취소할까요?`, picks: [{ label: CANCEL_LABEL, approvalNo: rows[0]!.approvalNo }, fresh] }
    : { text: '어느 계산서를 취소할까요?', picks: [...rows, fresh] };
}

const OK = '(?:응+|어|엉|네+|넵|넹|예|그래요?|ㅇㅇ|오케이|좋아요?)';
const NO = '(?:아니(?:요|야|에요)?|아뇨|노)';
const END = '[\\s.!~]*$';
const DO = '(?:하기|요|이요|해(?: ?(?:줘|주세요|줘요|라))?|할(?:게|래)요?|하자|시켜 ?(?:줘|주세요)|로(?: ?해 ?(?:줘|주세요))?|부탁(?:해요?|드려요)?)?';
const ISSUE = '(?:끊어|발급(?:해|하기)?|발행(?:해|하기)?|만들어|해)(?: ?(?:줘|주세요|줘요|주라))?';
const SAYS_YES = new RegExp(`^${OK}(?:[\\s,.!]*(?:${OK}|맞아요?|부탁해요?))?${END}|^맞(?:아|어|네|습니다)요?${END}`, 'iu');
const SAYS_CANCEL = new RegExp(`^(?:${OK}[\\s,.!]*)?(?:(?:그거|그걸|그걸로|그 ?계산서(?:를)?|이거|전에 ?거) ?)?취소 ?${DO}${END}`, 'u');
const SAYS_NEW = new RegExp(`^${NO}${END}|^(?:(?:${NO}|${OK})[\\s,.!]*)?(?:그냥 ?)?(?:새로(?: ?하나)?|새 ?(?:거|걸|꺼)(?:로)?|새 ?계산서(?:로|를)?|신규(?:로)?) ?(?:${ISSUE}|요|이요|할(?:게|래)요?)?${END}|^(?:${NO}[\\s,.!]*)?취소(?:하지)? ?(?:안 ?(?:해|할래|할게|함)요?|말고(?: ?새로)?(?: ?${ISSUE})?|아니(?:야|에요|요)?|마(?:요|세요)?|말아 ?(?:줘|주세요))${END}`, 'u');
/** 날짜로 고른 말. 날짜에 붙은 것은 고르는 말뿐이어야 한다 */
const DAY_PICK = new RegExp(`^(?:${OK}[\\s,.!]*)?((?:\\d{4}년 ?)?\\d{1,2}월 ?\\d{1,2}일)(?:자)? ?(?:거|꺼|것|걸|건)?(?:로|요|이요|만)? ?(?:계산서(?:를|로|요)?)? ?(?:취소 ?${DO})?${END}`, 'u');
/** 단추에 보인 금액으로 고른 말 */
const AMOUNT_PICK = new RegExp(`^(?:${OK}[\\s,.!]*)?([\\d,]+ ?만 ?원|[\\d,]+ ?원|[\\d,]+ ?만)(?:짜리)? ?(?:거|꺼|것|걸|건)?(?:로|요|이요)? ?(?:계산서(?:를|로|요)?)? ?(?:취소 ?${DO})?${END}`, 'u');

/** 물음에 답한 말이면 고른 계산서(새로 발급하기면 null). 말 전체가 답일 때만이고, 아니면 undefined라 그 물음은 끝나고 모델이 듣는다 */
export function cancelAnswer(text: string, ask: CancelAsk): string | null | undefined {
  const said = text.trim();
  const picked = ask.picks.find((p) => p.label === said);
  if (picked) return picked.approvalNo;
  if (SAYS_NEW.test(said)) return null;
  const old = ask.picks.filter((p) => p.approvalNo !== null);
  if (old.length === 1) return SAYS_CANCEL.test(said) || SAYS_YES.test(said) ? old[0]!.approvalNo : undefined;
  const day = DAY_PICK.exec(said)?.[1]?.replace(/\s/g, '');
  const amount = AMOUNT_PICK.exec(said)?.[1]?.replace(/[\s,원]/g, '');
  const hit = old.filter((p) => {
    const at = p.label.lastIndexOf(' ');
    return day ? p.label.slice(0, at).replace(/\s/g, '') === day : p.label.slice(at + 1).replace(/[,원]/g, '') === amount;
  });
  return hit.length === 1 ? hit[0]!.approvalNo : undefined;
}
