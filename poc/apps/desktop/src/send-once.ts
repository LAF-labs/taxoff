import type { App, OnBeforeSendHeadersListenerDetails, Session } from 'electron';

const SETTLE_MS = 2_000;
const HOLD_MS = 5_000;
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
const THIS_PC = /^https?:\/\/(127\.0\.0\.1|localhost)(?=[:/])/i;
const toHelper = (d: OnBeforeSendHeadersListenerDetails) => THIS_PC.test(d.url) && !THIS_PC.test(d.webContents?.getURL() ?? '');

type Gated = Pick<Session, 'closeAllConnections'> & { webRequest: Pick<Session['webRequest'], 'onBeforeSendHeaders' | 'onResponseStarted' | 'onErrorOccurred' | 'onBeforeRedirect'> };
interface Open {
  ended: Promise<void>;
  end(): void;
}

/** 새 연결에서도 답 없는 요청을 스스로 다시 보내는 HTTP/2와 QUIC을 끈다(ADR-106). 앱이 준비되기 전에 부른다 */
export function onlyHttp1(a: App): void {
  for (const s of ['disable-http2', 'disable-quic']) a.commandLine.appendSwitch(s);
}

/**
 * 켜 둔 동안 POST처럼 무엇을 바꾸는 요청은 하나씩, 언제나 새 연결로 내보낸다(ADR-106).
 * 홈택스 화면이 이 PC의 인증서 프로그램과 주고받는 요청은 손대지 않는다.
 * Chromium은 이미 열려 있던 연결이 답 없이 끊기면 같은 POST를 스스로 한 번 더 보내고, 새로 연 연결에서는 그러지 않는다.
 */
export class SendOnce {
  private readonly ses: Gated;
  private readonly open = new Map<number, Open>();
  private readonly waiting = new Set<number>();
  private alone: Promise<void> | null = null;
  private on = false;

  constructor(ses: Gated) {
    this.ses = ses;
  }

  set(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    for (const o of this.open.values()) o.end();
    const w = this.ses.webRequest;
    const answered = on ? (d: { id: number }) => this.open.get(d.id)?.end() : null;
    w.onResponseStarted(answered);
    w.onErrorOccurred(on ? (d) => void (this.waiting.delete(d.id) || this.open.get(d.id)?.end()) : null);
    w.onBeforeRedirect(answered);
    w.onBeforeSendHeaders(on ? (d, cb) => (toHelper(d) ? cb({}) : void this.turn(d.id, d.method).then((ok) => cb({ cancel: !ok }))) : null);
  }

  private async turn(id: number, method: string): Promise<boolean> {
    this.waiting.add(id);
    while (this.alone) await this.alone;
    if (READS.has(method.toUpperCase())) {
      if (!this.waiting.delete(id)) return false;
      this.sent(id);
      return true;
    }
    let next!: () => void;
    this.alone = new Promise((r) => (next = r));
    const done = () => {
      this.alone = null;
      next();
    };
    try {
      await within(SETTLE_MS, Promise.all([...this.open.values()].map((o) => o.ended)));
      await this.ses.closeAllConnections();
    } catch {
      this.waiting.delete(id);
      done();
      return false;
    }
    if (!this.waiting.delete(id)) {
      done();
      return false;
    }
    void within(HOLD_MS, this.sent(id)).then(done);
    return true;
  }

  private sent(id: number): Promise<void> {
    let end!: () => void;
    const ended = new Promise<void>((r) => (end = r)).then(() => void this.open.delete(id));
    this.open.set(id, { ended, end });
    return ended;
  }
}

function within(ms: number, p: Promise<unknown>): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise((r) => (timer = setTimeout(r, ms)))]).finally(() => clearTimeout(timer));
}
