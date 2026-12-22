import { randomUUID } from 'node:crypto';
import { BrowserWindow, session, type Session } from 'electron';
import { hardenSession, hardenWindow } from './harden.ts';

let pdfSession: Session | null = null;
function renderSession(): Session {
  if (pdfSession) return pdfSession;
  pdfSession = session.fromPartition('sax-pdf-render');
  pdfSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !d.url.startsWith('data:') }));
  hardenSession(pdfSession);
  return pdfSession;
}

/** 우리 HTML 한 장을 PDF로. 창은 보이지 않고, 스크립트와 data: 밖 요청을 막는다. */
export async function htmlToPdf(html: string): Promise<Uint8Array> {
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false, session: renderSession() } });
  hardenWindow(w);
  try {
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    return new Uint8Array(await w.webContents.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true }));
  } finally {
    w.destroy();
  }
}

export const PRINT_SCHEME = 'sax-print';
export const PRINTABLE = new Set(['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp']);
const PRINT_CSP = "default-src 'none'; img-src sax-print:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
const PRINT_HTML = (n: number) => `<!doctype html><html><head><meta charset="utf-8"><style>@page{margin:0}html,body{margin:0}img{display:block;width:100vw;height:100vh;object-fit:contain;break-after:page}img:last-child{break-after:auto}</style></head><body>${Array.from({ length: n }, (_, i) => `<img src="${i + 1}.png" alt="">`).join('')}</body></html>`;
const printJobs = new Map<string, Uint8Array[]>();
let printSession: Session | null = null;
function printSessionOf(): Session {
  if (printSession) return printSession;
  const s = session.fromPartition('sax-print');
  s.protocol.handle(PRINT_SCHEME, (req) => {
    const u = new URL(req.url);
    const pages = printJobs.get(u.host);
    const n = /^\/(\d{1,2})\.png$/.exec(u.pathname);
    const png = n ? pages?.[Number(n[1]) - 1] : undefined;
    if (pages && u.pathname === '/index.html') return new Response(PRINT_HTML(pages.length), { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': PRINT_CSP, 'x-content-type-options': 'nosniff' } });
    if (png) return new Response(Buffer.from(png), { headers: { 'content-type': 'image/png', 'x-content-type-options': 'nosniff' } });
    return new Response('', { status: 404 });
  });
  s.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !d.url.startsWith(`${PRINT_SCHEME}://`) }));
  hardenSession(s);
  printSession = s;
  return s;
}

/** 샌드박스가 다시 그린 쪽 그림(printPagesInSandbox)을 보이지 않는 창에 한 쪽씩 놓고 fn에 넘긴다. 스크립트는 돌지 않는다 */
export async function withPrintWindow<T>(pngs: Uint8Array[], fn: (w: BrowserWindow) => Promise<T>): Promise<T> {
  const key = randomUUID().replace(/-/g, '');
  printJobs.set(key, pngs);
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false, session: printSessionOf() } });
  hardenWindow(w);
  try {
    await w.loadURL(`${PRINT_SCHEME}://${key}/index.html`);
    return await fn(w);
  } finally {
    w.destroy();
    printJobs.delete(key);
  }
}

/** 인쇄 창을 띄워 쪽 그림을 인쇄한다. 사장님이 인쇄 창을 닫으면 false */
export const printPngs = (pngs: Uint8Array[]): Promise<boolean> =>
  withPrintWindow(pngs, (w) => new Promise<boolean>((resolve) => w.webContents.print({ silent: false, printBackground: true }, (ok) => resolve(ok))));
