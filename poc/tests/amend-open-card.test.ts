import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, it } from 'node:test';
import { CounterpartyRepo, openDatabase, ProfileRepo, syntheticBizNo, type Db } from '@sax/db';
import { ChatAgent, gatewayChatAgentModel, type StepParams } from '@sax/engine';
import { BundleCatalog } from '@sax/model';
import { Egress } from '@sax/net';
import { AgentChat } from '../apps/desktop/src/agent-chat.ts';
import { agentPorts } from '../apps/desktop/src/agent-wiring.ts';
import type { Counterparty } from '../apps/desktop/src/shell-model.ts';
import { ShellRuns } from '../apps/desktop/src/shell-runs.ts';
import { startGatewayMock, type GatewayMock } from './fixtures/gateway-mock.ts';

type Item = Record<string, unknown>;
type Step = (body: Item) => Item[];

const catalog = BundleCatalog.load();
const NOW = Date.parse('2026-12-23T03:00:00Z');
const userText = (b: Item) => (b.messages as Array<{ content: Array<{ text: string }> }>)[0]!.content[0]!.text;
const nowText = (b: Item) => userText(b).split('[지금]\n')[1]!;
const amt = (b: Item) => /사용자: .*?(\[AMT_\d+\])/.exec(nowText(b))?.[1] ?? null;
const fc = (name: string, args: object): Item[] => [{ type: 'function_call', call_id: `call_${randomBytes(3).toString('hex')}`, name, arguments: JSON.stringify(args) }];
const amend = (o: object): Item[] => fc('invoice_amend', { invoice: null, amount: null, vat: null, item: null, date_month_offset: null, date_day: null, counterparty: null, ...o });
const edit = (b: Item, o: object): Item[] => fc('draft_edit', { draft: /카드 (d\d+)\(수정세금계산서/.exec(nowText(b))?.[1] ?? 'd9', amount: null, vat: null, item: null, date_month_offset: null, date_day: null, quantity: null, unit_price: null, ...o });
const ask = (kind: string): Item[] => [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify({ kind: 'ask', text: '어느 거래처로 할까요?', show: [], ask: kind, reason: null }) }] }];

let dir: string;
let db: Db;
let mock: GatewayMock;
let cps: Counterparty[];
let profileId: string;
let plan: Step[] = [];

before(async () => {
  dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-amend-open-'));
  db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
  profileId = new ProfileRepo(db).upsert({ kind: 'business', displayName: '바다상회', bizNo: syntheticBizNo(80), corpNo: null, repName: '박바다', bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
  cps = ['가람유통', '나래상사'].map((name, i) => {
    const c = new CounterpartyRepo(db).create({ name, bizNo: syntheticBizNo(81 + i), email: `tax${i}@example.com` });
    return { id: c.id, name, bizNo: c.bizNo!, rep: '', email: c.email ?? '', item: '용역', status: 'status:01', checkedOn: '2026-12-23', lastIssuedOn: null };
  });
  mock = await startGatewayMock();
  mock.opts = { respondScript: (body: Item) => plan.shift()!(body) };
});
after(async () => {
  await mock.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function app(issuedOn: [string, string] = ['2026-12-07', '2026-12-01']) {
  const engine = new ChatAgent(db, { model: gatewayChatAgentModel(new Egress({ env: {}, testOrigins: { gateway: mock.origin }, gateway: { auth: { headers: async () => ({ authorization: 'DPoP device-token', dpop: 'proof' }) }, bundles: catalog.allowEntries() } })), now: () => NOW, closeOnCards: true });
  const host = Object.assign(new EventEmitter(), { rpc: async () => ({}) });
  const runs = new ShellRuns(host as never, { counterparties: () => cps, auth: () => '' });
  const issued = [
    { cp: 0, at: '2026-12-07', no: '20261207-41000012-00000001', supply: 100, tax: 10 },
    { cp: 1, at: '2026-12-01', no: '20261201-41000012-00000002', supply: 500_000, tax: 50_000 },
  ].map((x) => ({ playbookId: 'hometax.invoice.issue', approvalNo: x.no, counterpartyId: cps[x.cp]!.id, counterpartyName: cps[x.cp]!.name, supply: x.supply, tax: x.tax, issueDate: x.at, item: '용역', startedAt: `${issuedOn[x.cp]}T01:00:00Z`, finishedAt: `${issuedOn[x.cp]}T01:05:00Z`, amend: null }));
  const chat = new AgentChat(agentPorts({
    rpc: async (m, p) => (m === 'chat.step' ? engine.step(p as unknown as StepParams) : { rows: issued, complete: true }),
    route: false,
    profileId: () => profileId,
    runs,
    setupMissing: () => false,
    onCreated: () => {},
    onProgress: () => {},
    outsideSales: async () => ({ rows: [], complete: true }),
    now: () => NOW,
  } as never));
  const say = (text: string, ...steps: Step[]) => {
    plan = steps;
    return chat.turn(text);
  };
  const cards = () => runs.list().filter((r) => r.amend);
  const open = async () => {
    await say('가람유통 110원 들어왔어?', () => ask('counterparty'));
    await say('12월 7일 발급한 계산서 수정해줘', () => fc('invoice_history', { counterparty: null }), (b) => amend({ invoice: (JSON.parse(String((b.replay as Item[]).at(-1)!.output)) as { ref: string }).ref }));
    const [card] = cards();
    assert.equal(card!.counterparty.name, '가람유통');
    runs.updateAmend(card!.id, { what: 'amount_changed' });
    return card!;
  };
  return { say, cards, open, runs };
}

it('열린 수정 카드가 있을 때 "10원 줄여 줘"는 거래처를 묻지 않고 그 카드의 금액을 바꾼다', async () => {
  const models: Record<string, Step> = {
    '거래처 없이 invoice_amend': (b) => amend({ amount: amt(b) }),
    '카드 번호로 draft_edit': (b) => edit(b, { amount: amt(b) }),
    '거래처를 되물음': () => ask('counterparty'),
    '어느 카드인지 되물음': () => ask('which_card'),
  };
  for (const [how, step] of Object.entries(models)) {
    const t = app();
    const card = await t.open();
    const r = await t.say('10원 줄여 줘', step);
    assert.ok(r.kind === 'agent');
    assert.equal(r.ask, null, how);
    assert.equal(t.cards().length, 1, how);
    const now = t.runs.get(card.id)!;
    assert.equal(r.text, '말씀하신 대로 고쳤어요.', how);
    assert.deepEqual([now.amend!.what, now.amend!.values!.supply, now.amend!.values!.tax, now.amend!.view.ready], ['amount_changed', 90, 9, true], how);
  }
});

it('거래처나 날짜로 다른 계산서를 부르면 열린 수정 카드의 금액을 건드리지 않는다', async () => {
  const t = app();
  const card = await t.open();
  const values = () => t.runs.get(card.id)!.amend!.values!.supply;
  await t.say('나래상사 10만원 줄여 줘', (b) => amend({ amount: amt(b), counterparty: /\[NAME_\d+\](?!.*\[NAME_)/.exec(nowText(b).split('사용자: ')[1]!)![0] }));
  assert.equal(values(), 100);
  assert.deepEqual(t.cards().map((r) => r.counterparty.name), ['가람유통', '나래상사']);
  const one = app();
  const only = await one.open();
  await one.say('12월 1일 거 10원 줄여 줘', (b) => amend({ amount: amt(b) }));
  assert.equal(one.runs.get(only.id)!.amend!.values!.supply, 100);
});

it('열린 수정 카드를 닫아 달라면 그 카드만 버린다', async () => {
  const t = app();
  const card = await t.open();
  await t.say('이 카드 닫아 줘', (b) => fc('draft_discard', { draft: /카드 (d\d+)\(수정세금계산서/.exec(nowText(b))![1] }));
  assert.equal(t.runs.list().some((r) => r.id === card.id), false);
});

it('날짜로 부른 계산서가 하나뿐이면 모델이 거래처를 물어도 그 계산서의 수정 카드를 연다. 그날 것이 없으면 묻는다', async () => {
  for (const kind of ['counterparty', 'which_card']) {
    const t = app();
    const r = await t.say('12월 7일 발급한 계산서 수정해줘', () => fc('invoice_history', { counterparty: null }), () => ask(kind));
    assert.ok(r.kind === 'agent');
    assert.equal(r.ask, null, kind);
    assert.deepEqual(t.cards().map((c) => c.counterparty.name), ['가람유통'], kind);
  }
  const none = app();
  const r = await none.say('12월 9일 발급한 계산서 수정해줘', () => ask('counterparty'), () => ask('counterparty'));
  assert.ok(r.kind === 'agent');
  assert.equal(r.ask?.kind, 'counterparty');
  assert.equal(none.cards().length, 0);
});

it('목록에 없는 거래처나 다른 계산서를 부른 말은 열린 카드를 건드리지도, 다른 거래처의 카드를 열지도 않는다', async () => {
  for (const text of ['대박상사 5원 줄여 줘', '지난달 거 10원 줄여 줘', '다른 계산서 10원 줄여 줘']) {
    const t = app();
    const card = await t.open();
    await t.say(text, (b) => amend({ amount: amt(b) }));
    assert.equal(t.runs.get(card.id)!.amend!.values!.supply, 100, text);
  }
  const t = app();
  await t.say('12월 7일 발급한 대박상사 계산서 수정해줘', () => ask('counterparty'));
  assert.equal(t.cards().length, 0);
});

it('금액이 말한 대로 바뀌지 않았으면 고쳤다고 하지 않는다', async () => {
  const t = app();
  const card = await t.open();
  const supply = () => t.runs.get(card.id)!.amend!.values!.supply;
  const text = async (say: string) => {
    const r = await t.say(say, (b) => amend({ amount: amt(b) }));
    assert.ok(r.kind === 'agent');
    return r.text;
  };
  assert.deepEqual([await text('10원 줄여 줘'), supply()], ['말씀하신 대로 고쳤어요.', 90]);
  assert.deepEqual([await text('5원 줄여 줘'), supply()], ['고칠 계산서를 띄워 뒀어요.', 100]);
});

it('발급한 날이나 작성일이 그날인 계산서가 둘이면 고르지 않고 묻는다', async () => {
  const t = app(['2026-12-08', '2026-12-07']);
  const r = await t.say('12월 7일 발급한 계산서 수정해줘', () => ask('counterparty'), () => ask('counterparty'));
  assert.ok(r.kind === 'agent');
  assert.deepEqual([r.ask?.kind, t.cards().length], ['counterparty', 0]);
});
