import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { ColumnCipher, openDatabase, ProfileRepo, RunRepo, syntheticBizNo } from '@sax/db';
import { issuedParties, playbookList, RUN_HISTORY_MAX, runHistory, type RunHistoryRow } from '@sax/engine';
import { pastDoc, pastDocs, pastRun, pastRuns, readPastDocs, readPastRuns } from '../apps/desktop/src/run-history.ts';

const UNSURE = '홈택스 자료를 받으면 앱이 알아서 정리해요. 정리될 때까지 다시 발급하지 마세요.';
const BEFORE_GATE = '승인 전에 앱이 꺼져 멈췄어요. 아무것도 발급하지 않았어요.';

const row = (o: Partial<RunHistoryRow> = {}): RunHistoryRow => ({
  runId: 'r1',
  playbookId: 'hometax.invoice.issue',
  status: 'success',
  code: null,
  startedAt: '2026-11-11T15:30:00.000Z',
  finishedAt: '2026-11-11T15:32:00.000Z',
  ledger: 'committed',
  approvalNo: '20261112-41000012-00000123',
  mailConfirmed: true,
  documentId: 'doc-1',
  gated: true,
  counterpartyId: 'cp-a',
  counterpartyName: 'A상사',
  supply: 1_000_000,
  tax: 100_000,
  ...o,
});

describe('지난 실행 판정 표(원장 먼저)', () => {
  it('원장 committed → 발급 완료, 승인번호·PDF·합계, KST 날짜·시각', () => {
    assert.deepEqual(pastRun(row()), {
      runId: 'r1', kind: 'issued', who: 'A상사', supply: 1_000_000, tax: 100_000, total: 1_100_000,
      day: '2026-11-12', time: '00:30', approvalNo: '20261112-41000012-00000123', documentId: 'doc-1', mail: 'sent', note: null,
    });
  });

  it('원장 in_doubt(그리고 기동 뒤엔 나오지 않을 armed·dispatched·observed_manual) → 확인 필요 문구, 승인번호·PDF 없음', () => {
    for (const ledger of ['in_doubt', 'armed', 'dispatched', 'observed_manual', 'some_new_state']) {
      const p = pastRun(row({ ledger, status: 'in_doubt', approvalNo: 'x', documentId: 'y' }));
      assert.deepEqual({ kind: p.kind, note: p.note, approvalNo: p.approvalNo, documentId: p.documentId }, { kind: 'unsure', note: UNSURE, approvalNo: null, documentId: null }, ledger);
    }
  });

  it('원장 not_committed → 발급 안 됨', () => {
    const p = pastRun(row({ ledger: 'not_committed', status: 'failed', code: 'pre_dispatch_mismatch', approvalNo: null, documentId: null }));
    assert.equal(p.kind, 'not_issued');
    assert.match(p.note!, /아무것도 발급되지 않았어요/);
  });

  it('창만 맡겼고 발급되지 않은 것을 확인한 건 → 원장이 없을 때처럼 멈춘 까닭을 보이고, 더 확인할 것이 없다', () => {
    const p = pastRun(row({ ledger: 'not_committed', onlyWindow: true, status: 'interrupted', gated: false, approvalNo: null, documentId: null }));
    assert.deepEqual([p.kind, p.note, p.closed], ['not_issued', '앱이 꺼져 멈췄어요. 아무것도 발급하지 않았어요.', true]);
    assert.equal(pastRun(row({ ledger: null, status: 'interrupted', gated: false })).closed, undefined);
  });

  it('원장 없음 + interrupted + 승인 카드까지 감 → 승인 전에 멈춤', () => {
    const p = pastRun(row({ ledger: null, status: 'interrupted', gated: true, approvalNo: null, documentId: null }));
    assert.deepEqual({ kind: p.kind, note: p.note }, { kind: 'stopped_before_gate', note: BEFORE_GATE });
  });

  it('원장 없음 + interrupted + 승인 카드 전 → 발급 안 됨, 앱이 꺼져 멈춤', () => {
    const p = pastRun(row({ ledger: null, status: 'interrupted', gated: false }));
    assert.equal(p.kind, 'not_issued');
    assert.match(p.note!, /앱이 꺼져 멈췄어요\. 아무것도 발급하지 않았어요/);
  });

  it('원장 없음 + 그 밖 → 발급 안 됨, 끝 코드는 사용자 문구로', () => {
    const p = pastRun(row({ ledger: null, status: 'stopped', code: 'gate.expired' }));
    assert.deepEqual({ kind: p.kind, note: p.note }, { kind: 'not_issued', note: '승인을 기다리다 시간이 지나 멈췄어요. 홈택스에는 아무것도 발급되지 않았어요.' });
  });

  it('모르는 끝 코드는 코드를 보이지 않고 일반 문구', () => {
    const p = pastRun(row({ ledger: null, status: 'failed', code: 'engine.brand_new_code' }));
    assert.equal(p.kind, 'not_issued');
    assert.ok(!p.note!.includes('engine.brand_new_code') && !p.note!.includes('brand_new'), p.note!);
    assert.match(p.note!, /아무것도 발급하지 않았어요/);
  });

  it('원장이 먼저: committed면 실행 상태가 interrupted·stopped여도 발급, in_doubt면 success여도 확인 필요', () => {
    assert.equal(pastRun(row({ status: 'interrupted', gated: true })).kind, 'issued');
    const stopped = pastRun(row({ status: 'stopped', code: 'run.stopped' }));
    assert.equal(stopped.kind, 'issued');
    assert.equal(stopped.note, null, '발급된 실행에 "아무것도 발급되지 않았어요"를 붙이지 않는다');
    assert.equal(pastRun(row({ ledger: 'in_doubt', status: 'success' })).kind, 'unsure');
  });

  it('발급 뒤 단계 코드(PDF 못 받음)는 발급 완료에 문구로 붙는다', () => {
    const p = pastRun(row({ status: 'completed_with_issues', code: 'save_pdf.failed', documentId: null }));
    assert.equal(p.kind, 'issued');
    assert.match(p.note!, /발급은 완료되었어요.*PDF는 받지 못했어요/);
  });

  it('입력 요약을 못 읽으면 거래처·금액은 비운다', () => {
    const p = pastRun(row({ counterpartyName: null, supply: null, tax: null }));
    assert.deepEqual({ who: p.who, total: p.total }, { who: null, total: null });
  });

  it('세금계산서 발급이 아닌 실행은 활동 기록에 넣지 않는다', () => {
    const out = pastRuns([row({ runId: 'a' }), row({ runId: 'b', playbookId: 'hometax.cert.taxpayment' }), row({ runId: 'c', ledger: null, status: 'interrupted' })]);
    assert.deepEqual(out.map((p) => [p.runId, p.kind]), [['a', 'issued'], ['c', 'stopped_before_gate']]);
  });
});

describe('지난 실행 읽기는 기동을 막지 않는다(이력 한 줄이 망가져도 앱이 열린다)', () => {
  it('started_at을 읽지 못하면 던지지 않고 시각만 비운다(화면은 "시각 모름")', () => {
    const p = pastRun(row({ startedAt: 'garbage' }));
    assert.equal(p.kind, 'issued');
    assert.equal(p.day, null);
    assert.equal(p.time, null);
    assert.equal(p.approvalNo, '20261112-41000012-00000123');
  });

  it('바꾸다 던지는 줄은 그 줄만 건너뛰고 나머지는 보인다', () => {
    const bad = row({ runId: 'bad', startedAt: Symbol('x') as unknown as string });
    const skipped: unknown[] = [];
    const out = pastRuns([row({ runId: 'a' }), bad, row({ runId: 'b' })], (id) => skipped.push(id));
    assert.deepEqual(out.map((p) => p.runId), ['a', 'b']);
    assert.deepEqual(skipped, ['bad']);
  });

  it('readPastRuns: 엔진 이력을 부르고 바꾼다. 거절·망가진 줄은 빈 목록·건너뛰기로 받고 던지지 않는다', async () => {
    const calls: Array<[string, unknown]> = [];
    const events: string[] = [];
    const log = (n: string) => events.push(n);
    const ok = await readPastRuns(async (m, p) => (calls.push([m, p]), [row({ runId: 'a' }), row({ runId: 'g', startedAt: 'garbage' }), row({ runId: 'x', startedAt: Symbol('x') as unknown as string })]), log);
    assert.deepEqual(calls, [['db.query.runs.history', { limit: 50, invoices: true }]]);
    assert.deepEqual(ok.map((p) => [p.runId, p.day]), [['a', '2026-11-12'], ['g', null]]);
    assert.deepEqual(events, ['main.past_row_skipped']);
    assert.deepEqual(await readPastRuns(async () => { throw new Error('db_not_ready'); }, log), []);
    assert.deepEqual(await readPastRuns(async () => null, log), []);
    assert.ok(events.includes('main.past_failed'));
  });

  it('기동(shell.bootstrap)의 past는 엔진 이력(readPastRuns + host.rpc)에서 온다. 시연 씨앗만 넘기면 재시작 뒤 활동 기록이 빈다', () => {
    const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../apps/desktop/src/shell-app.ts'), 'utf8');
    assert.match(src, /'shell\.bootstrap': async \(\) => \((?:[^\n]*?, )?(?:\w+\()?\{[\s\S]*?\bpast: await pastNow\(\),/);
    assert.match(src, /const pastNow = \(\): Promise<PastRun\[\]> => readPastRuns\(\(m, p\) => host\.rpc\(m, p\)/);
    assert.match(src, /\bpast: await pastNow\(\),\n\s+pastDocs: await pastDocsNow\(\),/, '지난 증명서도 같은 기동 묶음에 실려 간다');
    assert.match(src, /const pastDocsNow = \(\): Promise<PastDoc\[\]> => readPastDocs\(\(m, p\) => host\.rpc\(m, p\)/);
  });
});

const CERT = 'hometax.cert.biz_registration';
const cert = (o: Partial<RunHistoryRow> = {}): RunHistoryRow => row({ runId: 'c1', playbookId: CERT, approvalNo: null, mailConfirmed: null, counterpartyId: null, counterpartyName: null, supply: null, tax: null, ...o });

describe('지난 증명서 실행(앱을 다시 켠 뒤 활동 기록)', () => {
  it('이 실행이 넣은 서류가 문서함에 있으면 발급 완료, 서류 이름과 포털, KST 날짜와 시각', () => {
    assert.deepEqual(pastDoc(cert()), { runId: 'c1', kind: 'issued', name: '사업자등록증명', portal: 'hometax', day: '2026-11-12', time: '00:30', documentId: 'doc-1', note: null });
    assert.equal(pastDoc(cert({ ledger: 'in_doubt', status: 'in_doubt' }))!.kind, 'issued', '서류가 있으면 원장이 덜 닫혔어도 발급 완료');
  });

  it('포털이 거절했으면 발급 안 함이고 이유를 적는다', () => {
    const none = pastDoc(cert({ documentId: null, ledger: null, status: 'failed', code: 'cert.not_issued' }))!;
    assert.deepEqual([none.kind, none.note], ['not_issued', '홈택스에서 발급할 수 없대요.']);
    const personal = pastDoc(cert({ documentId: null, ledger: null, status: 'failed', code: 'portal.personal_login_required' }))!;
    assert.deepEqual([personal.kind, personal.note], ['not_issued', '홈택스에서 발급할 수 없대요. 개인사업자는 대표자 개인 인증서로 받아야 해요.']);
  });

  it('신청이 나갔는지 모르면 확인 필요, 나갔는데 이 실행에 달린 서류가 없으면 신청함(받고 지웠는지 못 받았는지는 가르지 않는다)', () => {
    for (const ledger of ['in_doubt', 'armed', 'dispatched', 'observed_manual', 'some_new_state']) {
      const p = pastDoc(cert({ documentId: null, ledger, status: 'in_doubt', code: 'in_doubt' }))!;
      assert.deepEqual([p.kind, p.note], ['unsure', '증명서를 받지 못했어요.'], ledger);
    }
    const applied = pastDoc(cert({ documentId: null, ledger: 'committed', status: 'success' }))!;
    assert.deepEqual([applied.kind, applied.note, applied.documentId], ['applied', null, null]);
    const settled = pastDoc(cert({ documentId: null, ledger: 'committed', status: 'in_doubt', code: 'in_doubt' }))!;
    assert.equal(settled.kind, 'applied', '뒤 실행이 원장을 닫아 준 앞 실행');
  });

  it('신청하지 않고 찾아 받기만 한 실행: 못 받고 끝났으면 발급 안 함, 서류 없이 잘 끝났으면 말할 것이 없어 넣지 않는다', () => {
    for (const code of ['cert.not_applied', 'cert.not_ready', 'cert.earlier_unconfirmed', 'cert.result_page_moved']) {
      const p = pastDoc(cert({ documentId: null, ledger: null, status: 'failed', code }))!;
      assert.deepEqual([p.kind, p.note], ['not_issued', '증명서를 받지 못했어요.'], code);
    }
    assert.equal(pastDoc(cert({ documentId: null, ledger: null, status: 'success', code: null })), null);
    assert.equal(pastDoc(cert({ documentId: null, ledger: null, status: 'completed_with_issues', code: 'post_commit.error' })), null);
  });

  it('신청 전에 멈춘 실행은 발급 안 함, 승인 대기에서 앱이 꺼졌으면 승인 전에 멈춤', () => {
    const stopped = pastDoc(cert({ documentId: null, ledger: null, status: 'stopped', code: 'run.stopped', gated: false }))!;
    assert.equal(stopped.kind, 'not_issued');
    const closed = pastDoc(cert({ documentId: null, ledger: 'not_committed', status: 'failed', code: 'portal.rejected' }))!;
    assert.deepEqual([closed.kind, closed.note], ['not_issued', '발급되지 않은 것으로 판정됐어요. 홈택스에는 아무것도 발급되지 않았어요.']);
    const cut = pastDoc(cert({ documentId: null, ledger: null, status: 'interrupted', code: null, gated: true }))!;
    assert.deepEqual([cut.kind, cut.note], ['stopped_before_gate', '승인 전에 앱이 꺼져 멈췄어요. 아무것도 발급하지 않았어요.']);
  });

  it('정부24 서류는 문장의 포털 이름이 정부24다', () => {
    const p = pastDoc(cert({ playbookId: 'gov24.localtax.cert', documentId: null, ledger: null, status: 'failed', code: 'cert.not_issued' }))!;
    assert.deepEqual([p.portal, p.kind, p.note], ['gov24', 'not_issued', '정부24에서 발급할 수 없대요.']);
  });

  it('세금계산서와 증명서 목록에 없는 플레이북(발급목록 조회 같은 앱 속 일)은 넣지 않고, 망가진 줄은 그 줄만 건너뛴다', () => {
    assert.equal(pastDoc(row()), null);
    assert.equal(pastDoc(cert({ playbookId: 'hometax.cert.issued_list' })), null);
    const skipped: unknown[] = [];
    const out = pastDocs([cert({ runId: 'a' }), row({ runId: 'inv' }), cert({ runId: 'bad', startedAt: Symbol('x') as unknown as string }), cert({ runId: 'b', startedAt: 'garbage' })], (id) => skipped.push(id));
    assert.deepEqual(out.map((p) => [p.runId, p.day]), [['a', '2026-11-12'], ['b', null]]);
    assert.deepEqual(skipped, ['bad']);
  });

  it('readPastDocs: 증명서 플레이북 안에서 세어 달라고 엔진에 묻는다. 거절은 빈 목록으로 받고 던지지 않는다', async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const events: string[] = [];
    const out = await readPastDocs(async (m, p) => (calls.push([m, p]), [cert({ runId: 'a' })]), (n) => events.push(n));
    assert.equal(calls.length, 1);
    assert.equal(calls[0]![0], 'db.query.runs.history');
    assert.equal(calls[0]![1].limit, 50);
    const asked = calls[0]![1].playbooks as string[];
    assert.ok(asked.includes(CERT) && asked.includes('gov24.localtax.cert') && !asked.includes('hometax.invoice.issue'));
    assert.deepEqual(out.map((p) => p.runId), ['a']);
    assert.deepEqual(await readPastDocs(async () => { throw new Error('db_not_ready'); }, (n) => events.push(n)), []);
    assert.deepEqual(events, ['main.past_failed']);
  });
});


describe('발급한 세금계산서가 있는 거래처(고칠 계산서의 거래처를 추릴 때)', () => {
  it('앱으로 낸 것은 줄 수 상한 없이 받는 곳을 모으고 앱 밖에서 낸 것과 합친다. 받는 곳을 읽지 못한 건이 있으면 모른다(null)', () => {
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-parties-'));
    try {
      const db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
      const cipher = new ColumnCipher(new Uint8Array(randomBytes(32)));
      const profileId = new ProfileRepo(db).upsert({ kind: 'business', displayName: '하늘상회', bizNo: syntheticBizNo(1), corpNo: null, repName: '김하늘', bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
      const runs = new RunRepo(db);
      const issue = (id: string, cp: string | null, state: string, playbookId = 'hometax.invoice.issue') => {
        runs.create({ id, playbookId, playbookVersion: '1', packageDigest: 'd', profileId, trigger: 'local', inputsHash: 'i' });
        if (cp) db.prepare('UPDATE runs SET inputs_json_enc = ? WHERE id = ?').run(cipher.seal(JSON.stringify({ v: 1, counterpartyId: cp, supply: 100, tax: 10 }), `runs.inputs_json_enc|${id}`), id);
        db.prepare(`INSERT INTO irreversible_log (intent_id, step_id, attempt, run_id, business_key, playbook_id, inputs_hash, package_digest, action_hash, state, armed_at, device_id, verify_ref)
          VALUES (?, 's1', 1, ?, ?, ?, 'ih', 'pd', 'ah', ?, '2026-11-11T09:00:00Z', 'dev', ?)`).run(`i-${id}`, id, `bk-${id}`, playbookId, state, state === 'committed' ? `20261111-41000012-${id.padStart(8, '0')}` : null);
      };
      for (let n = 0; n < RUN_HISTORY_MAX + 5; n++) issue(String(n), `cp-${n % 3}`, 'committed');
      issue('9001', 'cp-amend', 'committed', 'hometax.invoice.amend');
      issue('9002', 'cp-doubt', 'in_doubt');
      issue('9003', 'cp-never', 'not_committed');
      const got = issuedParties(db, cipher, { ids: ['cp-out'], names: ['밖상사'] });
      assert.deepEqual([...got!.ids].sort(), ['cp-0', 'cp-1', 'cp-2', 'cp-amend', 'cp-out']);
      assert.deepEqual([...got!.names], ['밖상사']);
      assert.equal(issuedParties(db, null, { ids: [], names: [] }), null, '봉인을 열 수 없으면 모른다');
      issue('9004', null, 'committed');
      assert.equal(issuedParties(db, cipher, { ids: [], names: [] }), null, '받는 곳을 적지 않은 발급 건이 있으면 모른다');
      db.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('엔진 실행 이력을 플레이북으로 좁히기', () => {
  it('플레이북 목록을 주면 그 안에서 최근부터 센다. 뒤에 한 세금계산서 실행에 밀려 빠지지 않는다', () => {
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-history-'));
    try {
      const db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
      const profileId = new ProfileRepo(db).upsert({ kind: 'business', displayName: '하늘상회', bizNo: syntheticBizNo(1), corpNo: null, repName: '김하늘', bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
      const runs = new RunRepo(db);
      const made: Array<[string, string]> = [['c-old', CERT], ['g-1', 'gov24.localtax.cert'], ['list-1', 'hometax.cert.issued_list'], ['c-new', CERT], ['i-1', 'hometax.invoice.issue'], ['i-2', 'hometax.invoice.amend']];
      made.forEach(([id, playbookId], n) => {
        runs.create({ id, playbookId, playbookVersion: '1', packageDigest: 'd', profileId, trigger: 'local', inputsHash: 'i' });
        db.prepare('UPDATE runs SET started_at = ? WHERE id = ?').run(`2026-11-11T09:0${n}:00.000Z`, id);
      });
      const only = [CERT, 'gov24.localtax.cert'];
      assert.deepEqual(runHistory(db, null, 50, false, false, only).map((r) => r.runId), ['c-new', 'g-1', 'c-old']);
      assert.deepEqual(runHistory(db, null, 1, false, false, only).map((r) => r.runId), ['c-new']);
      assert.deepEqual(runHistory(db, null, 50, false, false, []).map((r) => r.runId), []);
      assert.deepEqual(runHistory(db, null, 2).map((r) => r.runId), ['i-2', 'i-1'], '목록을 주지 않으면 전과 같다');
      assert.deepEqual(runHistory(db, null, 50, false, true).map((r) => r.runId), ['i-2', 'i-1']);
      db.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('RPC로 받은 목록: 없으면 거르지 않고, 모양이 다르면 거절한다', () => {
    assert.equal(playbookList(undefined), null);
    assert.deepEqual(playbookList([CERT, 'gov24.localtax.cert']), [CERT, 'gov24.localtax.cert']);
    for (const bad of [null, 'hometax.cert.biz_registration', [1], ['a b'], ["x' OR 1=1"], [''], Array.from({ length: 101 }, () => CERT)]) assert.throws(() => playbookList(bad), /bad_params/, JSON.stringify(bad)?.slice(0, 40));
  });
});
