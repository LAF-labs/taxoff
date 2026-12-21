import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { Page } from 'playwright-core';
import { parseRecording, RunRecorder } from '@sax/engine/record';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function slowPage(evalMs: number): { page: Page; click: (label: string) => void } {
  const queue: Array<Record<string, unknown>> = [];
  const page = {
    context: () => ctx,
    opener: async () => null,
    on: () => page,
    off: () => page,
    isClosed: () => false,
    evaluate: async () => {
      const q = queue.splice(0);
      await sleep(evalMs);
      return { q, snap: null, url: 'https://hometax.go.kr/', title: '' };
    },
  };
  const ctx = { addInitScript: async () => null, on: () => ctx, off: () => ctx, pages: () => [page] };
  return {
    page: page as unknown as Page,
    click: (label) => void queue.push({ k: 'click', at: Date.now(), trusted: true, id: 'btn_yes', path: '', tag: 'input', type: 'button', role: '', label }),
  };
}

describe('녹화기 닫기(ADR-099)', () => {
  it('화면 읽기가 도는 중에 누른 마지막 단추도 녹화에 남는다: 닫기는 돌던 읽기를 기다렸다가 한 번 더 읽고 닫는다', async () => {
    const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sax-rec-close-'));
    try {
      const rec = new RunRecorder({ dir, runId: 'run-close', flow: 'hometax.cert.vat_tax_base', version: '1.0.0', parts: { login: null, own: 'own' }, app: null, inputs: {}, profile: { bizNo: null }, pollMs: 1_000 });
      const { page, click } = slowPage(150);
      await rec.attach(page);
      await sleep(10);
      click('예');
      await sleep(10);
      await rec.close('success', null);
      const r = parseRecording(await fs.readFile(rec.path, 'utf8'));
      assert.deepEqual(r.events.flatMap((e) => (e.k === 'act' ? [e.label] : [])), ['예']);
      assert.equal(r.events.at(-1)?.k, 'end');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
