import './os-guard.js';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import type { IntentResolver } from '../dist/intent-route.js';
import type { ChatResponder } from '../dist/chat-reply.js';
import { registerShellSchemes, startShell, type Shell } from '../dist/shell-app.js';
import { FIXTURE_DEV } from '../dist/fixture-dev.js';

registerShellSchemes();
const USER_DATA = path.join(app.getPath('temp'), `sax-e2e-bank-${process.pid}`);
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
const js = <T = unknown>(code: string): Promise<T> => S!.win.webContents.executeJavaScript(code) as Promise<T>;
async function until(what: string, fn: () => Promise<boolean>, ms = 8_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn().catch(() => false)) return true;
    await sleep(40);
  }
  console.log(`  (timeout: ${what})`);
  return false;
}
const SHOTS = process.env.SAX_E2E_SHOTS;
const shot = async (name: string) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await sleep(400);
  writeFileSync(path.join(SHOTS, `${name}.png`), (await S!.win.webContents.capturePage()).toPNG());
};
const gesture = () => S!.win.webContents.sendInputEvent({ type: 'mouseUp', x: 1, y: 1, button: 'left', clickCount: 1 });
const click = (sel: string) => js(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => !x.disabled); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.click(); })()`);
const text = (sel: string) => js<string>(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => e.textContent).join(' | ')`);
const count = (sel: string) => js<number>(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
const setValue = (sel: string, v: string) => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); })()`);

const seen: string[] = [];
const resolver: IntentResolver = { async resolve(t) { seen.push(t); return { route: { outcome: 'unknown', via: 'model' }, fallback: null }; } };
const chatter: ChatResponder = { async respond(t) { seen.push(t); return { reply: { reply: '무엇을 도와드릴까요?', kind: 'help', suggest: [], filtered: null } }; } };

const queue: Uint8Array[] = [];
const enc = (s: string) => new TextEncoder().encode(s);
const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

async function flow() {
  await S!.ready;
  await until('ready', async () => (await js('document.body.dataset.ready')) === '1');
  const cps = await js<Array<{ id: string; name: string; bizNo: string }>>(`window.sax.call('counterparties.list', {})`);
  const [a, b] = cps;
  check('시연 거래처 둘 이상', !!a && !!b, cps.length);
  if (!a || !b) return;

  await click('[data-view="bank"]');
  check('레일 "받을 돈" → D-09', await until('bank view', async () => (await count('section[data-view="bank"]')) === 1));
  check('처음 받을 돈: 홈택스 자료 전 빈 화면', await until('empty', async () => (await count('[data-bank-empty="unfetched"]')) === 1));
  await click('[data-act="bank-go-accounts"]');
  await until('auto consent', async () => (await count('[data-bank-auto="consent"]')) === 1);
  await js(`[...document.querySelectorAll('[data-bank-auto="consent"] button')].find((b) => b.textContent === '취소').click()`);
  await until('auto idle', async () => (await count('[data-bank-file]')) === 1);
  await click('[data-bank-file]');
  check('은행 연결 대신 거래내역 파일 → 계좌 추가 동의 카드', await until('consent', async () => (await count('article[data-bank-consent]')) === 1 && (await count('[data-bank-auto]')) === 0));
  await click('[data-act="bank-consent"]');
  await until('account form', async () => (await count('[data-bank-account-form]')) === 1);
  await setValue('[data-bank-account-form] [data-field="number"]', '999-88-7776665');
  await setValue('[data-bank-account-form] [data-field="alias"]', '주거래');
  await click('[data-act="bank-account-save"]');
  check('계좌 목록에 끝 4자리만', await until('account row', async () => (await text('[data-bank-account]')).includes('끝 6665') && !(await text('[data-bank-account]')).includes('7776665')));
  check('연결 칸: 파일만, 자동 연결 전엔 [최신화] 없음', (await count('[data-bank-account] [data-bank-link="file_only"]')) === 1 && (await count('[data-act="bank-refresh"]')) === 0);

  const ap = (i: number) => `20261005-41000000-${String(10000000 + i)}`;
  queue.push(enc(`작성일자,승인번호,발급일자,공급자사업자등록번호,상호,대표자명,공급받는자사업자등록번호,상호,대표자명,합계금액,공급가액,세액,품목명\n${daysAgo(40)},${ap(1)},${daysAgo(40)},1234567890,하늘상회,김하늘,${a.bizNo},${a.name},대표,"3,000,000","2,727,273","272,727",컨설팅\n${daysAgo(35)},${ap(2)},${daysAgo(35)},1234567890,하늘상회,김하늘,${b.bizNo},${b.name},대표,"1,100,000","1,000,000","100,000",납품\n`));
  gesture();
  await sleep(30);
  await click('[data-act="bank-invoices"]');
  await click('[data-view="bank"] .pg-back');
  check('발급목록만 있고 거래내역이 없으면 2건 모두 "입금 확인 전"(못 받음이라고 하지 않는다)', await until('unknown', async () => (await count('.bank-items [data-bank-row][data-bank-status="unknown"]')) === 2 && (await text('.bank-items .pg-group b')) === '입금 확인 전' && (await text('.pg-hero')).includes('2건, 입금 확인 전') && !(await text('.pg-hero')).includes('남았어요')), await text('[data-view="bank"]'));
  await shot('01-unknown-status');

  queue.push(enc(`<html><head><meta charset="utf-8"></head><body><table><tr><td>계좌번호 : 999-88-7776665</td></tr><tr><th>거래일시</th><th>적요</th><th>기재내용</th><th>찾으신금액</th><th>맡기신금액</th><th>잔액</th></tr>
<tr><td>${daysAgo(41).replace(/-/g, '.')} 09:00:00</td><td>출금</td><td>관리비</td><td>100,000</td><td>0</td><td>2,000,000</td></tr>
<tr><td>${daysAgo(9).replace(/-/g, '.')} 10:00:00</td><td>타행</td><td>김철수</td><td>0</td><td>3,000,000</td><td>5,000,000</td></tr>
<tr><td>${daysAgo(8).replace(/-/g, '.')} 11:00:00</td><td>이체</td><td>${b.name}</td><td>0</td><td>1,100,000</td><td>6,100,000</td></tr>
<tr><td>${daysAgo(7).replace(/-/g, '.')} 09:00:00</td><td>결산</td><td>이자</td><td>0</td><td>777</td><td>6,100,777</td></tr>
<tr><td>${daysAgo(6).replace(/-/g, '.')} 10:00:00</td><td>타행</td><td>모르는분</td><td>0</td><td>50,000</td><td>6,150,777</td></tr></table></body></html>`));
  gesture();
  await sleep(30);
  await click('[data-act="bank-file-menu"]');
  await click('[data-act="bank-statement"]');
  check('거래내역 미리보기(열 자동 인식, 입금 4줄)', await until('preview', async () => (await text('[data-bank-preview] h2')).includes('입금 4줄')));
  await click('[data-act="bank-commit"]');
  const review = async () => text('[data-bank-review] [data-bank-match]');
  check('넣기 → 맞춰 볼 입금 2건(a 후보 하나, 모르는분)', await until('review', async () => (await count('[data-bank-review] [data-bank-match]')) === 2 && (await review()).includes(a.name) && (await review()).includes('모르는분')), await review());
  check('이름과 금액이 같은 b 입금은 앱이 맞춘다', !(await review()).includes(b.name));
  check('이자 입금은 묻지 않는다', !(await review()).includes('이자'));
  await click('[data-tab="got"]');
  check('맞춘 b 입금이 [받은 돈]에 있다', await until('got one', async () => (await count('[data-bank-got]')) === 1 && (await text('[data-bank-got]')).includes(b.name)), await text('[data-bank-got]'));
  await click('[data-tab="recv"]');
  check('새 거래내역을 넣으면 a 건은 "못 받음"으로 바뀐다', await until('unpaid', async () => (await count('.bank-items [data-bank-row][data-bank-status="unpaid"]')) === 1 && (await count('.bank-items [data-bank-status="unknown"]')) === 0 && (await text('.bank-items [data-bank-row]')).includes(a.name)), await text('.bank-items'));
  await click('[data-bank-tab="review"]');

  await until('review list', async () => (await count('[data-bank-review]')) === 1);
  await js(`[...document.querySelectorAll('[data-bank-review] [data-bank-match]')].find((e) => e.textContent.includes(${JSON.stringify(a.name)})).click()`);
  await until('cands', async () => (await count('[data-bank-txn] [data-bank-cands]')) === 1);
  const candText = await text('[data-bank-txn] [data-bank-cands]');
  check('김철수 입금의 후보는 a 건', (await text('[data-bank-txn] .pg-detail-hd > h2')) === '김철수' && candText.includes(a.name) && !candText.includes(b.name), candText.slice(0, 300));
  await click('[data-bank-txn] [data-act="bank-accept"]');
  check('[맞아요] → 별칭 제안', await until('offer', async () => (await text('[data-bank-offer]')).includes('김철수')));
  check('[맞아요] 뒤 되돌리기 띠', (await count('[data-bank-undo]')) === 1);
  await click('[data-act="bank-alias-remember"]');
  await until('offer gone', async () => (await count('[data-bank-offer]')) === 0);
  await until('one left', async () => (await count('[data-bank-review] [data-bank-match]')) === 1);
  await js(`[...document.querySelectorAll('[data-bank-review] [data-bank-match]')].find((e) => e.textContent.includes('모르는분')).click()`);
  await until('ignore btn', async () => (await count('[data-bank-txn] [data-act="bank-ignore"]')) === 1);
  await click('[data-bank-txn] [data-act="bank-ignore"]');
  check('[상관없음] 뒤 맞춰 볼 입금이 비었다', await until('review empty', async () => (await count('[data-bank-review] [data-bank-match]')) === 0 && (await count('[data-bank-tab="review"]')) === 0));

  await click('[data-tab="got"]');
  check('받은 돈 2건', await until('received', async () => (await count('.pg-list [data-bank-got]')) === 2), await text('.pg-list'));
  await js(`[...document.querySelectorAll('.pg-list [data-bank-got]')].find((e) => e.textContent.includes(${JSON.stringify(b.name)})).click()`);
  await until('detail', async () => (await count('[data-bank-detail] [data-act="bank-detach"]')) === 1);
  S!.win.setContentSize(1280, 860);
  await sleep(150);
  const hits = await js<Array<{ row: string; hit: string | null }>>(`[...document.querySelectorAll('[data-view="bank"] .pg-list [data-bank-got]')].map((r) => {
    r.scrollIntoView({ block: 'nearest' });
    const b = r.getBoundingClientRect();
    const e = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    const own = e?.closest('[data-bank-got]');
    return { row: r.dataset.bankGot, hit: own ? own.dataset.bankGot : e?.closest('[data-bank-detail]') ? 'detail' : (e?.tagName ?? null) };
  })`);
  check('상세를 열어도 목록 줄이 모두 보인다(줄 가운데 점이 그 줄)', hits.length >= 2 && hits.every((x) => x.hit === x.row), hits);
  await shot('02-detail-1280x860');
  await click('[data-bank-detail] [data-act="bank-detach"]');
  await until('gone', async () => (await count('[data-bank-got]')) === 1);
  await click('[data-tab="recv"]');
  check('[연결 끊기] → b 건이 못 받은 돈으로', await until('detached', async () => (await text('.bank-items')).includes(b.name)), await text('.bank-items'));
  await click('[data-act="bank-undo"]');
  check('[되돌리기] → 다시 받은 돈', await until('undone', async () => !(await text('.bank-items')).includes(b.name)), await text('.bank-items'));

  queue.push(enc(`작성일자,승인번호,공급받는자사업자등록번호,상호,합계금액\n${daysAgo(40)},${ap(3)},${a.bizNo},${a.name},"550,000"\n`));
  gesture();
  await sleep(30);
  await click('[data-act="bank-file-menu"]');
  await click('[data-act="bank-invoices"]');
  await until('third', async () => (await text('.bank-items [data-bank-cust]')).includes('55만원'));
  await js(`[...document.querySelectorAll('.bank-items [data-bank-cust]')].find((e) => e.textContent.includes(${JSON.stringify(a.name)})).click()`);
  await until('mark btn', async () => (await count('[data-bank-detail] [data-act="bank-mark"]')) === 1 && (await text('[data-bank-detail] .pg-detail-hd > b')) === '550,000원');
  await click('[data-act="bank-mark"]');
  await click('[data-act="bank-mark-save"]');
  await until('marked', async () => (await count('.bank-items [data-bank-cust]')) === 0);
  await click('[data-tab="got"]');
  check('[받았어요] → 받은 돈에 현금', await until('cash', async () => (await text('.pg-list [data-bank-got]')).includes('현금')), await text('.pg-list'));

  await click('[data-view="cps"]');
  await until('cps', async () => (await count('[data-cp-row]')) > 0);
  await js(`document.querySelector('[data-cp-row="${a.id}"]').click()`);
  check('거래처 상세: 계좌·입금자 이름 칸, 기억한 별칭', await until('cp bank', async () => (await text('[data-bank-cp]')).includes('김철수')));
  check('[기억하기]로 남긴 별칭은 "확인에서 배움"으로 보인다', (await text('[data-bank-cp]')).includes('확인에서 배움'), await text('[data-bank-cp]'));

  await click('[data-view="chat"]');
  await until('chat', async () => (await count('#composer')) === 1);
  for (const t of ['세금계산서 보냈어?', '직원 월급 줬어?', '부가세 냈어?', '못 받은 돈 있어?']) {
    await js(`(() => { const t = document.querySelector('#composer'); t.value = ${JSON.stringify(t)}; t.dispatchEvent(new Event('input')); document.querySelector('.sx-send').click(); })()`);
    check(`"${t}"는 해석기로 간다`, await until(`sent ${t}`, async () => seen.includes(t)), seen.slice(-4));
  }
  await shot('03-chat');
  check('대화에 받을 돈 가로채기 카드가 없다', (await count('[data-bank-answer]')) === 0 && !(await text('.sx-thread')).includes('받을 돈 건을 찾지 못했어요'));
}

app.whenReady().then(async () => {
  try {
    S = await startShell({ dev: FIXTURE_DEV, width: 1280, height: 820, show: false, intent: resolver, chat: chatter, bankPick: async () => queue.shift() ?? null });
    S.win.webContents.on('console-message', (e) => {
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
