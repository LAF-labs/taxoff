import type { PortLike } from '@sax/platform';

const PDF_TEXT_TIMEOUT_MS = 30_000;
const ID_MAX = 2 ** 31 - 1;

/** PDF의 글자 층을 앱의 격리 창에 물어 읽는다. 글자는 이 PC 안에서만 오가고, 못 읽으면 null. */
export function portPdfText(port: PortLike, o: { timeoutMs?: number } = {}): (bytes: Uint8Array) => Promise<string | null> {
  const timeoutMs = o.timeoutMs ?? PDF_TEXT_TIMEOUT_MS;
  const pending = new Map<number, { done: (t: string | null) => void; timer: ReturnType<typeof setTimeout> }>();
  let next = 1;
  const settle = (id: number, text: string | null): void => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    clearTimeout(p.timer);
    p.done(text);
  };
  port.onMessage((raw) => {
    const m = raw as { t?: unknown; id?: unknown; text?: unknown } | null;
    if (!m || typeof m !== 'object' || m.t !== 'pdf.text.result' || typeof m.id !== 'number') return;
    settle(m.id, typeof m.text === 'string' ? m.text : null);
  });
  return (bytes) => {
    const id = next;
    next = next >= ID_MAX ? 1 : next + 1;
    return new Promise((done) => {
      const timer = setTimeout(() => settle(id, null), timeoutMs);
      timer.unref?.();
      pending.set(id, { done, timer });
      port.postMessage({ t: 'pdf.text', id, bytes });
    });
  };
}
