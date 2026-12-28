import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { bizNoText, PhoneChat, type PhoneCopy, type PhoneRespondRequest, type PhoneRespondResult, type PhoneTurnResult } from '@sax/chat-core';
import { CounterpartyRepo, openDatabase, ProfileRepo, syntheticBizNo, type Db } from '@sax/db';
import { CHAT_AGENT_HINT, ChatAgent, gatewayChatAgentModel, type DomainCall, type StepParams, type StepResult, type ToolOutput } from '@sax/engine';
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

type FrameCards = NonNullable<StepParams['start']>['frame']['cards'];
async function say(a: ChatAgent, text: string, counterpartyId: string | null = null, cards: FrameCards = []) {
  let r: StepResult = await a.step({ start: { text, frame: { cards }, profileId, counterpartyId } });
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

  it('같은 상호 두 곳은 방금 쓴 곳이 있어도 이름만으로는 묻고, 단추로 고른 거래처와 말한 사업자번호는 모델이 무엇을 넘기든 그대로 카드의 거래처가 된다', async () => {
    const [no1, no2] = [bizNoText(CPS[0]!.bizNo), bizNoText(CPS[1]!.bizNo)];
    const open: FrameCards = [{ ref: 'd9', counterpartyId: id.일호1!, amount: true, won: 300, vat: 'separate', item: true, state: 'approval' }];
    const done = () => reply({ kind: 'did', text: '카드를 만들었어요.' });
    const ask = () => reply({ kind: 'ask', text: '얼마로 할까요?', ask: 'amount' });
    const toks = (t: string, k: string) => [...t.matchAll(new RegExp(`\\[${k}_\\d+\\]`, 'g'))].map((m) => m[0]);
    const picks: Array<[string, (b: Item) => string]> = [
      ['이름', (b) => toks(userText(b), 'NAME').at(-1)!],
      ['앞서 쓴 번호', (b) => toks(userText(b), 'BIZNO')[0] ?? toks(userText(b), 'NAME').at(-1)!],
      ['빈 값', () => ''],
    ];
    for (const [label, pick] of picks) {
      const draft = (b: Item) => toks(nowLine(b), 'AMT').flatMap((amount) => fc('invoice_draft', { counterparty: pick(b), amount }));
      const a = agent();
      script((b) => fc('invoice_draft', { counterparty: tok(nowLine(b), 'BIZNO'), amount: tok(nowLine(b), 'AMT') }), done);
      assert.deepEqual(drafted((await say(a, `일호유통 ${no1} 300원 계산서 끊어줘`)).calls), [id.일호1], label);

      script(draft);
      const byName = await say(a, '일호유통에 100원 계산서 끊어줘', null, open);
      assert.deepEqual([byName.calls, byName.reply.ask, new Set(byName.reply.choices)], [[], 'counterparty', new Set([id.일호1, id.일호2])], label);

      const b = agent();
      script((x) => fc('invoice_draft', { counterparty: tok(nowLine(x), 'BIZNO'), amount: tok(nowLine(x), 'AMT') }), done);
      await say(b, `일호유통 ${no1} 300원 계산서 끊어줘`);
      script(ask);
      await say(b, '일호유통에 세금계산서', id.일호2, open);
      script(draft, done);
      assert.deepEqual(drafted((await say(b, '100원', null, open)).calls), [id.일호2], label);

      const c = agent();
      script((x) => toks(nowLine(x), 'AMT').flatMap((amount) => fc('invoice_draft', { counterparty: label === '이름' ? tok(nowLine(x), 'NAME') : label === '빈 값' ? '' : `${tok(nowLine(x), 'NAME')} ${tok(nowLine(x), 'BIZNO')}`, amount })), done);
      const three = await say(c, `일호유통 ${no2} 계산서 세 장, 100원 200원 300원 부가세 별도로`);
      assert.deepEqual(drafted(three.calls), [id.일호2, id.일호2, id.일호2], label);
    }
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

describe('같은 상호 두 곳은 사장님이 고른 곳으로만 끊는다(PC)', () => {
  const [no1, no2] = [bizNoText(CPS[0]!.bizNo), bizNoText(CPS[1]!.bizNo)];
  const all = (b: Item, k: string) => [...userText(b).matchAll(new RegExp(`\\[${k}_\\d+\\]`, 'g'))].map((m) => m[0]);
  const done = () => reply({ kind: 'did', text: '카드를 만들었어요.' });
  const which = () => reply({ kind: 'ask', text: '어느 곳인가요?', ask: 'counterparty' });
  const passes: Record<string, (b: Item) => string> = {
    '가장 먼저 나온 번호': (b) => all(b, 'BIZNO')[0] ?? all(b, 'NAME').at(-1)!,
    '가장 나중에 나온 번호': (b) => all(b, 'BIZNO').at(-1) ?? all(b, 'NAME').at(-1)!,
    '앞의 이름': (b) => all(b, 'NAME')[0]!,
    '이름과 번호': (b) => [all(b, 'NAME')[0], all(b, 'BIZNO')[0]].filter(Boolean).join(' '),
    '빈 값': () => '',
  };
  const card = (ref: string, key: string): FrameCards[number] => ({ ref, counterpartyId: id[key]!, amount: true, won: 300, vat: 'separate', item: true, state: 'approval' });

  it('어느 곳인지 물은 뒤 고르지 않은 답이면 모델이 무엇을 넘기든 다시 묻고, 줄 차례로 고르면 그곳이다', async () => {
    for (const [how, pass] of Object.entries(passes)) for (const opened of [false, true]) {
      for (const text of ['응 끊어줘', '아무거나', '100원 맞아', '일호유통', '아까 그 곳', '거래처 목록에 있잖아']) {
        const a = agent();
        const cards = opened ? [card('d9', '일호1')] : [];
        const draft = (b: Item) => fc('invoice_draft', { counterparty: pass(b), amount: tok(nowLine(b), 'AMT') ?? all(b, 'AMT').at(-1) });
        script((b) => fc('invoice_draft', { counterparty: tok(nowLine(b), 'NAME'), amount: tok(nowLine(b), 'AMT') }));
        await say(a, '일호유통에 100원 계산서 끊어줘', null, cards);
        script(draft, which);
        const again = await say(a, text, null, cards);
        const label = `${how} | ${text} | ${opened ? '일호1 카드 열림' : '열린 카드 없음'}`;
        assert.deepEqual([again.calls, again.reply.ask, new Set(again.reply.choices)], [[], 'counterparty', new Set([id.일호1, id.일호2])], label);
        script(draft, done);
        assert.deepEqual(drafted((await say(a, '두 번째 거', null, cards)).calls), [again.reply.choices![1]], label);
      }
    }
  });

  it('이번 말의 사업자번호는 모델이 넘긴 앞의 번호보다 앞서고, 이름도 번호도 없는 말은 열린 카드의 곳이거나 묻는다', async () => {
    for (const [how, pass] of Object.entries(passes)) {
      const a = agent();
      const draft = (b: Item) => fc('invoice_draft', { counterparty: pass(b), amount: tok(nowLine(b), 'AMT') });
      const looked = async (no: string) => {
        script(() => reply({ text: '네, 알겠어요.' }));
        await say(a, `일호유통 ${no} 여기 요즘 거래 많지`);
      };
      await looked(no1);
      script(draft, done);
      assert.deepEqual(drafted((await say(a, `${no2}에 100원 계산서 끊어줘`)).calls), [id.일호2], how);
      await looked(no2);
      script(draft, done);
      const one = await say(a, '200원짜리 하나 더 끊어줘', null, [card('d9', '일호1')]);
      assert.deepEqual(drafted(one.calls), how === '빈 값' ? [] : [id.일호1], how);
      script(draft, which);
      const both = await say(a, '500원짜리 하나 더 끊어줘', null, [card('d9', '일호1'), card('d10', '일호2')]);
      assert.deepEqual([both.calls, both.reply.ask], [[], 'counterparty'], how);
    }
  });

  it('목록에 없는 거래처의 금액은 목록에 있는 거래처로 가지 않고, 이름 옆에 적은 모르는 사업자번호는 묻는다', async () => {
    const both = (b: Item) => [...fc('invoice_draft', { counterparty: all(b, 'NAME')[0], amount: all(b, 'AMT').at(-2) }), ...fc('invoice_draft', { counterparty: '', amount: all(b, 'AMT').at(-1) })];
    script(both, which);
    const mixed = await say(agent(), '다온상사 10만원, 새상사 20만원 끊어줘');
    assert.deepEqual(mixed.calls.map((c) => (c.tool === 'invoice_draft' ? [c.counterpartyId, c.amount] : c.tool)), [[id.다온, { value: 100_000 }]]);
    script((b) => fc('invoice_draft', { counterparty: '', amount: tok(nowLine(b), 'AMT') }), which);
    assert.deepEqual((await say(agent(), '다온상사 말고 새상사 20만원 끊어줘')).calls, []);
    script((b) => fc('invoice_draft', { counterparty: tok(nowLine(b), 'NAME'), amount: tok(nowLine(b), 'AMT') }), which);
    const stranger = await say(agent(), `다온상사 ${bizNoText(syntheticBizNo(777))} 10만원 끊어줘`);
    assert.deepEqual([stranger.calls, stranger.reply.ask], [[], 'counterparty']);
  });

  it('눌러 고른 거래처가 그사이 지워졌으면 이름이 비슷한 다른 곳으로 끊지 않고 묻는다', async () => {
    const repo = new CounterpartyRepo(db);
    const gone = repo.create({ name: '다온상사 2호점', bizNo: syntheticBizNo(778) });
    repo.delete(gone.id);
    script((b) => fc('invoice_draft', { counterparty: tok(nowLine(b), 'NAME') ?? '', amount: tok(nowLine(b), 'AMT') }), which);
    const r = await say(agent(), '다온상사 10만원 끊어줘', gone.id);
    assert.deepEqual([r.calls, r.reply.ask], [[], 'counterparty']);
  });
});

describe('흔한 낱말 "하나"와 띄어 말한 지점 이름, 앱이 셈하지 않는 금액', () => {
  const card = (n: string) => (b: Item) => fc('invoice_draft', { counterparty: n || tok(nowLine(b), 'NAME'), amount: tok(nowLine(b), 'AMT') });

  it('개수로 말한 "하나"는 거래처 "하나"가 아니고, 거래처로 부른 "하나"는 그 거래처다', async () => {
    const cps = new CounterpartyRepo(db);
    const hana = cps.create({ name: '하나', bizNo: syntheticBizNo(120) }).id;
    const law = cps.create({ name: '법무법인 하나', bizNo: syntheticBizNo(121) }).id;
    const names = async (text: string) => {
      script(() => reply({ kind: 'answer', text: '네.' }));
      await say(agent(), text);
      return [...nowLine(responds().at(-1)!.body as Item).matchAll(/\[NAME_\d+\]/g)].length;
    };
    for (const [text, n] of [['다온상사 하나만 끊어줘 100만원', 1], ['계산서 하나 끊어줘 100만원', 0], ['세금계산서 하나만 끊어줘', 0], ['100만원짜리 하나 끊어줘', 0], ['다온상사 하나 더 끊어줘', 1], ['다온상사랑 하나만 끊어줘 100만원', 2]] as const) assert.equal(await names(text), n, text);
    const did = () => reply({ kind: 'did', text: '카드를 만들었어요.' });
    for (const [text, want] of [['하나에 100만원 끊어줘', hana], ['계산서 하나에 100만원 끊어줘', hana], ['법무법인 하나만 끊어줘 100만원', law], ['법무법인 하나 더 끊어줘 100만원', law]] as const) {
      script(card(''), did);
      assert.deepEqual(drafted((await say(agent(), text)).calls), [want], text);
    }
  });

  it('"스마일 홍대"처럼 띄어 줄여 말한 이름은 그 낱말이 차례대로 든 거래처인지 묻는다', async () => {
    script(card('스마일 홍대'));
    const one = await say(agent(), '스마일 홍대 10만원 끊어줘');
    assert.deepEqual([one.calls, one.reply.ask, one.reply.choices], [[], 'counterparty', [id.홍대점]]);
    script(() => reply({ kind: 'ask', text: '스마일 홍대라는 거래처가 없어요. 어느 거래처인가요?', ask: 'counterparty' }));
    const told = await say(agent(), '스마일 홍대에 10만원 끊어줘');
    assert.deepEqual([told.reply.ask, told.reply.choices], ['counterparty', [id.홍대점]]);
    script(card('홍대 스마일'), () => reply({ kind: 'ask', text: '어느 거래처인가요?', ask: 'counterparty' }));
    assert.deepEqual((await say(agent(), '홍대 스마일 10만원 끊어줘')).calls, []);
  });

  it('금액 옆에 쓴 날짜(251205)는 모델에 금액으로 보내지 않는다', async () => {
    for (const [text, want] of [['다온상사 251205 300만원', '251205 [AMT_1]'], ['다온상사 300만원 261205로 끊어줘', '[AMT_1] 261205로 끊어줘'], ['다온상사 20251205에 300만원', '20251205에 [AMT_1]'], ['다온상사 251205원', '[AMT_1]'], ['다온상사 251205 끊어줘', '[AMT_1] 끊어줘']] as const) {
      let line = '';
      script((b) => ((line = nowLine(b)), reply({ kind: 'ask', text: '얼마로 할까요?', ask: 'amount' })));
      await say(agent(), text);
      assert.equal(line.replace(/_\d+\]/g, '_1]'), `사용자: [NAME_1] ${want}`, text);
    }
  });

  it('금액 옆의 날짜 모양 수도 무슨 수인지 부르는 말이 있거나 다른 수에 붙어 있으면 모델에 보내지 않는다. 금액을 부르면 금액이다', async () => {
    const line = async (text: string) => {
      let now = '';
      script((b) => ((now = nowLine(b)), reply({ kind: 'ask', text: '얼마로 할까요?', ask: 'amount' })));
      await say(agent(), text);
      return now;
    };
    for (const label of ['주민번호 앞자리', '생년월일', '계좌', '계좌번호', '사업자번호', '인증번호', '전화 뒤']) for (const day of ['251205', '20251205', '20051205']) {
      for (const text of [`${label} ${day} 300만원`, `다온상사 300만원 ${label} ${day}`]) assert.doesNotMatch(await line(text), new RegExp(day), text);
    }
    for (const text of ['다온상사 300만원 신한 110 251205', '다온상사 300만원 사업자 251205 1234', '다온상사 300만원 251205 1234', '20051205 300만원', '251205 주민번호 앞자리야 300만원', '주민번호 알려줄게! 251205 300만원', '대표자 김철수 251205 300만원', '010305 300만원', '251205생 300만원']) assert.doesNotMatch(await line(text), /(?<!\d)(?:\d{6}|\d{8})(?!\d)/, text);
    for (const [text, want] of [['공급가 251205 세액 25,120원', '공급가 [AMT_1] 세액 [AMT_1]'], ['다온상사 251205 세액 25,120원', '[NAME_1] [AMT_1] 세액 [AMT_1]'], ['다온상사 251205 25,120', '[NAME_1] [AMT_1] [AMT_1]'], ['300만원에서 251205로 고쳐줘', '[AMT_1]에서 [AMT_1]로 고쳐줘']] as const) assert.equal((await line(text)).replace(/_\d+\]/g, '_1]'), `사용자: ${want}`, text);
  });

  it('물건을 센 "짜리 4개"는 수량이 4인 계산서 한 장이고, 계산서를 센 말은 그 장 수다', async () => {
    const drafts = async (text: string, copies: number) => {
      script((b) => fc('invoice_draft', { counterparty: tok(nowLine(b), 'NAME'), amount: tok(nowLine(b), 'AMT'), copies }), () => reply({ kind: 'did', text: '카드를 만들었어요.' }));
      return (await say(agent(), text)).calls.map((c) => c.tool === 'invoice_draft' && [c.amount, c.quantity, c.unitPrice]);
    };
    const won = { value: 50_000 };
    for (const text of ['다온상사 5만원짜리 4개 계산서', '다온상사 5만원짜리 의자 4개 계산서 끊어줘', '다온상사 5만원짜리 네 개 계산서', '다온상사 5만원짜리 4개 끊어줘', '다온상사 5만원짜리 4개 한번 끊어줘']) assert.deepEqual(await drafts(text, 4), [[null, '4', won]], text);
    for (const text of ['다온상사 5만원짜리 계산서 4장', '다온상사 5만원짜리 계산서 4개', '다온상사 5만원짜리 4장 끊어줘', '다온상사 5만원짜리 4건 끊어줘', '다온상사 5만원짜리 네 번 끊어줘', '다온상사 5만원 네 장 끊어줘']) assert.deepEqual(await drafts(text, 4), Array(4).fill([won, undefined, undefined]), text);
  });

  it('모델이 셈한 금액은 오류로 끝내지 않고 얼마인지 묻는다', async () => {
    for (const made of ['650000', '600,000원', (t: string) => `${t}+600000`, (t: string) => `{r1.total} + ${t}`]) {
      script((b) => fc('invoice_draft', { counterparty: tok(nowLine(b), 'NAME'), amount: typeof made === 'string' ? made : made(tok(nowLine(b), 'AMT')!) }), () => reply({ kind: 'ask', text: '얼마로 할까요?', ask: 'amount' }));
      const r = await say(agent(), '다온상사 지난번 금액에 5만원 더해서 계산서');
      assert.ok(r.calls.every((c) => c.tool === 'invoice_draft' && c.amount === null && !c.unitPrice), String(made));
      assert.equal(r.reply.ask, 'amount', String(made));
    }
  });

  it('"짜리"와 물건 수를 함께 말하면 모델이 수를 빠뜨려도 단가와 수량으로 넣고, 수를 하나로 읽지 못하면 묻는다', async () => {
    const drafts = async (text: string, extra: Record<string, unknown> = {}) => {
      script((b) => fc('invoice_draft', { counterparty: tok(nowLine(b), 'NAME'), amount: tok(nowLine(b), 'AMT'), ...extra }), () => reply({ kind: 'did', text: '카드를 만들었어요.' }));
      const r = await say(agent(), text);
      return { cards: r.calls.map((c) => c.tool === 'invoice_draft' && [c.amount?.value, c.quantity, c.unitPrice?.value]), ask: r.reply.ask };
    };
    for (const [text, n, unit] of [
      ['다온상사 3만원짜리 볼펜 10자루 끊어줘', '10', 30_000],
      ['다온상사 만5천원짜리 의자 12개 계산서', '12', 15_000],
      ['다온상사 의자 4개 5만원짜리로', '4', 50_000],
      ['다온상사 3만원짜리 검정 볼펜 스무 자루 계산서 한 장', '20', 30_000],
      ['3만원짜리 볼펜 다온상사에 10자루', '10', 30_000],
    ] as const) assert.deepEqual((await drafts(text)).cards, [[undefined, n, unit]], text);
    for (const [item, quantity, want] of [['볼펜 10자루', null, '볼펜'], ['볼펜 10자루', '10', '볼펜'], ['볼펜(10자루)', null, '볼펜'], ['10자루 볼펜', null, '볼펜'], ['볼펜 5색', null, '볼펜 5색']] as const) {
      script((b) => fc('invoice_draft', { counterparty: tok(nowLine(b), 'NAME'), amount: quantity ? null : tok(nowLine(b), 'AMT'), quantity, unit_price: quantity ? tok(nowLine(b), 'AMT') : null, item }), () => reply({ kind: 'did', text: '카드를 만들었어요.' }));
      const c = (await say(agent(), '다온상사 3만원짜리 볼펜 10자루 끊어줘')).calls[0]!;
      assert.deepEqual(c.tool === 'invoice_draft' && [c.quantity, c.item], ['10', want], item);
    }
    for (const text of ['다온상사 3만원짜리 볼펜이랑 의자 10개', '다온상사 3만원짜리 볼펜 x10', '다온상사 월 5만원짜리 3개월치', '다온상사 3만원짜리 볼펜 10자루랑 5만원짜리 의자 2개']) {
      const r = await drafts(text);
      assert.ok(r.cards.every((c) => c && c[0] === undefined && c[2] === undefined), `${text} ${JSON.stringify(r)}`);
    }
    assert.ok((await drafts('다온상사 3만원짜리 볼펜 10자루 계산서 2장', { copies: 2 })).cards.every((c) => c && c[0] === undefined));
    script((b) => fc('invoice_again', { counterparty: tok(nowLine(b), 'NAME') }), () => reply({ kind: 'did', text: '카드를 만들었어요.' }));
    const again = (await say(agent(), '다온상사 지난번처럼 5만원짜리 의자 4개 끊어줘')).calls[0]!;
    assert.deepEqual(again.tool === 'invoice_draft' && [again.amount, again.quantity, again.unitPrice], [null, '4', { value: 50_000 }]);
    const a = agent();
    script((b) => fc('invoice_draft', { counterparty: tok(nowLine(b), 'NAME'), amount: tok(nowLine(b), 'AMT') }), () => reply({ kind: 'did', text: '카드를 만들었어요.' }));
    await say(a, '다온상사 10만원 끊어줘');
    script((b) => fc('draft_edit', { draft: 'd1', amount: tok(nowLine(b), 'AMT'), vat: null, item: null, date_month_offset: null, date_day: null, quantity: null, unit_price: null }), () => reply({ kind: 'did', text: '고쳤어요.' }));
    const edit = (await say(a, '5만원짜리 4개로 바꿔줘')).calls[0]!;
    assert.deepEqual(edit.tool === 'draft_edit' && [edit.amount, edit.quantity, edit.unitPrice], [null, '4', { value: 50_000 }]);
    for (const more of ['5만원짜리 4개 더 넣어줘', '5만원짜리 의자 4개 추가', '5만원짜리 4개 빼줘']) {
      const b = agent();
      script((x) => fc('invoice_draft', { counterparty: tok(nowLine(x), 'NAME'), amount: tok(nowLine(x), 'AMT') }), () => reply({ kind: 'did', text: '카드를 만들었어요.' }));
      await say(b, '다온상사 10만원 끊어줘');
      script((x) => fc('draft_edit', { draft: 'd1', amount: tok(nowLine(x), 'AMT'), vat: null, item: null, date_month_offset: null, date_day: null, quantity: null, unit_price: null }), () => reply({ kind: 'ask', text: '얼마로 할까요?', ask: 'amount' }));
      assert.deepEqual((await say(b, more)).calls, [], more);
    }
    for (const text of ['다온상사 의자 4개 5만원씩 케이리뷰 책상 2개 3만원씩 끊어줘', '다온상사 의자 4개 개당 5만원, 케이리뷰 책상 2개 개당 3만원']) {
      script((b) => [...nowLine(b).matchAll(/(\[NAME_\d+\])[^[]*(\[AMT_\d+\])/g)].flatMap((m) => fc('invoice_draft', { counterparty: m[1], amount: m[2] })), () => reply({ kind: 'did', text: '카드를 만들었어요.' }));
      assert.deepEqual((await say(agent(), text)).calls.map((c) => c.tool === 'invoice_draft' && [c.amount?.value, c.quantity, c.unitPrice?.value]), [[undefined, '4', 50_000], [undefined, '2', 30_000]], text);
    }
    script((b) => (nowLine(b).match(/\[NAME_\d+\]/g) ?? []).flatMap((n) => fc('invoice_draft', { counterparty: n, amount: tok(nowLine(b), 'AMT') })), () => reply({ kind: 'did', text: '카드를 만들었어요.' }));
    assert.deepEqual((await say(agent(), '다온상사랑 케이리뷰 각각 10만원씩 끊어줘')).calls.map((c) => c.tool === 'invoice_draft' && [c.amount?.value, c.quantity]), [[100_000, undefined], [100_000, undefined]]);
    assert.deepEqual((await drafts('다온상사 5만원짜리 의자 하나')).cards, [[50_000, undefined, undefined]]);
    assert.deepEqual((await drafts('다온상사 12월 5일에 5만원짜리 의자')).cards, [[50_000, undefined, undefined]]);
  });

  it('물건 이름에 든 수는 센 수로 보지 않고, "총"이라고 한 금액은 합계로 넣는다. 센 수가 둘이면 묻는다', async () => {
    const draft = async (text: string, args: (amt: string) => Record<string, unknown>) => {
      script((b) => fc('invoice_draft', { counterparty: tok(nowLine(b), 'NAME'), ...args(tok(nowLine(b), 'AMT')!) }), () => reply({ kind: 'did', text: '카드를 만들었어요.' }));
      return (await say(agent(), text)).calls.map((c) => c.tool === 'invoice_draft' && [c.amount?.value, c.quantity, c.unitPrice?.value]);
    };
    const only = (amount: string) => ({ amount });
    assert.deepEqual(await draft('다온상사 3만원짜리 볼펜 5색 끊어줘', only), [[30_000, undefined, undefined]]);
    for (const text of ['다온상사 3만원짜리 볼펜 5색 10자루 끊어줘', '다온상사 3만원짜리 10인치 패널 10개', '다온상사 3만원짜리 A4 용지 10박스', '다온상사 3만원짜리 커피 10봉', '다온상사 3만원짜리 생수 2L 10병']) assert.deepEqual(await draft(text, only), [[undefined, '10', 30_000]], text);
    for (const text of ['다온상사 3만원짜리 쌀 20kg 3포', '다온상사 3만원짜리 볼펜 2박스 10자루', '다온상사 3만원짜리 볼펜 5가지', '다온상사 1만원짜리 커피 1kg 5봉', '다온상사 1만원짜리 커피 5뭉치', '다온상사 1만원짜리 커피 다섯 뭉치']) assert.ok((await draft(text, only)).every((c) => c && c[0] === undefined && c[2] === undefined), text);
    for (const args of [(amount: string) => ({ amount, quantity: '4' }), (unit: string) => ({ amount: null, unit_price: unit, quantity: '4' }), (amount: string) => ({ amount, unit_price: '50000', quantity: '4' })]) assert.deepEqual(await draft('다온상사 의자 4개 총 20만원', args), [[200_000, undefined, undefined]]);
  });

  it('물건을 세는 말이 붙은 수가 하나일 때만 곱한다. 넓이·무게·횟수·묶음은 말한 금액 그대로거나 묻고, "씩·개당·단가"는 하나의 값이다', async () => {
    const draft = async (text: string, args: (amt: string) => Record<string, unknown>) => {
      script((b) => fc('invoice_draft', { counterparty: tok(nowLine(b), 'NAME'), ...args(tok(nowLine(b), 'AMT')!) }), () => reply({ kind: 'did', text: '카드를 만들었어요.' }));
      return (await say(agent(), text)).calls.flatMap((c) => (c.tool === 'invoice_draft' && (c.amount || c.unitPrice) ? [[c.amount?.value, c.quantity, c.unitPrice?.value]] : []));
    };
    const filled = (n: string) => [(amount: string) => ({ amount, quantity: n }), (unit: string) => ({ amount: null, unit_price: unit, quantity: n })];
    for (const [text, n] of [['24평 도배', '24'], ['도배 24평', '24'], ['전선 100m', '100'], ['3톤 트럭', '3'], ['4인용 소파', '4'], ['사무실 2층 공사', '2']] as const) {
      assert.deepEqual(await draft(`다온상사 300만원짜리 ${text}`, (amount) => ({ amount })), [[3_000_000, undefined, undefined]], text);
      for (const args of filled(n)) assert.deepEqual(await draft(`다온상사 300만원짜리 ${text}`, args), [], text);
    }
    for (const [text, n] of [['명함 200매', '200'], ['PT 10회', '10'], ['방 3개 도배', '3'], ['볼펜 12자루 세트', '12'], ['쌀 20kg 3포', '3'], ['쌀 10키로 3포', '3'], ['라면 40개입 3박스', '3'], ['의자 4개 아니 5개', '5'], ['의자 네다섯 개', '4'], ['전단지 1000장', '1000']] as const) for (const args of [(amount: string) => ({ amount }), ...filled(n)]) assert.deepEqual(await draft(`다온상사 5만원짜리 ${text}`, args), [], text);
    for (const text of ['다온상사 의자 4개 5만원씩', '다온상사 의자 4개 개당 5만원', '다온상사 의자 4개 단가 5만원', '다온상사 의자 4개 각 5만원', '다온상사 5만원짜리 의자 4개 12월 5일자로']) assert.deepEqual(await draft(text, (amount) => ({ amount })), [[undefined, '4', 50_000]], text);
  });

  it('모델이 준 수량은 사장님이 센 말이 있을 때만 곱한다. "볼펜 1205 300만원"은 300만원 한 장이다', async () => {
    const draft = async (text: string, args: (amt: string) => Record<string, unknown>) => {
      script((b) => fc('invoice_draft', { counterparty: tok(nowLine(b), 'NAME'), ...args(tok(nowLine(b).replace(/\[AMT_\d+\] ?개/g, ''), 'AMT')!) }), () => reply({ kind: 'did', text: '카드를 만들었어요.' }));
      return (await say(agent(), text)).calls.flatMap((c) => (c.tool === 'invoice_draft' && (c.amount || c.unitPrice) ? [[c.amount?.value, c.quantity, c.unitPrice?.value]] : []));
    };
    const filled = (n: string) => [(amount: string) => ({ amount, quantity: n }), (unit: string) => ({ amount: null, unit_price: unit, quantity: n }), (t: string) => ({ amount: t, unit_price: t, quantity: n })];
    for (const [text, n] of [['볼펜 1205 300만원', '1205'], ['1205 볼펜 300만원', '1205'], ['1205호 청소 300만원', '1205'], ['전단지 5장 총 300만원', '5'], ['교육 5시간 다 해서 300만원', '5'], ['볼펜 1205개 300만원', '1205'], ['의자 4개 300만원', '4'], ['의자 네 개 300만원 끊어줘', '4'], ['총 의자 4개 300만원', '4'], ['사무실 10평 300만원', '10']] as const) {
      for (const args of filled(n)) assert.deepEqual(await draft(`다온상사 ${text}`, args), [[3_000_000, undefined, undefined]], text);
    }
    for (const [text, n] of [['볼펜 1205 3만원씩', '1205'], ['볼펜 1205 개당 3만원', '1205'], ['볼펜 1205 3만원짜리', '1205'], ['볼펜 10자루 3만원씩', '1205'], ['시간당 3만원 1205', '1205'], ['월 3만원', '3']] as const) for (const args of filled(n)) assert.deepEqual(await draft(`다온상사 ${text}`, args), [], text);
    const unit = (n: string) => (t: string) => ({ amount: null, unit_price: t, quantity: n });
    for (const [text, n] of [['볼펜 1205개 개당 3만원', '1205'], ['볼펜 1,205개 3만원씩', '1205'], ['볼펜 네 자루 3만원씩', '4'], ['볼펜10개 3만원씩', '10'], ['원두 10kg kg당 3만원', '10'], ['교육 10시간 시간당 3만원', '10'], ['명함 100장 장당 3만원', '100'], ['볼펜 수량 10 단가 3만원', '10'], ['시급 3만원 10시간', '10'], ['볼펜 10개 한 개에 3만원', '10'], ['볼펜 3만원 x 10', '10'], ['볼펜 3만원 곱하기 10', '10'], ['교육 5시간 한 번에 3만원', '5'], ['식사 5명 한 사람에 3만원', '5'], ['강아지 5마리 마리당 3만원', '5'], ['임대료 두 달치 월 3만원', '2'], ['청소 사흘 일당 3만원', '3']] as const) assert.deepEqual(await draft(`다온상사 ${text}`, unit(n)), [[undefined, n, 30_000]], text);
    for (const [text, n] of [['전단지 5장 장에 300만원', '5'], ['볼펜 1000개 500원', '1000'], ['식권 100장 8천원', '100'], ['알바 5시간 1만원', '5'], ['임대료 3개월 50만원', '3'], ['과외 8회 5만원', '8'], ['수리 3건 5만원', '3'], ['직원 5명 5만원', '5'], ['300만원 의자 4개', '4'], ['3번 의자 300만원', '3'], ['4개 식당 300만원', '4'], ['피자 5조각 300만원', '5']] as const) assert.deepEqual(await draft(`다온상사 ${text}`, unit(n)), [], text);
    const a = agent();
    script((b) => fc('invoice_draft', { counterparty: tok(nowLine(b), 'NAME'), amount: null, unit_price: tok(nowLine(b), 'AMT'), quantity: '4' }), () => reply({ kind: 'ask', text: '얼마로 할까요?', ask: 'amount' }));
    assert.equal((await say(a, '다온상사 20만원 의자 4개')).reply.ask, 'amount');
    script((b) => fc('invoice_draft', { counterparty: userText(b).match(/\[NAME_\d+\]/)![0], amount: null, unit_price: tok(nowLine(b), 'AMT'), quantity: '4' }), () => reply({ kind: 'did', text: '카드를 만들었어요.' }));
    assert.deepEqual((await say(a, '20만원')).calls.map((c) => c.tool === 'invoice_draft' && [c.amount, c.quantity, c.unitPrice]), [[{ value: 200_000 }, undefined, undefined]]);
    const b = agent();
    for (const [text, want] of [['다온상사 의자 4개 20만원', 200_000], ['80만원', 800_000]] as const) {
      script((x) => fc('invoice_draft', { counterparty: userText(x).match(/\[NAME_\d+\]/)![0], amount: null, unit_price: tok(nowLine(x), 'AMT'), quantity: '4' }), () => reply({ kind: 'did', text: '카드를 만들었어요.' }));
      assert.deepEqual((await say(b, text)).calls.map((c) => (c.tool === 'invoice_draft' || c.tool === 'draft_edit') && [c.amount, c.quantity, c.unitPrice]), [[{ value: want }, undefined, undefined]], text);
    }
  });

  it('있는 금액에 더하고 빼라는 말에 모델이 틀린 모양으로 답하면 얼마인지 묻고, 다음 말의 금액으로 만든다', async () => {
    const wrong: Array<(b: Item) => unknown> = [
      (b) => fc('invoice_draft', { counterparty: tok(nowLine(b), 'NAME'), amount: '{r1.last.total+50000}' }),
      (b) => fc('invoice_draft', { counterparty: tok(nowLine(b), 'NAME'), amount: '[AMT_9]' }),
      (b) => fc('invoice_draft', { counterparty: tok(nowLine(b), 'NAME'), amount: '{r9.last.total}' }),
      () => reply({ kind: 'did', text: '[AMT_9]으로 만들었어요.' }),
    ];
    for (const text of ['다온상사 지난번 금액에 5만원 더해서 계산서', '다온상사 지난달 금액에서 5만원 빼고 새로 끊어줘']) {
      for (const [i, bad] of wrong.entries()) {
        const a = agent();
        script(bad as never, () => reply({ kind: 'ask', text: '얼마로 할까요?', ask: 'amount' }));
        const r = await say(a, text);
        assert.equal(r.reply.ask, 'amount', `${text} ${i}`);
        assert.ok(r.calls.every((c) => c.tool === 'invoice_draft' && c.amount === null), `${text} ${i}`);
        script((b) => fc('invoice_draft', { counterparty: tok(userText(b), 'NAME'), amount: tok(nowLine(b), 'AMT') }), () => reply({ kind: 'did', text: '카드를 만들었어요.' }));
        const next = await say(a, '65만원');
        assert.ok(next.calls.length === 1 && JSON.stringify(next.calls).includes('"value":650000'), `${text} ${i} ${JSON.stringify(next)}`);
      }
    }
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

  it('폰도 같은 상호는 방금 쓴 곳이 있어도 이름만으로는 묻고, 화면에서 고른 거래처는 그대로 카드의 거래처가 된다', async () => {
    const p = phone((req, n) => {
      if (req.replay.length) return phoneSay(n, '카드를 만들었어요.');
      const amount = tok(said(req), 'AMT');
      if (!amount) return { ...phoneSay(n, ''), output: { kind: 'ask', text: '얼마로 할까요?', show: [], ask: 'amount' } };
      return phoneCall(n, { counterparty: tok(said(req), 'BIZNO') ?? tok(req.text, 'NAME'), amount });
    });
    const cardOf = (r: PhoneTurnResult) => phoneReply(r).show.flatMap((x) => (x.type === 'card' ? [[x.draft.counterpartyId, x.draft.amount]] : []));
    assert.deepEqual(cardOf(await p.chat.send(`일호유통 ${bizNoText(CPS[0]!.bizNo)} 300원 계산서 끊어줘`)), [['일호1', 300]]);
    const byName = phoneReply(await p.chat.send('일호유통에 100원 계산서 끊어줘'));
    assert.deepEqual([byName.show.length, byName.ask?.chips.map((c) => c.counterpartyId)], [0, ['일호1', '일호2']]);
    await p.chat.send('일호유통에 세금계산서', null, '일호2');
    assert.deepEqual(cardOf(await p.chat.send('100원')), [['일호2', 100]]);
  });

  it('폰도 어느 곳인지 물은 뒤 고르지 않은 답에는 카드를 만들지 않고, 이번 말의 사업자번호는 모델이 넘긴 앞의 번호보다 앞선다', async () => {
    const [no1, no2] = [bizNoText(CPS[0]!.bizNo), bizNoText(CPS[1]!.bizNo)];
    const cardOf = (r: PhoneTurnResult) => phoneReply(r).show.flatMap((x) => (x.type === 'card' ? [[x.draft.counterpartyId, x.draft.amount]] : []));
    const old = (which: 0 | -1) => phone((req, n) => {
      if (req.replay.length) return phoneSay(n, '카드를 만들었어요.');
      const all = (k: string) => [...req.text.matchAll(new RegExp(`\\[${k}_\\d+\\]`, 'g'))].map((m) => m[0]);
      return phoneCall(n, { counterparty: all('BIZNO').at(which) ?? all('NAME').at(-1), amount: tok(said(req), 'AMT') ?? all('AMT').at(-1) });
    });
    for (const which of [0, -1] as const) {
      for (const text of ['응 끊어줘', '아무거나', '일호유통', '거래처 목록에 있잖아']) {
        const p = old(which);
        assert.deepEqual(cardOf(await p.chat.send('일호유통에 100원 계산서 끊어줘')), []);
        const r = phoneReply(await p.chat.send(text));
        assert.deepEqual([r.show.length, r.ask?.chips.map((c) => c.counterpartyId)], [0, ['일호1', '일호2']], `${which} ${text}`);
        assert.deepEqual(cardOf(await p.chat.send('두 번째 거')), [['일호2', 100]], `${which} ${text}`);
      }
    }
    const p = old(0);
    assert.deepEqual(cardOf(await p.chat.send(`일호유통 ${no1} 300원 계산서 끊어줘`)), [['일호1', 300]]);
    assert.deepEqual(cardOf(await p.chat.send(`${no2}에 100원 계산서 끊어줘`)), [['일호2', 100]]);
  });

  it('폰도 모델이 셈한 금액으로 카드를 채우지 않고, 띄어 줄여 말한 이름은 그 거래처인지 묻는다', async () => {
    const p = phone((req, n) => (req.replay.length ? phoneSay(n, '카드를 만들었어요.') : phoneCall(n, { counterparty: tok(said(req), 'NAME') ?? '스마일 홍대', amount: tok(said(req), 'NAME') ? '650000' : tok(said(req), 'AMT') })));
    const sum = phoneReply(await p.chat.send('다온상사 지난번 금액에 5만원 더해서 계산서'));
    assert.ok(!sum.show.some((x) => x.type === 'card' && x.draft.amount !== null), JSON.stringify(sum));
    const branch = phoneReply(await p.chat.send('스마일 홍대 10만원 끊어줘'));
    assert.deepEqual(branch.ask?.chips.map((c) => c.label), [`스마일카페 홍대점 ${bizNoText(CPS[8]!.bizNo)}`]);
  });

  it('폰은 물건 값에 수를 붙여 말하면 한 개 값으로 채우지 않고, 더하고 빼라는 말에 틀린 모양으로 답해도 얼마인지 묻는다', async () => {
    const drop = phone((req, n) => (req.replay.length ? phoneSay(n, '카드를 만들었어요.') : phoneCall(n, { counterparty: tok(said(req), 'NAME'), amount: tok(said(req), 'AMT') })));
    for (const text of ['다온상사 3만원짜리 볼펜 10자루 끊어줘', '다온상사 의자 4개 5만원짜리로']) {
      const r = phoneReply(await drop.chat.send(text));
      assert.ok(!r.show.some((x) => x.type === 'card' && x.draft.amount !== null), text);
    }
    const bad = phone((req, n) => phoneSay(n, '[AMT_9]으로 만들었어요.'));
    assert.equal(phoneReply(await bad.chat.send('다온상사 지난번 금액에 5만원 더해서 계산서')).ask?.kind, 'amount');
  });
});
