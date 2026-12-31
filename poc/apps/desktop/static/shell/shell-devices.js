import { btn, GESTURE_TEXT, h, setGroup } from './shell-views.js';
import { actions, modal as confirmModal } from './shell-ui.js';

const PC_FULL = 'PC는 2대까지 연결할 수 있어요. 하나를 끊은 뒤 다시 해 주세요.';
const FULL = { desktop: [2, PC_FULL], mobile: [3, '3대까지 연결할 수 있어요. 새 기기를 연결하려면 하나를 끊어 주세요.'] };
const LAST_PC = '계정에 남은 마지막 PC는 연결을 끊을 수 없어요.';
const DAY = 86_400_000;

const ERR = {
  'account.last_desktop': LAST_PC,
  'account.device_limit': PC_FULL,
  'account.device_churn_limit': '최근에 PC를 여러 번 바꿨어요. 며칠 뒤에 다시 해 주세요.',
  'policy.rate_limited': '요청이 많아요. 잠시 뒤에 다시 해 주세요.',
  run_active: '발급이 진행 중이라 지금은 끊을 수 없어요. 끝난 뒤에 해 주세요.',
  gesture_required: GESTURE_TEXT,
  account_required: '먼저 로그인해 주세요.',
  busy: '처리 중이에요. 잠시 뒤에 다시 해 주세요.',
};
const NOT_PHONE = '이 PC와 연결된 폰이 아니에요.';
export const devicesErrText = (code, pairable) =>
  code === 'device.not_phone' ? (pairable ? `${NOT_PHONE} 폰에서 [PC와 연결]로 다시 연결해 주세요.` : NOT_PHONE) : (ERR[code] ?? (String(code).startsWith('net.') ? '연결하지 못했어요. 인터넷 연결을 확인해 주세요.' : '잠시 뒤에 다시 해 주세요.'));

const kindName = (d) => (d.role === 'desktop' ? (d.platform === 'macos' ? 'Mac' : d.platform === 'windows' ? 'Windows PC' : 'PC') : d.platform === 'ios' ? 'iPhone' : d.platform === 'android' ? 'Android 폰' : '폰');

const dayText = (at, now) => {
  const t = new Date(at);
  const n = new Date(now);
  const ago = Math.round((new Date(n.getFullYear(), n.getMonth(), n.getDate()) - new Date(t.getFullYear(), t.getMonth(), t.getDate())) / DAY);
  if (ago === 0) return '오늘';
  if (ago === 1) return '어제';
  return `${t.getFullYear() === n.getFullYear() ? '' : `${t.getFullYear()}년 `}${t.getMonth() + 1}월 ${t.getDate()}일`;
};

export function deviceSub(d, now, pairable) {
  if (d.state === 'pending') return '연결하는 중';
  if (d.state === 'suspended') {
    if (d.deleteAfter === null) return '쓸 수 없게 막아 뒀어요';
    const days = Math.ceil((d.deleteAfter - now) / DAY);
    return days <= 0 ? '곧 목록에서 빠져요' : `연결을 끊었어요. ${days}일 뒤 목록에서 빠져요`;
  }
  if (d.self) return d.name || kindName(d);
  if (d.live === 'on') return '지금 연결됨';
  if (d.live === 'relink') return pairable ? '다시 연결 필요' : '지금은 다시 연결할 수 없어요';
  return Number.isFinite(d.lastSeenAt) ? `${dayText(d.lastSeenAt, now)} 마지막 접속` : `${dayText(d.registeredAt, now)} 연결`;
}

export const shownDevices = (list) => list.filter((d) => !(d.role === 'mobile' && d.state === 'suspended'));

export function createDevices(ctx) {
  const s = {
    loading: false,
    list: null,
    err: null,
    msg: null,
    confirm: null,
    pxConfirm: null,
    busy: false,
    gen: 0,
  };
  const set = (p) => {
    Object.assign(s, p);
    ctx.rerender();
  };
  const code = (e) => ctx.errText(e);

  async function load() {
    if (!ctx.signedIn()) return;
    const gen = s.gen;
    set({ loading: true, err: null });
    try {
      const list = (await ctx.call('devices.list', {})).devices;
      if (gen === s.gen) set({ loading: false, list });
    } catch (e) {
      if (gen === s.gen) set({ loading: false, err: code(e) });
    }
  }
  const reset = () => Object.assign(s, { gen: s.gen + 1, loading: false, list: null, err: null, msg: null, confirm: null, pxConfirm: null });

  async function act(f) {
    if (s.busy) return;
    set({ busy: true, msg: null });
    try {
      await f();
    } finally {
      s.busy = false;
      ctx.rerender();
    }
  }

  const unlink = (d) =>
    act(async () => {
      try {
        s.list = (await ctx.call('devices.unlink', { deviceId: d.deviceId })).devices;
        s.confirm = null;
        ctx.toast(`${d.name || kindName(d)} 연결을 끊었어요`, 'done');
      } catch (e) {
        s.confirm = null;
        s.msg = devicesErrText(code(e), ctx.pairable());
      }
    });

  const setPx = (d, on) =>
    act(async () => {
      const name = d.name || kindName(d);
      try {
        s.list = (await ctx.call('devices.px', { deviceId: d.deviceId, on })).devices;
        s.pxConfirm = null;
        ctx.toast(on ? `${name}에서 발급을 승인할 수 있어요` : `${name}의 발급 승인을 껐어요`, 'done');
      } catch (e) {
        s.pxConfirm = null;
        s.msg = devicesErrText(code(e), ctx.pairable());
      }
    });

  const leave = () =>
    act(async () => {
      try {
        ctx.onAccount(await ctx.call('devices.leave', {}));
        s.list = null;
        s.confirm = null;
      } catch (e) {
        s.confirm = null;
        s.msg = devicesErrText(code(e), ctx.pairable());
      }
    });

  const row = (attrs, name, sub, attention, ...acts) =>
    h(
      'div',
      { class: 'auth-row dev-row', ...attrs },
      h('span', { class: 'opt-main' }, h('span', { class: 'auth-name' }, name), ...[sub].flat().filter(Boolean).map((t, i) => h('span', { class: `sx-meta${attention && !i ? ' is-attention' : ''}` }, t))),
      ...acts.filter(Boolean),
    );

  function pxSwitch(d, px) {
    const on = px === 'on';
    const sw = h('button', {
      type: 'button',
      class: 'sx-switch',
      role: 'switch',
      'aria-checked': String(on),
      'aria-label': `${d.name || kindName(d)} 발급 승인`,
      'data-act': on ? 'px-off-open' : 'px-on',
      disabled: s.busy,
      onclick: () => (on ? set({ pxConfirm: d.deviceId, confirm: null, msg: null }) : setPx(d, true)),
    });
    return h('span', { class: 'dev-px' }, h('span', { class: 'sx-body-sm', 'aria-hidden': 'true' }, '발급 승인'), sw);
  }

  function deviceRow(d, activePcs) {
    const name = d.self ? '이 PC' : d.name || kindName(d);
    const px = d.role === 'mobile' && d.state === 'active' ? d.approval : undefined;
    const asked = px === 'asked';
    const sub = [asked ? '발급 승인을 켜 달라고 해요' : null, deviceSub(d, Date.now(), ctx.pairable())];
    const attrs = { 'data-device': d.deviceId, 'data-device-state': d.state, ...(d.self ? { 'data-device-self': '' } : {}) };
    const pxAct = px === 'on' || px === 'paused' || asked ? pxSwitch(d, px) : null;
    let act = null;
    if (d.self) {
      act = [activePcs > 1 ? btn('연결 끊기', () => set({ confirm: 'self', msg: null }), 'sx-btn-quiet', { 'data-act': 'device-leave-open' }) : null];
    } else if (d.state !== 'pending') {
      act = btn('연결 끊기', () => set({ confirm: d.deviceId, pxConfirm: null, msg: null }), 'sx-btn-quiet', { 'data-act': 'device-unlink-open' });
    }
    if (px) attrs['data-px'] = px;
    if (d.live) attrs['data-live'] = d.live;
    const relink = d.live === 'relink' && ctx.pairable() ? btn('다시 연결', () => ctx.openPair(), 'sx-btn-primary', { disabled: s.busy, 'data-act': 'device-relink' }) : null;
    return row(attrs, name, sub, asked || d.state === 'suspended' || d.live === 'relink', relink, pxAct, ...[act].flat());
  }

  function group(title, list, activePcs, role, headAct = null) {
    const [max, note] = FULL[role];
    const full = list.length >= max;
    return setGroup(
      h('div', { class: 'sx-card-hd set-hd', 'data-device-count': String(list.length) }, h('h3', { class: 'sx-card-title' }, title), headAct),
      h(
        'article',
        { class: 'sx-card dev-group' },
        list.length ? h('div', { class: 'dev-rows' }, ...list.map((d) => deviceRow(d, activePcs))) : h('p', { class: 'sx-body-sm is-muted' }, role === 'mobile' ? (ctx.pairable() ? '아직 연결한 폰이 없어요' : '지원 예정') : '연결한 PC가 없어요'),
        full ? h('p', { class: 'sx-meta', 'data-device-full-note': '' }, note) : null,
      ),
      { 'data-device-group': role, ...(full ? { 'data-device-full': '' } : {}) },
    );
  }

  const RELOGIN = {
    'account.device_suspended': ['이 PC는 연결이 끊겼어요', '다른 기기에서 이 PC를 끊었어요. 다시 로그인해 주세요.'],
    'account.device_key_replaced': ['이 PC의 로그인이 풀렸어요', '다시 로그인해 주세요.'],
    'account.cert_invalid': ['이 PC의 로그인이 풀렸어요', '다시 로그인해 주세요.'],
  };

  function goneCard([title, text]) {
    return h(
      'article',
      { class: 'sx-card', 'data-device-gone': '' },
      h('div', { class: 'sx-card-hd' }, h('h2', { class: 'sx-card-title' }, title)),
      h('p', { class: 'sx-body-sm' }, text),
      h('div', { class: 'sx-actions' }, btn('다시 로그인', ctx.relogin, 'sx-btn-primary', { 'data-act': 'device-relogin' })),
    );
  }

  function view() {
    if (!ctx.signedIn()) return [];
    if (Object.hasOwn(RELOGIN, s.err ?? '')) return [goneCard(RELOGIN[s.err])];
    const msg = s.msg ? h('p', { class: 'sx-note is-attention', role: 'alert', 'data-device-msg': '' }, s.msg) : null;
    if (!s.list)
      return [
        h(
          'article',
          { class: 'sx-card', 'data-device-list': s.loading ? 'loading' : 'error' },
          h('p', { class: 'sx-body-sm is-muted' }, s.loading ? '기기 목록을 불러오는 중이에요' : `기기 목록을 불러오지 못했어요. ${devicesErrText(s.err, ctx.pairable())}`),
          s.loading ? null : h('div', { class: 'sx-actions' }, btn('다시 불러오기', () => void load(), 'sx-btn-quiet', { 'data-act': 'device-reload' })),
        ),
        msg,
      ];
    const pcs = s.list.filter((d) => d.role === 'desktop');
    const phones = shownDevices(s.list).filter((d) => d.role === 'mobile');
    const activePcs = pcs.filter((d) => d.state === 'active').length;
    pcs.sort((a, b) => (a.self === b.self ? 0 : a.self ? -1 : 1));
    return [msg, group('PC', pcs, activePcs, 'desktop'), group(phones.length || ctx.pairable() ? '폰' : '모바일', phones, activePcs, 'mobile', ctx.pairRow())];
  }

  function signOutModal() {
    const go = () =>
      act(async () => {
        await ctx.signOut();
        s.confirm = null;
      });
    return confirmModal({
      id: 'dev-m',
      title: '로그아웃할까요?',
      subtitle: h('p', { class: 'sx-body-sm', id: 'dev-m-body' }, '다시 쓰려면 문자로 확인해요.'),
      acts: actions(btn(s.busy ? '로그아웃하는 중…' : '로그아웃', go, 'sx-btn-primary', { disabled: s.busy, 'data-act': 'account-signout-go' }), btn('취소', close, 'sx-btn-quiet', { 'data-act': 'device-confirm-back' })),
      onClose: close,
      attrs: { class: 'dev-modal', 'data-device-confirm': 'signout' },
      blur: true,
      trap: true,
    });
  }

  function modal() {
    if (s.confirm === 'signout') return signOutModal();
    const d = s.pxConfirm ? s.list?.find((x) => x.deviceId === s.pxConfirm) : s.confirm ? s.list?.find((x) => (s.confirm === 'self' ? x.self : x.deviceId === s.confirm)) : null;
    if (!d) return null;
    const name = d.name || kindName(d);
    const px = !!s.pxConfirm;
    const kind = px ? 'px' : d.self ? 'self' : 'unlink';
    const T = {
      px: [`${name}의 발급 승인을 끌까요?`, '이 폰으로는 세금계산서 발급을 승인할 수 없어요.', '연결은 그대로예요.', '끄기', 'px-off'],
      self: ['이 PC 연결을 끊을까요?', '이 PC는 로그아웃되고 목록에서 빠져요.', '다시 쓰려면 문자로 확인해요.', '연결 끊기', 'device-leave'],
      unlink: [`${name} 연결을 끊을까요?`, d.role === 'mobile' ? '이 폰은 바로 계정을 쓸 수 없고 목록에서 빠져요.' : '그 PC는 바로 계정을 쓸 수 없어요.', d.role === 'mobile' ? (ctx.pairable() ? '다시 쓰려면 폰에서 [PC와 연결]로 QR을 다시 찍으면 돼요.' : '지금은 폰을 새로 연결할 수 없어서 다시 쓸 수 없어요.') : '다시 쓰려면 그 PC에서 다시 로그인해 주세요.', '연결 끊기', 'device-unlink'],
    }[kind];
    const go = () => (px ? setPx(d, false) : d.self ? leave() : unlink(d));
    return confirmModal({
      id: 'dev-m',
      title: T[0],
      subtitle: h('p', { class: 'sx-body-sm', id: 'dev-m-body' }, T[1], h('br'), T[2]),
      acts: actions(
        btn(s.busy ? (px ? '끄는 중…' : '끊는 중…') : T[3], go, 'sx-btn-primary', { disabled: s.busy, 'data-act': T[4] }),
        btn('취소', close, 'sx-btn-quiet', { 'data-act': px ? 'px-confirm-back' : 'device-confirm-back' }),
      ),
      onClose: close,
      attrs: { class: 'dev-modal', 'data-device-confirm': kind, 'data-px-confirm': px },
      blur: true,
      trap: true,
    });
  }
  function close() {
    if (s.busy || (!s.confirm && !s.pxConfirm)) return false;
    const back = s.pxConfirm ? `[data-device="${s.pxConfirm}"] [data-act=px-off-open]` : s.confirm === 'self' ? '[data-act=device-leave-open]' : s.confirm === 'signout' ? '[data-act=account-signout]' : `[data-device="${s.confirm}"] [data-act=device-unlink-open]`;
    set({ confirm: null, pxConfirm: null });
    document.querySelector(back)?.focus({ focusVisible: false });
    return true;
  }

  const gone = () => ctx.signedIn() && Object.hasOwn(RELOGIN, s.err ?? '');
  const askSignOut = () => set({ confirm: 'signout', pxConfirm: null, msg: null });
  return { load, reset, view, gone, modal, close, askSignOut, state: s };
}
