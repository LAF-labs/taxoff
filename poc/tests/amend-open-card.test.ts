import { amendAmountSaid, amendCardOriginal, kstDate, type AmendSource } from '@sax/chat-core';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, it } from 'node:test';
import { CounterpartyRepo, openDatabase, ProfileRepo, syntheticBizNo, type Db } from '@sax/db';
import { ChatAgent, gatewayChatAgentModel, type IssuedParties, type StepParams } from '@sax/engine';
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
const did = (text: string): Item[] => [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify({ kind: 'did', text, show: [], ask: null, reason: null }) }] }];

let dir: string;
let db: Db;
let mock: GatewayMock;
let cps: Counterparty[];
let profileId: string;
let plan: Step[] = [];
/** 발급한 계산서가 있는 거래처를 엔진에 알려 주는 길. 두지 않으면 엔진은 모른다(전처럼 모두 묻는다) */
let sold: (() => IssuedParties | null) | undefined;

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

interface Issued { cp: number; at: string; no: string; supply: number; tax: number; amend?: object; amendOf?: string }
function app(issuedOn: [string, string] = ['2026-12-07', '2026-12-01'], today: Issued[] = [], outside: object[] = [], sole = false) {
  const engine = new ChatAgent(db, { model: gatewayChatAgentModel(new Egress({ env: {}, testOrigins: { gateway: mock.origin }, gateway: { auth: { headers: async () => ({ authorization: 'DPoP device-token', dpop: 'proof' }) }, bundles: catalog.allowEntries() } })), now: () => NOW, closeOnCards: true, ...(sold ? { issuedParties: sold } : {}) });
  const host = Object.assign(new EventEmitter(), { rpc: async () => ({}) });
  const runs = new ShellRuns(host as never, { counterparties: () => cps, auth: () => '', soleProprietor: () => sole });
  const books: { now?: AmendSource } = {};
  const issued = [
    ...today,
    { cp: 0, at: '2026-12-07', no: '20261207-41000012-00000001', supply: 100, tax: 10 },
    { cp: 1, at: '2026-12-01', no: '20261201-41000012-00000002', supply: 500_000, tax: 50_000 },
  ].map((x) => ({ playbookId: 'hometax.invoice.issue', approvalNo: x.no, counterpartyId: cps[x.cp]!.id, counterpartyName: cps[x.cp]!.name, supply: x.supply, tax: x.tax, issueDate: x.at, item: '용역', startedAt: `${today.includes(x) ? x.at : issuedOn[x.cp]}T01:00:00Z`, finishedAt: `${today.includes(x) ? x.at : issuedOn[x.cp]}T01:05:00Z`, amend: (x as Issued).amend ?? null, amendOf: (x as Issued).amendOf ?? null }));
  const chat = new AgentChat(agentPorts({
    rpc: async (m, p) => (m === 'chat.step' ? engine.step(p as unknown as StepParams) : { rows: issued, complete: true }),
    route: false,
    profileId: () => profileId,
    runs,
    redraft: async (id: string) => runs.redraft(id, books.now),
    setupMissing: () => false,
    onCreated: () => {},
    onProgress: () => {},
    outsideSales: async () => ({ rows: outside as never[], complete: true }),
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
    assert.equal(card!.amend!.view.stage, 'which', '한 장뿐이어도 사장님이 고른다');
    runs.updateAmend(card!.id, { pick: 0 });
    runs.updateAmend(card!.id, { what: 'amount_changed' });
    return card!;
  };
  return { say, cards, open, runs, books, chat, plan: (steps: Step[]) => (plan = steps) };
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

const draftOf = (o: object): Item[] => fc('invoice_draft', { counterparty: null, amount: null, vat: null, item: null, date_month_offset: null, date_day: null, quantity: null, unit_price: null, copies: null, ...o });
const lost = (): Item[] => [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify({ kind: 'ask', text: '그 카드를 찾지 못했어요. 어느 카드인지 골라 주세요.', show: [], ask: 'which_card', reason: null }) }] }];
const nameOf = (b: Item) => (nowText(b).split('사용자: ')[1]!.match(/\[NAME_\d+\]/) ?? userText(b).match(/\[NAME_\d+\]/))![0];

it('수정 카드가 열려 있어도 새 계산서의 금액에 답하거나 거래처와 금액을 다 부르면 새 계산서 카드를 만들고 수정 카드는 그대로 둔다', async () => {
  for (const lines of [['가람유통에 세금계산서 끊어줘', '200원'], ['가람유통 200원 계산서 끊어줘']]) for (const state of ['열린 카드 없음', '수정 카드 열림', '수정 카드 열림, 새 카드는 취소함']) {
    const t = app();
    const card = state === '열린 카드 없음' ? null : await t.open();
    if (state.includes('취소')) {
      await t.say('가람유통 330원 계산서 끊어줘', (b) => draftOf({ counterparty: nameOf(b), amount: amt(b) }));
      await t.say('방금 카드 취소해줘', (b) => fc('draft_discard', { draft: /카드 (d\d+)\(세금계산서/.exec(nowText(b))![1] }));
    }
    for (const line of lines.slice(0, -1)) await t.say(line, () => ask('amount'));
    await t.say(lines.at(-1)!, (b) => draftOf({ counterparty: nameOf(b), amount: amt(b) }));
    const made = t.runs.list().filter((r) => !r.amend);
    const label = `${lines.join(', ')} | ${state}`;
    assert.deepEqual(made.map((r) => [r.counterparty.name, r.amount]), [['가람유통', 200]], label);
    if (card) assert.deepEqual([t.cards().length, t.runs.get(card.id)!.amend!.values!.supply], [1, 100], label);
  }
});

it('이미 발급한 계산서의 금액을 "100원에서 250원으로 끊어줘"라고 하면, 모델이 무엇을 부르든 새 계산서를 만들지 않는다', async () => {
  const to = (b: Item) => nowText(b).split('사용자: ').at(-1)!.match(/\[AMT_\d+\]/g)!.at(-1)!;
  const models: Record<string, Step> = {
    'invoice_amend': (b) => amend({ counterparty: nameOf(b), amount: to(b) }),
    '없는 카드에 draft_edit': (b) => edit(b, { draft: 'd99', amount: to(b) }),
    '어느 카드인지 되물음': lost,
  };
  for (const line of ['가람유통 100원에서 250원으로 끊어줘', '가람유통 100원에서 250원으로 발급해줘']) for (const [how, step] of Object.entries(models)) for (const open of [false, true]) {
    const t = app();
    if (open) await t.open();
    await t.say(line, step, lost, lost);
    assert.deepEqual(t.runs.list().filter((r) => !r.amend).map((r) => r.amount), [], `${line} | ${how} | ${open}`);
  }
});

it('고를 카드가 없으면 골라 달라고 하지 않는다', async () => {
  for (const amending of [true, false]) {
    const t = app();
    if (amending) await t.open();
    const r = await t.say('가람유통 계산서 그거 어떻게 됐지', lost, lost);
    assert.ok(r.kind === 'agent');
    assert.deepEqual([r.text, r.ask?.chips], ['그 카드를 찾지 못했어요.', []]);
  }
});

it('열린 카드를 고치는 말은 부른 칸만 바꾼다. 모델이 그 칸을 빠뜨려도 앱이 말에서 읽고, 되물으면 카드를 그대로 둔다', async () => {
  const stories: Array<[string[], number, string]> = [
    [['날짜를 12월 21일로 바꿔 줘'], 200, '2026-12-21'],
    [['12월 21일'], 200, '2026-12-21'],
    [['작성일 오늘로 바꿔 줘'], 200, '2026-12-23'],
    [['200원 그대로'], 200, '2026-12-22'],
    [['300원으로 바꿔 줘'], 300, '2026-12-22'],
    [['날짜를 12월 21일로 하고 300원으로'], 300, '2026-12-21'],
    [['날짜를 12월 21일로 바꿔 줘', '12월 21일', '작성일 오늘로 바꿔 줘', '200원 그대로'], 200, '2026-12-23'],
  ];
  const models: Record<string, Step> = {
    '들은 대로 넘김': (b) => edit(b, { draft: 'd1', amount: amt(b), ...(nowText(b).split('사용자: ')[1]!.includes('21일') ? { date_month_offset: 0, date_day: '21' } : {}) }),
    '빈 값만 넘김': (b) => edit(b, { draft: 'd1' }),
    '되물음': (b) => ask(/날짜|작성일|\d일/.test(nowText(b).split('사용자: ')[1]!) ? 'date' : 'amount'),
  };
  for (const line of ['지난달처럼 300원으로 끊어줘', '똑같이 300원으로 바꿔줘', '아니 300원이야']) {
    const t = app();
    await t.say('가람유통 200원 계산서 12월 22일로 끊어줘', (b) => draftOf({ counterparty: nameOf(b), amount: amt(b), date_month_offset: 0, date_day: '22' }));
    await t.say(line, (b) => fc('invoice_again', { counterparty: nameOf(b) }));
    assert.deepEqual(t.runs.list().filter((r) => !r.replaced).map((r) => [r.amount, r.writeDate, r.item]), [[300, '2026-12-22', '용역']], line);
  }
  for (const [lines, amount, writeDate] of stories) for (const [how, step] of Object.entries(models)) {
    const t = app();
    await t.say('가람유통 200원 계산서 12월 22일로 끊어줘', (b) => draftOf({ counterparty: nameOf(b), amount: amt(b), date_month_offset: 0, date_day: '22' }));
    for (const line of lines) await t.say(line, step);
    assert.deepEqual(t.runs.list().filter((r) => !r.replaced).map((r) => [r.amount, r.writeDate, r.item]), [how === '되물음' ? [200, '2026-12-22', '용역'] : [amount, writeDate, '용역']], `${lines.join(', ')} | ${how}`);
  }
});

it('앱이 금액을 되물은 뒤의 답은 처음 한 말대로 읽는다. "하나 더"는 새 계산서이고 "금액이 틀렸어"는 열린 카드다', async () => {
  const card = (b: Item) => /카드 (d\d+)\(세금계산서/.exec(nowText(b))![1];
  const models = {
    invoice_draft: (b) => draftOf({ counterparty: nameOf(b), amount: amt(b) }),
    draft_edit: (b) => edit(b, { draft: card(b), amount: amt(b) }),
  } satisfies Record<string, Step>;
  for (const [first, answer, want, how] of [
    ['하나 더 끊어줘', '300원', [200, 300], 'invoice_draft'],
    ['가람유통 하나 더', '300원이야', [200, 300], 'invoice_draft'],
    ['금액이 틀렸어', '300원이야', [300], 'invoice_draft'],
    ['금액이 틀렸어', '300원이야', [300], 'draft_edit'],
    ['금액이 안 맞아', '300원', [300], 'invoice_draft'],
    ['금액이 안 맞아', '300원', [300], 'draft_edit'],
  ] as const) {
    const step = models[how];
    const t = app();
    await t.say('가람유통 200원 계산서 끊어줘', (b) => draftOf({ counterparty: nameOf(b), amount: amt(b) }));
    const r = await t.say(first, step);
    assert.ok(r.kind === 'agent');
    assert.equal(r.ask?.kind, 'amount', `${first} | ${how}`);
    await t.say(answer, step, lost);
    assert.deepEqual(t.runs.list().filter((x) => !x.replaced).map((x) => x.amount).sort((a, b) => a - b), want, `${first}, ${answer} | ${how}`);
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

it('거래가 취소됐다고 하면 계산서를 고른 뒤 그 사유가 골라져 있다', async () => {
  const t = app();
  await t.say('가람유통 거래가 취소됐어. 계산서 취소해줘', (b) => amend({ counterparty: /\[NAME_\d+\]/.exec(nowText(b).split('사용자: ')[1]!)![0] }));
  const [card] = t.cards();
  assert.deepEqual([card!.amend!.view.stage, card!.amend!.what], ['which', null]);
  t.runs.updateAmend(card!.id, { pick: 0 });
  assert.deepEqual([card!.amend!.view.stage, card!.amend!.what], ['values', 'deal_cancelled']);
});

it('열린 수정 카드를 닫아 달라면 그 카드만 버린다', async () => {
  const t = app();
  const card = await t.open();
  await t.say('이 카드 닫아 줘', (b) => fc('draft_discard', { draft: /카드 (d\d+)\(수정세금계산서/.exec(nowText(b))![1] }));
  assert.equal(t.runs.list().some((r) => r.id === card.id), false);
});

it('[발급하기]를 누르고 앞 건을 기다리는 수정 카드는 모델이 그 번호로 불러도 그대로 두고 새 카드를 연다. 하지 말라면 거둔다', async () => {
  const t = app(undefined, [{ cp: 0, at: '2026-12-21', no: '20261221-41000012-00000003', supply: 300_000, tax: 30_000 }]);
  const number = (b: Item) => /카드 (d\d+)\(수정세금계산서/.exec(nowText(b))![1];
  await t.say('가람유통 거래가 취소됐어. 계산서 취소해줘', (b) => amend({ counterparty: name1(b) }));
  const { id } = t.cards()[0]!;
  t.runs.updateAmend(id, { pick: 0 });
  t.runs.markStarting(id, true);
  const { originals, pick, what } = t.runs.get(id)!.amend!;
  await t.say('12월 7일 거도 취소해 줘', (b) => amend({ invoice: number(b) }));
  const now = t.runs.get(id)!.amend!;
  assert.deepEqual([now.originals, now.pick, now.what, t.cards().length], [originals, pick, what, 2]);
  await t.say('아까 누른 취소 하지 마', (b) => fc('draft_discard', { draft: number(b) }));
  assert.deepEqual([t.runs.get(id), t.cards().length], [undefined, 1]);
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

const name1 = (b: Item) => /\[NAME_\d+\]/.exec(nowText(b).split('사용자: ')[1]!)![0];
const TODAY: Issued[] = [
  { cp: 0, at: '2026-12-23', no: '20261223-41000012-00000004', supply: 100, tax: 10 },
  { cp: 0, at: '2026-12-23', no: '20261223-41000012-00000003', supply: 100, tax: 10 },
];
const seen = (t: ReturnType<typeof app>) => t.cards().map((c) => ({ stage: c.amend!.view.stage, no: c.amend!.originals.filter((_, i) => i < (c.amend!.named ?? Infinity) && !c.amend!.view.which[i]?.off).map((o) => o.approvalNo.at(-1)).join(''), said: c.amend!.said.supply ?? null, what: c.amend!.what }));

it('"방금 발급한"은 가장 나중에 발급한 계산서이고, 말한 금액은 이유를 고른 뒤 카드에 들어간다', async () => {
  const lines: Record<string, Step> = {
    '방금 발급한 가람유통 세금계산서 공급가액을 잘못 적었어. 90원으로 고쳐줘': (b) => amend({ counterparty: name1(b), amount: amt(b) }),
    '방금 발급한 가람유통 계산서 90원으로 고쳐줘': (b) => amend({ counterparty: name1(b) }),
    '방금 발급한 거 90원으로 고쳐줘': () => ask('which_card'),
  };
  for (const [text, step] of Object.entries(lines)) {
    const t = app(undefined, TODAY);
    await t.say(text, step);
    assert.deepEqual(seen(t), [{ stage: 'which', no: '4', said: 90, what: null }], text);
    t.runs.updateAmend(t.cards()[0]!.id, { pick: 0 });
    const v = t.runs.updateAmend(t.cards()[0]!.id, { what: 'wrong_entry' }).amend!;
    assert.deepEqual([v.values!.supply, v.values!.tax, v.view.ready], [90, 9, true], text);
  }
});

it('말한 날의 계산서가 아닌 것 하나만 고칠 수 있으면 말한 금액을 그 계산서에 넣지 않는다', async () => {
  const said = async (text: string, today: Issued[] = []) => {
    const t = app(undefined, today);
    await t.say(text, (b) => amend({ counterparty: name1(b), amount: amt(b) }), () => did('그날 끊은 계산서가 없어요.'));
    return seen(t).map((c) => [c.no, c.said]);
  };
  const fixed = { ...TODAY[0]!, amend: { adjusted: null, cancelled: false, replaced: true } };
  assert.deepEqual(await said('방금 발급한 가람유통 계산서 90원으로 고쳐줘', [fixed]), [['', null]], '이미 고친 것은 맨 위에 보이지만 누를 수 없다');
  for (const when of ['방금 발급한 가람유통', '지난달 가람유통', '가람유통 10월']) assert.deepEqual(await said(`${when} 계산서 90원으로 고쳐줘`), [['1', null]], when);
  for (const text of ['오늘 발급한 가람유통 계산서 90원으로 고쳐줘', '어제 끊은 가람유통 계산서 취소해줘', '가람유통 11월 5일 계산서 90원으로 고쳐줘', '가람유통 5일 거 90원으로 고쳐줘']) assert.deepEqual(await said(text), [], text);
  for (const text of ['가람유통 7일 거 90원으로 고쳐줘', '가람유통 12월 7일 계산서 90원으로 고쳐줘', '가람유통 계산서 90원으로 고쳐줘']) assert.deepEqual(await said(text), [['1', 90]], text);
});

it('어느 계산서인지 모르면 목록을 보이고, 고른 뒤에도 말한 금액이 남는다', async () => {
  const outside = [{ counterpartyId: cps[0]!.id, counterparty: '가람유통', writtenOn: '2026-12-23', supply: 100, tax: 10, total: 110, item: '용역', approvalNo: '20261223-41000012-00000009', amend: null }];
  const t = app(undefined, TODAY, outside);
  await t.say('방금 발급한 가람유통 세금계산서 공급가액을 잘못 적었어. 90원으로 고쳐줘', (b) => amend({ counterparty: name1(b), amount: amt(b) }));
  assert.equal(seen(t)[0]!.stage, 'which');
  t.runs.updateAmend(t.cards()[0]!.id, { pick: 1 });
  assert.equal(t.runs.updateAmend(t.cards()[0]!.id, { what: 'wrong_entry' }).amend!.values!.supply, 90);
});

it('계산서를 부른 날짜는 작성일이 되지 않고, 거래가 취소된 날이나 작성일로 하라고 말한 날은 작성일이 된다', async () => {
  const dated = async (text: string, day: string, what: string, off = 0) => {
    const t = app(undefined, [{ cp: 0, at: '2026-12-10', no: '20261210-41000012-00000007', supply: 100, tax: 10 }]);
    await t.say(text, (b) => amend({ counterparty: name1(b), amount: amt(b), date_month_offset: off, date_day: day }));
    const card = t.cards()[0]!;
    if (card.amend!.pick === null) t.runs.updateAmend(card.id, { pick: 0 });
    const v = t.runs.updateAmend(card.id, { what }).amend!;
    return [v.view.original!.date, v.values!.issueDate];
  };
  for (const text of ['가람유통 12월 10일 110원 계산서 거래가 취소됐어', '가람유통 12월 10일 세금계산서 거래가 취소됐어', '가람유통 12월 10일에 거래가 취소됐어', '12월 10일 가람유통 계산서 취소해줘', '12월 10일로 끊은 가람유통 계산서 취소해줘', '작성일이 12월 10일인 가람유통 계산서 취소해줘']) assert.deepEqual(await dated(text, '10', 'deal_cancelled'), ['2026-12-10', kstDate(Date.now())], text);
  assert.deepEqual(await dated('가람유통 12월 10일 110원 계산서 잘못 적었어', '10', 'wrong_entry'), ['2026-12-10', '2026-12-10']);
  assert.deepEqual(await dated('가람유통 계약이 12월 15일에 깨졌어 취소해줘', '15', 'deal_cancelled'), ['2026-12-10', '2026-12-15']);
  for (const text of ['가람유통 12월 10일 계산서 12월 15일에 취소됐어', '12월 15일에 가람유통 계산서 취소하기로 했어']) assert.deepEqual(await dated(text, '15', 'deal_cancelled'), ['2026-12-10', '2026-12-15'], text);
  for (const text of ['가람유통 12월 7일 날짜로 취소해줘', '가람유통 계산서 작성일을 12월 7일로 바꿔줘', '가람유통 계산서 취소해줘 작성일은 12월 7일']) assert.equal((await dated(text, '7', 'deal_cancelled'))[1], '2026-12-07', text);
});

it('잘못 적어 새로 끊은 계산서는 다시 고를 수 있다. 취소분, 금액만 바꾼 장, 이미 취소한 것은 고를 수 없다', async () => {
  const state = (o: object) => ({ adjusted: { supply: 0, tax: 0 }, cancelled: false, replaced: false, unconfirmed: false, ...o });
  const old: Issued = { cp: 0, at: '2026-12-10', no: '20261210-41000012-00000007', supply: 90, tax: 8, amend: state({ replaced: true }) };
  const again: Issued = { cp: 0, at: '2026-12-23', no: '20261223-41000012-00000008', supply: 100, tax: 9, amendOf: old.no };
  const shown = async (rows: Issued[]) => {
    const t = app(undefined, rows);
    await t.say('가람유통 계산서 취소해줘', (b) => amend({ counterparty: name1(b) }));
    return seen(t).map((c) => c.no);
  };
  assert.deepEqual(await shown([again, old]), ['81']);
  assert.deepEqual(await shown([{ ...again, amend: state({ cancelled: true }) }, old]), ['1']);
  assert.deepEqual(await shown([{ ...again, supply: -100, tax: -9 }, old]), ['1']);
  assert.deepEqual(await shown([again, { ...old, amend: state({ adjusted: { supply: 100, tax: 9 } }) }]), ['71']);
  assert.deepEqual(await shown([again, { ...old, cp: 1 }]), ['81'], '거래처를 고쳐 새로 끊은 것');
});

it('홈택스에서 직접 줄인 계산서라 멈춘 취소 카드를 대화로 다시 하면 새 상태로 다시 고른다', async () => {
  const t = app();
  const card = await t.open();
  t.runs.updateAmend(card.id, { what: 'deal_cancelled' });
  Object.assign(card, { status: 'attention', redo: true, endedAt: NOW });
  t.books.now = { ...amendCardOriginal(card.amend!)!, adjusted: { supply: -50, tax: -5 } };
  await t.say('다시 해 줘', (b) => fc('task_retry', { task: /다시 할 수 있는 일: 작업 (j\d+) /.exec(userText(b))![1] }), () => did('다시 준비했어요.'));
  const [again] = t.cards().filter((x) => x.id !== card.id);
  assert.deepEqual([again!.amend!.view.stage, again!.amend!.what, again!.total], ['which', null, 0]);
});

const localTaxStopped = (t: ReturnType<typeof app>) => {
  const old = t.runs.createCertDraft('G-03', { purpose: '제출용' });
  Object.assign(old, { status: 'stopped', endedAt: NOW });
};
const certCards = (t: ReturnType<typeof app>) => t.runs.list().filter((r) => r.cert && r.status === 'draft').map((r) => r.cert!.code);

it('"납세증명서"라고 하면 앞서 멈춘 지방세 납세증명서를 다시 준비하지 않는다', async () => {
  const retry: Step = (b) => fc('task_retry', { task: /작업 (j\d+) 지방세 납세증명서/.exec(userText(b))![1] });
  const local: Step = () => fc('cert_draft', { doc: '지방세 납세증명서', purpose: null });
  for (const step of [retry, local]) {
    const t = app(undefined, [], [], true);
    localTaxStopped(t);
    const r = await t.say('납세증명서 발급해줘', step);
    assert.ok(r.kind === 'agent');
    assert.equal(r.text, '납세증명서는 대표자 개인 인증서로 홈택스에서 받아야 해요.');
    assert.deepEqual(certCards(t), []);
  }
  const refused = app();
  await refused.say('사업자등록증명 말고 부가세 신고한 거 증명서', () => fc('cert_draft', { doc: '부가가치세 과세표준증명', purpose: null }));
  assert.deepEqual(certCards(refused), ['H-08']);
  for (const [text, step] of [['지방세 납세증명서 발급해줘', retry], ['납세증명서 다시 해줘', retry], ['지방세 완납증명 떼줘', local]] as const) {
    const t = app(undefined, [], [], true);
    localTaxStopped(t);
    await t.say(text, step, () => ask('counterparty'));
    assert.deepEqual(certCards(t), ['G-03'], text);
  }
});

it('기다리는 증명서 카드를 취소해 달라면 그 카드가 없어진다', async () => {
  const t = app(undefined, [], [], true);
  t.runs.createCertDraft('G-03', { purpose: '제출용' });
  t.runs.createCertDraft('H-08', {});
  const r = await t.say('지방세 납세증명서 카드는 취소해줘', (b) => fc('draft_discard', { draft: /카드 (d\d+)\(지방세 납세증명서/.exec(nowText(b))![1] }), () => did('취소했어요.'));
  assert.ok(r.kind === 'agent');
  assert.deepEqual(certCards(t), ['H-08']);
});

it('줄일 만큼에 합계나 공급가액을 붙였거나 둘 다 말했으면 금액을 비운다. 앞말에서 말한 합계도 합계다', () => {
  const read = (...lines: string[]) => {
    const { means, vat } = amendAmountSaid(lines, '[AMT_1]');
    return [means, vat];
  };
  for (const line of ['합계 [AMT_1] 줄여줘', '공급가액 [AMT_1] 늘려줘', '합계를 잘못 적었어. [AMT_1] 빼줘', '공급가액을 잘못 적었어. 합계 [AMT_1]으로 고쳐줘']) assert.deepEqual(read(line), ['unclear', null], line);
  assert.deepEqual(read('공급가액을 잘못 적었어', '합계 [AMT_1]으로 고쳐줘'), ['unclear', null]);
  assert.deepEqual(read('합계를 잘못 적었어', '[AMT_1]으로 고쳐줘'), ['new', 'included']);
  assert.deepEqual(read('공급가액을 잘못 적었어. [AMT_1]으로 고쳐줘'), ['new', 'separate']);
});

it('여러 거래처의 발급 기록에서 어느 거래처인지 모르면 섞어 보이지 않고 거래처를 묻는다', async () => {
  const t = app(undefined, TODAY);
  const r = await t.say('발급한 거 보여줘. 하나만 취소해 줘', () => fc('invoice_history', { counterparty: null }), () => amend({ invoice: 'r1' }));
  assert.ok(r.kind === 'agent');
  assert.equal(r.ask?.kind, 'counterparty');
  assert.equal(t.cards().length, 0);
});

it('열린 수정 카드가 있을 때 다시 취소해 달라고 하면 모델이 말로만 답해도 카드가 대화 끝에 다시 뜬다', async () => {
  const t = app();
  const card = await t.open();
  const r = await t.say('가람유통 계산서 취소해 줘', () => did('카드가 이미 열려 있어요.'));
  assert.ok(r.kind === 'agent');
  assert.deepEqual(r.show.map((x) => [x.type, 'run' in x ? (x.run as { id: string }).id : 'runId' in x ? x.runId : null]), [['card', card.id]]);
  assert.equal(t.runs.get(card.id)!.amend!.view.stage, 'which');
});

/** 같은 이름의 거래처를 하나 더 두고 돌린 뒤 지운다. 다른 시험은 가람유통이 한 곳이라고 본다 */
async function twins(run: (twin: Counterparty) => Promise<void>) {
  const c = new CounterpartyRepo(db).create({ name: '가람유통', bizNo: syntheticBizNo(83), email: 'tax9@example.com' });
  const twin: Counterparty = { id: c.id, name: '가람유통', bizNo: c.bizNo!, rep: '', email: '', item: '용역', status: 'status:01', checkedOn: '2026-12-23', lastIssuedOn: null };
  cps.push(twin);
  try {
    await run(twin);
  } finally {
    cps.splice(cps.indexOf(twin), 1);
    new CounterpartyRepo(db).delete(c.id);
  }
}
type Asked = { ask: { kind: string; chips: Array<{ text: string; counterpartyId: string }> } };
const nameNow = (b: Item) => /\[NAME_\d+\]/.exec(nowText(b).split('사용자: ')[1]!)![0];

it('같은 이름이 두 곳이라 어느 곳인지 되물은 뒤에도 "방금 발급한"과 말한 금액이 남는다. 모델이 금액을 다시 넘기지 않아도 같다', async () => {
  await twins(async () => {
    for (const again of [false, true]) {
      const t = app(undefined, TODAY);
      const asked = (await t.say('방금 발급한 가람유통 세금계산서 금액을 90원으로 고쳐 줘', (b) => amend({ counterparty: name1(b), amount: amt(b) }), () => ask('counterparty'))) as unknown as Asked;
      assert.deepEqual([asked.ask.kind, asked.ask.chips.length, t.cards().length], ['counterparty', 2, 0]);
      const chip = asked.ask.chips.find((c) => c.counterpartyId === cps[0]!.id)!;
      t.plan([(b) => amend({ counterparty: nameNow(b), amount: again ? /\[AMT_\d+\]/.exec(userText(b))![0] : null }), () => did('고칠 계산서를 띄워 뒀어요.')]);
      await t.chat.turn(chip.text, chip.counterpartyId);
      assert.deepEqual(seen(t), [{ stage: 'which', no: '4', said: 90, what: null }], `금액을 다시 넘김: ${again}`);
      t.runs.updateAmend(t.cards()[0]!.id, { pick: 0 });
      const v = t.runs.updateAmend(t.cards()[0]!.id, { what: 'wrong_entry' }).amend!;
      assert.deepEqual([v.values!.supply, v.values!.tax, v.view.ready], [90, 9, true]);
    }
  });
});

it('어느 곳인지 되물은 뒤 고르면, 앞말에서 말한 사유가 계산서를 고른 뒤 골라져 있다', async () => {
  await twins(async () => {
    const t = app();
    const asked = (await t.say('가람유통 거래가 취소됐어. 계산서 취소해줘', (b) => amend({ counterparty: nameNow(b) }), () => ask('counterparty'))) as unknown as Asked;
    const chip = asked.ask.chips.find((c) => c.counterpartyId === cps[0]!.id)!;
    t.plan([(b) => amend({ counterparty: nameNow(b) }), () => did('고칠 계산서를 띄워 뒀어요.')]);
    await t.chat.turn(chip.text, chip.counterpartyId);
    const [card] = t.cards();
    assert.deepEqual([card!.amend!.view.stage, card!.amend!.what], ['which', null]);
    t.runs.updateAmend(card!.id, { pick: 0 });
    assert.deepEqual([card!.amend!.view.stage, card!.amend!.what], ['values', 'deal_cancelled']);
  });
});

it('되물은 뒤 고르지 않고 다른 거래처의 계산서를 부르면 앞말의 금액과 "방금 발급한"을 가져오지 않는다', async () => {
  await twins(async () => {
    const t = app(undefined, TODAY);
    await t.say('방금 발급한 가람유통 세금계산서 금액을 90원으로 고쳐 줘', (b) => amend({ counterparty: name1(b), amount: amt(b) }), () => ask('counterparty'));
    await t.say('나래상사 계산서 고쳐줘', (b) => amend({ counterparty: nameNow(b) }), () => did('고칠 계산서를 띄워 뒀어요.'));
    const [card] = t.cards();
    assert.equal(card!.counterparty.name, '나래상사');
    assert.deepEqual(seen(t), [{ stage: 'which', no: '2', said: null, what: null }]);
  });
});

it('고치거나 취소할 때 같은 이름 가운데 발급한 적이 있는 곳이 하나면 그 한 곳만 보이고 맞는지 묻는다. 고르면 말한 금액과 "방금 발급한"이 남은 카드가 뜬다', async () => {
  await twins(async () => {
    sold = () => ({ ids: new Set([cps[0]!.id, cps[1]!.id]), names: new Set() });
    try {
      const t = app(undefined, TODAY);
      const r = (await t.say('방금 발급한 가람유통 세금계산서 금액을 90원으로 고쳐 줘', (b) => amend({ counterparty: name1(b), amount: amt(b) }), () => ask('counterparty'))) as unknown as Asked & { text: string; ask: { noAdd?: true } };
      assert.deepEqual([r.text, r.ask.chips.map((c) => c.counterpartyId), r.ask.noAdd, t.cards().length], ['혹시 이 거래처인가요?', [cps[0]!.id], true, 0]);
      t.plan([(b) => amend({ counterparty: nameNow(b) }), () => did('고칠 계산서를 띄워 뒀어요.')]);
      await t.chat.turn(r.ask.chips[0]!.text, r.ask.chips[0]!.counterpartyId);
      assert.equal(t.cards()[0]!.counterparty.id, cps[0]!.id);
      assert.deepEqual(seen(t), [{ stage: 'which', no: '4', said: 90, what: null }]);

      const no = app(undefined, TODAY);
      await no.say('가람유통 계산서 취소해줘', (b) => amend({ counterparty: nameNow(b) }), () => ask('counterparty'));
      const all = (await no.say('아니 거기 말고', (b) => amend({ counterparty: /\[NAME_\d+\]/.exec(userText(b))![0] }), () => ask('counterparty'))) as unknown as Asked;
      assert.deepEqual([all.ask?.chips.length, no.cards().length], [2, 0], '남은 한 곳을 마다하면 같은 이름의 거래처를 다시 모두 보인다');
    } finally {
      sold = undefined;
    }
  });
});

it('발급한 적이 있는 곳이 둘 이상이면 그곳들만 고르게 하고 "새 거래처 추가"는 보이지 않는다. 발급은 전처럼 모두 보이고 새 거래처도 더할 수 있다', async () => {
  await twins(async (twin) => {
    const third = new CounterpartyRepo(db).create({ name: '가람유통', bizNo: syntheticBizNo(84), email: 'tax8@example.com' });
    cps.push({ ...twin, id: third.id, bizNo: third.bizNo! });
    sold = () => ({ ids: new Set([cps[0]!.id, twin.id]), names: new Set() });
    try {
      const t = app(undefined, TODAY);
      const r = (await t.say('가람유통 계산서 취소해줘', (b) => amend({ counterparty: nameNow(b) }), () => ask('counterparty'))) as unknown as Asked & { text: string; ask: { noAdd?: true } };
      assert.deepEqual([r.text, r.ask.chips.map((c) => c.counterpartyId), r.ask.noAdd], ['가람유통이 두 곳이에요. 어느 곳인가요?', [cps[0]!.id, twin.id], true]);
      const again = (await t.say('아무 데나', () => ask('counterparty'))) as unknown as Asked & { ask: { noAdd?: true } };
      assert.deepEqual([again.ask.chips.length, again.ask.noAdd], [2, true], '고르지 않아 다시 물을 때도 같은 곳들이다');
      const fresh = app(undefined, TODAY);
      const issue = (await fresh.say('가람유통 5만원 끊어줘', (b) => draftOf({ counterparty: nameNow(b), amount: amt(b) }), () => ask('counterparty'))) as unknown as Asked & { ask: { noAdd?: true } };
      assert.deepEqual([issue.ask.chips.length, issue.ask.noAdd], [3, undefined]);
    } finally {
      sold = undefined;
      cps.splice(cps.findIndex((c) => c.id === third.id), 1);
      new CounterpartyRepo(db).delete(third.id);
    }
  });
});

it('발급 기록을 다 읽지 못했거나, 거래처에 이어지지 않은 같은 상호의 계산서가 있거나, 발급한 곳이 하나도 없으면 전처럼 모두 묻는다', async () => {
  await twins(async (twin) => {
    const cases: Array<[string, () => IssuedParties | null]> = [
      ['모름', () => null],
      ['이어지지 않은 계산서', () => ({ ids: new Set([cps[0]!.id]), names: new Set(['가람 유통']) })],
      ['아무 데도 없음', () => ({ ids: new Set([cps[1]!.id]), names: new Set() })],
      ['둘 다 있음', () => ({ ids: new Set([cps[0]!.id, twin.id]), names: new Set() })],
    ];
    try {
      for (const [name, f] of cases) {
        sold = f;
        const t = app(undefined, TODAY);
        const r = (await t.say('가람유통 계산서 취소해줘', (b) => amend({ counterparty: nameNow(b) }), () => ask('counterparty'))) as unknown as Asked & { ask: { noAdd?: true } };
        assert.deepEqual([r.ask.chips.map((c) => c.counterpartyId), r.ask.noAdd, t.cards().length], [[cps[0]!.id, twin.id], true, 0], name);
      }
    } finally {
      sold = undefined;
    }
  });
});

it('고쳐 달라는 말에 모델이 발급 기록부터 찾아봐도 발급한 곳만 묻고 "새 거래처 추가"를 보이지 않는다. 기록만 보자는 말은 전처럼 모두 묻는다', async () => {
  await twins(async () => {
    sold = () => ({ ids: new Set([cps[0]!.id, cps[1]!.id]), names: new Set() });
    try {
      const history = (b: Item) => fc('invoice_history', { counterparty: nameNow(b) });
      const t = app();
      const r = (await t.say('가람유통 12월 7일 세금계산서 취소해 줘', history, () => ask('counterparty'))) as unknown as Asked & { text: string; ask: { noAdd?: true } };
      assert.deepEqual([r.text, r.ask.chips.map((c) => c.counterpartyId), r.ask.noAdd, t.cards().length], ['혹시 이 거래처인가요?', [cps[0]!.id], true, 0]);
      t.plan([history, (b) => amend({ invoice: (JSON.parse(String((b.replay as Item[]).at(-1)!.output)) as { ref: string }).ref }), () => did('고칠 계산서를 띄워 뒀어요.')]);
      await t.chat.turn(r.ask.chips[0]!.text, r.ask.chips[0]!.counterpartyId);
      assert.equal(t.cards()[0]!.counterparty.id, cps[0]!.id);
      assert.deepEqual(seen(t), [{ stage: 'which', no: '1', said: null, what: null }]);

      const named = (b: Item) => fc('invoice_history', { counterparty: /\[NAME_\d+\]/.exec(userText(b))![0] });
      const no = app();
      await no.say('가람유통 12월 7일 세금계산서 취소해 줘', history, () => ask('counterparty'));
      const again = (await no.say('아니 거기 말고', named, () => ask('counterparty'))) as unknown as Asked & { ask: { noAdd?: true } };
      assert.deepEqual([again.ask.chips.length, again.ask.noAdd, no.cards().length], [2, true, 0], '남은 한 곳을 마다하면 같은 이름의 거래처를 다시 모두 보이고, 고치는 중이라 "새 거래처 추가"는 여전히 없다');

      const yes = app();
      await yes.say('가람유통 12월 7일 세금계산서 취소해 줘', history, () => ask('counterparty'));
      yes.plan([named, (b) => amend({ invoice: (JSON.parse(String((b.replay as Item[]).at(-1)!.output)) as { ref: string }).ref }), () => did('고칠 계산서를 띄워 뒀어요.')]);
      await yes.chat.turn('응 맞아');
      assert.equal(yes.cards()[0]?.counterparty.id, cps[0]!.id, '물은 한 곳이 맞다고 글로 답해도 그 거래처의 계산서를 띄운다');

      const look = app();
      const all = (await look.say('가람유통 발급 기록 보여줘', history, () => ask('counterparty'))) as unknown as Asked & { ask: { noAdd?: true } };
      assert.deepEqual([all.ask.chips.length, all.ask.noAdd], [2, undefined]);
    } finally {
      sold = undefined;
    }
  });
});
