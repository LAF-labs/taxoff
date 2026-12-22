import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { bizNoText, PhoneChat, type PhoneCopy, type PhoneRespondRequest, type PhoneRespondResult, type PhoneTurnResult } from '@sax/chat-core';
import { CounterpartyRepo, openDatabase, ProfileRepo, syntheticBizNo, type Db } from '@sax/db';
import { CHAT_AGENT_HINT, ChatAgent, gatewayChatAgentModel, type DomainCall, type StepResult, type ToolOutput } from '@sax/engine';
import { BundleCatalog } from '@sax/model';
import { Egress } from '@sax/net';
import { startGatewayMock, type GatewayMock } from './fixtures/gateway-mock.ts';

const catalog = BundleCatalog.load();
const CPS = [
  { key: '일호1', name: '일호유통', bizNo: syntheticBizNo(91) },
  { key: '일호2', name: '일호유통', bizNo: syntheticBizNo(92) },
  { key: '케이리뷰', name: '주식회사 케이리뷰', bizNo: syntheticBizNo(93) },
  { key: '이더라', name: '(주)이더라', bizNo: syntheticBizNo(94) },
  { key: '한남대', name: '한남대학교 산학협력단', bizNo: syntheticBizNo(95) },
  { key: '다온', name: '다온상사', bizNo: syntheticBizNo(96) },
  { key: '푸른들', name: '영농조합법인 푸른들', bizNo: syntheticBizNo(97) },
  { key: '강남점', name: '스마일카페 강남점', bizNo: syntheticBizNo(98) },
  { key: '홍대점', name: '스마일카페 홍대점', bizNo: syntheticBizNo(99) },
  { key: '이마트', name: '이마트24 역삼점', bizNo: syntheticBizNo(100) },
  ...['삼성인쇄', '삼성전자서비스', '삼성화재', '삼성카드', '삼성물산', '삼성상사', '삼성식품', '삼성유통', '삼성테크'].map((name, i) => ({ key: name, name, bizNo: syntheticBizNo(101 + i) })),
];
const RAW = ['일호유통', '케이리뷰', '이더라', '한남대학교', '다온상사', ...CPS.map((c) => c.bizNo), ...CPS.map((c) => bizNoText(c.bizNo))];

let dir: string;
let db: Db;
let mock: GatewayMock;
let id: Record<string, string>;
let profileId: string;

type Item = Record<string, unknown>;
const DRAFT_NULLS = { vat: null, item: null, date_month_offset: null, date_day: null, quantity: null, unit_price: null, copies: null };
const fc = (name: string, args: object): Item[] => [{ type: 'function_call', call_id: `call_${randomBytes(3).toString('hex')}`, name, arguments: JSON.stringify(name === 'invoice_draft' ? { ...DRAFT_NULLS, ...args } : args) }];
const reply = (o: object): Item[] => [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify({ kind: 'answer', text: '확인했어요.', show: [], ask: null, reason: null, ...o }) }] }];
const userText = (body: Item) => (body.messages as Array<{ content: Array<{ text: string }> }>)[0]!.content[0]!.text;
const nowLine = (body: Item) => userText(body).split('[지금]\n')[1]!.split('\n').find((l) => l.startsWith('사용자: '))!;
const tok = (t: string, k: string) => new RegExp(`\\[${k}_\\d+\\]`).exec(t)?.[0];
const lastOutput = (body: Item): ToolOutput | null => {
  const last = ((body.replay as Item[] | undefined) ?? []).at(-1);
  return last?.type === 'function_call_output' ? (JSON.parse(String(last.output)) as ToolOutput) : null;
};
const responds = () => mock.calls.filter((c) => c.path === '/v1/respond');
const shownText = (r: { text: string; values: Record<string, string> }) => r.text.replace(/\[[A-Z]+_\d+\]/g, (t) => r.values[t]!);
const sent = () => responds().map((c) => JSON.stringify(c.body)).join('\n');

let plan: Array<(body: Item) => Item[]> = [];
const script = (...steps: Array<(body: Item) => Item[]>) => void (plan = steps);
const agent = () => new ChatAgent(db, { model: gatewayChatAgentModel(new Egress({ env: {}, testOrigins: { gateway: mock.origin }, gateway: { auth: { headers: async () => ({ authorization: 'DPoP device-token', dpop: 'proof' }) }, bundles: catalog.allowEntries() } })), now: () => 1_000_000 });

async function say(a: ChatAgent, text: string) {
  let r: StepResult = await a.step({ start: { text, frame: { cards: [] }, profileId } });
  const calls: DomainCall[] = [];
  while (r.kind === 'tools') {
    calls.push(...r.calls);
    r = await a.step({ continue: { outputs: r.calls.map((c) => ({ callId: c.callId, output: { ref: 'd1', status: 'card_shown', fields: null, needs: null } as ToolOutput })) } });
  }
  return { reply: r.reply, calls };
}
const drafted = (calls: DomainCall[]) => calls.map((c) => (c.tool === 'invoice_draft' ? c.counterpartyId : c.tool));

before(async () => {
  dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-names-'));
  db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
  profileId = new ProfileRepo(db).upsert({ kind: 'business', displayName: '다온상사', bizNo: syntheticBizNo(90), corpNo: null, repName: '박다온', bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
  id = Object.fromEntries(CPS.map((c) => [c.key, new CounterpartyRepo(db).create({ name: c.name, bizNo: c.bizNo }).id]));
  mock = await startGatewayMock();
  mock.opts = { respondScript: (body) => plan.shift()!(body) };
});
after(async () => {
  await mock.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  mock.calls.length = 0;
  plan = [];
});

describe('대화가 거래처 목록의 이름을 찾는다(PC)', () => {
  it('같은 상호가 두 곳이면 "없다"고 하지 않고 그 두 곳을 고르게 되묻는다. 되받아쳐도 같은 두 곳을 다시 보이고, 고른 칩 글로 그 거래처 카드를 만든다', async () => {
    const a = agent();
    let name = '';
    let amt = '';
    script((b) => ((name = tok(nowLine(b), 'NAME')!), (amt = tok(nowLine(b), 'AMT')!), fc('invoice_draft', { counterparty: name, amount: amt })));
    const first = await say(a, '일호유통에 세금계산서 100원 발급해줘');
    assert.equal(responds().length, 1, '모델에게 "못 찾음"을 돌려 말을 짓게 하지 않는다');
    assert.deepEqual(first.calls, []);
    assert.equal(shownText(first.reply), '일호유통이 두 곳이에요. 어느 곳인가요?');
    assert.deepEqual([first.reply.ask, first.reply.unknownName, new Set(first.reply.choices)], ['counterparty', null, new Set([id.일호1, id.일호2])]);

    script((b) => (assert.match(userText(b), new RegExp(`거래처 목록에 있음:[^\\n]*\\${name}`)), fc('invoice_draft', { counterparty: name, amount: amt })));
    const again = await say(a, '거래처 목록에 있잖아');
    assert.equal(shownText(again.reply), '일호유통이 두 곳이에요. 어느 곳인가요?');
    assert.deepEqual(new Set(again.reply.choices), new Set([id.일호1, id.일호2]));

    const done = () => reply({ kind: 'did', text: '카드를 만들었어요.' });
    script((b) => (assert.ok(tok(nowLine(b), 'BIZNO'), nowLine(b)), fc('invoice_draft', { counterparty: name, amount: amt })), done);
    const picked = await say(a, `일호유통 ${bizNoText(CPS[1]!.bizNo)}`);
    assert.deepEqual(drafted(picked.calls), [id.일호2]);
    const amount = picked.calls[0]!.tool === 'invoice_draft' && picked.calls[0]!.amount;
    assert.deepEqual(amount, { value: 100 });

    script((b) => fc('invoice_draft', { counterparty: tok(nowLine(b), 'BIZNO'), amount: null }), done);
    const byNo = await say(a, `${CPS[0]!.bizNo}에 끊어줘`);
    assert.deepEqual(drafted(byNo.calls), [id.일호1]);
  });

  it('한 번에 두 곳을 말했는데 하나가 같은 상호 두 곳이면, 다른 한 곳은 만들고 모델에는 "목록에 없음"이 아니라 "여러 곳"으로 알려 고를 곳을 붙여 묻는다', async () => {
    const a = agent();
    let name = '';
    script(
      (b) => {
        name = tok(nowLine(b), 'NAME')!;
        const names = [...nowLine(b).matchAll(/\[NAME_\d+\]/g)].map((m) => m[0]);
        return [...fc('invoice_draft', { counterparty: names[0], amount: tok(nowLine(b), 'AMT') }), ...fc('invoice_draft', { counterparty: names[1], amount: tok(nowLine(b), 'AMT') })];
      },
      (b) => {
        const outs = ((b.replay as Item[]) ?? []).filter((x) => x.type === 'function_call_output').map((x) => JSON.parse(String(x.output)) as ToolOutput & { hint?: string });
        assert.deepEqual(outs.map((o) => o.status).sort(), ['card_shown', 'cp_choose']);
        assert.equal(outs.find((o) => o.status === 'cp_choose')!.hint, CHAT_AGENT_HINT.cp_choose);
        return reply({ kind: 'ask', text: `${name}은 두 곳이라 어느 곳인지 골라 주세요.`, ask: 'counterparty' });
      },
    );
    const r = await say(a, '일호유통이랑 케이리뷰 둘 다 100원씩 끊어줘');
    assert.deepEqual(drafted(r.calls), [id.케이리뷰]);
    assert.deepEqual([r.reply.ask, r.reply.unknownName, new Set(r.reply.choices)], ['counterparty', null, new Set([id.일호1, id.일호2])]);
  });

  it('고르게 띄운 곳은 다음 차례 모델이 사업자번호 토큰으로 안다. "두 번째 거"라고 답해도 그 거래처로 만든다', async () => {
    const a = agent();
    script((b) => fc('invoice_draft', { counterparty: tok(nowLine(b), 'NAME'), amount: tok(nowLine(b), 'AMT') }));
    await say(a, '일호유통에 100원 끊어줘');
    script(
      (b) => {
        const note = /\(고를 곳: ([^)]*)\)/.exec(userText(b))?.[1] ?? '';
        const nos = [...note.matchAll(/\[BIZNO_\d+\]/g)].map((m) => m[0]);
        assert.equal(nos.length, 2, userText(b));
        return fc('invoice_draft', { counterparty: nos[1], amount: tok(userText(b), 'AMT') });
      },
      () => reply({ kind: 'did', text: '카드를 만들었어요.' }),
    );
    const r = await say(a, '두 번째 거');
    assert.equal(r.calls.length, 1);
    assert.ok(r.calls[0]!.tool === 'invoice_draft' && [id.일호1, id.일호2].includes(r.calls[0]!.counterpartyId));
    for (const raw of RAW) assert.ok(!sent().includes(raw), `모델에 원값이 나갔다: ${raw}`);
  });

  it('법인 표기를 뺀 이름("케이리뷰", "이더라", "㈜이더라")은 그 거래처로 묶여 원문이 모델에 가지 않는다', async () => {
    for (const [text, key] of [['케이리뷰에 50만원 끊어줘', '케이리뷰'], ['이더라에 계산서 10만원', '이더라'], ['㈜이더라 10만원 발급', '이더라'], ['주식회사 케이리뷰 5만원 끊어', '케이리뷰']] as const) {
      script((b) => fc('invoice_draft', { counterparty: tok(nowLine(b), 'NAME'), amount: tok(nowLine(b), 'AMT') }), () => reply({ kind: 'did', text: '카드를 만들었어요.' }));
      const r = await say(agent(), text);
      assert.deepEqual(drafted(r.calls), [id[key]], text);
    }
    for (const raw of RAW) assert.ok(!sent().includes(raw), `모델에 원값이 나갔다: ${raw}`);
  });

  it('내 사업장과 같은 상호의 거래처는 그 거래처로 푼다', async () => {
    script((b) => fc('invoice_draft', { counterparty: tok(nowLine(b), 'NAME'), amount: tok(nowLine(b), 'AMT') }), () => reply({ kind: 'did', text: '카드를 만들었어요.' }));
    const r = await say(agent(), '다온상사에 10만원 끊어줘');
    assert.deepEqual(drafted(r.calls), [id.다온]);
  });

  it('줄여 말한 이름은 그 이름을 품은 거래처를 고르게 묻는다. 사장님이 말하지 않은 글이면 묻지 않는다', async () => {
    script(() => fc('invoice_draft', { counterparty: '한남대', amount: null }));
    let r = await say(agent(), '한남대에 계산서 끊어줘');
    assert.deepEqual([r.reply.text, r.reply.choices, r.calls.length], ['혹시 이 거래처인가요?', [id.한남대], 0]);
    script(() => fc('invoice_draft', { counterparty: '일호', amount: null }));
    r = await say(agent(), '일호 계산서 끊어줘');
    assert.deepEqual([r.reply.text, new Set(r.reply.choices)], ['혹시 이 중에 있나요?', new Set([id.일호1, id.일호2])]);
    let seen: ToolOutput | null = null;
    script(() => fc('invoice_draft', { counterparty: '한남대', amount: null }), (b) => ((seen = lastOutput(b)), reply({ kind: 'ask', text: '어느 거래처인지 알려 주세요.', ask: 'counterparty' })));
    r = await say(agent(), '학교에 계산서 끊어줘');
    assert.deepEqual([seen, r.reply.choices], [{ ref: null, status: 'unknown_counterparty', fields: null, needs: null, hint: CHAT_AGENT_HINT.unknown_counterparty }, undefined]);
  });

  it('법인 표기는 영농조합법인 같은 것도 떼고, 하나뿐인 지점 낱말은 바로 그곳이다. 고를 곳에 지점 낱말로만 답해도 앞 말의 상호와 이어 그곳이다. 많이 맞으면 상호를 더 묻고 더 말한 낱말로 찾는다. 같은 상호 두 곳의 오타는 그 두 곳을 고르게 한다', async () => {
    const made = () => reply({ kind: 'did', text: '카드를 만들었어요.' });
    const draftBy = (cp: (b: Item) => string | undefined) => (b: Item) => fc('invoice_draft', { counterparty: cp(b), amount: tok(userText(b), 'AMT') });
    for (const [text, cp, key] of [['푸른들 30만원 끊어줘', (b: Item) => tok(nowLine(b), 'NAME'), '푸른들'], ['강남점 7만원 끊어줘', () => '강남점', '강남점'], ['이마트24 5만원 끊어줘', () => '이마트24', '이마트']] as const) {
      script(draftBy(cp), made);
      assert.deepEqual(drafted((await say(agent(), text)).calls), [id[key]], text);
    }
    const cafe = agent();
    script(draftBy(() => '스마일카페'));
    let r = await say(cafe, '스마일카페 7만원 끊어줘');
    assert.deepEqual([r.reply.text, new Set(r.reply.choices)], ['혹시 이 중에 있나요?', new Set([id.강남점, id.홍대점])]);
    script(draftBy(() => '스마일카페 강남점'), made);
    assert.deepEqual(drafted((await say(cafe, '강남점')).calls), [id.강남점]);

    const a = agent();
    const asked = responds().length;
    script(draftBy(() => '삼성'));
    r = await say(a, '삼성 3만원 끊어줘');
    assert.deepEqual([r.reply.text, r.reply.choices, r.reply.unknownName, responds().length - asked], ['그 이름이 든 거래처가 많아요. 상호를 조금 더 말씀해 주세요.', [], null, 1]);
    script(draftBy(() => '삼성 인쇄'), made);
    assert.deepEqual(drafted((await say(a, '삼성 있잖아, 인쇄하는 데')).calls), [id.삼성인쇄]);

    script(draftBy((b) => tok(nowLine(b), 'NAME')));
    r = await say(agent(), '일호유퉁 100원 끊어줘');
    assert.deepEqual([shownText(r.reply), new Set(r.reply.choices)], ['일호유통이 두 곳이에요. 어느 곳인가요?', new Set([id.일호1, id.일호2])]);
  });

  it('목록에 정말 없는 이름은 전처럼 모델이 되묻고, 새 거래처로 넣을 이름을 준다', async () => {
    let seen: ToolOutput | null = null;
    script((b) => fc('invoice_draft', { counterparty: tok(nowLine(b), 'NAME') ?? '바람상회', amount: null }), (b) => ((seen = lastOutput(b)), reply({ kind: 'ask', text: '처음 보는 거래처예요.', ask: 'counterparty' })));
    const r = await say(agent(), '바람상회에 끊어줘');
    assert.deepEqual([seen, r.reply.unknownName, r.reply.choices], [{ ref: null, status: 'unknown_counterparty', fields: null, needs: null, hint: CHAT_AGENT_HINT.unknown_counterparty }, '바람상회', undefined]);
  });
});

const COPY: PhoneCopy = {
  asOf: 0,
  profile: { id: 'p1', name: '다온상사', repName: '박다온', bizNo: bizNoText(syntheticBizNo(90)) },
  counterparties: CPS.map((c) => ({ id: c.key, name: c.name, bizNo: bizNoText(c.bizNo), item: '납품' })),
  issued: [],
  receivables: [],
};

function phone(script: (req: PhoneRespondRequest, n: number) => PhoneRespondResult) {
  const reqs: PhoneRespondRequest[] = [];
  let n = 0;
  let saved: string | null = null;
  const chat = new PhoneChat({
    model: { runToken: async (s) => `rt-${s}-0123456789abcdef`, respond: async (req) => (reqs.push(req), script(req, reqs.length)) },
    store: { load: async () => saved, save: async (d) => void (saved = d) },
    archive: { load: async () => null, save: async () => undefined },
    copy: () => COPY,
    openAmends: async () => [],
    now: () => Date.UTC(2026, 11, 18, 6, 0),
    newId: () => `01KA${String(++n).padStart(22, '0')}`,
    randomHex: () => (++n).toString(16).padStart(32, '0'),
  });
  return { chat, reqs };
}
const phoneCall = (n: number, args: object): PhoneRespondResult => ({
  status: 'completed',
  output: undefined,
  toolCalls: [{ callId: `call_${n}`, name: 'invoice_draft' as never, arguments: { vat: null, item: null, ...args } }],
  replay: [{ item: { type: 'function_call', call_id: `call_${n}`, name: 'invoice_draft', arguments: JSON.stringify(args) }, tag: n.toString(16).padStart(64, '0') }],
});
const phoneSay = (n: number, text: string): PhoneRespondResult => ({ status: 'completed', output: { kind: 'did', text, show: [], ask: null }, toolCalls: [], replay: [{ item: { type: 'message', content: [{ type: 'output_text', text: '' }] }, tag: n.toString(16).padStart(64, '0') }] });
const said = (req: PhoneRespondRequest) => req.text.split('\n').filter((l) => l.startsWith('사용자: ')).at(-1)!;
const phoneReply = (r: PhoneTurnResult) => (assert.equal(r.kind, 'reply', JSON.stringify(r)), r as Extract<PhoneTurnResult, { kind: 'reply' }>);

describe('대화가 거래처 목록의 이름을 찾는다(폰)', () => {
  it('같은 상호 두 곳은 사업자번호 칩으로 고르게 하고, 고른 칩 글로 그 거래처 카드를 만든다. "케이리뷰"는 법인 표기 없이도 찾는다', async () => {
    let name = '';
    let amt = '';
    const p = phone((req, n) => {
      if (req.replay.length) return phoneSay(n, '카드를 만들었어요.');
      name ||= tok(said(req), 'NAME')!;
      amt ||= tok(said(req), 'AMT')!;
      return phoneCall(n, { counterparty: /케이리뷰|\[NAME/.test(said(req)) ? tok(said(req), 'NAME') ?? name : name, amount: tok(said(req), 'AMT') ?? amt });
    });
    const first = phoneReply(await p.chat.send('일호유통에 100원 끊어줘'));
    assert.equal(p.reqs.length, 1);
    assert.equal(first.text, '일호유통이 두 곳이에요. 어느 곳인가요?');
    assert.deepEqual(first.ask?.chips.map((c) => c.label), [`일호유통 ${bizNoText(CPS[0]!.bizNo)}`, `일호유통 ${bizNoText(CPS[1]!.bizNo)}`]);
    assert.equal(first.unknown, undefined);
    const picked = phoneReply(await p.chat.send(first.ask!.chips[1]!.text));
    const card = picked.show.find((x) => x.type === 'card');
    assert.deepEqual(card?.type === 'card' && [card.draft.counterpartyId, card.draft.amount], ['일호2', 100]);
    const k = phoneReply(await p.chat.send('케이리뷰에 55만원 끊어줘'));
    const kCard = k.show.find((x) => x.type === 'card');
    assert.equal(kCard?.type === 'card' && kCard.draft.counterpartyId, '케이리뷰');
    const both = phone((req, n) => (req.replay.length ? phoneSay(n, '일호유통은 거래처 목록에 없어요.') : {
      ...phoneCall(n, {}),
      toolCalls: [...said(req).matchAll(/\[NAME_\d+\]/g)].map(([t], i) => ({ callId: `call_${n}_${i}`, name: 'invoice_draft' as never, arguments: { vat: null, item: null, counterparty: t, amount: tok(said(req), 'AMT') } })),
    }));
    const b = phoneReply(await both.chat.send('일호유통이랑 케이리뷰 둘 다 100원 끊어줘'));
    assert.deepEqual([b.text, b.ask?.chips.length, b.show.map((x) => x.type === 'card' && x.draft.counterpartyId)], ['일호유통이 두 곳이에요. 어느 곳인가요?', 2, ['케이리뷰']]);
    const out = p.reqs.map((r) => [r.text, ...r.replay.map((x) => ('output' in x ? x.output : JSON.stringify(x.item)))].join('\n')).join('\n');
    for (const raw of RAW) assert.ok(!out.includes(raw), `모델에 원값이 나갔다: ${raw}`);
  });
});
