import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before } from 'node:test';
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
export const ADDRESS = '대전광역시 대덕구 신탄진로 12';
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

export function gov24Runs() {
  let server: http.Server;
  let origin: string;
  let h: Harness;
  let page: Page;
  let browser: Awaited<ReturnType<typeof connectRunBrowser>>;
  let dir: string;
  let db: Db;
  let data: DataService;
  let runs: RunService;
  let lastNo = 1000;
  const fake = { signedIn: false, approvedOnPhone: false, requests: 0, stuck: false, unreadable: false, daysLater: 0, listDelay: 0, rename: '', listFails: false, noPrint: false, prints: 0 };
  const fakeNow = () => Date.now() + fake.daysLater * 86_400_000;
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
    fake.approvedOnPhone = false;
    assert.deepEqual(await runs.simpleAuth(runId, 'request', ME), { ok: true });
    fake.approvedOnPhone = true;
    assert.deepEqual(await runs.simpleAuth(runId, 'complete'), { ok: true });
  };

  before(async () => {
    server = http.createServer((q, r) => {
      const u = new URL(q.url!, 'http://x');
      r.setHeader('date', new Date(fakeNow()).toUTCString());
      const send = (body: string) => r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><title>정부24</title><div id="iw_wrap">${fake.signedIn ? '<button>로그아웃</button>' : '<button>로그인</button>'}${LOOKS}<div id="iw_container">${body}</div></div>`);
      if (u.pathname === '/simple/request') {
        const ok = u.searchParams.get('name') === '김가나';
        fake.requests += Number(ok);
        return void r.writeHead(ok ? 200 : 400).end();
      }
      if (u.pathname === '/simple/complete') {
        fake.signedIn = fake.approvedOnPhone;
        return void r.writeHead(fake.signedIn ? 200 : 400).end();
      }
      if (u.pathname === '/nlogin/simple') return void r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(simpleWindow);
      if (u.pathname === '/nlogin') return void send(`<button onclick="document.body.append(Object.assign(document.createElement('iframe'), { src: '/nlogin/simple', width: 600, height: 400 }))"><span>간편인증</span></button>`);
      if (u.pathname === '/ezpdfwv/viewer') return void r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(viewer(!fake.noPrint));
      if (u.pathname === '/ezpdfwebviewer/viewer') return void r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(viewerFrame);
      if (u.pathname === '/prdocOtptHstryReg') {
        fake.prints++;
        return void r.writeHead(200).end();
      }
      if (u.pathname === '/paper.svg') return void r.writeHead(200, { 'content-type': 'image/svg+xml' }).end('<svg xmlns="http://www.w3.org/2000/svg" width="99" height="99"><circle r="40" cx="50" cy="50"/></svg>');
      if (q.method === 'POST') {
        applied.unshift({ no: receipt(), name: fake.rename || u.searchParams.get('name')! });
        return void r.writeHead(200).end('{}');
      }
      if (u.pathname.startsWith('/mw/')) {
        if (!fake.signedIn) return void r.writeHead(302, { location: '/nlogin' }).end();
        const seq = u.searchParams.get('selectedSeq')!;
        const local = u.searchParams.get('capp_biz_cd') === '13100000056';
        const name = local ? '지방세 납세증명서 발급' : `주민등록표 ${seq === '02' ? '초본' : '등본'} 발급`;
        const commit = local ? '/minwon/apply/general/api/iwcas/apply/aplyPrcs' : '/minwon/apply/jumin/api/iwcas/apply/aplyPrcs';
        return void send(`${local ? fake.unreadable ? localtaxForm.replace("$('#open').onclick", 'window.unused') : localtaxForm : residentForm(seq)}<input type="button" id="requestBtn" value="신청하기" disabled><script>
          setInterval(() => { document.querySelector('#requestBtn').disabled = ${fake.stuck} || !filled(); }, 50);
          document.querySelector('#requestBtn').onclick = () => fetch('${commit}?name=' + encodeURIComponent('${name}'), { method: 'POST' });</script>`);
      }
      if (u.pathname.startsWith('/mypage/')) {
        const rows = (fake.listFails ? [] : fake.listDelay > 0 ? applied.slice(1) : applied).filter((a) => recent(a.no)).map((a) => `<tr><td>${a.no}</td><td>${a.name}</td><td>1</td><td>${a.status ?? `처리완료<br><button type="button" title="새 창 열림" class="btn xsm" onclick="window.open('/ezpdfwv/viewer')">문서출력</button>`}</td></tr>`).join('');
        const list = `<table><caption>${HISTORY}</caption><colgroup><col></colgroup>${rows && `<thead><tr><th>접수번호[신청일시]</th><th>민원 사무명</th><th>부수</th><th>처리상태 <div><button><span>툴팁 열기</span></button></div></th></tr></thead><tbody>${rows}</tbody>`}</table>${rows ? '' : '<div class="no-data">민원신청내역이 없습니다.</div>'}`;
        if (u.pathname === '/mypage/search') {
          fake.listDelay--;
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
      db, data, ledgerKey: new Uint8Array(randomBytes(32)), portal: { ...portal, verify: { ...portal.verify, maxMs: 20_000 } }, log: new FileEventLog(null, 'engine'), engine: 'ir', page: async () => page, clock: { wall: () => Date.now() + fake.daysLater * 86_400_000, mono: () => performance.now() },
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

  return { live: () => ({ origin, page, data, runs }), fake, fakeNow, receipt, applied, events, gates, next, approval, find, ME, signIn, start };
}
