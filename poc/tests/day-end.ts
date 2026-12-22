const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** 홈택스 화면과 원장은 한국 날짜로 "오늘"을 가른다. 시험이 자정을 넘기면 앞에서 만든 것이 어제 것이 되므로, 자정까지 needMs가 안 남았으면 날이 바뀐 뒤에 시작한다. */
export async function clearOfMidnight(needMs: number): Promise<void> {
  const left = DAY - ((Date.now() + 9 * HOUR) % DAY);
  if (left < needMs) await new Promise((r) => setTimeout(r, left + 1_000));
}
