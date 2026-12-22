import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { docFileLabel, DocumentRepo, FileCipher, sealGcm, formatBizNo, openDatabase, syntheticBizNo, type Db } from '@sax/db';
import { BizVerifier, DataService, sealVaultFiles, type DocumentView } from '@sax/engine';
import { MAIN_ONLY } from '@sax/engine/protocol';
import { Egress } from '@sax/net';

const BIZ = syntheticBizNo(7);
const OTHER = syntheticBizNo(8);
const NOW = new Date('2026-11-10T03:00:00Z');

const taxText = (biz = BIZ, valid = '2026년 11월 30일') =>
  `발급번호 0123-457-5258-910\n납세증명서\n주민등록번호(사업자등록번호) ${formatBizNo(biz)}\n유효기간 ${valid}\n「국세징수법」 … 다른 체납액이 없음을 증명합니다.\n담당부서 민원봉사실\n2026년 11월 1일\n가나세무서장 직인`;
const bizText = `발급번호 T123-472-2634-650\n사업자등록증명\n사업자등록번호 ${formatBizNo(BIZ)}\n개업일 2019년 04월 11일 사업자등록일 2019년 04월 14일\n위와 같이 증명합니다.\n2026년 10월 06일\n아자세무서장 (인)`;
const pdf = (tag: string) => new Uint8Array(Buffer.from(`%PDF-1.7\n% ${tag} ${randomBytes(8).toString('hex')}\n%%EOF\n`));
const fileCipher = new FileCipher(new Uint8Array(32));
const extract = (text: string, o: { hasTextLayer?: boolean; scanned?: boolean; ocrConfidence?: number | null } = {}) => ({ text, pages: 1, totalPages: 1, hasTextLayer: o.hasTextLayer ?? true, scanned: o.scanned ?? false, ocrConfidence: o.ocrConfidence ?? null });

describe('보관함(DocumentService)', () => {
  let root: string;
  let vault: string;
  let db: Db;
  let svc: DataService;
  const call = <T>(m: string, p: Record<string, unknown> = {}) => svc.handle(m, p) as Promise<T>;

  before(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'sax-vault-'));
  });
  after(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });
  beforeEach(async () => {
    vault = await fsp.mkdtemp(path.join(root, 'v-'));
    db = openDatabase(path.join(vault, '..', `${path.basename(vault)}.sqlite`), new Uint8Array(randomBytes(32)));
    svc = new DataService(db, new BizVerifier(new Egress()), fileCipher, { vaultDir: vault, now: () => NOW });
  });
  afterEach(() => {
    mock.restoreAll();
    db.close();
  });
  const business = (biz = BIZ) => call('profile.upsert', { kind: 'business', displayName: '주식회사 가나다테크', bizNo: biz });
  const upd = async (id: string, patch: Record<string, unknown>) => {
    const cur = (await call<DocumentView[]>('db.query.documents.list')).find((d) => d.id === id);
    return call<DocumentView>('document.update', { id, patch, seen: cur && { docType: cur.docType, issuedOn: cur.issuedOn } });
  };

  it('사업자 프로필이 없으면 profile_required, 파일도 남지 않는다', async () => {
    await assert.rejects(call('document.import', { bytes: pdf('a'), extract: extract(taxText()) }), /profile_required/);
    assert.deepEqual(await fsp.readdir(vault), []);
  });

  it('납세증명서: 파일명에 PII 없음, 0600, sha256, 문서에서 읽은 발급일', async () => {
    await business();
    const bytes = pdf('tax');
    const d = await call<DocumentView>('document.import', { bytes, extract: extract(taxText()) });
    assert.equal(d.docType, 'national_tax_cert');
    assert.equal(d.displayName, '납세증명서(국세)');
    assert.deepEqual([d.issuedOn, d.needsUser], ['2026-11-01', false]);
    assert.ok(!('expiresOn' in d), '만료일은 없다(받는 곳이 정한다)');
    assert.deepEqual([d.issuer, d.docNo, d.subjectBizNo, d.subjectMismatch, d.source, d.textSource], ['가나세무서장', '0123-457-5258-910', BIZ, false, 'import', 'text']);
    const files = await fsp.readdir(vault);
    assert.equal(files.length, 1);
    assert.match(files[0]!, /^납세증명서_20261101\.pdf$/);
    const row = new DocumentRepo(db).get(d.id)!;
    assert.equal(row.sha256, createHash('sha256').update(bytes).digest('hex'));
    assert.deepEqual(fileCipher.open(await fsp.readFile(row.path), docFileLabel(row.sha256)), bytes);
    assert.deepEqual(await call('document.read', { id: d.id }), { name: '납세증명서_20261101.pdf', bytes });
    if (process.platform !== 'win32') assert.equal((await fsp.stat(row.path)).mode & 0o777, 0o600);
    assert.ok(!JSON.stringify(row.meta).includes('국세징수법'), '원문 텍스트는 저장하지 않는다');
    assert.equal(!('path' in d), true, '렌더러 보기에 경로가 없다');
  });

  it('PDF가 아닌 서류(한글·사진 등)는 읽지 않고 원본 그대로 봉인해 서류로 둔다. 이름은 고른 파일 이름, 확장자는 그대로', async () => {
    await business();
    const bytes = new Uint8Array(randomBytes(64));
    const d = await call<DocumentView>('document.importFile', { bytes, name: '/Users/x/임대차 계약서.HWP' });
    assert.deepEqual([d.docType, d.displayName, d.ext, d.needsUser, d.issuedOn], ['other', '임대차 계약서', 'hwp', false, null]);
    assert.deepEqual(await call('document.read', { id: d.id }), { name: '서류_20261110.hwp', bytes });
    assert.equal((await call<DocumentView>('document.importFile', { bytes, name: '다른이름.hwp' })).duplicate, true);
    await assert.rejects(call('document.importFile', { bytes: new Uint8Array(randomBytes(8)), name: '확장자없음' }), /bad_name/);
    await assert.rejects(call('document.importFile', { bytes: new Uint8Array(0), name: 'a.png' }), /input_size/);
  });

  it('사진은 글자를 읽어 알아보고, 못 알아본 채 들어간 같은 사진을 다시 넣으면 새로 읽어 바로잡는다', async () => {
    await business();
    const bytes = new Uint8Array(randomBytes(64));
    const first = await call<DocumentView>('document.importFile', { bytes, name: '카톡사진.png' });
    assert.deepEqual([first.docType, first.ext], ['other', 'png']);
    const again = await call<DocumentView>('document.importFile', { bytes, name: '카톡사진.png', ocr: { text: bizText, confidence: 0.9 } });
    assert.deepEqual([again.id, again.docType, again.ext, again.duplicate], [first.id, 'biz_registration_cert', 'png', undefined]);
    assert.equal((await call<DocumentView>('document.importFile', { bytes, name: '카톡사진.png', ocr: { text: bizText, confidence: 0.9 } })).duplicate, true, '알아본 뒤에는 다시 넣어도 그대로');
    const photo = await call<DocumentView>('document.importFile', { bytes: new Uint8Array(randomBytes(64)), name: 'scan.jpg', ocr: { text: bizText, confidence: 0.9 } });
    assert.deepEqual([photo.docType, photo.ext, photo.issuedOn], ['biz_registration_cert', 'jpg', '2026-10-06']);
  });

  it('서류 이름은 사장님이 바꿀 수 있고, 종류를 고치거나 다시 읽어도 그 이름을 둔다', async () => {
    await business();
    const bytes = new Uint8Array(randomBytes(64));
    const a = await call<DocumentView>('document.importFile', { bytes, name: '카톡사진.png' });
    await assert.rejects(call('document.rename', { id: a.id, name: '새 이름', seen: '다른 이름' }), /stale/);
    await assert.rejects(call('document.rename', { id: a.id, name: '  ', seen: a.displayName }), /invalid_name/);
    await assert.rejects(call('document.rename', { id: a.id, name: '가'.repeat(61), seen: a.displayName }), /invalid_name/);
    const r = await call<DocumentView>('document.rename', { id: a.id, name: '  에스제이\n사업자등록증명 ', seen: a.displayName });
    assert.equal(r.displayName, '에스제이 사업자등록증명');
    const read = await call<DocumentView>('document.importFile', { bytes, name: '카톡사진.png', ocr: { text: bizText, confidence: 0.9 } });
    assert.deepEqual([read.docType, read.displayName], ['biz_registration_cert', '에스제이 사업자등록증명']);
    const typed = await upd(read.id, { docType: 'national_tax_cert' });
    assert.equal(typed.displayName, '에스제이 사업자등록증명');
  });

  it('같은 파일을 다시 넣으면 새로 쓰지 않고 기존 항목(duplicate)', async () => {
    await business();
    const bytes = pdf('dup');
    const a = await call<DocumentView>('document.import', { bytes, extract: extract(taxText()) });
    const b = await call<DocumentView>('document.import', { bytes, extract: extract(taxText()) });
    assert.equal(b.id, a.id);
    assert.equal(b.duplicate, true);
    assert.equal((await fsp.readdir(vault)).length, 1);
  });

  it('목록은 최근 발급순', async () => {
    await business();
    await call('document.import', { bytes: pdf('biz'), extract: extract(bizText) });
    await call('document.import', { bytes: pdf('tax'), extract: extract(taxText()) });
    const list = await call<DocumentView[]>('db.query.documents.list');
    assert.deepEqual(list.map((d) => [d.docType, d.issuedOn, d.needsUser]), [
      ['national_tax_cert', '2026-11-01', false],
      ['biz_registration_cert', '2026-10-06', false],
    ]);
  });

  it('다른 사업자 서류는 표시하고, OCR로 읽은 서류는 확인을 요구한다. 문서의 유효기간 줄은 보지 않는다', async () => {
    await business();
    const other = await call<DocumentView>('document.import', { bytes: pdf('o'), extract: extract(taxText(OTHER)) });
    assert.equal(other.subjectMismatch, true);
    const ocr = await call<DocumentView>('document.import', { bytes: pdf('ocr'), extract: extract(taxText(), { hasTextLayer: false, ocrConfidence: 88 }) });
    assert.deepEqual([ocr.needsUser, ocr.reasons, ocr.textSource], [true, ['read_by_ocr'], 'ocr']);
    const scan = await call<DocumentView>('document.import', { bytes: pdf('scan'), extract: extract(taxText(), { scanned: true }) });
    assert.deepEqual([scan.needsUser, scan.reasons, scan.textSource], [true, ['scanned_text_layer'], 'scan'], '스캐너가 덧입힌 글자 층도 원본으로 믿지 않는다');
    const far = await call<DocumentView>('document.import', { bytes: pdf('far'), extract: extract(taxText(BIZ, '2027년 1월 1일')) });
    assert.deepEqual([far.needsUser, far.reasons], [false, []]);
  });

  it('알아보지 못한 서류도 보관한다(종류 other, 확인 필요)', async () => {
    await business();
    const d = await call<DocumentView>('document.import', { bytes: pdf('x'), extract: extract('( 휴업 폐업 ) 사 실 증 명\n가나세무서장') });
    assert.deepEqual([d.docType, d.kind, d.displayName, d.needsUser], ['other', 'closure_cert', '휴업/폐업 사실증명', true]);
    assert.match((await fsp.readdir(vault))[0]!, /^서류_20261110\.pdf$/);
  });

  it('사용자 확인: 그대로 확인하면 확인함, 종류·발급일을 고치면 그 값으로 확인함', async () => {
    await business();
    const t = await call<DocumentView>('document.import', { bytes: pdf('t'), extract: extract(taxText(), { ocrConfidence: 88 }) });
    assert.deepEqual([t.needsUser, t.reasons], [true, ['read_by_ocr']]);
    const confirmed = await upd(t.id, {});
    assert.deepEqual([confirmed.needsUser, confirmed.reasons, confirmed.issuedOn], [false, [], '2026-11-01']);
    const moved = await upd(t.id, { issuedOn: '2026-11-02' });
    assert.deepEqual([moved.issuedOn, moved.needsUser], ['2026-11-02', false]);
    const x = await call<DocumentView>('document.import', { bytes: pdf('x'), extract: extract('영수증'), final: true });
    const typed = await upd(x.id, { docType: 'national_tax_cert', issuedOn: '2026-11-03' });
    assert.deepEqual([typed.docType, typed.displayName, typed.issuedOn, typed.needsUser], ['national_tax_cert', '납세증명서(국세)', '2026-11-03', false]);
  });

  it('본 값(seen)이 없거나 저장값과 다르면 거부한다', async () => {
    await business();
    const b = await call<DocumentView>('document.import', { bytes: pdf('b'), extract: extract(bizText) });
    await assert.rejects(call('document.update', { id: b.id, patch: {} }), /seen_required/);
    await assert.rejects(call('document.update', { id: b.id, patch: {}, seen: { docType: b.docType } }), /seen_required/);
    const seen = { docType: b.docType, issuedOn: b.issuedOn };
    await call<DocumentView>('document.update', { id: b.id, patch: { issuedOn: '2026-11-02' }, seen });
    await assert.rejects(call('document.update', { id: b.id, patch: {}, seen }), /stale/);
  });

  it('예전에 저장한 만료 사유는 보이지 않는다', async () => {
    await business();
    const d = await call<DocumentView>('document.import', { bytes: pdf('old'), extract: extract(bizText) });
    const row = new DocumentRepo(db).get(d.id)!;
    new DocumentRepo(db).update(d.id, { docType: row.docType, displayName: row.displayName, issuedAt: row.issuedAt, meta: { ...row.meta, expiry: { expiresOn: '2026-11-05', source: 'rule', needsUser: true, reasons: ['valid_until_out_of_range', 'expiry_recomputed', 'subject_unverified'] } } });
    const v = (await call<DocumentView[]>('db.query.documents.list')).find((x) => x.id === d.id)!;
    assert.deepEqual([v.needsUser, v.reasons], [true, ['subject_unverified']]);
  });

  it('다른 사업자 서류·사업자번호를 못 읽은 서류는 확인을 받는다(수정해도 남고, 그대로 확인하면 지운다)', async () => {
    await business();
    const other = await call<DocumentView>('document.import', { bytes: pdf('other-biz'), extract: extract(taxText(OTHER)) });
    assert.deepEqual([other.subjectMismatch, other.needsUser, other.reasons], [true, true, ['subject_mismatch']]);
    const edited = await upd(other.id, { issuedOn: '2026-11-02' });
    assert.deepEqual([edited.needsUser, edited.reasons], [true, ['subject_mismatch']]);
    const ok = await upd(other.id, {});
    assert.deepEqual([ok.needsUser, ok.reasons, ok.subjectMismatch], [false, [], true]);
    const unread = await call<DocumentView>('document.import', { bytes: pdf('no-biz'), extract: extract(taxText().replace(formatBizNo(BIZ), '800101-*******')) });
    assert.deepEqual([unread.needsUser, unread.reasons], [true, ['subject_unverified']]);
  });

  it('발급일 없는 서류는 그대로 확인해도 확인 필요로 남는다(발급한 지 며칠인지 셀 수 없다)', async () => {
    await business();
    const d = await call<DocumentView>('document.import', { bytes: pdf('no-issued'), extract: extract(bizText.replace('2026년 10월 06일', '')), final: true });
    assert.equal(d.issuedOn, null);
    const confirmed = await upd(d.id, {});
    assert.deepEqual([confirmed.needsUser, confirmed.reasons], [true, ['issued_on_missing']]);
    const filled = await upd(d.id, { issuedOn: '2026-10-06' });
    assert.deepEqual([filled.needsUser, filled.reasons], [false, []]);
  });

  it('텍스트 층에서 핵심 칸을 못 뽑으면 저장하지 않고 OCR 다시 읽기를 청한다. final이면 나은 쪽으로 저장', async () => {
    await business();
    const header = '홈택스 출력 머리말 문구가 여기에 있습니다 페이지 1/1';
    const bytes = pdf('retry');
    const first = await call<{ needsOcr?: boolean }>('document.import', { bytes, extract: extract(header) });
    assert.deepEqual(first, { needsOcr: true });
    assert.deepEqual(await fsp.readdir(vault), [], '아직 쓰지 않는다');
    const d = await call<DocumentView>('document.import', { bytes, extract: extract(header), ocr: { text: taxText(), confidence: 85 }, final: true });
    assert.deepEqual([d.docType, d.textSource, d.needsUser, d.reasons], ['national_tax_cert', 'ocr', true, ['read_by_ocr']]);
    const e = await call<DocumentView>('document.import', { bytes: pdf('retry2'), extract: extract(bizText), ocr: { text: '알아볼 수 없는 OCR 결과', confidence: 40 }, final: true });
    assert.deepEqual([e.docType, e.textSource, e.needsUser], ['biz_registration_cert', 'text', false]);
    const local = await call<DocumentView>('document.import', { bytes: pdf('local'), extract: extract('지방세 납세증명서\n위와 같이 증명합니다.\n2026년 11월 2일\n가나구청장') });
    assert.deepEqual([local.docType, local.displayName, local.issuedOn, local.needsUser], ['localtax_cert', '지방세 납세증명서', '2026-11-02', false]);
  });

  it('같은 파일을 동시에 넣어도 한 건만 저장한다(가져오기는 한 번에 하나)', async () => {
    await business();
    const bytes = pdf('same');
    const [a, b] = await Promise.all([call<DocumentView>('document.import', { bytes, extract: extract(taxText()) }), call<DocumentView>('document.import', { bytes, extract: extract(taxText()) })]);
    assert.equal(a.id, b.id);
    assert.equal([a, b].filter((d) => d.duplicate).length, 1);
    assert.equal((await fsp.readdir(vault)).length, 1);
  });

  it('보관함 파일이 지워졌으면 같은 파일을 다시 넣을 때 되살린다', async () => {
    await business();
    const bytes = pdf('gone');
    const d = await call<DocumentView>('document.import', { bytes, extract: extract(taxText()) });
    const row = new DocumentRepo(db).get(d.id)!;
    await fsp.rm(row.path);
    const again = await call<DocumentView>('document.import', { bytes, extract: extract(taxText()) });
    assert.equal(again.duplicate, true);
    const path2 = new DocumentRepo(db).get(d.id)!.path;
    assert.deepEqual(fileCipher.open(await fsp.readFile(path2), docFileLabel(row.sha256)), bytes);
  });

  it('보관함 파일을 다른 서류 것으로 바꿔 놓으면 열지 않고, 같은 파일을 다시 넣으면 되살린다. 예전 봉인은 켤 때 묶어 다시 쓴다', async () => {
    await business();
    const a = pdf('a');
    const b = pdf('b');
    const da = await call<DocumentView>('document.import', { bytes: a, extract: extract(taxText()) });
    const db2 = await call<DocumentView>('document.import', { bytes: b, extract: extract(taxText()) });
    const rowA = new DocumentRepo(db).get(da.id)!;
    const rowB = new DocumentRepo(db).get(db2.id)!;
    await fsp.copyFile(rowA.path, rowB.path);
    await assert.rejects(call('document.read', { id: db2.id }), /file_unreadable/);
    assert.deepEqual((await call<{ bytes: Uint8Array }>('document.read', { id: da.id })).bytes, a);
    assert.equal((await call<DocumentView>('document.import', { bytes: b, extract: extract(taxText()) })).duplicate, true);
    assert.deepEqual((await call<{ bytes: Uint8Array }>('document.read', { id: db2.id })).bytes, b);

    const cur = new DocumentRepo(db).get(db2.id)!.path;
    await fsp.writeFile(cur, sealGcm(Buffer.alloc(32), Buffer.from('SAXF1', 'latin1'), b, 'SAX-file-v1'));
    await assert.rejects(call('document.read', { id: db2.id }), /file_unreadable/);
    assert.deepEqual(await sealVaultFiles(vault, fileCipher), { sealed: 1, failed: [] });
    assert.deepEqual((await call<{ bytes: Uint8Array }>('document.read', { id: db2.id })).bytes, b);
    assert.deepEqual(await sealVaultFiles(vault, fileCipher), { sealed: 0, failed: [] });
  });

  it('잘못된 수정은 거부한다', async () => {
    await business();
    const d = await call<DocumentView>('document.import', { bytes: pdf('t'), extract: extract(taxText()) });
    await assert.rejects(upd(d.id, { issuedOn: '2026-02-30' }), /invalid_issued_on/);
    await assert.rejects(upd(d.id, { issuedOn: '11/01/2026' }), /invalid_issued_on/);
    await assert.rejects(upd(d.id, { docType: 'tax_invoice' }), /invalid_doc_type/);
    await assert.rejects(upd(d.id, { issuedOn: '2026-11-11' }), /issued_in_future/);
    await assert.rejects(upd('nope', {}), /not_found/);
  });

  it('입력 검사: 크기·PDF 머리·추출 모양', async () => {
    await business();
    await assert.rejects(call('document.import', { bytes: new Uint8Array(0), extract: extract(taxText()) }), /input_size/);
    await assert.rejects(call('document.import', { bytes: new TextEncoder().encode('hello'), extract: extract(taxText()) }), /not_pdf/);
    await assert.rejects(call('document.import', { bytes: 'x', extract: extract(taxText()) }), /input_size/);
    await assert.rejects(call('document.import', { bytes: pdf('e'), extract: { text: 1 } }), /bad_extract/);
    await assert.rejects(call('document.import', { bytes: pdf('e'), extract: { ...extract(taxText()), ocrConfidence: 'x' } }), /bad_extract/);
    await assert.rejects(call('document.import', { bytes: pdf('e'), extract: { ...extract(taxText()), scanned: undefined } }), /bad_extract/);
    await assert.rejects(call('document.import', { bytes: pdf('e'), extract: extract(taxText()), ocr: { text: 7, confidence: null }, final: true }), /bad_extract/);
  });

  it('DB 등록이 실패하면 보관함에 쓴 파일을 지운다', async () => {
    await business();
    mock.method(DocumentRepo.prototype, 'insert', () => {
      throw new Error('disk full');
    });
    await assert.rejects(call('document.import', { bytes: pdf('f'), extract: extract(taxText()) }), /disk full/);
    assert.deepEqual(await fsp.readdir(vault), []);
  });

  it('지난 실행이 남긴 임시 파일을 지우고(같은 이름 폴더는 두고), 하드 링크를 못 거는 폴더는 복사로 넣는다', async () => {
    await business();
    await fsp.writeFile(path.join(vault, '.tmp-left-over'), 'x');
    await fsp.mkdir(path.join(vault, '.tmp-a-folder'));
    mock.method(fsp, 'link', async () => {
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    });
    const d = await call<DocumentView>('document.import', { bytes: pdf('l'), extract: extract(taxText()) });
    const files = (await fsp.readdir(vault)).filter((f) => f !== '.tmp-a-folder');
    assert.deepEqual(files.length, 1);
    assert.ok(!files[0]!.startsWith('.tmp-'));
    assert.equal(new DocumentRepo(db).get(d.id)!.path, path.join(vault, files[0]!));
  });

  it('이름을 붙인 뒤 임시 파일을 못 지워도(백신 잠금 등) 가져오기는 성공한다', async () => {
    await business();
    const realRm = fsp.rm.bind(fsp);
    mock.method(fsp, 'rm', async (p: string, o: unknown) => {
      if (path.basename(String(p)).startsWith('.tmp-')) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      return realRm(p, o as never);
    });
    const d = await call<DocumentView>('document.import', { bytes: pdf('busy'), extract: extract(taxText()) });
    assert.ok(new DocumentRepo(db).get(d.id));
  });

  it('같은 이름이 이미 있으면 덮어쓰지 않고 다른 이름으로', async () => {
    await business();
    let calls = 0;
    const real = fsp.link.bind(fsp);
    mock.method(fsp, 'link', async (a: string, b: string) => {
      if (calls++ === 0) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
      return real(a, b);
    });
    await call('document.import', { bytes: pdf('n'), extract: extract(taxText()) });
    assert.equal(calls, 2);
    assert.equal((await fsp.readdir(vault)).length, 1);
  });

});

describe('main 경계: document.import·document.read·file.open은 렌더러가 부를 수 없다', () => {
  it('MAIN_ONLY에 두고, 셸 렌더러 요청 표에는 엔진 명령이 없다(docparse 결과를 붙이는 명령, 보관함 파일 경로)', async () => {
    for (const m of ['bizcert.parse', 'document.read', 'document.import', 'file.seal', 'file.open', 'file.openLegacy']) assert.ok(MAIN_ONLY.includes(m as never), m);
    const { SHELL_METHODS } = await import('../apps/desktop/src/ipc.ts');
    for (const m of MAIN_ONLY) assert.ok(!(m in SHELL_METHODS), m);
    const src = await fsp.readFile(path.resolve(import.meta.dirname, '../apps/desktop/src/shell-app.ts'), 'utf8');
    assert.ok(!/\.rpc\(method\b/.test(src) && !src.includes('RENDERER_METHODS'), '셸 main은 렌더러가 고른 엔진 명령을 그대로 부르지 않는다');
  });

  it('main이 봉하고 푸는 파일은 세금계산서 이름표(inv|)에만 묶인다. 문서함 이름표로는 봉하지도 풀지도 못한다', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'sax-doc-label-'));
    const d = openDatabase(path.join(root, 'db.sqlite'), new Uint8Array(randomBytes(32)));
    try {
      const svc = new DataService(d, new BizVerifier(new Egress()), fileCipher, { vaultDir: path.join(root, 'vault') });
      const bytes = new TextEncoder().encode('x');
      const sha = createHash('sha256').update(bytes).digest('hex');
      await assert.rejects(svc.handle('file.seal', { bytes, label: docFileLabel(sha) }), /bad_label/);
      await assert.rejects(svc.handle('file.open', { bytes: fileCipher.seal(bytes, docFileLabel(sha)), label: docFileLabel(sha) }), /bad_label/);
      const sealed = (await svc.handle('file.seal', { bytes, label: 'inv|r1|json' })) as Uint8Array;
      assert.deepEqual(await svc.handle('file.open', { bytes: sealed, label: 'inv|r1|json' }), bytes);
      await assert.rejects(svc.handle('file.open', { bytes: sealed, label: 'inv|r2|json' }), /file_unreadable/);
    } finally {
      d.close();
      await fsp.rm(root, { recursive: true, force: true });
    }
  });
});
