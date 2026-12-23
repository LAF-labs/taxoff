import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { ACTION_SOURCE, expand, scrubUrl, type Anchor, type DomChild, type DomNode, type RecEvent, type Recording } from '@sax/engine/record';

type Act = Extract<RecEvent, { k: 'act' }>;
type Item =
  | { t: number; k: 'state'; root: string; title: string; url: string }
  | { t: number; k: 'act'; act: Act; used: boolean }
  | { t: number; k: 'nav'; url: string; engine: boolean }
  | { t: number; k: 'dialog'; type: string; msg: string }
  | { t: number; k: 'open'; child: string; engine: boolean }
  /** 엔진의 goto가 끝난 때. 재생 서버는 이때까지 화면의 load를 붙잡는다. 녹화는 화면을 조금 늦게 남기므로 바로 다음 화면까지 보인 뒤로 친다. */
  | { t: number; k: 'loaded' };

interface ReplayPage {
  id: string;
  opener: string | null;
  items: Item[];
  cursor: number;
  /** 지금 열린 주소(pathKey). */
  at: string;
  claimed: boolean;
  /** 엔진이 연 조회 창. 조회 방법과 횟수는 엔진 판마다 다르므로 창 수와 창 안에서 누른 것은 견주지 않는다. */
  lookup: boolean;
}

type BatchItem = { dt: number } & ({ k: 'state'; node: DomNode; title: string } | { k: 'nav'; url: string } | { k: 'dialog'; type: string; msg: string } | { k: 'open'; url: string } | { k: 'loaded' });

export interface Replay {
  origin: string;
  violations: string[];
  /** 녹화에서 눌린 단추·링크 중 재생 실행이 끝까지 누르지 않은 것(엔진이 연 조회 창은 빼고). */
  unreached(): string[];
  /** 녹화에서 열린 창 중 재생 실행에서 열리지 않은 것(원본 뷰어가 안 열리면 PDF도 없다. 엔진이 연 조회 창은 뺀다). */
  unopened(): string[];
  close(): Promise<void>;
}

const pathKey = (u: string): string => {
  try {
    const url = new URL(scrubUrl(u), 'https://rel.invalid');
    const q = [...url.searchParams].map(([k, v]) => `${k}=${v}`).sort().join('&');
    return `${url.pathname}${q ? `?${q}` : ''}`;
  } catch {
    return u;
  }
};

const FIELD_INPUT = /^(text|search|tel|email|number|date|radio|checkbox|password|url|month|week|time|datetime-local|)$/;

/** 칸 동작(값 넣기·고르기)과 단추 동작을 나눈다. 단추 동작만 순서를 엄격히 본다. */
export function isFieldAct(a: Pick<Act, 'a' | 'tag' | 'type'>): boolean {
  if (a.a === 'input' || a.a === 'change' || a.a === 'key:Tab' || a.a === 'submit') return true;
  if (a.a !== 'click') return false;
  return a.tag === 'select' || a.tag === 'option' || a.tag === 'label' || a.tag === 'textarea' || (a.tag === 'input' && FIELD_INPUT.test(a.type));
}

const sameAnchor = (x: Anchor & { a: string }, y: Anchor & { a: string }) =>
  x.a === y.a && x.tag === y.tag && x.type === y.type && x.id === y.id && x.path === y.path && (x.id !== '' || x.label === y.label);

const describe = (a: Anchor & { a: string }) => `${a.a} ${a.tag}${a.type ? `[${a.type}]` : ''}#${a.id || '-'}${a.path ? `/${a.path}` : ''}${a.label ? ` 「${a.label}」` : ''}`;

/** 실행 중이던 스텝 종류(녹화의 step 사건)로 이동·창 열기를 엔진이 했는지 페이지가 했는지 가른다. 단추를 누른 스텝이 끝난 뒤에 열리는 창도 있어 누른 때는 보지 않는다. */
function stepAt(steps: Array<{ t: number; type: string; open: boolean }>, t: number): { t: number; type: string } | null {
  let cur: { t: number; type: string } | null = null;
  for (const s of steps) {
    if (s.t > t) break;
    cur = s.open ? s : null;
  }
  return cur;
}

/** 엔진이 조회 창만 보고 실행 탭은 누르지 않는 스텝. submit은 단추를 누르기 전까지만 그렇다(신청 직전 목록 읽기). */
const looking = (s: { type: string } | null): boolean => s !== null && (s.type === 'prior' || s.type === 'gate' || s.type === 'verify');

/** 엔진이 누르지 않은 클릭은 뺀다: 페이지 스크립트가 낸 클릭(trusted 아님)과, 조회 창만 보는 스텝에 사람이 실행 탭을 누른 것. */
function timeline(rec: Recording, from: number): Map<string, ReplayPage> {
  const events = [...rec.events].sort((a, b) => ('t' in a ? a.t : 0) - ('t' in b ? b.t : 0));
  const steps: Array<{ t: number; type: string; open: boolean }> = [];
  for (const e of events) if (e.k === 'step') steps.push({ t: e.t, type: e.type, open: e.name === 'step.started' });
  const pages = new Map<string, ReplayPage>();
  for (const e of events) {
    if (e.k === 'page') pages.set(e.p, { id: e.p, opener: e.opener, items: [], cursor: 0, at: '', claimed: false, lookup: false });
  }
  const main = [...pages.values()].find((p) => p.opener === null);
  for (const e of events) {
    if (!('p' in e) || !('t' in e)) continue;
    const pg = pages.get(e.p);
    if (!pg) continue;
    if (e.k === 'snap') pg.items.push({ t: e.t, k: 'state', root: e.root, title: e.title, url: e.url });
    else if (e.k === 'act') {
      if (e.a === 'click' && (!e.trusted || (pg.opener === null && looking(stepAt(steps, e.t))))) continue;
      pg.items.push({ t: e.t, k: 'act', act: e, used: false });
    } else if (e.k === 'nav') {
      const s = stepAt(steps, e.t);
      const again = pg.items.some((i) => i.k === 'nav' && s !== null && i.t >= s.t);
      pg.items.push({ t: e.t, k: 'nav', url: e.url, engine: !again && s !== null && (s.type === 'goto' || s.type === 'checkpoint') });
    } else if (e.k === 'dialog') pg.items.push({ t: e.t, k: 'dialog', type: e.type, msg: e.msg });
    else if (e.k === 'page' && e.opener) {
      const opener = pages.get(e.opener);
      const s = stepAt(steps, e.t);
      const engine = looking(s) || (s?.type === 'submit' && !opener?.items.some((i) => i.k === 'act' && i.t >= s.t && !isFieldAct(i.act)));
      pages.get(e.p)!.lookup = engine;
      opener?.items.push({ t: e.t, k: 'open', child: e.p, engine });
    }
  }
  for (const pg of pages.values()) pg.items = pg.items.filter((i) => i.t >= from).sort((a, b) => a.t - b.t);
  for (const e of events) {
    if (!main || e.k !== 'step' || e.name !== 'step.finished' || e.type !== 'goto' || e.t < from) continue;
    const next = main.items.findIndex((i) => i.t >= e.t);
    const at = next < 0 ? main.items.length : main.items[next]!.k === 'state' ? next + 1 : next;
    main.items.splice(at, 0, { t: main.items[at - 1]?.t ?? e.t, k: 'loaded' });
  }
  return pages;
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ESC[c]!);
const VOID = new Set(['area', 'br', 'col', 'embed', 'hr', 'img', 'input', 'source', 'track', 'wbr']);
const DROP_ATTR = new Set(['src', 'srcset', 'action']);

function styleOf(flags: string): string {
  return `${flags.includes('n') ? 'display:none;' : ''}${flags.includes('h') ? 'visibility:hidden;' : flags.includes('v') ? 'visibility:visible;' : ''}`;
}

function attrsOf(n: DomNode): string {
  const a = n[1] || {};
  let out = '';
  for (const [k, v] of Object.entries(a)) {
    if (DROP_ATTR.has(k)) continue;
    out += ` ${k}="${k.startsWith('on') ? '' : esc(k === 'href' ? pathKey(v) : v)}"`;
  }
  const st = styleOf(n[2]);
  return st ? `${out} style="${st}"` : out;
}

function html(n: DomChild): string {
  if (typeof n === 'string') return esc(n);
  if (!Array.isArray(n)) return `<iframe srcdoc="${esc(html(n.d))}"></iframe>`;
  const [tag, , , ...kids] = n;
  if (tag === 'iframe') {
    const doc = kids.find((k): k is { d: DomNode } => typeof k === 'object' && !Array.isArray(k));
    return `<iframe${attrsOf(n)} srcdoc="${doc ? esc(html(doc.d)) : ''}"></iframe>`;
  }
  if (VOID.has(tag)) return `<${tag}${attrsOf(n)}>`;
  return `<${tag}${attrsOf(n)}>${kids.map(html).join('')}</${tag}>`;
}

const bodyOf = (root: DomNode): DomNode => (root.slice(3).find((c): c is DomNode => Array.isArray(c) && c[0] === 'body') ?? ['body', 0, '']);

const CLIENT = (nonce: string) => String.raw`(() => {
  const NONCE = ${JSON.stringify(nonce)};
  ${ACTION_SOURCE}
  const mine = (n) => typeof n === 'string' && n.startsWith('sax:' + NONCE + ':') ? n : null;
  const post = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  const postSync = (path, body) => { const x = new XMLHttpRequest(); x.open('POST', path, false); x.setRequestHeader('content-type', 'application/json'); x.send(JSON.stringify(body)); return JSON.parse(x.responseText); };
  const TEXTISH = /^(text|search|tel|email|number|date|url|month|week|time|datetime-local|)$/;
  const live = (el, a) => {
    const tag = el.tagName;
    if (tag === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox')) el.checked = 'checked' in a;
    if (tag === 'OPTION') el.selected = 'selected' in a;
    if (tag === 'INPUT' && TEXTISH.test(el.getAttribute('type') || '') && 'value' in a && el.value !== a.value) el.value = a.value;
  };
  const style = (el, f) => {
    el.style.display = f.includes('n') ? 'none' : '';
    el.style.visibility = f.includes('h') ? 'hidden' : f.includes('v') ? 'visible' : '';
  };
  const skipAttr = (k) => k === 'style' || k === 'src' || k === 'srcset' || k === 'action';
  const attrVal = (k, v) => (k.startsWith('on') ? '' : v);
  const build = (n) => {
    if (typeof n === 'string') return document.createTextNode(n);
    if (!Array.isArray(n)) { const f = document.createElement('iframe'); f.srcdoc = ''; return f; }
    const el = document.createElement(n[0]);
    const a = n[1] || {};
    for (const k of Object.keys(a)) if (!skipAttr(k)) el.setAttribute(k, attrVal(k, a[k]));
    style(el, n[2]);
    for (const c of n.slice(3)) el.appendChild(build(c));
    live(el, a);
    return el;
  };
  const patch = (el, n) => {
    if (typeof n === 'string' || !Array.isArray(n) || el.nodeType !== 1 || el.tagName.toLowerCase() !== n[0]) {
      if (typeof n === 'string' && el.nodeType === 3) { if (el.nodeValue !== n) el.nodeValue = n; return el; }
      const b = build(n);
      el.replaceWith(b);
      return b;
    }
    const a = n[1] || {};
    for (const at of [...el.attributes]) if (!skipAttr(at.name) && !(at.name in a) && !(at.name === 'value' && TEXTISH.test(el.getAttribute('type') || ''))) el.removeAttribute(at.name);
    for (const k of Object.keys(a)) if (!skipAttr(k) && el.getAttribute(k) !== attrVal(k, a[k])) el.setAttribute(k, attrVal(k, a[k]));
    style(el, n[2]);
    live(el, a);
    if (n[0] === 'iframe') return el;
    const kids = n.slice(3);
    let i = 0;
    for (; i < kids.length; i++) {
      const cur = el.childNodes[i];
      if (cur) patch(cur, kids[i]); else el.appendChild(build(kids[i]));
    }
    while (el.childNodes.length > kids.length) el.lastChild.remove();
    return el;
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let hold = null;
  const run = async (batch) => {
    for (const b of batch) {
      if (b.dt > 0) await wait(b.dt);
      if (b.k === 'state') { patch(document.body, b.node); if (b.title !== document.title) document.title = b.title; }
      else if (b.k === 'loaded') { if (hold) fetch('/__replay/loaded?' + hold, { method: 'POST' }); hold = null; }
      else if (b.k === 'nav') { location.assign(b.url); return; }
      else if (b.k === 'open') window.open(b.url, '_blank');
      else if (b.k === 'dialog') { if (b.type === 'confirm') confirm(b.msg); else if (b.type === 'prompt') prompt(b.msg); else if (b.type === 'alert') alert(b.msg); }
    }
  };
  let chain = Promise.resolve();
  __saxListen((a) => { chain = chain.then(() => post('/__replay/act', { name: window.name, act: Object.assign({}, a, { a: a.k }) })).then((r) => (r.batch ? run(r.batch) : null)).catch(() => {}); });
  addEventListener('click', (e) => { const el = e.target && e.target.closest ? e.target.closest('a[href],button,input[type=submit],input[type=image]') : null; if (el) e.preventDefault(); }, true);
  addEventListener('submit', (e) => e.preventDefault(), true);
  window.__saxBoot = (me) => {
    let opener = null;
    try { opener = window.opener ? mine(window.opener.name) || '' : null; } catch (e) { opener = ''; }
    const r = postSync('/__replay/hello', { name: mine(window.name), opener, url: location.href });
    if (!r.ok) { document.write('<p id="sax-replay-error">' + r.code + '</p>'); me.remove(); return; }
    window.name = r.name;
    if (r.hold) {
      hold = r.hold;
      const s = document.createElement('script');
      s.async = true;
      s.src = '/__replay/hold?' + hold;
      document.head.appendChild(s);
    }
    document.title = r.title;
    for (const [k, v] of Object.entries(r.attrs)) document.body.setAttribute(k, v);
    document.write(r.html);
    me.remove();
    addEventListener('DOMContentLoaded', () => run(r.batch));
  };
})()`;

/**
 * 녹화(실홈택스 실행)를 가짜 홈택스로 돌려 준다(ADR-099). 엔진이 녹화에 없는 단추를 누르거나, 녹화와 다른 순서로 누르거나,
 * 녹화에 없는 주소로 가면 violations에 남고 화면은 그대로 멈춘다. 녹화 속 화면은 엔진이 맞는 동작을 할 때만 다음으로 넘어간다.
 * from: 이 시각(녹화 기준 ms) 앞의 일(로그인)은 재생하지 않는다.
 */
export async function startReplay(rec: Recording, o: { from: number; maxDelayMs?: number }): Promise<Replay> {
  const nonce = randomBytes(6).toString('hex');
  const aheadMs = Date.parse(rec.head.started) + o.from - Date.now();
  const pages = timeline(rec, o.from);
  const maxDelay = o.maxDelayMs ?? 1_000;
  const violations: string[] = [];
  const root = [...pages.values()].find((p) => p.opener === null)?.id ?? null;
  const submitAt = Math.min(...rec.events.flatMap((e) => (e.k === 'step' && e.name === 'step.started' && e.type === 'submit' ? [e.t] : [])));
  const apply = root ? pages.get(root)!.items.find((i): i is Extract<Item, { k: 'act' }> => i.k === 'act' && i.t >= submitAt && !isFieldAct(i.act)) : undefined;
  let holds = 0;
  const held = new Map<string, http.ServerResponse | 'free'>();
  const endHold = (res: http.ServerResponse) => {
    res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
    res.end();
  };
  const node = (root: string): DomNode => expand(rec.pool, root);

  const firstUrl = (pg: ReplayPage): string | null => {
    for (const i of pg.items) if (i.k === 'nav' || i.k === 'state') return pathKey(i.url);
    return null;
  };

  /** 조회 창은 옛 판이 누른 첫 단추까지의 화면을 준다. 녹화는 화면을 조금 늦게 남기므로 그 단추 바로 다음 화면이 누르기 전에 보인 화면이다. */
  const batchFrom = (pg: ReplayPage, start: number, t0: number): BatchItem[] => {
    const out: BatchItem[] = [];
    let prev = t0;
    let i = start;
    let pressed = false;
    for (; i < pg.items.length; i++) {
      const it = pg.items[i]!;
      if ((it.k === 'act' && !pg.lookup) || (it.k === 'nav' && it.engine) || (pressed && (it.k !== 'state' || pg.items[i - 1]!.k === 'state'))) break;
      if (it.k === 'act') {
        pressed = !isFieldAct(it.act);
        continue;
      }
      const dt = Math.min(Math.max(0, it.t - prev), maxDelay);
      prev = it.t;
      if (it.k === 'state') out.push({ dt, k: 'state', node: bodyOf(node(it.root)), title: it.title });
      else if (it.k === 'dialog') out.push({ dt, k: 'dialog', type: it.type, msg: it.msg });
      else if (it.k === 'open' && !it.engine) {
        const child = pages.get(it.child);
        const url = child ? firstUrl(child) : null;
        if (url) out.push({ dt, k: 'open', url });
      } else if (it.k === 'loaded') out.push({ dt, k: 'loaded' });
      else if (it.k === 'nav' && pathKey(it.url) !== pg.at) {
        out.push({ dt, k: 'nav', url: pathKey(it.url) });
        pg.cursor = i;
        return out;
      }
    }
    pg.cursor = i;
    return out;
  };

  const skippedButtons = (pg: ReplayPage, from: number, to: number): string[] =>
    pg.items.slice(from, to).flatMap((i) => (i.k === 'act' && !i.used && !isFieldAct(i.act) ? [describe(i.act)] : []));

  const shows = (pg: ReplayPage, key: string) => pg.items.some((i) => (i.k === 'nav' || i.k === 'state') && pathKey(i.url) === key);

  /** 조회 창은 재생 실행이 신청을 눌렀는지에 맞는 것을 준다. 녹화보다 여러 번 읽으면 그 가운데 마지막 창을 처음부터 다시 준다. */
  const claimLookup = (key: string): ReplayPage | undefined => {
    const applied = apply?.used === true;
    const same = [...pages.values()].filter((x) => x.lookup && x.opener === root && shows(x, key) && (!!apply && x.items[0]!.t >= apply.t) === applied);
    const next = same.find((x) => !x.claimed);
    if (next) next.claimed = true;
    if (next || !same.length) return next;
    const last = same.at(-1)!;
    const again: ReplayPage = { ...last, id: `${last.id.split('~')[0]}~${pages.size}`, items: last.items.map((i) => (i.k === 'act' ? { ...i, used: false } : i)), cursor: 0, at: '' };
    pages.set(again.id, again);
    return again;
  };

  const hello = (b: { name: string | null; opener: string | null; url: string }) => {
    const key = pathKey(b.url);
    let pg: ReplayPage | undefined;
    const claim = (opener: string | null) => {
      const p = [...pages.values()].find((x) => !x.claimed && !x.lookup && x.opener === opener && shows(x, key));
      if (p) p.claimed = true;
      return p ?? (opener === root ? claimLookup(key) : undefined);
    };
    if (b.name) {
      pg = pages.get(b.name.split(':')[2]!);
      if (pg?.lookup && !pg.items.some((i, n) => n >= pg!.cursor && i.k === 'nav' && pathKey(i.url) === key)) pg = claimLookup(key);
    } else pg = b.opener === '' ? claimLookup(key) : claim(b.opener ? b.opener.split(':')[2]! : null);
    if (!pg) {
      violations.push(`녹화에 없는 창·주소: ${key}`);
      return { ok: false, code: 'replay.unrecorded_page' };
    }
    const at = pg.items.findIndex((i, n) => n >= pg!.cursor && (i.k === 'nav' || (i.k === 'state' && pg!.cursor === 0)) && pathKey(i.url) === key);
    if (at < 0) {
      violations.push(`${pg.id}: 녹화에 없는 이동 ${key}`);
      return { ok: false, code: 'replay.unrecorded_navigation' };
    }
    const skipped = pg.lookup ? [] : skippedButtons(pg, pg.cursor, at);
    if (skipped.length) violations.push(`${pg.id}: ${key}로 가기 전에 녹화에서 누른 것을 건너뜀: ${skipped.join(', ')}`);
    const st = pg.items.findIndex((i, n) => n >= at && i.k === 'state');
    const stop = pg.items.findIndex((i, n) => n > at && (i.k === 'act' || i.k === 'nav'));
    const first = st >= 0 && (stop < 0 || st < stop) ? (pg.items[st] as Extract<Item, { k: 'state' }>) : null;
    const body = first ? bodyOf(node(first.root)) : (['body', 0, ''] as DomNode);
    pg.at = key;
    const batch = batchFrom(pg, first ? st + 1 : at + 1, first ? first.t : pg.items[at]!.t);
    const attrs: Record<string, string> = {};
    for (const [k, v] of Object.entries(body[1] || {})) if (!DROP_ATTR.has(k)) attrs[k] = k.startsWith('on') ? '' : v;
    return { ok: true, name: `sax:${nonce}:${pg.id}`, title: first?.title ?? '', attrs, html: body.slice(3).map(html).join(''), batch, ...(batch.some((x) => x.k === 'loaded') ? { hold: `${++holds}` } : {}) };
  };

  const act = (b: { name: string; act: Anchor & { a: string } }) => {
    const pg = typeof b.name === 'string' && b.name.startsWith(`sax:${nonce}:`) ? pages.get(b.name.split(':')[2]!) : undefined;
    if (!pg) return { ok: false };
    const field = isFieldAct(b.act);
    if (field && pg.lookup) return { ok: true, batch: [] };
    for (let i = pg.cursor; i < pg.items.length; i++) {
      const it = pg.items[i]!;
      if (it.k === 'nav' && pathKey(it.url) !== pg.at) break;
      if (it.k !== 'act' || it.used) continue;
      if (sameAnchor(it.act, b.act)) {
        if (!field) {
          const skipped = skippedButtons(pg, pg.cursor, i);
          if (skipped.length) {
            violations.push(`${pg.id}: ${describe(b.act)} 앞에 녹화에서 누른 것을 건너뜀: ${skipped.join(', ')}`);
            return { ok: false };
          }
        }
        it.used = true;
        return { ok: true, batch: batchFrom(pg, i + 1, it.t) };
      }
      if (!isFieldAct(it.act)) break;
    }
    if (field && pg.items.some((i, n) => n < pg.cursor && i.k === 'act' && sameAnchor(i.act, b.act))) return { ok: true, batch: [] };
    const next = pg.items.slice(pg.cursor).find((i): i is Extract<Item, { k: 'act' }> => i.k === 'act' && !i.used && !isFieldAct(i.act));
    violations.push(`${pg.id}: 녹화에 없는 동작 ${describe(b.act)}${next ? ` (녹화의 다음 동작: ${describe(next.act)})` : ''}`);
    return { ok: false };
  };

  const shell = `<!doctype html><html><head><meta charset="utf-8"><style>a:empty,button:empty,span[onclick]:empty,[role=button]:empty{display:inline-block;min-width:8px;min-height:8px}</style><script>${CLIENT(nonce)}</script></head><body><script>window.__saxBoot(document.currentScript)</script></body></html>`;

  const server = http.createServer((req, res) => {
    const url = req.url ?? '/';
    res.setHeader('date', new Date(Date.now() + aheadMs).toUTCString());
    const json = (v: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(v));
    };
    if (req.method === 'POST' && (url === '/__replay/hello' || url === '/__replay/act')) {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (c: string) => (body += c));
      req.on('end', () => {
        try {
          const b = JSON.parse(body);
          json(url === '/__replay/hello' ? hello(b) : act(b));
        } catch (e) {
          violations.push(`재생 서버 오류: ${(e as Error).message}`);
          json({ ok: false, code: 'replay.error' });
        }
      });
      return;
    }
    const [at, key = ''] = url.split('?');
    if (at === '/__replay/hold') {
      if (held.get(key) === 'free') endHold(res);
      else held.set(key, res);
      return;
    }
    if (at === '/__replay/loaded') {
      const waiting = held.get(key);
      held.set(key, 'free');
      if (waiting && waiting !== 'free') endHold(waiting);
      return json({ ok: true });
    }
    const dest = req.headers['sec-fetch-dest'];
    if (dest === 'document' || dest === 'iframe') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(shell);
      return;
    }
    if (url !== '/favicon.ico') violations.push(`녹화에 없는 요청: ${req.method} ${pathKey(url)}`);
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    violations,
    unreached: () =>
      [...pages.values()].filter((pg) => !pg.lookup).flatMap((pg) => pg.items.flatMap((i) => (i.k === 'act' && !i.used && !isFieldAct(i.act) ? [`${pg.id}: ${describe(i.act)}`] : []))),
    unopened: () => [...pages.values()].flatMap((pg) => (!pg.claimed && !pg.lookup && pg.items.length ? [`${pg.id} ${firstUrl(pg) ?? ''}`] : [])),
    close: () => new Promise<void>((r) => {
      server.close(() => r());
      server.closeAllConnections();
    }),
  };
}
