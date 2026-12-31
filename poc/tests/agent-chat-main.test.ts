import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { CHAT_ADVICE_TEXT, type DomainCall, type LeftOut, type ShownReply, type StepParams, type StepResult, type ToolOutput } from '@sax/engine';
import { finalOf, fixJosa, SLOT_FIELDS, type AmendSource } from '@sax/chat-core';
import { CHAT_SCOPE_IDLE_MS, nextChatDayAt } from '@sax/redaction';
import {
  AGENT_CASH_MISSING_TEXT,
  AGENT_ERROR_TEXT,
  AGENT_UNAVAILABLE_TEXT,
  AGENT_SETUP_TEXT,
  AGENT_SLOT_MISSING_TEXT,
  AGENT_STEP_MAX,
  AgentChat,
  type AgentChatPorts,
  type ReportSyncStart,
  type SettingResult,
  type AgentCounterparty,
  type AgentPhase,
  type CashFlowValues,
  type DepositMatch,
  type DepositPaid,
  type DraftCard,
  type IssuedRow,
  type ReceivableRow,
} from '../apps/desktop/src/agent-chat.ts';
import type { AgainDraft } from '../apps/desktop/src/board.ts';

const BOOK: AgentCounterparty[] = [
  { id: 'cpA', name: 'A상사', item: '컨설팅' },
  { id: 'cpB', name: 'B상사', item: null, bizNo: '100-71-27105' },
  { id: 'cpC', name: 'C테크', item: '유지보수' },
];
const ISSUED: IssuedRow[] = [
  { counterpartyId: 'cpA', counterparty: 'A상사', date: '2026-10-15', total: 1_100_000, approvalNo: '20261015-41000012-00000001' },
  { counterpartyId: 'cpB', counterparty: 'B상사', date: '2026-10-20', total: 550_000 },
  { counterpartyId: 'cpA', counterparty: 'A상사', date: '2026-09-03', total: 2_200_000 },
  { counterpartyId: null, counterparty: 'C테크', date: '2026-11-02', total: null },
];
const PORT_KEYS = ['step', 'profileId', 'drafts', 'issued', 'receivables', 'payables', 'invoices', 'cashFlow', 'vat', 'counterparties', 'today', 'onProgress', 'now', 'route', 'onReaction', 'onEvent', 'newId', 'board', 'documents', 'bundle', 'setting', 'promise', 'reportSync', 'lockAfterTurn', 'again', 'retry', 'checkBiz', 'report', 'reportPdf', 'bizStatus', 'myBusiness', 'depositMatch', 'canChangePin', 'authChoices', 'canPair', 'setRemarks'];
const DRAFT_KEYS = ['list', 'setupMissing', 'create', 'update', 'redraft', 'discard', 'amend', 'amendReady', 'openAmends', 'openCerts'];

type Handler = (p: StepParams) => StepResult;
const reply = (r: Partial<ShownReply>): StepResult => ({ kind: 'reply', reply: { kind: 'answer', text: '확인했어요.', show: [], ask: null, filtered: null, values: {}, unknownName: null, ...r } });
const tools = (...calls: DomainCall[]): StepResult => ({ kind: 'tools', calls: calls.map((c, i) => ({ callId: `call-${'abcdefgh'[i]}`, ...c })) });
const outputs = (p: StepParams): ToolOutput[] => {
  assert.ok('continue' in p, 'continue 호출');
  return p.continue.outputs.map((o) => o.output);
};
const frame = (p: StepParams) => {
  assert.ok('start' in p, 'start 호출');
  return p.start.frame;
};

class FakeDrafts {
  cards: DraftCard[] = [];
  creates: unknown[][] = [];
  updates: unknown[][] = [];
  discards: string[] = [];
  setupGap = false;
  setupMissing() {
    return this.setupGap;
  }
  list() {
    return this.cards.map((c) => ({ ...c }));
  }
  create(counterpartyId: string, amount: number, vat: DraftCard['vat'], item: string | null, extra?: { writeDate?: string | null }) {
    this.creates.push([counterpartyId, amount, vat, item, ...(extra?.writeDate ? [extra.writeDate] : [])]);
    if (this.setupGap) return { setup: true as const };
    const runId = `run-${this.cards.length + 1}`;
    this.cards.push({ runId, counterpartyId, amount, vat, item: item ?? BOOK.find((c) => c.id === counterpartyId)!.item, status: 'draft' });
    return { runId };
  }
  update(runId: string, patch: { amount?: number; vat?: DraftCard['vat']; item?: string }) {
    this.updates.push([runId, patch]);
    Object.assign(this.cards.find((c) => c.runId === runId)!, patch);
  }
  redrafts: unknown[][] = [];
  redraft(runId: string, patch: { amount?: number; vat?: DraftCard['vat']; item?: string }) {
    this.redrafts.push([runId, patch]);
    const id = `run-${this.cards.length + 1}`;
    this.cards.push({ ...this.cards.find((c) => c.runId === runId)!, ...patch, runId: id, status: 'draft' });
    return { runId: id, replaced: true };
  }
  discard(runId: string) {
    this.discards.push(runId);
    this.cards.find((c) => c.runId === runId)!.status = 'stopped';
  }
  amends: AmendSource[][] = [];
  amend(originals: AmendSource[]) {
    this.amends.push(originals);
    return { runId: `amend-${this.amends.length}` };
  }
  amendReady() {
    return true;
  }
  openAmends() {
    return [];
  }
  openCerts() {
    return [];
  }
}

function guarded<T extends object>(o: T, allowed: string[], strays: string[]): T {
  return new Proxy(o, {
    get(t, k, r) {
      if (typeof k === 'string' && !allowed.includes(k)) {
        strays.push(k);
        return undefined;
      }
      const v = Reflect.get(t, k, r);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
}

let plan: Handler[];
let sent: StepParams[];
let drafts: FakeDrafts;
let phases: AgentPhase[];
let strays: string[];
let clock: number;
let profile: string | null;
let receivable: ReceivableRow[] | null;
let payable: ReceivableRow[] | null;
let cash: CashFlowValues | null;
let cashMonths: string[];
let issued: IssuedRow[];
let invoiceAsks: Array<[string, number, boolean]>;
let without: LeftOut | null;
let local: unknown[][];
let promised: ReceivableRow[] | null;
let settingResult: SettingResult | void;
let syncStart: ReportSyncStart;
let againOf: Record<string, AgainDraft | 'none' | 'this_month'>;
let depositOf: Record<string, DepositMatch | DepositPaid | 'none' | null>;
let pinOn: boolean;
let pairOn: boolean;
let authNow: Awaited<ReturnType<NonNullable<AgentChatPorts['authChoices']>>>;
let retried: Awaited<ReturnType<NonNullable<AgentChatPorts['retry']>>>;
let bizNow: Record<string, Partial<AgentCounterparty>>;
let reportFile: { name: string; pages: number | null } | null;
let bookTotal: number | null;
let reportNow: Awaited<ReturnType<NonNullable<AgentChatPorts['report']>>>;
let vatNow: Partial<Awaited<ReturnType<AgentChatPorts['vat']>>>;
let bizOf: Record<string, Awaited<ReturnType<NonNullable<AgentChatPorts['bizStatus']>>>>;

function chat(): AgentChat {
  const ports: AgentChatPorts = {
    step: async (p) => {
      sent.push(structuredClone(p));
      const h = plan.shift();
      assert.ok(h, '각본에 남은 단계가 있다');
      return h(p);
    },
    profileId: () => profile,
    drafts: guarded(drafts, DRAFT_KEYS, strays),
    issued: () => issued,
    invoices: async (kind, month, months, ofPartner) => {
      invoiceAsks.push([month, months, ofPartner]);
      const at = (ym: string) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7));
      const end = Math.ceil(at(month) / months) * months;
      const rows = kind === 'sale' ? issued.filter((x) => at(x.date) > end - months && at(x.date) <= end && !without?.months.includes(x.date.slice(0, 7))) : [];
      const line = { amount: rows.reduce((t, x) => t + (x.total ?? 0), 0), partial: false };
      return { line, rows, without, ...(bookTotal !== null && kind === 'sale' ? { book: { total: { amount: bookTotal, partial: !!without }, parts: [{ name: '세금계산서', line }] } } : {}) };
    },
    receivables: async () => receivable,
    payables: async () => payable,
    cashFlow: async (m) => (cashMonths.push(m), cash),
    counterparties: () => BOOK,
    today: () => '2026-11-12',
    vat: async () => vatNow as Awaited<ReturnType<AgentChatPorts['vat']>>,
    onProgress: (p) => phases.push(p),
    now: () => clock,
    documents: async () => [
      { id: 'doc-1', name: '사업자등록증명', code: 'H-03', issuedOn: '2026-10-02', printable: true },
      { id: 'doc-2', name: '납세증명서', code: 'H-04', issuedOn: '2026-11-01', printable: true },
      { id: 'doc-3', name: '은행 낼 것', code: 'H-03', issuedOn: '2026-11-03', printable: true },
      { id: 'doc-4', name: '임대차계약서', code: null, issuedOn: null, printable: false },
    ],
    report: async (month, months) => (local.push(['report', month, months]), reportNow),
    reportPdf: async (month) => (local.push(['reportPdf', month]), reportFile),
    bizStatus: async (bizNo) => (local.push(['bizStatus', bizNo]), bizOf[bizNo] ?? null),
    myBusiness: () => ({ name: '바다디자인', email: 'shop@example.com' }),
    setting: async (key, value, doc) => (local.push(['setting', key, value, ...(doc ? [doc] : [])]), settingResult),
    reportSync: async () => (local.push(['reportSync']), syncStart),
    lockAfterTurn: () => void local.push(['lock']),
    again: async (id) => (local.push(['again', id]), againOf[id] ?? 'none'),
    retry: async (id) => (local.push(['retry', id]), retried),
    checkBiz: async (ids) => {
      local.push(['checkBiz', ...ids]);
      for (const id of ids) Object.assign(BOOK.find((c) => c.id === id)!, bizNow[id]);
    },
    promise: async (id, on) => (local.push(['promise', id, on]), promised),
    depositMatch: async (id, name) => (local.push(['depositMatch', id, name]), id in depositOf ? depositOf[id]! : 'none'),
    canChangePin: () => pinOn,
    canPair: () => pairOn,
    authChoices: async () => authNow,
    setRemarks: async (ids, remark) => {
      local.push(['setRemarks', ids, remark]);
      for (const id of ids) BOOK.find((c) => c.id === id)!.remark = remark;
    },
  };
  return new AgentChat(guarded(ports, PORT_KEYS, strays));
}

beforeEach(() => {
  plan = [];
  sent = [];
  drafts = new FakeDrafts();
  phases = [];
  strays = [];
  issued = ISSUED;
  invoiceAsks = [];
  without = null;
  clock = 1_000_000;
  profile = 'pf-1';
  receivable = null;
  payable = null;
  cash = null;
  cashMonths = [];
  local = [];
  promised = null;
  againOf = {};
  depositOf = {};
  pinOn = true;
  pairOn = true;
  authNow = null;
  bizNow = {};
  reportFile = null;
  bookTotal = null;
  reportNow = { change: { sales: null, purchase: null, lastYearSales: null }, prev: { sales: { amount: null, partial: false }, purchase: { amount: null, partial: false }, comparable: { sales: false, purchase: false }, cardless: { sales: false, purchase: false }, sameDays: null } };
  bizOf = {};
});

async function say(a: AgentChat, said: string | [text: string, counterpartyId: string], ...steps: Handler[]) {
  plan = steps;
  const [text, counterpartyId] = typeof said === 'string' ? [said, null] : said;
  const r = await a.turn(text, counterpartyId);
  assert.equal(plan.length, 0, `${text}: 각본을 다 썼다`);
  return r;
}
const agent = (r: Awaited<ReturnType<AgentChat['turn']>>) => {
  assert.equal(r.kind, 'agent', JSON.stringify(r));
  const a = r as Extract<typeof r, { kind: 'agent' }>;
  amountsMatchShown(a);
  return a;
};
const won = (n: number) => `${n.toLocaleString('en-US')}원`;
function amountsMatchShown(r: { text: string; show: Array<{ type: 'card'; runId: string } | { type: 'table'; title: string; rows: Array<{ total: number | null }> }> }) {
  const seen = new Set<string>();
  for (const x of r.show) {
    if (x.type === 'table') {
      for (const m of x.title.matchAll(/[\d,]+원/g)) seen.add(m[0]);
      for (const row of x.rows) if (row.total !== null) for (const v of [row.total, Math.floor((row.total * 10) / 11)]) seen.add(won(v));
    } else {
      const c = drafts.cards.find((d) => d.runId === x.runId);
      if (c?.amount) for (const v of [c.amount, c.amount + Math.floor(c.amount / 10), Math.floor((c.amount * 10) / 11)]) seen.add(won(v));
    }
  }
  for (const m of r.text.matchAll(/[\d,]+원/g)) assert.ok(seen.has(m[0]), `답 금액 ${m[0]}은 같이 보이는 표·카드에 있다: ${[...seen].join(' ')}`);
}

describe('AgentChat 11턴', () => {
  it('표·카드·슬롯이 값 공간에서 채워지고, 모델에 가는 도구 결과에는 숫자·이름이 없다', async () => {
    const a = chat();
    const cp = (id: string) => BOOK.find((c) => c.id === id)!.name;
    let hist = '';

    const t1 = agent(await say(a, '지난달 매출 얼마야', () => tools({ tool: 'sales_summary', monthOffset: -1, period: 'month', counterpartyId: null }), (p) => reply({ text: '지난달 매출은 {X.count}건, 공급가 합계 {X.sum.supply}, 합계 {X.sum.total}이에요.'.replaceAll('X', outputs(p)[0]!.ref!), show: [outputs(p)[0]!.ref!] })));
    assert.equal(t1.text, '지난달 매출은 2건, 공급가 합계 1,500,000원, 합계 1,650,000원이에요.');
    assert.deepEqual(t1.show, [
      {
        type: 'table',
        table: 'sales',
        title: '10월 매출 2건, 공급가 1,500,000원, 합계 1,650,000원',
        rows: [
          { date: '2026-10-20', counterparty: 'B상사', total: 550_000, approvalNo: null, documentId: null, mail: null },
          { date: '2026-10-15', counterparty: 'A상사', total: 1_100_000, approvalNo: '20261015-41000012-00000001', documentId: null, mail: null },
        ],
      },
    ]);
    assert.deepEqual(outputs(sent[1]!), [{ ref: 'r1', status: 'ok', fields: [...SLOT_FIELDS], needs: null }]);

    const t2 = agent(
      await say(
        a,
        'A상사에 세금계산서 끊어줘 110만원',
        () => tools({ tool: 'invoice_draft', counterpartyId: 'cpA', amount: { value: 1_100_000 }, vat: null, item: '컨설팅', sameMonthOk: true }),
        (p) => reply({ kind: 'did', text: '[NAME_1]으로 보낼 카드를 만들었어요.', values: { '[NAME_1]': cp('cpA') }, show: [outputs(p)[0]!.ref!] }),
      ),
    );
    assert.equal(t2.text, 'A상사로 보낼 카드를 만들었어요.', '토큰은 엔진이 준 값으로, 조사는 받침에 맞춰');
    assert.deepEqual(drafts.creates, [['cpA', 1_100_000, null, '컨설팅']]);
    assert.deepEqual(t2.show, [{ type: 'card', runId: 'run-1' }]);
    assert.equal(outputs(sent.at(-1)!)[0]!.status, 'card_shown');

    await say(
      a,
      '아 부가세 별도로',
      (p) => {
        assert.deepEqual(frame(p).cards, [{ ref: 'd2', counterpartyId: 'cpA', amount: true, won: 1_100_000, vat: null, item: true, state: 'draft' }]);
        return tools({ tool: 'draft_edit', draft: frame(p).cards[0]!.ref, amount: null, vat: 'separate', item: null });
      },
      (p) => {
        assert.deepEqual(outputs(p), [{ ref: 'd2', status: 'card_updated', fields: null, needs: null }]);
        return reply({ kind: 'did', text: '부가세 별도로 확정했어요.' });
      },
    );
    assert.deepEqual(drafts.updates, [['run-1', { vat: 'separate' }]]);

    await say(
      a,
      ['A상쓰에 50만 세계 ㄱㄱ', 'cpA'],
      (p) => (assert.equal(p.start?.counterpartyId, 'cpA', '단추로 고른 거래처를 엔진에 넘긴다'), tools({ tool: 'invoice_draft', counterpartyId: 'cpA', amount: null, vat: null, item: null, sameMonthOk: true })),
      (p) => {
        assert.deepEqual(outputs(p), [{ ref: null, status: 'needs_input', fields: null, needs: ['amount'] }]);
        return reply({ kind: 'ask', text: '금액을 알려 주세요.', ask: 'amount' });
      },
    );
    assert.equal(drafts.creates.length, 1, '금액이 없으면 카드를 만들지 않는다');

    const t5 = agent(await say(a, '이거 비용처리 돼?', () => reply({ kind: 'tax_advice', text: CHAT_ADVICE_TEXT, filtered: 'advice' })));
    assert.deepEqual(t5, { kind: 'agent', text: CHAT_ADVICE_TEXT, show: [], ask: null, filtered: 'advice' });

    await say(
      a,
      '아직 못 받은 돈 있어?',
      () => tools({ tool: 'receivables', counterpartyId: null }),
      (p) => {
        assert.deepEqual(outputs(p), [{ ref: null, status: 'not_set_up', fields: null, needs: null }]);
        return reply({ text: '계좌 연결이 아직이라 받을 돈은 볼 수 없어요.' });
      },
    );

    await say(
      a,
      '아까 그거 취소해',
      (p) => tools({ tool: 'draft_discard', draft: frame(p).cards.at(-1)!.ref }),
      (p) => {
        assert.deepEqual(outputs(p), [{ ref: 'd2', status: 'discarded', fields: null, needs: null }]);
        return reply({ kind: 'did', text: '방금 카드를 취소했어요.' });
      },
    );
    assert.deepEqual(drafts.discards, ['run-1']);

    const t8 = agent(await say(a, '다음 주 화요일에 거래처 미팅 잡아줘', (p) => (assert.deepEqual(frame(p).cards, [], '취소한 카드는 프레임에서 빠진다'), reply({ kind: 'cannot', text: '일정은 잡아 드리지 못해요.' }))));
    assert.equal(t8.text, '일정은 잡아 드리지 못해요.');

    const t9 = agent(
      await say(
        a,
        'A상사 마지막으로 언제 발급했지?',
        () => tools({ tool: 'invoice_history', counterpartyId: 'cpA' }),
        (p) => {
          hist = outputs(p)[0]!.ref!;
          return reply({ text: `{${hist}.first.date}에 마지막으로 발급했어요.`, show: [hist] });
        },
      ),
    );
    assert.equal(t9.text, '10월 15일에 마지막으로 발급했어요.');
    assert.deepEqual(t9.show, [
      {
        type: 'table',
        table: 'history',
        title: 'A상사 발급 기록 2건, 공급가 3,000,000원, 합계 3,300,000원',
        rows: [
          { date: '2026-10-15', counterparty: 'A상사', total: 1_100_000, approvalNo: '20261015-41000012-00000001', documentId: null, mail: null },
          { date: '2026-09-03', counterparty: 'A상사', total: 2_200_000, approvalNo: null, documentId: null, mail: null },
        ],
      },
    ]);

    const t10 = agent(await say(a, '그때 얼마였어?', () => reply({ text: `그때는 공급가 {${hist}.first.supply}, 합계 {${hist}.first.total}이었어요.` })));
    assert.equal(t10.text, '그때는 공급가 1,000,000원, 합계 1,100,000원이었어요.');
    assert.deepEqual(t10.show.map((x) => x.type === 'table' && x.title), ['A상사 발급 기록 2건, 공급가 3,000,000원, 합계 3,300,000원'], '슬롯이 가리키는 표는 모델이 show에 넣지 않아도 보인다');

    const t10a = agent(await say(a, '승인번호 알려줘', () => reply({ text: `가장 최근 건 승인번호는 {${hist}.first.approvalNo}예요.` })));
    assert.equal(t10a.text, '가장 최근 건 승인번호는 20261015-41000012-00000001이에요.', '조사도 받침에 맞춘다');
    const t10b = agent(await say(a, '맨 처음 건은?', () => reply({ text: `그 건 승인번호는 {${hist}.last.approvalNo}예요.` })));
    assert.equal(t10b.text, AGENT_SLOT_MISSING_TEXT);

    const t11 = agent(
      await say(
        a,
        '같은 금액으로 또 끊어줘',
        () => tools({ tool: 'invoice_draft', counterpartyId: 'cpA', amount: { slot: `{${hist}.first.supply}` }, vat: 'separate', item: '컨설팅', sameMonthOk: true }),
        (p) => reply({ kind: 'did', text: '같은 금액으로 만들었어요.', show: [outputs(p)[0]!.ref!] }),
      ),
    );
    assert.deepEqual(drafts.creates.at(-1), ['cpA', 1_000_000, 'separate', '컨설팅']);
    assert.deepEqual(t11.show, [{ type: 'card', runId: 'run-2' }]);

    const conts = sent.filter((p) => 'continue' in p).map((p) => JSON.stringify(p).replace(/"(?:ref|callId)":"[^"]*"/g, ''));
    assert.equal(conts.length, 8);
    for (const j of conts) {
      assert.ok(!/\d/.test(j), `도구 결과에 숫자가 없다: ${j}`);
      for (const c of BOOK) assert.ok(!j.includes(c.name), `도구 결과에 거래처 이름이 없다: ${c.name}`);
    }
    assert.deepEqual(strays, []);
  });
});

describe('AgentChat 기간·거래처 매출과 앱 밖 발급', () => {
  it('한 거래처의 한 해 매출은 그해를 한 번에 읽어 그 거래처 세금계산서만 싣고, 장부 전체 합계 칸은 채우지 않는다', async () => {
    const a = chat();
    let ref = '';
    const t = agent(await say(a, 'A상사 올해 매출 얼마야', () => tools({ tool: 'sales_summary', monthOffset: 0, period: 'year', counterpartyId: 'cpA', compareTo: null }), (p) => ((ref = outputs(p)[0]!.ref!), reply({ text: `{${ref}.count}건 {${ref}.sum.total}이에요.`, show: [ref] }))));
    assert.deepEqual(invoiceAsks, [['2026-11', 12, true]]);
    assert.equal(t.text, '2건 3,300,000원이에요.');
    assert.deepEqual(t.show.map((x) => x.type === 'table' && x.title), ['A상사 2026년 매출 2건, 공급가 3,000,000원, 합계 3,300,000원']);
    const whole = agent(await say(a, '전체 합계는?', () => reply({ text: `{${ref}.book.total}이에요.` })));
    assert.equal(whole.text, AGENT_SLOT_MISSING_TEXT);
  });

  it('앞 기간보다 많은지: 금액을 대지 않은 {ref.book.compare}는 리포트의 앞 기간 비교로 채운다. 덜 끝난 달은 앞 달의 같은 날까지와 견준다', async () => {
    const a = chat();
    bookTotal = 1_430_000;
    const ask = async (text: string, call: { monthOffset: number; period: 'month' | 'quarter' | 'year'; compareTo: number | null }, now: typeof reportNow) => {
      reportNow = now;
      const r = await say(a, text, () => tools({ tool: 'sales_summary', counterpartyId: null, ...call }), (p) => reply({ text: `{${outputs(p)[0]!.ref}.book.compare}.` }));
      assert.ok(r.kind === 'agent');
      return r.text;
    };
    const prev = reportNow.prev;
    const sameDays = { from: '2026-10-01', to: '2026-10-12' };
    assert.equal(await ask('저번달보다 많나 적나', { monthOffset: 0, period: 'month', compareTo: null }, { change: { sales: { diff: 120_000, pct: 9 }, purchase: null, lastYearSales: null }, prev: { ...prev, sameDays } }), '10월 1~12일보다 120,000원 많아요.');
    assert.equal(await ask('10월은 9월보다 많았나', { monthOffset: -1, period: 'month', compareTo: null }, { change: { sales: { diff: -50_000, pct: -3 }, purchase: null, lastYearSales: null }, prev }), '9월보다 50,000원 적어요.');
    assert.equal(await ask('이번 분기 앞 분기보다 늘었나', { monthOffset: 0, period: 'quarter', compareTo: null }, { change: { sales: null, purchase: null, lastYearSales: null }, prev: { ...prev, sameDays } }), '비교할 3분기 자료가 없어요.');
    assert.equal(await ask('올해 작년보다 많나', { monthOffset: 0, period: 'year', compareTo: null }, { change: { sales: { diff: 0, pct: null }, purchase: null, lastYearSales: null }, prev: { ...prev, sameDays: { from: '2025-01-01', to: '2025-11-12' } } }), '2025년 같은 날과 같아요.');
    assert.equal(await ask('이번 달 140만 넘었나', { monthOffset: 0, period: 'month', compareTo: 1_400_000 }, reportNow), '말씀하신 1,400,000원보다 30,000원 많아요.');
    assert.deepEqual(local, [['report', '2026-11', 1], ['report', '2026-10', 1], ['report', '2026-11', 3], ['report', '2026-11', 12]]);
  });

  it('받지 못한 달을 뺀 합계는 말할 때마다 뺀 달을 같이 말하고, 다른 금액과 견주거나 더하지 않는다', async () => {
    const a = chat();
    bookTotal = 1_430_000;
    without = { months: ['2026-10'], name: '10월' };
    let ref = '';
    const t = agent(await say(a, '올해 매출 200만원 넘었나', () => tools({ tool: 'sales_summary', monthOffset: 0, period: 'year', counterpartyId: null, compareTo: 2_000_000 }), (p) => {
      assert.equal(outputs(p)[0]!.status, 'partial');
      ref = outputs(p)[0]!.ref!;
      return reply({ text: `{${ref}.book.total}이에요. {${ref}.book.compare}.`, show: [ref] });
    }));
    assert.equal(t.text, '10월\u00a0빼고 1,430,000원이에요. 비교할 10월 자료가 없어요.');
    assert.deepEqual(t.show.map((x) => x.type === 'table' && x.title), ['2026년 매출(10월\u00a0빼고) 1,430,000원(확인된 것만)']);
    const sum = agent(await say(a, '두 배면 얼마야', () => reply({ text: `{${ref}.book.total+${ref}.book.total}이에요.` })));
    assert.equal(sum.text, AGENT_SLOT_MISSING_TEXT);
    const ofA = () => tools({ tool: 'sales_summary', monthOffset: 0, period: 'year', counterpartyId: 'cpA', compareTo: null });
    const cut = agent(await say(a, 'A상사 올해 몇 건', ofA, (p) => {
      ref = outputs(p)[0]!.ref!;
      return reply({ text: `{${ref}.count}건, {${ref}.sum.total}이에요.` });
    }));
    assert.equal(cut.text, '10월\u00a0빼고 1건, 2,200,000원이에요.');
    await say(a, '그 합계로 하나 끊어줘', () => tools({ tool: 'invoice_draft', counterpartyId: 'cpA', amount: { slot: `{${ref}.sum.total}` }, vat: null, item: '용역', sameMonthOk: true }), (p) => {
      assert.deepEqual(outputs(p)[0]!.needs, ['amount'], '달이 빠진 합계는 발급 금액이 되지 않는다');
      return reply({});
    });

    without = { months: [], name: '카드' };
    const noCard = agent(await say(a, '올해 매출', () => tools({ tool: 'sales_summary', monthOffset: 0, period: 'year', counterpartyId: null, compareTo: null }), (p) => reply({ show: [outputs(p)[0]!.ref!] })));
    assert.deepEqual(noCard.show.map((x) => x.type === 'table' && x.title), ['2026년 매출(카드\u00a0빼고) 1,430,000원(확인된 것만)']);
    assert.deepEqual(invoiceAsks.map((x) => x[2]), [false, true, false], '거래처 하나를 물으면 세금계산서만 보게 한다');
  });

  it('홈택스에서 직접 낸 계산서도 앱에서 낸 것처럼 수정 카드를 띄운다. 승인번호가 없는 종이 계산서는 issued_outside로 알린다', async () => {
    issued = [
      { counterpartyId: 'cpB', counterparty: 'B상사', date: '2026-11-03', issueDate: '2026-11-03', total: 550_000, supply: 500_000, tax: 50_000, item: '납품', outside: true },
      { counterpartyId: 'cpA', counterparty: 'A상사', date: '2026-11-05', issueDate: '2026-11-05', total: 1_100_000, supply: 1_000_000, tax: 100_000, item: '컨설팅', approvalNo: '20261105-41000012-00000009', amend: null, outside: true },
      { counterpartyId: 'cpA', counterparty: 'A상사', date: '2026-11-06', issueDate: '2026-11-06', total: -110_000, supply: -100_000, tax: -10_000, item: '컨설팅', approvalNo: '20261106-41000012-00000010', amend: null, outside: true },
    ];
    const a = chat();
    const amend = (counterpartyId: string): DomainCall => ({ tool: 'invoice_amend', invoice: null, counterpartyId, amount: null, item: null, date: null });
    let status = '';
    await say(a, 'B상사 계산서 취소해줘', () => tools(amend('cpB')), (p) => ((status = outputs(p)[0]!.status), reply({})));
    assert.equal(status, 'issued_outside');
    assert.equal(drafts.amends.length, 0);
    await say(a, 'A상사 계산서 취소해줘', () => tools(amend('cpA')), (p) => ((status = outputs(p)[0]!.status), reply({})));
    assert.equal(status, 'amend_card_shown');
    assert.deepEqual(drafts.amends.map((o) => o.map((x) => x.approvalNo)), [['20261105-41000012-00000009']]);
    issued = [{ ...issued[1]!, amend: { cancelled: true, replaced: false, unconfirmed: false, adjusted: { supply: 0, tax: 0 } } }];
    await say(a, 'A상사 계산서 또 취소해줘', () => tools(amend('cpA')), (p) => ((status = outputs(p)[0]!.status), reply({})));
    assert.deepEqual([status, drafts.amends.length], ['not_amendable', 1], '홈택스에서 직접 취소한 것은 또 취소하지 않는다');
  });

  it('지운 거래처의 계산서는 이미 취소했다고 하지 않고 거래처 목록에 없다고 알린다', async () => {
    issued = [{ counterpartyId: 'cpGone', counterparty: '지운상사', date: '2026-11-05', issueDate: '2026-11-05', total: 1_100_000, supply: 1_000_000, tax: 100_000, item: '컨설팅', approvalNo: '20261105-41000012-00000009', amend: null }];
    const a = chat();
    let ref = '';
    let status = '';
    await say(a, '발급 기록 보여줘', () => tools({ tool: 'invoice_history', counterpartyId: null }), (p) => ((ref = outputs(p)[0]!.ref!), reply({ show: [ref] })));
    await say(a, '맨 위에 거 고쳐줘', () => tools({ tool: 'invoice_amend', invoice: ref, counterpartyId: null, amount: null, item: null, date: null }), (p) => ((status = outputs(p)[0]!.status), reply({})));
    assert.equal(status, 'unknown_counterparty');
  });
});

describe('AgentChat 이 PC 안 일(ADR-088)', () => {
  it('문서함은 증명서 이름으로 고르고 최근 것부터 싣는다, 꾸러미는 그 달 카드로, 설정은 그대로 넘긴다, 받을 날은 그 거래처 받을 돈에 적는다', async () => {
    const a = chat();
    const status = async (call: DomainCall) => {
      let st = '';
      await say(a, '해줘', () => tools(call), (p) => ((st = outputs(p)[0]!.status), reply({})));
      return st;
    };
    const docs = agent(await say(a, '등록증명 있어?', () => tools({ tool: 'documents', doc: '사업자등록증명' }), (p) => reply({ show: [outputs(p)[0]!.ref!] })));
    assert.deepEqual(docs.show.map((x) => x.type === 'table' && [x.title, x.rows.map((r) => r.date)]), [['문서함 2건', ['2026-11-03', '2026-10-02']]]);
    const all = agent(await say(a, '문서함 보여줘', () => tools({ tool: 'documents', doc: null }), (p) => reply({ show: [outputs(p)[0]!.ref!] })));
    assert.deepEqual(all.show.map((x) => x.type === 'table' && x.rows.length), [4]);

    assert.equal(await status({ tool: 'setting_set', setting: 'vat_default', value: 'included' }), 'setting_saved');
    assert.equal(await status({ tool: 'expected_date_set', counterpartyId: 'cpA', date: '2026-11-20' }), 'not_set_up');
    promised = [];
    assert.equal(await status({ tool: 'expected_date_set', counterpartyId: 'cpA', date: '2026-11-20' }), 'empty');
    promised = [{ counterpartyId: 'cpA', counterparty: 'A상사', date: '2026-10-15', total: 1_100_000 }];
    let date = '';
    const set = agent(await say(a, 'A상사 20일에 준대', () => tools({ tool: 'expected_date_set', counterpartyId: 'cpA', date: '2026-11-20' }), (p) => ((date = outputs(p)[0]!.status), reply({ kind: 'did' }))));
    assert.equal(date, 'date_set');
    assert.deepEqual(set.show, []);
    assert.deepEqual(local, [['setting', 'vat_default', 'included'], ['promise', 'cpA', '2026-11-20'], ['promise', 'cpA', '2026-11-20'], ['promise', 'cpA', '2026-11-20']]);
    assert.deepEqual(strays, []);
  });

  it('바로 하는 일: 설정 결과(폰이 없으면 폰 연결 카드), 홈택스 자료 받기, 잠그기, 브라우저 site가 [이동] 단추와 status로 온다', async () => {
    const a = chat();
    const run = async (call: DomainCall) => {
      let st = '';
      const r = agent(await say(a, '해줘', () => tools(call), (p) => ((st = outputs(p)[0]!.status), reply({ kind: 'did' }))));
      return [st, r.show.map((x) => (x.type === 'screen' ? [x.screen, x.site ?? null, x.query ?? null] : x.type))];
    };
    settingResult = 'no_phone';
    assert.deepEqual(await run({ tool: 'setting_set', setting: 'phone_approve', value: 'on' }), ['no_phone', ['phone']]);
    settingResult = 'refresh_manual';
    assert.deepEqual(await run({ tool: 'setting_set', setting: 'doc_refresh', value: 'on', doc: 'H-04' }), ['refresh_manual', []]);
    settingResult = undefined;
    assert.deepEqual(await run({ tool: 'setting_set', setting: 'doc_refresh', value: 'off', doc: 'H-04' }), ['setting_saved', []]);
    const syncs: Array<[ReportSyncStart, string, string[][]]> = [['started', 'sync_started', [['report', null, null]]], ['simple', 'sync_simple', [['report', null, null]]], ['screen', 'sync_needs_screen', [['report', null, null]]], ['running', 'sync_running', []], ['busy', 'sync_busy', []], ['setup', 'setup_missing', []]];
    for (const [got, status, show] of syncs) {
      syncStart = got;
      assert.deepEqual(await run({ tool: 'report_sync' }), [status, show], got);
    }
    assert.deepEqual(await run({ tool: 'lock_now' }), ['locking', []]);
    assert.deepEqual(await run({ tool: 'open_site', site: 'search', query: 'A상사 주소' }), ['opened', [['browser', 'search', 'A상사 주소']]]);
    assert.deepEqual(await run({ tool: 'open_site', site: 'search', query: null }), ['opened', [['browser', null, null]]]);
    assert.deepEqual(await run({ tool: 'open_site', site: 'gov24', query: null }), ['opened', [['browser', 'gov24', null]]]);
    assert.deepEqual(local, [['setting', 'phone_approve', 'on'], ['setting', 'doc_refresh', 'on', 'H-04'], ['setting', 'doc_refresh', 'off', 'H-04'], ...syncs.map(() => ['reportSync']), ['lock']]);
    assert.deepEqual(strays, []);
  });

  it('card: 서류는 이름이 맞는 가장 최근 것 하나를 카드로, 지우기는 확인 카드로, 세금계산서 지우기와 없는 서류는 카드 없이, 리포트 PDF는 그달 파일로 싣는다', async () => {
    const a = chat();
    const run = async (call: Omit<Extract<DomainCall, { tool: 'card' }>, 'tool'>) => {
      let o: ToolOutput | undefined;
      const r = agent(await say(a, '해줘', () => tools({ tool: 'card', ...call }), (p) => ((o = outputs(p)[0]!), reply({ text: o.ref ? `{${o.ref}.first.counterparty}` : '못 했어요.', filtered: 'closed' }))));
      return [o!.status, r.text, r.show];
    };
    assert.deepEqual(await run({ kind: 'document', doc: '사업자등록증명', monthOffset: 0 }), ['doc_card', '은행 낼 것', [{ type: 'doc', id: 'doc-3', name: '은행 낼 것', issuedOn: '2026-11-03', print: true, confirm: false }]]);
    assert.deepEqual(await run({ kind: 'document_delete', doc: '임대차', monthOffset: 0 }), ['doc_delete_card', '임대차계약서', [{ type: 'doc', id: 'doc-4', name: '임대차계약서', issuedOn: null, print: false, confirm: true }]]);
    assert.deepEqual(await run({ kind: 'document_delete', doc: '지난달 세금계산서', monthOffset: 0 }), ['invoice_not_deletable', '못 했어요.', []]);
    assert.deepEqual(await run({ kind: 'document', doc: '주민등록등본', monthOffset: 0 }), ['no_document', '못 했어요.', []]);
    assert.deepEqual(await run({ kind: 'report_pdf', doc: null, monthOffset: -1 }), ['report_failed', '못 했어요.', []]);
    reportFile = { name: '택스오프 리포트 2026년 10월.pdf', pages: 3 };
    assert.deepEqual(await run({ kind: 'report_pdf', doc: null, monthOffset: -1 }), ['report_card', '10월 리포트', [{ type: 'report', month: '2026-10', name: '택스오프 리포트 2026년 10월.pdf', pages: 3 }]]);
    assert.deepEqual(local, [['reportPdf', '2026-10'], ['reportPdf', '2026-10']]);
    assert.deepEqual(strays, []);
  });

  it('card counterparty_add: 장부에 있는 곳은 있다고, 번호나 상호가 빠지면 묻고, 국세청에 없는 번호는 카드 없이, 새 곳은 국세청 상태와 함께 카드로 싣는다', async () => {
    const a = chat();
    const run = async (call: Pick<Extract<DomainCall, { tool: 'card'; kind: 'counterparty_add' }>, 'counterpartyId' | 'name' | 'bizNo'>) => {
      let o: ToolOutput | undefined;
      const r = agent(await say(a, '거래처 추가해 줘', () => tools({ tool: 'card', kind: 'counterparty_add', ...call }), (p) => ((o = outputs(p)[0]!), reply({ text: o.ref ? `{${o.ref}.first.counterparty}` : '못 했어요.', filtered: 'closed' }))));
      return [o!.status, r.text, r.show];
    };
    bizOf = { '1234567891': { state: 'unregistered', closedOn: null }, '2208162517': { state: 'closed', closedOn: '2025-03-31' } };
    assert.deepEqual(await run({ counterpartyId: 'cpA', name: null, bizNo: null }), ['cp_exists', 'A상사', []]);
    assert.deepEqual(await run({ counterpartyId: null, name: '새상회', bizNo: '1007127105' }), ['cp_exists', 'B상사', []]);
    assert.deepEqual(await run({ counterpartyId: null, name: '새상회', bizNo: null }), ['cp_biz_no_needed', '못 했어요.', []]);
    assert.deepEqual(await run({ counterpartyId: null, name: null, bizNo: '2208162517' }), ['cp_name_needed', '못 했어요.', []]);
    assert.deepEqual(await run({ counterpartyId: null, name: '새상회', bizNo: '1234567891' }), ['cp_add_unregistered', '못 했어요.', []]);
    assert.deepEqual(await run({ counterpartyId: null, name: '새상회', bizNo: '2208162517' }), ['cp_add_card', '새상회', [{ type: 'cp_add', name: '새상회', bizNo: '2208162517', state: 'closed', closedOn: '2025-03-31' }]]);
    assert.deepEqual(await run({ counterpartyId: null, name: '바람상회', bizNo: '1018600383' }), ['cp_add_card', '바람상회', [{ type: 'cp_add', name: '바람상회', bizNo: '1018600383', state: null, closedOn: null }]]);
    assert.deepEqual(local, [['bizStatus', '1234567891'], ['bizStatus', '2208162517'], ['bizStatus', '1018600383']]);
    assert.deepEqual(strays, []);
  });
});

describe('이메일 카드', () => {
  it('card email·my_email: 거래처나 내 사업장의 지금 주소와 바꿀 주소를 카드로 싣고, 같은 주소면 카드 없이, 없는 거래처는 unknown_counterparty', async () => {
    const a = chat();
    const run = async (call: Pick<Extract<DomainCall, { tool: 'card'; kind: 'email' }>, 'counterpartyId' | 'email'> | Pick<Extract<DomainCall, { tool: 'card'; kind: 'my_email' }>, 'email'>) => {
      let o: ToolOutput | undefined;
      const r = agent(await say(a, '메일 바꿔 줘', () => tools({ tool: 'card', ...('counterpartyId' in call ? { kind: 'email' as const, ...call } : { kind: 'my_email' as const, ...call }) }), (p) => ((o = outputs(p)[0]!), reply({ text: o.ref ? `{${o.ref}.first.counterparty}` : '못 했어요.', filtered: 'closed' }))));
      return [o!.status, r.text, r.show];
    };
    assert.deepEqual(await run({ counterpartyId: 'cpA', email: 'new@a.example' }), ['email_card', 'A상사', [{ type: 'email', target: 'cp', id: 'cpA', name: 'A상사', now: null, next: 'new@a.example' }]]);
    assert.deepEqual(await run({ counterpartyId: 'cpB', email: null }), ['email_card', 'B상사', [{ type: 'email', target: 'cp', id: 'cpB', name: 'B상사', now: null, next: null }]]);
    assert.deepEqual(await run({ email: null }), ['email_card', '바다디자인', [{ type: 'email', target: 'me', id: null, name: '바다디자인', now: 'shop@example.com', next: null }]]);
    assert.deepEqual(await run({ email: 'SHOP@example.com' }), ['email_same', '바다디자인', []]);
    assert.deepEqual(await run({ counterpartyId: 'cpX', email: null }), ['unknown_counterparty', '못 했어요.', []]);
    assert.deepEqual(strays, []);
  });
});

describe('입금 맞추기 카드', () => {
  it('card deposit_match: 받을 돈 한 건과 입금 줄을 카드로 싣고, 받을 돈이 없으면 카드 없이 마지막으로 받은 날이나 deposit_none, 계좌 연결 전이면 not_set_up', async () => {
    const a = chat();
    const run = async (counterpartyId: string) => {
      let o: ToolOutput | undefined;
      const r = agent(await say(a, '돈 들어왔어', () => tools({ tool: 'card', kind: 'deposit_match', counterpartyId }), (p) => ((o = outputs(p)[0]!), reply({ text: o.ref ? (o.status === 'deposit_paid' ? `{${o.ref}.first.counterparty} {${o.ref}.first.date}` : `{${o.ref}.first.counterparty}`) : '못 했어요.', filtered: 'closed' }))));
      return [o!.status, r.text, r.show];
    };
    const match: DepositMatch = {
      receivableId: 'rv-1', writtenOn: '2026-11-28', total: 3_630_000, remaining: 3_630_000,
      deposits: [{ txnId: 'tx-1', day: '2026-12-18', payer: '에이원상사', account: '우리 8842', amount: 3_630_000, accept: { ids: ['rv-1'], closeFee: false }, full: true }],
    };
    depositOf = { cpA: match, cpB: 'none', cpC: { receivedOn: '2026-11-10' } };
    assert.deepEqual(await run('cpA'), ['deposit_card', 'A상사', [{ type: 'deposit', name: 'A상사', ...match }]]);
    assert.deepEqual(await run('cpB'), ['deposit_none', 'B상사', []]);
    assert.deepEqual(await run('cpC'), ['deposit_paid', 'C테크 11월 10일', []]);
    depositOf = { cpA: null };
    assert.deepEqual(await run('cpA'), ['not_set_up', '못 했어요.', []]);
    assert.deepEqual(await run('cpX'), ['unknown_counterparty', '못 했어요.', []]);
    assert.deepEqual(local, [['depositMatch', 'cpA', 'A상사'], ['depositMatch', 'cpB', 'B상사'], ['depositMatch', 'cpC', 'C테크'], ['depositMatch', 'cpA', 'A상사']]);
    assert.deepEqual(strays, []);
  });
});

describe('PIN·의견·폰 연결 카드', () => {
  it('card pin_change는 PIN이 있을 때만, phone_pair는 폰을 연결할 수 있을 때만 카드를 싣고, feedback은 앱이 적은 말을 그대로 싣는다', async () => {
    const a = chat();
    const run = async (call: Parameters<typeof tools>[0]) => {
      let o: ToolOutput | undefined;
      const r = agent(await say(a, '해 줘', () => tools(call), (p) => ((o = outputs(p)[0]!), reply({ text: o.status, filtered: 'closed' }))));
      return [o!.status, r.show];
    };
    assert.deepEqual(await run({ tool: 'card', kind: 'pin_change' }), ['pin_card', [{ type: 'pin' }]]);
    assert.deepEqual(await run({ tool: 'card', kind: 'phone_pair' }), ['phone_card', [{ type: 'phone' }]]);
    pairOn = false;
    assert.deepEqual(await run({ tool: 'card', kind: 'phone_pair' }), ['not_set_up', []]);
    pinOn = false;
    assert.deepEqual(await run({ tool: 'card', kind: 'pin_change' }), ['not_set_up', []]);
    assert.deepEqual(await run({ tool: 'card', kind: 'feedback', note: 'A상사 발급이 멈춰 있어요.' }), ['feedback_card', [{ type: 'feedback', note: 'A상사 발급이 멈춰 있어요.' }]]);
    assert.deepEqual(await run({ tool: 'card', kind: 'feedback', note: null }), ['feedback_card', [{ type: 'feedback', note: '' }]]);
    assert.deepEqual(strays, []);
  });
});

describe('홈택스 로그인·인증서 비밀번호 카드', () => {
  it('card auth는 고를 인증서와 지금 고른 것을 싣고, cert_password는 인증서로 로그인할 때 그 인증서 하나만, 고른 인증서가 없으면 고르는 카드를 싣는다', async () => {
    const a = chat();
    const run = async (kind: 'auth' | 'cert_password') => {
      let o: ToolOutput | undefined;
      const r = agent(await say(a, '해 줘', () => tools({ tool: 'card', kind }), (p) => ((o = outputs(p)[0]!), reply({ text: o.status, filtered: 'closed' }))));
      return [o!.status, r.show];
    };
    const certs = [
      { id: 'npki-1', owner: '가나다컴퍼니', kind: 'corp' as const, expiresOn: '2027-03-02' },
      { id: 'npki-2', owner: '김가나', kind: 'personal' as const, expiresOn: '2026-12-30' },
    ];
    assert.deepEqual(await run('auth'), ['not_set_up', []]);
    assert.deepEqual(await run('cert_password'), ['not_set_up', []]);
    authNow = { auth: 'cert', pick: 'npki-1', certs };
    assert.deepEqual(await run('auth'), ['auth_card', [{ type: 'auth', auth: 'cert', pick: 'npki-1', certs }]]);
    assert.deepEqual(await run('cert_password'), ['cert_pw_card', [{ type: 'cert_pw', owner: '가나다컴퍼니', kind: 'corp' }]]);
    authNow = { auth: 'simple', pick: 'simple', certs };
    assert.deepEqual(await run('cert_password'), ['cert_pw_simple', []]);
    authNow = { auth: 'cert', pick: null, certs: [] };
    assert.deepEqual(await run('cert_password'), ['no_cert', []]);
    authNow = { auth: 'cert', pick: null, certs };
    assert.deepEqual(await run('cert_password'), ['auth_card', [{ type: 'auth', auth: 'cert', pick: null, certs }]]);
    authNow = { auth: null, pick: null, certs };
    assert.deepEqual(await run('cert_password'), ['auth_card', [{ type: 'auth', auth: null, pick: null, certs }]]);
    assert.deepEqual(strays, []);
  });
});

describe('지난달처럼(invoice_again)', () => {
  it('지난달 값 그대로 카드를 만들고, 열린 카드·지난달 없음·이번 달 발급·사업자 정보 없음은 만들지 않는다', async () => {
    const a = chat();
    const run = async (counterpartyId: string) => {
      let o: ToolOutput | undefined;
      const r = agent(await say(a, '지난달처럼 끊어 줘', () => tools({ tool: 'invoice_again', counterpartyId }), (p) => ((o = outputs(p)[0]), reply({ kind: 'did' }))));
      return [o!.status, o!.ref?.[0] ?? null, r.show.map((x) => x.type)];
    };
    againOf = { cpA: { amount: 1_000_000, vat: 'separate', item: '컨설팅' }, cpB: 'none', cpC: 'this_month' };
    assert.deepEqual(await run('cpA'), ['card_shown', 'd', ['card']]);
    assert.deepEqual(await run('cpA'), ['card_open', 'd', []]);
    assert.deepEqual(await run('cpB'), ['no_last_month', null, []]);
    assert.deepEqual(await run('cpC'), ['issued_this_month', null, []]);
    assert.deepEqual(await run('cpX'), ['unknown_counterparty', null, []]);
    drafts.setupGap = true;
    assert.deepEqual(await run('cpB'), ['setup_missing', null, []]);
    assert.deepEqual(drafts.creates, [['cpA', 1_000_000, 'separate', '컨설팅']]);
    assert.deepEqual(local, [['again', 'cpA'], ['again', 'cpB'], ['again', 'cpC']]);
    assert.deepEqual(strays, []);
  });

  it('지난달처럼 끊으면서 말한 작성일은 카드에 들어가고, 없는 날이나 오지 않은 날이면 만들지 않는다', async () => {
    const a = chat();
    againOf = { cpA: { amount: 1_000_000, vat: 'separate', item: '컨설팅' } };
    const run = async (date: { monthOffset: number | null; day: string | null }) => {
      let o: ToolOutput | undefined;
      await say(a, '지난달처럼 끊어 줘', () => tools({ tool: 'invoice_again', counterpartyId: 'cpA', date }), (p) => ((o = outputs(p)[0]), reply({ kind: 'did' })));
      return o!.status;
    };
    assert.deepEqual([await run({ monthOffset: 0, day: '32' }), await run({ monthOffset: 1, day: '1' }), drafts.creates], ['needs_input', 'needs_input', []]);
    assert.equal(await run({ monthOffset: 0, day: '1' }), 'card_shown');
    assert.match(String(drafts.creates[0]![4]), /-01$/);
  });

  it('이번 달에 이미 발급한 곳은 사장님이 금액을 말하거나 "또"라고 하지 않은 invoice_draft로도 만들지 않는다', async () => {
    const a = chat();
    againOf = { cpA: { amount: 1_000_000, vat: 'separate', item: '컨설팅' }, cpC: 'this_month' };
    const run = async (counterpartyId: string, sameMonthOk: boolean) => {
      let o: ToolOutput | undefined;
      agent(await say(a, '저번달처럼 끊어 줘', () => tools({ tool: 'invoice_draft', counterpartyId, amount: { value: 300_000 }, vat: null, item: '디자인', sameMonthOk }), (p) => ((o = outputs(p)[0]), reply({ kind: 'did' }))));
      return o!.status;
    };
    assert.equal(await run('cpC', false), 'issued_this_month');
    assert.equal(await run('cpC', true), 'card_shown');
    assert.equal(await run('cpA', false), 'card_shown');
    assert.deepEqual(drafts.creates.map((c) => c[0]), ['cpC', 'cpA']);
    assert.deepEqual(local, [['again', 'cpC'], ['again', 'cpA']]);
  });

  it('되돌린 카드(restored)는 처음 뜬 뒤 그 거래처로 더 발급한 것이 없을 때만 이번 달 발급 막기를 지난다', async () => {
    const a = chat();
    againOf = { cpA: 'this_month' };
    issued = [{ counterpartyId: 'cpA', counterparty: 'A상사', date: '2026-11-02', total: 330_000, approvalNo: '20261102-41000012-00000009' }];
    const run = async (more: { sameMonthOk: boolean; restored?: boolean }) => {
      let o: ToolOutput | undefined;
      agent(await say(a, 'A상사', () => tools({ tool: 'invoice_draft', counterpartyId: 'cpA', amount: { value: 220_000 }, vat: null, item: '디자인', ...more }), (p) => ((o = outputs(p)[0]), reply({ kind: 'did' }))));
      return o!.status;
    };
    assert.equal(await run({ sameMonthOk: true, restored: true }), 'issued_this_month');
    assert.equal(await run({ sameMonthOk: true }), 'card_shown');
    assert.equal(await run({ sameMonthOk: true, restored: true }), 'card_shown');
    issued = [...issued, { counterpartyId: 'cpA', counterparty: 'A상사', date: '2026-11-12', total: 242_000 }];
    assert.equal(await run({ sameMonthOk: true, restored: true }), 'issued_this_month');
    assert.equal(await run({ sameMonthOk: true }), 'card_shown');
  });
});

describe('다시 하기(task_retry)', () => {
  it('[다시 준비]와 같은 새 카드를 보이고, 다시 할 수 없거나 사업자 정보가 없으면 카드 없이 status만 온다', async () => {
    const a = chat();
    const run = async () => {
      let o: ToolOutput | undefined;
      const r = agent(await say(a, '다시 해', () => tools({ tool: 'task_retry', id: 'run-old' }), (p) => ((o = outputs(p)[0]), reply({ kind: 'did' }))));
      return [o!.status, o!.ref?.[0] ?? null, r.show.map((x) => (x.type === 'card' ? x.runId : x.type))];
    };
    retried = { runId: 'run-new', open: false };
    assert.deepEqual(await run(), ['task_retried', 'd', ['run-new']]);
    retried = 'not_redoable';
    assert.deepEqual(await run(), ['not_redoable', null, []]);
    retried = 'setup';
    assert.deepEqual(await run(), ['setup_missing', null, []]);
    assert.deepEqual(local, [['retry', 'run-old'], ['retry', 'run-old'], ['retry', 'run-old']]);
    assert.deepEqual(strays, []);
  });
});

describe('조사 맞추기', () => {
  it('끝소리: 한글 받침, 숫자는 한국어 읽기, 영문은 모름, 따옴표로 닫으면 따옴표 안 끝 글자', () => {
    assert.deepEqual(['원', '사', '일', '1', '2', '3', '7', 'C', '', '"월말 정산"', '"계좌 안내"', '“A상사”'].map(finalOf), ['other', 'none', 'rieul', 'rieul', 'none', 'other', 'rieul', null, null, 'other', 'none', 'none']);
  });
  it('바꾼 값 바로 뒤의 조사만 받침에 맞춘다', () => {
    const cases: Array<[string, string, string]> = [
      ['1,650,000원', '예요.', '이에요.'],
      ['A상사', '이에요.', '예요.'],
      ['3', '이에요', '이에요'],
      ['2', '이에요', '예요'],
      ['1,100,000원', '였어요.', '이었어요.'],
      ['A상사', '이었어요.', '였어요.'],
      ['10월 15일', '으로 바꿨어요', '로 바꿨어요'],
      ['A상사', '으로', '로'],
      ['1,000,000원', '로 할게요', '으로 할게요'],
      ['A상사', '은 ', '는 '],
      ['C테크놀로지', '이 보냈어요', '가 보냈어요'],
      ['1,000,000원', '가 맞아요', '이 맞아요'],
      ['C테크', '을', '를'],
      ['B상사', '과 A상사', '와 A상사'],
      ['A상사', '가게', '가게'],
      ['ABC', '이에요', '이에요'],
      ['A상사', '에 보낼', '에 보낼'],
      ['"월말에 한꺼번에 정산"', '예요.', '이에요.'],
    ];
    for (const [v, rest, want] of cases) assert.equal(fixJosa(v, rest), want, `${v}+${rest}`);
  });
});

describe('AgentChat 장부에 없는 거래처(U8-1)', () => {
  it('엔진이 준 이름이 장부에 없으면 이름을 싣고, 그 거래처만 되묻는 답이면 앱 문장(조사 맞춤)으로 사업자번호를 부탁한다', async () => {
    const a = chat();
    const r1 = agent(await say(a, '라온상사에 끊어줘', () => reply({ kind: 'ask', text: '어느 거래처인지 알려 주세요.', ask: 'counterparty', unknownName: '라온상사' })));
    assert.deepEqual(r1.unknown, { name: '라온상사' });
    assert.equal(r1.text, '라온상사는 거래처 목록에 없어요. 사업자번호를 넣으면 바로 만들게요.');
    const r2 = agent(await say(a, '가온전자 건', () => reply({ kind: 'ask', text: '어느 거래처인지 알려 주세요.', ask: 'counterparty', unknownName: '가온전자' })));
    assert.equal(r2.text, '가온전자는 거래처 목록에 없어요. 사업자번호를 넣으면 바로 만들게요.');
    const r3 = agent(await say(a, '한빛통신 건', () => reply({ kind: 'ask', text: '어느 거래처인지 알려 주세요.', ask: 'counterparty', unknownName: '한빛통신' })));
    assert.equal(r3.text, '한빛통신은 거래처 목록에 없어요. 사업자번호를 넣으면 바로 만들게요.');
    const r4 = agent(await say(a, 'ACME 건', () => reply({ kind: 'ask', text: '어느 거래처인지 알려 주세요.', ask: 'counterparty', unknownName: 'ACME' })));
    assert.equal(r4.text, 'ACME은(는) 거래처 목록에 없어요. 사업자번호를 넣으면 바로 만들게요.', '받침을 모르면 은(는)');
    const r5 = agent(await say(a, 'A상사 건', () => reply({ kind: 'ask', text: '어느 거래처인지 알려 주세요.', ask: 'counterparty', unknownName: 'A상사' })));
    assert.equal(r5.unknown, undefined, '장부에 있는 이름은 안내하지 않는다');
    assert.equal(r5.text, '어느 거래처인지 알려 주세요.');
    const r6 = agent(await say(a, '안녕', () => reply({ text: '안녕하세요.' })));
    assert.equal(r6.unknown, undefined);
    const r7 = agent(await say(a, '라온상사 건이랑 지난달 매출', () => reply({ kind: 'answer', text: '라온상사는 목록에 없고, 지난달 매출은 아직 못 받았어요.', unknownName: '라온상사' })));
    assert.deepEqual(r7.unknown, { name: '라온상사' });
    assert.equal(r7.text, '라온상사는 목록에 없고, 지난달 매출은 아직 못 받았어요.', '거래처만 되묻는 답이 아니면 모델 문장을 그대로 둔다');
  });
});

describe('AgentChat 받을 돈·기록 표 제목', () => {
  it('제목의 건수·합계는 슬롯과 같은 집계이고, 금액 모르는 행은 빼고 적는다', async () => {
    receivable = [
      { counterpartyId: 'cpA', counterparty: 'A상사', date: '2026-10-15', total: 1_100_000 },
      { counterpartyId: 'cpB', counterparty: 'B상사', date: '2026-10-20', total: 550_000 },
    ];
    const a = chat();
    const t = agent(
      await say(
        a,
        '아직 못 받은 돈 있어?',
        () => tools({ tool: 'receivables', counterpartyId: null }),
        (p) => {
          const r = outputs(p)[0]!.ref!;
          return reply({ text: `{${r}.count}건, 합계 {${r}.sum.total}이 아직 입금 확인 전이에요.` });
        },
      ),
    );
    assert.equal(t.text, '2건, 합계 1,650,000원이 아직 입금 확인 전이에요.');
    assert.deepEqual(t.show.map((x) => x.type === 'table' && x.title), ['못 받은 돈 2건, 공급가 1,500,000원, 합계 1,650,000원']);

    receivable = [...receivable, { counterpartyId: null, counterparty: 'C테크', date: '2026-11-02', total: null }];
    const u = agent(
      await say(
        a,
        '다시 봐 줘',
        () => tools({ tool: 'receivables', counterpartyId: null }),
        (p) => {
          const r = outputs(p)[0]!.ref!;
          return reply({ text: `합계 {${r}.sum.total}이에요.` });
        },
      ),
    );
    assert.equal(u.text, AGENT_SLOT_MISSING_TEXT, '금액 모르는 행이 있으면 합계 슬롯은 채우지 않는다');
    assert.deepEqual(u.show.map((x) => x.type === 'table' && x.title), ['못 받은 돈 3건, 공급가 1,500,000원, 합계 1,650,000원(금액 모르는 1건 빼고)']);
  });

  it('셈 슬롯은 결과 값을 더하고 빼서 채우고, 칸 하나라도 모르면 채우지 않는다(12-19 사냥 8)', async () => {
    receivable = [
      { counterpartyId: 'cpA', counterparty: 'A상사', date: '2026-10-15', total: 1_100_000 },
      { counterpartyId: 'cpB', counterparty: 'B상사', date: '2026-10-20', total: 550_000 },
    ];
    const a = chat();
    const minus = (text: string) => (p: StepParams) => {
      const [all, one] = outputs(p).map((o) => o.ref!);
      return reply({ text: text.replaceAll('ALL', all!).replaceAll('ONE', one!), show: [all!] });
    };
    const both = () => tools({ tool: 'receivables', counterpartyId: null }, { tool: 'receivables', counterpartyId: 'cpA' });
    const t = agent(await say(a, 'A상사 건 빼면 못 받은 돈 얼마야?', both, minus('빼면 {ALL.count-ONE.count}건, {ALL.sum.total-ONE.sum.total}이에요.')));
    assert.equal(t.text, '빼면 1건, 550,000원이에요.');
    assert.deepEqual(t.show.map((x) => x.type), ['table', 'table']);

    receivable = [...receivable, { counterpartyId: null, counterparty: 'C테크', date: '2026-11-02', total: null }];
    const u = agent(await say(a, '다시 봐 줘', both, minus('빼면 {ALL.sum.total-ONE.sum.total}이에요.')));
    assert.equal(u.text, AGENT_SLOT_MISSING_TEXT);
  });
});

describe('AgentChat 초안 도구', () => {
  it('승인 전 카드(준비 중, 승인 카드)를 고치면 고친 값의 새 카드가 뜨고, 취소는 그 카드를 멈춘다, 모르는 카드는 no_such_draft', async () => {
    const a = chat();
    await say(
      a,
      'B상사에 30만원 디자인',
      () => tools({ tool: 'invoice_draft', counterpartyId: 'cpB', amount: { value: 300_000 }, vat: null, item: '디자인', sameMonthOk: true }),
      () => reply({ kind: 'did' }),
    );
    drafts.cards[0]!.status = 'preparing';
    const r = agent(
      await say(
        a,
        '세금포함 30만원이야',
        (p) => (assert.deepEqual(frame(p).cards.map((c) => c.ref), ['d1'], '준비 중인 건도 프레임에 있다'), tools({ tool: 'draft_edit', draft: 'd1', amount: { value: 300_000 }, vat: 'included', item: null }, { tool: 'draft_edit', draft: 'd77', amount: null, vat: 'included', item: null })),
        (p) => {
          assert.deepEqual(
            outputs(p).map((o) => [o.ref, o.status]),
            [
              ['d2', 'card_shown'],
              [null, 'no_such_draft'],
            ],
          );
          return reply({ kind: 'did' });
        },
      ),
    );
    assert.deepEqual(drafts.redrafts, [['run-1', { amount: 300_000, vat: 'included' }]]);
    assert.deepEqual(drafts.updates, []);
    assert.deepEqual(r.show, [{ type: 'card', runId: 'run-2' }]);
    drafts.cards[1]!.status = 'waiting';
    await say(
      a,
      '그거 취소해',
      () => tools({ tool: 'draft_discard', draft: 'd2' }),
      (p) => (assert.deepEqual(outputs(p).map((o) => [o.ref, o.status]), [['d2', 'discarded']]), reply({ kind: 'did', text: '취소했어요.' })),
    );
    assert.deepEqual(drafts.discards, ['run-2']);
  });

  it('품목이 문장에도 저장 품목에도 없으면 만들지 않고 needs item, 사업장 등록 전이면 setup_missing', async () => {
    const a = chat();
    await say(
      a,
      'B상사에 30만원',
      () => tools({ tool: 'invoice_draft', counterpartyId: 'cpB', amount: { value: 300_000 }, vat: null, item: null, sameMonthOk: true }),
      (p) => (assert.deepEqual(outputs(p), [{ ref: null, status: 'needs_input', fields: null, needs: ['item'] }]), reply({ kind: 'ask', ask: 'item' })),
    );
    assert.deepEqual(drafts.creates, []);
    drafts.setupGap = true;
    const r = await say(
      a,
      'C테크에 끊어줘',
      () => tools({ tool: 'invoice_draft', counterpartyId: 'cpC', amount: null, vat: null, item: null, sameMonthOk: true }),
      (p) => (assert.deepEqual(outputs(p), [{ ref: null, status: 'setup_missing', fields: null, needs: null }]), reply({ kind: 'cannot' })),
    );
    assert.equal(r.kind === 'agent' && r.setup, true, '등록이 빠졌던 턴은 화면이 등록 버튼을 둔다');
    assert.deepEqual(drafts.creates, []);
  });

  it('합계 슬롯으로 만들면 부가세 포함, 날짜 슬롯이나 모르는 결과 슬롯은 금액으로 쓰지 않는다', async () => {
    const a = chat();
    await say(a, 'A상사 기록', () => tools({ tool: 'invoice_history', counterpartyId: 'cpA' }), () => reply({}));
    await say(
      a,
      '그 합계로 끊어줘',
      () =>
        tools(
          { tool: 'invoice_draft', counterpartyId: 'cpA', amount: { slot: '{r1.last.total}' }, vat: null, item: null, sameMonthOk: true },
          { tool: 'invoice_draft', counterpartyId: 'cpA', amount: { slot: '{r1.first.date}' }, vat: null, item: null, sameMonthOk: true },
          { tool: 'invoice_draft', counterpartyId: 'cpA', amount: { slot: '{r9.first.total}' }, vat: null, item: null, sameMonthOk: true },
        ),
      (p) => (assert.deepEqual(outputs(p).map((o) => o.status), ['card_shown', 'needs_input', 'needs_input']), reply({ kind: 'did' })),
    );
    assert.deepEqual(drafts.creates, [['cpA', 2_200_000, 'included', null]]);
  });

  it('초안 포트에는 목록 다섯 메서드뿐이고(준비·발급 없음) AgentChat은 그 밖의 포트 이름을 읽지 않는다', async () => {
    const a = chat();
    await say(
      a,
      '여러 가지',
      () => tools({ tool: 'sales_summary', monthOffset: 0, period: 'month', counterpartyId: null }, { tool: 'invoice_draft', counterpartyId: 'cpA', amount: { value: 10_000 }, vat: null, item: null, sameMonthOk: true }, { tool: 'receivables', counterpartyId: null }),
      (p) => tools({ tool: 'draft_edit', draft: outputs(p)[1]!.ref!, amount: { value: 20_000 }, vat: null, item: '교육' }, { tool: 'draft_discard', draft: outputs(p)[1]!.ref! }),
      () => reply({ kind: 'did' }),
    );
    assert.deepEqual(strays, []);
  });
});

describe('AgentChat 화면 결과', () => {
  it('채울 값이 없는 슬롯이 있으면 문장 전체가 고정 문장이다', async () => {
    const a = chat();
    await say(a, '이번 달 매출', () => tools({ tool: 'sales_summary', monthOffset: 0, period: 'month', counterpartyId: null }), () => reply({}));
    const r = agent(await say(a, '얼마야', () => reply({ text: '{r1.first.date}에 {r1.first.total}이에요.', show: ['r1'] })));
    assert.equal(r.text, AGENT_SLOT_MISSING_TEXT, '이번 달 C테크 줄은 금액을 모른다');
    assert.equal(r.show.length, 1, '표는 그대로 보인다');
    const r2 = agent(await say(a, '그거', () => reply({ text: '{r5.last.counterparty}예요.' })));
    assert.equal(r2.text, AGENT_SLOT_MISSING_TEXT);
  });

  it('비고 목록의 count는 비고 있는 곳 수이고, 행이 없는 결과(연락처)의 count 슬롯은 0이 아니라 비운다', async () => {
    BOOK[0]!.remark = '국민은행 입금';
    try {
      const a = chat();
      const listed = agent(await say(a, '비고 있는 곳', () => tools({ tool: 'counterparty_info', counterpartyId: null, about: 'remark' }), (p) => reply({ text: `비고가 있는 곳은 {${outputs(p)[0]!.ref}.count}곳이에요.` })));
      assert.equal(listed.text, '비고가 있는 곳은 1곳이에요.');
      const contact = agent(await say(a, '국세청 번호', () => tools({ tool: 'official_contact', org: 'nts' }), (p) => reply({ text: `{${outputs(p)[0]!.ref}.count}건이에요.` })));
      assert.equal(contact.text, AGENT_SLOT_MISSING_TEXT);
    } finally {
      delete BOOK[0]!.remark;
    }
  });

  it('이미 그 비고인 곳에 같은 비고를 또 넣으면 저장하지 않고 이미 그렇다고 답한다. 한 곳이라도 다르면 모두 저장한다', async () => {
    try {
      const a = chat();
      const set = async (remark: string | null, ...counterpartyIds: string[]) => {
        let status = '';
        await say(a, '비고', () => tools({ tool: 'counterparty_remark_set', scope: 'listed', counterpartyIds, remark }), (p) => ((status = outputs(p)[0]!.status), reply({})));
        return status;
      };
      assert.equal(await set('국민은행 입금', 'cpA'), 'remark_set');
      assert.equal(await set('국민은행 입금', 'cpA'), 'remark_same');
      assert.equal(await set('국민은행 입금', 'cpA', 'cpB'), 'remark_set');
      assert.equal(await set(null, 'cpA', 'cpB'), 'remark_cleared');
      assert.equal(await set(null, 'cpA'), 'remark_same');
      assert.deepEqual(local, [['setRemarks', ['cpA'], '국민은행 입금'], ['setRemarks', ['cpA', 'cpB'], '국민은행 입금'], ['setRemarks', ['cpA', 'cpB'], null]]);
    } finally {
      for (const c of BOOK) delete c.remark;
    }
  });

  it('거래처 휴폐업은 오늘 확인하지 않은 곳만 국세청에 다시 묻고 답한다. 전부면 멈춘 곳과 아직 확인 못 한 곳 수, 이메일 없는 곳, 전화번호', async () => {
    Object.assign(BOOK[0]!, { state: 'active', checkedOn: '2026-10-02', email: 'a@hanbit.kr', phone: '02-555-0101' });
    Object.assign(BOOK[1]!, { state: 'active', checkedOn: '2026-11-01' });
    bizNow = { cpA: { state: 'closed', checkedOn: '2026-11-12' } };
    try {
      const a = chat();
      const ask = async (call: DomainCall, text: (ref: string) => string): Promise<[string, string]> => {
        let status = '';
        const r = agent(await say(a, '거래처', () => tools(call), (p) => {
          const o = outputs(p)[0]!;
          status = o.status;
          return reply({ text: text(o.ref ?? '') });
        }));
        return [status, r.text];
      };
      const info = (counterpartyId: string | null, about: 'status' | 'email' | 'phone') => ({ tool: 'counterparty_info' as const, counterpartyId, about });
      const closed = (r: string) => `{${r}.first.counterparty}은 폐업했어요. {${r}.info.checked}에 확인했어요.`;
      assert.deepEqual(await ask(info('cpA', 'status'), closed), ['cp_closed', 'A상사는 폐업했어요. 11월 12일에 확인했어요.']);
      assert.deepEqual(await ask(info('cpA', 'status'), closed), ['cp_closed', 'A상사는 폐업했어요. 11월 12일에 확인했어요.']);
      assert.deepEqual(await ask(info('cpC', 'status'), (r) => `{${r}.first.counterparty}은 아직 확인하지 못했어요.`), ['cp_unchecked', 'C테크는 아직 확인하지 못했어요.']);
      assert.deepEqual(await ask(info(null, 'status'), (r) => `{${r}.count}곳이에요. {${r}.info.names}이에요.{${r}.info.text}`), ['cps_closed_listed', '1곳이에요. A상사예요. 아직 확인하지 못한 곳이 1곳 있어요.']);
      assert.deepEqual(local, [['checkBiz', 'cpA'], ['checkBiz', 'cpC'], ['checkBiz', 'cpB', 'cpC']], '오늘 확인한 곳은 다시 묻지 않는다');
      assert.deepEqual(await ask(info('cpA', 'email'), (r) => `{${r}.info.email}이에요.`), ['email_shown', 'a@hanbit.kr이에요.']);
      assert.deepEqual(await ask(info(null, 'email'), (r) => `{${r}.count}곳, {${r}.info.names}이에요.`), ['emails_missing_listed', '2곳, B상사, C테크예요.']);
      assert.deepEqual(await ask(info('cpA', 'phone'), (r) => `{${r}.info.phone}이에요.`), ['phone_shown', '02-555-0101이에요.']);
      assert.deepEqual((await ask(info('cpB', 'phone'), () => '없어요.'))[0], 'phone_none');
      assert.deepEqual(await ask(info(null, 'phone'), (r) => `{${r}.count}곳, {${r}.info.names}이에요.`), ['phones_missing_listed', '2곳, B상사, C테크예요.']);
    } finally {
      for (const c of BOOK) for (const k of ['state', 'checkedOn', 'email', 'phone'] as const) delete c[k];
    }
  });

  it('제목만 있는 표는 그리지 않는다. 아래에 정리했다고만 하는 답이면 그 제목을 말한다', async () => {
    for (const [regime, title] of [['simple', '간이과세자 부가세 신고는 2027년 1월 25일까지예요.'], ['exempt', '면세사업자는 부가세 신고가 없어요.']] as const) {
      vatNow = { regime, final: true, deadline: '2027-01-25', from: '2026-01-01', through: '2026-12-31' };
      const a = chat();
      const ask = async (r: Partial<ShownReply>) => agent(await say(a, '부가세 얼마야?', () => tools({ tool: 'vat_summary' }), (p) => reply({ ...r, show: [outputs(p)[0]!.ref!] })));
      const told = await ask({ text: '한 해에 한 번 신고해요.' });
      assert.deepEqual([told.text, told.show], ['한 해에 한 번 신고해요.', []]);
      const pointed = await ask({ kind: 'did', text: '찾아서 아래에 정리해 뒀어요.', filtered: 'number' });
      assert.deepEqual([pointed.text, pointed.show], [title, []]);
    }
  });

  it('되묻기 칩: 거래처는 장부 이름, 부가세는 별도·포함, 카드 고르기는 열린 카드마다', async () => {
    const a = chat();
    const ask = async (k: NonNullable<ShownReply['ask']>) => agent(await say(a, '음', () => reply({ kind: 'ask', ask: k }))).ask;
    assert.deepEqual(await ask('counterparty'), { kind: 'counterparty', chips: BOOK.map((c) => ({ label: c.name, text: c.name, counterpartyId: c.id })) });
    assert.deepEqual(await ask('vat'), { kind: 'vat', chips: [{ label: '별도', text: '부가세 별도로' }, { label: '포함', text: '부가세 포함으로' }] });
    drafts.create('cpA', 1_100_000, null, null);
    drafts.create('cpC', 50_000, null, null);
    assert.deepEqual(await ask('which_card'), {
      kind: 'which_card',
      chips: [
        { label: 'A상사 1,100,000원', text: '1번째 카드(A상사 1,100,000원)' },
        { label: 'C테크 50,000원', text: '2번째 카드(C테크 50,000원)' },
      ],
    });
    assert.deepEqual(await ask('amount'), { kind: 'amount', chips: [] });
  });

  it('사업자 프로필이 없으면 엔진을 부르지 않고 고정 안내', async () => {
    profile = null;
    const r = await chat().turn('안녕');
    assert.deepEqual(r, { kind: 'agent', text: AGENT_SETUP_TEXT, show: [], ask: null, filtered: null, setup: true });
    assert.deepEqual(sent, []);
    assert.deepEqual(phases, []);
  });

  it('묶음 카드는 화면에 적힌 줄 번호를 함께 보내고, 열린 묶음이 둘이면 어느 묶음인지 모르므로 보내지 않는다', async () => {
    const a = chat();
    const rows = async () => {
      let got: Array<number | undefined> = [];
      await say(a, '카드', (p) => ((got = frame(p).cards.map((c) => c.row)), reply({})));
      return got;
    };
    for (const [batch, no] of [['b1', 1], ['b1', 2]] as const) {
      drafts.create('cpA', 10_000, null, null);
      drafts.cards.at(-1)!.row = { batch, no, of: 3 };
    }
    drafts.create('cpB', 10_000, null, '용역');
    assert.deepEqual(await rows(), [1, 2, undefined]);
    drafts.cards[0]!.status = 'done';
    assert.deepEqual(await rows(), [2, undefined]);
    const asked = agent(await say(a, '음', () => reply({ kind: 'ask', ask: 'which_card' }))).ask;
    assert.deepEqual(asked?.chips.map((c) => c.text), ['2번째 카드(A상사 10,000원)', '4번째 카드(B상사 10,000원)'], '고르는 단추도 화면에 적힌 번호로 부르고, 묶음 밖 카드는 묶음에 없는 번호로 부른다');
    drafts.cards[2]!.row = { batch: 'b2', no: 1, of: 2 };
    assert.deepEqual(await rows(), [undefined, undefined]);
  });

  it('한국 날짜가 바뀌거나 프로필이 바뀌면 앞 결과·카드 ref를 버리고 번호는 이어 가며, 같은 날은 쉬어도 잇는다', async () => {
    const a = chat();
    await say(a, '기록', () => tools({ tool: 'invoice_history', counterpartyId: 'cpA' }), () => reply({}));
    drafts.create('cpA', 10_000, null, null);
    clock += CHAT_SCOPE_IDLE_MS + 1;
    const kept = agent(await say(a, '그때 얼마', (p) => (assert.deepEqual(frame(p).cards.map((c) => c.ref), ['d2']), reply({ text: '{r1.first.total}이에요.' }))));
    assert.equal(kept.text, '1,100,000원이에요.');
    clock = nextChatDayAt(clock);
    const r = agent(await say(a, '그때 얼마', (p) => (assert.deepEqual(frame(p).cards.map((c) => c.ref), ['d3']), reply({ text: '{r1.first.total}이에요.' }))));
    assert.equal(r.text, AGENT_SLOT_MISSING_TEXT);
    profile = 'pf-2';
    await say(a, '카드', (p) => (assert.deepEqual(frame(p).cards.map((c) => c.ref), ['d4']), reply({})));
  });
});

describe('AgentChat 진행 표시·오류', () => {
  it('생각 중 → 장부 보는 중 → 카드 만드는 중, 같은 단계는 한 번만', async () => {
    const a = chat();
    await say(a, '인사', () => reply({ kind: 'smalltalk' }));
    assert.deepEqual(phases, ['thinking']);
    phases = [];
    await say(
      a,
      '보고 만들어',
      () => tools({ tool: 'sales_summary', monthOffset: -1, period: 'month', counterpartyId: null }, { tool: 'invoice_history', counterpartyId: null }),
      () => tools({ tool: 'invoice_draft', counterpartyId: 'cpA', amount: { value: 10_000 }, vat: null, item: null, sameMonthOk: true }),
      () => reply({ kind: 'did' }),
    );
    assert.deepEqual(phases, ['thinking', 'reading', 'drafting']);
  });

  it('chat.* 오류는 문구·다시 시도로 바꾸고 모르는 오류는 chat.unavailable로 접는다', async () => {
    const cases: Array<[unknown, string, boolean, string?]> = [
      [new Error('chat.unavailable'), 'chat.unavailable', true, 'chat.unavailable'],
      [new Error('chat.budget_exceeded'), 'chat.budget_exceeded', true],
      [new Error('chat.quota_exceeded'), 'chat.quota_exceeded', false],
      [new Error('chat.secret_rejected'), 'chat.secret_rejected', false],
      [new Error('chat.turn_limit'), 'chat.turn_limit', false],
      [Object.assign(new Error('engine said no'), { code: 'chat.input_too_large' }), 'chat.input_too_large', false],
      [new Error('ECONNRESET 10.0.0.1'), 'chat.unavailable', true, 'ECONNRESET_10.0.0.1'],
    ];
    for (const [err, code, retry, cause] of cases) {
      const r = await say(chat(), '아무 말', () => {
        throw err;
      });
      assert.deepEqual(r, { kind: 'unavailable', code, text: AGENT_ERROR_TEXT[code]!.text, retry, ...(cause ? { cause } : {}) }, code);
    }
    assert.equal(AGENT_ERROR_TEXT['chat.turn_limit']!.text, '한 번에 하기엔 일이 많아요. 하나씩 나눠서 말씀해 주세요.');
    for (const c of ['chat.unavailable', 'chat.bad_response', 'chat.bad_tool_output']) {
      assert.equal(AGENT_ERROR_TEXT[c]!.text, AGENT_UNAVAILABLE_TEXT, c);
      assert.equal(AGENT_ERROR_TEXT[c]!.retry, true, c);
    }
    assert.ok(!/인터넷|연결/.test(AGENT_UNAVAILABLE_TEXT));
  });

  it('승인 카드를 고친 뒤 답을 받지 못해도 앞 카드를 대신한 새 카드는 남는다', async () => {
    const a = chat();
    drafts.cards.push({ runId: 'run-1', counterpartyId: 'cpA', amount: 100_000, vat: 'separate', item: '원두', status: 'waiting' });
    const r = await say(
      a,
      '20만원으로 고쳐 줘',
      (p) => tools({ tool: 'draft_edit', draft: frame(p).cards[0]!.ref, amount: { value: 200_000 }, vat: null, item: null }, { tool: 'invoice_draft', counterpartyId: 'cpA', amount: { value: 10_000 }, vat: null, item: null, sameMonthOk: true }),
      () => {
        throw new Error('chat.unavailable');
      },
    );
    assert.deepEqual([r.kind, drafts.redrafts.length, drafts.discards], ['unavailable', 1, ['run-3']]);
  });

  it('엔진이 계속 도구를 불러도 한 턴의 chat.step은 상한까지만', async () => {
    const a = chat();
    plan = Array.from({ length: AGENT_STEP_MAX + 3 }, () => () => tools({ tool: 'sales_summary', monthOffset: 0, period: 'month', counterpartyId: null }));
    const r = await a.turn('계속');
    assert.deepEqual(r, { kind: 'unavailable', code: 'chat.turn_limit', ...AGENT_ERROR_TEXT['chat.turn_limit']! });
    assert.equal(sent.length, AGENT_STEP_MAX);
  });
});

describe('AgentChat 낼 돈·돈 흐름(11 §2·§3)', () => {
  it('낼 돈은 받을 돈과 같은 표(안 낸 돈), 계좌 연결 전이면 not_set_up', async () => {
    const a = chat();
    await say(a, '안 낸 돈 있어?', () => tools({ tool: 'payables', counterpartyId: null }), (p) => {
      assert.deepEqual(outputs(p), [{ ref: null, status: 'not_set_up', fields: null, needs: null }]);
      return reply({ text: '계좌 연결이 아직이에요.' });
    });
    payable = [
      { counterpartyId: 'cpB', counterparty: 'B상사', date: '2026-10-05', total: 330_000 },
      { counterpartyId: 'cpA', counterparty: 'A상사', date: '2026-11-01', total: 110_000 },
    ];
    const t = agent(await say(a, '안 낸 돈 있어?', () => tools({ tool: 'payables', counterpartyId: null }), (p) => {
      const [o] = outputs(p);
      assert.equal(o!.status, 'ok');
      return reply({ text: `{${o!.ref}.count}건, 모두 {${o!.ref}.sum.total}이에요. 가장 오래된 건은 {${o!.ref}.last.counterparty} 건이에요.` });
    }));
    assert.equal(t.text, '2건, 모두 440,000원이에요. 가장 오래된 건은 B상사 건이에요.');
    assert.equal(t.show.length, 1);
    assert.ok(t.show[0]!.type === 'table' && t.show[0]!.table === 'payables' && t.show[0]!.title.startsWith('안 낸 돈 2건'));
    assert.deepEqual(strays, []);
  });

  it('돈 흐름은 cash 슬롯으로 채우고 표는 내지 않는다. partial이면 그대로 알리고, 모르는 잔액은 지어내지 않는다', async () => {
    const a = chat();
    cash = { complete: false, through: '2026-10-31', in: 3_300_000, out: 1_200_000, net: 2_100_000, balance: null, nextIn: 550_000, nextOut: 440_000 };
    const t = agent(await say(a, '지난달 돈 남았어?', () => tools({ tool: 'cash_flow', monthOffset: -1 }), (p) => {
      const [o] = outputs(p);
      assert.deepEqual(o, { ref: o!.ref, status: 'partial', fields: null, needs: null });
      return reply({ text: `일부 계좌는 확인 못 했어요. 들어온 돈 {${o!.ref}.cash.in}, 나간 돈 {${o!.ref}.cash.out}이에요.` });
    }));
    assert.deepEqual(cashMonths, ['2026-10']);
    assert.equal(t.text, '일부 계좌는 확인 못 했어요. 들어온 돈 3,300,000원, 나간 돈 1,200,000원이에요.');
    assert.ok(t.show.length === 1 && t.show[0]!.type === 'table' && t.show[0]!.table === 'cash_flow' && t.show[0]!.title.startsWith('10월 돈 흐름(일부'));
    assert.deepEqual(t.show[0]!.type === 'table' && t.show[0]!.rows.map((r) => [r.counterparty, r.total]), [['들어온 돈', 3_300_000], ['나간 돈', 1_200_000], ['차이', 2_100_000], ['지금 잔액', null], ['앞으로 한 달 받을 돈', 550_000], ['앞으로 한 달 낼 돈', 440_000]]);
    const t2 = agent(await say(a, '잔액은?', () => reply({ text: '지금 잔액은 {r1.cash.balance}예요.' })));
    assert.equal(t2.text, AGENT_CASH_MISSING_TEXT);
    const t3 = agent(await say(a, '몇 건?', () => reply({ text: '{r1.count}건이에요.' })));
    assert.equal(t3.text, AGENT_SLOT_MISSING_TEXT);
    cash = null;
    await say(a, '이번 달은?', () => tools({ tool: 'cash_flow', monthOffset: 0 }), (p) => {
      assert.deepEqual(outputs(p), [{ ref: null, status: 'not_set_up', fields: null, needs: null }]);
      return reply({ text: '계좌 연결이 아직이에요.' });
    });
    assert.deepEqual(strays, []);
  });
});
