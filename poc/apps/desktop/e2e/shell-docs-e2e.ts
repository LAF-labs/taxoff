import './os-guard.js';
import { rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { app, BrowserWindow, dialog, shell as desktop } from 'electron';
import { formatBizNo } from '@sax/db';
import { appPaths } from '@sax/platform';
import type { EngineHost } from '../dist/engine-host.js';
import { DEMO_PROFILE } from '../dist/fixture-mode.js';
import { registerShellSchemes, startShell, type Shell } from '../dist/shell-app.js';
import { FIXTURE_DEV } from '../dist/fixture-dev.js';
import { engineDocsProvider, type DocsProvider } from '../dist/shell-docs.js';
import { encryptedTestPdf, syntheticCerts } from '../dist/synthetic-certs.js';
import { importPdf, sandboxPdfOcr, type EngineCall } from '../dist/vault-import.js';

registerShellSchemes();
const USER_DATA = path.join(app.getPath('temp'), `sax-e2e-docs-${process.pid}`);
app.setPath('userData', USER_DATA);
process.once('exit', () => rmSync(USER_DATA, { recursive: true, force: true, maxRetries: 2 }));
app.on('window-all-closed', () => {});

const OUT = path.resolve(import.meta.dirname, '../../../reports/raw');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: Array<{ name: string; ok: boolean; detail?: unknown }> = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(detail)}`}`);
};
let S: Shell | undefined;
const js = <T = unknown>(code: string): Promise<T> => S!.win.webContents.executeJavaScript(code) as Promise<T>;
async function until(what: string, fn: () => Promise<boolean>, ms = 60_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(50);
  }
  console.log(`  (timeout: ${what})`);
  return false;
}

async function htmlToPdf(html: string): Promise<Buffer> {
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
  try {
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    return Buffer.from(await w.webContents.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true }));
  } finally {
    w.destroy();
  }
}

function pickNext(file: string | null | 'throw', delay = 0): void {
  dialog.showOpenDialog = (async () => {
    await sleep(delay);
    if (file === 'throw') throw new Error('dialog_failed');
    return file ? { canceled: false, filePaths: [file] } : { canceled: true, filePaths: [] };
  }) as typeof dialog.showOpenDialog;
}

type DocRow = { id: string; name: string; issuedOn: string | null; vault?: { needsUser: boolean; reasons: string[]; subjectMismatch: boolean } };
const listDocs = () => js<DocRow[]>(`window.sax.call('docs.list')`);
const rowText = (id: string) => js<string>(`document.querySelector('[data-doc-row="${id}"]')?.textContent ?? ''`);
const kstToday = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
const daysSince = (day: string) => Math.round((Date.parse(`${kstToday()}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86_400_000);
const toastText = () => js<string>(`(() => { const t = document.querySelector('#toast'); return t && !t.hidden ? t.textContent : ''; })()`);
const busy = () => js<boolean>(`document.querySelector('[data-act=doc-import]')?.disabled ?? false`);
const gesture = () => S!.win.webContents.sendInputEvent({ type: 'mouseUp', x: 1, y: 1, button: 'left', clickCount: 1 });
const importClick = async () => {
  gesture();
  await sleep(30);
  await js(`document.querySelector('#toast').hidden = true; document.querySelector('[data-act=doc-import]').click()`);
  await until('import done', async () => !(await busy()));
};
async function importNew(file: string): Promise<DocRow | undefined> {
  const before = new Set((await listDocs()).map((d) => d.id));
  pickNext(file);
  await importClick();
  return (await listDocs()).find((d) => !before.has(d.id));
}
const review = (id: string, sel: string) => `document.querySelector('[data-doc-review="${id}"] ${sel}')`;
async function confirmWhenReady(id: string, clicks = 1): Promise<void> {
  await until('confirm enabled', async () => js<boolean>(`${review(id, '[data-act=doc-confirm]')}?.disabled === false`), 5000);
  await js(`(() => { const b = ${review(id, '[data-act=doc-confirm]')}; for (let i = 0; i < ${clicks}; i++) b.click(); })()`);
}

async function main(): Promise<void> {
  const tmp = await fs.mkdtemp(path.join(app.getPath('temp'), 'sax-e2e-docs-files-'));
  const mine = DEMO_PROFILE.bizNo;
  const certs = syntheticCerts();
  const taxes = certs.filter((c) => c.kind === 'national_tax_cert');
  const bizs = certs.filter((c) => c.kind === 'biz_registration_cert');
  const tax = taxes[0]!;
  const biz = bizs[0]!;
  const asMine = (html: string, bizNo: string) => html.replace(formatBizNo(bizNo), formatBizNo(mine));
  const files = { tax: path.join(tmp, 'tax.pdf'), biz: path.join(tmp, 'biz.pdf'), amb: path.join(tmp, 'amb.pdf'), biz2: path.join(tmp, 'biz2.pdf'), locked: path.join(tmp, 'locked.pdf') };
  await fs.writeFile(files.tax, await htmlToPdf(asMine(tax.html, tax.expected.bizNo!)));
  await fs.writeFile(files.biz, await htmlToPdf(biz.html));
  const ambHtml = asMine(tax.html, tax.expected.bizNo!).replace('<tr><th>증명서의 유효기간을 정한 사유</th>', '<tr><th>유효기간</th><td colspan="2">2026년 10월 20일</td></tr><tr><th>증명서의 유효기간을 정한 사유</th>');
  if (ambHtml === asMine(tax.html, tax.expected.bizNo!)) throw new Error('amb html unchanged');
  await fs.writeFile(files.amb, await htmlToPdf(ambHtml));
  await fs.writeFile(files.biz2, await htmlToPdf(asMine(bizs[1]!.html, bizs[1]!.expected.bizNo!)));
  await fs.writeFile(files.locked, encryptedTestPdf('shell-pw', 'owner', 'PASSWORD PROTECTED SHELL DOCUMENT FOR THE DOCS VIEW TEST'));

  let host: EngineHost | null = null;
  const engine: EngineCall = (m, p) => host!.rpc(m, p);
  const base = engineDocsProvider(engine, (params, e) => importPdf(params, e, sandboxPdfOcr));
  let vaultDir = '';
  const patches: Array<Record<string, unknown>> = [];
  const seens: unknown[] = [];
  const pickIds: string[] = [];
  const docs: DocsProvider = {
    ...base,
    importPdf: async (params) => {
      const r = await base.importPdf(params);
      const pickId = (r as { pickId?: string } | null)?.pickId;
      if (pickId) pickIds.push(pickId);
      return r;
    },
    update: (id, patch, seen) => {
      patches.push(Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
      seens.push(seen);
      return base.update(id, patch, seen);
    },
    read: (id) => (id === 'evil' ? Promise.resolve({ name: 'evil.app', bytes: new Uint8Array([1]) }) : base.read(id)),
  };
  const opened: string[] = [];
  desktop.openPath = (async (p: string) => (opened.push(p), '')) as typeof desktop.openPath;

  S = await startShell({ dev: FIXTURE_DEV, width: 1280, height: 820, show: false, docs });
  host = S.host;
  vaultDir = appPaths(S.fixture!.root).vault;
  await S.ready;
  await until('shell ready', async () => (await js<string>(`document.body.dataset.ready ?? ''`)) === '1', 15_000);
  const mockCount = (await listDocs()).length;
  await js(`document.querySelector('#rail [data-view=docs]').click()`);
  await until('docs view', async () => js<boolean>(`!!document.querySelector('[data-act=doc-import]')`), 5000);

  const noPick = await js<string>(`window.sax.call('docs.import', {}).then(() => 'ok', (e) => String(e.message).replace(/^.*Error: /, ''))`);
  check('렌더러가 pick 없이 부르면 대화상자를 열지 않고 거부한다', noPick === 'bad_request', noPick);
  const noGesture = await js<string>(`window.sax.call('docs.import', { pick: true }).then(() => 'ok', (e) => String(e.message).replace(/^.*Error: /, ''))`);
  check('실제 입력 없이 온 pick은 대화상자를 열지 않는다(gesture_required)', noGesture === 'gesture_required', noGesture);
  pickNext(null, 400);
  gesture();
  await sleep(30);
  const twice = await js<string[]>(`Promise.all([1, 2].map(() => window.sax.call('docs.import', { pick: true }).then(() => 'ok', (e) => String(e.message).replace(/^.*Error: /, ''))))`);
  check('가져오기는 한 번에 하나(겹친 호출은 busy)', twice.includes('ok') && twice.includes('busy'), twice);

  pickNext(null);
  await importClick();
  check('고르기를 취소하면 아무것도 넣지 않는다', (await listDocs()).length === mockCount);

  pickNext('throw', 300);
  gesture();
  await sleep(30);
  await js(`document.querySelector('[data-act=doc-import]').click()`);
  check('가져오는 동안 가져오기 버튼을 막는다', await busy());
  await until('dialog failed', async () => !(await busy()));
  check('대화상자가 실패하면 알리고 버튼이 다시 열린다', (await listDocs()).length === mockCount && !(await busy()) && (await toastText()) !== '', await toastText());

  const t = await importNew(files.tax);
  check('납세증명서: 보관함에 들어가고 발급일만 읽는다(만료일 없음), 확인 필요 없음', !!t && t.issuedOn === tax.expected.issuedOn && !('expiresOn' in t) && !t.vault!.needsUser, t);
  const old = !!t?.issuedOn && daysSince(t.issuedOn) >= 30;
  check('목록 행: 발급처와 발급일만, 딱지 없이 오른쪽에 열기', !!t && /홈택스, \d+월 \d+일/.test(await rowText(t.id)) && !/30일|만료|까지/.test(await rowText(t.id)) && (await js<boolean>(`!!document.querySelector('[data-doc-row="${t.id}"]')?.parentElement?.querySelector('[data-act=doc-row-open]')`)), t && (await rowText(t.id)));
  check('확인할 칸이 없는 가져온 서류는 다른 서류처럼 열기와 다시 발급이 보이고 고칠 칸은 닫혀 있다', !!t && (await js<boolean>(`!!document.querySelector('[data-panel-doc="${t.id}"] [data-act=doc-open]') && !!document.querySelector('[data-panel-doc="${t.id}"] [data-act=doc-again]') && !document.querySelector('[data-doc-review]')`)));
  check('발급한 지 30일이 지난 증명서는 상세에 "발급한 지 30일이 지났어요"와 다시 발급이 먼저', !old || (await js<boolean>(`(() => { const p = document.querySelector('[data-panel-doc="${t!.id}"]'); return !!p && p.textContent.includes('발급한 지 30일이 지났어요') && !!p.querySelector('[data-act=doc-again].sx-btn-primary'); })()`)));
  await js(`document.querySelector('[data-panel-doc="${t!.id}"] [data-act=doc-edit]').click()`);
  check('수정을 누르면 고칠 칸이 열리고 취소하면 닫힌다', !!(await js<boolean>(`!!${review(t!.id, '[data-act=doc-confirm]')}`)) && (await js<boolean>(`(${review(t!.id, '[data-act=doc-edit-cancel]')}.click(), !document.querySelector('[data-doc-review]'))`)));
  check('고칠 칸에 만료일 칸이 없다', !(await js<boolean>(`!!document.querySelector('[data-field=expiresOn], [data-field=noExpiry]')`)));

  const n0 = (await listDocs()).length;
  pickNext(files.tax);
  await importClick();
  check('같은 파일을 다시 가져오면 중복을 알리고 늘지 않는다', (await listDocs()).length === n0 && /이미 보관함에/.test(await toastText()), await toastText());

  const b = await importNew(files.biz);
  check('사업자등록증명(다른 사업자): 확인 필요(subject_mismatch)', !!b && b.vault!.needsUser && b.vault!.reasons.includes('subject_mismatch'), b);
  check('목록 행: 확인 필요 표시', !!b && /확인 필요/.test(await rowText(b.id)), b && (await rowText(b.id)));
  check('확인 필요 서류가 목록 맨 위', (await js<string>(`document.querySelector('section[data-view=docs] [data-doc-row]')?.getAttribute('data-doc-row') ?? ''`)) === b?.id);
  await js(`document.querySelector('[data-doc-row="${b!.id}"]').click()`);
  await until('review panel', async () => js<boolean>(`!!${review(b!.id, '[data-act=doc-confirm]')}`), 5000);
  check('확인 구역을 연 직후에는 확인 버튼이 잠시 꺼져 있다', await js<boolean>(`${review(b!.id, '[data-act=doc-confirm]')}.disabled`));
  await confirmWhenReady(b!.id);
  await until('confirmed', async () => !(await listDocs()).find((d) => d.id === b!.id)?.vault?.needsUser, 5000);
  const b2 = (await listDocs()).find((d) => d.id === b!.id);
  check('문서 패널에서 바꾸지 않고 확인하면 확인함(대상 표시는 남음)', !!b2 && !b2.vault!.needsUser && b2.vault!.subjectMismatch, b2);
  check('바꾸지 않은 확인은 빈 수정으로 보낸다', JSON.stringify(patches.at(-1)) === '{}', patches.at(-1));
  await until('row updated', async () => !/확인 필요/.test(await rowText(b!.id)), 5000);

  const a = await importNew(files.amb);
  check('유효기간 줄이 둘인 납세증명서도 유효기간은 보지 않는다(확인 필요 없음)', !!a && !a.vault!.needsUser && a.vault!.reasons.length === 0, a);
  await js(`document.querySelector('[data-doc-row="${a!.id}"]').click()`);
  await js(`document.querySelector('[data-panel-doc="${a!.id}"] [data-act=doc-edit]').click()`);
  const field = (f: string) => js<string>(`${review(a!.id, `[data-field=${f}]`)}?.value ?? ''`);
  const setField = (f: string, v: string) => js(`(() => { const i = ${review(a!.id, `[data-field=${f}]`)}; i.value = '${v}'; i.dispatchEvent(new Event('input')); })()`);

  await setField('issuedOn', '2026-10-02');
  const p0 = patches.length;
  await confirmWhenReady(a!.id, 2);
  const firstSent = await until('saved once', async () => patches.length > p0 && (await listDocs()).find((d) => d.id === a!.id)?.issuedOn === '2026-10-02', 3000);
  await sleep(300);
  const a1 = (await listDocs()).find((d) => d.id === a!.id);
  check('저장을 두 번 눌러도 한 번만 보낸다', firstSent && patches.length === p0 + 1 && JSON.stringify(patches.at(-1)) === JSON.stringify({ issuedOn: '2026-10-02' }) && !!a1 && a1.issuedOn === '2026-10-02', { firstSent, sent: patches.slice(p0), a1 });
  check('보낼 때 화면이 보여 준 값(seen)을 붙인다', JSON.stringify(seens.at(-1)) === JSON.stringify({ docType: 'national_tax_cert', issuedOn: a!.issuedOn }), seens.at(-1));
  const stale = await js<string>(`window.sax.call('docs.update', { id: '${a!.id}', patch: {}, seen: ${JSON.stringify({ docType: 'national_tax_cert', issuedOn: a!.issuedOn })} }).then(() => 'ok', (e) => String(e.message).replace(/^.*Error: /, ''))`);
  const noSeen = await js<string>(`window.sax.call('docs.update', { id: '${a!.id}', patch: {} }).then(() => 'ok', (e) => String(e.message).replace(/^.*Error: /, ''))`);
  check('옛 화면 값으로 보낸 확인은 stale, 본 값 없이 보내면 seen_required', stale === 'stale' && noSeen === 'seen_required', { stale, noSeen });

  await js(`document.querySelector('[data-panel-doc="${a!.id}"] [data-act=doc-edit]').click()`);
  await js(`${review(a!.id, '[data-field=issuedOn]')}.dataset.old = '1'`);
  await setField('issuedOn', '2026-10-03');
  await js(`${review(a!.id, '[data-field=docType]')}.dispatchEvent(new Event('change'))`);
  check('다시 그려도 입력 중인 발급일이 남는다', (await js<boolean>(`!${review(a!.id, '[data-field=issuedOn]')}.dataset.old`)) && (await field('issuedOn')) === '2026-10-03');
  await setField('issuedOn', '');
  await js(`${review(a!.id, '[data-field=docType]')}.dispatchEvent(new Event('change'))`);
  await sleep(800);
  const p1 = patches.length;
  await js(`document.querySelector('#toast').hidden = true; ${review(a!.id, '[data-act=doc-confirm]')}.click()`);
  await sleep(200);
  const issuedErr = await js<string>(`${review(a!.id, '.sx-field-error:not([hidden])')}?.textContent ?? ''`);
  check('빈 발급일 칸으로는 저장하지 않는다(기존 값이 지워지지 않음)', patches.length === p1 && /발급일을 넣어/.test(issuedErr), issuedErr);
  await setField('issuedOn', '2026-10-02');
  await js(`(() => { const s = ${review(a!.id, '[data-field=docType]')}; s.value = 'biz_registration_cert'; s.dispatchEvent(new Event('change')); })()`);
  await js(`document.querySelector('[data-doc-row="${t!.id}"]').click()`);
  await js(`document.querySelector('[data-doc-row="${a!.id}"]').click()`);
  await js(`document.querySelector('[data-panel-doc="${a!.id}"] [data-act=doc-edit]').click()`);
  check('다른 서류로 옮겼다 오면 버린 입력이 되살아나지 않는다', (await field('docType')) === 'national_tax_cert', await field('docType'));
  const aNow = (await listDocs()).find((d) => d.id === a!.id)!;
  await base.update(a!.id, { issuedOn: '2026-10-05' }, { docType: 'national_tax_cert', issuedOn: aNow.issuedOn });
  await js(`document.querySelector('#toast').hidden = true`);
  await setField('issuedOn', '2026-10-04');
  await confirmWhenReady(a!.id);
  await until('stale shown', async () => /바뀌었어요/.test(await toastText()), 5000);
  const aAfter = (await listDocs()).find((d) => d.id === a!.id)!;
  check('다른 곳에서 바뀐 서류의 저장은 stale: 알리고 그 값을 덮지 않는다', aAfter.issuedOn === '2026-10-05', aAfter.issuedOn);
  await js(`document.querySelector('[data-doc-row="${a!.id}"]').click()`);

  gesture();
  await sleep(30);
  await js(`document.querySelector('[data-panel-doc="${a!.id}"] [data-act=doc-open]').click()`);
  await until('opened', async () => opened.length > 0, 5000);
  const openCopy = opened[0] ? await fs.readFile(opened[0]) : Buffer.alloc(0);
  check('PDF 열기: main이 봉한 보관함 파일을 풀어 사본으로 연다', opened.length === 1 && path.dirname(path.dirname(opened[0]!)) === path.join(appPaths(S.fixture!.root).userData, '열어 본 서류') && openCopy.subarray(0, 5).toString('latin1') === '%PDF-', opened);
  const openErr = await js<string>(`window.sax.call('docs.open', { id: 'nope' }).then(() => 'ok', (e) => String(e.message).replace(/^.*Error: /, ''))`);
  check('없는 서류 열기는 거부(not_found)', openErr === 'not_found', openErr);
  const evil = await js<string>(`window.sax.call('docs.open', { id: 'evil' }).then(() => 'ok', (e) => String(e.message).replace(/^.*Error: /, ''))`);
  check('보관함 경로가 PDF가 아니면 열지 않는다', evil === 'open_failed' && opened.length === 1, { evil, opened });

  const nBefore = (await listDocs()).length;
  pickNext(files.biz2, 400);
  gesture();
  await sleep(30);
  await js(`document.querySelector('#toast').hidden = true; document.querySelector('[data-act=doc-import]').click()`);
  await js(`document.querySelector('#rail [data-view=chat]').click()`);
  await until('away import', async () => (await listDocs()).length === nBefore + 1, 30_000);
  await until('away toast', async () => /문서함에서 볼 수 있어요/.test(await toastText()), 5000);
  const away = await js<{ on: string | null; review: boolean }>(`({ on: document.querySelector('#rail .is-on')?.getAttribute('data-view') ?? null, review: !!document.querySelector('[data-doc-review]') })`);
  check('다른 화면에 있을 때 끝나면 알리기만 한다', away.on === 'chat' && !away.review && /문서함에서 볼 수 있어요/.test(await toastText()), { away, toast: await toastText() });
  await js(`document.querySelector('#rail [data-view=docs]').click()`);
  await until('docs view again', async () => js<boolean>(`!!document.querySelector('[data-act=doc-import]')`), 5000);

  pickNext(files.locked);
  await importClick();
  const pwModal = await js<{ dialog: boolean; inert: boolean; focused: boolean }>(
    `({ dialog: document.querySelector('[data-doc-password]')?.getAttribute('role') === 'dialog' && document.querySelector('[data-doc-password]')?.getAttribute('aria-modal') === 'true', inert: document.querySelector('#app').inert, focused: document.activeElement?.classList.contains('doc-pw') ?? false })`,
  );
  check('열기 암호 PDF: 열기 암호 창(모달)이 뜨고 앱 틀은 inert, 암호 칸에 포커스', pwModal.dialog && pwModal.inert && pwModal.focused, pwModal);
  const pending = pickIds.at(-1);
  await js(`document.querySelector('#rail [data-view=chat]').click()`);
  check('대화 화면에서는 열기 암호 창을 띄우지 않는다', await js<boolean>(`!document.querySelector('[data-doc-password]') && !document.querySelector('#app').inert`));
  pickNext(null);
  gesture();
  await sleep(30);
  await js(`document.querySelector('.sx-attach').click()`);
  await js(`document.querySelector('#rail [data-view=docs]').click()`);
  await until('docs view after attach', async () => js<boolean>(`!!document.querySelector('[data-act=doc-import]') && !document.querySelector('[data-act=doc-import]').disabled`), 5000);
  const dropped = await js<string>(`window.sax.call('docs.import', { pickId: '${pending}', password: 'shell-pw' }).then(() => 'ok', (e) => String(e.message).replace(/^.*Error: /, ''))`);
  check('암호를 묻는 중에 새로 가져오기를 누르면 묻던 파일은 그만둔다(main도 버림)', !(await js<boolean>(`!!document.querySelector('[data-doc-password]')`)) && !!pending && dropped === 'pick_expired', { pending, dropped });
  pickNext(files.locked);
  await importClick();
  const esc = await js<{ modal: boolean; inert: boolean; back: boolean }>(
    `(() => { document.querySelector('.doc-pw').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return { modal: !!document.querySelector('[data-doc-password]'), inert: document.querySelector('#app').inert, back: document.activeElement === document.querySelector('[data-act=doc-import]') }; })()`,
  );
  check('Esc → 암호 창을 닫고(그만두기) 포커스는 가져오기 버튼으로', !esc.modal && !esc.inert && esc.back, esc);
  pickNext(files.locked);
  await importClick();
  await js(`(() => { const i = document.querySelector('.doc-pw'); i.value = 'wrong'; i.dispatchEvent(new Event('input')); document.querySelector('[data-act=doc-password]').click(); })()`);
  await until('wrong pw', async () => js<boolean>(`/맞지 않아요/.test(document.querySelector('[data-doc-password]')?.textContent ?? '')`), 30_000);
  check('틀린 암호 → 다시 묻고 넣었던 암호는 비우고 칸에 포커스', await js<boolean>(`/맞지 않아요/.test(document.querySelector('[data-doc-password]')?.textContent ?? '') && document.querySelector('.doc-pw').value === '' && document.activeElement === document.querySelector('.doc-pw')`));
  const before = (await listDocs()).length;
  const locked = await js<{ modal: boolean; inert: boolean; importBusy: boolean }>(
    `(() => { const i = document.querySelector('.doc-pw'); i.value = 'shell-pw'; i.dispatchEvent(new Event('input')); document.querySelector('[data-act=doc-password]').click(); return { modal: !!document.querySelector('[data-doc-password]'), inert: document.querySelector('#app').inert, importBusy: document.querySelector('[data-act=doc-import]')?.disabled }; })()`,
  );
  check('암호로 읽는 동안 창을 닫고 앱 틀을 풀되, 가져오기는 읽는 중으로 막는다(그만둔 뒤 보관되는 경쟁 없음)', !locked.modal && !locked.inert && locked.importBusy === true, locked);
  await until('locked imported', async () => (await listDocs()).length === before + 1, 60_000);
  await until('import button back', async () => !(await busy()), 10_000);
  check('맞는 암호 → 보관하고 암호 창은 다시 뜨지 않는다', (await listDocs()).length === before + 1 && (await js<boolean>(`!document.querySelector('[data-doc-password]') && !document.querySelector('#app').inert`)));
  check('열기 암호로 가져온 서류만 목록 이름 옆에 자물쇠', await js<boolean>(`document.querySelectorAll('[data-doc-lock]').length === 1 && document.querySelector('[data-doc-lock]').getAttribute('aria-label') === '열기 암호 있음'`));

  const vaultFiles = await fs.readdir(vaultDir);
  const sealed = await Promise.all(vaultFiles.map(async (f) => (await fs.readFile(path.join(vaultDir, f))).subarray(0, 5).toString('latin1') === 'SAXF2'));
  check('보관함 파일 5개, 이름에 PII 없음, 모두 봉해져 있다', vaultFiles.length === 5 && vaultFiles.every((f) => /^(납세증명서|사업자등록증명|서류)_\d{8}(_\d+)?\.pdf$/.test(f)) && sealed.every(Boolean), { vaultFiles, sealed });
  for (const f of vaultFiles.filter((f) => f.startsWith('납세증명서'))) await fs.rm(path.join(vaultDir, f));
  const goneIds = (await js<Array<DocRow & { deleted?: boolean }>>(`window.sax.call('docs.list')`)).filter((d) => d.deleted).map((d) => d.id);
  const goneId = await js<string | null>(`${JSON.stringify(goneIds)}.find((id) => document.querySelector('[data-doc-row="' + id + '"]')) ?? null`);
  const goneDoc = goneId ? { id: goneId } : null;
  gesture();
  await sleep(30);
  await js(`document.querySelector('[data-doc-row="${goneDoc!.id}"]').parentElement.querySelector('[data-act=doc-row-open]')?.click()`);
  await until('deleted row', async () => /삭제됐어요/.test(await rowText(goneDoc!.id)), 5000);
  check('보관함 파일이 지워진 증명서는 열려다 알게 되면 "삭제됐어요"와 오른쪽 다시 발급으로 바뀐다', !!goneDoc && (await js<boolean>(`(() => { const w = document.querySelector('[data-doc-row="${goneDoc!.id}"]').parentElement; return !!w.querySelector('[data-act=doc-row-again]') && !w.querySelector('[data-act=doc-row-open]'); })()`)), goneDoc && (await rowText(goneDoc.id)));
  const sweepDocs = await js<string>(`window.sax.call('docs.update', { id: 'run-x', patch: {} }).then(() => 'ok', (e) => String(e.message).replace(/^.*Error: /, ''))`);
  check('없는 서류 수정은 거부(not_found)', sweepDocs === 'not_found', sweepDocs);

  await js(`document.querySelector('[data-doc-row="${a!.id}"]').click()`);
  await sleep(300);
  await fs.mkdir(path.join(OUT, 'poc-8'), { recursive: true });
  await fs.writeFile(path.join(OUT, 'poc-8', 'shell-docs.png'), (await S!.win.webContents.capturePage()).toPNG());
  const final = (await listDocs()).filter((d) => d.vault);
  await fs.writeFile(
    path.join(OUT, 'poc-8-shell-docs.json'),
    JSON.stringify({ checks: results, docs: final.map((d) => ({ name: d.name, issuedOn: d.issuedOn, vault: { needsUser: d.vault!.needsUser, reasons: d.vault!.reasons } })) }, null, 2),
  );
  await fs.rm(tmp, { recursive: true, force: true });
}

app.whenReady().then(async () => {
  try {
    await main();
  } catch (e) {
    check('e2e 예외 없음', false, (e as Error).stack);
  }
  await S?.close().catch(() => {});
  app.exit(results.length && results.every((r) => r.ok) ? 0 : 1);
});
