import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { amendCardNew, amendCardPlan, amendCardSay, amendCardToday, amendCardUpdate, amendDay, amendStart, saysMany, saysWhy, type AmendSaid, type AmendSource } from '@sax/chat-core';
import { normalizeFieldValue } from '@sax/engine/core';
import { buildGateRequest, type GateRequest } from '@sax/engine/gate';
import { pendingWork, resumePlan, RunResumeStore } from '../apps/desktop/src/run-resume.ts';
import { dayOffset, type Counterparty, type RunView } from '../apps/desktop/src/shell-model.ts';
import { ShellRuns } from '../apps/desktop/src/shell-runs.ts';

const CP: Counterparty = { id: 'cp-a', name: '에이상사', bizNo: '2148651233', rep: '이대표', email: '', item: '용역', status: '계속사업자', checkedOn: '', lastIssuedOn: null };
const day = dayOffset(-3);
const src = (n: number, supply = 100, o: Partial<AmendSource> = {}): AmendSource => ({ approvalNo: `${day.replaceAll('-', '')}-10000001-0000000${n}`, issueDate: day, issuedOn: day, counterpartyId: CP.id, counterpartName: CP.name, counterpartBizNo: CP.bizNo, item: '용역', supply, tax: supply / 10, ...o });

class FakeHost extends EventEmitter {
  started: string[] = [];
  async control(): Promise<unknown> {
    return {};
  }
  async rpc(m: string, p: { original?: { approvalNo: string } }): Promise<unknown> {
    if (m === 'run.startAmend') this.started.push(p.original!.approvalNo);
    return {};
  }
}
const make = (cp = CP, host = new FakeHost()) => ({ host, runs: new ShellRuns(host as never, { counterparties: () => [cp], auth: () => '공동인증서' }) });

/** 세 장을 고르고 [3건 취소]까지 눌러 첫 장의 준비를 시작한 상태 */
async function three(said: AmendSaid = { many: 3, what: 'deal_cancelled' }) {
  const { host, runs } = make();
  const card = runs.createAmend([src(1), src(2), src(3, 90)], said);
  runs.updateAmend(card.id, { set: true });
  await runs.prepare(card.id);
  return { host, runs, first: card, all: () => runs.list() };
}
const gate = (r: RunView, o: Record<string, string> = {}, reserved: Array<{ fieldKey: string; value: string }> = []): GateRequest =>
  buildGateRequest({
    runId: r.id, gateStepId: 's20', packageDigest: '0'.repeat(64), authorizes: ['s21'], intentId: 'i-1', waitMs: 1000, card: 'amend.confirm',
    readback: { supplierBizNo: '1234567891', supplierName: '가나다컴퍼니', counterpartBizNo: CP.bizNo, counterpartName: CP.name, counterpartEmail: '', itemName: r.item, itemCount: '1', supplyAmount: String(r.supply), taxAmount: String(r.tax), totalAmount: String(r.total), issueDate: r.writeDate, remark: '', receiptType: '청구', ...o },
    reserved: [{ fieldKey: '$first.bizNo', value: 'false' }, { fieldKey: '$first.email', value: 'false' }, { fieldKey: '$amend.what', value: r.amend!.what! }, { fieldKey: '$amend.original', value: r.amend!.originals[0]!.approvalNo }, ...reserved],
  } as never);
const approveAll = (runs: ShellRuns, r: RunView) => {
  const offer = runs.batchOffer(r.id);
  assert.ok(offer);
  assert.ok(runs.batchApproved(r.id, offer));
};
const ended = (host: FakeHost, r: RunView, status: string, code?: string) => host.emit('run', { runId: r.id, type: 'end', status, ...(code ? { code } : { approvalNo: '20261228-10000001-00000009' }) });
const settle = () => new Promise((r) => setTimeout(r, 20));

describe('여러 장을 한 번에 취소하기: 카드 줄과 승인', () => {
  it('정하면 장마다 한 건이 되고, 승인 창에 나머지 장의 승인번호와 금액이 모두 뜬다', async () => {
    const { host, runs, first, all } = await three();
    assert.deepEqual(all().map((r) => [r.amend!.originals.map((o) => o.approvalNo), r.total, r.batch?.count]), [[[src(1).approvalNo], -110, 3], [[src(2).approvalNo], -110, 3], [[src(3).approvalNo], -99, 3]]);
    assert.deepEqual(runs.batchOffer(first.id)!.lines.map((l) => [l.cancels, l.total]), [[src(2).approvalNo, -110], [src(3).approvalNo, -99]]);
    assert.deepEqual(host.started, [src(1).approvalNo]);
  });

  it('[취소]를 두 번 눌러도 카드가 더 생기거나 같은 장을 두 번 시작하지 않는다', async () => {
    const { host, runs } = make();
    const card = runs.createAmend([src(1), src(2)], { many: 2, what: 'duplicate' });
    runs.updateAmend(card.id, { set: true });
    const pressed = await Promise.allSettled([runs.prepare(card.id), runs.prepare(card.id)]);
    assert.deepEqual([pressed.map((p) => p.status), runs.list().length, host.started], [['fulfilled', 'rejected'], 2, [src(1).approvalNo]]);
  });

  it('승인한 것과 꼭 같은 장만 저절로 승인한다. 금액, 원래 계산서, 사유가 다르거나 겹친다는 표시가 있으면 다시 묻는다', async () => {
    const next = async (req: (r: RunView) => GateRequest) => {
      const { host, runs, first, all } = await three();
      approveAll(runs, first);
      ended(host, first, 'success');
      await settle();
      const second = all()[1]!;
      assert.equal(second.status, 'preparing');
      return [runs.batchAutoApprove(second.id, req(second)), runs.batchAutoApprove(second.id, gate(second))];
    };
    assert.deepEqual(await next((r) => gate(r)), [true, false], '한 번 쓴 승인은 다시 쓰지 않는다');
    assert.deepEqual(await next((r) => gate(r, { supplyAmount: '-90', taxAmount: '-9', totalAmount: '-99' })), [false, false]);
    assert.deepEqual(await next((r) => gate(r, {}, [{ fieldKey: '$dup.businessKey', value: 'committed' }])), [false, false]);
    assert.deepEqual(await next((r) => gate({ ...r, amend: { ...r.amend!, originals: [src(3)] } })), [false, false]);
    assert.deepEqual(await next((r) => gate({ ...r, amend: { ...r.amend!, what: 'duplicate' } })), [false, false]);
  });

  it('엔진이 품목의 특수 문자와 이메일의 대문자를 바꿔 읽어도 승인한 값이면 다시 묻지 않는다', async () => {
    const [item, email] = ['1차ㆍ2차 용역(50㎡)', 'Tax@Example.COM'];
    const { host, runs } = make({ ...CP, email });
    const first = runs.createAmend([src(1, 100, { item }), src(2, 100, { item })], { many: 2, what: 'deal_cancelled' });
    runs.updateAmend(first.id, { set: true });
    await runs.prepare(first.id);
    approveAll(runs, first);
    ended(host, first, 'success');
    await settle();
    const second = runs.list()[1]!;
    const read = { itemName: normalizeFieldValue({ fieldKey: 'itemName' }, item), counterpartEmail: normalizeFieldValue({ inputType: 'email' }, email) };
    assert.deepEqual([read, second.item, second.email.value], [{ itemName: '1차\u119e2차 용역(50m2)', counterpartEmail: 'Tax@example.com' }, item, email]);
    assert.equal(runs.batchAutoApprove(second.id, gate(second, read)), true);
  });

  it('승인하기 전에 나머지 카드를 바꾸면 그 승인은 첫 장에만 쓴다', async () => {
    const { runs, first, all } = await three();
    const offer = runs.batchOffer(first.id)!;
    runs.updateAmend(all()[1]!.id, { what: 'duplicate' });
    assert.equal(runs.batchApproved(first.id, offer), false);
  });

  it('한 장이 보내기 전에 안 되면 그 장만 남기고 이어서 하고, 결과를 모르면 거기서 멈춘다', async () => {
    for (const [status, code, started, halted] of [['failed', 'amend.unconfirmed', 2, false], ['in_doubt', 'verify.unknown', 1, true]] as const) {
      const { host, runs, first, all } = await three();
      approveAll(runs, first);
      ended(host, first, status, code);
      await settle();
      assert.deepEqual([host.started.length, !!all()[2]!.batch?.halted, all()[2]!.status], [started, halted, 'draft'], status);
    }
  });

  it('한 장을 보내는 중에 멈추라고 하면 그 장은 끝까지 확인하고, 남은 장은 저절로 하지 않는다', async () => {
    const { host, runs, first, all } = await three();
    approveAll(runs, first);
    host.emit('run', { runId: first.id, type: 'armed' });
    first.status = 'issuing';
    await assert.rejects(runs.stop(first.id), /already_issuing/);
    ended(host, first, 'success');
    await settle();
    assert.deepEqual(all().map((r) => r.status), ['done', 'draft', 'draft']);
    assert.deepEqual(host.started, [src(1).approvalNo]);
    assert.equal(all()[1]!.batch!.halted, true);
  });

  it('앱을 껐다 켜면 끝난 장은 돌아오지 않고, 남은 장은 승인을 다시 받아야 하는 취소 카드로 돌아온다', async () => {
    const { host, runs, first } = await three();
    approveAll(runs, first);
    ended(host, first, 'success');
    await settle();
    let kept: string | null = null;
    const port = { save: async (v: string | null) => void (kept = v), load: async () => kept };
    await new RunResumeStore(port).save(pendingWork(runs.list(), () => false, () => CP), Date.now());
    const { items } = resumePlan(await new RunResumeStore(port).load(Date.now()), []);
    const { runs: after } = make();
    after.restore(items);
    assert.deepEqual(after.list().map((r) => [r.status, r.amend!.originals[0]!.approvalNo, r.amend!.what, !!r.batch?.approved]), [['draft', src(2).approvalNo, 'deal_cancelled', false], ['draft', src(3, 90).approvalNo, 'deal_cancelled', false]]);
    assert.equal(after.batchAutoApprove(after.list()[0]!.id, gate(after.list()[0]!)), false);
  });
});

describe('말로 고치고 취소하기', () => {
  it('사유를 분명히 말했으면 계산서를 고른 뒤 그 사유를 골라 두고, 바꿀 수 있다', () => {
    const { runs } = make();
    const card = runs.createAmend([src(1), src(2)], { what: 'deal_cancelled' });
    assert.deepEqual([card.amend!.view.stage, card.amend!.what], ['which', null]);
    runs.updateAmend(card.id, { pick: 1 });
    assert.deepEqual([card.amend!.view.stage, card.amend!.what, card.amend!.view.ready, card.total], ['values', 'deal_cancelled', true, -110]);
    runs.updateAmend(card.id, { what: 'duplicate' });
    assert.equal(card.amend!.what, 'duplicate');
    const plain = runs.createAmend([src(1), src(2)], {});
    assert.equal(amendCardUpdate(plain.amend!, { pick: 0 }).view.stage, 'what');
    const back = runs.createAmend([src(1), src(2)], { many: 2, what: 'returned' });
    runs.updateAmend(back.id, { set: true });
    assert.equal(back.amend!.what, null, '여러 장은 전부 취소만 된다');
  });

  it('금액을 이미 줄인 계산서는 여러 장에 넣지 않고, 거래 취소를 고르면 실제로 나갈 사유와 0원을 보인다', () => {
    const { runs } = make();
    const less = src(1, 100, { adjusted: { supply: -50, tax: -5 } });
    const card = runs.createAmend([less, src(2), src(3)], { many: 3, what: 'deal_cancelled' });
    assert.deepEqual([card.amend!.ticks, card.amend!.view.which.map((x) => x.off)], [[], [true, false, false]]);
    assert.throws(() => runs.updateAmend(card.id, { tick: 0 }), /bad_pick/);
    runs.updateAmend(card.id, { many: false });
    runs.updateAmend(card.id, { pick: 0 });
    assert.deepEqual([card.amend!.what, card.amend!.view.label, card.amend!.view.amounts!.map((a) => [a.before, a.after]), card.amend!.view.ready, card.total], ['amount_changed', '금액이 바뀌었어요', [[50, 0], [5, 0], [55, 0]], true, -55]);
  });

  it('금액을 이미 줄인 계산서에 두 번 발급을 골라도 앞서 줄인 금액이 남지 않게 0원으로 둔다', () => {
    const c = amendCardUpdate(amendCardUpdate(amendCardNew([src(1, 100, { adjusted: { supply: -50, tax: -5 } })], {}, dayOffset(0)), { pick: 0 }), { what: 'duplicate' });
    assert.deepEqual([c.what, c.values!.supply, c.values!.tax, c.view.ready], ['amount_changed', 0, 0, true]);
  });

  it('금액을 이미 줄인 계산서의 전부 취소가 폰이나 저장해 둔 카드에서 와도 남은 금액만 뺀다', () => {
    const less = src(1, 100, { adjusted: { supply: -50, tax: -5 } });
    for (const [what, date] of [['duplicate', dayOffset(0)], ['deal_cancelled', dayOffset(-1)]] as const) {
      const values = amendStart(less, what, dayOffset(0), { issueDate: dayOffset(-1) });
      const phone = make().runs.createAmendFrom(less, what, values);
      const saved = amendCardToday({ ...phone.amend!, what, values }, dayOffset(0));
      for (const c of [phone.amend!, saved]) assert.deepEqual([c.what, amendCardPlan(c)!.main.total, c.values!.issueDate, c.view.ready], ['amount_changed', -55, date, true], what);
    }
  });

  it('분명한 말만 사유로 읽는다', () => {
    for (const [line, what] of [
      ['A상사 거래가 취소됐어', 'deal_cancelled'], ['계약 해지됐으니까 취소해줘', 'deal_cancelled'], ['두 번 발급했어 하나 취소해줘', 'duplicate'], ['물건 반품됐어', 'returned'],
      ['계산서 취소해줘', undefined], ['거래 취소해줘', undefined], ['거래가 취소된 건 아니고 두 번 발급했어', undefined], ['거래가 취소됐으면 어떻게 해?', undefined],
    ] as const) assert.equal(saysWhy(line), what, line);
    for (const [line, n] of [['5개 취소해줘', 5], ['다섯 개 취소해줘', 5], ['계산서 모두 취소해줘', 0], ['5월 계산서 취소해줘', undefined], ['계산서 한 장 취소해줘', undefined], ['5개월 전 계산서 취소해줘', undefined]] as const) assert.equal(saysMany(line), n, line);
  });

  it('"12월 10일로 나갔던 계산서"는 계산서를 부른 날짜고 "10일로 바꿔 줘"는 작성일이다', () => {
    const to = (line: string) => amendDay(line, { monthOffset: 0, day: '10' }, '2026-12-28')?.to ?? false;
    for (const w of ['나갔던', '작성한', '보낸', '적은', '올린']) assert.equal(to(`12월 10일로 ${w} 계산서 취소해줘`), false, w);
    for (const line of ['12월 10일로 바꿔줘', '작성일을 10일로 고쳐줘', '10일로 계산서 고쳐줘']) assert.equal(to(line), true, line);
  });

  it('계산서를 센 수만 장 수로 읽는다', () => {
    for (const line of ['계산서 두 장 끊었는데 하나만 취소해줘', '계산서 두 장 중 하나 취소해줘', '사과 10개 취소됐어 계산서 고쳐줘']) assert.equal(saysMany(line), undefined, line);
    for (const [line, n] of [['다섯 개 취소해 줘', 5], ['[NAME_1] 계산서 3장 취소해줘', 3], ['계산서 세 장 다 취소해줘', 3], ['2건 모두 취소해 줘', 2]] as const) assert.equal(saysMany(line), n, line);
  });

  it('아니라고 한 사유는 고르지 않는다', () => {
    for (const line of ['반품된 거 말고 금액만 고쳐줘', '중복 발급하지 말고 취소해줘']) assert.equal(saysWhy(line), undefined, line);
  });

  it('"5일로 바꿀 거야"는 작성일이다', () => {
    for (const line of ['5일로 바꿀 거야', '5일로 고칠 거예요', '5일로 변경할 건데']) assert.equal(amendDay(line, { monthOffset: 0, day: '5' }, '2026-12-28')?.to, true, line);
  });

  it('여러 장으로 정한 카드에도 말한 작성일이 들어간다', () => {
    let c = amendCardUpdate(amendCardNew([src(1), src(2)], { many: 2, what: 'deal_cancelled' }, dayOffset(0)), { set: true });
    c = amendCardSay(c, { issueDate: dayOffset(-1), dateTo: true });
    assert.equal(c.values!.issueDate, dayOffset(-1));
  });

  it('서로 다른 계산서를 집어 말하면 카드가 따로 생기고, 같은 계산서면 그 카드에 더한다', () => {
    const { runs } = make();
    const all = [src(1), src(2)];
    const a = runs.createAmend(all, { supply: 90, tax: 9 }, [src(1).approvalNo]);
    assert.equal(runs.sayAmend(all, { supply: 80, tax: 8 }, [src(2).approvalNo]), null);
    assert.equal(runs.sayAmend(all, { supply: 70, tax: 7 }, [src(1).approvalNo])!.id, a.id);
    assert.equal(runs.sayAmend(all, {})!.id, a.id);
  });

  it('그 거래처의 카드가 열려 있을 때 다시 취소해 달라고 하면 계산서 고르기부터 다시 연다. 앞 버전에서 한 장만 들고 있던 카드도 그렇다', () => {
    const { runs } = make();
    const old = runs.openAmend(src(1));
    const now = runs.sayAmend([src(1), src(2)], {})!;
    assert.deepEqual([now.id, now.amend!.view.stage, now.amend!.view.which.length], [old.id, 'which', 2]);
    runs.updateAmend(old.id, { pick: 1 });
    runs.updateAmend(old.id, { what: 'amount_changed' });
    assert.equal(runs.sayAmend([src(1), src(2)], { supply: 50, tax: 5 })!.amend!.values!.supply, 50);
  });

  it('카드를 띄운 뒤 취소하거나 줄인 계산서는 카드를 다시 부르면 새 상태로 보이고 고른 것이 풀린다', () => {
    const { runs } = make();
    const card = runs.createAmend([src(1), src(2), src(3)], { many: 3, what: 'deal_cancelled' });
    runs.updateAmend(card.id, { set: true });
    const now = runs.sayAmend([src(1, 100, { cancelled: true }), src(2), src(3)], {})!.amend!;
    assert.deepEqual([now.view.stage, now.view.which.map((w) => [w.tag, w.off, w.on])], ['which', [['취소됨', true, false], [null, false, false], [null, false, false]]]);
    const zeroed = runs.sayAmend([src(1, 100, { cancelled: true }), src(2, 100, { adjusted: { supply: -100, tax: -10 } }), src(3, 100, { adjusted: { supply: -50, tax: -5 } })], {})!.amend!;
    assert.deepEqual(zeroed.view.which.map((w) => [w.tag, w.off]), [['취소됨', true], ['취소됨', true], ['55원 줄임', false]]);
    const own = runs.openAmend(src(2));
    runs.updateAmend(own.id, { what: 'amount_changed' });
    assert.equal(runs.openAmend(src(2, 100, { adjusted: { supply: -50, tax: -5 } })).amend!.view.stage, 'which');
  });

  it('홈택스에서 직접 줄인 계산서라 멈춘 취소 카드는 [다시 준비]를 누르면 새 상태로 다시 고른다', async () => {
    for (const [now, want] of [[src(1), ['values', 'deal_cancelled', -110]], [src(1, 100, { adjusted: { supply: -50, tax: -5 } }), ['which', null, 0]]] as const) {
      const { host, runs } = make();
      const card = runs.openAmend(src(1));
      runs.updateAmend(card.id, { what: 'deal_cancelled' });
      await runs.prepare(card.id);
      ended(host, card, 'failed', 'assert.original_mismatch');
      const again = runs.redraft(card.id, now);
      assert.deepEqual([again.amend!.view.stage, again.amend!.what, again.total], want);
    }
  });
});
