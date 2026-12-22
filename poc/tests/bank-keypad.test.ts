import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { KEYPAD_KEYS_FN, keyChar } from '../packages/vault/src/secret/keypad.ts';

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];
const HTML = `<!doctype html><meta charset=utf-8>
<div id=pop><section aria-label="스피드계좌조회"><h2>빠른조회</h2></section>
${['계좌번호', '통화', '생년월일', '조회', '닫기', '도움말', '등록', '해제', '증명서', '자기앞', 'LG', '아이디'].map((l) => `<a href=# aria-label="${l}">${l}</a>`).join('')}
<input id=c049624Pwd name=pwd type=password readonly>
<div id=nppfs-keypad-pwd style="display:none"><div class=kpd-wrap>
${['모두지움', '버튼섞기', '닫기', ...DIGITS.slice(0, 9), '한개지움', '0', '확인'].map((l) => `<img alt="" aria-label="${l}" style="display:inline-block;width:40px;height:30px">`).join('')}
</div></div></div>`;

describe('은행 화면 키패드 단추 읽기(우리 기업 스피드계좌조회, 2026-12-22 실화면 모양)', () => {
  let browser: Browser;
  let page: Page;
  const keys = () => page.$eval('#c049624Pwd', (el, fn) => new Function(`return (${fn}).call(this)`).call(el), KEYPAD_KEYS_FN) as Promise<Array<{ label: string }>>;
  before(async () => {
    browser = await chromium.launch({ headless: true, executablePath: process.env.SAX_CHROMIUM ?? '/opt/pw-browsers/chromium', args: ['--no-sandbox'] }).catch(() => chromium.launch({ channel: 'chrome', headless: true }));
    page = await browser.newPage({ viewport: { width: 1024, height: 800 } });
    await page.setContent(HTML);
  });
  after(() => browser?.close());

  it('칸의 키패드(nppfs-keypad-name)가 닫혀 있으면 [] → 금고가 칸을 눌러 연다. 팝업의 다른 이름표를 단추로 집지 않는다', async () => {
    assert.deepEqual(await keys(), []);
  });

  it('열리면 그 키패드의 숫자 단추 10개를 모두 글자로 읽는다', async () => {
    await page.$eval('#nppfs-keypad-pwd', (e) => ((e as HTMLElement).style.display = 'block'));
    const got = await keys();
    assert.deepEqual(got.map((k) => keyChar(k.label)).filter((c) => c !== null && /\d/.test(c)).sort(), [...DIGITS].sort());
    assert.ok(!got.some((k) => k.label === '스피드계좌조회'));
  });
});
