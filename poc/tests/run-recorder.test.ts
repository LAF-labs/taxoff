import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import vm from 'node:vm';
import { chromium, type Page } from 'playwright-core';
import { KEYPAD_LABEL_JS, keypadKeyOf, keypadOnlyName } from '@sax/vault/keypad';
import { expand, NodePool, parseRecording, privacyFindings, RECORD_PLACEHOLDER, recordingPrivacyFindings, recordingText, rescrubRecording, RunRecorder, secretActFindings, type DomNode, type PooledNode, type RecEvent } from '@sax/engine/record';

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
    url: () => 'https://hometax.go.kr/serp/clipreport.do',
    evaluate: async () => {
      const q = queue.splice(0);
      await sleep(evalMs);
      return { q: snap ? [...q, { k: 'snap', at: Date.now(), snap, url: 'https://hometax.go.kr/', title: '' }] : q };
    },
  };
  const ctx = { on: () => ctx, off: () => ctx, pages: () => [page] };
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

  it('화면을 한 번도 읽지 못한 창도 주소는 남는다(곧 닫힌 원본 뷰어)', async () => {
    const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sax-rec-url-'));
    try {
      const make = async (runId: string, snap: DomNode | null) => {
        const rec = new RunRecorder({ dir, runId, flow: 'hometax.cert.vat_tax_base', version: '1.0.0', parts: { login: null, own: 'own' }, app: null, inputs: {}, profile: { bizNo: null }, pollMs: 1_000 });
        await rec.attach(slowPage(5, snap).page);
        await sleep(20);
        await rec.close('success', null);
        return parseRecording(await fs.readFile(rec.path, 'utf8')).events.flatMap((e) => (e.k === 'nav' || e.k === 'snap' ? [`${e.k} ${e.url}`] : []));
      };
      assert.deepEqual(await make('run-blind', null), ['nav https://hometax.go.kr/serp/clipreport.do']);
      assert.deepEqual(await make('run-seen', ['html', 0, '']), ['snap https://hometax.go.kr/'], '화면을 남긴 창에는 더 적지 않는다');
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

  it('화면 읽기의 답을 기다리는 중에 새 화면이 열려도 그 화면에서 처음 채운 칸이 남는다', async () => {
    const browser = await chromium.launch({ headless: true, executablePath: process.env.SAX_CHROMIUM ?? '/opt/pw-browsers/chromium', args: ['--no-sandbox'] }).catch(() => chromium.launch({ channel: 'chrome', headless: true }));
    const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sax-rec-load-'));
    try {
      const page = await (await browser.newContext()).newPage();
      const rec = new RunRecorder({ dir, runId: 'run-load', flow: 'hometax.cert.vat_tax_base', version: '1.0.0', parts: { login: null, own: 'own' }, app: null, inputs: {}, profile: { bizNo: null }, pollMs: 600_000 });
      const url = (body: string) => `data:text/html;charset=utf-8,${encodeURIComponent(pageHtml(body))}`;
      await page.goto(url('<p>앞 화면</p>'));
      await rec.attach(page);
      await rec.flush(page);
      const evaluate = page.evaluate.bind(page) as (x: string) => Promise<unknown>;
      let answer = () => {};
      const held = new Promise<void>((ok) => (answer = ok));
      Object.assign(page, { evaluate: (x: string) => evaluate(x).finally(() => held) });
      const reading = rec.flush(page);
      await page.goto(url('<select id="use" title="사용용도"><option>선택</option><option>기타</option></select>'));
      answer();
      await reading;
      const ready = `!!(window[Symbol.for('sax.rec')] || {}).on`;
      for (let i = 0; i < 30 && !(await evaluate(ready)); i++) await sleep(100);
      await page.selectOption('#use', '기타');
      await rec.close('success', null);
      const r = parseRecording(await fs.readFile(rec.path, 'utf8'));
      assert.deepEqual(r.events.flatMap((e) => (e.k === 'act' && e.a === 'change' ? [e.id] : [])), ['use']);
    } finally {
      await browser.close();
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

  it('요청은 칸 이름만 남는다: 홈택스가 JSON 뒤에 붙이는 글이 있어도, 읽지 못한 본문이어도 값은 남지 않는다', async () => {
    const browser = await chromium.launch({ headless: true, executablePath: process.env.SAX_CHROMIUM ?? '/opt/pw-browsers/chromium', args: ['--no-sandbox'] }).catch(() => chromium.launch({ channel: 'chrome', headless: true }));
    const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sax-rec-body-'));
    const site = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(pageHtml('<button id="a">다음</button>'));
    });
    try {
      await new Promise<void>((ok) => site.listen(0, '127.0.0.1', ok));
      const page = await browser.newPage();
      const rec = new RunRecorder({ dir, runId: 'run-body', flow: 'hometax.cert.vat_tax_base', version: '1.0.0', parts: { login: null, own: 'own' }, app: null, inputs: {}, profile: { bizNo: null }, pollMs: 600_000 });
      await rec.attach(page);
      await page.goto(`http://127.0.0.1:${(site.address() as AddressInfo).port}/`);
      const json = '{"strtYm":"202501","aplcVO":{"fnm":"홍길순","adr":"가나시 다라로 1","가나다":"x"}}';
      await page.evaluate(async (bodies) => {
        for (const body of bodies) await fetch('/wqAction.do?actionId=ATTRNABA086A01', { method: 'POST', body }).then((r) => r.text());
      }, [`${json}<nts<nts>nts>50Zabc`, `${json}?`, '홍길순=1&userId=x', '9001011234567']);
      await rec.close('success', null);
      const text = await fs.readFile(rec.path, 'utf8');
      assert.ok(!/홍길순|다라로|9001011/.test(text));
      assert.deepEqual(parseRecording(text).events.flatMap((e) => (e.k === 'net' && e.m === 'POST' ? [e.keys] : [])), [['strtYm', 'aplcVO', 'aplcVO.fnm', 'aplcVO.adr'], [], ['userId'], []]);
      assert.deepEqual(recordingPrivacyFindings(text), []);
    } finally {
      await browser.close();
      await new Promise<void>((ok) => site.close(() => ok()));
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('요청 본문이나 다른 사업자의 표 줄이 남은 녹화를 찾고, 다시 지우면 칸 이름과 자리만 남는다', () => {
    const pool = new Map<string, PooledNode>();
    const row: DomNode = ['tr', 0, '', ['td', 0, '', ['label', 0, '', '234-56-78904 라마상회 홍길순 1,100,000 sales@example.org']], ['td', { title: '라마상회' }, '', '라마상회']];
    const mine: DomNode = ['tr', 0, '', ['td', 0, '', '123-45-67891'], ['td', 0, '', '가나다컴퍼니 001213-*******'], ['td', 0, '', '서울특별시 가나구 가나로 1 다라마빌딩 3층(바사동)'], ['td', 0, '', '대전광역시 유성구 가나동 12-3 401호']];
    const root = new NodePool().intern(['table', 0, '', row, mine], (h, n) => void pool.set(h, n));
    const old = recordingText({
      head: { k: 'head', v: 1, runId: 'run-body', flow: 'hometax.cert.tax_paid_history', version: '1.0.4', parts: { login: null, own: 'own' }, started: '2026-12-22T00:00:00.000Z', app: null, inputs: {} },
      pool,
      events: [
        { k: 'net', t: 1, p: 'p0', m: 'POST', url: 'https://hometax.go.kr/wqAction.do', rt: 'xhr', s: 200, ct: 'application/json', action: null, keys: ['{"cvaKndCd":"B0005","fnm":"홍길순"}<nts<nts>nts>19abc'] },
        { k: 'snap', t: 2, p: 'p0', url: 'https://hometax.go.kr/', title: '', root },
        { k: 'end', t: 3, status: 'success', code: null },
      ],
    });
    assert.deepEqual(recordingPrivacyFindings(old), ['가린 주민번호의 생년월일 001…', '주소 서울특…', '주소 대전광…', '요청 본문', '다른 사업자의 줄']);
    const fresh = rescrubRecording(old);
    assert.deepEqual(recordingPrivacyFindings(fresh), []);
    const r = parseRecording(fresh);
    assert.deepEqual(r.events.flatMap((e) => (e.k === 'net' ? e.keys : [])), ['cvaKndCd', 'fnm']);
    const snap = r.events.find((e) => e.k === 'snap')!;
    assert.ok(snap.k === 'snap');
    assert.deepEqual(expand(r.pool, snap.root), ['table', 0, '',
      ['tr', 0, '', ['td', 0, '', ['label', 0, '', `234-56-78904 가가가가 가가가 0,000,000 ${RECORD_PLACEHOLDER.email}`]], ['td', { title: '가가가가' }, '', '가가가가']],
      ['tr', 0, '', ['td', 0, '', '123-45-67891'], ['td', 0, '', '가나다컴퍼니 000000-*******'], ['td', 0, '', RECORD_PLACEHOLDER.address], ['td', 0, '', RECORD_PLACEHOLDER.address]]]);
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

const SYMBOL_KEYS = [['느낌표', '!'], ['골뱅이', '@'], ['우물표시', '#'], ['달러표시', '$'], ['퍼센트', '%'], ['윗꺽쇠', '^'], ['앰퍼센드', '&amp;'], ['별표', '*'], ['소괄호열기', '('], ['소괄호닫기', ')'], ['왼쪽 쉬프트', '⇧'], ['한개지움', '←']];
const KEYPAD_PAGE = pageHtml([
  '<input id="pw" type="password">',
  '<div class="transkey_div" id="tk">', ...'5803916472'.split('').map((d) => `<button>${d}</button>`), '</div>',
  '<div id="pad">', ...'4071852963ab'.split('').map((d) => `<button aria-label="숫자${d}">${d}</button>`), '</div>',
  '<div id="sym">', ...SYMBOL_KEYS.map(([name, text]) => `<button aria-label="${name}">${text}</button>`), '</div>',
  '<div id="pages"><a href="#">이전 &lt;</a>', ...'123456789'.split('').map((d) => `<a href="#">${d}</a>`), '<a href="#">10</a><a href="#">다음 &gt;</a></div>',
  '<table id="cal"><tr><th>일</th><th>월</th></tr><tr>', ...'1234567'.split('').map((d) => `<td><a href="#">${d}</a></td>`), '</tr></table>',
  '<button id="go">조회</button>',
].join(''));

describe('녹화기 비밀 입력(보안 검토 2026-12-22)', () => {
  it('비밀번호 칸·화면 키패드(이름표가 있든 없든) 동작은 남지 않고, 쪽 번호·달력·보통 단추는 남는다. 녹화가 끝난 뒤 그 창의 동작은 다음 녹화에 섞이지 않는다', async () => {
    const browser = await chromium.launch({ headless: true, executablePath: process.env.SAX_CHROMIUM ?? '/opt/pw-browsers/chromium', args: ['--no-sandbox'] }).catch(() => chromium.launch({ channel: 'chrome', headless: true }));
    const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sax-rec-secret-'));
    const closers: Array<() => Promise<void>> = [];
    try {
      const site = http.createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(KEYPAD_PAGE);
      });
      await new Promise<void>((ok) => site.listen(0, '127.0.0.1', ok));
      closers.push(() => new Promise<void>((ok) => site.close(() => ok())));
      const page = await (await browser.newContext()).newPage();
      const make = (runId: string) => new RunRecorder({ dir, runId, flow: 'hometax.cert.vat_tax_base', version: '1.0.0', parts: { login: null, own: 'own' }, app: null, inputs: {}, profile: { bizNo: null }, pollMs: 600_000 });
      const acts = async (rec: RunRecorder) => parseRecording(await fs.readFile(rec.path, 'utf8')).events.flatMap((e) => (e.k === 'act' ? [`${e.a} ${e.label}`] : []));
      const rec = make('run-secret');
      await rec.attach(page);
      await page.goto(`http://127.0.0.1:${(site.address() as AddressInfo).port}/`);
      await rec.flush(page);
      await page.click('#pw');
      await page.keyboard.type('a1');
      for (const d of '1590') await page.click(`#tk button:text-is("${d}")`);
      for (const d of '2468') await page.click(`#pad button[aria-label="숫자${d}"]`);
      for (const name of ['느낌표', '왼쪽 쉬프트', '골뱅이']) await page.click(`#sym button[aria-label="${name}"]`);
      await page.click('#pages a:text-is("3")');
      await page.click('#pages a:text-is("다음 >")');
      await page.click('#cal a:text-is("5")');
      await page.click('#go');
      await rec.close('success', null);
      assert.deepEqual(await acts(rec), ['click 3', 'click 다음 >', 'click 5', 'click 조회']);
      assert.deepEqual(recordingPrivacyFindings(await fs.readFile(rec.path, 'utf8')), []);

      for (const d of '1357') await page.click(`#tk button:text-is("${d}")`);
      await page.click('#pages a:text-is("2")');
      const next = make('run-next');
      await next.attach(page);
      await next.flush(page);
      await page.click('#go');
      await next.close('success', null);
      assert.deepEqual(await acts(next), ['click 조회']);
    } finally {
      await browser.close();
      for (const c of closers) await c();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('비밀을 넣는 스텝 동안의 키 이름·이름 없는 단추 누름과, 녹화를 시작하기 전에 쌓인 동작은 남지 않는다', async () => {
    const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sax-rec-step-'));
    try {
      const { page, click } = slowPage(5);
      click('7');
      await sleep(5);
      const rec = new RunRecorder({ dir, runId: 'run-step', flow: 'hometax.cert.vat_tax_base', version: '1.0.0', parts: { login: null, own: 'own' }, app: null, inputs: {}, profile: { bizNo: null }, pollMs: 1_000 });
      await rec.attach(page);
      rec.step('step.started', 's4g', 'human');
      for (const l of ['7', '숫자2', '', '확인']) click(l);
      await rec.flush(page);
      rec.step('step.finished', 's4g', 'human');
      await sleep(5);
      click('3');
      await rec.close('success', null);
      const text = await fs.readFile(rec.path, 'utf8');
      assert.deepEqual(parseRecording(text).events.flatMap((e) => (e.k === 'act' ? [e.label] : [])), ['확인', '3']);
      assert.deepEqual(secretActFindings(text), []);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('페이지와 녹화 점검은 금고의 키패드 키 이름 표 하나로 같은 답을 낸다', () => {
    const [pageKeyOf, pageOnlyName] = vm.runInNewContext(`${KEYPAD_LABEL_JS}; [__saxKeypadKeyOf, __saxKeypadOnlyName]`) as [(l: string) => string | null, (l: string) => boolean];
    const labels = ['7', 'q', '숫자4', '숫자 4', '소문자 q', '대문자 Q', '느낌표', '골뱅이', '빈칸', '공백', '왼쪽 쉬프트', 'Shift', '특수문자', '한개지움', '이전 <', '다음 >', '조회', '10', '', 'toString', '하드디스크·브라우저'];
    for (const l of labels) {
      assert.equal(pageKeyOf(l), keypadKeyOf(l), l);
      assert.equal(pageOnlyName(l), keypadOnlyName(l), l);
    }
    assert.deepEqual(['느낌표', '골뱅이', '숫자 4', '왼쪽 쉬프트', '조회', '10', 'toString'].map(keypadKeyOf), ['!', '@', '4', '왼쪽 쉬프트', null, null, null]);
    assert.deepEqual(['골뱅이', '왼쪽 쉬프트', '한개지움', '이전 <', '숫자4'].map(keypadOnlyName), [true, true, true, false, false]);
  });

  it('녹화 점검은 키패드·비밀번호 입력이 남은 녹화를 찾고 누른 글은 옮기지 않는다. 쪽 번호를 차례로 누른 것은 아니다', () => {
    const head = { k: 'head', v: 1, runId: 'run-keys', flow: 'hometax.cert.vat_tax_base', version: '1.1.5', parts: { login: null, own: 'own' }, started: '2026-12-22T00:00:00.000Z', app: null, inputs: {} } as const;
    const act = (t: number, label: string, more: Partial<Extract<RecEvent, { k: 'act' }>> = {}): RecEvent => ({ k: 'act', t, p: 'p0', a: 'click', trusted: true, id: 'box', path: 'a:1', tag: 'a', type: '', role: '', label, ...more });
    const text = (events: RecEvent[]) => recordingText({ head, pool: new Map(), events: events as never });
    const typed = text(['k', '7', 'q', '2'].map((l, i) => act(100 + i * 300, l)));
    assert.deepEqual(secretActFindings(typed), ['키패드·비밀번호 입력']);
    assert.ok(!recordingPrivacyFindings(typed).join(' ').match(/[k7q2]/), '찾은 것에 누른 글이 없다');
    assert.deepEqual(secretActFindings(text(['느낌표', '왼쪽 쉬프트', '골뱅이', '숫자 4'].map((l, i) => act(100 + i * 300, l)))), ['키패드·비밀번호 입력']);
    assert.deepEqual(secretActFindings(text([
      { k: 'step', t: 10, name: 'step.started', stepId: 's4g', type: 'human', code: null },
      act(20, '골뱅이', { id: 'sym', path: 'button:3' }),
      { k: 'step', t: 30, name: 'step.finished', stepId: 's4g', type: 'human', code: null },
    ])), ['키패드·비밀번호 입력']);
    assert.deepEqual(secretActFindings(text(['1', '2', '3', '4', '5'].map((l, i) => act(100 + i * 300, l)))), []);
    assert.deepEqual(secretActFindings(text(['7', '2', '9'].map((l, i) => act(100 + i * 5_000, l)))), []);
    assert.deepEqual(secretActFindings(text([act(5, '', { a: 'input', type: 'password', label: '' })])), ['키패드·비밀번호 입력']);
    assert.deepEqual(secretActFindings(text([act(5, '확인', { id: 'nppfs-keypad-pw' })])), ['키패드·비밀번호 입력']);
    assert.deepEqual(secretActFindings(text([act(-50, '')])), ['키패드·비밀번호 입력']);
    assert.deepEqual(secretActFindings(text([
      { k: 'step', t: 10, name: 'step.started', stepId: 's4g', type: 'human', code: null },
      act(20, '숫자5'),
      { k: 'step', t: 30, name: 'step.finished', stepId: 's4g', type: 'human', code: null },
    ])), ['키패드·비밀번호 입력']);
    assert.deepEqual(secretActFindings(text([act(-50, '하드디스크·브라우저', { id: 'stg_hdd', path: '' }), act(20, '숫자5')])), []);
  });
});
