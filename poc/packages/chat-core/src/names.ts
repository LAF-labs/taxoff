import { normalizeForRedaction, type Redactor } from '@sax/redaction';
import { bizNoText } from './amend-card.ts';
import type { ChatRecord } from './rules.ts';

/** 상호에 붙는 법인 표기. NFKC를 지난 글에서 찾는다(㈜·㈲는 (주)·(유)가 된 뒤 걸린다). */
export const LEGAL_FORMS = /주식회사|유한책임회사|유한회사|합자회사|합명회사|영농조합법인|농업회사법인|영어조합법인|어업회사법인|사회적협동조합|협동조합|사회복지법인|의료법인|사단법인|재단법인|\((?:주|유|합|사|재)\)/gu;

/** 사장님이 흔히 부르는 상호: 법인 표기를 빼고 공백을 하나로 줄인 이름("주식회사 케이리뷰" → "케이리뷰"). */
export const nameCore = (name: string): string => normalizeForRedaction(name).replace(LEGAL_FORMS, ' ').replace(/\s+/g, ' ').trim();

function perName(read: (name: string) => string): (name: string) => string {
  const known = new Map<string, string>();
  return (name) => {
    let v = known.get(name);
    if (v === undefined) {
      if (known.size >= 20000) known.clear();
      v = read(name);
      known.set(name, v);
    }
    return v;
  };
}

export const nameKey = perName((name) => nameCore(name).replace(/ /g, '').toLowerCase());

const FORM_SHORT: Record<string, string> = { 주식회사: '(주)', 유한회사: '(유)', 합자회사: '(합)', 사단법인: '(사)', 재단법인: '(재)' };
const formsOf = perName((name) => (normalizeForRedaction(name).replace(/\s/g, '').match(LEGAL_FORMS) ?? []).map((f) => FORM_SHORT[f] ?? f).sort().join());

/** 법인 표기가 어긋나지 않는다. 한쪽에 표기가 없으면 맞고, (주)와 유한회사는 어긋난다 */
export const sameForms = (a: string, b: string): boolean => !formsOf(a) || !formsOf(b) || formsOf(a) === formsOf(b);

/** 표에 적은 이름이 가리키는 거래처들: 법인 표기까지 같은 곳, 없으면 상호가 같은 곳. 둘 이상이면 부르는 쪽이 묻는다. */
export function partiesNamed<T extends { name: string }>(said: string, cps: readonly T[]): T[] {
  const hits = nameKey(said) ? cps.filter((c) => nameKey(c.name) === nameKey(said) && sameForms(c.name, said)) : [];
  const exact = hits.filter((c) => formsOf(c.name) === formsOf(said));
  return exact.length ? exact : hits;
}

/** 이름으로 고르게 띄우는 거래처 수의 끝. 이보다 많이 맞으면 상호를 더 묻는다. */
export const CP_CHOICES_MAX = 8;

/**
 * 사장님이 말한 이름이 가리키는 거래처 레코드 ID('cp:' 꼴). 상호가 같은 거래처들이고(법인 표기·공백·대소문자는 보지 않는다),
 * 상호로 맞는 곳이 없을 때만 대표자 이름으로 찾는다. 내 사업장(pf:)은 거래처가 아니라 보지 않는다.
 */
export function counterpartiesNamed(said: string, recs: readonly ChatRecord[]): string[] {
  const key = nameKey(said);
  if ([...key].length < 2) return [];
  const cps = recs.filter((r) => r.recordId.startsWith('cp:') && !r.deleted);
  const byName = cps.filter((r) => nameKey(r.names[0] ?? '') === key);
  return (byName.length ? byName : cps.filter((r) => r.names.slice(1).some((n) => nameKey(n) === key))).map((r) => r.recordId);
}

/** 사장님이 말한 이름을 상호 안에 품은 거래처 레코드 ID("일호" → "일호유통", "한남대" → "한남대학교 산학협력단"). 띄어 말한 낱말은 그 차례대로 들어 있으면 된다("스마일 홍대" → "스마일카페 홍대점"). */
export function counterpartiesLike(said: string, recs: readonly ChatRecord[]): string[] {
  const key = nameKey(said);
  if ([...key].length < 2) return [];
  const words = nameCore(said).split(' ').map(nameKey);
  const parts = words.every((w) => [...w].length >= 2) ? words : [key];
  const holds = (name: string) => {
    let at = 0;
    return parts.every((w) => (at = name.indexOf(w, at) + w.length) >= w.length);
  };
  return recs.filter((r) => r.recordId.startsWith('cp:') && !r.deleted && holds(nameKey(r.names[0] ?? ''))).map((r) => r.recordId);
}

/** 말한 이름이 상호의 띄어 쓴 낱말 하나와 같은가("이마트24" → "이마트24 역삼점", "강남점" → "스마일카페 강남점"). */
export function nameWord(said: string, name: string): boolean {
  const key = nameKey(said);
  return nameCore(name).split(' ').some((w) => nameKey(w) === key);
}

const COUNT_WORDS = ['', '한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟'];

/**
 * 거래처를 하나로 못 정해 고르게 할 때 앱이 하는 말. name은 사장님이 말한 이름 토큰이고, 같은 상호가 여러 곳일 때만 준다.
 * 화면은 이 말 아래 고를 거래처를 이름과 사업자번호로 붙인다.
 */
export function counterpartyChoiceText(name: string | null, n: number): string {
  if (name) return `${name}이 ${COUNT_WORDS[n] ?? '여러'} 곳이에요. 어느 곳인가요?`;
  if (n > CP_CHOICES_MAX) return '그 이름이 든 거래처가 많아요. 상호를 조금 더 말씀해 주세요.';
  return n === 1 ? '혹시 이 거래처인가요?' : '혹시 이 중에 있나요?';
}

/**
 * 고르게 띄운 거래처를 다음 차례 모델이 알도록 앞 대화의 앱 말 뒤에 붙이는 가린 글.
 * 사장님이 칩 대신 "두 번째 거"처럼 답하면 모델이 그 사업자번호 토큰으로 부를 수 있다.
 */
export function choicesNote(red: Redactor, cps: ReadonlyArray<{ name: string; bizNo?: string | null }>): string {
  return cps.length ? ` (고를 곳: ${cps.map((c) => red.apply(choiceLabel(c), { frame: 'none' }).redacted).join(', ')})` : '';
}

export const choiceLabel = (c: { name: string; bizNo?: string | null }): string => `${c.name} ${bizNoText(c.bizNo ?? '')}`.trim();

/** 되물은 말 아래 붙이는 고르기 단추. counterpartyId는 단추가 가리키는 거래처로, 같은 이름이 있어도 고른 곳으로 간다 */
export interface AskChip {
  label: string;
  text: string;
  counterpartyId?: string;
}

const CHIP_CP_MAX = 8;
/** 고를 거래처 단추. choices가 없으면 목록 앞에서 몇 곳을 보인다. 이름이 겹치는 곳은 사업자번호를 붙여 보인다 */
export function counterpartyChips(book: ReadonlyArray<{ id: string; name: string; bizNo?: string | null }>, choices?: readonly string[]): AskChip[] {
  const shared = (c: { id: string; name: string }) => book.some((x) => x.id !== c.id && nameKey(x.name) === nameKey(c.name));
  return (choices ? book.filter((c) => choices.includes(c.id)) : book.slice(0, CHIP_CP_MAX)).map((c) => {
    const label = choices || shared(c) ? choiceLabel(c) : c.name;
    return { label, text: label, counterpartyId: c.id };
  });
}
