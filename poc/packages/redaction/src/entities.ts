
export const ENTITY_KINDS = ['APPROVAL', 'CARD', 'RRN', 'CORPNO', 'DLN', 'BIZNO', 'NHIS', 'PHONE', 'EMAIL', 'PASSPORT', 'ACCT', 'ADDR', 'AMT', 'NAME'] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];

const S = '[-. ]?';
const S_WIDE = '(?: ?- ?|[. ])?';
const D = '(?<![\\d])';
const E = '(?![\\d])';

const DATE_RE = /(?<!\d)(?:19|20)\d{2}([-./ ])(?:0?[1-9]|1[0-2])\1(?:0?[1-9]|[12]\d|3[01])(?!\d|,\d{3}|[십백천만억조원])|(?<![\d:])(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?![\d:])/g;
const digits = (s: string) => s.replace(/\D/g, '').length;

/** 금액 바로 뒤에 붙는 말 */
export const AMOUNT_TAIL = '(?:으로|로|에|을|를|이|가|은|는|도|만|짜리|정도|쯤|씩|어치|요|이요|예요|이에요|입니다)(?![가-힣])';
/** 여기서 끝나는 원("원이야", "원까지"). "원단", "원인 조사"는 아니다 */
export const WON_END = `원(?=$|[^가-힣]|${AMOUNT_TAIL}|짜리|정도|쯤|씩|어치|까지|부터|에서|밖에|보다|처럼|이[야고며면라니지잖었나]|인[데가지]|[정임대](?![가-힣])|끊|발행|발급|해)`;
/** 띄어 쓴 원은 거기서 끝날 때만 돈이다("이천 원단"은 아니다) */
export const WON = `(?:원|\\s+${WON_END})`;
/** 계좌번호나 견적번호 뒤에 띄어 쓴 금액("110-123-456789 3백만원")의 앞 숫자 */
const MONEY_NEXT = ` (?:\\d+,\\d{3}|\\d[\\d,.]*(?:${WON}|\\s?[십백천만억]+(?:$|[^가-힣]|[일이삼사오육칠팔구]|원|${AMOUNT_TAIL})))`;

export interface NumericRule {
  kind: EntityKind;
  re: RegExp;
  reject?: (m: string) => boolean;
  allowDates?: boolean;
}

/** 숫자형 식별자 규칙. 마스킹·트립와이어 공용. */
export const NUMERIC_RULES: NumericRule[] = [
  { kind: 'APPROVAL', re: new RegExp(`${D}\\d{8}-?\\d{8}-?[0-9A-Za-z]{8}(?![0-9A-Za-z])`, 'g') },
  { kind: 'CARD', re: new RegExp(`${D}\\d{4}${S}(?:\\d{4}|\\*{4})${S}(?:\\d{4}|\\*{4})${S}\\d{4}${E}|${D}3[47]\\d{2}${S}\\d{6}${S}\\d{5}${E}`, 'g') },
  { kind: 'RRN', re: new RegExp(`${D}\\d{6}${S_WIDE}[1-8]\\d{6}${E}`, 'g') },
  { kind: 'CORPNO', re: new RegExp(`${D}\\d{6}${S_WIDE}\\d{7}${E}`, 'g') },
  { kind: 'DLN', re: new RegExp(`${D}\\d{2}-\\d{2}-\\d{6}-\\d{2}${E}`, 'g') },
  { kind: 'NHIS', re: new RegExp(`${D}\\d-\\d{10}${E}`, 'g') },
  { kind: 'BIZNO', re: new RegExp(`${D}\\d{3}${S}\\d{2}${S}\\d{5}${E}`, 'g') },
  { kind: 'PHONE', re: new RegExp(`(?:\\+82[- ]?|${D}0)(?:10|1[16789]|2|[3-6][1-5]|70|50[2-8])[-. ]?\\d{3,4}[-. ]?\\d{4}${E}|${D}1[5-9]\\d{2}-\\d{4}${E}`, 'g') },
  {
    kind: 'ACCT',
    re: new RegExp(`${D}(?:\\d{10,14}|\\d{2,6}[-. ]\\d{2,6}(?!${MONEY_NEXT})[-. ]\\d{2,7}(?:(?!${MONEY_NEXT})[-. ]\\d{1,3})?)${E}`, 'g'),
    reject: (m) => /\D/.test(m) && (digits(m) < 10 || digits(m) > 14),
  },
];

export const EMAIL_RE = /[\p{L}\p{N}._%+-]{1,254}@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
export const PASSPORT_RE = /(?<![A-Za-z0-9])[A-Z]{1,2}\d{7,8}(?![0-9])/g;

const LEADING_UNITS = '(?:\\d+(?:\\.\\d+)?[천백십]\\s?)*';
/** 세는 말이 여기서 끝난다. "5000 개발비"의 개, "300만 장비"의 장처럼 다른 낱말의 첫 글자는 세는 말이 아니다 */
export const BARE_END = '(?=$|[^가-힣]|씩|짜리|째|가량|정도|이상|이하|미만)';
export const COUNTER_END = `(?:${BARE_END}|(?=${AMOUNT_TAIL}))`;
const counters = (thing: string, end: string) => `(?:(?:명|개|장|권|마리|세대|시간|개월|년|km|킬로|미터|${thing})${COUNTER_END}|(?:회|번|곳|대|평|분)${end}|개(?:소|사|국|입|들이)|년(?:차|치|식)|회(?:차|분)|(?:명|개월|시간)(?:분|치)|평형)`;
export const AMOUNT_COUNTER = counters('건|가구', COUNTER_END);
/** 만이나 억으로 쓴 수를 센 말. "50만 가구", "300만 건"은 그 금액의 물건이나 거래이고, "30만 회로", "30만 대가"는 조사가 붙은 말이 아니라 다른 낱말이다 */
const BIG_COUNTER = counters('(?<! )(?:건|가구)', BARE_END);
export const AMOUNT_RE = new RegExp(
  [
    `(?<!\\d[,.]?)(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?조(?:\\s?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?(?:[천백십]?억|[천백십]?만|천|백)?)*(?:${WON}|(?<=[억만천백]))`,
    `(?<!\\d,?)${LEADING_UNITS}(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?\\s*(?:[천백십]?만|억|천|백)?${WON}`,
    `(?<!\\d[,.]?)${LEADING_UNITS}(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?(?:억|[천백십]?만)(?!큼)(?:\\s?\\d+(?:\\.\\d+)?(?:억|[천백십]?만|천|백))*(?:\\s?\\d{1,4}(?=${WON}))?(?!(?:\\d[\\d,]*)?\\s?${BIG_COUNTER})(?:${WON})?`,
    '(?<!\\d,?)\\d{1,3}(?:,\\d{3})+(?!\\d|,\\d)',
    `(?<![가-힣])(?!구조\\s*원)[일이삼사오육륙칠팔구십백천]+조(?:\\s?[영공일이삼사오육륙칠팔구십백천만억]+)?${WON}`,
    `(?<![가-힣])[영공일이삼사오육륙칠팔구십백천만억]+[만억천백](?:\\s?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?(?:[천백십]?만|억|천|백)?)+${WON}`,
    `(?:[영공일이삼사오육륙칠팔구십백천만억]{2,}|(?<![가-힣])[십백천만억](?= [영공일이삼사오육륙칠팔구십백천만억])|(?<![가-힣])[삼사오육륙칠팔구](?= [십백천만억]))(?: [영공일이삼사오육륙칠팔구십백천만억]+)*${WON}`,
    `(?<!\\d[,.]?)\\d[\\d,.]*,[\\d,.]*\\d\\s*(?:[천백십]*[만억](?:${WON})?|[천백십]?${WON})`,
    `(?<!\\d[,.]?|[\\p{L}/:~*-])\\d(?:[\\d,.]*\\d)?\\s(?:[천백십]?만|억)(?=$|[^가-힣]|${AMOUNT_TAIL})(?!\\s?${BIG_COUNTER})`,
  ].join('|'),
  'gu',
);

const SIDO = '(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주|충청북|충청남|전라북|전라남|경상북|경상남)(?:특별시|광역시|특별자치시|특별자치도|도|시)?';
const SIGUNGU = '[가-힣]{1,6}(?:시|군|구)';
/** 시·도 없이 쓴 시·군·구. "가구 이동 3대", "공구 수리 5곳"은 주소가 아니라서 이름으로만 본다 */
const SIGUNGU_NAME = `(?:(?:수원|성남|의정부|안양|부천|광명|평택|동두천|안산|고양|과천|구리|남양주|오산|시흥|군포|의왕|하남|용인|파주|이천|안성|김포|화성|광주|양주|포천|여주|춘천|원주|강릉|동해|태백|속초|삼척|청주|충주|제천|천안|공주|보령|아산|서산|논산|계룡|당진|전주|군산|익산|정읍|남원|김제|목포|여수|순천|나주|광양|포항|경주|김천|안동|구미|영주|영천|상주|문경|경산|창원|진주|통영|사천|김해|밀양|거제|양산|제주|서귀포|세종)시|(?:기장|달성|군위|강화|옹진|울주|연천|가평|양평|홍천|횡성|영월|평창|정선|철원|화천|양구|인제|고성|양양|보은|옥천|영동|증평|진천|괴산|음성|단양|금산|부여|서천|청양|홍성|예산|태안|완주|진안|무주|장수|임실|순창|고창|부안|담양|곡성|구례|고흥|보성|화순|장흥|강진|해남|영암|무안|함평|영광|장성|완도|진도|신안|의성|청송|영양|영덕|청도|고령|성주|칠곡|예천|봉화|울진|울릉|의령|함안|창녕|남해|하동|산청|함양|거창|합천)군|(?:종로|중|용산|성동|광진|동대문|중랑|성북|강북|도봉|노원|은평|서대문|마포|양천|강서|구로|금천|영등포|동작|관악|서초|강남|송파|강동|서|동|남|북|영도|부산진|동래|해운대|사하|금정|연제|수영|사상|수성|달서|미추홀|연수|남동|부평|계양|제물포|영종|검단|광산|유성|대덕|장안|권선|팔달|영통|수정|중원|분당|만안|동안|상록|단원|덕양|일산동|일산서|처인|기흥|수지|원미|소사|오정|만세|효행|병점|동탄|상당|서원|흥덕|청원|동남|서북|완산|덕진|의창|성산|마산합포|마산회원|진해)구)`;
const ROAD = '[가-힣A-Za-z0-9·]{1,20}(?:(?<!으)로|길|대로)(?:\\s?\\d{1,4}(?:번)?(?:길|가))?';
const DONG = '[가-힣0-9]{1,10}(?:동|읍|면|리|가)';
const BUNJI = '(?:산\\s?)?\\d{1,5}(?:-\\d{1,5})?(?:번지)?';
const UNIT_END = `(?:$|[^가-힣]|${AMOUNT_TAIL})`;
const MM = '(?:0?[1-9]|1[0-2])';
const OF = '(?:분|말|초|자|부터|까지)';
/** 집 번호가 아닌 수: 날짜, 개수("3, 4월", "2, 3개"), 끝이 000인 다섯 자리 금액, 0으로 시작하는 전화번호 */
const NOT_HOUSE_NO = `(?!${[
  `(?:(?:19|20)\\d{2}[-/]${MM}[-/]|${MM}/)(?:0?[1-9]|[12]\\d|3[01])(?![\\d층호동])`,
  `(?:\\d{1,5}-|(?:${MM},\\s?)+)?${MM}(?:월${UNIT_END}|\\s월(?![가-힣\\s])|\\s?월(?:${OF}${UNIT_END}|\\s?\\d))`,
  `(?:\\d{1,5}-|(?:\\d{1,2},\\s?)+)?\\d{1,5}\\s?(?:[년일]${OF}?|[개장건매명권병번]|박스|세트)${UNIT_END}|\\d{1,5}${AMOUNT_COUNTER}`,
  '\\d{2}000(?!\\d)|0',
].join('|')})`;
/** 집 번호가 여기서 끝난다. 금액("123만원", "12,000", "3.5")의 앞 숫자가 아니다 */
const HOUSE_NO_END = '(?!\\d|,\\d{3}(?![-\\d동호층])|\\.\\d|\\s?(?:[천백십]?만|억|원|[십백천조]\\s?[\\d일이삼사오육칠팔구십백천만억원]))';
const HOUSE_NO = `${NOT_HOUSE_NO}${BUNJI}${HOUSE_NO_END}`;
const UNIT_NO = '(?:(?!\\d[\\d,.]*(?:[천백십]?[만억]|원)|[일이삼사오육륙칠팔구십백천만억]+원(?![가-힣]))[가-힣A-Za-z0-9]{1,15}\\s?)?(?:\\d{1,3},\\s?)*\\d{1,5}(?:동|호|층)(?:\\s?\\d{1,5}(?:호|층))?';
const IN_DONG = '[가-힣]{1,4}\\d{0,2}(?:동|읍|면|리)';
const DETAIL = `(?:,?\\s?${UNIT_NO}|,\\s?(?:\\d{1,4}-\\d{1,4}(?![-\\d])|${IN_DONG}\\s?${HOUSE_NO})|\\s?\\(${IN_DONG}(?:,[가-힣A-Za-z0-9\\s]{1,15})?\\)){0,3}`;
export const ADDRESS_RE = new RegExp(
  [
    `${SIDO}(?:\\s?${SIGUNGU}){1,2}(?:\\s?(?:${ROAD}|${DONG}))*(?:\\s?${BUNJI})?${DETAIL}(?:\\s?\\([가-힣0-9,\\s]{1,20}\\))?`,
    `(?<![가-힣\\d])(?!\\d{1,2}일자?로)${ROAD}\\s?${HOUSE_NO}${DETAIL}`,
    `(?<![가-힣])(?:${SIGUNGU_NAME}\\s?){1,2}(?:${DONG}\\s?){1,2}${HOUSE_NO}${DETAIL}`,
    `(?<![가-힣])${DONG}\\s?${BUNJI}번지${DETAIL}`,
  ].join('|'),
  'gu',
);

const HONORIFIC = '(?:님|씨|대표님|대표|사장님|사장|이사님|이사|과장님|과장|부장님|부장|팀장님|팀장|실장님|실장|원장님|원장|선생님|세무사님|세무사|고객님)';
/** 호칭 앞 말이 금액이면 이름이 아니다("35만 오천원에 이사 비용", "3만원이야 사장님"). "백은 원장님"처럼 숫자로 읽히는 글자가 하나뿐이면 이름이다 */
export const NAME_AFTER_RE = new RegExp(`(?<![가-힣])(?!(?:[일이삼사오육칠팔구]?[십백천만억])+(?:${WON_END}|(?:(?<=[일이삼사오육칠팔구십백천만억]{2})${AMOUNT_TAIL})?\\s?${HONORIFIC}))([가-힣]{2,4}?)\\s?(?=${HONORIFIC}(?![가-힣]))`, 'gu');
export const NAME_LABEL_RE = /(?<=(?:성명|이름|대표자|대표자명|예금주|담당자|수신자|신청인|세대주|세대원|받는\s?사람|보내는\s?사람)(?:\s|\s?[:：]\s?))([가-힣]{2,4})(?![가-힣])/gu;
/** 호칭·라벨 문맥이어도 이름이 아닌 일반 명사(확실히 아닌 것). */
export const NAME_STOPWORDS = new Set([
  '고객', '사용자', '회원', '담당자', '관리자', '이용자', '대표', '대표자', '납세자', '신청인', '귀하', '사업자', '거래처', '본인', '세무사',
  '사장', '원장', '선생', '부장', '과장', '팀장', '실장', '이사', '공급자', '공급받는자', '수신자', '발신자', '세대주', '세대원', '예금주',
  '확인', '입력', '선택', '조회', '없음', '해당', '미입력', '필수', '성명', '이름', '주소', '상호',
]);

const KO_DIGIT: Record<string, string> = { 영: '0', 공: '0', 일: '1', 이: '2', 삼: '3', 사: '4', 오: '5', 육: '6', 륙: '6', 칠: '7', 팔: '8', 구: '9' };
const KO_DIGIT_RE = /[영공일이삼사오육륙칠팔구]/g;

export function koreanDigitCopy(s: string): string {
  return s.replace(KO_DIGIT_RE, (c) => KO_DIGIT[c]!);
}

export function hasKoreanDigit(s: string): boolean {
  return /[영공일이삼사오육륙칠팔구]/.test(s);
}

export interface Span {
  start: number;
  end: number;
  kind: EntityKind;
}

const WON_AFTER = /^(?:원|\s원(?![가-힣]))/u;

/** 앞에 쓴 금액의 끝자리("12만5000 26.12.28", "15,000 110-1234567")에서 계좌번호가 시작할 수 없다 */
const TAIL_BEFORE = /(?:\d|(?<![가-힣])[일이삼사오육칠팔구십백천]*)[십백천만억조] ?$/u;
const AMOUNT_HEAD = /(?<![\d.-]|\d[ ,])[1-9]\d{0,2}(?:,\d{3})*,$/;
const inAmountTail = (text: string, start: number, said: string): boolean => {
  const before = text.slice(0, start);
  if (/^\d{3}(?!\d)/.test(said) && AMOUNT_HEAD.test(before)) return true;
  return /^[1-9]\d{0,3} /.test(said) && TAIL_BEFORE.test(before) && (!before.endsWith(' ') || /^\d+ \d+-/.test(said) || dateSpans(said.slice(said.indexOf(' ') + 1)).length > 0);
};

export const dateSpans = (text: string) => [...text.matchAll(DATE_RE)].map((m) => [m.index, m.index + m[0].length] as const);

/** 숫자형 식별자 구간(겹치면 앞 규칙 우선). 구분자 없는 숫자나 띄어 쓴 끝 숫자에 원이 붙으면 금액이라 식별자로 보지 않는다. */
export function numericSpans(text: string): Span[] {
  const out: Span[] = [];
  const dates = dateSpans(text);
  const taken = (a: number, b: number) => out.some((s) => a < s.end && b > s.start);
  const inDate = (a: number, b: number) => dates.some(([s, e]) => a < e && b > s);
  for (const r of NUMERIC_RULES) {
    const re = new RegExp(r.re.source, r.re.flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const start = m.index;
      const end = start + m[0].length;
      if (r.reject?.(m[0]) || (r.kind === 'ACCT' && inAmountTail(text, start, m[0])) || (/(?:^| )\d+$/.test(m[0]) && WON_AFTER.test(text.slice(end, end + 3))) || taken(start, end) || (!r.allowDates && inDate(start, end))) {
        re.lastIndex = start + 1;
        continue;
      }
      out.push({ start, end, kind: r.kind });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * 2차 트립와이어(egress·BYOK, D06 §4 egress 트립와이어, gateway-request 규칙 (6)): 주민번호·사업자번호·카드·계좌 모양.
 * 마스킹을 통과한 텍스트에 다시 돌린다. 한글 숫자 사본도 본다. 숫자 골격(구분자 전부 제거) 검사는 하지 않는다(D06 §2, 오탐).
 */
export function identifierTripwire(normalized: string): EntityKind | null {
  for (const t of [normalized, hasKoreanDigit(normalized) ? koreanDigitCopy(normalized) : null]) {
    if (t === null) continue;
    for (const s of numericSpans(t)) if (s.kind === 'RRN' || s.kind === 'BIZNO' || s.kind === 'CARD' || s.kind === 'ACCT' || s.kind === 'CORPNO') {
      if (s.kind === 'CARD' && t.slice(s.start, s.end).includes('*')) continue;
      return s.kind;
    }
  }
  return null;
}
