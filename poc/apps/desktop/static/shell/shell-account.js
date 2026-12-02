import { btn, GESTURE_TEXT, h, icon, josa } from './shell-views.js';
import { stage } from './shell-onboarding.js';
import { passArt, pinCells } from './shell-lock.js';

const ERR = {
  'account.pass_failed': '본인 확인을 마치지 못했어요. 다시 해 주세요',
  'account.aik_already_pinned': '이 계정에는 이미 PC가 등록돼 있어요. 다시 로그인하면 이어서 연결해요',
  'account.device_limit': '이 계정에는 PC가 3대 연결돼 있어요. 쓰던 PC의 설정 > 기기 연결에서 하나를 끊은 뒤 다시 로그인해 주세요',
  'account.key_changed': '다른 PC에서 이 계정에 새로 로그인했어요. 다시 로그인하면 이어서 쓸 수 있어요',
  'account.link_rejected': '쓰던 PC에서 연결을 거절했어요. 다시 하려면 다시 로그인해 주세요',
  'account.link_expired': '시간이 지나 연결을 마치지 못했어요. 다시 로그인해 주세요',
  'account.link_mismatch': '쓰던 PC의 답이 맞지 않아 연결하지 않았어요. 다시 로그인해 주세요',
  'account.device_churn_limit': '최근에 PC를 여러 번 바꿨어요. 며칠 뒤에 다시 해 주세요',
  'account.keys_unavailable': '금고가 열려 있지 않아요. 앱을 다시 켠 뒤 해 주세요',
  'policy.rate_limited': '요청이 많아요. 잠시 뒤에 다시 해 주세요',
  gesture_required: GESTURE_TEXT,
  pair_unavailable: '이 빌드에서는 아직 폰을 연결할 수 없어요',
  run_active: '발급이 진행 중이라 지금은 할 수 없어요. 끝난 뒤에 해 주세요.',
  account_required: '먼저 로그인해 주세요',
  busy: '처리 중이에요. 잠시만 기다려 주세요',
};
export const accountErrText = (code) => (code ? (ERR[code] ?? (code.startsWith('net.') ? '연결하지 못했어요. 인터넷 연결을 확인해 주세요' : '잠시 뒤에 다시 해 주세요')) : null);

export function accountCard(view, onLogin, pairRow, onSignOut) {
  const v = view ?? { step: 'unavailable' };
  const body =
    v.step === 'unavailable'
      ? [h('p', { class: 'sx-body-sm is-muted' }, '이 빌드에서는 아직 계정에 연결할 수 없어요.')]
      : v.step === 'signed_in'
        ? [
            h('div', { class: 'auth-row' }, h('p', { class: 'sx-body-sm set-acct-email', 'data-account-phones': String(v.phones ?? 0) }, '이 PC가 계정에 연결돼 있어요'), onSignOut ? btn('로그아웃', onSignOut, 'sx-btn-text', { 'data-act': 'account-signout' }) : null),
            v.pairable === false
              ? h('p', { class: 'sx-meta', 'data-pair-soon': '' }, '폰 앱은 곧 나와요. 나오면 여기서 폰을 연결할 수 있어요.')
              : pairRow(),
          ]
        : [h('p', { class: 'sx-body-sm is-muted' }, '폰을 연결하려면 먼저 로그인해 주세요.'), h('div', { class: 'sx-actions' }, btn('로그인', onLogin, 'sx-btn-primary', { 'data-act': 'account-login' }))];
  return h('div', { class: 'sx-card', 'data-account': v.step }, h('div', { class: 'sx-card-hd' }, h('div', { class: 'sx-card-title' }, '계정')), ...body);
}

const { mark, spinner, ic, cta, mcard, art, tile } = stage;
const head = (a, b, sub, attrs) => h('div', { class: 'acct-head', ...(attrs ?? {}) }, h('h1', { class: 'onb-h', id: 'acct-title' }, `${a} `, h('br'), b), sub ? h('p', { class: 'onb-line', ...(sub.attrs ?? {}) }, ...sub.kids) : null);
const sub = (kids, attrs) => ({ kids: Array.isArray(kids) ? kids : [kids], attrs });
const quiet = (label, onClick, act) => btn(label, onClick, 'sx-btn-quiet', { 'data-act': act });
const primary = (label, onClick, act, busy) => btn(label, onClick, 'sx-btn-primary', { 'data-act': act, disabled: busy });
const errNote = (code) => (code ? h('p', { class: 'acct-err sx-body-sm', role: 'alert' }, icon('warn'), accountErrText(code)) : null);

const workingArt = () =>
  art(
    '로그인 확인, 이 PC 등록, 안전한 열쇠 만들기',
    mcard(
      'is-roomy acct-prog-card',
      h('div', { class: 'sx-card-hd' }, ic('pc'), h('span', { class: 'sx-card-title' }, '이 PC')),
      h('div', { class: 'acct-prog k-seq' }, h('div', null, ic('doneCircle'), '로그인 확인'), h('div', null, ic('doneCircle'), '이 PC 등록'), h('div', { class: 'is-now' }, spinner(), '열쇠 만들기')),
    ),
  );

const pcsArt = (ask) =>
  art(
    '쓰던 PC에 새 PC 연결 요청이 떠요',
    h(
      'div',
      { class: 'acct-pcs' },
      h('div', { class: 'acct-pc' }, h('span', { class: 'box' }, ask, ic('pc')), h('b', null, '쓰던 PC')),
      h('div', { class: 'acct-wire' }, h('i', { class: 'onb-travel' })),
      h('div', { class: 'acct-pc' }, h('span', { class: 'box' }, ic('pc')), h('b', null, '이 PC')),
    ),
  );

const lockedArt = (local) =>
  art(
    `다음부터 이 PC는 ${local ? `${josa(local, '와')} ` : ''}PIN으로 열려요`,
    mcard(
      'acct-mini',
      h('span', { class: 'lk-mark' }, icon('lock')),
      h('b', null, '잠겨 있어요'),
      local ? h('span', { class: 'sx-btn sx-btn-primary' }, icon('fingerprint'), `${josa(local, '로')} 열기`) : null,
      h('span', { class: `sx-btn${local ? '' : ' sx-btn-primary'}` }, icon('keypad'), 'PIN으로 열기'),
    ),
  );

const bioArt = (local) => art(`${josa(local, '로')} 이 PC를 열어요`, h('span', { class: 'lk-mark acct-bio' }, h('i', { class: 'lk-ring' }), icon('fingerprint')));

const SIGNUP = ['pass', 'pin', 'pin2', 'bio'];
const signupDots = (at) => h('div', { class: 'onb-dots', 'aria-hidden': 'true' }, ...SIGNUP.map((k, n) => h('i', { class: `${k === at ? 'is-at' : ''}${n <= SIGNUP.indexOf(at) ? ' is-past' : ''}`.trim() || null })));

let lastScreen = null;

export function loginScreen(ctx) {
  const v = ctx.view;
  const busy = ctx.busy || v.step === 'working';
  let screen = v.step.startsWith('link_') ? v.step : v.step === 'working' ? 'working' : ctx.stage === 'pin' ? (ctx.pin.again ? 'pin2' : 'pin') : ctx.stage;
  let body;
  let side;

  if (screen === 'link_wait' || screen === 'link_code' || screen === 'link_confirm') {
    const stop = quiet('그만두기', () => !busy && ctx.linkCancel(), 'account-link-cancel');
    if (screen === 'link_wait') {
      body = [
        head('쓰던 PC에서', '승인해 주세요', sub('계정에 연결된 PC가 있어요')),
        h(
          'ul',
          { class: 'onb-rows' },
          h('li', null, tile('pc'), h('span', null, '쓰던 PC에서 ', h('b', null, '설정, 기기 연결'), '을 열어요')),
          h('li', null, tile('doneCircle', 'is-accent'), h('span', null, h('b', null, '새 PC 연결 요청'), '에서 [연결]을 눌러요')),
        ),
        h('p', { class: 'acct-note', 'data-link-waiting': '' }, '누르면 이 화면에 6자리가 떠요'),
        cta(stop),
      ];
      side = pcsArt(h('span', { class: 'acct-ask' }, '새 PC 연결 요청', h('span', { class: 'acct-ask-btn' }, '연결')));
    } else if (screen === 'link_code') {
      body = [
        head('쓰던 PC에', '이 숫자를 넣어 주세요', sub('쓰던 PC의 기기 연결 화면에 6자리 칸이 떠 있어요')),
        h('div', { class: 'acct-cells is-show', role: 'text', 'aria-label': `6자리 ${(v.linkCode ?? '').split('').join(' ')}`, 'data-link-code': '' }, ...Array.from({ length: 6 }, (_, i) => h('span', { class: 'acct-cell' }, v.linkCode?.[i] ?? ''))),
        h('p', { class: 'acct-note' }, '다른 사람에게 알려 주지 마세요. 10분이 지나면 숫자가 바뀌어요.'),
        cta(stop),
      ];
      side = pcsArt(h('span', { class: 'acct-ask' }, '6자리를 넣어 주세요'));
    } else {
      body = [
        head('쓰던 PC에', "'연결됐어요'가 떴나요?", sub('떴을 때만 눌러 주세요. 안 떴으면 그만두고 다시 로그인해 주세요')),
        errNote(v.error),
        cta(primary('네, 떴어요', () => !busy && ctx.linkAccept(), 'account-link-accept', busy), stop),
      ];
      side = pcsArt(h('span', { class: 'acct-ask' }, ic('doneCircle'), '연결됐어요'));
    }
  } else if (screen === 'working') {
    body = [head('이 PC를', '등록하고 있어요', sub('잠시만 기다려 주세요', { 'data-account-working': '' }))];
    side = workingArt();
  } else if (screen === 'pin' || screen === 'pin2') {
    body = [
      screen === 'pin' ? head('이 PC에서 쓸', 'PIN 6자리를 만들어요') : head('한 번 더', '눌러 주세요'),
      pinCells(() => ctx.pinOpen(), 'account-pin-cells', ctx.pin.mismatch),
      ctx.pin.mismatch ? h('p', { class: 'acct-err sx-body-sm', role: 'alert', 'data-pin-mismatch': '' }, icon('warn'), '두 번 넣은 PIN이 달라요') : errNote(ctx.error),
      screen === 'pin2' ? h('div', { class: 'acct-q' }, quiet('처음부터', () => ctx.pinRestart(), 'account-pin-restart')) : null,
    ];
    side = lockedArt(ctx.local);
  } else if (screen === 'bio') {
    body = [head('다음부터', `${josa(ctx.local, '로')} 열까요?`), errNote(ctx.error), cta(primary(`${ctx.local} 쓰기`, () => ctx.bio(true), 'account-bio-on', busy), quiet('PIN만 쓸게요', () => ctx.bio(false), 'account-bio-off'))];
    side = bioArt(ctx.local);
  } else {
    screen = 'pass';
    body = [head('휴대폰으로', '본인 확인을 해요', null, ctx.gate ? { 'data-login-gate': '' } : null), errNote(ctx.error), cta(primary('PASS로 확인', () => !busy && ctx.pass(), 'account-pass', busy))];
    side = art('휴대폰에서 본인 확인을 마치면 가입이 이어져요', passArt(['택스오프 가입', '김*장']));
  }
  const still = lastScreen === screen;
  lastScreen = screen;
  const signup = ctx.gate && SIGNUP.includes(screen);
  return h(
    'section',
    { class: `onb acct-screen${still ? ' is-still' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'acct-title', 'data-account-login': v.step, 'data-acct-screen': screen },
    h('div', { class: 'onb-top' }, h('div', { class: 'onb-brand' }, mark(), '택스오프'), ctx.onClose ? btn('닫기', ctx.onClose, 'sx-btn-quiet', { 'data-act': 'account-close' }) : null),
    h('div', { class: 'onb-stage' }, h('div', { class: 'onb-left' }, ...body.filter(Boolean)), side),
    signup ? signupDots(screen) : null,
  );
}

const WIPE_GONE = [
  ['doc', '발급 기록'],
  ['docs', '문서함'],
  ['cps', '거래처'],
  ['key', '저장한 인증서 비밀번호'],
  ['globe', '홈택스 로그인'],
];

export function wipeScreen(at, act) {
  const row = (name, label, state, cls) => h('div', { class: `wipe-row ${cls}` }, h('span', { class: 'onb-tile' }, ic(name)), h('span', { class: 'lb' }, label), h('span', { class: 'st' }, state));
  const body =
    at === 'warn'
      ? [
          head('다른 계정이 쓰던', 'PC예요', sub('로그인하면 이 PC의 기록이 지워져요')),
          errNote(act.error),
          cta(primary('지우고 로그인', () => act.wipe(), 'account-wipe', act.busy), quiet('그만두기', () => act.keep(), 'account-wipe-cancel')),
        ]
      : [head('이 PC를 새로', '준비하고 있어요', sub('잠시만 기다려 주세요'))];
  const side =
    at === 'warn'
      ? art(
          '발급 기록, 문서함, 거래처, 저장한 인증서 비밀번호, 홈택스 로그인은 지워지고 공동인증서는 남아요',
          mcard('is-roomy wipe-list', h('div', { class: 'sx-card-hd' }, ic('pc'), h('span', { class: 'sx-card-title' }, '이 PC')), ...WIPE_GONE.map(([n, l]) => row(n, l, '지워져요', 'is-gone')), h('i', { class: 'wipe-sep' }), row('shield', '공동인증서', '남아요', 'is-keep')),
        )
      : art(
          '로그인 확인, 이전 기록 지우기, 이 PC 등록, 열쇠 만들기',
          mcard(
            'is-roomy acct-prog-card',
            h('div', { class: 'sx-card-hd' }, ic('pc'), h('span', { class: 'sx-card-title' }, '이 PC')),
            h('div', { class: 'acct-prog k-seq' }, h('div', null, ic('doneCircle'), '로그인 확인'), h('div', null, ic('doneCircle'), '이전 기록 지우기'), h('div', { class: 'is-now' }, spinner(), '이 PC 등록'), h('div', { class: 'is-later' }, ic('circle'), '열쇠 만들기')),
          ),
        );
  return h(
    'section',
    { class: 'onb acct-screen', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'acct-title', 'data-wipe': at },
    h('div', { class: 'onb-top' }, h('div', { class: 'onb-brand' }, mark(), '택스오프')),
    h('div', { class: 'onb-stage' }, h('div', { class: 'onb-left' }, ...body.filter(Boolean)), side),
  );
}
