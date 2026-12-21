/**
 * 은행 화면 키패드(TransKey 등). 비밀번호 칸이 읽기 전용이고 화면 키패드의 단추만 글자를 받는다.
 * 키패드 단추는 접근성 이름(aria-label)으로 글자를 밝힌다(신한 2026-12-21 실화면: "1", "q", "빈칸", "왼쪽 쉬프트", "세미콜론").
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
  const own = this.id ? doc.getElementById(this.id + '_layout') : null;
  const roots = own && visible(own) ? [own] : [...doc.querySelectorAll('div')].filter((d) => visible(d) && d.querySelectorAll('[aria-label]').length >= 10 && d.querySelectorAll('div').length < 400);
  const root = roots.sort((a, b) => a.querySelectorAll('[aria-label]').length - b.querySelectorAll('[aria-label]').length)[0];
  if (!root) return [];
  root.scrollIntoView({ block: 'nearest' });
  let dx = 0, dy = 0, w = doc.defaultView;
  while (w && w.frameElement) { const r = w.frameElement.getBoundingClientRect(); dx += r.left; dy += r.top; w = w.parent; }
  return [...root.querySelectorAll('[aria-label]')].filter(visible).map((e) => { const r = e.getBoundingClientRect(); return { label: String(e.getAttribute('aria-label')).trim(), x: dx + r.left + r.width / 2, y: dy + r.top + r.height / 2 }; });
}`;

const SHIFT = /쉬프트|shift/i;
const CLOSE = /키보드 닫기/;

export function keyChar(label: string): string | null {
  if ([...label].length === 1) return label;
  return KEY_NAMES[label] ?? null;
}

export function findKey(keys: readonly KeypadKey[], ch: string): KeypadKey | null {
  return keys.find((k) => keyChar(k.label) === ch) ?? null;
}

export const findShift = (keys: readonly KeypadKey[]): KeypadKey | null => keys.find((k) => SHIFT.test(k.label)) ?? null;
export const findClose = (keys: readonly KeypadKey[]): KeypadKey | null => keys.find((k) => CLOSE.test(k.label)) ?? null;
