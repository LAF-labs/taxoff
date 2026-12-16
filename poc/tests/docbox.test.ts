import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { PcFileIntake } from '@sax/bundle';
import { FileCipher, formatBizNo, openDatabase, RunRepo, syntheticBizNo, type Db } from '@sax/db';
import { BizVerifier, DataService, docsForPhone, runHistory, type DocumentView } from '@sax/engine';
import { Egress } from '@sax/net';
import { readPastRuns } from '../apps/desktop/src/run-history.ts';

const BIZ = syntheticBizNo(17);
const NOW = new Date('2026-11-10T03:00:00Z');
const taxText = `발급번호 0123-457-5258-910\n납세증명서\n주민등록번호(사업자등록번호) ${formatBizNo(BIZ)}\n유효기간 2026년 11월 30일\n「국세징수법」 … 다른 체납액이 없음을 증명합니다.\n담당부서 민원봉사실\n2026년 11월 1일\n가나세무서장 직인`;
const extract = { text: taxText, pages: 1, totalPages: 1, hasTextLayer: true, scanned: false, ocrConfidence: null };
const pdf = () => new Uint8Array(Buffer.from(`%PDF-1.7\n% ${randomBytes(8).toString('hex')}\n%%EOF\n`));
const jpeg = () => new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(64)]));

describe('문서함: 서류만 보이고, 같은 파일이 다른 칸에 있어도 서류로 넣는다', () => {
  let root: string;
  let db: Db;
  let svc: DataService;
  let pc: PcFileIntake;
  let profileId: string;
  const call = <T>(m: string, p: Record<string, unknown> = {}) => svc.handle(m, p) as Promise<T>;

  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'sax-docbox-'));
    db = openDatabase(path.join(root, 'db.sqlite'), new Uint8Array(randomBytes(32)));
    const files = new FileCipher(new Uint8Array(32));
    svc = new DataService(db, new BizVerifier(new Egress()), files, { vaultDir: path.join(root, 'vault'), now: () => NOW });
    pc = new PcFileIntake(db, { files, vaultDir: path.join(root, 'vault'), now: () => NOW });
    profileId = (await call<{ id: string }>('profile.upsert', { kind: 'business', displayName: '가나다상회', bizNo: BIZ })).id;
  });
  afterEach(async () => {
    db.close();
    await fsp.rm(root, { recursive: true, force: true });
  });

  it('꾸러미 증빙으로 먼저 넣은 PDF를 문서함에 넣으면 납세증명서로 들어가고, 증빙은 PC·폰 문서함에 없다', async () => {
    const bytes = pdf();
    const photo = await pc.handle('receipt.pcStore', { profileId, bytes: jpeg(), format: 'jpg' }) as { docId: string };
    const paper = await pc.handle('receipt.pcStore', { profileId, bytes, format: 'pdf' }) as { docId: string };

    const doc = await call<DocumentView & { duplicate?: boolean }>('document.import', { bytes, extract });
    assert.deepEqual([doc.docType, doc.duplicate ?? false, doc.expiresOn], ['national_tax_cert', false, '2026-11-30']);
    assert.notEqual(doc.id, paper.docId);

    const box = await call<DocumentView[]>('db.query.documents.list');
    assert.deepEqual(box.map((d) => d.id), [doc.id]);
    assert.deepEqual(docsForPhone(db).map((d) => d.id), [doc.id]);

    const again = await call<DocumentView & { duplicate?: boolean }>('document.import', { bytes, extract });
    assert.deepEqual([again.id, again.duplicate], [doc.id, true]);

    for (const id of [photo.docId, paper.docId])
      await assert.rejects(call('document.update', { id, patch: { docType: 'other' }, seen: { docType: 'paper_receipt', issuedOn: null, expiresOn: null } }), /not_found/);
  });
});

describe('발급한 세금계산서 목록(문서함·거래처)은 다른 실행에 밀려나지 않는다', () => {
  it('세금계산서 뒤에 리포트 받기 실행이 50번 있어도 그 세금계산서가 목록에 있다', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'sax-docbox-runs-'));
    const db = openDatabase(path.join(root, 'db.sqlite'), new Uint8Array(randomBytes(32)));
    try {
      const runs = new RunRepo(db);
      const run = (id: string, playbookId: string) => {
        runs.create({ id, playbookId, playbookVersion: '1.0.0', packageDigest: 'd', profileId: 'p', trigger: 'local', inputsHash: 'h' });
        runs.finish(id, 'success');
      };
      run('inv-1', 'hometax.invoice.issue');
      for (let i = 0; i < 50; i++) run(`report-${i}`, 'hometax.report.sync');
      const rpc = async (m: string, p: Record<string, unknown>) => {
        assert.equal(m, 'db.query.runs.history');
        return runHistory(db, null, p.limit as number, p.issuedOnly === true, p.invoices === true);
      };
      const past = await readPastRuns(rpc, () => {});
      assert.deepEqual(past.map((r) => r.runId), ['inv-1']);
    } finally {
      db.close();
      await fsp.rm(root, { recursive: true, force: true });
    }
  });
});
