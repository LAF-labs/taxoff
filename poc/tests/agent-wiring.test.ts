import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { CERT_NOTE, ShellRuns } from '../apps/desktop/src/shell-runs.ts';
import { agentPorts, draftCard, issuedRows, type AgentRuns } from '../apps/desktop/src/agent-wiring.ts';
import type { Counterparty, RunView } from '../apps/desktop/src/shell-model.ts';
import { boardTabs } from '../apps/desktop/src/web-sites.ts';
import { CHAT_AGENT_DONE_TEXT, type OutsideSale } from '@sax/engine';

const CP: Counterparty = { id: 'cpA', name: 'A상사', bizNo: '1234567890', rep: '김', email: 'a@x.kr', item: '컨설팅', status: 'status:01', checkedOn: '2026-11-01', lastIssuedOn: null };
const run = (o: Partial<RunView> = {}): RunView =>
  ({ id: 'run-1', status: 'draft', counterparty: { id: 'cpA', name: 'A상사', bizNo: '1234567890' }, email: { value: CP.email }, amount: 1_000_000, supply: 1_000_000, tax: 100_000, vat: 'separate', vatGuessed: true, item: '컨설팅', itemGuessed: true, writeDate: '2026-11-12', steps: [], ...o }) as RunView;

describe('issuedRows: 원장 이력 → 발급 행', () => {
  it('세금계산서 발급(hometax.invoice.issue)이고 승인번호 있는 실행만(민원증명 제외), 날짜는 끝난 시각의 KST, 합계는 공급가+세액, 승인번호·문서함 PDF·메일 상태를 싣는다', () => {
    const rows = issuedRows([
      { playbookId: 'hometax.invoice.issue', approvalNo: '20261031-1', documentId: 'doc-1', mailConfirmed: false, counterpartyId: 'cpA', counterpartyName: 'A상사', supply: 1_000_000, tax: 100_000, startedAt: '2026-10-31T15:00:00Z', finishedAt: '2026-10-31T15:30:00Z' },
      { playbookId: 'hometax.invoice.issue', approvalNo: null, counterpartyId: 'cpB', counterpartyName: 'B상사', supply: 500_000, tax: 50_000, startedAt: '2026-10-20T01:00:00Z', finishedAt: '2026-10-20T01:10:00Z' },
      { playbookId: 'hometax.invoice.issue', approvalNo: '20261020-2', mailConfirmed: true, counterpartyId: null, counterpartyName: null, supply: null, tax: null, startedAt: '2026-10-20T01:00:00Z', finishedAt: null },
      { playbookId: 'hometax.cert.biz_registration', approvalNo: '318-2026-2-1', counterpartyId: null, counterpartyName: null, supply: null, tax: null, startedAt: '2026-10-21T01:00:00Z', finishedAt: '2026-10-21T01:05:00Z' },
    ]);
    assert.deepEqual(rows, [
      { counterpartyId: 'cpA', counterparty: 'A상사', date: '2026-11-01', total: 1_100_000, approvalNo: '20261031-1', documentId: 'doc-1', mail: 'sent', issueDate: null, supply: 1_000_000, tax: 100_000, item: null, amend: null },
      { counterpartyId: null, counterparty: '이름 모름', date: '2026-10-20', total: null, approvalNo: '20261020-2', documentId: null, mail: 'sent', issueDate: null, supply: null, tax: null, item: null, amend: null },
    ]);
  });
  it('모양이 다르면 빈 목록', () => {
    assert.deepEqual(issuedRows(null), []);
    assert.deepEqual(issuedRows({ rows: [] }), []);
  });
});

describe('draftCard', () => {
  it('추정 부가세는 null(모델에 정하지 않았다고 보인다), 빈 품목은 null', () => {
    assert.deepEqual(draftCard(run()), { runId: 'run-1', counterpartyId: 'cpA', amount: 1_000_000, vat: null, item: '컨설팅', status: 'draft' });
    assert.deepEqual(draftCard(run({ vatGuessed: false, vat: 'included', item: ' ' })), { runId: 'run-1', counterpartyId: 'cpA', amount: 1_000_000, vat: 'included', item: null, status: 'draft' });
    assert.deepEqual(draftCard(run({ batch: { id: 'b1', index: 1, count: 2 } })).row, { batch: 'b1', no: 2, of: 2 });
  });
});

describe('agentPorts', () => {
  const setup = (missing = false, outside: { rows: OutsideSale[]; complete: boolean } = { rows: [], complete: true }) => {
    const calls: unknown[][] = [];
    const created: RunView[] = [];
    const runs: AgentRuns = {
      list: () => [run(), run({ id: 'run-2', status: 'waiting' }), run({ id: 'run-3', status: 'waiting', approvedPending: true }), run({ id: 'run-4', status: 'issuing' })],
      counterparties: [CP],
      createDraft: (...a) => (calls.push(['create', ...a]), run({ id: 'run-9' })),
      updateDraft: (...a) => (calls.push(['update', ...a]), run()),
      discardDraft: (...a) => (calls.push(['discard', ...a]), run({ discarded: true })),
      stop: async (...a) => (calls.push(['stop', ...a]), run({ status: 'stopped' })),
    };
    const ports = agentPorts({
      rpc: async (m, p) => (calls.push(['rpc', m, p]), m === 'db.query.runs.issued' ? { rows: [], complete: true } : { kind: 'reply' }),
      profileId: () => 'pf-1',
      runs,
      setupMissing: () => missing,
      onCreated: (r) => created.push(r),
      onProgress: () => {},
      receivables: async () => null,
      payables: async () => null,
      invoices: async () => { throw new Error('unused'); },
      cashFlow: async () => null,
      vat: async () => { throw new Error('unused'); },
      outsideSales: async () => outside,
      now: () => Date.parse('2026-11-12T03:00:00Z'),
    });
    return { ports, calls, created };
  };

  it('초안 포트는 목록·미등록·만들기·고치기·다시 만들기·버리기뿐이다(준비·발급 없음)', () => {
    const { ports } = setup();
    assert.deepEqual(Object.keys(ports.drafts).sort(), ['create', 'discard', 'list', 'redraft', 'setupMissing', 'update']);
    assert.deepEqual(ports.drafts.list().map((d) => d.runId), ['run-1', 'run-2'], '초안과 승인 전 카드만 간다(승인했거나 발급 중인 건은 빠진다)');
  });

  it('버리기: 초안은 지우고, 승인 카드가 떠 있는 건은 [중지]처럼 멈춘다. 승인한 건은 거절한다', async () => {
    const { ports, calls } = setup();
    await ports.drafts.discard('run-1');
    await ports.drafts.discard('run-2');
    await assert.rejects(async () => ports.drafts.discard('run-3'), /not_draft/);
    await assert.rejects(async () => ports.drafts.discard('run-4'), /not_draft/);
    assert.deepEqual(calls, [['discard', 'run-1'], ['stop', 'run-2']]);
  });

  it('만들기: 장부 거래처로 초안을 만들고 onCreated에 알린다. 사업장이 빠졌으면 만들지 않는다', () => {
    const a = setup();
    assert.deepEqual(a.ports.drafts.create('cpA', 1_100_000, null, '컨설팅'), {
      runId: 'run-9',
      card: { counterpartyId: 'cpA', amount: 1_000_000, vat: 'separate', vatGuessed: true, writeDate: '2026-11-12', quantity: null, unitPrice: null, canPrepare: true },
    });
    assert.deepEqual(a.calls, [['create', CP, 1_100_000, null, '컨설팅']]);
    assert.deepEqual(a.created.map((r) => r.id), ['run-9']);
    assert.throws(() => a.ports.drafts.create('cpZ', 1, null, null), /no_counterparty/);
    const b = setup(true);
    assert.deepEqual(b.ports.drafts.create('cpA', 1_100_000, null, '컨설팅'), { setup: true });
    assert.deepEqual(b.calls, []);
  });

  it('step은 엔진 chat.step, 발급 행은 원장, 오늘은 KST', async () => {
    const { ports, calls } = setup();
    await ports.step({ continue: { outputs: [] } });
    assert.deepEqual(calls.at(-1), ['rpc', 'chat.step', { continue: { outputs: [] } }]);
    assert.deepEqual(await ports.issued(), []);
    assert.deepEqual(calls.at(-1), ['rpc', 'db.query.runs.issued', {}]);
    assert.equal(ports.today(), '2026-11-12');
    assert.deepEqual(ports.counterparties(), [{ id: 'cpA', name: 'A상사', item: '컨설팅', bizNo: '1234567890', remark: null, email: 'a@x.kr', phone: null, state: 'active', checkedOn: '2026-11-01' }]);
  });

  it('발급 기록에는 홈택스에서 직접 낸 장부 줄도 앱 밖 표시를 달고 들어가고, 장부 줄을 덜었으면 다 읽지 못했다고 알린다', async () => {
    const sale: OutsideSale = { counterpartyId: 'cpA', counterparty: 'A상사', writtenOn: '2026-11-03', total: 2_200_000, supply: 2_000_000, tax: 200_000, item: '납품', approvalNo: '20261103-41000012-00000003', amendOf: null, amend: null };
    const all = await setup(false, { rows: [sale, { ...sale, counterpartyId: null, counterparty: null, total: -220_000, supply: -200_000, tax: -20_000, approvalNo: null, amendOf: '20261103-41000012-00000003' }], complete: false }).ports.issued('cpA');
    assert.deepEqual([...all], [
      { counterpartyId: 'cpA', counterparty: 'A상사', date: '2026-11-03', issueDate: '2026-11-03', total: 2_200_000, supply: 2_000_000, tax: 200_000, item: '납품', approvalNo: '20261103-41000012-00000003', amend: null, outside: true },
      { counterpartyId: null, counterparty: '거래처', date: '2026-11-03', issueDate: '2026-11-03', total: -220_000, supply: -200_000, tax: -20_000, item: '납품', approvalNo: null, amend: null, amendOf: '20261103-41000012-00000003', outside: true },
    ]);
    assert.equal(all.complete, false);
  });
});

describe('agentPorts 상황판', () => {
  it('카드가 아닌 진행 중 실행은 단계로, 오늘 발급은 원장에서, 상한을 넘으면 더 있다고 알린다', async () => {
    const cert = { code: 'H-30', playbookId: 'hometax.cert.income_amount', name: '소득금액증명', docType: 'income_amount_cert', portal: 'hometax', inputs: {}, choices: {} };
    const list = [
      run(),
      run({ id: 'run-2', status: 'waiting' }),
      run({ id: 'run-3', status: 'waiting', approvedPending: true }),
      run({ id: 'run-4', status: 'attention' }),
      { ...run({ id: 'run-5', status: 'preparing', stepAt: Date.parse('2026-11-12T02:57:30Z'), steps: [{ label: '홈택스 로그인', state: 'now' }, { label: '발급', state: 'todo' }] }), doc: 'cert', cert } as RunView,
      run({ id: 'run-6', status: 'issuing', inDoubt: true }),
      run({ id: 'run-7', status: 'done' }),
      run({ id: 'run-8', status: 'issuing', counterparty: { id: 'gone', name: '지운 곳', bizNo: '1111111111' } }),
      run({ id: 'run-9', status: 'stopped', redo: true, endedAt: Date.parse('2026-11-12T02:00:00Z') }),
      { ...run({ id: 'run-10', status: 'stopped', endedAt: Date.parse('2026-11-12T02:30:00Z') }), doc: 'cert', cert } as RunView,
      run({ id: 'run-11', status: 'stopped', redo: true, endedAt: Date.parse('2026-11-10T02:00:00Z') }),
      run({ id: 'run-12', status: 'stopped', endedAt: Date.parse('2026-11-12T02:00:00Z') }),
      run({ id: 'run-13', status: 'stopped', redo: true, inDoubt: true, endedAt: Date.parse('2026-11-12T02:00:00Z') }),
      run({ id: 'run-14', status: 'attention', redo: true, restartedAs: 'run-15', endedAt: Date.parse('2026-11-12T02:00:00Z') }),
      run({ id: 'run-15', status: 'stopped', redo: true, replaced: true, endedAt: Date.parse('2026-11-12T02:00:00Z') }),
    ];
    const today = { playbookId: 'hometax.invoice.issue', approvalNo: '20261112-1', counterpartyId: 'cpA', counterpartyName: 'A상사', supply: 1, tax: 0, startedAt: '2026-11-12T01:00:00Z', finishedAt: '2026-11-12T01:05:00Z' };
    const ports = (runs: RunView[], issued: unknown[]) =>
      agentPorts({
        rpc: async (m) => (m === 'db.query.runs.issued' ? { rows: issued, complete: true } : null),
        profileId: () => 'pf-1',
        runs: { list: () => runs, counterparties: [CP], createDraft: () => run(), updateDraft: () => run(), discardDraft: () => run(), stop: async () => run() },
        setupMissing: () => false,
        onCreated: () => {},
        onProgress: () => {},
        receivables: async () => null,
        payables: async () => null,
        invoices: async () => { throw new Error('unused'); },
        cashFlow: async () => null,
        vat: async () => { throw new Error('unused'); },
        outsideSales: async () => ({ rows: [], complete: true }),
        boardFacts: async () => ({ payroll: true, inbox: { count: { invoice: 2, doc: 1, recv: 0, deposit: 0, bank: 0 }, again: ['cpA', 'gone', 'cpA'], docs: ['H-04', 'H-04'] }, bank: null, phone: true, tabs: { front: 'hometax', behind: ['gov24'] }, certsToday: ['H-30'] }),
        now: () => Date.parse('2026-11-12T03:00:00Z'),
      });
    const b = await ports(list, [today, { ...today, startedAt: '2026-11-11T01:00:00Z', finishedAt: '2026-11-11T01:05:00Z' }]).board!();
    assert.deepEqual(b, {
      payroll: true,
      running: [
        { id: 'run-3', step: null, minutes: 0, attempt: 0, stop: 'after_check', kind: 'invoice', counterpartyId: 'cpA', state: 'issuing' },
        { id: 'run-4', step: null, minutes: 0, attempt: 0, stop: 'ended', kind: 'invoice', counterpartyId: 'cpA', state: 'attention' },
        { id: 'run-5', step: '홈택스 로그인', minutes: 2, attempt: 0, stop: 'now', kind: 'cert', doc: 'H-30', state: 'preparing' },
        { id: 'run-6', step: null, minutes: 0, attempt: 0, stop: 'after_check', kind: 'invoice', counterpartyId: 'cpA', state: 'checking' },
      ],
      runningMore: false,
      background: [],
      redo: [{ id: 'run-9', kind: 'invoice', counterpartyId: 'cpA' }, { id: 'run-10', kind: 'cert', doc: 'H-30' }],
      inbox: { count: { invoice: 2, doc: 1, recv: 0, deposit: 0, bank: 0 }, again: ['cpA'], docs: ['H-04'], more: true },
      links: { bank: null, issue: true, phone: true },
      done: [{ kind: 'invoice', counterpartyId: 'cpA' }, { kind: 'cert', doc: 'H-30' }],
      doneMore: false,
      tabs: { front: 'hometax', behind: ['gov24'] },
    });
    const many = await ports(Array.from({ length: 8 }, (_, i) => run({ id: `run-${i}`, status: 'issuing' })), [today, today, today]).board!();
    assert.equal(many.running.length, 6);
    assert.equal(many.runningMore, true);
    assert.deepEqual([many.done.length, many.doneMore], [3, true]);
  });
});

describe('상황판 열린 탭', () => {
  it('[브라우저] 탭 중 아는 누리집만 앞 탭과 나머지로 한 번씩 싣고, 이름만 비슷한 주소는 뺀다', () => {
    const tab = (id: string, url: string) => ({ id, url });
    const tabs = [tab('a', 'https://www.naver.com/'), tab('b', 'https://teht.hometax.go.kr/websquare/'), tab('c', 'https://www.gov.kr/mw/'), tab('d', 'https://hometax.go.kr/'), tab('e', 'https://hometax.go.kr.example.com/'), tab('f', 'https://notgov.kr/'), tab('g', 'about:blank')];
    assert.deepEqual(boardTabs(tabs, 'c'), { front: 'gov24', behind: ['hometax'] });
    assert.deepEqual(boardTabs(tabs, 'a'), { front: null, behind: ['hometax', 'gov24'] });
    assert.deepEqual(boardTabs([tab('a', 'https://www.wetax.go.kr/main')], 'gone'), { front: null, behind: ['wetax'] });
  });
});

describe('ShellRuns.discardDraft(draft_discard)', () => {
  class FakeHost extends EventEmitter {
    async control(): Promise<unknown> {
      return {};
    }
    async rpc(): Promise<unknown> {
      return {};
    }
  }
  it('초안만 버린다: 목록에서 빠지고 "취소함" 카드로 한 번 알린다. 버린 뒤에는 고치거나 다시 버릴 수 없다', () => {
    const runs = new ShellRuns(new FakeHost() as never, { counterparties: () => [CP], auth: () => '' });
    const r = runs.createDraft(CP, 1_000_000, null, '컨설팅');
    const seen: RunView[] = [];
    runs.on('update', (x: RunView) => seen.push(x));
    const shown = runs.discardDraft(r.id);
    assert.equal(shown.discarded, true);
    assert.deepEqual(seen.map((x) => [x.id, x.discarded]), [[r.id, true]]);
    assert.equal(runs.get(r.id), undefined);
    assert.deepEqual(runs.list(), []);
    assert.throws(() => runs.discardDraft(r.id), /not_draft/);
    assert.throws(() => runs.updateDraft(r.id, { vat: 'included' }), /not_draft/);
  });
});

describe('agentPorts stopTasks(대화로 멈추기)', () => {
  class FakeHost extends EventEmitter {
    async control(): Promise<unknown> {
      return {};
    }
    async rpc(): Promise<unknown> {
      return { stopped: true };
    }
  }
  const cert = async (...phases: Array<[string, string]>) => {
    const host = new FakeHost();
    const runs = new ShellRuns(host as never, { counterparties: () => [CP], auth: () => '공동인증서' } as never);
    const id = runs.createCertDraft('H-09', { purpose: '대출', submitTo: '금융기관' }).id;
    await runs.prepare(id);
    for (const [phase, state] of phases) host.emit('run', { runId: id, type: 'phase', phase, state });
    const ports = agentPorts({ rpc: async () => ({}), profileId: () => 'pf-1', runs, setupMissing: () => false, onCreated: () => {}, onProgress: () => {} });
    return { runs, id, ports };
  };

  it('홈택스에 이미 낸 증명서를 멈추면 카드와 같은 글로 답하고, 신청 전이면 아무것도 발급하지 않았다고 답한다', async () => {
    const before = await cert(['login', 'now']);
    assert.equal(await before.ports.stopTasks!([before.id]), 'task_stopped');
    for (const at of ['verify', 'mail']) {
      const filed = await cert(['form', 'now'], [at, 'now']);
      assert.equal(await filed.ports.stopTasks!([filed.id]), 'cert_stopped', at);
    }
    assert.equal(CHAT_AGENT_DONE_TEXT.cert_stopped, CERT_NOTE['run.stopped_after_apply']);
  });

  it('모두 멈출 때도 이미 낸 증명서가 끼어 있으면 아무것도 발급하지 않았다고 하지 않는다', async () => {
    const t = await cert(['form', 'now'], ['verify', 'now']);
    const early = t.runs.createCertDraft('H-04', {}).id;
    t.runs.get(early)!.status = 'preparing';
    assert.equal(await t.ports.stopTasks!('all'), 'cert_stopped');
    const invoice = t.runs.createDraft(CP, 1_000_000, null, '컨설팅').id;
    t.runs.get(invoice)!.status = 'issuing';
    assert.equal(await t.ports.stopTasks!('all'), 'task_partly');
  });
});

describe('agentPorts redraft(준비 중 카드 고치기)', () => {
  class FakeHost extends EventEmitter {
    async control(): Promise<unknown> {
      return {};
    }
    async rpc(): Promise<unknown> {
      return {};
    }
  }
  it('승인 전 카드를 고치면 그 값을 이어받은 새 초안을 만들고 onCreated에 알린다. 앞 카드는 그대로, 승인한 건은 거절한다', () => {
    const runs = new ShellRuns(new FakeHost() as never, { counterparties: () => [CP], auth: () => '' });
    const created: RunView[] = [];
    const ports = agentPorts({ rpc: async () => ({}), profileId: () => 'pf-1', runs, setupMissing: () => false, onCreated: (r) => created.push(r), onProgress: () => {} });
    const old = runs.createDraft(CP, 100, null, '사무용품', { writeDate: '2026-11-03' });
    runs.get(old.id)!.status = 'preparing';
    const r = ports.drafts.redraft(old.id, { amount: 100, vat: 'included' });
    const copy = runs.get(r.runId)!;
    assert.notEqual(r.runId, old.id);
    assert.deepEqual(
      { status: copy.status, cp: copy.counterparty.id, amount: copy.amount, vat: copy.vat, vatGuessed: copy.vatGuessed, supply: copy.supply, tax: copy.tax, item: copy.item, writeDate: copy.writeDate },
      { status: 'draft', cp: 'cpA', amount: 100, vat: 'included', vatGuessed: false, supply: 91, tax: 9, item: '사무용품', writeDate: '2026-11-03' },
    );
    assert.equal(runs.get(old.id)!.status, 'preparing');
    assert.deepEqual(created.map((x) => x.id), [r.runId]);
    const near = runs.createDraft(CP, 100_010, 'included', '사무용품');
    runs.get(near.id)!.status = 'preparing';
    const won = ports.drafts.redraft(near.id, { amount: 100_011 });
    assert.deepEqual([won.runId !== near.id, runs.get(won.runId)!.supply + runs.get(won.runId)!.tax], [true, 100_011], '공급가액이 같아도 세액이 다르면 다른 계산서다');
    runs.get(old.id)!.approvedPending = true;
    assert.throws(() => ports.drafts.redraft(old.id, { vat: 'separate' }), /not_draft/);
  });

  it('묶음에서 승인을 기다리는 카드를 고치면 새 초안이 묶음의 그 자리를 이어받고 앞 카드는 바로 멈춘다. 바뀐 값이 없으면 그대로 둔다', () => {
    const runs = new ShellRuns(new FakeHost() as never, { counterparties: () => [CP], auth: () => '' });
    const replaced: string[][] = [];
    const ports = agentPorts({ rpc: async () => ({}), profileId: () => 'pf-1', runs, setupMissing: () => false, onCreated: () => {}, onReplaced: (id, by) => replaced.push([id, by]), onProgress: () => {} });
    const [first, second] = [500_000, 300_000].map((n) => runs.createDraft(CP, n, 'separate', '컨설팅'));
    const batch = runs.makeBatch([first!.id, second!.id])!;
    first!.status = 'waiting';
    const offer = runs.batchOffer(first!.id)!;
    const cards = () => runs.list().filter((r) => r.status !== 'discarded').map((r) => r.id);
    const before = cards();
    assert.equal(ports.drafts.redraft(first!.id, { amount: 500_000 }).runId, first!.id);
    assert.deepEqual([replaced, runs.batchRuns(batch).map((r) => r.id), cards()], [[], [first!.id, second!.id], before]);
    const copy = ports.drafts.redraft(first!.id, { amount: 600_000 }).runId;
    assert.deepEqual(replaced, [[first!.id, copy]]);
    assert.equal(runs.batchApproved(first!.id, offer), false);
    assert.deepEqual(runs.batchRuns(batch).map((r) => [r.id, r.supply, r.batch!.index]), [[copy, 600_000, 0], [second!.id, 300_000, 1]]);
  });

  it('이미 누른 묶음 취소에서 차례를 기다리는 건은 열린 수정 카드로 세지 않는다', async () => {
    const runs = new ShellRuns(Object.assign(new FakeHost(), { rpc: async () => ({}) }) as never, { counterparties: () => [CP], auth: () => '' });
    const ports = agentPorts({ rpc: async () => ({}), profileId: () => 'pf-1', runs, setupMissing: () => false, onCreated: () => {}, onProgress: () => {} });
    const source = (n: number) => ({ approvalNo: `20261105-41000012-0000000${n}`, issueDate: '2026-11-05', issuedOn: '2026-11-05', counterpartyId: 'cpA', counterpartName: 'A상사', counterpartBizNo: CP.bizNo, item: '컨설팅', supply: 1_000_000, tax: 100_000, adjusted: null, cancelled: false, replaced: false });
    const card = runs.createAmend([source(1), source(2)], { many: 2, what: 'deal_cancelled' });
    assert.equal(ports.drafts.openAmends!().length, 1);
    runs.updateAmend(card.id, { set: true });
    await runs.prepare(card.id);
    assert.equal(runs.list().filter((r) => r.status === 'draft').length, 1);
    assert.deepEqual(ports.drafts.openAmends!(), []);
  });

  it('고쳐서 생긴 카드가 아직 시작 전이면, 앞 카드를 또 고치자는 말은 카드를 더 만들지 않고 그 카드를 고친다', () => {
    const runs = new ShellRuns(new FakeHost() as never, { counterparties: () => [CP], auth: () => '' });
    const created: string[] = [];
    const replaced: string[][] = [];
    const ports = agentPorts({ rpc: async () => ({}), profileId: () => 'pf-1', runs, setupMissing: () => false, onCreated: (r) => created.push(r.id), onReplaced: (id, by) => replaced.push([id, by]), onProgress: () => {} });
    const old = runs.createDraft(CP, 100_000, 'separate', '용역');
    runs.get(old.id)!.status = 'preparing';
    const first = ports.drafts.redraft(old.id, { amount: 120_000 }).runId;
    const again = [ports.drafts.redraft(old.id, { item: '교재비' }), ports.drafts.redraft(old.id, { amount: 150_000 })];
    assert.deepEqual(again.map((r) => [r.runId, r.replaced]), [[first, true], [first, true]]);
    assert.deepEqual(runs.list().filter((r) => r.status === 'draft').map((r) => [r.id, r.supply, r.item]), [[first, 150_000, '교재비']]);
    assert.deepEqual([created, replaced], [[first], [[old.id, first], [old.id, first], [old.id, first]]]);
    runs.discardDraft(first);
    const fresh = ports.drafts.redraft(old.id, { amount: 130_000 }).runId;
    assert.deepEqual([fresh !== first, runs.get(fresh)!.supply, runs.get(fresh)!.item], [true, 130_000, '용역']);
  });

  it('같은 계산서를 고치자는 말이 이어지면 열린 수정 카드 하나에 새로 말한 값만 더한다. 고른 사유와 카드에서 고친 날은 그대로고, 다른 계산서나 이미 시작한 카드에는 새 카드를 만든다', () => {
    const runs = new ShellRuns(new FakeHost() as never, { counterparties: () => [CP], auth: () => '' });
    const ports = agentPorts({ rpc: async () => ({}), profileId: () => 'pf-1', runs, setupMissing: () => false, onCreated: () => {}, onProgress: () => {} });
    const source = (n: number) => ({ approvalNo: `20261105-41000012-0000000${n}`, issueDate: '2026-11-05', issuedOn: '2026-11-05', counterpartyId: 'cpA', counterpartName: 'A상사', counterpartBizNo: CP.bizNo, item: '컨설팅', supply: 1_000_000, tax: 100_000, adjusted: null, cancelled: false, replaced: false });
    const amend = (n: number, said: object) => ports.drafts.amend!([source(n)], said) as { runId: string; open?: true };
    const first = amend(1, { supply: 100_000, tax: 10_000, delta: 'less' });
    runs.updateAmend(first.runId, { pick: 0 });
    runs.updateAmend(first.runId, { what: 'amount_changed' });
    runs.updateAmend(first.runId, { field: 'issueDate', value: '2026-11-10' });
    assert.equal(runs.get(first.runId)!.amend!.values!.supply, 900_000);
    assert.deepEqual(amend(1, { supply: 800_000, tax: 80_000 }), { runId: first.runId, open: true });
    const card = runs.get(first.runId)!.amend!;
    assert.deepEqual([card.what, card.values!.supply, card.values!.tax, card.values!.issueDate, card.said], ['amount_changed', 800_000, 80_000, '2026-11-10', { supply: 800_000, tax: 80_000 }]);
    assert.notEqual(amend(2, {}).runId, first.runId);
    runs.get(first.runId)!.status = 'preparing';
    assert.equal(amend(1, {}).open, undefined);
  });
});
