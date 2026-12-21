/**
 * 은행 화면 키패드(TransKey 등). 비밀번호 칸이 읽기 전용이고 화면 키패드의 단추만 글자를 받는다.
 * 키패드 단추는 접근성 이름(aria-label)으로 글자를 밝힌다(2026-12-21 실화면. 신한 TransKey: "1", "q", "빈칸", "왼쪽 쉬프트", "세미콜론".
 * 우리 기업 nProtect: "소문자 q", "대문자 Q", "공백", "특수문자"·"소문자" 판 바꾸기, "느낌표"처럼 이름 붙은 기호, "확인".
 * nProtect 키패드 id는 칸 id 또는 name을 따른다: 로그인 비밀번호 #loginUserPwd(name userPwd)는 nppfs-keypad-userPwd).
 * 단추 자리는 접속마다 섞이므로 매번 이름으로 찾는다.
 */
export const KEY_NAMES: Readonly<Record<string, string>> = {
  어금기호: '`',
  빼기: '-',
  등호: '=',
  원기호: '\\',
  왼쪽대괄호: '[',
  오른쪽대괄호: ']',
  세미콜론: ';',
  작은따옴표: "'",
  쉼표: ',',
  마침표: '.',
  슬래시: '/',
  공백: ' ',
  느낌표: '!',
  골뱅이: '@',
  우물표시: '#',
  달러표시: '$',
  퍼센트: '%',
  윗꺽쇠: '^',
  앰퍼센드: '&',
  별표: '*',
  소괄호열기: '(',
  소괄호닫기: ')',
  빼기표시: '-',
  밑줄: '_',
  같음표: '=',
  더하기표시: '+',
  역슬래시: '\\',
  수직바: '|',
  중괄호열기: '{',
  중괄호닫기: '}',
  대괄호열기: '[',
  대괄호닫기: ']',
  반쌍점: ';',
  쌍점: ':',
  큰따옴표: '"',
  거듭인용표열기: '<',
  거듭인용표닫기: '>',
  물결표시: '~',
  강세표: '`',
  빗금: '/',
  물음표: '?',
};

export interface KeypadKey {
  label: string;
  x: number;
  y: number;
}

/** 칸 객체(this)에서 키패드 단추 목록을 읽는다. 좌표는 최상위 창 기준 CSS 픽셀. 키패드가 안 보이면 []. */
export const KEYPAD_KEYS_FN = `function () {
  const visible = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  const doc = this.ownerDocument;
  const own = (this.id && (doc.getElementById(this.id + '_layout') || doc.getElementById('nppfs-keypad-' + this.id))) || (this.name && doc.getElementById('nppfs-keypad-' + this.name)) || null;
  const roots = own && visible(own) ? [own] : [...doc.querySelectorAll('div')].filter((d) => visible(d) && d.querySelectorAll('[aria-label]').length >= 10 && d.querySelectorAll('div').length < 400);
  const root = roots.sort((a, b) => a.querySelectorAll('[aria-label]').length - b.querySelectorAll('[aria-label]').length)[0];
  if (!root) return [];
  root.scrollIntoView({ block: 'nearest' });
  let dx = 0, dy = 0, w = doc.defaultView;
  while (w && w.frameElement) { const r = w.frameElement.getBoundingClientRect(); dx += r.left; dy += r.top; w = w.parent; }
  return [...root.querySelectorAll('[aria-label]')].filter(visible).map((e) => { const r = e.getBoundingClientRect(); return { label: String(e.getAttribute('aria-label')).trim(), x: dx + r.left + r.width / 2, y: dy + r.top + r.height / 2 }; });
}`;

const LAYER = /^(?:(?:왼쪽|오른쪽) )?(?:쉬프트|shift)$|^(?:특수문자|소문자|대문자|기호|영문)$/i;
const DONE = [/^(?:확인|입력완료)$/, /키보드 닫기/];
const CASED = /^(?:소문자|대문자) (\S)$/;

export function keyChar(label: string): string | null {
  if ([...label].length === 1) return label;
  return CASED.exec(label)?.[1] ?? KEY_NAMES[label] ?? null;
}

export function findKey(keys: readonly KeypadKey[], ch: string): KeypadKey | null {
  return keys.find((k) => keyChar(k.label) === ch) ?? null;
}

/** 다른 판(대문자, 기호)으로 바꾸는 단추. 쉬프트를 먼저 본다 */
export const layerKeys = (keys: readonly KeypadKey[]): KeypadKey[] => keys.filter((k) => LAYER.test(k.label)).sort((a, b) => Number(/쉬프트|shift/i.test(b.label)) - Number(/쉬프트|shift/i.test(a.label)));

export function findClose(keys: readonly KeypadKey[]): KeypadKey | null {
  for (const re of DONE) {
    const k = keys.find((x) => re.test(x.label));
    if (k) return k;
  }
  return null;
}

export const layoutSig = (keys: readonly KeypadKey[]): string => keys.map((k) => k.label).join('\u0001');
