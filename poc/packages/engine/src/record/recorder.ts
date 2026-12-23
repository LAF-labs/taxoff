import fs from 'node:fs';
import path from 'node:path';
import { KEYPAD_MARK, keypadKeyOf } from '@sax/vault/keypad';
import type { BrowserContext, Dialog, Page, Request, Response } from 'playwright-core';
import { expand, NodePool, parseRecording, recordingText, RECORDING_VERSION, type Anchor, type DomChild, type DomNode, type PooledNode, type RecEvent, type Recording } from './format.ts';
import { drainExpr, pageRecorder, STOP_EXPR } from './page-script.ts';
import { dashedBiz, privacyFindings, RECORD_COUNTERPART, RECORD_PLACEHOLDER, scrubPrivacy } from './scan.ts';

type Placeholder = { readonly [K in keyof typeof RECORD_PLACEHOLDER]: string };

export interface RecordProfile {
  bizNo: string | null;
  corpNo?: string | null;
  displayName?: string | null;
  repName?: string | null;
  address?: string | null;
  email?: string | null;
  phone?: string | null;
  certName?: string | null;
}

/** 사장님 값을 자리값으로 바꾸는 표(긴 것부터). 사업자번호는 숫자만·대시 꼴 모두. */
export function profileSwaps(p: RecordProfile, to: Placeholder = RECORD_PLACEHOLDER): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const add = (v: string | null | undefined, to: string) => {
    const s = v?.trim();
    if (s && s.length >= 2) out.push([s, to]);
  };
  const biz = p.bizNo?.replace(/\D/g, '') ?? '';
  if (biz.length === 10) {
    add(biz, to.bizNo);
    add(`${biz.slice(0, 3)}-${biz.slice(3, 5)}-${biz.slice(5)}`, `${to.bizNo.slice(0, 3)}-${to.bizNo.slice(3, 5)}-${to.bizNo.slice(5)}`);
  }
  const corp = p.corpNo?.replace(/\D/g, '') ?? '';
  if (corp.length === 13) {
    add(corp, '0'.repeat(13));
    add(`${corp.slice(0, 6)}-${corp.slice(6)}`, '000000-0000000');
  }
  add(p.displayName, to.name);
  for (const part of (p.displayName ?? '').split(/[\s()（）]+/)) add(part, to.name);
  add(p.repName, to.repName);
  add(p.address, to.address);
  add(p.email, to.email);
  const phone = p.phone?.replace(/\D/g, '') ?? '';
  if (phone.length >= 9) add(phone, to.phone.replace(/\D/g, ''));
  add(p.phone, to.phone);
  add(p.certName, to.repName);
  return out.sort((a, b) => b[0].length - a[0].length);
}

const URL_ATTRS = new Set(['href', 'src', 'action']);

function mapDom(n: DomNode, text: (s: string) => string, attr: (k: string, v: string) => string): DomNode {
  const [tag, attrs, flags, ...kids] = n;
  const a = attrs ? Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k, attr(k, v)])) : 0;
  return [tag, a, flags, ...kids.map((c): DomChild => (typeof c === 'string' ? text(c) : Array.isArray(c) ? mapDom(c, text, attr) : { d: mapDom(c.d, text, attr) }))];
}

const BIZ_NO = /(?<!\d)\d{3}-\d{2}-\d{5}(?!\d)/g;
const MASKED_ATTRS = new Set(['title', 'value', 'aria-label', 'alt']);
const nodeKids = (n: DomNode): DomNode[] => (n.slice(3) as DomChild[]).flatMap((c) => (typeof c === 'string' ? [] : [Array.isArray(c) ? c : c.d]));
const within = (n: DomNode, test: (x: DomNode) => boolean): boolean => nodeKids(n).some((k) => test(k) || within(k, test));
const ownText = (n: DomNode): string => [...(n.slice(3) as DomChild[]).filter((c): c is string => typeof c === 'string'), ...Object.values(n[1] || {})].join(' ');
const maskText = (s: string): string => s.split(/(\d{3}-\d{2}-\d{5})/).map((x, i) => (i % 2 ? x : x.replace(/[가-힣]/g, '가').replace(/[A-Za-z]/g, 'a').replace(/\d/g, '0'))).join('');

/** 다른 사업자의 번호가 있는 표 줄(가장 안쪽 tr). 상호·대표자·금액은 모양으로 알아볼 수 없어서 줄째로 가린다. */
const othersRow = (n: DomNode, known: (bizNo: string) => boolean): boolean => {
  const other = (x: DomNode) => [...ownText(x).matchAll(BIZ_NO)].some((m) => !known(m[0]));
  return n[0] === 'tr' && !within(n, (x) => x[0] === 'tr') && within(n, other);
};

/** 다른 사업자 줄의 글자를 자리만 남긴다(한글은 '가', 영문은 'a', 숫자는 '0'). 사업자번호는 뒤이은 지우기가 자리값으로 바꾼다. */
function maskOthers(n: DomNode, known: (bizNo: string) => boolean): DomNode {
  if (othersRow(n, known)) return mapDom(n, maskText, (k, v) => (MASKED_ATTRS.has(k) ? maskText(v) : v));
  const [tag, attrs, flags, ...kids] = n;
  return [tag, attrs, flags, ...kids.map((c): DomChild => (typeof c === 'string' ? c : Array.isArray(c) ? maskOthers(c, known) : { d: maskOthers(c.d, known) }))];
}

const scrubDom = (n: DomNode, known: (bizNo: string) => boolean): DomNode => mapDom(maskOthers(n, known), scrubPrivacy, (_, v) => scrubPrivacy(v));

/** 증명 실행에는 거래처가 없으므로 자리값으로 바뀐 거래처 번호도 다른 사업자의 것이다. */
const knownInRecording = (flow: string) => (bizNo: string) => bizNo === dashedBiz(RECORD_PLACEHOLDER.bizNo) || (!flow.startsWith('hometax.cert.') && bizNo === dashedBiz(RECORD_COUNTERPART.bizNo));

const scrubStrings = (v: unknown): unknown =>
  typeof v === 'string' ? scrubPrivacy(v) : Array.isArray(v) ? v.map(scrubStrings) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubStrings(x)])) : v;

const scrubEvent = (e: RecEvent): RecEvent =>
  e.k === 'node' ? e : e.k === 'net' ? { ...(scrubStrings(e) as typeof e), keys: [...new Set(e.keys.flatMap((k) => (KEY_NAME.test(k) ? [k] : k.includes('{') ? bodyKeys(k).keys : [])))] } : e.k === 'snap' ? { ...(scrubStrings(e) as typeof e), root: e.root } : e.k === 'head' ? { ...(scrubStrings(e) as typeof e), parts: e.parts } : (scrubStrings(e) as RecEvent);

const QUERY_KEEP = new Set(['w2xPath', 'tmIdx', 'tm2lIdx', 'tm3lIdx', 'actionId', 'screenId', 'popupYn', 'realScreenId', 'menuCd', 'ClipID']);
const ACTION_RE = /["']?actionId["']?\s*[:=]\s*["']?([A-Za-z0-9_]{4,40})/;

const REL = 'https://rel.invalid';

/** 주소는 경로와 허용한 질의 값만 남긴다(다른 질의는 이름만, 조각은 버린다). 상대 주소는 상대 주소로 남긴다. */
export function scrubUrl(u: string): string {
  let url: URL;
  try {
    url = new URL(u, REL);
  } catch {
    return '';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return url.protocol;
  const q = [...url.searchParams].map(([k, v]) => `${encodeURIComponent(k)}=${QUERY_KEEP.has(k) ? encodeURIComponent(v) : ''}`);
  return `${url.origin === REL ? '' : url.origin}${url.pathname}${q.length ? `?${q.join('&')}` : ''}${u.startsWith('#') ? '#' : ''}`;
}

/** 요청 칸 이름으로 남겨도 되는 모양. 이 모양이 아니면 값이 섞인 것이라 남기지 않는다. */
const KEY_NAME = /^[A-Za-z_$][\w$[\]-]{0,39}(?:\.[\w$[\]-]{1,40}){0,3}$/;
/** 홈택스는 요청 본문의 JSON 뒤에 이 표시와 확인 글을 붙여 보낸다. */
const BODY_TAIL = '<nts<nts>nts>';

function jsonBody(body: string): unknown {
  const tail = body.lastIndexOf(BODY_TAIL);
  try {
    return JSON.parse(tail < 0 ? body : body.slice(0, tail)) as unknown;
  } catch {
    return undefined;
  }
}

/** 요청 본문에서 칸 이름만 뽑는다. 읽을 수 없는 본문은 아무것도 남기지 않는다. */
function bodyKeys(body: string | null): { keys: string[]; action: string | null } {
  if (!body) return { keys: [], action: null };
  const action = ACTION_RE.exec(body)?.[1] ?? null;
  const keys = new Set<string>();
  const walk = (x: unknown, prefix: string, depth: number) => {
    if (!x || typeof x !== 'object' || depth > 2) return;
    for (const [k, v] of Object.entries(x)) {
      keys.add(prefix + k);
      walk(v, `${prefix}${k}.`, depth + 1);
    }
  };
  const json = jsonBody(body);
  if (json !== undefined) walk(json, '', 0);
  else for (const k of new URLSearchParams(body).keys()) keys.add(k);
  return { keys: [...keys].filter((k) => KEY_NAME.test(k)).slice(0, 80), action };
}

const bodiesLeft = (e: RecEvent): boolean => e.k === 'net' && e.keys.some((k) => !KEY_NAME.test(k));

export interface RunRecorderInput {
  dir: string;
  runId: string;
  flow: string;
  version: string;
  parts: { login: string | null; own: string };
  app: string | null;
  inputs: unknown;
  profile: RecordProfile;
  counterparts?: RecordProfile[];
  pollMs?: number;
  now?: () => number;
}

/** 비밀(인증서·포털 비밀번호, 보안카드, OTP)을 넣는 스텝 종류. 금고가 화면 키패드를 누르는 것도 이 안에서다. */
const SECRET_STEPS: ReadonlySet<string> = new Set(['secret_fill', 'sign', 'human']);

type DrainedItem = ({ k: string; at: number; trusted: boolean } & Anchor) | { k: 'snap'; at: number; snap: DomNode; url: string; title: string };
interface Drained {
  q: DrainedItem[];
}

/**
 * 개발판에서 실행 하나를 녹화한다(ADR-099). 실행 브라우저 맥락의 모든 탭(발급 목록 조회 창, 원본 뷰어 포함)의 화면 상태(바뀔 때만),
 * 엔진과 사람의 동작, 요청 모양을 `<dir>/<runId>.jsonl`에 쓴다. 입력 칸 값·요청 본문 값·응답 본문은 남기지 않고, 사장님 값은 자리값으로 바꾼다.
 */
export class RunRecorder {
  private readonly i: RunRecorderInput;
  private readonly file: string;
  private readonly fd: number;
  private readonly t0: number;
  private readonly now: () => number;
  private readonly pool = new NodePool();
  private readonly swaps: Array<[string, string]>;
  private readonly pages = new Map<Page, string>();
  private readonly lastRoot = new Map<string, string>();
  private readonly cleanups: Array<() => Promise<void> | void> = [];
  private readonly opening = new Set<Promise<void>>();
  private readonly placed = new Set<string>();
  private readonly secretSpans: Array<[number, number]> = [];
  private secretSince: number | null = null;
  private closed = false;
  private seq = 0;

  constructor(i: RunRecorderInput) {
    this.i = i;
    this.now = i.now ?? Date.now;
    this.t0 = this.now();
    this.swaps = [...profileSwaps(i.profile), ...(i.counterparts ?? []).flatMap((c) => profileSwaps(c, RECORD_COUNTERPART))].sort((a, b) => b[0].length - a[0].length);
    fs.mkdirSync(i.dir, { recursive: true, mode: 0o700 });
    this.file = path.join(i.dir, `${i.runId}.jsonl`);
    this.fd = fs.openSync(this.file, 'a', 0o600);
    this.write({ k: 'head', v: RECORDING_VERSION, runId: i.runId, flow: i.flow, version: i.version, parts: i.parts, started: new Date(this.t0).toISOString(), app: i.app, inputs: this.scrubJson(i.inputs) });
  }

  get path(): string {
    return this.file;
  }

  async attach(page: Page): Promise<void> {
    const ctx: BrowserContext = page.context();
    const onPage = (p: Page) => this.track(p);
    ctx.on('page', onPage);
    this.cleanups.push(() => void ctx.off('page', onPage));
    for (const p of ctx.pages()) this.track(p);
  }

  /** 엔진 스텝 시작·끝. 비밀을 넣는 스텝(SECRET_STEPS)이 도는 동안의 동작은 secretAct로 한 번 더 걸러 남긴다. */
  step(name: string, stepId: string, type: string, code?: string): void {
    if (SECRET_STEPS.has(type) && name === 'step.started') this.secretSince ??= this.now();
    if (SECRET_STEPS.has(type) && name === 'step.finished' && this.secretSince !== null) {
      this.secretSpans.push([this.secretSince, this.now()]);
      this.secretSince = null;
    }
    this.write({ k: 'step', t: this.t(), name, stepId, type, code: code ?? null });
  }

  journal(type: string): void {
    this.write({ k: 'journal', t: this.t(), type });
  }

  /** 이 창에서 지금까지 일어난 일을 다 남긴다. 엔진이 창을 닫기 전에 부른다(닫힌 창은 더 읽을 수 없다). */
  async flush(page: Page): Promise<void> {
    if (this.closed || !this.pages.has(page)) return;
    await this.polling.get(page);
    await this.poll(page);
  }

  async close(status: string, code: string | null): Promise<void> {
    if (this.closed) return;
    await Promise.all([...this.pages.keys()].map((p) => this.flush(p)));
    await Promise.all(this.opening);
    for (const [page, id] of this.pages) if (!page.isClosed()) this.place(page, id);
    this.closed = true;
    await Promise.all([...this.pages.keys()].filter((p) => !p.isClosed()).map((p) => p.evaluate(STOP_EXPR).catch(() => {})));
    this.write({ k: 'end', t: this.t(), status, code });
    for (const c of this.cleanups.reverse()) await Promise.resolve(c()).catch(() => {});
    fs.closeSync(this.fd);
  }

  private track(page: Page): void {
    if (this.pages.has(page) || this.closed) return;
    const id = `p${this.seq++}`;
    this.pages.set(page, id);
    const t = this.t();
    const opened = page.opener().then((o) => this.write({ k: 'page', t, p: id, opener: (o && this.pages.get(o)) ?? null }), () => this.write({ k: 'page', t, p: id, opener: null }));
    this.opening.add(opened);
    void opened.finally(() => this.opening.delete(opened));
    const onNav = (f: ReturnType<Page['mainFrame']>) => {
      if (f === page.mainFrame()) this.write({ k: 'nav', t: this.t(), p: id, url: scrubUrl(f.url()) });
    };
    const onLoad = () => void (this.polling.get(page) ?? Promise.resolve()).then(() => this.poll(page));
    const onReq = (r: Request) => {
      if (r.resourceType() !== 'document' && r.resourceType() !== 'xhr' && r.resourceType() !== 'fetch') return;
      void r.response().then((res: Response | null) => {
        const b = bodyKeys(r.postData());
        const url = scrubUrl(r.url());
        this.write({ k: 'net', t: this.t(), p: id, m: r.method(), url, rt: r.resourceType(), s: res?.status() ?? null, ct: (res?.headers()['content-type'] ?? '').split(';')[0]!.trim(), action: ACTION_RE.exec(r.url())?.[1] ?? b.action, keys: b.keys });
      }, () => {});
    };
    const onDialog = (d: Dialog) => this.write({ k: 'dialog', t: this.t(), p: id, type: d.type(), msg: this.scrub(d.message()) });
    const onClose = () => {
      this.place(page, id);
      this.write({ k: 'close', t: this.t(), p: id });
    };
    page.on('framenavigated', onNav);
    page.on('domcontentloaded', onLoad);
    page.on('request', onReq);
    page.on('dialog', onDialog);
    page.on('close', onClose);
    let timer: NodeJS.Timeout | null = null;
    const loop = async () => {
      if (this.closed || page.isClosed()) return;
      await this.poll(page);
      if (!this.closed && !page.isClosed()) timer = setTimeout(() => void loop(), this.i.pollMs ?? 200);
    };
    void loop();
    this.cleanups.push(() => {
      if (timer) clearTimeout(timer);
      page.off('framenavigated', onNav);
      page.off('domcontentloaded', onLoad);
      page.off('request', onReq);
      page.off('dialog', onDialog);
      page.off('close', onClose);
    });
  }

  private readonly polling = new Map<Page, Promise<void>>();

  private poll(page: Page): Promise<void> {
    const running = this.polling.get(page);
    if (running) return running;
    if (this.closed || page.isClosed()) return Promise.resolve();
    const p = this.drainPage(page).finally(() => this.polling.delete(page));
    this.polling.set(page, p);
    return p;
  }

  private async drainPage(page: Page): Promise<void> {
    const p = this.pages.get(page)!;
    let d = (await page.evaluate(drainExpr(p)).catch(() => null)) as Drained | 'missing' | null;
    if (d === 'missing') {
      await page.evaluate(pageRecorder(p)).catch(() => {});
      d = (await page.evaluate(drainExpr(p)).catch(() => null)) as Drained | 'missing' | null;
    }
    if (!d || d === 'missing') return;
    for (const e of d.q) {
      const t = e.at - this.t0;
      if (!('snap' in e)) {
        if (e.at < this.t0 || secretAct({ a: e.k, id: e.id, path: e.path, type: e.type, label: e.label }, this.inSecret(e.at))) continue;
        this.write({ k: 'act', t, p, a: e.k, trusted: e.trusted, id: e.id, path: e.path, tag: e.tag, type: e.type, role: e.role, label: this.scrub(e.label) });
        continue;
      }
      const root = this.pool.intern(this.scrubNode(e.snap), (h, n) => this.write({ k: 'node', h, n }));
      if (this.lastRoot.get(p) === root) continue;
      this.lastRoot.set(p, root);
      this.write({ k: 'snap', t, p, url: scrubUrl(e.url), title: this.scrub(e.title), root });
    }
  }

  /** 화면도 이동도 남기지 못한 창(열리고 곧 닫힌 원본 뷰어)의 주소를 남긴다. 주소가 없으면 재생이 그 창을 열 수 없다. */
  private place(page: Page, id: string): void {
    if (!this.placed.has(id) && /^https?:/.test(page.url())) this.write({ k: 'nav', t: this.t(), p: id, url: scrubUrl(page.url()) });
  }

  private inSecret(at: number): boolean {
    return (this.secretSince !== null && at >= this.secretSince) || this.secretSpans.some(([from, to]) => at >= from && at <= to);
  }

  private scrub(s: string): string {
    let out = s;
    for (const [from, to] of this.swaps) if (out.includes(from)) out = out.split(from).join(to);
    return scrubPrivacy(out);
  }

  private scrubJson(v: unknown): unknown {
    if (typeof v === 'string') return this.scrub(v);
    if (Array.isArray(v)) return v.map((x) => this.scrubJson(x));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.scrubJson(x)]));
    return v;
  }

  private scrubNode(n: DomNode): DomNode {
    return mapDom(maskOthers(n, (b) => b === dashedBiz(RECORD_PLACEHOLDER.bizNo) || this.swaps.some(([from]) => from === b)), (s) => this.scrub(s), (k, v) => (URL_ATTRS.has(k) ? scrubPrivacy(scrubUrl(v)) : this.scrub(v)));
  }

  private t(): number {
    return this.now() - this.t0;
  }

  private write(e: RecEvent): void {
    if (this.closed && e.k !== 'end') return;
    if (e.k === 'snap' || e.k === 'nav') this.placed.add(e.p);
    fs.writeSync(this.fd, `${JSON.stringify(scrubEvent(e))}\n`);
  }
}

const withoutHashes = (line: string): string => {
  let e: Record<string, unknown>;
  try {
    e = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return line;
  }
  if (e.k === 'head') return JSON.stringify({ ...e, parts: null });
  if (e.k === 'snap') return JSON.stringify({ ...e, root: '' });
  if (e.k === 'node' && Array.isArray(e.n)) return JSON.stringify((e.n as PooledNode).filter((c, i) => i < 3 || typeof c === 'string'));
  return line;
};

/**
 * 녹화 파일에 남은 개인·사업자 값(privacyFindings). 노드 해시(node.h, 자식 #, snap.root)와 패키지 부분 다이제스트(head.parts)는
 * 화면 글이 아니라 내용 주소라 지우기가 바꾸지 않으므로 보지 않는다. 16자리 hex 안의 숫자가 휴대폰 번호 모양일 수 있다.
 * 칸 이름 자리에 남은 요청 본문과, 가리지 않은 다른 사업자의 표 줄도 찾는다.
 */
export function recordingPrivacyFindings(text: string): string[] {
  const r = parseRecording(text);
  const known = knownInRecording(r.head.flow);
  const others = [...r.pool].some(([h, n]) => {
    if (n[0] !== 'tr') return false;
    const row = expand(r.pool, h);
    return othersRow(row, known) && JSON.stringify(scrubDom(row, known)) !== JSON.stringify(row);
  });
  return [
    ...privacyFindings(text.split('\n').map(withoutHashes).join('\n')),
    ...(r.events.some(bodiesLeft) ? ['요청 본문'] : []),
    ...(others ? ['다른 사업자의 줄'] : []),
    ...secretActFindings(text),
  ];
}


const keyLike = (label: string): boolean => keypadKeyOf(label) !== null;
/** 이만큼 이상 키패드 키 이름 단추를 3초 안쪽 사이로 잇달아 누르면(쪽 번호처럼 1씩 늘어나는 숫자가 아니면) 키패드 입력으로 본다. */
const KEY_RUN = 4;

/**
 * 녹화에 남기면 안 되는 동작(누른 차례가 곧 비밀번호다). 비밀번호 칸과 보안 키패드 이름표가 붙은 곳의 동작은 언제나,
 * guarded(비밀을 넣는 스텝 동안, 또는 이 실행이 보지 못한 때)에는 칸 입력과, 이름이 없거나 키패드 키 이름(keypadKeyOf)인 단추의 누름.
 */
export function secretAct(a: Pick<Anchor, 'id' | 'path' | 'type' | 'label'> & { a: string }, guarded: boolean): boolean {
  if (a.type === 'password' || KEYPAD_MARK.test(`${a.id} ${a.path}`)) return true;
  if (!guarded) return false;
  return a.a === 'input' || a.a === 'change' || (a.a === 'click' && (a.label === '' || keyLike(a.label)));
}

/**
 * 키패드·비밀번호 입력이 남은 녹화인지 본다. 찾은 것의 이름만 내고 누른 글은 옮기지 않는다.
 * secretAct에 걸리는 동작(실행 시작 전 동작과 비밀을 넣는 스텝 동안의 동작은 guarded로 본다)과, 한 창에서 키패드 키 이름 단추를 잇달아 누른 것.
 */
export function secretActFindings(text: string): string[] {
  const steps: Array<{ t: number; start: boolean }> = [];
  const acts: Array<Extract<RecEvent, { k: 'act' }>> = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const e = JSON.parse(line) as RecEvent;
    if (e.k === 'step' && SECRET_STEPS.has(e.type) && (e.name === 'step.started' || e.name === 'step.finished')) steps.push({ t: e.t, start: e.name === 'step.started' });
    if (e.k === 'act') acts.push(e);
  }
  const spans: Array<[number, number]> = [];
  let open: number | null = null;
  for (const s of steps) {
    if (s.start) open ??= s.t;
    else if (open !== null) {
      spans.push([open, s.t]);
      open = null;
    }
  }
  if (open !== null) spans.push([open, Infinity]);
  const run = new Map<string, { labels: string[]; t: number }>();
  for (const a of acts) {
    if (secretAct(a, a.t < 0 || spans.some(([from, to]) => a.t >= from && a.t <= to))) return ['키패드·비밀번호 입력'];
    const prev = run.get(a.p);
    if (a.a !== 'click' || !keyLike(a.label)) {
      run.delete(a.p);
      continue;
    }
    const key = keypadKeyOf(a.label)!;
    const labels = prev && a.t - prev.t <= 3_000 ? [...prev.labels, key] : [key];
    run.set(a.p, { labels, t: a.t });
    if (labels.length >= KEY_RUN && !labels.every((k, i) => i === 0 || Number(k) === Number(labels[i - 1]) + 1)) return ['키패드·비밀번호 입력'];
  }
  return [];
}

/** 이미 남긴 녹화를 지금 녹화기의 개인 값 지우기로 다시 쓴다(privacyFindings가 찾는 값을 자리값으로). */
export function rescrubRecording(text: string): string {
  const r = parseRecording(text);
  const pool = new Map<string, PooledNode>();
  const nodes = new NodePool();
  const roots = new Map<string, string>();
  const root = (h: string): string => {
    const known = roots.get(h);
    if (known) return known;
    const next = nodes.intern(scrubDom(expand(r.pool, h), knownInRecording(r.head.flow)), (k, n) => void pool.set(k, n));
    roots.set(h, next);
    return next;
  };
  const events = r.events.map((e) => (e.k === 'snap' ? { ...scrubEvent(e), root: root(e.root) } : scrubEvent(e))) as Recording['events'];
  return recordingText({ head: scrubEvent(r.head) as Recording['head'], pool, events });
}
