import './os-guard.js';
import { rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { app } from 'electron';
import type { Profile as DbProfile } from '@sax/db';
import { CONSENT_NOTICES } from '../dist/onboarding.js';
import { MOCK_CONSENT_CONFIG } from '../dist/onboarding-mock.js';
import { registerShellSchemes, startShell, type Shell } from '../dist/shell-app.js';
import { FIXTURE_DEV } from '../dist/fixture-dev.js';

registerShellSchemes();
const USER_DATA = path.join(app.getPath('temp'), `sax-e2e-onb-${process.pid}`);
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
async function until(what: string, fn: () => Promise<boolean>, ms = 10_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(25);
  }
  console.log(`  (timeout: ${what})`);
  return false;
}
const step = () => js<string | null>(`document.querySelector('section.onb')?.dataset.onboarding ?? null`);
async function press(sel: string) {
  S!.win.webContents.sendInputEvent({ type: 'mouseUp', x: 1, y: 1, button: 'left', clickCount: 1 });
  await sleep(30);
  const ok = await js<boolean>(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b || b.disabled) return false; b.click(); return true; })()`);
  if (!ok) throw new Error(`no button ${sel}`);
}
async function reply(sel: string, next: string) {
  await press(sel);
  return until(`step ${next}`, async () => (await step()) === next);
}
const callErr = (m: string, p: unknown) => js<string>(`window.sax.call(${JSON.stringify(m)}, ${JSON.stringify(p)}).then(() => 'ok', (e) => String(e.message).replace(/^.*Error: /, ''))`);
const noPasswordInputs = () => js<boolean>(`!document.querySelector('input[type=password]')`);

async function main() {
  S = await startShell({ dev: FIXTURE_DEV, width: 1280, height: 820, show: false, onboarding: true });
  S.win.webContents.on('console-message', (e) => {
    if (e.level === 'error') console.log(`  [renderer] ${e.message}`);
  });
  await S.ready;
  await until('renderer ready', async () => (await js('document.body.dataset.ready')) === '1');
  await until('intro', async () => js<boolean>(`!!document.querySelector('[data-onb=skip]')`));
  await press('[data-onb=skip]');
  await until('terms', async () => js<boolean>(`!!document.querySelector('[data-consent]')`));

  check('처음 화면은 약관(④) 동의 카드, 판은 숨김, 지난 타임라인 없음', (await step()) === 'terms' && (await js<boolean>(`document.querySelector('[data-board]').hidden && !document.querySelector('.sx-card [data-act]') && !document.querySelector('.sx-me')`)));
  const terms = await js<{ key: string; version: string; agree: string[] }>(`(() => { const c = document.querySelector('[data-consent]'); return { key: c.dataset.consent, version: c.dataset.consentVersion, agree: [...document.querySelectorAll('section.onb [data-onb=agree]')].map((b) => b.textContent) }; })()`);
  check('동의 카드: 판 붙은 키(consent.terms)·동의 버튼 하나(묶음 동의 없음)', terms.key === 'consent.terms' && terms.version === CONSENT_NOTICES.terms.version && terms.agree.join() === '동의하고 시작', terms);
  check('약관 카드: 처리자 표는 설정 데이터 그대로, 모델 동의는 거절 답을 받지 않는다(bad_request)', (await js<{ v: string; rows: number; first: string }>(`(() => { const t = document.querySelector('[data-processors]'); return { v: t.dataset.processors, rows: t.querySelectorAll('tbody tr').length, first: t.querySelector('tbody td').textContent }; })()`).then((t) => t.v === MOCK_CONSENT_CONFIG.processorsVersion && t.rows === MOCK_CONSENT_CONFIG.processors.length && t.first === MOCK_CONSENT_CONFIG.processors[0]!.name)) && (await callErr('onboarding.reply', { step: 'model', choice: 'decline' })) === 'bad_request');
  check('약관 동의 전에는 입력창이 막혀 있고 main도 요청을 받지 않는다(onboarding_terms)', (await js<boolean>(`document.querySelector('#composer').disabled`)) && (await callErr('request.send', { text: '세금계산서', vat: null })) === 'onboarding_terms');
  await sleep(3_100);
  check('실제 입력 없이 온 동의는 받지 않는다(gesture_required, 단계 그대로)', (await callErr('onboarding.reply', { step: 'terms', choice: 'agree' })) === 'gesture_required' && (await step()) === 'terms');
  check('표에 없는 답·지난 단계 답은 거부(bad_request·stale_step)', (await callErr('onboarding.reply', { step: 'terms', choice: 'agreeAll' })) === 'bad_request');
  check('④ 동의 → 사업자번호 화면(등록증으로 할게요 포함)', (await reply('[data-onb=agree]', 'welcome')) && (await js<boolean>(`!!document.querySelector('[data-onb=upload]')`)));

  check('[등록증으로 할게요] → 인식 카드: 상호·사업자번호·과세유형·영업 상태', (await reply('[data-onb=upload]', 'biz-confirm')) && (await js<boolean>(`(() => { const t = document.querySelector('[data-onb-step=biz-confirm]').textContent; return t.includes('가나다컴퍼니') && t.includes('일반과세자') && t.includes('영업 중'); })()`)));
  await press('[data-onb=edit]');
  await js(`(() => { const i = document.querySelector('[data-onb-step=biz-confirm] input[name=email]'); i.value = 'billing@ganada.example'; })()`);
  await press('[data-onb=save]');
  check('[고칠게요] → 그 자리에서 고치고 저장(카드로 돌아온다)', await until('edited', async () => js<boolean>(`!document.querySelector('[data-onb-step=biz-confirm] form') && !!document.querySelector('[data-onb=confirm]')`)));

  check('[맞아요] → 발급 인증 고르기: 이 PC 인증서 + 사업자 간편인증, 보안카드는 없다', (await reply('[data-onb=confirm]', 'auth')) && (await js<boolean>(`(() => { const o = document.querySelector('[data-onb-certs]'); return !!o && o.querySelectorAll('[data-cert]').length === 2 && !!o.querySelector('[data-auth=simple]') && !o.textContent.includes('보안카드'); })()`)));
  check('공동인증서 목록: 30일 안에 끝나는 인증서는 "에 만료돼요"', await js<boolean>(`document.querySelector('[data-onb-certs]').textContent.includes('에 만료돼요')`));

  await press('[data-auth=simple]');
  check('사업자 간편인증 → 금고 위임 단계 없이 홈택스 거래처 가져오기', (await reply('[data-onb=next-auth]', 'customers')) && !(await js<boolean>(`!!document.querySelector('[data-consent="consent.delegation"]')`)) && (await js<boolean>(`!!document.querySelector('[data-onb=cps-start]') && !document.querySelector('[data-onb-cps-pw]')`)));
  await press('[data-onb=cps-start]');
  check('홈택스에 들어갈 수 없으면 숫자 없이 "가져오지 못했어요"와 [다시 하기]', await until('cps failed', async () => js<boolean>(`document.querySelector('section.onb').textContent.includes('홈택스에서 가져오지 못했어요') && document.querySelector('[data-onb=cps-start]').textContent === '다시 하기' && !document.querySelector('section.onb').textContent.includes('곳을')`)));
  check('[나중에] → 폰 연결', await reply('[data-onb=later]', 'phone'));
  check('프로필 저장(엔진 profile.upsert, 고친 이메일·간편인증)', await S.host.rpc('db.query.profiles.list').then((ps) => (ps as DbProfile[]).some((p) => p.kind === 'business' && p.email === 'billing@ganada.example' && p.signMethod === 'simple_auth')));
  {
    const host = S.host;
    const biz = ((await host.rpc('db.query.profiles.list')) as DbProfile[]).find((p) => p.kind === 'business' && p.email === 'billing@ganada.example')!;
    const latest = (kind: string) => host.rpc('consent.latest', { profileId: biz.id, kind }) as Promise<{ choice: string; via: string; noticeVersion: string; processorsVersion: string | null } | null>;
    const [terms, deleg, model, orphan] = await Promise.all([latest('terms'), latest('delegation'), latest('model'), host.rpc('consent.latest', { profileId: null, kind: 'terms' })]);
    check(
      '동의 레코드가 DB에 쌓여 프로필로 이어진다(약관 동의·모델 동의는 고지 판·처리자 표 판과 함께). 위임 동의는 없다',
      terms?.choice === 'agreed' && terms.noticeVersion === CONSENT_NOTICES.terms.version && deleg === null && model?.choice === 'agreed' && model.noticeVersion === CONSENT_NOTICES.model.version && model.processorsVersion === MOCK_CONSENT_CONFIG.processorsVersion && orphan === null,
      { terms, deleg, model, orphan },
    );
    check('폰 연결은 [나중에]로 넘길 수 있다 → 준비됐어요', await reply('[data-onb=later]', 'first'));
    const st = (await host.rpc('onboarding.load', { profileKind: 'business' })) as { step: string; profileId: string | null } | null;
    check('이어 하기는 DB 한 행(앱 폴더 JSON 없음)', st?.step === 'first' && st.profileId === biz.id, st && { step: st.step, profileId: st.profileId });
  }
  const first = await js<string[]>(`[...document.querySelectorAll('[data-onb-step=first] .onb-cta button')].map((b) => b.textContent)`);
  check('준비됐어요: 버튼은 [시작하기]·[발급해 보기] 둘', first.join() === '시작하기,발급해 보기', first);
  const meBefore = await js<number>(`document.querySelectorAll('.sx-me').length`);
  await press('[data-onb=try]');
  await until('done', async () => (await js<boolean>(`!document.querySelector('[data-onb-step]')`)) === true);
  check('첫 작업 [지금 해 보기] → 요청을 바로 보낸다(입력창은 비고, 카드는 아직 없다)', (await until('sent', async () => (await js<string>(`[...document.querySelectorAll('.sx-me')].at(-1)?.textContent ?? ''`)) === '세금계산서 발급해 줘')) && (await js<string>(`document.querySelector('#composer').value`)) === '' && (await js<number>(`document.querySelectorAll('.sx-me').length`)) === meBefore + 1 && S.runs.list().length === 0);
  check('끝나면 판이 보인다', await until('board', async () => js<boolean>(`(() => { document.querySelector('[data-act=board-toggle][aria-expanded=false]')?.click(); return !document.querySelector('[data-board]').hidden; })()`)));
  S.win.webContents.sendInputEvent({ type: 'mouseUp', x: 1, y: 1, button: 'left', clickCount: 1 });
  await sleep(30);
  check('온보딩이 끝난 뒤 답은 받지 않는다(실제 입력이 있어도 onboarding_done)', (await callErr('onboarding.reply', { step: 'first', choice: 'try' })) === 'onboarding_done');
  check('끝까지 비밀 입력 칸 없음', await noPasswordInputs());

  await press('[data-view=settings]');
  await press('[data-set-tab=auth]');
  check('설정 > 발급: 고른 인증 한 줄과 [바꾸기]', await until('settings auth', async () => js<boolean>(`(() => { const c = document.querySelector('[data-auth-card]'); return !!c && c.innerText.includes('사업자 간편인증') && !!c.querySelector('[data-act=auth-reopen]'); })()`)));
  await press('[data-act=auth-reopen]');
  check('설정 [바꾸기] → 대화로 돌아가 O-03 발급 인증 질문이 다시 열린다', await until('reopen auth', async () => (await js<string | null>(`[...document.querySelectorAll('[data-onb-step]')].pop()?.dataset.onbStep ?? null`)) === 'auth' && (await js<boolean>(`!!document.querySelector('[data-view=chat].is-on')`))));

  await fs.mkdir(path.join(OUT, 'm4-2'), { recursive: true });
  await fs.writeFile(path.join(OUT, 'm4-2', 'onboarding-done.png'), (await S.win.webContents.capturePage()).toPNG());
  await fs.writeFile(path.join(OUT, 'm4-2-onboarding.json'), JSON.stringify({ checks: results }, null, 2));
}

app.whenReady().then(async () => {
  try {
    await main();
  } catch (e) {
    check('e2e 예외 없음', false, (e as Error).stack);
  }
  await S?.close().catch(() => {});
  console.log(`${results.filter((r) => r.ok).length}/${results.length} ok`);
  app.exit(results.length && results.every((r) => r.ok) ? 0 : 1);
});
