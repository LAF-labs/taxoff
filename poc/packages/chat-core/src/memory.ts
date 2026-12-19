import { normalizeForRedaction, numericSpans } from '@sax/redaction';
import { chatSecretShaped } from './reply-check.ts';

/** 두 층을 합한 노트 개수 상한. 차면 저절로 밀어내지 않고 무엇을 지울지 묻는다 */
export const AGENT_MEMORY_MAX = 20;
/** 노트 한 줄 글자 상한(값으로 바꾼 글 기준) */
export const AGENT_MEMORY_BODY_MAX = 40;
/** 상황 노트를 지우는 때: 말한 날 뒤 7일, 날이 없으면 쓴 지 90일 */
export const MEMORY_DUE_KEEP_DAYS = 7;
export const MEMORY_UNDATED_KEEP_DAYS = 90;

const SECRET_KINDS: ReadonlySet<string> = new Set(['RRN', 'ACCT', 'CARD', 'PHONE', 'PASSPORT', 'DLN', 'NHIS']);
const SECRET_TOKEN = new RegExp(`\\[(?:${[...SECRET_KINDS].join('|')})_\\d+\\]`);

/** 기억하지 않는 글: 주민번호, 계좌번호, 카드번호, 전화번호 같은 번호와 그 토큰, 비밀번호 값 */
export function memorySecret(text: string): boolean {
  return SECRET_TOKEN.test(text) || numericSpans(normalizeForRedaction(text)).some((x) => SECRET_KINDS.has(x.kind)) || chatSecretShaped(text);
}
