import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fsp from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { openDatabase, type Db } from '@sax/db';
import { connectRunBrowser, IrLookupPort, LOOKUP_STEP_TYPES, lookupComplete, newestComplete, RateGuard, ratePolicyFrom, RunEnforcer, SIGNAL_DICT, type RunBrowser } from '@sax/engine';
import {
  clampPolicy, FIXTURE_PORTAL, fixtureOriginGrant, LOOKUP_PAGE_PREFIX, lookupViolations, newScope, takeBaseline, VerifyBook,
  type LoadedPackage, type LookupRequest, type PackageFiles, type Policy, type Step, type StepOf, type VerifyDeps,
} from '@sax/engine/core';
import { golden, h01, loadPkg, POLICY_EXAMPLE } from './core-fixtures.ts';
import { FakeClock } from './core-page-fakes.ts';
import { startHarness, type Harness } from './harness.ts';

const POLICY = clampPolicy(structuredClone(POLICY_EXAMPLE) as unknown as Policy).policy;
const LOOKUP = 'hometax.invoice.lookup';
const MAIL = 'hometax.invoice.email_status';

interface Row { [col: string]: string }
const page = {
  heads: ['승인번호', '공급받는자 등록번호', '작성일자', '공급가액', '세액'],
  rows: [] as Row[],
  countSkew: 0,
  noSearch: false,
  list: 'ok' as 'ok' | 'error' | 'dropped' | 'ignored' | 'other' | 'left' | 'reset',
  requests: [] as string[],
};

const html = (kind: 'lookup' | 'mail') => {
  const cols = kind === 'lookup' ? ['approvalNo', 'counterpartBizNo', 'issueDate', 'supplyAmount', 'taxAmount'] : ['approvalNo', 'status'];
  const heads = kind === 'lookup' ? page.heads : ['승인번호', '전송상태'];
  const data = JSON.stringify(page.rows.map((r) => cols.map((c) => r[c] ?? '')));
  return `<!doctype html><meta charset="utf-8"><title>조회</title>
<main aria-label="홈택스"><form aria-label="조회" onsubmit="return false">
${page.noSearch ? '' : '<input type="search" aria-label="검색어" id="q">'}
<select aria-label="조회기간"><option>1일</option><option>1주일</option></select>
<button type="button" id="go">조회하기</button>
<button type="button" id="issue" onclick="fetch('/issue',{method:'POST'})">발급하기</button>
<div role="status" aria-label="조회 건수" id="cnt">총 0건</div>
<table aria-label="조회 결과"><thead><tr>${heads.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody id="tb"></tbody></table>
</form></main>
<script>
const DATA = ${data};
document.getElementById('go').onclick = () => {
  if (${page.list === 'ignored'}) return;
  if (${page.list === 'other'}) return void fetch('/menu', { method: 'POST' });
  const q = (document.getElementById('q') || {}).value || '';
  const x = new XMLHttpRequest();
  x.open('POST', '/list');
  x.onload = () => {
    if (${page.list === 'reset'}) return void (fetch('/hang'), location.replace('?all'));
    if (x.status === 200) show(DATA.filter((r) => r.includes(q)));
  };
  x.send();
  if (${page.list === 'left'}) location.reload();
};
const show = (rows) => {
  document.getElementById('tb').innerHTML = rows.map((r) => '<tr>' + r.map((v) => '<td>' + v + '</td>').join('') + '</tr>').join('');
  document.getElementById('cnt').textContent = '총 ' + (rows.length + ${page.countSkew}) + '건';
};
if (location.search) show(DATA);
</script>`;
};

function testLookup(id: string, origin: string, mutate: (f: PackageFiles) => void = () => {}): LoadedPackage {
  const f = golden(id);
  f.manifest = { ...f.manifest, portal: FIXTURE_PORTAL, domains: ['127.0.0.1'] };
  f.playbook = { ...f.playbook, portal: FIXTURE_PORTAL };
  f.selectors = { ...f.selectors, portal: FIXTURE_PORTAL };
  const s0 = f.playbook.steps[0] as Step & { url: string };
  s0.url = `${origin}${id === LOOKUP ? '/lookup' : '/mail'}`;
  mutate(f);
  return { files: f } as LoadedPackage;
}

describe('IrLookupPort(서명 조회 패키지 IR, 금고 중계 + Chrome)', () => {
  let h: Harness;
  let run: RunBrowser;
  let server: http.Server;
  let origin: string;
  let root: string;
  let db: Db;
  before(async () => {
    server = http.createServer((req, res) => {
      page.requests.push(`${req.method} ${req.url}`);
      if (req.url === '/hang' || (req.url === '/list' && page.list === 'left')) return;
      if (req.url!.startsWith('/lookup')) return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html('lookup'));
      if (req.url === '/mail') return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html('mail'));
      if (req.url === '/list' && page.list === 'dropped') return void res.destroy();
      if (req.url === '/list') return void res.writeHead(page.list === 'error' ? 500 : 200).end();
      if (req.url === '/run') return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>발급</title><main>발급 화면</main>');
      if (req.url === '/menu') return void res.writeHead(200).end();
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    h = await startHarness();
    run = await connectRunBrowser(h.client);
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'sax-lookup-ir-'));
    db = openDatabase(path.join(root, 'a.sqlite'), new Uint8Array(randomBytes(32)));
    await run.page.goto(`${origin}/run`);
  });
  after(async () => {
    await run?.browser.close().catch(() => {});
    await h?.close();
    await new Promise((r) => server?.close(r));
    db?.close();
    await fsp.rm(root, { recursive: true, force: true });
  });
  beforeEach(() => {
    Object.assign(page, { heads: ['승인번호', '공급받는자 등록번호', '작성일자', '공급가액', '세액'], rows: [], countSkew: 0, noSearch: false, list: 'ok', requests: [] });
  });

  const INV: Row = { approvalNo: '20261106-41000012-00000123', counterpartBizNo: '2148651233', issueDate: '2026-11-06', supplyAmount: '1000000', taxAmount: '100000', status: '전송완료' };
  const REQ = (o: Partial<LookupRequest> = {}): LookupRequest => ({
    stepId: 's30', playbook: LOOKUP, match: { counterpartBizNo: '2148651233', issueDate: '2026-11-06', supplyAmount: '1000000', taxAmount: '100000' }, window: 'issueDate', purpose: 'verify', ...o,
  });

  const quickFill = (f: PackageFiles) => {
    for (const x of f.playbook.steps) if (x.type === 'fill') x.timeoutMs = 1_000;
  };
  function setup(o: { mutate?: (f: PackageFiles) => void } = {}) {
    const clock = new FakeClock();
    const journal: Array<[string, Record<string, string>]> = [];
    const rg = new RateGuard(db, 'hometax', ratePolicyFrom(POLICY, 'hometax', 'interactive')!, { wall: () => Date.now(), mono: () => clock.t });
    const enforcer = new RunEnforcer({ guard: rg, clock, mono: () => clock.t, dict: SIGNAL_DICT.fixture, profileId: `p${randomBytes(3).toString('hex')}`, journal: () => {}, random: () => 0 });
    const packages = new Map([[LOOKUP, testLookup(LOOKUP, origin, o.mutate)], [MAIL, testLookup(MAIL, origin, o.mutate)]]);
    const port = new IrLookupPort({
      page: run.page, packages, policy: enforcer, clock, fixtureGrant: fixtureOriginGrant(packages.get(LOOKUP)!),
      events: { security: () => {}, journal: (t, p) => journal.push([t, p]) },
    });
    return { port, journal };
  }
  const tabs = () => run.page.context().pages().length;

  it('발급 목록: 패키지 IR(검색어·기간·조회 클릭)로 연 표를 머리글 문구(strings lookup.column.*)로 열 이름에 맞춰 읽는다. 발급 확인이 되풀이되는 동안 조회 창 하나를 다시 쓰고 끝나면 닫는다. 원래 탭은 그대로', async () => {
    page.rows = [INV, { ...INV, approvalNo: '20261106-41000012-00000124', supplyAmount: '5000' }, { ...INV, approvalNo: 'x', counterpartBizNo: '9999999999' }];
    const before = tabs();
    const url = run.page.url();
    const { port } = setup();
    const r = await port.run(REQ());
    assert.ok(r.ok, JSON.stringify(r));
    assert.deepEqual(r.rows.map((x) => x.approvalNo), ['20261106-41000012-00000123', '20261106-41000012-00000124'], '검색어(상대방 사업자번호)로 걸렀다');
    const popup = run.page.context().pages().at(-1);
    page.rows = [INV];
    const again = await port.run(REQ());
    assert.ok(again.ok && again.rows.length === 1, '다시 읽는다');
    assert.equal(tabs(), before + 1);
    assert.equal(run.page.context().pages().at(-1), popup, '같은 창');
    await port.release();
    assert.deepEqual(r.rows[0], { counterpartBizNo: '2148651233', issueDate: '2026-11-06', supplyAmount: '1000000', taxAmount: '100000', approvalNo: '20261106-41000012-00000123' });
    assert.equal(tabs(), before, '조회 창을 닫았다');
    assert.equal(run.page.url(), url, '원래 탭은 이동하지 않았다');
  });

  it('메일 발송 상태(email_status): 승인번호 검색, status 열', async () => {
    page.rows = [INV];
    const r = await setup().port.run(REQ({ stepId: 's33', playbook: MAIL, match: { approvalNo: INV.approvalNo! }, window: 'today' }));
    assert.ok(r.ok, JSON.stringify(r));
    assert.deepEqual(r.rows, [{ approvalNo: INV.approvalNo, status: '전송완료' }]);
  });

  it('0건도 건수 문구가 0이면 성공(부재 증거가 될 수 있는 유일한 빈 결과)', async () => {
    assert.deepEqual(await setup().port.run(REQ()), { ok: true, rows: [] });
  });

  for (const [list, why] of [['error', { sent: 'true', unanswered: 'true' }], ['dropped', { sent: 'true', unanswered: 'true' }], ['ignored', { sent: 'false', unanswered: 'false' }]] as const) {
    it(`조회 요청이 답을 받지 못했거나 나가지 않았으면(${list}) 표와 건수가 비어 보여도 0건이 아니라 lookup.incomplete`, async () => {
      page.rows = [INV];
      page.list = list;
      const { port, journal } = setup();
      assert.deepEqual(await port.run(REQ()), { ok: false, code: 'lookup.incomplete' });
      const { sent, unanswered } = journal.find(([t]) => t === 'lookup.table_failed')?.[1] ?? {};
      assert.deepEqual({ sent, unanswered }, why);
      page.list = 'ok';
      const again = await port.run(REQ());
      assert.ok(again.ok && again.rows.length === 1, JSON.stringify(again));
      await port.release();
    });
  }

  it('패키지가 목록 요청을 적어 두었으면(lookup.table.request) 다른 요청이 나간 것만으로는 0건이 아니다', async () => {
    const mutate = (f: PackageFiles) => void ((f.strings as Record<string, string>)['lookup.table.request'] = '/list');
    page.list = 'other';
    const { port, journal } = setup({ mutate });
    assert.deepEqual(await port.run(REQ()), { ok: false, code: 'lookup.incomplete' });
    assert.equal(journal.find(([t]) => t === 'lookup.table_failed')?.[1].sent, 'false');
    assert.ok(page.requests.includes('POST /menu'));
    page.list = 'ok';
    assert.deepEqual(await port.run(REQ()), { ok: true, rows: [] });
    await port.release();
  });

  for (const [list, why] of [['left', '답을 받기 전에'], ['reset', '답을 받은 뒤에']] as const) {
    it(`조회한 화면이 ${why} 새로 열리면(${list}) 거기 보이는 표는 조회한 결과가 아니라 lookup.incomplete`, async () => {
      const mutate = (f: PackageFiles) => {
        (f.strings as Record<string, string>)['lookup.table.request'] = '/list';
        const at = f.playbook.steps.findIndex((s) => s.type === 'click');
        f.playbook.steps.splice(at + 1, 0, { id: 'quiet', type: 'wait', for: 'idle', timeoutMs: 3_000 } as Step);
      };
      page.list = list;
      page.rows = list === 'reset' ? [{ ...INV, counterpartBizNo: '9999999999' }] : [];
      const { port, journal } = setup({ mutate });
      assert.deepEqual(await port.run(REQ()), { ok: false, code: 'lookup.incomplete' });
      const { sent, unanswered, replaced } = journal.find(([t]) => t === 'lookup.table_failed')?.[1] ?? {};
      assert.deepEqual({ sent, unanswered, replaced }, { sent: 'true', unanswered: String(list === 'left'), replaced: 'true' });
      page.list = 'ok';
      const again = await port.run(REQ());
      assert.ok(again.ok, JSON.stringify(again));
      await port.release();
    });
  }

  it('건수 문구와 행 수가 다르면 lookup.incomplete(덜 그린 표·쪽 넘김은 부재가 아니다)', async () => {
    page.rows = [INV];
    page.countSkew = 1;
    assert.deepEqual(await setup().port.run(REQ()), { ok: false, code: 'lookup.incomplete' });
  });

  it('match·승인번호 열 머리글을 못 찾으면 lookup.columns_missing(빈칸으로 읽어 "없음"이 되지 않게)', async () => {
    page.rows = [INV];
    page.heads = ['승인 번호(변경)', '공급받는자 등록번호', '작성일자', '공급가액', '세액'];
    assert.deepEqual(await setup().port.run(REQ()), { ok: false, code: 'lookup.columns_missing' });
  });

  it('조회 패키지 셀렉터가 틀리면 lookup.failed, 저널 lookup.step_failed에 스텝 id·종류·셀렉터 키(값 없음)', async () => {
    page.noSearch = true;
    page.rows = [INV];
    const s = setup({ mutate: quickFill });
    assert.deepEqual(await s.port.run(REQ({ purpose: 'baseline' })), { ok: false, code: 'lookup.failed' });
    const j = s.journal.find(([t]) => t === 'lookup.step_failed');
    assert.ok(j);
    assert.deepEqual({ ...j[1], code: '' }, { playbook: LOOKUP, purpose: 'baseline', stepId: 's2', stepType: 'fill', target: 'hometax.lookup.searchKey', code: '' });
    assert.ok(!JSON.stringify(s.journal).includes('2148651233'), '입력 값은 저널에 없다');
  });

  describe('① 조회 실패 = 게이트 전 핸드오프(발급 0, fail-closed)', () => {
    const ir = h01().playbook;
    const gate = [...ir.steps].find((x) => x.type === 'gate') as StepOf<'gate'>;
    const deps = (port: IrLookupPort): VerifyDeps => {
      const scope = newScope();
      for (const [k, v] of Object.entries(REQ().match)) scope.readback.set(k, v);
      return { lookup: port, book: new VerifyBook(), scope, clock: new FakeClock(), dict: h01().selectors, strings: h01().strings } as unknown as VerifyDeps;
    };
    it('기준선 조회가 실패하면(셀렉터·건수·열) takeBaseline은 verify.baseline_missing: 조율기는 게이트를 열지 않고 핸드오프한다', async () => {
      assert.ok(gate);
      for (const prep of [() => (page.noSearch = true), () => (page.countSkew = 2), () => (page.heads = ['?', '?', '?', '?', '?'])]) {
        Object.assign(page, { heads: ['승인번호', '공급받는자 등록번호', '작성일자', '공급가액', '세액'], countSkew: 0, noSearch: false, rows: [INV] });
        prep();
        const d = deps(setup({ mutate: quickFill }).port);
        assert.deepEqual(await takeBaseline(d, ir, gate), { ok: false, code: 'verify.baseline_missing' });
        assert.equal(d.book.baseline('s30'), undefined, '기준선을 적지 않았다(빈 기준선으로 새 건을 세지 않는다)');
      }
    });
    it('기준선이 되면 승인번호 집합을 적는다', async () => {
      page.rows = [INV];
      const d = deps(setup().port);
      assert.deepEqual(await takeBaseline(d, ir, gate), { ok: true });
      assert.deepEqual([...(d.book.baseline('s30') ?? [])], [INV.approvalNo]);
    });
  });

  describe('② 조회는 읽기만(V-22, 커밋 뒤 verify도 같다)', () => {
    it('verify(커밋 뒤) 조회도 발급 버튼·원래 탭을 건드리지 않는다: 시험 페이지의 /issue POST 0건', async () => {
      page.rows = [INV];
      const s = setup();
      for (const purpose of ['baseline', 'verify'] as const) assert.ok((await s.port.run(REQ({ purpose }))).ok);
      assert.deepEqual(page.requests.filter((q) => q.startsWith('POST') && q !== 'POST /list'), []);
    });
    const bad: Array<[string, (f: PackageFiles) => void]> = [
      ['commits:true 항목을 누름', (f) => {
        f.selectors.entries['hometax.lookup.searchButton']!.commits = true;
      }],
      ['navigationOnly 아닌 click', (f) => {
        delete (f.selectors.entries['hometax.lookup.searchButton'] as { navigationOnly?: boolean }).navigationOnly;
      }],
      ['searchbox·combobox·textbox(inputType text) 밖 fill', (f) => {
        f.selectors.entries['hometax.lookup.searchKey']!.role = 'button';
      }],
      ['inputType text 아닌 textbox fill', (f) => {
        f.selectors.entries['hometax.lookup.searchKey']!.role = 'textbox';
        f.selectors.entries['hometax.lookup.searchKey']!.inputType = 'other';
      }],
      ['submit 스텝', (f) => {
        f.playbook.steps.splice(2, 0, { id: 'sx', type: 'submit', target: 'hometax.lookup.searchButton' } as unknown as Step);
      }],
      ['effects 있음', (f) => {
        f.manifest.effects = ['send'];
      }],
    ];
    for (const [name, mutate] of bad) {
      it(`로더를 거치지 않은 패키지라도 ${name}이면 팝업을 열지 않고 lookup.package_invalid`, async () => {
        page.rows = [INV];
        const before = page.requests.length;
        assert.deepEqual(await setup({ mutate }).port.run(REQ()), { ok: false, code: 'lookup.package_invalid' });
        assert.equal(page.requests.length, before, '요청 0건');
      });
    }
    it('실행 핸들러 종류 = V-22 허용 목록(그 밖의 종류는 정적 검증이 막고 실행 핸들러도 없다)', async () => {
      const src = await fsp.readFile(new URL('../packages/engine/src/core/validate.ts', import.meta.url), 'utf8');
      const v22 = /export function lookupViolations[\s\S]*?const allowed = new Set\(\[([^\]]*)\]\)/.exec(src)?.[1];
      assert.ok(v22);
      assert.deepEqual([...v22.matchAll(/'(\w+)'/g)].map((m) => m[1]).sort(), [...LOOKUP_STEP_TYPES].sort());
    });
  });
});

describe('제품 조회 패키지 원본(게시할 판): IrLookupPort 관례', () => {
  it('hometax.cert.issued_list: 이름으로 찾지 않고 홈택스가 처음 보여 주는 최근 신청 목록을 읽는다. 행 수 = min(건수, 한 화면)이고 최근 것부터여야 다 왔다', () => {
    const f = loadPkg('hometax.cert.issued_list');
    assert.deepEqual(f.playbook.steps.map((s) => s.type), ['goto', 'wait', 'wait', 'wait', 'extract', 'extract', 'end'], '입력·클릭 없음');
    assert.deepEqual(lookupViolations(f), []);
    const at = (n: number) => Array.from({ length: n }, (_, i) => `2026-12-22 ${String(20 - i).padStart(2, '0')}:00:00`);
    const full = (count: string, rows: string[]) => newestComplete(f.strings, count, rows);
    assert.ok(full('0', []) && full('3', at(3)) && full('총 25건', at(10)));
    assert.ok(!full('3', at(2)) && !full('25', at(9)) && !full('5', at(10)), '행이 모자라거나 남는다');
    assert.ok(!full('3', at(3).reverse()), '오래된 것부터');
    assert.ok(!full('1', ['']) && !full('1', ['2026-12-22']), '접수일시를 못 읽음');
    assert.ok(!newestComplete(f.strings, undefined, []), '건수를 못 읽음');
  });
  it(`${LOOKUP}: 쪽 크기 50을 고르고 조회한 뒤 총 건수(count)로 완결을 본다. 한 쪽이 꽉 차도 건수와 같으면 다 왔다`, () => {
    const f = loadPkg(LOOKUP);
    assert.equal(f.playbook.steps[0]?.type, 'goto');
    const ex = f.playbook.steps.filter((s) => s.type === 'extract').map((s) => (s as StepOf<'extract'>).name);
    assert.deepEqual(ex, ['rows', 'count']);
    const sel = f.playbook.steps.filter((s) => s.type === 'select') as StepOf<'select'>[];
    assert.deepEqual(sel.map((s) => s.option), ['발급일자', f.strings['lookup.table.pageSize']]);
    assert.equal(f.strings['lookup.table.colAttr'], 'data-col_id');
    assert.ok(f.strings['lookup.column.approvalNo']);
    assert.ok(lookupComplete(f.playbook.steps, f.strings, '0', 0) && lookupComplete(f.playbook.steps, f.strings, '50', 50));
    assert.ok(!lookupComplete(f.playbook.steps, f.strings, '51', 50) && !lookupComplete(f.playbook.steps, f.strings, '', 0), '건수가 더 많거나 건수를 못 읽음');
    assert.deepEqual(lookupViolations(f), []);
    const page2 = f.selectors.entries[`${f.strings[LOOKUP_PAGE_PREFIX]}2`]!;
    page2.navigationOnly = false;
    assert.deepEqual(lookupViolations(f).map((x) => x.target), [`${f.strings[LOOKUP_PAGE_PREFIX]}2`]);
  });
  it(`${MAIL}: 승인번호와 공급받는자로 좁혀 조회하고 총 건수(count)로 완결을 본다. 한 쪽이 꽉 차도 건수와 같으면 다 왔다`, () => {
    const f = loadPkg(MAIL);
    assert.equal(f.manifest.version, '1.4.0');
    assert.equal(f.playbook.steps[0]?.type, 'goto');
    const fill = f.playbook.steps.find((s) => s.type === 'fill') as StepOf<'fill'> | undefined;
    assert.equal(fill?.value, '$inputs.approvalNo');
    const sel = f.playbook.steps.find((s) => s.type === 'select') as StepOf<'select'> | undefined;
    assert.equal(sel?.option, '공급받는자');
    const ex = f.playbook.steps.filter((s) => s.type === 'extract').map((s) => (s as StepOf<'extract'>).name);
    assert.deepEqual(ex, ['rows', 'count']);
    assert.equal(f.strings['lookup.table.colAttr'], 'data-col_id');
    assert.ok(f.strings['lookup.column.approvalNo']);
    const size = Number(f.strings['lookup.table.pageSize']);
    assert.ok(lookupComplete(f.playbook.steps, f.strings, String(size), size), '총 건수와 행 수가 같으면 다 왔다');
    assert.ok(!lookupComplete(f.playbook.steps, f.strings, String(size + 6), size), '총 건수보다 행이 적으면 다 안 왔다');
    assert.deepEqual(lookupViolations(f), []);
  });
  it('H-01 2.x의 lookupsUsed는 발급 목록 1.4.0뿐(메일발송목록은 보지 않는다), verify match 열은 모두 조회 패키지 열이 있다', () => {
    const g = loadPkg('hometax.invoice.issue');
    assert.match(g.manifest.version, /^2\.\d+\.\d+$/);
    assert.deepEqual(g.manifest.lookupsUsed.map((l) => `${l.id}@${l.version}`), [`${LOOKUP}@1.4.0`]);
    const flat: Step[] = [];
    const walk = (ss: readonly Step[]) => {
      for (const s of ss) {
        flat.push(s);
        for (const v of Object.values(s as unknown as Record<string, unknown>)) if (Array.isArray(v) && v.every((x) => x && typeof x === 'object' && 'type' in x)) walk(v as Step[]);
      }
    };
    walk(g.playbook.steps);
    for (const v of flat.filter((s) => s.type === 'verify') as StepOf<'verify'>[]) {
      const strings = loadPkg(v.lookup.playbook).strings;
      for (const col of Object.keys(v.lookup.match)) assert.ok(strings[`lookup.column.${col}`], `${v.id} ${col}`);
      if (v.lookup.rowVerdict) assert.ok(strings[`lookup.column.${v.lookup.rowVerdict.column}`]);
    }
  });
});
