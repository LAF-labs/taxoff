import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import {
  BizVerifier, connectRunBrowser, DataService, fixturePortal, RunService,
  type GatePortMessage, type GateRequest, type IrPackage, type LocalApproval, type RunEvent,
} from '@sax/engine';
import { APPROVAL_SUMMARIES, FIXTURE_PORTAL, fixtureOriginGrant, loadPackage, type LoadedPackage, type PackageFiles, type PdfPort } from '@sax/engine/core';
import { BUNDLE_ALLOWLIST } from '@sax/model';
import { FileCipher, openDatabase, type Db } from '@sax/db';
import { Egress } from '@sax/net';
import { FileEventLog } from '@sax/platform';
import type { Page } from 'playwright-core';
import { GOV24_DOCS, gov24HistoryPackage, gov24Package } from '../scripts/playbooks/gov24-certificate.ts';
import { bundleOutcomes, signPackage, testKeys } from './core-fixtures.ts';
import { vaultSimpleAuth } from '../packages/engine/src/run/simple-auth.ts';
import { VaultPdfPort } from '../packages/engine/src/driver/pdf.ts';
import { startHarness, stopLeftover, testPolicy, type Harness } from './harness.ts';

const viewer = (button: boolean) => `<!doctype html><title>문서출력</title><style>html { overflow: hidden } body { margin: 40px } img { max-width: 20px }</style><header>정부24 <a href="#none" id="btnPrint" style="display:none"><img alt="인쇄" src="/paper.svg"></a><input id="tbTotalPages" value="0"></header><iframe id="viewerFrame" src="/ezpdfwebviewer/viewer" width="800" height="600"></iframe><script>
let printCnt = -1;
onload = () => setTimeout(() => {
  const view = document.getElementById('viewerFrame').contentWindow;
  for (const w of [window, view]) w.addEventListener('afterprint', () => { if (printCnt < 0) { printCnt = 0; fetch('/prdocOtptHstryReg', { method: 'PUT' }).then(() => { printCnt = 1; }); } });
  document.getElementById('btnPrint').onclick = () => view.print();
  document.getElementById('btnPrint').style.display = '${button ? '' : 'none'}';
  document.getElementById('tbTotalPages').value = '2';
}, 500);</script>`;
const viewerFrame = `<!doctype html><style>#printContainer { display: none } @media print { #screen { display: none } #printContainer { display: block } }</style><div id="screen">열람용<canvas></canvas></div><div id="printContainer"></div><script>
const print = window.print;
const pdfViewer = { pageViewsReady: false };
window.PDFViewerApplication = { pdfViewer };
setTimeout(() => { pdfViewer.pageViewsReady = true; }, 1500);
const box = document.getElementById('printContainer');
const image = (src) => new Promise((done) => { const i = new Image(); i.onload = () => done(i); i.src = src; });
window.print = async () => {
  if (!pdfViewer.pageViewsReady) return;
  for (const n of [1, 2]) {
    const c = Object.assign(document.createElement('canvas'), { width: 595, height: 842 });
    Object.assign(c.getContext('2d'), { font: '60px serif' }).fillText('PAPER ' + n, 100, 100);
    const page = Object.assign(document.createElement('div'), { style: 'width:793px;height:1122px;overflow:hidden' });
    page.append(await image(URL.createObjectURL(await new Promise((done) => c.toBlob(done)))), Object.assign(document.createElement('div'), { style: 'position:absolute;left:300px;top:1000px;width:99pt' }));
    page.firstChild.style = 'width:793px;height:1122px';
    page.lastChild.append(await image('/paper.svg'));
    box.append(page);
  }
  setTimeout(() => {
    print.call(window);
    setTimeout(() => { box.textContent = ''; dispatchEvent(new CustomEvent('afterprint', { detail: 'custom' })); }, 20);
  }, 0);
};</script>`;
const ADDRESS = '대전광역시 대덕구 신탄진로 12';
const HISTORY = '온라인 신청민원 내역은 접수번호[신청일시], 민원 사무명, 부수, 처리상태 정보를 제공합니다.';
const radios = (id: string, labels: string[]) => labels.map((l, i) => `<div class="mw_radio"><input type="radio" name="${id}" id="${id}_${i}" required${i ? '' : ' checked'}><label for="${id}_${i}">${l}</label></div>`).join('');
const LOOKS = `<style>body{padding-top:120px;min-height:3000px}.mw_radio{position:relative;height:40px}.mw_radio input{position:absolute;left:0;top:8px;width:24px;height:24px;margin:0}.mw_radio label{position:relative;display:block;height:40px;line-height:40px;padding-left:32px}
#top{position:fixed;inset:0 0 auto;height:110px;background:#fff;z-index:9}.scroll-down #top{display:none}</style><div id="top">정부24</div><script>let y = 0; addEventListener('scroll', () => { document.querySelector('#iw_wrap').className = scrollY > y ? 'scroll-down' : 'scroll-up'; y = scrollY; });</script>`;

const localtaxForm = `<h2>지방세 납세증명서 발급</h2>${radios('I_462896A3', ['전체표기', '일부표기'])}
<dl><dd><div><div><input id="base" title="기본주소" readonly><input hidden data-optional></div><input type="button" id="open" value="검색"></div><div><input title="상세주소"></div></dd>
<dd><div><input data-optional title="사업의 종류(선택)" readonly><input type="button" value="검색"></div></dd></dl>
<div id="layer"></div>${radios('I_D6AB841A', ['대금수령', '해외이주', '부동산 신탁등기', '그 밖의 목적'])}<div id="why"></div>${radios('I_4754238D', ['온라인발급(본인출력)', '방문수령'])}
<script>
const $ = (s) => document.querySelector(s);
const why = () => { $('#why').innerHTML = $('#I_D6AB841A_3').checked ? '<input title="목적">' : '<input name="payer" title="대금지급자">'; };
document.querySelectorAll('[name="I_D6AB841A"]').forEach((r) => r.addEventListener('change', why)); why();
$('#open').onclick = () => { $('#layer').innerHTML = '<div class="form-address"><div class="form-row"><input id="q" title="도로명+건물번호, 지번을 입력하세요"><button type="button" id="go">검색</button></div><ul class="address-search-list"></ul><div id="office"></div></div>';
  $('#go').onclick = () => { $('.address-search-list').innerHTML = $('#q').value !== '신탄진로 12' ? '' : ['${ADDRESS}(신탄진동,가나빌딩)', '${ADDRESS}3(석봉동)'].map((a) => '<li><a href="#" class="btn-address-item"><span class="add-detail-txt">' + a + '</span></a></li>').join('');
    document.querySelectorAll('.btn-address-item').forEach((a) => a.onclick = (e) => { e.preventDefault();
      $('#office').innerHTML = '<table><caption>관할처리기관 목록 게시판은 기관명 정보를 제공합니다.</caption><tbody><tr><td><a href="#">대전광역시 대덕구</a></td></tr></tbody></table>';
      $('#office a').onclick = (x) => { x.preventDefault(); $('#base').value = a.textContent; $('#layer').innerHTML = ''; }; }); }; };
const filled = () => [...document.querySelectorAll('#iw_container input:not([type]):not([data-optional])')].every((x) => x.value);
</script>`;
const simpleWindow = `<div id="oacx_form"><label>카카오톡</label><input id="oacx_name"><input id="oacx_birth"><select><option value="010">010</option></select><input id="oacx_phone2">
<input type="checkbox" id="totalAgree"><label for="totalAgree">전체동의</label><button id="oacx-request-btn-pc">인증 요청</button></div>
<div id="oacx_wait" style="display:none">앱에서 인증요청 메시지 확인 <button onclick="parent.document.querySelector('iframe').remove()">닫기</button><button id="done">인증 완료</button></div>
<div id="notice" style="display:none"><strong>안내</strong><p>입력하신 정보로 인증을 진행할 수 없습니다. 사용자 정보(이름, 생년월일, 휴대폰번호 등)를 확인 후 다시 시도하세요.</p><button onclick="this.parentElement.style.display = 'none'">확인</button></div>
<script>const el = (id) => document.getElementById(id); const ask = async (path) => (await fetch(path, { method: 'PUT' })).ok || (el('notice').style.display = '', false);
el('oacx-request-btn-pc').onclick = async () => { if (await ask('/simple/request?name=' + encodeURIComponent(el('oacx_name').value))) { el('oacx_form').style.display = 'none'; el('oacx_wait').style.display = ''; } };
el('done').onclick = async () => { if (await ask('/simple/complete')) parent.location.href = '/'; };</script>`;
const residentForm = (seq: string) => {
  const [name, address, scope, receive] = seq === '02' ? ['초본', 'I_4E3C084E', 'I_EE21134B', 'I_BA67C64A'] : ['등본', 'I_35BDE6BE', 'I_404E8A61', 'I_90424F3E'];
  return `<a href="#" aria-label="주민등록표 ${name} 발급(선택됨)">주민등록표 ${name} 발급</a>
<select name="${address}_sido" title="시도 선택"><option>대전광역시</option></select><select name="${address}_sigungu" title="시군구 선택"><option>대덕구</option></select>
${radios(scope!, ['전체 발급', '선택 발급'])}${radios(receive!, ['온라인발급(본인출력)', '방문수령'])}
<script>let touched = false; document.addEventListener('change', () => { touched = true; }); setTimeout(() => { touched = true; }, 1500); const filled = () => touched;</script>`;
};

describe('정부24 서류 실행(가짜 정부24 신청 화면)', () => {
  let server: http.Server;
  let origin: string;
  let h: Harness;
  let page: Page;
  let browser: Awaited<ReturnType<typeof connectRunBrowser>>;
  let dir: string;
  let db: Db;
  let data: DataService;
  let runs: RunService;
  let signedIn = false;
  let approvedOnPhone = false;
  let requests = 0;
  let stuck = false;
  let unreadable = false;
  let daysLater = 0;
  let listDelay = 0;
  let rename = '';
  let listFails = false;
  let noPrint = false;
  let prints = 0;
  let lastNo = 1000;
  const fakeNow = () => Date.now() + daysLater * 86_400_000;
  const receipt = (at = fakeNow()) => {
    const t = new Date(at + 9 * 3_600_000).toISOString().replace(/\D/g, '');
    return `${t.slice(0, 8)}-${++lastNo} [${t.slice(0, 8)} ${t.slice(8, 10)}:${t.slice(10, 12)}:${t.slice(12, 14)}]`;
  };
  const recent = (no: string) => Date.parse(no.replace(/^(\d{4})(\d\d)(\d\d).*$/, '$1-$2-$3')) > fakeNow() - 4 * 86_400_000;
  const applied: Array<{ no: string; name: string; status?: string }> = [];
  const events: RunEvent[] = [];
  const gates: GateRequest[] = [];
  const traces: string[] = [];
  let n = 0;

  const next = <T>(pred: () => T | undefined, ms = 60_000): Promise<T> =>
    new Promise((resolve, reject) => {
      const until = Date.now() + ms;
      const tick = () => {
        const v = pred();
        if (v !== undefined) resolve(v);
        else if (Date.now() > until) reject(new Error(`timeout ${JSON.stringify([events, traces])}`));
        else setTimeout(tick, 50);
      };
      tick();
    });
  const approval = (req: GateRequest): LocalApproval => ({ v: 2, runId: req.runId, gateStepId: req.gateStepId, reqId: req.reqId, approvalNonce: req.approvalNonce, actionHash: req.actionHash, exp: Date.now() + 120_000, presence: 'click', mac: 'not-verified-in-phase1' });
  const find = <T extends RunEvent['type']>(runId: string, type: T) => next(() => events.find((e) => e.runId === runId && e.type === type) as Extract<RunEvent, { type: T }> | undefined);

  const ME = { provider: 'kakao', name: '김가나', birth: '19900101', phone: '01012345678' };
  const signIn = async (runId: string) => {
    assert.equal((await find(runId, 'handoff')).code, 'login.simple_auth');
    approvedOnPhone = false;
    assert.deepEqual(await runs.simpleAuth(runId, 'request', ME), { ok: true });
    approvedOnPhone = true;
    assert.deepEqual(await runs.simpleAuth(runId, 'complete'), { ok: true });
  };

  before(async () => {
    server = http.createServer((q, r) => {
      const u = new URL(q.url!, 'http://x');
      r.setHeader('date', new Date(fakeNow()).toUTCString());
      const send = (body: string) => r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><title>정부24</title><div id="iw_wrap">${signedIn ? '<button>로그아웃</button>' : '<button>로그인</button>'}${LOOKS}<div id="iw_container">${body}</div></div>`);
      if (u.pathname === '/simple/request') {
        const ok = u.searchParams.get('name') === '김가나';
        requests += Number(ok);
        return void r.writeHead(ok ? 200 : 400).end();
      }
      if (u.pathname === '/simple/complete') {
        signedIn = approvedOnPhone;
        return void r.writeHead(signedIn ? 200 : 400).end();
      }
      if (u.pathname === '/nlogin/simple') return void r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(simpleWindow);
      if (u.pathname === '/nlogin') return void send(`<button onclick="document.body.append(Object.assign(document.createElement('iframe'), { src: '/nlogin/simple', width: 600, height: 400 }))"><span>간편인증</span></button>`);
      if (u.pathname === '/ezpdfwv/viewer') return void r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(viewer(!noPrint));
      if (u.pathname === '/ezpdfwebviewer/viewer') return void r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(viewerFrame);
      if (u.pathname === '/prdocOtptHstryReg') {
        prints++;
        return void r.writeHead(200).end();
      }
      if (u.pathname === '/paper.svg') return void r.writeHead(200, { 'content-type': 'image/svg+xml' }).end('<svg xmlns="http://www.w3.org/2000/svg" width="99" height="99"><circle r="40" cx="50" cy="50"/></svg>');
      if (q.method === 'POST') {
        applied.unshift({ no: receipt(), name: rename || u.searchParams.get('name')! });
        return void r.writeHead(200).end('{}');
      }
      if (u.pathname.startsWith('/mw/')) {
        if (!signedIn) return void r.writeHead(302, { location: '/nlogin' }).end();
        const seq = u.searchParams.get('selectedSeq')!;
        const local = u.searchParams.get('capp_biz_cd') === '13100000056';
        const name = local ? '지방세 납세증명서 발급' : `주민등록표 ${seq === '02' ? '초본' : '등본'} 발급`;
        const commit = local ? '/minwon/apply/general/api/iwcas/apply/aplyPrcs' : '/minwon/apply/jumin/api/iwcas/apply/aplyPrcs';
        return void send(`${local ? unreadable ? localtaxForm.replace("$('#open').onclick", 'window.unused') : localtaxForm : residentForm(seq)}<input type="button" id="requestBtn" value="신청하기" disabled><script>
          setInterval(() => { document.querySelector('#requestBtn').disabled = ${stuck} || !filled(); }, 50);
          document.querySelector('#requestBtn').onclick = () => fetch('${commit}?name=' + encodeURIComponent('${name}'), { method: 'POST' });</script>`);
      }
      if (u.pathname.startsWith('/mypage/')) {
        const rows = (listFails ? [] : listDelay > 0 ? applied.slice(1) : applied).filter((a) => recent(a.no)).map((a) => `<tr><td>${a.no}</td><td>${a.name}</td><td>1</td><td>${a.status ?? `처리완료<br><button type="button" title="새 창 열림" class="btn xsm" onclick="window.open('/ezpdfwv/viewer')">문서출력</button>`}</td></tr>`).join('');
        const list = `<table><caption>${HISTORY}</caption><colgroup><col></colgroup>${rows && `<thead><tr><th>접수번호[신청일시]</th><th>민원 사무명</th><th>부수</th><th>처리상태 <div><button><span>툴팁 열기</span></button></div></th></tr></thead><tbody>${rows}</tbody>`}</table>${rows ? '' : '<div class="no-data">민원신청내역이 없습니다.</div>'}`;
        if (u.pathname === '/mypage/search') {
          listDelay--;
          return void r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(list);
        }
        return void send(`<input title="민원 사무명 입력"><button onclick="fetch('/mypage/search').then((r) => r.text()).then((t) => { document.querySelector('#list').innerHTML = t; })">조회</button><div id="list">${list}</div>`);
      }
      return void send('');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    h = await startHarness({ pdf: { viewerWaitMs: 5_000 }, policy: testPolicy({ humanOnlyPages: [{ host: '127.0.0.1', pathPrefix: '/nlogin' }] }) });

    const keys = testKeys();
    const two = keys.pkg.slice(0, 2);
    const load = (f: PackageFiles, lookups: ReadonlyMap<string, LoadedPackage>) => {
      const r = loadPackage(signPackage(f, two, [...lookups.values()].map((l) => l.manifestDigest)), {
        roots: keys.roots, revoked: new Set(), bundleAllowlist: BUNDLE_ALLOWLIST, bundles: bundleOutcomes(), installedLookups: lookups,
        storedVersion: null, installedDigest: null, hold: false, policyFresh: true, now: Date.now(), approvalSummaries: APPROVAL_SUMMARIES,
      });
      if (!r.ok) throw new Error(`${f.manifest.id}: ${r.code} ${JSON.stringify(r.violations)}`);
      return r.pkg;
    };
    const local = (pkg: LoadedPackage): LoadedPackage => {
      const files = JSON.parse(JSON.stringify(pkg.files).replace(/https:\/\/(?:www|plus)\.gov\.kr/g, origin).replaceAll('"plus.gov.kr"', JSON.stringify(new URL(origin).host))) as PackageFiles;
      files.manifest.portal = files.playbook.portal = files.selectors.portal = FIXTURE_PORTAL;
      files.manifest.domains = ['127.0.0.1'];
      return { ...pkg, files, selectors: files.selectors };
    };
    const history = load(gov24HistoryPackage(), new Map());
    const signed = new Map([[history.files.manifest.id, history]]);
    const lookups = new Map([[history.files.manifest.id, local(history)]]);
    const portal = fixturePortal(origin);
    const vaultPdf = new VaultPdfPort({ vault: h.client, targetId: () => browser.targetId, staging: h.paths.staging, documents: { import: () => assert.fail('쓰지 않는다') } });
    const pdf: PdfPort = {
      print: async () => assert.fail('화면을 인쇄하지 않는다'), original: (r) => vaultPdf.original(r), armDownload: async () => ({ armed: true }),
      awaitDownload: async () => assert.fail('내려받지 않는다'), disarmDownload: async () => {},
      store: async () => ({ ok: true, documentId: 'doc' }),
    };
    const pkgs = new Map(GOV24_DOCS.map((d) => {
      const pkg = local(load(gov24Package(d), signed));
      return [d.id, {
        pkg, lookupPackages: lookups, fixtureGrant: fixtureOriginGrant(pkg), pdf, verifyTiming: { minElapsedMs: 600, lookups: 2, maxMs: 20_000 },
        simpleAuth: vaultSimpleAuth({ vault: h.client, targetId: () => browser.targetId }),
        judge: { decide: async () => ({ outcome: 'no_visible_error', confidence: 1, raw: {}, usage: { input_tokens: 0, output_tokens: 0 }, refusals: [], rule: 3, provider: 'openai', model: 'fixture', l0Only: true, injectionHit: false, shadow: [] }) as never },
      } satisfies IrPackage] as const;
    }));
    dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sax-gov24-run-'));
    db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
    data = new DataService(db, new BizVerifier(new Egress()), new FileCipher(new Uint8Array(32)));
    data.profiles.upsert({ kind: 'business', displayName: '가나다컴퍼니', bizNo: '1234567891', corpNo: null, repName: '김가나', bizType: null, bizItem: null, address: '대전 대덕구 신탄진로 12, 101호', email: null, signMethod: 'simple_auth' });
    browser = await connectRunBrowser(h.client);
    page = browser.page;
    runs = new RunService({
      db, data, ledgerKey: new Uint8Array(randomBytes(32)), portal: { ...portal, verify: { ...portal.verify, maxMs: 20_000 } }, log: new FileEventLog(null, 'engine'), engine: 'ir', page: async () => page, clock: { wall: () => Date.now() + daysLater * 86_400_000, mono: () => performance.now() },
      postGate: (m: GatePortMessage) => {
        if (m.t !== 'gate.request') return;
        gates.push(m.req);
      },
      trace: (runId, e) => traces.push(`${runId} ${e.name}:${e.stepId}${e.code ? `:${e.code}` : ''}`),
      certSource: (id) => ({ ok: true, ir: pkgs.get(id)! }),
    });
    runs.on('event', (e: RunEvent) => events.push(e));
  });

  afterEach(() => stopLeftover(runs));

  after(async () => {
    await page?.context().browser()?.close().catch(() => {});
    await h?.close();
    server?.close();
    db?.close();
    if (dir) await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const start = (playbookId: string) => {
    const runId = `gov-${++n}`;
    runs.startCert({ runId, playbookId, inputs: {} });
    return runId;
  };

  it('G-03: 앱이 신청한 것이 목록에 다른 이름으로 있거나 아직 처리 중이면 다시 신청하지 않는다', async () => {
    signedIn = true;
    daysLater = -1;
    rename = '지방세납세증명';
    const runId = start('gov24.localtax.cert');
    assert.deepEqual(runs.answer(approval(await next(() => gates.find((g) => g.runId === runId)))), { ok: true });
    const first = await find(runId, 'end');
    rename = '';
    const again = start('gov24.localtax.cert');
    const second = await find(again, 'end');
    assert.deepEqual([first.status, second.code, applied.length], ['in_doubt', 'cert.earlier_unconfirmed', 1], JSON.stringify([first, second, runs.inspect(again)]));
    Object.assign(applied[0]!, { name: '지방세 납세증명서 발급', status: '처리중' });
    const third = start('gov24.localtax.cert');
    assert.deepEqual([(await find(third, 'end')).code, applied.length, gates.length], ['cert.not_ready', 1, 1], JSON.stringify(runs.inspect(third)));
    applied[0]!.status = '처리완료 [문서생성중]';
    const fourth = start('gov24.localtax.cert');
    assert.deepEqual([(await find(fourth, 'end')).code, applied.length, gates.length], ['cert.not_ready', 1, 1], JSON.stringify(runs.inspect(fourth)));
    applied[0]!.status = '취소';
    daysLater = 0;
  });

  it('G-02: 앱이 신청한 뒤 신청내역이 0건으로만 보이면 그날은 다시 신청하지 않는다', async () => {
    signedIn = listFails = true;
    daysLater = -1;
    const before = applied.length;
    const runId = start('gov24.resident.abstract');
    assert.deepEqual(runs.answer(approval(await next(() => gates.find((g) => g.runId === runId)))), { ok: true });
    assert.equal((await find(runId, 'end')).status, 'in_doubt');
    daysLater += 5 / 1440;
    const again = start('gov24.resident.abstract');
    const e = await next(() => events.find((x) => x.runId === again && x.type === 'end') ?? (gates.some((g) => g.runId === again) ? assert.fail('gate') : undefined));
    assert.deepEqual([(e as { code?: string }).code, applied.length - before], ['cert.earlier_unconfirmed', 1], JSON.stringify(runs.inspect(again)));
    listFails = false;
    daysLater = 0;
  });

  it('로그인한 뒤 [신청하기]가 끝내 켜지지 않으면 로그인이 아니라 양식 단계에서 멈추고 신청하지 않는다', async () => {
    signedIn = stuck = true;
    const before = applied.length;
    const runId = start('gov24.resident.abstract');
    const e = await find(runId, 'handoff');
    assert.deepEqual([e.phase, e.code, gates.some((g) => g.runId === runId), applied.length], ['readback', 'step.timeout', false, before]);
    runs.stop(runId);
    await find(runId, 'end');
    stuck = false;
  });

  for (const d of [...GOV24_DOCS].reverse()) {
    it(`${d.code}: 빈 양식에서 [신청하기]가 꺼져 있어도 칸을 다 채워 신청하고 문서를 받는다`, async () => {
      signedIn = d.code !== 'G-03';
      const runId = start(d.id);
      if (!signedIn) await signIn(runId);
      const req = await next(() => gates.find((g) => g.runId === runId) ?? (events.some((e) => e.runId === runId && e.type === 'end') ? assert.fail(JSON.stringify([events, runs.inspect(runId)])) : undefined));
      assert.ok(events.some((e) => e.runId === runId && e.type === 'phase' && e.phase === 'login' && e.state === 'done'));
      assert.deepEqual(runs.answer(approval(req)), { ok: true });
      const end = await find(runId, 'end');
      assert.deepEqual([end.status, end.code, applied[0]!.name], ['success', undefined, d.serviceName], JSON.stringify(runs.inspect(runId)));
    });
  }

  it('G-03: 정부24 주소 창을 못 읽으면 사장님이 주소를 넣고 [다 했어요]를 눌러 이어 간다', async () => {
    unreadable = true;
    daysLater = 1;
    const runId = start('gov24.localtax.cert');
    const e = await next(() => events.find((x) => x.runId === runId && x.type === 'handoff') as Extract<RunEvent, { type: 'handoff' }> | undefined, 40_000);
    assert.deepEqual([e.phase, gates.some((g) => g.runId === runId)], ['form', false]);
    await page.evaluate((a) => {
      document.querySelector<HTMLInputElement>('#base')!.value = a;
      document.querySelector<HTMLInputElement>('[title="상세주소"]')!.value = '101호';
    }, ADDRESS);
    assert.deepEqual(runs.resume(runId), { ok: true });
    const req = await next(() => gates.find((g) => g.runId === runId));
    assert.deepEqual(runs.answer(approval(req)), { ok: true });
    assert.equal((await find(runId, 'end')).status, 'success');
    unreadable = false;
  });

  for (const [how, day] of [['resume', 2], ['manualDone', 3]] as const) {
    it(`G-03: 사장님이 창에서 직접 신청하고 ${how === 'resume' ? '[다 했어요]' : '[직접 발급함]'}을 누르면 다시 신청하지 않고 그 서류를 받는다`, async () => {
      unreadable = true;
      daysLater = day;
      const before = applied.length;
      const runId = start('gov24.localtax.cert');
      await next(() => events.find((x) => x.runId === runId && x.type === 'handoff'), 40_000);
      await page.evaluate(() => fetch(`/minwon/apply/other?name=${encodeURIComponent('지방세 납세증명서 발급')}`, { method: 'POST' }));
      assert.deepEqual(runs[how](runId), { ok: true });
      const end = await find(runId, 'end');
      assert.deepEqual([end.status, applied.length - before, gates.some((g) => g.runId === runId)], ['success', 1, false], JSON.stringify(runs.inspect(runId)));
      const again = start('gov24.localtax.cert');
      const second = await find(again, 'end');
      assert.deepEqual([second.status, applied.length - before, gates.some((g) => g.runId === again)], ['success', 1, false], JSON.stringify(runs.inspect(again)));
      unreadable = false;
    });
  }

  it('G-03: 이어 받은 뒤 승인하기 전에 사장님이 신청한 것이 보여도 다시 신청하지 않는다', async () => {
    unreadable = true;
    daysLater = 4;
    const before = applied.length;
    const runId = start('gov24.localtax.cert');
    await next(() => events.find((x) => x.runId === runId && x.type === 'handoff'), 40_000);
    await page.evaluate((a) => {
      document.querySelector<HTMLInputElement>('#base')!.value = a;
      document.querySelector<HTMLInputElement>('[title="상세주소"]')!.value = '101호';
    }, ADDRESS);
    listDelay = 1;
    applied.unshift({ no: receipt(), name: '지방세 납세증명서 발급' });
    assert.deepEqual(runs.resume(runId), { ok: true });
    const end = await find(runId, 'end');
    assert.deepEqual([end.status, applied.length - before, gates.some((g) => g.runId === runId)], ['success', 1, false], JSON.stringify(runs.inspect(runId)));
    unreadable = false;
  });

  it('G-03: 이어 받은 뒤 다른 이름의 새 신청이 보이면 처음부터 다시 확인하고, 승인 없이는 신청하지 않는다', async () => {
    unreadable = true;
    daysLater = 5;
    const before = applied.length;
    const runId = start('gov24.localtax.cert');
    await next(() => events.find((x) => x.runId === runId && x.type === 'handoff'), 40_000);
    applied.unshift({ no: receipt(), name: '이름이 바뀐 서류' });
    assert.deepEqual(runs.resume(runId), { ok: true });
    await next(() => (events.filter((e) => e.runId === runId && e.type === 'handoff').length === 2 ? true : undefined));
    runs.stop(runId);
    await find(runId, 'end');
    assert.deepEqual([applied.length - before, gates.some((g) => g.runId === runId)], [1, false], JSON.stringify(runs.inspect(runId)));
    unreadable = false;
  });

  it('G-03: 승인하면 신청하기 직전에 목록을 다시 읽고, 승인 카드가 떠 있는 동안 생긴 신청이 있으면 다시 신청하지 않는다', async () => {
    daysLater = 6;
    applied.splice(3);
    const before = applied.length;
    const runId = start('gov24.localtax.cert');
    const req = await next(() => gates.find((g) => g.runId === runId));
    applied.unshift({ no: receipt(), name: '지방세 납세증명서 발급' });
    assert.deepEqual(runs.answer(approval(req)), { ok: true });
    const end = await next(() => events.find((e) => e.runId === runId && (e.type === 'end' || e.type === 'handoff')));
    assert.deepEqual([end.type, (end as { status?: string }).status, applied.length - before], ['end', 'success', 1], JSON.stringify([end, runs.inspect(runId)]));
  });

  it('G-03: 로그인하고 양식을 이어 받아도 전에 신청한 서류가 목록에 있다는 이유로 멈추지 않는다', async () => {
    signedIn = false;
    unreadable = true;
    daysLater = 7;
    applied.unshift({ no: receipt(fakeNow() - 86_400_000), name: '지방세 납세증명서 발급' });
    const before = applied.length;
    const runId = start('gov24.localtax.cert');
    await signIn(runId);
    await next(() => events.find((x) => x.runId === runId && x.type === 'handoff' && x.phase === 'form'), 40_000);
    await page.evaluate((a) => {
      document.querySelector<HTMLInputElement>('#base')!.value = a;
      document.querySelector<HTMLInputElement>('[title="상세주소"]')!.value = '101호';
    }, ADDRESS);
    assert.deepEqual(runs.resume(runId), { ok: true });
    const req = await next(() => gates.find((g) => g.runId === runId) ?? (events.some((e) => e.runId === runId && e.type === 'end') ? assert.fail(JSON.stringify(runs.inspect(runId))) : undefined));
    assert.deepEqual(runs.answer(approval(req)), { ok: true });
    assert.deepEqual([(await find(runId, 'end')).status, applied.length - before], ['success', 1]);
    unreadable = false;
  });

  it('G-03: 주소를 모르면 카드에서 찾아 고른 주소로 신청하고, 다음에는 그 주소를 골라 둔다', async () => {
    signedIn = true;
    daysLater = 10;
    const profile = data.profiles.byKind('business')!;
    data.profiles.upsert({ ...profile, address: '대전 대덕구 신탄진로 12' });
    const stopped = start('gov24.localtax.cert');
    assert.deepEqual([(await find(stopped, 'handoff')).code, (await find(stopped, 'handoff')).formOpen], ['gov24.address_card', undefined]);
    assert.deepEqual(runs.address(stopped), { search: '신탄진로 12', rows: [ADDRESS, `${ADDRESS}3`], road: ADDRESS, detail: '' });
    runs.stop(stopped);
    assert.equal((await find(stopped, 'end')).code, 'run.stopped', JSON.stringify(runs.inspect(stopped)));

    const runId = start('gov24.localtax.cert');
    await find(runId, 'handoff');
    assert.deepEqual(await runs.findAddress(runId, '없는 길 1'), { search: '없는 길 1', rows: [], road: null, detail: '' });
    assert.deepEqual((await runs.findAddress(runId, ' 신탄진로  12 '))?.rows, [ADDRESS, `${ADDRESS}3`]);
    assert.equal(runs.pickAddress(runId, '없는 주소', '').code, 'address.not_listed');
    assert.deepEqual(runs.pickAddress(runId, `${ADDRESS}3`, ' '), { ok: true });
    const req = await next(() => gates.find((g) => g.runId === runId));
    assert.deepEqual(await page.evaluate(() => [document.querySelector<HTMLInputElement>('#base')!.value, document.querySelector<HTMLInputElement>('[title="상세주소"]')!.value]), [`${ADDRESS}3(석봉동)`, '-']);
    assert.deepEqual(runs.answer(approval(req)), { ok: true });
    assert.equal((await find(runId, 'end')).status, 'success');

    daysLater = 11;
    const again = start('gov24.localtax.cert');
    await find(again, 'handoff');
    assert.deepEqual(runs.address(again), { search: '신탄진로 12', rows: [ADDRESS, `${ADDRESS}3`], road: `${ADDRESS}3`, detail: '' });
    runs.stop(again);
    await find(again, 'end');
    data.profiles.upsert({ ...profile });
    assert.equal(data.profiles.certAddress(profile.id), null);
  });

  it('폰에서 승인하기 전에 [승인했어요]를 누르면 안내 창을 닫고 같은 요청을 기다리고, 승인한 뒤 누르면 이어 간다', async () => {
    signedIn = approvedOnPhone = false;
    daysLater = 12;
    const runId = start('gov24.localtax.cert');
    await find(runId, 'handoff');
    assert.deepEqual(await runs.simpleAuth(runId, 'request', { ...ME, name: '이다라' }), { ok: false, code: 'simple.refused' });
    const before = requests;
    assert.deepEqual(await runs.simpleAuth(runId, 'request', ME), { ok: true });
    for (let i = 0; i < 2; i++) assert.deepEqual(await runs.simpleAuth(runId, 'complete'), { ok: false, code: 'simple.not_approved' });
    approvedOnPhone = true;
    assert.deepEqual(await Promise.all([runs.simpleAuth(runId, 'complete'), runs.simpleAuth(runId, 'complete')]), [{ ok: true }, { ok: true }]);
    await next(() => gates.find((g) => g.runId === runId));
    assert.equal(requests - before, 1);
    runs.stop(runId);
    await find(runId, 'end');

    signedIn = approvedOnPhone = false;
    const again = start('gov24.localtax.cert');
    await find(again, 'handoff');
    assert.deepEqual(await runs.simpleAuth(again, 'request', ME), { ok: true });
    assert.deepEqual(await runs.simpleAuth(again, 'request', ME), { ok: true });
    assert.equal(requests - before, 3);
    runs.stop(again);
    await find(again, 'end');
  });

  for (const [how, byHand] of [['로그인 화면만 열고', false], ['로그인한 창에서 직접 신청하고', true]] as const) {
    it(`G-03: ${how} [중지]하면 ${byHand ? '신청했을 수 있는 것으로 남기고, 다시 시작하면 새로 신청하지 않고 그 서류를 받는다' : '그냥 멈추고 다시 시작할 수 있다'}`, async () => {
      signedIn = false;
      daysLater = byHand ? 9 : 8;
      const runId = start('gov24.localtax.cert');
      await find(runId, 'handoff');
      await page.goto(`${origin}/${byHand ? '' : 'nlogin'}`);
      if (byHand) await page.evaluate(() => fetch(`/minwon/apply/general/api/iwcas/apply/aplyPrcs?name=${encodeURIComponent('지방세 납세증명서 발급')}`, { method: 'POST' }));
      runs.stop(runId);
      assert.equal((await find(runId, 'end')).code, byHand ? 'run.stopped_after_apply' : 'run.stopped', JSON.stringify(runs.inspect(runId)));
      const before = applied.length;
      signedIn = byHand;
      const again = start('gov24.localtax.cert');
      if (byHand) {
        const e = await find(again, 'end');
        return void assert.deepEqual([e.status, applied.length - before, gates.some((g) => g.runId === again)], ['success', 0, false], JSON.stringify(runs.inspect(again)));
      }
      await find(again, 'handoff');
      runs.stop(again);
      await find(again, 'end');
    });
  }

  it('G-03: 출력 단추가 안 보이면 출력 횟수를 쓰지 않고 멈추고, 다시 시작하면 새로 신청하지 않고 그 서류를 받는다. 사장님이 직접 출력해 [열람문서]로 바뀐 신청은 끝난 것으로 본다', async () => {
    signedIn = true;
    daysLater = 20;
    const before = applied.length;
    const shown = gates.length;
    prints = 0;
    noPrint = true;
    const runId = start('gov24.localtax.cert');
    assert.deepEqual(runs.answer(approval(await next(() => gates.find((g) => g.runId === runId)))), { ok: true });
    const first = await find(runId, 'end');
    noPrint = false;
    assert.deepEqual([first.documentId, applied.length - before, prints], [undefined, 1, 0], JSON.stringify(first));
    const again = await find(start('gov24.localtax.cert'), 'end');
    assert.deepEqual([again.status, again.documentId, again.approvalNo, applied.length - before, gates.length - shown, prints], ['success', 'doc', applied[0]!.no, 1, 1, 1], JSON.stringify(again));
    applied[0]!.status = `처리완료<br><button type="button" title="새 창 열림" class="btn secondary xsm" onclick="window.open('/ezpdfwv/viewer')">열람문서</button>`;
    const fresh = start('gov24.localtax.cert');
    await next(() => gates.find((g) => g.runId === fresh));
    runs.stop(fresh);
    assert.deepEqual([(await find(fresh, 'end')).documentId, applied.length - before, prints], [undefined, 1, 1]);
  });
});
