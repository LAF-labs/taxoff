import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { GateRepo, Ledger, openDatabase, RunRepo, type ArmRow } from '@sax/db';
import { settleInDoubtFromSaleList, type SaleListRow } from '../packages/engine/src/run/reverify.ts';
import { dayOffset } from '../apps/desktop/src/shell-model.ts';

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const DAY = 86_400_000;
const TODAY = dayOffset(0);
const NO = `${TODAY.replaceAll('-', '')}1000007700000077`;
const MINE: SaleListRow = { approvalNo: NO, writtenOn: TODAY, buyerBizNo: '2148651233', supply: 1_000, tax: 100 };

function settleTomorrow(o: { pressed?: boolean; baseline: string[] | null; list: SaleListRow[]; mine?: boolean }): [string, string | null] {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-settle-'));
  dirs.push(dir);
  const db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
  const h = 'h'.repeat(64);
  new RunRepo(db).create({ id: 'r1', playbookId: 'hometax.invoice.issue', playbookVersion: '1.0.0', packageDigest: h, profileId: 'p', trigger: 'local', inputsHash: h });
  const ledger = new Ledger(db);
  const row: ArmRow = { intentId: 'i1', stepId: 's21', runId: 'r1', businessKey: 'bk', playbookId: 'hometax.invoice.issue', inputsHash: h, packageDigest: h, actionHash: h, deviceId: 'dev', cpBizNoHmac: h, recipientEmailHmac: null, baselineRefs: o.baseline };
  if (o.pressed) {
    const req = randomUUID();
    const gates = new GateRepo(db);
    gates.open(req, 'r1');
    gates.decide(req, 'approved', 'user');
    ledger.consumeAndArm(req, row);
    ledger.resolve('i1', 's21', 'in_doubt');
  } else ledger.handedOver(row);
  settleInDoubtFromSaleList({
    ledger, now: Date.now() + DAY, log: { event: () => {} } as never,
    inputsOf: () => ({ counterpartyId: 'cp', supply: 1_000, tax: 100, issueDate: TODAY, startedAt: new Date().toISOString() }) as never,
    bizNoOf: () => '2148651233', bizNoHmac: () => h,
    settle: (r, s) => (ledger.resolve(r.intentId, r.stepId, s.state, s.reason, s.state === 'committed' ? s.ref : null), true),
    list: { from: TODAY, to: dayOffset(1), rows: o.list, mine: o.mine ?? true },
  });
  const got = ledger.get('i1', 's21')!;
  db.close();
  return [got.state, got.verifyRef];
}

describe('발급한 다음 날 받은 매출 목록으로 정리(ADR-027 결정 4), 창만 맡긴 줄(ADR-042 결정 8)', () => {
  it('목록에 그 건이 있으면 발급, 비어 있으면 발급 안 됨', () => {
    for (const pressed of [true, false]) {
      assert.deepEqual(settleTomorrow({ pressed, baseline: [], list: [MINE] }), ['committed', NO.replace(/^(.{8})(.{8})/, '$1-$2-')]);
      assert.deepEqual(settleTomorrow({ pressed, baseline: [], list: [] }), ['not_committed', null]);
    }
  });

  it('누구의 목록인지 확인하지 못했으면 비어 있어도 발급 안 됨으로 적지 않는다', () => {
    for (const pressed of [true, false]) assert.deepEqual(settleTomorrow({ pressed, baseline: [], list: [], mine: false }), ['in_doubt', null]);
  });

  it('창만 맡긴 줄은 거래처, 날짜, 금액 가운데 한 곳만 다른 새 건이 있어도 발급 안 됨으로 적지 않는다. 맡기기 전부터 있던 건과 두 곳이 다른 건은 상관없다', () => {
    for (const one of [{ buyerBizNo: '2148651234' }, { writtenOn: dayOffset(-1) }, { supply: 2_000, tax: 200 }]) {
      assert.deepEqual(settleTomorrow({ baseline: [], list: [{ ...MINE, ...one }] }), ['in_doubt', null], JSON.stringify(one));
      assert.deepEqual(settleTomorrow({ baseline: [MINE.approvalNo], list: [{ ...MINE, ...one }] }), ['not_committed', null], JSON.stringify(one));
    }
    assert.deepEqual(settleTomorrow({ baseline: [], list: [{ ...MINE, buyerBizNo: '2148651234', supply: 2_000 }] }), ['not_committed', null]);
  });

  it('창만 맡긴 줄은 맡긴 날 같은 거래처에 새로 발급한 건이 있으면 날짜와 금액이 모두 달라도 발급 안 됨으로 적지 않는다', () => {
    const both = { ...MINE, writtenOn: dayOffset(-1), supply: 2_000, tax: 200 };
    assert.deepEqual(settleTomorrow({ baseline: [], list: [both] }), ['in_doubt', null]);
    assert.deepEqual(settleTomorrow({ baseline: [], list: [{ ...both, approvalNo: `20200101${NO.slice(8)}` }] }), ['not_committed', null]);
  });

  it('맡기기 전에 목록을 읽지 못했으면 목록에 있는 같은 건을 이 줄의 승인번호로 적지 않는다. 앱이 누른 줄은 기준선 없이 정하지 않는다', () => {
    assert.deepEqual(settleTomorrow({ baseline: null, list: [MINE] }), ['in_doubt', null]);
    assert.deepEqual(settleTomorrow({ baseline: null, list: [] }), ['not_committed', null]);
    assert.deepEqual(settleTomorrow({ pressed: true, baseline: null, list: [] }), ['in_doubt', null]);
  });
});
