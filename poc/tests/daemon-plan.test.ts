import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MissingReport } from '@sax/bundle';
import {
  assertSafePayload,
  bundlePeriod,
  notificationText,
  planNotifications,
  toRelayMessage,
  UnsafePayloadError,
  type ProfileSnapshot,
} from '@sax/daemon';

const P = 'prof-1';
const missing = (o: Partial<MissingReport> = {}): MissingReport => ({
  month: '2026-10',
  emptyItems: [],
  payroll: null,
  cardWithoutEvidence: [],
  memosNeedCheck: 0,
  cardSlipEnough: false,
  invoiceSumGaps: [],
  ...o,
});
const snap = (o: Partial<ProfileSnapshot> = {}): ProfileSnapshot => ({
  profileId: P,
  settings: { reminderDay: 5, halfYearWithholding: false },
  bundleSentPeriods: [],
  missing: null,
  cardFetchedOn: '2026-11-02',
  ...o,
});
const ids = (s: ProfileSnapshot, today: string) => planNotifications(s, today).notifications.map((n) => n.notification.id);

describe('월초 세무사 꾸러미 준비됨(bundle.reminderDay)', () => {
  it('알림 날 전에는 없고, 그날부터 그 달 말까지 지난달 꾸러미를 알린다', () => {
    assert.equal(bundlePeriod('2026-11-04', 5, false), null);
    assert.deepEqual(bundlePeriod('2026-11-05', 5, false), { period: '2026-10', remindOn: '2026-11-05', until: '2026-11-30' });
    assert.deepEqual(bundlePeriod('2026-11-30', 5, false)?.period, '2026-10');
    assert.equal(bundlePeriod('2026-12-04', 5, false), null);
  });
  it('반기납부(payroll.halfYearWithholding)면 1·7월에만', () => {
    assert.equal(bundlePeriod('2026-11-05', 5, true), null);
    assert.deepEqual(bundlePeriod('2027-01-05', 5, true)?.period, '2026-12');
    assert.deepEqual(bundlePeriod('2027-07-05', 5, true)?.period, '2027-06');
    const n = planNotifications(snap({ settings: { reminderDay: 5, halfYearWithholding: true }, cardFetchedOn: '2027-01-02' }), '2027-01-05').notifications[0]!.notification;
    assert.equal(n.kind, 'bundle.ready');
    assert.deepEqual(notificationText(n).body, '12월까지 반기 꾸러미, 미리보고 보내기');
  });
  it('reminderDay가 그 달 날 수를 넘으면 말일', () => {
    assert.deepEqual(bundlePeriod('2027-02-28', 31, false)?.remindOn, '2027-02-28');
  });
  it('꾸러미가 다 모였다고 말하지 않고 미리보기로 부른다, 보낸 꾸러미는 다시 알리지 않는다', () => {
    const n = planNotifications(snap(), '2026-11-05').notifications.find((x) => x.notification.kind === 'bundle.ready')!.notification;
    assert.deepEqual(n.payload, { month: '2026-10', halfYear: false });
    assert.equal(notificationText(n).body, '10월 꾸러미, 미리보고 보내기');
    assert.deepEqual(ids(snap({ bundleSentPeriods: ['2026-10'] }), '2026-11-05').filter((i) => i.startsWith('bundle.')), []);
  });
  it('다른 달의 missingReport는 쓰지 않는다', () => {
    const m = missing({ month: '2026-09', payroll: { state: 'draft', revision: 1, employeesWithoutLine: [] } });
    assert.ok(!ids(snap({ missing: m }), '2026-11-05').some((i) => i.startsWith('payroll.')));
  });
});

describe('확인 안 한 급여·카드 최신화', () => {
  it('missingReport.payroll이 있으면 확인 안 한 급여(직원 이름은 빼고 수만)', () => {
    const m = missing({ payroll: { state: 'draft', revision: 1, employeesWithoutLine: [{ id: 'e1', name: '홍길동' }] } });
    const n = planNotifications(snap({ missing: m }), '2026-11-05').notifications.find((x) => x.notification.kind === 'payroll.unconfirmed')!.notification;
    assert.deepEqual(n.payload, { month: '2026-10', state: 'draft', employeesWithoutLine: 1 });
    assert.ok(!JSON.stringify(n).includes('홍길동'));
    assert.equal(notificationText(n).body, '10월 급여대장을 아직 확인하지 않았어요');
  });
  it('급여 확인이 끝났으면(payroll null) 알리지 않는다', () => {
    assert.ok(!ids(snap({ missing: missing() }), '2026-11-05').some((i) => i.startsWith('payroll.')));
  });
  it('카드: 이번 달 1일 이후 최신화했으면 없음, 전이면 "n일 전 최신화", 한 번도 안 했으면 null. 자동 조회 없음', () => {
    assert.ok(!ids(snap({ cardFetchedOn: '2026-11-01' }), '2026-11-05').some((i) => i.startsWith('card.')));
    const n = planNotifications(snap({ cardFetchedOn: '2026-10-20' }), '2026-11-05').notifications.find((x) => x.notification.kind === 'card.stale')!.notification;
    assert.deepEqual(n.payload, { daysSinceFetch: 16 });
    assert.equal(notificationText(n).body, '16일 전 최신화, [최신화]를 눌러 주세요');
    assert.deepEqual(n.target, { to: 'view', view: 'card' });
    const never = planNotifications(snap({ cardFetchedOn: null }), '2026-11-05').notifications.find((x) => x.notification.kind === 'card.stale')!.notification;
    assert.deepEqual(never.payload, { daysSinceFetch: null });
  });
  it('알림 날이 아니면 꾸러미·급여·카드 알림이 없다', () => {
    assert.deepEqual(ids(snap({ cardFetchedOn: null, missing: missing({ payroll: { state: 'none', revision: null, employeesWithoutLine: [] } }) }), '2026-11-04'), []);
  });
  it('순서: 꾸러미 → 급여 → 카드', () => {
    const s = snap({ cardFetchedOn: null, missing: missing({ payroll: { state: 'none', revision: null, employeesWithoutLine: [] } }) });
    assert.deepEqual(
      planNotifications({ ...s, settings: { reminderDay: 5, halfYearWithholding: false } }, '2026-11-05').notifications.map((n) => n.notification.kind),
      ['bundle.ready', 'payroll.unconfirmed', 'card.stale'],
    );
  });
});

describe('payload 안전과 폰 릴레이 제안(P-07)', () => {
  it('금액(큰 수)·소수·사업자번호·이름·객체는 payload에 못 들어간다', () => {
    assert.throws(() => assertSafePayload({ amount: 1_250_000 }), UnsafePayloadError);
    assert.throws(() => assertSafePayload({ n: 1.5 }), UnsafePayloadError);
    assert.throws(() => assertSafePayload({ bizNo: '123-45-67890' }), UnsafePayloadError);
    assert.throws(() => assertSafePayload({ name: '홍길동' }), UnsafePayloadError);
    assert.throws(() => assertSafePayload({ o: { a: 1 } }), UnsafePayloadError);
    assert.doesNotThrow(() => assertSafePayload({ month: '2026-10', docType: 'sme_cert', daysLeft: 7, estimated: true, daysSinceFetch: null, state: 'draft' }));
  });
  it('계획의 모든 payload가 안전 검사를 통과한다(여러 상황)', () => {
    const s = snap({ cardFetchedOn: null, missing: missing({ payroll: { state: 'confirmed', revision: 2, employeesWithoutLine: [{ id: 'e', name: '김' }] } }) });
    for (const day of ['2026-11-05', '2026-11-23', '2026-11-29']) for (const p of planNotifications(s, day).notifications) assertSafePayload(p.notification.payload as unknown as Record<string, unknown>);
  });
  it('릴레이 메시지는 profileId 없이 종류·문구 키·기준일·payload만', () => {
    const n = planNotifications(snap({ cardFetchedOn: null }), '2026-11-23').notifications[0]!.notification;
    const m = toRelayMessage(n);
    assert.deepEqual(Object.keys(m).sort(), ['dueOn', 'kind', 'payload', 't', 'title', 'v']);
    assert.equal(m.t, 'daemon.notify');
    assert.ok(!JSON.stringify(m).includes(P));
  });
  it('잘못된 오늘 날짜는 거부한다', () => {
    assert.throws(() => planNotifications(snap(), '2026-13-01'), /invalid_today/);
  });
});
