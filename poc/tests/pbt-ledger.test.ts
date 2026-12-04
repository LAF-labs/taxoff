import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { BankRepo, ColumnCipher, openDatabase, ProfileRepo, syntheticBizNo, type Db } from '@sax/db';
import { BankService, type ReportResult } from '@sax/engine';

const now = new Date('2026-11-16T01:00:00Z');

async function withDb<T>(f: (db: Db, profileId: string) => Promise<T> | T): Promise<T> {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-pbt-'));
  const db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
  try {
    const profileId = new ProfileRepo(db).upsert({ kind: 'business', displayName: '하늘상회', bizNo: syntheticBizNo(60), corpNo: null, repName: '김하늘', bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
    return await f(db, profileId);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function withLedger<T>(f: (call: <R>(m: string, p?: Record<string, unknown>) => Promise<R>) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-pbt-'));
  const db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
  try {
    const profileId = new ProfileRepo(db).upsert({ kind: 'business', displayName: '하늘상회', bizNo: syntheticBizNo(60), corpNo: null, repName: '김하늘', bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
    const svc = new BankService(db, new ColumnCipher(new Uint8Array(randomBytes(32))), new Uint8Array(randomBytes(32)), { vaultDir: path.join(dir, 'vault'), now: () => now });
    const call = <R>(m: string, p: Record<string, unknown> = {}) => svc.handle(m, { profileId, ...p }) as Promise<R>;
    await call('bank.consent', { version: '09-v1' });
    return await f(call);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const receipt = fc.record({
  day: fc.constantFrom('2026-11-03', '2026-11-04', '2026-11-12'),
  approvalNo: fc.constantFrom('A000001', 'A000002', 'B000003'),
  amount: fc.integer({ min: 0, max: 5_000_000 }),
  canceled: fc.boolean(),
});
const keyOf = (r: { day: string; approvalNo: string; canceled: boolean }) => `${r.day} ${r.approvalNo} ${r.canceled}`;
const signedSum = (batches: Array<Array<{ day: string; approvalNo: string; amount: number; canceled: boolean }>>) => {
  const last = new Map<string, number>();
  for (const b of batches) for (const r of b) last.set(keyOf(r), r.canceled ? -r.amount : r.amount);
  return [...last.values()].reduce((s, v) => s + v, 0);
};

describe('속성: 장부에 넣은 홈택스 자료와 통장 거래', () => {
  it('현금영수증 매출 합계는 (거래일, 승인번호, 취소) 한 건마다 마지막으로 받은 금액이고 취소거래는 뺀다(#58, #72)', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.array(receipt, { maxLength: 6 }), { minLength: 1, maxLength: 3 }), async (batches) =>
        withLedger(async (call) => {
          for (const rows of batches) await call('bank.hometaxSync', { kind: 'cash_receipt_in', trigger: 'unlock', from: '2026-11-01', to: '2026-11-16', rows });
          const r = await call<ReportResult>('db.query.bank.report', { month: '2026-11', months: 1 });
          assert.equal(r.sales.cashReceipts.amount, signedSum(batches));
        }),
      ),
      { numRuns: 25 },
    );
  });

  it('읽을 수 없는 줄이 섞인 구간은 한 줄도 넣지 않아 합계가 그대로이고 다음 받기가 다시 받는다(#98)', async () => {
    const broken = fc.constantFrom<Record<string, unknown>>({ amount: '12,000' }, { amount: -1 }, { approvalNo: '12' }, { day: '2026/11/03' }, { amount: 1.5 });
    await fc.assert(
      fc.asyncProperty(fc.array(receipt, { maxLength: 5 }), fc.array(receipt, { maxLength: 5 }), broken, fc.nat(), async (good, more, bad, at) =>
        withLedger(async (call) => {
          await call('bank.hometaxSync', { kind: 'cash_receipt_in', trigger: 'unlock', from: '2026-11-01', to: '2026-11-16', rows: good });
          const before = await call<ReportResult>('db.query.bank.report', { month: '2026-11', months: 1 });
          const rows: Array<Record<string, unknown>> = [...more];
          rows.splice(at % (rows.length + 1), 0, { ...(more[0] ?? { day: '2026-11-05', approvalNo: 'C000001', amount: 1_000, canceled: false }), ...bad });
          await call('bank.hometaxSync', { kind: 'cash_receipt_in', trigger: 'unlock', from: '2026-11-01', to: '2026-11-16', rows });
          const after = await call<ReportResult>('db.query.bank.report', { month: '2026-11', months: 1 });
          assert.equal(after.sales.cashReceipts.amount, before.sales.cashReceipts.amount);
          const plan = await call<{ steps: Array<{ kind: string; from: string }> }>('db.query.bank.hometaxPlan', { firstUnlock: true });
          assert.ok(plan.steps.some((s) => s.kind === 'cash_receipt_in' && s.from === '2026-11-01'));
        }),
      ),
      { numRuns: 20 },
    );
  });

  it('통장 파일과 자동 연결이 같은 거래를 주면 한쪽이 잔액을 몰라도 한 번만 넣고, 같은 날 같은 금액 두 건은 두 건으로 둔다(#62)', async () => {
    const txn = fc.record({ day: fc.constantFrom('2026-11-02', '2026-11-03'), direction: fc.constantFrom<'in' | 'out'>('in', 'out'), amount: fc.constantFrom(10_000, 55_000) });
    await fc.assert(
      fc.asyncProperty(fc.array(txn, { minLength: 1, maxLength: 8 }), fc.boolean(), fc.boolean(), fc.boolean(), async (xs, fileFirst, fileHasBalance, autoHasBalance) =>
        withDb((db, profileId) => {
          const repo = new BankRepo(db, new ColumnCipher(new Uint8Array(randomBytes(32))), new Uint8Array(randomBytes(32)));
          const at = now.toISOString();
          const accountId = repo.addAccount({ profileId, bank: '국민', number: '123-45-678901' }, at).id;
          const rows = (source: 'file' | 'auto') =>
            xs.map((x, i) => ({ rowKey: `${source}-${i}`, occurredAt: `${x.day} 09:${String(i).padStart(2, '0')}`, day: x.day, direction: x.direction, amount: x.amount, balance: (source === 'file' ? fileHasBalance : autoHasBalance) ? 1_000_000 + i : null, payer: null, memo: null }));
          for (const source of fileFirst ? (['file', 'auto'] as const) : (['auto', 'file'] as const)) {
            repo.importTxns({ profileId, accountId, source, documentId: null, format: null, rows: rows(source), period: { from: '2026-11-01', to: '2026-11-15' } }, at);
          }
          assert.equal(repo.txns(profileId).length, xs.length);
        }),
      ),
      { numRuns: 25 },
    );
  });

  it('입금을 다 안다고 보는 마지막 날은 가장 늦게 받은 계좌의 마지막 날을 넘지 않는다(#61)', async () => {
    const acct = fc.record({ from: fc.constantFrom('2026-10-01', '2026-10-15'), to: fc.constantFrom('2026-10-31', '2026-11-08', '2026-11-15') });
    await fc.assert(
      fc.asyncProperty(fc.array(acct, { minLength: 1, maxLength: 3 }), async (accts) =>
        withDb((db, profileId) => {
          const repo = new BankRepo(db, new ColumnCipher(new Uint8Array(randomBytes(32))), new Uint8Array(randomBytes(32)));
          const at = now.toISOString();
          accts.forEach((a, i) => {
            const accountId = repo.addAccount({ profileId, bank: '국민', number: `123-45-67890${i}` }, at).id;
            repo.importTxns({ profileId, accountId, source: 'file', documentId: null, format: null, rows: [{ rowKey: `r${i}`, occurredAt: `${a.to} 09:00`, day: a.to, direction: 'in', amount: 1_000, balance: null, payer: null, memo: null }], period: a }, at);
          });
          const c = repo.coverage(profileId, 'in');
          assert.equal(c.to, accts.map((a) => a.to).sort()[0]);
          assert.equal(c.from, accts.map((a) => a.from).sort().at(-1));
        }),
      ),
      { numRuns: 15 },
    );
  });
});
