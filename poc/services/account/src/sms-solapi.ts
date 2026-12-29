import { createHmac, randomBytes } from 'node:crypto';
import { InternalClient } from '@sax/svc-shared';
import { SMS } from './constants.ts';
import type { SmsSender } from './pass-sms.ts';

/** 룸 호스트가 솔라피 응답을 돌려주는 모양. status 0은 룸 호스트가 솔라피에 닿지 못했다는 뜻이다 */
interface Forwarded {
  status: number;
  body: unknown;
}

/** 문자 실패. 갔는지 모르면 다시 보내지 않는다(retryable false). 같은 문자가 두 번 갈 수 있다 */
export class SmsError extends Error {
  readonly retryable: boolean;
  constructor(kind: string) {
    super(`solapi_${kind}`);
    this.retryable = kind === 'rejected' || kind === 'auth_failed';
  }
}

const fail = (name: string): never => {
  throw new Error(`config_${name}`);
};

/**
 * 솔라피 문자(ADR-080 개정 2026-12-21). 솔라피 문자 키는 등록한 고정 IP에서만 받으므로 룸 호스트의 `/internal/v1/solapi`를 거친다(내부 서명 호출).
 * 솔라피 서명(HMAC-SHA256 apiKey·date·salt)은 여기서 만들고 비밀은 넘기지 않는다. 룸 호스트는 그 요청을 api.solapi.com에 그대로 넘기기만 한다.
 */
export class SolapiSms implements SmsSender {
  private readonly apiKey: string;
  private readonly secret: string;
  private readonly sender: string;
  private readonly relay: InternalClient;
  private readonly now: () => number;
  private readonly onEvent: (name: string) => void;

  constructor(o: { apiKey: string; apiSecret: string; sender: string; relay: InternalClient; now?: () => number; onEvent?: (name: string) => void }) {
    if (!/^[A-Za-z0-9]{8,64}$/.test(o.apiKey)) fail('SOLAPI_API_KEY');
    if (!/^[A-Za-z0-9]{16,128}$/.test(o.apiSecret)) fail('SOLAPI_API_SECRET');
    if (!/^0[0-9]{8,10}$/.test(o.sender)) fail('SOLAPI_SENDER');
    this.apiKey = o.apiKey;
    this.secret = o.apiSecret;
    this.sender = o.sender;
    this.relay = o.relay;
    this.now = o.now ?? Date.now;
    this.onEvent = o.onEvent ?? (() => undefined);
  }

  static fromEnv(env: NodeJS.ProcessEnv, internalKey: Buffer, extra: { fetchFn?: typeof fetch; onEvent?: (name: string) => void } = {}): SolapiSms {
    const need = (n: string) => env[n] || fail(n);
    const relay = new InternalClient({ base: need('RELAY_INTERNAL_URL'), key: internalKey, fetchFn: extra.fetchFn, timeoutMs: SMS.sendTimeoutMs });
    return new SolapiSms({ apiKey: need('SOLAPI_API_KEY'), apiSecret: need('SOLAPI_API_SECRET'), sender: need('SOLAPI_SENDER').replace(/-/g, ''), relay, onEvent: extra.onEvent });
  }

  toJSON(): unknown {
    return { provider: 'solapi' };
  }

  async send(to: string, text: string): Promise<void> {
    const r = await this.call('send', { messages: [{ to, from: this.sender, text }] });
    const failed = (r.body as { failedMessageList?: unknown } | null)?.failedMessageList;
    if (r.status === 200 && !Array.isArray(failed)) this.fault('unavailable');
    if (r.status === 200 && (failed as unknown[]).length === 0) {
      this.onEvent('account.solapi.sent');
      return;
    }
    this.fault(r.status === 200 ? 'rejected' : this.kind(r.status));
  }

  /** 남은 돈(원, 포인트 포함). 키가 30일 안 쓰이면 꺼지므로 하루 한 번 이것으로 키를 쓴다 */
  async balance(): Promise<number> {
    const r = await this.call('balance');
    const b = r.body as { balance?: unknown; point?: unknown } | null;
    if (r.status !== 200 || typeof b?.balance !== 'number') return this.fault(r.status === 200 ? 'rejected' : this.kind(r.status));
    return b.balance + (typeof b.point === 'number' ? b.point : 0);
  }

  private async call(op: 'send' | 'balance', body?: unknown): Promise<Forwarded> {
    let res: Response;
    try {
      res = await this.relay.request('POST', '/internal/v1/solapi', { op, auth: this.auth(), ...(body === undefined ? {} : { body }) });
    } catch {
      return this.fault('unavailable');
    }
    const out = (await res.json().catch(() => null)) as Forwarded | null;
    if (res.status !== 200 || typeof out?.status !== 'number') return this.fault('relay');
    return out;
  }

  private kind(status: number): string {
    return status === 0 || status >= 500 ? 'unavailable' : status === 401 || status === 403 ? 'auth_failed' : 'rejected';
  }

  private fault(kind: string): never {
    this.onEvent(`account.solapi.${kind}`);
    throw new SmsError(kind);
  }

  private auth(): string {
    const date = new Date(this.now()).toISOString().replace(/\.[0-9]{3}Z$/, 'Z');
    const salt = randomBytes(16).toString('hex');
    const signature = createHmac('sha256', this.secret).update(date + salt).digest('hex');
    return `HMAC-SHA256 apiKey=${this.apiKey}, date=${date}, salt=${salt}, signature=${signature}`;
  }
}
