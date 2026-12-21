import { CERT_DOCS, type CertDocDef, type CertDocType, type CertPortal } from '@sax/chat-core';
import { isValidBizNo } from '@sax/db';
import { apply } from '@sax/redaction';
import { parseBizCert } from '../bizcert.ts';
import type { DocMetaObservation } from '../l0/observation.ts';

export type DocType = CertDocType | 'biz_registration';
export const DOC_TYPES: readonly DocType[] = [...CERT_DOCS.map((d) => d.docType), 'biz_registration'];
/** 판별 결과. 지원하는 종류 밖은 이유로만 남긴다. */
export type DetectedKind = DocType | 'closure_cert' | 'english_cert' | 'ambiguous' | 'unknown';
export type FieldReason = 'not_found' | 'unparseable' | 'ambiguous' | 'checksum_failed' | 'not_applicable' | 'unsupported_doc';

export interface Field {
  value: string | null;
  reason: FieldReason | null;
  suggested?: string;
  options?: string[];
}

export interface DocMetaExtract {
  extractor: 'docmeta-v1';
  kind: DetectedKind;
  docType: DocType | null;
  issuedOn: Field;
  validUntil: Field;
  issuer: Field;
  docNo: Field;
  subjectBizNo: Field;
  /** 서류 주인의 상호(사업자등록증·증명). 다른 서류는 없음. */
  subjectName?: Field;
  uncertain: Array<'issuedOn'>;
  candidates: DocMetaObservation['candidates'];
}

const ok = (value: string): Field => ({ value, reason: null });
const miss = (reason: FieldReason, suggested?: string): Field => (suggested === undefined ? { value: null, reason } : { value: null, reason, suggested });

interface Compact {
  s: string;
  at: number[];
}

function compact(t: string): Compact {
  let s = '';
  const at: number[] = [];
  for (let i = 0; i < t.length; i++) {
    if (/\s/.test(t[i]!)) continue;
    s += t[i];
    at.push(i);
  }
  return { s, at };
}

const MAX_LABEL_HITS = 50;

function findLabel(c: Compact, label: string): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  for (let i = c.s.indexOf(label); i >= 0 && out.length < MAX_LABEL_HITS; i = c.s.indexOf(label, i + 1)) out.push({ start: c.at[i]!, end: c.at[i + label.length - 1]! + 1 });
  return out;
}

const ahead = (t: string, pos: number, n: number) => t.slice(pos, pos + n);

const DATE_SRC = String.raw`(?<![\dA-Za-z])((?:19|20)\d{2})\s*(?:년|[.\-/])\s*(\d{1,2})\s*(?:월|[.\-/])\s*(\d{1,2})(?![\dA-Za-z\u1100-\u11FF\u3131-\u318E])(?!\s?\d\s*일)(?:\s*일|\s*\.)?`;
const RANGE_SEP = String.raw`(?:[~∼〜\-–—]|부터)`;
const RANGE_AFTER = new RegExp(String.raw`^[ \t]*${RANGE_SEP}[ \t]*`);
const RANGE_JOIN = new RegExp(String.raw`^[ \t]*${RANGE_SEP}[ \t]*$`);
const OPEN_RANGE_AFTER = /^[ \t]*(?:부터|[~∼〜])/;
const DATE_AT = new RegExp(`^${DATE_SRC}`);

interface DateHit {
  iso: string | null;
  start: number;
  end: number;
}

function toIso(y: string, m: string, d: string): string | null {
  const [yy, mm, dd] = [Number(y), Number(m), Number(d)];
  const t = new Date(Date.UTC(yy, mm - 1, dd));
  if (t.getUTCFullYear() !== yy || t.getUTCMonth() !== mm - 1 || t.getUTCDate() !== dd) return null;
  return `${y}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

function allDates(t: string): DateHit[] {
  return [...t.matchAll(new RegExp(DATE_SRC, 'g'))].map((m) => ({ iso: toIso(m[1]!, m[2]!, m[3]!), start: m.index, end: m.index + m[0].length }));
}

function dateRightAfter(t: string, pos: number): DateHit | null {
  const gap = /^[\s:)]*/.exec(ahead(t, pos, 24))![0].length;
  const m = DATE_AT.exec(ahead(t, pos + gap, 40));
  if (!m) return null;
  const start = pos + gap;
  return { iso: toIso(m[1]!, m[2]!, m[3]!), start, end: start + m[0].length };
}

const has = (c: Compact, label: string) => c.s.includes(label);
const TITLE_LINES = 6;
const TITLE_CHARS = 120;
const OCR_LOOKALIKE: Readonly<Record<string, string>> = { 중: '증', 목: '록', 복: '록', 둥: '등' };
const unlike = (line: string) => line.replace(/[중목복둥]/g, (ch) => OCR_LOOKALIKE[ch]!);
const ISSUED_BY: Readonly<Record<CertPortal, RegExp>> = { hometax: /[세셰]무서|국세청|국세징수법|[증중]명합니다/, gov24: /[증중]명합니다|청장|시장|군수|[읍면동]장/ };
const CLOSING = /[증중]명합니다|국세청/;
const issuedByTaxOffice = (c: Compact) => /[세셰]무서/.test(c.s) && CLOSING.test(c.s);

function certOnPaper(c: Compact, test: (d: CertDocDef) => boolean): DetectedKind | null {
  const hits = CERT_DOCS.filter((d) => test(d) && ISSUED_BY[d.portal].test(c.s));
  if (!hits.length) return null;
  return hits.length === 1 ? hits[0]!.docType : 'ambiguous';
}

function classify(c: Compact, head: string[]): DetectedKind {
  if (/certificateof(taxpayment|businessregistration)/i.test(c.s)) return 'english_cert';
  const loose = head.map(unlike);
  const cert =
    certOnPaper(c, (d) => d.paper.title.test(c.s)) ??
    (CLOSING.test(c.s) ? certOnPaper(c, (d) => loose.some((l) => d.paper.title.test(l))) : null) ??
    ((has(c, '휴업') || has(c, '폐업')) && has(c, '사실증명') ? 'closure_cert' : null) ??
    certOnPaper(c, (d) => !!d.paper.body?.test(c.s));
  if (cert) return cert;
  if (/사업자등록증(?!명)/.test(c.s) || (loose.some((l) => /사업자등록증(?:$|\()/.test(l)) && issuedByTaxOffice(c)) || (has(c, '개업연월일') && has(c, '세무서장') && (has(c, '상호') || has(c, '법인명')))) return 'biz_registration';
  return 'unknown';
}

const NOT_ISSUE_LABELS = ['생년월일', '출력일시', '출력일', '인쇄일시', '인쇄일', '일시', '납부기한', '개업일', '연월일', '등록일', '접수일', '유효기간', '기간', '폐업일', '휴업', '개정', '시행'];

function issueLike(t: string, hits: DateHit[]): DateHit[] {
  const ranged = new Set<number>();
  for (let i = 1; i < hits.length; i++) {
    if (RANGE_JOIN.test(t.slice(hits[i - 1]!.end, hits[i]!.start))) ranged.add(i - 1).add(i);
  }
  return hits.filter((h, i) => {
    if (ranged.has(i)) return false;
    const before = t.slice(Math.max(0, h.start - 12), h.start).replace(/\s/g, '').replace(/[:<([]+$/, '');
    if (NOT_ISSUE_LABELS.some((l) => before.endsWith(l))) return false;
    const after = ahead(t, h.end, 16);
    return !/^\s*\d{1,2}:\d{2}/.test(after) && !OPEN_RANGE_AFTER.test(after);
  });
}

function pickDate(hits: DateHit[]): Field {
  if (!hits.length) return miss('not_found');
  const valid = [...new Set(hits.map((h) => h.iso).filter((v): v is string => v !== null))].sort();
  if (!valid.length) return miss('unparseable');
  if (valid.length === 1 && hits.every((h) => h.iso !== null)) return ok(valid[0]!);
  const f = miss('ambiguous', valid[0]);
  return valid.length > 1 ? { ...f, options: valid.slice(0, 8) } : f;
}

function issuedOn(t: string, c: Compact, issuerAt: number | null, dateAboveIssuer: boolean): { field: Field; uncertain: boolean } {
  const closes = findLabel(c, '증명합니다');
  if (closes.length) {
    const f = pickDate(issueLike(t, allDates(t)).filter((h) => h.start >= closes[closes.length - 1]!.end));
    if (f.reason !== 'not_found') return { field: f, uncertain: false };
  }
  const labelled = pickDate(['발급일자', '발급일', '발행일'].flatMap((l) => findLabel(c, l)).map((p) => dateRightAfter(t, p.end)).filter((h): h is DateHit => h !== null));
  if (labelled.reason !== 'not_found' || issuerAt === null) return { field: labelled, uncertain: false };
  const near = pickDate(issueLike(t, allDates(t)).filter((h) => h.start >= issuerAt - 200 && h.start < issuerAt + 40));
  return { field: near, uncertain: near.value !== null && !dateAboveIssuer };
}

function validUntil(t: string, c: Compact): Field {
  const hits: DateHit[] = [];
  for (const p of findLabel(c, '유효기간')) {
    const first = dateRightAfter(t, p.end);
    if (!first) continue;
    const range = RANGE_AFTER.exec(ahead(t, first.end, 16));
    const second = range ? dateRightAfter(t, first.end + range[0].length) : null;
    if (range && !second) return miss('ambiguous');
    const next = second ? null : allDates(ahead(t, first.end, 24))[0];
    if (next && ahead(t, first.end, next.start).replace(/\s/g, '').length <= 2) return miss('ambiguous');
    hits.push(second ?? first);
  }
  return pickDate(hits);
}

const NOT_OFFICE = /(봉사실|민원실|상담실|담당|[과팀일])$/;
function issuer(t: string, c: Compact): { field: Field; at: number | null } {
  const names = new Set<string>();
  let at: number | null = null;
  for (const p of findLabel(c, '세무서장')) {
    at = p.start;
    const before = t.slice(Math.max(0, p.start - 30), p.start).split('\n').at(-1)!;
    const attached = /([가-힣]+)$/.exec(before)?.[1] ?? '';
    const tokens = before.slice(0, before.length - attached.length).trim().split(/\s+/);
    let name = attached;
    if (!attached && /^[가-힣]{2,}$/.test(tokens[tokens.length - 1] ?? '')) name = tokens.pop()!;
    else for (let i = tokens.length - 1; i >= 0 && /^[가-힣]$/.test(tokens[i]!); i--) name = tokens[i] + name;
    names.add(name);
  }
  if (!names.size) return { field: miss('not_found'), at };
  const list = [...names];
  if (list.length > 1) return { field: miss('ambiguous'), at };
  const name = list[0]!;
  if (!/^[가-힣]{2,4}$/.test(name) || NOT_OFFICE.test(name)) return { field: miss(name ? 'ambiguous' : 'unparseable'), at };
  return { field: ok(`${name}세무서장`), at };
}

const DOCNO = /^([0-9A-Z]{4})\s*-?\s*(\d{3})\s*-?\s*(\d{4})\s*-?\s*(\d{3})(?!\d)/;
const ocrDocNo = (s: string) => s.replace(/^[ㅠㅜᅲᅮ](?=\s*\d{3}\s*-)/, 'T');

function docNo(t: string, c: Compact): Field {
  const found = new Set<string>();
  for (const p of findLabel(c, '발급번호')) {
    const gap = /^[\s:_|.ㆍ]*/.exec(ahead(t, p.end, 24))![0].length;
    const m = DOCNO.exec(ocrDocNo(ahead(t, p.end + gap, 40)).replace(/^T\s+/, 'T'));
    if (m) found.add(`${m[1]}-${m[2]}-${m[3]}-${m[4]}`);
  }
  if (!found.size) for (const m of t.matchAll(/(?<![0-9A-Z-])([0-9A-Z]{4})-(\d{3})-(\d{4})-(\d{3})(?![\d-])/g)) found.add(`${m[1]}-${m[2]}-${m[3]}-${m[4]}`);
  if (!found.size) return miss('not_found');
  return found.size === 1 ? ok([...found][0]!) : miss('ambiguous');
}

const BIZNO = /(?<!\d)(\d(?: ?\d){2})\s*-\s*(\d ?\d)\s*-\s*(\d(?: ?\d){4})(?!\d)|(?<!\d)(\d{10})(?!\d)/;

function subjectName(t: string, docType: DocType): Field {
  if (docType !== 'biz_registration' && docType !== 'biz_registration_cert') return miss('not_applicable');
  const name = parseBizCert(t).fields.name?.trim();
  return name ? ok(name.slice(0, 100)) : miss('not_found');
}

function subjectBizNo(t: string, c: Compact, docType: DocType, owned: boolean): Field {
  if (docType === 'biz_registration') {
    const r = parseBizCert(t);
    if (!r.fields.bizNo) return miss('not_found');
    return r.bizNoChecksumOk ? ok(r.fields.bizNo) : miss('checksum_failed', r.fields.bizNo);
  }
  const values = new Set<string>();
  for (const p of findLabel(c, '사업자등록번호')) {
    const m = BIZNO.exec(ahead(t, p.end, 80));
    if (m) values.add((m[4] ?? `${m[1]}${m[2]}${m[3]}`).replace(/ /g, ''));
  }
  if (!values.size) {
    if (docType !== 'biz_registration_cert') return miss(owned ? 'not_found' : 'not_applicable');
    const r = parseBizCert(t);
    if (!r.fields.bizNo) return miss('not_found');
    return r.bizNoChecksumOk ? ok(r.fields.bizNo) : miss('checksum_failed', r.fields.bizNo);
  }
  const list = [...values];
  const valid = list.filter(isValidBizNo);
  if (valid.length === 1) return ok(valid[0]!);
  if (valid.length > 1) return miss('ambiguous');
  return miss('checksum_failed', list[0]);
}

const CTX = 40;
const MAX_CANDIDATES = 8;

function candidates(t: string): DocMetaObservation['candidates'] {
  const out: DocMetaObservation['candidates'] = [];
  for (const h of allDates(t)) {
    if (!h.iso) continue;
    if (out.length >= MAX_CANDIDATES) break;
    const context = apply(t.slice(Math.max(0, h.start - CTX), h.end + CTX), { runId: 'docmeta' }, { frame: 'none' }).redacted;
    out.push({ date: h.iso, context: context.replace(/\s+/g, ' ').trim() });
  }
  return out;
}

export function extractDocMeta(text: string): DocMetaExtract {
  const t = text.normalize('NFKC');
  const c = compact(t);
  const head = t.split('\n').map((l) => compact(l).s).filter(Boolean).slice(0, TITLE_LINES).map((l) => l.slice(0, TITLE_CHARS));
  const kind = classify(c, head);
  const docType = (DOC_TYPES as readonly string[]).includes(kind) ? (kind as DocType) : null;
  const cands = candidates(t);
  if (!docType) {
    const u = miss('unsupported_doc');
    return { extractor: 'docmeta-v1', kind, docType: null, issuedOn: u, validUntil: u, issuer: u, docNo: u, subjectBizNo: u, uncertain: [], candidates: cands };
  }
  const cert = CERT_DOCS.find((d) => d.docType === docType);
  const iss = !cert || cert.portal === 'hometax' ? issuer(t, c) : { field: miss('not_applicable'), at: null };
  const issued = issuedOn(t, c, iss.at, docType === 'biz_registration');
  return {
    extractor: 'docmeta-v1',
    kind,
    docType,
    issuedOn: issued.field,
    validUntil: docType === 'national_tax_cert' ? validUntil(t, c) : miss('not_applicable'),
    issuer: iss.field,
    docNo: docNo(t, c),
    subjectBizNo: subjectBizNo(t, c, docType, !cert || (cert.portal === 'hometax' && !cert.personalLogin)),
    subjectName: subjectName(t, docType),
    uncertain: issued.uncertain ? ['issuedOn'] : [],
    candidates: cands,
  };
}
