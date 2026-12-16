import { DocumentRepo, type Db } from '@sax/db';
import { BOX_DOC_TYPES } from './documents.ts';

export interface DocPhoneRow {
  id: string;
  name: string;
  docType: string;
  issuedOn: string | null;
  expiresOn: string | null;
  bytes: number;
  sha256: string;
}

export function docsForPhone(db: Db): DocPhoneRow[] {
  return new DocumentRepo(db).list(BOX_DOC_TYPES).map((r) => ({
    id: r.id, name: r.displayName ?? '서류', docType: r.docType, issuedOn: r.issuedAt, expiresOn: r.expiresAt, bytes: r.bytes, sha256: r.sha256,
  }));
}
