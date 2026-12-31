import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { GateField } from '@sax/engine/gate';
import {
  ACTION_TEXT_DUP,
  BarGate,
  batchAllowed,
  batchSummary,
  buildCardHtml,
  CARD_ROWS,
  cardHeight,
  cardTargets,
  gateText,
  inBox,
  KEYBOARD_APPROVAL,
  STOP_KEYS,
  summarize,
  type SummaryLine,
  overflowLine,
} from '../apps/desktop/src/approval-gate.ts';
import { SHELL_METHODS, USER_ACTION_METHODS } from '../apps/desktop/src/ipc.ts';
import { barBounds, browserPanelWidth, SHELL, WINDOW_MIN, windowMinimum } from '../apps/desktop/src/shell-layout.ts';

const root = path.join(import.meta.dirname, '..');
const read = (p: string) => readFileSync(path.join(root, p), 'utf8');
const count = (s: string, sub: string) => s.split(sub).length - 1;
const between = (s: string, start: string, end: string) => {
  const i = s.indexOf(start);
  const j = s.indexOf(end, i + start.length);
  assert.ok(i >= 0 && j > i, `${start} … ${end}`);
  return s.slice(i, j);
};

const W = 600;
const H = cardHeight(CARD_ROWS['H-01']);
const T = cardTargets(W, H);
const mid = (r: { x: number; y: number; width: number; height: number }) => ({ x: Math.floor(r.x + r.width / 2), y: Math.floor(r.y + r.height / 2) });

function armedGate(): BarGate {
  const g = new BarGate();
  g.setTargets(T);
  g.reset();
  return g;
}

describe('음성 ①: main이 관찰한 [승인하고 발급] 클릭 없이는 승인 근거도 발급도 없다', () => {
  it('키는 무엇이든 승인이 아니다(카드에서 Enter·Space·Esc는 [중지]). 키보드 승인 경로는 꺼져 있다', () => {
    const g = armedGate();
    assert.equal(KEYBOARD_APPROVAL, false);
    const keys = ['Enter', ' ', 'Escape', 'Tab', 'y', 'Y', 'ㅛ', 'a', 'ArrowRight', 'Return'];
    for (const key of keys) for (const mods of [{}, { alt: true }, { control: true }, { meta: true }]) assert.equal(g.key({ type: 'keyDown', key, ...mods }), null, `${key} ${JSON.stringify(mods)}`);
    assert.deepEqual([...STOP_KEYS], ['Enter', ' ', 'Escape']);
  });

  it('[승인하고 발급] 영역 밖(값 줄·비가역 줄·[중지]·두 버튼 사이·카드 밖) down→up은 무장됨이어도 승인이 아니다', () => {
    const gapX = T.stop.x + T.stop.width + Math.floor((T.approve.x - T.stop.x - T.stop.width) / 2);
    const points = [
      { x: 40, y: 20 },
      { x: 300, y: 100 },
      { x: 300, y: T.approve.y - 30 },
      mid(T.stop),
      { x: gapX, y: mid(T.approve).y },
      { x: T.approve.x - 1, y: mid(T.approve).y },
      { x: T.approve.x + T.approve.width, y: mid(T.approve).y },
      { x: mid(T.approve).x, y: T.approve.y + T.approve.height },
      { x: -1, y: 10 },
      { x: W + 5, y: H - 10 },
    ];
    for (const p of points) {
      const g = armedGate();
      g.mouse({ type: 'mouseDown', ...p, button: 'left' });
      assert.equal(g.mouse({ type: 'mouseUp', ...p, button: 'left' }), null, JSON.stringify(p));
    }
    const g = armedGate();
    g.mouse({ type: 'mouseDown', ...mid(T.stop), button: 'left' });
    assert.equal(g.mouse({ type: 'mouseUp', ...mid(T.approve), button: 'left' }), null);
    assert.equal(g.mouse({ type: 'mouseDown', ...mid(T.approve), button: 'left' }), null, '눌림');
    assert.equal(g.mouse({ type: 'mouseUp', ...mid(T.stop), button: 'left' }), null);
    g.mouse({ type: 'mouseDown', ...mid(T.approve), button: 'left' });
    assert.deepEqual(g.mouse({ type: 'mouseUp', ...mid(T.approve), button: 'left' }), { kind: 'approve' });
  });

  it('[중지]는 승인 근거를 만들지 않는다: 카드는 closed(stopped)로 끝나고 shell-app은 실행 중지로만 잇는다', () => {
    const bar = read('apps/desktop/src/approval-bar.ts');
    const stop = between(bar, '  private stopByUser(', '  private approve(): void {');
    assert.ok(stop.includes("this.finish({ decision: 'closed', reason: req.kind === 'gate' ? 'stopped' : 'dismissed' })") && !stop.includes('issueLocal'));
    const app = read('apps/desktop/src/shell-app.ts');
    const onGate = between(app, "runs.on('gate',", 'const showAttest =');
    const stopped = between(onGate, "o.reason === 'stopped'", "o.reason === 'load_failed'");
    assert.ok(stopped.includes('runs.stop(runId)') && !stopped.includes('answerGate'));
    const send = between(onGate, 'const sendApproval = async', '    };');
    assert.ok(send.includes('host.answerGate(approval)'));
    const onBar = between(onGate, 'await bar.open(req, auth, offer)', "o.reason === 'stopped'");
    assert.ok(onBar.indexOf("if (o.decision === 'approve')") >= 0 && onBar.indexOf("if (o.decision === 'approve')") < onBar.indexOf('await sendApproval(o.approval)'), '게이트 답은 승인 결과일 때만');
  });

  it('승인 근거(LocalApproval)는 카드가 관찰한 승인 판정에서만 발급된다', () => {
    const bar = read('apps/desktop/src/approval-bar.ts');
    assert.equal(count(bar, 'issueLocalApproval('), 1);
    assert.ok(between(bar, '  private approve(): void {', '  private decide(').includes('issueLocalApproval(this.key, req.gate'));
    assert.equal(count(bar, 'this.approve()'), 2);
    assert.ok(between(bar, '  private onMouse(', '  private paintBackground(').includes("if (r.kind === 'approve') return this.approve();"));
    assert.match(bar, /this\.gate\.key\(\{[^}]*\}\)\?\.kind === 'approve'\) this\.approve\(\);/);
    const onMouse = between(bar, '  private onMouse(', '  private paintBackground(');
    assert.ok(onMouse.indexOf('if (this.gate.stop(ev)) return this.stopByUser') < onMouse.indexOf('if (this.refusal) return this.gate.track(ev)'));
    assert.ok(onMouse.indexOf('if (this.refusal) return this.gate.track(ev)') > 0 && onMouse.indexOf('if (this.refusal) return this.gate.track(ev)') < onMouse.indexOf('this.gate.mouse(ev)'));
  });
});

describe('음성 ②: 렌더러는 승인 카드를 흉내 내거나 겹쳐 승인을 만들 수 없다', () => {
  it('렌더러 IPC 표에는 승인·게이트·카드 명령이 없다', () => {
    const names = [...Object.keys(SHELL_METHODS), ...Object.keys(USER_ACTION_METHODS)];
    const NOT_GATE = new Set(['secret.answer']);
    for (const m of names) if (!NOT_GATE.has(m)) assert.doesNotMatch(m, /approv|gate|^bar\.|card\.|answer|attest\.(?!open|close)/i, m);
  });

  it('렌더러로 가는 카드 이벤트는 띠 여부·높이·사유뿐(값·판정 영역·좌표·근거 없음)', () => {
    const ipc = read('apps/desktop/src/ipc.ts');
    const ev = between(ipc, 'export type ShellEvent =', "| { type: 'run'");
    assert.deepEqual([...ev.matchAll(/\{ ([^}]*) \}/g)].map((m) => m[1]), ["type: 'bar'; active: true; band: boolean; height: number", "type: 'bar'; active: false; reason: string", "type: 'bar-layout'; band: boolean; height: number"]);
    const app = read('apps/desktop/src/shell-app.ts');
    for (const line of app.split('\n').filter((l) => l.includes("send({ type: 'bar"))) assert.doesNotMatch(line, /targets|lines|fields|approval|snapshot|bounds/, line);
  });

  it('카드 높이·위치·판정 영역은 main 상수와 창 크기만으로 정한다(렌더러가 보고한 값을 받지 않는다)', () => {
    const bar = read('apps/desktop/src/approval-bar.ts');
    for (const m of bar.matchAll(/this\.height = ([^;]+);/g)) assert.match(m[1]!, /^cardHeight\(/, m[0]);
    for (const m of bar.matchAll(/this\.targets = ([^;]+);/g)) assert.match(m[1]!, /^cardTargets\(/, m[0]);
    assert.ok(!/ipcMain|webContents\.on\('ipc-message/.test(bar), '카드 쪽에 렌더러 메시지 수신이 없다');
    const layout = read('apps/desktop/src/shell-layout.ts');
    assert.match(layout, /export function barBounds\(contentWidth: number, contentHeight: number, wide = false, height: number = SHELL\.barHeight, panel: number = SHELL\.panel\)/);
    for (const w of [900, 1280, 1440, 1920]) {
      const fixed = browserPanelWidth(w, null, false, true);
      assert.equal(browserPanelWidth(w, 5000, true, true), fixed, `${w}`);
      assert.equal(browserPanelWidth(w, 10, false, true), fixed, `${w}`);
      assert.equal(barBounds(w, 900, false, SHELL.barHeight, fixed).band, w - SHELL.rail - fixed < SHELL.chatMax + SHELL.gutter * 2 && w - SHELL.rail - fixed - SHELL.gutter * 2 < SHELL.barMinWidth, `${w}`);
    }
    assert.match(read('apps/desktop/src/shell-app.ts'), /new ApprovalBar\(win, key, \(w, h, wide, height\) => barBounds\(w, h, wide, height, panelNow\(\)\)/);
    assert.match(read('apps/desktop/src/shell-app.ts'), /browserPanelWidth\(win\.getContentSize\(\)\[0\]!, browserWant, browserShown, bar\.active\)/);
  });

  it('창 최소 폭: 홈택스 화면·상세 패널이 열려도 대화 열이 chatMin 아래로 줄지 않는다(PC 점검 11-20 F01)', () => {
    const w = WINDOW_MIN.width;
    for (const big of [false, true]) assert.ok(w - SHELL.rail - browserPanelWidth(w, null, big, false) >= SHELL.chatMin, `big=${big}`);
    assert.ok(browserPanelWidth(w, null, false, false) >= SHELL.browserMin, '홈택스 화면도 browserMin 이상');
    assert.ok(w - SHELL.rail - SHELL.panel >= SHELL.chatMin, '상세 패널');
    const frame = { width: 16, height: 39 };
    assert.deepEqual(windowMinimum(frame, { x: 0, y: 0, width: 1366, height: 728 }), { width: WINDOW_MIN.width + 16, height: WINDOW_MIN.height + 39 });
    assert.deepEqual(windowMinimum(frame, { x: 0, y: 0, width: 1093, height: 582 }), { width: WINDOW_MIN.width + 16, height: 582 }, '1366×768 125%: 최소 크기가 작업 영역보다 크지 않다(Windows 실기기 1216)');
  });

  it('카드는 뜰 때 메인 창 contentView의 맨 위 자식이 된 뒤에 보인다(렌더러가 그 위에 그릴 수 없다). 스크립트 없는 정적 페이지', () => {
    const bar = read('apps/desktop/src/approval-bar.ts');
    const show = between(bar, '  private async show(', '  private committedFor(');
    assert.ok(show.indexOf('this.win.contentView.addChildView(this.view)') >= 0 && show.indexOf('this.win.contentView.addChildView(this.view)') < show.indexOf('this.view.setVisible(true)'));
    assert.match(bar, /javascript: false, devTools: false/);
    const lines = summarize({ fields: Object.entries({ counterpartName: '<img src=x onerror=alert(1)>', counterpartBizNo: '2148651233', totalAmount: '110', supplyAmount: '100', taxAmount: '10', itemName: '"><script>x()</script>', issueDate: '2026-11-06' }).map(([fieldKey, value]) => ({ fieldKey, value })) as GateField[] }, '2026-11-06') as SummaryLine[];
    const html = buildCardHtml(lines, 'armed', undefined, gateText(ACTION_TEXT_DUP, '<img src=x onerror=alert(1)>'));
    assert.ok(!/<script|<img|<[^>]*\son\w+=|style=|<button|<a |<input|<form/i.test(html), html);
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;') && html.includes('&quot;&gt;&lt;script&gt;x()&lt;/script&gt;'), '값은 이스케이프한 글자로만');
    assert.match(html, /default-src 'none'; style-src 'self'/);
  });

  it('여러 건을 한 번에 승인하는 카드의 합계는 모든 건을 더한 금액이고, 첫 건의 금액은 제 줄에 보인다', () => {
    const req = { fields: Object.entries({ counterpartName: 'A상사', counterpartBizNo: '2148651233', totalAmount: '110000', supplyAmount: '100000', taxAmount: '10000', itemName: '용역', issueDate: '2026-11-06' }).map(([fieldKey, value]) => ({ fieldKey, value })) as GateField[] };
    const rest = [{ name: 'B상사', supply: 200_000, tax: 20_000, total: 220_000 }, { name: 'C상사', supply: 5_000, tax: 500, total: 5_500 }];
    const lines = batchSummary(summarize(req, '2026-11-06') as SummaryLine[], req, rest);
    const shown = lines.map((l) => `${l.label} ${l.pieces.map((p) => p.text).join(' ')}`);
    assert.equal(shown[0], '합계 335,500원 공급가액 305,000원 + 부가세 30,500원');
    assert.deepEqual(shown.filter((l) => l.includes('번째')), ['1번째 A상사 , 214-86-51233 , 110,000원', '2번째 B상사 , 220,000원', '3번째 C상사 , 5,500원']);
    assert.equal(batchAllowed(req, rest), true);
    assert.equal(batchAllowed({ fields: [...req.fields, { fieldKey: '$dup.businessKey', value: 'committed' } as GateField] }, rest), false, '이미 발급한 건이 섞이면 한 건씩 승인한다');
  });

  it('여러 장 취소를 한 번에 승인하는 카드는 줄마다 당초 승인번호와 음수 금액을 보인다. 새 발급이나 금액 고치기와는 묶지 않는다', () => {
    const no = (n: number) => `20261228-10261228-8009600${n}`;
    const req = (what: string) => ({ fields: Object.entries({ counterpartName: 'A상사', counterpartBizNo: '2148651233', totalAmount: '-110', supplyAmount: '-100', taxAmount: '-10', itemName: '용역', issueDate: '2026-12-28', '$amend.what': what, '$amend.original': no(1) }).map(([fieldKey, value]) => ({ fieldKey, value })) as GateField[] });
    const rest = [{ name: 'A상사', supply: -90, tax: -9, total: -99, cancels: no(2) }];
    const lines = batchSummary(summarize(req('deal_cancelled'), '2026-12-28') as SummaryLine[], req('deal_cancelled'), rest);
    const shown = lines.map((l) => `${l.label} ${l.pieces.map((p) => p.text).join('')}`);
    assert.equal(shown[0], '합계 −209원공급가액 −190원 + 부가세 −19원');
    assert.deepEqual(shown.filter((l) => l.includes('번째')), [`1번째 ${no(1)}, −110원`, `2번째 ${no(2)}, −99원`]);
    assert.equal(overflowLine(lines, 600), null);
    assert.equal(batchAllowed(req('deal_cancelled'), rest), true);
    assert.equal(batchAllowed(req('deal_cancelled'), [{ ...rest[0]!, cancels: undefined }]), false);
    for (const what of ['wrong_entry', 'amount_changed', 'returned']) assert.equal(batchAllowed(req(what), rest), false, what);
  });

  it('렌더러의 대화 카드는 승인 대기 중 제목 한 줄(서류·거래처·합계): 되읽은 값 전체·승인 버튼을 그리지 않는다', () => {
    const views = read('apps/desktop/static/shell/shell-views.js');
    const waiting = between(views, "} else if (st === 'waiting') {", "} else if (st === 'done') {").replace(/^\s*\/\/.*$/gm, '');
    assert.ok(waiting.includes('card.replaceChildren()') && waiting.includes('cardTitle(run, ') && waiting.includes('won(run.total)'));
    for (const bad of ['run.supply', 'run.tax', 'run.counterparty.bizNo', 'run.email', 'run.item', 'run.writeDate', 'run.warnings', 'amount(', 'kv(', '승인하고 발급', '승인 카드', '승인 바', 'act.approve']) assert.ok(!waiting.includes(bad), bad);
    const js = read('apps/desktop/static/shell/shell.js');
    const set = between(js, 'function setBarHeight(px) {', '\n}');
    assert.ok(set.includes('Number.isInteger(px) && px > 0 && px <= 600') && set.includes("'--l-bar-h'"));
  });

  it('카드 판정 영역은 카드 폭·높이만의 함수다(렌더러가 무엇을 그려도 그대로)', () => {
    for (const w of [520, 600, 1220]) {
      const t = cardTargets(w, H);
      assert.ok(inBox(t.approve, w - 25, H - 17) && !inBox(t.approve, w - 24, H - 17), `${w}: 오른쪽 여백 24 안쪽이 끝`);
      assert.equal(t.approve.y, H - 16 - 48);
      assert.deepEqual(cardTargets(w, H), t);
    }
  });
});
