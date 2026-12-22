/** 녹화에 들어가면 안 되는 사장님 값과 그 자리에 넣을 값. 재생 시험의 사업자 정보가 같은 값을 쓴다. */
export const RECORD_PLACEHOLDER = { bizNo: '1234567891', name: '가나다컴퍼니', repName: '김가나', address: '서울특별시 가나구 가나로 1', email: 'owner@example.com', phone: '010-0000-0000' } as const;
export const RECORD_COUNTERPART = { bizNo: '2345678904', name: '라마바상사', repName: '이라마', address: '서울특별시 라마구 라마로 2', email: 'buyer@example.com', phone: '010-0000-0001' } as const;

export const dashedBiz = (n: string) => `${n.slice(0, 3)}-${n.slice(3, 5)}-${n.slice(5)}`;
const ALLOWED = new Set([RECORD_PLACEHOLDER, RECORD_COUNTERPART].flatMap((p) => [dashedBiz(p.bizNo), p.phone, p.phone.replace(/\D/g, ''), p.email]));

const ADDRESSES: readonly string[] = [RECORD_PLACEHOLDER.address, RECORD_COUNTERPART.address];
const SIDO = '(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충청[남북]|전라[남북]|경상[남북]|충[남북]|전[남북]|경[남북]|제주)(?:특별시|광역시|특별자치시|특별자치도|도|시)?';
/** 시도부터 길·동 이름과 번호까지 이어지는 주소와 그 뒤(건물 이름, 층, 참고 항목). 앱이 아는 주소와 포털이 적는 주소는 뒷부분이 다르다. */
const ADDRESS = new RegExp(`${SIDO} (?:[가-힣]{1,6}[시군구] ){0,2}[가-힣0-9·]{1,12}(?:로|길|동|읍|면|리|가) ?\\d[^"\\\\\\n]*`, 'g');

const publicMail = (m: string) => /@(?:[a-z0-9-]+\.)*go\.kr$/i.test(m) || /@example\.(?:com|org)$/i.test(m);

const RULES: ReadonlyArray<{ what: string; re: RegExp; keep?: (v: string) => boolean; to: (v: string) => string }> = [
  { what: '사업자번호', re: /(?<!\d)\d{3}-\d{2}-\d{5}(?!\d)/g, to: () => dashedBiz(RECORD_COUNTERPART.bizNo) },
  { what: '주민·외국인 번호', re: /(?<!\d)\d{6}-[1-8]\d{6}(?!\d)/g, to: () => '000000-0000000' },
  { what: '가린 주민번호의 생년월일', re: /(?<!\d)(?!000000)\d{6}-[*＊●]{4,7}/g, to: (v) => `000000${v.slice(6)}` },
  { what: '주소', re: ADDRESS, keep: (v) => ADDRESSES.includes(v), to: (v) => ADDRESSES.find((a) => v.startsWith(a)) ?? RECORD_PLACEHOLDER.address },
  { what: '납세자 관리번호', re: /(?<!\d)(?!0{18})\d{18}(?!\d)/g, to: () => '0'.repeat(18) },
  { what: '휴대폰 번호', re: /(?<!\d)01[016789]-?\d{3,4}-?\d{4}(?!\d)/g, to: (v) => (v.includes('-') ? RECORD_PLACEHOLDER.phone : RECORD_PLACEHOLDER.phone.replace(/\D/g, '')) },
  { what: '메일 주소', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, keep: publicMail, to: () => RECORD_PLACEHOLDER.email },
];

const kept = (r: (typeof RULES)[number], v: string) => ALLOWED.has(v) || (r.keep?.(v) ?? false);

/** 녹화 글에 남은 개인·사업자 값(자리값·공공기관 메일 빼고). 녹화 저장소에 넣기 전과 재생 시험이 같은 검사를 쓴다. */
export function privacyFindings(text: string): string[] {
  const out = new Set<string>();
  for (const r of RULES) for (const m of text.matchAll(r.re)) if (!kept(r, m[0])) out.add(`${r.what} ${m[0].slice(0, 3)}…`);
  return [...out];
}

/** privacyFindings가 찾는 값을 모두 자리값으로 바꾼다. 녹화기가 쓰는 모든 글이 이것을 거친다. */
export function scrubPrivacy(s: string): string {
  let out = s;
  for (const r of RULES) out = out.replace(r.re, (v) => (kept(r, v) ? v : r.to(v)));
  return out;
}
