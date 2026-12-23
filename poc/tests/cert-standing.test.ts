import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PriorRow, RowState } from '@sax/engine/core';
import { certStanding, type OwnApplication } from '../packages/engine/src/run/cert-standing.ts';

const NOW = Date.parse('2026-12-22T14:00:00+09:00');
const at = (hm: string, day = '2026-12-22') => `${day} ${hm}:00`;
const row = (ref: string, receivedAt: string, state: RowState, named = true): PriorRow => ({ ref, named, receivedAt, state, row: {} });
const ms = (kst: string) => Date.parse(`${kst.replace(' ', 'T')}+09:00`);
const own = (sent: string, o: Partial<OwnApplication> = {}): OwnApplication => ({ ref: null, sentAt: ms(sent), timed: true, baselineRefs: [], same: true, ...o });
const look = (rows: PriorRow[], mine: OwnApplication[] = [], o: { more?: boolean; onlyCheck?: boolean; now?: string; asked?: string; others?: string[]; byYear?: boolean; byHand?: OwnApplication[] } = {}) => {
  const now = o.now ? ms(o.now) : NOW;
  const r = certStanding({ rows, own: mine, byHand: o.byHand ?? [], now, askedAt: o.asked ? ms(o.asked) : now, more: o.more ?? false, onlyCheck: o.onlyCheck ?? false, others: new Set(o.others), byYear: o.byYear ?? false });
  return r.t === 'found' ? `found ${r.row.ref}` : r.t;
};

describe('신청 전 목록에서 앞서 낸 같은 신청 고르기(ADR-104)', () => {
  it('처리 중이면 누가 언제 냈든 그 신청을 본다', () => {
    assert.equal(look([row('1', at('09:00', '2026-12-18'), 'processing')]), 'found 1');
    assert.equal(look([row('2', at('13:00'), 'refused'), row('1', at('09:00'), 'processing')]), 'found 2');
    assert.equal(look([row('2', at('13:00'), 'spent'), row('1', at('09:00'), 'processing')]), 'found 1');
  });

  it('거절은 오늘 것만, 그 뒤에 처리된 같은 신청이 없을 때 본다', () => {
    assert.equal(look([row('1', at('09:00'), 'refused')]), 'found 1');
    assert.equal(look([row('1', at('23:00', '2026-12-21'), 'refused')]), 'none');
    assert.equal(look([row('2', at('10:00'), 'spent'), row('1', at('09:00'), 'refused')]), 'none');
  });

  it('받을 수 있는 증명은 이 PC가 같은 내용으로 낸 것만 받는다', () => {
    const rows = [row('1', at('09:00'), 'done')];
    assert.equal(look(rows), 'none');
    assert.equal(look(rows, [own(at('09:00'), { ref: '1' })]), 'found 1');
    assert.equal(look(rows, [own(at('09:00'), { ref: '1', same: false })]), 'none');
    assert.equal(look([row('1', at('09:00'), 'refused')], [own(at('09:00'), { ref: '1', same: false })]), 'none');
    assert.equal(look([row('1', at('09:00'), 'spent')], [own(at('09:00'), { ref: '1' })]), 'none');
  });

  it('결과를 못 본 신청은 신청 전 목록에 없던, 그때 접수된 행이 하나뿐이면 그 행이다', () => {
    const mine = own(at('09:00'), { baselineRefs: ['1'] });
    const r = certStanding({ rows: [row('2', at('09:01'), 'done'), row('1', at('08:58'), 'done')], own: [mine], byHand: [], now: NOW, askedAt: NOW, more: false, onlyCheck: false, others: new Set(), byYear: false });
    assert.equal(r.t, 'found');
    assert.deepEqual(r.tied, [{ own: mine, ref: '2' }]);
    assert.equal(look([row('2', at('09:01'), 'done')], [own(at('12:00'))]), 'none', '그때 접수된 행이 없으면 접수되지 않은 신청이다');
  });

  it('오늘 낸 같은 신청을 목록에서 가려내지 못하면 새로 신청하지 않는다', () => {
    const lost = [own(at('09:00'))];
    assert.equal(look([row('3', at('09:01'), 'done'), row('2', at('09:00'), 'done')], lost), 'unseen', '맞는 행이 둘');
    assert.equal(look([row('2', at('09:00'), 'done', false)], lost), 'unseen', '그때 접수된 행의 서류 이름을 알아보지 못함');
    assert.equal(look([row('2', '2026-12-22', 'done', false)], lost), 'unseen', '목록에 시각이 없음');
    assert.equal(look([], [own(at('09:00'), { ref: '7' })]), 'unseen', '접수된 신청이 목록에 없음');
    assert.equal(look([], [own('2026-12-22 13:59:30')]), 'unseen', '방금 누른 신청은 아직 목록에 없을 수 있다');
    assert.equal(look([row('9', at('12:00'), 'spent')], lost, { more: true }), 'unseen', '읽은 화면 뒤로 밀림');
    assert.equal(look([row('9', at('08:00'), 'spent', false)], lost, { more: true }), 'none');
    assert.equal(look([], [own(at('09:00', '2026-12-21'))]), 'none', '어제 낸 것은 막지 않는다');
  });

  it('none은 오늘 낸 같은 신청 가운데 목록 어디에도 없는 것을 함께 준다(다른 내용·어제 신청은 빼고)', () => {
    const lost = own(at('09:00'));
    const r = certStanding({ rows: [row('9', at('12:00'), 'spent')], own: [lost, own(at('09:30'), { same: false }), own(at('09:00', '2026-12-21'))], now: NOW, askedAt: NOW, byHand: [], more: false, onlyCheck: false, others: new Set(), byYear: false });
    assert.ok(r.t === 'none');
    assert.deepEqual(r.lost, [lost]);
  });

  it('접수번호를 아는 신청은 목록이 서류 이름을 다르게 적어도 찾는다', () => {
    assert.equal(look([row('1', at('09:00'), 'done', false)], [own(at('09:00'), { ref: '1' })]), 'found 1');
    assert.equal(look([row('1', at('09:00'), 'processing', false)]), 'none', '다른 서류의 처리 중 신청은 보지 않는다');
  });

  it('낸 때의 포털 시각을 모르면 내기 전 목록에 없던 행으로 짝짓고, 그런 행이 있는 한 접수되지 않은 신청으로 보지 않는다', () => {
    const mine = (o: Partial<OwnApplication> = {}) => [own(at('09:00'), { timed: false, baselineRefs: ['1'], ...o })];
    const before = row('1', at('08:30'), 'spent');
    assert.equal(look([row('2', at('09:12'), 'done'), before], mine()), 'found 2', 'PC 시계가 12분 느림');
    assert.equal(look([row('2', at('08:40'), 'done'), before], mine()), 'found 2', 'PC 시계가 20분 빠름');
    assert.equal(look([row('2', at('09:12'), 'spent', false), before], mine()), 'unseen', '서류 이름을 알아보지 못함');
    assert.equal(look([row('3', at('09:13'), 'done'), row('2', at('09:12'), 'done'), before], mine()), 'unseen', '맞는 행이 둘');
    assert.equal(look([before], mine()), 'none');
  });

  it('사장님이 오늘 앱에 맡긴 뒤 직접 낸 신청은 새로 신청하지 않고 그 행을 받는다', () => {
    const rows = [row('1', at('13:20'), 'done')];
    assert.equal(look(rows, [], { asked: at('13:10') }), 'found 1');
    assert.equal(look(rows, [], { asked: at('13:40') }), 'none', '맡기기 전에 받은 증명서');
    assert.equal(look([row('1', at('13:20'), 'spent')], [], { asked: at('13:10') }), 'none', '이미 받아 갔다');
    assert.equal(look([row('1', '2026-12-22', 'done')], [], { asked: at('13:10') }), 'found 1', '목록에 시각이 없음');
    assert.equal(look(rows, [own(at('13:20'), { ref: '1', same: false })], { asked: at('13:10') }), 'none', '이 PC가 다른 내용으로 낸 것');
    assert.equal(look([row('2', at('13:21'), 'done'), ...rows], [own(at('13:20'), { same: false })], { asked: at('13:10') }), 'unseen', '어느 행이 다른 내용으로 낸 것인지 모름');
  });

  it('원본을 열어 보니 부탁한 것과 달랐던 신청은 다시 고르지 않고, 남은 행에서 찾는다', () => {
    const rows = [row('2', at('13:21'), 'done'), row('1', at('13:20'), 'done')];
    const asked = { asked: at('13:10') };
    assert.equal(look(rows, [], asked), 'found 2');
    assert.equal(look(rows, [], { ...asked, others: ['2'] }), 'found 1');
    assert.equal(look(rows, [], { ...asked, others: ['1', '2'] }), 'none');
    assert.equal(look(rows, [own(at('13:20'), { ref: '1' })], { ...asked, others: ['1', '2'] }), 'none', '접수 시각으로만 짝지은 행이 다른 서류였다');
  });

  it('사장님이 직접 냈다고 한 신청은 목록에 늦게 오를 수 있어, 기다려 다 읽은 목록에 없을 때만 새로 신청한다', () => {
    const said = (sent: string, o: Partial<OwnApplication> = {}) => ({ asked: at('13:10'), byHand: [own(sent, { timed: false, baselineRefs: ['1'], ...o })] });
    const before = row('1', at('13:12'), 'spent');
    assert.equal(look([before], [], said('2026-12-22 13:59:30')), 'unseen', '방금 냈다고 했다');
    assert.equal(look([before], [], said(at('13:50'))), 'none');
    assert.equal(look([row('9', at('13:55'), 'spent', false), before], [], said(at('13:50'))), 'none', '다른 서류를 낸 것');
    assert.equal(look([row('9', at('13:20'), 'spent', false)], [], { ...said(at('13:50')), more: true }), 'unseen', '부탁한 때까지 읽지 못함');
    assert.equal(look([row('9', at('13:00'), 'spent', false)], [], { ...said(at('13:50')), more: true }), 'none');
    assert.equal(look([row('2', at('13:30'), 'done'), before], [], said('2026-12-22 13:59:30')), 'found 2');
    assert.equal(look([row('2', at('13:30'), 'done'), before], [], { ...said('2026-12-22 13:59:30'), others: ['2'] }), 'none', '열어 보니 다른 해의 것');
    assert.equal(look([row('2', at('13:30'), 'spent'), before], [], said('2026-12-22 13:59:30')), 'none', '창에서 이미 받아 갔다');
    assert.equal(look([], [], said(at('13:50', '2026-12-21'))), 'none', '어제 것은 막지 않는다');
    assert.equal(look([before], [own(at('13:12'), { ref: '7' })], said(at('13:50'))), 'unseen', '이 PC가 낸 것도 보이지 않는다');
  });

  it('연도나 기간을 고르는 증명서는 이 PC가 내지 않은 거절을 부탁한 해의 거절로 보지 않는다', () => {
    const rows = [row('1', at('13:20'), 'refused')];
    const asked = { asked: at('13:10') };
    assert.equal(look(rows, [], asked), 'found 1');
    assert.equal(look(rows, [], { ...asked, byYear: true }), 'none');
    assert.equal(look(rows, [own(at('13:20'), { ref: '1' })], { ...asked, byYear: true }), 'found 1');
    assert.equal(look([row('1', at('13:20'), 'processing')], [], { ...asked, byYear: true }), 'found 1', '처리가 끝나기 전에 또 신청하지 않는다');
  });

  it('이 PC가 같은 내용으로 낸 신청이 누가 냈는지 모르는 더 새 행보다 먼저다', () => {
    const mine = [own(at('13:12'), { ref: '1' })];
    const asked = { asked: at('13:10') };
    for (const newer of ['done', 'spent', 'closed', 'refused', 'processing'] as const) {
      assert.equal(look([row('2', at('13:20'), newer), row('1', at('13:12'), 'done')], mine, asked), 'found 1', newer);
      assert.equal(look([row('2', at('13:20'), newer), row('1', at('13:12'), 'processing')], mine, asked), 'found 1', newer);
    }
    assert.equal(look([row('2', at('13:20'), 'done'), row('1', at('13:12'), 'spent')], mine, asked), 'found 2', '우리 것은 이미 받아 갔다');
    assert.equal(look([row('2', at('13:20'), 'done'), row('1', at('13:12'), 'refused')], mine, asked), 'found 2', '거절된 뒤 사장님이 다시 냈다');
    assert.equal(look([row('2', at('13:20'), 'done')], mine, asked), 'unseen', '접수된 우리 신청이 목록에 없으면 다른 행을 대신 받지 않는다');
  });

  it('자정을 막 넘겨도 조금 전에 낸 신청은 오늘 것이다', () => {
    const late = at('23:58', '2026-12-22');
    const o = { now: at('00:03', '2026-12-23') };
    assert.equal(look([row('1', late, 'done')], [own(late, { ref: '1' })], o), 'found 1');
    assert.equal(look([row('1', late, 'refused')], [], o), 'found 1');
    assert.equal(look([], [own(late, { ref: '1' })], o), 'unseen');
    assert.equal(look([row('1', late, 'done')], [own(late, { ref: '1' })], { now: at('09:00', '2026-12-23') }), 'none');
  });

  it('onlyCheck: 목록에 남은 며칠 전 신청도 받는다', () => {
    const rows = [row('1', at('09:00', '2026-12-20'), 'done')];
    const mine = [own(at('09:00', '2026-12-20'), { ref: '1' })];
    assert.equal(look(rows, mine), 'none');
    assert.equal(look(rows, mine, { onlyCheck: true }), 'found 1');
  });
});
