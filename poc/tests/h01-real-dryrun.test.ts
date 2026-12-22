import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Db } from '@sax/db';
import { EndpointClassifier, endpointUnion, knownUnion } from '@sax/engine';
import { loadPkg } from './core-fixtures.ts';
import { fixtureFiles, PACKAGE_IDS, REAL_ORIGIN, REAL_TEET, realDryRun, type Outcome, type Scenario } from './h01-real-dryrun.ts';
import { kstToday, type FakeInvoice, type HometaxFake } from './hometax-fake.ts';

const show = (o: Outcome) => `end=${JSON.stringify(o.end)} steps=${o.steps.join(' ')} journal=${o.journal.join(',')}`;
const commits = (o: Outcome) => o.actions.filter((a) => /^ATEETBAA002C0[458]$/.test(a));
const certThen = (a: 'confirm' | 'cancel') => (fx: HometaxFake) => {
  if (fx.state.stage === 'cert' && Date.now() - fx.state.certAt > 1500) fx.cert(a);
};

describe('H-01 실화면 패키지: 가짜 홈택스 건조 실행', () => {
  it('로그아웃에서 시작: 로그인 화면 → 사람 로그인 → 건별발급 → alert → 미리보기 대조 → 게이트 → 확인 창 → 인증유형 → 인증서 창(사람) → 완료 창 → 목록 etan → PDF → 메일', async () => {
    const o = await realDryRun();
    assert.equal(o.end?.status, 'success', show(o));
    assert.equal(o.end?.mailConfirmed, true);
    assert.match(o.end?.approvalNo ?? '', /^\d{8}-\d{8}-\d{8}$/);
    assert.equal(o.end?.approvalNo, o.fx.state.invoices[0]?.etan, '승인번호는 목록 etan과 같다');
    assert.deepEqual(o.steps.slice(0, 7), ['s0', 's2', 's2a', 's3', 's4', 's4s', 's4a']);
    const relogin = o.steps.indexOf('s0', 1);
    assert.ok(relogin > 0 && o.steps.slice(0, relogin).some((x) => x.startsWith('s4g')), o.steps.join(' '));
    assert.deepEqual(o.steps.slice(relogin, relogin + 3), ['s0', 's2', 's10']);
    assert.ok(o.journal.includes('dialog.alert_accepted') && (o.journal.includes('signflow.done_seen') || o.journal.includes('sign.turn_closed')), show(o));
    assert.ok(o.eventTypes.indexOf('issued') >= 0 && o.eventTypes.indexOf('issued') < o.eventTypes.indexOf('end'), '완료 창의 승인번호로 완료 알림이 끝보다 먼저 나간다');
    const ix = (a: string) => o.actions.indexOf(a);
    assert.deepEqual(commits(o), ['ATEETBAA002C04', 'ATEETBAA002C05', 'ATEETBAA002C08'], '커밋 요청 각 1번');
    assert.ok(ix('perm:UTEETZZA08') < ix('ATEETBAA002C04') && ix('ATEETBAA002C08') < ix('perm:UTEETZZA87'), o.actions.join(' '));
    assert.ok(ix('perm:UTEETBAA09') < ix('ATEETBAA002R04'), '미리보기 뒤에 미리보기 [발급하기]');
  });

  it('한국어 Windows 인증서 창: 드라이브 이름이 "로컬 디스크 (C:)"여도 첫 드라이브를 눌러 인증서 비밀번호까지 간다(1214b 실기기)', async () => {
    const o = await realDryRun({ knobs: { drives: ['로컬 디스크 (C:)', '이동식 디스크 (E:)'] } });
    assert.equal(o.end?.status, 'success', show(o));
    const at = (x: string) => o.steps.findIndex((s) => s.startsWith(x));
    assert.ok(at('s8b') > 0 && at('s8b') < at('s4g') && at('s7e') < 0, o.steps.join(' '));
  });

  it('이미 로그인: s2에서 s10. 화면이 5초 늦게 그려져도(실화면 5~8초) 기다린다', async () => {
    const o = await realDryRun({ loggedIn: true, knobs: { renderDelayMs: 5000 }, maxMs: 150_000 });
    assert.equal(o.end?.status, 'success', show(o));
    assert.deepEqual(o.steps.slice(0, 3), ['s0', 's2', 's10']);
  });

  it('비정상 사업자번호: [확인] alert 문구가 "정상적인…"이 아니면 게이트 전에 failed counterpart.bizno_rejected(커밋 요청 0)', async () => {
    const o = await realDryRun({ loggedIn: true, bizNo: '1208100002', knobs: { registry: { '1208100002': '휴업자 사업자번호입니다.' } } });
    assert.deepEqual([o.end?.status, o.end?.code, o.gate], ['failed', 'counterpart.bizno_rejected', false], show(o));
    assert.equal(o.steps.at(-1), 's13a!counterpart.bizno_rejected');
    assert.deepEqual(commits(o), []);
  });

  it('미리보기 값 불일치(창의 등록번호가 입력과 다름): 게이트 전에 되읽기(s19b)에서 사람 차례, 게이트·커밋 요청 없음', async () => {
    const o = await realDryRun({ loggedIn: true, knobs: { tamperPreview: true }, handoffCapMs: 3000 });
    assert.deepEqual([o.end?.status, o.end?.code, o.end?.stoppedAt?.stepId, o.gate], ['handoff', 'run.handoff_timeout', 's19b', false], show(o));
    assert.ok(o.steps.includes('s19b!step.readback_mismatch'), show(o));
    assert.deepEqual(commits(o), []);
  });

  it('인증서 창에서 [취소]: C04가 나갔으므로 in_doubt(verify.unknown). 창이 닫히거나 [다 했어요] 뒤 verify로 간다', async () => {
    const o = await realDryRun({ loggedIn: true, verifyMaxMs: 5000, human: certThen('cancel'), answerTurns: true });
    assert.deepEqual([o.end?.status, o.end?.code], ['in_doubt', 'verify.unknown'], show(o));
    assert.ok((o.journal.includes('signflow.window_closed') || o.journal.includes('run.resume_requested')) && o.journal.includes('ledger.in_doubt'), show(o));
    assert.deepEqual(commits(o), ['ATEETBAA002C04']);
  });

  it('서명 뒤 응답 없음(C05 무응답, 완료 창 없음·목록 없음): in_doubt', async () => {
    const o = await realDryRun({ loggedIn: true, verifyMaxMs: 5000, knobs: { hangC05: true } });
    assert.deepEqual([o.end?.status, o.end?.code], ['in_doubt', 'verify.unknown'], show(o));
    assert.deepEqual(commits(o), ['ATEETBAA002C04', 'ATEETBAA002C05']);
  });

  it('완료 창은 떴지만 목록에 행이 없음(반영 지연): 부재로 재발급하지 않고 in_doubt', async () => {
    const o = await realDryRun({ loggedIn: true, verifyMaxMs: 5000, knobs: { listLagMs: 600_000 } });
    assert.deepEqual([o.end?.status, o.end?.code], ['in_doubt', 'verify.unknown'], show(o));
    assert.ok(o.journal.includes('signflow.done_seen') || o.journal.includes('sign.turn_closed'), show(o));
    assert.equal(o.actions.filter((a) => a === 'ATEETBAA002C05').length, 1, '다시 발급하지 않는다');
  });

  it('메일 발송중(발송결과 빈칸)이어도 메일발송목록을 보지 않고 success. 메일은 홈택스가 발급과 함께 보낸다(ADR-060 개정 2026-11-28)', async () => {
    const o = await realDryRun({ loggedIn: true, knobs: { mail: 'sending' } });
    assert.deepEqual([o.end?.status, o.end?.code, o.end?.mailConfirmed], ['success', undefined, true], show(o));
    assert.ok(!o.steps.includes('s33'), o.steps.join(' '));
    assert.match(o.end?.approvalNo ?? '', /^\d{8}-\d{8}-\d{8}$/);
  });
});

describe('H-01 실화면 패키지: 가짜 = 실제 패키지(바꾼 곳은 다섯 가지뿐)', () => {
  it('fixtureFiles는 origin·teet host·domains·portal 말고 아무것도 바꾸지 않는다', () => {
    for (const id of PACKAGE_IDS) {
      const real = loadPkg(id);
      const fx = fixtureFiles(real, 'http://127.0.0.1:1', '127.0.0.1:2');
      const back = JSON.parse(JSON.stringify(fx).replaceAll('"http://127.0.0.1:1', `"${REAL_ORIGIN}`).replaceAll('"host":"127.0.0.1:2"', `"host":"${REAL_TEET}"`));
      back.manifest.domains = real.manifest.domains;
      back.manifest.portal = back.playbook.portal = back.selectors.portal = real.manifest.portal;
      assert.deepEqual(back, real, id);
    }
  });

  it('네트워크 가드 분류: teet 호스트의 C04·C05·C08만 커밋, 같은 경로의 R 계열·다른 호스트는 아님', () => {
    const sel = loadPkg('hometax.invoice.issue').selectors;
    const c = new EndpointClassifier(endpointUnion([sel]), knownUnion([sel]), ['hometax.go.kr', '*.hometax.go.kr']);
    const kind = (url: string) => c.classify({ url, method: 'POST' }).kind;
    const q = '&screenId=UTEETBAA01&popupYn=false&realScreenId=';
    for (const a of ['ATEETBAA002C04', 'ATEETBAA002C05', 'ATEETBAA002C08']) assert.equal(kind(`https://teet.hometax.go.kr/wqAction.do?actionId=${a}${q}`), 'commit', a);
    assert.equal(kind(`https://teet.hometax.go.kr/wqAction.do?actionId=ATEETBAA002R03${q}`), 'known');
    assert.equal(kind(`https://hometax.go.kr/wqAction.do?actionId=ATEETBAA002C05${q}`), 'unclassified', 'host가 다르면 커밋 항목이 아니다(known에도 없음)');
  });
});

/** 사장님이 홈택스 창에서 직접 발급한 한 장 */
const issueByHand = (fx: HometaxFake, over: Partial<FakeInvoice> = {}): string => {
  const etan = `${kstToday().replaceAll('-', '')}-10000077-00000077`;
  fx.state.invoices.push({ etan, wrtDt: kstToday(), dmnrTxprDscmNo: '214-86-51233', tnmNm: '에이상사', rprsFnm: '이대표', lsatNm: '테스트', totaAmtStr: '1,100', sumSplCftStr: '1,000', sumTxamtStr: '100', dmnrEmail: '', visibleAt: 0, isnDt: kstToday(), ...over });
  return etan;
};

describe('승인 전에 홈택스 창을 맡긴 사이 사장님이 직접 발급했을 수 있다(ADR-042 결정 8)', () => {
  type Row = { state: string; reason: string | null; ref: string | null; baseline: string | null };
  const read = (db: Db) => db.prepare('SELECT state, reason, verify_ref AS ref, baseline_refs AS baseline FROM irreversible_log').all() as Row[];
  const turn = async (onTurn: Scenario['onTurn'], more: Partial<Scenario> = {}) => {
    let rows: Row[] = [];
    const o = await realDryRun({ loggedIn: true, knobs: { tamperPreview: true }, verifyMaxMs: 15_000, ...more, onTurn, afterRun: (db) => void (rows = read(db)) });
    assert.deepEqual(commits(o), [], show(o));
    return { o, rows };
  };

  for (const [how, press] of [['[중지]', 'stop'], ['[이어서]', 'resume'], ['[직접 발급함]', 'manualDone']] as const) {
    it(`직접 발급하고 ${how}: 발급목록에서 그 건을 찾아 그 승인번호로 끝낸다. 승인 카드는 뜨지 않는다`, async () => {
      let etan = '';
      const { o, rows } = await turn(({ fx, runs, n }) => {
        if (n === 1) etan = issueByHand(fx);
        runs[press]('r1');
      });
      assert.deepEqual([o.end?.status, o.end?.approvalNo, o.gate], ['completed_with_issues', etan, false], show(o));
      assert.deepEqual(rows, [{ state: 'committed', reason: press === 'stop' ? 'reverify' : null, ref: etan, baseline: '[]' }]);
    });
  }

  it('발급하지 않았으면 [이어서]는 같은 단계를 다시 하고, [중지]는 발급목록에 새 건이 없는 것을 보고 멈춘다. 맡기기 전부터 있던 같은 계산서는 직접 발급한 것으로 치지 않는다', async () => {
    let seeded = '';
    const during: Row[][] = [];
    const { o, rows } = await turn(({ runs, n, db }) => {
      during.push(read(db));
      runs[n === 1 ? 'resume' : 'stop']('r1');
    }, {
      human: (fx) => void (seeded ||= issueByHand(fx)), verifyMaxMs: 90_000, maxMs: 180_000,
    });
    const row = { reason: 'window', ref: null, baseline: JSON.stringify([seeded]) };
    assert.deepEqual([o.end?.status, o.end?.code, rows], ['stopped', 'run.stopped', [{ state: 'not_committed', ...row }]], show(o));
    assert.deepEqual(during.slice(0, 2), [[{ state: 'in_doubt', ...row }], [{ state: 'in_doubt', ...row }]], '창을 맡긴 동안 앱이 꺼져도 원장에 모름으로 남아 있다');
    assert.ok(o.steps.filter((x) => x === 's19b!step.readback_mismatch').length > 1, show(o));
  });

  for (const [what, act, more, baseline] of [
    ['금액을 고쳐 직접 발급하면', ({ fx, runs }) => (void issueByHand(fx, { totaAmtStr: '2,200', sumSplCftStr: '2,000', sumTxamtStr: '200' }), runs.stop('r1')), {}, '[]'],
    ['거래처 번호가 틀린 채로 직접 발급하면', ({ fx, runs }) => (void issueByHand(fx, { dmnrTxprDscmNo: '214-86-51234' }), runs.stop('r1')), {}, '[]'],
    ['발급목록을 읽지 못하면', ({ fx, runs }) => (void ((fx.knobs.listDown = true), issueByHand(fx)), runs.stop('r1')), {}, '[]'],
    ['맡기기 전부터 발급목록을 읽지 못했으면', ({ fx, runs, n }) => (void (n === 1 && issueByHand(fx)), (fx.knobs.listDown = false), runs.resume('r1')), { knobs: { tamperPreview: true, listDown: true } }, null],
  ] as Array<[string, NonNullable<Scenario['onTurn']>, Partial<Scenario>, string | null]>) {
    it(`${what} 발급되지 않았다고 하지 않고 결과 모름으로 끝낸다`, async () => {
      const { o, rows } = await turn(act, more);
      assert.deepEqual([o.end?.status, o.gate, rows], ['in_doubt', false, [{ state: 'in_doubt', reason: 'window', ref: null, baseline }]], show(o));
    });
  }

  for (const [what, before, hand, state] of [
    ['아무것도 발급하지 않았으면 발급 안 됨으로', false, null, 'not_committed'],
    ['맡기기 전에도 목록을 못 읽었지만 지금 목록이 비어 있으면 발급 안 됨으로', true, null, 'not_committed'],
    ['직접 발급했으면 그 승인번호로', false, {}, 'committed'],
    ['맡기기 전에 목록을 못 읽었고 같은 계산서가 있으면 그대로 모름으로', true, {}, 'in_doubt'],
    ['한 곳만 다른 새 계산서가 있으면 그대로 모름으로', false, { dmnrTxprDscmNo: '214-86-51234' }, 'in_doubt'],
  ] as Array<[string, boolean, Partial<FakeInvoice> | null, string]>) {
    it(`[중지] 때 목록을 읽지 못해 모름으로 끝난 건은 같은 날 앱을 다시 켜고 목록을 읽어 정리한다. ${what} 둔다`, async () => {
      const seen: string[] = [];
      const { o, rows } = await turn(({ fx, runs }) => {
        fx.knobs.listDown = true;
        if (hand) issueByHand(fx, hand);
        runs.stop('r1');
      }, {
        ...(before ? { knobs: { tamperPreview: true, listDown: true } } : {}),
        later: async ({ fx, db, restart }) => {
          fx.knobs.listDown = false;
          const runs = restart();
          const look = async () => {
            const r = await runs.reverify(true);
            assert.deepEqual([r.ok, r.checked], [true, 1], JSON.stringify(r));
            seen.push(read(db)[0]!.state);
          };
          if (!hand) await look();
          db.prepare(`UPDATE runs SET finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', finished_at, '-61 seconds')`).run();
          db.prepare(`UPDATE irreversible_log SET armed_at = strftime('%Y-%m-%dT%H:%M:%fZ', armed_at, '-61 seconds')`).run();
          await look();
        },
      });
      assert.equal(o.end?.status, 'in_doubt', show(o));
      assert.deepEqual(seen, [...(hand ? [] : ['in_doubt']), state], '창을 닫은 지 1분이 안 됐으면 아직 정하지 않는다');
      assert.equal(rows[0]!.ref !== null, state === 'committed');
    });
  }
});
