import { KEYPAD_READ_MAX_WORDS } from '../protocol.ts';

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

/**
 * 칸 객체(this)에서 키패드 단추 목록을 읽는다. 좌표는 최상위 창 기준 CSS 픽셀. 키패드가 안 보이면 [].
 * 칸에 딸린 키패드(id_layout, nppfs-keypad-id|name)가 있으면 그것만 본다: 닫혀 있으면 []이고 부르는 쪽이 칸을 눌러 연다.
 * 그런 키패드가 없을 때만 보이는 단추가 10개 넘는 가장 작은 div를 찾는다(우리 기업 12-22: 닫힌 키패드 대신 팝업 전체를 집어 숫자 단추를 못 찾았다).
 */
export const KEYPAD_KEYS_FN = `function () {
  const visible = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  const doc = this.ownerDocument;
  const own = (this.id && (doc.getElementById(this.id + '_layout') || doc.getElementById('nppfs-keypad-' + this.id))) || (this.name && doc.getElementById('nppfs-keypad-' + this.name)) || null;
  if (own && !visible(own)) return [];
  const shown = (d) => [...d.querySelectorAll('[aria-label]')].filter(visible).length;
  const roots = own ? [own] : [...doc.querySelectorAll('div')].filter((d) => visible(d) && d.querySelectorAll('div').length < 400 && shown(d) >= 10);
  const root = roots.sort((a, b) => shown(a) - shown(b))[0];
  if (!root) return [];
  root.scrollIntoView({ block: 'nearest' });
  let dx = 0, dy = 0, w = doc.defaultView;
  while (w && w.frameElement) { const r = w.frameElement.getBoundingClientRect(); dx += r.left; dy += r.top; w = w.parent; }
  return [...root.querySelectorAll('[aria-label]')].filter(visible).map((e) => { const r = e.getBoundingClientRect(); return { label: String(e.getAttribute('aria-label')).trim(), x: dx + r.left + r.width / 2, y: dy + r.top + r.height / 2 }; });
}`;

const LAYER = /^(?:(?:왼쪽|오른쪽) )?(?:쉬프트|shift)$|^(?:특수문자|소문자|대문자|기호|영문)$/i;
const DONE = [/^(?:확인|입력완료|완료)$/, /키보드 닫기/];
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

/** 그림 키패드의 자리. x·y는 최상위 창 화면 기준, px·py는 문서 기준(화면 찍기 자리), 모두 CSS 픽셀. sig는 그림 주소와 자리(같은 주소로 새로 섞은 판도 같으니 다시 읽을지는 찍은 화소로 정한다) */
export interface KeypadImage {
  x: number;
  y: number;
  px: number;
  py: number;
  w: number;
  h: number;
  sig: string;
}

/**
 * 단추 이름이 없는 그림 키패드(2026-12-21 실화면: 하나·농협 빠른조회 TransKey는 Tk_<칸>_layoutSingle 안 그림 한 장,
 * 국민 nProtect는 그림 + 이름 없는 map 영역). 칸 객체(this)에서 그 그림 자리를 찾는다. 안 보이면 null.
 */
export const KEYPAD_IMAGE_FN = `function () {
  const shown = (e) => { const r = e.getBoundingClientRect(); return (e.tagName !== 'IMG' || (e.complete && e.naturalWidth > 1)) && r.width >= 40 && r.height >= 20 && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none'; };
  const area = (e) => { const r = e.getBoundingClientRect(); return r.width * r.height; };
  const doc = this.ownerDocument;
  const names = [this.id, this.name].filter(Boolean);
  const ids = names.flatMap((n) => ['Tk_' + n + '_layoutSingle', 'Tk_' + n + '_layout', n + '_layout', 'nppfs-keypad-' + n]);
  let el = null;
  for (const id of ids) {
    const root = doc.getElementById(id);
    if (!root) continue;
    const img = [...root.querySelectorAll('img')].filter(shown).sort((a, b) => area(b) - area(a))[0];
    if (img) { el = img; break; }
    if (shown(root) && getComputedStyle(root).backgroundImage !== 'none') { el = root; break; }
  }
  if (!el) {
    const mapped = (i) => { const m = i.useMap && doc.querySelector('map[name="' + i.useMap.replace(/^#/, '') + '"]'); return m ? m.querySelectorAll('area').length : 0; };
    el = [...doc.querySelectorAll('img[usemap]')].filter((i) => shown(i) && mapped(i) >= 10).sort((a, b) => area(b) - area(a))[0] || null;
  }
  if (!el) return null;
  el.scrollIntoView({ block: 'nearest' });
  let dx = 0, dy = 0, w = doc.defaultView;
  while (w && w.frameElement) { const f = w.frameElement.getBoundingClientRect(); dx += f.left; dy += f.top; w = w.parent; }
  const r = el.getBoundingClientRect();
  const src = el.tagName === 'IMG' ? el.currentSrc || el.src : getComputedStyle(el).backgroundImage;
  const x = dx + r.left, y = dy + r.top;
  return { x, y, px: x + w.scrollX, py: y + w.scrollY, w: r.width, h: r.height, sig: src.length + ':' + src.slice(-80) + '@' + Math.round(x) + ',' + Math.round(y) + ',' + Math.round(r.width) + 'x' + Math.round(r.height) };
}`;

/** 그림에서 읽은 낱말. 자리는 그림 크기에 대한 0~1 비율 */
export interface KeypadWord {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const unit = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;

/** main이 보낸 keypad.words 낱말을 검사한다(모양이 틀린 낱말은 버린다) */
export function keypadWords(raw: readonly unknown[]): KeypadWord[] {
  const out: KeypadWord[] = [];
  for (const v of raw.slice(0, KEYPAD_READ_MAX_WORDS)) {
    if (!v || typeof v !== 'object') continue;
    const { text, x, y, w, h } = v as Record<string, unknown>;
    if (typeof text !== 'string' || text.length > 40 || !unit(x) || !unit(y) || !unit(w) || !unit(h)) continue;
    out.push({ text, x, y, w, h });
  }
  return out;
}

const DIGITS = /^[0-9]+$/;
const IMAGE_DONE = /^(?:확인|입력완료|완료)$/;

/**
 * 그림 키패드에서 읽은 낱말 → 단추. 숫자판만 쓴다: 0~9가 한 번씩 다 읽혀야 단추를 내고, 아니면 [].
 * 한 숫자라도 잘못 읽고 누르면 은행은 틀린 비밀번호로 세고(몇 번이면 잠근다) 금고는 맞는 비밀번호를 지운다.
 * 붙어 읽힌 숫자("123")는 상자 폭을 글자 수로 나눈다(키패드 단추는 폭이 같다).
 */
export function imageKeys(words: readonly KeypadWord[], img: Pick<KeypadImage, 'x' | 'y' | 'w' | 'h'>): KeypadKey[] {
  const at = (fx: number, fy: number) => ({ x: img.x + fx * img.w, y: img.y + fy * img.h });
  const digits: KeypadKey[] = [];
  const done: KeypadKey[] = [];
  for (const wd of words) {
    const text = wd.text.replace(/\s+/g, '');
    if (DIGITS.test(text)) {
      const n = text.length;
      for (let i = 0; i < n; i++) digits.push({ label: text[i]!, ...at(wd.x + (wd.w * (i + 0.5)) / n, wd.y + wd.h / 2) });
    } else if (IMAGE_DONE.test(text)) done.push({ label: text, ...at(wd.x + wd.w / 2, wd.y + wd.h / 2) });
  }
  const labels = new Set(digits.map((k) => k.label));
  const everyDigitOnce = digits.length === 10 && labels.size === 10;
  return everyDigitOnce ? [...digits, ...done] : [];
}
