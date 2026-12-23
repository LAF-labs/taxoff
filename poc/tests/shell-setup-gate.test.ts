import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { MockOnboardingPorts } from '../apps/desktop/src/onboarding-mock.ts';
import { OnboardingFlow, onboardingTodos, parseOnbState, type OnbAnswer, type OnbProfile } from '../apps/desktop/src/onboarding.ts';
import { CERT_OTHER_TEXT, interpret, parseRegex, SETUP_LABEL, setupMissing, setupText } from '../apps/desktop/src/shell-model.ts';
import { CERT_NOTE, NOTE, ShellRuns, UNKNOWN_STOP_NOTE } from '../apps/desktop/src/shell-runs.ts';

const NOW = () => new Date('2026-11-10T01:00:00.000Z');
const walk = async (f: OnboardingFlow, as: OnbAnswer[]) => {
  for (const a of as) await f.answer(a);
};
async function skippedBoth() {
  const profiles: OnbProfile[] = [];
  const ports = Object.assign(new MockOnboardingPorts({ saveProfile: async (p) => void profiles.push(p) }), { profiles });
  const flow = new OnboardingFlow(ports, null, NOW);
  await walk(flow, [{ step: 'terms', choice: 'agree' }]);
  const legacy = { ...flow.state, step: 'done', tasks: ['H-01', 'H-03', 'H-04'], skipped: ['biz', 'auth'] } as const;
  return { ports, flow: new OnboardingFlow(ports, parseOnbState(legacy), NOW) };
}

describe('카드 전 검사: 무엇이 빠졌는지', () => {
  it('사업자번호·발급 인증', () => {
    assert.deepEqual(setupMissing({ kind: 'business', name: '내 사업장', email: '', auth: '' }), ['biz', 'auth']);
    assert.deepEqual(setupMissing({ kind: 'business', name: 'A', bizNo: '1234567891', email: '', auth: '발급 인증 미설정' }), ['auth']);
    assert.deepEqual(setupMissing({ kind: 'business', name: 'A', email: '', auth: '공동/금융인증서' }), ['biz']);
    assert.deepEqual(setupMissing({ kind: 'business', name: 'A', bizNo: '1234567891', email: '', auth: '사업자 간편인증(카카오뱅크)' }), []);
  });
  it('발급 인증이 비어 있는 프로필(되돌린 보안카드 포함)은 "고르지 않음"으로 보이고 다시 고르게 한다(대표 결정 2026-11-19)', () => {
    const app = fs.readFileSync(new URL('../apps/desktop/src/shell-app.ts', import.meta.url), 'utf8');
    assert.match(app, /auth: p\.signMethod \? SIGN_LABEL\[p\.signMethod\] : NO_AUTH \}/);
    assert.deepEqual(setupMissing({ kind: 'business', name: 'A', bizNo: '1234567891', email: '', auth: '발급 인증 미설정' }), ['auth']);
    assert.match(setupText('invoice', ['auth']), /공동인증서\/간편인증/);
    assert.doesNotMatch(setupText('invoice', ['auth']), /보안카드/);
    const ui = fs.readFileSync(new URL('../apps/desktop/static/shell/shell.js', import.meta.url), 'utf8');
    const auths = ui.slice(ui.indexOf('const AUTHS = ['), ui.indexOf('];', ui.indexOf('const AUTHS = [')));
    assert.ok(!auths.includes('보안카드') && !auths.includes('발급 인증 미설정'), '인증 목록에 없는 값이면 고르지 않은 것으로 그린다');
    assert.match(ui, /known \? auth : '아직 고르지 않았어요'/);
  });
  it('안내 문장은 빠진 것을 말한다, 버튼 이름', () => {
    assert.match(setupText('invoice', ['biz']), /^세금계산서를 발급하려면 먼저 사업자 정보\(사업자번호\)를 등록해 주세요/);
    assert.match(setupText('invoice', ['biz', 'auth']), /사업자 정보와 발급 인증/);
    assert.match(setupText('cert', ['auth']), /^증명서를 발급하려면 .*인증/);
    assert.deepEqual(SETUP_LABEL, { biz: '사업자 등록 마치기', auth: '발급 인증 고르기', chrome: 'Chrome 설치하기', security: '보안 프로그램 설치하기' });
    assert.equal(setupText('invoice', ['security']), '세금계산서를 발급하려면 먼저 홈택스 공동인증서 프로그램(MagicLine4NX)을 설치하거나 켜 주세요.');
    assert.match(setupText('invoice', ['chrome', 'security']), /Chrome을 설치해 주세요\..*MagicLine4NX\)도 켜 주세요\.$/);
  });
  it('Chrome(U6): 빠지면 그것만 말하거나 뒤에 한 문장을 붙인다', () => {
    assert.equal(setupText('invoice', ['chrome']), '세금계산서를 발급하려면 먼저 이 PC에 Chrome을 설치해 주세요. 홈택스 작업은 Chrome 창에서 해요.');
    assert.equal(setupText('invoice', ['biz', 'chrome']), '세금계산서를 발급하려면 먼저 사업자 정보(사업자번호)를 등록해 주세요. Chrome도 설치해 주세요.');
    assert.match(setupText('cert', ['auth', 'chrome']), /^증명서를 발급하려면 .*인증.*Chrome도 설치해 주세요\.$/);
  });
  it('Chrome(U6) 배선: 판의 할 일·첫 발급 요청·[발급하기]가 같은 점검, 창으로 돌아오면 chrome.check(읽기만, 판을 새로)', () => {
    const src = fs.readFileSync(new URL('../apps/desktop/src/shell-app.ts', import.meta.url), 'utf8');
    assert.match(src, /const chromeReady = opts\.chromeReady \?\? \(\(\) => (?:embedded \|\| )?findInstalledChrome\(\) !== null\);/);
    assert.match(src, /new ShellRuns\(host, \{ [^}]*chromeReady, /);
    assert.match(src, /profile === 'business' && !chromeReady\(\) \? \[\{ id: 'chrome', label: SETUP_LABEL\.chrome, view: 'chrome' as const \}\]/);
    assert.match(src, /const setupNeeds = \(\): SetupItem\[\] => \[\.\.\.setupMissing\(profiles\(\)\.business\), \.\.\.\(chromeReady\(\) \? \[\] : \(\['chrome'\] as const\)\), \.\.\.\(securityMissing\(\) \? \(\['security'\] as const\) : \[\]\)\];/);
    assert.match(src, /const setupBlocked = \(\) => setupNeeds\(\)\.length > 0;/);
    assert.match(src, /const securityMissing = \(\) => profile === 'business' && profiles\(\)\.business\.auth === SIGN_LABEL\.cert && securityBlocks\(securityNow\(\)\);/);
    assert.match(src.slice(src.indexOf('const setupGate = '), src.indexOf('const pastNow = ')), /const missing = setupNeeds\(\);/);
    const check = src.slice(src.indexOf("'chrome.check': async"), src.indexOf("'onboarding.reopen': async"));
    assert.ok(check.includes('const ready = chromeReady();') && check.includes('pushBoard();') && !/host\.|needGesture|openExternal/.test(check), check);
    const shell = fs.readFileSync(new URL('../apps/desktop/static/shell/shell.js', import.meta.url), 'utf8');
    assert.match(shell, /if \(item === 'chrome'\) return chromeGuide\(\);/);
    assert.match(shell, /window\.addEventListener\('focus', check\);/);
    assert.match(shell, /await call\('chrome\.check'\)/);
    assert.ok(!/openExternal|window\.open|href:/.test(shell.slice(shell.indexOf('function chromeGuide'), shell.indexOf('async function reopenSetup'))));
  });
  it('배선: 두 경로(제품 모델·정규식)와 알림함 채운 카드 모두 카드 전에 setupGate, 렌더러는 kind setup → [사업자 등록 마치기] → onboarding.reopen', () => {
    const src = fs.readFileSync(new URL('../apps/desktop/src/shell-app.ts', import.meta.url), 'utf8');
    const send = src.slice(src.indexOf("'request.send': async"), src.indexOf("'draft.update':"));
    assert.equal((send.match(/setupGate\(/g) ?? []).length, 4);
    assert.match(send, /'board\.again': async[\s\S]*?return setupGate\(\{ intent: 'invoice'[^\n]*\?\? finishReply\(\{ kind: 'draft', run: runs\.createDraft\(/, '알림함에서 채운 카드도 같은 검사');
    assert.match(send, /const gate = setupGate\(to\.parsed\);\s*if \(gate\) return \{ \.\.\.gate, via, note: to\.note, sent \};\s*return finishReply\(interpret\(/);
    assert.match(src, /if \(!\(parsed\.intent === 'invoice' \|\| parsed\.intent === 'cert' \|\| answersPending\(parsed, runs\)\)\) return null;/);
    const shell = fs.readFileSync(new URL('../apps/desktop/static/shell/shell.js', import.meta.url), 'utf8');
    assert.match(shell, /if \(r\.kind === 'setup'\) \{/);
    assert.match(shell, /const r = await call\('onboarding\.reopen', \{ item \}\);/);
    assert.match(shell, /x\.id === 'biz' \|\| x\.id === 'auth' \|\| x\.id === 'chrome' \|\| x\.id === 'security' \? reopenSetup\(x\.id\) : go\(x\.view\)/);
    assert.match(shell, /if \(item === 'security'\) return securityGuide\(\);/);
  });
  it('[발급하기]만 실행을 시작한다(카드를 만들 때 run.prepare를 부르지 않는다, 실제 입력 2초)', () => {
    const shell = fs.readFileSync(new URL('../apps/desktop/static/shell/shell.js', import.meta.url), 'utf8');
    const views = fs.readFileSync(new URL('../apps/desktop/static/shell/shell-views.js', import.meta.url), 'utf8');
    assert.equal((shell.match(/'run\.prepare'/g) ?? []).length, 1);
    assert.equal((views.match(/act\.prepare\(/g) ?? []).length, 3);
    assert.match(views, /btn\('발급하기', \(\) => act\.prepare\(run\.id\)/);
    assert.match(views, /btn\('수정', \(\) => act\.editFields\(run\.id, 'item'\)/);
    const src = fs.readFileSync(new URL('../apps/desktop/src/shell-app.ts', import.meta.url), 'utf8');
    assert.match(src, /'run\.prepare': async \(p\) => \{\s*needGesture\(2_000\);/);
  });
});

describe('건너뛴 사업자·인증 다시 열기(reopen)', () => {
  it('사업자: O-01부터 묻고, 인증도 빠졌으면 인증, 동의는 다시 묻지 않고, 프로필을 저장하고 첫 작업 제안 없이 끝', async () => {
    const { ports, flow } = await skippedBoth();
    assert.deepEqual(flow.missing(), ['biz', 'auth']);
    assert.deepEqual(onboardingTodos(flow.state).map((t) => t.id), ['biz', 'auth']);
    const consents = ports.consents.length;
    const logLen = flow.state.log.length;
    await flow.reopen('biz');
    assert.equal(flow.state.step, 'welcome');
    assert.equal(flow.state.redo, 'biz');
    assert.equal(flow.state.redoFrom, logLen);
    await walk(flow, [
      { step: 'welcome', choice: 'upload' },
      { step: 'biz-confirm', choice: 'confirm' },
    ]);
    assert.equal(flow.state.step, 'auth', '인증도 빠졌으면 인증');
    await flow.answer({ step: 'auth', choice: 'simple' });
    assert.equal(flow.state.step, 'done', '동의·요약을 다시 묻지 않는다');
    assert.equal(flow.state.redo, null);
    assert.deepEqual(flow.missing(), []);
    assert.equal(ports.consents.length, consents, '동의 기록이 늘지 않는다');
    assert.equal(ports.profiles.at(-1)?.signMethod, 'simple_auth');
    assert.ok(ports.profiles.at(-1)?.bizNo);
    assert.deepEqual(onboardingTodos(flow.state).map((t) => t.id), []);
    assert.ok(parseOnbState(JSON.parse(JSON.stringify(flow.state))));
  });
  it('인증만: O-03 → 금융인증서도 바로 끝(① 위임 없음), 보안카드는 고를 수 없다(대표 결정 2026-11-19)', async () => {
    const { flow } = await skippedBoth();
    await flow.reopen('auth');
    assert.equal(flow.state.step, 'auth');
    await assert.rejects(flow.answer({ step: 'auth', choice: 'card' as never }), /bad_choice/);
    await flow.answer({ step: 'auth', choice: 'fincert' });
    assert.equal(flow.state.step, 'done');
  });
  it('다시 연 단계에서 또 [나중에]면 끝으로 돌아간다(할 일은 남는다)', async () => {
    const { flow } = await skippedBoth();
    await flow.reopen('biz');
    await flow.answer({ step: 'welcome', choice: 'later' });
    assert.equal(flow.state.step, 'done');
    assert.deepEqual(flow.missing(), ['biz', 'auth']);
    await flow.reopen('auth');
    await flow.answer({ step: 'auth', choice: 'later' });
    assert.equal(flow.state.step, 'done');
  });
  it('거래처 가져오기: 사업자·인증이 있으면 그 단계만 다시 열고, 빠졌으면 빠진 단계부터', async () => {
    const { flow } = await skippedBoth();
    await flow.reopen('customers');
    assert.equal(flow.state.redo, 'biz');
    await walk(flow, [
      { step: 'welcome', choice: 'upload' },
      { step: 'biz-confirm', choice: 'confirm' },
      { step: 'auth', choice: 'cert', certId: 'npki-1' },
    ]);
    assert.equal(flow.state.step, 'done');
    await flow.reopen('customers');
    assert.equal(flow.state.step, 'customers');
    await flow.answer({ step: 'customers', choice: 'later' });
    assert.equal(flow.state.step, 'done');
    assert.deepEqual(onboardingTodos(flow.state).map((t) => t.id), ['counterparties']);
    await flow.reopen('customers');
    await flow.answer({ step: 'customers', choice: 'done' });
    assert.equal(flow.state.step, 'done');
    assert.deepEqual(onboardingTodos(flow.state), []);
    assert.ok(parseOnbState(JSON.parse(JSON.stringify(flow.state))));
  });
  it('끝나지 않았거나 빠진 것이 아니면 거부', async () => {
    const ports = new MockOnboardingPorts({ saveProfile: async () => {} });
    const flow = new OnboardingFlow(ports, null, NOW);
    await assert.rejects(flow.reopen('biz'), /onboarding_not_done/);
    const { flow: f2 } = await skippedBoth();
    await f2.reopen('auth');
    await f2.answer({ step: 'auth', choice: 'simple' });
    assert.equal(f2.state.step, 'done');
    assert.deepEqual((await f2.reopen('auth')).state.redoPrev, { auth: 'simple', certId: null });
    assert.equal(parseOnbState({ ...f2.state, redo: 'x' }), null);
    assert.equal(parseOnbState({ ...f2.state, redoFrom: -1 }), null);
  });
});

describe('멈춤 문구에 내부 코드가 보이지 않는다', () => {
  it('엔진이 던지는 RunEnd 코드는 표에 사람 말로 있고, 모르는 코드는 일반 문구', () => {
    const engine = ['runs.ts', 'h01/runner.ts', 'policy.ts', 'ir/runner.ts', 'browser.ts']
      .map((f) => new URL(`../packages/engine/src/${f}`, import.meta.url))
      .filter((u) => fs.existsSync(u))
      .map((u) => fs.readFileSync(u, 'utf8'))
      .join('\n');
    const codes = new Set([...engine.matchAll(/RunEnd\(\s*'[a-z_]+',\s*'([a-z_.]+)'/g), ...engine.matchAll(/fail\('([a-z_.]+)'/g)].map((m) => m[1]!));
    assert.ok(codes.size > 20, String(codes.size));
    const missing = [...codes].filter((c) => !NOTE[c]);
    assert.deepEqual(missing, [], '표에 없는 엔진 코드');
    for (const [k, v] of Object.entries(NOTE)) assert.ok(!/[a-z]+[._][a-z]/.test(v!), `${k}: 문구에 코드 모양이 있다 → ${v}`);
    assert.ok(Object.keys(CERT_NOTE).length > 0);
    for (const [k, v] of Object.entries(CERT_NOTE)) assert.ok(!/[a-z]+[._][a-z]/.test(v), `${k}: 민원증명 문구에 코드 모양이 있다 → ${v}`);
    assert.ok(!/[a-z_]+\.[a-z_]+|\(/.test(UNKNOWN_STOP_NOTE));
    const src = fs.readFileSync(new URL('../apps/desktop/src/shell-runs.ts', import.meta.url), 'utf8');
    assert.match(src, /const note = \(code\?: string, r\?: RunView\) => portalText\(r, \(code && \(\(r\?\.cert\?\.portal === 'gov24' && GOV24_NOTE\[code\]\) \|\| \(r\?\.cert && CERT_NOTE\[code\]\) \|\| NOTE\[code\]\)\) \|\| UNKNOWN_STOP_NOTE\);/);
    assert.doesNotMatch(src, /멈췄어요\(\$\{code\}\)/);
  });
});

describe('홈택스 증명서는 거절하지 않는다(대표 지시 2026-11-27: 되는 문서 받기를 안 된다고 하지 말 것)', () => {
  it('납세증명서와 새로 넣은 즉시발급 증명은 이름으로 카드를 만들고, 대표자 개인 로그인 서류는 어디서 받는지 한 줄로, 정부24 서류는 정부24 안내로, 그 밖의 서류만 준비 중이라고 답한다', () => {
    const runs = new ShellRuns({ control: async () => ({}), on: () => {} } as never, { counterparties: () => [], auth: () => '' });
    for (const [text, code] of [['납세증명서 떼 줘', 'H-04'], ['납부내역증명 하나 떼줘', 'H-31'], ['폐업사실증명 발급해 줘', 'H-32']] as const) {
      const parsed = parseRegex(text, []);
      assert.deepEqual([parsed.intent, parsed.cert], ['cert', code], text);
      assert.equal(interpret(text, null, 'business', runs, parsed).kind, 'draft', text);
    }
    for (const [text, said] of [['소득금액증명 하나 떼줘', '소득금액증명은 대표자 개인 인증서로 홈택스에서 받아야 해요.'], ['청년도약계좌 소득확인증명서', '소득확인증명서(청년도약계좌)는 대표자 개인 인증서로 홈택스에서 받아야 해요.']] as const) {
      assert.deepEqual(interpret(text, null, 'business', runs, parseRegex(text, [])), { kind: 'say', text: said }, text);
    }
    for (const text of ['지방세 납세증명 떼줘', '지방세납부증명서 떼줘', '지방세 납부 증명서 주세요']) {
      assert.deepEqual(interpret(text, null, 'business', runs, { ...parseRegex('', []), intent: 'cert', cert: null }), { kind: 'g24', doc: '지방세 납세증명서' }, text);
    }
    assert.notEqual(parseRegex('지방세 납부내역 떼줘', []).cert, 'H-31');
    const localTax = parseRegex('지방세납부증명서 떼줘', []);
    assert.deepEqual([localTax.intent, localTax.cert], ['cert', 'G-03']);
    assert.deepEqual(interpret('지방세납부증명서 떼줘', null, 'business', runs, localTax), { kind: 'g24', doc: '지방세 납세증명서' }, '법인(개인사업자 아님)은 대표 개인 서류가 나오므로 정부24 안내');
    assert.throws(() => runs.createCertDraft('G-03', {}), /cert\.not_offered/, '어느 길로 와도 카드를 만들지 않는다');
    const sole = new ShellRuns({ control: async () => ({}), on: () => {} } as never, { counterparties: () => [], auth: () => '', soleProprietor: () => true });
    const r = interpret('지방세납부증명서 떼줘', null, 'business', sole, localTax);
    const national = parseRegex('납세증명서 떼줘', []);
    assert.deepEqual(interpret('납세증명서 떼줘', null, 'business', sole, national), { kind: 'say', text: '납세증명서는 대표자 개인 인증서로 홈택스에서 받아야 해요.' }, '개인사업자 로그인은 홈택스가 막는다');
    assert.throws(() => sole.createCertDraft('H-04', {}), /cert\.not_offered/);
    const corp = interpret('납세증명서 떼줘', null, 'business', runs, national);
    assert.deepEqual([corp.kind, corp.kind === 'draft' ? corp.run.cert?.code : null], ['draft', 'H-04']);
    assert.deepEqual([r.kind, r.kind === 'draft' ? r.run.cert?.code : null], ['draft', 'G-03']);
    const published = new Set(['gov24.resident.copy', 'hometax.cert.biz_registration']);
    const unpublished = new ShellRuns({ control: async () => ({}), on: () => {} } as never, { counterparties: () => [], auth: () => '', soleProprietor: () => true, playbookReady: (id) => published.has(id) });
    assert.deepEqual(interpret('지방세납부증명서 떼줘', null, 'business', unpublished, localTax), { kind: 'g24', doc: '지방세 납세증명서' }, '아직 게시하지 않은 서류는 카드 대신 정부24 안내');
    assert.deepEqual(interpret('주민등록초본 떼줘', null, 'business', unpublished, parseRegex('주민등록초본 떼줘', [])), { kind: 'g24', doc: '주민등록표 초본' });
    assert.equal(interpret('주민등록등본 떼줘', null, 'business', unpublished, parseRegex('주민등록등본 떼줘', [])).kind, 'draft');
    assert.throws(() => unpublished.createCertDraft('G-02', {}), /cert\.not_offered/);
    assert.deepEqual(interpret('중소기업 확인서 떼줘', null, 'business', runs, { ...parseRegex('', []), intent: 'cert', cert: null }), { kind: 'say', text: CERT_OTHER_TEXT });
    assert.doesNotMatch(CERT_OTHER_TEXT, /못/);
  });
});
