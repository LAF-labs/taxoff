import { digitsOnly as digits } from './fields.js';
import { h, icon } from './shell-views.js';

const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
export const firstSound = (s) => {
  const c = s.charCodeAt(0) - 0xac00;
  return c >= 0 && c < 11172 ? CHO[Math.floor(c / 588)] : (s[0] ?? '').toUpperCase();
};

const VOWEL_KEYS = { ᅪ: 'ᅩᅡ', ᅫ: 'ᅩᅢ', ᅬ: 'ᅩᅵ', ᅯ: 'ᅮᅥ', ᅰ: 'ᅮᅦ', ᅱ: 'ᅮᅵ', ᅴ: 'ᅳᅵ' };
const FINAL_KEYS = 'ㄱ ㄲ ㄱㅅ ㄴ ㄴㅈ ㄴㅎ ㄷ ㄹ ㄹㄱ ㄹㅁ ㄹㅂ ㄹㅅ ㄹㅌ ㄹㅍ ㄹㅎ ㅁ ㅂ ㅂㅅ ㅅ ㅆ ㅇ ㅈ ㅊ ㅋ ㅌ ㅍ ㅎ'.split(' ').map((k) => k.normalize('NFKD'));
/** 두벌식으로 친 순서. 조합 중인 끝 글자('온겨', '온겲')도 이어질 이름('온결', '온결미디어')의 앞부분이 된다 */
const typedKeys = (s) => s.normalize('NFKD').replace(/[\u1161-\u1175\u11a8-\u11c2]/g, (c) => (c < '\u11a8' ? (VOWEL_KEYS[c] ?? c) : FINAL_KEYS[c.charCodeAt(0) - 0x11a8]));

export function findIn(list, q, words) {
  const t = q.trim().toLowerCase();
  if (!t) return list;
  const hits = (key) => list.filter((x) => words(x).some((w) => w && key(w.toLowerCase()).includes(key(t))));
  const same = hits((w) => w);
  return same.length ? same : hits(typedKeys);
}

export function findCps(cps, q) {
  const d = digits(q);
  const byNumber = d.length >= 3 ? cps.filter((c) => digits(c.bizNo).includes(d) || digits(c.phone).includes(d)) : [];
  const byName = new Set([...findIn(cps, q, (c) => [c.name, c.rep]), ...byNumber]);
  return cps.filter((c) => byName.has(c));
}

const CP_STATE = { '01': ['계속사업자', ''], '02': ['휴업', 'is-attention'], '03': ['폐업', 'is-attention'], unregistered: ['없는 번호', 'is-attention'] };
export function cpState(status) {
  const m = /(0[123]|unregistered)$/.exec(status ?? '');
  return m ? CP_STATE[m[1]] : ['확인 전', ''];
}

export function findBox({ value, placeholder, label, onInput, field }) {
  return h('label', { class: 'ls-find' }, icon('search'), h('input', { type: 'search', placeholder, 'aria-label': label, value, 'data-field': field, oninput: (e) => onInput(e.target.value) }));
}

export function sortMenu({ value, options, open, onToggle, onPick, name }) {
  const cur = options.find(([k]) => k === value) ?? options[0];
  return h(
    'div',
    { class: 'ls-pop', 'data-pop': name },
    h('button', { type: 'button', class: 'ls-sort', 'aria-haspopup': 'menu', 'aria-expanded': String(open), 'data-act': `${name}-open`, onclick: onToggle }, cur[1], icon('chevron')),
    open
      ? h(
          'div',
          { class: 'menu is-right', role: 'menu', 'aria-label': '정렬' },
          ...options.map(([k, label]) =>
            h('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(k === value), class: 'menu-item', 'data-sort': k, onclick: () => onPick(k) }, h('span', { class: 'menu-check' }, k === value ? icon('check') : null), h('span', {}, label)),
          ),
        )
      : null,
  );
}

export function chipRow(items, on, onPick, label) {
  return h(
    'div',
    { class: 'ls-chips', role: 'group', 'aria-label': label },
    ...items.map(([k, text, n, cls]) => h('button', { type: 'button', class: [k === on ? 'is-on' : null, cls].filter(Boolean).join(' ') || null, 'aria-pressed': String(k === on), 'data-chip': k, onclick: () => onPick(k) }, text, h('span', {}, ` ${n}`))),
  );
}

const ISSUERS = [
  [/지방세/, '위택스'],
  [/중소기업확인서|소상공인확인서/, '중소벤처24'],
  [/주민등록|가족관계|건강보험/, '정부24'],
  [/등기사항|법인인감/, '인터넷등기소'],
];
const KNOWN_CERT = /증명|확인서|등본|초본|원부/;
const LOGO = { 홈택스: 'issuer-hometax.svg', 정부24: 'issuer-hometax.svg', 위택스: 'issuer-wetax.png' };

export function docIssuer(d) {
  if (d.portal) return d.portal;
  const named = ISSUERS.find(([re]) => re.test(d.docName ?? d.name))?.[1];
  return named ?? (KNOWN_CERT.test(d.docName ?? d.name) ? '홈택스' : null);
}

export function docMark(kind, issuer) {
  if (kind === 'tax') return h('span', { class: 'ls-mark is-icon', 'aria-hidden': 'true' }, icon('receipt'));
  if (!issuer) return h('span', { class: 'ls-mark is-icon', 'aria-hidden': 'true' }, icon('contract'));
  const logo = LOGO[issuer];
  return h('span', { class: 'ls-mark', 'aria-hidden': 'true' }, logo ? h('img', { src: logo, alt: '' }) : h('b', {}, issuer.slice(0, 3)));
}
