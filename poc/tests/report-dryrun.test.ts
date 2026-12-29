import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Ledger, RunRepo } from '@sax/db';
import { recordRunInputs, type ReportSinkItem } from '@sax/engine';
import { dayOffset } from '../apps/desktop/src/shell-model.ts';
import { reportHandlers } from '../packages/engine/src/core/report-steps.ts';
import { INPUTS, loadReal, realDryRun, type Outcome, type Scenario } from './h01-real-dryrun.ts';
import { kstToday } from './hometax-fake.ts';

const today = kstToday();
const ym = (n: number) => {
  const t = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 + n, 1));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`;
};
const M = ym(-1);
const end = (m: string) => `${m}-${String(new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate()).padStart(2, '0')}`;
const show = (o: Outcome) => `end=${JSON.stringify(o.end)} steps=${o.steps.join(' ')} journal=${o.journal.join(',')}`;
/** 조회 말고 다른 요청(발급, 저장)이 나갔는지. 홈택스 조회 요청 actionId는 끝이 R0n이다. */
const writes = (o: Outcome) => o.actions.filter((a) => !/R0\d$/.test(a) && !a.startsWith('perm:'));

const data = {
  cashOut: Array.from({ length: 12 }, (_, i) => ({ trsDtTime: `${M}-${String(i + 1).padStart(2, '0')} 12:00:00`, mrntTxprDscmNoEncCntn: '220-81-62517', mrntTxprNm: `가게${i + 1}`, splCft: '4545', vaTxamt: '455', tip: '0', totaTrsAmt: '5000', aprvNo: `K${String(i + 1).padStart(8, '0')}`, trsClNm: '승인거래', prhTxamtDdcClNm: '공제' })),
  bizCard: [{ aprvDt: `${M}-05`, busnCrdCardNoEncCntn: '9410-1234-5678-4321', mrntTxprDscmNoEncCntn: '107-81-52174', mrntTxprNm: '식당', splCft: '20000', vaTxamt: '2000', tip: '0', totaTrsAmt: '22000', ddcYnNm: '공제', busnCrdcTrsBrkdSn: 'K00000000001' }],
};

describe('월 리포트 홈택스 자동 받기: hometax.report.sync 건조 실행(ADR-068 결정 6, 가짜 홈택스)', () => {
  it('로그인한 뒤 계획의 구간마다 금고가 조회 화면을 읽어 받는 곳에 넘긴다. 승인 카드, 커밋 요청이 없다', async () => {
    const report = { data, plan: [{ kind: 'cash_receipt_out', from: `${M}-01`, to: end(M) }, { kind: 'business_card', from: `${M}-01`, to: end(M) }, { kind: 'purchase_invoice', from: `${M}-01`, to: end(M) }], items: [] as never[] };
    const o = await realDryRun({ loggedIn: true, report, maxMs: 90_000 });
    assert.equal(o.end?.status, 'success', show(o));
    assert.equal(o.gate, false);
    assert.deepEqual(writes(o), []);
    const items = report.items as Array<{ kind: string; rows?: unknown[]; code?: string }>;
    assert.deepEqual(items.map((x) => [x.kind, x.rows?.length ?? x.code]), [['cash_receipt_out', 12], ['business_card', 1], ['purchase_invoice', 0]]);
    assert.ok(!JSON.stringify(items).includes('1234-5678'), '카드번호는 끝 4자리만');
    assert.ok(o.journal.includes('report.synced'), show(o));
  });

  it('한 구간이 실패해도 다음 구간을 받고, 실패한 구간은 코드로 넘긴다(받는 곳이 덮음으로 치지 않는다)', async () => {
    const report = { data, plan: [{ kind: 'cash_receipt_out', from: `${M}-01`, to: end(M) }, { kind: 'business_card', from: `${M}-01`, to: end(M) }], items: [] as never[] };
    const o = await realDryRun({ loggedIn: true, knobs: { reportAlert: { menu: '4605010100', text: '현재 서비스 점검 중입니다.' } }, report, maxMs: 90_000 });
    assert.equal(o.end?.status, 'success', show(o));
    const items = report.items as Array<{ kind: string; rows?: unknown[]; code?: string }>;
    assert.deepEqual(items.map((x) => [x.kind, x.rows?.length ?? x.code]), [['cash_receipt_out', 'report.portal_alert'], ['business_card', 1]]);
  });

  for (const [who, bizNo, state, status, code] of [
    ['이 사업자로 로그인돼 있으면 받고(발급 화면은 새 창에서 읽어, 떠날 때 묻는 홈택스여도 받는다), 목록에 없는 어제 발급을 발급 안 됨으로 정리한다', '1234567891', 'not_committed', 'success', undefined],
    ['다른 사업자로 로그인돼 있으면 아무 구간도 읽지 않고, 어제 발급은 모름으로 둔다', '2208139938', 'in_doubt', 'failed', 'report.not_mine'],
  ] as const) {
    it(who, async () => {
      const h = 'h'.repeat(64);
      const yesterday = dayOffset(-1);
      const report: NonNullable<Scenario['report']> = {
        data,
        plan: [{ kind: 'sale_invoice', from: yesterday, to: today }, { kind: 'cash_receipt_out', from: `${M}-01`, to: end(M) }],
        prior: ({ db, fx, cp, bizNoHmac }) => {
          fx.supplier.bizNo = bizNo;
          fx.knobs.leaveAsk = true;
          new RunRepo(db).create({ id: 'old', playbookId: 'hometax.invoice.issue', playbookVersion: '1.0.0', packageDigest: h, profileId: 'p', trigger: 'local', inputsHash: h });
          recordRunInputs(db, INPUTS, 'old', { counterpartyId: cp, supply: 1_000, tax: 100, issueDate: yesterday, item: null });
          new Ledger(db).handedOver({ intentId: 'i-old', stepId: 's21', runId: 'old', businessKey: 'bk', playbookId: 'hometax.invoice.issue', inputsHash: h, packageDigest: h, actionHash: h, deviceId: 'dev', cpBizNoHmac: bizNoHmac, recipientEmailHmac: null, baselineRefs: [] }, Date.now() - 86_400_000);
        },
      };
      let left = '';
      const o = await realDryRun({ loggedIn: true, report, maxMs: 90_000, afterRun: (db) => void (left = new Ledger(db).get('i-old', 's21')!.state) });
      assert.deepEqual([o.end?.status, o.end?.code, left], [status, code, state], show(o));
      assert.deepEqual(report.items?.map((x) => [x.kind, x.rows?.length ?? x.code]), code ? [['sale_invoice', code], ['cash_receipt_out', code]] : [['sale_invoice', 0], ['cash_receipt_out', 12]]);
      assert.deepEqual(writes(o), []);
    });
  }

  it('누구로 로그인됐는지 읽지 못하면 받되, 이 사업자의 목록이라고 넘기지 않는다', async () => {
    const got: ReportSinkItem[] = [];
    const plan = [{ kind: 'sale_invoice', from: today, to: today }];
    for (const read of [async () => null, () => Promise.reject(new Error('closed'))]) {
      got.length = 0;
      const { report_sync } = reportHandlers({ read: async () => ({ ok: true, rows: [] }) }, { put: (_r, x) => void got.push(x) }, 'r1', { bizNo: '1234567891', read });
      const out = await report_sync!({ id: 's10', type: 'report_sync', plan: '$inputs.plan' } as never, { scope: { inputs: { plan } } } as never);
      assert.deepEqual([out, got], [{ t: 'next' }, [{ ...plan[0], rows: [] }]]);
    }
  });

  it('받는 중에 멈추면 읽던 구간까지만 읽고, 다음 일이 쓰는 홈택스 화면을 더 건드리지 않는다', async () => {
    const plan = ['2026-10', '2026-11', '2026-12'].map((m) => ({ kind: 'sale_invoice', from: `${m}-01`, to: `${m}-28` }));
    const stop = new AbortController();
    let reads = 0;
    const { report_sync } = reportHandlers({ read: async () => (reads++, stop.abort(), { ok: true, rows: [] }) }, { put: () => {} }, 'r1', undefined, stop.signal);
    const out = await report_sync!({ id: 's10', type: 'report_sync', plan: '$inputs.plan' } as never, { scope: { inputs: { plan } }, stopRequested: () => false } as never);
    assert.deepEqual([out, reads], [{ t: 'fail', code: 'run.aborted' }, 1]);
  });

  it('처음 설정의 사업자번호 찾기: 같은 패키지로 로그인한 뒤 발급 화면의 공급자 칸을 읽어 found로 주고, 장부에는 넣지 않는다', async () => {
    const report = { data: {}, plan: [], items: [] as never[] };
    const o = await realDryRun({ loggedIn: true, report, find: { certName: '가나다컴퍼니()0001234567891' }, maxMs: 90_000 });
    assert.equal(o.end?.status, 'success', show(o));
    assert.deepEqual(o.found, { runId: 'r1', type: 'found', biz: { bizNo: '1234567891', name: '가나다컴퍼니', rep: '김대표', address: '서울특별시 가짜구 가짜로 1', bizType: '서비스', bizItem: '소프트웨어', email: 'tax@ganada.example' } });
    assert.ok(o.eventTypes.indexOf('found') < o.eventTypes.indexOf('end'));
    assert.deepEqual(report.items, [], '찾은 사업자는 장부 받는 곳으로 가지 않는다');
    assert.deepEqual(writes(o), []);
  });

  it('report_sync가 있는 패키지에 효과나 승인 스텝이 있으면 로더가 거부한다(V-27)', () => {
    assert.throws(() => loadReal('http://127.0.0.1:9', '127.0.0.1:9', (f) => {
      f.playbook.effects = ['send'];
      f.manifest.effects = ['send'];
    }, 'hometax.report.sync'), /V-27/);
  });
});
