import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { PhoneIntake, receiptMonthView } from '@sax/bundle';
import { ColumnCipher, FileCipher, openDatabase, ProfileRepo, syntheticBizNo } from '@sax/db';
import { parseBankStatement, type Cell } from '@sax/docparse';
import { readSheetBytes, ZipReader, type SheetOutput } from '@sax/docparse/sandbox';
import { BankService } from '@sax/engine';
import { makeReceiptOffer } from '@sax/remote';
import { AccountantPack } from '../apps/desktop/src/accountant-pack.ts';
import { offerParams } from '../apps/desktop/src/phone-receive.ts';
import { fakeJpeg } from './remote-support.ts';

const tmp = () => fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-pack-'));

describe('세무사 꾸러미: 통장', () => {
  it('그달 앞부분이 빠진 통장은 "전부"가 아니고, 받은 적 없는 달은 못 받음이다', async () => {
    const dir = tmp();
    const db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
    try {
      const pid = new ProfileRepo(db).upsert({ kind: 'business', displayName: '시험상회', bizNo: syntheticBizNo(60), corpNo: null, repName: '김시험', bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
      const now = () => new Date('2026-12-08T01:00:00Z');
      const svc = new BankService(db, new ColumnCipher(new Uint8Array(randomBytes(32))), new Uint8Array(randomBytes(32)), { vaultDir: path.join(dir, 'vault'), files: new FileCipher(new Uint8Array(32)), now });
      const call = <T>(m: string, p: Record<string, unknown> = {}) => svc.handle(m, { profileId: pid, ...p }) as Promise<T>;
      await call('bank.consent', { version: '09-v1' });
      const acct = (await call<{ id: string }>('bank.addAccount', { bank: '신한', number: '110-123-456789' })).id;
      const t = (day: string) => ({ occurredAt: `${day} 09:00`, day, direction: 'out', amount: 1_000, balance: null, payer: '수수료', memo: null });
      await call('bank.importTxns', { accountId: acct, rows: [t('2026-11-21'), t('2026-12-07')] });
      const pack = new AccountantPack({ rows: (month) => call('db.query.bank.packRows', { month }) as never, businessName: () => '시험상회', outRoot: path.join(dir, 'out'), now });
      const nov = await pack.make('2026-11');
      assert.deepEqual(nov.bank, [{ who: '신한 6789', coverTo: null, full: false, txns: 1 }]);
      assert.deepEqual(nov.gaps.map((g) => g.kind), ['bank_short']);
      const oct = await pack.make('2026-10');
      assert.deepEqual(oct.bank, [{ who: '신한 6789', coverTo: null, full: false, txns: 0 }]);
      await call('bank.importTxns', { accountId: acct, rows: [t('2026-11-01'), t('2026-11-10')] });
      assert.deepEqual((await pack.make('2026-11')).bank, [{ who: '신한 6789', coverTo: '2026-11-10', full: false, txns: 3 }]);
      await call('bank.importTxns', { accountId: acct, rows: [t('2026-11-11'), t('2026-11-20')] });
      assert.deepEqual((await pack.make('2026-11')).bank, [{ who: '신한 6789', coverTo: '2026-11-30', full: true, txns: 5 }]);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('거래내역 엑셀은 적요 칸에 은행 적요, 기재내용 칸에 보낸 분을 쓰고 수식처럼 보이는 글자는 글자로 둔다', async () => {
    const sheet = (rows: Cell[][]): SheetOutput => ({
      format: 'xlsx', encoding: null, sheets: [{ name: 'Sheet1', hidden: false, rows, hiddenRows: 0 }],
      flags: { formulas: 0, externalLinks: false, macros: false, connections: false, embedded: false, hiddenSheets: 0, truncated: false, formulaLikeText: 0 },
    });
    const r = parseBankStatement(sheet([
      ['거래일시', '적요', '기재내용', '찾으신금액', '맡기신금액', '잔액'],
      ['2026.11.03 14:22:05', '타행이체', '에이상사', '0', '3,300,000', '5,300,000'],
      ['2026.11.04 09:10:00', '체크카드', '=1+2', '12,000', '0', '5,288,000'],
    ]));
    const dir = tmp();
    try {
      const pack = new AccountantPack({
        rows: async () => ({ bank: [{ bank: '국민', last4: '7654', coverTo: '2026-11-30', txns: r.rows.map((x) => ({ at: x.occurredAt, direction: x.direction, amount: x.amount, balance: x.balance, payer: x.payer, memo: x.memo })) }], cashSales: [] }),
        businessName: () => '시험상회', outRoot: dir, now: () => new Date('2026-12-08T01:00:00Z'),
      });
      const s = await pack.make('2026-11');
      const z = new ZipReader(fs.readFileSync(path.join(dir, s.zipName)));
      const rows = (await readSheetBytes((await z.read(`${s.zipName.replace(/\.zip$/, '')}/01 통장 거래내역 국민 7654.xlsx`))!)).sheets[0]!.rows;
      assert.deepEqual(rows.slice(0, 3).map((x) => x.slice(0, 3)), [['거래일시', '적요', '기재내용'], ['2026-11-03 14:22:05', '타행이체', '에이상사'], ['2026-11-04 09:10:00', '체크카드', "'=1+2"]]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('세무사 꾸러미: 증빙 달', () => {
  it('12월 1일 아침(한국 시각 9시 전)에 받은 증빙은 12월 목록에 있다', async () => {
    const dir = tmp();
    const db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
    try {
      const profileId = new ProfileRepo(db).upsert({ kind: 'business', displayName: '시험식당', bizNo: syntheticBizNo(7), corpNo: null, repName: null, bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
      const at = new Date('2026-11-30T23:30:00Z');
      const intake = new PhoneIntake(db, { files: new FileCipher(new Uint8Array(32)), vaultDir: path.join(dir, 'vault'), now: () => at });
      const jpeg = fakeJpeg(3000);
      jpeg[2] = 0xff;
      const o = makeReceiptOffer(jpeg, { capturedAt: at.getTime(), ocrEngine: 'ios_vision', ownerConfirmed: false });
      const { docId } = (await intake.handle('receipt.phoneStore', { msgId: o.msgId, pairId: 'p', jpeg, offer: offerParams(o) })) as { docId: string };
      assert.deepEqual(['2026-11', '2026-12'].map((m) => receiptMonthView(db, profileId, m).receipts.some((r) => r.docId === docId)), [false, true]);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
