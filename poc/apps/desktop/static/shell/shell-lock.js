// PC 잠금 화면(ADR-061, ADR-080 캔버스 B1~B4, C1, C2). 잠기면 본체 창은 이 화면만 보인다.
import { stage } from './shell-onboarding.js';
import { btn, h, icon } from './shell-views.js';

const head = (title, sub) => [h('h1', { class: 'lk-h' }, title), sub ? h('p', { class: 'lk-sub' }, ...[sub].flat()) : null];
const mark = (name, cls = '') => h('div', { class: `lk-mark ${cls}`.trim(), 'aria-hidden': 'true' }, icon(name));
const col = (...kids) => h('div', { class: 'lk-btns' }, ...kids.filter(Boolean));
const wide = (label, onClick, kind, act, disabled, ico) => btn([ico ? icon(ico) : null, label].filter(Boolean), onClick, `${kind} lk-wide`.trim(), { 'data-act': act, disabled });
const textBtn = (label, onClick, act) => btn(label, onClick, 'sx-btn-quiet', { 'data-act': act });
export const passArt = (what) => h('div', { class: 'lk-phone', 'aria-hidden': 'true' }, h('div', { class: 'lk-ask' }, h('b', {}, '본인 확인'), ...what.map((t) => h('span', {}, t)), h('span', { class: 'lk-ask-btn' }, '확인')));

export const pinCells = (onOpen, act, wrong) => h('button', { type: 'button', class: `pin-cells${wrong ? ' is-wrong' : ''}`, 'data-act': act, 'aria-label': 'PIN 6자리 넣기', onclick: onOpen }, ...Array.from({ length: 6 }, () => h('span')));

let lastStep = null;

/**
 * @param {object} v 잠금 상태(main LockView)
 * @param {{ step: Function, pin: Function, pinCreate: Function, pass: Function, changeCancel: Function, now: () => number }} act
 */
export function lockScreen(v, act) {
  const links = (...kids) => h('div', { class: 'lk-links' }, ...kids.filter(Boolean));
  const back = textBtn('뒤로', () => act.step('start'), 'lock-back');
  const cancel = v.change ? textBtn('취소', () => act.changeCancel(), 'pin-change-cancel') : null;
  let body;
  if (v.step === 'blocked')
    body = [
      mark('warn', 'is-warn'),
      ...head('PIN을 5번 틀렸어요'),
      col(wide('PASS로 확인', () => act.pass(), 'sx-btn-primary', 'lock-pass', v.busy)),
      wrongLine(v),
    ];
  else if (v.step === 'pass')
    body = [passArt(['택스오프']), ...head('PASS로 본인 확인을 해요'), col(wide('PASS로 확인', () => act.pass(), 'sx-btn-primary', 'lock-pass', v.busy)), wrongLine(v), links(cancel ?? back)];
  else if (v.step === 'pin') {
    body = [
      mark('keypad', 'is-soft'),
      ...head(v.pinWrong ? 'PIN이 맞지 않아요' : v.change ? '지금 PIN 6자리' : 'PIN 6자리', v.pinUsed ? `${v.pinLeft}번 더 틀리면 PASS로 확인해야 해요` : null),
      h('div', { class: 'lk-code' }, pinCells(() => act.pin(), 'lock-pin-cells', v.pinWrong)),
      wrongLine(v),
      links(textBtn('PIN을 잊었어요', () => act.step('pass'), 'lock-forgot'), cancel ?? back),
    ];
  } else if (v.step === 'repin') {
    const again = v.pinStage === 'again';
    body = [
      mark('keypad', 'is-soft'),
      ...head(again ? '한 번 더 눌러 주세요' : '새 PIN 6자리'),
      h('div', { class: 'lk-code' }, pinCells(() => act.pinCreate(), 'lock-repin-cells', v.mismatch)),
      v.mismatch ? h('p', { class: 'acct-err lk-err', role: 'alert', 'data-lock-wrong': 'mismatch' }, icon('warn'), '두 번 넣은 PIN이 달라요') : wrongLine(v),
      links(again ? textBtn('처음부터', () => act.pinCreate(), 'lock-pin-restart') : null, cancel),
    ];
  } else {
    body = [
      mark('lock'),
      ...head('잠겨 있어요'),
      col(
        v.pin ? wide('PIN으로 열기', () => act.pin(), 'sx-btn-primary', 'lock-pin', v.busy, 'keypad') : null,
        !v.pin ? wide('PASS로 확인', () => act.step('pass'), 'sx-btn-primary', 'lock-pass-step', v.busy) : null,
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
  no_pass: '이 PC에는 PASS로 여는 방법이 없어요',
};
const wrongLine = (v) => (v.wrong ? h('p', { class: 'acct-err lk-err', role: 'alert', 'data-lock-wrong': v.wrong }, icon('warn'), WRONG[v.wrong]) : null);
