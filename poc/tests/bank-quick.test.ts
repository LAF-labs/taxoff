import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { LocateModel } from '../packages/engine/src/core/locate.ts';
import { SOURCE_NEEDS_USER, type SourceError } from '../packages/engine/src/bank/source.ts';
import { bankOwner, bankWebSource } from '../packages/engine/src/bank/web.ts';
import { BankQuickReader, maskAlert, parseQuickTable, type BankQuickOptions } from '../packages/vault/src/bank/quick.ts';
import { startHarness, type Harness } from './harness.ts';
import { RawEngine } from './raw-engine.ts';

interface Bank {
  login: string | null;
  /** 안내 없이 거절해 1단계 화면이 그대로 남는다. 달력 칸이 같이 보인다 */
  silent?: boolean;
  fromId: string;
  /** 13자리가 아닌 계좌처럼 은행 스크립트가 외화로 본다 */
  foreign?: boolean;
  rows: Array<{ day: string; n: number }>;
  emptyAlert: string | null;
  queryAlert: string | null;
  /** 은행이 조회를 거절한 까닭을 표 안 한 줄로 쓴다 */
  refusedInTable?: string;
  /** 전체 줄 표에서 빠진 줄 */
  lost?: number;
}

const html = (b: Bank) => `<!doctype html><meta charset=utf-8><button id=open onclick="c056154.showSpeedDialog()">스피드계좌조회</button><div id=p></div><script>
const B = ${JSON.stringify(b)}, p = document.getElementById('p');
window.UI = { Alert() {}, Confirm() {} };
const post = (q) => new Promise((ok) => { const x = new XMLHttpRequest(); x.open('POST', '/nbi/jcc?withyou=BICOM0117&q=' + q); x.onload = () => ok(JSON.parse(x.responseText)); x.send(); });
window.c056154 = { showSpeedDialog() { p.innerHTML = '<form id=c049624Frm onsubmit="return false"><input type=hidden name=div value=' + (B.foreign ? 'B' : 'A') + '><input id=c049624accNo title=계좌번호><div id=curcd3><button type=button value=KRW>KRW</button><input type=hidden name=curcd3></div><input type=password id=c049624Pwd><input id=c049624Psnbizpeno7 name=own><button type=button id=btnLogin onclick="c049624.doSubmit()">조회</button></form>' + (B.silent ? '<input id=calA title=시작일><input id=calB title=종료일>' : ''); const f = document.getElementById('c049624Frm'); f.querySelector('button').onclick = () => { f.curcd3.value = 'KRW'; }; } };
window.c049624 = { doSubmit: () => { const f = document.getElementById('c049624Frm'); if (f.div.value === 'B' && !f.curcd3.value) return UI.Alert('통화코드를 선택하세요'); return post('login&own=' + f.own.value).then(() => { if (B.login) return UI.Alert(B.login); if (B.silent) return; p.innerHTML = '<form id=c055998Frm><input id=' + B.fromId + ' title="조회기간 시작일"><input id=edDt></form>' + ['dataTable', 'dataTableAll'].map((id) => '<table id=' + id + '><thead><tr>' + ['No.', '거래일시', '적요', '기재내용', '찾으신금액', '맡기신금액', '거래후 잔액(원)', '취급점'].map((x) => '<th>' + x).join('') + '</thead><tbody></tbody></table>').join(''); }); } };
window.c055998 = { totCnt: 0, doSubmit: () => { const a = document.getElementById(B.fromId).value, z = document.getElementById('edDt').value; return post('rows&from=' + a + '&to=' + z).then((r) => {
  if (B.queryAlert) return UI.Alert(B.queryAlert);
  const put = (id, rows) => { document.getElementById(id).tBodies[0].innerHTML = rows; }, line = (m) => '<tr><td colspan=8>' + m + '</td></tr>';
  c055998.totCnt = r.length; put('dataTable', ''); put('dataTableAll', '');
  if (B.refusedInTable) return put('dataTable', line(B.refusedInTable));
  if (!r.length) { if (B.emptyAlert) return UI.Alert(B.emptyAlert); put('dataTable', line('조회된 내역이 없습니다.')); return put('dataTableAll', line('조회된 내역이 없습니다.')); }
  const trs = (rows) => rows.map((c) => '<tr>' + c.map((x) => '<td>' + x).join('')).join('');
  put('dataTable', trs(r.slice(0, 20))); put('dataTableAll', trs(r.slice(0, r.length - (B.lost || 0))));
}); } };
</script>`;

describe('우리 기업 빠른조회에서 비밀번호를 넣고 [조회]를 누른 뒤(실화면 스크립트 모양, 2026-12-22)', () => {
  const scope = 'business-b0020-0123456789abcdef';
  const account = '1000000000000';
  let bank: Bank;
  let calls: { login: number; asked: number; periods: Array<[string, string]>; ok: number; wrong: number; own: string[]; births: number };
  const logs: string[] = [];
  let birthAnswers: string[] = [];
  let texts: string[] = [];
  let suspect = false;
  let srv: http.Server;
  let h: Harness;
  let reader: BankQuickReader;
  let targetId: string;
  let run = 0;
  let stored = false;

  before(async () => {
    srv = http.createServer((req, res) => {
      const u = new URL(req.url!, 'http://x');
      if (u.pathname !== '/nbi/jcc') return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html(bank));
      if (u.searchParams.get('q') === 'login') return void (calls.login++, calls.own.push(u.searchParams.get('own')!), res.end('{}'));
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
      log: { event: (code, f) => void logs.push(`${code} ${JSON.stringify(f)}`) },
      send: (m, p, sid) => relay.send(m, p, sid),
      exposed: (id) => relay.exposedTarget(id),
      scrub: async () => true,
      birth: async () => (calls.births++, birthAnswers.length > 1 ? (birthAnswers.shift(), { ok: false, reason: 'invalid' }) : { ok: true, birth: birthAnswers[0]! }),
      sending: async (kind, _s, on) => void (kind === 'bank_account_password' && (suspect = on)),
      alertText: (_at, t) => void texts.push(...t),
      secret: async () => (stored && !suspect ? { ok: true, fresh: false } : (calls.asked++, { ok: true, fresh: true })),
      authOk: async (_r, kind) => void (kind === 'bank_account_password' && (calls.ok++, (stored = true), (suspect = false))),
      authFailed: async (kind) => void (kind === 'bank_account_password' && (calls.wrong++, (stored = false))),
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
    stored = false;
    suspect = false;
    birthAnswers = ['900101'];
    texts = [];
    logs.length = 0;
    bank = { login: null, fromId: 'staDt', rows: [], emptyAlert: null, queryAlert: null };
    calls = { login: 0, asked: 0, periods: [], ok: 0, wrong: 0, own: [], births: 0 };
  });

  const read = (hints: unknown = {}, runId = `q${++run}`) => reader.read({ runId, targetId, bank: '0020', account, owner: '1234567890', scope, from: '2025-12-22', to: '2026-12-22', hints });
  const fetchWith = (locate: LocateModel | null, runId = `q${++run}`, onProgress?: (p: unknown) => void) =>
    bankWebSource({
      open: async () => ({ targetId }),
      vault: { rpc: async <T>(_m: string, p: Record<string, unknown>) => (await reader.read({ ...p, scope })) as T },
      ownerNo: () => '1234567890',
      busy: () => false,
      hold: () => () => {},
      locate: () => locate,
    }).fetch({ id: 'a', profileId: 'p', bank: '우리은행', number: account, last4: '0000' }, { from: '2026-12-01', to: '2026-12-22' }, { run: { runId }, ...(onProgress ? { onProgress } : {}) }).finally(() => reader.runEnded(runId));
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
    assert.deepEqual([calls.login, calls.asked, stored], [2, 1, false]);
  });

  for (const [what, b, code] of [
    ['로그인에서 모르는 말로 거절', { login: '예상치 못한 오류가 발생하였습니다.' }, 'source.login_unclear'],
    ['기간 칸을 끝내 못 찾음', { fromId: 'startDay' }, 'source.login_unclear'],
  ] as const) {
    it(`기억한 비밀번호를 보냈는데 ${what}이면 지우고, 다음에는 사장님이 다시 넣어야 보낸다`, async () => {
      stored = true;
      Object.assign(bank, b);
      assert.equal(await codeOf(fetchWith(null)), code);
      assert.deepEqual([calls.login, calls.asked, calls.ok, stored], [1, 0, 0, false]);
      assert.equal(await codeOf(fetchWith(null)), code);
      assert.deepEqual([calls.login, calls.asked, calls.ok, stored], [2, 1, 0, false]);
    });
  }

  for (const [what, b, code] of [
    ['기간 화면이 뜬 뒤 비밀번호가 틀림', { queryAlert: '계좌비밀번호 오류입니다. (1회)' }, 'source.pw_wrong'],
    ['기간 화면이 뜬 뒤 잠김', { queryAlert: '비밀번호 오류 횟수 초과로 거래가 정지되었습니다.' }, 'source.pw_locked'],
  ] as const) {
    it(`기간 화면에서 기억한 뒤라도 ${what.replace('기간 화면이 뜬 뒤 ', '')}이면 지우고, 다음에는 다시 묻는다`, async () => {
      stored = true;
      Object.assign(bank, b);
      assert.equal(await codeOf(fetchWith(null)), code);
      assert.deepEqual([calls.login, calls.asked, stored], [1, 0, false]);
      assert.equal(await codeOf(fetchWith(null)), code);
      assert.deepEqual([calls.login, calls.asked, stored], [2, 1, false]);
    });
  }

  it('기간 화면이 뜨면 은행이 비밀번호를 받아들인 것이다: 기억하고, 조회가 거절돼도 다시 묻지 않고 0줄로 읽지 않는다', async () => {
    const seen: unknown[] = [];
    for (const b of [{ queryAlert: '처리할 수 없습니다.' }, { queryAlert: null, refusedInTable: '일시적으로 조회할 수 없습니다.' }]) {
      Object.assign(bank, b);
      assert.equal(await codeOf(fetchWith(null, undefined, (p) => seen.push(p))), 'source.failed');
    }
    assert.deepEqual([calls.login, calls.asked, stored], [2, 1, true]);
    assert.ok(seen.some((p) => (p as { signedIn?: boolean }).signedIn));
    assert.deepEqual(texts, ['처리할 수 없습니다.', '일시적으로 조회할 수 없습니다.']);
    bank.refusedInTable = undefined;
    bank.rows = [{ day: '2026.12.20', n: 2 }];
    assert.equal(await codeOf(fetchWith(null)), 'ok');
    assert.equal(calls.asked, 1);
  });

  for (const query of ['#btnLogin', '#nope']) {
    it(`안내 없이 거절돼 1단계 화면이 남으면 모델이 칸을 잘못 골라도(${query}) 한 번만 보내고 지운다`, async () => {
      stored = true;
      bank.silent = true;
      const pickWrong = { propose: async (q: unknown) => [{ kind: 'css', value: /종료일/.test(JSON.stringify(q)) ? '#calB' : /시작일/.test(JSON.stringify(q)) ? '#calA' : query }] } as unknown as LocateModel;
      assert.equal(await codeOf(fetchWith(pickWrong)), 'source.login_unclear');
      assert.deepEqual([calls.login, calls.ok, stored], [1, 0, false]);
      for (const hints of [{ from: { id: 'calA' }, to: { id: 'calB' } }, { from: { id: 'calA' }, to: { id: 'calB' }, query: { id: 'btnLogin' } }]) {
        stored = true;
        calls.login = 0;
        const runId = `q${++run}`;
        const r = await read(hints, runId);
        await reader.runEnded(runId);
        assert.deepEqual([r.ok, calls.login, calls.ok, stored], [false, 1, 0, false]);
      }
    });
  }

  it('모델이 찾아 준 기간 화면은 첫 기간 조회의 답을 봐야 기억한다', async () => {
    bank.fromId = 'startDay';
    bank.queryAlert = '처리할 수 없습니다.';
    const found = { propose: async () => [{ kind: 'css', value: '#startDay' }] } as unknown as LocateModel;
    assert.equal(await codeOf(fetchWith(found)), 'source.login_unclear');
    assert.deepEqual([calls.login, calls.ok, stored], [1, 0, false]);
  });

  it('은행이 센 줄 수와 읽은 줄 수가 다르면 일부만 주지 않는다', async () => {
    bank.rows = [{ day: '2026.12.20', n: 30 }];
    bank.lost = 1;
    assert.equal(await codeOf(fetchWith(null)), 'source.site_changed');
  });

  it('못 읽은 칸은 모양만 로그에 남긴다', () => {
    const head = ['No.', '거래일시', '적요', '기재내용', '찾으신금액', '맡기신금액', '거래후 잔액(원)', '취급점'];
    const row = (at: string, bal: string) => parseQuickTable(head, [['1', at, '', '', '1,000', '', bal, '']], '2026-12-01', '2026-12-22');
    assert.deepEqual(row('2026.12.20 1023', '5,000'), { ok: false, reason: 'site_changed', shape: 'at:9.9.9_9' });
    assert.deepEqual(row('2026.12.20 10.23.00', '5,000달러'), { ok: false, reason: 'site_changed', shape: 'balance:9_9x' });
  });

  it('첫 기간 조회에 답이 오면(내역 없음도) 기억하고 다음에는 묻지 않는다', async () => {
    bank.emptyAlert = '조회된 거래내역이 없습니다.';
    assert.equal(await codeOf(fetchWith(null)), 'ok');
    assert.equal(await codeOf(fetchWith(null)), 'ok');
    assert.deepEqual([calls.login, calls.asked, stored], [2, 1, true]);
  });

  it('개인사업자는 사업자등록번호 대신 대표 생년월일을 보내고, 날짜가 아니면 다시 묻고, 보낸 뒤 화면에서 지운다', async () => {
    assert.equal(bankOwner({ bizNo: '123-45-67890', corpNo: null }), 'birth');
    assert.equal(bankOwner({ bizNo: '123-86-67890', corpNo: null }), '1238667890');
    assert.equal(bankOwner({ bizNo: '123-45-67890', corpNo: '1101110000000' }), '1234567890');
    birthAnswers = ['991399', '900101'];
    bank.login = '확인할 수 없습니다.';
    const r = await reader.read({ runId: `q${++run}`, targetId, bank: '0020', account, owner: 'birth', scope, from: '2026-12-01', to: '2026-12-22' });
    assert.deepEqual([r.ok, calls.own, calls.births, calls.asked], [false, ['900101'], 2, 1]);
    const t = h.vault.relay!.targets.get(targetId)!;
    const left = await h.vault.relay!.send<{ result: { value?: unknown } }>('Runtime.evaluate', { expression: `document.getElementById('c049624Psnbizpeno7').value`, returnByValue: true }, t.vaultSession);
    assert.equal(left.result.value, '');
  });

  it('은행 스크립트가 외화로 보는 계좌(13자리가 아님)는 원화를 골라 보낸다', async () => {
    bank.foreign = true;
    bank.rows = [{ day: '2026.12.20', n: 1 }];
    assert.equal(await codeOf(fetchWith(null)), 'ok');
    assert.equal(calls.login, 1);
  });

  it('보낸 뒤 답을 못 보고 금고가 끊겨도 기억한 비밀번호를 다시 보내지 않는다', async () => {
    stored = true;
    bank.fromId = 'startDay';
    await read({}, 'q-cut');
    assert.deepEqual([calls.login, calls.asked, suspect], [1, 0, true]);
    (reader as unknown as { submitted: null }).submitted = null;
    await read({}, 'q-next');
    assert.deepEqual([calls.login, calls.asked], [2, 1]);
  });

  it('은행 안내 문구는 숫자와 이름을 가려 PC에만 남기고, 로그에는 요청이 나갔는지만 남긴다', async () => {
    bank.login = '홍길동님의 계좌 1002-123-456789를 확인할 수 없습니다. [BEDDP02140]';
    await codeOf(fetchWith(null));
    assert.deepEqual(texts, ['○○○님의 계좌 #-#-#를 확인할 수 없습니다. [BEDDP#]']);
    assert.equal(maskAlert('김철수 고객 (1회)'), '○○○ 고객 (#회)');
    assert.ok(logs.some((l) => l.startsWith('vault.bank_quick_login') && l.includes('"request_left":true')));
    assert.ok(!logs.some((l) => /홍길동|확인할/.test(l)));
  });
});
