import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { docFileLabel, docFileName, DocumentRepo, FileCipherError, ProfileRepo, sealPlainFiles, ValidationError, type Db, type DocumentRow, type FileCipher, type SealResult } from '@sax/db';
import { DOC_TYPES, VALIDITY_RULES, addDays, decideExpiry, daysLeft, extractDocMeta, kstToday, readScore, validateDocMeta, validityCandidate, worthOcr, type DetectedKind, type DocMetaExtract, type DocType, type ExpirySource, type Field } from './docmeta/index.ts';
import { INSTANT_CERTS, type InstantCertDocType } from '@sax/chat-core';
import { GOV24_CERTS, type Gov24CertDocType } from './cert.ts';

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

/** 보관함 저장 형식(meta_json). 원문 텍스트는 두지 않는다. */
export interface StoredMeta {
  v: 1;
  extractor: DocMetaExtract['extractor'] | 'run_artifact' | 'account_copy';
  kind: DetectedKind;
  fields: Pick<DocMetaExtract, 'issuedOn' | 'validUntil' | 'issuer' | 'docNo' | 'subjectBizNo'>;
  expiry: { source: ExpirySource | null; needsUser: boolean; reasons: string[] };
  text: Omit<PdfText, 'text'> & { source: TextSource };
  subjectMismatch: boolean;
  confirmedAt: string | null;
  /** 다른 PC에서 받은 문서: 처음 문서가 앱 발급인지 직접 넣은 것인지. 받은 PC에는 그 실행 기록이 없다. ADR-064 시절 줄을 읽으려고 남긴다. */
  origin?: 'app' | 'import';
}

/**
 * tax_invoice·vat_tax_base_cert·financial_statements_cert: 앱이 실행에서 발급하고 보관한 서류(importRunArtifact)로만 생긴다. 사용자 가져오기의 종류(DocType)에는 없다.
 * national_tax_cert·biz_registration_cert는 가져오기 종류이면서 민원증명 실행 산출물이기도 하다(앱 발급 여부는 run_id로 가른다).
 */
export type StoredDocType = DocType | 'tax_invoice' | 'vat_tax_base_cert' | 'financial_statements_cert' | InstantCertDocType | Gov24CertDocType | 'other';

const INSTANT_CERT_DISPLAY = Object.fromEntries(INSTANT_CERTS.map((d) => [d.docType, d.label])) as Record<InstantCertDocType, string>;
const GOV24_CERT_DISPLAY = Object.fromEntries(GOV24_CERTS.map((d) => [d.docType, d.label])) as Record<Gov24CertDocType, string>;
const isGov24Doc = (docType: string): boolean => GOV24_CERTS.some((d) => d.docType === docType);
export type TextSource = 'text' | 'ocr' | 'scan';

/** 렌더러에 주는 보관함 항목. 파일 경로는 주지 않는다. */
export interface DocumentView {
  id: string;
  displayName: string;
  docType: StoredDocType;
  kind: DetectedKind;
  issuedOn: string | null;
  expiresOn: string | null;
  expirySource: ExpirySource | null;
  daysLeft: number | null;
  needsUser: boolean;
  reasons: string[];
  suggested: { issuedOn?: string; validUntil?: string };
  issuer: string | null;
  docNo: string | null;
  subjectBizNo: string | null;
  subjectMismatch: boolean;
  source: 'app' | 'import';
  textSource: TextSource;
  bytes: number;
  createdAt: string;
  runId: string | null;
  duplicate?: boolean;
}

/** 텍스트 층에서 핵심 칸을 못 뽑아 OCR로 다시 읽어 달라는 답. main이 다시 읽고 final로 부른다. */
export interface NeedsOcr {
  needsOcr: true;
}

const DISPLAY: Record<StoredDocType, string> = {
  national_tax_cert: '납세증명서(국세)',
  biz_registration_cert: '사업자등록증명',
  vat_tax_base_cert: '부가가치세 과세표준증명',
  financial_statements_cert: '표준재무제표증명',
  ...INSTANT_CERT_DISPLAY,
  ...GOV24_CERT_DISPLAY,
  tax_invoice: '전자세금계산서',
  other: '서류',
};
/** 문서함 서류 종류(증명서·세금계산서·직접 넣은 서류). 같은 표의 꾸러미 증빙·통장 파일·정산 파일은 문서함 서류가 아니다. */
export const BOX_DOC_TYPES: readonly string[] = Object.keys(DISPLAY);
export const RUN_ARTIFACT_DOC_TYPES: ReadonlySet<string> = new Set(['tax_invoice', 'national_tax_cert', 'biz_registration_cert', 'vat_tax_base_cert', 'financial_statements_cert', ...INSTANT_CERTS.map((d) => d.docType), ...GOV24_CERTS.map((d) => d.docType)]);
const KIND_DISPLAY: Partial<Record<DetectedKind, string>> = { localtax_cert: '지방세 납세증명서', biz_registration: '사업자등록증', closure_cert: '휴업/폐업 사실증명', english_cert: '영문 증명' };
const MAX_PDF = 15 * 1024 * 1024;
const MAX_TEXT = 1024 * 1024;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

const SUBJECT_REASONS = ['subject_mismatch', 'subject_unverified'];
const ocrReason = (source: TextSource | undefined) => (source === 'scan' ? 'scanned_text_layer' : source === 'ocr' ? 'read_by_ocr' : null);
const isRealDate = (v: string) => ISO.test(v) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);

function checkPdfText(v: unknown): PdfText {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== 'object' || typeof o.text !== 'string' || o.text.length > MAX_TEXT || !Number.isInteger(o.pages) || !Number.isInteger(o.totalPages) || typeof o.hasTextLayer !== 'boolean' || typeof o.scanned !== 'boolean') throw new ValidationError('bad_extract');
  if (o.ocrConfidence !== null && typeof o.ocrConfidence !== 'number') throw new ValidationError('bad_extract');
  return { text: o.text, pages: o.pages as number, totalPages: o.totalPages as number, hasTextLayer: o.hasTextLayer, scanned: o.scanned, ocrConfidence: o.ocrConfidence as number | null };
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
    const today = kstToday(this.now());
    return this.repo.list(BOX_DOC_TYPES).map((r) => this.view(r, today));
  }

  import(bytes: unknown, extract: unknown, opts: { altText?: unknown; final?: boolean } = {}): Promise<DocumentView | NeedsOcr> {
    const run = this.chain.then(() => this.importNow(bytes, extract, opts));
    this.chain = run.catch(() => {});
    return run;
  }

  importRunArtifact(bytes: unknown, o: { runId: string; docType: string }): Promise<DocumentView> {
    const run = this.chain.then(() => this.importArtifactNow(bytes, o));
    this.chain = run.catch(() => {});
    return run;
  }

  private async importArtifactNow(bytes: unknown, o: { runId: string; docType: string }): Promise<DocumentView> {
    if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > MAX_PDF) throw new ValidationError('input_size');
    if (Buffer.from(bytes.subarray(0, 1024)).indexOf('%PDF-') < 0) throw new ValidationError('not_pdf');
    if (!RUN_ARTIFACT_DOC_TYPES.has(o.docType)) throw new ValidationError('invalid_doc_type');
    if (typeof o.runId !== 'string' || !o.runId || o.runId.length > 100) throw new ValidationError('bad_run');
    const docType = o.docType as StoredDocType;
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const today = kstToday(this.now());
    const existing = this.repo.bySha256(sha256, BOX_DOC_TYPES);
    if (existing) return { ...this.view(await this.restoreFile(existing, bytes), today), duplicate: true };
    const business = this.profiles.byKind('business');
    if (!business) throw new ValidationError('profile_required');
    const none: Field = { value: null, reason: 'not_applicable' };
    const issuer = isGov24Doc(docType) ? '정부24' : '국세청 홈택스';
    const rule = DOC_TYPES.includes(docType as DocType) ? VALIDITY_RULES[docType as DocType] : null;
    const expiresAt = rule ? addDays(today, rule.days - 1) : null;
    const stored: StoredMeta = {
      v: 1,
      extractor: 'run_artifact',
      kind: 'unknown',
      fields: { issuedOn: { value: today, reason: null }, validUntil: none, issuer: { value: issuer, reason: null }, docNo: none, subjectBizNo: business.bizNo && !isGov24Doc(docType) ? { value: business.bizNo, reason: null } : none },
      expiry: { source: expiresAt ? 'rule' : null, needsUser: false, reasons: [] },
      text: { pages: 0, totalPages: 0, hasTextLayer: false, scanned: false, ocrConfidence: null, source: 'text' },
      subjectMismatch: false,
      confirmedAt: today,
    };
    const file = await this.writeFile(bytes, docType, today);
    try {
      const row = this.repo.insert({
        id: randomUUID(), profileId: business.id, docType, displayName: DISPLAY[docType], issuedAt: today, expiresAt, issuer,
        path: file, bytes: bytes.length, sha256, meta: stored as unknown as Record<string, unknown>, runId: o.runId,
      });
      return this.view(row, today);
    } catch (e) {
      await fs.unlink(file).catch(() => {});
      throw e;
    }
  }

  private async importNow(bytes: unknown, extract: unknown, opts: { altText?: unknown; final?: boolean }): Promise<DocumentView | NeedsOcr> {
    if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > MAX_PDF) throw new ValidationError('input_size');
    if (Buffer.from(bytes.subarray(0, 1024)).indexOf('%PDF-') < 0) throw new ValidationError('not_pdf');
    const pdf = checkPdfText(extract);
    if (opts.altText !== undefined && opts.altText !== null && (typeof opts.altText !== 'string' || opts.altText.length > MAX_TEXT)) throw new ValidationError('bad_extract');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const today = kstToday(this.now());
    const existing = this.repo.bySha256(sha256, BOX_DOC_TYPES);
    if (existing) return { ...this.view(await this.restoreFile(existing, bytes), today), duplicate: true };
    const business = this.profiles.byKind('business');
    if (!business) throw new ValidationError('profile_required');

    let meta = extractChecked(pdf.text);
    let used: TextSource = pdf.ocrConfidence !== null ? 'ocr' : pdf.scanned ? 'scan' : 'text';
    if (!opts.final && used !== 'ocr' && worthOcr(meta, pdf.text)) return { needsOcr: true };
    if (typeof opts.altText === 'string') {
      const layer = extractChecked(opts.altText);
      if (readScore(layer) >= readScore(meta)) {
        meta = layer;
        used = pdf.scanned ? 'scan' : 'text';
      }
    }
    const ocrGrade = used !== 'text';
    const docType: StoredDocType = meta.docType ?? 'other';
    const expiry = decideExpiry(meta, today, meta.docType ? this.repo.overrideDays(meta.docType) : null);
    const subject = meta.subjectBizNo.value;
    const subjectMismatch = !!subject && !!business.bizNo && subject !== business.bizNo;
    const reasons = [...expiry.reasons, ...(ocrGrade ? [ocrReason(used)!] : []), ...(subjectMismatch ? ['subject_mismatch'] : meta.docType && !subject ? ['subject_unverified'] : [])];
    const stored: StoredMeta = {
      v: 1,
      extractor: meta.extractor,
      kind: meta.kind,
      fields: { issuedOn: meta.issuedOn, validUntil: meta.validUntil, issuer: meta.issuer, docNo: meta.docNo, subjectBizNo: meta.subjectBizNo },
      expiry: { source: expiry.source, needsUser: expiry.needsUser || reasons.length > 0, reasons },
      text: { pages: pdf.pages, totalPages: pdf.totalPages, hasTextLayer: pdf.hasTextLayer, scanned: pdf.scanned, ocrConfidence: used === 'ocr' ? pdf.ocrConfidence : null, source: used },
      subjectMismatch,
      confirmedAt: null,
    };
    const displayName = meta.docType ? DISPLAY[docType] : (KIND_DISPLAY[meta.kind] ?? DISPLAY.other);
    const file = await this.writeFile(bytes, docType, meta.issuedOn.value ?? today);
    try {
      const row = this.repo.insert({
        id: randomUUID(),
        profileId: business.id,
        docType,
        displayName,
        issuedAt: meta.issuedOn.value,
        expiresAt: expiry.expiresOn,
        issuer: meta.issuer.value,
        path: file,
        bytes: bytes.length,
        sha256,
        meta: stored as unknown as Record<string, unknown>,
        runId: null,
      });
      return this.view(row, today);
    } catch (e) {
      await fs.unlink(file).catch(() => {});
      throw e;
    }
  }

  update(id: string, patch: { docType?: unknown; issuedOn?: unknown; expiresOn?: unknown }, seen?: unknown): DocumentView {
    const row = this.repo.get(id);
    if (!row || !BOX_DOC_TYPES.includes(row.docType)) throw new ValidationError('not_found');
    const s = (seen ?? null) as Record<string, unknown> | null;
    const dateOrNull = (v: unknown) => v === null || typeof v === 'string';
    if (typeof s !== 'object' || s === null || typeof s.docType !== 'string' || !dateOrNull(s.issuedOn) || !dateOrNull(s.expiresOn)) throw new ValidationError('seen_required');
    if (s.docType !== row.docType || s.issuedOn !== row.issuedAt || s.expiresOn !== row.expiresAt) throw new ValidationError('stale');
    if (row.runId) throw new ValidationError('app_document');
    const today = kstToday(this.now());
    const date = (v: unknown, code: string) => {
      if (v === null) return null;
      if (typeof v !== 'string' || !isRealDate(v)) throw new ValidationError(code);
      return v;
    };
    const docType = patch.docType === undefined ? (row.docType as StoredDocType) : patch.docType;
    if (docType !== 'other' && !(DOC_TYPES as readonly unknown[]).includes(docType)) throw new ValidationError('invalid_doc_type');
    const issuedOn = patch.issuedOn === undefined ? row.issuedAt : date(patch.issuedOn, 'invalid_issued_on');
    if (issuedOn && issuedOn > today) throw new ValidationError('issued_in_future');
    const expiresIn = patch.expiresOn === undefined ? undefined : date(patch.expiresOn, 'invalid_expires_on');
    const typeChanged = docType !== row.docType;
    const issuedChanged = issuedOn !== row.issuedAt;
    const expiresChanged = expiresIn !== undefined && expiresIn !== row.expiresAt;
    const meta = (row.meta ?? {}) as unknown as StoredMeta;
    const typed = docType === 'other' ? null : (docType as DocType);
    let expiresOn = row.expiresAt;
    let expiry: StoredMeta['expiry'];
    const missing = () => [...(typed && !issuedOn ? ['issued_on_missing'] : []), ...(typed === 'national_tax_cert' && !expiresOn ? ['expires_on_missing'] : [])];
    const carried = (meta.expiry?.reasons ?? []).filter((r) => SUBJECT_REASONS.includes(r));
    const withReasons = (source: ExpirySource | null, reasons: string[]): StoredMeta['expiry'] => ({ source, needsUser: reasons.length > 0, reasons });
    if (expiresChanged) {
      expiresOn = expiresIn;
      expiry = withReasons(expiresOn ? 'user' : null, [...missing(), ...carried]);
    } else if (!typed && typeChanged) {
      expiry = withReasons(row.expiresAt ? (meta.expiry?.source ?? 'user') : null, carried);
    } else if (typeChanged || issuedChanged) {
      const unknown: Field = { value: null, reason: 'not_found' };
      const kept = (f: Field | undefined) => (f && f.reason !== 'unsupported_doc' && f.reason !== 'not_applicable' ? f : unknown);
      const d = decideExpiry(
        {
          extractor: 'docmeta-v1',
          kind: typed ?? meta.kind ?? 'unknown',
          docType: typed,
          issuedOn: issuedOn ? { value: issuedOn, reason: null } : unknown,
          validUntil: typed === 'national_tax_cert' ? kept(meta.fields?.validUntil) : { value: null, reason: 'not_applicable' },
          issuer: kept(meta.fields?.issuer),
          docNo: kept(meta.fields?.docNo),
          subjectBizNo: kept(meta.fields?.subjectBizNo),
          uncertain: [],
          candidates: [],
        },
        today,
        typed ? this.repo.overrideDays(typed) : null,
      );
      const fromOcr = d.source === 'document' || !issuedChanged ? ocrReason(meta.text?.source) : null;
      const unseen = d.expiresOn !== row.expiresAt ? 'expiry_recomputed' : null;
      expiresOn = d.expiresOn;
      expiry = withReasons(d.source, [...d.reasons, ...(fromOcr ? [fromOcr] : []), ...(unseen ? [unseen] : []), ...carried]);
    } else {
      const cur = meta.expiry ?? { source: null, needsUser: false, reasons: [] };
      const decided = cur.source === 'rule' || cur.reasons.some((r) => r.startsWith('valid_until_'));
      expiry = withReasons(decided && cur.source ? 'user' : cur.source, missing());
    }
    if (issuedOn && expiresOn && expiresOn < issuedOn) throw new ValidationError('expires_before_issued');
    if (typed === 'national_tax_cert' && issuedOn && expiresOn && expiresOn > addDays(issuedOn, VALIDITY_RULES.national_tax_cert.days)) throw new ValidationError('expires_after_legal_max');
    const next = this.repo.update(id, {
      docType: docType as string,
      displayName: typeChanged ? DISPLAY[docType as StoredDocType] : row.displayName,
      issuedAt: issuedOn,
      expiresAt: expiresOn,
      meta: { ...meta, expiry, confirmedAt: this.now().toISOString() } as unknown as Record<string, unknown>,
    });
    return this.view(next, today);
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

  private view(r: DocumentRow, today: string): DocumentView {
    const m = (r.meta ?? {}) as Partial<StoredMeta>;
    const f = m.fields;
    const value = (x: Field | undefined) => x?.value ?? null;
    const suggested: DocumentView['suggested'] = {};
    if (f?.issuedOn?.suggested) suggested.issuedOn = f.issuedOn.suggested;
    const valid = f?.validUntil ? validityCandidate(f.validUntil, r.issuedAt) : undefined;
    if (valid) suggested.validUntil = valid;
    return {
      id: r.id,
      displayName: r.displayName ?? DISPLAY.other,
      docType: r.docType as StoredDocType,
      kind: m.kind ?? 'unknown',
      issuedOn: r.issuedAt,
      expiresOn: r.expiresAt,
      expirySource: m.expiry?.source ?? null,
      daysLeft: r.expiresAt ? daysLeft(r.expiresAt, today) : null,
      needsUser: m.expiry?.needsUser ?? false,
      reasons: m.expiry?.reasons ?? [],
      suggested,
      issuer: r.issuer,
      docNo: value(f?.docNo),
      subjectBizNo: value(f?.subjectBizNo),
      subjectMismatch: m.subjectMismatch ?? false,
      source: r.runId || m.origin === 'app' ? 'app' : 'import',
      runId: r.runId ?? null,
      textSource: m.text?.source ?? 'text',
      bytes: r.bytes,
      createdAt: r.createdAt,
    };
  }

  private async restoreFile(row: DocumentRow, bytes: Uint8Array): Promise<DocumentRow> {
    const raw = await fs.readFile(row.path).catch(() => null);
    if (raw && this.opens(raw, row.sha256)) return row;
    const file = await this.writeFile(bytes, row.docType, row.issuedAt ?? kstToday(this.now()));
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

  private async writeFile(bytes: Uint8Array, docType: string, day: string): Promise<string> {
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
        const dest = path.join(dir, docFileName(docType, day, 'pdf', i));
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
