import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { docFileLabel, docFileName, DocumentRepo, FileCipherError, ProfileRepo, sealPlainFiles, ValidationError, type Db, type DocumentRow, type FileCipher, type SealResult } from '@sax/db';
import { DOC_TYPES, extractDocMeta, kstToday, readScore, validateDocMeta, worthOcr, type DetectedKind, type DocMetaExtract, type DocType, type Field } from './docmeta/index.ts';
import { CERT_DOCS } from '@sax/chat-core';

const sha256Hex = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** 켤 때 한 번: 보관함 폴더의 평문과 이름표 없는 예전 봉인을 내용 해시 이름표(docFileLabel)에 묶어 다시 쓴다 */
export function sealVaultFiles(dir: string, files: FileCipher): Promise<SealResult> {
  return sealPlainFiles(dir, (raw, kind) => {
    const plain = kind === 'legacy' ? files.openLegacy(raw) : raw;
    return files.seal(plain, docFileLabel(sha256Hex(plain)));
  });
}

/** docparse 추출 결과(D17 §3 extract + OCR 폴백 정보). main이 검증한 값이고, 엔진도 모양을 다시 본다. */
export interface PdfText {
  text: string;
  pages: number;
  totalPages: number;
  hasTextLayer: boolean;
  scanned: boolean;
  ocrConfidence: number | null;
}

/** 텍스트 층으로 모자랄 때 main이 그림에서 읽은 글자. OS 글자 읽기는 신뢰도가 없다(null). */
export interface OcrText {
  text: string;
  confidence: number | null;
}

/** 보관함 저장 형식(meta_json). 원문 텍스트는 두지 않는다. */
export interface StoredMeta {
  v: 1;
  extractor: DocMetaExtract['extractor'] | 'run_artifact' | 'account_copy' | 'file';
  kind: DetectedKind;
  fields: Pick<DocMetaExtract, 'issuedOn' | 'validUntil' | 'issuer' | 'docNo' | 'subjectBizNo' | 'subjectName'>;
  expiry: { needsUser: boolean; reasons: string[] };
  text: Omit<PdfText, 'text'> & { source: TextSource };
  subjectMismatch: boolean;
  confirmedAt: string | null;
  /** 다른 PC에서 받은 문서: 처음 문서가 앱 발급인지 직접 넣은 것인지. 받은 PC에는 그 실행 기록이 없다. ADR-064 시절 줄을 읽으려고 남긴다. */
  origin?: 'app' | 'import';
  /** 사장님이 이름을 직접 바꿨다. 종류를 바꾸거나 다시 읽어도 그 이름을 둔다. */
  named?: true;
}

/** 앱이 발급하는 증명서는 가져오기로도 같은 종류가 된다(앱 발급 여부는 run_id로 가른다). tax_invoice는 실행 산출물로만 생긴다. */
export type StoredDocType = DocType | 'tax_invoice' | 'other';

const isGov24Doc = (docType: string): boolean => CERT_DOCS.some((d) => d.docType === docType && d.portal === 'gov24');
export type TextSource = 'text' | 'ocr' | 'scan';

/** 렌더러에 주는 보관함 항목. 파일 경로는 주지 않는다. */
export interface DocumentView {
  id: string;
  displayName: string;
  docType: StoredDocType;
  kind: DetectedKind;
  issuedOn: string | null;
  needsUser: boolean;
  reasons: string[];
  suggested: { issuedOn?: string };
  issuer: string | null;
  docNo: string | null;
  subjectBizNo: string | null;
  /** 서류 주인의 상호. 읽지 못했으면 null. */
  subjectName: string | null;
  subjectMismatch: boolean;
  source: 'app' | 'import';
  textSource: TextSource;
  bytes: number;
  createdAt: string;
  runId: string | null;
  fileMissing: boolean;
  /** 보관한 원본의 확장자(pdf, jpg, hwp …). */
  ext: string;
  duplicate?: boolean;
}

/** 텍스트 층에서 핵심 칸을 못 뽑아 OCR로 다시 읽어 달라는 답. main이 다시 읽고 final로 부른다. */
export interface NeedsOcr {
  needsOcr: true;
}

const DISPLAY: Record<StoredDocType, string> = {
  ...(Object.fromEntries(CERT_DOCS.map((d) => [d.docType, d.label])) as Record<DocType, string>),
  national_tax_cert: '납세증명서(국세)',
  vat_tax_base_cert: '부가가치세 과세표준증명',
  biz_registration: '사업자등록증',
  tax_invoice: '전자세금계산서',
  other: '서류',
};
/** 문서함 서류 종류(증명서·세금계산서·직접 넣은 서류). 같은 표의 꾸러미 증빙·통장 파일·정산 파일은 문서함 서류가 아니다. */
export const DOC_NAME_MAX = 60;
export const BOX_DOC_TYPES: readonly string[] = Object.keys(DISPLAY);
export const RUN_ARTIFACT_DOC_TYPES: ReadonlySet<string> = new Set(['tax_invoice', ...CERT_DOCS.map((d) => d.docType)]);
export const DOC_TYPE_CHOICES: ReadonlyArray<readonly [string, string]> = DOC_TYPES.map((t) => [t, DISPLAY[t]] as const);
const KIND_DISPLAY: Partial<Record<DetectedKind, string>> = { closure_cert: '휴업/폐업 사실증명', english_cert: '영문 증명' };
const MAX_PDF = 15 * 1024 * 1024;
const MAX_TEXT = 1024 * 1024;
const FILE_EXT = /^[a-z0-9]{1,10}$/;
const fileExt = (p: string): string => {
  const e = path.extname(p).slice(1).toLowerCase();
  return FILE_EXT.test(e) ? e : 'pdf';
};
const fileStem = (base: string, ext: string) => [...(ext && base.toLowerCase().endsWith(`.${ext}`) ? base.slice(0, -(ext.length + 1)) : base)].filter((c) => c.charCodeAt(0) >= 0x20).join('').trim().slice(0, 100);
const ISO = /^\d{4}-\d{2}-\d{2}$/;

const SUBJECT_REASONS = ['subject_mismatch', 'subject_unverified'];
const RETIRED_REASON = /^(valid_until_|expires_on_|expiry_)/;

function readReasons(meta: DocMetaExtract, today: string): string[] {
  if (!meta.docType) return ['doc_type_unknown'];
  const issued = meta.issuedOn.value;
  if (!issued) return [`issued_on_${meta.issuedOn.reason ?? 'not_found'}`];
  if (issued > today || issued < '2000-01-01') return ['issued_on_out_of_range'];
  return meta.uncertain.includes('issuedOn') ? ['issued_on_uncertain'] : [];
}
const ocrReason = (source: TextSource | undefined) => (source === 'scan' ? 'scanned_text_layer' : source === 'ocr' ? 'read_by_ocr' : null);
const isRealDate = (v: string) => ISO.test(v) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);

function checkPdfText(v: unknown): PdfText {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== 'object' || typeof o.text !== 'string' || o.text.length > MAX_TEXT || !Number.isInteger(o.pages) || !Number.isInteger(o.totalPages) || typeof o.hasTextLayer !== 'boolean' || typeof o.scanned !== 'boolean') throw new ValidationError('bad_extract');
  if (o.ocrConfidence !== null && typeof o.ocrConfidence !== 'number') throw new ValidationError('bad_extract');
  return { text: o.text, pages: o.pages as number, totalPages: o.totalPages as number, hasTextLayer: o.hasTextLayer, scanned: o.scanned, ocrConfidence: o.ocrConfidence as number | null };
}

function checkOcrText(v: unknown): OcrText | null {
  if (v === undefined || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o !== 'object' || typeof o.text !== 'string' || o.text.length > MAX_TEXT || !(o.confidence === null || typeof o.confidence === 'number')) throw new ValidationError('bad_extract');
  return { text: o.text, confidence: o.confidence };
}

const unread = (row: DocumentRow): boolean => {
  const m = (row.meta ?? {}) as unknown as Partial<StoredMeta>;
  return row.docType === 'other' && !row.runId && !m.confirmedAt && (m.kind ?? 'unknown') === 'unknown';
};

function storedRead(meta: DocMetaExtract, used: TextSource, ocrConfidence: number | null, pdf: Pick<PdfText, 'pages' | 'totalPages' | 'hasTextLayer' | 'scanned'>, bizNo: string | null, today: string, fileName = ''): { docType: StoredDocType; displayName: string; stored: StoredMeta } {
  const docType: StoredDocType = meta.docType ?? 'other';
  const subject = meta.subjectBizNo.value;
  const subjectMismatch = !!subject && !!bizNo && subject !== bizNo;
  const reasons = [...readReasons(meta, today), ...(used !== 'text' ? [ocrReason(used)!] : []), ...(subjectMismatch ? ['subject_mismatch'] : meta.docType && !subject && meta.subjectBizNo.reason !== 'not_applicable' ? ['subject_unverified'] : [])];
  const stored: StoredMeta = {
    v: 1,
    extractor: meta.extractor,
    kind: meta.kind,
    fields: { issuedOn: meta.issuedOn, validUntil: meta.validUntil, issuer: meta.issuer, docNo: meta.docNo, subjectBizNo: meta.subjectBizNo, ...(meta.subjectName ? { subjectName: meta.subjectName } : {}) },
    expiry: { needsUser: reasons.length > 0, reasons },
    text: { pages: pdf.pages, totalPages: pdf.totalPages, hasTextLayer: pdf.hasTextLayer, scanned: pdf.scanned, ocrConfidence: used === 'ocr' ? ocrConfidence : null, source: used },
    subjectMismatch,
    confirmedAt: null,
  };
  return { docType, displayName: meta.docType ? DISPLAY[docType] : (KIND_DISPLAY[meta.kind] ?? (fileName || DISPLAY.other)), stored };
}

function extractChecked(text: string): DocMetaExtract {
  const meta = validateDocMeta(extractDocMeta(text));
  if (!meta) throw new ValidationError('schema');
  return meta;
}


export class DocumentService {
  readonly repo: DocumentRepo;
  private readonly profiles: ProfileRepo;
  private readonly vaultDir: () => string;
  private readonly files: FileCipher;
  private readonly now: () => Date;
  private tmpCleared = false;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(db: Db, vaultDir: () => string, files: FileCipher, now: () => Date = () => new Date()) {
    this.repo = new DocumentRepo(db);
    this.profiles = new ProfileRepo(db);
    this.vaultDir = vaultDir;
    this.files = files;
    this.now = now;
  }

  list(): DocumentView[] {
    return this.repo.list(BOX_DOC_TYPES).map((r) => this.view(r));
  }

  import(bytes: unknown, extract: unknown, opts: { ocr?: unknown; final?: boolean; name?: unknown } = {}): Promise<DocumentView | NeedsOcr> {
    const run = this.chain.then(() => this.importNow(bytes, extract, opts));
    this.chain = run.catch(() => {});
    return run;
  }

  /** PDF가 아닌 서류(사진·한글·워드·엑셀 등): 읽지 않고 원본 그대로 봉인해 '서류'로 둔다. 이름은 고른 파일 이름. */
  importFile(bytes: unknown, name: unknown, ocr?: unknown): Promise<DocumentView> {
    const run = this.chain.then(() => this.importFileNow(bytes, name, ocr));
    this.chain = run.catch(() => {});
    return run;
  }

  importRunArtifact(bytes: unknown, o: { runId: string; docType: string }): Promise<DocumentView> {
    const run = this.chain.then(() => this.importArtifactNow(bytes, o));
    this.chain = run.catch(() => {});
    return run;
  }

  /** 실행 중에 받았지만 부탁한 것이 아닌 증명서: 그 실행의 서류로 세지 않고, 종이에 적힌 연도 같은 말(about)을, 못 읽었으면 직접 신청한 것임을 이름에 붙여 '서류'로 둔다. */
  importOtherCert(bytes: unknown, o: { docType: string; about: string }): Promise<DocumentView> {
    const run = this.chain.then(() => this.importArtifactNow(bytes, { ...o, runId: null }));
    this.chain = run.catch(() => {});
    return run;
  }

  private async importArtifactNow(bytes: unknown, o: { runId: string; docType: string } | { runId: null; docType: string; about: string }): Promise<DocumentView> {
    if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > MAX_PDF) throw new ValidationError('input_size');
    if (Buffer.from(bytes.subarray(0, 1024)).indexOf('%PDF-') < 0) throw new ValidationError('not_pdf');
    if (!RUN_ARTIFACT_DOC_TYPES.has(o.docType)) throw new ValidationError('invalid_doc_type');
    if (o.runId !== null && (typeof o.runId !== 'string' || !o.runId || o.runId.length > 100)) throw new ValidationError('bad_run');
    const docType = o.docType as StoredDocType;
    const kept: { docType: StoredDocType; displayName: string } = o.runId === null ? { docType: 'other', displayName: `${DISPLAY[docType]} ${o.about || '(직접 신청)'}`.slice(0, DOC_NAME_MAX) } : { docType, displayName: DISPLAY[docType] };
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const today = kstToday(this.now());
    const existing = this.repo.bySha256(sha256, BOX_DOC_TYPES);
    if (existing) return { ...this.view(await this.restoreFile(existing, bytes)), duplicate: true };
    const business = this.profiles.byKind('business');
    if (!business) throw new ValidationError('profile_required');
    const none: Field = { value: null, reason: 'not_applicable' };
    const issuer = isGov24Doc(docType) ? '정부24' : '국세청 홈택스';
    const stored: StoredMeta = {
      v: 1,
      extractor: 'run_artifact',
      kind: 'unknown',
      fields: { issuedOn: { value: today, reason: null }, validUntil: none, issuer: { value: issuer, reason: null }, docNo: none, subjectBizNo: business.bizNo && !isGov24Doc(docType) ? { value: business.bizNo, reason: null } : none },
      expiry: { needsUser: false, reasons: [] },
      text: { pages: 0, totalPages: 0, hasTextLayer: false, scanned: false, ocrConfidence: null, source: 'text' },
      subjectMismatch: false,
      confirmedAt: today,
    };
    const file = await this.writeFile(bytes, kept.docType, today);
    try {
      const row = this.repo.insert({
        id: randomUUID(), profileId: business.id, ...kept, issuedAt: today, expiresAt: null, issuer,
        path: file, bytes: bytes.length, sha256, meta: stored as unknown as Record<string, unknown>, runId: o.runId,
      });
      return this.view(row);
    } catch (e) {
      await fs.unlink(file).catch(() => {});
      throw e;
    }
  }

  private async importNow(bytes: unknown, extract: unknown, opts: { ocr?: unknown; final?: boolean; name?: unknown }): Promise<DocumentView | NeedsOcr> {
    if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > MAX_PDF) throw new ValidationError('input_size');
    if (Buffer.from(bytes.subarray(0, 1024)).indexOf('%PDF-') < 0) throw new ValidationError('not_pdf');
    if (opts.name !== undefined && (typeof opts.name !== 'string' || opts.name.length > 255)) throw new ValidationError('bad_name');
    const pdf = checkPdfText(extract);
    const ocr = checkOcrText(opts.ocr);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const today = kstToday(this.now());
    const existing = this.repo.bySha256(sha256, BOX_DOC_TYPES);
    if (existing && !unread(existing)) return { ...this.view(await this.restoreFile(existing, bytes)), duplicate: true };
    const business = this.profiles.byKind('business');
    if (!business) throw new ValidationError('profile_required');

    let meta = extractChecked(pdf.text);
    let used: TextSource = pdf.ocrConfidence !== null ? 'ocr' : pdf.scanned ? 'scan' : 'text';
    let ocrConfidence = pdf.ocrConfidence;
    if (!opts.final && used !== 'ocr' && worthOcr(meta, pdf.text)) return { needsOcr: true };
    if (ocr) {
      const read = extractChecked(ocr.text);
      if (readScore(read) > readScore(meta)) {
        meta = read;
        used = 'ocr';
        ocrConfidence = ocr.confidence;
      }
    }
    const { docType, displayName, stored } = storedRead(meta, used, ocrConfidence, pdf, business.bizNo, today, fileStem(path.basename((opts.name ?? '').normalize('NFC')), 'pdf'));
    if (existing) return this.reread(existing, bytes, { docType, displayName, stored, issuedOn: meta.issuedOn.value });
    const file = await this.writeFile(bytes, docType, meta.issuedOn.value ?? today);
    try {
      const row = this.repo.insert({
        id: randomUUID(),
        profileId: business.id,
        docType,
        displayName,
        issuedAt: meta.issuedOn.value,
        expiresAt: null,
        issuer: meta.issuer.value,
        path: file,
        bytes: bytes.length,
        sha256,
        meta: stored as unknown as Record<string, unknown>,
        runId: null,
      });
      return this.view(row);
    } catch (e) {
      await fs.unlink(file).catch(() => {});
      throw e;
    }
  }

  private async importFileNow(bytes: unknown, name: unknown, ocrIn: unknown): Promise<DocumentView> {
    if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > MAX_PDF) throw new ValidationError('input_size');
    if (typeof name !== 'string' || name.length > 255) throw new ValidationError('bad_name');
    const base = path.basename(name.normalize('NFC'));
    const ext = path.extname(base).slice(1).toLowerCase();
    if (!FILE_EXT.test(ext) || ext === 'pdf') throw new ValidationError('bad_name');
    const stem = fileStem(base, ext);
    const ocr = checkOcrText(ocrIn);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const today = kstToday(this.now());
    const existing = this.repo.bySha256(sha256, BOX_DOC_TYPES);
    if (existing && !unread(existing)) return { ...this.view(await this.restoreFile(existing, bytes)), duplicate: true };
    const business = this.profiles.byKind('business');
    if (!business) throw new ValidationError('profile_required');
    const meta = ocr ? extractChecked(ocr.text) : null;
    if (meta && (meta.docType || meta.kind !== 'unknown')) {
      const read = storedRead(meta, 'ocr', ocr!.confidence, { pages: 1, totalPages: 1, hasTextLayer: false, scanned: false }, business.bizNo, today);
      if (existing) return this.reread(existing, bytes, { ...read, issuedOn: meta.issuedOn.value });
      const file = await this.writeFile(bytes, read.docType, meta.issuedOn.value ?? today, ext);
      try {
        const row = this.repo.insert({ id: randomUUID(), profileId: business.id, docType: read.docType, displayName: read.displayName, issuedAt: meta.issuedOn.value, expiresAt: null, issuer: meta.issuer.value, path: file, bytes: bytes.length, sha256, meta: read.stored as unknown as Record<string, unknown>, runId: null });
        return this.view(row);
      } catch (e) {
        await fs.unlink(file).catch(() => {});
        throw e;
      }
    }
    if (existing) return { ...this.view(await this.restoreFile(existing, bytes)), duplicate: true };
    const unknown: Field = { value: null, reason: null };
    const stored: StoredMeta = {
      v: 1,
      extractor: 'file',
      kind: 'unknown',
      fields: { issuedOn: unknown, validUntil: unknown, issuer: unknown, docNo: unknown, subjectBizNo: unknown },
      expiry: { needsUser: false, reasons: [] },
      text: { pages: 0, totalPages: 0, hasTextLayer: false, scanned: false, ocrConfidence: null, source: 'text' },
      subjectMismatch: false,
      confirmedAt: null,
    };
    const file = await this.writeFile(bytes, 'other', today, ext);
    try {
      const row = this.repo.insert({ id: randomUUID(), profileId: business.id, docType: 'other', displayName: stem || DISPLAY.other, issuedAt: null, expiresAt: null, issuer: null, path: file, bytes: bytes.length, sha256, meta: stored as unknown as Record<string, unknown>, runId: null });
      return this.view(row);
    } catch (e) {
      await fs.unlink(file).catch(() => {});
      throw e;
    }
  }

  private async reread(row: DocumentRow, bytes: Uint8Array, r: { docType: StoredDocType; displayName: string; stored: StoredMeta; issuedOn: string | null }): Promise<DocumentView> {
    const kept = await this.restoreFile(row, bytes);
    if (r.docType === 'other' && r.stored.kind === 'unknown') return { ...this.view(kept), duplicate: true };
    const named = (row.meta as Partial<StoredMeta> | null)?.named;
    return this.view(this.repo.update(row.id, { docType: r.docType, displayName: named ? row.displayName : r.displayName, issuedAt: r.issuedOn, issuer: r.stored.fields.issuer.value, meta: (named ? { ...r.stored, named } : r.stored) as unknown as Record<string, unknown> }));
  }

  update(id: string, patch: { docType?: unknown; issuedOn?: unknown }, seen?: unknown): DocumentView {
    const row = this.repo.get(id);
    if (!row || !BOX_DOC_TYPES.includes(row.docType)) throw new ValidationError('not_found');
    const s = (seen ?? null) as Record<string, unknown> | null;
    if (typeof s !== 'object' || s === null || typeof s.docType !== 'string' || !(s.issuedOn === null || typeof s.issuedOn === 'string')) throw new ValidationError('seen_required');
    if (s.docType !== row.docType || s.issuedOn !== row.issuedAt) throw new ValidationError('stale');
    if (row.runId) throw new ValidationError('app_document');
    const today = kstToday(this.now());
    const docType = patch.docType === undefined ? (row.docType as StoredDocType) : patch.docType;
    if (docType !== 'other' && !(DOC_TYPES as readonly unknown[]).includes(docType)) throw new ValidationError('invalid_doc_type');
    let issuedOn = row.issuedAt;
    if (patch.issuedOn !== undefined && patch.issuedOn !== null) {
      if (typeof patch.issuedOn !== 'string' || !isRealDate(patch.issuedOn)) throw new ValidationError('invalid_issued_on');
      issuedOn = patch.issuedOn;
    } else if (patch.issuedOn === null) issuedOn = null;
    if (issuedOn && issuedOn > today) throw new ValidationError('issued_in_future');
    const typeChanged = docType !== row.docType;
    const meta = (row.meta ?? {}) as unknown as StoredMeta;
    const carried = typeChanged || issuedOn !== row.issuedAt ? (meta.expiry?.reasons ?? []).filter((r) => SUBJECT_REASONS.includes(r)) : [];
    const reasons = [...(docType !== 'other' && !issuedOn ? ['issued_on_missing'] : []), ...carried];
    const next = this.repo.update(id, {
      docType: docType as string,
      displayName: typeChanged && !meta.named ? DISPLAY[docType as StoredDocType] : row.displayName,
      issuedAt: issuedOn,
      meta: { ...meta, expiry: { needsUser: reasons.length > 0, reasons }, confirmedAt: this.now().toISOString() } as unknown as Record<string, unknown>,
    });
    return this.view(next);
  }

  remove(id: string): Promise<DocumentView> {
    const run = this.chain.then(() => this.removeNow(id));
    this.chain = run.catch(() => {});
    return run;
  }

  private async removeNow(id: string): Promise<DocumentView> {
    const row = this.repo.get(id);
    if (!row || !BOX_DOC_TYPES.includes(row.docType)) throw new ValidationError('not_found');
    if (row.docType === 'tax_invoice') throw new ValidationError('tax_invoice');
    const gone = this.view(row);
    this.repo.delete(id);
    await fs.rm(row.path, { force: true });
    return gone;
  }

  rename(id: string, name: unknown, seen: unknown): DocumentView {
    const row = this.repo.get(id);
    if (!row || !BOX_DOC_TYPES.includes(row.docType)) throw new ValidationError('not_found');
    if (typeof seen !== 'string') throw new ValidationError('seen_required');
    if (seen !== row.displayName) throw new ValidationError('stale');
    const next = typeof name === 'string' ? name.replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim() : '';
    if (!next || [...next].length > DOC_NAME_MAX) throw new ValidationError('invalid_name');
    if (next === row.displayName) return this.view(row);
    return this.view(this.repo.update(id, { displayName: next, meta: { ...(row.meta ?? {}), named: true } }));
  }

  async read(id: string): Promise<{ name: string; bytes: Uint8Array }> {
    const row = this.repo.get(id);
    if (!row) throw new ValidationError('not_found');
    const raw = await fs.readFile(row.path).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') throw new ValidationError('file_missing');
      throw e;
    });
    const bytes = this.files.open(raw, docFileLabel(row.sha256));
    if (sha256Hex(bytes) !== row.sha256) throw new FileCipherError();
    return { name: path.basename(row.path), bytes };
  }

  private view(r: DocumentRow): DocumentView {
    const m = (r.meta ?? {}) as Partial<StoredMeta>;
    const f = m.fields;
    const value = (x: Field | undefined) => x?.value ?? null;
    const suggested: DocumentView['suggested'] = {};
    if (f?.issuedOn?.suggested) suggested.issuedOn = f.issuedOn.suggested;
    const reasons = (m.expiry?.reasons ?? []).filter((x) => !RETIRED_REASON.test(x));
    return {
      id: r.id,
      displayName: r.displayName ?? DISPLAY.other,
      docType: r.docType as StoredDocType,
      kind: m.kind ?? 'unknown',
      issuedOn: r.issuedAt,
      needsUser: reasons.length > 0,
      reasons,
      suggested,
      issuer: r.issuer,
      docNo: value(f?.docNo),
      subjectBizNo: value(f?.subjectBizNo),
      subjectName: value(f?.subjectName),
      subjectMismatch: m.subjectMismatch ?? false,
      source: r.runId || m.origin === 'app' ? 'app' : 'import',
      runId: r.runId ?? null,
      fileMissing: !existsSync(r.path),
      ext: fileExt(r.path),
      textSource: m.text?.source ?? 'text',
      bytes: r.bytes,
      createdAt: r.createdAt,
    };
  }

  private async restoreFile(row: DocumentRow, bytes: Uint8Array): Promise<DocumentRow> {
    const raw = await fs.readFile(row.path).catch(() => null);
    if (raw && this.opens(raw, row.sha256)) return row;
    const file = await this.writeFile(bytes, row.docType, row.issuedAt ?? kstToday(this.now()), fileExt(row.path));
    let next: DocumentRow;
    try {
      next = this.repo.update(row.id, { path: file });
    } catch (e) {
      await fs.unlink(file).catch(() => {});
      throw e;
    }
    if (raw) await fs.unlink(row.path).catch(() => {});
    return next;
  }

  private opens(raw: Uint8Array, sha256: string): boolean {
    try {
      this.files.open(raw, docFileLabel(sha256));
      return true;
    } catch {
      return false;
    }
  }

  private async writeFile(bytes: Uint8Array, docType: string, day: string, ext = 'pdf'): Promise<string> {
    const dir = this.vaultDir();
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    if (!this.tmpCleared) {
      for (const e of await fs.readdir(dir, { withFileTypes: true })) if (e.isFile() && e.name.startsWith('.tmp-')) await fs.rm(path.join(dir, e.name), { force: true }).catch(() => {});
      this.tmpCleared = true;
    }
    const tmp = path.join(dir, `.tmp-${randomUUID()}`);
    try {
      const fh = await fs.open(tmp, 'wx', 0o600);
      try {
        await fh.writeFile(this.files.seal(bytes, docFileLabel(sha256Hex(bytes))));
        await fh.sync();
      } finally {
        await fh.close();
      }
      for (let i = 0; i < 100; i++) {
        const dest = path.join(dir, docFileName(docType, day, ext, i));
        if (await this.place(tmp, dest)) {
          if (process.platform !== 'win32') await fs.open(dir, 'r').then((h) => h.sync().finally(() => h.close())).catch(() => {});
          return dest;
        }
      }
      throw new Error('vault_name_exhausted');
    } finally {
      await fs.rm(tmp, { force: true }).catch(() => {});
    }
  }

  private async place(tmp: string, dest: string): Promise<boolean> {
    try {
      await fs.link(tmp, dest);
      return true;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') return false;
      if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EXDEV' && code !== 'EINVAL') throw e;
    }
    try {
      await fs.copyFile(tmp, dest, fs.constants.COPYFILE_EXCL);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw e;
    }
  }
}
