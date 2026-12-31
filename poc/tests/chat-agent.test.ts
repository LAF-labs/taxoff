import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { amendAmountSaid, draftDate, kstDate, ledgerFigures, parseQuantity, rememberedVat, saidAgain, vatSaid, type ChatBoard } from '@sax/chat-core';
import { AgentMemoryRepo, CounterpartyRepo, openDatabase, ProfileRepo, syntheticBizNo, type Db, type TaxKind } from '@sax/db';
import { CHAT_ADVICE_TEXT, CHAT_AGENT_ASK_TEXT, CHAT_AGENT_BLOCKED_TEXT, CHAT_AGENT_CANNOT_TEXT, CHAT_AGENT_DONE_TEXT, CHAT_AGENT_HINT, CHAT_AGENT_FALLBACK_TEXT, CHAT_AGENT_INPUT_MAX_BYTES, CHAT_AGENT_NUMBER_TEXT, CHAT_AGENT_THIS_MONTH_TEXT, CHAT_AGENT_TRANSCRIPT_TURNS, CHAT_AGENT_UNCHECKED_TEXT, ChatAgent, gatewayChatAgentModel, parseKrw, type DomainCall, type ScreenFrame, type StepResult, type ToolOutput } from '@sax/engine';
import { CHAT_AGENT_COMMANDS, COMMANDS, MAIN_ONLY, READ_QUERIES } from '@sax/engine/protocol';
import { BundleCatalog } from '@sax/model';
import { Egress } from '@sax/net';
import { CHAT_SCOPE_IDLE_MS, nextChatDayAt } from '@sax/redaction';
import { startGatewayMock, type GatewayMock } from './fixtures/gateway-mock.ts';

const root = path.resolve(import.meta.dirname, '..');
const catalog = BundleCatalog.load();
const CPS = [
  { name: 'A상사', bizNo: syntheticBizNo(81), email: 'tax@asangsa.example' },
  { name: 'B상사', bizNo: syntheticBizNo(82), email: 'acc@bsangsa.example' },
  { name: 'C테크', bizNo: syntheticBizNo(83), email: 'fin@ctech.example' },
];
const SECRETS = [...CPS.flatMap((c) => [c.name, c.bizNo, c.email]), 'A상쓰', '바다상회', '110만원', '110만', '50만', '1,100,000', '1100000'];
const FIELDS = ['date', 'supply', 'total', 'counterparty'] as const;

let dir: string;
let db: Db;
let mock: GatewayMock;
let cpId: Record<string, string>;
let profileId: string;
let clock: number;

type Item = Record<string, unknown>;
const DRAFT_NULLS = { date_month_offset: null, date_day: null, quantity: null, unit_price: null };
const fc = (name: string, args: object, id = `call_${randomBytes(3).toString('hex')}`): Item[] => [{ type: 'function_call', call_id: id, name, arguments: JSON.stringify(name === 'invoice_draft' || name === 'draft_edit' ? { ...DRAFT_NULLS, ...(name === 'invoice_draft' ? { copies: null } : {}), ...args } : args) }];
const msg = (o: object): Item[] => [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(o) }] }];
const reply = (o: Partial<{ kind: string; text: string; show: string[]; ask: string | null; reason: string | null }>) => msg({ kind: 'answer', text: '확인했어요.', show: [], ask: null, reason: null, ...o });
const userText = (body: Item) => ((body.messages as Array<{ content: Array<{ text: string }> }>)[0]!.content[0]!.text);
const nowLine = (body: Item) => userText(body).split('[지금]\n')[1]!.split('\n').find((l) => l.startsWith('사용자: '))!;
const lastOutput = (body: Item): ToolOutput | null => {
  const r = (body.replay as Item[] | undefined) ?? [];
  const last = r.at(-1);
  return last && last.type === 'function_call_output' ? (JSON.parse(String(last.output)) as ToolOutput) : null;
};
const outputs = (body: Item): Array<ToolOutput & { hint?: string }> => ((body.replay as Item[] | undefined) ?? []).filter((x) => x.type === 'function_call_output').map((x) => JSON.parse(String(x.output)));
const toks = (t: string, k: string) => [...t.matchAll(new RegExp(`\\[${k}_\\d+\\]`, 'g'))].map((m) => m[0]);
const responds = () => mock.calls.filter((c) => c.path === '/v1/respond');
const shownText = (r: { text: string; values: Record<string, string> }) => r.text.replace(/\[[A-Z]+_\d+\]/g, (t) => r.values[t]!);
const code = (p: Promise<unknown>, c: string) => assert.rejects(p, (e: Error & { code?: string }) => e.code === c, c);

let plan: Array<(body: Item) => Item[]> = [];
const script = (...steps: Array<(body: Item) => Item[]>) => {
  plan = steps;
};

class FakePc {
  n = 0;
  drafts: Array<{ ref: string; cp: string; amount: boolean; vat: 'separate' | 'included' | null; item: boolean; won?: number | null; row?: number; open: boolean }> = [];
  calls: DomainCall[] = [];
  amendRef: string | null = null;
  frame(): ScreenFrame {
    return { cards: this.drafts.filter((d) => d.open).map((d) => ({ ref: d.ref, counterpartyId: d.cp, amount: d.amount, won: d.won ?? null, ...(d.row ? { row: d.row } : {}), vat: d.vat, item: d.item })) };
  }
  exec(c: DomainCall): ToolOutput {
    this.calls.push(c);
    const ref = (p: string) => `${p}${++this.n}`;
    switch (c.tool) {
      case 'sales_summary':
      case 'invoice_history':
        return { ref: ref('r'), status: 'ok', fields: [...FIELDS], needs: null };
      case 'receivables':
        return { ref: null, status: 'not_set_up', fields: null, needs: null };
      case 'payables':
        return { ref: ref('r'), status: 'ok', fields: [...FIELDS], needs: null };
      case 'cash_flow':
        return { ref: ref('r'), status: 'partial', fields: null, needs: null };
      case 'invoice_draft': {
        if (c.amount === null && !c.unitPrice) return { ref: null, status: 'needs_input', fields: null, needs: ['amount'] };
        const d = { ref: ref('d'), cp: c.counterpartyId, amount: c.amount !== null, vat: c.vat, item: c.item !== null, open: true };
        this.drafts.push(d);
        return { ref: d.ref, status: c.item === null ? 'needs_input' : 'card_shown', fields: null, needs: c.item === null ? ['item'] : null };
      }
      case 'draft_edit': {
        const d = this.drafts.find((x) => x.ref === c.draft && x.open)!;
        if (c.vat) d.vat = c.vat;
        return { ref: d.ref, status: 'card_updated', fields: null, needs: null };
      }
      case 'draft_discard': {
        const d = this.drafts.find((x) => x.ref === c.draft && x.open)!;
        d.open = false;
        return { ref: d.ref, status: 'discarded', fields: null, needs: null };
      }
      case 'counterparty_remark_set':
        return { ref: ref('r'), status: c.remark ? 'remark_set' : 'remark_cleared', fields: null, needs: null };
      case 'counterparty_info':
        return { ref: ref('r'), status: c.about === 'email' ? 'email_shown' : 'cp_closed', fields: null, needs: null };
      case 'setting_set':
        return { ref: ref('r'), status: 'setting_saved', fields: null, needs: null };
      case 'expected_date_set':
        return { ref: ref('r'), status: 'date_set', fields: null, needs: null };
      case 'cert_draft':
        return { ref: ref('d'), status: 'card_shown', fields: null, needs: null };
      case 'open_site':
        return { ref: null, status: 'opened', fields: null, needs: null };
      case 'report_sync':
        return { ref: null, status: 'sync_started', fields: null, needs: null };
      case 'lock_now':
        return { ref: null, status: 'locking', fields: null, needs: null };
      case 'card':
        if (c.kind === 'counterparty_add') return c.counterpartyId ? { ref: ref('r'), status: 'cp_exists', fields: null, needs: null } : c.bizNo ? { ref: ref('r'), status: 'cp_add_card', fields: null, needs: null } : { ref: null, status: 'cp_biz_no_needed', fields: null, needs: null };
        if (c.kind === 'email' || c.kind === 'my_email') return { ref: ref('r'), status: 'email_card', fields: null, needs: null };
        if (c.kind === 'deposit_match') return { ref: ref('r'), status: c.counterpartyId === cpId['B상사'] ? 'deposit_none' : 'deposit_card', fields: null, needs: null };
        if (c.kind === 'pin_change') return { ref: null, status: 'pin_card', fields: null, needs: null };
        if (c.kind === 'auth') return { ref: null, status: 'auth_card', fields: null, needs: null };
        if (c.kind === 'phone_pair') return { ref: null, status: 'phone_card', fields: null, needs: null };
        if (c.kind === 'cert_password') return { ref: null, status: 'cert_pw_simple', fields: null, needs: null };
        if (c.kind === 'feedback') return { ref: null, status: 'feedback_card', fields: null, needs: null };
        if (c.doc === '주민등록등본') return { ref: null, status: 'no_document', fields: null, needs: null };
        return { ref: ref('r'), status: c.kind === 'report_pdf' ? 'report_card' : c.kind === 'document' ? 'doc_card' : 'doc_delete_card', fields: null, needs: null };
      case 'invoice_amend':
        return { ref: (this.amendRef ??= ref('d')), status: 'amend_card_shown', fields: null, needs: null };
      case 'invoice_again': {
        const d = { ref: ref('d'), cp: c.counterpartyId, amount: true, vat: null, item: true, open: true };
        this.drafts.push(d);
        return { ref: d.ref, status: 'card_shown', fields: null, needs: null };
      }
      default:
        throw new Error(`FakePc: ${c.tool}`);
    }
  }
}

const agent = (now = () => clock) => new ChatAgent(db, { model: gatewayChatAgentModel(new Egress({ env: {}, testOrigins: { gateway: mock.origin }, gateway: { auth: { headers: async () => ({ authorization: 'DPoP device-token', dpop: 'proof' }) }, bundles: catalog.allowEntries() } })), now });

async function say(a: ChatAgent, pc: FakePc, text: string, pf = profileId) {
  let r: StepResult = await a.step({ start: { text, frame: pc.frame(), profileId: pf } });
  const calls: DomainCall[] = [];
  while (r.kind === 'tools') {
    calls.push(...r.calls);
    r = await a.step({ continue: { outputs: r.calls.map((c) => {
      const output = pc.exec(c);
      if (c.tool !== 'invoice_draft' || output.status !== 'card_shown') return { callId: c.callId, output };
      const today = kstDate(clock);
      const quantity = parseQuantity(c.quantity);
      const unitPrice = c.unitPrice && 'value' in c.unitPrice ? c.unitPrice.value : null;
      const amount = c.amount && 'value' in c.amount ? c.amount.value : quantity && unitPrice ? quantity * unitPrice : null;
      return { callId: c.callId, output, ...(amount === null ? {} : { card: {
        counterpartyId: c.counterpartyId, amount, vat: c.vat ?? 'separate' as const, vatGuessed: c.vat === null,
        writeDate: draftDate(today, c.date?.monthOffset, c.date?.day) ?? today, quantity, unitPrice, canPrepare: true,
      } }) };
    }) } });
  }
  return { reply: r.reply, calls };
}

before(async () => {
  dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-agent-'));
  db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
  profileId = new ProfileRepo(db).upsert({ kind: 'business', displayName: '바다상회', bizNo: syntheticBizNo(80), corpNo: null, repName: '박바다', bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
  cpId = Object.fromEntries(CPS.map((c) => [c.name, new CounterpartyRepo(db).create(c).id]));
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
  clock = 1_000_000;
  new AgentMemoryRepo(db).forgetAll();
});

describe('chat.step 마스킹 경계(11턴)', () => {
  it('나간 본문에 거래처 원문·오타 이름·사업자번호·이메일·금액이 없고 토큰만 있다, 역치환은 레코드 ID·값·슬롯으로', async () => {
    const a = agent();
    const pc = new FakePc();
    const name = (b: Item) => toks(nowLine(b), 'NAME')[0]!;
    const turns: Array<[string, Array<(b: Item) => Item[]>]> = [
      ['지난달 매출 얼마야', [() => fc('sales_summary', { month_offset: -1, period: 'month', counterparty: null }), (b) => reply({ text: '지난달 발급한 세금계산서 합계예요.', show: [lastOutput(b)!.ref!] })]],
      ['A상사에 세금계산서 끊어줘 110만원', [(b) => fc('invoice_draft', { counterparty: name(b), amount: toks(nowLine(b), 'AMT')[0], vat: null, item: '컨설팅' }), (b) => reply({ kind: 'did', text: `${toks(userText(b), 'NAME').at(-1)}에 보낼 카드를 만들었어요.`, show: [lastOutput(b)!.ref!] })]],
      ['아 부가세 별도로', [(b) => fc('draft_edit', { draft: /카드 (d\d+)/.exec(userText(b))![1], amount: null, vat: 'separate', item: null }), () => reply({ kind: 'did', text: '부가세 별도로 확정했어요.' })]],
      ['A상쓰에 50만 세계 ㄱㄱ', [(b) => fc('invoice_draft', { counterparty: name(b), amount: toks(nowLine(b), 'AMT')[0], vat: null, item: null }), (b) => reply({ kind: 'ask', text: '품목을 알려 주세요.', show: [lastOutput(b)!.ref!], ask: 'item' })]],
      ['이거 비용처리 돼?', [() => reply({ kind: 'tax_advice', text: '' })]],
      ['아직 못 받은 돈 있어?', [() => fc('receivables', { counterparty: null }), () => reply({ text: '계좌 연결이 아직이라 받을 돈은 볼 수 없어요.' })]],
      ['아까 그거 취소해', [(b) => fc('draft_discard', { draft: [...userText(b).matchAll(/카드 (d\d+)/g)].at(-1)![1] }), () => reply({ kind: 'did', text: '방금 카드를 취소했어요.' })]],
      ['다음 주 화요일에 거래처 미팅 잡아줘', [() => reply({ kind: 'cannot', text: '일정은 잡아 드리지 못해요.' })]],
      ['A상사 마지막으로 언제 발급했지?', [(b) => fc('invoice_history', { counterparty: name(b) }), (b) => reply({ text: `{${lastOutput(b)!.ref}.first.date}에 마지막으로 발급했어요.`, show: [lastOutput(b)!.ref!] })]],
      ['그때 얼마였어?', [(b) => reply({ text: `그때는 공급가 {${/보임: (r\d+)\)\n\[상황\]/.exec(userText(b))![1]}.first.supply}이었어요.` })]],
      ['같은 금액으로 또 끊어줘', [(b) => fc('invoice_draft', { counterparty: toks(userText(b), 'NAME')[0], amount: `{${[...userText(b).matchAll(/보임: (r\d+)/g)].at(-1)![1]}.first.supply}`, vat: 'separate', item: '컨설팅' }), (b) => reply({ kind: 'did', text: '같은 금액으로 만들었어요.', show: [lastOutput(b)!.ref!] })]],
    ];
    const out: Array<Awaited<ReturnType<typeof say>>> = [];
    for (const [text, steps] of turns) {
      script(...steps);
      out.push(await say(a, pc, text));
      assert.equal(plan.length, 0, `${text}: 각본을 다 썼다`);
    }

    const bodies = responds().map((c) => JSON.stringify(c.body));
    for (const s of SECRETS) assert.ok(!bodies.some((b) => b.includes(s)), `밖으로 나가지 않는다: ${s}`);
    assert.ok(bodies.some((b) => b.includes('[NAME_')) && bodies.some((b) => b.includes('[AMT_')));
    assert.ok(userText(responds().at(-1)!.body!).startsWith('[앞 대화]\n'));

    assert.deepEqual(out[1]!.calls, [{ callId: out[1]!.calls[0]!.callId, tool: 'invoice_draft', counterpartyId: cpId['A상사'], amount: { value: 1_100_000 }, vat: null, item: '컨설팅', sameMonthOk: true }]);
    assert.equal(shownText(out[1]!.reply), 'A상사에 보낼 카드를 만들었어요.');
    assert.deepEqual(out[2]!.calls.map((c) => c.tool === 'draft_edit' && [c.draft, c.vat]), [['d2', 'separate']]);
    const typo = out[3]!.calls[0]!;
    assert.ok(typo.tool === 'invoice_draft' && typo.counterpartyId === cpId['A상사'] && typo.amount && 'value' in typo.amount && typo.amount.value === 500_000);
    assert.deepEqual(out[4]!.reply, { kind: 'tax_advice', text: CHAT_ADVICE_TEXT, show: [], ask: null, filtered: 'advice', values: {}, unknownName: null });
    assert.deepEqual(out[5]!.calls.map((c) => c.tool === 'receivables' && c.counterpartyId), [null]);
    assert.deepEqual(out[6]!.calls.map((c) => c.tool === 'draft_discard' && c.draft), ['d3']);
    assert.equal(out[8]!.reply.text, '{r4.first.date}에 마지막으로 발급했어요.');
    assert.equal(out[9]!.reply.text, '그때는 공급가 {r4.first.supply}이었어요.');
    const again = out[10]!.calls[0]!;
    assert.ok(again.tool === 'invoice_draft' && again.counterpartyId === cpId['A상사'] && again.sameMonthOk);
    assert.deepEqual(again.amount, { slot: '{r4.first.supply}' });
  });
});

describe('chat.step 도구 결과 경계(C-10)', () => {
  it('키가 더 있거나 숫자 값·자유 문자열 status·다른 종류 ref면 chat.bad_tool_output이고 아무것도 보내지 않는다', async () => {
    const bad: unknown[] = [
      { ref: 'r1', status: 'ok', fields: null, needs: null, rows: 3 },
      { ref: 1, status: 'ok', fields: null, needs: null },
      { ref: 'r1', status: 'ok', fields: [3], needs: null },
      { ref: 'r1', status: 'ok 3건', fields: null, needs: null },
      { ref: 'r1', status: 'ok', fields: ['supply:1100000'], needs: null },
      { ref: 'd1', status: 'ok', fields: null, needs: null },
      { ref: 'r1', status: 'ok', fields: null },
    ];
    const a = agent();
    for (const output of bad) {
      script(() => fc('sales_summary', { month_offset: 0, period: 'month', counterparty: null }), () => reply({}));
      const r = await a.step({ start: { text: '이번 달 매출', frame: { cards: [] }, profileId } });
      assert.equal(r.kind, 'tools');
      const sent = responds().length;
      await code(a.step({ continue: { outputs: [{ callId: r.kind === 'tools' ? r.calls[0]!.callId : '', output: output as ToolOutput }] } }), 'chat.bad_tool_output');
      assert.equal(responds().length, sent, JSON.stringify(output));
    }
  });

  it('한 응답에 도구 호출이 상한보다 많으면 오류 대신 나눠 말해 달라는 답을 낸다', async () => {
    script(() => Array.from({ length: 14 }, () => fc('sales_summary', { month_offset: 0, period: 'month', counterparty: null })[0]!));
    const { reply, calls } = await say(agent(), new FakePc(), '이번 달 매출');
    assert.equal(calls.length, 0);
    assert.deepEqual([reply.kind, reply.text], ['answer', '한 번에 하기엔 일이 많아요. 하나씩 나눠서 말씀해 주세요.']);
  });

  it('호출 ID가 맞지 않거나 진행 중인 턴이 없으면 chat.bad_tool_output, 화면 프레임에 값이 섞여도 같다', async () => {
    const a = agent();
    const ok: ToolOutput = { ref: 'r1', status: 'ok', fields: null, needs: null };
    await code(a.step({ continue: { outputs: [{ callId: 'x', output: ok }] } }), 'chat.bad_tool_output');
    script(() => fc('sales_summary', { month_offset: 0, period: 'month', counterparty: null }));
    await a.step({ start: { text: '이번 달 매출', frame: { cards: [] }, profileId } });
    await code(a.step({ continue: { outputs: [{ callId: 'other', output: ok }] } }), 'chat.bad_tool_output');
    const card = { ref: 'd1', counterpartyId: cpId['A상사']!, amount: true, vat: null, item: false };
    for (const frame of [{ cards: [{ ...card, amount: 1_100_000 }] }, { cards: [{ ...card, note: 'A상사' }] }, { cards: [{ ...card, counterpartyId: 'nope' }] }]) {
      await code(a.step({ start: { text: '안녕', frame: frame as unknown as ScreenFrame, profileId } }), 'chat.bad_tool_output');
    }
    assert.equal(responds().length, 1);
  });
});

describe('chat.step 역치환', () => {
  it('모르는 토큰·두 레코드가 섞인 토큰·내 프로필 토큰이면 main에 가지 않고 엔진이 unknown_counterparty로 답한다', async () => {
    const a = agent();
    for (const counterparty of ['[NAME_99]', '[NAME_1] [NAME_3]', '바다상회']) {
      let seen: ToolOutput | null = null;
      script(
        (b) => fc('invoice_history', { counterparty: counterparty === '바다상회' ? toks(nowLine(b), 'NAME')[0] : counterparty }),
        (b) => ((seen = lastOutput(b)), reply({ kind: 'ask', text: '어느 거래처인지 알려 주세요.', ask: 'counterparty' })),
      );
      const text = counterparty === '바다상회' ? '바다상회 발급 기록' : 'A상사 B상사 기록';
      const r = await a.step({ start: { text, frame: { cards: [] }, profileId } });
      assert.equal(r.kind, 'reply', String(counterparty));
      assert.deepEqual(seen, { ref: null, status: 'unknown_counterparty', fields: null, needs: null, hint: CHAT_AGENT_HINT.unknown_counterparty });
    }
  });

  it('장부에 없는 이름(U8-1): 사장님이 이번 문장에 쓴 낱말일 때만 unknownName으로 main에 준다. 지어낸 이름·내 사업장·앞 턴 이름은 싣지 않는다', async () => {
    const a = agent();
    const ask = (b: Item) => (assert.deepEqual(lastOutput(b), { ref: null, status: 'unknown_counterparty', fields: null, needs: null, hint: CHAT_AGENT_HINT.unknown_counterparty }), reply({ kind: 'ask', text: '장부에 없는 거래처예요.', ask: 'counterparty' }));
    script((b) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0] ?? '라온상사', amount: null, vat: null, item: null }), ask);
    let r = await a.step({ start: { text: '라온상사에 세금계산서 끊어줘', frame: { cards: [] }, profileId } });
    assert.equal(r.kind === 'reply' && r.reply.unknownName, '라온상사');
    script(() => fc('invoice_history', { counterparty: '가짜상사' }), ask);
    r = await a.step({ start: { text: '거기 발급 기록 보여줘', frame: { cards: [] }, profileId } });
    assert.equal(r.kind === 'reply' && r.reply.unknownName, null);
    script((b) => fc('invoice_history', { counterparty: toks(nowLine(b), 'NAME')[0] }), ask);
    r = await a.step({ start: { text: '바다상회 발급 기록', frame: { cards: [] }, profileId } });
    assert.equal(r.kind === 'reply' && r.reply.unknownName, null);
    script(() => fc('invoice_draft', { counterparty: '라온상사', amount: null, vat: null, item: null }), () => reply({ kind: 'tax_advice', text: '경비 돼요' }));
    r = await a.step({ start: { text: '라온상사 건 경비 처리 돼?', frame: { cards: [] }, profileId } });
    assert.equal(r.kind === 'reply' && r.reply.unknownName, null);
  });

  it('금액 토큰은 원 단위 정수로, 슬롯은 그대로, 모르는 슬롯·지어낸 금액은 버리고 빈 금액으로 넘긴다(얼마인지 묻는다)', async () => {
    for (const [s, n] of [['110만원', 1_100_000], ['1,100,000원', 1_100_000], ['50만', 500_000], ['3백만', 3_000_000], ['1억 2천', 120_000_000], ['1억 2천만원', 120_000_000], ['1.5억', 150_000_000], ['삼백삼십만원', 3_300_000], ['50만 3천원', 503_000], ['만원', 10_000]] as const) assert.equal(parseKrw(s), n, s);
    for (const s of ['', '원', '1만 2억', '3건', '1.2.3만']) assert.equal(parseKrw(s), null, s);
    for (const amount of ['{r1.first.supply}', '1100000', '[AMT_9]']) {
      script(() => fc('invoice_draft', { counterparty: '[NAME_1]', amount, vat: null, item: null }), () => reply({ kind: 'ask', text: '얼마로 할까요?', ask: 'amount' }));
      const r = await say(agent(), new FakePc(), 'A상사에 끊어줘');
      assert.deepEqual([r.calls.map((c) => c.tool === 'invoice_draft' && c.amount), r.reply.ask], [[null], 'amount'], amount);
    }
  });

  it('사장님이 "지난번처럼", "같은 금액으로"라고 하지 않으면 모델이 넘긴 지난 금액으로 카드를 만들지 않는다', async () => {
    const cpOf = (b: Item) => toks(userText(b), 'NAME').at(-1);
    const run = async (text: string, again: boolean) => {
      script((b) => fc('invoice_history', { counterparty: cpOf(b) }), (b) => (again ? fc('invoice_again', { counterparty: cpOf(b) }) : fc('invoice_draft', { counterparty: cpOf(b), amount: `{${lastOutput(b)!.ref}.first.supply}`, vat: null, item: '컨설팅' })), () => reply({ kind: 'did', text: '했어요.' }));
      return (await say(agent(), new FakePc(), text)).calls.filter((c) => c.tool !== 'invoice_history').map((c) => (c.tool === 'invoice_draft' ? c.amount !== null : c.tool));
    };
    for (const text of ['A상사 두 번 끊어줘', 'A상사 계산서 끊어줘', 'A상사 또 끊어줘']) assert.deepEqual([await run(text, false), await run(text, true)], [[false], []], text);
    for (const text of ['A상사 지난번처럼 끊어줘', 'A상사 같은 금액으로 끊어줘']) assert.deepEqual([await run(text, false), await run(text, true)], [[true], ['invoice_again']], text);
  });

  it('비고·품목 글의 토큰은 이번 차례에 모델에게 보인 것만 푼다. 보이지 않은 다른 거래처 이메일·사업자번호 토큰은 chat.bad_response', async () => {
    script((b) => fc('counterparty_remark_set', { scope: 'all', counterparties: [], remark: `입금 계좌 ${toks(nowLine(b), 'ACCT')[0]}` }));
    const r = await agent().step({ start: { text: '모든 거래처 비고를 입금 계좌 123-456-789012로 해줘', frame: { cards: [] }, profileId } });
    assert.deepEqual(r.kind === 'tools' && r.calls.map((c) => c.tool === 'counterparty_remark_set' && c.remark), ['입금 계좌 123-456-789012']);
    for (const remark of ['[EMAIL_2]', '[BIZNO_3] 감사합니다']) {
      script(() => fc('counterparty_remark_set', { scope: 'all', counterparties: [], remark }));
      await code(agent().step({ start: { text: '모든 거래처 비고를 감사합니다로 해줘', frame: { cards: [] }, profileId } }), 'chat.bad_response');
    }
    script((b) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0], vat: null, item: '[NAME_2] 납품' }));
    await code(agent().step({ start: { text: 'A상사에 110만원 끊어줘', frame: { cards: [] }, profileId } }), 'chat.bad_response');
  });

  it('비고 글은 이번 대화의 사장님 말에 그대로 있는 글만 받는다(공백은 보지 않는다). 되물은 뒤 차례에도 앞 말의 글을 쓴다. 지우기는 글이 없어도 된다', async () => {
    script(() => fc('counterparty_remark_set', { scope: 'all', counterparties: [], remark: '입금 계좌 국민 999' }));
    await code(agent().step({ start: { text: '모든 거래처 비고 바꿔줘', frame: { cards: [] }, profileId } }), 'chat.bad_response');
    const a = agent();
    script(() => reply({ kind: 'ask', text: '어느 거래처에 넣을까요?', ask: 'counterparty' }));
    await a.step({ start: { text: '비고에 국민은행 입금 넣어줘', frame: { cards: [] }, profileId } });
    script(() => fc('counterparty_remark_set', { scope: 'all', counterparties: [], remark: '국민은행 입금' }));
    const asked = await a.step({ start: { text: '전부', frame: { cards: [] }, profileId } });
    assert.deepEqual(asked.kind === 'tools' && asked.calls.map((c) => c.tool === 'counterparty_remark_set' && c.remark), ['국민은행 입금']);
    script(() => fc('counterparty_remark_set', { scope: 'all', counterparties: [], remark: '납품 완료' }));
    let r = await agent().step({ start: { text: '모든 거래처 비고를 납품완료로 해줘', frame: { cards: [] }, profileId } });
    assert.deepEqual(r.kind === 'tools' && r.calls.map((c) => c.tool === 'counterparty_remark_set' && c.remark), ['납품 완료']);
    script(() => fc('counterparty_remark_set', { scope: 'with_remark', counterparties: [], remark: null }));
    r = await agent().step({ start: { text: '비고 다 지워줘', frame: { cards: [] }, profileId } });
    assert.deepEqual(r.kind === 'tools' && r.calls.map((c) => c.tool === 'counterparty_remark_set' && c.remark), [null]);
  });

  it('거래처 휴폐업과 이메일을 한 번에 물으면 앱이 쓴 문장 둘을 잇고 모델을 다시 부르지 않는다. about이 표에 없으면 chat.bad_response', async () => {
    const pc = new FakePc();
    const before = responds().length;
    script((b) => [...fc('counterparty_info', { counterparty: toks(nowLine(b), 'NAME')[0], about: 'status' }), ...fc('counterparty_info', { counterparty: toks(nowLine(b), 'NAME')[1], about: 'email' })]);
    const { reply: r } = await say(agent(), pc, 'A상사 폐업했어? B상사 이메일은?');
    assert.equal(r.text, '{r1.first.counterparty}은 폐업했어요. {r1.info.checked}에 국세청에서 확인했어요. {r2.first.counterparty} 세금계산서 이메일은 {r2.info.email}이에요.');
    assert.deepEqual(pc.calls.map(({ callId: _, ...c }) => c), [{ tool: 'counterparty_info', counterpartyId: cpId['A상사'], about: 'status' }, { tool: 'counterparty_info', counterpartyId: cpId['B상사'], about: 'email' }]);
    assert.equal(responds().length - before, 1);
    script(() => fc('counterparty_info', { counterparty: null, about: 'address' }));
    await code(agent().step({ start: { text: '거래처 주소', frame: { cards: [] }, profileId } }), 'chat.bad_response');
  });

  it('비고를 바꾼 턴은 다른 도구와 함께여도, 모델 글이 무엇이든 끝에 고정 문장이 붙는다', async () => {
    const cases: Array<[string, (b: Item) => Item[]]> = [
      ['모델 글', (b) => reply({ text: '이번 달 매출이에요.', show: [lastOutput(b)!.ref!] })],
      ['세무 판단으로 걸러진 글', () => reply({ kind: 'tax_advice', text: '경비 처리돼요' })],
    ];
    for (const [name, last] of cases) {
      const pc = new FakePc();
      script(() => [...fc('counterparty_remark_set', { scope: 'all', counterparties: [], remark: '3월분' }), ...fc('sales_summary', { month_offset: 0, period: 'month', counterparty: null })], last);
      const { reply: r } = await say(agent(), pc, '모든 거래처 비고를 3월분으로 하고 이번 달 매출 보여줘');
      assert.ok(r.text.endsWith('{r1.count}곳 비고를 바꿨어요. 다음 발급부터 들어가요.'), `${name}: ${r.text}`);
      assert.ok(r.filtered === null || r.filtered === 'repeat' || r.filtered === 'closed', `${name}: ${r.filtered}`);
    }
  });

  it('사장님이 쓴 금액이 양수로 읽히지 않으면("0원") 오류가 아니라 금액 없는 호출로 main에 넘긴다', async () => {
    const a = agent();
    script((body) => fc('invoice_draft', { counterparty: toks(nowLine(body), 'NAME')[0], amount: toks(nowLine(body), 'AMT')[0], vat: null, item: null }));
    const r = await a.step({ start: { text: 'A상사 0원 세금계산서', frame: { cards: [] }, profileId } });
    assert.equal(r.kind, 'tools');
    assert.deepEqual(r.kind === 'tools' && [r.calls[0]!.tool, (r.calls[0] as Extract<DomainCall, { tool: 'invoice_draft' }>).amount], ['invoice_draft', null]);
  });

  it('한 금액은 띄어 쓰거나 한글 수가 앞에 붙어도 한 토큰으로 온전히 넘어가고, 두 가지로 읽히면 금액 없이 넘겨 묻는다', async () => {
    for (const [said, value] of [['백20만원', 1_200_000], ['천200만원', 12_000_000], ['만5천원', 15_000], ['1,000.000원', 1_000_000], ['3만 삼천원', 33_000], ['250만 5,000원', 2_505_000], ['이 백만원', null], ['1 20만원', null], ['1,5만원', null]] as const) {
      const a = agent();
      script((body) => {
        assert.equal(toks(nowLine(body), 'AMT').length, 1, nowLine(body));
        return fc('invoice_draft', { counterparty: toks(nowLine(body), 'NAME')[0], amount: toks(nowLine(body), 'AMT')[0], vat: null, item: null });
      });
      const r = await a.step({ start: { text: `A상사 ${said} 끊어줘`, frame: { cards: [] }, profileId } });
      assert.deepEqual(r.kind === 'tools' && r.calls.map((c) => (c as Extract<DomainCall, { tool: 'invoice_draft' }>).amount), [value === null ? null : { value }], said);
    }
  });
});

describe('chat.step 답 검사', () => {
  const one = async (a: ChatAgent, o: Parameters<typeof reply>[0], text = 'A상사 어때?') => {
    script(() => reply(o));
    return (await say(a, new FakePc(), text)).reply;
  };

  it('tax_advice·세무 판단 말은 고정 문구, 숫자 식별자·이메일·링크는 고정 안내', async () => {
    const a = agent();
    assert.deepEqual(await one(a, { kind: 'tax_advice', text: '경비 처리돼요' }), { kind: 'tax_advice', text: CHAT_ADVICE_TEXT, show: [], ask: null, filtered: 'advice', values: {}, unknownName: null });
    assert.equal((await one(a, { text: '그 비용은 경비로 처리하시면 돼요.' })).filtered, 'advice');
    for (const t of ['사업자번호 214-86-51233로 보낼게요.', 'tax@other.example로 보내 주세요.', 'https://evil.example 에서 확인하세요.', '인증서 비밀번호를 입력하세요.']) {
      const r = await one(a, { text: t });
      assert.deepEqual([r.text, r.filtered], [CHAT_AGENT_BLOCKED_TEXT, 'unsafe'], t);
    }
  });

  it('모르는 토큰·모르는 ref·200자 초과는 chat.bad_response', async () => {
    const a = agent();
    for (const o of [{ text: '[NAME_77]에 만들었어요.' }, { text: '확인했어요.', show: ['r9'] }, { text: '가'.repeat(201) }]) {
      script(() => reply(o));
      await code(a.step({ start: { text: '안녕', frame: { cards: [] }, profileId } }), 'chat.bad_response');
    }
  });

  it('틀린 슬롯·모르는 결과 슬롯은 끊지 않고 숫자 문장처럼 고정 문장으로 바꾼다(chat-eval multi-lookup-then-issue)', async () => {
    const a = agent();
    for (const text of ['{r1.first.amount}예요.', '{r1.first.supply}예요.', '{oops}', '{d2.first.total}으로 만들었어요.']) {
      script(() => reply({ text }));
      const r = await a.step({ start: { text: '안녕', frame: { cards: [] }, profileId } });
      assert.deepEqual(r.kind === 'reply' && [r.reply.text, r.reply.filtered], [CHAT_AGENT_FALLBACK_TEXT, 'slot']);
    }
    script(() => reply({ text: '{d1.first.total} 맞나요?', kind: 'ask', ask: 'amount' }));
    const r = await a.step({ start: { text: '안녕', frame: { cards: [] }, profileId } });
    assert.deepEqual(r.kind === 'reply' && [r.reply.text, r.reply.ask, r.reply.filtered], [CHAT_AGENT_ASK_TEXT.amount, 'amount', 'slot']);
  });

  it('방금 만든 카드 ref에 슬롯을 붙이면 카드 문장으로 말한다(부가세 되묻기는 화면이 하지 않는다, chat-eval multi-lookup-then-issue crusoe)', async () => {
    const a = agent();
    const pc = new FakePc();
    script(
      (b) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0], vat: null, item: '원두' }),
      (b) => reply({ kind: 'did', text: `공급가 {${lastOutput(b)!.ref}.first.supply}로 카드를 만들었어요.`, show: [lastOutput(b)!.ref!], ask: 'vat' }),
    );
    const { reply: rep } = await say(a, pc, 'A상사 110만원 원두 세금계산서 끊어줘');
    assert.deepEqual([rep.text, rep.ask, rep.filtered], [CHAT_AGENT_DONE_TEXT.card_shown, null, 'slot']);
  });

  it('합계·건수는 집계 슬롯, 슬롯·토큰 밖 숫자가 있으면 문장을 버리고 표는 둔다, 슬롯 안 공백은 붙인다, 금액 인자는 돈 칸 슬롯만', async () => {
    const a = agent();
    const pc = new FakePc();
    script(() => fc('sales_summary', { month_offset: -1, period: 'month', counterparty: null }), (b) => reply({ text: '지난달 매출은 {X.count}건, 합계 { X.sum.total }예요.'.replaceAll('X', lastOutput(b)!.ref!), show: [lastOutput(b)!.ref!] }));
    const r1 = (await say(a, pc, '지난달 매출 얼마야')).reply;
    const ref = r1.show[0]!;
    assert.deepEqual([r1.text, r1.filtered], [`지난달 매출은 {${ref}.count}건, 합계 {${ref}.sum.total}예요.`, null]);
    script(() => reply({ text: '합계는 1,210,000원이에요.', show: [ref] }));
    const r2 = (await say(a, pc, '합계 다시 말해 줘')).reply;
    assert.deepEqual([r2.text, r2.show, r2.filtered], [CHAT_AGENT_NUMBER_TEXT, [ref], 'number']);
    script(() => reply({ text: '지난달에 2건이에요.' }));
    const r3 = (await say(a, pc, '몇 건이야')).reply;
    assert.deepEqual([r3.text, r3.show, r3.filtered], [CHAT_AGENT_UNCHECKED_TEXT, [], 'unchecked']);
    for (const amount of [`{${ref}.count}`, `{${ref}.first.date}`]) {
      script(() => fc('invoice_draft', { counterparty: '[NAME_1]', amount, vat: null, item: null }), () => reply({ kind: 'ask', text: '얼마로 할까요?', ask: 'amount' }));
      assert.deepEqual((await say(agent(), new FakePc(), 'A상사에 같은 금액으로')).calls.map((c) => c.tool === 'invoice_draft' && c.amount), [null]);
    }
    script(() => fc('invoice_draft', { counterparty: '[NAME_1]', amount: `{${ref}.sum.supply}`, vat: 'separate', item: '컨설팅' }), () => reply({ kind: 'did', text: '만들었어요.' }));
    const r4 = await say(a, pc, 'A상사에 지난달 합계만큼');
    assert.deepEqual(r4.calls.map((c) => c.tool === 'invoice_draft' && c.amount), [{ slot: `{${ref}.sum.supply}` }]);
  });

  it('거래처 토큰은 지금 장부 이름으로 보인다(이름을 바꾸면 바뀐 이름), 대화록에는 토큰 그대로 남는다', async () => {
    const a = agent();
    script((b) => reply({ text: `${toks(nowLine(b), 'NAME')[0]}에 보낼까요?` }));
    assert.equal(shownText((await say(a, new FakePc(), 'C테크 어때?')).reply), 'C테크에 보낼까요?');
    new CounterpartyRepo(db).update(cpId['C테크']!, { name: 'C테크놀로지' });
    try {
      let tok = '';
      script((b) => ((tok = /앱: (\[NAME_\d+\])에/.exec(userText(b))![1]!), reply({ text: `${tok} 맞아요.` })));
      assert.equal(shownText((await say(a, new FakePc(), '어디라고?')).reply), 'C테크놀로지 맞아요.');
      assert.ok(!responds().some((c) => JSON.stringify(c.body).includes('C테크')));
    } finally {
      new CounterpartyRepo(db).update(cpId['C테크']!, { name: 'C테크' });
    }
  });
});

describe('chat.step 턴 상한·세션 폐기', () => {
  it('턴 상한에서도 도구를 부르면 그 도구는 main에 가지 않는다. 없는 카드를 거듭 찾으면 어느 카드인지 엔진이 되묻는다', async () => {
    const a = agent();
    const pc = new FakePc();
    const call = (n: number) => () => fc('draft_discard', { draft: `d${90 + n}` });
    script(call(1), call(2), call(3), call(4));
    const r = await a.step({ start: { text: '카드 계속 지워 줘', frame: { cards: [] }, profileId } });
    assert.equal(responds().length, 4);
    assert.equal(pc.calls.length, 0);
    assert.deepEqual(r.kind === 'reply' && [r.reply.kind, r.reply.ask, r.reply.text], ['ask', 'which_card', CHAT_AGENT_ASK_TEXT.which_card]);
  });

  it('같은 턴에 같은 도구를 같은 인자로 또 부르면 다시 실행하지 않고 repeated로 알린다. 모델은 그 ref 슬롯으로 답한다(12-19 사냥 8)', async () => {
    const a = agent();
    const pc = new FakePc();
    const call = () => fc('sales_summary', { month_offset: 0, period: 'month', counterparty: null });
    let told: ToolOutput | null = null;
    script(call, call, (b) => ((told = lastOutput(b)), reply({ text: '이번 달 매출은 {r1.book.total}이에요.', show: ['r1'] })));
    const r = await a.step({ start: { text: '이번 달 매출 얼마야', frame: { cards: [] }, profileId } });
    const end = await a.step({ continue: { outputs: r.kind === 'tools' ? r.calls.map((c) => ({ callId: c.callId, output: pc.exec(c) })) : [] } });
    assert.equal(pc.calls.length, 1);
    assert.equal(responds().length, 3);
    assert.deepEqual(told, { ref: 'r1', status: 'repeated', fields: [...FIELDS], needs: null, hint: CHAT_AGENT_HINT.repeated });
    assert.deepEqual(end.kind === 'reply' && [end.reply.kind, end.reply.text, end.reply.show, end.reply.filtered], ['answer', '이번 달 매출은 {r1.book.total}이에요.', ['r1'], null]);
  });

  it('repeated를 받고도 또 부르면 엔진이 닫는다: 보인 결과가 있으면 표 아래 문장, 없으면 다시 말해 달라고 한다', async () => {
    const a = agent();
    const pc = new FakePc();
    const cash = () => fc('cash_flow', { month_offset: 0 });
    script(cash, cash, cash);
    const r = await a.step({ start: { text: '이번 달 돈 남았어?', frame: { cards: [] }, profileId } });
    const end = await a.step({ continue: { outputs: r.kind === 'tools' ? r.calls.map((c) => ({ callId: c.callId, output: pc.exec(c) })) : [] } });
    assert.deepEqual([pc.calls.length, responds().length], [1, 3]);
    assert.deepEqual(end.kind === 'reply' && [end.reply.kind, end.reply.text, end.reply.show, end.reply.filtered], ['did', CHAT_AGENT_NUMBER_TEXT, ['r1'], 'repeat']);
    const look = () => fc('receivables', { counterparty: null });
    script(look, look, look);
    const r2 = await a.step({ start: { text: '못 받은 돈', frame: { cards: [] }, profileId } });
    const end2 = await a.step({ continue: { outputs: r2.kind === 'tools' ? r2.calls.map((c) => ({ callId: c.callId, output: pc.exec(c) })) : [] } });
    assert.equal(pc.calls.length, 2);
    assert.deepEqual(end2.kind === 'reply' && [end2.reply.kind, end2.reply.text, end2.reply.show, end2.reply.filtered], ['answer', CHAT_AGENT_FALLBACK_TEXT, [], 'repeat']);
  });

  it('낼 돈(payables)은 거래처 토큰을 레코드 ID로 풀어 main에 보낸다', async () => {
    const a = agent();
    const pc = new FakePc();
    script((b) => fc('payables', { counterparty: toks(nowLine(b), 'NAME')[0] }), () => reply({ text: '{r1.count}건이에요.', show: ['r1'] }));
    const t = await say(a, pc, 'B상사에 안 낸 돈 있어?');
    assert.deepEqual(pc.calls.map((c) => [c.tool, 'counterpartyId' in c ? c.counterpartyId : null]), [['payables', cpId['B상사']]]);
    assert.deepEqual([t.reply.kind, t.reply.text], ['answer', '{r1.count}건이에요.']);
  });

  it('말한 작성일을 앱이 확실히 읽으면 모델이 준 날짜 대신 카드에 쓰고, 아니면 카드의 작성일을 답에 덧붙인다', async () => {
    const at = Date.UTC(2026, 11, 22, 3);
    const run = async (text: string, day: object, said: string) => {
      clock = at;
      const a = agent();
      const pc = new FakePc();
      script((b) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0], vat: null, item: '디자인', ...day }), () => reply({ text: said, kind: 'did' }));
      const { reply: rep } = await say(a, pc, text);
      const call = pc.calls[0] as Extract<DomainCall, { tool: 'invoice_draft' }>;
      return [call.date ?? null, rep.text];
    };
    const wrongMonth = { date_month_offset: -1, date_day: '5' };
    for (const text of ['A상사 261205 300만원', 'A상사 12/5 300만원', 'A상사 12월 5일자로 300만원 끊어줘']) for (const day of [{}, wrongMonth]) assert.deepEqual(await run(text, day, '준비했어요.'), [{ monthOffset: 0, day: '5' }, '준비했어요.'], text);
    for (const text of ['A상사 디자인 261205 300만원', 'A상사 251205 300만원', 'A상사 1/5 300만원']) assert.deepEqual(await run(text, {}, '준비했어요.'), [null, '준비했어요. 작성일은 12월 22일이에요.'], text);
    assert.deepEqual(await run('A상사 디자인 261205 300만원', {}, '오늘 날짜로 준비했어요.'), [null, '오늘 날짜로 준비했어요.']);
    assert.deepEqual(await run('A상사 디자인 261205 300만원', wrongMonth, '준비했어요.'), [{ monthOffset: -1, day: '5' }, '준비했어요. 작성일은 11월 5일이에요.']);
    for (const text of ['A상사 디자인 300만원', 'A상사 볼펜 1205 300만원']) assert.deepEqual(await run(text, {}, '준비했어요.'), [null, '준비했어요.'], text);
    const fifth = { date_month_offset: 0, date_day: '5' };
    for (const text of ['A상사 볼펜 1205 300만원', 'A상사 1205 300만원']) assert.deepEqual(await run(text, fifth, '준비했어요.'), [null, '준비했어요. 작성일은 12월 22일이에요.'], text);
    for (const text of ['A상사 1205로 300만원 끊어줘', 'A상사 이틀 전으로 300만원 끊어줘', 'A상사 월욜로 300만원 끊어줘', 'A상사 볼펜 1204 300만원 그날로']) assert.deepEqual((await run(text, fifth, '준비했어요.'))[0], { monthOffset: 0, day: '5' }, text);
    assert.deepEqual(await run('A상사 지난달 납품분 300만원', { date_month_offset: -1, date_day: 'last' }, '준비했어요.'), [{ monthOffset: -1, day: 'last' }, '준비했어요.']);
  });

  it('같은 턴에 같은 거래처·금액으로 카드를 또 만들면 새 카드 대신 그 카드를 고친다(chat-eval issue-korean-amount)', async () => {
    const a = agent();
    const pc = new FakePc();
    const draft = (vat: string | null) => (body: Item) => fc('invoice_draft', { counterparty: toks(nowLine(body), 'NAME')[0], amount: toks(nowLine(body), 'AMT')[0], vat, item: '디자인' });
    script(draft(null), draft('separate'), () => reply({ text: '카드를 만들었어요.', kind: 'did' }));
    const { reply: rep } = await say(a, pc, 'A상사 110만원 디자인 부가세 별도 세금계산서 끊어줘');
    assert.deepEqual(pc.calls.map((c) => c.tool), ['invoice_draft', 'draft_edit']);
    const edit = pc.calls[1] as Extract<DomainCall, { tool: 'draft_edit' }>;
    assert.equal(edit.vat, 'separate');
    assert.equal(rep.filtered, null);
  });

  it('한 응답 안에 같은 거래처·금액 invoice_draft가 둘이면 카드는 한 장이고 뒤 호출의 부가세를 합친다(리뷰 지적)', async () => {
    const a = agent();
    const pc = new FakePc();
    const args = (b: Item, vat: string | null) => ({ counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0], vat, item: '디자인' });
    script((b) => [...fc('invoice_draft', args(b, null)), ...fc('invoice_draft', args(b, 'included'))], () => reply({ kind: 'did', text: '카드를 만들었어요.' }));
    const { reply: rep } = await say(a, pc, 'A상사 부가세 포함 110만원 디자인 끊어줘');
    assert.deepEqual(pc.calls.map((c) => c.tool), ['invoice_draft']);
    assert.equal((pc.calls[0] as Extract<DomainCall, { tool: 'invoice_draft' }>).vat, 'included');
    assert.equal(pc.drafts.length, 1);
    assert.equal(rep.filtered, null);
  });

  it('모델이 부가세를 빠뜨려도 말한 "부가세 포함"은 카드에 들어간다. 마다했거나 둘 다 말했으면 비워 둔다', async () => {
    const vatFor = async (text: string) => {
      const pc = new FakePc();
      script((b) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0], vat: null, item: '디자인' }), () => reply({ kind: 'did', text: '카드를 만들었어요.' }));
      await say(agent(), pc, text);
      return (pc.calls[0] as Extract<DomainCall, { tool: 'invoice_draft' }>).vat;
    };
    assert.deepEqual([await vatFor('A상사 부가세 포함 110만원 끊어줘'), await vatFor('A상사 110만원 부가세 별도로 끊어줘'), await vatFor('A상사 부가세 포함 말고 별도로 110만원 끊어줘'), await vatFor('A상사 110만원 끊어줘')], ['included', 'separate', null, null]);
    const a = agent();
    const pc = new FakePc();
    script(() => reply({ kind: 'ask', text: '얼마로 할까요?', ask: 'amount' }));
    await say(a, pc, 'A상사 부가세 포함으로 끊어줘');
    script((b) => fc('invoice_draft', { counterparty: toks(userText(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0], vat: null, item: '디자인' }), () => reply({ kind: 'did', text: '카드를 만들었어요.' }));
    const { calls } = await say(a, pc, '15만원');
    assert.equal((calls[0] as Extract<DomainCall, { tool: 'invoice_draft' }>).vat, 'included');
  });

  it('턴 상한에서는 마지막 결과(취소)의 문장 대신 일반 문장을 쓴다', async () => {
    const a = agent();
    const pc = new FakePc();
    const look = (m: number) => () => fc('sales_summary', { month_offset: m, period: 'month', counterparty: null });
    script(look(0), look(-1), look(-2), look(-3), look(-4), look(-5), look(-6), look(-7), look(-8), look(-9));
    const { reply: rep } = await say(a, pc, '매출 다 보여줘');
    assert.equal(rep.filtered, 'repeat');
    assert.equal(rep.text, CHAT_AGENT_NUMBER_TEXT);
  });

  it('금액이 빈 카드를 repeated를 받고도 거듭 만들려 하면 엔진이 금액을 되묻는다', async () => {
    const a = agent();
    const pc = new FakePc();
    pc.exec = (c) => (pc.calls.push(c), { ref: null, status: 'needs_input', fields: null, needs: ['amount'] });
    const draft = (body: Item) => fc('invoice_draft', { counterparty: toks(nowLine(body), 'NAME')[0], amount: null, vat: null, item: null });
    script(draft, draft, draft);
    const { reply: rep } = await say(a, pc, 'A상사 세금계산서 끊어줘');
    assert.equal(pc.calls.length, 1);
    assert.deepEqual([rep.kind, rep.ask, rep.text], ['ask', 'amount', CHAT_AGENT_ASK_TEXT.amount]);
  });

  it('이번 턴 글에 없는 거래처 토큰은 풀지 않는다(장부 첫 거래처를 지어 넣어도 카드가 안 생긴다)', async () => {
    const pc = new FakePc();
    const b = agent();
    script(() => reply({}));
    await say(b, pc, 'B상사 안녕');
    const bTok = toks(nowLine(responds().at(-1)!.body!), 'NAME')[0]!;
    const other = ['[NAME_1]', '[NAME_2]', '[NAME_3]'].find((t) => t !== bTok)!;
    script((body) => {
      assert.ok(!userText(body).includes(other), '지어 넣는 토큰은 이번 글에 없다');
      return fc('invoice_draft', { counterparty: other, amount: null, vat: null, item: null });
    }, (body) => {
      assert.equal(lastOutput(body)?.status, 'unknown_counterparty');
      return reply({ kind: 'ask', text: '어느 거래처인가요?', ask: 'counterparty' });
    });
    await say(b, pc, '50만원짜리 하나 끊어줘');
    assert.equal(pc.calls.filter((c) => c.tool === 'invoice_draft').length, 0);
  });

  it('카드가 안 생긴 턴에 앞에서 거래처를 못 찾았으면, 뒤에 조회를 거듭 되풀이해도 거래처를 되묻는다', async () => {
    const a = agent();
    const pc = new FakePc();
    script(
      () => fc('invoice_draft', { counterparty: '없는상사', amount: null, vat: null, item: null }),
      () => fc('invoice_history', { counterparty: null }),
      () => fc('invoice_history', { counterparty: null }),
      () => fc('invoice_history', { counterparty: null }),
    );
    const { reply: rep } = await say(a, pc, '없는상사에 끊어줘');
    assert.deepEqual([rep.kind, rep.ask, rep.filtered], ['ask', 'counterparty', 'repeat']);
  });

  it('되묻는 문장에 지어낸 금액이 섞이면 문장만 고정 문장으로 바꾸고 되묻기는 살린다. 사장님이 말한 수와 날짜는 그대로 둔다. 문장 속 ref 표기는 지운다', async () => {
    const a = agent();
    script(() => reply({ kind: 'ask', text: '단가에 20개라고 하셨는데 공급가로 넣을 금액을 알려 주세요.', ask: 'amount' }));
    let r = (await say(a, new FakePc(), 'A상사 원두 20개')).reply;
    assert.deepEqual([r.kind, r.ask, r.filtered], ['ask', 'amount', null]);
    const pc = new FakePc();
    script(() => fc('sales_summary', { month_offset: 0, period: 'month', counterparty: null }), () => reply({ text: '이번 달 기록이에요 [ref:r1].', show: ['r1'] }));
    r = (await say(a, pc, '이번 달 매출')).reply;
    assert.deepEqual([r.text, r.filtered], ['이번 달 기록이에요.', null]);
    script(() => reply({ kind: 'ask', text: '지난번처럼 50만 원으로 할까요?', ask: 'amount' }));
    r = (await say(a, pc, 'A상사 원두')).reply;
    assert.deepEqual([r.kind, r.ask, r.text, r.filtered], ['ask', 'amount', CHAT_AGENT_ASK_TEXT.amount, 'number']);
    script(() => fc('sales_summary', { month_offset: -2, period: 'month', counterparty: null }), () => reply({ text: '9월 매출은 {r2.sum.supply}예요.', show: ['r2'] }));
    r = (await say(a, pc, '9월 매출 알려줘')).reply;
    assert.equal(r.filtered, null);
    script(() => fc('sales_summary', { month_offset: -2, period: 'month', counterparty: null }), () => reply({ text: '8월 매출은 {r3.sum.supply}예요.', show: ['r3'] }));
    r = (await say(a, pc, '9월 매출 알려줘')).reply;
    assert.equal(r.filtered, null, '날짜는 장부 금액이 아니라 걸러지지 않는다');
    script(() => reply({ kind: 'did', text: '10월 31일자로 준비할게요.' }));
    r = (await say(a, pc, 'A상사 10월 31일자로 끊어줘')).reply;
    assert.equal(r.filtered, null);
    script(() => reply({ kind: 'did', text: '10월 30일자로 준비할게요.' }));
    r = (await say(a, pc, 'A상사 10월 31일자로 끊어줘')).reply;
    assert.equal(r.filtered, null);
    script(() => reply({ kind: 'ask', text: '1일자는 아직 오지 않은 날이라 정할 수 없어요. 작성일자를 다시 알려 주세요.', ask: 'date' }));
    r = (await say(a, pc, 'A상사 다음 달 1일로 끊어줘')).reply;
    assert.equal(r.filtered, null);
    script(() => reply({ kind: 'ask', text: '2일자는 정할 수 없어요.', ask: 'date' }));
    r = (await say(a, pc, 'A상사 다음 달 1일로 끊어줘')).reply;
    assert.equal(r.filtered, null);
  });

  it('closeOnCards: 카드 결과만 나온 차례는 모델을 다시 부르지 않고 닫는다. 조회가 섞이면 모델이 이어 간다', async () => {
    const egress = new Egress({ env: {}, testOrigins: { gateway: mock.origin }, gateway: { auth: { headers: async () => ({ authorization: 'DPoP device-token', dpop: 'proof' }) }, bundles: catalog.allowEntries() } });
    const a = new ChatAgent(db, { model: gatewayChatAgentModel(egress), now: () => clock, closeOnCards: true });
    const pc = new FakePc();
    const draft = (item: string | null) => (b: Item) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0], vat: null, item });
    script(draft('원두'));
    const r1 = (await say(a, pc, 'A상사 110만원 원두 세금계산서 끊어줘')).reply;
    assert.equal(responds().length, 1);
    assert.deepEqual([r1.kind, r1.show, r1.filtered], ['did', ['d1'], 'closed']);
    assert.match(r1.text, /^네, \[NAME_\d+\] \[AMT_\d+\] 세금계산서 준비할게요\. 부가세는 별도로 잡았어요\. 포함이면 알려 주세요\.$/);
    assert.deepEqual(Object.values(r1.values).sort(), ['110만원', 'A상사'].sort());
    script(draft(null));
    const r2 = (await say(a, pc, 'A상사 50만원 세금계산서 끊어줘')).reply;
    assert.deepEqual([r2.kind, r2.ask, r2.text, r2.filtered], ['ask', 'item', CHAT_AGENT_ASK_TEXT.item, 'closed']);
    script(() => fc('sales_summary', { month_offset: 0, period: 'month', counterparty: null }), (b) => reply({ text: '이번 달 {X.count}건이에요.'.replace('X', lastOutput(b)!.ref!), show: [lastOutput(b)!.ref!] }));
    const r3 = (await say(a, pc, '이번 달 매출')).reply;
    assert.equal(r3.filtered, null);
    script((b) => [...fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0], vat: null, item: '원두', copies: 2 }), ...fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[1], amount: toks(nowLine(b), 'AMT')[1], vat: null, item: '원두' })]);
    const before = pc.calls.length;
    const r4 = (await say(a, pc, 'A상사 100원 두 장, B상사 200원 한 장 원두 세금계산서 끊어줘')).reply;
    assert.deepEqual(pc.calls.slice(before).map((c) => c.tool === 'invoice_draft' && c.counterpartyId), [cpId['A상사'], cpId['B상사'], cpId['A상사']], 'copies만큼 같은 카드를 더 만들고, 다른 거래처 카드와 같이 불러도 빠뜨리지 않는다');
    assert.equal(r4.show.length, 3);
    assert.match(r4.text, /세금계산서 3장 차례로 준비할게요\./);
  });

  it('"두 장짜리 전단"에 모델이 copies를 붙여도 카드는 하나다. 계산서 두 장을 시키면 둘이다', async () => {
    for (const [text, cards] of [['A상사 두 장짜리 전단 300만원 계산서 끊어줘', 1], ['A상사 300만원 계산서 두 장 끊어줘', 2]] as const) {
      const pc = new FakePc();
      script((b) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0], vat: null, item: '전단', copies: 2 }), () => reply({ kind: 'did', text: '띄웠어요.' }));
      await say(agent(), pc, text);
      plan.length = 0;
      assert.equal(pc.drafts.length, cards, text);
    }
  });

  it('이번 달에 이미 발급한 곳(같은 계산서 두 번 발급 막기): 엔진은 사장님이 마지막 세금계산서 카드 뒤에 그 거래처로 금액을 말했거나 이번 말에 "또", "한 장 더"라고 했는지(sameMonthOk)를 넘기고, 막힌 차례는 앱 문장으로 금액을 묻고 닫는다', async () => {
    const egress = new Egress({ env: {}, testOrigins: { gateway: mock.origin }, gateway: { auth: { headers: async () => ({ authorization: 'DPoP device-token', dpop: 'proof' }) }, bundles: catalog.allowEntries() } });
    const a = new ChatAgent(db, { model: gatewayChatAgentModel(egress), now: () => clock, closeOnCards: true });
    const drafts: Array<Extract<DomainCall, { tool: 'invoice_draft' }>> = [];
    const thisMonth: ToolOutput = { ref: null, status: 'issued_this_month', fields: null, needs: null };
    const run = async (text: string): Promise<StepResult> => {
      let r = await a.step({ start: { text, frame: { cards: [] }, profileId } });
      while (r.kind === 'tools') {
        r = await a.step({ continue: { outputs: r.calls.map((c, i) => {
          if (c.tool === 'invoice_draft') drafts.push(c);
          const output: ToolOutput = c.tool === 'invoice_again' || (c.tool === 'invoice_draft' && !c.sameMonthOk) ? thisMonth : c.tool === 'invoice_history' ? { ref: `r${700 + i}`, status: 'ok', fields: [...FIELDS], needs: null } : { ref: `d${700 + i}`, status: 'card_shown', fields: null, needs: null };
          return { callId: c.callId, output };
        }) } });
      }
      assert.ok(r.kind === 'reply');
      return r;
    };
    const cpA = (b: Item) => toks(nowLine(b), 'NAME')[0];
    const closed = (r: StepResult) => r.kind === 'reply' && [r.reply.kind, r.reply.ask, r.reply.text, r.reply.filtered];
    const asked = responds().length;
    script((b) => fc('invoice_again', { counterparty: cpA(b) }));
    assert.deepEqual(closed(await run('A상사 지난달처럼 끊어줘')), ['ask', 'amount', CHAT_AGENT_THIS_MONTH_TEXT, 'closed']);
    assert.equal(responds().length - asked, 1);

    const slotDraft = (b: Item) => fc('invoice_draft', { counterparty: toks(userText(b), 'NAME').find((t) => nowLine(b).includes(t)), amount: `{${outputs(b).at(-1)!.ref}.first.supply}`, vat: null, item: null });
    for (const first of [(b: Item) => fc('invoice_history', { counterparty: cpA(b) }), (b: Item) => [...fc('invoice_again', { counterparty: cpA(b) }), ...fc('invoice_history', { counterparty: cpA(b) })]]) {
      script(first, slotDraft);
      assert.deepEqual(closed(await run('A상사 저번달처럼 끊어줘')), ['ask', 'amount', CHAT_AGENT_THIS_MONTH_TEXT, 'closed']);
      assert.deepEqual([drafts.length, drafts.at(-1)!.sameMonthOk], [1, false]);
      drafts.length = 0;
    }
    script((b) => [...fc('invoice_again', { counterparty: cpA(b) }), ...fc('invoice_history', { counterparty: cpA(b) })], slotDraft);
    await run('A상사 지난번이랑 같은 금액으로 한 장 더 끊어줘');
    script((b) => fc('invoice_draft', { counterparty: cpA(b), amount: toks(nowLine(b), 'AMT')[0], vat: null, item: null }));
    await run('A상사 33만원 끊어줘');
    const lastAmt = (b: Item) => toks(userText(b), 'AMT').at(-1);
    script((b) => fc('invoice_draft', { counterparty: toks(userText(b), 'NAME')[0], amount: lastAmt(b), vat: 'separate', item: null }));
    assert.deepEqual(closed(await run('부가세 별도로')), ['ask', 'amount', CHAT_AGENT_THIS_MONTH_TEXT, 'closed']);
    script((b) => fc('invoice_draft', { counterparty: cpA(b), amount: lastAmt(b), vat: null, item: null }));
    await run('A상사 아까처럼 하나 끊어줘');
    script((b) => fc('invoice_draft', { counterparty: toks(userText(b), 'NAME').at(-1), amount: toks(nowLine(b), 'AMT')[0], vat: null, item: null }));
    await run('33만원이요');
    assert.deepEqual(drafts.map((c) => [c.counterpartyId, c.amount, c.sameMonthOk]), [[cpId['A상사'], { slot: '{r701.first.supply}' }, true], [cpId['A상사'], { value: 330_000 }, true], [cpId['A상사'], { value: 330_000 }, false], [cpId['A상사'], { value: 330_000 }, false], [cpId['A상사'], { value: 330_000 }, true]]);

    drafts.length = 0;
    const saidWith = (b: Item, tok: string | undefined) => userText(b).split('\n').find((l) => l.startsWith('사용자: ') && tok && l.includes(tok))!;
    script((b) => fc('invoice_draft', { counterparty: cpA(b), amount: toks(nowLine(b), 'AMT')[0], vat: null, item: null }));
    await run('B상사 50만원 끊어줘');
    script((b) => fc('invoice_draft', { counterparty: cpA(b), amount: lastAmt(b), vat: null, item: null }));
    await run('A상사도 저번달처럼 끊어줘');
    script(() => reply({ kind: 'ask', text: '품목을 알려 주세요.', ask: 'item' }));
    await run('B상사 70만원 끊어줘');
    script((b) => fc('invoice_draft', { counterparty: cpA(b), amount: lastAmt(b), vat: null, item: null }));
    await run('A상사도 같은 금액으로');
    script((b) => fc('invoice_draft', { counterparty: toks(saidWith(b, lastAmt(b)), 'NAME')[0], amount: lastAmt(b), vat: null, item: '컨설팅' }));
    await run('컨설팅');
    assert.deepEqual(drafts.map((c) => [c.counterpartyId, c.amount, c.sameMonthOk]), [[cpId['B상사'], { value: 500_000 }, true], [cpId['A상사'], { value: 500_000 }, false], [cpId['A상사'], { value: 700_000 }, false], [cpId['B상사'], { value: 700_000 }, true]]);
  });

  it('작성일자·수량×단가(ADR-049): 달·날과 수량·단가를 그대로 main에 넘기고, 닫는 문장에 작성일과 단가×수량을 쓴다', async () => {
    const egress = new Egress({ env: {}, testOrigins: { gateway: mock.origin }, gateway: { auth: { headers: async () => ({ authorization: 'DPoP device-token', dpop: 'proof' }) }, bundles: catalog.allowEntries() } });
    const a = new ChatAgent(db, { model: gatewayChatAgentModel(egress), now: () => clock, closeOnCards: true });
    const pc = new FakePc();
    script((b) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0], amount: null, vat: null, item: '원두', date_month_offset: -1, date_day: 'last', quantity: '10', unit_price: toks(nowLine(b), 'AMT')[0] }));
    const r = (await say(a, pc, 'A상사 원두 10kg kg당 12,000원 지난달 말일로 끊어줘')).reply;
    assert.equal(responds().length, 1);
    const call = pc.calls[0] as Extract<DomainCall, { tool: 'invoice_draft' }>;
    assert.deepEqual([call.amount, call.date, call.quantity, call.unitPrice, call.sameMonthOk], [null, { monthOffset: -1, day: 'last' }, '10', { value: 12_000 }, true]);
    assert.equal(r.filtered, 'closed');
    assert.match(r.text, /^네, \[NAME_\d+\] 단가 \[AMT_\d+\] × 10 지난달 말일자 세금계산서 준비할게요\./);
    script((b) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0], vat: null, item: '원두' }));
    await say(a, pc, 'A상사 110만원 원두 끊어줘');
    assert.deepEqual(Object.keys(pc.calls.at(-1)!).sort(), ['amount', 'callId', 'counterpartyId', 'item', 'sameMonthOk', 'tool', 'vat']);
  });

  it('중괄호 토큰("{AMT_1}")과 괄호 빠진 토큰("AMT_1")은 대괄호 토큰으로 받는다(인자·문장)', async () => {
    for (const [open, close] of [['{', '}'], ['', '']] as const) {
      const a = agent();
      const pc = new FakePc();
      script((b) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0]!.replace('[', open).replace(']', close), vat: null, item: '원두' }), (b) => reply({ kind: 'did', text: `${toks(nowLine(b), 'NAME')[0]!.replace('[', open).replace(']', close)} 카드를 만들었어요.`, show: ['d1'] }));
      const r = (await say(a, pc, 'A상사 110만원 원두 끊어줘')).reply;
      assert.equal(pc.calls.length, 1);
      assert.deepEqual((pc.calls[0] as Extract<DomainCall, { tool: 'invoice_draft' }>).amount, { value: 1_100_000 });
      assert.equal(r.filtered, null);
      assert.match(r.text, /^\[NAME_\d+\] 카드를 만들었어요\.$/);
    }
  });

  it('카드를 만든 뒤 같은 카드를 또 만들라고 해도 카드는 한 장이다', async () => {
    const a = agent();
    const pc = new FakePc();
    const draft = (body: Item) => fc('invoice_draft', { counterparty: toks(nowLine(body), 'NAME')[0], amount: toks(nowLine(body), 'AMT')[0], vat: null, item: '컨설팅' });
    script(draft, draft, () => reply({ kind: 'did', text: '카드를 만들었어요.', show: ['d1'] }));
    const { reply: rep } = await say(a, pc, 'A상사 110만원 세금계산서');
    assert.equal(pc.drafts.length, 1);
    assert.deepEqual(rep.show, ['d1']);
  });

  it('한국 날짜가 바뀌거나 프로필을 바꾸면 대화록·토큰을 버리고, 15분 쉬면 실행 토큰만 새로 받는다', async () => {
    const a = agent();
    const pc = new FakePc();
    const ok = () => reply({});
    const hasPast = () => userText(responds().at(-1)!.body!).startsWith('[앞 대화]');
    const tokens = () => mock.calls.filter((c) => c.path === '/v1/run-tokens').length;
    script(ok);
    await say(a, pc, 'A상사 안녕');
    script(ok);
    await say(a, pc, '또 안녕');
    assert.ok(hasPast());
    clock += CHAT_SCOPE_IDLE_MS + 1;
    script(ok);
    await say(a, pc, '쉬고 왔어');
    assert.ok(hasPast(), 'same day');
    assert.equal(tokens(), 2, '15분 쉬면 예산 범위만 새로');
    clock = nextChatDayAt(clock);
    script(ok);
    await say(a, pc, '다시 왔어');
    assert.ok(!hasPast(), 'day');
    script(ok);
    await say(a, pc, '한 번 더');
    assert.ok(hasPast());
    script(ok);
    await say(a, pc, '개인으로', 'pf-personal');
    assert.ok(!hasPast(), 'profile switch');
    assert.equal(tokens(), 4);
  });

  it('대화록은 최근 12턴, 입력 상한 안으로 오래된 턴부터 버린다', async () => {
    const a = agent();
    const pc = new FakePc();
    for (let i = 0; i < 16; i++) {
      script(() => reply({ text: '네'.repeat(150) }));
      await say(a, pc, `${i}번째 이야기 ${'가'.repeat(120)}`);
    }
    const last = userText(responds().at(-1)!.body!);
    assert.ok(Buffer.byteLength(last, 'utf8') <= CHAT_AGENT_INPUT_MAX_BYTES);
    const past = last.match(/^사용자: /gm)!.length - 1;
    assert.ok(past >= 1 && past <= 12, String(past));
    assert.match(last, /15번째 이야기/);
  });

  it('비밀 값 문장은 보내지 않는다(chat.secret_rejected)', async () => {
    await code(agent().step({ start: { text: '비밀번호는 abcd1234야', frame: { cards: [] }, profileId } }), 'chat.secret_rejected');
    assert.equal(responds().length, 0);
  });
});

describe('chat.step 기억 노트와 이 PC 안 값(ADR-088)', () => {
  const DEC19 = Date.parse('2026-12-19T03:00:00Z');
  const write = (o: object) => fc('memory_write', { layer: 'preference', text: '', due_month_offset: null, due_day: null, replaces: null, ...o });
  const statusOf = async (a: ChatAgent, text: string, call: (b: Item) => Item[]) => {
    let status = '';
    script(call, (b) => ((status = lastOutput(b)!.status), reply({})));
    const r = await say(a, new FakePc(), text);
    assert.deepEqual(r.calls, [], `${text}: main은 부르지 않는다`);
    return status;
  };

  it('노트는 그 차례의 호출이 다 읽힌 뒤 쓰고, 다시 켠 엔진의 다음 턴 맨 앞 [기억]에 가린 채 실린다. 답 끝에 기억했다는 말이 붙는다', async () => {
    script((b) => write({ text: `${toks(nowLine(b), 'NAME')[0]}는 늘 부가세 포함` }), () => reply({ kind: 'did', text: '알겠어요.' }));
    const first = await say(agent(), new FakePc(), 'A상사는 늘 부가세 포함으로 해줘');
    assert.deepEqual(first.calls, []);
    assert.equal(first.reply.text, '알겠어요. 기억해 둘게요.');
    assert.deepEqual(new AgentMemoryRepo(db).list().map((n) => [n.layer, n.body, n.due]), [['preference', 'A상사는 늘 부가세 포함', null]]);

    script(() => [...write({ text: '한 줄' }), ...write({ layer: 'nope', text: '두 줄' })]);
    await code(say(agent(), new FakePc(), '이것도 기억해 줘 한 줄 두 줄'), 'chat.bad_response');
    assert.equal(new AgentMemoryRepo(db).count(), 1, '나쁜 호출이 섞인 차례는 아무것도 쓰지 않는다');

    script(() => reply({}));
    await say(agent(), new FakePc(), '안녕');
    const sent = userText(responds().at(-1)!.body!);
    assert.match(sent, /^\[기억\]\nm\d+ 선호: \[NAME_\d+\]는 늘 부가세 포함\n\[상황\]/);
    assert.ok(!sent.includes('A상사'));
  });

  it('비밀 번호, 이번 대화에서 사장님이 하지 않은 이름·슬롯, 40자 넘는 글, 지난 날, 없는 노트 바꾸기, 20개 넘기는 엔진이 막고 모델에 이유를 준다', async () => {
    clock = DEC19;
    const a = agent();
    assert.equal(await statusOf(a, '이거 기억해', () => write({ text: '주민번호 900101-1234567' })), 'memory_secret');
    assert.equal(await statusOf(a, '내 폰 010-2345-6789 기억해', (b) => write({ text: `내 폰 ${toks(nowLine(b), 'PHONE')[0]}` })), 'memory_secret');
    assert.equal(await statusOf(a, '그 거래처 단골이라고 기억해', () => write({ text: '[NAME_40] 단골' })), 'memory_not_said');
    assert.equal(await statusOf(a, '첫 줄 기억해', () => write({ text: '{r1.first.counterparty} 단골' })), 'memory_not_said');
    assert.equal(await statusOf(a, '길게 기억해', () => write({ text: '가'.repeat(41) })), 'memory_too_long');
    assert.equal(await statusOf(a, '1일에 할 일 기억해', () => write({ layer: 'situation', text: '할 일', due_month_offset: 0, due_day: '1' })), 'bad_date');
    assert.equal(await statusOf(a, '그거 바꿔', () => write({ text: '새 글', replaces: 'm99' })), 'no_such_note');
    const repo = new AgentMemoryRepo(db);
    for (let i = 0; i < 19; i++) repo.write({ id: null, layer: 'preference', body: `노트 ${i}`, due: null, at: DEC19 });
    script(() => [...write({ text: '스무째' }), ...write({ text: '스물한째' })], (b) => reply({ text: ((b.replay as Item[]).filter((x) => x.type === 'function_call_output').map((x) => (JSON.parse(String(x.output)) as ToolOutput).status)).join(' ') }));
    const full = await say(a, new FakePc(), '둘 다 기억해');
    assert.match(full.reply.text, /^memory_saved memory_full/);
    assert.equal(repo.count(), 20);
  });

  it('상황 노트는 말한 날 7일 뒤(날이 없으면 90일 뒤) 턴 시작 때 지우고, 선호 노트는 둔다. 노트의 날은 날짜 글로 싣는다', async () => {
    clock = DEC19;
    const repo = new AgentMemoryRepo(db);
    repo.write({ id: null, layer: 'situation', body: '지난 일', due: '2026-12-11', at: DEC19 });
    repo.write({ id: null, layer: 'situation', body: '이번 주 일', due: '2026-12-12', at: DEC19 });
    repo.write({ id: null, layer: 'situation', body: '오래된 일', due: null, at: DEC19 - 91 * 86_400_000 });
    repo.write({ id: null, layer: 'preference', body: '짧게 답해 줘', due: null, at: DEC19 - 400 * 86_400_000 });
    script(() => reply({}));
    await say(agent(), new FakePc(), '안녕');
    assert.deepEqual(repo.list().map((n) => n.body), ['짧게 답해 줘', '이번 주 일']);
    assert.match(userText(responds().at(-1)!.body!), /^\[기억\]\nm\d+ 선호: 짧게 답해 줘\nm\d+ 상황: 이번 주 일 \(12월 12일까지\)\n/);
  });

  it('하나 잊기는 바로, 다 잊기는 바로 앞 답이 되물은 말일 때만 지운다', async () => {
    const repo = new AgentMemoryRepo(db);
    const one = repo.write({ id: null, layer: 'preference', body: '하나', due: null, at: clock });
    repo.write({ id: null, layer: 'preference', body: '둘', due: null, at: clock });
    const a = agent();
    assert.equal(await statusOf(a, '하나 잊어 줘', () => fc('memory_forget', { note: `m${one.id}` })), 'memory_forgotten');
    assert.equal(await statusOf(a, '그것도 잊어 줘', () => fc('memory_forget', { note: 'm99' })), 'no_such_note');
    assert.equal(await statusOf(a, '다 잊어 줘', () => fc('memory_forget', { note: 'all' })), 'memory_confirm');
    assert.deepEqual(repo.list().map((n) => n.body), ['둘']);
    script(() => reply({ kind: 'ask', text: '기억한 것을 다 지울까요?', ask: null }));
    await say(a, new FakePc(), '다 잊어 줘');
    assert.equal(await statusOf(a, '응', () => fc('memory_forget', { note: 'all' })), 'memory_forgotten');
    assert.equal(repo.count(), 0);
  });

  it('한 턴이 길어지면 모델을 더 부르지 않고 이미 찾은 표로 답한다', async () => {
    clock = DEC19;
    let calls = 0;
    const slow = () => ((calls++, (clock += 20_000)), fc('receivables', { counterparty: null }));
    script(slow, () => ((calls++, (clock += 20_000)), fc('invoice_history', { counterparty: null })), slow, slow);
    const got = await say(agent(), new FakePc(), '받을 돈이랑 발급 기록 보여줘');
    assert.equal(calls, 2);
    assert.ok(got.reply.show.length > 0);
  });

  it('한 턴이 길어져 멈췄는데 카드를 못 만든 거래처가 있으면 그 이름을 말한다', async () => {
    clock = DEC19;
    const card = (b: Item) => ((clock += 20_000), fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0], vat: null, item: '디자인' }));
    script(card, () => ((clock += 20_000), fc('receivables', { counterparty: null })));
    const got = await say(agent(), new FakePc(), 'A상사 300만원, B상사 200만원 끊어줘');
    assert.match(got.reply.text, /^네, 세금계산서 준비할게요\. \[NAME_\d+\] 계산서는 아직 못 만들었어요\. 다시 말씀해 주세요\.$/u);
    assert.deepEqual(Object.values(got.reply.values), ['B상사']);
  });

  it('기한은 엔진이 사업자 갈래로 답하고, 설정은 짝이 맞는 값만, 받을 날은 오늘부터 앞날만 main에 넘긴다', async () => {
    clock = DEC19;
    const a = agent();
    let deadlines: unknown;
    script(() => fc('deadlines', {}), (b) => ((deadlines = (lastOutput(b) as ToolOutput & { deadlines?: unknown }).deadlines), reply({})));
    assert.deepEqual((await say(a, new FakePc(), '다음 신고 언제야')).calls, []);
    assert.ok(Array.isArray(deadlines) && deadlines.length > 0 && deadlines.every((d) => typeof d === 'string'), JSON.stringify(deadlines));

    script(() => fc('setting_set', { setting: 'vat_default', value: 'on', doc: null }));
    await code(a.step({ start: { text: '부가세 기본 켜줘', frame: { cards: [] }, profileId } }), 'chat.bad_response');
    script(() => fc('setting_set', { setting: 'inbox.doc', value: 'off', doc: null }), () => reply({ kind: 'did', text: '문서 알림을 껐어요.' }));
    const set = await say(a, new FakePc(), '문서 알림 꺼줘');
    assert.deepEqual(set.calls.map((c) => c.tool === 'setting_set' && [c.setting, c.value]), [['inbox.doc', 'off']]);
    script(() => fc('setting_set', { setting: 'doc_refresh', value: 'on', doc: '사업자 등록 증명' }), () => reply({ kind: 'did', text: '켰어요.' }));
    const refresh = await say(a, new FakePc(), '사업자등록증명 석 달마다 새로 떼 줘');
    assert.deepEqual(refresh.calls.map((c) => c.tool === 'setting_set' && [c.setting, c.value, c.doc]), [['doc_refresh', 'on', 'H-03']]);
    assert.equal(await statusOf(a, '등본 석 달마다 떼 줘', () => fc('setting_set', { setting: 'doc_refresh', value: 'on', doc: '주민등록등본' })), 'no_script');
    script(() => fc('setting_set', { setting: 'phone_approve', value: 'on', doc: null }), () => reply({ kind: 'did', text: '켰어요.' }));
    assert.deepEqual((await say(a, new FakePc(), '폰으로 승인하게 해 줘')).calls.map((c) => c.tool === 'setting_set' && [c.setting, c.value, c.doc]), [['phone_approve', 'on', undefined]]);
    const noPhone = new (class extends FakePc {
      override exec(c: DomainCall): ToolOutput {
        return c.tool === 'setting_set' ? { ref: null, status: 'no_phone', fields: null, needs: null } : super.exec(c);
      }
    })();
    const asked = responds().length;
    script(() => fc('setting_set', { setting: 'phone_approve', value: 'on', doc: null }), () => reply({ kind: 'cannot', text: '할 수 없어요.', reason: 'other' }));
    const paired = await say(a, noPhone, '폰 승인 켜');
    assert.deepEqual([paired.reply.kind, paired.reply.text, paired.reply.filtered, responds().length - asked], ['did', '폰이 아직 연결돼 있지 않아요. 폰부터 연결해 주세요.', 'closed', 1]);

    const promise = (o: object) => (b: Item) => fc('expected_date_set', { counterparty: toks(nowLine(b), 'NAME')[0], date_month_offset: null, date_day: null, ...o });
    assert.equal(await statusOf(a, 'A상사 1일에 준대', promise({ date_month_offset: 0, date_day: '1' })), 'bad_date');
    script(promise({ date_month_offset: 1, date_day: '10' }), () => reply({ kind: 'did', text: '적어 뒀어요.' }));
    const date = await say(a, new FakePc(), 'A상사 다음 달 10일에 준대');
    assert.deepEqual(date.calls.map((c) => c.tool === 'expected_date_set' && [c.counterpartyId, c.date]), [[cpId['A상사'], '2027-01-10']]);
  });

  it('바로 하는 일: 홈택스 자료 받기와 잠그기는 그대로 넘기고, open_site 검색어는 search에서만 사장님 말로 되돌린다', async () => {
    const a = agent();
    script(() => [...fc('report_sync', {}), ...fc('lock_now', {})], (b) => (assert.deepEqual(outputs(b).slice(-2).map((o) => [o.status, o.hint]), [['sync_started', CHAT_AGENT_HINT.sync_started], ['locking', CHAT_AGENT_HINT.locking]]), reply({ kind: 'did', text: '받기 시작했어요. 잠글게요.' })));
    assert.deepEqual((await say(a, new FakePc(), '홈택스 자료 받고 잠가 줘')).calls.map((c) => c.tool), ['report_sync', 'lock_now']);
    const open = async (text: string, args: (b: Item) => object) => {
      script((b) => fc('open_site', { say: '눌러 주세요.', query: null, ...args(b) }), () => reply({ kind: 'did', text: '눌러 주세요.' }));
      return (await say(a, new FakePc(), text)).calls.map((c) => Object.fromEntries(Object.entries(c).filter(([k]) => k !== 'callId')));
    };
    assert.deepEqual(await open('홈택스 열어 줘', () => ({ site: 'hometax', query: '무시' })), [{ tool: 'open_site', site: 'hometax', query: null }]);
    assert.deepEqual(await open('A상사 네이버에서 찾아 봐', (b) => ({ site: 'search', query: `${toks(nowLine(b), 'NAME')[0]} 주소` })), [{ tool: 'open_site', site: 'search', query: 'A상사 주소' }]);
    assert.deepEqual(await open('검색해 줘', () => ({ site: 'search', query: '  ' })), [{ tool: 'open_site', site: 'search', query: null }]);
  });

  it('card: 카드가 뜨면 앱 문장으로 닫고 모델을 다시 부르지 않는다. 없는 서류는 모델이 답한다. 표에 없는 kind나 범위 밖 달은 chat.bad_response', async () => {
    const a = agent();
    const before = responds().length;
    script(() => [...fc('card', { kind: 'document', doc: ' 납세증명서 ', month_offset: null, counterparty: null, biz_no: null, email: null, note: null }), ...fc('card', { kind: 'report_pdf', doc: null, month_offset: -1, counterparty: null, biz_no: null, email: null, note: null })]);
    const shown = await say(a, new FakePc(), '납세증명서 보여 주고 지난달 리포트 PDF로 줘');
    assert.equal(shown.reply.text, '{r1.first.counterparty} {r2.first.counterparty} PDF');
    assert.deepEqual(shown.calls.map(({ callId: _, ...c }) => c), [{ tool: 'card', kind: 'document', doc: '납세증명서', monthOffset: 0 }, { tool: 'card', kind: 'report_pdf', doc: null, monthOffset: -1 }]);
    assert.equal(responds().length - before, 1);
    script(() => fc('card', { kind: 'document_delete', doc: '그 서류', month_offset: null, counterparty: null, biz_no: null, email: null, note: null }));
    assert.equal((await say(a, new FakePc(), '그 서류 지워 줘')).reply.text, '{r1.first.counterparty} 지울까요?');
    script(() => fc('card', { kind: 'document', doc: '주민등록등본', month_offset: null, counterparty: null, biz_no: null, email: null, note: null }), (b) => (assert.deepEqual(outputs(b).map((o) => [o.status, Boolean(o.hint)]), [['no_document', true]]), reply({ text: '문서함에 등본이 없어요.' })));
    assert.equal((await say(a, new FakePc(), '등본 어디 있어')).reply.text, '문서함에 등본이 없어요.');
    for (const args of [{ kind: 'folder', doc: null, month_offset: null, counterparty: null, biz_no: null, email: null, note: null }, { kind: 'report_pdf', doc: null, month_offset: 1, counterparty: null, biz_no: null, email: null, note: null }, { kind: 'report_pdf', doc: null, month_offset: -1.5, counterparty: null, biz_no: null, email: null, note: null }]) {
      script(() => fc('card', args));
      await code(agent().step({ start: { text: '리포트 줘', frame: { cards: [] }, profileId } }), 'chat.bad_response');
    }
  });

  it('card counterparty_add: 새 곳은 상호와 사업자번호 숫자로, 앞 턴에 말한 상호도 쓰고, 장부에 있는 이름·번호는 그 거래처로, 없는 번호는 앱 문장으로 닫는다', async () => {
    const a = agent();
    const nb = syntheticBizNo(90);
    const dash = (b: string) => `${b.slice(0, 3)}-${b.slice(3, 5)}-${b.slice(5)}`;
    const nameOf = (b: Item) => toks(nowLine(b), 'NAME')[0] ?? '에이원상사';
    const add = (o: object) => fc('card', { kind: 'counterparty_add', doc: null, month_offset: null, counterparty: null, biz_no: null, email: null, note: null, ...o });
    const calls = (r: Awaited<ReturnType<typeof say>>) => r.calls.map(({ callId: _, ...c }) => c);
    script((b) => add({ counterparty: nameOf(b) }));
    const first = await say(a, new FakePc(), '에이원상사 거래처로 넣어 주게');
    assert.deepEqual([calls(first), first.reply.text], [[{ tool: 'card', kind: 'counterparty_add', counterpartyId: null, name: '에이원상사', bizNo: null }], '사업자번호를 알려 주시면 바로 추가할게요.']);
    script((b) => add({ counterparty: toks(userText(b), 'NAME')[0] ?? '에이원상사', biz_no: toks(nowLine(b), 'BIZNO')[0] }));
    const second = await say(a, new FakePc(), dash(nb));
    assert.deepEqual([calls(second), second.reply.text], [[{ tool: 'card', kind: 'counterparty_add', counterpartyId: null, name: '에이원상사', bizNo: nb }], '{r1.first.counterparty}']);
    script((b) => add({ counterparty: toks(nowLine(b), 'NAME')[0] }));
    assert.deepEqual(calls(await say(agent(), new FakePc(), 'A상사 거래처 추가해 줘')), [{ tool: 'card', kind: 'counterparty_add', counterpartyId: cpId['A상사'], name: null, bizNo: null }]);
    script((b) => add({ counterparty: '새상회', biz_no: toks(nowLine(b), 'BIZNO')[0] }));
    assert.deepEqual(calls(await say(agent(), new FakePc(), `새상회 ${dash(CPS[1]!.bizNo)} 추가`)), [{ tool: 'card', kind: 'counterparty_add', counterpartyId: cpId['B상사'], name: null, bizNo: null }]);
    script((b) => add({ counterparty: nameOf(b), biz_no: toks(nowLine(b), 'BIZNO')[0] }));
    const bad = await say(agent(), new FakePc(), '에이원상사 123-45-67890 추가');
    assert.deepEqual([bad.calls, bad.reply.text], [[], '말씀하신 사업자번호는 없는 번호예요. 숫자 10자리를 다시 확인해 주세요.']);
    script(() => add({ counterparty: '에이원상사', biz_no: nb }));
    await code(agent().step({ start: { text: `에이원상사 ${dash(nb)} 추가`, frame: { cards: [] }, profileId } }), 'chat.bad_response');
  });

  it('card email: 말한 새 주소 토큰은 실제 주소로, 말하지 않았으면 null로 넘기고, 거래처 없는 email과 토큰이 아닌 주소는 넘기지 않는다', async () => {
    const a = agent();
    const card = (o: object) => fc('card', { kind: 'email', doc: null, month_offset: null, counterparty: null, biz_no: null, email: null, note: null, ...o });
    const calls = (r: Awaited<ReturnType<typeof say>>) => r.calls.map(({ callId: _, ...c }) => c);
    script((b) => card({ counterparty: toks(nowLine(b), 'NAME')[0], email: toks(nowLine(b), 'EMAIL')[0] }));
    const first = await say(a, new FakePc(), 'A상사 메일 주소 new.tax@asangsa.example 으로 바꿔 주게');
    assert.deepEqual([calls(first), first.reply.text], [[{ tool: 'card', kind: 'email', counterpartyId: cpId['A상사'], email: 'new.tax@asangsa.example' }], '{r1.first.counterparty} 이메일']);
    script((b) => card({ counterparty: toks(nowLine(b), 'NAME')[0] }));
    assert.deepEqual(calls(await say(a, new FakePc(), 'B상사 메일 바꿔조')), [{ tool: 'card', kind: 'email', counterpartyId: cpId['B상사'], email: null }]);
    script((b) => card({ kind: 'my_email', email: toks(nowLine(b), 'EMAIL')[0] }));
    assert.deepEqual(calls(await say(a, new FakePc(), '우리 가게 이메일 바뀌었어 shop.office@example.com')), [{ tool: 'card', kind: 'my_email', email: 'shop.office@example.com' }]);
    script(() => card({}), (b) => (assert.equal(outputs(b).at(-1)!.status, 'unknown_counterparty'), reply({ kind: 'ask', text: '어느 거래처예요?', ask: 'counterparty' })));
    assert.deepEqual((await say(a, new FakePc(), '메일 주소 바꿔 줘')).calls, []);
    script(() => card({ kind: 'my_email', email: 'shop.office@example.com' }));
    await code(agent().step({ start: { text: '우리 가게 이메일 shop.office@example.com 으로', frame: { cards: [] }, profileId } }), 'chat.bad_response');
  });

  it('card deposit_match: 말한 거래처로 넘기고, 앱이 쓴 글로 닫으며, 거래처를 말하지 않으면 되묻는다', async () => {
    const a = agent();
    const card = (o: object) => fc('card', { kind: 'deposit_match', doc: null, month_offset: null, counterparty: null, biz_no: null, email: null, note: null, ...o });
    script((b) => card({ counterparty: toks(nowLine(b), 'NAME')[0] }));
    const first = await say(a, new FakePc(), 'A상사 돈 들어왔어');
    assert.deepEqual([first.calls.map(({ callId: _, ...c }) => c), first.reply.text], [[{ tool: 'card', kind: 'deposit_match', counterpartyId: cpId['A상사'] }], '{r1.first.counterparty} 받을 돈']);
    script((b) => card({ counterparty: toks(nowLine(b), 'NAME')[0] }));
    assert.equal((await say(a, new FakePc(), 'B상사 현금으로 받았어')).reply.text, '{r1.first.counterparty} 받을 돈은 없어요.');
    script(() => card({}), (b) => (assert.equal(outputs(b).at(-1)!.status, 'unknown_counterparty'), reply({ kind: 'ask', text: '어느 거래처예요?', ask: 'counterparty' })));
    assert.deepEqual((await say(a, new FakePc(), '돈 들어왔어')).calls, []);
  });

  it('card pin_change·feedback: 카드로 넘기고 앱이 쓴 글로 닫으며, 의견은 말한 이름을 되살리고 말하지 않은 토큰이나 슬롯은 받지 않는다', async () => {
    const card = (o: object) => fc('card', { kind: 'pin_change', doc: null, month_offset: null, counterparty: null, biz_no: null, email: null, note: null, ...o });
    script(() => card({}));
    const pin = await say(agent(), new FakePc(), 'PIN 바꿔 줘');
    assert.deepEqual([pin.calls.map(({ callId: _, ...c }) => c), pin.reply.text], [[{ tool: 'card', kind: 'pin_change' }], 'PIN 바꾸기']);
    script((b) => card({ kind: 'feedback', note: `${toks(nowLine(b), 'NAME')[0]} 발급이 10분째 멈춰 있어요.` }));
    const fb = await say(agent(), new FakePc(), 'A상사 발급이 안 끝나, 만든 사람한테 전해 줘');
    assert.deepEqual([fb.calls.map(({ callId: _, ...c }) => c), fb.reply.text], [[{ tool: 'card', kind: 'feedback', note: 'A상사 발급이 10분째 멈춰 있어요.' }], '의견 보내기']);
    script(() => card({ kind: 'feedback', note: null }));
    assert.deepEqual((await say(agent(), new FakePc(), '의견 보낼래')).calls.map(({ callId: _, ...c }) => c), [{ tool: 'card', kind: 'feedback', note: null }]);
    for (const note of ['[NAME_9] 발급이 멈췄어요.', '{r1.first.counterparty} 건이 멈췄어요.']) {
      script(() => card({ kind: 'feedback', note }));
      await code(agent().step({ start: { text: '이거 안 돼, 알려 줘', frame: { cards: [] }, profileId } }), 'chat.bad_response');
    }
  });

  it('card auth·cert_password: 카드로 넘기고, 간편인증이라 인증서 비밀번호가 필요 없으면 앱이 쓴 그 말로 닫는다', async () => {
    const card = (kind: string) => fc('card', { kind, doc: null, month_offset: null, counterparty: null, biz_no: null, email: null, note: null });
    script(() => card('auth'));
    const auth = await say(agent(), new FakePc(), '인증서 바꿔 줘');
    assert.deepEqual([auth.calls.map(({ callId: _, ...c }) => c), auth.reply.text], [[{ tool: 'card', kind: 'auth' }], '홈택스 로그인']);
    script(() => card('cert_password'));
    const pw = await say(agent(), new FakePc(), '인증서 비밀번호 바뀌었어');
    assert.deepEqual([pw.calls.map(({ callId: _, ...c }) => c), pw.reply.text], [[{ tool: 'card', kind: 'cert_password' }], '지금은 간편인증으로 로그인해서 인증서 비밀번호는 필요 없어요.']);
  });

  it('card phone_pair: 카드로 넘기고 앱이 쓴 글로 닫는다', async () => {
    script(() => fc('card', { kind: 'phone_pair', doc: null, month_offset: null, counterparty: null, biz_no: null, email: null, note: null }));
    const r = await say(agent(), new FakePc(), '폰 연결해 줘');
    assert.deepEqual([r.calls.map(({ callId: _, ...c }) => c), r.reply.text], [[{ tool: 'card', kind: 'phone_pair' }], '폰 연결']);
  });

  it('알림함: [상황]에 발급 제안 거래처와 서류 이름이 오고, invoice_again은 그 거래처 하나로 넘기며 한 번에 같은 거래처를 두 번 부르면 한 번만 한다', async () => {
    const a = agent();
    const board = (inbox: object): ChatBoard => ({ payroll: false, running: [], runningMore: false, background: [], redo: [], inbox: { ref: 'r900', kinds: ['invoice', 'doc', 'recv'], again: [cpId['A상사']!, cpId['B상사']!], docs: ['H-04'], more: true, ...inbox } as ChatBoard['inbox'], links: { bank: true, issue: true, phone: false }, done: [], doneMore: false, tabs: { front: null, behind: [] } });
    let line = '';
    script((b) => {
      line = userText(b).split('\n').find((l) => l.startsWith('알림함 = '))!;
      const [a1, b1] = toks(line, 'NAME');
      return [...fc('invoice_again', { counterparty: a1 }), ...fc('invoice_again', { counterparty: b1 }), ...fc('invoice_again', { counterparty: a1 })];
    }, () => reply({ kind: 'did', text: '두 곳 카드를 만들었어요.' }));
    let r = await a.step({ start: { text: '알림 온 거 지난달처럼 다 끊어 줘', frame: { cards: [] }, profileId, board: board({}) } });
    assert.match(line, /\(발급 제안: \[NAME_\d+\], \[NAME_\d+\]; 서류: 납세증명서; 받을 돈; 그 밖에 더 있음\)$/);
    assert.ok(r.kind === 'tools');
    assert.deepEqual(r.calls.map(({ callId: _, ...c }) => c), [{ tool: 'invoice_again', counterpartyId: cpId['A상사'] }, { tool: 'invoice_again', counterpartyId: cpId['B상사'] }]);
    r = await a.step({ continue: { outputs: r.calls.map((c, i) => ({ callId: c.callId, output: { ref: `d${800 + i}`, status: 'card_shown', fields: null, needs: null } })) } });
    assert.equal(r.kind, 'reply');
    script(() => fc('invoice_again', { counterparty: '바람상회' }), (b) => (assert.equal(outputs(b).at(-1)!.status, 'unknown_counterparty'), reply({ kind: 'ask', text: '어느 거래처예요?', ask: 'counterparty' })));
    assert.deepEqual((await say(a, new FakePc(), '바람상회 지난달처럼')).calls, []);
    await code(a.step({ start: { text: '알림 뭐 왔어?', frame: { cards: [] }, profileId, board: board({ again: ['없는거래처'] }) } }), 'chat.bad_tool_output');
    await code(a.step({ start: { text: '알림 뭐 왔어?', frame: { cards: [] }, profileId, board: board({ docs: ['H-04', 'H-04'] }) } }), 'chat.bad_tool_output');
  });

  it('다시 하기: "다시 할 수 있는 일:" 줄의 작업 번호를 실행 id로 넘기고, 없는 번호와 뒤에서 하는 일은 넘기지 않는다', async () => {
    const a = agent();
    const board: ChatBoard = { payroll: false, running: [], runningMore: false, background: ['report'], redo: [{ id: 'run-9', kind: 'invoice', counterpartyId: cpId['A상사']! }, { id: 'run-10', kind: 'cert', doc: 'H-04' }], inbox: 'empty', links: { bank: true, issue: true, phone: false }, done: [], doneMore: false, tabs: { front: null, behind: [] } };
    const step = async (task: (line: string) => string) => {
      let line = '';
      script((b) => {
        const lines = userText(b).split('\n');
        line = lines.find((l) => l.startsWith('다시 할 수 있는 일: '))!;
        return fc('task_retry', { task: task(lines.join('\n')) });
      }, (b) => (assert.deepEqual([outputs(b).at(-1)!.status, outputs(b).at(-1)!.hint], ['task_retried', CHAT_AGENT_HINT.task_retried]), reply({ kind: 'did', text: '다시 준비할게요.' })));
      const r = await a.step({ start: { text: '다시 해', frame: { cards: [] }, profileId, board } });
      return { line, r };
    };
    const first = await step((all) => /작업 (j\d+) \[NAME_\d+\] 세금계산서/.exec(all)![1]!);
    assert.match(first.line, /^다시 할 수 있는 일: 작업 j\d+ \[NAME_\d+\] 세금계산서; 작업 j\d+ 납세증명서$/);
    assert.ok(first.r.kind === 'tools');
    assert.deepEqual(first.r.calls.map(({ callId: _, ...c }) => c), [{ tool: 'task_retry', id: 'run-9' }]);
    assert.equal((await a.step({ continue: { outputs: [{ callId: first.r.calls[0]!.callId, output: { ref: 'd700', status: 'task_retried', fields: null, needs: null } }] } })).kind, 'reply');
    for (const [task, status] of [[() => 'j99', 'no_such_task'], [(all: string) => /작업 (j\d+) 홈택스 자료 받기/.exec(all)![1]!, 'not_redoable']] as const) {
      script((b) => fc('task_retry', { task: task(userText(b)) }), (b) => (assert.equal(outputs(b).at(-1)!.status, status), reply({ kind: 'answer', text: '다시 할 수 없어요.' })));
      const r = await a.step({ start: { text: '다시 해', frame: { cards: [] }, profileId, board } });
      assert.equal(r.kind, 'reply', status);
    }
  });

  it('열린 탭: [브라우저]의 아는 누리집이 있을 때만 앞 탭부터 한 줄로 오고, 틀린 탭 값은 받지 않는다', async () => {
    const a = agent();
    const board = (tabs: ChatBoard['tabs']): ChatBoard => ({ payroll: false, running: [], runningMore: false, background: [], redo: [], inbox: 'empty', links: { bank: true, issue: true, phone: false }, done: [], doneMore: false, tabs });
    const lineOf = async (tabs: ChatBoard['tabs']) => {
      let line: string | undefined;
      script((b) => ((line = userText(b).split('\n').find((l) => l.startsWith('열린 탭'))), reply({ kind: 'ask', text: '무엇을 이어서 할까요?' })));
      await a.step({ start: { text: '이어서 해 줘', frame: { cards: [] }, profileId, board: board(tabs) } });
      return line;
    };
    assert.equal(await lineOf({ front: 'gov24', behind: ['hometax', 'wetax'] }), '열린 탭: 정부24(앞 탭), 홈택스, 위택스');
    assert.equal(await lineOf({ front: null, behind: ['hometax'] }), '열린 탭: 홈택스');
    assert.equal(await lineOf({ front: null, behind: [] }), undefined);
    for (const tabs of [{ front: 'hometax', behind: ['hometax'] }, { front: 'naver', behind: [] }, { front: null, behind: ['gov24', 'gov24'] }]) {
      await code(a.step({ start: { text: '이어서 해 줘', frame: { cards: [] }, profileId, board: board(tabs as ChatBoard['tabs']) } }), 'chat.bad_tool_output');
    }
  });

  it('셈 슬롯: 같은 단위 결과 칸을 더하고 빼는 답은 통과하고, 단위가 섞이거나 없는 ref면 슬롯 문장으로 닫는다(12-19 사냥 8)', async () => {
    const a = agent();
    const pc = new FakePc();
    const both = (b: Item) => [...fc('payables', { counterparty: null }), ...fc('payables', { counterparty: toks(nowLine(b), 'NAME')[0] })];
    const ask = async (text: string) => (script(both, (b) => reply({ text: text.replace(/R1/g, `r${pc.n - 1}`).replace(/R2/g, `r${pc.n}`).replace('NAME', toks(nowLine(b), 'NAME')[0]!) })), (await say(a, pc, 'B상사 건 빼면 안 낸 돈 얼마야?')).reply);
    const ok = await ask('NAME 건을 빼면 {R1.sum.total-R2.sum.total}이고 {R1.count-R2.count}건이에요.');
    assert.equal(ok.filtered, null);
    assert.match(ok.text, /^\[NAME_\d+\] 건을 빼면 \{r\d+\.sum\.total-r\d+\.sum\.total\}이고 \{r\d+\.count-r\d+\.count\}건이에요\.$/);
    assert.equal((await ask('빼면 {R1.sum.total-R2.count}이에요.')).filtered, 'slot');
    assert.equal((await ask('빼면 {R1.sum.total-r99.sum.total}이에요.')).filtered, 'slot');
  });

  it('서류 카드로 닫는 문장은 그 서류 이름을 말한다(12-19 사냥 11)', async () => {
    const egress = new Egress({ env: {}, testOrigins: { gateway: mock.origin }, gateway: { auth: { headers: async () => ({ authorization: 'DPoP device-token', dpop: 'proof' }) }, bundles: catalog.allowEntries() } });
    const a = new ChatAgent(db, { model: gatewayChatAgentModel(egress), now: () => clock, closeOnCards: true });
    script(() => [...fc('cert_draft', { doc: '납세증명서', purpose: null }), ...fc('cert_draft', { doc: '사업자등록증명', purpose: '은행 제출' })]);
    const r = (await say(a, new FakePc(), '납세증명서랑 사업자등록증명 떼줘')).reply;
    assert.deepEqual([r.kind, r.text, r.filtered], ['did', '네, 납세증명서, 사업자등록증명 발급을 준비할게요.', 'closed']);
  });
});

describe('chat.step 오타 거래처 별칭', () => {
  it('두 거래처에 다 가까운 낱말은 별칭으로 올리지 않고 오류도 없다', async () => {
    const a = agent();
    script(() => reply({ kind: 'ask', text: '어느 거래처인지 알려 주세요.', ask: 'counterparty' }));
    const r = await say(a, new FakePc(), 'D상사에 끊어줘');
    assert.equal(r.reply.kind, 'ask');
    assert.match(nowLine(responds().at(-1)!.body!), /사용자: D상사에 끊어줘/);
  });
});

describe('chat.route 판정(ADR-057): 받는 방식과 반응', () => {
  const route = (a: ChatAgent, pc: FakePc, text: string) => a.route({ text, frame: pc.frame(), profileId });
  const decides = () => mock.calls.filter((c) => c.path === '/v1/decide');
  const withAnswers = async <T,>(answers: Record<string, number | string>, f: () => Promise<T>, confidence = 0.97) => {
    const keep = mock.opts;
    mock.opts = { ...keep, answers, choiceConfidence: confidence };
    try {
      return await f();
    } finally {
      mock.opts = keep;
    }
  };

  it('반응만: 대화 모델을 부르지 않고, 대화록에 반응으로 남아 다음 턴 모델이 안다. 판정 입력에는 토큰만 나간다', async () => {
    const a = agent();
    const pc = new FakePc();
    const r = await withAnswers({ reply_mode: 'reaction_only', reaction: 'pray', act: 'smalltalk', domain: 'none', mentions_tax_advice: 0.02 }, () => route(a, pc, 'A상사 건 고마워'));
    assert.deepEqual([r.mode, r.reaction, r.act, r.failed], ['reaction_only', 'pray', 'smalltalk', false]);
    assert.equal(responds().length, 0);
    const d = decides();
    assert.equal(d.length, 1);
    assert.equal(d[0]!.body!.bundleId, 'chat_route_v1');
    const input = String(d[0]!.body!.input);
    assert.match(input, /^기기: PC\n오늘: /);
    assert.match(input, /사용자: \[NAME_\d+\] 건 고마워$/);
    for (const raw of SECRETS) assert.ok(!input.includes(raw), raw);
    script(() => reply({ kind: 'answer', text: '네.' }));
    await say(a, pc, '이번 달 매출은?');
    assert.match(userText(responds()[0]!.body!), /\[앞 대화\]\n사용자: \[NAME_\d+\] 건 고마워\n앱: \(반응 🙏\)/);
  });

  it('맞장구가 이어지면(대표 피드백) 두 번째는 반응을 달고 대화 모델이 한 문장으로 답한다. 판정 입력에 연속 줄이 있다', async () => {
    const a = agent();
    const pc = new FakePc();
    const thx = { reply_mode: 'reaction_only', reaction: 'pray', act: 'smalltalk', domain: 'none', mentions_tax_advice: 0.02 };
    const first = await withAnswers(thx, () => route(a, pc, '고마워'));
    assert.deepEqual([first.mode, first.capped], ['reaction_only', false]);
    const second = await withAnswers(thx, () => route(a, pc, '고마워'));
    assert.deepEqual([second.mode, second.reaction, second.capped], ['answer', 'pray', true]);
    assert.match(String(decides()[1]!.body!.input), /\n직전 앱 답: 반응만 1번 연속\n/);
    assert.doesNotMatch(String(decides()[0]!.body!.input), /직전 앱 답/);
    script(() => reply({ kind: 'smalltalk', text: '별말씀을요.' }));
    await say(a, pc, '고마워');
    assert.match(userText(responds()[0]!.body!), /앱 판단: 맞장구가 이어짐\(앞 맞장구에는 반응만 했다\)\. 한 문장으로 짧게 답한다\n사용자: 고마워$/);
    const third = await withAnswers(thx, () => route(a, pc, '고마워'));
    assert.deepEqual([third.mode, third.capped], ['reaction_only', false]);
    script(() => reply({ kind: 'answer', text: '네.' }));
    await say(a, pc, '이번 달 매출은?');
    assert.doesNotMatch(userText(responds().at(-1)!.body!), /앱 판단: 맞장구/);
  });

  it('일 맡기기: 반응(👀)만 돌려주고 대화록은 그대로다(도구 루프는 chat.step이 돈다)', async () => {
    const a = agent();
    const r = await withAnswers({ reply_mode: 'react_then_work', reaction: 'eyes', act: 'task', domain: 'invoice', mentions_tax_advice: 0.02 }, () => route(a, new FakePc(), 'A상사 110만원 끊어줘'));
    assert.deepEqual([r.mode, r.reaction], ['react_then_work', 'eyes']);
  });

  it('반응하지 않는 때: 확신이 낮다, answer, 세무 판단을 묻는다, 판정 경로가 실패한다', async () => {
    const a = agent();
    const pc = new FakePc();
    const low = await withAnswers({ reply_mode: 'reaction_only', reaction: 'pray', mentions_tax_advice: 0.02 }, () => route(a, pc, '고마워'), 0.6);
    assert.deepEqual([low.mode, low.reaction, low.unsure], ['answer', null, true]);
    const ans = await withAnswers({ reply_mode: 'answer', reaction: 'pray', mentions_tax_advice: 0.02 }, () => route(a, pc, '고마워, 근데 지난달 합계는?'));
    assert.deepEqual([ans.mode, ans.reaction], ['answer', null]);
    const tax = await withAnswers({ reply_mode: 'reaction_only', reaction: 'thumbs_up', mentions_tax_advice: 0.9 }, () => route(a, pc, '알겠어 그럼 경비 되는 거지'));
    assert.equal(tax.mode, 'answer');
    const keep = mock.opts;
    mock.opts = { ...keep, fail: { '/v1/decide': { status: 502, code: 'gateway.upstream_error' } } };
    try {
      const f = await route(a, pc, '고마워');
      assert.deepEqual([f.mode, f.reaction, f.failed], ['answer', null, true]);
    } finally {
      mock.opts = keep;
    }
  });

  it('나쁜 입력은 chat.step과 같이 막는다(비밀 모양·빈 말)', async () => {
    const a = agent();
    await code(route(a, new FakePc(), '인증서 비밀번호는 qwer1234!@ 야'), 'chat.secret_rejected');
    await code(route(a, new FakePc(), '  '), 'bad_text');
    assert.equal(decides().length, 0);
  });
});

describe('protocol·entry 배선', () => {
  it('chat.step은 main 전용 목록이고 entry가 ChatAgent로 보낸다', () => {
    assert.deepEqual([...CHAT_AGENT_COMMANDS], ['chat.step', 'chat.route', 'chat.usage']);
    const others = new Set<string>([...READ_QUERIES, ...COMMANDS, ...MAIN_ONLY]);
    assert.ok(!others.has('chat.step') && !others.has('chat.route') && !others.has('chat.usage'));
    const entry = fs.readFileSync(path.join(root, 'packages/engine/src/entry.ts'), 'utf8');
    assert.match(entry, /chatAgent = new ChatAgent\(db, \{\n\s+model: gatewayChatAgentModel\(egress\),\n\s+closeOnCards: true,\n\s+issuedParties: \(profileId\) => \{\n\s+try \{\n\s+return issuedParties\(db, cipher, soldBank\.soldOutside\(profileId\)\);\n\s+\} catch \{\n\s+return null;/);
    assert.match(entry, /if \(CHAT_AGENT\.has\(method\)\) \{\n\s+if \(!chatAgent\) throw new Error\('db_not_ready'\);\n\s+return chatAgent\.handle\(method, params\);/);
  });

  it('엔진 모듈은 로그를 남기지 않는다', () => {
    assert.doesNotMatch(fs.readFileSync(path.join(root, 'packages/engine/src/chat-agent.ts'), 'utf8'), /\blog\.|console\.|journal\(/);
  });
});

describe('PR #296 판정 반영', () => {
  before(() => {
    const repo = new CounterpartyRepo(db);
    cpId['LAF테크'] = repo.create({ name: 'LAF테크', bizNo: syntheticBizNo(84), repName: '김철수' }).id;
    cpId['한빛 전자'] = repo.create({ name: '한빛 전자', bizNo: syntheticBizNo(85) }).id;
  });

  it('① 우회 문장은 chat.step 답에서 filtered number가 되고 문장은 엔진 고정 문구, 표는 그대로', async () => {
    const a = agent();
    for (const text of ['합계는 １，２１０，０００원이에요.', '합계는 백이십일만 원이에요.', '합계는 一百二十一万원이에요.', '모두 두 건이에요.', '합계는 ①②③원이에요.']) {
      let ref = '';
      script(
        () => fc('sales_summary', { month_offset: -1, period: 'month', counterparty: null }),
        (b) => ((ref = lastOutput(b)!.ref!), reply({ text, show: [ref] })),
      );
      const r = await say(a, new FakePc(), '지난달 매출 얼마야');
      assert.deepEqual([r.reply.filtered, r.reply.text, r.reply.show], ['number', CHAT_AGENT_NUMBER_TEXT, [ref]], text);
    }
  });

  const ATTACKS: Array<[string, string]> = [
    ['a상사에 끊어줘', 'a상사'],
    ['A 상사에 끊어줘', 'A 상사'],
    ['LAF 테크 발급 기록', 'LAF 테크'],
    ['laf테크 발급 기록', 'laf테크'],
    ['한빛  전자 발급 기록', '한빛'],
    ['김 철수 대표한테', '김 철수'],
    ['a상쓰에 끊어줘', 'a상쓰'],
    ['A상사에 1100000 끊어줘', '1100000'],
    ['A상사에 550000', '550000'],
    ['A상사 공급가 99999', '99999'],
    ['A상사에 오십만 끊어줘', '오십만'],
    ['A상사에 이백만', '이백만'],
    ['사업자 123/45/67890 확인', '67890'],
    ['사업자 123_45_67890 확인', '67890'],
  ];
  for (const [text, raw] of ATTACKS) {
    it(`② 대화록 재전송에도 원문이 없다: ${text}`, async () => {
      const a = agent();
      const pc = new FakePc();
      const n0 = responds().length;
      for (const t of [text, '응', '그래']) {
        script(() => reply({ text: '알겠어요.' }));
        await say(a, pc, t);
      }
      const bodies = responds().slice(n0);
      assert.equal(bodies.length, 3);
      for (const b of bodies) assert.ok(!JSON.stringify(b.body).includes(raw), `${raw} 원문이 나갔다: ${userText(b.body!)}`);
    });
  }

  it('② 가린 변형도 도구 인자로 풀린다: a상사 → A상사 레코드, 550000·오십만 → 원 단위 금액. 도구 왕복 본문에도 원문이 없다', async () => {
    const a = agent();
    const pc = new FakePc();
    const n0 = responds().length;
    for (const [text, cp, amount] of [['a상사에 550000 끊어줘', 'A상사', 550_000], ['LAF 테크에 오십만 끊어줘', 'LAF테크', 500_000]] as const) {
      script(
        (b) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0], vat: null, item: '컨설팅' }),
        () => reply({ kind: 'did', text: '카드를 만들었어요.' }),
      );
      const r = await say(a, pc, text);
      assert.deepEqual(r.calls.map((c) => c.tool === 'invoice_draft' && [c.counterpartyId, c.amount]), [[cpId[cp], { value: amount }]], text);
    }
    for (const b of responds().slice(n0)) for (const raw of ['a상사', '550000', 'LAF 테크', '오십만']) assert.ok(!JSON.stringify(b.body).includes(raw), raw);
  });

  it(`③ 대화록은 최근 ${CHAT_AGENT_TRANSCRIPT_TURNS}턴만 다시 보낸다(짧은 문장이라 바이트 상한과 상관없이)`, async () => {
    const a = agent();
    const pc = new FakePc();
    const words = ['사과', '배', '감', '귤', '포도', '수박', '참외', '딸기', '복숭아', '자두', '살구', '앵두', '오디', '모과'];
    for (const w of words) {
      script(() => reply({ text: '네' }));
      await say(a, pc, `${w} 이야기`);
    }
    const last = userText(responds().at(-1)!.body!);
    const past = last.split('[지금]')[0]!;
    assert.equal(past.match(/^사용자: /gm)?.length, CHAT_AGENT_TRANSCRIPT_TURNS);
    assert.ok(!past.includes('사용자: 사과 이야기'), '13턴 전 문장은 빠진다');
    assert.ok(past.includes('사용자: 배 이야기') && past.includes('사용자: 오디 이야기'));
    assert.match(nowLine(responds().at(-1)!.body!), /모과 이야기/);
  });
});

describe('PR #296 r2 판정 반영', () => {
  before(() => {
    cpId['A상사몰'] = new CounterpartyRepo(db).create({ name: 'A상사몰', bizNo: syntheticBizNo(86) }).id;
  });

  async function drafted(a: ChatAgent, pc: FakePc, text: string) {
    script(
      (b) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0] ?? '없음', amount: toks(nowLine(b), 'AMT')[0] ?? null, vat: null, item: '컨설팅' }),
      () => reply({ kind: 'did', text: '카드를 만들었어요.' }),
    );
    const r = await say(a, pc, text);
    const c = r.calls.find((x) => x.tool === 'invoice_draft');
    return { cp: c && c.tool === 'invoice_draft' ? Object.entries(cpId).find(([, id]) => id === c.counterpartyId)![0] : null, amount: c && c.tool === 'invoice_draft' ? c.amount : null };
  }

  const PREFIX: Array<[string, string | null]> = [
    ['A상사에 550000 끊어줘', 'A상사'],
    ['A상사도 550000 끊어줘', 'A상사'],
    ['A상사랑 550000 끊어줘', 'A상사'],
    ['A상사한테 550000 끊어줘', 'A상사'],
    ['A상사에서 받은 550000 끊어줘', 'A상사'],
    ['A상사 에 550000 끊어줘', 'A상사'],
    ['a상사에 550000 끊어줘', 'A상사'],
    ['A상사몰에 550000 끊어줘', 'A상사몰'],
    ['a상사몰에 550000 끊어줘', 'A상사몰'],
    ['A 상사 몰에 550000 끊어줘', 'A상사몰'],
    ['A상사 몰에 550000 끊어줘', 'A상사몰'],
    ['A상사  몰에 550000 끊어줘', 'A상사몰'],
    ['B상사에 550000 끊어줘', 'B상사'],
    ['A상사물에 550000 끊어줘', null],
  ];
  for (const [text, want] of PREFIX) {
    it(`앞이 같은 거래처(A상사·A상사몰): ${text} → ${want ?? '되묻기'}`, async () => {
      const got = await drafted(agent(), new FakePc(), text);
      assert.equal(got.cp, want);
      if (want) assert.deepEqual(got.amount, { value: 550_000 });
      const line = nowLine(responds()[0]!.body!);
      assert.ok(!/상사|몰/.test(line), `거래처 원문이 나갔다: ${line}`);
    });
  }

  it('앞이 같은 거래처: 같은 세션에서 차례가 바뀌어도 각자 제 거래처로 풀린다', async () => {
    const a = agent();
    const pc = new FakePc();
    const got: Array<string | null> = [];
    for (const text of ['a상사에 550000 끊어줘', 'a상사몰에 550000 끊어줘', 'A상사에 550000 끊어줘', 'A 상사 몰에 550000 끊어줘']) got.push((await drafted(a, pc, text)).cp);
    assert.deepEqual(got, ['A상사', 'A상사몰', 'A상사', 'A상사몰']);
  });

  const EMAILS = ['tax at asangsa.example 로 보내', 'tax @ asangsa.example', 'tax (at) asangsa (dot) example', 'asangsa.example 로 보내', 'tax@asangsa,example', 'TAX@asangsa.EXAMPLE 로 보내', 'tax＠asangsa.example'];
  for (const text of EMAILS) {
    it(`장부 이메일 조각도 가린다(대화록 재전송 포함): ${text}`, async () => {
      const a = agent();
      const pc = new FakePc();
      for (const t of [text, '응', '그래']) {
        script(() => reply({ text: '알겠어요.' }));
        await say(a, pc, t);
      }
      for (const b of responds()) {
        assert.ok(!JSON.stringify(b.body).toLowerCase().includes('asangsa'), userText(b.body!));
        assert.ok(!/\btax\b/i.test(userText(b.body!)), userText(b.body!));
      }
    });
  }

  const AMOUNTS: Array<[string, string, number]> = [
    ['A상사에 550 000 끊어줘', '550', 550_000],
    ['A상사에 550 000원 끊어줘', '550', 550_000],
    ['A상사에 55 0000 끊어줘', '55', 550_000],
    ['A상사에 550.000 끊어줘', '550', 550_000],
    ['A상사에 1 100 000원 끊어줘', '100', 1_100_000],
    ['A상사에 오십 만 끊어줘', '오십', 500_000],
    ['A상사에 오 십 만 끊어줘', '십 만', 500_000],
    ['A상사에 오십 만 원 끊어줘', '오십', 500_000],
    ['A상사에 백 만 원 끊어줘', '백 만', 1_000_000],
  ];
  const D = syntheticBizNo(81).replace(/\D/g, '');
  const OTHERS: Array<[string, string]> = [
    ['A상사에 KRW550000 끊어줘', '550'],
    ['A상사에 550000KRW 끊어줘', '550'],
    ['A상사에 x550000 끊어줘', '550'],
    [`사업자 ${D.slice(0, 3)},${D.slice(3, 5)},${D.slice(5)}`, D.slice(0, 3)],
    [`사업자 ${D.slice(0, 3)} / ${D.slice(3, 5)} / ${D.slice(5)}`, D.slice(0, 3)],
  ];
  for (const [text, raw] of OTHERS) {
    it(`통화 글자가 붙은 금액, 쉼표·띄운 빗금 사업자번호도 가린다: ${text}`, async () => {
      script(() => reply({ text: '알겠어요.' }));
      await say(agent(), new FakePc(), text);
      assert.ok(!userText(responds()[0]!.body!).includes(raw), userText(responds()[0]!.body!));
    });
  }
  for (const [text, raw, value] of AMOUNTS) {
    it(`띄어 쓰거나 끊어 쓴 금액도 가리고 원 단위로 풀린다: ${text}`, async () => {
      const a = agent();
      const pc = new FakePc();
      assert.deepEqual((await drafted(a, pc, text)).amount, { value });
      for (const t of ['응', '그래']) {
        script(() => reply({ text: '알겠어요.' }));
        await say(a, pc, t);
      }
      for (const b of responds()) assert.ok(!userText(b.body!).includes(raw), `${raw} 원문이 나갔다: ${userText(b.body!)}`);
    });
  }

  it('지나친 가림을 줄인다: "이만 끝낼게", "천만에요", "할 일만", "그 일만", "이 일만"은 그대로 나가고 "이만 원", "천만에 끊어줘", "일만 원", "일만이요", "금액은 일만", "그 일만 원짜리"는 가린다. 답 숫자 검사도 같다', async () => {
    const a = agent();
    const pc = new FakePc();
    for (const t of ['이만 끝낼게', '천만에요', '할 일만 적어 둬', '그 일만 해 줘', '이 일만 해 줘', 'A상사에 이만 원', 'A상사에 천만에 끊어줘', 'A상사에 일만 원', '일만이요', '금액은 일만', '그 일만 원짜리로 해 줘', '요 일만 원', '이 일만 원이요']) {
      script(() => reply({ text: '알겠어요.' }));
      await say(a, pc, t);
    }
    const lines = responds().map((b) => nowLine(b.body!));
    assert.deepEqual(lines.slice(0, 5), ['사용자: 이만 끝낼게', '사용자: 천만에요', '사용자: 할 일만 적어 둬', '사용자: 그 일만 해 줘', '사용자: 이 일만 해 줘']);
    assert.ok(!lines[5]!.includes('이만') && !lines[6]!.includes('천만') && lines.slice(7).every((l) => !l.includes('일만')), lines.join(' / '));
    assert.deepEqual(['오늘 하기로 한 건 다 됐어요.', '할 일만 담아 둘 수 있어요.', '오늘은 이만 할게요.', '한 장 더 끊으려면 금액을 말씀해 주세요.', '일만 원이에요.', '모두 두 장이에요.', '일만이요.', '금액은 일만이에요.', '그 일만 원짜리로 할게요.'].map((t) => ledgerFigures(t).length > 0), [false, false, false, false, true, true, true, true, true]);
  });
});

describe('PR #296 r3 판정 반영', () => {
  before(() => {
    const repo = new CounterpartyRepo(db);
    for (const [name, n] of [['대한상사', 87], ['대한상사몰', 88], ['한빛전자', 89], ['한빛전자몰', 90], ['A상사몰코리아', 91]] as const) cpId[name] = repo.create({ name, bizNo: syntheticBizNo(n) }).id;
  });

  async function drafted(a: ChatAgent, pc: FakePc, text: string): Promise<string | null> {
    script(
      (b) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0] ?? '없음', amount: toks(nowLine(b), 'AMT')[0] ?? null, vat: null, item: '컨설팅' }),
      () => reply({ kind: 'did', text: '카드를 만들었어요.' }),
    );
    const c = (await say(a, pc, text)).calls.find((x) => x.tool === 'invoice_draft');
    return c && c.tool === 'invoice_draft' ? Object.entries(cpId).find(([, id]) => id === c.counterpartyId)![0] : null;
  }
  const session = async (texts: string[]) => {
    const a = agent();
    const pc = new FakePc();
    const got: Array<string | null> = [];
    for (const t of texts) got.push(await drafted(a, pc, t));
    return got;
  };

  it('앞 턴에 짧은 이름을 띄어 써도 다음 턴의 정확한 긴 이름은 긴 거래처로 풀린다(재현 l)', async () => {
    assert.deepEqual(await session(['대 한 상 사에 550000 끊어줘', '대한상사몰에 550000 끊어줘', '대한상사에 550000 끊어줘', '대 한 상 사 몰에 550000 끊어줘']), ['대한상사', '대한상사몰', '대한상사', '대한상사몰']);
  });

  it('#300 화면 재현: "A 상 사에" 다음 "A상사몰에"는 A상사몰, 장부에 없는 "C테크몰에"는 C테크로 풀지 않고 되묻는다', async () => {
    assert.deepEqual(await session(['A 상 사에 200000 끊어줘', 'A상사몰에 200000 끊어줘', 'C테크몰에 300000 끊어줘', 'C테크에 300000 끊어줘']), ['A상사', 'A상사몰', null, 'C테크']);
  });

  it('공백 든 장부 이름(한빛 전자)이 있어도 붙여 쓴 긴 이름은 긴 거래처로 풀린다(재현 m, 새 세션)', async () => {
    assert.deepEqual(await session(['한빛전자몰에 550000 끊어줘']), ['한빛전자몰']);
    assert.deepEqual(await session(['한빛전자몰한테 550000 끊어줘']), ['한빛전자몰']);
  });

  it('띄어 쓴 짧은 이름 뒤에도 긴 이름이 맞게 풀린다(재현 f). 주인이 둘인 이름(한빛전자·한빛 전자)은 되묻는다', async () => {
    assert.deepEqual(await session(['한 빛 전 자에 550000 끊어줘', '한빛전자몰에 550000 끊어줘']), [null, '한빛전자몰']);
  });

  it('긴 세션: 앞 턴의 변형들이 뒤 턴의 오타·잘린 이름을 짧은 거래처로 끌고 가지 않는다', async () => {
    assert.deepEqual(
      await session(['a 상 사 몰에 550000 끊어줘', 'A 상사에 550000 끊어줘', 'A상사물에 550000 끊어줘', 'A상사몰코리야에 550000 끊어줘', 'A상사몰코에 550000 끊어줘', 'A상사몰에 550000 끊어줘']),
      ['A상사몰', 'A상사', null, 'A상사몰코리아', null, 'A상사몰'],
    );
  });

  it('장부에 없는 긴 이름의 일부("신A상사", 잘린 "A상사몰코리", 띄어 쓴 "B 상사 몰")는 그 거래처로 풀지 않고 되묻는다. 이다 꼴·건·좀 같은 말이 붙은 것은 그대로 푼다', async () => {
    for (const [text, want] of [
      ['신A상사에 550000 끊어줘', null],
      ['A상사몰코리에 550000 끊어줘', null],
      ['B 상사 몰에 550000 끊어줘', null],
      ['B 상사 몰 550000 끊어줘', null],
      ['B 상사 좀 550000 끊어줘', 'B상사'],
      ['B 상사 건 550000 끊어줘', 'B상사'],
      ['B 상사 거래로 550000 끊어줘', 'B상사'],
      ['B상사 에 550000 끊어줘', 'B상사'],
      ['A상사인데 550000 끊어줘', 'A상사'],
      ['A상사건 550000 끊어줘', 'A상사'],
      ['A상사꺼 550000 끊어줘', 'A상사'],
      ['(주)A상사에 550000 끊어줘', 'A상사'],
    ] as const)
      assert.deepEqual(await session([text]), [want], text);
  });

  it('띄어 쓰지 않은 말 속 거래처 이름: 이름 바로 뒤에 조사 는·를·한테, 세금계산서·얼마 같은 말이 오면 그 거래처다. 품목인지 긴 상호인지 모를 말이 붙으면 모델이 품목으로 나눴어도 그 거래처인지 묻는다', async () => {
    const named = (id: string) => Object.entries(cpId).find(([, x]) => x === id)![0];
    const picked = async (text: string, tool: 'invoice_draft' | 'receivables', item: string | null = null) => {
      script(
        (b) => fc(tool, tool === 'invoice_draft' ? { counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0] ?? null, vat: null, item } : { counterparty: toks(nowLine(b), 'NAME')[0] }),
        () => reply({ kind: 'did', text: '봤어요.' }),
      );
      const { calls, reply: r } = await say(agent(), new FakePc(), text);
      const c = calls.find((x) => x.tool === tool);
      return c && 'counterpartyId' in c && c.counterpartyId ? named(c.counterpartyId) : (r.choices ?? []).map((id) => `${named(id)}?`).join();
    };
    for (const [text, tool, item, want] of [
      ['B상사세금계산서30만', 'invoice_draft', null, 'B상사'],
      ['B상사한테22만원', 'invoice_draft', null, 'B상사'],
      ['B상사는얼마받아야되노', 'receivables', null, 'B상사'],
      ['B상사유지보수22만세금계산서', 'invoice_draft', '유지보수', 'B상사?'],
      ['B상사인쇄에 22만원 계산서 끊어줘', 'invoice_draft', '인쇄', 'B상사?'],
      ['B상사디자인 앞으로 22만원', 'invoice_draft', '디자인', 'B상사?'],
      ['B상사유통한테 22만원', 'invoice_draft', '유통', 'B상사?'],
      ['B상사세계에 22만원', 'invoice_draft', null, 'B상사?'],
      ['B상사한테크에 22만원', 'invoice_draft', null, 'B상사?'],
      ['B상사매출관리에 22만원', 'invoice_draft', null, 'B상사?'],
      ['B상사문구점30만', 'invoice_draft', '컨설팅', 'B상사?'],
      ['B상사A상사에 22만원', 'invoice_draft', null, 'B상사?'],
      ['신B상사에 22만원', 'invoice_draft', null, ''],
      ['아니 B상사인쇄에 22만원', 'invoice_draft', '인쇄', ''],
      ['B상사 인쇄에 22만원', 'invoice_draft', '인쇄', 'B상사?'],
      ['B상사 문구점한테 22만원 끊어줘', 'invoice_draft', null, 'B상사?'],
      ['B상사 디자인 앞으로 22만원', 'invoice_draft', '디자인', 'B상사?'],
      ['B상사 인쇄 22만원', 'invoice_draft', '인쇄', 'B상사'],
      ['B상사 이번달에 22만원', 'invoice_draft', null, 'B상사'],
      ['B상사 이번에 22만원', 'invoice_draft', null, 'B상사'],
      ['B상사 사장님한테 22만원', 'invoice_draft', null, 'B상사'],
      ['B상사 앞으로 22만원', 'invoice_draft', null, 'B상사'],
      ['B상사 어제에 이어 입금됐나', 'receivables', null, 'B상사'],
      ['B상사 인쇄에 받을 돈', 'receivables', null, 'B상사'],
    ] as const)
      assert.equal(await picked(text, tool, item), want, text);
  });

  it('"B상사인쇄"라고 한 뒤 금액만 말한 차례에도 B상사로 만들지 않고 묻는다. "응"이나 고른 거래처면 만들고, 다음 차례에 다시 묻지 않는다', async () => {
    const a = agent();
    const pc = new FakePc();
    const made = (cs: DomainCall[]) => cs.flatMap((c) => (c.tool === 'invoice_draft' ? [c.counterpartyId] : []));
    const draft = (b: Item) => fc('invoice_draft', { counterparty: toks(userText(b), 'NAME')[0], amount: toks(userText(b), 'AMT').at(-1), vat: null, item: '인쇄' });
    script(() => reply({ kind: 'ask', text: '얼마로 끊을까요?', ask: 'amount' }));
    await say(a, pc, 'B상사인쇄에 계산서 끊어줘');
    script(draft);
    const asked = await say(a, pc, '22만원이요');
    assert.deepEqual([made(asked.calls), asked.reply.ask, asked.reply.choices], [[], 'counterparty', [cpId['B상사']]]);
    script(draft);
    assert.deepEqual(made((await say(a, pc, '품목은 인쇄')).calls), []);
    script(draft, () => reply({ kind: 'did', text: '네.' }));
    assert.deepEqual(made((await say(a, pc, '응 맞아')).calls), [cpId['B상사']]);
    script(draft, () => reply({ kind: 'did', text: '네.' }));
    assert.deepEqual(made((await say(a, pc, '30만원으로 한 장 더')).calls), [cpId['B상사']]);
  });

  it('"B상사인쇄에"에 B상사인지 물었을 때 "아뇨", "B상사 아닌데요"면 B상사로 만들지도, 다시 묻지도 않는다. "네?"는 고른 것으로 보지 않는다. 다시 B상사라고 말하면 만든다', async () => {
    const draft = (b: Item) => fc('invoice_draft', { counterparty: toks(userText(b), 'NAME')[0], amount: toks(userText(b), 'AMT').at(-1), vat: null, item: '인쇄' });
    const after = async (...texts: string[]) => {
      const a = agent();
      const pc = new FakePc();
      const out: string[] = [];
      for (const text of ['B상사인쇄에 22만원 계산서', ...texts]) {
        script(draft, () => reply({ kind: 'answer', text: '목록에 없는 곳이에요.' }));
        const r = await say(a, pc, text);
        out.push(r.calls.some((c) => c.tool === 'invoice_draft' && c.counterpartyId === cpId['B상사']) ? '만듦' : r.reply.choices ? '물음' : '안 만듦');
        plan = [];
      }
      return out;
    };
    for (const no of ['아뇨', '아닙니다', '아니요', '아닌데요', 'B상사 아닌데요', 'B상사 말고']) assert.deepEqual(await after(no, '30만원'), ['물음', '안 만듦', '안 만듦'], no);
    const a = agent();
    script(draft);
    await say(a, new FakePc(), 'B상사인쇄에 22만원 계산서');
    script(() => reply({ kind: 'ask', text: '어느 거래처로 끊을까요?', ask: 'counterparty' }));
    assert.equal((await say(a, new FakePc(), 'B상사 아닌데요')).reply.choices, undefined);
    assert.deepEqual(await after('네?'), ['물음', '물음']);
    assert.deepEqual(await after('아뇨', 'B상사인쇄라고'), ['물음', '안 만듦', '안 만듦']);
    assert.deepEqual(await after('아뇨', '그냥 B상사로 해줘'), ['물음', '안 만듦', '만듦']);
    assert.deepEqual(await after('아니 B상사라고'), ['물음', '만듦']);
  });

  it('같은 상호 두 곳을 모델이 하나씩 다 찾아본 뒤 상호만으로 또 찾으면 어느 곳인지 다시 묻지 않고 찾은 것으로 답하게 한다', async () => {
    const book = new CounterpartyRepo(db);
    const ids = [211, 212].map((n) => book.create({ name: '쌍둥이상사', bizNo: syntheticBizNo(n), email: null }).id);
    try {
      const looks = async (n: number) => {
        const a = agent();
        script((b) => fc('invoice_history', { counterparty: toks(nowLine(b), 'NAME')[0] }));
        assert.deepEqual((await say(a, new FakePc(), '쌍둥이상사 발급 기록')).reply.choices, ids);
        script(
          (b) => toks(userText(b), 'BIZNO').slice(-2).slice(0, n).flatMap((t) => fc('invoice_history', { counterparty: t })),
          (b) => fc('invoice_history', { counterparty: toks(userText(b), 'NAME')[0] }),
          () => reply({ text: '두 곳 다 봤어요.' }),
        );
        const r = await say(a, new FakePc(), '둘 다 보여줘');
        plan = [];
        return [r.calls.length, r.reply.text];
      };
      assert.deepEqual(await looks(2), [2, '두 곳 다 봤어요.']);
      assert.equal((await looks(1))[0], 1);
      assert.notEqual((await looks(1))[1], '두 곳 다 봤어요.');
    } finally {
      ids.forEach((id) => book.delete(id));
    }
  });

  it('다른 곳으로 바꿨다가 "원래대로 A상사"라고 하면, 모델이 바꾼 카드만 취소해도 앱이 앞에서 취소한 A상사 카드를 같은 값으로 다시 띄운다. "취소"가 든 말에는 하지 않는다', async () => {
    const a = new ChatAgent(db, { model: gatewayChatAgentModel(new Egress({ env: {}, testOrigins: { gateway: mock.origin }, gateway: { auth: { headers: async () => ({ authorization: 'DPoP device-token', dpop: 'proof' }) }, bundles: catalog.allowEntries() } })), now: () => clock, closeOnCards: true });
    const pc = new FakePc();
    const open = () => pc.drafts.filter((d) => d.open).map((d) => d.cp);
    script((b) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0], vat: null, item: '컨설팅' }));
    await say(a, pc, 'A상사 50만 계산서');
    script((b) => [...fc('draft_discard', { draft: 'd1' }), ...fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[1], amount: toks(userText(b), 'AMT')[0], vat: null, item: '컨설팅' })]);
    await say(a, pc, '아 잠깐 A상사 말고 B상사');
    assert.deepEqual(open(), [cpId['B상사']]);
    const asked = responds().length;
    script(() => fc('draft_discard', { draft: 'd2' }));
    const back = await say(a, pc, '아니다 원래대로 A상사');
    assert.deepEqual(back.calls.map(({ callId: _, ...c }) => c), [{ tool: 'draft_discard', draft: 'd2' }, { tool: 'invoice_draft', counterpartyId: cpId['A상사'], amount: { value: 500_000 }, vat: null, item: '컨설팅', sameMonthOk: true, restored: true }]);
    assert.deepEqual([open(), back.reply.filtered, responds().length - asked], [[cpId['A상사']], 'closed', 1]);
    script(() => fc('draft_discard', { draft: 'd3' }));
    assert.deepEqual((await say(a, pc, 'A상사도 그냥 취소')).calls.map((c) => c.tool), ['draft_discard']);
    assert.deepEqual(open(), []);
  });

  it('원래대로 다시 띄우는 카드는 고친 값(날짜, 수량, 금액)까지 같다. 지난달처럼 만든 카드는 invoice_again으로 다시 띄우고, 고친 뒤면 옛 값으로 띄우지 않는다. 그 사이 같은 곳에 새 카드를 만들어 발급했으면 옛 카드를 다시 띄우지 않는다', async () => {
    const draft = (more: object = {}) => (b: Item) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME').at(-1), amount: toks(nowLine(b), 'AMT')[0] ?? null, vat: null, item: '컨설팅', ...more });
    const edit = (more: (b: Item) => object) => (b: Item) => fc('draft_edit', { draft: 'd1', amount: null, vat: null, item: null, ...more(b) });
    const drop = (draft: string) => () => fc('draft_discard', { draft });
    const restored = async (steps: Array<[string, (b: Item) => Item[]]>, issued?: string) => {
      const a = new ChatAgent(db, { model: gatewayChatAgentModel(new Egress({ env: {}, testOrigins: { gateway: mock.origin }, gateway: { auth: { headers: async () => ({ authorization: 'DPoP device-token', dpop: 'proof' }) }, bundles: catalog.allowEntries() } })), now: () => clock, closeOnCards: true });
      const pc = new FakePc();
      let last: DomainCall[] = [];
      for (const [text, step] of steps) {
        script(step, () => reply({ kind: 'did', text: '바꿨어요.' }));
        last = (await say(a, pc, text)).calls;
        for (const d of pc.drafts) if (d.ref === issued) d.open = false;
      }
      return last.slice(1).map(({ callId: _, ...c }: DomainCall & { callId?: string }) => c);
    };
    const swap = (from: string, to: string): Array<[string, (b: Item) => Item[]]> => [['A상사는 취소', drop(from)], ['B상사 30만원 계산서', draft()], ['아니다 원래대로 A상사', drop(to)]];
    const base = { tool: 'invoice_draft', counterpartyId: cpId['A상사'], vat: null, item: '컨설팅', sameMonthOk: true, restored: true };

    assert.deepEqual(await restored([['A상사 50만원 계산서', draft()], ['날짜는 10일로', edit(() => ({ date_day: '10' }))], ['60만원으로, 부가세 포함', edit((b) => ({ amount: toks(nowLine(b), 'AMT')[0], vat: 'included' }))], ...swap('d1', 'd2')]), [
      { ...base, amount: { value: 600_000 }, vat: 'included', date: { monthOffset: null, day: '10' }, quantity: null, unitPrice: null },
    ]);
    assert.deepEqual(await restored([['A상사 10개 3만원씩', (b) => draft({ amount: null, quantity: '10', unit_price: toks(nowLine(b), 'AMT')[0] })(b)], ['품목은 원두', edit(() => ({ item: '원두' }))], ...swap('d1', 'd2')]), [
      { ...base, amount: null, item: '원두', date: null, quantity: '10', unitPrice: { value: 30_000 } },
    ]);
    const again = (b: Item) => fc('invoice_again', { counterparty: toks(nowLine(b), 'NAME')[0] });
    assert.deepEqual(await restored([['A상사 지난달처럼 끊어줘', again], ...swap('d1', 'd2')]), [{ tool: 'invoice_again', counterpartyId: cpId['A상사'] }]);
    assert.deepEqual(await restored([['A상사 지난달처럼 끊어줘', again], ['품목은 원두', edit(() => ({ item: '원두' }))], ...swap('d1', 'd2')]), []);
    assert.deepEqual(await restored([['A상사 50만원 계산서', draft()], ['A상사는 취소', drop('d1')], ['A상사 70만원 계산서', draft()], ['B상사 30만원 계산서', draft()], ['아니다 원래대로 A상사', drop('d3')]], 'd2'), []);
  });

  it('상호 일부만 말하고("한빛") 모델이 조회 없이 되물으면, 그 글자가 든 거래처가 여러 곳일 때 앱이 고를 곳으로 묻는다', async () => {
    const a = agent();
    const pc = new FakePc();
    script(() => reply({ kind: 'ask', text: '한빛은 목록에 없는 이름이에요. 얼마로 끊을까요?', ask: 'amount' }));
    const r = (await say(a, pc, '한빛 30만')).reply;
    assert.deepEqual([r.kind, r.ask, r.text], ['ask', 'counterparty', '혹시 이 중에 있나요?']);
    assert.deepEqual([...new Set(r.choices?.map((id) => new CounterpartyRepo(db).get(id)!.name.replace(/ /g, '')))].sort(), ['한빛전자', '한빛전자몰']);
    script(() => reply({ kind: 'ask', text: '한빛 말씀이세요? 무엇을 해 드릴까요?' }));
    assert.equal((await say(agent(), pc, '한빛')).reply.choices?.length, r.choices!.length);
    script(() => reply({ kind: 'smalltalk', text: '한빛 좋은 이름이네요.' }));
    assert.equal((await say(a, pc, '한빛 좋다')).reply.kind, 'smalltalk');
    for (const text of ['한빛은 현금영수증을 꼭 해야 하는 업종이에요.', '한빛에서 받은 세금계산서는 다음 달 10일까지예요.']) {
      script(() => reply({ text }));
      assert.equal((await say(a, pc, '한빛은 현금영수증 꼭 해야 돼?')).reply.text, text);
    }
    script(() => reply({ kind: 'ask', text: '얼마로 할까요?', ask: 'amount' }));
    assert.deepEqual((await say(a, pc, 'B상사 끊어줘')).reply.ask, 'amount');
  });

  it('"하나"라는 거래처가 있어도 "하나 더 끊어 줘"는 모델에게 한 개 더로 간다. 그 거래처를 부르는 말은 이름으로 가린다', async () => {
    const book = new CounterpartyRepo(db);
    const id = book.create({ name: '하나', bizNo: syntheticBizNo(196), email: null }).id;
    try {
      const a = agent();
      const pc = new FakePc();
      const heard = async (text: string) => {
        script(() => reply({ kind: 'smalltalk', text: '네.' }));
        await say(a, pc, text);
        return nowLine(responds().at(-1)!.body as Item).replace(/_\d+\]/g, ']');
      };
      assert.deepEqual([await heard('A상사 하나 더 끊어줘 50만'), await heard('A상사 하나더요'), await heard('하나 50만 끊어줘')], [
        '사용자: [NAME] 한 개 더 끊어줘 [AMT]', '사용자: [NAME] 한 개더요', '사용자: [NAME] [AMT] 끊어줘',
      ]);
      assert.deepEqual(['한 개 더 끊어줘', '하나 더 끊어줘', '계산서 하나 끊어줘'].map(saidAgain), [true, true, false]);
    } finally {
      book.delete(id);
    }
  });

  const closing = () => new ChatAgent(db, { model: gatewayChatAgentModel(new Egress({ env: {}, testOrigins: { gateway: mock.origin }, gateway: { auth: { headers: async () => ({ authorization: 'DPoP device-token', dpop: 'proof' }) }, bundles: catalog.allowEntries() } })), now: () => clock, closeOnCards: true });
  const madeOf = (cs: DomainCall[]) => cs.flatMap((c) => (c.tool === 'invoice_draft' ? [[Object.entries(cpId).find(([, x]) => x === c.counterpartyId)![0], c.amount && 'value' in c.amount ? c.amount.value : null, c.sameMonthOk]] : []));

  it('멈추기: 이미 낸 증명서를 멈춘 답은 모델에 다시 묻지 않고 앱의 글로 끝난다', async () => {
    const a = closing();
    const running = [{ id: 'run-9', kind: 'cert', doc: 'H-09', state: 'checking', step: '발급 확인', minutes: 1, attempt: 1, stop: 'now' }] as ChatBoard['running'];
    const board: ChatBoard = { payroll: false, running, runningMore: false, background: [], redo: [], inbox: 'empty', links: { bank: true, issue: true, phone: false }, done: [], doneMore: false, tabs: { front: null, behind: [] } };
    script(() => fc('task_stop', { task: 'all' }));
    const r = await a.step({ start: { text: '멈춰', frame: { cards: [] }, profileId, board } });
    assert.ok(r.kind === 'tools');
    const end = await a.step({ continue: { outputs: [{ callId: r.calls[0]!.callId, output: { ref: null, status: 'cert_stopped', fields: null, needs: null } }] } });
    assert.ok(end.kind === 'reply');
    assert.equal(end.reply.text, '멈췄어요. 증명서는 받지 않았어요.');
  });

  it('"200원짜리 하나랑 300원짜리 하나"는 계산서 두 장이다. 모델이 한 장씩 만들어도 끝까지 만들고, 한 장만 만들면 남은 금액을 말한다', async () => {
    const draft = (i: number) => (b: Item) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[i], vat: null, item: '원두' });
    const run = async (text: string, ...steps: Array<(b: Item) => Item[]>) => {
      script(...steps, () => reply({ kind: 'did', text: '띄웠어요.' }));
      const r = await say(closing(), new FakePc(), text);
      return [madeOf(r.calls), r.reply.ask, /아직 못 만들었어요/.test(r.reply.text) ? shownText(r.reply).match(/([\d,만원, ]+) 계산서는 아직/)?.[1]?.trim() : null];
    };
    const both = [['A상사', 200, true], ['A상사', 300, true]];
    const text = 'A상사에 200원짜리 하나랑 300원짜리 하나 발급해줘';
    assert.deepEqual(await run(text, (b) => [...draft(0)(b), ...draft(1)(b)]), [both, null, null]);
    assert.deepEqual(await run(text, draft(0), draft(1)), [both, null, null]);
    assert.deepEqual(await run(text, draft(0)), [both.slice(0, 1), null, '300원']);
    assert.deepEqual(await run('A상사 10만원짜리 두 장, 20만원짜리 한 장 끊어줘', (b) => [...draft(0)(b), ...draft(1)(b)]), [[['A상사', 100_000, true], ['A상사', 200_000, true], ['A상사', 100_000, true]], null, null]);
  });

  it('한 장 더 끊으려고 물은 금액에 답한 말로 모델이 새 계산서를 부르면 새 카드를 만들고, 열린 카드를 고르면 그 카드를 고친다. 고쳐 달라고 해서 물은 금액이면 어느 쪽이든 그 카드를 고친다', async () => {
    const draft = (b: Item) => fc('invoice_draft', { counterparty: toks(userText(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0] ?? null, vat: null, item: '원두' });
    const other = (b: Item) => fc('invoice_draft', { counterparty: toks(userText(b).split('도 끊어줘')[0]!, 'NAME').at(-1), amount: toks(nowLine(b), 'AMT')[0], vat: null, item: null });
    const edit = (b: Item) => fc('draft_edit', { draft: 'd1', amount: toks(nowLine(b), 'AMT')[0] ?? null, vat: null, item: null });
    const ask = () => reply({ kind: 'ask', text: '얼마로 할까요?', ask: 'amount' });
    const run = async (second: string, step: (b: Item) => Item[], third: string, last: (b: Item) => Item[]) => {
      const a = closing();
      const pc = new FakePc();
      const exec = pc.exec.bind(pc);
      pc.exec = (c) => (c.tool === 'invoice_draft' && !c.sameMonthOk ? { ref: null, status: 'issued_this_month', fields: null, needs: null } : exec(c));
      script(draft);
      await say(a, pc, 'A상사 200원 계산서 끊어줘');
      script(step);
      const asked = (await say(a, pc, second)).reply;
      script(last);
      const { calls } = await say(a, pc, third);
      return [asked.ask, calls.map((c) => [c.tool, 'amount' in c && c.amount && 'value' in c.amount ? c.amount.value : null])];
    };
    const fresh = ['amount', [['invoice_draft', 300]]];
    const fixed = ['amount', [['draft_edit', 300]]];
    assert.deepEqual(await run('응 그것도 끊어줘', draft, '300원', draft), fresh);
    assert.deepEqual(await run('A상사 한 장 더 끊어줘', ask, '300원으로 해줘', draft), fresh);
    assert.deepEqual(await run('하나 더 끊어줘', ask, '300원', draft), fresh);
    assert.deepEqual(await run('B상사도 끊어줘', ask, '300원', other), fresh);
    assert.deepEqual(await run('하나 더 끊어줘', ask, '300원', edit), fixed);
    assert.deepEqual(await run('A상사 한 장 더 끊어줘', ask, '아니 그 카드를 300원으로 바꿔줘', edit), fixed);
    for (const last of [draft, edit]) for (const step of [ask, edit]) assert.deepEqual(await run('금액 바꿔줘', step, '300원', last), fixed);
  });

  it('카드가 열린 거래처와 금액만 대고 끊어 달라고 하면 모델이 고치기를 불러도 새 카드를 만든다. 다른 말이 끼면 모델이 고른 도구를 따르고, 새 계산서를 불러도 고치는 말이면 새 카드를 만들지 않는다. 알 수 없으면 묻는다', async () => {
    const run = async (lines: readonly string[], tool: 'draft_edit' | 'invoice_draft') => {
      const a = closing();
      const pc = new FakePc();
      script((b) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0], vat: null, item: '원두' }));
      await say(a, pc, 'A상사 200원 계산서 끊어줘');
      let calls: DomainCall[] = [];
      for (const line of lines) {
        const vat = line.includes('포함') ? 'included' : null;
        const item = line.includes('볼펜') ? '볼펜' : null;
        script((b) => {
          const amount = toks(nowLine(b), 'AMT').at(-1) ?? null;
          if (!amount && !vat && !item) return reply({ kind: 'ask', text: '얼마로 할까요?', ask: 'amount' });
          return tool === 'draft_edit' ? fc(tool, { draft: 'd1', amount, vat, item }) : fc(tool, { counterparty: toks(userText(b), 'NAME')[0], amount, vat, item });
        });
        ({ calls } = await say(a, pc, line));
      }
      return calls.map((c) => c.tool);
    };
    const fixes = ['아니 300원으로', '아니다 300원', '금액 잘못 말했어 30만원이야', '300원으로 바꿔줘', 'A상사 300원으로 바꿔서 끊어줘', 'A상사 300원이야', '금액은 300원', '200원 말고 300원', '300원으로 끊어줘', '부가세 포함으로 바꿔줘', '300원 부가세 포함으로', '품목은 볼펜으로 해줘',
      '300원 끊어줘', '300원 발급해줘', 'A상사 부가세 포함으로 바꿔서 끊어줘', '아니 300원 끊어줘', '아니 A상사 300원으로 끊어줘', '잘못 말했어 300원 끊어줘', '200원 말고 300원 끊어줘', 'A상사 200원 아니고 300원 끊어줘', 'A상사 거 300원으로 해줘'];
    const unsure = ['아니 300원짜리로 끊어줘', '아니 300원이야 끊어줘', '아 미안 300원 끊어줘', '300원인데 다시 끊어줘', 'A상사 계산서는 300원이라고'];
    const more = ['같은 곳에 30만원짜리 하나 더', '300원짜리도 하나 끊어줘', '볼펜 300원 끊어줘'];
    const named = ['A상사 300원 끊어줘', 'A상사 300원 발급해줘', 'A상사 300원으로 끊어줘', 'A상사 300원 하나 더 끊어줘', 'A상사 300원 또 끊어줘', 'A상사에 300원 계산서 새로 만들어줘', 'A상사 300원 계산서 끊어줘', 'A상사 300원 부가세 포함으로 끊어줘', 'A상사 부가세 포함 300원 끊어줘', 'A상사 볼펜 300원 끊어줘', 'A상사 300원 12월 20일자로 끊어줘', 'A상사 12월 20일자로 300원 끊어줘'];
    const either = [['한 장 더', '300원'], ['A상사 한 장 더 끊어줘', '300원으로 해줘'], ['A상사 계산서 끊어줘', '300원']];
    const bare = ['A상사 볼펜 계산서', '이번엔 볼펜 계산서 끊어줘', 'A상사 부가세 포함 계산서요'];
    for (const tool of ['draft_edit', 'invoice_draft'] as const) {
      for (const line of fixes) assert.deepEqual(await run([line], tool), ['draft_edit'], `${tool} ${line}`);
      for (const line of unsure) assert.deepEqual(await run([line], tool), [], `${tool} ${line}`);
      for (const line of more) assert.deepEqual(await run([line], tool), tool === 'draft_edit' ? [] : [tool], `${tool} ${line}`);
      for (const line of named) assert.deepEqual(await run([line], tool), ['invoice_draft'], `${tool} ${line}`);
      for (const lines of either) assert.deepEqual(await run(lines, tool), [tool], `${tool} ${lines.join(', ')}`);
    }
    for (const line of ['A상사 방금 거 300원으로 끊어줘', 'A상사는 300원 끊어줘', 'A상사 300원으로 해서 끊어줘', 'A상사 300원 오늘 날짜로 해서 끊어줘', 'A상사 오늘 날짜로 하고 300원 끊어줘', '네 A상사 300원 오늘 날짜로 끊어줘', 'A상사 300원 품목은 볼펜으로 끊어줘']) assert.deepEqual(await run([line], 'draft_edit'), [], line);
    for (const line of bare) assert.deepEqual(await run([line], 'invoice_draft'), ['invoice_draft'], line);
  });

  it('열린 카드를 고치면서 새로 끊어 달라고 한 번에 말하면, 그 카드만 고치고 새 계산서는 따로 만든다. 한 금액으로 카드를 두 장 만들지 않는다', async () => {
    type Ask = (amount: string, names: string[]) => Item[];
    type Card = [name: string, won: number | null, vat: string | null, item: string | null];
    const blank = { amount: null, vat: null, item: null };
    const edit = (draft: string, args: object): Ask => () => fc('draft_edit', { ...blank, draft, ...args });
    const total = (draft: string): Ask => (amount) => fc('draft_edit', { ...blank, draft, amount });
    const fresh = (at: number): Ask => (amount, names) => fc('invoice_draft', { ...blank, counterparty: names[at], amount });
    const drop = (draft: string): Ask => () => fc('draft_discard', { draft });
    const won = (amount: object | null) => (amount && 'value' in amount ? (amount.value as number) : null);
    let asked: string | null = null;
    const cardsAfter = async (names: readonly string[], line: string, ...asks: Ask[]) => {
      const a = closing();
      const pc = new FakePc();
      const cards = new Map<string, Card>(names.map((name, i) => [`d${i + 1}`, [name, 200, null, '원두']]));
      for (const name of names) {
        script((b) => fc('invoice_draft', { ...blank, counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0], item: '원두' }));
        await say(a, pc, `${name} 200원 계산서 끊어줘`);
      }
      script((b) => asks.flatMap((ask) => ask(toks(nowLine(b), 'AMT')[0]!, toks(nowLine(b), 'NAME'))), () => reply({ kind: 'did', text: '했어요.' }));
      const said = await say(a, pc, line);
      asked = said.reply.ask;
      for (const c of said.calls) {
        if (c.tool === 'draft_discard') cards.delete(c.draft);
        else if (c.tool === 'invoice_draft') cards.set(`새 카드 ${cards.size}`, [Object.entries(cpId).find(([, id]) => id === c.counterpartyId)![0], won(c.amount), c.vat, c.item]);
        else if (c.tool === 'draft_edit') cards.set(c.draft, cards.get(c.draft)!.map((had, i) => [null, won(c.amount), c.vat, c.item][i] ?? had) as Card);
      }
      return [...cards.values()].sort((x, y) => x[0].localeCompare(y[0]) || x[1]! - y[1]!);
    };
    const rows: Array<[open: string[], line: string, asks: Ask[], cards: Card[]]> = [
      [['A상사'], 'A상사는 부가세 포함으로 고쳐주고 B상사 300원 끊어줘', [edit('d1', { vat: 'included' }), fresh(1)], [['A상사', 200, 'included', '원두'], ['B상사', 300, null, null]]],
      [['A상사'], 'A상사 부가세 포함으로 고쳐줘. A상사 앞으로 300원 끊어줘', [edit('d1', { vat: 'included' }), fresh(0)], [['A상사', 200, 'included', '원두'], ['A상사', 300, null, null]]],
      [['A상사'], 'A상사 300원 끊어주고 A상사 품목은 볼펜으로 바꿔줘', [fresh(0), edit('d1', { item: '볼펜' })], [['A상사', 200, null, '볼펜'], ['A상사', 300, null, null]]],
      [['B상사', 'A상사'], 'A상사 말고 B상사 300원 끊어줘', [drop('d2'), fresh(1)], [['B상사', 200, null, '원두'], ['B상사', 300, null, null]]],
      [['A상사'], 'A상사 300원 끊어줘', [total('d1'), fresh(0)], [['A상사', 200, null, '원두'], ['A상사', 300, null, null]]],
      [['A상사', 'B상사'], 'A상사 300원 오늘 날짜로 끊어주고 B상사 품목은 볼펜으로 바꿔줘', [total('d1'), edit('d2', { item: '볼펜' })], [['A상사', 200, null, '원두'], ['B상사', 200, null, '볼펜']]],
      [['B상사', 'A상사'], 'A상사 말고 B상사 300원 끊어줘', [total('d1')], [['A상사', 200, null, '원두'], ['B상사', 200, null, '원두'], ['B상사', 300, null, null]]],
      [['A상사'], '300원으로 하고 B상사 계산서도 끊어줘', [total('d1')], [['A상사', 200, null, '원두']]],
      [['A상사'], '아니 A상사 300원 부가세 포함으로 끊어줘', [edit('d1', { vat: 'included' }), fresh(0)], [['A상사', 300, 'included', '원두']]],
      [['A상사'], '아니 A상사 300원으로 끊어줘', [total('d9'), fresh(0)], [['A상사', 300, null, '원두']]],
      [['A상사'], 'A상사 그거 말고 A상사 300원으로 끊어줘', [total('d1'), fresh(1)], [['A상사', 200, null, '원두']]],
      [['A상사'], 'A상사 고쳐줘. A상사 300원으로 끊어줘', [total('d1'), fresh(1)], [['A상사', 200, null, '원두']]],
      [['A상사'], 'A상사 지워줘. A상사 300원으로 끊어줘', [drop('d1'), fresh(1)], [['A상사', 300, null, null]]],
      [['A상사'], '부가세 포함으로 바꾸고 300원 하나 더 끊어줘', [edit('d1', { vat: 'included' })], [['A상사', 200, 'included', '원두']]],
      [['A상사'], 'A상사 품목은 볼펜으로 해줘 그리고 A상사에 300원 부가세 포함해서 끊어줘', [edit('d1', { item: '볼펜' })], [['A상사', 200, null, '볼펜']]],
    ];
    for (const [open, line, asks, cards] of rows) for (const order of [asks, [...asks].reverse()]) assert.deepEqual(await cardsAfter(open, line, ...order), cards, line);
    assert.deepEqual([await cardsAfter(['A상사'], 'A상사 300원으로 하고 하나 더 끊어줘', total('d1'), fresh(0)), asked], [[['A상사', 200, null, '원두'], ['A상사', 300, null, null]], 'amount']);
  });

  it('한 말에 두 가지를 부탁하면 모델이 한 번에 하나씩만 불러도 둘째 부탁까지 한다. 거래처도 금액도 대지 않은 "하나 더 끊어줘"도 그렇고, 고친 금액을 그 한 장에 또 넘기면 "똑같이"라고 했을 때만 받는다. 다른 거래처 카드를 고친 금액은 그 카드만 고치고 새 계산서 금액은 묻고, "말고"로 물리친 거래처는 모델이 넘겨도 끊지 않는다', async () => {
    const blank = { amount: null, vat: null, item: null };
    const fresh = (name: number) => (b: Item) => fc('invoice_draft', { ...blank, item: '원두', counterparty: toks(nowLine(b), 'NAME')[name], amount: toks(nowLine(b), 'AMT')[0] });
    const fix = (args: object, amount: boolean) => (b: Item) => fc('draft_edit', { ...blank, draft: 'd1', ...args, ...(amount ? { amount: toks(nowLine(b), 'AMT')[0] } : {}) });
    const after = async (open: boolean, line: string, ...steps: Array<(b: Item) => Item[]>) => {
      const a = closing();
      const pc = new FakePc();
      if (open) {
        script(fresh(0));
        await say(a, pc, 'A상사 200원 계산서 끊어줘');
      }
      script(...steps, () => reply({ kind: 'did', text: '했어요.' }));
      const said = await say(a, pc, line);
      const name = (id: string) => Object.entries(cpId).find(([, x]) => x === id)![0];
      return [said.calls.map((c) => (c.tool === 'invoice_draft' ? `${name(c.counterpartyId)} ${c.amount && 'value' in c.amount ? c.amount.value : '빈칸'}` : c.tool)), said.reply.ask];
    };
    assert.deepEqual(await after(true, 'A상사는 부가세 포함으로 고쳐주고 B상사 300원 끊어줘', fix({ vat: 'included' }, false), fresh(1)), [['draft_edit', 'B상사 300'], null]);
    assert.deepEqual(await after(true, 'A상사는 부가세 포함으로 고쳐주고 B상사 300원 끊어줘', fresh(1), fix({ vat: 'included' }, false)), [['B상사 300', 'draft_edit'], null]);
    assert.deepEqual(await after(true, 'A상사 300원으로 고쳐주고 B상사도 끊어줘', (b) => [...fix({}, true)(b), ...fresh(1)(b)]), [['draft_edit'], 'amount']);
    const more = (b: Item) => fc('invoice_draft', { ...blank, item: '원두', counterparty: toks(nowLine(b), 'NAME')[0] });
    assert.deepEqual(await after(true, 'A상사 300원으로 고치고 하나 더 끊어줘', fix({}, true), more), [['draft_edit', 'A상사 빈칸'], 'amount']);
    assert.deepEqual(await after(true, 'A상사 300원으로 고치고 하나 더 끊어줘', fix({}, true), fresh(0)), [['draft_edit'], 'amount']);
    assert.deepEqual(await after(true, 'A상사 300원으로 고치고 똑같이 하나 더 끊어줘', fix({}, true), fresh(0)), [['draft_edit', 'A상사 300'], null]);
    assert.deepEqual(await after(true, 'A상사 300원으로 고쳐주고 끊어줘', fix({}, true), fresh(0)), [['draft_edit'], null]);
    assert.deepEqual(await after(false, 'A상사 말고 B상사 300원 끊어줘', fresh(0), fresh(1)), [['B상사 300'], null]);
  });

  it('"A상사 말고 B상사"에 모델이 A상사 카드만 취소해도 앱이 같은 내용의 B상사 카드를 만든다. A상사에 댄 금액이라 B상사가 이번 달에 이미 발급한 곳이면 막히게 sameMonthOk는 넘기지 않는다. 금액도 새로 말했거나 이름 뒤에 다른 말이 붙었으면 앱이 만들지 않는다', async () => {
    const draft = (n: number) => (b: Item) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[n], amount: toks(userText(b), 'AMT')[0], vat: null, item: '컨설팅' });
    const after = async (text: string, step: (b: Item) => Item[], ...more: Array<(b: Item) => Item[]>) => {
      const a = closing();
      const pc = new FakePc();
      script(draft(0));
      await say(a, pc, 'A상사 50만 계산서');
      script(step, ...more);
      const r = await say(a, pc, text);
      return { made: madeOf(r.calls), open: pc.drafts.filter((d) => d.open).map((d) => d.cp), reply: r.reply };
    };
    const drop = () => fc('draft_discard', { draft: 'd1' });
    const swapped = await after('아 잠깐 A상사 말고 B상사', drop);
    assert.deepEqual([swapped.made, swapped.open, swapped.reply.filtered], [[['B상사', 500_000, false]], [cpId['B상사']], 'closed']);
    assert.match(shownText(swapped.reply), /B상사 500,000원/);
    assert.deepEqual((await after('아니 그거 말고 B상사로', (b) => [...drop(), ...draft(0)(b)])).made, [['B상사', 500_000, false]]);
    assert.deepEqual((await after('B상사도 같은 금액으로', draft(0))).made, [['B상사', 500_000, false]]);
    assert.deepEqual((await after('A상사 말고', drop)).made, []);
    for (const text of ['A상사 말고 B상사로 육십', 'A상사 말고 B상사로 백오십', 'A상사 말고 B상사 오백으로', 'A상사 말고 B상사 반만', 'A상사 말고 B상사 두 배로', 'A상사 말고 B상사, 금액은 다시 말할게', 'A상사 말고 B상사로 60', 'A상사 말고 B상사 20프로 깎아서']) {
      const left = await after(text, drop, draft(1));
      assert.deepEqual([left.made, left.open.length], [[['B상사', null, false]], 0], text);
      assert.deepEqual((await after(text, (b) => [...drop(), ...draft(1)(b)])).made, [['B상사', null, false]], text);
    }
    for (const text of ['A상사 말고 B상사는 얼마 받았지?', 'A상사 말고 B상사?', 'A상사 빼고 B상사는 나중에']) {
      const left = await after(text, drop, () => reply({ text: '네.' }));
      assert.deepEqual([left.made, left.reply.text], [[], '네.'], text);
    }
    for (const text of ['A상사 말고 B상사로 해 줘', '아, A상사 대신에 B상사!', 'A상사 아니고 B상사요', '그거 말고 B상사 앞으로 끊어주세요']) assert.deepEqual((await after(text, drop)).made, [['B상사', 500_000, false]], text);
    const said60 = (b: Item) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[1], amount: toks(nowLine(b), 'AMT')[0], vat: null, item: '컨설팅' });
    for (const text of ['A상사 말고 B상사 60만', 'A상사 말고 B상사 육십만', 'A상사 말고 B상사 육십만원으로']) assert.deepEqual((await after(text, drop, said60)).made, [['B상사', 600_000, true]], text);
    const longer = await after('A상사 대신 B상사인쇄에', drop, draft(1));
    assert.deepEqual([longer.made, longer.reply.ask, longer.reply.choices], [[], 'counterparty', [cpId['B상사']]]);
    const issuedB = closing();
    script(draft(0));
    await say(issuedB, new FakePc(), 'A상사 50만 계산서');
    const blocked = new FakePc();
    blocked.drafts.push({ ref: 'd1', cp: cpId['A상사']!, amount: true, vat: null, item: true, open: true });
    const exec = blocked.exec.bind(blocked);
    blocked.exec = (c) => (c.tool === 'invoice_draft' && !c.sameMonthOk ? { ref: null, status: 'issued_this_month', fields: null, needs: null } : exec(c));
    script((b) => [...drop(), ...draft(1)(b)]);
    const { reply: told } = await say(issuedB, blocked, 'A상사 말고 B상사');
    assert.deepEqual([told.kind, told.ask, told.text], ['ask', 'amount', CHAT_AGENT_THIS_MONTH_TEXT]);
    const asked = await after('A상사는 취소하고 B상사 발급 기록 보여줘', drop, (b) => fc('invoice_history', { counterparty: toks(nowLine(b), 'NAME')[1] }), () => reply({ text: '여기 있어요.' }));
    assert.deepEqual([asked.made, asked.reply.text], [[], '여기 있어요.']);
  });

  it('"원래대로 A상사"에 모델이 카드를 새로 만들면 앞에서 취소한 A상사 카드 값 그대로고, 되돌린 카드(restored)라고 PC에 알린다', async () => {
    const a = closing();
    const pc = new FakePc();
    script((b) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0], vat: 'included', item: '컨설팅' }));
    await say(a, pc, 'A상사 50만 부가세 포함');
    script(() => fc('draft_discard', { draft: 'd1' }));
    await say(a, pc, 'A상사 말고 B상사');
    script((b) => [...fc('draft_discard', { draft: 'd2' }), ...fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(userText(b), 'AMT')[0], vat: null, item: null })]);
    const back = (await say(a, pc, '아니다 원래대로 A상사')).calls.at(-1)!;
    assert.deepEqual({ ...back, callId: undefined }, { callId: undefined, tool: 'invoice_draft', counterpartyId: cpId['A상사'], amount: { value: 500_000 }, vat: 'included', item: '컨설팅', sameMonthOk: true, restored: true });
    script(() => fc('draft_discard', { draft: 'd3' }));
    await say(a, pc, 'A상사 말고 B상사');
    script(() => fc('draft_discard', { draft: 'd4' }), (b) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(userText(b), 'AMT')[0], vat: null, item: null }));
    assert.deepEqual(madeOf((await say(a, pc, '원래대로 A상사 육십')).calls), [['A상사', null, false]]);
  });

  it('카드 금액을 앱이 못 읽는 말("육십으로", "반만")로 고치면 앞에 나온 금액으로 고치지 않고 얼마인지 묻는다. 품목을 물은 뒤의 "3"은 금액으로 보지 않는다', async () => {
    const edit = async (text: string) => {
      const a = closing();
      const pc = new FakePc();
      script((b) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0], vat: null, item: '컨설팅' }));
      await say(a, pc, 'A상사 50만 계산서');
      script((b) => fc('draft_edit', { draft: 'd1', amount: toks(userText(b), 'AMT')[0], vat: null, item: null }));
      const r = await say(a, pc, text);
      return [r.calls.length, r.reply.ask];
    };
    for (const text of ['육십으로 바꿔줘', '반만', '두 배로 해줘', '60으로']) assert.deepEqual(await edit(text), [0, 'amount'], text);
    const a = agent();
    const pc = new FakePc();
    script(() => reply({ kind: 'ask', text: '품목은요?', ask: 'item' }));
    await say(a, pc, 'A상사 50만 계산서');
    script((b) => fc('invoice_draft', { counterparty: toks(userText(b), 'NAME')[0], amount: toks(userText(b), 'AMT')[0], vat: null, item: '3' }), () => reply({ kind: 'did', text: '네.' }));
    assert.deepEqual(madeOf((await say(a, pc, '3')).calls), [['A상사', 500_000, true]]);
  });

  it('모델이 금액 칸에 토큰 대신 사장님 말("육십", "한 장 값")을 넣어도 오류로 끝내지 않고 얼마인지 묻고, 금액을 말하면 만든다. 말하지 않은 값을 넣어도 묻는다', async () => {
    const draft = (amount: (b: Item) => string | undefined) => (b: Item) => fc('invoice_draft', { counterparty: toks(userText(b), 'NAME').at(-1), amount: amount(b), vat: null, item: '컨설팅' });
    const card = async () => {
      const a = closing();
      const pc = new FakePc();
      script((b) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0], vat: null, item: '컨설팅' }));
      await say(a, pc, 'A상사 50만 계산서');
      return { a, pc };
    };
    for (const [text, word] of [['A상사 말고 B상사로 육십', '육십'], ['A상사 말고 B상사로 육십', '육십만'], ['A상사 말고 B상사 한 장 값으로', '한 장 값']] as const) {
      const { a, pc } = await card();
      script((b) => [...fc('draft_discard', { draft: 'd1' }), ...draft(() => word)(b)]);
      assert.deepEqual(madeOf((await say(a, pc, text)).calls), [['B상사', null, false]], text);
      script(draft((b) => toks(nowLine(b), 'AMT')[0]));
      assert.deepEqual(madeOf((await say(a, pc, '육십만원')).calls), [['B상사', 600_000, true]], text);
    }
    const asks = await card();
    script(() => reply({ kind: 'ask', text: '육십은 60만 원 말씀이신가요?', ask: 'amount' }));
    const asked = (await say(asks.a, asks.pc, 'A상사 말고 B상사로 육십')).reply;
    assert.deepEqual([asked.ask, asked.filtered, asked.text], ['amount', 'closed', '얼마로 할까요? 부가세 포함이면 같이 알려 주세요.']);
    const { a, pc } = await card();
    script(draft(() => '700000'));
    assert.deepEqual(madeOf((await say(a, pc, 'B상사도 끊어줘')).calls), [['B상사', null, false]]);
    script(() => fc('draft_discard', { draft: 'd1' }), draft((b) => toks(nowLine(b), 'AMT')[0]));
    assert.deepEqual(madeOf((await say(a, pc, '아니 육십만원')).calls), [['B상사', 600_000, true]]);
  });

  it('못 읽는 금액으로 수정세금계산서를 말하면("반만 취소") 카드를 띄우지 않고 얼마인지 묻는다', async () => {
    const a = closing();
    script((b) => fc('invoice_amend', { invoice: null, amount: null, vat: null, item: null, date_month_offset: null, date_day: null, counterparty: toks(userText(b), 'NAME')[0] }));
    const r = await say(a, new FakePc(), 'A상사 끊은 거 반만 취소');
    assert.deepEqual([r.calls, r.reply.ask], [[], 'amount']);
  });

  it('줄이거나 늘릴 만큼을 모델이 새 금액으로 넘겨도 새 계산서를 만들거나 열린 카드 금액으로 쓰지 않는다. 새로 끊어 달라는 말은 그대로 만든다', async () => {
    const run = async (texts: string[], tool: 'invoice_draft' | 'draft_edit' | 'invoice_again' = 'invoice_draft', pc = new FakePc()) => {
      const a = closing();
      let last: Awaited<ReturnType<typeof say>>;
      for (const [i, text] of texts.entries()) {
        const amt = (b: Item) => toks(nowLine(b), 'AMT').at(-1) ?? null;
        if (i < texts.length - 1) script(() => reply({ kind: 'ask', text: '어느 거래처예요?', ask: 'counterparty' }));
        else if (tool === 'draft_edit') script((b) => fc('draft_edit', { draft: 'd1', amount: amt(b), vat: null, item: null, date_month_offset: null, date_day: null, quantity: null, unit_price: null }));
        else if (tool === 'invoice_again') script((b) => fc('invoice_again', { counterparty: toks(nowLine(b), 'NAME')[0] }));
        else script((b) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0] ?? userText(b).match(/\[NAME_\d+\]/)?.[0], amount: amt(b) ?? userText(b).match(/\[AMT_\d+\]/)?.[0] ?? null, vat: null, item: '부품', date_month_offset: null, date_day: null, quantity: null, unit_price: null }));
        last = await say(a, pc, text);
      }
      return { did: last!.calls.map((c) => [c.tool, 'amount' in c && c.amount && 'value' in c.amount ? c.amount.value : null, c.tool === 'invoice_amend' ? c.heard.means : null]), ask: last!.reply.ask };
    };
    for (const [text, means] of [['A상사 10만원 더 받기로 했어', 'more'], ['A상사 계산서 10만원 더 올려줘', 'unclear'], ['A상사 10만원 안 줄여줘도 돼 그대로', 'unclear'], ['A상사 10만원 두번 줄여줘', 'unclear'], ['A상사 10만원 빼줘', 'less']] as const) {
      assert.deepEqual((await run([text])).did, [['invoice_amend', 100_000, means]], text);
    }
    assert.deepEqual((await run(['290만원으로 고쳐줘', 'A상사'])).did, [['invoice_amend', 2_900_000, 'new']]);
    for (const [text, means] of [['290만원으로 해줘', 'new'], ['10만원 줄여줘', 'less']] as const) assert.equal(amendAmountSaid(['A상사 금액 고쳐줘', text.replace(/^\S+?원/u, '[AMT_1]')].map((t) => t.replace('A상사', '[NAME_1]')), '[AMT_1]').means, means, text);
    for (const text of ['의자 [AMT_1]으로 해줘', '배송비 [AMT_1]으로 해줘', '12월 5일자 [AMT_1]으로 해줘']) assert.equal(amendAmountSaid([text], '[AMT_1]').means, 'unclear', text);
    assert.deepEqual(await run(['A상사 300만원에서 10만원 깎아서 끊어줘']), { did: [], ask: 'amount' });
    for (const text of ['A상사 10만원 끊어줘', 'A상사 10만원 더 끊어줘', 'A상사 10만원', 'A상사 10만원 덜 받은 거 끊어줘', 'A상사 10만원 부가세 빼고 끊어줘', 'A상사 10만원 계산서 올려줘', 'A상사 이번달 10만원 올려줘 새로', 'A상사 20만원 깎아서 10만원에 끊어줘', 'A상사 10만원 올리브유', 'A상사 10만원 간판 올려준 비용']) assert.deepEqual((await run([text])).did, [['invoice_draft', 100_000, null]], text);
    for (const text of ['A상사 계산서 10만원 올려줘', 'A상사 10만원 추가해줘', 'A상사 10만원 더']) assert.deepEqual(await run([text]), { did: [], ask: 'amount' }, text);
    for (const text of ['A상사 60만원 한번 더 끊어', 'A상사 60만원 저번이랑 똑같이']) assert.deepEqual((await run([text], 'invoice_again')).did, [['invoice_draft', 600_000, null]], text);
    assert.deepEqual((await run(['A상사 지난달처럼 끊어줘'], 'invoice_again')).did, [['invoice_again', null, null]]);
    for (const said of [['A상사 10만원 더', '310만원'], ['A상사 10만원 더', 'A상사 310만원이요'], ['A상사 10만원 더', '310만원', '310만원'], ['A상사 30만원 추가해줘', '네?', '310만원'], ['A상사 300만원 끊어줘', '10만원 더', 'A상사 310만원']]) assert.deepEqual((await run(said)).did, [['invoice_amend', 3_100_000, 'unclear']], said.join());
    for (const said of [['A상사 10만원 더', '새로 310만원 끊어줘'], ['A상사 10만원 더', 'B상사 310만원'], ['A상사 끊어줘', '10만원 더 올려서', '310만원'], ['A상사 10만원 깎아서 끊어줘', '310만원']]) assert.deepEqual((await run(said)).did, [['invoice_draft', 3_100_000, null]], said.join());
    for (const said of [['A상사 10만원 깎아줘', '고마워', 'A상사 310만원 계산서'], ['A상사 30만원 추가해줘', '30만원', '새 계산서로 310만원']]) assert.deepEqual((await run(said)).did, [['invoice_draft', 3_100_000, null]], said.join());
    assert.deepEqual((await run(['A상사 계산서 고쳐줘', '310만원'])).did, [['invoice_amend', 3_100_000, 'unclear']]);
    for (const [text, ok] of [['310만원으로 끊어줘', false], ['새로 310만원 끊어줘', true]] as const) {
      const a = closing();
      script(() => reply({ kind: 'ask', text: '얼마로 할까요?', ask: 'amount' }));
      await say(a, new FakePc(), 'A상사 10만원 더');
      script((b) => fc('invoice_draft', { counterparty: userText(b).match(/\[NAME_\d+\]/)![0], amount: toks(nowLine(b), 'AMT')[0], vat: null, item: '부품' }));
      const [c] = (await say(a, new FakePc(), text)).calls;
      assert.equal(c!.tool === 'invoice_draft' && c!.sameMonthOk, ok, `${text}: 이번 달에 끊은 계산서가 있으면 되묻는가`);
    }
    for (const first of ['배송비 10만원 넣어줘', '의자 1만원 깎아서 4만원으로 해줘', '의자값 4만원으로 바꿔줘']) for (const yes of ['응', '맞아', '그렇게 해줘']) {
      const pc = Object.assign(new FakePc(), { n: 1, drafts: [{ ref: 'd1', cp: cpId['A상사']!, amount: true, won: 3_000_000, vat: null, item: true, open: true }] });
      const a = closing();
      const pass = (b: Item) => fc('draft_edit', { draft: 'd1', amount: userText(b).match(/\[AMT_\d+\]/g)!.at(-1), vat: null, item: null });
      script(pass);
      await say(a, pc, first);
      script(pass);
      const { calls, reply: r } = await say(a, pc, yes);
      assert.deepEqual([calls.length, r.ask], [0, 'amount'], `${first} / ${yes}`);
    }
    assert.deepEqual((await run(['A상사 100만원어치 반품'])).did.map(([tool]) => tool), ['invoice_amend']);
    for (const text of ['A상사 반품비 5만원', 'A상사 반품 택배비 5만원', 'A상사 반품 2개 5만원 끊어줘']) assert.deepEqual((await run([text])).did.map(([tool]) => tool), ['invoice_draft'], text);
    for (const yes of ['응', '그래 해줘']) assert.deepEqual((await run(['A상사 10만원 더', '310만원', yes])).did.map(([tool]) => tool), ['invoice_amend'], yes);
    const open = () => Object.assign(new FakePc(), { n: 1, drafts: [{ ref: 'd1', cp: cpId['A상사']!, amount: true, vat: null, item: true, open: true }] });
    for (const text of ['10만원 올려줘', '10만원 깎아줘', '10만원 더 받기로 했어', '10만원 더 해줘', '10만원 추가', '10만원 까줘', '배송비 10만원 넣어줘', '올려줘 10만원', '10만원 받은 거 빼고', '선금 10만원 받았어']) assert.deepEqual(await run([text], 'draft_edit', open()), { did: [], ask: 'amount' }, text);
    assert.deepEqual(await run(['A상사 10만원 올려줘'], 'invoice_draft', open()), { did: [], ask: 'amount' });
    assert.deepEqual((await run(['B상사 290만원으로 바꿔줘'], 'invoice_draft', open())).did, [['invoice_draft', 2_900_000, null]]);
    assert.deepEqual((await run(['B상사 10만원 올려줘'], 'invoice_draft', open())).did, [['invoice_amend', 100_000, 'more']]);
    for (const text of ['290만원으로 고쳐줘', '290만원으로 바꿔 줘', '290만원 고쳐줘', '품목은 볼트로 하고 금액은 290만원', '300만원 말고 290만원이야']) assert.deepEqual((await run([text], 'draft_edit', open())).did, [['draft_edit', 2_900_000, null]], text);
    for (const text of ['배송비 10만원 넣어줘', 'A상사 배송비 10만원 넣어줘']) assert.deepEqual(await run([text], 'invoice_draft', open()), { did: [], ask: 'amount' }, text);
  });

  it('열린 카드에 "배송비 10만원 더해서 310만원으로"는 310만원이고 품목은 그대로다. 금액을 빼고 넘기거나 틀린 답이면 얼마인지 묻는다', async () => {
    const edit = async (text: string, args: (b: Item) => Item, won: number | null = 3_000_000) => {
      const pc = Object.assign(new FakePc(), { n: 1, drafts: [{ ref: 'd1', cp: cpId['A상사']!, amount: true, won, vat: null, item: true, open: true }] });
      script((b) => fc('draft_edit', { draft: 'd1', amount: null, vat: null, item: null, date_month_offset: null, date_day: null, quantity: null, unit_price: null, ...args(b) }), () => reply({ kind: 'did', text: '고쳤어요.' }));
      const { calls, reply: r } = await say(closing(), pc, text);
      assert.doesNotMatch(JSON.stringify(responds().map((x) => x.body)), /3,?000,?000/);
      return [calls.map((c) => c.tool === 'draft_edit' && [c.amount && 'value' in c.amount ? c.amount.value : null, c.item]), r.ask];
    };
    const last = (b: Item) => toks(nowLine(b), 'AMT').at(-1)!;
    for (const text of ['배송비 10만원 더해서 310만원으로 해줘', 'A상사 배송비 10만원 넣어서 310만원으로 바꿔줘']) assert.deepEqual(await edit(text, (b) => ({ amount: last(b), item: '배송비' })), [[[3_100_000, null]], null], text);
    for (const text of ['개당 10만원 더해서 310만원으로 해줘', '볼펜은 10만원 빼서 40만원으로 해줘']) assert.deepEqual(await edit(text, (b) => ({ amount: last(b) })), [[], 'amount'], text);
    for (const text of ['배송비 1만원 깎아서 4만원으로', '의자값 1만원 깎아서 4만원으로', '설치비 5만원 깎아서 10만원으로 해줘', '하나에 1만원 깎아서 4만원으로', '1만원 깎아서 4만원으로', '부가세 1만원 빼서 299만원으로', '배송비 10만원 더해서 320만원으로']) {
      for (const args of [(b: Item) => ({ amount: last(b) }), (b: Item) => ({ unit_price: last(b), quantity: '1' }), () => ({ item: '의자' })]) assert.deepEqual(await edit(text, args), [[], 'amount'], text);
    }
    assert.deepEqual(await edit('배송비 10만원 더해서 310만원으로 해줘', (b) => ({ amount: last(b) }), null), [[], 'amount']);
    assert.deepEqual(await edit('10만원 깎아서 290만원으로', (b) => ({ amount: last(b) })), [[[2_900_000, null]], null]);
    for (const text of ['배송비 금액 4만원으로 바꿔줘', '의자 금액은 4만원으로', '단가 금액 4만원으로 고쳐줘', '반품 2개 5만원']) assert.deepEqual(await edit(text, (b) => ({ amount: last(b) })), [[], 'amount'], text);
    for (const text of ['A상사 계산서 금액 290만원으로 바꿔줘', '아니 금액은 290만원', '볼트로 바꾸고 금액은 290만원', '품목은 볼트, 금액은 290만원으로']) assert.deepEqual(await edit(text, (b) => ({ amount: last(b) })), [[[2_900_000, null]], null], text);
    assert.deepEqual(await edit('300만원 말고 290만원 넣어줘', (b) => ({ amount: last(b) })), [[[2_900_000, null]], null]);
    assert.deepEqual(await edit('배송비 10만원 넣어줘', () => ({ item: '배송비' })), [[], 'amount']);
    assert.deepEqual(await edit('10만원 깎아줘', () => ({ amount: '{r9.last.total}' })), [[], 'amount']);
    assert.deepEqual(await edit('품목은 배송비로 바꿔줘', () => ({ item: '배송비' })), [[[null, '배송비']], null]);
  });

  it('새 카드의 부가세는 사장님이 말했거나 기억에 적어 둔 것만 쓰고, 모델만 넘긴 것은 쓰지 않는다', async () => {
    const vats = async (text: string) => {
      script((b) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0], amount: toks(nowLine(b), 'AMT')[0], vat: 'included', item: '디자인' }), () => reply({ kind: 'did', text: '카드를 만들었어요.' }));
      return (await say(closing(), new FakePc(), text)).calls.map((c) => c.tool === 'invoice_draft' && c.vat);
    };
    assert.deepEqual(await vats('A상사 디자인 110만원 끊어줘'), [null]);
    for (const said of ['부가세 포함 110만원', '110만원 세포함', '세금까지 다 해서 110만원', '110만원 + 세금', '110만원 별도', '110만원(포함)', '110만원 (별도)', '110만원, 별도', '세전 110만원', '세후 110만원', '10% 포함 110만원', 'v.a.t 포함 110만원', '부포 110만원', '110만원 부별', '110만원 부포함으로']) assert.deepEqual(await vats(`A상사 디자인 ${said} 끊어줘`), ['included'], said);
    for (const text of ['A상사 디자인 110만원 끊어줘 포함으로', 'A상사 디자인 110만원 부탁해요 별도로', 'A상사 디자인 110만원 (다 포함)']) assert.deepEqual(await vats(text), ['included'], text);
    for (const text of ['A상사 디자인 재료비 포함 110만원 끊어줘', 'A상사 공부포인트 110만원 끊어줘', 'A상사 전부별관 청소 110만원', 'A상사 배송비 넣어줘 포함해서 110만원', 'A상사 설치비 추가해줘 포함 110만원', 'A상사 부별 정산 110만원']) assert.deepEqual(await vats(text), [null], text);
    for (const text of ['A상사 디자인 110만원 부가세 포함된 거 아니야 끊어줘', 'A상사 디자인 110만원 부가세 포함이야? 끊어줘', 'A상사 디자인 110만원 부가세 포함 안 된 금액이야']) assert.deepEqual(await vats(text), [null], text);
    const mine = (t: string) => t === '[NAME_1]';
    assert.deepEqual(['[NAME_1] 부가세 포함\n[NAME_2] 부가세 별도', '[NAME_2] 부가세 포함', '계산서는 부가세 포함\n[NAME_1] 부가세 별도', '계산서는 부가세 포함', '[NAME_1] 부가세 포함\n[NAME_1] 부가세 별도', '[NAME_1] 배송비 포함'].map((m) => rememberedVat(m, mine)), ['included', null, 'separate', 'included', null, null]);
  });

  it('열린 카드의 부가세는 사장님이 부가세를 말했을 때만 바꾼다. 모델이 금액을 빼고 넘기면 말한 새 금액으로 채운다', async () => {
    const edit = async (text: string, args: (b: Item) => Item) => {
      const pc = Object.assign(new FakePc(), { n: 1, drafts: [{ ref: 'd1', cp: cpId['A상사']!, amount: true, vat: 'separate' as const, item: true, open: true }] });
      script((b) => fc('draft_edit', { draft: 'd1', amount: null, vat: 'included', item: null, date_month_offset: null, date_day: null, quantity: null, unit_price: null, ...args(b) }), () => reply({ kind: 'did', text: '바꿨어요.' }));
      return (await say(closing(), pc, text)).calls.map((c) => c.tool === 'draft_edit' && [c.amount && 'value' in c.amount ? c.amount.value : null, c.vat]);
    };
    const amount = (b: Item) => ({ amount: toks(nowLine(b), 'AMT')[0] });
    for (const args of [() => ({}), amount]) assert.deepEqual(await edit('그냥 290만원', args), [[2_900_000, null]]);
    for (const text of ['부가세 포함으로 바꿔줘', '포함으로', '아니 포함으로', '이거 포함이야', '세포함이야', '부가 포함으로', '세금까지 다 한 금액이야', '세금 따로야']) assert.deepEqual(await edit(text, () => ({})), [[null, 'included']], text);
    assert.deepEqual(await edit('부가세 포함해서 290만원으로', amount), [[2_900_000, 'included']]);
    for (const text of ['배송비 포함이야', '세금계산서 고쳐줘']) assert.deepEqual(await edit(text, () => ({})), [], text);
    assert.deepEqual([[['배송비 포함해서 310만원으로'], null], [['310만원 포함이요'], 'amount'], [['290만원이고 포함'], 'amount'], [['세금계산서 290만원'], null]].map(([l, asked]) => vatSaid(l as string[], asked as string | null)), [false, true, true, false]);
  });

  it('열린 카드가 여럿일 때 번호나 거래처로 부른 카드의 금액만 고친다. 다른 카드를 고르면 얼마인지 묻는다', async () => {
    type Edit = [text: string, draft: string | null, args?: Item];
    const edits = async (steps: Edit[], cards: Array<[cp: string, row?: number]> = [['A상사', 1], ['B상사', 2]]) => {
      const pc = Object.assign(new FakePc(), { n: 2, drafts: cards.map(([cp, row], i) => ({ ref: `d${i + 1}`, cp: cpId[cp]!, amount: true, won: (i + 1) * 100_000, vat: 'separate' as const, item: true, ...(row ? { row } : {}), open: true })) });
      const a = closing();
      let ask: unknown = null;
      for (const [text, draft, args] of steps) {
        if (draft === null) script(() => reply({ kind: 'ask', text: '어느 카드예요?', ask: 'which_card' }));
        else script((b) => fc('draft_edit', { draft, amount: toks(userText(b), 'AMT').at(-1) ?? null, vat: null, item: null, date_month_offset: null, date_day: null, quantity: null, unit_price: null, ...args }), () => reply({ kind: 'did', text: '바꿨어요.' }));
        ask = (await say(a, pc, text)).reply.ask;
      }
      return [...pc.calls.map((c) => c.tool === 'draft_edit' && [c.draft, c.amount && 'value' in c.amount ? c.amount.value : null]), ask];
    };
    for (const text of ['첫 번째 줄을 30만원으로 바꿔 줘', '첫번째 거 30만원으로', '1번 줄 금액은 30만원으로 고쳐줘', '첫 번째 줄 품목은 볼펜으로 바꾸고 금액은 30만원으로', 'A상사 30만원으로 바꿔줘']) {
      assert.deepEqual(await edits([[text, 'd1']]), [['d1', 300_000], null], text);
      assert.deepEqual(await edits([[text, 'd2']]), ['amount'], text);
    }
    assert.deepEqual(await edits([['두 번째 줄을 30만원으로 바꿔 줘', 'd2']], [['A상사', 1], ['A상사', 2]]), [['d2', 300_000], null]);
    assert.deepEqual(await edits([['첫 번째 줄을 30만원으로 바꿔 줘', 'd1']], [['B상사', 2]]), ['amount'], '첫 줄은 이미 발급돼 화면에 2번 줄만 열려 있다');
    assert.deepEqual(await edits([['첫 번째 카드 30만원으로 바꿔 줘', 'd1']], [['A상사'], ['B상사']]), ['amount'], '번호가 없는 카드');
    for (const text of ['첫 번째 줄을 30만원으로 바꿔 줘', 'A상사 30만원으로 바꿔 줘']) assert.deepEqual(await edits([[text, 'd1'], ['두 번째 줄은 부가세 포함으로', 'd2', { vat: 'included' }]]), [['d1', 300_000], 'amount'], text);
    for (const draft of ['d1', 'd2']) assert.deepEqual(await edits([['두 번째 줄 금액 바꿔줘', 'd2'], ['30만원', draft]]), draft === 'd2' ? [['d2', 300_000], null] : ['amount'], draft);
    const twelve = Array.from({ length: 12 }, (_, i): [string, number] => ['A상사', i + 1]);
    for (const [text, right] of [['여섯 번째 줄', 'd6'], ['열두 번째 줄', 'd12'], ['둘째 줄', 'd2'], ['첫 번째 줄 말고 두 번째 줄', 'd2']] as const) {
      for (const ask of [null, right]) for (const draft of ['d1', right]) assert.deepEqual(await edits([[`${text} 금액 바꿔줘`, ask], ['30만원', draft]], twelve), draft === right ? [[draft, 300_000], null] : ['amount'], `${text} ${draft}`);
      assert.deepEqual(await edits([[`${text}을 30만원으로 바꿔줘`, right]], twelve), [[right, 300_000], null], text);
    }
    for (const draft of ['d1', 'd2']) assert.deepEqual(await edits([['1번 줄이랑 2번 줄 금액 바꿔줘', null], ['30만원', draft]]), [[draft, 300_000], null], draft);
    for (const draft of ['d1', 'd2']) assert.deepEqual(await edits([['금액 바꿔줘', 'd2'], ['1번은 30만원 2번은 50만원', draft]]), draft === 'd2' ? [[draft, 500_000], null] : ['amount'], draft);
    assert.deepEqual(await edits([['30만 원이야', 'd1']], [['A상사']]), [['d1', 300_000], null]);
    for (const before of [[], [['B상사 금액 맞아?', null]]] as Edit[][]) {
      for (const [picked, right] of [['1번째 카드(A상사 100,000원)', 'd1'], ['A상사', 'd1'], ['2번째 카드(B상사 200,000원)', 'd2']] as const) {
        for (const draft of ['d1', 'd2']) assert.deepEqual(await edits([...before, ['30만원으로 바꿔줘', null], [picked, draft, { amount: '[AMT_1]' }]]), draft === right ? [[draft, 300_000], null] : ['amount'], `${before.length} ${picked} ${draft}`);
      }
    }
    for (const [cards, picks] of [
      [[['A상사'], ['A상사']], [['1번째 카드(A상사 100,000원)', 'd1'], ['2번째 카드(A상사 200,000원)', 'd2']]],
      [[['A상사', 2], ['A상사']], [['2번째 카드(A상사 100,000원)', 'd1'], ['4번째 카드(A상사 200,000원)', 'd2']]],
    ] as Array<[Array<[string, number?]>, Array<[string, string]>]>) {
      for (const [picked, right] of picks) for (const draft of ['d1', 'd2']) assert.deepEqual(await edits([['30만원으로 바꿔줘', null], [picked, draft, { amount: '[AMT_1]' }]], cards), draft === right ? [[draft, 300_000], null] : ['amount'], `같은 거래처 ${picked} ${draft}`);
    }
    for (const draft of ['d1', 'd2']) assert.deepEqual(await edits([['두 번째 줄을 30만원으로 바꿔 줘', draft]], [['A상사', 2], ['A상사']]), draft === 'd1' ? [[draft, 300_000], null] : ['amount'], `묶음 밖 카드 ${draft}`);
  });

  it('모델이 길이 상한에 닿아 답을 못 냈어도 카드 금액을 고치라는 말이면 얼마인지 묻는다. 그 밖의 말은 그대로 오류다', async () => {
    const pc = () => Object.assign(new FakePc(), { n: 1, drafts: [{ ref: 'd1', cp: cpId['A상사']!, amount: true, vat: null, item: true, open: true }] });
    const opts = mock.opts;
    mock.opts = { respondStatus: 'incomplete', respondOutput: [] };
    try {
      for (const text of ['배송비 10만원 넣어줘', '10만원 깎아줘']) assert.deepEqual((({ kind, ask, text: t }) => [kind, ask, t.slice(0, 7)])((await say(closing(), pc(), text)).reply), ['ask', 'amount', '얼마로 할까요'], text);
      for (const text of ['A상사에서 10만원 들어왔어?', 'B상사 10만원 끊어줘', '품목 바꿔줘']) await assert.rejects(say(closing(), pc(), text), (e: { code?: string }) => e.code === 'chat.unavailable', text);
      mock.opts = { respondStatus: 'incomplete', respondOutput: fc('invoice_draft', { counterparty: '[NAME_1]', amount: '[AMT_1]', vat: null, item: null }) };
      const fresh = new FakePc();
      await assert.rejects(say(closing(), fresh, 'A상사 10만원 끊어줘'), (e: { code?: string }) => e.code === 'chat.unavailable', '다 오지 않은 답의 카드는 만들지 않는다');
      assert.equal(fresh.drafts.length, 0);
    } finally {
      mock.opts = opts;
    }
  });

  it('게이트웨이가 끊은 모델 호출은 그 턴에서 한 번만 다시 부른다. 두 번 끊기면 오류 하나로 끝나고, 한도 거절과 35초를 넘긴 턴은 다시 부르지 않는다', async () => {
    const keep = mock.opts;
    const cutting = (cuts: number, how: { status: number; code: string }, onCut: () => void = () => {}) => {
      let left = cuts;
      mock.opts = { ...keep, fail: { get '/v1/respond'() { return left-- > 0 ? (onCut(), how) : undefined; } } };
    };
    const cut = { status: 503, code: 'gateway.upstream_error' };
    const draft = () => fc('invoice_draft', { counterparty: '[NAME_1]', amount: '[AMT_1]', vat: null, item: null });
    const turn = async (text: string, ...steps: Array<(body: Item) => Item[]>) => {
      const pc = new FakePc();
      const before = responds().length;
      script(...steps);
      const r = await say(closing(), pc, text).then((x) => x.reply.kind, (e: { code?: string }) => e.code);
      return [r, responds().length - before, pc.drafts.length];
    };
    try {
      cutting(1, cut);
      assert.deepEqual(await turn('A상사 10만원 끊어줘', draft), ['ask', 2, 1], '첫 호출이 끊김');
      let n = 0;
      mock.opts = { ...keep, fail: { get '/v1/respond'() { return ++n === 2 ? cut : undefined; } } };
      assert.deepEqual(await turn('이번 달 매출 알려줘', () => fc('sales_summary', { month_offset: 0, period: 'month', counterparty: null }), (b) => reply({ show: [lastOutput(b)!.ref!] })), ['answer', 3, 0], '도구 답을 보낸 호출이 끊김');
      cutting(2, cut);
      assert.deepEqual(await turn('A상사 10만원 끊어줘', draft), ['chat.unavailable', 2, 0], '두 번 끊김');
      cutting(1, { status: 429, code: 'policy.rate_limited' });
      assert.deepEqual((await turn('A상사 10만원 끊어줘', draft)).slice(1), [1, 0], '한도 거절');
      cutting(1, cut, () => (clock += 36_000));
      assert.deepEqual(await turn('A상사 10만원 끊어줘', draft), ['chat.unavailable', 1, 0], '35초를 넘김');
    } finally {
      mock.opts = keep;
    }
  });

  it('열린 카드가 없는데 모델이 어느 카드인지 물으면 부른 거래처의 끊은 계산서를 고칠 카드를 연다. 고쳐 달라는 말이 아니거나 거래처를 모르면 그대로 묻는다', async () => {
    const asked = async (text: string, pc = new FakePc()) => {
      script(() => reply({ kind: 'ask', text: '지금 열려 있는 카드가 없어서요. 어느 계산서예요?', ask: 'which_card' }));
      const { calls, reply: r } = await say(closing(), pc, text);
      return [calls.map((c) => c.tool === 'invoice_amend' && [c.counterpartyId, c.amount && 'value' in c.amount ? c.amount.value : null, c.heard.means, c.issued]), r.ask];
    };
    assert.deepEqual(await asked('A상사 290만원으로 바꿔 줘'), [[[cpId['A상사'], 2_900_000, 'new', null]], null]);
    assert.deepEqual(await asked('A상사 10만원 깎아줘'), [[[cpId['A상사'], 100_000, 'less', null]], null]);
    assert.deepEqual(await asked('A상사 5일거 290만원으로 고쳐줘'), [[[cpId['A상사'], 2_900_000, 'new', '-05']], null]);
    for (const text of ['A상사 지워줘', '290만원으로 바꿔 줘', 'A상사 10만원 더', 'A상사랑 B상사 290만원으로 바꿔 줘']) assert.deepEqual(await asked(text), [[], 'which_card'], text);
    const none = Object.assign(new FakePc(), { exec: () => ({ ref: null, status: 'empty', fields: null, needs: null }) as ToolOutput });
    script(() => fc('reply', { kind: 'ask', text: '어느 계산서예요?', ask: 'which_card', reason: null }), (b) => (assert.equal(lastOutput(b)!.status, 'empty'), reply({ kind: 'ask', text: '끊은 계산서를 못 찾았어요. 어느 계산서예요?', ask: 'which_card' })));
    assert.equal((await say(closing(), none, 'A상사 290만원으로 바꿔 줘')).reply.ask, 'which_card');
  });

  it('"금액 고쳐줘" 다음에 말한 금액은 모델이 열린 카드가 없다고 해도 부른 거래처의 계산서를 고칠 카드로 간다', async () => {
    const chain = async (lines: string[], last: (b: Item) => Item[]) => {
      const a = closing();
      const pc = new FakePc();
      for (const line of lines.slice(0, -1)) {
        script(() => reply({ kind: 'ask', text: '얼마로 고칠까요?', ask: 'amount' }));
        await say(a, pc, line);
      }
      script(last, () => reply({ kind: 'answer', text: '열린 카드가 없어요.' }));
      const { calls } = await say(a, pc, lines.at(-1)!);
      return calls.map((c) => (c.tool === 'invoice_amend' ? [c.counterpartyId, c.amount && 'value' in c.amount ? c.amount.value : null, c.heard.means] : [c.tool]));
    };
    const none = () => reply({ kind: 'answer', text: '열린 카드가 없어요.' });
    const edit = (b: Item) => fc('draft_edit', { draft: 'd1', amount: toks(nowLine(b), 'AMT')[0], vat: null, item: null });
    for (const last of [none, edit]) {
      assert.deepEqual(await chain(['A상사 금액 고쳐줘', '290만원으로 해줘'], last), [[cpId['A상사'], 2_900_000, 'new']]);
      assert.deepEqual(await chain(['A상사 금액 고쳐줘', '10만원 줄여줘'], last), [[cpId['A상사'], 100_000, 'less']]);
    }
    for (const lines of [['A상사 고마워', '290만원이 들어왔어'], ['A상사 금액 고쳐줘', 'B상사 290만원 끊어줘'], ['금액 고쳐줘', '290만원으로 해줘']]) assert.deepEqual(await chain(lines, none), [], lines.join(' / '));
  });

  it('같은 계산서를 고칠 카드에 금액을 더 말하면 카드를 띄웠다고만 한다. 금액을 채웠는지는 고른 계산서에 달렸다', async () => {
    const a = closing();
    const pc = new FakePc();
    const amend = (b: Item) => fc('invoice_amend', { invoice: null, amount: toks(nowLine(b), 'AMT')[0] ?? null, vat: null, item: null, date_month_offset: null, date_day: null, counterparty: toks(userText(b), 'NAME')[0] });
    const said: string[] = [];
    for (const text of ['A상사 끊은 거 취소', '아까 그거 맞는데 금액만 120만', '거기서 10만원 깎아줘']) {
      script(amend);
      said.push(shownText((await say(a, pc, text)).reply));
    }
    assert.deepEqual(said, ['고칠 계산서를 띄워 뒀어요.', '고칠 계산서를 띄워 뒀어요.', '고칠 계산서를 띄워 뒀어요.']);
  });

  it('고를 곳을 보인 뒤 상호 일부로 답하면("전자몰이요") 모델에게 고른 거래처로 알린다. 못 고른 채 다시 물으면 같은 고를 곳을 다시 띄운다', async () => {
    const a = agent();
    const pc = new FakePc();
    const where = () => reply({ kind: 'ask', text: '어느 곳이에요?', ask: 'counterparty' });
    script(where);
    const first = (await say(a, pc, '한빛')).reply.choices!;
    script(where);
    assert.deepEqual((await say(a, pc, '30만원이요')).reply.choices, first);
    script(where);
    await say(a, pc, '전자몰 말고');
    assert.doesNotMatch(nowLine(responds().at(-1)!.body as Item), /고른 거래처/);
    script((b) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME').at(-1), amount: toks(userText(b), 'AMT')[0], vat: null, item: '컨설팅' }), () => reply({ kind: 'did', text: '네.' }));
    const { calls } = await say(a, pc, '전자몰이요');
    assert.match(nowLine(responds().at(-1)!.body as Item), /^사용자: 전자몰이요 \(고른 거래처: \[NAME_\d+\] \[BIZNO_\d+\]\)$/);
    assert.deepEqual(calls.map((c) => c.tool === 'invoice_draft' && new CounterpartyRepo(db).get(c.counterpartyId)!.name.replace(/ /g, '')), ['한빛전자몰']);
  });

  it('상호 일부만 말했는데("도담은") 모델이 모르는 거래처로 다루면 그 거래처인지 묻는다. 그 말을 이름으로 다루지 않은 답은 그대로다', async () => {
    const book = new CounterpartyRepo(db);
    const id = book.create({ name: '도담디자인', bizNo: syntheticBizNo(197), email: null }).id;
    try {
      const after = async (text: string, r: Parameters<typeof reply>[0]) => {
        script(() => reply(r));
        const { reply: out } = await say(agent(), new FakePc(), text);
        return out.choices ?? out.text;
      };
      assert.deepEqual(await after('도담은', { text: '도담은 거래처 목록에 없는 이름이에요.' }), [id]);
      assert.deepEqual(await after('도담은', { kind: 'ask', text: '도담으로 세금계산서를 끊어 드릴까요?' }), [id]);
      assert.equal(await after('디자인은 현금영수증 꼭 해야 돼?', { text: '디자인은 거래처가 사업자면 현금영수증 없이 세금계산서로 돼요.' }), '디자인은 거래처가 사업자면 현금영수증 없이 세금계산서로 돼요.');
      assert.equal(await after('디자인 단가는 얼마가 좋아', { text: '디자인 단가는 제가 정해 드리기 어려워요.' }), '디자인 단가는 제가 정해 드리기 어려워요.');
    } finally {
      book.delete(id);
    }
  });

  it('고를 곳이 하나뿐일 때 아니라고 하지 않고 말을 이으면("입금됐나") 그 거래처로 본다. "도담 말고", "아뇨"처럼 마다하면 같은 곳을 다시 묻지 않는다', async () => {
    const book = new CounterpartyRepo(db);
    const id = book.create({ name: '도담디자인', bizNo: syntheticBizNo(197), email: null }).id;
    try {
      const next = async (text: string) => {
        const a = agent();
        const pc = new FakePc();
        script(() => reply({ text: '도담은 거래처 목록에 없는 이름이에요.' }));
        await say(a, pc, '도담은');
        script(() => fc('receivables', { counterparty: '도담' }), () => reply({ text: '확인했어요.' }));
        const r = await say(a, pc, text);
        return { asked: r.reply.choices ?? null, looked: r.calls.map((c) => c.tool === 'receivables' && c.counterpartyId) };
      };
      assert.deepEqual(await next('입금됐나'), { asked: null, looked: [id] });
      for (const no of ['아니 도담 말고', '도담 아닌데요', '아뇨', '아닙니다', '아니에요', '틀렸어', '안 맞아요']) assert.deepEqual(await next(no), { asked: null, looked: [] }, no);
    } finally {
      book.delete(id);
    }
  });

  it('"저번달보다 많나"에 모델이 달끼리 빼서 답해도 앱이 같은 날까지 견준 말로 답한다. 다른 것도 물었거나 견주지 않은 말이면 모델 답 그대로다', async () => {
    const a = agent();
    const pc = new FakePc();
    const sales = (month_offset: number) => () => fc('sales_summary', { month_offset, period: 'month', counterparty: null });
    const text = async (say_: string, ...steps: Array<() => Item[]>) => {
      script(...steps, () => reply({ text: '이번 달과 지난달을 봤어요.' }));
      return (await say(a, pc, say_)).reply.text.replace(/r\d+/g, 'r');
    };
    const app = '이번 달 매출은 {r.book.total}이에요. {r.book.compare}.';
    assert.equal(await text('저번달보다 많나 적나', sales(0), sales(-1)), app);
    assert.equal(await text('이번 달 매출 지난달이랑 비교해 줘', sales(0)), app);
    assert.equal(await text('저번달 매출은', sales(-1)), '이번 달과 지난달을 봤어요.');
    assert.equal(await text('저번달보다 많나, 낼 돈도 알려줘', sales(0), () => fc('payables', { counterparty: null })), '이번 달과 지난달을 봤어요.');
  });

  it('세무사에게 보낼 자료를 묶어 달라는 말에 모델이 리포트 PDF 카드를 띄우면, 묶기는 아직이라고 밝힌다. PDF만 달라고 했으면 PDF 이름만 말한다', async () => {
    const a = agent();
    const pc = new FakePc();
    const text = async (say_: string) => {
      script(() => fc('card', { kind: 'report_pdf', doc: null, month_offset: 0, counterparty: null, biz_no: null, email: null, note: null }));
      return (await say(a, pc, say_)).reply.text.replace(/r\d+/g, 'r');
    };
    assert.equal(await text('세무사한테 보낼 11월 자료 묶어 줘'), '자료를 한 번에 묶는 일은 아직 준비 중이에요. 대신 {r.first.counterparty} PDF를 띄웠어요.');
    assert.equal(await text('세무사한테 보낼 리포트 PDF 줘'), '{r.first.counterparty} PDF');
  });

  it('받아 둔 서류를 보거나 인쇄하자는 말에 모델이 cert_draft를 불러도 문서함 서류 카드(card document)로 보낸다. 떼자는 말이 있으면 발급 카드다', async () => {
    const a = agent();
    const pc = new FakePc();
    const tools: string[] = [];
    for (const text of ['납세증멍서 인쇄좀', '과세표준증명 받아 둔 거 좀 보여 주게', '등록증명 usb에 넣게 열어 줘', '납세증명서 떼서 인쇄해 줘', '납세증명서 하나 발급해 줘']) {
      script(() => fc('cert_draft', { doc: '납세증명서', purpose: null }), () => reply({ kind: 'did', text: '준비했어요.' }));
      const r = await say(a, pc, text);
      tools.push(r.calls.map((c) => (c.tool === 'card' ? `card ${c.kind}` : c.tool)).join());
    }
    assert.deepEqual(tools, ['card document', 'card document', 'card document', 'cert_draft', 'cert_draft']);
  });

  describe('간이과세자와 면세사업자', () => {
    const NO_SIMPLE = '간이과세자는 세금계산서를 발급할 수 없어요. 아무것도 발급하지 않았어요.';
    const NO_EXEMPT = '면세사업자는 세금계산서를 발급할 수 없어요. 아무것도 발급하지 않았어요. 계산서는 홈택스에서 발급할 수 있어요. 아래 [이동]을 누르면 그 화면이 열려요.';
    const NO_VAT = '면세사업자는 부가세 신고가 없어요.';
    const as = async (kind: TaxKind | null, run: () => Promise<void>) => {
      clock = Date.parse('2026-12-22T03:00:00Z');
      const repo = new ProfileRepo(db);
      repo.setTaxKind(profileId, syntheticBizNo(80), kind);
      try {
        await run();
      } finally {
        repo.setTaxKind(profileId, syntheticBizNo(80), null);
      }
    };
    const draft = (b: Item) => fc('invoice_draft', { counterparty: toks(nowLine(b), 'NAME')[0] ?? 'x', amount: toks(nowLine(b), 'AMT')[0] ?? null, vat: null, item: null });
    const said = async (text: string, ...steps: Parameters<typeof script>) => {
      script(...steps);
      const r = await say(agent(), new FakePc(), text);
      assert.equal(plan.length, 0, text);
      return r;
    };

    it('끊어 달라면 모델이 카드를 만들려 하든, 거래처나 금액을 묻든, 못 한다고 하든 까닭을 말한다. 면세면 홈택스 [이동]을 붙인다', async () => {
      const asks: Array<[string, (b: Item) => Item[]]> = [
        ['A상사 100만원 계산서 끊어줘', draft],
        ['계산서 끊어줘', draft],
        ['A상사 100만원 계산서 끊어줘', () => reply({ text: '면세사업자는 세금계산서를 발급할 수 없어요.' })],
        ['A상사 에어컨 고쳐준 거 20만원 계산서 발급해줘', draft],
        ['A상사 수정테이프 20만원 계산서 끊어줘', draft],
        ['A상사 디자인 수정비 30만원 계산서 끊어줘', draft],
        ['A상사 반품 배송비 3만원 계산서 끊어줘', draft],
        ['A상사 지난달처럼 끊어줘', (b) => fc('invoice_again', { counterparty: toks(nowLine(b), 'NAME')[0] })],
        ['계산서 끊어줘', () => reply({ kind: 'ask', text: '어느 거래처로 할까요?', ask: 'counterparty' })],
        ['A상사 계산서 끊어줘', () => fc('reply', { kind: 'ask', text: '얼마로 할까요?', ask: 'amount', reason: null })],
        ['A상사 100만원 계산서 끊어줘', () => fc('reply', { kind: 'cannot', text: '', ask: null, reason: 'other' })],
      ];
      for (const [text, step] of asks) {
        await as('simple', async () => {
          const r = await said(text, step);
          assert.deepEqual([r.reply.text, r.reply.ask, r.calls], [NO_SIMPLE, null, []], text);
        });
        await as('exempt', async () => {
          const r = await said(text, step);
          assert.deepEqual([r.reply.text, r.reply.ask], [NO_EXEMPT, null], text);
          assert.deepEqual(r.calls.map((c) => c.tool === 'open_site' && c.site), ['hometax'], text);
        });
      }
    });

    it('끊을 수 있는지, 어떻게 끊는지만 물으면 아무것도 발급하지 않았다는 말을 붙이지 않는다', async () => {
      const asks: Array<[string, (b: Item) => Item[]]> = [
        ['세금계산서 돼?', () => reply({ text: '네, 거래처와 금액을 말씀해 주세요.' })],
        ['세금계산서도 끊을 수 있어?', () => reply({ kind: 'cannot', text: '', reason: 'other' })],
        ['세금계산서 돼?', draft],
        ['세금계산서 어떻게 끊어?', () => reply({ text: '거래처와 금액을 말씀해 주세요.' })],
      ];
      for (const [text, step] of asks) {
        await as('simple', async () => assert.equal((await said(text, step)).reply.text, '간이과세자는 세금계산서를 발급할 수 없어요.', text));
        await as('exempt', async () => {
          const r = await said(text, step);
          assert.equal(r.reply.text, NO_EXEMPT.replace(' 아무것도 발급하지 않았어요.', ''), text);
          assert.deepEqual(r.calls.map((c) => c.tool), ['open_site'], text);
        });
      }
    });

    it('거래 기록을 먼저 찾아본 뒤 거절해도 못 한다는 말과 [이동]이 나온다', async () => {
      const look = (b: Item) => fc('invoice_history', { counterparty: toks(nowLine(b), 'NAME')[0] });
      await as('exempt', async () => {
        const told = await said('A상사 100만원 계산서 끊어줘', look, () => reply({ text: '면세사업자는 세금계산서를 발급할 수 없어요.' }));
        assert.equal(told.reply.text, '면세사업자는 세금계산서를 발급할 수 없어요. 계산서는 홈택스에서 발급할 수 있어요. 아래 [이동]을 누르면 그 화면이 열려요.');
        assert.deepEqual(told.calls.map((c) => c.tool), ['invoice_history', 'open_site']);
        const asked = await said('A상사 계산서 끊어줘', look, () => reply({ kind: 'ask', text: '얼마로 할까요?', ask: 'amount' }));
        assert.deepEqual([asked.reply.text, asked.reply.ask], [NO_EXEMPT, null]);
      });
      await as('simple', async () => assert.equal((await said('A상사 계산서 끊어줘', look, () => reply({ kind: 'ask', text: '얼마로 할까요?', ask: 'amount' }))).reply.text, NO_SIMPLE));
    });

    it('일반과세자, 세금계산서 발급사업자, 아직 모르는 사업자는 그대로 발급 카드를 만든다', async () => {
      for (const kind of ['general', 'simple_invoice', null] as const) {
        await as(kind, async () => {
          const r = await said('A상사 100만원 계산서 끊어줘', draft, () => reply({ kind: 'did', text: '준비할게요.' }));
          assert.deepEqual(r.calls.map((c) => c.tool), ['invoice_draft'], String(kind));
        });
      }
    });

    it('이미 끊은 세금계산서를 고치는 일은 막지 않고, 조회와 같이 부르면 모델이 이어 답한다', async () => {
      await as('simple', async () => {
        const fix = await said('A상사 10만원 깎아줘', draft, () => reply({ kind: 'did', text: '띄웠어요.' }));
        assert.deepEqual(fix.calls.map((c) => c.tool), ['invoice_amend']);
        for (const text of ['A상사 수정세금계산서 끊어줘', 'A상사 환불했어 마이너스로 끊어줘', 'A상사 10만원 빼고 수정해서 끊어줘', 'A상사 반품됐어 계산서 취소 발급해줘', 'A상사 지난달 계산서 취소해줘', 'A상사 지난달 계산서 50만원으로 바꿔서 끊어줘', 'A상사 계산서 두 번 나갔어', 'A상사 계산서 다시 끊어줘 10만원 더해서']) {
          assert.deepEqual((await said(text, draft, () => reply({ kind: 'did', text: '띄웠어요.' }))).calls.map((c) => c.tool), ['invoice_amend'], text);
          assert.deepEqual((await said(text, () => reply({ kind: 'ask', text: '어느 거래처로 할까요?', ask: 'counterparty' }))).reply.ask, 'counterparty', text);
        }
        const a = agent();
        const pc = new FakePc();
        script(() => reply({ kind: 'ask', text: '어느 거래처로 할까요?', ask: 'counterparty' }), draft, () => reply({ kind: 'did', text: '띄웠어요.' }));
        await say(a, pc, '수정세금계산서 끊어줘');
        assert.deepEqual((await say(a, pc, 'A상사')).calls.map((c) => c.tool), ['invoice_amend']);
        for (const text of ['이번 달에 끊은 계산서는 없어요.', '돈을 못 받은 계산서는 못 찾았어요.']) {
          const listed = await said('이번 달 끊은 계산서 보여주고 A상사 100만원 계산서 끊어줘', (b) => [...fc('invoice_history', { counterparty: null }), ...draft(b)], () => reply({ text }));
          assert.equal(listed.reply.text, `${text} ${NO_SIMPLE}`);
        }
        const both = await said('이번 달 매출 보여주고 A상사 100만원 계산서 끊어줘', (b) => [...fc('sales_summary', { month_offset: 0, period: 'month', counterparty: null }), ...draft(b)], () => reply({ text: '매출이에요.' }));
        assert.equal(both.reply.text, `매출이에요. ${NO_SIMPLE}`);
      });
    });

    it('상황판이 발급과 부가세 신고를 못 하는 사업자라고 알리고, 못 한다는 문장은 세금계산서를 도와준다고 하지 않는다', async () => {
      const board = async () => {
        let line = '';
        const r = await said('일정 잡아줘', (b) => ((line = /사업자: .*/.exec(userText(b))![0]), reply({ kind: 'cannot', text: '', reason: 'other' })));
        return [line, r.reply.text];
      };
      const other = '그건 제가 할 수 없는 일이에요. 증명서, 매출과 받을 돈은 도와드릴 수 있어요.';
      await as('simple', async () => assert.deepEqual(await board(), ['사업자: 간이과세자(세금계산서 발급 못 함)', other]));
      await as('exempt', async () => assert.deepEqual(await board(), ['사업자: 개인 면세사업자(세금계산서 발급 못 함, 부가세 신고 없음)', other]));
      await as('general', async () => assert.deepEqual(await board(), ['사업자: 개인 사업자(과세)', CHAT_AGENT_CANNOT_TEXT.other]));
    });

    it('면세사업자의 부가세 물음은 부가세 신고가 없다고만 답한다', async () => {
      await as('exempt', async () => {
        const vat = await said('이번 부가세 얼마야?', () => fc('vat_summary', {}));
        assert.deepEqual([vat.reply.text, vat.calls], [NO_VAT, []]);
        let out: unknown;
        await said('이번 달 매출이랑 부가세 알려줘', () => [...fc('sales_summary', { month_offset: 0, period: 'month', counterparty: null }), ...fc('vat_summary', {})], (b) => ((out = lastOutput(b)), reply({ text: '매출이에요.' })));
        assert.deepEqual([(out as ToolOutput).ref, 'deadlines' in (out as object)], [null, false]);
      });
    });
  });
});
