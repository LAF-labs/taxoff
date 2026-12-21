import { randomInt } from 'node:crypto';
import { hmacHex, safeEqual, type Limiter } from '@sax/svc-shared';
import { MS, PASS, SMS } from './constants.ts';
import { CSS, esc, passPageCsp, type PassPage, type PassPageOpts, type PassProvider } from './pass.ts';

/** 문자 한 통을 보낸다. 받는 쪽이 받지 못하게 된 것이 확실하면 던진다. */
export interface SmsSender {
  send(to: string, text: string): Promise<void>;
}

const PHONE = /^01[016789][0-9]{7,8}$/;
const CODE = /^[0-9]{6}$/;
const ST = /^[0-9a-f]{64}$/;
const EXP = /^[0-9]{13}$/;

function phoneDigits(s: string): string | null {
  const d = s.replace(/[\s-]/g, '');
  return PHONE.test(d) ? d : null;
}

const shown = (d: string) => (d.length === 11 ? `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}` : `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`);

/**
 * PASS 계약 전 임시 본인 확인(ADR-080 개정 2026-12-21): 휴대폰으로 받은 6자리를 넣는다. CI는 "phone:" + 숫자만 남긴 번호다.
 * 보낸 인증번호는 어디에도 저장하지 않고, 창의 숨은 칸에 HMAC(거래·번호·인증번호·만료)만 실어 확인 때 다시 계산해 맞춘다.
 */
export class SmsPassProvider implements PassProvider {
  readonly mode = 'sms' as const;
  private readonly sms: SmsSender;
  private readonly limiter: Limiter;
  private readonly key: Buffer;
  private readonly now: () => number;
  private readonly onEvent: (name: string) => void;

  constructor(o: { sms: SmsSender; limiter: Limiter; ciKey: Buffer; now?: () => number; onEvent?: (name: string) => void }) {
    this.sms = o.sms;
    this.limiter = o.limiter;
    this.key = o.ciKey;
    this.now = o.now ?? Date.now;
    this.onEvent = o.onEvent ?? (() => undefined);
  }

  async page(o: PassPageOpts): Promise<PassPage> {
    return this.phonePage(o, '', '');
  }

  async result(form: Record<string, string>, o: PassPageOpts): Promise<{ txn: string; ci: string } | PassPage | null> {
    if (form.txn !== o.txn) return null;
    if (form.step === 'send') return this.send(o, form.phone ?? '');
    if (form.step !== 'verify') return null;
    const phone = form.phone ?? '';
    const [code, st, exp] = [form.code ?? '', form.st ?? '', form.exp ?? ''];
    if (!PHONE.test(phone) || !ST.test(st) || !EXP.test(exp)) return null;
    if (Number(exp) <= this.now() || !(await this.limiter.hit(`sms:try:${st}`, SMS.triesPerCode, SMS.codeTtlMs)).ok) return this.phonePage(o, shown(phone), '인증번호를 다시 받아 주세요');
    if (!CODE.test(code) || !safeEqual(st, this.seal(o.txn, phone, code, exp))) return this.codePage(o, phone, st, exp, '인증번호가 달라요');
    return { txn: o.txn, ci: `phone:${phone}` };
  }

  private async send(o: PassPageOpts, typed: string): Promise<PassPage> {
    const phone = phoneDigits(typed);
    if (!phone) return this.phonePage(o, typed.slice(0, 13), '휴대폰 번호를 확인해 주세요');
    const p = hmacHex(this.key, 'SAX-pass-sms-limit-v1', '\u0000', phone).slice(0, 32);
    const hits = [
      [`sms:txn:${o.txn}`, SMS.sendsPerTxn, PASS.ttlMs],
      [`sms:ph:${p}`, SMS.sendsPerPhoneHour, MS.H],
      [`sms:pd:${p}`, SMS.sendsPerPhoneDay, MS.D],
      ['sms:all', SMS.sendsPerDay, MS.D],
    ] as const;
    for (const [key, n, ms] of hits) {
      if (!(await this.limiter.hit(key, n, ms)).ok) {
        this.onEvent(key === 'sms:all' ? 'account.sms_daily_cap' : 'account.sms_rate_limited');
        return this.phonePage(o, shown(phone), '잠시 뒤 다시 받아 주세요');
      }
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const exp = String(this.now() + SMS.codeTtlMs);
    try {
      await this.sms.send(phone, `[택스오프] 인증번호 ${code}`);
    } catch {
      this.onEvent('account.sms_send_failed');
      return this.phonePage(o, shown(phone), '잠시 뒤 다시 받아 주세요');
    }
    this.onEvent('account.sms_sent');
    return this.codePage(o, phone, this.seal(o.txn, phone, code, exp), exp, '');
  }

  private seal(txn: string, phone: string, code: string, exp: string): string {
    return hmacHex(this.key, 'SAX-pass-sms-code-v1', '\u0000', txn, '\u0000', phone, '\u0000', code, '\u0000', exp);
  }

  private phonePage(o: PassPageOpts, value: string, warn: string): PassPage {
    return this.html(
      o,
      `<form method="post" action="${esc(o.returnUrl)}"><input type="hidden" name="txn" value="${esc(o.txn)}"><input type="hidden" name="step" value="send">
<input name="phone" value="${esc(value)}" required maxlength="13" inputmode="numeric" autocomplete="tel" placeholder="휴대폰 번호" aria-label="휴대폰 번호" autofocus>${warn ? `<p class="warn">${esc(warn)}</p>` : ''}
<button type="submit">인증번호 받기</button></form>`,
    );
  }

  private codePage(o: PassPageOpts, phone: string, st: string, exp: string, warn: string): PassPage {
    const hidden = (n: string, v: string) => `<input type="hidden" name="${n}" value="${esc(v)}">`;
    return this.html(
      o,
      `<form class="row" method="post" action="${esc(o.returnUrl)}">${hidden('txn', o.txn)}${hidden('step', 'send')}
<input name="phone" value="${esc(shown(phone))}" required maxlength="13" inputmode="numeric" autocomplete="tel" aria-label="휴대폰 번호"><button type="submit">다시 받기</button></form>
<form method="post" action="${esc(o.returnUrl)}">${hidden('txn', o.txn)}${hidden('step', 'verify')}${hidden('phone', phone)}${hidden('st', st)}${hidden('exp', exp)}
<input name="code" required maxlength="6" inputmode="numeric" autocomplete="one-time-code" placeholder="인증번호 6자리" aria-label="인증번호" autofocus>${warn ? `<p class="warn">${esc(warn)}</p>` : ''}
<button type="submit" data-pass="confirm">확인</button></form>`,
    );
  }

  private html(o: PassPageOpts, body: string): PassPage {
    const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>본인 확인</title><style nonce="${esc(o.nonce)}">${CSS}</style></head><body><main>
<h1>본인 확인</h1>
${body}
</main></body></html>`;
    return { html, csp: passPageCsp(o.nonce) };
  }
}
