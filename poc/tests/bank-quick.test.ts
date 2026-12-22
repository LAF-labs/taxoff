import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { LocateModel } from '../packages/engine/src/core/locate.ts';
import { SOURCE_NEEDS_USER, type SourceError } from '../packages/engine/src/bank/source.ts';
import { bankWebSource } from '../packages/engine/src/bank/web.ts';
import { BankQuickReader, type BankQuickOptions } from '../packages/vault/src/bank/quick.ts';
import { startHarness, type Harness } from './harness.ts';
import { RawEngine } from './raw-engine.ts';

interface Bank {
  login: string | null;
  fromId: string;
  rows: Array<{ day: string; n: number }>;
  emptyAlert: string | null;
}

const html = (b: Bank) => `<!doctype html><meta charset=utf-8><button id=open onclick="c056154.showSpeedDialog()">스피드계좌조회</button><div id=p></div><script>
const B = ${JSON.stringify(b)}, p = document.getElementById('p');
window.UI = { Alert() {}, Confirm() {} };
const post = (q) => new Promise((ok) => { const x = new XMLHttpRequest(); x.open('POST', '/nbi/jcc?withyou=BICOM0117&q=' + q); x.onload = () => ok(JSON.parse(x.responseText)); x.send(); });
window.c056154 = { showSpeedDialog() { p.innerHTML = '<form onsubmit="return false"><input id=c049624accNo title=계좌번호><input type=password id=c049624Pwd><input id=c049624Psnbizpeno7></form>'; } };
window.c049624 = { doSubmit: () => post('login').then(() => { if (B.login) return UI.Alert(B.login); p.innerHTML = '<form id=c055998Frm><input id=' + B.fromId + ' title="조회기간 시작일"><input id=edDt></form><div id=t></div>'; }) };
window.c055998 = { totCnt: 0, doSubmit: () => { const a = document.getElementById(B.fromId).value, z = document.getElementById('edDt').value; return post('rows&from=' + a + '&to=' + z).then((r) => {
  c055998.totCnt = r.length; document.getElementById('t').innerHTML = '';
  if (!r.length) { if (B.emptyAlert) UI.Alert(B.emptyAlert); return; }
  document.getElementById('t').innerHTML = '<table id=dataTableAll><thead><tr>' + ['No.', '거래일시', '적요', '기재내용', '찾으신금액(원)', '맡기신금액(원)', '거래후 잔액(원)', '취급점'].map((x) => '<th>' + x).join('') + '</thead><tbody>' + r.map((c) => '<tr>' + c.map((x) => '<td>' + x).join('')).join('') + '</tbody></table>';
}); } };
</script>`;

describe('우리 기업 빠른조회에서 비밀번호를 넣고 [조회]를 누른 뒤(실화면 스크립트 모양, 2026-12-22)', () => {
  const scope = 'business-b0020-0123456789abcdef';
  const account = '1000000000000';
  let bank: Bank;
  let calls: { login: number; asked: number; periods: Array<[string, string]>; ok: number; wrong: number };
  let srv: http.Server;
  let h: Harness;
  let reader: BankQuickReader;
  let targetId: string;
  let run = 0;

  before(async () => {
    srv = http.createServer((req, res) => {
      const u = new URL(req.url!, 'http://x');
      if (u.pathname !== '/nbi/jcc') return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html(bank));
      if (u.searchParams.get('q') === 'login') return void (calls.login++, res.end('{}'));
      const [from, to] = [u.searchParams.get('from')!, u.searchParams.get('to')!];
      calls.periods.push([from, to]);
      const all = bank.rows.filter((r) => r.day >= from && r.day <= to).flatMap((r) => Array.from({ length: r.n }, (_, i) => [r.day, i] as const));
      res.end(JSON.stringify(all.slice(0, 600).map(([day, i], k) => [k + 1, `${day} 10:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`, '인터넷', '가나상사', '0', '1,000', '5,000', '본점'])));
    });
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
    h = await startHarness();
    await h.client.rpc('browser.launch');
    ({ targetId } = await new RawEngine(h.client).attachRunPage());
    await h.vault.profileChecked();
    const relay = h.vault.relay!;
    const o: BankQuickOptions = {
      log: h.log,
      send: (m, p, sid) => relay.send(m, p, sid),
      exposed: (id) => relay.exposedTarget(id),
      scrub: async () => true,
      secret: async () => (calls.asked++, { ok: true, fresh: true }),
      authOk: async () => void calls.ok++,
      authFailed: async () => void calls.wrong++,
      site: { main: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/`, host: '127.0.0.1' },
      waitMs: 1_500,
      pollMs: 50,
    };
    reader = new BankQuickReader(o);
  });
  after(async () => {
    await h.close();
    srv.closeAllConnections();
    srv.close();
  });
  beforeEach(() => {
    bank = { login: null, fromId: 'staDt', rows: [], emptyAlert: null };
    calls = { login: 0, asked: 0, periods: [], ok: 0, wrong: 0 };
  });

  const read = (hints: unknown = {}, runId = `q${++run}`) => reader.read({ runId, targetId, bank: '0020', account, owner: '1234567890', scope, from: '2025-12-22', to: '2026-12-22', hints });
  const fetchWith = (locate: LocateModel | null) =>
    bankWebSource({
      open: async () => ({ targetId }),
      vault: { rpc: async <T>(_m: string, p: Record<string, unknown>) => (await reader.read({ ...p, scope })) as T },
      ownerNo: () => '1234567890',
      busy: () => false,
      hold: () => () => {},
      locate: () => locate,
    }).fetch({ id: 'a', profileId: 'p', bank: '우리은행', number: account, last4: '0000' }, { from: '2026-12-01', to: '2026-12-22' }, { run: { runId: `q${++run}` } });
  const codeOf = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e as SourceError).code);

  it('1년을 92일씩 나눠 묻고, 줄이 없는 기간은 0줄로 두고, 받은 줄을 모두 준다', async () => {
    bank.rows = [{ day: '2026.12.20', n: 3 }];
    const r = await read();
    assert.ok(r.ok && r.rows.length === 3);
    assert.deepEqual(calls.periods[0], ['2025.12.22', '2026.03.23']);
    assert.equal(calls.periods.at(-1)![1], '2026.12.22');
    assert.deepEqual([calls.login, calls.asked, calls.ok], [1, 1, 1]);
    bank.emptyAlert = '해당 기간의 거래내역이 없습니다.';
    const again = await read();
    assert.ok(again.ok && again.rows.length === 3);
  });

  it('600줄이 나오면 기간을 나눠 다시 묻고, 하루가 600줄이면 일부만 주지 않는다', async () => {
    bank.rows = [{ day: '2026.12.01', n: 400 }, { day: '2026.12.20', n: 350 }];
    const r = await read();
    assert.ok(r.ok && r.rows.length === 750);
    bank.rows = [{ day: '2026.12.20', n: 700 }];
    assert.equal(await codeOf(fetchWith(null)), 'source.too_many_rows');
  });

  it('비밀번호가 틀리면 기억값을 지우고 한 번만 보낸다. 빠른조회에 없는 계좌는 등록으로 간다', async () => {
    bank.login = '계좌비밀번호 오류입니다. (1회) 5회 초과 시 거래가 정지됩니다.';
    assert.equal(await codeOf(fetchWith(null)), 'source.pw_wrong');
    assert.deepEqual([calls.login, calls.wrong, calls.ok], [1, 1, 0]);
    bank.login = '조회할 수 없는 계좌입니다.<br/>계좌번호를 다시 확인해주세요.<br/>스피드계좌에 등록되지 않은 계좌인 경우<br/>스피드계좌 등록을 해주세요.';
    assert.equal(await codeOf(fetchWith(null)), 'source.needs_register');
  });

  it('은행이 모르는 말로 거절하면 받아들인 것으로 보지 않고, 다음 날 스스로 다시 넣지 않는 연결 오류로 둔다', async () => {
    bank.login = '예상치 못한 오류가 발생하였습니다.';
    assert.equal(await codeOf(fetchWith(null)), 'source.login_unclear');
    assert.ok(SOURCE_NEEDS_USER.has('source.login_unclear'));
    assert.deepEqual([calls.login, calls.ok], [1, 0]);
  });

  it('비밀번호를 보낸 뒤 화면이 바뀌어 칸을 다시 찾아도 비밀번호는 다시 묻지도 보내지도 않고 그 화면에서 잇는다', async () => {
    bank.fromId = 'startDay';
    bank.rows = [{ day: '2026.12.20', n: 2 }];
    const found: LocateModel = { propose: async () => [{ kind: 'css', value: '#startDay' }] } as unknown as LocateModel;
    const got = await fetchWith(found);
    assert.equal(got.rows.length, 2);
    assert.deepEqual([calls.login, calls.asked, calls.ok], [1, 1, 1]);
    const wrong: LocateModel = { propose: async () => [{ kind: 'css', value: '#nope' }] } as unknown as LocateModel;
    assert.equal(await codeOf(fetchWith(wrong)), 'source.login_unclear');
    assert.deepEqual([calls.login, calls.asked], [2, 2]);
  });
});
