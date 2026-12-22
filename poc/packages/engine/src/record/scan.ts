import { RECORD_COUNTERPART, RECORD_PLACEHOLDER } from './recorder.ts';

const dashedBiz = (n: string) => `${n.slice(0, 3)}-${n.slice(3, 5)}-${n.slice(5)}`;
const ALLOWED = new Set([RECORD_PLACEHOLDER, RECORD_COUNTERPART].flatMap((p) => [dashedBiz(p.bizNo), p.phone, p.phone.replace(/\D/g, ''), p.email]));

const RULES: ReadonlyArray<[string, RegExp]> = [
  ['사업자번호', /(?<!\d)\d{3}-\d{2}-\d{5}(?!\d)/g],
  ['주민·외국인 번호', /(?<!\d)\d{6}-[1-8]\d{6}(?!\d)/g],
  ['휴대폰 번호', /(?<!\d)01[016789]-?\d{3,4}-?\d{4}(?!\d)/g],
  ['메일 주소', /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g],
];

const publicMail = (m: string) => /@(?:[a-z0-9-]+\.)*go\.kr$/i.test(m) || /@example\.(?:com|org)$/i.test(m);

/** 녹화 글에 남은 개인·사업자 값(자리값·공공기관 메일 빼고). 녹화 저장소에 넣기 전과 재생 시험이 같은 검사를 쓴다. */
export function privacyFindings(text: string): string[] {
  const out = new Set<string>();
  for (const [what, re] of RULES) {
    for (const m of text.matchAll(re)) {
      const v = m[0];
      if (ALLOWED.has(v) || (what === '메일 주소' && publicMail(v))) continue;
      out.add(`${what} ${v.slice(0, 3)}…`);
    }
  }
  return [...out];
}
