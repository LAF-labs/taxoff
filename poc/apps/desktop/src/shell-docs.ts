import { RUN_ARTIFACT_DOC_TYPES, type DocumentView } from '@sax/engine';
import { hm, type Doc } from './shell-model.ts';
import type { EngineCall, ImportResult } from './vault-import.ts';

export type DocsImportResult = (Exclude<ImportResult, null> & { doc?: Doc }) | null;

export interface DocsProvider {
  list(): Promise<Doc[]>;
  importPdf(params: Record<string, unknown>): Promise<DocsImportResult>;
  update(id: string, patch: Record<string, unknown>, seen: unknown): Promise<Doc>;
  rename(id: string, name: string, seen: string): Promise<Doc>;
  read(id: string): Promise<{ name: string; bytes: Uint8Array }>;
  remove(id: string): Promise<DocumentView>;
}

export type Importer = (params: Record<string, unknown>, engine: EngineCall) => Promise<ImportResult>;

const clock = (iso: string): string | undefined => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? undefined : hm(d);
};

export function toShellDoc(v: DocumentView): Doc {
  if (v.runId)
    return { id: v.id, name: v.displayName, kind: v.docType === 'tax_invoice' ? '세금계산서' : '증명서', docName: v.displayName, profile: 'business', issuedOn: v.issuedOn, issuedAt: clock(v.createdAt), source: '앱이 발급', runId: v.runId, deleted: v.fileMissing, ext: v.ext };
  return {
    id: v.id,
    name: v.displayName,
    kind: v.docType === 'tax_invoice' ? '세금계산서' : RUN_ARTIFACT_DOC_TYPES.has(v.docType) ? '증명서' : '직접 추가',
    docName: v.displayName,
    profile: 'business',
    issuedOn: v.issuedOn,
    source: v.source === 'app' ? '앱이 발급' : '직접 추가',
    deleted: v.fileMissing,
    ext: v.ext,
    vault: {
      needsUser: v.needsUser,
      reasons: v.reasons,
      suggested: v.suggested,
      docType: v.docType as NonNullable<Doc['vault']>['docType'],
      textSource: v.textSource,
      docNo: v.docNo,
      issuer: v.issuer,
      subjectName: v.subjectName,
      subjectBizNo: v.subjectBizNo,
      subjectMismatch: v.subjectMismatch,
    },
  };
}

function withDoc(r: ImportResult): DocsImportResult {
  if (r?.status !== 'imported') return r;
  return { ...r, doc: toShellDoc(r.document as DocumentView) };
}

export function engineDocsProvider(engine: EngineCall, importer: Importer): DocsProvider {
  return {
    list: async () => ((await engine('db.query.documents.list', {})) as DocumentView[]).map(toShellDoc),
    importPdf: async (params) => withDoc(await importer(params, engine)),
    update: async (id, patch, seen) => toShellDoc((await engine('document.update', { id, patch, seen })) as DocumentView),
    rename: async (id, name, seen) => toShellDoc((await engine('document.rename', { id, name, seen })) as DocumentView),
    read: async (id) => (await engine('document.read', { id })) as { name: string; bytes: Uint8Array },
    remove: async (id) => (await engine('document.delete', { id })) as DocumentView,
  };
}

