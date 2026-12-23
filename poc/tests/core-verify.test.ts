import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  failSignalKeys, judgeReverify, judgeVerify, matchingIds, nearIds, priorHandler, rowVerdictOf, newScope, takeBaseline, verifyHandler, verifyOfIrreversible, VerifyBook, VERIFY_FAILS_IN_A_ROW,
  type LookupRequest, type LookupResult, type LookupRow, type PlaybookIR, type Policy, type PriorOptions, type StepOf, type VerifyDeps, type VerifyPass,
} from '@sax/engine/core';
import { FakeClock, FakePage, type FEl } from './core-page-fakes.ts';
import { h01, loadPkg } from './core-fixtures.ts';

const GOLDEN = h01();
const IR: PlaybookIR = GOLDEN.playbook;
const DICT = GOLDEN.selectors;
const stepOf = <T extends StepOf<'verify'> | StepOf<'gate'>>(id: string) => IR.steps.find((s) => s.id === id) as T;
const S30 = stepOf<StepOf<'verify'>>('s30');
const S33 = stepOf<StepOf<'verify'>>('s33');
const S20 = stepOf<StepOf<'gate'>>('s20');

const RB = { counterpartBizNo: '1234567890', issueDate: '2026-11-06', supplyAmount: '1000000', taxAmount: '100000' };
const row = (approvalNo: string, o: Partial<Record<keyof typeof RB, string>> = {}): LookupRow => ({
  counterpartBizNo: '123-45-67890', issueDate: '2026.11.06', supplyAmount: '1,000,000', taxAmount: '100,000원', approvalNo, ...o,
});
const OTHER = row('X-other', { supplyAmount: '999' });

const POLICY: Policy['verify'] = { minElapsedMs: 60_000, lookups: 2, maxMs: 300_000 };

class ScriptLookup {
  reqs: LookupRequest[] = [];
  private script: Array<LookupResult | (() => LookupResult)>;
  private clock: FakeClock;
  constructor(clock: FakeClock, script: Array<LookupResult | (() => LookupResult)>) {
    this.clock = clock;
    this.script = script;
  }
  async run(req: LookupRequest): Promise<LookupResult> {
    this.reqs.push(req);
    this.clock.t += 1_000;
    const next = this.script.length > 1 ? this.script.shift()! : this.script[0]!;
    return typeof next === 'function' ? next() : next;
  }
}
const rows = (...r: LookupRow[]): LookupResult => ({ ok: true, rows: r });
const failed = (code = 'verify.lookup_failed'): LookupResult => ({ ok: false, code });

const ERR_BOX = (o: Partial<FEl> = {}): FEl => ({ id: 'err', role: 'dialog', name: '', css: ['#errorDialog'], text: '발급에 실패했습니다. 다시 시도하세요', ...o });

function mk(script: Array<LookupResult | (() => LookupResult)>, o: { els?: FEl[]; policy?: Policy['verify']; readback?: Record<string, string> } = {}) {
  const clock = new FakeClock();
  clock.t = 1_000_000;
  const page = new FakePage(clock, o.els ?? []);
  const scope = newScope({ inputs: {}, intentId: 'intent-1' });
  for (const [k, v] of Object.entries(o.readback ?? RB)) scope.readback.set(k, v);
  const lookup = new ScriptLookup(clock, script);
  const book = new VerifyBook();
  const d: VerifyDeps = { lookup, book, page, clock, dict: DICT, strings: GOLDEN.strings, scope, policy: () => o.policy ?? POLICY };
  const dispatched = async () => book.markDispatched('s30', clock.now(), await failSignalKeys(page, S30.failSignals ?? []));
  return { clock, page, scope, lookup, book, d, dispatched };
}

describe('verify 기준선 B₀(D02 §4.4 B-07)', () => {
  it('게이트 진입 전: 주 비가역 X(s21)의 verify(s30) 조회로 match에 맞는 승인번호만 모은다. 포털 표기(하이픈·쉼표·원·점 날짜)는 fieldKey 규칙으로 맞춘다', async () => {
    const h = mk([rows(row('A-1'), OTHER, row('', {}), row('A-2', { counterpartBizNo: '999-99-99999' }))]);
    assert.deepEqual(await takeBaseline(h.d, IR, S20), { ok: true });
    assert.deepEqual([...h.book.baseline('s30')!], ['A-1']);
    assert.equal(h.lookup.reqs.length, 1);
    const q = h.lookup.reqs[0]!;
    assert.equal(q.purpose, 'baseline');
    assert.equal(q.playbook, 'hometax.invoice.lookup');
    assert.equal(q.stepId, 's30');
    assert.equal(q.window, 'issueDate');
    assert.deepEqual(q.match, RB, 'match는 $readback 고정 값');
  });

  it('조회 실패 → verify.baseline_missing(게이트를 열지 않는다). 차단 신호면 그 코드. 기준선은 남기지 않는다', async () => {
    const a = mk([failed()]);
    assert.deepEqual(await takeBaseline(a.d, IR, S20), { ok: false, code: 'verify.baseline_missing' });
    assert.equal(a.book.baseline('s30'), undefined);
    const b = mk([failed('portal.blocked')]);
    assert.deepEqual(await takeBaseline(b.d, IR, S20), { ok: false, code: 'portal.blocked' });
    const c = mk([failed()]);
    c.d.lookup = { run: async () => Promise.reject(new Error('tab crashed')) };
    assert.deepEqual(await takeBaseline(c.d, IR, S20), { ok: false, code: 'verify.baseline_missing' }, '포트 예외도 기준선 없음');
  });

  it('match 값이 없으면(readback 미고정) 조회하지 않고 verify.baseline_missing', async () => {
    const h = mk([rows(row('A-1'))], { readback: { counterpartBizNo: '1234567890' } });
    assert.deepEqual(await takeBaseline(h.d, IR, S20), { ok: false, code: 'verify.baseline_missing' });
    assert.equal(h.lookup.reqs.length, 0);
  });

  it('verifyOfIrreversible: s21 → s30. verify가 아닌 스텝·없는 스텝은 null', () => {
    assert.equal(verifyOfIrreversible(IR, 's21')?.id, 's30');
    assert.equal(verifyOfIrreversible(IR, 's20'), null);
    assert.equal(verifyOfIrreversible(IR, 'nope'), null);
  });
});

describe('verify 판정(D02 §4.4, D03 §5.6)', () => {
  it('committed: B₁ \\ B₀가 정확히 1건 → bind($vars.approvalNo), 원장 verify_ref', async () => {
    const h = mk([rows(row('A-1')), rows(row('A-1'), row('B-7'))]);
    await takeBaseline(h.d, IR, S20);
    await h.dispatched();
    assert.deepEqual(await judgeVerify(h.d, S30), { result: 'committed', ref: 'B-7' });
    assert.equal(h.scope.vars.get('approvalNo'), 'B-7');
    assert.equal(h.book.ref('s30'), 'B-7');
    assert.equal(h.lookup.reqs[1]!.purpose, 'verify');
  });

  it('반영이 늦으면 다시 조회한다: 0건 → 0건 → 1건이면 committed(간격 10·20초)', async () => {
    const h = mk([rows(), rows(), rows(), rows(row('B-7'))]);
    await takeBaseline(h.d, IR, S20);
    await h.dispatched();
    assert.deepEqual(await judgeVerify(h.d, S30), { result: 'committed', ref: 'B-7' });
    assert.deepEqual(h.clock.sleeps, [10_000, 20_000]);
  });

  it('새 건이 2건 이상 → 곧바로 unknown(어느 것이 이 실행의 것인지 모른다). bind·verify_ref 없음', async () => {
    const h = mk([rows(), rows(row('B-7'), row('B-8'))]);
    await takeBaseline(h.d, IR, S20);
    await h.dispatched();
    assert.deepEqual(await judgeVerify(h.d, S30), { result: 'unknown' });
    assert.equal(h.lookup.reqs.length, 2);
    assert.equal(h.scope.vars.has('approvalNo'), false);
    assert.equal(h.book.ref('s30'), undefined);
  });

  it('기준선에 있던 건은 새 건이 아니다(포털 기존 건·다른 PC 발급)', async () => {
    const h = mk([rows(row('A-1')), rows(row('A-1')), rows(row('A-1'), row('B-7'))]);
    await takeBaseline(h.d, IR, S20);
    await h.dispatched();
    assert.deepEqual(await judgeVerify(h.d, S30), { result: 'committed', ref: 'B-7' });
  });

  it('not_committed: minElapsedMs 경과 + lookups회 연속 0건 + 클릭 뒤 새로 보인 실패 신호(css·^…$ 문구)가 모두 있을 때만', async () => {
    const box = ERR_BOX({ appearAt: Number.MAX_SAFE_INTEGER });
    const h = mk([rows()], { els: [box] });
    await takeBaseline(h.d, IR, S20);
    await h.dispatched();
    box.appearAt = 0;
    const t0 = h.clock.now();
    assert.deepEqual(await judgeVerify(h.d, S30), { result: 'not_committed' });
    assert.ok(h.clock.now() - t0 >= 60_000, 'minElapsedMs 전에는 판정하지 않는다');
    assert.ok(h.lookup.reqs.filter((r) => r.purpose === 'verify').length >= 2);
  });

  it('읽은 목록이 누른 때를 보여 주지 않으면(covers) 실패 신호가 있고 0건이 이어져도 not_committed가 아니다. 늦게 보인 새 건은 committed다', async () => {
    for (const [late, result] of [[rows(), { result: 'unknown' }], [rows(row('NEW')), { result: 'committed', ref: 'NEW' }]] as const) {
      const box = ERR_BOX({ appearAt: Number.MAX_SAFE_INTEGER });
      const h = mk([rows(), rows(), rows(), rows(), rows(), late], { els: [box] });
      await takeBaseline(h.d, IR, S20);
      await h.dispatched();
      box.appearAt = 0;
      assert.deepEqual(await judgeVerify(h.d, S30, { covers: () => false }), result);
    }
  });

  it('실패 신호가 없으면 0건이 이어져도 not_committed가 아니다: maxMs까지 지수 간격(10·20·40·40…초)으로 조회하고 unknown', async () => {
    const h = mk([rows()]);
    await takeBaseline(h.d, IR, S20);
    await h.dispatched();
    const t0 = h.clock.now();
    assert.deepEqual(await judgeVerify(h.d, S30), { result: 'unknown' });
    assert.ok(h.clock.now() - t0 >= 300_000, 'maxMs(앱 하한 300초)까지');
    assert.deepEqual(h.clock.sleeps.slice(0, 4), [10_000, 20_000, 40_000, 40_000]);
    assert.ok(h.clock.sleeps.every((s) => s <= 40_000));
  });

  it('not_committed 근거가 아닌 실패 신호: 클릭 전부터 있던 것, 숨은 것, 같은 css의 다른 문구(성공 안내)', async () => {
    const before = mk([rows()], { els: [ERR_BOX()] });
    await takeBaseline(before.d, IR, S20);
    await before.dispatched();
    assert.deepEqual(await judgeVerify(before.d, S30), { result: 'unknown' }, '클릭 전부터 보이던 문구');

    const hidden = ERR_BOX({ visible: false });
    const h2 = mk([rows()], { els: [hidden] });
    await takeBaseline(h2.d, IR, S20);
    await h2.dispatched();
    assert.deepEqual(await judgeVerify(h2.d, S30), { result: 'unknown' }, '숨은 오류 상자');

    const ok = ERR_BOX({ appearAt: Number.MAX_SAFE_INTEGER, text: '발급되었습니다' });
    const h3 = mk([rows()], { els: [ok] });
    await takeBaseline(h3.d, IR, S20);
    await h3.dispatched();
    ok.appearAt = 0;
    assert.deepEqual(await judgeVerify(h3.d, S30), { result: 'unknown' }, '문구가 앵커 패턴에 맞지 않음');
  });

  it('조회 실패는 부재 증거가 아니다: 연속 0건을 끊는다(0건·실패·0건은 연속 2회가 아니다)', async () => {
    const box = ERR_BOX({ appearAt: Number.MAX_SAFE_INTEGER });
    const h = mk([rows(), rows(), rows(), rows(), failed(), rows(), rows()], { els: [box] });
    await takeBaseline(h.d, IR, S20);
    await h.dispatched();
    box.appearAt = 0;
    h.d.policy = () => ({ ...POLICY, minElapsedMs: 0 });
    assert.deepEqual(await judgeVerify(h.d, S30), { result: 'not_committed' });
    assert.equal(h.lookup.reqs.filter((r) => r.purpose === 'verify').length, 6);
  });

  it(`조회가 ${VERIFY_FAILS_IN_A_ROW}회 연속 실패하면 더 두드리지 않고 unknown`, async () => {
    const h = mk([rows(), failed()]);
    await takeBaseline(h.d, IR, S20);
    await h.dispatched();
    assert.deepEqual(await judgeVerify(h.d, S30), { result: 'unknown' });
    assert.equal(h.lookup.reqs.filter((r) => r.purpose === 'verify').length, VERIFY_FAILS_IN_A_ROW);
  });

  it('차단 신호(portal.blocked)면 곧바로 멈추고 unknown(발급됐는지 모른다)', async () => {
    const h = mk([rows(), failed('portal.blocked')]);
    await takeBaseline(h.d, IR, S20);
    await h.dispatched();
    assert.deepEqual(await judgeVerify(h.d, S30), { result: 'unknown' });
    assert.equal(h.lookup.reqs.filter((r) => r.purpose === 'verify').length, 1);
  });

  it('기준선이 없으면(pre_gate_snapshot인데 찍지 않음: 재시작 뒤 등) 조회하지 않고 unknown', async () => {
    const h = mk([rows(row('B-7'))]);
    assert.deepEqual(await judgeVerify(h.d, S30), { result: 'unknown' });
    assert.equal(h.lookup.reqs.length, 0);
  });

  it('클릭 기록이 없으면(핸드오프 재개 뒤 reverify) 새 실패 신호를 셀 수 없어 not_committed는 나오지 않는다. committed는 된다', async () => {
    const a = mk([rows()], { els: [ERR_BOX()] });
    await takeBaseline(a.d, IR, S20);
    assert.deepEqual(await judgeVerify(a.d, S30), { result: 'unknown' });
    const b = mk([rows(), rows(row('B-7'))]);
    await takeBaseline(b.d, IR, S20);
    assert.deepEqual(await judgeVerify(b.d, S30), { result: 'committed', ref: 'B-7' });
  });

  it('플레이북·정책 중 엄격한 쪽: 정책 lookups 4회가 플레이북 2회를 이기고, 플레이북 minElapsedMs 30초가 정책 0을 이긴다', async () => {
    const s30 = structuredClone(S30);
    s30.lookup.notCommittedPolicy = { minElapsedMs: 30_000, lookups: 2 };
    const box = ERR_BOX({ appearAt: Number.MAX_SAFE_INTEGER });
    const h = mk([rows()], { els: [box], policy: { minElapsedMs: 0, lookups: 4, maxMs: 300_000 } });
    await takeBaseline(h.d, IR, S20);
    await h.dispatched();
    box.appearAt = 0;
    assert.deepEqual(await judgeVerify(h.d, s30), { result: 'not_committed' });
    assert.equal(h.lookup.reqs.filter((r) => r.purpose === 'verify').length, 4);
    const h2 = mk([rows()], { els: [ERR_BOX({ appearAt: Number.MAX_SAFE_INTEGER })], policy: { minElapsedMs: 0, lookups: 2, maxMs: 300_000 } });
    await takeBaseline(h2.d, IR, S20);
    await h2.dispatched();
    h2.page.els.get('err')!.appearAt = 0;
    assert.deepEqual(await judgeVerify(h2.d, s30), { result: 'not_committed' });
    assert.equal(h2.lookup.reqs.filter((r) => r.purpose === 'verify').length, 3);
  });
});

describe('verify 행 열 묶기·조회 기록·멈춤(2026-12-22 표준재무제표증명 처리(발급)불가)', () => {
  it('bind의 다른 열은 committed 행의 그 열 값으로 $vars에 묶인다(행 단추 글, 공백 정리)', async () => {
    const h = mk([rows(row('A-1')), rows(row('A-1'), { ...row('B-7'), action: '처리(발급)  불가' })]);
    const s30 = { ...S30, lookup: { ...S30.lookup, bind: { approvalNo: 'issueNo', action: 'issueAction' } } };
    await takeBaseline(h.d, IR, S20);
    await h.dispatched();
    assert.deepEqual(await judgeVerify(h.d, s30), { result: 'committed', ref: 'B-7' });
    assert.deepEqual([h.scope.vars.get('issueNo'), h.scope.vars.get('issueAction')], ['B-7', '처리(발급) 불가']);
  });

  it('조회마다 onPass(차례, 성공, 새 건 수, 경과)를 부르고, signal이 멈추면 다음 조회 없이 unknown', async () => {
    const h = mk([rows(), rows(), failed()]);
    await takeBaseline(h.d, IR, S20);
    await h.dispatched();
    const stop = new AbortController();
    const passes: VerifyPass[] = [];
    const j = await judgeVerify(h.d, S30, { signal: stop.signal, onPass: (p) => (passes.push(p), p.n === 2 ? stop.abort() : undefined) });
    assert.deepEqual(j, { result: 'unknown' });
    assert.deepEqual(passes.map((p) => [p.n, p.ok, p.fresh, p.code]), [[1, true, 0, undefined], [2, false, 0, 'verify.lookup_failed']]);
    assert.ok(passes[1]!.elapsedMs > passes[0]!.elapsedMs);
    assert.equal(h.lookup.reqs.filter((r) => r.purpose === 'verify').length, 2);
  });

  it('조회가 도는 중에 signal이 멈추면 그 조회와 창 닫기가 끝나기를 기다리지 않고 바로 끝난다(발급 확인, 기준선)', async () => {
    const never = () => new Promise<never>(() => {});
    for (const [want, go] of [
      [{ result: 'unknown' }, (d: VerifyDeps, signal: AbortSignal) => judgeVerify(d, S30, { signal })],
      [{ ok: false, code: 'run.stopped' }, (d: VerifyDeps, signal: AbortSignal) => takeBaseline(d, IR, S20, signal)],
    ] as const) {
      const h = mk([rows()]);
      await takeBaseline(h.d, IR, S20);
      const stop = new AbortController();
      let released = 0;
      const lookup = { run: () => (setImmediate(() => stop.abort()), never()), release: () => (released++, never()) };
      assert.deepEqual(await Promise.race([go({ ...h.d, lookup }, stop.signal), new Promise((ok) => setTimeout(ok, 2_000, '기다리는 중'))]), want);
      assert.equal(released, 'result' in want ? 1 : 0, '되풀이해 쓰던 창은 닫으라고 한다');
    }
  });
});

describe('verify baseline:none·rowVerdict(D02 §4.4, 스키마 v1.3.4, 골든 s33 메일 발송 확인)', () => {
  const mail = (approvalNo: string, status: string): LookupRow => ({ approvalNo, status });
  const S33_PLAIN = (() => {
    const v = structuredClone(S33);
    delete v.lookup.rowVerdict;
    return v;
  })();

  it('골든 s33은 rowVerdict(status 열, strings mail.status.*)를 선언한다', () => {
    assert.deepEqual(S33.lookup.rowVerdict, { column: 'status', sent: 'mail.status.sent', notSent: 'mail.status.notSent' });
  });

  it('앞선 verify의 bind 값($vars.approvalNo)으로 조회한다. 값이 없으면 조회하지 않고 unknown', async () => {
    const h = mk([rows(mail('B-7', '전송완료'))]);
    assert.deepEqual(await judgeVerify(h.d, S33), { result: 'unknown' });
    assert.equal(h.lookup.reqs.length, 0);
    h.scope.vars.set('approvalNo', 'B-7');
    assert.deepEqual(await judgeVerify(h.d, S33), { result: 'committed', ref: 'B-7' });
    const q = h.lookup.reqs[0]!;
    assert.deepEqual([q.playbook, q.window, q.match], ['hometax.invoice.email_status', 'today', { approvalNo: 'B-7' }]);
    assert.equal(h.book.ref('s33'), 'B-7');
  });

  it('sent 문구 → committed, notSent 문구 → 곧바로 not_committed(명시적 근거), 다른 승인번호의 행은 보지 않는다', async () => {
    const sent = mk([rows(mail('C-1', '전송실패'), mail('B-7', '전송 완료'))]);
    sent.scope.vars.set('approvalNo', 'B-7');
    assert.deepEqual(await judgeVerify(sent.d, S33), { result: 'committed', ref: 'B-7' });
    for (const st of ['전송실패', '미전송', '발송대기', '오류', '전송중']) {
      const h = mk([rows(mail('B-7', st))]);
      h.scope.vars.set('approvalNo', 'B-7');
      assert.deepEqual(await judgeVerify(h.d, S33), { result: 'not_committed' }, st);
      assert.equal(h.lookup.reqs.length, 1, `${st}: 다시 조회하지 않는다`);
      assert.equal(h.book.ref('s33'), undefined);
    }
  });

  it('둘 다 아닌 문구는 committed가 아니다(fail-closed): 상한까지 다시 보고 unknown. 그 사이 sent가 되면 committed', async () => {
    const h = mk([rows(mail('B-7', '알 수 없음'))]);
    h.scope.vars.set('approvalNo', 'B-7');
    assert.deepEqual(await judgeVerify(h.d, S33), { result: 'unknown' });
    assert.equal(h.lookup.reqs.length, 2, 's33 maxMs 50초: 곧바로 보지 않고 약 17·34초에 조회(사후 확인 간격, 2026-11-18)');
    assert.equal(h.book.ref('s33'), undefined);
    const later = mk([rows(mail('B-7', '')), rows(mail('B-7', '발송완료'))]);
    later.scope.vars.set('approvalNo', 'B-7');
    assert.deepEqual(await judgeVerify(later.d, S33), { result: 'committed', ref: 'B-7' });
  });

  it('운영 간격(10초)·상한 120초의 사후 확인: 곧바로 보지 않고 30초마다, 상한까지 많아야 3번 조회한다(2026-11-18 "발급 뒤 확인이 5~10번")', async () => {
    const at: number[] = [];
    const h = mk([() => (at.push(h.clock.now()), rows(mail('B-7', '알 수 없음')))]);
    h.scope.vars.set('approvalNo', 'B-7');
    const t0 = h.clock.now();
    const s = { ...S33, lookup: { ...S33.lookup, maxMs: 120_000 } } as StepOf<'verify'>;
    assert.deepEqual(await judgeVerify({ ...h.d, intervals: { firstMs: 10_000, capMs: 10_000 } }, s), { result: 'unknown' });
    assert.deepEqual(at.map((t) => t - t0), [31_000, 62_000, 93_000], '조회가 끝날 때(1초 걸림) 시각');
  });

  it('부정 우선: 같은 승인번호에 sent와 notSent 행이 같이 있으면 not_committed', async () => {
    const h = mk([rows(mail('B-7', '전송완료'), mail('B-7', '전송실패'))]);
    h.scope.vars.set('approvalNo', 'B-7');
    assert.deepEqual(await judgeVerify(h.d, S33), { result: 'not_committed' });
  });

  it('rowVerdict가 없는 패키지는 지금 의미 그대로: 그 행이 1건이면 상태 문구와 관계없이 committed', async () => {
    const h = mk([rows(mail('B-7', '전송실패'))]);
    h.scope.vars.set('approvalNo', 'B-7');
    assert.deepEqual(await judgeVerify(h.d, S33_PLAIN), { result: 'committed', ref: 'B-7' });
  });

  it('s33 maxMs 50초(H01Runner verifyMail과 같은 시간): 미결론이면 50초에서 unknown. 주 비가역 verify에 두어도 실행 시 무시(V-03n이 로드 때 막는다)', async () => {
    const h = mk([rows(mail('B-7', '알 수 없음'))]);
    h.scope.vars.set('approvalNo', 'B-7');
    const t0 = h.clock.now();
    assert.deepEqual(await judgeVerify(h.d, S33), { result: 'unknown' });
    const took = h.clock.now() - t0;
    assert.ok(took >= 50_000 && took < 100_000, `${took}ms`);
    const s30 = structuredClone(S30);
    s30.lookup.maxMs = 50_000;
    const x = mk([rows()]);
    await takeBaseline(x.d, IR, S20);
    await x.dispatched();
    const t1 = x.clock.now();
    assert.deepEqual(await judgeVerify(x.d, s30), { result: 'unknown' });
    assert.ok(x.clock.now() - t1 >= 300_000, '정책 maxMs(300초)');
  });

  it('rowVerdictOf: 패턴이 strings에 없으면 unknown(로드 때는 V-01이 막는다)', () => {
    assert.equal(rowVerdictOf({}, S33.lookup.rowVerdict!, [mail('B-7', '전송완료')]), 'unknown');
    assert.equal(rowVerdictOf(GOLDEN.strings, S33.lookup.rowVerdict!, []), 'unknown');
  });
});

describe('verify 핸들러(실행 조율기 밖)', () => {
  it('판정 → on[결과]. 판정이 예외면 unknown', async () => {
    const h = mk([rows(), rows(row('B-7'))]);
    await takeBaseline(h.d, IR, S20);
    await h.dispatched();
    assert.deepEqual(await verifyHandler(h.d)(S30, undefined as never), { t: 'jump', to: 's32' });
    const bad = mk([rows()]);
    bad.d.policy = () => {
      throw new Error('boom');
    };
    assert.deepEqual(await verifyHandler(bad.d)(S30, undefined as never), { t: 'jump', to: 'handoff' });
  });

  it('matchingIds: match 키가 하나라도 다르면 빠지고, 승인번호 없는 행은 셀 수 없다', () => {
    assert.deepEqual([...matchingIds(DICT, [row('A'), row('B', { taxAmount: '1' }), row('  ')], RB)], ['A']);
  });
});

describe('신청 전 목록 확인(prior)과 신청 행 상태(rowState, ADR-104)', () => {
  const CERT = loadPkg('hometax.cert.financial_statements');
  const at = <T extends StepOf<'prior'> | StepOf<'verify'> | StepOf<'gate'>>(id: string) => CERT.playbook.steps.find((s) => s.id === id) as T;
  const PRIOR = at<StepOf<'prior'>>('s10');
  const NAME = '표준재무제표증명(개인/법인)';
  const app = (approvalNo: string, o: Partial<LookupRow> = {}): LookupRow => ({ certDoc: '표준재무제표증명(개인,법인)', approvalNo, receivedAt: '2026-12-22 12:00:00', status: '처리완료', action: '출력', issued: '0/1', ...o });
  const WAITING = { status: '접수', action: '', issued: '' };
  function certMk(script: LookupResult[]) {
    const h = mk(script);
    let released = 0;
    const lookup = { run: (r: LookupRequest) => h.lookup.run(r), release: async () => void released++ };
    const scope = newScope({ inputs: { certDoc: NAME }, intentId: 'intent-1' });
    scope.readback.set('certDoc', NAME);
    const d: VerifyDeps = { ...h.d, lookup, scope, dict: CERT.selectors, strings: CERT.strings };
    const go = (choose: PriorOptions['choose'], signal?: AbortSignal) => priorHandler(d, CERT.playbook, { choose, ...(signal ? { signal } : {}) })(PRIOR, null as never);
    return { ...h, d, scope, go, released: () => released };
  }

  it('목록의 모든 행을 상태와 함께 준다: 행 단추·발급 수량·처리상태로 가르고, 표시가 다른 같은 서류 이름을 알아본다', async () => {
    const h = certMk([{ ok: true, more: true, rows: [
      app('1', WAITING), app('2', { action: '처리(발급)불가', issued: '' }), app('3'), app('4', { issued: '1/1' }), app('5', { action: '', issued: '' }), app('6', { certDoc: '사업자등록증명' }), app('', {}),
    ] }]);
    let seen: Parameters<PriorOptions['choose']>[0] | null = null;
    assert.deepEqual(await h.go((r) => ((seen = r), null)), { t: 'jump', to: 's10g' });
    assert.deepEqual(seen!.rows.map((r) => [r.ref, r.state, r.named]), [['1', 'processing', true], ['2', 'refused', true], ['3', 'done', true], ['4', 'spent', true], ['5', 'closed', true], ['6', 'done', false]]);
    assert.equal(seen!.more, true);
    assert.equal(h.lookup.reqs[0]!.purpose, 'prior');
    assert.equal(h.released(), 1);
  });

  it('고른 신청의 접수번호와 행 단추 글을 묶고 found로 간다', async () => {
    const h = certMk([rows(app('9', { action: '처리(발급)불가', issued: '' }))]);
    assert.deepEqual(await h.go((r) => r.rows[0]!), { t: 'jump', to: 's30r' });
    assert.deepEqual([h.scope.vars.get('issueNo'), h.scope.vars.get('issueAction')], ['9', '처리(발급)불가']);
  });

  it('처리 중이면 발급 확인과 같은 간격으로 지켜보다 끝나면 found로 가고, 상한까지 처리 중이면 그 행 그대로 간다', async () => {
    const h = certMk([rows(app('9', WAITING)), rows(app('9', WAITING)), rows(app('9'))]);
    assert.deepEqual(await h.go((r) => r.rows[0]!), { t: 'jump', to: 's30r' });
    assert.equal(h.lookup.reqs.length, 3);
    assert.equal(h.scope.vars.get('issueAction'), '출력');
    const long = certMk([rows(app('9', WAITING))]);
    const t0 = long.clock.now();
    assert.deepEqual(await long.go((r) => r.rows[0]!), { t: 'jump', to: 's30r' });
    assert.ok(long.clock.now() - t0 >= POLICY.maxMs!);
    assert.equal(long.scope.vars.get('issueAction'), '');
  });

  it('again을 고르면 발급 확인과 같은 간격을 두고 목록을 다시 읽어 다시 고른다', async () => {
    const h = certMk([rows(app('9')), rows()]);
    const t0 = h.clock.now();
    const seen: number[] = [];
    assert.deepEqual(await h.go((r) => (seen.push(r.rows.length), seen.length < 2 ? { again: true } : null)), { t: 'jump', to: 's10g' });
    assert.deepEqual(seen, [1, 0]);
    assert.ok(h.clock.now() > t0);
  });

  it('코드를 고르면 그 코드로, 조회가 안 되면 그 실패로 끝난다(신청 화면으로 가지 않는다). 멈추면 run.stopped', async () => {
    assert.deepEqual(await certMk([rows()]).go(() => ({ code: 'cert.earlier_unconfirmed' })), { t: 'fail', code: 'cert.earlier_unconfirmed' });
    assert.deepEqual(await certMk([failed('lookup.incomplete')]).go(() => null), { t: 'fail', code: 'lookup.incomplete' });
    const ac = new AbortController();
    ac.abort();
    assert.deepEqual(await certMk([rows()]).go(() => null, ac.signal), { t: 'fail', code: 'run.stopped' });
  });

  it('승인 카드의 목록은 늘 새로 읽고, 신청 전에 처음 읽은 목록에 없던 신청을 서류 이름과 상관없이 알려 준다', async () => {
    const h = certMk([rows(app('1')), rows(app('3', { certDoc: '사업자등록증명' }), app('2'), app('1'))]);
    await h.go(() => null);
    assert.deepEqual(h.book.listedSince('s30'), []);
    assert.deepEqual(await takeBaseline(h.d, CERT.playbook, at<StepOf<'gate'>>('s20')), { ok: true });
    assert.deepEqual([[...h.book.baseline('s30')!], [...h.book.firstListed('s30')!], h.book.listedSince('s30')], [['2', '1'], ['1'], ['3', '2']]);
  });

  it('발급 확인: 새 신청이 처리 중이면 더 지켜보고, 거절이면 첫 조회에서 끝난다. 상한이나 [중지] 때 처리 중이면 그 행으로 committed(신청은 접수됐다)', async () => {
    const S = at<StepOf<'verify'>>('s30');
    const judged = async (script: LookupResult[], signal?: AbortSignal) => {
      const h = certMk(script);
      h.book.setBaseline('s30', new Set(['1']));
      h.book.markDispatched('s30', h.clock.now(), new Set());
      return { h, j: await judgeVerify(h.d, S, signal ? { signal } : {}) };
    };
    const refused = await judged([rows(app('2', { action: '처리(발급)불가', issued: '' }), app('1'))]);
    assert.deepEqual([refused.j, refused.h.lookup.reqs.length, refused.h.released()], [{ result: 'committed', ref: '2' }, 1, 1]);
    const slow = await judged([rows(app('2', WAITING), app('1')), rows(app('2'), app('1'))]);
    assert.deepEqual([slow.j, slow.h.lookup.reqs.length, slow.h.scope.vars.get('issueAction')], [{ result: 'committed', ref: '2' }, 2, '출력']);
    const cap = await judged([rows(app('2', WAITING), app('1'))]);
    assert.deepEqual([cap.j, cap.h.scope.vars.get('issueAction')], [{ result: 'committed', ref: '2' }, '']);
    assert.ok(cap.h.lookup.reqs.length > 3);
  });

  it('서류 이름: 한쪽에만 끝 괄호가 있으면 같은 서류로 보고, 괄호 안이 다르면 다른 서류다', () => {
    const ids = (listed: string, want: string) => [...matchingIds(CERT.selectors, [app('1', { certDoc: listed })], { certDoc: want })];
    assert.deepEqual(ids('납세증명서(국세완납증명)', '납세증명서'), ['1']);
    assert.deepEqual(ids('표준재무제표증명(개인,법인)', NAME), ['1']);
    assert.deepEqual(ids('납세증명서(해외이주용)', '납세증명서(국세완납증명)'), []);
    assert.deepEqual(ids('부가가치세과세표준증명', '부가가치세 과세표준증명'), ['1']);
  });
});

describe('고쳐서 발급했을 수 있는 건(nearIds)과 끝난 뒤 다시 읽기(judgeReverify)', () => {
  const ONE = [row('buyer', { counterpartBizNo: '123-45-67891' }), row('day', { issueDate: '2026.11.05' }), row('amount', { supplyAmount: '1,500,000', taxAmount: '150,000' })];
  const read = (script: LookupResult[], exclude: string[] = [], deadline = Infinity) => {
    const h = mk(script);
    return judgeReverify({ lookup: h.lookup, clock: h.clock, dict: DICT, strings: GOLDEN.strings, lookups: 2, intervalMs: 10, deadline }, S30, RB, new Set(exclude));
  };

  it('거래처가 같으면 날짜와 금액이 모두 달라도, 거래처만 다르면 날짜와 금액이 같을 때만 가까운 건이다', () => {
    assert.deepEqual([...nearIds(DICT, [row('same'), ...ONE, row('both', { issueDate: '2026.11.05', supplyAmount: '7' }), row('other', { counterpartBizNo: '123-45-67891', supplyAmount: '7' })], RB)].sort(), ['amount', 'both', 'buyer', 'day', 'same']);
  });

  it('정한 횟수를 모두 읽고 가까운 새 건도 없으면 absent, 있거나 다 읽지 못하면 unknown, 조회가 실패하면 failed', async () => {
    assert.deepEqual(await read([rows()]), { result: 'absent' });
    assert.deepEqual(await read([rows(...ONE)], ['buyer', 'day', 'amount']), { result: 'absent' });
    for (const r of ONE) assert.deepEqual(await read([rows(r)]), { result: 'unknown' }, r.approvalNo);
    assert.deepEqual(await read([rows(ONE[0]!), rows()]), { result: 'unknown' }, '한 번이라도 보였으면 없다고 하지 않는다');
    assert.deepEqual(await read([rows()], [], 0), { result: 'unknown' });
    assert.deepEqual(await read([rows(), failed()]), { result: 'failed', code: 'verify.lookup_failed' });
    assert.deepEqual(await read([rows(), rows(row('new'))]), { result: 'committed', ref: 'new' });
  });
});
