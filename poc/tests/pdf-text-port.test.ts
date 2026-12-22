import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import type { PortLike } from '@sax/platform';
import { isPdfTextMessage, pdfTextResponder, type PdfTextReader } from '../apps/desktop/src/pdf-text-host.ts';
import { portPdfText } from '../packages/engine/src/pdf-text.ts';

const BYTES = new Uint8Array([1, 2, 3]);

function wire(reader: () => PdfTextReader | null) {
  let toEngine: (m: unknown) => void = () => {};
  const sent: unknown[] = [];
  const failed: string[] = [];
  const respond = pdfTextResponder({ reader, post: (r) => toEngine(r), failed: (code) => failed.push(code) });
  const port: PortLike = {
    postMessage: (m) => {
      sent.push(m);
      if (isPdfTextMessage(m)) respond(m);
    },
    onMessage: (fn) => void (toEngine = fn),
    close: () => {},
  };
  return { port, sent, failed, push: (m: unknown) => toEngine(m) };
}

describe('PDF 글자 읽기: 엔진 ↔ main', () => {
  it('엔진이 넘긴 파일의 글자를 받는다', async () => {
    const w = wire(() => async (b) => `글자 ${b.length}`);
    assert.equal(await portPdfText(w.port)(BYTES), '글자 3');
    assert.deepEqual(w.failed, []);
  });

  it('읽는 쪽이 없거나 던지면 null이고, 로그에는 이유 코드만 간다', async () => {
    const none = wire(() => null);
    assert.equal(await portPdfText(none.port)(BYTES), null);
    const throws = wire(() => () => Promise.reject(Object.assign(new Error('990101-1234567'), { code: 'memory_limit' })));
    assert.equal(await portPdfText(throws.port)(BYTES), null);
    const odd = wire(() => () => Promise.reject(new Error('990101-1234567')));
    assert.equal(await portPdfText(odd.port)(BYTES), null);
    assert.deepEqual([none.failed, throws.failed, odd.failed], [['no_reader'], ['memory_limit'], ['error']]);
  });

  it('답이 없으면 정해진 시간 뒤 null이고, 다른 번호와 다른 메시지는 답이 아니다', async () => {
    let toEngine: (m: unknown) => void = () => {};
    const sent: Array<{ id: number }> = [];
    const read = portPdfText({ postMessage: (m) => void sent.push(m as { id: number }), onMessage: (fn) => void (toEngine = fn), close: () => {} }, { timeoutMs: 40 });
    assert.equal(await read(BYTES), null);
    const p = read(BYTES);
    const { id } = sent.at(-1)!;
    toEngine({ t: 'pdf.text.result', id: id + 1, text: '다른 것' });
    toEngine({ t: 'lock.result', id, ok: true, held: true });
    toEngine({ t: 'pdf.text.result', id, text: '맞는 것' });
    assert.equal(await p, '맞는 것');
  });

  it('배선(소스 검사): 엔진은 받은 증명서를 읽을 때 이 길을 쓰고, 셸은 격리 창으로 글자 층만 읽는다', () => {
    const src = (f: string) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    const entry = src('packages/engine/src/entry.ts');
    for (const line of ['const pdfText = auth ? portPdfText(auth) : null;', '...(pdfText ? { text: pdfText } : {}),', 'other: (bytes, o) => data!.documents.importOtherCert(bytes, o),', 'certPaper: pdf,']) assert.ok(entry.includes(line), line);
    assert.ok(src('apps/desktop/src/shell-app.ts').includes('host.setPdfText(async (b) => (await parsePdfInSandbox(b, { ocrPages: 0 })).text);'));
  });
});
