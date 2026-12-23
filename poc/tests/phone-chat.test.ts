import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  cancelAnswer,
  saidInvoiceDay,
  PHONE_CONTEXT_MAX_TOKENS,
  PHONE_NUMBER_TEXT,
  PHONE_FALLBACK_TEXT,
  PHONE_ASK_TEXT,
  PHONE_PREFIX_EST_TOKENS,
  PHONE_TURNS_MAX,
  PhoneChat,
  PhoneChatError,
  estimateTokens,
  rebind,
  capture,
  type ChatMessage,
  amendCardUpdate,
  type PhoneAmend,
  type PhoneChatPorts,
  type PhoneCopy,
  type PhoneModel,
  type PhoneRespondRequest,
  type PhoneRespondResult,
  type PhoneTurnResult,
} from '@sax/chat-core';
import { parseRespond } from '../packages/chat-core/src/phone-gateway.ts';
import { CHAT_SCOPE_IDLE_MS, Redactor, nextChatDayAt, wasMinted } from '@sax/redaction';

const T0 = Date.UTC(2026, 10, 16, 3, 0);
const ULID = (n: number) => `01KA${String(n).padStart(22, '0')}`;

const COPY: PhoneCopy = {
  asOf: T0 - 3600_000,
  profile: { id: 'p1', name: '율무상회', repName: '김율무', bizNo: '123-45-67890' },
  counterparties: [
    { id: 'c1', name: '한빛전자', repName: '박한빛', email: 'tax@hanbit.example', bizNo: '220-81-62517', item: '컨설팅' },
    { id: 'c2', name: '서울상사', email: 'acct@seoul.example', bizNo: '105-86-00011', item: null },
    { id: 'c3', name: 'A상사', item: '자문' },
  ],
  issued: [
    { counterpartyId: 'c1', counterparty: '한빛전자', date: '2026-10-15', total: 605000, approvalNo: '20261015-41000000-00000001' },
    { counterpartyId: 'c1', counterparty: '한빛전자', date: '2026-11-03', total: 1100000, approvalNo: null },
    { counterpartyId: 'c2', counterparty: '서울상사', date: '2026-09-30', total: 330000 },
  ],
  receivables: [{ counterpartyId: 'c1', counterparty: '한빛전자', date: '2026-11-03', total: 1100000 }],
};

const RAW = ['한빛전자', '박한빛', '서울상사', 'A상사', '율무상회', '김율무', '220-81-62517', '123-45-67890', 'hanbit', '605,000', '1,100,000', '605000', '1100000', '550000', '55만', '2026-10-15', '20261015'];

type Script = (req: PhoneRespondRequest, n: number) => PhoneRespondResult;
const tag = (n: number) => n.toString(16).padStart(64, '0');
const call = (n: number, name: string, args: object): PhoneRespondResult => ({
  status: 'completed',
  output: undefined,
  toolCalls: [{ callId: `call_${n}`, name: name as never, arguments: args as Record<string, unknown> }],
  replay: [{ item: { type: 'function_call', call_id: `call_${n}`, name, arguments: JSON.stringify(args) }, tag: tag(n) }],
});
const say = (n: number, kind: string, text: string, show: string[] = [], ask: string | null = null): PhoneRespondResult => ({
  status: 'completed',
  output: { kind, text, show, ask },
  toolCalls: [],
  replay: [{ item: { type: 'message', content: [{ type: 'output_text', text: '' }] }, tag: tag(n) }],
});

function rig(o: { copy?: PhoneCopy | null; script?: Script; stored?: string | null } = {}) {
  let now = T0;
  let id = 0;
  let hex = 0;
  let saved: string | null = o.stored ?? null;
  let script: Script = o.script ?? ((_r, n) => say(n, 'smalltalk', '네, 말씀하세요.'));
  let copy = o.copy === undefined ? COPY : o.copy;
  const amends: PhoneAmend[] = [];
  const reqs: PhoneRespondRequest[] = [];
  const sessions: string[] = [];
  const model: PhoneModel = {
    runToken: async (chatSessionId) => {
      sessions.push(chatSessionId);
      return `rt-${chatSessionId}-0123456789abcdef`;
    },
    respond: async (req) => {
      reqs.push(req);
      return script(req, reqs.length);
    },
  };
  const ports: PhoneChatPorts = {
    model,
    store: { load: async () => saved, save: async (d) => void (saved = d) }, archive: { load: async () => null, save: async () => undefined },
    copy: () => copy,
    openAmends: async () => amends,
    now: () => now,
    newId: () => ULID(++id),
    randomHex: () => (++hex).toString(16).padStart(32, '0'),
  };
  const chat = new PhoneChat(ports);
  return {
    chat,
    amends,
    ports,
    reqs,
    sessions,
    saved: () => saved,
    setScript: (s: Script) => void (script = s),
    setCopy: (c: PhoneCopy | null) => void (copy = c),
    tick: (ms: number) => void (now += ms),
    now: () => now,
  };
}

const reply = (r: PhoneTurnResult) => {
  assert.equal(r.kind, 'reply', JSON.stringify(r));
  return r as Extract<PhoneTurnResult, { kind: 'reply' }>;
};
function assertNoRaw(reqs: readonly PhoneRespondRequest[], extra: readonly string[] = []) {
  for (const r of reqs) {
    const sent = [r.text, ...r.replay.map((x) => ('output' in x ? x.output : JSON.stringify(x.item)))].join('\n');
    for (const raw of [...RAW, ...extra]) assert.ok(!sent.includes(raw), `모델에 원값이 나갔다: ${raw}\n${sent}`);
    assert.ok(wasMinted(r.text), '마스킹 계층이 만든 글이다');
  }
}

describe('폰 대화: 못 읽는 금액과 긴 상호', () => {
  it('금액을 못 읽는 말("육십")이면 앞에 나온 금액으로 카드를 만들지 않고, 띄어 쓴 "한빛전자 인쇄에"는 그 거래처인지 묻는다', async () => {
    const drafted = async (...texts: string[]) => {
      const t = rig({ script: (r, n) => (r.replay.length ? say(n, 'ask', '얼마로 할까요?', [], 'amount') : call(n, 'invoice_draft', { counterparty: '[NAME_1]', amount: '[AMT_1]', vat: null, item: '인쇄' })) });
      let last = { text: '', cards: 0 };
      for (const text of texts) {
        const r = reply(await t.chat.send(text));
        last = { text: r.text, cards: r.show.length };
      }
      return last;
    };
    assert.equal((await drafted('한빛전자에 55만원 인쇄비 끊어줘')).cards, 1);
    assert.deepEqual(await drafted('한빛전자에 55만원 인쇄비 끊어줘', '한빛전자 육십으로 하나 끊어줘'), { text: '얼마로 할까요?', cards: 0 });
    const t = rig({ script: (r, n) => (r.replay.length ? say(n, 'ask', '얼마로 할까요?', [], 'amount') : call(n, 'invoice_draft', { counterparty: '[NAME_1]', amount: '육십', vat: null, item: '인쇄' })) });
    assert.equal(reply(await t.chat.send('한빛전자 육십으로 하나 끊어줘')).text, '얼마로 할까요?');
    assert.deepEqual(await drafted('한빛전자 인쇄에 55만원 끊어줘'), { text: '혹시 이 거래처인가요?', cards: 0 });
  });
});

describe('폰 대화: 앞 차례에서 말한 상호', () => {
  const amt = (r: PhoneRespondRequest) => r.text.match(/\[AMT_\d+\]/g)?.at(-1) ?? null;
  const drafting: Script = (r, n) => (r.replay.length ? say(n, 'ask', '얼마로 할까요?', [], 'amount') : call(n, 'invoice_draft', { counterparty: '[NAME_1]', amount: amt(r), vat: null, item: null }));
  const talk = async (t: ReturnType<typeof rig>, ...texts: string[]) => {
    const seen = [];
    for (const text of texts) {
      const r = reply(await t.chat.send(text));
      seen.push([r.text, r.ask?.chips.map((c) => c.text) ?? null, r.show.map((x) => (x.type === 'card' ? [x.draft.counterpartyId, x.draft.amount] : x.type === 'table' ? x.table : x.type))]);
    }
    return seen;
  };
  const CHIP = '한빛전자 220-81-62517';
  const WHO = ['혹시 이 거래처인가요?', [CHIP], []];

  it('"한빛전자인쇄에 계산서" 다음에 금액만 말해도 그 거래처인지 묻고, "응"이나 칩으로 골라야 카드를 만든다', async () => {
    for (const pick of ['응', CHIP]) {
      const t = rig({ script: drafting });
      assert.deepEqual(await talk(t, '한빛전자인쇄에 계산서', '22만원'), [WHO, WHO]);
      assert.deepEqual((await talk(t, pick)).at(-1)![2], [['c1', 220000]], pick);
      assert.deepEqual((await talk(t, '하나 더 33만원')).at(-1)![2], [['c1', 330000]], '고른 뒤에는 다시 묻지 않는다');
      assert.equal((await t.chat.messages()).some((m) => m.text.includes('고른 거래처')), false);
      assertNoRaw(t.reqs);
    }
  });

  it('마다하면 그 거래처로 만들지도 다시 묻지도 않고, 그 상호를 다른 말 없이 다시 부르면 만든다', async () => {
    const t = rig({ script: drafting });
    const seen = await talk(t, '한빛전자인쇄에 계산서', '아뇨', '22만원', '한빛전자에 22만원 끊어줘');
    assert.deepEqual([seen[0], seen[2]![0], seen[2]![2], seen[3]![2]], [WHO, '얼마로 할까요?', [], [['c1', 220000]]]);
  });

  it('하나만 보였는데 마다하지 않고 조회를 이으면 그 거래처로 답하고, 모델이 거래처를 또 물으면 칩을 다시 보인다', async () => {
    const t = rig({ script: drafting });
    await talk(t, '한빛전자인쇄에 계산서');
    t.setScript((_r, n) => say(n, 'ask', '어느 거래처인가요?', [], 'counterparty'));
    assert.deepEqual((await talk(t, '네?')).at(-1), ['어느 거래처인가요?', [CHIP], []]);
    t.setScript((r, n) => (r.replay.length ? say(n, 'answer', '아래에 있어요.', [/"ref":"(r\d+)"/.exec(JSON.stringify(r.replay).replaceAll('\\', ''))![1]!]) : call(n, 'receivables', { counterparty: '[NAME_1]' })));
    assert.deepEqual((await talk(t, '입금됐나')).at(-1)![2], ['receivables']);
  });
});

describe('폰 대화: 수정세금계산서 카드는 같은 계산서에 하나', () => {
  const issued = COPY.issued!.map((x) => (x.approvalNo ? { ...x, supply: 550000, tax: 55000 } : x));
  const amending: Script = (r, n) => (r.replay.length ? say(n, 'did', '고칠 카드를 띄웠어요.') : call(n, 'invoice_amend', { invoice: null, counterparty: '[NAME_1]', amount: r.text.match(/\[AMT_\d+\]/g)?.at(-1) ?? null, vat: 'included', item: null }));
  const amended = async (t: ReturnType<typeof rig>, text: string) => reply(await t.chat.send(text)).show.flatMap((x) => (x.type === 'amend' ? [x] : []));

  it('떠 있는 카드에 새로 말한 금액만 더하고, 카드에서 고른 사유는 둔다. 카드가 없으면(맡겼으면) 새로 만든다', async () => {
    const t = rig({ copy: { ...COPY, issued }, script: amending });
    const [first] = await amended(t, '한빛전자 계산서 고쳐줘');
    assert.equal(first!.card.view.stage, 'what');
    t.amends.push({ id: first!.id, card: amendCardUpdate(first!.card, { what: 'wrong_entry' }) });
    const [again, ...more] = await amended(t, '금액을 44만원으로 고쳐줘');
    assert.deepEqual([more.length, again!.id, again!.card.what, again!.card.values!.supply], [0, first!.id, 'wrong_entry', 440000]);
    t.amends.length = 0;
    assert.notEqual((await amended(t, '한빛전자 계산서 고쳐줘'))[0]!.id, first!.id);
  });

  it('여러 장 가운데 "10월 5일 거"라고 하면 그 계산서를 고르고, 앞서 말한 금액과 카드는 그대로다', async () => {
    const two = [...issued, { ...issued.find((x) => x.approvalNo)!, date: '2026-10-05', approvalNo: '20261005-41000000-00000002' }];
    const t = rig({ copy: { ...COPY, issued: two }, script: amending });
    const [first] = await amended(t, '한빛전자 50만원으로 고쳐줘');
    assert.equal(first!.card.view.stage, 'which');
    t.amends.push({ id: first!.id, card: first!.card });
    const [picked] = await amended(t, '한빛전자 10월 5일 거');
    assert.deepEqual([picked!.id, picked!.card.view.original?.date, picked!.card.said.supply, picked!.card.said.issueDate], [first!.id, '2026-10-05', 500000, undefined]);
  });

  it('"지난달 5일 거"는 지난달 계산서다. 마다한 날짜이거나 달과 해를 못 정하면 고르지 않고 카드에서 묻는다', async () => {
    const day = (line: string) => saidInvoiceDay(line, '2026-01-16');
    for (const [line, want] of [['지난달 5일 거 고쳐줘', '2025-12-05'], ['이번 달 5일 거', '2026-01-05'], ['지지난달 5일 거', '2025-11-05'], ['작년 11월 5일 거', '2025-11-05'], ['11월 5일 거', '-11-05'], ['11.5일 거', '-11-05'], ['5일에 끊은 거', '-05'], ['어제 끊은 거', '2026-01-15'], ['11월 5일 거 300만원 말고 290만원으로', '-11-05']] as const) assert.equal(day(line), want, line);
    for (const line of ['11월 5일 거 말고 다른 거 고쳐줘', '어제 끊은 거 아니고 그저께 거', '5일 거 빼고', '작년 5일 거', '지난달 11월 5일 거', '지난주 5일 거']) assert.equal(day(line), null, line);
    const old = [...issued, { ...issued.find((x) => x.approvalNo)!, date: '2026-09-05', approvalNo: '20260905-41000000-00000002' }];
    for (const text of ['한빛전자 지난달 5일 거 고쳐줘', '한빛전자 9월 5일 거 말고 다른 거 고쳐줘']) assert.equal((await amended(rig({ copy: { ...COPY, issued: old }, script: amending }), text))[0]!.card.view.stage, 'which', text);
  });

  it('줄이거나 늘릴 만큼을 모델이 새 금액으로 넘기면 새 카드 대신 고칠 카드를 띄우고, 열린 카드에는 금액을 되묻는다', async () => {
    const drafting: Script = (r, n) => (r.replay.length ? say(n, 'did', '카드를 띄웠어요.') : call(n, 'invoice_draft', { counterparty: '[NAME_1]', amount: r.text.match(/\[AMT_\d+\]/g)?.at(-1) ?? null, vat: null, item: '부품' }));
    const t = rig({ copy: { ...COPY, issued }, script: drafting });
    const [fix] = await amended(t, '한빛전자 10만원 더 받기로 했어');
    assert.deepEqual([(await t.chat.drafts()).length, fix!.card.said.supply, fix!.card.said.delta], [0, 100000, 'more']);
    await t.chat.send('한빛전자 30만원 끊어줘');
    await t.chat.send('한빛전자 10만원 올려줘');
    await t.chat.send('한빛전자 10만원 더 해줘');
    assert.deepEqual((await t.chat.drafts()).map((d) => d.amount), [300000]);
    const more = rig({ copy: { ...COPY, issued }, script: drafting });
    await more.chat.send('한빛전자 10만원 더');
    const [answered] = await amended(more, '310만원');
    assert.deepEqual([(await more.chat.drafts()).length, answered!.card.said.supply ?? null], [0, null]);
    await more.chat.send('새로 310만원 끊어줘');
    assert.deepEqual((await more.chat.drafts()).map((d) => d.amount), [3100000]);
    const fresh = rig({ copy: { ...COPY, issued }, script: drafting });
    await fresh.chat.send('한빛전자 40만원 계산서 올려줘');
    assert.deepEqual((await fresh.chat.drafts()).map((d) => d.amount), [400000]);
  });

  it('열린 카드에 "배송비 10만원 더해서 310만원으로"는 310만원이고 품목은 그대로다. 열린 카드가 없는데 어느 카드인지 물으면 부른 거래처의 계산서를 고칠 카드를 연다', async () => {
    const t = rig({ copy: { ...COPY, issued }, script: (r, n) => (r.replay.length ? say(n, 'did', '네.') : call(n, 'invoice_draft', { counterparty: '[NAME_1]', amount: r.text.match(/\[AMT_\d+\]/g)!.at(-1), vat: null, item: '부품' })) });
    await t.chat.send('한빛전자 300만원 끊어줘');
    t.setScript((r, n) => (r.replay.length ? say(n, 'ask', '얼마로 할까요?', [], 'amount') : call(n, 'draft_edit', { draft: r.text.match(/카드 (d\d+)/)![1], amount: null, vat: null, item: '배송비' })));
    await t.chat.send('배송비 10만원 넣어줘');
    assert.deepEqual((await t.chat.drafts()).map((d) => [d.amount, d.item]), [[3000000, '부품']]);
    const o = rig({ copy: { ...COPY, issued }, script: (r, n) => (r.replay.length ? say(n, 'did', '네.') : call(n, 'invoice_draft', { counterparty: '[NAME_1]', amount: r.text.match(/\[AMT_\d+\]/g)!.at(-1), vat: null, item: '부품' })) });
    await o.chat.send('한빛전자 300만원 끊어줘');
    o.setScript((r, n) => (r.replay.length ? say(n, 'did', '네.') : call(n, 'draft_edit', { draft: r.text.match(/카드 (d\d+)/)![1], amount: r.text.match(/\[AMT_\d+\]/g)!.at(-1), vat: null, item: '배송비' })));
    for (const text of ['배송비 1만원 깎아서 4만원으로', '의자값 1만원 깎아서 4만원으로', '1만원 깎아서 4만원으로']) await o.chat.send(text);
    assert.deepEqual((await o.chat.drafts()).map((d) => [d.amount, d.item]), [[3000000, '부품']]);
    await o.chat.send('배송비 10만원 더해서 310만원으로 해줘');
    assert.deepEqual((await o.chat.drafts()).map((d) => [d.amount, d.item]), [[3100000, '부품']]);
    const which = rig({ copy: { ...COPY, issued }, script: (_r, n) => say(n, 'ask', '어느 카드예요?', [], 'which_card') });
    const [fix] = await amended(which, '한빛전자 29만원으로 바꿔 줘');
    assert.deepEqual([fix!.card.said.supply, (await which.chat.drafts()).length], [290000, 0]);
    assert.equal(reply(await which.chat.send('한빛전자 지워줘')).ask?.kind, 'which_card');
    const later = rig({ copy: { ...COPY, issued }, script: (_r, n) => say(n, 'ask', '얼마로 고칠까요?', [], 'amount') });
    await later.chat.send('한빛전자 금액 고쳐줘');
    later.setScript((_r, n) => say(n, 'answer', '열린 카드가 없어요.'));
    const [fixed] = await amended(later, '29만원으로 해줘');
    assert.deepEqual([fixed!.card.said.supply, (await later.chat.drafts()).length], [290000, 0]);
  });

  it('열린 카드의 부가세는 사장님이 부가세를 말했을 때만 바꾸고, 모델이 길이 상한에 닿으면 얼마인지 묻는다', async () => {
    const t = rig({ copy: { ...COPY, issued }, script: (r, n) => (r.replay.length ? say(n, 'did', '네.') : call(n, 'invoice_draft', { counterparty: '[NAME_1]', amount: r.text.match(/\[AMT_\d+\]/g)!.at(-1), vat: 'separate', item: '부품' })) });
    const cards = async () => (await t.chat.drafts()).map((d) => [d.amount, d.vat]);
    await t.chat.send('한빛전자 300만원 끊어줘');
    t.setScript((r, n) => (r.replay.length ? say(n, 'did', '바꿨어요.') : call(n, 'draft_edit', { draft: r.text.match(/카드 (d\d+)/)![1], amount: null, vat: 'included', item: null })));
    await t.chat.send('그냥 290만원');
    assert.deepEqual(await cards(), [[2900000, null]]);
    await t.chat.send('부가세 포함으로 바꿔줘');
    assert.deepEqual(await cards(), [[2900000, 'included']]);
    assert.equal(reply(await t.chat.send('배송비 포함이야')).ask?.kind, 'amount');
    assert.deepEqual(await cards(), [[2900000, 'included']]);
    t.setScript(() => ({ status: 'error', code: 'chat.unavailable', cutOff: true }));
    assert.equal(reply(await t.chat.send('배송비 10만원 넣어줘')).ask?.kind, 'amount');
    t.setScript(() => ({ status: 'error', code: 'chat.unavailable' }));
    assert.equal((await t.chat.send('배송비 10만원 넣어줘')).kind, 'unavailable');
  });
});

describe('폰 대화: 컨텍스트와 가림', () => {
  it('한 번 부를 때 [사실] → [지금] 순서로 싣고, 이름·금액·사업자번호는 토큰으로만 나간다', async () => {
    const t = rig();
    const r = reply(await t.chat.send('한빛전자(220-81-62517)에 55만원 세금계산서 끊어줘'));
    assert.equal(r.text, '네, 말씀하세요.');
    const text = t.reqs[0]!.text;
    assert.equal(t.reqs[0]!.toolset, 'chat_phone');
    assert.match(text, /^\[사실\]\nPC: 꺼짐\n사본: fresh\ninvoice_history\(\[NAME_\d+\]\) = \{"ref":"r1","status":"ok","fields":\["date","supply","total","counterparty","approvalNo"\],"needs":null\}\nreceivables\(\[NAME_\d+\]\) = \{"ref":"r2","status":"ok"/);
    assert.match(text, /\n\[지금\]\n화면: 열린 카드 없음\n앱 판단: 세금계산서 발급 요청\n사용자: \[NAME_\d+\]\(\[BIZNO_\d+\]\)에 \[AMT_\d+\] 세금계산서 끊어줘$/);
    assert.ok(!text.includes('[요약]') && !text.includes('[앞 대화]'));
    assertNoRaw(t.reqs);
    assert.deepEqual(t.sessions.length, 1);
    assert.match(t.sessions[0]!, /^chat_[0-9a-f]{32}$/);
  });

  it('둘째 턴: [앞 대화]가 [사실] 앞에 오고, 앞 턴의 접두(앞 대화 첫 줄)는 그대로다. 거래처 없이 이어 물으면 직전 거래처의 사실을 같은 ref로 싣는다', async () => {
    const t = rig({ script: (_r, n) => (n === 1 ? say(n, 'answer', '최근 발급은 {r1.first.date}, 합계 {r1.first.total}이에요.', ['r1']) : say(n, 'answer', '그때 공급가는 {r1.first.supply}이었어요.')) });
    const a = reply(await t.chat.send('한빛전자 발급 기록 보여줘'));
    assert.equal(a.text, '최근 발급은 11월 3일, 합계 1,100,000원이에요.');
    assert.equal(a.show.length, 1);
    assert.deepEqual(a.show[0]!.type === 'table' && [a.show[0]!.table, a.show[0]!.rows.length, a.show[0]!.copy, a.show[0]!.title], ['history', 2, 'fresh', '한빛전자 발급 기록 2건, 공급가 1,550,000원, 합계 1,705,000원']);
    const b = reply(await t.chat.send('그때 공급가 얼마였어?'));
    assert.equal(b.text, '그때 공급가는 1,000,000원이었어요.');
    const text = t.reqs[1]!.text;
    const order = ['[앞 대화]', '[사실]', '[지금]'].map((x) => text.indexOf(x));
    assert.ok(order[0] === 0 && order[0]! < order[1]! && order[1]! < order[2]!, text);
    assert.match(text, /\[앞 대화\]\n사용자: \[NAME_\d+\] 발급 기록 보여줘\n앱: 최근 발급은 \(날짜\), 합계 \[AMT_\d+\]이에요\.\n\[사실\]/);
    assert.match(text, /invoice_history\(\[NAME_\d+\]\) = \{"ref":"r1"/, '같은 조회는 같은 ref(접두가 바뀌지 않는다)');
    assertNoRaw(t.reqs, ['11월 3일', '1,000,000']);
  });

  it('사본이 없으면 "사본: none"만 싣고 조회 도구는 not_on_phone, 하루 넘은 사본은 stale', async () => {
    const t = rig({ copy: null, script: (r, n) => (r.replay.length ? say(n, 'cannot', 'PC와 한 번 연결해야 볼 수 있어요.') : call(n, 'invoice_history', { counterparty: null })) });
    reply(await t.chat.send('발급 기록 보여줘'));
    assert.match(t.reqs[0]!.text, /^\[사실\]\nPC: 꺼짐\n사본: none\n\[지금\]/);
    assert.equal((t.reqs[1]!.replay[1] as { output: string }).output, '{"ref":null,"status":"not_on_phone","fields":null,"needs":null}');
    const s = rig({ copy: { ...COPY, asOf: T0 - 25 * 3600_000 } });
    reply(await s.chat.send('한빛전자 얼마 남았지'));
    assert.match(s.reqs[0]!.text, /사본: stale/);
  });

  it('옛 판이 저장한 기록(PC 컨텍스트, origin·base·synced 칸)을 열어도 이 폰의 대화만 남고, 값으로 받은 토큰은 이 세션 번호로 다시 쓴다', async () => {
    const e = { '[NAME_7]': { k: 'NAME', v: '서울상사', r: 'cp:c2' }, '[AMT_3]': { k: 'AMT', v: '33만원' } };
    const stored = JSON.stringify({
      v: 1,
      seq: 3,
      pc: { summary: { t: 'PC 요약', e: {} }, messages: [{ id: ULID(800), at: 1, from: 'app', origin: 'pc', text: 'PC에서 한 말' }], cursor: ULID(800), at: 2 },
      phone: [
        { id: ULID(900), at: T0 - 7200_000, from: 'user', origin: 'phone', base: ULID(800), synced: true, text: '서울상사에 33만원 끊어줘', ctx: { t: '[NAME_7]에 [AMT_3] 끊어줘', e } },
        { id: ULID(901), at: T0 - 7100_000, from: 'app', origin: 'phone', base: ULID(800), text: '서울상사 카드를 만들었어요.', kind: 'did' },
        { id: 7, text: '깨진 줄' },
      ],
      fold: null,
      drafts: [],
    });
    const t = rig({ stored });
    assert.deepEqual((await t.chat.messages()).map((x) => Object.keys(x).sort()), [['at', 'ctx', 'from', 'id', 'text'], ['at', 'from', 'id', 'kind', 'text']]);
    reply(await t.chat.send('아까 그 금액 그대로 한빛전자에도'));
    const text = t.reqs[0]!.text;
    const m = /^\[앞 대화\]\n사용자: (\[NAME_\d+\])에 (\[AMT_\d+\]) 끊어줘\n앱: (\[NAME_\d+\]) 카드를 만들었어요\.\n\[사실\]/.exec(text);
    assert.ok(m, text);
    assert.equal(m[1], m[3], '같은 값은 같은 토큰(값으로 받은 것과 규칙으로 가린 것)');
    assert.ok(!text.includes('PC 요약') && !text.includes('PC에서'), '다른 기기의 대화는 컨텍스트에 넣지 않는다');
    assertNoRaw(t.reqs, ['33만원']);
    assert.ok(!t.saved()!.includes('"pc"') && !t.saved()!.includes('synced'), '다시 저장할 때 옛 칸을 버린다');
  });

  it('15분 쉬면 예산 범위만 새로 받고 세션은 잇고, 한국 날짜가 바뀌면 기록을 값으로 이어 새 세션 토큰으로 다시 가린다', async () => {
    const t = rig({ script: (_r, n) => say(n, 'did', '[NAME_1] 건을 확인했어요.') });
    const history = (i: number) => /invoice_history\(\[NAME_1\]\) = \{"ref":"(r\d+)"/.exec(t.reqs[i]!.text)?.[1];
    reply(await t.chat.send('한빛전자 건 확인'));
    t.tick(CHAT_SCOPE_IDLE_MS + 1);
    reply(await t.chat.send('한빛전자 또'));
    assert.equal(t.sessions.length, 2);
    assert.equal(history(1), history(0), '같은 세션은 앞서 본 장부 결과를 다시 쓴다');
    t.tick(nextChatDayAt(t.now()) - t.now());
    const b = reply(await t.chat.send('서울상사는?'));
    assert.equal(t.sessions.length, 3);
    assert.equal(new Set(t.sessions).size, 3);
    assert.notEqual(history(2), history(0));
    assert.match(t.reqs[2]!.text, /\[앞 대화\]\n사용자: \[NAME_\d+\] 건 확인\n앱: \[NAME_\d+\] 건을 확인했어요\./);
    assertNoRaw(t.reqs);
    assert.equal(b.text, '한빛전자 건을 확인했어요.');
  });

  it('상한을 넘으면 사실 → 오래된 턴 순으로 줄이고, 요약과 이번 문장은 남긴다', async () => {
    const long = '세금계산서 품목과 납품 일정 이야기를 길게 적는다 '.repeat(12);
    const msgs: ChatMessage[] = [{ id: ULID(499), at: T0 - 9100_000, from: 'user', text: '접힌 줄' }];
    for (let i = 0; i < 20; i++) {
      msgs.push({ id: ULID(500 + i * 2), at: T0 - 9000_000 + i, from: 'user', text: `${i}번째 ${long}` });
      msgs.push({ id: ULID(501 + i * 2), at: T0 - 9000_000 + i, from: 'app', text: `${i}번째 답 ${long}`, kind: 'answer' });
    }
    const t = rig({ stored: JSON.stringify({ v: 1, seq: 0, phone: msgs, fold: { summary: { t: '요약 첫 문장이다.', e: {} }, upto: ULID(499) }, drafts: [] }) });
    reply(await t.chat.send('한빛전자 발급 기록'));
    const text = t.reqs[0]!.text;
    assert.ok(PHONE_PREFIX_EST_TOKENS + estimateTokens(text) <= PHONE_CONTEXT_MAX_TOKENS);
    assert.ok(text.startsWith('[요약]\n요약 첫 문장이다.'));
    assert.match(text, /사용자: \[NAME_\d+\] 발급 기록$/);
    assert.ok(!text.includes('invoice_history('), '사실을 먼저 뺀다');
    assert.ok(!text.includes('0번째') && text.includes('19번째'), '오래된 턴부터 뺀다');
  });

  it('비밀 값이 든 문장·빈 문장·너무 긴 문장은 모델에 보내지 않고 기록하지 않는다', async () => {
    const t = rig();
    for (const [text, code] of [['비밀번호는 abcd1234야', 'chat.secret_rejected'], ['   ', 'bad_text'], ['가'.repeat(2001), 'bad_text']] as const) {
      const r = await t.chat.send(text);
      assert.deepEqual([r.kind, r.kind === 'unavailable' && r.code], ['unavailable', code]);
    }
    assert.equal(t.reqs.length, 0);
    assert.deepEqual(await t.chat.messages(), []);
  });
});

describe('취소할지 새로 발급할지 물은 데 답한 말', () => {
  const pick = (label: string, approvalNo: string | null) => ({ label, approvalNo });
  const one = { text: '', picks: [pick('취소하기', 'A'), pick('새로 발급하기', null)] };
  const two = { text: '', picks: [pick('1월 3일 77만원', 'J'), pick('2월 5일 88만원', 'F'), pick('새로 발급하기', null)] };

  it('말 전체가 답일 때만 고른 것이다. 다른 말이 섞이면 답이 아니다', () => {
    for (const text of ['취소하기', '응', '네', '맞아요', '취소해줘', '네 취소요', '응 취소해 주세요']) assert.equal(cancelAnswer(text, one), 'A', text);
    for (const text of ['새로 발급하기', '아니요', '새로 끊어줘', '네 새로 끊어주세요', '응 새로', '취소 안 해', '취소하지마', '취소 말고 새로']) assert.equal(cancelAnswer(text, one), null, text);
    for (const text of ['B상사 계산서 끊어줘', '고마워', '통장 보여줘', '하지마', '됐어', '응 근데 B상사 거야', '어 그거 아니야', '취소하기 전에 확인할게', '취소할까?', '네 B상사도 끊어줘', '300만원']) assert.equal(cancelAnswer(text, one), undefined, text);
    assert.deepEqual(['1월 3일 77만원', '1월 3일 거', '2월5일', '2월 5일 거 취소해줘', '88만원짜리', '77만원 거 취소해줘'].map((x) => cancelAnswer(x, two)), ['J', 'J', 'F', 'F', 'F', 'J']);
    for (const text of ['11월 3일 거', '12월 5일', '3일 거', '30만원짜리', '188만원짜리', '응', '취소해줘', '1월 3일에 B상사 거 끊어줘']) assert.equal(cancelAnswer(text, two), undefined, text);
  });
});

describe('폰 대화: 도구와 카드', () => {
  it('카드 만들기: 금액 토큰은 폰에서 읽고, 품목은 거래처 저장 품목으로 채운다. 발급은 없다(맡기기는 사장님이 카드에서)', async () => {
    const t = rig({ script: (r, n) => (r.replay.length ? say(n, 'did', '[NAME_1] 카드를 만들었어요. 맡기면 PC를 켰을 때 시작해요.', ['d3']) : call(n, 'invoice_draft', { counterparty: '[NAME_1]', amount: '[AMT_1]', vat: null, item: null })) });
    const r = reply(await t.chat.send('한빛전자에 55만원 끊어줘'));
    assert.equal(r.text, '한빛전자 카드를 만들었어요. 맡기면 PC를 켰을 때 시작해요.');
    assert.equal((t.reqs[1]!.replay[1] as { output: string }).output, '{"ref":"d3","status":"card_shown","fields":null,"needs":null}');
    const card = r.show.find((x) => x.type === 'card');
    assert.ok(card && card.type === 'card');
    assert.deepEqual([card.counterparty, card.draft.amount, card.draft.vat, card.draft.item, card.draft.state, card.draft.ref], ['한빛전자', 550000, null, '컨설팅', 'open', 'd3']);
    assertNoRaw(t.reqs);
    t.setScript((_r, n) => say(n, 'smalltalk', '네.'));
    await t.chat.send('고마워');
    assert.match(t.reqs[2]!.text, /화면: 카드 d3\(세금계산서, 거래처 \[NAME_\d+\], 금액 있음, 부가세 미정, 품목 있음\)/);
    const d = await t.chat.entrust(card.draft.id);
    assert.equal(d?.state, 'entrusted');
    assert.equal(await t.chat.entrust(card.draft.id), null, '두 번 맡길 수 없다');
    const log = await t.chat.messages();
    assert.equal(log.at(-1)!.text, '한빛전자 세금계산서 발급을 PC에 맡겼어요.');
    assert.equal(log.at(-1)!.hidden, true);
    assert.ok(!log.at(-1)!.ctx!.t.includes('한빛전자'));
    t.setScript((req, n) => (req.replay.length ? say(n, 'cannot', '이미 맡긴 카드라 고칠 수 없어요.') : call(n, 'draft_edit', { draft: 'd3', amount: null, vat: 'included', item: null })));
    await t.chat.send('그 카드 부가세 포함으로');
    assert.equal((t.reqs.at(-1)!.replay[1] as { output: string }).output, '{"ref":"d3","status":"not_editable","fields":null,"needs":null}');
  });

  it('이번 차례에 모델에게 보이지 않은 토큰은 풀지 않는다: 다른 거래처 이름을 품목·거래처·답에 넣어도 원값이 나오지 않는다', async () => {
    const t = rig({ script: (r, n) => (r.replay.length ? say(n, 'did', '카드를 만들었어요.') : call(n, 'invoice_draft', { counterparty: '[NAME_4]', amount: '[AMT_1]', vat: null, item: '[NAME_2] 납품' })) });
    const a = await t.chat.send('A상사에 55만원 끊어줘');
    assert.ok(['[NAME_1]', '[NAME_2]', '[NAME_3]'].every((tok) => !t.reqs[0]!.text.includes(tok)));
    assert.deepEqual([a.kind, a.kind === 'unavailable' && a.code], ['unavailable', 'chat.bad_response']);
    t.setScript((r, n) => (r.replay.length ? say(n, 'did', '카드를 만들었어요.') : call(n, 'invoice_draft', { counterparty: '[NAME_1]', amount: '[AMT_1]', vat: null, item: null })));
    await t.chat.send('A상사에 55만원 끊어줘');
    assert.equal((t.reqs.at(-1)!.replay[1] as { output: string }).output, '{"ref":null,"status":"unknown_counterparty","fields":null,"needs":null}');
    assert.deepEqual(await t.chat.drafts(), []);
    t.setScript((_r, n) => say(n, 'answer', '[NAME_3]에도 보낼까요?'));
    const c = reply(await t.chat.send('A상사 고마워'));
    assert.ok(!c.text.includes('서울상사'), c.text);
  });

  it('금액·품목이 비면 만들지 않고 needs_input, "같은 금액"은 결과 슬롯으로 받는다(합계 슬롯이면 부가세 포함)', async () => {
    const t = rig({
      script: (r, n) => {
        if (!r.replay.length) return call(n, 'invoice_draft', { counterparty: '[NAME_3]', amount: null, vat: null, item: null });
        return say(n, 'ask', '금액을 알려 주세요.', [], 'amount');
      },
    });
    const a = reply(await t.chat.send('서울상사에 끊어줘'));
    assert.equal((t.reqs[1]!.replay[1] as { output: string }).output, '{"ref":null,"status":"needs_input","fields":null,"needs":["amount","item"]}');
    assert.deepEqual([a.ask?.kind, a.show.length], ['amount', 0]);
    t.setScript((r, n) => (r.replay.length ? say(n, 'did', '같은 금액으로 카드를 만들었어요.') : call(n, 'invoice_draft', { counterparty: '[NAME_1]', amount: `{${/invoice_history\(\[NAME_1\]\) = \{"ref":"(r\d+)"/.exec(r.text)![1]}.first.total}`, vat: null, item: null })));
    const b = reply(await t.chat.send('한빛전자에 지난번이랑 같은 금액으로'));
    const card = b.show.find((x) => x.type === 'card');
    assert.ok(card && card.type === 'card', '모델이 show에 넣지 않아도 이번 턴에 만든 카드는 보인다');
    assert.deepEqual([card.draft.amount, card.draft.vat], [1100000, 'included']);
  });

  it('모델이 답 없이 도구만 부르다 상한에 닿아도 만든 카드는 버리지 않고, 빈 칸이 남았으면 그것을 묻는다', async () => {
    const loop = async (text: string, name: string, args: (n: number) => object) => reply(await rig({ script: (_r, n) => call(n, name, args(n)) }).chat.send(text));
    const cert = await loop('납세증명서 발급해 줘', 'cert_draft', (n) => ({ doc: '납세증명서', purpose: n % 2 ? null : '은행 제출' }));
    assert.deepEqual([cert.text, cert.show.map((x) => x.type)], ['카드를 만들었어요. 맞으면 발급하기를 눌러 주세요.', ['cert']]);
    const asked = await loop('A상사에 끊어줘', 'invoice_draft', () => ({ counterparty: '[NAME_4]', amount: null, vat: null, item: null }));
    assert.deepEqual([asked.ask?.kind, asked.show], ['amount', []]);
    const opened = await loop('현금 매출 적을래', 'open_screen', () => ({ screen: 'cash' }));
    assert.deepEqual([opened.text, opened.show.map((x) => x.type)], ['아래 단추로 바로 열 수 있어요.', ['screen']]);
  });

  it('다른 날짜로 끊어 달라는 말에 카드를 만들면 누가 쓴 답이든 오늘 날짜로 만들었다고 말한다. 답이 이미 말했으면 붙이지 않는다', async () => {
    const plain = '카드를 만들었어요. 맞으면 발급하기를 눌러 주세요.';
    const notice = '작성일을 따로 정하는 건 폰에서 아직 못 해요. 오늘 날짜로 카드를 만들었어요.';
    const now = (r: { text: string }, re: RegExp) => re.exec(r.text.split('사용자: ').at(-1)!)![0];
    const run = async (text: string, said: string | null) => {
      const t = rig({ script: (r, n) => (n < 3 ? call(n, 'invoice_draft', { counterparty: now(r, /\[NAME_\d+\]/), amount: now(r, /\[AMT_\d+\]/), vat: null, item: '디자인' }) : said !== null ? say(n, 'did', said) : call(n, 'sales_summary', { month_offset: -(n % 10) })) });
      const got = reply(await t.chat.send(text));
      assert.equal(got.show.filter((x) => x.type === 'card').length, 1, text);
      return got.text;
    };
    for (const text of ['A상사 261205 디자인 300만원', 'A상사 12/5 디자인 300만원', 'A상사 디자인 251205 300만원', 'A상사 12월 5일자로 디자인 300만원', 'A상사 지난달 날짜로 디자인 300만원']) {
      assert.equal(await run(text, null), `${notice} 맞으면 발급하기를 눌러 주세요.`, text);
      assert.equal(await run(text, '준비했어요.'), `준비했어요. ${notice}`, text);
      assert.equal(await run(text, '오늘 날짜로 준비했어요.'), '오늘 날짜로 준비했어요.', text);
    }
    assert.equal(await run('A상사 디자인 300만원', null), plain);
    assert.equal(await run('A상사 디자인 300만원', '준비했어요.'), '준비했어요.');
  });

  it('금액까지 든 카드를 만든 턴에는 금액을 되묻거나 날짜를 카드에서 바꿀 수 있다고 하지 않는다. 카드가 없는 거래처의 금액은 묻는다', async () => {
    const plain = '카드를 만들었어요. 맞으면 발급하기를 눌러 주세요.';
    const run = async (text: string, kind: 'ask' | 'did', said: string) => {
      const pick = (r: { text: string }, re: RegExp) => re.exec(r.text.split('사용자: ').at(-1)!)![0];
      const t = rig({ script: (r, n) => (n < 2 ? call(n, 'invoice_draft', { counterparty: pick(r, /\[NAME_\d+\]/), amount: pick(r, /\[AMT_\d+\]/), vat: null, item: '디자인' }) : say(n, kind, said, [], kind === 'ask' ? 'amount' : null)) });
      const got = reply(await t.chat.send(text));
      assert.deepEqual(got.show.map((x) => x.type), ['card'], text);
      return [got.text, got.ask?.kind ?? null];
    };
    assert.deepEqual(await run('A상사 디자인 300만원', 'ask', '얼마로 할까요?'), [plain, null]);
    assert.deepEqual(await run('A상사 261205 디자인 300만원', 'did', '준비했어요. 날짜는 카드에서 바꿀 수 있어요.'), ['작성일을 따로 정하는 건 폰에서 아직 못 해요. 오늘 날짜로 카드를 만들었어요. 맞으면 발급하기를 눌러 주세요.', null]);
    assert.deepEqual(await run('A상사 디자인 300만원', 'did', '날짜는 폰에서 바꿀 수 없어요.'), ['날짜는 폰에서 바꿀 수 없어요.', null]);
    assert.deepEqual(await run('A상사 디자인 300만원', 'ask', '금액은 얼마로 할까요?'), [plain, null]);
    assert.deepEqual(await run('A상사 디자인 300만원이랑 서울상사 계산서 끊어줘', 'ask', '얼마로 할까요?'), ['얼마로 할까요?', 'amount']);
    assert.deepEqual(await run('A상사 디자인 300만원이랑 B상사 계산서 끊어줘', 'ask', 'B상사는 얼마로 할까요?'), ['B상사는 얼마로 할까요?', 'amount']);
  });

  it('이미 끊은 계산서를 취소하거나 두 번 끊었다는 말에 모델이 금액을 묻거나 새로 쓰는 화면을 붙이면 끊은 계산서를 띄운다. 거래처를 모르면 묻는다', async () => {
    const copy = { ...COPY, issued: [{ counterpartyId: 'c1', counterparty: '한빛전자', date: '2026-10-15', supply: 550000, tax: 55000, total: 605000, approvalNo: '20261015-41000000-00000001' }, { counterpartyId: 'c1', counterparty: '한빛전자', date: '2026-11-03', supply: 3000000, tax: 300000, total: 3300000, approvalNo: '20261103-41000000-00000002' }] };
    const go = async (text: string, script: Script) => {
      const r = reply(await rig({ copy, script }).chat.send(text));
      return [r.text, r.ask?.kind ?? null, r.show.map((x) => x.type).join()];
    };
    const amount: Script = (_r, n) => say(n, 'ask', '얼마로 할까요?', [], 'amount');
    const screen: Script = (r, n) => (r.replay.length ? say(n, 'did', '아래 단추로 바로 열 수 있어요.') : call(n, 'open_screen', { screen: 'issue' }));
    const minus: Script = (_r, n) => say(n, 'answer', '마이너스 카드를 만들어 드릴까요?');
    for (const script of [amount, screen, minus]) {
      for (const text of ['한빛전자 11월 3일 300만원짜리 두 번 끊었어', '한빛전자 11월 3일 300만원 마이너스로 끊어줘']) assert.deepEqual(await go(text, script), ['고칠 계산서를 띄워 뒀어요.', null, 'amend'], text);
      assert.deepEqual(await go('11월 3일 300만원 마이너스로 끊어줘', script), ['어느 거래처로 할까요? 아래에서 골라 주셔도 돼요.', 'counterparty', '']);
    }
    for (const text of ['한빛전자 두 번 끊어줘', '한빛전자 다시 끊어줘', '한빛전자 새로 끊어줘']) assert.deepEqual(await go(text, amount), ['얼마로 할까요?', 'amount', ''], text);
    const t = rig({ copy, script: (r, n) => (n === 1 ? say(n, 'ask', '얼마로 할까요?', [], 'amount') : r.replay.length ? say(n, 'did', '띄웠어요.') : call(n, 'invoice_draft', { counterparty: /\[NAME_\d+\]/.exec(r.text.split('사용자: ').at(-1)!)![0], amount: /\[AMT_\d+\]/.exec(r.text)![0], vat: null, item: null })) });
    await t.chat.send('11월 3일 300만원 마이너스로 끊어줘');
    assert.deepEqual(reply(await t.chat.send('한빛전자')).show.map((x) => x.type), ['amend']);
  });

  it('끊은 계산서를 취소할 말이면 모델이 새로 쓰는 화면만 되풀이해 부르거나 금액에 빼기를 붙여도 새 계산서 쪽으로 답하지 않는다', async () => {
    const row = (n: number) => ({ counterpartyId: 'c1', counterparty: '한빛전자', date: '2026-11-03', supply: 3000000, tax: 300000, total: 3300000, approvalNo: `20261103-41000000-0000000${n}` });
    const copy = { ...COPY, issued: [row(1), row(2)] };
    const got = (r: ReturnType<typeof reply>) => [r.text, r.ask?.kind ?? null, r.show.map((x) => x.type).join()];
    const named = (r: PhoneRespondRequest) => /\[NAME_\d+\]/.exec(r.text.split('사용자: ').at(-1)!)?.[0] ?? '마이너스';
    const loop: Script = (_r, n) => call(n, 'open_screen', { screen: 'issue' });
    const list: Script = (r, n) => (r.replay.length ? loop(r, n) : call(n, 'invoice_history', { counterparty: null }));
    const minus: Script = (r, n) => call(n, 'invoice_amend', { invoice: null, amount: '-[AMT_1]', vat: null, item: null, date_month_offset: null, date_day: null, counterparty: named(r) });
    const amount: Script = (_r, n) => say(n, 'ask', '얼마로 할까요?', [], 'amount');
    const ask = '어느 거래처로 할까요? 아래에서 골라 주셔도 돼요.';
    const first = '11월 3일 300만원 마이너스로 끊어줘';
    for (const [script, shown] of [[loop, ''], [list, 'table'], [amount, '']] as const) {
      assert.deepEqual(got(reply(await rig({ copy, script }).chat.send(first))), [ask, 'counterparty', shown]);
      assert.deepEqual(got(reply(await rig({ copy, script }).chat.send('한빛전자 두 번 끊었어'))), ['고칠 계산서를 띄워 뒀어요.', null, shown ? 'table,amend' : 'amend']);
    }
    for (const second of [loop, minus, amount]) {
      let script = loop;
      const t = rig({ copy, script: (r, n) => script(r, n) });
      await t.chat.send(first);
      script = second;
      assert.deepEqual(got(reply(await t.chat.send('한빛전자'))), ['고칠 계산서를 띄워 뒀어요.', null, 'amend']);
      assert.doesNotMatch(t.reqs.map((r) => r.text).join('\n'), /앱 판단: 세금계산서 발급 요청/);
    }
  });

  it('폰은 말하지 않은 금액으로 카드를 만들지 않고 묻는다: 모델이 지난 금액이나 없는 토큰을 넣거나, 새로 쓰는 화면만 붙이거나, 표만 보여도 같다', async () => {
    const draft = (amount: string): Script => (r, n) => (r.replay.length ? say(n, 'did', '만들었어요.') : call(n, 'invoice_draft', { counterparty: '[NAME_1]', amount, vat: null, item: '자문' }));
    const screen: Script = (_r, n) => call(n, 'open_screen', { screen: 'issue' });
    const list: Script = (_r, n) => say(n, 'answer', '찾았어요.', ['r1']);
    const looked: Script = (r, n) => (r.replay.length ? list(r, n) : call(n, 'invoice_history', { counterparty: '[NAME_1]' }));
    for (const text of ['한빛전자 두 번 끊어줘', '한빛전자 계산서 끊어줘']) {
      for (const script of [draft('{r1.first.supply}'), draft('[AMT_1]'), draft('3000000'), screen, looked]) {
        const r = reply(await rig({ script }).chat.send(text));
        assert.deepEqual([r.ask?.kind, r.show.filter((x) => x.type !== 'table')], ['amount', []], text);
      }
    }
    assert.deepEqual(reply(await rig({ script: draft('{r1.first.supply}') }).chat.send('한빛전자 지난번처럼 끊어줘')).show.map((x) => x.type), ['card']);
    const open = reply(await rig({ script: (r, n) => (r.replay.length ? say(n, 'did', '아래 단추로 바로 열 수 있어요.') : screen(r, n)) }).chat.send('계산서 발급 화면 열어줘'));
    assert.deepEqual(open.show, [{ type: 'screen', screen: 'issue' }]);
  });

  it('수정비나 고쳐 준 일처럼 품목에 고치는 말이 들어 있어도 끊어 달라면 새 카드를 만들거나 금액을 묻고, 계산서를 고칠 말이면 끊은 계산서를 띄운다', async () => {
    const copy = { ...COPY, issued: [{ counterpartyId: 'c1', counterparty: '한빛전자', date: '2026-11-03', supply: 3000000, tax: 300000, total: 3300000, approvalNo: '20261103-41000000-00000001' }] };
    const draft: Script = (r, n) => (r.replay.length ? say(n, 'did', '만들었어요.') : call(n, 'invoice_draft', { counterparty: '[NAME_1]', amount: /\[AMT_1\]/.exec(r.text.split('사용자: ').at(-1)!)?.[0] ?? null, vat: null, item: null }));
    const none = { ...COPY, issued: [] };
    const shown = async (text: string, from: PhoneCopy = copy) => {
      const r = reply(await rig({ copy: from, script: draft }).chat.send(text));
      return r.ask?.kind === 'cancel_or_new' ? 'ask' : r.show.map((x) => x.type).join();
    };
    const either = async (text: string) => assert.deepEqual([await shown(text), await shown(text, none)], ['ask', 'card'], text);
    for (const work of ['디자인 수정비', '취소 수수료', '반품 배송비', '도면 수정한 거', '간판 바꿔 단 거', '에어컨 고쳐서']) {
      if (/취소|반품/.test(work)) await either(`한빛전자 ${work} 30만원 계산서 끊어줘`);
      else assert.equal(await shown(`한빛전자 ${work} 30만원 계산서 끊어줘`), 'card', work);
      assert.notEqual(await shown(`한빛전자 ${work} 계산서 끊어줘`), 'amend', work);
    }
    assert.equal(await shown('한빛전자 디자인 수정비 30만원 계산서'), 'card');
    assert.equal(await shown('한빛전자 300만원 취소분 계산서 끊어줘'), 'amend');
    for (const text of ['계약 취소 위약금 30만원 계산서 끊어줘', '반품 처리 30만원 계산서 끊어줘']) await either(`한빛전자 ${text}`);
    assert.equal(await shown('한빛전자 디자인 수정비 300만원 계산서 끊어줘'), 'card');
    assert.equal(await shown('한빛전자 취소 수수료 300만원 새로 끊어줘'), 'card');
    for (const text of ['한빛전자 300만원 마이너스로 끊어줘', '한빛전자 수정세금계산서 끊어줘', '한빛전자 -300만원 계산서 끊어줘']) assert.equal(await shown(text), 'amend', text);
  });

  it('이미 끊은 계산서를 취소하거나 고칠 말이면 모델이 새 카드나 새로 쓰는 화면을 불러도 수정 카드를 띄우고, 거래처를 모르면 묻는다. 품목에 든 말이면 새 카드다', async () => {
    const copy = { ...COPY, issued: [{ counterpartyId: 'c1', counterparty: '한빛전자', date: '2026-11-03', supply: 3000000, tax: 300000, total: 3300000, approvalNo: '20261103-41000000-00000001' }] };
    const last = (r: PhoneRespondRequest) => r.text.split('사용자: ').at(-1)!;
    const tok = (r: PhoneRespondRequest, k: string) => /\[NAME_\d+\]/.exec(k === 'NAME' ? last(r) : '')?.[0] ?? r.text.match(new RegExp(`\\[${k}_\\d+\\]`, 'g'))?.at(-1) ?? null;
    const draft: Script = (r, n) => (r.replay.length ? say(n, 'did', '만들었어요.') : call(n, 'invoice_draft', { counterparty: tok(r, 'NAME'), amount: tok(r, 'AMT'), vat: null, item: '자문' }));
    const ask: Script = (_r, n) => say(n, 'ask', '어느 거래처로 할까요?', [], 'counterparty');
    const said = async (from: PhoneCopy, ...lines: string[]) => {
      const t = rig({ copy: from, script: ask });
      for (const line of lines.slice(0, -1)) await t.chat.send(line);
      t.setScript(draft);
      return reply(await t.chat.send(lines.at(-1)!)).show.map((x) => x.type).join();
    };
    const shown = (...lines: string[]) => said(copy, ...lines);
    const fresh = (...lines: string[]) => said({ ...COPY, issued: [] }, ...lines);
    for (const text of ['300만원 취소분 계산서 끊어줘', '300만원 마이너스로 끊어줘']) {
      assert.equal(await shown(`한빛전자 ${text}`), 'amend', text);
      assert.equal(await shown(text, '한빛전자'), 'amend', `${text} > 한빛전자`);
    }
    assert.equal(await shown('취소분 계산서 끊어줘', '한빛전자', '300만원'), 'amend');
    for (const work of ['취소 수수료', '반품 배송비', '디자인 수정비', '도면 수정한 거', '에어컨 고쳐서', '파일 수정', '카드 결제 취소했어', '견적서 금액 고쳐서 보냈어', '마이너스 옵션 공사', '저번 계산서 취소했으니까 이번엔']) assert.equal(await fresh(`한빛전자 ${work} 30만원 계산서 끊어줘`), 'card', work);
    for (const work of ['취소 수수료', '카드 취소하고', '환불 상담', '취소된 공연 대관료', '취소하지 말고', '보증금 돌려줬어 월세']) assert.equal(await fresh(`한빛전자 ${work} 300만원 계산서 끊어줘`), 'card', work);
    const screen: Script = (r, n) => (r.replay.length ? say(n, 'did', '아래 단추로 바로 열 수 있어요.') : call(n, 'open_screen', { screen: 'issue' }));
    const who = reply(await rig({ copy, script: screen }).chat.send('300만원 취소분 계산서 끊어줘'));
    assert.deepEqual([who.ask?.kind, who.show], ['counterparty', []]);
    assert.deepEqual(reply(await rig({ copy, script: screen }).chat.send('한빛전자 300만원 취소분 계산서 끊어줘')).show.map((x) => x.type), ['amend']);
    assert.deepEqual(reply(await rig({ copy, script: screen }).chat.send('계산서 발급 화면 열어줘')).show, [{ type: 'screen', screen: 'issue' }]);
  });

  it('취소일 수도 있는 말에 모델이 새 카드를 만들려 하면 그 거래처의 계산서를 대고 한 번 묻는다. 답한 대로 카드 하나를 띄우고, 다른 일을 시키면 그 물음은 끝난다', async () => {
    const bill = (date: string, supply: number, n: number) => ({ counterpartyId: 'c1', counterparty: '한빛전자', date, supply, tax: supply / 10, total: supply * 1.1, approvalNo: `${date.replaceAll('-', '')}-41000000-0000000${n}` });
    const copy = { ...COPY, issued: [bill('2026-11-03', 3_000_000, 1), bill('2026-10-20', 500_000, 2)] };
    const last = (r: PhoneRespondRequest) => r.text.split('사용자: ').at(-1)!;
    const tok = (r: PhoneRespondRequest, k: string) => last(r).match(new RegExp(`\\[${k}_\\d+\\]`))?.[0] ?? r.text.match(new RegExp(`\\[${k}_\\d+\\]`, 'g'))?.at(-1) ?? null;
    const draft: Script = (r, n) => (r.replay.length ? say(n, 'did', '만들었어요.') : call(n, 'invoice_draft', { counterparty: tok(r, 'NAME'), amount: tok(r, 'AMT'), vat: null, item: '자문' }));
    const open = async (text: string) => {
      const t = rig({ copy, script: draft });
      return { t, r: reply(await t.chat.send(text)) };
    };
    const { t, r } = await open('한빛전자 300만원 반품됐어 계산서 끊어줘');
    assert.deepEqual([r.text, r.ask, r.show], ['11월 3일 300만원 계산서를 취소할까요?', { kind: 'cancel_or_new', chips: ['취소하기', '새로 발급하기'].map((x) => ({ label: x, text: x })) }, []]);
    const asked = t.reqs.length;
    assert.deepEqual(reply(await t.chat.send('응')).show.map((x) => x.type === 'amend' && x.card.originals.map((o) => o.approvalNo).join()), ['20261103-41000000-00000001']);
    assert.equal(t.reqs.length, asked, '답을 들으면 모델을 부르지 않는다');

    const many = await open('한빛전자 반품됐어 30만원 계산서 끊어줘');
    assert.deepEqual([many.r.text, many.r.ask!.chips.map((c) => c.label)], ['어느 계산서를 취소할까요?', ['11월 3일 330만원', '10월 20일 55만원', '새로 발급하기']]);
    assert.deepEqual(reply(await many.t.chat.send('10월 20일 55만원')).show.map((x) => x.type === 'amend' && x.card.originals.map((o) => o.approvalNo).join()), ['20261020-41000000-00000002']);

    const fresh = await open('한빛전자 반품 배송비 30만원 계산서 끊어줘');
    assert.deepEqual(reply(await fresh.t.chat.send('새로 발급하기')).show.map((x) => x.type === 'card' && x.draft.amount), [300_000]);

    const twice: Script = (r, n) => {
      if (r.replay.length) return say(n, 'did', '만들었어요.');
      const [x, y] = ['자문', '용역'].map((item) => call(n, 'invoice_draft', { counterparty: tok(r, 'NAME'), amount: tok(r, 'AMT'), vat: null, item }));
      return { ...x!, toolCalls: [...x!.toolCalls, ...y!.toolCalls.map((c) => ({ ...c, callId: `${c.callId}b` }))] };
    };
    for (const from of [copy, { ...COPY, issued: [] }]) {
      const d = rig({ copy: from, script: twice });
      const first = reply(await d.chat.send('한빛전자 300만원 계산서 두 번 끊었어'));
      const cards = first.ask?.kind === 'cancel_or_new' ? [...first.show, ...reply(await d.chat.send('새로 발급하기')).show] : first.show;
      assert.equal(cards.filter((x) => x.type === 'card').length, 1);
    }

    const left = await open('한빛전자 300만원 반품됐어 계산서 끊어줘');
    const next = reply(await left.t.chat.send('A상사 50만원 계산서 끊어줘'));
    assert.deepEqual([next.ask, next.show.map((x) => x.type === 'card' && [x.draft.counterpartyId, x.draft.amount])], [null, [['c3', 500_000]]]);
    assertNoRaw([...t.reqs, ...many.t.reqs, ...fresh.t.reqs, ...left.t.reqs], ['3000000', '11월 3일 300만원', '10월 20일 55만원']);
  });

  it('모델이 고치는 카드를 스스로 불러도 끊어 달라는 말이면 묻거나 새 카드 하나다. 물을 때는 고치는 카드를 함께 띄우지 않고, 물음을 지나친 금액에는 다시 묻는다', async () => {
    const copy = { ...COPY, issued: [{ counterpartyId: 'c1', counterparty: '한빛전자', date: '2026-11-03', supply: 3000000, tax: 300000, total: 3300000, approvalNo: '20261103-41000000-00000001' }] };
    const tok = (r: PhoneRespondRequest, k: string) => r.text.split('사용자: ').at(-1)!.match(new RegExp(`\\[${k}_\\d+\\]`))?.[0] ?? null;
    const amend: Script = (r, n) => (r.replay.length ? say(n, 'did', '띄웠어요.') : call(n, 'invoice_amend', { invoice: null, counterparty: tok(r, 'NAME') ?? '[NAME_1]', amount: tok(r, 'AMT'), item: '자문', date_month_offset: null, date_day: null }));
    const both: Script = (r, n) => {
      const x = amend(r, n);
      if (r.replay.length || !tok(r, 'AMT')) return x;
      const y = call(n, 'invoice_draft', { counterparty: tok(r, 'NAME') ?? '[NAME_1]', amount: tok(r, 'AMT'), vat: null, item: '용역' });
      return { ...x, toolCalls: [...x.toolCalls, ...y.toolCalls.map((c) => ({ ...c, callId: `${c.callId}b` }))] };
    };
    const got = async (script: Script, ...lines: string[]) => {
      const t = rig({ copy, script });
      let r = reply(await t.chat.send(`한빛전자 ${lines[0]}`));
      for (const line of lines.slice(1)) r = reply(await t.chat.send(line));
      return [...r.show.map((x) => x.type), ...(r.ask ? [r.ask.kind] : [])].join();
    };
    for (const script of [amend, both]) {
      for (const text of ['글자 수정 30만원 계산서 끊어줘', '수정 30만원 계산서 끊어줘', '취소 말고 300만원 계산서 끊어줘', '배너 수정 20만원']) assert.equal(await got(script, text), 'card', text);
      for (const text of ['300만원 계산서 폐기해줘', '300만원 한 번 더 발행됐네 하나 지워줘', '300만원 하나 더 끊은 거 폐기해줘', '저번 계산서 250만원으로 다시 해줘', '병원 취소 30만원 계산서 끊어줘', '취소하고 새로 예약한 숙박비 30만원 계산서 끊어줘']) {
        assert.equal(await got(script, text), 'cancel_or_new', text);
        assert.equal(await got(script, text, '새로 발급하기'), 'card', text);
        assert.equal(await got(script, text, '취소하기'), 'amend', text);
      }
      assert.equal(await got(script, '거래 취소됐어', '응 계산서 끊어줘', '300만원'), 'cancel_or_new');
      assert.equal(await got(script, '전부 취소됐어', '새로 발급하지 말고 취소로 해줘 300만원'), 'cancel_or_new');
      for (const text of ['계산서 취소해줘', '금액 280만원으로 고쳐줘']) assert.equal(await got(script, text), 'amend', text);
    }
  });

  it('카드가 없는데 모델이 카드를 만들었다고 하면 한 번 더 부르고, 또 그러면 그 말을 전하지 않는다', async () => {
    const claim: Script = (_r, n) => say(n, 'did', '카드를 만들었어요. 맞으면 발급하기를 눌러 주세요.');
    const t = rig({ script: claim });
    const r = reply(await t.chat.send('한빛전자 30만원 끊어줘'));
    assert.deepEqual([r.text, r.show, t.reqs.length], ['제가 잘 못 알아들었어요. 조금만 다르게 말씀해 주실래요?', [], 2]);
    const again = rig({ script: (q, n) => (n === 1 ? claim(q, n) : q.replay.length ? claim(q, n) : call(n, 'invoice_draft', { counterparty: '[NAME_1]', amount: '[AMT_1]', vat: null, item: '자문' })) });
    assert.deepEqual(reply(await again.chat.send('한빛전자 30만원 끊어줘')).show.map((x) => x.type), ['card']);
  });

  it('취소했는지 묻는 말에는 고치는 카드 대신 발급 기록으로 답하고, 거래처를 말한 취소할 말에 모델이 거래처를 또 물으면 그 계산서를 띄운다', async () => {
    const amend: Script = (r, n) => (r.replay.length ? say(n, 'answer', '찾았어요.', ['r1']) : call(n, 'invoice_amend', { invoice: null, amount: null, vat: null, item: null, date_month_offset: null, date_day: null, counterparty: '[NAME_1]' }));
    assert.deepEqual(reply(await rig({ script: amend }).chat.send('한빛전자 계산서 취소했어?')).show.map((x) => x.type), ['table']);
    assert.deepEqual(reply(await rig({ script: (r, n) => (r.replay.length ? say(n, 'answer', '찾았어요.', ['r1']) : call(n, 'open_screen', { screen: 'issue' })) }).chat.send('한빛전자 계산서 취소했어?')).show.map((x) => x.type), ['table']);
    const copy = { ...COPY, issued: [{ counterpartyId: 'c1', counterparty: '한빛전자', date: '2026-11-03', supply: 3000000, tax: 300000, total: 3300000, approvalNo: '20261103-41000000-00000001' }] };
    assert.deepEqual(reply(await rig({ copy, script: (_r, n) => say(n, 'ask', '어느 거래처로 할까요?', [], 'counterparty') }).chat.send('한빛전자 두 번 끊었어')).show.map((x) => x.type), ['amend']);
  });

  it('카드에 못 쓰는 날짜를 말하면 모델에 앱이 정한 대로 알린다. 날짜가 없거나 이미 발급한 것을 날짜로 고른 말에는 알리지 않는다', async () => {
    const told = async (text: string) => {
      const t = rig({ script: (_r, n) => say(n, 'answer', '네.') });
      await t.chat.send(text);
      return t.reqs[0]!.text.includes('앱 판단: 오늘이 아닌 날짜를 말함.');
    };
    for (const text of ['A상사 261205 300만원', 'A상사 12/5 300만원', 'A상사 12월 5일자로 300만원 끊어줘', 'A상사 12월 5일자로 300만원 끊어줄래?']) assert.equal(await told(text), true, text);
    for (const text of ['A상사 300만원', 'A상사 300만원 오늘 날짜로', 'A상사 12월 5일 거 290만원으로 고쳐줘', 'A상사 12월 5일 계산서 얼마였어?', 'A상사 12월 5일 300만원짜리 두 번 끊었어', 'A상사 12월 5일 300만원 마이너스로 끊어줘', '12월 5일에 300만원 들어왔어?', '12월 5일에 A상사에서 300만원 들어왔어']) assert.equal(await told(text), false, text);
  });

  it('다 오지 않은 답에 도구 호출이 온전히 들어 있어도 카드로 만들지 않는다', () => {
    const item = { type: 'function_call', call_id: 'c1', name: 'invoice_draft', arguments: JSON.stringify({ counterparty: '[NAME_1]', amount: '[AMT_1]', vat: null, item: null, date_month_offset: null, date_day: null, quantity: null, unit_price: null }) };
    const got = (status: string, args = item.arguments) => parseRespond({ status, output: [{ item: { ...item, arguments: args }, tag: 'a'.repeat(64) }] }).status;
    assert.deepEqual([got('completed'), got('incomplete'), got(''), got('completed', item.arguments.slice(0, 40))], ['completed', 'error', 'error', 'error']);
  });

  it('한 턴이 길어지면 모델을 더 부르지 않고 이미 만든 카드로 답한다', async () => {
    const t = rig({ script: (r, n) => (t.tick(20_000), call(n, n === 1 ? 'invoice_draft' : 'receivables', n === 1 ? { counterparty: /\[NAME_\d+\]/.exec(r.text.split('사용자: ').at(-1)!)![0], amount: '[AMT_1]', vat: null, item: '디자인' } : { counterparty: null })) });
    const r = reply(await t.chat.send('A상사 디자인 300만원'));
    assert.equal(t.reqs.length, 2);
    assert.equal(r.show.filter((x) => x.type === 'card').length, 1);
    assert.equal(r.text, '카드를 만들었어요. 맞으면 발급하기를 눌러 주세요.');
  });

  it('한 턴이 길어져 멈췄는데 카드를 못 만든 거래처가 있으면 그 이름을 말한다', async () => {
    const run = async (text: string) => {
      const t = rig({ script: (r, n) => (t.tick(20_000), call(n, n === 1 ? 'invoice_draft' : 'receivables', n === 1 ? { counterparty: /\[NAME_\d+\]/.exec(r.text.split('사용자: ').at(-1)!)![0], amount: '[AMT_1]', vat: null, item: '디자인' } : { counterparty: null })) });
      return reply(await t.chat.send(text)).text;
    };
    const card = '카드를 만들었어요. 맞으면 발급하기를 눌러 주세요.';
    assert.equal(await run('A상사 디자인 300만원, 서울상사 디자인 200만원 끊어줘'), `${card} 서울상사 계산서는 아직 못 만들었어요. 다시 말씀해 주세요.`);
    assert.equal(await run('A상사 디자인 300만원 끊어줘, 서울상사 말고'), card);
  });

  it('같은 턴에 같은 도구를 같은 인자로 또 부르면 실행하지 않고 첫 결과로 답한다(카드가 두 장 생기지 않는다)', async () => {
    const args = { counterparty: '[NAME_1]', amount: '[AMT_1]', vat: null, item: null };
    const t = rig({ script: (r, n) => (r.replay.length >= 4 ? say(n, 'did', '카드를 만들었어요.') : call(n, 'invoice_draft', args)) });
    const r = reply(await t.chat.send('한빛전자에 55만원'));
    assert.equal((await t.chat.drafts()).length, 1);
    assert.equal(r.show.filter((x) => x.type === 'card').length, 1);
    assert.equal((t.reqs[2]!.replay[3] as { output: string }).output, (t.reqs[2]!.replay[1] as { output: string }).output);
  });

  it('모델이 답 없이 도구만 거듭 부르다 턴 상한에 닿으면, 이미 낸 결과를 고정 문장과 같이 보인다. 결과가 없으면 chat.turn_limit', async () => {
    const t = rig({ script: (_r, n) => call(n, 'receivables', { counterparty: n % 2 ? '[NAME_1]' : null }) });
    const r = reply(await t.chat.send('한빛전자 못 받은 돈'));
    assert.deepEqual([r.text, r.filtered, r.reply], [PHONE_NUMBER_TEXT, 'number', 'did']);
    assert.ok(r.show.length >= 1 && r.show.every((x) => x.type === 'table'));
    assert.equal(t.reqs.length, 4, '모델 호출은 툴셋 턴 상한까지');
    const u = rig({ copy: null, script: (_r, n) => call(n, 'draft_discard', { draft: `d${n}` }) });
    const e = await u.chat.send('카드 취소');
    assert.deepEqual([e.kind, e.kind === 'unavailable' && e.code], ['unavailable', 'chat.turn_limit']);
    const blank: Script = (_r, n) => (n === 2 ? call(n, 'cert_draft', { doc: 'x', purpose: null }) : call(n, 'invoice_draft', { counterparty: '[NAME_1]', amount: null, vat: null, item: null }));
    assert.equal(reply(await rig({ script: blank }).chat.send('한빛전자 계산서 끊어줘')).ask?.kind, 'amount');
    const minus = rig({ script: (_r, n) => call(n, 'draft_discard', { draft: `d${n}` }) });
    assert.equal(reply(await minus.chat.send('12월 6일 300만원 마이너스로 끊어줘')).ask?.kind, 'counterparty');
  });

  it('답 검사는 PC와 같다: 슬롯·토큰 밖 숫자는 문장만 버리고 표는 보인다, 세무 판단·식별자는 고정 문구, 모르는 토큰·ref는 chat.bad_response', async () => {
    const t = rig({ script: (_r, n) => say(n, 'answer', '합계는 1,705,000원이에요.', ['r1']) });
    const a = reply(await t.chat.send('한빛전자 발급 합계'));
    assert.deepEqual([a.text, a.filtered, a.show.length], [PHONE_NUMBER_TEXT, 'number', 1]);
    for (const loose of ['NAME_1로 끊은 기록이에요.', '{NAME_1}로 끊은 기록이에요.', '[NAME_1로 끊은 기록이에요.']) {
      t.setScript((_r, n) => say(n, 'answer', loose));
      assert.equal(reply(await t.chat.send('한빛전자 기록')).text, '한빛전자로 끊은 기록이에요.', loose);
    }
    t.setScript((_r, n) => say(n, 'answer', 'NAME_99로 끊은 기록이에요.'));
    assert.equal((await t.chat.send('한빛전자 기록')).kind, 'unavailable');
    t.setScript((_r, n) => say(n, 'answer', '부가세를 줄이려면 공제를 받으세요.'));
    assert.equal(reply(await t.chat.send('세금 줄이는 법')).filtered, 'advice');
    t.setScript((_r, n) => say(n, 'answer', '비밀번호를 입력하세요.'));
    assert.equal(reply(await t.chat.send('안 돼')).filtered, 'unsafe');
    for (const bad of [say(9, 'answer', '[NAME_99]예요.'), say(9, 'answer', '네', ['r77']), say(9, 'issue', '발급했어요.')]) {
      t.setScript(() => bad);
      const r = await t.chat.send('한빛전자');
      assert.deepEqual([r.kind, r.kind === 'unavailable' && r.code], ['unavailable', 'chat.bad_response']);
    }
    t.setScript((_r, n) => say(n, 'defer', '이번 달 매출 합계는 PC를 켜면 이어서 볼게요.'));
    const d = reply(await t.chat.send('이번 달 매출 얼마야'));
    assert.equal(d.reply, 'defer');
    assert.equal((await t.chat.messages()).at(-1)!.kind, 'defer');
  });

  it('PC 대화에서 실제 모델로 찾은 실패와 같은 규칙: 사장님이 쓴 달·날짜는 따라 써도 되고, 되묻기에 숫자가 섞이면 되묻기는 살리고, 틀린 슬롯·중괄호 토큰은 턴을 버리지 않는다', async () => {
    const t = rig({ script: (_r, n) => say(n, 'answer', '9월 기록을 표로 보여 드릴게요.', ['r1']) });
    const a = reply(await t.chat.send('한빛전자 9월 발급 기록'));
    assert.deepEqual([a.text, a.filtered, a.show.length], ['9월 기록을 표로 보여 드릴게요.', null, 1]);
    t.setScript((_r, n) => say(n, 'answer', '10월 기록을 표로 보여 드릴게요.', ['r1']));
    assert.deepEqual([reply(await t.chat.send('한빛전자 9월 발급 기록')).filtered], [null]);
    t.setScript((_r, n) => say(n, 'ask', '금액은 550000원이 맞나요, 아니면 다른 금액인가요?', [], 'amount'));
    const b = reply(await t.chat.send('서울상사에 끊어줘'));
    assert.deepEqual([b.text, b.filtered, b.ask?.kind], [PHONE_ASK_TEXT.amount, 'number', 'amount']);
    t.setScript((_r, n) => say(n, 'answer', '{r77.count}건이에요.'));
    const c = reply(await t.chat.send('안녕'));
    assert.deepEqual([c.text, c.filtered, c.show.length], [PHONE_FALLBACK_TEXT, 'slot', 0]);

    const u = rig({
      script: (r, n) => {
        if (!r.replay.length) return call(n, 'invoice_draft', { counterparty: '{NAME_1}', amount: '{AMT_1}', vat: null, item: null });
        const ref = /"ref":"(d\d+)"/.exec((r.replay[1] as { output: string }).output)![1]!;
        return say(n, 'ask', `{${ref}.first.supply}으로 카드를 만들었어요. 부가세는 별도인가요?`, [], 'vat');
      },
    });
    const d = reply(await u.chat.send('한빛전자에 55만원 끊어줘'));
    const card = d.show.find((x) => x.type === 'card');
    assert.ok(card && card.type === 'card', JSON.stringify(d));
    assert.deepEqual([card.draft.amount, d.text, d.filtered, d.ask], [550000, PHONE_NUMBER_TEXT, 'slot', null]);
    assertNoRaw(u.reqs);
    u.setScript((_r, n) => say(n, 'ask', '{d9.first.item} 품목이 맞나요?', [], 'item'));
    const e = reply(await u.chat.send('품목은 뭐였지'));
    assert.deepEqual([e.text, e.filtered, e.ask?.kind], [PHONE_ASK_TEXT.item, 'slot', 'item']);
  });

  it('사본에 없는 거래처: 사장님이 쓴 이름이면 화면 안내에 싣고, 모델에는 unknown_counterparty만 간다', async () => {
    const t = rig({ script: (r, n) => (r.replay.length ? say(n, 'ask', '어느 거래처인지 알려 주세요.', [], 'counterparty') : call(n, 'invoice_history', { counterparty: '가나다유통' })) });
    const r = reply(await t.chat.send('가나다유통 발급 기록'));
    assert.equal(r.unknown?.name, '가나다유통');
    assert.deepEqual(r.ask?.chips.map((c) => c.label), ['한빛전자', '서울상사', 'A상사']);
    assert.equal((t.reqs[1]!.replay[1] as { output: string }).output, '{"ref":null,"status":"unknown_counterparty","fields":null,"needs":null}');
  });

  it('게이트웨이 오류는 코드로 옮기고 그 턴은 기록하지 않는다. 예산을 다 쓴 세션은 닫고 다음 문장은 새 세션으로 간다', async () => {
    const t = rig({ script: () => ({ status: 'error', code: 'chat.weekly_limit' }) });
    const a = await t.chat.send('한빛전자');
    assert.deepEqual([a.kind, a.kind === 'unavailable' && [a.code, a.retry]], ['unavailable', ['chat.weekly_limit', false]]);
    assert.deepEqual(await t.chat.messages(), []);
    t.setScript(() => ({ status: 'error', code: 'chat.budget_exceeded', tokenInvalid: true }));
    await t.chat.send('한빛전자');
    t.setScript((_r, n) => say(n, 'smalltalk', '네.'));
    reply(await t.chat.send('안녕'));
    assert.equal(new Set(t.sessions).size, 2);
    const boom = rig();
    boom.ports.model.runToken = async () => {
      throw new PhoneChatError('chat.subscription_required');
    };
    const b = await boom.chat.send('안녕');
    assert.equal(b.kind === 'unavailable' && b.code, 'chat.subscription_required');
  });

  it('대화 범위는 게이트웨이가 예산을 다 썼다고 할 때만 바꾸고, 그 말은 새 범위로 한 번 더 보낸다', async () => {
    const t = rig();
    for (let i = 0; i < 25; i++) reply(await t.chat.send(`안녕 ${'가'.repeat(i + 1)}`));
    assert.equal(new Set(t.sessions).size, 1);
    let spent = true;
    t.setScript((_r, n) => (spent ? ((spent = false), { status: 'error', code: 'chat.budget_exceeded', tokenInvalid: true }) : say(n, 'smalltalk', '네.')));
    reply(await t.chat.send('안녕'));
    assert.equal(new Set(t.sessions).size, 2);
  });
});

describe('폰 대화: 접기와 PC로 되돌리기', () => {
  it(`사용자 턴이 ${PHONE_TURNS_MAX}을 넘으면 오래된 절반을 chat_digest로 한 번에 접고, 다음 호출은 [요약] + 남은 턴으로 간다`, async () => {
    const t = rig({
      script: (r, n) => (r.toolset === 'chat_digest' ? { status: 'completed', output: { summary: '[NAME_1]와 인사를 나눴다. {r1.count} 아직 끝나지 않은 일은 없다.' }, toolCalls: [], replay: [] } : say(n, 'smalltalk', '네.')),
    });
    for (let i = 1; i <= PHONE_TURNS_MAX + 1; i++) reply(await t.chat.send(`한빛전자 ${'가'.repeat(i)}`));
    await t.chat.messages();
    const digests = t.reqs.filter((r) => r.toolset === 'chat_digest');
    assert.equal(digests.length, 1);
    const d = digests[0]!.text;
    assert.match(d, /^\[대화\]\n\(11월 16일\) 사용자: \[NAME_\d+\] 가\n\(11월 16일\) 앱: 네\./);
    assert.equal(d.split('\n').filter((l) => l.includes('사용자:')).length, PHONE_TURNS_MAX / 2 + 1, '오래된 턴 11개(21 - 10)를 접는다');
    assertNoRaw([digests[0]!]);
    reply(await t.chat.send('서울상사는'));
    const text = t.reqs.at(-1)!.text;
    assert.match(text, /^\[요약\]\n\[NAME_\d+\]와 인사를 나눴다\. 아직 끝나지 않은 일은 없다\.\n\[앞 대화\]\n사용자: \[NAME_\d+\] 가{12}\n/, '슬롯은 요약에 옮기지 않는다');
    assert.equal(text.split('\n').filter((l) => l.startsWith('사용자:')).length, PHONE_TURNS_MAX / 2 + 1);
    assert.equal((await t.chat.messages()).length, (PHONE_TURNS_MAX + 2) * 2);
  });

  it('요약 호출이 실패하거나 요약에 식별자가 섞이면 요약 없이 접기만 한다', async () => {
    for (const bad of [{ status: 'error', code: 'chat.unavailable' } as const, { status: 'completed', output: { summary: '담당자 전화는 010-1234-5678이다.' }, toolCalls: [], replay: [] } as const]) {
      const t = rig({ script: (r, n) => (r.toolset === 'chat_digest' ? bad : say(n, 'smalltalk', '네.')) });
      for (let i = 1; i <= PHONE_TURNS_MAX + 1; i++) reply(await t.chat.send(`안녕 ${'가'.repeat(i)}`));
      reply(await t.chat.send('또 안녕'));
      const text = t.reqs.at(-1)!.text;
      assert.ok(!text.includes('[요약]'));
      assert.equal(text.split('\n').filter((l) => l.startsWith('사용자:')).length, PHONE_TURNS_MAX / 2 + 1);
    }
  });

  it('대화는 이 폰에만 둔다: 저장은 포트로만 하고 다시 열어도 이어진다. 실행 토큰은 저장하지 않는다', async () => {
    const t = rig({ script: (_r, n) => say(n, 'did', '[NAME_1] 건을 적어 뒀어요.') });
    await t.chat.send('한빛전자 건 메모');
    await t.chat.send('서울상사도');
    const before = await t.chat.messages();
    assert.deepEqual(before.map((m) => [m.from, m.text]), [['user', '한빛전자 건 메모'], ['app', '한빛전자 건을 적어 뒀어요.'], ['user', '서울상사도'], ['app', '한빛전자 건을 적어 뒀어요.']]);
    assert.ok(before.every((m) => !('origin' in m) && !('base' in m) && !('synced' in m)));
    for (const gone of ['pendingSync', 'acked', 'applyContext']) assert.equal((t.chat as unknown as Record<string, unknown>)[gone], undefined, gone);
    const again = rig({ stored: t.saved(), script: (_r, n) => say(n, 'smalltalk', '네.') });
    assert.deepEqual(await again.chat.messages(), before);
    reply(await again.chat.send('고마워'));
    assert.match(again.reqs[0]!.text, /^\[앞 대화\]\n사용자: \[NAME_\d+\] 건 메모\n앱: \[NAME_\d+\] 건을 적어 뒀어요\.\n사용자: \[NAME_\d+\]도\n/);
    assert.ok(!again.saved()!.includes('rt-chat_'), '실행 토큰은 저장하지 않는다');
  });
});

describe('가린 글 다시 쓰기', () => {
  it('capture → rebind: 다른 세션에서 같은 값은 그 세션의 토큰이 되고 레코드 묶음도 따라간다. 값 없는 토큰은 자리표시가 된다', () => {
    const a = new Redactor({ chatSessionId: 'chat_a' });
    a.addRecord({ recordId: 'cp:c9', names: ['다른상사'] });
    a.addRecord({ recordId: 'cp:c1', names: ['한빛전자'] });
    const masked = a.apply('한빛전자에 55만원', { frame: 'none' }).redacted;
    assert.equal(masked, '[NAME_2]에 [AMT_1]');
    const m = capture(a, masked)!;
    assert.deepEqual(m.e['[NAME_2]'], { k: 'NAME', v: '한빛전자', r: 'cp:c1' });
    const b = new Redactor({ chatSessionId: 'chat_b' });
    const again = rebind(b, m);
    assert.equal(again, '[NAME_1]에 [AMT_1]');
    assert.equal(b.map.recordOf('[NAME_1]'), 'cp:c1');
    assert.equal(b.map.token('NAME', '한빛전자'), '[NAME_1]', '같은 값은 같은 토큰');
    assert.equal(rebind(b, { t: '[NAME_5]는 모른다', e: {} }), '(가림)는 모른다');
    assert.equal(capture(a, '[NAME_77]'), null);
  });
});
