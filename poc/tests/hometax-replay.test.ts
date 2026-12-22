import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { parseRecording, recordingPrivacyFindings, RECORD_PLACEHOLDER, type Recording } from '@sax/engine/record';
import { startCertFixture, type CertFixture } from './cert-fixture.ts';
import { CERT_PRODUCT_IDS, PLAYBOOKS_DIR } from './cert-fixture-package.ts';
import { isFieldAct, startReplay } from './hometax-replay.ts';
import { checkRecordings } from './recording-replay.ts';
import { startCertRunner, type CertRunner } from './replay-run.ts';

const OWNER = { bizNo: '2208139938', name: '나의상호', repName: '홍길동' };
const H08 = CERT_PRODUCT_IDS['H-08'];
const INPUTS = { purpose: '대출용', submitTo: '금융기관', periodStartYear: '2025', periodStartHalf: '1기', periodEndYear: '2025', periodEndHalf: '2기' };

describe('녹화 재생 가짜 홈택스(ADR-099): 가짜 민원증명 실행을 녹화하고 그 녹화로 다시 돌린다', () => {
  let fx: CertFixture;
  let runner: CertRunner;
  let dir: string;
  let recording: Recording;
  let recordingText: string;

  before(async () => {
    fx = await startCertFixture({ supplier: { bizNo: OWNER.bizNo, name: OWNER.name } });
    runner = await startCertRunner();
    dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sax-replay-'));
  });

  after(async () => {
    await runner?.close();
    await fx?.close();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  });

  it('녹화: 가짜 홈택스 H-08 실행의 모든 창·동작이 남고 사장님 상호·번호는 자리값으로 바뀐다', async () => {
    runner.profile(OWNER);
    const end = await runner.run({ origin: fx.origin, productId: H08, inputs: INPUTS, record: dir });
    assert.equal(end.status, 'success');
    const text = await fs.readFile(path.join(dir, `${end.runId}.jsonl`), 'utf8');
    recording = parseRecording(text);
    recordingText = text;
    assert.equal(recording.head.flow, 'fixture.cert.vat_tax_base');
    const buttons = recording.events.flatMap((e) => (e.k === 'act' && !isFieldAct(e) ? [`${e.p} ${e.label}`] : []));
    assert.deepEqual(buttons, ['p0 신청하기', 'p0 신청하기', 'p0 출력', 'p0 예'], '발급 확인 조회는 아무것도 누르지 않고, 신청과 신청 확인 창의 신청하기, 출력, 예를 한 번씩');
    for (const v of [OWNER.name, OWNER.bizNo, '220-81-39938']) assert.ok(!text.includes(v), `녹화에 사장님 값 ${v}가 없다`);
    assert.ok(text.includes(RECORD_PLACEHOLDER.name) && text.includes('123-45-67891'), '그 자리에 자리값');
    assert.deepEqual(recordingPrivacyFindings(text), []);
  });

  it('재생: 같은 패키지는 녹화대로 끝까지 간다(어긋남 없음, 녹화의 단추를 모두 누르고 창을 모두 염)', async () => {
    runner.profile({ bizNo: RECORD_PLACEHOLDER.bizNo, name: RECORD_PLACEHOLDER.name, repName: RECORD_PLACEHOLDER.repName });
    const replay = await startReplay(recording, { from: 0 });
    try {
      const end = await runner.run({ origin: replay.origin, productId: H08, inputs: INPUTS });
      assert.deepEqual(replay.violations, []);
      assert.equal(end.status, 'success');
      assert.deepEqual(replay.unreached(), []);
      assert.deepEqual(replay.unopened(), []);
    } finally {
      await replay.close();
    }
  });

  it('재생: 녹화와 다른 단추(위변조 경고에서 「아니요」)를 누르는 패키지는 그 자리에서 어긋남으로 걸린다', async () => {
    const replay = await startReplay(recording, { from: 0 });
    try {
      const end = await runner.run({
        origin: replay.origin, productId: H08, inputs: INPUTS,
        mutate: (f) => {
          const e = f.selectors.entries['fixture.cert.result.warn.yes'];
          assert.ok(e, '경고 「예」 셀렉터');
          e.candidates = [{ kind: 'css', value: '#mf_txppWframe_UTECAAP0A024_wframe_btn_no' }];
          e.namePattern = '^아니요$';
        },
      });
      assert.equal(replay.violations.length, 1, replay.violations.join('\n'));
      assert.match(replay.violations[0]!, /녹화에 없는 동작 click input\[button\]#mf_txppWframe_UTECAAP0A024_wframe_btn_no 「아니요」 \(녹화의 다음 동작: click input\[button\]#mf_txppWframe_UTECAAP0A024_wframe_btn_yes 「예」\)/);
      assert.deepEqual(replay.unreached(), ['p0: click input[button]#mf_txppWframe_UTECAAP0A024_wframe_btn_yes 「예」']);
      assert.deepEqual(replay.unopened().map((w) => w.replace(/^p\d+ /, '')), ['/serp/clipreport.do'], '「예」를 안 눌렀으니 원본 뷰어도 안 열렸다');
      assert.notEqual(end.status, 'success', '뷰어가 없으니 원본 PDF도 없다');
    } finally {
      await replay.close();
    }
  });
  it('게시 관문의 재생(checkRecordings): 녹화 폴더의 녹화를 패키지 폴더의 패키지로 돌리고, 녹화와 다르게 움직이는 패키지는 실패로 알린다', async () => {
    const recs = path.join(dir, 'recs', H08);
    await fs.mkdir(recs, { recursive: true });
    const [head, ...rest] = recordingText.split('\n');
    await fs.writeFile(path.join(recs, 'stand-in.jsonl'), [JSON.stringify({ ...JSON.parse(head!), flow: H08 }), ...rest].join('\n'));
    const [ok] = await checkRecordings({ recordings: path.join(dir, 'recs'), packagesDir: PLAYBOOKS_DIR });
    assert.deepEqual({ ...ok, own: '' }, { file: `${H08}/stand-in.jsonl`, flow: H08, own: '', real: false, end: 'success', committed: true, ok: true, problems: [] });

    const pkgs = path.join(dir, 'pkgs');
    await fs.cp(PLAYBOOKS_DIR, pkgs, { recursive: true });
    const sel = path.join(pkgs, H08, 'selectors.json');
    const f = JSON.parse(await fs.readFile(sel, 'utf8')) as { entries: Record<string, { candidates: unknown[]; namePattern: string }> };
    f.entries['hometax.cert.result.warn.yes'] = { ...f.entries['hometax.cert.result.warn.yes']!, candidates: [{ kind: 'css', value: '#mf_txppWframe_UTECAAP0A024_wframe_btn_no' }], namePattern: '^아니요$' };
    await fs.writeFile(sel, JSON.stringify(f));
    const [bad] = await checkRecordings({ recordings: path.join(dir, 'recs'), packagesDir: pkgs, only: [H08] });
    assert.equal(bad!.ok, false);
    assert.ok(bad!.problems.some((p) => p.includes('녹화에 없는 동작 click input[button]#mf_txppWframe_UTECAAP0A024_wframe_btn_no')), bad!.problems.join('\n'));
    assert.deepEqual(await checkRecordings({ recordings: path.join(dir, 'recs'), packagesDir: pkgs, only: ['hometax.cert.closure'] }), []);
  });
});
