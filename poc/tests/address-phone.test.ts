import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import type { AddressTurn } from '@sax/engine';
import { encodeEnvelope, issueCmd, makeEnvelope, ulid, type CmdAckBody } from '@sax/remote';
import { kstToday } from '../apps/desktop/src/approval-gate.ts';
import { CmdLog, PhoneIssue } from '../apps/desktop/src/phone-issue.ts';
import type { Counterparty, RunView } from '../apps/desktop/src/shell-model.ts';
import { ADDRESS_ASK } from '../apps/desktop/src/shell-runs.ts';

const NOW = Date.parse('2026-12-23T03:00:00Z');
const A = '대전광역시 대덕구 신탄진로 12';

it('주소 카드: 받을 수 있는 폰에만 줄을 보내고, 그 줄에서 고른 답만 앱에 넣는다', async () => {
  const cp = { id: 'cp_1', name: '가나상사', bizNo: '2148651233' } as Counterparty;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ad-'));
  const run = { id: 'run-1', doc: 'H-01', status: 'draft', counterparty: cp, steps: [], total: 110_000 } as unknown as RunView;
  const calls: unknown[][] = [];
  let turn: AddressTurn = { search: '신탄진로 12', rows: [A, `${A}3`], road: A, detail: '101호' };
  const p = new PhoneIssue({
    counterparty: () => cp,
    createDraft: () => run,
    prepare: async () => {},
    anyActive: () => false,
    get: () => run,
    cmds: new CmdLog(path.join(dir, 'c.json')),
    address: {
      read: async () => turn,
      find: async (_id, search) => (calls.push(['find', search]), (turn = { search, rows: [`${A}5`], road: null, detail: '' })),
      pick: async (_id, road, detail) => void calls.push(['pick', road, detail]),
      stop: async () => void calls.push(['stop']),
    },
    now: () => NOW,
  });
  const sent: Array<{ type: string; body: Record<string, unknown> }> = [];
  const sink = { send: (type: string, body: object) => void sent.push({ type, body: body as Record<string, unknown> }) };
  const asks = () => sent.filter((x) => x.type === 'human.request').map((x) => x.body);
  const settle = () => new Promise((r) => setImmediate(r));

  p.attach('p', sink);
  const { runId } = (await p.handle('p', sink, issueCmd(ulid(NOW), { counterpartyRef: cp.id, supply: 100_000, tax: 10_000, item: '과일', day: kstToday(NOW) }))) as CmdAckBody;
  Object.assign(run, { status: 'turn', handoff: { phase: 'form', afterGate: false, kind: 'other', code: ADDRESS_ASK } });
  p.update(run);
  await settle();
  assert.equal(asks().length, 0);

  p.attach('p', sink, { address: true });
  await settle();
  const first = asks()[0]!;
  assert.deepEqual(first.address, { search: '신탄진로 12', rows: [A, `${A}3`], road: A, detail: '101호' });
  assert.ok(encodeEnvelope(makeEnvelope('human.request' as never, first as never, { pairId: ulid(), from: 'desktop', seq: 1 })));

  assert.equal(await p.human('p', sink, { runId, reqId: first.reqId, value: 'ad1:find:신탄진로 125' }), true);
  const second = asks()[1]!;
  assert.deepEqual(second.address, { search: '신탄진로 125', rows: [`${A}5`], detail: '' });
  assert.notEqual(second.reqId, first.reqId);

  assert.equal(await p.human('p', sink, { runId, reqId: first.reqId, value: 'ad1:pick:0:101호' }), false);
  assert.equal(await p.human('q', sink, { runId, reqId: second.reqId, value: 'ad1:pick:0:101호' }), false);
  assert.equal(await p.human('p', sink, { runId, reqId: second.reqId, value: 'ad1:pick:0:2층: 안쪽' }), true);
  assert.equal(await p.human('p', sink, { runId, reqId: second.reqId, value: 'ad1:stop' }), true);
  assert.deepEqual(calls, [['find', '신탄진로 125'], ['pick', `${A}5`, '2층: 안쪽'], ['stop']]);
});
