import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { BundleExportRepo, CardRepo, daemonProfileInputs, DaemonSettingsRepo, openDatabase, ProfileRepo, RunRepo, syntheticBizNo, type Db } from '@sax/db';

let dir: string;
let db: Db;
let profileId: string;
before(() => {
  dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-sched-'));
  db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
  profileId = new ProfileRepo(db).upsert({ kind: 'business', displayName: '가게', bizNo: syntheticBizNo(5), corpNo: null, repName: null, bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
});
after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('데몬 스냅숏의 db 몫(daemonProfileInputs)', () => {
  it('설정(기본 알림 날 5일)·보낸 꾸러미 달(급여 기록 제외)·카드 최신화 한국 날짜', () => {
    const empty = daemonProfileInputs(db, profileId);
    assert.deepEqual(empty.settings, { reminderDay: 5, halfYearWithholding: false });
    assert.deepEqual(empty.bundleSentPeriods, []);
    assert.equal(empty.cardFetchedOn, null);

    const st = new DaemonSettingsRepo(db);
    assert.deepEqual(st.set(profileId, { reminderDay: 10, halfYearWithholding: true }), { reminderDay: 10, halfYearWithholding: true });
    assert.deepEqual(st.set(profileId, { reminderDay: null }), { reminderDay: 5, halfYearWithholding: true }, 'null은 기본값으로');
    assert.throws(() => st.set(profileId, { reminderDay: 29 }), /bad_reminder_day/);
    db.prepare("INSERT INTO settings (key, value_json) VALUES (?, '\"x\"') ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json").run(`profile.${profileId}.bundle.reminderDay`);
    assert.equal(st.get(profileId).reminderDay, 5, '깨진 값은 기본값');
    st.set(profileId, { reminderDay: 10 });

    const ex = new BundleExportRepo(db);
    const rec = (period: string) => ex.record({ profileId, period, sha256: 'c'.repeat(64), path: `/x/${period}.xlsx` }, '2026-11-01T00:00:00Z');
    const sep = rec('2026-09');
    rec('2026-10');
    const pay = rec('payroll:2026-01..2026-10');
    ex.markSent(sep.id);
    ex.markSent(pay.id);
    const run = randomUUID();
    new RunRepo(db).create({ id: run, playbookId: 'card.fetch', playbookVersion: '1.0.0', packageDigest: 'a'.repeat(64), profileId, trigger: 'local', inputsHash: 'b'.repeat(64) });
    new CardRepo(db).replaceRange({ runId: run, profileId, rangeFrom: '2026-10-01', rangeTo: '2026-10-31', completedAt: '2026-10-31T16:30:00Z' }, []);

    const got = daemonProfileInputs(db, profileId);
    assert.deepEqual(got.bundleSentPeriods, ['2026-09'], '보낸 달만, 급여 기록 내보내기는 빼고');
    assert.equal(got.cardFetchedOn, '2026-11-01', 'UTC 16:30 = 한국 다음 날');
    assert.deepEqual(got.settings, { reminderDay: 10, halfYearWithholding: true });
  });
});
