import { KEYPAD_LABEL_JS, KEYPAD_MARK } from '@sax/vault/keypad';

/**
 * 화면 동작을 받는 리스너와 요소를 가리키는 말(가장 가까운 id 있는 조상과 거기서 내려가는 태그·순번 길).
 * 녹화(실홈택스)와 재생(가짜)이 같은 코드로 받아야 같은 요소로 맞춰진다.
 * Playwright의 trial 클릭은 mousedown 없이 click만 창 캡처 단계에 보이고 페이지 처리기 전에 막히므로 동작으로 치지 않는다.
 * 비밀번호 칸과 화면 키패드 안의 동작은 받지 않는다(누른 키 순서가 곧 비밀번호다). 키패드는 가까운 조상의 보안 키패드 이름표(id·class·name)나,
 * 누른 단추가 키 이름(금고 keypadKeyOf: 한 글자, 「느낌표」 같은 이름 붙은 기호, 「왼쪽 쉬프트」 같은 판 바꾸기)이고 가까운 조상 안에 서로 다른 키가
 * 10개 이상 있으며 그중에 0, 영문자 10개 이상, 또는 키패드에만 있는 이름(keypadOnlyName)이 있는 것으로 안다(쪽 번호·달력에는 한 글자 0도 그런 이름도 없다).
 */
export const ACTION_SOURCE = String.raw`
function __saxActionable(el) {
  return el.closest('a,button,input,select,textarea,label,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=option],[onclick]') || el;
}
const __saxKeypadMark = ${KEYPAD_MARK};
${KEYPAD_LABEL_JS}
function __saxKeyLabel(el) {
  return el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('alt') || (el.tagName === 'INPUT' ? el.value || '' : el.textContent) || '';
}
function __saxSecret(el) {
  for (let c = el, d = 0; c && c.nodeType === 1 && c !== document.body && d < 8; c = c.parentElement, d++) {
    if ((c.getAttribute('type') || '').toLowerCase() === 'password') return true;
    if (__saxKeypadMark.test((c.id || '') + ' ' + (typeof c.className === 'string' ? c.className : '') + ' ' + (c.getAttribute('name') || ''))) return true;
  }
  if (__saxKeypadKeyOf(__saxKeyLabel(el)) === null) return false;
  for (let box = el.parentElement, d = 0; box && box !== document.body && d < 4; box = box.parentElement, d++) {
    const keys = new Set();
    let named = 0;
    for (const k of box.querySelectorAll('a,button,input,img,[aria-label],[role=button],[onclick]')) {
      const label = __saxKeyLabel(k);
      const key = __saxKeypadKeyOf(label);
      if (key === null) continue;
      keys.add(key.toLowerCase());
      if (__saxKeypadOnlyName(label)) named++;
    }
    if (keys.size < 10) continue;
    return keys.has('0') || [...keys].filter((t) => t.length === 1 && t >= 'a' && t <= 'z').length >= 10 || named > 0;
  }
  return false;
}
function __saxAttr(el, name) {
  for (const a of el.attributes) if (a.name === name) return a.nodeValue;
  return null;
}
function __saxAnchor(el) {
  const steps = [];
  let cur = el;
  while (cur && cur.nodeType === 1 && !cur.id) {
    const parent = cur.parentElement;
    if (!parent) break;
    let n = 1;
    for (let s = cur.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === cur.tagName) n++;
    steps.unshift(cur.tagName.toLowerCase() + ':' + n);
    cur = parent;
  }
  const id = cur && cur.nodeType === 1 && cur.id ? cur.id : '';
  const type = (el.getAttribute('type') || '').toLowerCase();
  const role = el.getAttribute('role') || '';
  const label = type === 'password' || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !/^(button|submit|reset|image|radio|checkbox)$/.test(type))
    ? ''
    : (el.getAttribute('title') || el.getAttribute('aria-label') || (el.tagName === 'INPUT' ? __saxAttr(el, 'value') : el.textContent) || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  return { id, path: steps.join('/'), tag: el.tagName.toLowerCase(), type, role, label };
}
function __saxListen(push) {
  let down = false;
  const on = (kind, e) => {
    const t = e.target;
    if (!t || t.nodeType !== 1) return;
    if (kind === 'click') {
      if (e.isTrusted && e.detail > 0 && !down) return;
      down = false;
    }
    const el = kind === 'click' ? __saxActionable(t) : t;
    if (__saxSecret(el)) return;
    push(Object.assign({ k: kind, at: Date.now(), trusted: e.isTrusted }, __saxAnchor(el)));
  };
  addEventListener('mousedown', (e) => { if (e.isTrusted) down = true; }, true);
  addEventListener('click', (e) => on('click', e), true);
  addEventListener('input', (e) => on('input', e), true);
  addEventListener('change', (e) => on('change', e), true);
  addEventListener('submit', (e) => on('submit', e), true);
  addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape' || e.key === 'Tab') on('key:' + e.key, e); }, true);
}`;

/**
 * 녹화 중인 홈택스 페이지에 엔진이 문서마다 거는 스크립트(새 문서마다 도는 훅으로 두면 금고가 그 탭을 정부24에서 떼어 낸다, ADR-078). 사람·엔진이 쓰는 칸은 어디를 건드렸는지만 남기고 값은 읽지 않는다.
 * 값은 홈택스가 채워 보여 주는 칸(readonly·disabled)만, 비밀번호·비밀 이름 칸은 빼고 남긴다.
 * 비밀번호 칸 이벤트는 남기지 않는다. DOM이 바뀌면 dirty만 세우고, 직렬화는 동작이 일어날 때(그 동작 직전 화면)와 엔진이 drain으로
 * 부를 때 한다. 동작 직전 화면을 그 자리에서 남기므로, 두 drain 사이에 지나간 화면도 그 화면에서 한 동작 앞에 남는다.
 * 문서가 바뀌기 직전 동작(제출 단추 등)과 그 앞 화면은 drain 전에 문서가 사라지므로 탭의 sessionStorage에 넘겨 다음 문서가 이어 받는다.
 * 새 창은 연 탭의 sessionStorage를 복사해 태어나므로, 열쇠에 탭 이름을 넣어 자기 탭이 넘긴 것만 받는다.
 */
export const pageRecorder = (tab: string): string => String.raw`(() => {
  const K = Symbol.for('sax.rec');
  if (window[K]) return window[K].start();
  ${ACTION_SOURCE}
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'LINK', 'META', 'TEMPLATE', 'BASE', 'OBJECT', 'EMBED']);
  const KEEP = /^(id|class|role|aria-[a-z-]+|type|name|title|alt|for|tabindex|disabled|readonly|hidden|placeholder|maxlength|colspan|rowspan|scope|lang|href|src|target|action|method|multiple|size|open|label|accesskey|contenteditable|dir)$/;
  const BUTTONISH = /^(button|submit|reset|image|radio|checkbox)$/;
  const SECRETISH = /pw|pass|pin|secur|card|cert|transkey|keypad|otp|rrn|jumin/i;
  const st = { q: [], dirty: true, on: true, tab: ${JSON.stringify(tab)} };
  window[K] = st;
  const snapNow = (at) => {
    if (mo.takeRecords().length) st.dirty = true;
    if (!st.dirty || !document.documentElement) return null;
    st.dirty = false;
    return { k: 'snap', at, snap: ser(document.documentElement, 'v'), url: location.href, title: document.title };
  };
  __saxListen((a) => {
    if (!st.on) return;
    const s = snapNow(a.at);
    if (s) st.q.push(s);
    st.q.push(a);
  });
  const SK = () => 'sax.rec.q.' + st.tab;
  try {
    const kept = sessionStorage.getItem(SK());
    if (kept) {
      sessionStorage.removeItem(SK());
      st.q.unshift(...JSON.parse(kept));
    }
  } catch (e) {}
  addEventListener('pagehide', () => { try { if (st.q.length) sessionStorage.setItem(SK(), JSON.stringify(st.q.splice(0))); } catch (e) {} }, true);
  const mo = new MutationObserver(() => { st.dirty = true; });
  mo.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  const ser = (n, pvis) => {
    if (n.nodeType === 3) {
      const t = n.nodeValue;
      return t && t.trim() ? t : t ? ' ' : null;
    }
    if (n.nodeType !== 1 || SKIP.has(n.tagName)) return null;
    const el = n;
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    const a = {};
    const secret = tag === 'input' && type === 'password';
    const keepValue = (tag === 'input' && BUTTONISH.test(type)) || tag === 'option' || tag === 'button';
    for (const at of el.attributes) {
      const k = at.name;
      if (secret && k !== 'id' && k !== 'type' && k !== 'name' && k !== 'class') continue;
      if (KEEP.test(k) || (k === 'value' && keepValue)) a[k] = at.nodeValue;
      else if (k === 'onclick') a[k] = '';
    }
    if (tag === 'input' && !BUTTONISH.test(type) && type !== 'hidden' && !secret && (el.readOnly || el.disabled) && !SECRETISH.test((el.id || '') + ' ' + (el.getAttribute('name') || ''))) a.value = el.value;
    if (tag === 'input' && (type === 'radio' || type === 'checkbox')) { if (el.checked) a.checked = ''; else delete a.checked; }
    if (tag === 'option') { if (el.selected) a.selected = ''; else delete a.selected; }
    if ((tag === 'input' || tag === 'select' || tag === 'button' || tag === 'textarea') && el.disabled) a.disabled = '';
    const cs = getComputedStyle(el);
    const vis = cs.visibility === 'visible' ? 'v' : 'h';
    const flags = (cs.display === 'none' ? 'n' : '') + (vis !== pvis ? vis : '');
    const out = [tag, Object.keys(a).length ? a : 0, flags];
    if (tag === 'iframe') {
      let d = null;
      try { d = el.contentDocument && el.contentDocument.documentElement ? ser(el.contentDocument.documentElement, 'v') : null; } catch (e) { d = null; }
      if (d) out.push({ d });
      return out;
    }
    for (const c of el.childNodes) {
      const x = ser(c, vis);
      if (x !== null) out.push(x);
    }
    return out;
  };
  st.drain = (tab) => {
    st.tab = tab;
    const q = st.q.splice(0);
    const s = snapNow(Date.now());
    if (s) q.push(s);
    return { q };
  };
  st.stop = () => {
    st.on = false;
    st.q.length = 0;
    try { sessionStorage.removeItem(SK()); } catch (e) {}
  };
  st.start = () => {
    if (st.on) return;
    st.on = true;
    st.dirty = true;
  };
})()`;

/**
 * 엔진이 주기적으로 부르는 식. 스크립트가 없거나 멈춘 문서(붙기 전에 열렸거나 앞 녹화가 끝난 문서)면 'missing'이고,
 * 엔진이 pageRecorder를 건 뒤(멈춘 것은 다시 켠 뒤) 다시 부른다.
 */
export const drainExpr = (tab: string): string => `(() => { const s = window[Symbol.for('sax.rec')]; return s && s.on ? s.drain(${JSON.stringify(tab)}) : 'missing'; })()`;

/** 녹화가 끝날 때 문서마다 부른다. 녹화 사이(미리 로그인, 사장님 손)의 동작이 쌓였다가 다음 녹화에 섞이지 않게 받기를 멈추고 쌓인 것을 버린다. */
export const STOP_EXPR = `(() => { const s = window[Symbol.for('sax.rec')]; if (s) s.stop(); })()`;
