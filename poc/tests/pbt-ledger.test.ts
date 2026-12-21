import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { BankRepo, ColumnCipher, CounterpartyRepo, FileCipher, openDatabase, ProfileRepo, syntheticBizNo, type Db } from '@sax/db';
import { BankService, type ReportResult } from '@sax/engine';

const now = new Date('2026-11-16T01:00:00Z');
const ME = syntheticBizNo(60);

async function withDb<T>(f: (db: Db, profileId: string) => Promise<T> | T): Promise<T> {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-pbt-'));
  const db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
  try {
    const profileId = new ProfileRepo(db).upsert({ kind: 'business', displayName: '하늘상회', bizNo: ME, corpNo: null, repName: '김하늘', bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
    return await f(db, profileId);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function withLedger<T>(f: (call: <R>(m: string, p?: Record<string, unknown>) => Promise<R>, db: Db) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-pbt-'));
  const db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
  try {
    const profileId = new ProfileRepo(db).upsert({ kind: 'business', displayName: '하늘상회', bizNo: ME, corpNo: null, repName: '김하늘', bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
    const svc = new BankService(db, new ColumnCipher(new Uint8Array(randomBytes(32))), new Uint8Array(randomBytes(32)), { vaultDir: path.join(dir, 'vault'), files: new FileCipher(new Uint8Array(32)), now: () => now });
    const call = <R>(m: string, p: Record<string, unknown> = {}) => svc.handle(m, { profileId, ...p }) as Promise<R>;
    await call('bank.consent', { version: '09-v1' });
    return await f(call, db);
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

  it('통장 파일과 자동 연결(또는 공급자가 바뀐 자동 연결)이 같은 거래를 주면 한쪽이 잔액을 몰라도 한 번만 넣고, 같은 날 같은 금액 두 건은 두 건으로 둔다(#62)', async () => {
    const txn = fc.record({ day: fc.constantFrom('2026-11-02', '2026-11-03'), direction: fc.constantFrom<'in' | 'out'>('in', 'out'), amount: fc.constantFrom(10_000, 55_000) });
    await fc.assert(
      fc.asyncProperty(fc.array(txn, { minLength: 1, maxLength: 8 }), fc.boolean(), fc.boolean(), fc.boolean(), fc.boolean(), async (xs, fileFirst, fileHasBalance, autoHasBalance, providerChanged) =>
        withDb((db, profileId) => {
          const repo = new BankRepo(db, new ColumnCipher(new Uint8Array(randomBytes(32))), new Uint8Array(randomBytes(32)));
          const at = now.toISOString();
          const accountId = repo.addAccount({ profileId, bank: '국민', number: '123-45-678901' }, at).id;
          const rows = (source: 'file' | 'auto') =>
            xs.map((x, i) => ({ rowKey: `${source}-${i}`, occurredAt: `${x.day} 09:${String(i).padStart(2, '0')}`, day: x.day, direction: x.direction, amount: x.amount, balance: (source === 'file' ? fileHasBalance : autoHasBalance) ? 1_000_000 + i : null, payer: null, memo: null }));
          const first = providerChanged ? { source: 'auto' as const, provider: 'codef' } : { source: 'file' as const, provider: null };
          const second = { source: 'auto' as const, provider: 'bank_web' };
          for (const { source, provider } of fileFirst ? [first, second] : [second, first]) {
            repo.importTxns({ profileId, accountId, source, provider, documentId: null, format: null, rows: rows(source === 'auto' && provider === 'codef' ? 'file' : source), period: { from: '2026-11-01', to: '2026-11-15' } }, at);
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

  const saleInvoice = fc.record({ total: fc.integer({ min: 1, max: 50_000_000 }), day: fc.integer({ min: 1, max: 28 }), buyer: fc.integer({ min: 61, max: 63 }), receipt: fc.constantFrom('영수', '청구', null), excluded: fc.boolean() });
  const approvalOf = (i: number) => `20261001410000${String(10_000_000 + i).slice(-8)}00`;
  const octoberDay = (x: { day: number }) => `2026-10-${String(x.day).padStart(2, '0')}`;
  const syncSales = <X extends { total: number; day: number; buyer: number; receipt: string | null }>(call: <R>(m: string, p?: Record<string, unknown>) => Promise<R>, xs: X[], writtenOn: (x: X) => string = octoberDay) =>
    call('bank.hometaxSync', {
      kind: 'sale_invoice', trigger: 'unlock', from: '2026-08-01', to: '2026-11-16',
      rows: xs.map((x, i) => ({ approvalNo: approvalOf(i), writtenOn: writtenOn(x), supplierBizNo: ME, buyerBizNo: syntheticBizNo(x.buyer), buyerName: `거래처${x.buyer}`, total: x.total, tax: Math.round(x.total / 11), receipt: x.receipt })),
    });

  const linkBank = async (call: <R>(m: string, p?: Record<string, unknown>) => Promise<R>) => {
    const accountId = (await call<{ id: string }>('bank.addAccount', { bank: '국민', number: '123-45-678901' })).id;
    await call('bank.importTxns', { accountId, period: { from: '2026-08-01', to: '2026-11-15' }, rows: [{ occurredAt: '2026-11-15 09:00', day: '2026-11-15', direction: 'out', amount: 1_000, balance: 1_000_000, payer: '문구점', memo: null }] });
  };

  it('받을 돈에서 뺀 세금계산서도 매출과 부가세에는 그대로 들고, 남은 받을 돈에서만 빠진다(#54)', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(saleInvoice, { minLength: 1, maxLength: 6 }), async (xs) =>
        withLedger(async (call, db) => {
          await linkBank(call);
          await syncSales(call, xs.map((x) => ({ ...x, receipt: '청구' })));
          const before = await call<ReportResult>('db.query.bank.report', { month: '2026-10', months: 1 });
          for (const [i, x] of xs.entries()) {
            if (!x.excluded) continue;
            const receivableId = db.prepare('SELECT id FROM receivables WHERE approval_no = ?').pluck().get(approvalOf(i));
            await call('bank.exclude', { receivableId, reason: '받지 않기로 함' });
          }
          const after = await call<ReportResult>('db.query.bank.report', { month: '2026-10', months: 1 });
          assert.deepEqual([after.sales.invoices, after.vat.sale, after.partners.sale.total], [before.sales.invoices, before.vat.sale, before.partners.sale.total]);
          assert.equal(after.receivable.left, xs.reduce((s, x) => s + (x.excluded ? 0 : x.total), 0));
        }),
      ),
      { numRuns: 20 },
    );
  });

  it('영수 세금계산서는 이미 받은 돈이라 남은 받을 돈에 들지 않는다(#56)', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(saleInvoice, { minLength: 1, maxLength: 6 }), async (xs) =>
        withLedger(async (call) => {
          await linkBank(call);
          await syncSales(call, xs);
          const r = await call<ReportResult>('db.query.bank.report', { month: '2026-10', months: 1 });
          assert.equal(r.receivable.left, xs.reduce((s, x) => s + (x.receipt === '영수' ? 0 : x.total), 0));
          assert.equal(r.sales.invoices.amount, xs.reduce((s, x) => s + x.total, 0));
        }),
      ),
      { numRuns: 20 },
    );
  });

  it('앱 장부에서 온 줄과 홈택스 목록의 같은 장은 어느 쪽이 먼저 와도 한 줄이다(#106)', async () => {
    const issue = fc.record({ buyer: fc.integer({ min: 61, max: 62 }), day: fc.constantFrom('2026-10-02', '2026-10-03'), total: fc.constantFrom(110_000, 220_000), ledgerFirst: fc.boolean() });
    await fc.assert(
      fc.asyncProperty(fc.array(issue, { minLength: 1, maxLength: 6 }), async (xs) =>
        withDb((db, profileId) => {
          const repo = new BankRepo(db, new ColumnCipher(new Uint8Array(randomBytes(32))), new Uint8Array(randomBytes(32)));
          const at = now.toISOString();
          const common = (x: (typeof xs)[number]) => ({ kind: 'sale' as const, counterpartyId: null, cpBizNo: syntheticBizNo(x.buyer), cpName: null, cpRep: null, item: null, writtenOn: x.day, supply: null, tax: null, total: x.total });
          const ledger = (x: (typeof xs)[number], i: number) => repo.upsertReceivable(profileId, { ...common(x), approvalNo: null, runId: `run-${i}`, from: 'ledger' }, at);
          const hometax = (x: (typeof xs)[number], i: number) => repo.upsertReceivable(profileId, { ...common(x), approvalNo: approvalOf(i), from: 'hometax' }, at);
          xs.forEach((x, i) => x.ledgerFirst && ledger(x, i));
          xs.forEach((x, i) => hometax(x, i));
          xs.forEach((x, i) => !x.ledgerFirst && ledger(x, i));
          assert.equal(db.prepare('SELECT count(*) FROM receivables').pluck().get(), xs.length);
        }),
      ),
      { numRuns: 25 },
    );
  });

  it('어느 길로 넣어도 내 사업자번호는 거래처가 되지 않는다(#26)', async () => {
    const entry = fc.record({ own: fc.boolean(), n: fc.integer({ min: 61, max: 69 }), dashed: fc.boolean() });
    await fc.assert(
      fc.asyncProperty(fc.array(entry, { minLength: 1, maxLength: 5 }), async (xs) =>
        withDb((db) => {
          const cps = new CounterpartyRepo(db);
          for (const x of xs) {
            const digits = x.own ? ME : syntheticBizNo(x.n);
            const bizNo = x.dashed ? `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}` : digits;
            try {
              cps.create({ name: '거래처', bizNo });
            } catch {
              continue;
            }
          }
          assert.equal(db.prepare('SELECT count(*) FROM counterparties WHERE replace(biz_no, \'-\', \'\') = ?').pluck().get(ME), 0);
        }),
      ),
      { numRuns: 15 },
    );
  });

  it('승인번호 끝 일련번호에 영문이 섞여도 세금계산서 목록을 받는다(#69)', async () => {
    const serial = fc.stringMatching(/^[0-9A-Z]{8}$/);
    await fc.assert(
      fc.asyncProperty(fc.uniqueArray(serial, { minLength: 1, maxLength: 5 }), async (serials) =>
        withLedger(async (call) => {
          const rows = serials.map((x, i) => ({ approvalNo: `2026100341000000${x}`, writtenOn: '2026-10-03', supplierBizNo: ME, buyerBizNo: syntheticBizNo(61), buyerName: '거래처61', total: 110_000 * (i + 1) }));
          const r = await call<{ created: number }>('bank.hometaxSync', { kind: 'sale_invoice', trigger: 'unlock', from: '2026-09-01', to: '2026-11-16', rows });
          assert.equal(r.created, serials.length);
        }),
      ),
      { numRuns: 15 },
    );
  });

  it('카드 매출자료는 받은 회차의 같은 달 같은 카드사 줄을 더하고, 판매대행 자료가 오기 전 달은 일부로 둔다(#94)', async () => {
    const row = fc.record({ issuer: fc.constantFrom('신한', '국민'), amount: fc.integer({ min: 0, max: 3_000_000 }), count: fc.integer({ min: 0, max: 30 }) });
    await fc.assert(
      fc.asyncProperty(fc.array(fc.array(row, { maxLength: 4 }), { minLength: 1, maxLength: 3 }), async (batches) =>
        withLedger(async (call) => {
          for (const rows of batches) await call('bank.hometaxSync', { kind: 'card_sales', trigger: 'unlock', from: '2026-10-01', to: '2026-11-16', rows: rows.map((r) => ({ month: '2026-10', ...r })) });
          const r = await call<ReportResult>('db.query.bank.report', { month: '2026-10', months: 1 });
          const want = batches.at(-1)!.reduce((s, x) => s + x.amount, 0);
          if (batches.at(-1)!.length) assert.equal(r.sales.cardSales.amount, want);
          if (r.sales.cardSales.amount !== null) assert.equal(r.sales.cardSales.partial, true);
        }),
      ),
      { numRuns: 20 },
    );
  });

  it('매입 세금계산서와 같은 거래의 사업용 카드 줄은 매입에 한 번만 센다(#96)', async () => {
    const buy = fc.record({ supplier: fc.integer({ min: 71, max: 73 }), day: fc.integer({ min: 1, max: 25 }), total: fc.integer({ min: 1_000, max: 5_000_000 }), card: fc.constantFrom('same', 'other', 'none'), shift: fc.integer({ min: 0, max: 3 }) });
    await fc.assert(
      fc.asyncProperty(fc.array(buy, { minLength: 1, maxLength: 5 }), async (xs) =>
        withLedger(async (call, db) => {
          const pid = db.prepare('SELECT id FROM profiles').pluck().get();
          db.prepare(`INSERT INTO runs (id, playbook_id, playbook_version, package_digest, profile_id, trigger, status, started_at, inputs_hash) VALUES ('card-run', 'hometax.report.sync', '1', 'd', ?, 'local', 'done', '2026-11-16T00:30:00Z', 'i')`).run(pid);
          const day = (d: number) => `2026-10-${String(d).padStart(2, '0')}`;
          await call('bank.hometaxSync', {
            kind: 'purchase_invoice', trigger: 'unlock', from: '2026-09-01', to: '2026-11-16',
            rows: xs.map((x, i) => ({ approvalNo: approvalOf(i), writtenOn: day(x.day), supplierBizNo: syntheticBizNo(x.supplier), supplierName: `공급처${x.supplier}`, buyerBizNo: ME, total: x.total })),
          });
          const cards = xs.flatMap((x, i) => (x.card === 'none' ? [] : [{ usedOn: day(x.day + x.shift), merchant: '가게', merchantBizNo: syntheticBizNo(x.card === 'same' ? x.supplier : 80), cardLast4: '1234', approvalNo: `9${i}`, amount: x.total, supplyAmount: null, vatAmount: null }]));
          await call('bank.hometaxSync', { kind: 'business_card', trigger: 'unlock', runId: 'card-run', from: '2026-10-01', to: '2026-10-31', rows: cards });
          const r = await call<ReportResult>('db.query.bank.report', { month: '2026-10', months: 1 });
          assert.equal(r.purchase.invoices.amount, xs.reduce((s, x) => s + x.total, 0));
          assert.equal(r.purchase.card.amount, xs.reduce((s, x) => s + (x.card === 'other' ? x.total : 0), 0));
        }),
      ),
      { numRuns: 20 },
    );
  });

  it('통장 기록이 시작되기 전에 쓴 세금계산서는 못 받은 돈도 기한 지남도 아니고 입금 확인 전이다(#42, #60)', async () => {
    const sale = fc.record({ total: fc.integer({ min: 1_000, max: 9_000_000 }), month: fc.constantFrom('2026-08', '2026-09', '2026-10'), day: fc.integer({ min: 1, max: 28 }) });
    await fc.assert(
      fc.asyncProperty(fc.array(sale, { minLength: 1, maxLength: 6 }), fc.constantFrom('2026-08-15', '2026-09-10', '2026-10-01'), async (xs, bankFrom) =>
        withLedger(async (call) => {
          const accountId = (await call<{ id: string }>('bank.addAccount', { bank: '국민', number: '123-45-678901' })).id;
          await call('bank.importTxns', { accountId, period: { from: bankFrom, to: '2026-11-15' }, rows: [{ occurredAt: '2026-11-15 09:00', day: '2026-11-15', direction: 'out', amount: 1_000, balance: 1_000_000, payer: '문구점', memo: null }] });
          const written = (x: (typeof xs)[number]) => `${x.month}-${String(x.day).padStart(2, '0')}`;
          await syncSales(call, xs.map((x) => ({ ...x, buyer: 61, receipt: '청구' })), written);
          const s = await call<{ unpaidTotal: number; unconfirmedTotal: number; overdueTotal: number }>('db.query.bank.summary');
          const before = xs.filter((x) => written(x) < bankFrom).reduce((a, x) => a + x.total, 0);
          assert.equal(s.unconfirmedTotal, before);
          assert.equal(s.unpaidTotal, xs.reduce((a, x) => a + x.total, 0) - before);
          assert.ok(s.overdueTotal <= s.unpaidTotal);
        }),
      ),
      { numRuns: 15 },
    );
  });

  it('수정세금계산서 음수분은 같은 거래처의 받을 돈을 줄이고, 받은 돈으로 세지 않으며, 다른 거래처 받을 돈을 줄이지 않는다(#71)', async () => {
    const line = fc.record({ buyer: fc.integer({ min: 61, max: 62 }), day: fc.integer({ min: 1, max: 28 }), total: fc.integer({ min: 1_000, max: 5_000_000 }), negative: fc.boolean() });
    await fc.assert(
      fc.asyncProperty(fc.array(line, { minLength: 1, maxLength: 6 }), async (xs) =>
        withLedger(async (call) => {
          await linkBank(call);
          await syncSales(call, xs.map((x) => ({ ...x, total: x.negative ? -x.total : x.total, receipt: '청구' })));
          const r = await call<ReportResult>('db.query.bank.report', { month: '2026-10', months: 1 });
          const byCp = new Map<number, number>();
          for (const x of xs) byCp.set(x.buyer, (byCp.get(x.buyer) ?? 0) + (x.negative ? -x.total : x.total));
          assert.equal(r.receivable.left, [...byCp.values()].reduce((a, v) => a + Math.max(0, v), 0));
          assert.equal(r.receivable.received, 0);
        }),
      ),
      { numRuns: 20 },
    );
  });
});
