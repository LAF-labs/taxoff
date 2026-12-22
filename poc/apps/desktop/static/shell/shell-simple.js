import { digitsOnly, selectArrow } from './fields.js';
import { btn, h } from './shell-views.js';
import { actions, pickModal } from './shell-ui.js';

export const SIMPLE_APPS = [
  ['kakao', '카카오톡'],
  ['naver', '네이버'],
  ['toss', '토스'],
  ['pass', 'PASS 앱'],
  ['kb', 'KB국민은행 앱'],
  ['shinhan', '신한 앱'],
  ['woori', '우리은행 앱'],
  ['hana', '하나은행 앱'],
  ['nh', 'NH 앱'],
  ['ibk', 'IBK 앱'],
  ['kakaobank', '카카오뱅크'],
  ['samsung', '삼성패스'],
  ['banksalad', '뱅크샐러드'],
];
const SIMPLE_CARRIERS = [
  ['S', 'SKT'],
  ['K', 'KT'],
  ['L', 'LG U+'],
  ['SA', 'SKT 알뜰폰'],
  ['KA', 'KT 알뜰폰'],
  ['LA', 'LG U+ 알뜰폰'],
];
export const SIMPLE_ERR = {
  'simple.name': '이름을 다시 확인해 주세요.',
  'simple.birth': '생년월일 8자리를 넣어 주세요.',
  'simple.phone': '휴대폰 번호를 다시 확인해 주세요.',
  'simple.carrier': '통신사를 골라 주세요.',
  throttled: '잠시 뒤에 다시 눌러 주세요.',
};
export const simpleApp = (provider) => SIMPLE_APPS.find(([v]) => v === provider)?.[1] ?? '인증 앱';

export const simpleDraft = () => ({ provider: 'kakao', name: '', birth: '', phone: '', carrier: 'S' });
export const simpleIdentity = (d) => ({ provider: d.provider, name: d.name.trim(), birth: digitsOnly(d.birth), phone: digitsOnly(d.phone), ...(d.provider === 'pass' ? { carrier: d.carrier } : {}) });

export function simpleForm({ id, attrs, draft: d, busy, onRequest, onCancel, rerender }) {
  const box = (label, input) => h('label', { class: 'modal-field' }, h('span', { class: 'sx-meta' }, label), h('span', { class: 'pw-box' }, input, input.tagName === 'SELECT' ? selectArrow() : null));
  const text = (k, label, placeholder, max, more = {}) => {
    const input = h('input', { type: 'text', class: 'modal-input', autocomplete: 'off', spellcheck: 'false', maxlength: max, placeholder, 'data-auth': k, ...more });
    input.value = d[k];
    input.addEventListener('input', () => (d[k] = input.value));
    input.addEventListener('keydown', (e) => e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && onRequest());
    return box(label, input);
  };
  const pick = (k, options, label) => {
    const sel = h('select', { class: 'modal-input', 'data-auth': k }, ...options.map(([v, t]) => h('option', { value: v, selected: v === d[k] ? true : null }, t)));
    sel.addEventListener('change', () => {
      d[k] = sel.value;
      rerender();
    });
    return box(label, sel);
  };
  return pickModal(
    { id, title: '간편인증에 쓸 정보를 넣어 주세요', attrs: { tabindex: null, ...attrs } },
    h(
      'div',
      { class: 'modal-fields' },
      pick('provider', SIMPLE_APPS, '인증 앱'),
      d.provider === 'pass' ? pick('carrier', SIMPLE_CARRIERS, '통신사') : null,
      text('name', '이름', '홍길동', 20, d.name ? {} : { 'data-focus': '' }),
      text('birth', '생년월일', '19800101', 8, { inputmode: 'numeric' }),
      text('phone', '휴대폰 번호', '01012345678', 13, { inputmode: 'numeric' }),
    ),
    actions(btn('인증 요청', onRequest, 'sx-btn-primary sx-btn-lg', { 'data-act': `${id}-request`, disabled: busy ? true : null }), btn('취소', onCancel, 'sx-btn-lg', { 'data-act': `${id}-cancel` })),
  );
}
