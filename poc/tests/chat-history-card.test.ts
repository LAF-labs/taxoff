import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { ChatLogRepo, openDatabase } from '@sax/db';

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
    assert.throws(() => log.append('app', 'x', 4, { status: 'done' }), /bad_chat_card/);
  });
});
