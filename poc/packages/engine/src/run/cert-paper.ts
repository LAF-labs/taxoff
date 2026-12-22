import { bizNoKind } from '@sax/db';
import { extractDocMeta } from '../docmeta/index.ts';

/** 이 증명서를 누가 신청했는가. app: 이 앱이 눌렀다. unsure: 앱이 누른 뒤 사람에게 넘겼거나 접수 시각으로만 찾았다. hand: 이 앱이 누른 것이 아니다. */
export type FiledBy = 'app' | 'unsure' | 'hand';

export interface AskedPaper {
  docType: string;
  inputs: Readonly<Record<string, string>>;
  bizNo: string;
  corpNo: string | null;
}

export interface PaperReading {
  /** same: 적힌 내용이 부탁한 것과 모두 같다. different: 하나라도 다르다. unknown: 읽지 못한 것이 있다. */
  verdict: 'same' | 'different' | 'unknown';
  /** 종이에서 읽은 연도·기간과 주민번호 공개(「2023년」, 「2023년 1기~2024년 2기 (주민번호 공개)」). 하나도 못 읽었으면 빈 글. */
  about: string;
}

/** 받아 둔 원본을 읽고 보관하는 포트. 글자에는 주민등록번호가 있을 수 있어 로그·저널·AI에 넘기지 않는다. */
export interface CertPaperPort {
  /** 받아 둔 원본의 글자 층. 못 읽으면 null. 파일은 그대로 둔다. */
  text(fileId: string): Promise<string | null>;
  /** 부탁한 것과 다른 증명서를 종이에 적힌 대로 이름 붙여 보관함에 넣고 받아 둔 파일을 지운다. */
  keep(fileId: string, o: { docType: string; about: string }): Promise<boolean>;
}

type Match = PaperReading['verdict'];

/** 서류 이름은 신청 목록에서 이미 같고, 용도와 제출처는 국세 증명서 종이에 적히지 않는다. */
const NOT_ON_PAPER: ReadonlySet<string> = new Set(['certDoc', 'certLanguage', 'purpose', 'submitTo']);
const READ_ON_PAPER: ReadonlySet<string> = new Set(['fiscalYear', 'periodStartYear', 'periodStartHalf', 'periodEndYear', 'periodEndHalf', 'rrnDisclosure']);
/** 양식에 연도나 기간 칸이 없는 증명서. */
const NO_PERIOD: ReadonlySet<string> = new Set(['biz_registration_cert', 'national_tax_cert', 'closure_fact_cert', 'suspension_fact_cert', 'model_taxpayer_cert', 'unit_branch_cert']);

/** 양식에서 연도나 기간을 고르는 증명서인가. 이런 증명서는 한 해가 거절되거나 발급돼도 다른 해는 따로다. */
export const certByYear = (docType: string): boolean => !NO_PERIOD.has(docType);

const LABEL_GAP = String.raw`[:|()\[\]·]*(?:제\d{1,3}기)?[:|()\[\]·]*`;
const DATE = String.raw`(20\d{2})[년.\-/](\d{1,2})[월.\-/](\d{1,2})(?:일|\.)?`;
const RANGE = new RegExp(String.raw`${DATE}(?:부터|[~∼〜\-–—])${DATE}`, 'g');
const FISCAL = new RegExp(String.raw`(?:사업|과세|귀속)(?:연|년)도${LABEL_GAP}(?:${DATE}(?:부터|[~∼〜\-–—])${DATE}|(20\d{2})(?!\d|[.\-/]))`, 'g');
const FISCAL_LABEL = /(?:사업|과세|귀속)(?:연|년)도/;
const HALF = /(20\d{2})년?도?제?([12])기/g;
const MASK = String.raw`[*●○•xX]`;
const MASKED_RRN = new RegExp(String.raw`(?:\d{6}|${MASK}{6})-\d?${MASK}{6,7}`);
const FULL_RRN = /\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])-\d{7}/g;

/** 사업연도 칸이 모두 같은 해 하나를 가리킬 때만 그 해다. 해를 넘는 사업연도는 어느 해로 부르는지 종이만으로 모른다. 칸 이름과 값이 떨어져 나오면 종이의 기간들로 본다. */
function fiscalYear(t: string): string | null {
  const labelled = [...t.matchAll(FISCAL)].flatMap((m) => (m[7] ? [m[7]] : [m[1]!, m[4]!]));
  const years = new Set(labelled.length || !FISCAL_LABEL.test(t) ? labelled : [...t.matchAll(RANGE)].flatMap((m) => [m[1]!, m[4]!]));
  return years.size === 1 ? [...years][0]! : null;
}

interface Half {
  year: number;
  half: 1 | 2;
}
const order = (h: Half) => h.year * 2 + h.half;

/** 과세기간 줄들의 처음과 끝. */
function period(t: string): { from: Half; to: Half } | null {
  if (!t.includes('과세기간')) return null;
  const at = (y: string, m: string): Half => ({ year: Number(y), half: Number(m) <= 6 ? 1 : 2 });
  const ranges = [...t.matchAll(RANGE)].map((m) => [at(m[1]!, m[2]!), at(m[4]!, m[5]!)] as const);
  const halves = ranges.length ? ranges.flat() : [...t.matchAll(HALF)].map((m): Half => ({ year: Number(m[1]), half: m[2] === '1' ? 1 : 2 }));
  if (!halves.length) return null;
  const sorted = halves.toSorted((a, b) => order(a) - order(b));
  return { from: sorted[0]!, to: sorted.at(-1)! };
}

/** 주민등록번호가 다 보이는가. 법인등록번호는 가리지 않는 번호라 사람의 번호가 아니다. */
function residentNo(t: string, a: AskedPaper): 'shown' | 'hidden' | 'absent' | null {
  const corpNo = a.corpNo?.replace(/\D/g, '') ?? '';
  const full = [...t.matchAll(FULL_RRN)].map((m) => m[0].replace('-', '')).filter((n) => n !== corpNo);
  const masked = MASKED_RRN.test(t);
  if (!['individual', 'exempt'].includes(bizNoKind(a.bizNo) ?? '')) {
    if (full.length) return corpNo && !masked ? 'shown' : null;
    return masked ? 'hidden' : corpNo && t.includes(`${corpNo.slice(0, 6)}-${corpNo.slice(6)}`) ? 'absent' : null;
  }
  if (full.length) return masked ? null : 'shown';
  return masked ? 'hidden' : null;
}

const halfName = (h: Half) => `${h.year}년 ${h.half}기`;
const is = (same: boolean): Match => (same ? 'same' : 'different');

/** 받은 원본의 글자가 부탁한 증명서인지 본다. */
export function readCertPaper(text: string | null, a: AskedPaper): PaperReading {
  if (!text) return { verdict: 'unknown', about: '' };
  const t = text.normalize('NFKC').replace(/\s/g, '');
  const meta = extractDocMeta(text);
  const matches: Match[] = [];
  if (meta.kind === 'english_cert') matches.push('different');
  else if (meta.docType && meta.docType !== a.docType) matches.push('unknown');
  if (meta.subjectBizNo.value) matches.push(is(meta.subjectBizNo.value === a.bizNo.replace(/\D/g, '')));

  const names: string[] = [];
  const i = a.inputs;
  if (i.fiscalYear !== undefined) {
    const year = fiscalYear(t);
    if (year) names.push(`${year}년`);
    matches.push(year ? is(year === i.fiscalYear) : 'unknown');
  }
  if (i.periodStartYear !== undefined) {
    const p = period(t);
    if (p) names.push(order(p.from) === order(p.to) ? halfName(p.from) : `${halfName(p.from)}~${halfName(p.to)}`);
    matches.push(p ? is(halfName(p.from) === `${i.periodStartYear}년 ${i.periodStartHalf}` && halfName(p.to) === `${i.periodEndYear}년 ${i.periodEndHalf}`) : 'unknown');
  }
  if (certByYear(a.docType) && i.fiscalYear === undefined && i.periodStartYear === undefined) matches.push('unknown');
  const no = residentNo(t, a);
  if (no === 'shown') names.push('(주민번호 공개)');
  if (no !== 'absent') matches.push(no ? is((no === 'shown') === (i.rrnDisclosure === '공개')) : 'unknown');
  if (Object.keys(i).some((k) => !NOT_ON_PAPER.has(k) && !READ_ON_PAPER.has(k))) matches.push('unknown');

  const verdict = matches.includes('different') ? 'different' : matches.includes('unknown') ? 'unknown' : 'same';
  return { verdict, about: names.join(' ') };
}
