import { fixJosa } from './fill.ts';

export const INSTANT_CERTS = [
  { code: 'H-30', id: 'hometax.cert.income_amount', docType: 'income_amount_cert', menuCode: '4315011000', name: '소득금액증명', label: '소득금액증명' },
  { code: 'H-31', id: 'hometax.cert.tax_paid_history', docType: 'tax_paid_history_cert', menuCode: '4315010200', name: '납부내역증명(납세사실증명)', label: '납부내역증명' },
  { code: 'H-32', id: 'hometax.cert.closure', docType: 'closure_fact_cert', menuCode: '4315011700', name: '폐업사실증명', label: '폐업사실증명' },
  { code: 'H-33', id: 'hometax.cert.suspension', docType: 'suspension_fact_cert', menuCode: '4315011900', name: '휴업사실증명', label: '휴업사실증명' },
  { code: 'H-34', id: 'hometax.cert.exempt_revenue', docType: 'exempt_revenue_cert', menuCode: '4315010600', name: '부가가치세 면세사업자 수입금액증명', label: '면세사업자 수입금액증명' },
  { code: 'H-35', id: 'hometax.cert.model_taxpayer', docType: 'model_taxpayer_cert', menuCode: '4315010400', name: '모범납세자증명', label: '모범납세자증명' },
  { code: 'H-36', id: 'hometax.cert.unit_branch', docType: 'unit_branch_cert', menuCode: '4315010700', name: '사업자단위과세 적용 종된사업장증명', label: '종된사업장증명' },
  { code: 'H-37', id: 'hometax.cert.eitc_receipt', docType: 'eitc_receipt_cert', menuCode: '4315010100', name: '근로(자녀)장려금 수급사실 증명', label: '장려금 수급사실 증명' },
  { code: 'H-38', id: 'hometax.cert.pension_deduction', docType: 'pension_deduction_cert', menuCode: '4315011600', name: '연금보험료등 소득·세액 공제확인서', label: '연금보험료 공제확인서' },
  { code: 'H-39', id: 'hometax.cert.income_isa', docType: 'income_isa_cert', menuCode: '4315011100', name: '소득확인증명서(개인종합자산관리계좌가입)', label: '소득확인증명서(ISA)' },
  { code: 'H-40', id: 'hometax.cert.income_coop', docType: 'income_coop_cert', menuCode: '4315012000', name: '소득확인증명서(조합 등 출자금·예탁금 과세특례 신청용)', label: '소득확인증명서(조합 출자금)' },
  { code: 'H-41', id: 'hometax.cert.income_youth_leap', docType: 'income_youth_leap_cert', menuCode: '4315011200', name: '소득확인증명서(청년도약계좌 가입 및 과세특례 신청용)', label: '소득확인증명서(청년도약계좌)' },
  { code: 'H-42', id: 'hometax.cert.income_youth_housing', docType: 'income_youth_housing_cert', menuCode: '4315011300', name: '소득확인증명서(청년우대형주택청약종합저축 가입 및 과세특례 신청용)', label: '소득확인증명서(청년주택청약)' },
  { code: 'H-43', id: 'hometax.cert.income_youth_fund', docType: 'income_youth_fund_cert', menuCode: '4315011400', name: '소득확인증명서(청년형 장기집합투자증권저축 가입 및 과세특례 신청용)', label: '소득확인증명서(청년형 장기집합투자)' },
  { code: 'H-44', id: 'hometax.cert.income_youth_hope', docType: 'income_youth_hope_cert', menuCode: '4315011500', name: '소득확인증명서(청년희망적금 가입 및 과세특례 신청용)', label: '소득확인증명서(청년희망적금)' },
  { code: 'H-45', id: 'hometax.cert.income_youth_future', docType: 'income_youth_future_cert', menuCode: '4315012100', name: '소득확인증명서(청년미래적금 가입 및 과세특례 신청용)', label: '소득확인증명서(청년미래적금)' },
] as const;
export type InstantCertDocType = (typeof INSTANT_CERTS)[number]['docType'];

const PERSONAL_LOGIN: ReadonlySet<string> = new Set(['H-30', 'H-35', 'H-37', 'H-38', 'H-39', 'H-40', 'H-41', 'H-42', 'H-43', 'H-44', 'H-45']);

export type CertCode = `H-${string}` | `G-${string}`;
export type CertDocType = 'biz_registration_cert' | 'national_tax_cert' | 'vat_tax_base_cert' | 'financial_statements_cert' | InstantCertDocType | 'resident_copy' | 'resident_abstract' | 'localtax_cert';
export type CertPortal = 'hometax' | 'gov24';
export const PORTAL_NAME: Readonly<Record<CertPortal, string>> = { hometax: '홈택스', gov24: '정부24' };

export interface CertDocDef {
  code: CertCode;
  playbookId: string;
  name: string;
  label: string;
  docType: CertDocType;
  match: RegExp;
  paper: { title: RegExp; body?: RegExp };
  portal: CertPortal;
  picks: { purposes: readonly string[]; submitTo: readonly string[]; defaults: { purpose: string; submitTo: string } } | null;
  extra?: (today: string, said: string) => Record<string, string>;
  /** extra가 사장님 말에서 고르는 칸의 값들. 폰이 보낸 값은 이 안에 있어야 받는다 */
  extraValues?: Readonly<Record<string, readonly string[]>>;
  quick?: boolean;
  noRrn?: true;
  personalLogin?: true;
  solePersonalLogin?: true;
  soleOnly?: true;
}

export const RRN_CHOICES = ['비공개', '공개'] as const;
export const RRN_LABEL: Readonly<Record<(typeof RRN_CHOICES)[number], string>> = { 비공개: '뒷자리 가림', 공개: '모두 보임' };
export const CERT_PICK_KEYS = ['purpose', 'submitTo', 'rrnDisclosure'] as const;
export type CertPickKey = (typeof CERT_PICK_KEYS)[number];
export const CERT_PICK_LABEL: Readonly<Record<CertPickKey, string>> = { purpose: '사용 용도', submitTo: '제출처', rrnDisclosure: '주민번호 공개' };

const PURPOSES_COMMON = ['입찰, 계약용', '수금용', '관공서제출용', '대출용', '여권또는비자신청용', '건강보험·국민연금공단제출용', '금융기관제출용', '신용카드발급용', '기타'] as const;
const SUBMIT_COMMON = ['금융기관', '관공서', '조합/협회', '거래처', '학교', '외교부/재외공관/재외동포청', '기타'] as const;

const MATCH: Readonly<Record<(typeof INSTANT_CERTS)[number]['code'], RegExp>> = {
  'H-30': /소득\s*금액\s*증명|소득\s*증명원?/,
  'H-31': /^(?!.*지방세).*(납부\s*내역|납세\s*사실)/,
  'H-32': /폐업\s*(사실)?\s*증명/,
  'H-33': /휴업\s*(사실)?\s*증명/,
  'H-34': /수입\s*금액\s*증명/,
  'H-35': /모범\s*납세/,
  'H-36': /종된\s*사업장/,
  'H-37': /장려금\s*(수급|받은)/,
  'H-38': /연금\s*보험료.*공제|공제\s*확인서/,
  'H-41': /도약\s*계좌/,
  'H-42': /청약/,
  'H-43': /집합\s*투자|펀드/,
  'H-44': /희망\s*적금/,
  'H-45': /미래\s*적금/,
  'H-40': /출자금|예탁금/,
  'H-39': /(?<![A-Za-z])ISA(?![A-Za-z])|개인\s*종합\s*자산/i,
};

const PAPER: Readonly<Record<keyof typeof MATCH, RegExp>> = {
  'H-30': /소득금액증명/,
  'H-31': /납부내역증명|납세사실증명/,
  'H-32': /폐업사실증명/,
  'H-33': /휴업사실증명/,
  'H-34': /면세사업자수입금액증명/,
  'H-35': /모범납세자증명/,
  'H-36': /종된사업장증명/,
  'H-37': /장려금수급사실증명/,
  'H-38': /연금보험료.{0,8}공제확인서/,
  'H-41': /소득확인증명서.{0,3}청년도약계좌/,
  'H-42': /소득확인증명서.{0,3}청년우대형주택청약/,
  'H-43': /소득확인증명서.{0,3}청년형장기집합투자/,
  'H-44': /소득확인증명서.{0,3}청년희망적금/,
  'H-45': /소득확인증명서.{0,3}청년미래적금/,
  'H-40': /소득확인증명서.{0,3}조합/,
  'H-39': /소득확인증명서.{0,3}개인종합자산관리계좌/,
};

const lastYear = (today: string) => String(Number(today.slice(0, 4)) - 1);

const NOT_MONTH = String.raw`(?!\s*\d{1,2}\s*월)`;
const YEAR_SAID = new RegExp(String.raw`(20\d{2})\s*년${NOT_MONTH}|(재작년|제작년)${NOT_MONTH}|(작년|지난해|전년)${NOT_MONTH}|(올해|금년|이번\s*해)${NOT_MONTH}`, 'gu');
const HALF_SAID = /(?<![\d.])([12])\s*기|(상)반기|(하)반기/gu;

export const CERT_PERIOD_VALUE: Readonly<Record<string, RegExp>> = {
  periodStartYear: /^20\d{2}$/,
  periodEndYear: /^20\d{2}$/,
  fiscalYear: /^20\d{2}$/,
  periodStartHalf: /^[12]기$/,
  periodEndHalf: /^[12]기$/,
};

function yearsSaid(said: string, today: string): string[] {
  const now = Number(today.slice(0, 4));
  return [...said.matchAll(YEAR_SAID)].map((m) => m[1] ?? String(now - (m[2] ? 2 : m[3] ? 1 : 0)));
}

function halvesSaid(said: string): Array<'1기' | '2기'> {
  return [...said.matchAll(HALF_SAID)].map((m) => (m[1] ? `${m[1]}기` : m[2] ? '1기' : '2기') as '1기' | '2기');
}

function vatPeriod(today: string, said: string): Record<string, string> {
  const ys = yearsSaid(said, today);
  const hs = halvesSaid(said);
  const defaults = { periodStartYear: lastYear(today), periodStartHalf: '1기', periodEndYear: lastYear(today), periodEndHalf: '2기' };
  if ((!ys.length && !hs.length) || ys.length > 2 || hs.length > 2 || (ys.length === 2 && hs.length === 1)) return defaults;
  const year = ys[0] ?? lastYear(today);
  const [y1, y2] = ys.length === 2 ? [ys[0]!, ys[1]!] : [year, year];
  const [h1, h2] = hs.length === 2 ? hs : hs.length === 1 ? [hs[0]!, hs[0]!] : (['1기', '2기'] as const);
  const [start, end] = `${y1}${h1}` <= `${y2}${h2}` ? [[y1, h1], [y2, h2]] : [[y2, h2], [y1, h1]];
  return { periodStartYear: start![0]!, periodStartHalf: start![1]!, periodEndYear: end![0]!, periodEndHalf: end![1]! };
}

export const LOCALTAX_PURPOSE = '제출용';
const LOCALTAX_PURPOSES: ReadonlyArray<[RegExp, string]> = [
  [/입찰|계약/, '입찰, 계약용'],
  [/대출/, '대출용'],
  [/은행|금융/, '금융기관 제출용'],
  [/관공서|구청|시청|주민센터|관청/, '관공서 제출용'],
  [/수금|대금|거래처/, '대금 수령용'],
  [/해외\s*이주|이민|비자|여권/, '해외이주용'],
];

export const CERT_DOCS: readonly CertDocDef[] = [
  {
    code: 'H-03', playbookId: 'hometax.cert.biz_registration', name: '사업자등록증명', label: '사업자등록증명', docType: 'biz_registration_cert',
    match: /사업자\s*등록\s*증명/, paper: { title: /사업자등록증명/, body: /^(?=.*사업자등록일)(?=.*증명합니다).*세무서장/ }, quick: true, portal: 'hometax', picks: { purposes: PURPOSES_COMMON, submitTo: SUBMIT_COMMON, defaults: { purpose: '금융기관제출용', submitTo: '금융기관' } },
  },
  {
    code: 'H-04', playbookId: 'hometax.cert.taxpayment', name: '납세증명서', label: '납세증명서', docType: 'national_tax_cert',
    match: /^(?!.*지방세).*(납세\s*증명|국세\s*완납)/, paper: { title: /(?<!지방세)납세증명서/, body: /^(?=.*국세징수법).*체납/ },
    portal: 'hometax', picks: { purposes: ['대금수령', '관공서 제출', '금융기관 제출', '입찰 참가', '해외이주', '기타'], submitTo: ['관공서', '금융기관', '공공기관', '기타'],
    defaults: { purpose: '금융기관 제출', submitTo: '금융기관' } },
    noRrn: true, solePersonalLogin: true,
  },
  {
    code: 'H-08', playbookId: 'hometax.cert.vat_tax_base', name: '부가가치세 과세표준증명', label: '부가세 과세표준증명', docType: 'vat_tax_base_cert',
    match: /과세\s*표준\s*증명|부가(가치)?세\s*(과표|증명)/, paper: { title: /부가가치세과세표준증명/ }, quick: true, portal: 'hometax', picks: { purposes: PURPOSES_COMMON, submitTo: SUBMIT_COMMON, defaults: { purpose: '금융기관제출용', submitTo: '금융기관' } },
    extra: vatPeriod,
  },
  {
    code: 'H-09', playbookId: 'hometax.cert.financial_statements', name: '표준재무제표증명', label: '표준재무제표증명', docType: 'financial_statements_cert',
    match: /재무\s*제표\s*증명|표준\s*재무/, paper: { title: /표준재무제표증명/ }, quick: true, portal: 'hometax', picks: { purposes: PURPOSES_COMMON, submitTo: SUBMIT_COMMON, defaults: { purpose: '금융기관제출용', submitTo: '금융기관' } },
    extra: (today, said) => {
      const ys = yearsSaid(said, today);
      return { fiscalYear: ys.length === 1 ? ys[0]! : lastYear(today) };
    },
  },
  ...(Object.keys(MATCH) as Array<keyof typeof MATCH>).map((code): CertDocDef => {
    const d = INSTANT_CERTS.find((x) => x.code === code)!;
    return { code, playbookId: d.id, name: d.label, label: d.label, docType: d.docType, match: MATCH[code], paper: { title: PAPER[code] }, portal: 'hometax', picks: { purposes: PURPOSES_COMMON, submitTo: SUBMIT_COMMON, defaults: { purpose: '금융기관제출용', submitTo: '금융기관' } }, ...(PERSONAL_LOGIN.has(code) ? { personalLogin: true as const } : {}) };
  }),
  {
    code: 'G-01', playbookId: 'gov24.resident.copy', name: '주민등록표 등본', label: '주민등록표 등본', docType: 'resident_copy',
    match: /^(?!.*(?:등기|대장|호적|가족\s*관계)).*등본/, paper: { title: /주민등록표\(?등본/ }, quick: true, portal: 'gov24', picks: null, noRrn: true,
  },
  {
    code: 'G-02', playbookId: 'gov24.resident.abstract', name: '주민등록표 초본', label: '주민등록표 초본', docType: 'resident_abstract',
    match: /^(?!.*(?:등기|대장|호적|가족\s*관계)).*초본/, paper: { title: /주민등록표\(?초본/ }, portal: 'gov24', picks: null, noRrn: true,
  },
  {
    code: 'G-03', playbookId: 'gov24.localtax.cert', name: '지방세 납세증명서', label: '지방세 납세증명서', docType: 'localtax_cert',
    match: /지방세\s*(?:납세|완납|납부\s*(?:증명|확인))/, paper: { title: /지방세납세증명/ }, portal: 'gov24', picks: null, noRrn: true, soleOnly: true,
    extraValues: { purpose: [LOCALTAX_PURPOSE, ...LOCALTAX_PURPOSES.map(([, v]) => v)] },
    extra: (_today, said) => ({ purpose: LOCALTAX_PURPOSES.find(([re]) => re.test(said))?.[1] ?? LOCALTAX_PURPOSE }),
  },
];

const PURPOSE_WORDS: ReadonlyArray<[RegExp, readonly string[], readonly string[]]> = [
  [/입찰|계약/, ['입찰, 계약용', '입찰 참가'], ['거래처', '관공서']],
  [/대출/, ['대출용', '금융기관제출용', '금융기관 제출'], ['금융기관']],
  [/은행|금융/, ['금융기관제출용', '금융기관 제출'], ['금융기관']],
  [/관공서|구청|시청|주민센터|관청/, ['관공서제출용', '관공서 제출'], ['관공서']],
  [/수금|대금|거래처/, ['수금용', '대금수령'], ['거래처', '기타']],
  [/카드/, ['신용카드발급용'], ['금융기관']],
  [/비자|여권/, ['여권또는비자신청용'], ['외교부/재외공관/재외동포청']],
  [/건강보험|국민연금|공단/, ['건강보험·국민연금공단제출용'], ['관공서', '공공기관']],
  [/해외\s*이주|이민/, ['해외이주'], ['기타']],
];

export const CERT_DOCS_SHOWN: readonly CertDocDef[] = CERT_DOCS.filter((d) => d.quick);

export function certDocOf(text: string): CertDocDef | null {
  return CERT_DOCS.find((d) => d.match.test(text)) ?? null;
}

/** 이번 말이 부른 증명서가 doc가 아니면 부른 것을 준다("납세증명서"는 지방세 납세증명서가 아니다). 부르지 않았거나 맞거나 "A 말고 B"처럼 마다한 말이 있으면 null */
export function otherCertSaid(line: string, doc: CertDocDef | null): CertDocDef | null {
  return !doc || doc.match.test(line) || /말고|아니/u.test(line) ? null : certDocOf(line);
}

export const needsPersonalLogin = (doc: CertDocDef, soleProprietor: boolean): boolean => !!doc.personalLogin || (!!doc.solePersonalLogin && soleProprietor);

export const personalLoginText = (doc: CertDocDef): string => `${doc.label}${fixJosa(doc.label, '은 대표자 개인 인증서로 홈택스에서 받아야 해요.')}`;

export function certDocByCode(code: string): CertDocDef | null {
  return CERT_DOCS.find((d) => d.code === code || d.playbookId === code) ?? null;
}

export function certInputsFor(doc: CertDocDef, text: string, today: string, said = text): Record<string, string> {
  const picks = doc.picks;
  if (!picks) return doc.extra ? doc.extra(today, said) : {};
  let purpose = picks.defaults.purpose;
  let submitTo = picks.defaults.submitTo;
  for (const [re, ps, ss] of PURPOSE_WORDS) {
    if (!re.test(text)) continue;
    const p = ps.find((x) => picks.purposes.includes(x));
    if (p) {
      purpose = p;
      submitTo = ss.find((x) => picks.submitTo.includes(x)) ?? submitTo;
    }
    break;
  }
  return { purpose, submitTo, ...(doc.noRrn ? {} : { rrnDisclosure: RRN_CHOICES[0] }), ...(doc.extra ? doc.extra(today, said) : {}) };
}

export function certChoices(doc: CertDocDef): Partial<Record<CertPickKey, readonly string[]>> {
  if (!doc.picks) return {};
  return { purpose: doc.picks.purposes, submitTo: doc.picks.submitTo, ...(doc.noRrn ? {} : { rrnDisclosure: RRN_CHOICES }) };
}

export const certPickText = (key: CertPickKey, value: string): string => (key === 'rrnDisclosure' ? (RRN_LABEL[value as (typeof RRN_CHOICES)[number]] ?? value) : value);
