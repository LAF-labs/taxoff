// PC 잠금 화면(ADR-061, 승인 캔버스 PC 1~5). 잠기면 본체 창은 이 화면만 보인다.
import { stage } from './shell-onboarding.js';
import { btn, h, icon, josa } from './shell-views.js';

const device = (v) => (v.phoneKind === 'ios' ? 'iPhone' : '폰');

const head = (title, sub) => [h('h1', { class: 'lk-h' }, title), sub ? h('p', { class: 'lk-sub' }, ...[sub].flat()) : null];
const mark = (name, cls = '') => h('div', { class: `lk-mark ${cls}`.trim(), 'aria-hidden': 'true' }, cls.includes('is-wait') ? h('i', { class: 'lk-ring' }) : null, icon(name));
const dots = () => h('span', { class: 'lk-typing', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
const col = (...kids) => h('div', { class: 'lk-btns' }, ...kids.filter(Boolean));
const wide = (label, onClick, kind, act, disabled, ico) => btn([ico ? icon(ico) : null, label].filter(Boolean), onClick, `${kind} lk-wide`.trim(), { 'data-act': act, disabled });
const textBtn = (label, onClick, act) => btn(label, onClick, 'sx-btn-quiet', { 'data-act': act });
const phoneArt = (ask) => h('div', { class: 'lk-phone', 'aria-hidden': 'true' }, h('div', { class: `lk-ask${ask ? '' : ' is-off'}` }, h('b', {}, 'PC 잠금 풀기'), h('span', {}, '이 PC를 열까요?'), h('span', { class: 'lk-ask-btn' }, '열기')));
const opt = (ico, t, m, act, onPick, cls = '') => h('button', { type: 'button', class: 'onb-opt', 'data-act': act, onclick: onPick }, stage.tile(ico, cls), h('span', { class: 'tx' }, h('span', { class: 't' }, t), h('span', { class: 'm' }, m)));

let lastStep = null;

/**
 * @param {object} v 잠금 상태(main LockView)
 * @param {{ openLocal: Function, askPhone: Function, step: Function, emailStart: Function, emailCode: Function, recovery: Function, now: () => number }} act
 */
export function lockScreen(v, act) {
  const other = v.email || v.recovery || v.reset ? textBtn('다른 방법', () => act.step('other'), 'lock-other') : null;
  const links = (...kids) => h('div', { class: 'lk-links' }, ...kids.filter(Boolean));
  const back = v.local ? textBtn('뒤로', () => act.step('start'), 'lock-back') : null;
  let body;
  if (v.step === 'phone') body = [phoneArt(true), ...head(`${device(v)}에서 열어 주세요`, h('span', { class: 'lk-sent' }, `${v.phone}에 보냈어요`, dots())), links(other, back)];
  else if (v.step === 'quiet' || v.step === 'declined') {
    const declined = v.step === 'declined';
    const wait = declined && v.declinedUntil > act.now();
    body = [
      phoneArt(false),
      ...head(declined ? `${device(v)}에서 거절했어요` : `${josa(device(v), '이')} 답하지 않아요`, declined ? (wait ? '5분 뒤에 다시 보낼 수 있어요' : null) : '폰이 인터넷에 연결돼 있으면 다시 보내 주세요'),
      col(wide('다시 보내기', () => act.askPhone(), 'sx-btn-primary', 'lock-resend', wait || v.busy)),
      links(other, back),
    ];
  } else if (v.step === 'other')
    body = [
      ...head('어떻게 열까요?'),
      h(
        'div',
        { class: 'lk-opts' },
        v.email ? opt('mail', '이메일로 열기', '메일로 온 숫자 6자리를 넣어요', 'lock-email', () => act.emailStart(), 'is-accent') : null,
        v.recovery ? opt('key', '복구 코드로 열기', '적어 둔 코드를 넣어요', 'lock-recovery', () => act.recovery()) : null,
        v.reset ? opt('refresh', '잠금 초기화', '어느 것으로도 열 수 없을 때', 'lock-reset', () => act.step('reset')) : null,
      ),
      wrongLine(v),
      links(textBtn('뒤로', () => act.step('start'), 'lock-back')),
    ];
  else if (v.step === 'email_code')
    body = [
      mark('mail', 'is-soft'),
      ...head('메일로 온 숫자 6자리', v.email),
      codeCells(v, (code) => act.emailCode(code)),
      wrongLine(v),
      v.resent ? h('p', { class: 'lk-note', role: 'status', 'data-lock-resent': '' }, '숫자를 다시 보냈어요') : null,
      links(textBtn('다시 받기', () => act.emailStart(), 'lock-email-again'), textBtn('뒤로', () => act.step('other'), 'lock-back')),
    ];
  else if (v.step === 'reset')
    body = [
      mark('refresh', 'is-soft'),
      ...head('이 PC 잠금을 초기화할까요?', ['이 PC에 기억한 인증서, 홈택스, 은행 비밀번호를 지워요.', h('br'), '거래처, 발급 기록, 문서함은 그대로예요.']),
      col(wide('메일 숫자 받고 초기화', () => act.resetStart(), 'sx-btn-primary', 'lock-reset-start', v.busy)),
      wrongLine(v),
      links(textBtn('뒤로', () => act.step('other'), 'lock-back')),
    ];
  else if (v.step === 'reset_code')
    body = [
      mark('mail', 'is-soft'),
      ...head('메일로 온 숫자 6자리', v.email ?? '숫자가 맞으면 바로 초기화해요'),
      codeCells(v, (code) => act.resetCode(code)),
      wrongLine(v),
      v.resent ? h('p', { class: 'lk-note', role: 'status', 'data-lock-resent': '' }, '숫자를 다시 보냈어요') : null,
      links(textBtn('다시 받기', () => act.resetStart(), 'lock-reset-again'), textBtn('뒤로', () => act.step('reset'), 'lock-back')),
    ];
  else
    body = [
      mark('lock', v.busy ? '' : 'is-wait'),
      ...head('잠겨 있어요'),
      col(
        v.local ? wide(`${josa(v.local, '로')} 열기`, () => act.openLocal(), 'sx-btn-primary', 'lock-local', v.busy, 'key') : null,
        v.phone ? wide('폰으로 열기', () => act.askPhone(), v.local ? '' : 'sx-btn-primary', 'lock-phone', v.busy, 'phone') : null,
        v.login ? wide('이메일로 로그인', () => act.login(), 'sx-btn-primary', 'lock-login', v.busy, 'mail') : null,
      ),
      links(other),
    ];
  const still = lastStep === v.step;
  lastStep = v.step;
  return h(
    'div',
    { class: `lk-screen${still ? ' is-still' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': '잠금', 'data-lock': v.step },
    h('div', { class: 'onb-top' }, h('div', { class: 'onb-brand' }, stage.mark(), '택스오프')),
    h('div', { class: 'lk-center' }, ...body.filter(Boolean)),
  );
}

const WRONG = {
  code: '숫자가 맞지 않아요',
  paused: '여러 번 틀려서 1시간 동안 막혔어요',
  offline: '지금은 연결할 수 없어요. 잠시 뒤 다시 해 주세요',
  broken: '숫자는 맞아요. 그런데 이 PC에 저장된 열쇠와 맞지 않아 열 수 없어요',
  failed: '처리하지 못했어요. 잠시 뒤 다시 해 주세요',
};
const wrongLine = (v) => (v.wrong ? h('p', { class: 'acct-err lk-err', role: 'alert', 'data-lock-wrong': v.wrong }, icon('warn'), WRONG[v.wrong]) : null);

function codeCells(v, onFull) {
  let code = '';
  const cells = h('div', { class: 'acct-cells is-show lk-cells', 'aria-hidden': 'true' }, ...Array.from({ length: 6 }, (_, i) => h('span', { class: `acct-cell${i === 0 ? ' is-at' : ''}` })));
  const input = h('input', { class: 'acct-code-in lock-code', inputmode: 'numeric', autocomplete: 'one-time-code', 'aria-label': '숫자 6자리' });
  input.addEventListener('input', () => {
    code = input.value.replace(/\D/g, '').slice(0, 6);
    if (input.value !== code) input.value = code;
    cells.querySelectorAll('.acct-cell').forEach((c, k) => {
      c.textContent = code[k] ?? '';
      c.classList.toggle('is-at', k === Math.min(code.length, 5));
    });
    if (code.length === 6 && !v.busy) onFull(code);
  });
  input.addEventListener('keydown', (e) => e.key === 'Enter' && code.length === 6 && !v.busy && onFull(code));
  return h('div', { class: 'acct-code-box lk-code' }, cells, input);
}

const sw = (on, label, onToggle, act, disabled) => h('button', { type: 'button', class: 'sx-switch', role: 'switch', 'aria-checked': String(!!on), 'aria-label': label, 'data-act': act, disabled, onclick: () => onToggle(!on) });
const row = (attrs, ico, name, sub, ...acts) =>
  h('div', { class: 'auth-row dev-row lk-row', ...attrs }, ico ? h('span', { class: 'lk-row-ic', 'aria-hidden': 'true' }, icon(ico)) : null, h('span', { class: 'opt-main' }, h('span', { class: 'auth-name' }, name), sub ? h('span', { class: 'sx-meta' }, sub) : null), ...acts);
const group = (title, ...rows) => h('article', { class: 'sx-card dev-group' }, h('div', { class: 'sx-card-hd' }, h('h2', { class: 'sx-card-title' }, title)), h('div', { class: 'dev-rows' }, ...rows));

/**
 * 설정 > 잠금(캔버스 PC 9). 이 PC를 여는 기기와 폰이 없을 때의 길을 켜고 끈다.
 * @param {object|null} s main LockSettingsView
 * @param {{ lockNow: Function, setLocal: Function, setPhone: Function, setEmail: Function, makeRecovery: Function, busy: boolean }} act
 */
export function lockSettings(s, act) {
  const intro = h('div', { class: 'set-intro lk-intro' }, h('h2', { class: 'sx-card-title' }, '잠금'), btn('지금 잠그기', () => act.lockNow(), 'sx-btn-quiet', { 'data-act': 'lock-now' }));
  if (!s) return h('div', { class: 'set-body', 'data-lock-settings': '' }, intro);
  const openers = [
    s.local ? row({ 'data-lock-local': '' }, 'pc', `이 ${s.local.name === 'Touch ID' ? 'Mac' : 'PC'}`, s.local.name, sw(s.local.on, `이 PC ${josa(s.local.name, '로')} 열기`, (on) => act.setLocal(on), 'lock-local-switch', act.busy)) : null,
    ...s.phones.map((p) => row({ 'data-lock-phone': p.pairId }, 'phone', p.name, p.kind, sw(p.on, `${josa(p.name, '로')} 열기`, (on) => act.setPhone(p.pairId, on), 'lock-phone-switch', act.busy))),
  ].filter(Boolean);
  const fallback = [
    s.email === null ? null : row({ 'data-lock-email': '' }, null, '이메일로 열기', null, sw(s.email, '이메일로 열기', (on) => act.setEmail(on), 'lock-email-switch', act.busy)),
    s.recovery === null ? null : row({ 'data-lock-recovery': '' }, null, '복구 코드', s.recovery ? '만들어 뒀어요' : null, btn(s.recovery ? '다시 만들기' : '만들기', () => act.makeRecovery(), s.recovery ? '' : 'sx-btn-primary', { 'data-act': 'lock-recovery-make', disabled: act.busy })),
  ].filter(Boolean);
  return h('div', { class: 'set-body', 'data-lock-settings': '' }, intro, openers.length ? group('이 PC를 여는 기기', ...openers) : null, fallback.length ? group('폰이 없을 때', ...fallback) : null);
}
