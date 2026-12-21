import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { LOGIN_END_STEP } from '@sax/engine/core';
import { parseRecording, privacyFindings, RECORD_PLACEHOLDER, type Recording } from '@sax/engine/record';
import { HOMETAX_CERT_IDS } from './cert-fixture-package.ts';
import { startReplay } from './hometax-replay.ts';
import { startCertRunner, type CertRunner } from './replay-run.ts';

const DIR = process.env.SAX_RECORDINGS ?? '';
const MISSING: readonly string[] = JSON.parse(fs.readFileSync(new URL('./recordings-missing.json', import.meta.url), 'utf8'));

const files = (d: string): string[] =>
  fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : e.name.endsWith('.jsonl') ? [path.join(d, e.name)] : [])).sort() : [];

const recordings = files(DIR).map((f) => ({ file: path.relative(DIR, f), text: fs.readFileSync(f, 'utf8') }));
const ended = (r: Recording) => r.events.find((e) => e.k === 'end');

describe('실홈택스 녹화로 지금 패키지 돌려 보기(ADR-098)', { skip: !DIR && !process.env.CI ? 'SAX_RECORDINGS 없음(CI는 꼭 받는다)' : false }, () => {
  let runner: CertRunner;

  before(async () => {
    if (!recordings.length) return;
    runner = await startCertRunner();
    runner.profile({ bizNo: RECORD_PLACEHOLDER.bizNo, name: RECORD_PLACEHOLDER.name, repName: RECORD_PLACEHOLDER.repName });
  });

  after(async () => {
    await runner?.close();
  });

  it('녹화 폴더가 있다(LAF-labs/taxoff-recordings를 받아 SAX_RECORDINGS=<받은 곳>/hometax)', () => {
    assert.ok(DIR && fs.existsSync(DIR), `SAX_RECORDINGS=${DIR || '(없음)'}`);
  });

  it('실홈택스에서 발급까지 간 녹화가 없는 증명 패키지 목록(recordings-missing.json)이 실제와 같다', () => {
    const proven = new Set(recordings.map((r) => parseRecording(r.text)).filter((r) => ended(r)?.status === 'success').map((r) => r.head.flow));
    assert.deepEqual(HOMETAX_CERT_IDS.filter((id) => !proven.has(id)), [...MISSING].sort(), '녹화가 생긴 패키지는 목록에서 빼고, 새 패키지는 맥에서 녹화하거나 목록에 넣는다');
  });

  for (const r of recordings) {
    it(`${r.file}: 개인·사업자 값이 없다`, () => {
      assert.deepEqual(privacyFindings(r.text), []);
    });

    it(`${r.file}: 지금 패키지로 재생하면 녹화와 같은 끝까지 간다`, async () => {
      const rec = parseRecording(r.text);
      assert.ok(HOMETAX_CERT_IDS.includes(rec.head.flow), `${rec.head.flow}는 홈택스 증명 패키지가 아니다`);
      const start = rec.events.find((e) => e.k === 'step' && e.name === 'step.started' && e.stepId === LOGIN_END_STEP);
      assert.ok(start && 't' in start, '로그인 뒤 첫 스텝이 녹화에 있다');
      const end = ended(rec);
      assert.ok(end, '끝난 녹화');
      const replay = await startReplay(rec, { from: start.t });
      try {
        const got = await runner.run({ origin: replay.origin, productId: rec.head.flow, inputs: rec.head.inputs as Record<string, unknown>, replay: true });
        assert.deepEqual(replay.violations, []);
        assert.deepEqual([got.status, got.code ?? null], [end.status, end.code]);
        assert.deepEqual(replay.unreached(), []);
        assert.deepEqual(replay.unopened(), []);
      } finally {
        await replay.close();
      }
    });
  }
});
