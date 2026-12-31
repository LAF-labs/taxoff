import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { FileCipher, openDatabase } from '@sax/db';
import { BizVerifier, DataService, fixturePortal, RunService } from '@sax/engine';
import { buildGateRequest } from '@sax/engine/gate';
import { Egress } from '@sax/net';
import { FileEventLog } from '@sax/platform';
import { boardOf } from '../apps/desktop/src/agent-wiring.ts';
import type { Counterparty } from '../apps/desktop/src/shell-model.ts';
import { NOTE, ShellRuns } from '../apps/desktop/src/shell-runs.ts';

const OLD = '2148651233';
const NEW = '2208162517';
const APPROVAL = '20261228-41000012-00000125';
const cp = (id: string, name: string, bizNo: string, email: string): Counterparty => ({ id, name, bizNo, rep: '홍길동', email, item: '용역', status: '계속사업자', checkedOn: '', lastIssuedOn: null });

it('삭제한 거래처로는 새 계산서를 시작하지 않는다. 같은 번호를 다시 넣으면 시작한다', async () => {
  const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sax-gone-'));
  const db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
  const data = new DataService(db, new BizVerifier(new Egress()), new FileCipher(new Uint8Array(32)));
  data.profiles.upsert({ kind: 'business', displayName: '가나다컴퍼니', bizNo: '1234567891', corpNo: null, repName: '김가나', bizType: null, bizItem: null, address: null, email: null, signMethod: 'simple_auth' });
  const runs = new RunService({ engine: 'h01', db, data, ledgerKey: new Uint8Array(32), portal: fixturePortal('http://127.0.0.1:1'), log: new FileEventLog(null, 't'), page: () => Promise.reject(new Error('no')), postGate: () => {} });
  const start = (runId: string) => runs.start({ runId, counterpartyId: id, supply: 100_000, tax: 10_000, itemName: '용역' }).runId;
  const { id } = data.counterparties.create({ name: 'B상사', bizNo: OLD });
  data.counterparties.delete(id);
  assert.throws(() => start('r1'), (e: Error & { code?: string }) => e.code === 'counterparty_missing');
  assert.equal(data.counterparties.listed(id), null);
  data.counterparties.create({ name: 'B상사', bizNo: OLD });
  const ended = new Promise((r) => runs.on('event', (e: { type: string }) => e.type === 'end' && r(e)));
  assert.equal(start('r2'), 'r2');
  await ended;
  db.close();
  await fs.rm(dir, { recursive: true, force: true });
});

it('묶음의 둘째 거래처를 지우고 맞는 번호로 다시 넣으면 그 줄은 멈추고, [다시 준비]한 카드는 새 번호와 새 이메일이다', async () => {
  const a = cp('a', 'A상사', '4182577343', 'a@example.com');
  let book = [a, cp('b', 'B상사', OLD, 'old@example.com')];
  class Host extends EventEmitter {
    async control(): Promise<unknown> {
      return {};
    }
    async rpc(method: string, p: { counterpartyId?: string }): Promise<unknown> {
      if (method === 'run.start' && !book.some((c) => c.id === p.counterpartyId)) throw new Error('counterparty_missing');
      return {};
    }
  }
  const host = new Host();
  const runs = new ShellRuns(host, { counterparties: () => book, auth: () => '공동인증서' });
  const [first, second] = book.map((c) => runs.createDraft(c, 100_000, 'separate', '용역').id);
  runs.makeBatch([first!, second!]);
  await runs.prepare(first!);
  book = [a];
  const stopped = new Promise<void>((r) => runs.on('update', (x) => x.id === second && x.status === 'attention' && r()));
  host.emit('run', { runId: first, type: 'end', status: 'success', approvalNo: APPROVAL });
  await stopped;
  assert.equal(runs.get(second!)!.stoppedNote, NOTE.counterparty_missing);
  assert.throws(() => runs.redraft(second!), /no_counterparty/, '아직 다시 넣지 않았다');
  const added = cp('c', 'B상사', NEW, 'new@example.com');
  book = [a, added, cp('d', 'B상사', '3128651236', '')];
  assert.throws(() => runs.redraft(second!), /no_counterparty/, '같은 이름이 둘이면 고르지 않는다');
  book = [a, added];
  const { redo } = await boardOf({ runs, setupMissing: () => false, rpc: async () => ({ rows: [] }) } as never);
  assert.deepEqual(redo, [{ id: second, kind: 'invoice', counterpartyId: 'c' }], '대화의 "다시 해 줘"도 같은 카드를 다시 준비한다');
  const again = runs.redraft(second!);
  assert.deepEqual([again.counterparty.bizNo, again.email.value, again.total], [NEW, 'new@example.com', 110_000]);
});

it('승인을 기다리는 동안 거래처를 지우면 발급하지 않고 멈추고, [다시 준비]한 카드는 새 번호다. 이미 승인한 건은 멈추지 않는다', async () => {
  let book = [cp('b', '㈜비상사', OLD, 'old@example.com')];
  class Host extends EventEmitter {
    stops = 0;
    async control(): Promise<unknown> {
      return {};
    }
    async rpc(method: string, p: { runId?: string }): Promise<unknown> {
      if (method !== 'run.stop') return {};
      this.stops++;
      this.emit('run', { runId: p.runId, type: 'end', status: 'stopped', code: 'run.stopped' });
      return { stopped: true };
    }
  }
  const host = new Host();
  const runs = new ShellRuns(host, { counterparties: () => book, auth: () => '공동인증서' });
  const waiting = async () => {
    const { id } = runs.createDraft(book[0]!, 100_000, 'separate', '용역');
    await runs.prepare(id);
    const readback = { supplierBizNo: '1234567891', supplierName: '가나다컴퍼니', counterpartBizNo: book[0]!.bizNo, counterpartName: '(주)비상사', counterpartEmail: '', itemName: '용역', itemCount: '1', supplyAmount: '100000', taxAmount: '10000', totalAmount: '110000', issueDate: '2026-12-28', remark: '', receiptType: '영수' };
    host.emit('gate', buildGateRequest({ runId: id, gateStepId: 's20', readback, reserved: [], packageDigest: '0'.repeat(64), authorizes: ['s21'], intentId: 'i-1', waitMs: 1000 }));
    assert.equal(runs.get(id)!.status, 'waiting');
    return id;
  };
  const id = await waiting();
  book = [cp('c', '㈜비상사', NEW, '')];
  runs.counterpartyGone('b');
  const { status, stoppedNote, redo } = runs.get(id)!;
  assert.deepEqual([status, stoppedNote, redo], ['attention', NOTE.counterparty_missing, true]);
  const again = runs.redraft(id);
  assert.equal(again.counterparty.bizNo, NEW);
  await runs.stop(again.id);
  const sent = await waiting();
  runs.approved(sent);
  runs.counterpartyGone('c');
  assert.deepEqual([runs.get(sent)!.status, host.stops], ['waiting', 1]);
});
