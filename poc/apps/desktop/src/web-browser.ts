import { randomUUID } from 'node:crypto';
import { session, WebContentsView, type BaseWindow, type Rectangle, type Session, type WebContents } from 'electron';
import type { EventLog } from '@sax/platform';
import type { OpenSite } from '@sax/chat-core';
import { assertWebPrefs, confineNavigation, hardenSession, NAV_EXEMPT_SESSIONS } from './harden.ts';
import { chromeLikeUserAgent } from './embedded-browser.ts';

export const WEB_PARTITION = 'sax-web';
export const SEARCH_URL = 'https://search.naver.com/search.naver?query=';
/** 대화의 open_site가 여는 첫 화면 */
export const SITE_URL: Record<Exclude<OpenSite, 'search'>, string> = { hometax: 'https://hometax.go.kr/', gov24: 'https://www.gov.kr/', wetax: 'https://www.wetax.go.kr/' };
export const siteUrl = (site: OpenSite, query: string): string | null => (site === 'search' ? (query.trim() ? SEARCH_URL + encodeURIComponent(query.trim()) : null) : SITE_URL[site]);
const PAGE_SCHEME = /^(https?|about|blob|data):/i;
const POPUP_GESTURE_MS = 1_000;

export type WebError = 'offline' | 'no_host' | 'no_reply' | 'unsafe' | 'blocked' | 'other';

const NET_ERRORS: Record<number, WebError> = {
  [-21]: 'offline',
  [-106]: 'offline',
  [-105]: 'no_host',
  [-108]: 'no_host',
  [-137]: 'no_host',
  [-300]: 'no_host',
  [-7]: 'no_reply',
  [-100]: 'no_reply',
  [-101]: 'no_reply',
  [-102]: 'no_reply',
  [-104]: 'no_reply',
  [-109]: 'no_reply',
  [-118]: 'no_reply',
  [-324]: 'no_reply',
  [-107]: 'unsafe',
  [-113]: 'unsafe',
  [-10]: 'blocked',
  [-20]: 'blocked',
  [-301]: 'blocked',
  [-302]: 'blocked',
  [-311]: 'blocked',
};

function webError(code: number): WebError {
  return NET_ERRORS[code] ?? (code <= -200 && code > -300 ? 'unsafe' : 'other');
}

export interface WebTab {
  id: string;
  title: string;
  url: string;
  loading: boolean;
  back: boolean;
  forward: boolean;
  error: WebError | null;
}

export interface WebState {
  tabs: WebTab[];
  active: string;
}

export type WebNav = 'back' | 'forward' | 'reload' | 'stop';

const HOST_LIKE = /^[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)*\.\p{L}{2,}(:\d{1,5})?([/?#].*)?$/u;
const IPV4_LIKE = /^\d{1,3}(\.\d{1,3}){3}(:\d{1,5})?([/?#].*)?$/;

export function addressUrl(input: string): string | null {
  const t = input.trim();
  if (!t) return null;
  if (/^https?:\/\//i.test(t) && URL.canParse(t)) return new URL(t).href;
  if ((HOST_LIKE.test(t) || IPV4_LIKE.test(t)) && URL.canParse(`https://${t}`)) return new URL(`https://${t}`).href;
  return SEARCH_URL + encodeURIComponent(t);
}

interface Tab {
  id: string;
  view: WebContentsView | null;
  error: WebError | null;
  inputAt: number;
}

export class WebBrowser {
  private readonly ses: Session;
  private tabs: Tab[] = [];
  private active = '';
  private slot: Rectangle | null = null;

  private readonly o: { win: BaseWindow; log: EventLog; changed: (s: WebState) => void };

  constructor(o: { win: BaseWindow; log: EventLog; changed: (s: WebState) => void }) {
    this.o = o;
    this.ses = session.fromPartition(WEB_PARTITION);
    hardenSession(this.ses, { downloads: true });
    NAV_EXEMPT_SESSIONS.add(this.ses);
    this.ses.setUserAgent(chromeLikeUserAgent(), 'ko-KR,ko,en-US,en');
    this.blank();
  }

  state(): WebState {
    return { tabs: this.tabs.map((t) => this.view(t)), active: this.active };
  }

  open(url: string | null): WebState {
    const t = this.blank();
    if (url) this.load(t, url);
    this.place();
    return this.emit();
  }

  go(id: string, input: string): WebState {
    const url = addressUrl(input);
    const t = this.tab(id);
    if (url) {
      this.load(t, url);
      this.place();
      t.view?.webContents.focus();
    }
    return this.emit();
  }

  nav(id: string, to: WebNav): WebState {
    const wc = this.tab(id).view?.webContents;
    if (wc) {
      if (to === 'back') wc.navigationHistory.goBack();
      else if (to === 'forward') wc.navigationHistory.goForward();
      else if (to === 'reload') wc.reload();
      else wc.stop();
    }
    return this.emit();
  }

  select(id: string): WebState {
    this.active = this.tab(id).id;
    this.place();
    return this.emit();
  }

  close(id: string): WebState {
    const t = this.tab(id);
    const i = this.tabs.indexOf(t);
    this.drop(t);
    this.tabs.splice(i, 1);
    if (!this.tabs.length) this.blank();
    if (this.active === t.id) this.active = this.tabs[Math.min(i, this.tabs.length - 1)]!.id;
    this.place();
    return this.emit();
  }

  setSlot(r: Rectangle | null): void {
    this.slot = r;
    this.place();
  }

  focus(): void {
    this.tab(this.active).view?.webContents.focus();
  }

  async reset(): Promise<void> {
    for (const t of this.tabs) this.drop(t);
    this.tabs = [];
    await this.ses.clearStorageData();
    await this.ses.clearCache();
    await this.ses.clearAuthCache();
    this.blank();
    this.place();
    this.emit();
  }

  closeAll(): void {
    for (const t of this.tabs) this.drop(t);
    this.tabs = [];
  }

  private tab(id: string): Tab {
    const t = this.tabs.find((x) => x.id === id);
    if (!t) throw new Error('web.no_tab');
    return t;
  }

  private blank(): Tab {
    const t: Tab = { id: randomUUID(), view: null, error: null, inputAt: 0 };
    this.tabs.push(t);
    this.active = t.id;
    return t;
  }

  private view(t: Tab): WebTab {
    const wc = t.view?.webContents;
    if (!wc || wc.isDestroyed()) return { id: t.id, title: '', url: '', loading: false, back: false, forward: false, error: null };
    const url = wc.getURL();
    const title = wc.getTitle();
    const named = !t.error && title !== url && title !== url.replace(/^https?:\/\//, '');
    return { id: t.id, title: named ? title : '', url, loading: wc.isLoading(), back: wc.navigationHistory.canGoBack(), forward: wc.navigationHistory.canGoForward(), error: t.error };
  }

  private emit(): WebState {
    const s = this.state();
    this.o.changed(s);
    return s;
  }

  private load(t: Tab, url: string): void {
    const wc = (t.view ??= this.makeView(t)).webContents;
    t.error = null;
    void wc.loadURL(url).catch((e: { code?: unknown }) => this.o.log.event('main.web_load_failed', { code: String(e.code ?? '').slice(0, 40) }));
  }

  private makeView(t: Tab): WebContentsView {
    const view = new WebContentsView({ webPreferences: { partition: WEB_PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: false } });
    const wc = view.webContents;
    try {
      assertWebPrefs(wc);
    } catch (e) {
      wc.close();
      throw e;
    }
    this.policy(t, wc);
    view.setVisible(false);
    this.o.win.contentView.addChildView(view);
    return view;
  }

  private policy(t: Tab, wc: WebContents): void {
    confineNavigation(wc, (url) => PAGE_SCHEME.test(url));
    wc.on('will-attach-webview', (e) => e.preventDefault());
    wc.on('before-input-event', (_e, i) => {
      if (i.type === 'keyDown') t.inputAt = Date.now();
    });
    wc.on('before-mouse-event', (_e, m) => {
      if (m.type === 'mouseDown') t.inputAt = Date.now();
    });
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url) && Date.now() - t.inputAt < POPUP_GESTURE_MS) {
        t.inputAt = 0;
        setImmediate(() => this.open(url));
      } else this.o.log.event('main.web_popup_blocked', { scheme: url.split(':')[0]!.slice(0, 20) });
      return { action: 'deny' };
    });
    wc.on('did-start-navigation', (d) => {
      if (!d.isMainFrame || d.isSameDocument) return;
      t.inputAt = 0;
      if (t.error) {
        t.error = null;
        this.place();
      }
    });
    wc.on('did-fail-load', (_e, code, _desc, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      t.error = webError(code);
      this.place();
      this.emit();
    });
    const changed = () => this.emit();
    wc.on('did-start-loading', changed);
    wc.on('did-stop-loading', changed);
    wc.on('did-navigate', changed);
    wc.on('did-navigate-in-page', changed);
    wc.on('page-title-updated', changed);
    wc.once('destroyed', () => {
      if (t.view?.webContents === wc) t.view = null;
    });
  }

  private place(): void {
    if (this.o.win.isDestroyed()) return;
    for (const t of this.tabs) {
      if (!t.view) continue;
      const shown = t.id === this.active && !t.error && this.slot !== null;
      if (shown) t.view.setBounds(this.slot!);
      t.view.setVisible(shown);
    }
  }

  private drop(t: Tab): void {
    const v = t.view;
    t.view = null;
    if (!v) return;
    if (!this.o.win.isDestroyed()) this.o.win.contentView.removeChildView(v);
    if (!v.webContents.isDestroyed()) v.webContents.close();
  }
}
