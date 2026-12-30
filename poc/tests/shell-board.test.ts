import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { addMonths, againFor, buildBoard, daysBetween, dismissSeen, issuedFromSales, lastMonthIssued, readSeen, stampSeen, type Board, type BoardInput, type BoardItem, type BoardSeen, type IssuedInvoice } from '../apps/desktop/src/board.ts';

const base = (o: Partial<BoardInput> = {}): BoardInput => ({ today: '2026-11-05', issued: [], runs: [], docs: [], ...o });
const sold = (who: string, date: string, total: number): IssuedInvoice => ({ cpId: `id-${who}`, who, date, total, supply: null, item: null });
const texts = (b: Board) => b.items.map((i) => [i.label, i.detail]);
const src = (rel: string) => fs.readFileSync(path.resolve(import.meta.dirname, rel), 'utf8');

describe('날짜 도우미', () => {
  it('addMonths는 해를 넘기고, daysBetween은 달력 날짜 차이', () => {
    assert.equal(addMonths('2026-12', 1), '2027-01');
    assert.equal(addMonths('2026-01', -1), '2025-12');
    assert.equal(daysBetween('2026-11-05', '2026-12-10'), 35);
    assert.equal(daysBetween('2026-03-01', '2026-02-28'), -1);
  });
});

describe('세금계산서 알림', () => {
  it('지난달 발급했고 이번 달 아직인 거래처만, 지난달 마지막 건 금액으로 묻고, 누르면 그 거래처로 채운 카드(ADR-033 결정 3)', () => {
    const b = buildBoard(
      base({
        today: '2026-11-28',
        issued: [
          sold('A상사', '2026-10-04', 3_630_000),
          sold('A상사', '2026-10-28', 1_100_000),
          sold('B상사', '2026-10-11', 605_000),
          sold('B상사', '2026-11-02', 605_000),
          sold('C테크', '2026-09-20', 440_000),
        ],
      }),
    );
    assert.deepEqual(texts(b), [['세금계산서', 'A상사에 지난달처럼 110만원 발급할까요?']]);
    const a = b.items[0]!;
    assert.equal(a.kind, 'invoice');
    assert.equal(a.id, 'cp:2026-11:A상사', '달이 바뀌면 새 알림');
    assert.deepEqual(a.target, { to: 'again', counterpartyId: 'id-A상사', draft: { amount: 1_100_000, vat: 'included', item: null } });
  });

  it('지난달 발급은 거래처별 매출 장부에서 온다: 지금 거래처 목록에 있는 곳만, 0원 이하·수정세금계산서로 다 취소된 건·세액 0원(영세율, 앱은 10%로만 발급)은 빼고, 누르면 쓰는 건은 알림에 보인 그 건', () => {
    const issued = issuedFromSales(
      [
        { counterpartyId: 'cpA', recent: [{ day: '2026-10-28', total: 1_100_000, left: { total: 1_100_000, supply: 1_000_000 }, tax: 100_000, credited: 0, item: '포장재' }, { day: '2026-10-04', total: 3_630_000, left: { total: 3_630_000, supply: null }, tax: null, credited: 0, item: null }] },
        { counterpartyId: 'cpB', recent: [{ day: '2026-10-11', total: 0, left: { total: 0, supply: 0 }, tax: 0, credited: 0, item: null }] },
        { counterpartyId: 'cpC', recent: [{ day: '2026-10-25', total: -2_200_000, left: { total: -2_200_000, supply: -2_000_000 }, tax: -200_000, credited: 2_200_000, item: '납품' }, { day: '2026-10-10', total: 2_200_000, left: { total: 2_200_000, supply: 2_000_000 }, tax: 200_000, credited: 2_200_000, item: '납품' }] },
        { counterpartyId: 'cpZ', recent: [{ day: '2026-10-12', total: 5_000_000, left: { total: 5_000_000, supply: 5_000_000 }, tax: 0, credited: 0, item: '수출' }] },
        { counterpartyId: 'cpGone', recent: [{ day: '2026-10-20', total: 605_000, left: { total: 605_000, supply: 550_000 }, tax: 55_000, credited: 0, item: null }] },
      ],
      [{ id: 'cpA', name: 'A상사' }, { id: 'cpB', name: 'B상사' }, { id: 'cpC', name: 'C테크' }, { id: 'cpZ', name: '수출상사' }],
    );
    assert.deepEqual(texts(buildBoard(base({ today: '2026-11-28', issued }))), [['세금계산서', 'A상사에 지난달처럼 110만원 발급할까요?']]);
    assert.deepEqual(lastMonthIssued(issued, '2026-11'), [{ cpId: 'cpA', who: 'A상사', date: '2026-10-28', total: 1_100_000, supply: 1_000_000, item: '포장재' }]);
  });

  it('대화의 "지난번처럼"(againFor)은 달을 묻지 않고 그 거래처의 마지막 발급으로, 이번 달에 이미 발급했으면 this_month, 발급이 없으면 none', () => {
    const issued: IssuedInvoice[] = [
      { cpId: 'cpA', who: 'A상사', date: '2026-08-05', total: 550_000, supply: 500_000, item: '포장재' },
      { cpId: 'cpA', who: 'A상사', date: '2026-09-20', total: 330_000, supply: null, item: '배송비' },
      { cpId: 'cpB', who: 'B상사', date: '2026-10-02', total: 110_000, supply: 100_000, item: null },
      { cpId: 'cpB', who: 'B상사', date: '2026-11-03', total: 220_000, supply: 200_000, item: null },
    ];
    assert.deepEqual(['cpA', 'cpB', 'cpC'].map((id) => againFor(issued, '2026-11', id)), [{ amount: 330_000, vat: 'included', item: '배송비' }, 'this_month', 'none']);
  });

  it('그 거래처 발급이 진행 중이면 묻지 않는다. 끝난 실행은 막지 않는다. 실행 자체는 알림이 아니다(대화에 보임)', () => {
    const b = buildBoard(
      base({
        issued: [sold('A상사', '2026-10-04', 1), sold('B상사', '2026-10-04', 1), sold('C테크', '2026-10-04', 1)],
        runs: [
          { id: 'r1', status: 'waiting', who: 'A상사' },
          { id: 'r2', status: 'attention', who: 'B상사' },
          { id: 'r3', status: 'stopped', who: 'C테크' },
          { id: 'r4', status: 'issuing', who: 'D' },
        ],
      }),
    );
    assert.deepEqual(b.items.map((i) => i.id), ['cp:2026-11:C테크']);
  });
});

describe('서류 알림', () => {
  it('같은 서류는 가장 새로 발급한 것만 보고, 발급 30일째부터 일주일 동안만, 누르면 문서함의 그 서류', () => {
    const docs = [
      { id: 'd1', name: '납세증명서', issuedOn: '2026-10-06' },
      { id: 'd2', name: '납세증명서', issuedOn: '2026-09-01' },
      { id: 'd3', name: '사업자등록증명', issuedOn: '2026-09-30' },
      { id: 'd4', name: '중소기업확인서', issuedOn: '2026-09-29' },
      { id: 'd5', name: '부가세 과세표준증명', issuedOn: '2026-10-07' },
      { id: 'd6', name: '종이 서류', issuedOn: null },
    ];
    const b = buildBoard(base({ docs }));
    assert.deepEqual(texts(b), [
      ['서류', '사업자등록증명을 발급한 지 30일이 지났어요.'],
      ['서류', '납세증명서를 발급한 지 30일이 지났어요.'],
    ]);
    assert.deepEqual(b.items.map((i) => [i.kind, i.target]), [['doc', { to: 'doc', id: 'd3' }], ['doc', { to: 'doc', id: 'd1' }]]);
    const renewed = buildBoard(base({ docs: [...docs, { id: 'd7', name: '납세증명서', issuedOn: '2026-11-01' }] }));
    assert.ok(!renewed.items.some((i) => i.detail.startsWith('납세증명서')), '다시 발급하면 알림이 사라진다');
  });
});

describe('알림함 시각과 지우기', () => {
  const inv = (detail = 'A상사에 지난달처럼 110만원 발급할까요?'): BoardItem => ({ id: 'cp:2026-11:A상사', kind: 'invoice', label: '세금계산서', detail, tone: null, target: { to: 'again', counterpartyId: 'a', draft: { amount: 1_100_000, vat: 'included', item: null } } });
  const dep = (n: number, about = Array.from({ length: n }, (_, i) => `t${i}`)): BoardItem => ({ id: 'bank-review', kind: 'deposit', label: '입금 확인', detail: `맞춰 볼 입금이 ${n}건 있어요.`, tone: null, target: { to: 'view', view: 'bank', filter: 'review' }, about });
  const board = (...items: BoardItem[]): Board => ({ month: '2026-11', items, setup: [] });
  const T1 = '2026-11-05T01:00:00.000Z';
  const T2 = '2026-11-05T03:00:00.000Z';
  const T3 = '2026-11-05T05:00:00.000Z';

  it('처음 본 시각을 기억해 다시 계산해도 그대로, 내용이 바뀌면 새 알림(새 시각)', () => {
    const one = stampSeen(board(inv(), dep(1)), {}, 'business', T1);
    assert.deepEqual(one.board.items.map((i) => i.at), [T1, T1]);
    const two = stampSeen(board(inv(), dep(2)), one.seen, 'business', T2);
    assert.deepEqual(two.board.items.map((i) => [i.id, i.at]), [['cp:2026-11:A상사', T1], ['bank-review', T2]]);
    assert.equal(Object.keys(two.seen).length, 2, '지난 내용의 기록은 남기지 않는다');
  });

  it('지운 알림은 그대로인 동안 안 보이고, 내용이 바뀌거나 없어졌다가 다시 생기면 새로 보인다', () => {
    const one = stampSeen(board(inv(), dep(1)), {}, 'business', T1);
    const gone = dismissSeen(one.seen, 'business', one.board.items, ['bank-review']);
    assert.deepEqual(stampSeen(board(inv(), dep(1)), gone, 'business', T2).board.items.map((i) => i.id), ['cp:2026-11:A상사']);
    assert.deepEqual(stampSeen(board(inv(), dep(3)), gone, 'business', T2).board.items.map((i) => [i.id, i.at]), [['cp:2026-11:A상사', T1], ['bank-review', T2]]);
    const away = stampSeen(board(inv()), gone, 'business', T2);
    assert.deepEqual(stampSeen(board(inv(), dep(1)), away.seen, 'business', T3).board.items.map((i) => [i.id, i.at]), [['cp:2026-11:A상사', T1], ['bank-review', T3]]);
  });

  it('지운 입금 알림은 건수가 줄면 그대로 안 보이고, 건수가 같아도 새 입금이 끼면 다시 보인다', () => {
    const one = stampSeen(board(dep(2, ['a', 'b'])), {}, 'business', T1);
    assert.ok(!('about' in one.board.items[0]!), '화면에는 어느 입금인지 보내지 않는다');
    const gone = dismissSeen(one.seen, 'business', one.board.items, ['bank-review']);
    const fewer = stampSeen(board(dep(1, ['b'])), gone, 'business', T2);
    assert.deepEqual(fewer.board.items, []);
    assert.deepEqual(stampSeen(board(dep(2, ['b', 'c'])), fewer.seen, 'business', T3).board.items.map((i) => i.at), [T3]);
    assert.deepEqual(stampSeen(board(dep(2, ['b', 'c'])), gone, 'business', T3).board.items.map((i) => i.at), [T3]);
  });

  it('열어 본 알림은 읽음으로 남고, 새 알림과 내용이 바뀐 알림, 새로 생긴 덜 끝난 설정만 안 읽음이다', () => {
    const chrome = { id: 'chrome', label: '크롬 설치', view: 'chrome' as const };
    const withSetup = (...items: BoardItem[]): Board => ({ ...board(...items), setup: [chrome] });
    const unread = (b: Board) => [...b.items, ...b.setup].filter((x) => x.unread).map((x) => x.id);
    const one = stampSeen(withSetup(inv(), dep(1)), {}, 'business', T1);
    assert.deepEqual(unread(one.board), ['cp:2026-11:A상사', 'bank-review', 'chrome']);
    const read = readSeen(one.seen, 'business', one.board.items, one.board.setup);
    assert.deepEqual(unread(stampSeen(withSetup(inv(), dep(1)), read, 'business', T2).board), []);
    assert.deepEqual(unread(stampSeen(withSetup(inv(), dep(2)), read, 'business', T2).board), ['bank-review']);
    const away = stampSeen(board(inv()), read, 'business', T2);
    assert.deepEqual(unread(stampSeen(withSetup(inv()), away.seen, 'business', T3).board), ['chrome']);
    const part = readSeen(one.seen, 'business', one.board.items.slice(0, 1), []);
    assert.deepEqual(unread(stampSeen(withSetup(inv(), dep(1)), part, 'business', T2).board), ['bank-review', 'chrome'], '보이지 않은 것은 읽음이 아니다');
  });

  it('모두 지우기는 보인 것만 지우고, 그 뒤에 생긴 알림은 보인다. 개인·사업자 기록은 섞이지 않는다', () => {
    const one = stampSeen(board(inv()), {}, 'business', T1);
    const cleared = dismissSeen(one.seen, 'business', one.board.items, one.board.items.map((i) => i.id));
    assert.deepEqual(stampSeen(board(inv(), dep(1)), cleared, 'business', T2).board.items.map((i) => i.id), ['bank-review']);
    const personal: BoardSeen = { 'personal:doc:x|y': { at: T1, gone: true } };
    const both = stampSeen(board(inv()), { ...cleared, ...personal }, 'business', T2);
    assert.deepEqual(both.seen['personal:doc:x|y'], personal['personal:doc:x|y']);
    assert.deepEqual(stampSeen(board(inv()), both.seen, 'personal', T2).board.items.map((i) => i.at), [T2]);
  });
});

describe('알림함 경계', () => {
  it('알림은 네 종류뿐이고, 누르면 가는 곳에 승인·실행 시작이 없다(ADR-021·033 결정 3), 문구에 세무 판단 표현이 없다(02 §12)', () => {
    const b = buildBoard(
      base({
        issued: [sold('A상사', '2026-10-04', 1)],
        runs: [{ id: 'r1', status: 'waiting', who: 'B' }],
        docs: [{ id: 'd1', name: 'x', issuedOn: '2026-10-05' }],
        money: [{ id: 'bank-overdue', kind: 'recv', label: '받을 돈', detail: '기한이 지난 돈이 1원 있어요.', tone: 'late', target: { to: 'view', view: 'bank', filter: 'overdue' } }],
      }),
    );
    assert.deepEqual(b.items.map((i) => i.kind), ['invoice', 'doc', 'recv']);
    for (const i of b.items) assert.ok(['doc', 'again', 'view'].includes(i.target.to), i.id);
    const text = JSON.stringify(b);
    for (const bad of ['승인하고', '승인하기', '발급하기', '발급기한', '까지', '만료', '세액 산정', '절세', '신고 대리', '가산세', '납부할 세액']) assert.ok(!text.includes(bad), bad);
    assert.deepEqual(buildBoard(base()).items, []);
  });

  it('main: 판 계산은 세대 표로 늦게 끝난 옛 계산을 버리고, KST 날짜가 바뀌면 다시 계산한다', () => {
    const s = src('../apps/desktop/src/shell-app.ts');
    assert.match(s, /gen === boardGen && send\(\{ type: 'board', board \}\)/);
    assert.match(s, /kstToday\(Date\.now\(\)\) !== boardDay\) pushBoard\(\)/);
    assert.match(s, /clearInterval\(boardDayTimer\)/);
  });

  it('main: 문서함을 읽지 못하면 판을 보내지 않고(지난 판 유지) 날짜 타이머가 다시 계산한다', () => {
    const s = src('../apps/desktop/src/shell-app.ts');
    const i = s.indexOf('const boardNow = async');
    const body = s.slice(i, s.indexOf('buildBoard(', i));
    assert.ok(!body.includes('store.docs'), '실패를 목업 서류로 덮지 않는다');
    assert.match(body, /catch\(\(e: unknown\) => \{\s*boardDay = '';\s*throw e;/);
    assert.ok(body.indexOf('boardDay = today') > body.indexOf('await listDocs()'), '성공한 뒤에만 날짜를 적는다');
  });

  it('렌더러 알림함 코드에는 승인·실행 시작 호출이 없다', () => {
    const s = src('../apps/desktop/static/shell/shell.js');
    const i = s.indexOf('function boardPanel()');
    const body = s.slice(i, s.indexOf('\n}\n', s.indexOf('async function boardGo(', i)));
    assert.ok(body.includes("call('board.again'"), body.slice(0, 200));
    for (const bad of ["call('run.prepare'", 'sx-btn-approve', '승인하고 발급', "call('request.send'"]) assert.ok(!body.includes(bad), bad);
  });
});

describe('M4-2 3부: InDoubt·핸드오프 화면(08 §11, D03 HandedOff)', () => {
  const views = () => fs.readFileSync(path.resolve(import.meta.dirname, '../apps/desktop/static/shell/shell-views.js'), 'utf8');
  const branch = (src: string, start: string, end: string) => {
    const i = src.indexOf(start);
    assert.ok(i >= 0, start);
    return src.slice(i, src.indexOf(end, i + start.length));
  };

  it('InDoubt 카드·확인 중 카드에는 다시 발급하는 길이 없다(준비·지난번과 같게·다시 발급·승인 없음)', () => {
    const src = views();
    for (const body of [branch(src, "} else if (st === 'attention' && run.inDoubt) {", '} else if'), branch(src, '} else if (fetching(run) || verifying(run)) {', '} else if'), branch(src, 'function checkListGuide(run, act) {', '\n}\n')]) {
      for (const bad of ['act.prepare', 'act.again', 'act.reissue', 'sx-btn-approve', '승인하고 발급', "'request.send'"]) assert.ok(!body.includes(bad), bad);
    }
  });

  it('핸드오프 카드의 버튼은 재개·직접 발급함·중지뿐이고(로그인 [이어서], 서명 [다 했어요]·[중지], [직접 발급함]은 그 밖만), 렌더러 띠에는 승인 버튼이 없다', () => {
    const src = views();
    const body = branch(src, "} else if (st === 'turn' && run.handoff) {", "} else if (st === 'turn') {");
    const acts = [...new Set([...body.matchAll(/act\.([a-zA-Z]+)\(/g)].map((m) => m[1]))].sort();
    assert.deepEqual(acts, ['manualDone', 'resume', 'retryCert', 'simpleDone', 'simpleForm', 'stop']);
    assert.match(body, /btn\('인증서로 다시 시도', \(\) => act\.retryCert\(run\.id\)/);
    assert.match(body, /const certFailed = run\.handoff\.code === 'login\.simple_auth' && !run\.handoff\.simpleUser;/, '인증서로 해 보고 실패한 차례만 인증서 실패로 본다');
    assert.match(body, /run\.cert\?\.portal === 'gov24' \|\| run\.handoff\.simpleUser \? null : certFailed \|\| run\.handoff\.code === 'login\.simple_sent'/, '정부24 건과 간편인증 사장님 건에는 [인증서로 다시 시도]가 없다');
    assert.match(body, /run\.handoff\.code === 'login\.simple_sent' \? btn\('승인했어요', \(\) => act\.simpleDone\(run\.id\)/);
    assert.match(body, /showBrowserBtn\(run, act\)/, '사람 차례 카드에는 [홈택스 창 보기]'); 
    assert.match(body, /: kind === 'login' \? btn\(certFailed \? '간편인증 마치고 이어서' : '이어서'/);
    assert.match(body, /kind === 'other' \? btn\('직접 발급함'/);
    assert.match(body, /btn\('중지', \(\) => act\.stop\(run\.id\)/);
    assert.ok(!/act\.(prepare|again|reissue)|sx-btn-approve/.test(body), '사람 차례 카드는 다시 발급하지 않는다');
    assert.match(src, /st === 'turn' && \(!!run\.handoff \|\|/);
    const shell = fs.readFileSync(path.resolve(import.meta.dirname, '../apps/desktop/static/shell/shell.js'), 'utf8');
    const band = branch(shell, 'function renderHandoff() {', '\n}\n');
    assert.ok(!/call\(|승인|approv/.test(band), '띠는 카드·패널로 가는 것만');
  });
});
