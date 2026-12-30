import './os-guard.js';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import type { IntentResolver } from '../dist/intent-route.js';
import type { ChatResponder } from '../dist/chat-reply.js';
import { registerShellSchemes, startShell, type Shell } from '../dist/shell-app.js';
import { FIXTURE_DEV } from '../dist/fixture-dev.js';

/*
 * 글을 치는 중에 화면이 다시 그려질 때(뒤에서 장부가 바뀜)의 폼을 실제 창에서 본다.
 * 다시 그릴 때 치던 칸과 그 틀은 옛 것이 화면에 남으므로(shell.js keepTyping), 그 뒤에 누른 [저장]과 Enter가 화면의 값을 읽는지,
 * 포커스와 오류 줄이 그대로인지, 한글 조합이 끊기지 않는지를 확인한다. 클릭과 글쇠는 실제 입력 이벤트로 보낸다.
 */

registerShellSchemes();
const USER_DATA = path.join(app.getPath('temp'), `sax-e2e-typing-${process.pid}`);
app.setPath('userData', USER_DATA);
process.once('exit', () => rmSync(USER_DATA, { recursive: true, force: true, maxRetries: 2 }));
app.on('window-all-closed', () => {});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: Array<{ name: string; ok: boolean; detail?: unknown }> = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(detail)}`}`);
};
let S: Shell | undefined;
const wc = () => S!.win.webContents;
const js = <T = unknown>(code: string): Promise<T> => wc().executeJavaScript(code) as Promise<T>;
const q = (v: unknown) => JSON.stringify(v);
async function until(what: string, fn: () => Promise<boolean>, ms = 8_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn().catch(() => false)) return true;
    await sleep(40);
  }
  console.log(`  (timeout: ${what})`);
  return false;
}
const shown = (sel: string) => js<boolean>(`!!document.querySelector(${q(sel)})`);
const active = () => js<string>(`document.activeElement?.dataset?.field ?? document.activeElement?.tagName ?? ''`);
const valueOf = (sel: string) => js<string>(`document.querySelector(${q(sel)})?.value ?? ''`);

async function press(sel: string) {
  await until(`shown ${sel}`, () => shown(sel));
  const at = await js<{ x: number; y: number } | null>(`(() => {
    const e = [...document.querySelectorAll(${q(sel)})].find((x) => !x.disabled && x.getClientRects().length);
    if (!e) return null;
    e.scrollIntoView({ block: 'center' });
    const r = e.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  if (!at) throw new Error(`no ${sel}`);
  wc().sendInputEvent({ type: 'mouseDown', x: at.x, y: at.y, button: 'left', clickCount: 1 });
  wc().sendInputEvent({ type: 'mouseUp', x: at.x, y: at.y, button: 'left', clickCount: 1 });
  await sleep(80);
}
async function type(text: string) {
  for (const ch of text) {
    wc().sendInputEvent({ type: 'char', keyCode: ch });
    await sleep(8);
  }
  await sleep(60);
}
async function enter() {
  wc().sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
  wc().sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
  await sleep(80);
}

let termDays = 15;
/** 뒤에서 장부를 바꿔(다른 거래처의 받기로 한 날) 화면이 다시 그려지기를 기다린다. mark = 다시 그리면 새 것으로 바뀌는 요소 */
async function redrawn(mark: string, otherCp: string): Promise<boolean> {
  termDays = termDays === 15 ? 60 : 15;
  await js(`(document.querySelector(${q(mark)}).dataset.e2eOld = '1')`);
  await js(`window.sax.call('bank.setPayTerms', { counterpartyId: ${q(otherCp)}, kind: 'days', n: ${termDays} })`);
  return until('redraw', () => js<boolean>(`(() => { const e = document.querySelector(${q(mark)}); return !!e && e.dataset.e2eOld !== '1'; })()`), 6_000);
}

interface CpBanking { accounts: Array<{ last4: string; holder: string | null }>; aliases: Array<{ nameRaw: string }> }
const banking = (id: string) => js<CpBanking>(`window.sax.call('bank.cpBanking', { counterpartyId: ${q(id)} })`);
const SAVE = '[data-act="bank-cp-account-add"]';
async function openCpForm(kind: 'account' | 'alias') {
  await press('[data-act="bank-cp-add"]');
  await press(`[data-act="bank-cp-${kind}-open"]`);
  const field = kind === 'account' ? 'cp-number' : 'cp-alias';
  await until(`${kind} form focus`, async () => (await active()) === field);
}

const resolver: IntentResolver = { async resolve() { return { route: { outcome: 'unknown', via: 'model' }, fallback: null }; } };
const chatter: ChatResponder = { async respond() { return { reply: { reply: '무엇을 도와드릴까요?', kind: 'help', suggest: [], filtered: null } }; } };

async function flow() {
  await S!.ready;
  await until('ready', async () => (await js('document.body.dataset.ready')) === '1');
  const cps = await js<Array<{ id: string; name: string; bizNo: string }>>(`window.sax.call('counterparties.list', {})`);
  const [a, b] = cps;
  check('시연 거래처 둘 이상', !!a && !!b, cps.length);
  if (!a || !b) return;

  await press('[data-view="cps"]');
  await press(`[data-cp-row="${a.id}"]`);
  await until('cp section', () => shown(`[data-bank-cp="${a.id}"]`));

  await openCpForm('account');
  await type('123456');
  const drew = await redrawn(SAVE, b.id);
  check('번호 칸에서 치는 중에 화면이 다시 그려져도 포커스와 친 글이 그대로다', drew && (await active()) === 'cp-number' && (await valueOf('[data-field="cp-number"]')) === '123456', { drew, active: await active(), value: await valueOf('[data-field="cp-number"]') });
  await type('7890123');
  await press(SAVE);
  check('다시 그려진 뒤 마저 친 번호 전부로 저장한다(다시 그린 순간까지 친 번호가 아니다)', await until('account saved', async () => (await banking(a.id)).accounts.some((x) => x.last4 === '0123')), (await banking(a.id)).accounts);

  await openCpForm('account');
  await type('5555666677');
  await redrawn(SAVE, b.id);
  await press('[data-field="cp-holder"]');
  await type('홍길동');
  await enter();
  check('번호 칸에서 다시 그려진 뒤 예금주를 넣고 Enter를 누르면 예금주까지 저장한다', await until('holder saved', async () => (await banking(a.id)).accounts.some((x) => x.last4 === '6677' && x.holder === '홍길동')), (await banking(a.id)).accounts);

  await openCpForm('account');
  await type('7777888899');
  await press('[data-field="cp-holder"]');
  await type('김');
  await redrawn(SAVE, b.id);
  check('예금주를 치는 중에 화면이 다시 그려져도 포커스가 번호 칸으로 옮겨 가지 않는다', (await active()) === 'cp-holder', await active());
  await type('철수');
  await press(SAVE);
  check('그대로 이어 친 예금주로 저장한다', await until('typed holder saved', async () => (await banking(a.id)).accounts.some((x) => x.last4 === '8899' && x.holder === '김철수')), (await banking(a.id)).accounts);

  await openCpForm('account');
  await type('12');
  await redrawn(SAVE, b.id);
  await press(SAVE);
  const errLine = () => js<string>(`[...document.querySelectorAll('[data-bank-cp-form] .sx-field-error')].filter((e) => !e.hidden).map((e) => e.textContent).join('|')`);
  check('다시 그려진 뒤 [저장]의 칸 검사 오류가 화면에 보인다', await until('error shown', async () => (await errLine()).includes('6~20자리')), await errLine());
  await type('3456');
  await press(SAVE);
  check('오류를 고쳐 다시 누르면 저장한다', await until('fixed saved', async () => (await banking(a.id)).accounts.some((x) => x.last4 === '3456')), (await banking(a.id)).accounts);

  await openCpForm('alias');
  await type('가나');
  await redrawn('[data-act="bank-cp-alias-add"]', b.id);
  await type('다상사');
  await press('[data-act="bank-cp-alias-add"]');
  check('입금자 이름도 다시 그려진 뒤 마저 친 이름 전부로 저장한다', await until('alias saved', async () => (await banking(a.id)).aliases.some((x) => x.nameRaw === '가나다상사')), (await banking(a.id)).aliases);

  const day = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
  const owner = (await S!.host.rpc('profile.upsert', { kind: 'business', displayName: '가나다컴퍼니', bizNo: '1234567891', repName: '김가나', bizType: '서비스업', bizItem: '경영 컨설팅', address: null, email: 'office@ganada.example', signMethod: 'cert', corpNo: null })) as { id: string };
  await S!.host.rpc('bank.hometaxSync', {
    profileId: owner.id, kind: 'sale_invoice', trigger: 'human', from: day, to: day,
    rows: [{ approvalNo: `${day.replaceAll('-', '')}-41000000-00000001`, writtenOn: day, supplierBizNo: '1234567891', buyerBizNo: a.bizNo, buyerName: a.name, item: '컨설팅', supply: 1_000_000, tax: 100_000, total: 1_100_000 }],
  });
  await js(`window.sax.call('bank.consent', {})`);
  await js(`window.sax.call('bank.addAccount', { bank: '국민', number: '11112222333344' })`);
  const left = () => js<number[]>(`window.sax.call('bank.overview').then((o) => o.unpaid.map((x) => x.remaining))`);
  await press('[data-view="bank"]');
  await until('bill row', () => shown('[data-bank-row]'));
  for (let i = 0; i < 3 && !(await shown('[data-act="bank-mark"]')); i++) {
    await js(`[...document.querySelectorAll('[data-bank-row]')].at(-1).click()`);
    await sleep(300);
  }
  await press('[data-act="bank-mark"]');
  await until('amount focus', async () => (await active()) === 'amount');
  wc().selectAll();
  wc().delete();
  await sleep(80);
  const drewMark = await redrawn('[data-act="bank-mark-save"]', b.id);
  await type('500000');
  await press('[data-act="bank-mark-save"]');
  check('받았어요: 금액 칸을 비운 채 화면이 다시 그려진 뒤 금액을 넣고 누르면 그 금액으로 적는다', drewMark && (await until('received saved', async () => (await left()).includes(600_000))), { drewMark, left: await left() });

  await press('[data-bank-tab="accounts"]');
  await press('[data-act="bank-account-add"]');
  await until('account form focus', async () => (await active()) === 'number');
  const drewBank = await redrawn('[data-act="bank-account-save"]', b.id);
  await type('98765432104321');
  await press('[data-act="bank-account-save"]');
  const mine = () => js<string[]>(`window.sax.call('bank.overview').then((o) => o.accounts.map((x) => x.last4))`);
  check('내 계좌 추가: 빈 번호 칸에서 화면이 다시 그려진 뒤 번호를 넣고 [저장]을 누르면 저장한다', drewBank && (await until('my account saved', async () => (await mine()).includes('4321'))), { drewBank, accounts: await mine() });

  await press('[data-view="cps"]');
  await press('[data-field="cp-find"]');
  await js(`(document.querySelector('[data-field="cp-find"]').dataset.e2eOld = '1')`);
  const dbg = wc().debugger;
  dbg.attach('1.3');
  const compose = async (text: string) => {
    await dbg.sendCommand('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
    await sleep(60);
  };
  const commit = async (text: string) => {
    await dbg.sendCommand('Input.insertText', { text });
    await sleep(60);
  };
  for (const [parts, done] of [[['ㅋ', '케'], '케'], [['ㅇ', '이'], '이'], [['ㄹ', '리'], '리'], [['ㅂ', '뷰'], '뷰']] as const) {
    for (const p of parts) await compose(p);
    await commit(done);
  }
  dbg.detach();
  const find = await js<{ value: string; same: boolean; focused: boolean }>(`(() => { const e = document.querySelector('[data-field="cp-find"]'); return { value: e.value, same: e.dataset.e2eOld === '1', focused: document.activeElement === e }; })()`);
  check('찾기 칸의 한글 조합 입력이 끊기지 않는다(케이리뷰, 칸과 포커스 그대로)', find.value === '케이리뷰' && find.same && find.focused, find);
  check('찾기 글에 맞게 목록이 걸러진다', (await js<number>(`document.querySelectorAll('[data-cp-row]').length`)) === 0, await js<number>(`document.querySelectorAll('[data-cp-row]').length`));
}

app.whenReady().then(async () => {
  try {
    S = await startShell({ dev: FIXTURE_DEV, width: 1280, height: 820, show: false, intent: resolver, chat: chatter });
    wc().on('console-message', (e) => {
      if (e.level === 'error') console.log(`  [renderer] ${e.message}`);
    });
    await flow();
  } catch (e) {
    check('e2e 예외 없음', false, (e as Error).stack);
  }
  await S?.close().catch(() => {});
  console.log(`${results.filter((r) => r.ok).length}/${results.length} ok`);
  app.exit(results.length && results.every((r) => r.ok) ? 0 : 1);
});
