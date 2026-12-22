import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { chromium, type Page } from 'playwright-core';
import { expand, NodePool, parseRecording, privacyFindings, RECORD_PLACEHOLDER, recordingPrivacyFindings, recordingText, rescrubRecording, RunRecorder, type DomNode, type PooledNode } from '@sax/engine/record';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function slowPage(evalMs: number, snap: DomNode | null = null, openerMs = 0): { page: Page; click: (label: string) => void } {
  const queue: Array<Record<string, unknown>> = [];
  const page = {
    context: () => ctx,
    opener: async () => {
      await sleep(openerMs);
      return null;
    },
    on: () => page,
    off: () => page,
    isClosed: () => false,
    evaluate: async () => {
      const q = queue.splice(0);
      await sleep(evalMs);
      return { q: snap ? [...q, { k: 'snap', at: Date.now(), snap, url: 'https://hometax.go.kr/', title: '' }] : q };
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

  it('창이 열린 때는 창이 보인 때다: 여는 창(opener) 답이 늦어도 그 창의 첫 동작보다 앞이고, 닫기 전에 답이 안 왔어도 남는다', async () => {
    const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sax-rec-page-'));
    try {
      const rec = new RunRecorder({ dir, runId: 'run-page', flow: 'hometax.cert.vat_tax_base', version: '1.0.0', parts: { login: null, own: 'own' }, app: null, inputs: {}, profile: { bizNo: null }, pollMs: 1_000 });
      const { page, click } = slowPage(10, null, 300);
      await rec.attach(page);
      await sleep(20);
      click('예');
      await rec.close('success', null);
      const r = parseRecording(await fs.readFile(rec.path, 'utf8'));
      const opened = r.events.find((e) => e.k === 'page');
      const act = r.events.find((e) => e.k === 'act');
      assert.ok(opened && act, '창 열림과 동작이 다 남는다');
      assert.ok(opened.t < act.t, `창 ${opened.t} < 동작 ${act.t}`);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

const pageHtml = (body: string) => `<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`;

describe('녹화기 동작 앞 화면(ADR-099)', () => {
  it('두 번 읽는 사이에 바뀐 화면도 그 화면에서 누른 단추 앞에 남고, 엔진이 닫는 창의 마지막 단추도 남는다', async () => {
    const browser = await chromium.launch({ headless: true, executablePath: process.env.SAX_CHROMIUM ?? '/opt/pw-browsers/chromium', args: ['--no-sandbox'] }).catch(() => chromium.launch({ channel: 'chrome', headless: true }));
    const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sax-rec-acts-'));
    const closers: Array<() => Promise<void>> = [];
    try {
      const site = http.createServer((req, res) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(req.url === '/pop' ? pageHtml('<button id="c">선택</button>') : pageHtml(`<button id="a" onclick="document.body.innerHTML='<button id=b>신청하기</button>'">다음</button>`));
      });
      await new Promise<void>((ok) => site.listen(0, '127.0.0.1', ok));
      closers.push(() => new Promise<void>((ok) => site.close(() => ok())));
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      const rec = new RunRecorder({ dir, runId: 'run-acts', flow: 'hometax.cert.vat_tax_base', version: '1.0.0', parts: { login: null, own: 'own' }, app: null, inputs: {}, profile: { bizNo: null }, pollMs: 600_000 });
      await rec.attach(page);
      await page.goto(`http://127.0.0.1:${(site.address() as AddressInfo).port}/`);
      await rec.flush(page);
      await page.click('#a');
      await page.click('#b');
      const [pop] = await Promise.all([page.waitForEvent('popup'), page.evaluate(() => void window.open('/pop'))]);
      await pop.waitForLoadState('domcontentloaded');
      await pop.click('#c');
      await rec.flush(pop);
      await pop.close();
      await rec.close('success', null);
      const r = parseRecording(await fs.readFile(rec.path, 'utf8'));
      const seen = r.events.flatMap((e) => (e.k === 'act' ? [`${e.p} ${e.label}`] : e.k === 'snap' ? [`${e.p} ${JSON.stringify(expand(r.pool, e.root)).match(/"id":"(\w)"/g)?.join('') ?? ''}`] : []));
      assert.deepEqual(seen.filter((x) => x.startsWith('p0')), ['p0 "id":"a"', 'p0 다음', 'p0 "id":"b"', 'p0 신청하기']);
      assert.ok(seen.includes('p1 선택'), seen.join('\n'));
    } finally {
      await browser.close();
      for (const c of closers) await c();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

const LEAKY: DomNode = ['body', 0, '', ['div', { title: '담당 010-9876-5432' }, '', '연락처 이메일 dir.owner@gmail.com', ' 대리인 220-81-39938 ', '주민 900101-1234567', ' 문의 help@nts.go.kr']];

describe('녹화기 개인 값 지우기(ADR-099)', () => {
  it('사장님 정보에 없던 메일·휴대폰·사업자·주민 번호도 녹화 파일에 남지 않는다(공공기관 메일은 남김)', async () => {
    const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sax-rec-scrub-'));
    try {
      const rec = new RunRecorder({ dir, runId: 'run-scrub', flow: 'hometax.cert.biz_registration', version: '1.0.0', parts: { login: null, own: 'own' }, app: null, inputs: { memo: 'x@naver.com' }, profile: { bizNo: null }, pollMs: 1_000 });
      const { page, click } = slowPage(10, LEAKY);
      await rec.attach(page);
      click('010-1111-2222로 보내기');
      await rec.close('success', null);
      const text = await fs.readFile(rec.path, 'utf8');
      assert.deepEqual(recordingPrivacyFindings(text), []);
      const r = parseRecording(text);
      const snap = r.events.find((e) => e.k === 'snap');
      assert.ok(snap && snap.k === 'snap');
      assert.equal(JSON.stringify(expand(r.pool, snap.root)), JSON.stringify(['body', 0, '', ['div', { title: '담당 010-0000-0000' }, '', `연락처 이메일 ${RECORD_PLACEHOLDER.email}`, ' 대리인 234-56-78904 ', '주민 000000-0000000', ' 문의 help@nts.go.kr']]));
      assert.deepEqual(r.events.flatMap((e) => (e.k === 'act' ? [e.label] : [])), ['010-0000-0000로 보내기']);
      assert.deepEqual(r.head.inputs, { memo: RECORD_PLACEHOLDER.email });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('이미 남긴 녹화도 다시 지울 수 있다: 값만 바뀌고 화면·동작 순서는 그대로, 깨끗한 녹화는 그대로', () => {
    const head = { k: 'head', v: 1, runId: 'run-old', flow: 'hometax.cert.vat_tax_base', version: '1.1.5', parts: { login: null, own: 'own' }, started: '2026-12-22T00:00:00.000Z', app: null, inputs: {} } as const;
    const pool = new Map([['h1', ['body', 0, '', '이메일 dir.owner@gmail.com'] as never]]);
    const old = recordingText({
      head, pool,
      events: [
        { k: 'page', t: 0, p: 'p0', opener: null },
        { k: 'snap', t: 1, p: 'p0', url: 'https://hometax.go.kr/', title: '', root: 'h1' },
        { k: 'act', t: 2, p: 'p0', a: 'click', trusted: true, id: 'btn', path: '', tag: 'button', type: '', role: '', label: '신청하기' },
        { k: 'end', t: 3, status: 'success', code: null },
      ],
    });
    assert.deepEqual(recordingPrivacyFindings(old), ['메일 주소 dir…']);
    const fresh = rescrubRecording(old);
    assert.deepEqual(recordingPrivacyFindings(fresh), []);
    const r = parseRecording(fresh);
    assert.deepEqual(r.events.map((e) => e.k), ['page', 'snap', 'act', 'end']);
    const snap = r.events[1]!;
    assert.ok(snap.k === 'snap');
    assert.deepEqual(expand(r.pool, snap.root), ['body', 0, '', `이메일 ${RECORD_PLACEHOLDER.email}`]);
    assert.equal(rescrubRecording(fresh), fresh);
  });

  it('노드 해시·패키지 다이제스트 안의 숫자가 휴대폰 번호 모양이어도 개인 값이 아니다', () => {
    const pool = new Map<string, PooledNode>();
    const root = new NodePool().intern(['div', { class: 'row-11820' }, '', '합계'], (h, n) => void pool.set(h, n));
    assert.match(root, /0104333676/);
    const text = recordingText({
      head: { k: 'head', v: 1, runId: 'run-hash', flow: 'hometax.cert.biz_registration', version: '1.1.5', parts: { login: 'ab01012345678cde', own: root }, started: '2026-12-22T00:00:00.000Z', app: null, inputs: {} },
      pool,
      events: [{ k: 'snap', t: 1, p: 'p0', url: 'https://hometax.go.kr/', title: '', root }, { k: 'end', t: 2, status: 'success', code: null }],
    });
    assert.deepEqual(privacyFindings(text), ['휴대폰 번호 010…']);
    assert.deepEqual(recordingPrivacyFindings(text), []);
    assert.equal(rescrubRecording(text), text);
  });
});
