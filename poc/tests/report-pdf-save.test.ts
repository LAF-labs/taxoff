import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { ReportDoc } from '@sax/remote';
import { reportPdfSaver } from '../apps/desktop/src/report-pdf.ts';

const STATIC = fileURLToPath(new URL('../apps/desktop/static', import.meta.url));
const line = (label: string) => ({ label, amount: 0 });
const doc = (o: Partial<ReportDoc> = {}): ReportDoc => ({
  bizName: '시험상회', bizNo: null, period: '2026년', made: '2026년 12월 28일 14:00', bankTo: null, hometaxTo: null,
  sales: [], salesTotal: line('매출'), purchase: [], purchaseTotal: line('매입'), bank: { in: 0, out: 0, net: 0, ownOut: 0 },
  months: [{ label: '12월', on: true, in: 0, out: 0, sales: 0, purchase: 0 }],
  partnersSale: null, partnersPurchase: null, itemsSale: null, bankOut: [], bankIn: [], balances: [], balanceDay: null, ...o,
});

describe('리포트 PDF 다시 저장', () => {
  it('내용이 같으면 새로 만들지 않고, 지우거나 고친 파일이면 덮어쓰지 않고 새로 만든다', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sax-report-'));
    let made = 0;
    const save = reportPdfSaver(STATIC, async () => Buffer.from(`%PDF-${++made}`));
    const go = async (d: ReportDoc) => { const r = await save(dir, 'r.pdf', d); return [path.basename(r.file), r.again]; };
    try {
      assert.deepEqual(await go(doc()), ['r.pdf', false]);
      assert.deepEqual(await go(doc({ made: '2026년 12월 28일 14:05' })), ['r.pdf', true]);
      assert.deepEqual(await go(doc({ salesTotal: { label: '매출', amount: 1 } })), ['r (2).pdf', false]);
      await fs.writeFile(path.join(dir, 'r.pdf'), '사장님이 고친 파일');
      assert.deepEqual(await go(doc()), ['r (3).pdf', false]);
      assert.equal(await fs.readFile(path.join(dir, 'r.pdf'), 'utf8'), '사장님이 고친 파일');
      await fs.rm(path.join(dir, 'r (3).pdf'));
      assert.deepEqual(await go(doc()), ['r (3).pdf', false]);
      assert.equal(made, 4);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
