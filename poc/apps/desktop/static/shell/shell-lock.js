// PC 잠금 화면(ADR-061, ADR-080 캔버스 B1~B4, C1, C2). 잠기면 본체 창은 이 화면만 보인다.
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
export const passArt = (what) => h('div', { class: 'lk-phone', 'aria-hidden': 'true' }, h('div', { class: 'lk-ask' }, h('b', {}, '본인 확인'), ...what.map((t) => h('span', {}, t)), h('span', { class: 'lk-ask-btn' }, '확인')));

export const pinCells = (onOpen, act, wrong) => h('button', { type: 'button', class: `pin-cells${wrong ? ' is-wrong' : ''}`, 'data-act': act, 'aria-label': 'PIN 6자리 넣기', onclick: onOpen }, ...Array.from({ length: 6 }, () => h('span')));

let lastStep = null;

/**
 * @param {object} v 잠금 상태(main LockView)
 * @param {{ openLocal: Function, askPhone: Function, step: Function, pin: Function, pinCreate: Function, pass: Function, now: () => number }} act
 */
export function lockScreen(v, act) {
  const links = (...kids) => h('div', { class: 'lk-links' }, ...kids.filter(Boolean));
  const back = textBtn('뒤로', () => act.step('start'), 'lock-back');
  let body;
  if (v.step === 'phone') body = [phoneArt(true), ...head(`${device(v)}에서 열어 주세요`, h('span', { class: 'lk-sent' }, `${v.phone}에 보냈어요`, dots())), links(back)];
  else if (v.step === 'quiet' || v.step === 'declined') {
    const declined = v.step === 'declined';
    const wait = declined && v.declinedUntil > act.now();
    body = [
      phoneArt(false),
      ...head(declined ? `${device(v)}에서 거절했어요` : `${josa(device(v), '이')} 답하지 않아요`, declined ? (wait ? '5분 뒤에 다시 보낼 수 있어요' : null) : '폰이 인터넷에 연결돼 있으면 다시 보내 주세요'),
      col(wide('다시 보내기', () => act.askPhone(), 'sx-btn-primary', 'lock-resend', wait || v.busy)),
      links(back),
    ];
  } else if (v.step === 'blocked')
    body = [
      mark('warn', 'is-warn'),
      ...head('PIN을 5번 틀렸어요'),
      col(wide('PASS로 확인', () => act.pass(), 'sx-btn-primary', 'lock-pass', v.busy)),
      wrongLine(v),
      links(v.local ? textBtn(`${josa(v.local, '로')} 열기`, () => act.openLocal(), 'lock-local') : null),
    ];
  else if (v.step === 'pass')
    body = [passArt(['택스오프']), ...head('PASS로 본인 확인을 해요'), col(wide('PASS로 확인', () => act.pass(), 'sx-btn-primary', 'lock-pass', v.busy)), wrongLine(v), links(back)];
  else if (v.step === 'pin') {
    const wrong = v.pinLeft > 0;
    body = [
      mark('keypad', 'is-soft'),
      ...head(wrong ? 'PIN이 맞지 않아요' : 'PIN 6자리', wrong ? `${v.pinLeft}번 더 틀리면 PASS로 확인해야 해요` : null),
      h('div', { class: 'lk-code' }, pinCells(() => act.pin(), 'lock-pin-cells', wrong)),
      wrongLine(v),
      links(textBtn('PIN을 잊었어요', () => act.step('pass'), 'lock-forgot'), back),
    ];
  } else if (v.step === 'repin') {
    const again = v.pinStage === 'again';
    body = [
      mark('keypad', 'is-soft'),
      ...head(again ? '한 번 더 눌러 주세요' : '새 PIN 6자리'),
      h('div', { class: 'lk-code' }, pinCells(() => act.pinCreate(), 'lock-repin-cells', v.mismatch)),
      v.mismatch ? h('p', { class: 'acct-err lk-err', role: 'alert', 'data-lock-wrong': 'mismatch' }, icon('warn'), '두 번 넣은 PIN이 달라요') : wrongLine(v),
      links(again ? textBtn('처음부터', () => act.pinCreate(), 'lock-pin-restart') : null),
    ];
  } else {
    const none = !v.local && !v.pin && !v.phone;
    body = [
      mark('lock', v.busy ? '' : 'is-wait'),
      ...head('잠겨 있어요'),
      col(
        v.local ? wide(`${josa(v.local, '로')} 열기`, () => act.openLocal(), 'sx-btn-primary', 'lock-local', v.busy, 'fingerprint') : null,
        v.pin ? wide('PIN으로 열기', () => act.pin(), v.local ? '' : 'sx-btn-primary', 'lock-pin', v.busy, 'keypad') : null,
        v.phone ? wide('폰으로 열기', () => act.askPhone(), v.local || v.pin ? '' : 'sx-btn-primary', 'lock-phone', v.busy, 'phone') : null,
        none ? wide('PASS로 확인', () => act.step('pass'), 'sx-btn-primary', 'lock-pass-step', v.busy) : null,
      ),
      wrongLine(v),
      links(textBtn('다른 계정으로 로그인', () => act.step('pass'), 'lock-switch')),
    ];
  }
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
  offline: '지금은 연결할 수 없어요. 잠시 뒤 다시 해 주세요',
  failed: '처리하지 못했어요. 잠시 뒤 다시 해 주세요',
};
const wrongLine = (v) => (v.wrong ? h('p', { class: 'acct-err lk-err', role: 'alert', 'data-lock-wrong': v.wrong }, icon('warn'), WRONG[v.wrong]) : null);

const sw = (on, label, onToggle, act, disabled) => h('button', { type: 'button', class: 'sx-switch', role: 'switch', 'aria-checked': String(!!on), 'aria-label': label, 'data-act': act, disabled, onclick: () => onToggle(!on) });
const row = (attrs, ico, name, sub, ...acts) =>
  h('div', { class: 'auth-row dev-row lk-row', ...attrs }, ico ? h('span', { class: 'lk-row-ic', 'aria-hidden': 'true' }, icon(ico)) : null, h('span', { class: 'opt-main' }, h('span', { class: 'auth-name' }, name), sub ? h('span', { class: 'sx-meta' }, sub) : null), ...acts);
const group = (title, ...rows) => h('article', { class: 'sx-card dev-group' }, h('div', { class: 'sx-card-hd' }, h('h2', { class: 'sx-card-title' }, title)), h('div', { class: 'dev-rows' }, ...rows));

/**
 * 설정 > 잠금(캔버스 PC 9). 이 PC를 여는 기기와 폰이 없을 때의 길을 켜고 끈다.
 * @param {object|null} s main LockSettingsView
 * @param {{ lockNow: Function, setLocal: Function, setPhone: Function, makeRecovery: Function, busy: boolean }} act
 */
export function lockSettings(s, act) {
  const intro = h('div', { class: 'set-intro lk-intro' }, h('h2', { class: 'sx-card-title' }, '잠금'), btn('지금 잠그기', () => act.lockNow(), 'sx-btn-quiet', { 'data-act': 'lock-now' }));
  if (!s) return h('div', { class: 'set-body', 'data-lock-settings': '' }, intro);
  const openers = [
    s.local ? row({ 'data-lock-local': '' }, 'pc', `이 ${s.local.name === 'Touch ID' ? 'Mac' : 'PC'}`, s.local.name, sw(s.local.on, `이 PC ${josa(s.local.name, '로')} 열기`, (on) => act.setLocal(on), 'lock-local-switch', act.busy)) : null,
    ...s.phones.map((p) => row({ 'data-lock-phone': p.pairId }, 'phone', p.name, p.kind, sw(p.on, `${josa(p.name, '로')} 열기`, (on) => act.setPhone(p.pairId, on), 'lock-phone-switch', act.busy))),
  ].filter(Boolean);
  const fallback = [
    s.recovery === null ? null : row({ 'data-lock-recovery': '' }, null, '복구 코드', s.recovery ? '만들어 뒀어요' : null, btn(s.recovery ? '다시 만들기' : '만들기', () => act.makeRecovery(), s.recovery ? '' : 'sx-btn-primary', { 'data-act': 'lock-recovery-make', disabled: act.busy })),
  ].filter(Boolean);
  return h('div', { class: 'set-body', 'data-lock-settings': '' }, intro, openers.length ? group('이 PC를 여는 기기', ...openers) : null, fallback.length ? group('폰이 없을 때', ...fallback) : null);
}
