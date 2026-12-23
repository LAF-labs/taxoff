import { bizNoKind } from '@sax/db';
import { GOV24_CERTS } from '../cert.ts';
import { extractDocMeta } from '../docmeta/index.ts';

/** 이 증명서를 누가 신청했는가. app: 이 앱이 눌렀다. unsure: 앱이 누른 뒤 사람에게 넘겼거나 접수 시각으로만 찾았다. hand: 이 앱이 누른 것이 아니다. */
export type FiledBy = 'app' | 'unsure' | 'hand';

export interface AskedPaper {
  docType: string;
  inputs: Readonly<Record<string, string>>;
  bizNo: string;
  corpNo: string | null;
}

/** same: 적힌 내용이 부탁한 것과 모두 같다. different: 하나라도 다르다. unknown: 읽지 못한 것이 있다. */
export type PaperVerdict = 'same' | 'different' | 'unknown';

/** 받아 둔 원본을 읽고 보관하는 포트. 글자에는 주민등록번호가 있을 수 있어 로그·저널·AI에 넘기지 않는다. */
export interface CertPaperPort {
  /** 받아 둔 원본의 글자 층. 못 읽으면 null. 파일은 그대로 둔다. */
  text(fileId: string): Promise<string | null>;
  /** 부탁한 것과 다른 증명서를 보관함에 넣고 받아 둔 파일을 지운다. */
  keep(fileId: string, o: { docType: string }): Promise<boolean>;
}

/** 서류 이름은 신청 목록에서 이미 같고, 용도와 제출처는 종이에 적히지 않는다. 용도가 적히는 서류는 PURPOSE_ON_PAPER로 따로 견준다. */
const NOT_ON_PAPER: ReadonlySet<string> = new Set(['certDoc', 'certLanguage', 'purpose', 'submitTo']);
/** 「증명서의 사용목적」 칸이 있는 증명서. */
const PURPOSE_ON_PAPER: ReadonlySet<string> = new Set(['national_tax_cert']);
const READ_ON_PAPER: ReadonlySet<string> = new Set(['fiscalYear', 'periodStartYear', 'periodStartHalf', 'periodEndYear', 'periodEndHalf', 'rrnDisclosure']);
/** 양식에 연도나 기간 칸이 없는 증명서. */
const NO_PERIOD: ReadonlySet<string> = new Set(['biz_registration_cert', 'national_tax_cert', 'closure_fact_cert', 'suspension_fact_cert', 'model_taxpayer_cert', 'unit_branch_cert']);

/** 양식에서 연도나 기간을 고르는 증명서인가. 이런 증명서는 한 해가 거절되거나 발급돼도 다른 해는 따로다. */
export const certByYear = (docType: string): boolean => !NO_PERIOD.has(docType) && !GOV24_DOC_TYPES.has(docType);

const LABEL_GAP = String.raw`[:|()\[\]·]*(?:제\d{1,3}기)?[:|()\[\]·]*`;
const DATE = String.raw`(20\d{2})[년.\-/](\d{1,2})[월.\-/](\d{1,2})(?:일|\.)?`;
const PURPOSE_BOX = String.raw`(?:\[([^\[\]]?)\]|([□☐■☑☒]))(대금수령|해외이주|부동산신탁등기|기타|그밖의목적)(?:\(([^()]*)\))?`;
const PURPOSES = new RegExp(String.raw`사용목적[:|]*((?:${PURPOSE_BOX})+)`);
const TICKED = /^[√✓✔vV○●■☑☒]$/;
const NOT_TICKED = /^[□☐]?$/;
const RANGE = new RegExp(String.raw`${DATE}(?:부터|[~∼〜\-–—])${DATE}`, 'g');
const FISCAL = new RegExp(String.raw`(?:사업|과세|귀속)(?:연|년)도${LABEL_GAP}(?:${DATE}(?:부터|[~∼〜\-–—])${DATE}|(20\d{2})(?!\d|[.\-/]))`, 'g');
const FISCAL_LABEL = /(?:사업|과세|귀속)(?:연|년)도/;
const HALF = /(20\d{2})년?도?제?([12])기/g;
const MASK = String.raw`[*●○•xX]`;
const MASKED_RRN = new RegExp(String.raw`(?:\d{6}|${MASK}{6})-\d?${MASK}{6,7}`);
/** 주민등록번호나 사업자등록번호 하나만 적는 칸. */
const NO_OR_BIZ_NO = /주민등록번호\(사업자등록번호\)[:|]*(\d{10})(?!\d)/;
const FULL_RRN = /\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])-\d{7}/g;

/** 사업연도 칸이 모두 같은 해 하나를 가리킬 때만 그 해다. 해를 넘는 사업연도는 어느 해로 부르는지 종이만으로 모른다. 칸 이름과 값이 떨어져 나오면 1월 1일부터 12월 31일까지인 기간만 본다. */
function fiscalYear(t: string): string | null {
  const labelled = [...t.matchAll(FISCAL)].flatMap((m) => (m[7] ? [m[7]] : [m[1]!, m[4]!]));
  const years = new Set(labelled.length || !FISCAL_LABEL.test(t) ? labelled : [...t.matchAll(RANGE)].flatMap((m) => (m[1] === m[4] && [m[2], m[3], m[5], m[6]].map(Number).join() === '1,1,12,31' ? [m[1]!] : [])));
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

const letters = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, '');

/**
 * 표시된 사용목적 칸이 부탁한 용도인가. 종이의 칸은 대금수령, 해외이주, 기타뿐이라 양식의 나머지 용도(관공서 제출 등)는 기타 칸에 찍힌 것으로 보고,
 * 그 안에서 어느 것인지는 괄호에 적혀 있을 때만 가린다.
 */
function purpose(t: string, asked: string | undefined): PaperVerdict {
  const boxes = [...(PURPOSES.exec(t)?.[1] ?? '').matchAll(new RegExp(PURPOSE_BOX, 'g'))].map((m) => ({ mark: m[1] ?? m[2]!, name: m[3] === '그밖의목적' ? '기타' : m[3]!, note: letters(m[4] ?? '') }));
  const ticked = boxes.filter((b) => TICKED.test(b.mark));
  if (!asked || ticked.length !== 1 || !boxes.every((b) => TICKED.test(b.mark) || NOT_TICKED.test(b.mark))) return 'unknown';
  const { name, note } = ticked[0]!;
  const want = letters(asked);
  if (note && note !== want) return 'unknown';
  if (['대금수령', '해외이주', '기타'].includes(want)) return boxes.some((b) => b.name === want) ? is(name === want) : 'unknown';
  return name === '기타' ? 'same' : 'unknown';
}

/** 주민등록번호가 다 보이는가. 법인등록번호는 가리지 않는 번호라 사람의 번호가 아니다. */
function residentNo(t: string, a: AskedPaper): 'shown' | 'hidden' | 'absent' | null {
  const corpNo = a.corpNo?.replace(/\D/g, '') ?? '';
  const full = [...t.matchAll(FULL_RRN)].map((m) => m[0].replace('-', '')).filter((n) => n !== corpNo);
  const masked = MASKED_RRN.test(t);
  if (!full.length && !masked && NO_OR_BIZ_NO.exec(t.replace(/-/g, ''))?.[1] === a.bizNo.replace(/\D/g, '')) return 'absent';
  if (!['individual', 'exempt'].includes(bizNoKind(a.bizNo) ?? '')) {
    if (full.length) return corpNo && !masked ? 'shown' : null;
    return masked ? 'hidden' : corpNo && t.includes(`${corpNo.slice(0, 6)}-${corpNo.slice(6)}`) ? 'absent' : null;
  }
  if (full.length) return masked ? null : 'shown';
  return masked ? 'hidden' : null;
}

const halfName = (h: Half) => `${h.year}년 ${h.half}기`;
const is = (same: boolean): PaperVerdict => (same ? 'same' : 'different');

/** 정부24 서류는 로그인한 본인 것뿐이고 연도나 기간을 고르지 않는다. 이름이 같은 신청이면 부탁한 서류다. */
const GOV24_DOC_TYPES: ReadonlySet<string> = new Set(GOV24_CERTS.map((d) => d.docType));

/** 받은 원본의 글자가 부탁한 증명서인지 본다. */
export function readCertPaper(text: string | null, a: AskedPaper): PaperVerdict {
  if (GOV24_DOC_TYPES.has(a.docType)) return 'same';
  if (!text) return 'unknown';
  const t = text.normalize('NFKC').replace(/\s/g, '').replace(/[‐-―−]/g, '-');
  const meta = extractDocMeta(text);
  const matches: PaperVerdict[] = [];
  if (meta.kind === 'english_cert') matches.push('different');
  else if (meta.docType && meta.docType !== a.docType) matches.push('unknown');
  if (meta.subjectBizNo.value) matches.push(is(meta.subjectBizNo.value === a.bizNo.replace(/\D/g, '')));

  const i = a.inputs;
  if (i.fiscalYear !== undefined) {
    const year = fiscalYear(t);
    matches.push(year ? is(year === i.fiscalYear) : 'unknown');
  }
  if (i.periodStartYear !== undefined) {
    const p = period(t);
    matches.push(p ? is(halfName(p.from) === `${i.periodStartYear}년 ${i.periodStartHalf}` && halfName(p.to) === `${i.periodEndYear}년 ${i.periodEndHalf}`) : 'unknown');
  }
  if (certByYear(a.docType) && i.fiscalYear === undefined && i.periodStartYear === undefined) matches.push('unknown');
  if (PURPOSE_ON_PAPER.has(a.docType)) matches.push(purpose(t, i.purpose));
  const no = residentNo(t, a);
  if (no !== 'absent') matches.push(no ? is((no === 'shown') === (i.rrnDisclosure === '공개')) : 'unknown');
  if (Object.keys(i).some((k) => !NOT_ON_PAPER.has(k) && !READ_ON_PAPER.has(k))) matches.push('unknown');

  return matches.includes('different') ? 'different' : matches.includes('unknown') ? 'unknown' : 'same';
}
