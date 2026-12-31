import { btn, dateKo, dday, fmtBiz, h, icon, kstToday, kv, noteGroup, securityBox } from './shell-views.js';
import { bizDigits, bizNoInput, checkFields, emailInput, field, keys, LIMITS, textInput, vaultSecret } from './fields.js';
import { pairErrText, pairLeftText, pairStage, pairTtlText, qrImg, SAS_LEN, sasBoxes, sasDigits } from './shell-pair.js';

const SCREENS = ['talk', 'money', 'docs', 'terms', 'biz', 'confirm', 'cert', 'cps', 'phone', 'ready'];
const STEP_SCREEN = { model: 'terms', welcome: 'biz', 'biz-number': 'biz', 'biz-confirm': 'confirm', 'biz-find': 'cert', auth: 'cert', customers: 'cps', summary: 'ready', phone: 'phone', first: 'ready' };
const AUTH_NAME = { cert: '공동인증서', simple: '사업자 간편인증' };
const STATUS = { active: '영업 중', suspended: '휴업', closed: '폐업', unknown: '확인하지 못했어요' };
const TERMS_ICONS = ['lock', 'chat', 'doneCircle'];

let intro = 0;
export const introDone = () => intro >= 3;
let shown = null;
let ui = { step: null, round: null, editing: false, pick: null, busy: false };
/** 단계마다 화면 상태 한 벌. 끝낸 단계를 설정에서 다시 열 때마다(round = 그때의 redoFrom) 새로 시작해, 지난번에 눌러만 본 것이 남지 않는다 */
const uiFor = (step, round = ui.round) => {
  if (ui.step !== step || ui.round !== round) ui = { step, round, editing: false, pick: null, busy: false };
  return ui;
};

export function showOnbError(step, text, code) {
  const u = uiFor(step);
  u.error = text;
  u.errorField = ERR_FIELD[code] ?? null;
}
const ERR_FIELD = { bad_biz_no: 'bizNo', biz_inactive: 'bizNo', name_required: 'name', bad_email: 'email' };
const errFor = (u, name) => (u.error && u.errorField === name ? u.error : null);

const SVG = 'http://www.w3.org/2000/svg';
const draw = (box, ...parts) => {
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('viewBox', `0 0 ${box} ${box}`);
  s.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of parts) {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    s.append(el);
  }
  return s;
};
const mark = () => h('img', { src: 'mark.svg', alt: '' });
const pointer = () => {
  const s = draw(24, ['path', { d: 'M5 3l14 8-6 1.6L10 19z' }]);
  s.classList.add('onb-cursor');
  return s;
};
const spinner = () => {
  const s = draw(24, ['circle', { class: 'onb-spin-track', cx: 12, cy: 12, r: 9 }], ['path', { class: 'onb-spin-arc', d: 'M12 3a9 9 0 0 1 9 9' }]);
  s.classList.add('onb-spin');
  return s;
};
const ic = (name, cls) => {
  const s = icon(name);
  if (cls) s.classList.add(cls);
  return s;
};

const title = (a, b) => h('h1', { class: 'onb-h' }, a, b ? [h('br'), b] : null);
const line = (text) => h('p', { class: 'onb-line' }, text);
const cta = (...kids) => h('div', { class: 'onb-cta' }, ...kids);
const goBtn = (label, busyLabel, busy, onclick, attrs) => btn(busy ? [spinner(), busyLabel] : label, onclick, `sx-btn-primary${busy ? ' is-busy' : ''}`, { ...attrs, disabled: busy, 'aria-busy': busy ? 'true' : null });
const hd = (name, text, cls) => h('div', { class: 'sx-card-hd' }, ic(name, cls), h('span', { class: 'sx-card-title' }, text));
const mcard = (cls, ...kids) => h('div', { class: `onb-mcard${cls ? ` ${cls}` : ''}` }, ...kids);
const artWith = (cls, label, kids) => h('div', { class: `onb-art${cls}`, role: 'img', 'aria-label': label }, h('i', { class: 'onb-glow' }), h('i', { class: 'onb-glow is-b' }), ...kids);
const art = (label, ...kids) => artWith('', label, kids);
const factArt = (label, ...kids) => artWith(' is-fact', label, kids);
const CPS_PW_ERR = { empty: '공동인증서 비밀번호를 넣어 주세요.', password: '비밀번호가 맞지 않아요. 다시 넣어 주세요.' };
const FLOW = ['talk', 'money', 'docs', 'pass', 'pin', 'biz', 'cert', 'cps', 'phone', 'ready'];
const FLOW_AT = { confirm: 'biz', find: 'biz', pin2: 'pin' };
export const flowDots = (key, signup, pairable) => {
  const steps = pairable ? FLOW : FLOW.filter((k) => k !== 'phone');
  const flow = signup ? steps : steps.flatMap((k) => (k === 'pass' ? ['terms'] : k === 'pin' ? [] : [k]));
  const at = flow.indexOf(FLOW_AT[key] ?? key);
  return h('div', { class: 'onb-dots', 'aria-hidden': 'true' }, ...flow.map((_, n) => h('i', { class: `${n === at ? 'is-at' : ''}${n <= at ? ' is-past' : ''}`.trim() || null })));
};
const tile = (name, cls = '') => h('span', { class: `onb-tile ${cls}`.trim() }, ic(name));
export const stage = { draw, mark, spinner, ic, title, line, cta, hd, mcard, art, factArt, tile };

export function onboardingView(o, act) {
  const key = o.step === 'terms' ? SCREENS[Math.min(intro, 3)] : o.step === 'biz-find' && act.find().state === 'working' ? 'find' : (STEP_SCREEN[o.step] ?? 'ready');
  const u = uiFor(o.step, o.redoFrom ?? null);
  const screenId = `${o.step}:${key}:${u.editing ? 'edit' : ''}:${key === 'phone' ? (act.pairStage?.() ?? '') : ''}`;
  const still = shown === screenId;
  shown = screenId;
  const { left, right } = SCREEN[key](o, u, act);
  const err = u.error && !u.errorField ? h('p', { class: 'form-msg is-bad', role: 'status', 'data-onb-error': '' }, u.error) : null;
  if (err) left.splice(Math.max(1, left.length - 1), 0, err);
  const isIntro = o.step === 'terms' && intro < 3;
  return h(
    'section',
    { class: `onb${still ? ' is-still' : ''}`, 'data-onboarding': o.step, 'data-onb-step': o.step, 'data-onb-screen': key, 'aria-label': '처음 설정' },
    h('div', { class: 'onb-top' }, h('div', { class: 'onb-brand' }, mark(), '택스오프'), isIntro ? btn('건너뛰기', () => ((intro = 3), act.rerender()), 'sx-btn-quiet', { 'data-onb': 'skip' }) : null),
    h('div', { class: 'onb-stage' }, h('div', { class: 'onb-left' }, ...left), right),
    o.redo ? null : flowDots(o.step === 'biz-find' ? 'find' : key, act.signup, act.pairable()),
  );
}

/** 인증 고르기에서 처음 골라 둘 것. [바꾸기]로 다시 열었으면 지금 쓰는 인증이고, 그 인증서를 이 PC에서 못 쓰게 됐거나 처음 고르는 때면 쓸 수 있는 첫 인증서(없으면 간편인증) */
export function firstAuthPick(o, find = false) {
  const usable = (c) => c.usable !== false;
  const now = o.redo === 'auth' ? o.redoPrev : null;
  const inUse = now?.auth === 'simple' ? 'simple' : now?.auth === 'cert' ? o.certs.find((c) => c.id === now.certId && usable(c))?.id : null;
  return inUse ?? o.certs.find(usable)?.id ?? (find ? null : 'simple');
}

function replyWith(o, u, act) {
  return async (choice, extra = {}) => {
    if (u.busy) return false;
    u.busy = true;
    u.error = null;
    try {
      return await act.reply(o.step, choice, extra);
    } finally {
      u.busy = false;
    }
  };
}

const introNav = (act, first) => cta(btn('다음', () => ((intro += 1), act.rerender()), 'sx-btn-primary', { 'data-onb': 'next' }), first ? null : btn('이전', () => ((intro -= 1), act.rerender()), 'sx-btn-quiet', { 'data-onb': 'prev' }));

const SCREEN = {
  talk: (o, u, act) => ({
    left: [title('말로 시키면', '세금계산서가 발급돼요'), line('내용을 확인하고 승인만 누르면 끝이에요'), introNav(act, true)],
    right: art(
      '동네마트에 32만원 발급해 달라고 말하면 세금계산서가 만들어지고, 승인하면 발급돼요',
      h(
        'div',
        { class: 'onb-mock is-talk' },
        h('div', { class: 'sx-me onb-say k-b1' }, '동네마트에 32만원 발급해 줘'),
        h(
          'div',
          { class: 'onb-swap' },
          mcard(
            'k-pend',
            hd('doc', '동네마트 세금계산서', 'is-accent'),
            kv([['작성일', '11월 30일'], ['공급가액', '320,000원'], ['부가세', '32,000원'], ['합계', '352,000원', { total: true }]]),
            h('div', { class: 'sx-actions' }, h('span', { class: 'sx-btn sx-btn-approve k-press' }, '승인하고 발급', pointer()), h('span', { class: 'sx-btn' }, '자세히')),
          ),
          mcard('k-done', hd('doneCircle', '동네마트 세금계산서 발급 완료'), kv([['작성일', '11월 30일'], ['합계', '352,000원', { total: true }], ['메일', '보냄']]), h('div', { class: 'sx-actions' }, h('span', { class: 'sx-btn' }, '자세히'))),
        ),
      ),
    ),
  }),

  money: (o, u, act) => {
    const bars = [['6월', 70, 38], ['7월', 84, 48], ['8월', 76, 44], ['9월', 96, 58], ['10월', 108, 60], ['11월', 124, 56]].map(([m, sale, buy], n, all) => {
      const last = n === all.length - 1;
      const bar = (hgt, cls) => {
        const el = h('i', { class: `${cls}${last ? ' is-now' : ''}` });
        el.style.height = `${hgt}px`;
        el.style.animationDelay = `${0.35 + n * 0.1 + (cls === 'is-buy' ? 0.05 : 0)}s`;
        return el;
      };
      return h('div', {}, h('div', { class: 'onb-bar2' }, bar(sale, 'is-sale'), bar(buy, 'is-buy')), h('span', { class: last ? 'is-on' : null }, m));
    });
    return {
      left: [title('매출과 받을 돈을', '한눈에 보여 드려요'), line('홈택스 자료를 달마다 정리해요'), introNav(act)],
      right: art(
        '11월 매출 1,240만원, 달마다 매출과 매입 막대, 받을 돈 420만원',
        h(
          'div',
          { class: 'onb-mock is-money' },
          mcard('is-roomy', h('div', { class: 'onb-big' }, h('span', {}, '11월 매출'), h('b', {}, '1,240만원'), h('span', {}, '10월보다 132만원 늘었어요')), h('div', { class: 'onb-bars' }, ...bars)),
          mcard('is-row k-late', tile('money', 'is-accent'), h('span', { class: 'onb-grow' }, h('b', {}, '받을 돈'), h('span', {}, '3곳에서 아직 안 들어왔어요')), h('b', { class: 'onb-amt' }, '420만원')),
        ),
      ),
    };
  },

  docs: (o, u, act) => ({
    left: [title('증명서도 말하면', '바로 발급해 드려요'), line('발급한 서류는 문서함에 모아 둬요'), introNav(act)],
    right: art(
      '발급한 사업자등록증명이 문서함에 바로 들어와요',
      h(
        'div',
        { class: 'onb-mock is-docs' },
        mcard('is-pc', hd('doneCircle', '사업자등록증명 발급 완료'), kv([['발급일', '11월 30일'], ['보관한 곳', '문서함']])),
        h('div', { class: 'onb-wire' }, h('i', { class: 'onb-travel' })),
        h(
          'div',
          { class: 'onb-mcard is-box' },
          h('div', { class: 'onb-box-h' }, '문서함'),
          ...[['사업자등록증명', '11월 30일', true], ['부가세 과세표준증명', '11월 12일'], ['동네마트 세금계산서', '11월 8일'], ['한빛식품 세금계산서', '10월 28일']].map(([name, d, fresh]) => h('div', { class: `onb-prow${fresh ? ' k-new' : ''}` }, ic('doc'), h('span', {}, fresh ? h('b', {}, name) : h('span', {}, name), h('span', { class: 'd' }, d)))),
        ),
      ),
    ),
  }),

  terms: (o, u, act) => {
    const reply = replyWith(o, u, act);
    const n = o.consent;
    const rows = (n?.rows ?? []).map((r, i) => h('li', {}, tile(TERMS_ICONS[i] ?? 'info', i === 0 ? 'is-accent' : ''), h('span', {}, h('b', {}, r.title), h('br'), r.text)));
    const procs = o.config?.processors ?? [];
    return {
      left: [
        title('내 정보는', '이 PC에만 둬요'),
        h('ul', { class: 'onb-rows', 'data-consent': n?.key, 'data-consent-version': n?.version }, ...rows),
        n?.links?.length ? h('div', { class: 'onb-links' }, ...n.links.map((x) => btn(x.label, () => act.legal(x.doc), 'sx-btn-quiet', { 'data-legal': x.doc }))) : null,
        cta(btn(o.step === 'model' ? '동의하고 계속' : '동의하고 시작', () => reply('agree'), 'sx-btn-primary', { 'data-onb': 'agree' }), o.step === 'terms' ? btn('이전', () => ((intro = 2), act.rerender()), 'sx-btn-quiet', { 'data-onb': 'prev' }) : null),
      ],
      right: art(
        '비밀번호, 인증서, 거래처, 서류는 이 PC에 남고, 이름을 가린 문장만 AI로 가요',
        h(
          'div',
          { class: 'onb-mock is-terms' },
          mcard('', hd('pc', '이 PC'), h('div', { class: 'onb-chips k-seq' }, ...['홈택스 비밀번호', '인증서', '거래처와 서류'].map((t) => h('span', { class: 'onb-chipq' }, ic('lock'), t)))),
          h('div', { class: 'onb-link' }, h('span', {}, '○○에 32만원 발급해 줘')),
          mcard(
            'is-tight',
            hd('chat', '문장을 읽는 AI'),
            h(
              'table',
              { class: 'onb-tbl', 'data-processors': o.config?.processorsVersion },
              h('thead', {}, h('tr', {}, h('th', {}, '처리하는 곳'), h('th', {}, '나라'), h('th', {}, '보관'))),
              h('tbody', {}, ...procs.map((x) => h('tr', {}, h('td', {}, x.name), h('td', {}, x.country), h('td', {}, x.retention)))),
            ),
          ),
        ),
      ),
    };
  },

  biz: (o, u, act) => {
    const reply = replyWith(o, u, act);
    const no = bizNoInput({ name: 'bizNo', required: true, value: u.vals?.bizNo });
    const name = textInput({ name: 'name', max: LIMITS.name, value: u.vals?.name, required: true });
    const showNo = h('span', { class: 'v' });
    const showName = h('span', { class: 'sx-card-title' });
    const checking = h('div', { class: 'onb-checking', hidden: true }, spinner(), '확인하는 중');
    const mirror = () => {
      showNo.textContent = no.value || '000-00-00000';
      showName.textContent = name.value.trim() || '상호';
      showName.classList.toggle('is-empty', !name.value.trim());
      showNo.classList.toggle('is-empty', !no.value);
    };
    no.addEventListener('input', mirror);
    name.addEventListener('input', mirror);
    mirror();
    const form = h(
      'form',
      {
        class: 'onb-form',
        novalidate: true,
        onkeydown: keys(() => form.requestSubmit()),
        onsubmit: async (e) => {
          e.preventDefault();
          if (!checkFields(form)) return;
          u.vals = { name: name.value, bizNo: bizDigits(no.value) };
          checking.hidden = false;
          if (!(await reply('submit', { fields: { ...u.vals } }))) checking.hidden = true;
        },
      },
      field({ label: '사업자번호', input: no, error: errFor(u, 'bizNo'), attrs: { class: 'onb-big-field' } }),
      field({ label: '상호', input: name, error: errFor(u, 'name') }),
    );
    return {
      left: [
        title('사업자번호를', '알려 주세요'),
        noteGroup([o.notice]),
        form,
        cta(
          h('button', { type: 'button', class: 'sx-btn sx-btn-primary', 'data-onb': 'submit', onclick: () => form.requestSubmit() }, '확인'),
          o.step === 'welcome' ? btn('등록증으로 할게요', () => reply('upload'), 'sx-btn-quiet', { 'data-onb': 'upload' }) : null,
          o.redo ? btn('나중에', () => reply('later'), 'sx-btn-quiet', { 'data-onb': 'later' }) : btn('기억이 안 나요', () => reply('forgot'), 'sx-btn-quiet', { 'data-onb': 'forgot' }),
        ),
      ],
      right: art('입력한 사업자를 국세청에서 확인해요', h('div', { class: 'onb-mock is-biz' }, mcard('is-roomy', h('div', { class: 'sx-card-hd' }, ic('biz'), showName), h('div', { class: 'onb-pairs' }, h('div', {}, h('span', { class: 'k' }, '사업자번호'), showNo)), checking, h('i', { class: 'onb-skel k-shimmer' }), h('i', { class: 'onb-skel is-short k-shimmer' })))),
    };
  },

  confirm: (o, u, act) => {
    const reply = replyWith(o, u, act);
    const answer = (label, choice, extra) => ({ label, onPick: () => reply(choice, extra), attrs: { 'data-onb': choice } });
    const b = o.biz ?? {};
    if (u.editing) return confirmEdit(o, u, act, reply);
    const active = o.check?.status === 'active';
    const unknown = o.check?.status === 'unknown';
    const named = !!(b.name ?? '').trim();
    const stop = !active && o.check ? (unknown ? '국세청 확인을 하지 못했어요. 번호가 맞는지 확인해 주세요.' : `${o.check.label} 상태라 등록을 멈췄어요. 번호가 맞는지 확인해 주세요.`) : null;
    const picks = [
      active && named ? answer('맞아요', 'confirm') : null,
      unknown && named ? { ...answer('맞습니다', 'confirm_unverified'), attrs: { 'data-onb': 'confirm-unverified' } } : null,
      { label: '고칠게요', onPick: () => ((u.editing = true), (u.error = null), act.rerender()), attrs: { 'data-onb': 'edit' } },
      unknown ? answer('다시 조회해 주세요', 'recheck') : null,
      o.redo ? { ...answer('나중에', 'later'), quiet: true } : null,
    ].filter(Boolean);
    const status = o.check ? STATUS[o.check.status] : null;
    return {
      left: [title('이 사업자가', '맞나요?'), noteGroup([o.notice, stop]), cta(...picks.map((x, i) => btn(x.label, x.onPick, i === 0 ? 'sx-btn-primary' : x.quiet ? 'sx-btn-quiet' : '', x.attrs)))],
      right: factArt(
        [b.name, fmtBiz(b.bizNo), o.check?.taxType, status].filter(Boolean).join(', '),
        h(
          'div',
          { class: 'onb-mock is-biz' },
          mcard(
            'is-roomy is-stamped',
            active ? h('span', { class: 'onb-stamp' }, ic('check')) : null,
            h('div', { class: 'sx-card-hd' }, ic('biz'), h('span', { class: `sx-card-title${named ? '' : ' is-empty'}` }, named ? b.name : '상호')),
            h(
              'div',
              { class: 'onb-pairs k-seq' },
              h('div', {}, h('span', { class: 'k' }, '사업자번호'), h('span', { class: 'v' }, fmtBiz(b.bizNo))),
              b.rep ? h('div', {}, h('span', { class: 'k' }, '대표자'), h('span', { class: 'v' }, b.rep)) : null,
              o.check?.taxType ? h('div', {}, h('span', { class: 'k' }, '과세 유형'), h('span', { class: 'v' }, o.check.taxType)) : null,
              status ? h('div', {}, h('span', { class: 'k' }, '상태'), h('span', { class: 'v' }, h('span', { class: `sx-chip${active ? ' is-on' : ' is-attention'}` }, status))) : null,
            ),
          ),
        ),
      ),
    };
  },

  find: (o, u, act) => ({
    left: [title('홈택스에서', '사업자번호를 찾고 있어요'), h('div', { class: 'onb-cps-wait', role: 'status' }, spinner(), h('span', {}, '잠시만 기다려 주세요')), cta(btn('취소', () => act.findStop(), 'sx-btn-quiet', { 'data-onb': 'stop' }))],
    right: art('홈택스에서 사업자번호를 찾는 중', h('div', { class: 'onb-mock is-biz' }, mcard('is-roomy', h('div', { class: 'sx-card-hd' }, ic('biz'), h('span', { class: 'sx-card-title is-empty' }, '상호')), h('div', { class: 'onb-pairs' }, h('div', {}, h('span', { class: 'k' }, '사업자번호'), h('span', { class: 'v is-empty' }, '000-00-00000'))), h('i', { class: 'onb-skel k-shimmer' }), h('i', { class: 'onb-skel is-short k-shimmer' })))),
  }),

  cert: (o, u, act) => {
    const reply = replyWith(o, u, act);
    const find = o.step === 'biz-find';
    const soon = (c) => (dday(c.expiresOn, kstToday()) ?? Infinity) <= 30;
    const usable = (c) => c.usable !== false;
    const WHY = { no_key: '이 PC에 개인키 파일이 없어 쓸 수 없어요', expired: '만료되어 쓸 수 없어요' };
    u.pick ??= firstAuthPick(o, find);
    const opt = (id, name, meta, warn, attrs) =>
      h(
        'button',
        { type: 'button', class: `onb-opt${u.pick === id ? ' is-on' : ''}`, 'aria-pressed': String(u.pick === id), onclick: () => ((u.pick = id), act.rerender()), ...attrs },
        h('span', { class: 'tx' }, h('span', { class: 't' }, name), h('span', { class: `m${warn ? ' is-soon' : ''}` }, meta)),
        h('span', { class: 'onb-radio' }, u.pick === id ? ic('check') : null),
      );
    const certs = [...o.certs]
      .sort((a, b) => usable(b) - usable(a))
      .map((c) => opt(c.id, AUTH_NAME.cert, usable(c) ? `${c.owner}, ${dateKo(c.expiresOn)}${soon(c) ? '에 만료돼요' : '까지'}` : `${c.owner}, ${WHY[c.why] ?? '쓸 수 없어요'}`, !usable(c) || soon(c), { 'data-cert': c.id, disabled: !usable(c) }));
    const noCert = o.certs.length
      ? null
      : h('div', { class: 'sx-note is-attention', role: 'status', 'data-onb-nocert': '' }, icon('warn'), h('div', { class: 'sx-note-body' }, h('b', { class: 'sx-note-title' }, '이 PC에서 공동인증서를 찾지 못했어요'), h('p', {}, '인증서를 이 PC로 옮긴 뒤 다시 찾아 주세요.'), h('div', { class: 'sx-actions' }, btn('다시 찾기', () => reply('rescan'), 'sx-btn-primary', { 'data-onb': 'rescan' }))));
    const sec = h('div', { 'data-onb-security': '' });
    if (act.security)
      act.security
        .check()
        .then((st) => {
          if (st.state !== 'missing' && st.state !== 'stopped') return;
          if (noCert) noCert.hidden = true;
          sec.append(
            securityBox(st, act.security, () => {
              act.toast('보안 프로그램이 준비됐어요', 'done');
              if (noCert) noCert.hidden = false;
            }),
          );
        })
        .catch(() => {});
    const picked = o.certs.find((c) => c.id === u.pick);
    const f = act.find();
    if (find) {
      u.pw ??= vaultSecret({ 'data-onb-find-pw': '' });
      u.pw.dataset.vaultSlot = f.reqId ?? 'store';
    }
    const look = () => {
      if (picked) act.findStart(picked.id);
    };
    const go = find ? look : () => (picked ? reply('cert', { certId: picked.id }) : reply('simple'));
    if (find) u.pw.vaultEnter = look;
    const keep = o.redo === 'auth' && o.redoPrev;
    return {
      left: [
        find ? title('사업자번호를 찾을', '공동인증서를 골라 주세요') : title('홈택스에 들어갈', '방법을 골라 주세요'),
        sec,
        noCert,
        h('div', { class: 'onb-opts', role: 'group', 'aria-label': '홈택스 인증', 'data-onb-certs': '' }, ...certs, find ? null : opt('simple', AUTH_NAME.simple, '발급할 때마다 휴대폰 앱에서 승인해요', false, { 'data-auth': 'simple' })),
        find ? field({ label: '공동인증서 비밀번호', input: u.pw, error: CPS_PW_ERR[f.error] ?? null }) : null,
        cta(
          find ? goBtn('찾기', '찾는 중', !!f.busy, go, { 'data-onb': 'find' }) : btn('다음', go, 'sx-btn-primary', { 'data-onb': 'next-auth' }),
          find ? btn('취소', () => act.findStop(), 'sx-btn-quiet', { 'data-onb': 'stop' }) : btn(keep ? '그대로 둘게요' : '나중에', () => reply('later'), 'sx-btn-quiet', { 'data-onb': 'later' }),
        ),
      ],
      right: art(
        '고른 방법으로 홈택스에 로그인하고 세금계산서에 서명해요',
        h(
          'div',
          { class: 'onb-mock is-cert' },
          mcard('is-roomy is-key', h('div', { class: 'onb-key-top' }, tile('key', 'is-ink'), h('span', {}, picked ? AUTH_NAME.cert : AUTH_NAME.simple)), h('b', { class: 'onb-key-name' }, picked ? picked.owner : '휴대폰 앱에서 승인')),
          h(
            'div',
            { class: 'onb-checks k-seq' },
            h('div', {}, ic('doneCircle'), '홈택스 로그인'),
            h('div', {}, ic('doneCircle'), '세금계산서 서명'),
            picked ? h('div', {}, ic('lock'), '비밀번호는 이 PC 금고에') : h('div', {}, ic('phone'), '승인은 휴대폰 앱에서'),
          ),
        ),
      ),
    };
  },

  cps: (o, u, act) => {
    const reply = replyWith(o, u, act);
    const c = act.cps();
    const cert = o.auth !== 'simple';
    const askPw = cert && (!c.remembered || !!c.reqId);
    u.pw ??= vaultSecret({ 'data-onb-cps-pw': '' });
    u.pw.dataset.vaultSlot = c.reqId ?? 'store';
    const shown = c.names.slice(0, 4);
    const list = (rows) => mcard('is-roomy onb-cps-card', hd('cps', '거래처'), h('div', { class: 'onb-cps-rows' }, ...rows));
    const row = (name) => h('div', { class: 'onb-cps-row' }, h('span', { class: 'onb-cps-ini' }, name.slice(0, 1)), h('span', {}, name));
    const bone = () => h('div', { class: 'onb-cps-row is-bone' }, h('span', { class: 'onb-cps-ini' }), h('i'));
    const right = (label, rows, more) => art(label, h('div', { class: 'onb-mock is-cps' }, list(rows), more ? h('div', { class: 'onb-cps-more' }, more) : null));
    if (c.state === 'done' && c.total > 0)
      return {
        left: [title(`거래처 ${c.total}곳을`, '가져왔어요'), line('발급할 때 이름만 말하면 돼요'), cta(btn('다음', () => reply('done'), 'sx-btn-primary', { 'data-onb': 'cps-next' }))],
        right: right(`홈택스 거래처 ${c.total}곳을 가져왔어요`, shown.map(row), c.total > shown.length ? `외 ${c.total - shown.length}곳` : null),
      };
    if (c.state === 'done' && c.kept > 0)
      return {
        left: [title('새로 가져온', '거래처가 없어요'), line(`거래처 ${c.kept}곳은 그대로 있어요`), cta(btn('다음', () => reply('done'), 'sx-btn-primary', { 'data-onb': 'cps-next' }))],
        right: right('새로 가져온 거래처가 없어요', [bone(), bone(), bone()]),
      };
    if (c.state === 'done')
      return {
        left: [title('홈택스에 등록한', '거래처가 없어요'), line('발급하면 받는 곳이 거래처로 들어와요'), cta(btn('다음', () => reply('done'), 'sx-btn-primary', { 'data-onb': 'cps-next' }))],
        right: right('홈택스에 등록한 거래처가 없어요', [bone(), bone(), bone()]),
      };
    if (c.state === 'working')
      return {
        left: [title('홈택스에서', '거래처를 가져오고 있어요'), h('div', { class: 'onb-cps-wait', role: 'status' }, spinner(), h('span', {}, '잠시만 기다려 주세요')), cta(btn('넘어가기', () => act.cpsLater(), 'sx-btn-quiet', { 'data-onb': 'later' }))],
        right: right('홈택스 거래처를 가져오는 중이에요', [bone(), bone(), bone()]),
      };
    const go = () => act.cpsStart(askPw, cert);
    u.pw.vaultEnter = go;
    return {
      left: [
        title('홈택스에 등록한 거래처를', '가져올까요?'),
        askPw ? line('비밀번호는 이 PC 금고에만 둬요') : cert ? null : line('휴대폰 앱에서 한 번 승인하면 가져와요'),
        askPw ? field({ label: '공동인증서 비밀번호', input: u.pw, error: CPS_PW_ERR[c.error] ?? null }) : null,
        c.error === 'failed' ? h('p', { class: 'form-msg is-bad', role: 'status' }, '홈택스에서 가져오지 못했어요. 다시 해 주세요.') : null,
        cta(goBtn(c.error === 'failed' ? '다시 하기' : '가져오기', '가져오는 중', !!c.busy, go, { 'data-onb': 'cps-start' }), btn('나중에', () => act.cpsLater(), 'sx-btn-quiet', { 'data-onb': 'later' })),
      ].filter(Boolean),
      right: right('홈택스 거래처 관리에 등록한 거래처를 택스오프 거래처로 가져와요', [bone(), bone(), bone()]),
    };
  },

  phone: (o, u, act) => {
    const reply = replyWith(o, u, act);
    const { view: v, act: pa, busy, shake, paired } = act.pair();
    const stage = pairStage(v, paired);
    const name = v?.phoneName || '폰';
    const later = btn('나중에 할게요', () => reply('later'), 'sx-btn-quiet', { 'data-onb': 'later' });
    const glow = [h('i', { class: 'onb-glow' }), h('i', { class: 'onb-glow is-b' })];
    const devices = () =>
      h('div', { class: 'onb-art', role: 'img', 'aria-label': 'PC와 폰이 이어졌어요' }, ...glow, h('div', { class: 'pq-done' }, h('span', { class: 'pq-dev' }, ic('pc')), h('span', { class: 'pq-link' }, ic('check')), h('span', { class: 'pq-dev' }, ic('phone'))));
    if (stage === 'done' || stage === 'has')
      return {
        left: [
          title(stage === 'done' ? '폰과 연결됐어요' : '이 PC에는 이미 폰이 연결돼 있어요'),
          stage === 'done' ? line(v.again ? '예전 연결은 지웠어요.' : `이제 ${name}에서 발급하고 승인할 수 있어요.`) : null,
          cta(btn('다음', () => reply('done'), 'sx-btn-primary', { 'data-onb': 'next' })),
        ].filter(Boolean),
        right: devices(),
      };
    if (stage === 'sas') {
      const checking = v.step === 'checking';
      const submit = (c) => !busy && !checking && sasDigits(c).length === SAS_LEN && pa.submit(sasDigits(c));
      const wrong = (v.error === 'pair.sas_wrong' || v.error === 'pair.sas_shape') && !pa.codeOf();
      const msg = v.error
        ? h('p', { class: 'pq-meta is-err', role: 'alert', 'data-pair-error': v.error }, v.error === 'pair.sas_wrong' ? `숫자가 달라요. 폰 화면을 다시 보고 넣어 주세요.${v.triesLeft ? ` ${v.triesLeft}번 더 넣을 수 있어요.` : ''}` : pairErrText(v.error))
        : h('p', { class: 'pq-meta' }, checking ? '폰과 맞춰 보는 중이에요…' : '다 넣으면 바로 확인해요. ', checking || !v.expiresAt ? null : h('span', { 'data-pair-left': String(v.expiresAt) }, pairLeftText(v.expiresAt)));
      return {
        left: [
          title('폰에 뜬 6자리를', '넣어 주세요'),
          line(`${name} 화면에 뜬 숫자예요.`),
          sasBoxes(pa, { disabled: checking || busy, wrong, shake: wrong && shake, onFull: submit }),
          msg,
          cta(btn(checking ? '확인하는 중…' : '연결', () => submit(pa.codeOf()), 'sx-btn-primary', { 'data-act': 'pair-submit', disabled: busy || checking }), btn('취소', pa.retry, 'sx-btn-quiet', { 'data-act': 'pair-cancel', disabled: busy })),
        ],
        right: h('div', { class: 'onb-art', role: 'img', 'aria-label': '폰 화면에 6자리 숫자가 떠 있어요' }, ...glow, h('div', { class: 'pq-phone' }, h('b', {}, 'PC 화면에 이 숫자를 넣어 주세요'), h('div', { class: 'pq-sas', 'aria-hidden': 'true' }, '••• •••'), h('span', {}, '이 숫자는 PC 화면에만 넣어 주세요. 전화나 문자로 묻는 사람에게는 알려 주지 마세요.'))),
      };
    }
    if (stage === 'failed')
      return {
        left: [
          title('연결이 멈췄어요'),
          line(v.error === 'pair.expired' ? '6자리는 QR을 띄운 뒤 2분 안에 넣어야 해요.' : pairErrText(v.error)),
          cta(btn('새 QR로 다시', pa.retry, 'sx-btn-primary', { 'data-act': 'pair-retry', disabled: busy }), later),
        ],
        right: devices(),
      };
    const expired = v?.step === 'failed';
    const qr = v?.step === 'waiting_phone' ? qrImg(v.qr) : null;
    return {
      left: [
        title('폰과 연결해요'),
        line('폰에서도 발급하고 승인할 수 있어요.'),
        h('ol', { class: 'pq-steps' }, ...['폰에서 택스오프를 열어요', '오른쪽 QR을 폰으로 비춰요', '폰에 뜬 6자리를 여기에 넣어요'].map((t, i) => h('li', {}, h('span', { class: 'pq-n', 'aria-hidden': 'true' }, String(i + 1)), h('span', {}, t)))),
        h('div', {}, cta(stage === 'idle' ? btn('QR 띄우기', () => void pa.start(), 'sx-btn-primary', { 'data-act': 'pair-start', disabled: busy }) : null, later), h('p', { class: 'pq-meta' }, '폰에 택스오프가 없으면 App Store에서 받아 주세요.')),
      ],
      right: h(
        'div',
        { class: 'onb-art is-form is-qr', 'data-pair': v?.step ?? 'idle' },
        ...glow,
        h(
          'div',
          { class: 'pq-card' },
          qr ? h('div', { class: 'pq-qr' }, qr) : h('div', { class: 'pq-qr is-empty' }, expired ? btn('새 QR', pa.retry, 'sx-btn-primary', { 'data-act': 'pair-retry', disabled: busy }) : stage === 'qr' || busy ? h('span', { class: 'pair-spin', 'aria-hidden': 'true' }) : null),
          expired ? h('span', { class: 'pq-ttl' }, 'QR 시간이 지났어요') : qr && v.expiresAt ? h('span', { class: 'pq-ttl', 'data-pair-ttl': String(v.expiresAt) }, pairTtlText(v.expiresAt)) : null,
        ),
      ),
    };
  },

  ready: (o, u, act) => {
    const reply = replyWith(o, u, act);
    const skipped = new Set(o.skipped);
    const b = o.biz;
    const rows = [
      ['사업자', b && !skipped.has('biz') ? b.name || fmtBiz(b.bizNo) : '나중에 등록'],
      ['인증', o.auth && !skipped.has('auth') ? (AUTH_NAME[o.auth] ?? '공동인증서') : '나중에 고르기'],
      act.cps().state === 'done' ? ['거래처', `${act.cps().total}곳`] : act.cps().state === 'working' ? ['거래처', '홈택스에서 가져오는 중'] : null,
    ].filter(Boolean);
    const first = o.step === 'first';
    return {
      left: [
        title('준비됐어요'),
        h('div', { class: 'onb-sum' }, kv(rows, true)),
        first
          ? cta(btn('시작하기', () => reply('later'), 'sx-btn-primary', { 'data-onb': 'later' }), btn('발급해 보기', () => reply('try'), 'sx-btn-quiet', { 'data-onb': 'try' }))
          : cta(btn('확인했어요', () => reply('ok'), 'sx-btn-primary', { 'data-onb': 'ok' })),
      ].filter(Boolean),
      right: art(
        '대화창에서 세금계산서 발급해 줘를 보내요',
        h(
          'div',
          { class: 'onb-win' },
          h('div', { class: 'onb-win-rail' }, h('i', { class: 'is-on' }), h('i'), h('i'), h('i')),
          h(
            'div',
            { class: 'onb-win-main' },
            h('div', { class: 'onb-chips' }, ...['이번 달 매출', '받을 돈', '증명서 발급'].map((t) => h('span', { class: 'onb-chipq' }, t))),
            h('div', { class: 'sx-input onb-win-input' }, h('span', {}, h('span', { class: 'onb-type' }, '세금계산서 발급해 줘')), h('span', { class: 'onb-send' }, ic('send'))),
          ),
        ),
      ),
    };
  },
};

function confirmEdit(o, u, act, reply) {
  const b = o.biz ?? {};
  const cancel = () => ((u.editing = false), (u.fields = null), (u.error = null), act.rerender());
  const v = (name, value) => u.fields?.[name] ?? value ?? '';
  const text = (label, name, value, cls) => field({ label, input: textInput({ name, value: v(name, value), max: LIMITS[name] }), error: errFor(u, name), attrs: cls ? { class: cls } : {} });
  const form = h(
    'form',
    {
      id: 'onb-edit',
      class: 'onb-edit',
      novalidate: true,
      onkeydown: keys(() => form.requestSubmit(), cancel),
      onsubmit: async (e) => {
        e.preventDefault();
        if (!checkFields(form)) return;
        const f = new FormData(form);
        const fields = Object.fromEntries(['name', 'bizNo', 'rep', 'bizType', 'bizItem', 'address', 'email'].map((k) => [k, String(f.get(k) ?? '')]));
        fields.bizNo = bizDigits(fields.bizNo);
        u.editing = false;
        u.fields = fields;
        if (!(await reply('edit', { fields }))) {
          u.editing = true;
          act.rerender();
        }
      },
    },
    text('상호', 'name', b.name),
    field({ label: '사업자번호', input: bizNoInput({ name: 'bizNo', required: true, value: v('bizNo', b.bizNo) }), error: errFor(u, 'bizNo') }),
    text('대표자', 'rep', b.rep),
    field({ label: '사업자 이메일', input: emailInput({ name: 'email', value: v('email', b.email) }), error: errFor(u, 'email') }),
    text('업태', 'bizType', b.bizType),
    text('종목', 'bizItem', b.bizItem),
    text('사업장 주소', 'address', b.address, 'is-wide'),
  );
  return {
    left: [title('고칠 곳을', '바꿔 주세요'), cta(h('button', { type: 'submit', form: 'onb-edit', class: 'sx-btn sx-btn-primary', 'data-onb': 'save' }, '저장'), btn('취소', cancel, 'sx-btn-quiet', { 'data-onb': 'cancel-edit' }))],
    right: h('div', { class: 'onb-art is-form' }, h('i', { class: 'onb-glow' }), h('i', { class: 'onb-glow is-b' }), h('div', { class: 'onb-mock is-edit' }, mcard('is-roomy', h('div', { class: 'sx-card-hd' }, ic('biz'), h('span', { class: 'sx-card-title' }, '사업자 정보')), form))),
  };
}
