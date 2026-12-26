import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { interpret, NO_CP_TEXT, type Counterparty } from '../apps/desktop/src/shell-model.ts';
import { ShellRuns } from '../apps/desktop/src/shell-runs.ts';

const NO_ITEM: Counterparty = { id: 'cp-x', name: '견본상사', bizNo: '3148601237', rep: '이견본', email: '', item: '', status: '계속사업자', checkedOn: '', lastIssuedOn: null };
class FakeHost extends EventEmitter {
  async control(): Promise<unknown> {
    return {};
  }
  async rpc(): Promise<unknown> {
    return {};
  }
}

describe('H-01 리허설: 지금 동작(사실 고정)', () => {
  it('거래처가 하나도 없으면 칩 대신 [거래처 추가](F-02 고친 뒤)', () => {
    const runs = new ShellRuns(new FakeHost(), { counterparties: () => [], auth: () => '' });
    const r = interpret('세금계산서 발급해 줘', null, 'business', runs);
    assert.ok(r.kind === 'say' && r.text === NO_CP_TEXT && !(r.chips ?? []).length && r.addCp?.name === '');
  });
});

describe('H-01 리허설: 고쳐야 했던 모습(고친 뒤 통과, todo 뗌)', () => {
  it('합계 0원 초안은 [발급하기]를 받지 않고, 금액을 고치면 준비할 수 있다', async () => {
    const runs = new ShellRuns(new FakeHost(), { counterparties: () => [NO_ITEM], auth: () => '' });
    const d = runs.createDraft(NO_ITEM, 0, null, '사무용품');
    await assert.rejects(runs.prepare(d.id), /amount_zero/);
    const u = runs.updateDraft(d.id, { amount: 550_000 });
    assert.equal(u.supply + u.tax > 0, true);
  });
});
