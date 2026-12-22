import fs from 'node:fs/promises';
import path from 'node:path';
import { BrowserWindow, dialog } from 'electron';
import { DocparseError, parsePdfInSandbox, type PdfExtractRun } from './docparse.ts';
import { PickStore } from './pick-store.ts';

const MAX_INPUT = 15 * 1024 * 1024;
const MAX_PASSWORD = 256;
const picks = new PickStore();

export type EngineCall = (method: string, params: Record<string, unknown>) => Promise<unknown>;
/** 그림에서 글자 읽기. 온보딩 등록증 읽기와 같은 길(OS 글자 읽기, 없으면 샌드박스 tesseract). 읽지 못하면 null: 글자 층 결과로 보관하고 확인을 청한다. */
export type DocOcr = (bytes: Uint8Array, o: { password?: string }) => Promise<{ text: string; confidence: number | null } | null>;

export const sandboxPdfOcr = async (bytes: Uint8Array, o: { password?: string }): Promise<{ text: string; confidence: number | null }> => {
  const r = await parsePdfInSandbox(bytes, { password: o.password, ocrPages: 1, forceOcr: true });
  return { text: r.text, confidence: r.ocrConfidence };
};

export type ImportResult =
  | { status: 'imported'; document: unknown; parse: { ms: number; pages: number; totalPages: number; hasTextLayer: boolean; scanned: boolean; ocrConfidence: number | null } | null }
  | { status: 'needs_password' | 'wrong_password'; pickId: string }
  | null;

const extractOf = (x: PdfExtractRun) => ({ text: x.text, pages: x.pages, totalPages: x.totalPages, hasTextLayer: x.hasTextLayer, scanned: x.scanned, ocrConfidence: x.ocrConfidence });

export function cancelPick(id: unknown): void {
  picks.cancel(id);
}

async function readPicked(file: string): Promise<Uint8Array> {
  let fh: fs.FileHandle | null = null;
  try {
    fh = await fs.open(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
    const st = await fh.stat();
    if (!st.isFile() || st.size === 0 || st.size > MAX_INPUT) throw new Error('input_size');
    const buf = Buffer.alloc(MAX_INPUT + 1);
    let n = 0;
    for (let r; n < buf.length && (r = await fh.read(buf, n, buf.length - n, n)).bytesRead > 0; ) n += r.bytesRead;
    if (n === 0 || n > MAX_INPUT) throw new Error('input_size');
    return new Uint8Array(buf.subarray(0, n));
  } catch (e) {
    // eslint-disable-next-line preserve-caught-error
    throw new Error((e as Error).message === 'input_size' ? 'input_size' : 'read_failed');
  } finally {
    await fh?.close().catch(() => {});
  }
}

async function pickFile(filters: Electron.FileFilter[], parent?: BrowserWindow): Promise<{ bytes: Uint8Array; name: string } | null> {
  const owner = parent ?? BrowserWindow.getFocusedWindow();
  const opts: Electron.OpenDialogOptions = { properties: ['openFile'], filters };
  const pick = await (owner ? dialog.showOpenDialog(owner, opts) : dialog.showOpenDialog(opts));
  if (pick.canceled || !pick.filePaths[0]) return null;
  return { bytes: await readPicked(pick.filePaths[0]), name: path.basename(pick.filePaths[0]) };
}

export async function pickFileBytes(filters: Electron.FileFilter[], parent?: BrowserWindow): Promise<Uint8Array | null> {
  return (await pickFile(filters, parent))?.bytes ?? null;
}

function droppedFile(f: unknown): { bytes: Uint8Array; name: string } | null {
  if (!f || typeof f !== 'object') return null;
  const { name, data } = f as { name?: unknown; data?: unknown };
  if (typeof name !== 'string' || typeof data !== 'string') throw new Error('bad_request');
  const bytes = new Uint8Array(Buffer.from(data, 'base64'));
  if (bytes.length === 0 || bytes.length > MAX_INPUT) throw new Error('input_size');
  return { bytes, name: path.basename(name) };
}

const isPdf = (b: Uint8Array) => Buffer.from(b.subarray(0, 1024)).indexOf('%PDF-') >= 0;

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.heic', '.webp', '.gif', '.tif', '.tiff', '.bmp']);

export async function importPdf(params: Record<string, unknown>, engine: EngineCall, ocr: DocOcr, parent?: BrowserWindow, imageOcr?: (bytes: Uint8Array) => Promise<{ text: string; confidence: number | null } | null>): Promise<ImportResult> {
  if (typeof params.password === 'string' && params.password.length > MAX_PASSWORD) throw new Error('password_too_long');
  let bytes: Uint8Array;
  let name: string;
  const pickId = typeof params.pickId === 'string' ? params.pickId : null;
  if (pickId) {
    bytes = picks.retry(pickId, Date.now());
    name = picks.nameOf(pickId);
  } else {
    const got = droppedFile(params.file) ?? (await pickFile([], parent));
    if (!got) return null;
    if (!isPdf(got.bytes)) {
      if (path.extname(got.name).toLowerCase() === '.pdf') throw new Error('not_pdf');
      const read = imageOcr && IMAGE_EXT.has(path.extname(got.name).toLowerCase()) ? await imageOcr(got.bytes) : null;
      return { status: 'imported', document: await engine('document.importFile', { bytes: got.bytes, name: got.name, ...(read ? { ocr: read } : {}) }), parse: null };
    }
    ({ bytes, name } = got);
  }
  const password = typeof params.password === 'string' && params.password ? params.password : undefined;
  try {
    const r = await importBytes(bytes, engine, ocr, password, name);
    if (pickId) picks.cancel(pickId);
    return r;
  } catch (e) {
    if (e instanceof DocparseError && (e.code === 'password_required' || e.code === 'password_incorrect')) {
      if (!pickId) return { status: e.code === 'password_required' ? 'needs_password' : 'wrong_password', pickId: picks.keep(bytes, Date.now(), name) };
      if (picks.wrong(pickId)) return { status: e.code === 'password_required' ? 'needs_password' : 'wrong_password', pickId };
      // eslint-disable-next-line preserve-caught-error
      throw new Error('pick_password_tries');
    }
    if (pickId) picks.cancel(pickId);
    throw e;
  }
}

export async function importBytes(bytes: Uint8Array, engine: EngineCall, ocr: DocOcr, password?: string, name = ''): Promise<Extract<ImportResult, { status: 'imported' }>> {
  const x = await parsePdfInSandbox(bytes, { password, ocrPages: 0 });
  let document = await engine('document.import', { bytes, name, extract: extractOf(x) });
  if ((document as { needsOcr?: boolean } | null)?.needsOcr) document = await engine('document.import', { bytes, name, extract: extractOf(x), ocr: await ocr(bytes, { password }), final: true });
  return { status: 'imported', document, parse: { ms: x.ms, pages: x.pages, totalPages: x.totalPages, hasTextLayer: x.hasTextLayer, scanned: x.scanned, ocrConfidence: x.ocrConfidence } };
}
