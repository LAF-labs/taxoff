import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { after, describe, it } from 'node:test';
import { ChatLogRepo, openDatabase } from '@sax/db';
import { chatCardOf, interpret, type Counterparty } from '../apps/desktop/src/shell-model.ts';
import { ShellRuns } from '../apps/desktop/src/shell-runs.ts';
import { FakeEl, shownText, type FakeNode } from './fake-dom.ts';

const V = await import('../apps/desktop/static/shell/shell-views.js');
const CPS: Counterparty[] = [{ id: 'cp-c', name: 'C테크', bizNo: '4182577343', rep: '최다라', email: 'billing@ctech.example', item: '교육 용역', status: '계속사업자', checkedOn: '', lastIssuedOn: null }];
class FakeHost extends EventEmitter {
  async control(): Promise<unknown> {
    return {};
  }
  async rpc(): Promise<unknown> {
    return {};
  }
}
const tick = () => new Promise((r) => setTimeout(r, 20));
const act = new Proxy({} as Record<string, unknown>, { get: () => () => {} });

describe('대화 기록에 끝난 발급 카드를 남긴다(ADR-075 결정 2, 2026-12-15)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sax-chat-card-'));
  const db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
  after(() => (db.close(), fs.rmSync(dir, { recursive: true, force: true })));
  const log = new ChatLogRepo(db);

  it('다시 켠 뒤 읽으면 글 사이 제자리에 카드가 돌아오고, 카드에 없는 값은 남기지 않는다', () => {
    log.append('me', '일호유통에 11만원 끊어줘', 1);
    log.append('app', '일호유통 세금계산서 발급 완료', 2, { id: 'r1', status: 'done', total: 110000, cert: null, amend: null, counterparty: { name: '일호유통', bizNo: '1234567890' }, email: { value: 'a@b.c' } });
    log.append('app', '사업자등록증명 중지함', 3, { id: 'r2', status: 'stopped', total: null, cert: { name: '사업자등록증명', portal: 'hometax' }, amend: null, counterparty: { name: '' } });
    const { items } = log.page(null, 40);
    assert.deepEqual(items.map((i) => [i.side, i.text, i.card?.id ?? null]), [['me', '일호유통에 11만원 끊어줘', null], ['app', '일호유통 세금계산서 발급 완료', 'r1'], ['app', '사업자등록증명 중지함', 'r2']]);
    assert.equal('card' in items[0]!, false);
    assert.deepEqual(items[1]!.card, { id: 'r1', status: 'done', total: 110000, cert: null, amend: null, counterparty: { name: '일호유통' } });
    assert.deepEqual(items[2]!.card?.cert, { name: '사업자등록증명', portal: 'hometax' });
  });

  it('끝나지 않은 카드나 id 없는 카드는 받지 않는다', () => {
    assert.throws(() => log.append('app', 'x', 4, { id: 'r3', status: 'waiting' }), /bad_chat_card/);
    assert.throws(() => log.append('app', 'x', 4, { id: 'r3', status: 'attention' }), /bad_chat_card/);
    assert.throws(() => log.append('app', 'x', 4, { status: 'done' }), /bad_chat_card/);
  });

  it('발급하지 못한 카드와 홈택스가 거절한 증명서도 한 줄로 돌아온다', () => {
    log.append('app', 'C테크 세금계산서 발급 안 됨', 5, { id: 'r5', status: 'failed', total: 440000, cert: null, amend: null, counterparty: { name: 'C테크' } });
    log.append('app', '납세증명서 홈택스에서 발급할 수 없대요', 6, { id: 'r6', status: 'refused', total: null, cert: { name: '납세증명서', portal: 'hometax' }, amend: null, counterparty: { name: '' } });
    const at = new Date(2026, 11, 28, 14, 2).getTime();
    const drawn = log.page(null, 2).items.map((i) => V.historyCard(i.card, at, act) as FakeEl);
    const lines = drawn.map((n) => shownText(n).join(' '));
    const svg = (n: FakeNode): FakeEl | undefined => (n instanceof FakeEl ? (n.tagName === 'svg' ? n : n.children.map(svg).find(Boolean)) : undefined);
    const mark = (n: FakeEl): string => JSON.stringify(svg(n)!.children.map((c) => (c as FakeEl).attrs));
    const stopped = V.historyCard({ id: 'r2', status: 'stopped', total: null, cert: null, amend: null, counterparty: { name: 'C테크' } }, at, act) as FakeEl;
    assert.deepEqual(drawn.map(mark), [mark(stopped), mark(stopped)], '중지한 줄과 같은 표시');
    assert.match(lines[0]!, /C테크.*발급 안 됨, .*2:02/);
    assert.doesNotMatch(lines[0]!, /440,000|자세히/);
    assert.match(lines[1]!, /납세증명서.*홈택스에서 발급할 수 없대요, .*2:02/);
    assert.doesNotMatch(lines[1]!, /열기/);
  });
});

describe('끝난 카드가 대화 기록에 남기는 한 줄', () => {
  async function ended(e: Record<string, unknown>) {
    const host = new FakeHost();
    const runs = new ShellRuns(host, { counterparties: () => CPS, auth: () => '공동인증서' });
    const d = interpret('C테크에 40만원 세금계산서', null, 'business', runs);
    assert.ok(d.kind === 'draft');
    await runs.prepare(d.run.id);
    host.emit('run', { runId: d.run.id, type: 'end', ...e });
    await tick();
    return { runs, id: d.run.id, kept: () => chatCardOf(runs.get(d.run.id)!) };
  }

  it('아무것도 발급하지 않고 끝난 건은 발급 안 됨으로 남긴다', async () => {
    const { kept, id } = await ended({ status: 'failed', code: 'counterpart.bizno_rejected' });
    assert.deepEqual(kept(), { text: 'C테크 세금계산서 발급 안 됨', card: { id, status: 'failed', total: 440_000, cert: null, amend: null, counterparty: { name: 'C테크' } } });
  });

  it('발급됐는지 모르는 건은 남기지 않는다. 다시 켜면 앱이 확인 중 카드로 되살린다', async () => {
    assert.equal((await ended({ status: 'in_doubt', code: 'verify.unknown' })).kept(), null);
  });

  it('앱이 스스로 이어 가는 건은 남기지 않는다. 새 카드가 제 끝을 남긴다', async () => {
    const retried = await ended({ status: 'failed', code: 'step.timeout' });
    assert.equal(retried.kept(), null);
    assert.equal((await ended({ status: 'failed', code: 'portal.maintenance', maintenanceUntil: new Date(Date.now() + 3_600_000).toISOString() })).kept(), null);
    assert.equal((await ended({ status: 'failed', code: 'portal.maintenance' })).kept()?.card.status, 'failed', '끝나는 때를 모르는 점검은 다시 켜도 스스로 잇지 않아 한 줄로 남긴다');
  });

  it('완료와 중지는 전과 같다', async () => {
    assert.equal((await ended({ status: 'success', approvalNo: '20261228-41000012-00000125' })).kept()?.text, 'C테크 세금계산서 발급 완료');
    assert.equal((await ended({ status: 'stopped', code: 'run.stopped' })).kept()?.text, 'C테크 세금계산서 중지함');
  });

  it('홈택스가 거절한 증명서는 카드의 말 그대로, 받지 못한 증명서는 남기지 않는다', async () => {
    const cert = async (e: Record<string, unknown>) => {
      const host = new FakeHost();
      const runs = new ShellRuns(host, { counterparties: () => CPS, auth: () => '공동인증서' });
      const id = runs.createCertDraft('H-09', { purpose: '대출', submitTo: '금융기관' }).id;
      await runs.prepare(id);
      host.emit('run', { runId: id, type: 'end', ...e });
      return chatCardOf(runs.get(id)!);
    };
    const refused = await cert({ status: 'failed', code: 'cert.not_issued', approvalNo: '1' });
    assert.deepEqual([refused?.card.status, refused?.text.replace(/^\S+ /, '')], ['refused', '홈택스에서 발급할 수 없대요']);
    assert.equal(await cert({ status: 'in_doubt', code: 'verify.unknown' }), null);
  });
});
