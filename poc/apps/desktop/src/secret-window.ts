import path from 'node:path';
import { BrowserWindow, type MessagePortMain } from 'electron';
import { hardenWindow } from './harden.ts';
import { IPC } from './ipc.ts';

const STATIC = path.join(import.meta.dirname, '../static');

/** 창이 뜬 직후 본체가 잠깐 포커스를 받는 일은 바깥 누르기로 보지 않는다 */
const OPEN_GRACE_MS = 400;

type WindowLog = (name: string, data: Record<string, string | number>) => void;

const OVERLAY_EDGE = 20;

export const overlayBounds = (cells: Electron.Rectangle): Electron.Rectangle => ({ x: cells.x - OVERLAY_EDGE, y: cells.y - OVERLAY_EDGE, width: cells.width + 2 * OVERLAY_EDGE, height: cells.height + 2 * OVERLAY_EDGE });

/** 본체 PIN 칸 위에 겹치는 금고 창. 누르는 칸의 테두리·그림자가 창 끝에서 잘리지 않게 칸보다 사방으로 크고, 투명 창이라 그 둘레와 첫 그리기 전에는 아래 본체가 보인다. */
export function openVaultOverlayWindow(parent: BrowserWindow, port: MessagePortMain, url: string, title: string, cells: Electron.Rectangle, log?: WindowLog): BrowserWindow {
  return vaultWindow(parent, port, `${url}?edge=${OVERLAY_EDGE}`, title, { ...overlayBounds(cells), frame: false, hasShadow: false, transparent: true }, log);
}

export function openVaultFieldWindow(parent: BrowserWindow, port: MessagePortMain, url: string, box: Electron.Rectangle, log?: WindowLog): BrowserWindow {
  return vaultWindow(parent, port, `${url}&edge=${OVERLAY_EDGE}`, '금고', { ...overlayBounds(box), frame: false, hasShadow: false, transparent: true, show: false, focusable: true }, log, { outside: false, preload: 'preload-vault-field.cjs' });
}

function vaultWindow(parent: BrowserWindow, port: MessagePortMain, url: string, title: string, shape: Electron.BrowserWindowConstructorOptions, log?: WindowLog, how: { outside: boolean; preload: string } = { outside: true, preload: 'preload-secret.cjs' }): BrowserWindow {
  const win = new BrowserWindow({
    parent,
    modal: false,
    ...shape,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    title,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: false,
      spellcheck: false,
      disableDialogs: true,
      webviewTag: false,
      preload: path.join(STATIC, how.preload),
    },
  });
  try {
    win.setMenu(null);
    win.setContentProtection(true);
    hardenWindow(win);
    win.on('page-title-updated', (e) => e.preventDefault());
  } catch (e) {
    win.destroy();
    throw e;
  }
  let sent = false;
  const drop = () => {
    if (!sent) port.close();
  };
  void win.loadURL(url).then(
    () => {
      if (win.isDestroyed()) return drop();
      win.webContents.postMessage(IPC.secretPort, null, [port]);
      sent = true;
    },
    () => {
      drop();
      if (!win.isDestroyed()) win.close();
    },
  );
  const openedAt = Date.now();
  const outside = () => {
    if (Date.now() - openedAt < OPEN_GRACE_MS || win.isDestroyed()) return;
    log?.('main.secret_window_dismissed', { step: 'outside' });
    win.close();
  };
  if (how.outside) parent.on('focus', outside);
  win.on('closed', () => {
    if (!parent.isDestroyed()) parent.off('focus', outside);
    drop();
  });
  win.webContents.on('did-fail-load', (_e, code) => log?.('main.secret_window_blank', { step: 'load', code }));
  win.webContents.on('render-process-gone', (_e, d) => log?.('main.secret_window_blank', { step: 'gone', code: String(d.reason).slice(0, 20) }));
  win.webContents.on('unresponsive', () => log?.('main.secret_window_blank', { step: 'unresponsive' }));
  return win;
}
