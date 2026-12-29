import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EndpointClassifier, endpointUnion, knownUnion } from '@sax/engine';
import { loadPkg } from './core-fixtures.ts';
import { realDryRun, type Outcome } from './h01-real-dryrun.ts';
import type { HometaxFake } from './hometax-fake.ts';

const show = (o: Outcome) => `end=${JSON.stringify(o.end)} steps=${o.steps.join(' ')} journal=${o.journal.join(',')}`;
const commits = (o: Outcome) => o.actions.filter((a) => /^ATEETBAA002C0[458]$/.test(a));
const certThen = (a: 'confirm' | 'cancel') => (fx: HometaxFake) => {
  if (fx.state.stage === 'cert' && Date.now() - fx.state.certAt > 1500) fx.cert(a);
};

describe('H-01 실화면 패키지: 가짜 홈택스 건조 실행', { concurrency: 2 }, () => {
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

  it('부가세 포함 100,000원: 홈택스가 채운 9,090원을 9,091원으로 고쳐 합계 100,000원으로 발급한다. 10%에 맞는 세액은 건드리지 않는다', async () => {
    const issued = async (included: number) => {
      const o = await realDryRun({ loggedIn: true, included });
      assert.equal(o.end?.status, 'success', show(o));
      return [...o.fx.state.invoices.map((i) => [i.sumSplCftStr, i.sumTxamtStr, i.totaAmtStr]), o.steps.includes('s17g')];
    };
    assert.deepEqual(await issued(100_000), [['90,909', '9,091', '100,000'], true]);
    assert.deepEqual(await issued(300_000), [['272,728', '27,272', '300,000'], false]);
  });

  it('홈택스가 세액과 합계를 늦게 세도 부가세 포함 100,000원을 발급한다', async () => {
    const o = await realDryRun({ loggedIn: true, included: 100_000, knobs: { sumDelayMs: 1500 } });
    assert.equal(o.end?.status, 'success', show(o));
    assert.deepEqual(o.fx.state.invoices.map((i) => [i.sumSplCftStr, i.sumTxamtStr, i.totaAmtStr]), [['90,909', '9,091', '100,000']]);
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

  it('홈택스 점검 안내가 뜨는 동안 중지하면 중지로 끝난다. 점검으로 끝나면 앱이 점검 뒤에 스스로 다시 시작한다', async () => {
    const o = await realDryRun({
      loggedIn: true,
      onStart: ({ fx, runs }) => void Object.defineProperty(fx.knobs, 'maintenance', { get: () => (setImmediate(() => runs.stop('r1')), true) }),
    });
    assert.deepEqual([o.end?.status, o.end?.code], ['stopped', 'run.stopped'], show(o));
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
