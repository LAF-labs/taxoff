import { amendCurrent } from './amend.ts';
import type { AmendSource } from './amend-card.ts';
import { koDate, won } from './fill.ts';
import { YES } from './rules.ts';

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

/** said는 사장님이 말한 금액. 그 금액의 계산서가 있으면 그것만 댄다. 살아 있는 계산서가 없으면 null이라 묻지 않는다 */
export function cancelAsk(sources: readonly AmendSource[], said: number | null, today: string): CancelAsk | null {
  const live = sources.filter((x) => !x.cancelled && !x.replaced && amendCurrent(x).total > 0).sort((a, b) => b.issueDate.localeCompare(a.issueDate) || b.approvalNo.localeCompare(a.approvalNo));
  const hit = live.filter((x) => said !== null && (amendCurrent(x).supply === said || amendCurrent(x).total === said));
  const named = new Map<string, string>();
  for (const x of hit.length ? hit : live) {
    const label = `${koDate(x.issueDate, today)} ${spokenWon(hit.length ? said! : amendCurrent(x).total)}`;
    if (!named.has(label) && named.size < PICKS_MAX) named.set(label, x.approvalNo);
  }
  const rows = [...named].map(([label, approvalNo]) => ({ label, approvalNo }));
  if (!rows.length) return null;
  const fresh = { label: NEW_LABEL, approvalNo: null };
  return rows.length === 1
    ? { text: `${rows[0]!.label} 계산서를 취소할까요?`, picks: [{ label: CANCEL_LABEL, approvalNo: rows[0]!.approvalNo }, fresh] }
    : { text: '어느 계산서를 취소할까요?', picks: [...rows, fresh] };
}

const SAYS_NEW = /^(?:(?:아니(?:요|야)?|아뇨|노)[\s,.!]*)?(?:새로|새 ?거|새 ?계산서|신규)(?! ?말고)|^(?:아니(?:요|야)?|아뇨|노)[\s.!]*$/u;
const SAYS_CANCEL = /^(?:(?:응|네|예|어)[\s,.!]*)?(?:그거 ?|그걸 ?)?취소(?:하기|해|할게|할래|요|로|$)/u;

/** 물음에 답한 말이면 고른 계산서(새로 발급하기면 null). 답이 아니면 undefined이고 그 물음은 끝난다 */
export function cancelAnswer(text: string, ask: CancelAsk): string | null | undefined {
  const said = text.trim();
  const picked = ask.picks.find((p) => p.label === said);
  if (picked) return picked.approvalNo;
  if (said.length > 20 || said.includes('?') || /\d[\d,]*(?:만|원)/u.test(said)) return undefined;
  if (SAYS_NEW.test(said)) return null;
  const old = ask.picks.filter((p) => p.approvalNo !== null);
  const day = old.filter((p) => said.replace(/\s/g, '').includes(p.label.split(' ').slice(0, -1).join('')));
  if (day.length === 1) return day[0]!.approvalNo;
  return old.length === 1 && (SAYS_CANCEL.test(said) || YES.test(said)) ? old[0]!.approvalNo : undefined;
}
