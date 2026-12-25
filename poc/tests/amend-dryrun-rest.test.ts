import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AmendRepo } from '@sax/db';
import { amends, commits, show } from './amend-outcome.ts';
import { realDryRun } from './h01-real-dryrun.ts';

describe('수정세금계산서 패키지: 반품·작성일·이메일과 대조 실패(ADR-058 결정 6, 9)', { concurrency: 2 }, () => {
  it('반품(50만): 남는 금액으로 음수 1장', async () => {
    const o = await realDryRun({ loggedIn: true, amend: { what: 'returned', values: { supply: 2_800_000, tax: 280_000 } } });
    assert.equal(o.end?.status, 'success', show(o));
    assert.deepEqual(amends(o).map((i) => i.totaAmtStr), ['-550,000']);
  });

  it('당초 작성일이 오래돼도(두 번 발급은 당초 작성일로 쓴다) 목록을 발급일자로 찾아 확정한다', async () => {
    let rows: Array<{ state: string }> = [];
    const o = await realDryRun({ loggedIn: true, amend: { what: 'duplicate', original: { wrtDt: '2026-10-02' } }, afterRun: (db) => (rows = new AmendRepo(db).all() as never) });
    assert.equal(o.end?.status, 'success', show(o));
    assert.deepEqual(amends(o).map((i) => [i.totaAmtStr, i.wrtDt]), [['-3,630,000', '2026-10-02']]);
    assert.deepEqual(rows.map((r) => r.state), ['committed']);
  });

  for (const [what, email] of [['당초 계산서와 다르면', 'new@asangsa.example'], ['없으면', null]] as const) {
    it(`거래처 이메일이 ${what} 앱에 저장된 이메일로 발급한다(거래 취소)`, async () => {
      const o = await realDryRun({ loggedIn: true, email, amend: { what: 'deal_cancelled' } });
      assert.equal(o.end?.status, 'success', show(o));
      assert.deepEqual(amends(o).map((i) => i.dmnrEmail), [email ?? '']);
    });

    it(`거래처 이메일이 ${what} 앱에 저장된 이메일로 발급한다(잘못 적음)`, async () => {
      const two = await realDryRun({ loggedIn: true, email, amend: { what: 'wrong_entry', values: { supply: 3_000_000, tax: 300_000 } } });
      assert.equal(two.end?.status, 'success', show(two));
      assert.deepEqual(amends(two).map((i) => i.dmnrEmail), [email ?? '', email ?? ''], '취소 장과 새 장을 같은 이메일로 보낸다');
    });
  }

  it('잘못 적음에서 새 장의 이메일이 미리보기에 다르게 나오면 멈추고 게이트, 커밋 요청이 없다', async () => {
    const o = await realDryRun({ loggedIn: true, email: 'new@asangsa.example', amend: { what: 'wrong_entry', values: { supply: 3_000_000, tax: 300_000 } }, patchIssue: (f) => void (f.playbook.steps = f.playbook.steps.filter((s) => s.id !== 's70d')) });
    assert.deepEqual([o.end?.code, o.gate, commits(o)], ['assert.input_mismatch', false, []], show(o));
  });

  it('홈택스 작성 화면의 당초 공급받는자 번호가 장부와 다르면 멈추고 게이트, 커밋 요청이 없다', async () => {
    const o = await realDryRun({ loggedIn: true, amend: { what: 'returned', values: { supply: 2_800_000, tax: 280_000 }, original: { dmnrTxprDscmNo: '214-86-51234' } } });
    assert.deepEqual([o.end?.status, o.end?.code, o.gate], ['failed', 'assert.original_mismatch', false], show(o));
    assert.deepEqual(commits(o), []);
  });
});
