import { randomInt } from 'node:crypto';
import { hmacHex, safeEqual, sha256hex, type Limiter } from '@sax/svc-shared';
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
export const MEMBER_NAME = /^[^\p{Cc}\p{Cf}<>]{1,40}$/u;
const MEMBER_NOTE = '이름, 휴대폰 번호, 사업자번호는 회원 확인과 연락에 써요. 탈퇴하면 지우고, 결제한 분 것만 5년 보관해요.';

function phoneDigits(s: string): string | null {
  const d = s.replace(/[\s-]/g, '');
  return PHONE.test(d) ? d : null;
}

export const phoneCi = (typed: string): string | null => {
  const d = phoneDigits(typed);
  return d && `phone:${d}`;
};

export const REVIEW_CI = 'review-login';
export const reviewLoginHash = (id: string, password: string): string => sha256hex(`${id}\u0000${password}`);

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
  private readonly signupsToday: () => Promise<number>;
  private readonly reviewLogin: string | undefined;

  constructor(o: { sms: SmsSender; limiter: Limiter; ciKey: Buffer; signupsToday: () => Promise<number>; reviewLogin?: string; now?: () => number; onEvent?: (name: string) => void }) {
    this.sms = o.sms;
    this.limiter = o.limiter;
    this.key = o.ciKey;
    this.signupsToday = o.signupsToday;
    this.reviewLogin = o.reviewLogin;
    this.now = o.now ?? Date.now;
    this.onEvent = o.onEvent ?? (() => undefined);
  }

  async page(o: PassPageOpts): Promise<PassPage> {
    return this.phonePage(o, '', '', '');
  }

  async result(form: Record<string, string>, o: PassPageOpts): Promise<{ txn: string; ci: string; name?: string } | PassPage | null> {
    if (form.txn !== o.txn) return null;
    const name = o.ask === 'name' ? (form.name ?? '').normalize('NFC').trim() : '';
    if (form.step === 'send') {
      if (o.ask === 'name' && !MEMBER_NAME.test(name)) return this.phonePage(o, name, (form.phone ?? '').slice(0, 13), '이름을 확인해 주세요');
      const r = await this.sendCode(o.txn, form.phone ?? '');
      return 'warn' in r ? this.phonePage(o, name, r.shown, r.warn) : this.codePage(o, name, r.phone, r.st, r.exp, '');
    }
    if (form.step === 'id') {
      const r = this.checkReviewLogin(form.id ?? '', form.password ?? '');
      return r && ('ci' in r ? { txn: o.txn, ci: r.ci } : this.phonePage(o, '', '', '', r.warn));
    }
    if (form.step !== 'verify') return null;
    const r = await this.checkCode(o.txn, { phone: form.phone ?? '', code: form.code ?? '', st: form.st ?? '', exp: form.exp ?? '' });
    if (!r) return null;
    if ('ci' in r) return { txn: o.txn, ci: r.ci, ...(MEMBER_NAME.test(name) ? { name } : {}) };
    return r.again ? this.phonePage(o, name, shown(form.phone!), r.warn) : this.codePage(o, name, form.phone!, form.st!, form.exp!, r.warn);
  }

  /** 맞는 번호면 6자리를 보내고 확인에 쓸 봉인(st)과 만료를 준다. 아니면 다시 넣을 번호와 안내 글. */
  async sendCode(txn: string, typed: string): Promise<{ phone: string; st: string; exp: string } | { shown: string; warn: string }> {
    const phone = phoneDigits(typed);
    if (!phone) return { shown: typed.slice(0, 13), warn: '휴대폰 번호를 확인해 주세요' };
    const p = hmacHex(this.key, 'SAX-pass-sms-limit-v1', '\u0000', phone).slice(0, 32);
    const hits = [
      [`sms:txn:${txn}`, SMS.sendsPerTxn, PASS.ttlMs],
      [`sms:ph:${p}`, SMS.sendsPerPhoneHour, MS.H],
      [`sms:pd:${p}`, SMS.sendsPerPhoneDay, MS.D],
      ['sms:all', SMS.sendsPerDay + SMS.sendsPerSignup * (await this.signupsToday()), MS.D],
    ] as const;
    for (const [key, n, ms] of hits) {
      if (!(await this.limiter.hit(key, n, ms)).ok) {
        this.onEvent(key === 'sms:all' ? 'account.sms_daily_cap' : 'account.sms_rate_limited');
        return { shown: shown(phone), warn: '잠시 뒤 다시 받아 주세요' };
      }
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const exp = String(this.now() + SMS.codeTtlMs);
    try {
      await this.sms.send(phone, `[택스오프] 인증번호 ${code}`);
    } catch {
      this.onEvent('account.sms_send_failed');
      return { shown: shown(phone), warn: '잠시 뒤 다시 받아 주세요' };
    }
    this.onEvent('account.sms_sent');
    return { phone, st: this.seal(txn, phone, code, exp), exp };
  }

  /** 받은 6자리를 맞춘다. 맞으면 CI, 틀리면 안내 글(again이면 번호부터 다시), 모양이 틀리면 null. */
  async checkCode(txn: string, f: { phone: string; code: string; st: string; exp: string }): Promise<{ ci: string } | { warn: string; again: boolean } | null> {
    if (!PHONE.test(f.phone) || !ST.test(f.st) || !EXP.test(f.exp)) return null;
    if (Number(f.exp) <= this.now() || !(await this.limiter.hit(`sms:try:${f.st}`, SMS.triesPerCode, SMS.codeTtlMs)).ok) return { warn: '인증번호를 다시 받아 주세요', again: true };
    if (!CODE.test(f.code) || !safeEqual(f.st, this.seal(txn, f.phone, f.code, f.exp))) return { warn: '인증번호가 달라요', again: false };
    return { ci: phoneCi(f.phone)! };
  }

  checkReviewLogin(id: string, password: string): { ci: string } | { warn: string } | null {
    if (this.reviewLogin === undefined) return null;
    const ok = safeEqual(this.reviewLogin, reviewLoginHash(id, password));
    this.onEvent(ok ? 'account.review_login_ok' : 'account.review_login_failed');
    return ok ? { ci: REVIEW_CI } : { warn: '아이디나 비밀번호가 달라요' };
  }

  private seal(txn: string, phone: string, code: string, exp: string): string {
    return hmacHex(this.key, 'SAX-pass-sms-code-v1', '\u0000', txn, '\u0000', phone, '\u0000', code, '\u0000', exp);
  }

  private phonePage(o: PassPageOpts, name: string, value: string, warn: string, idWarn = ''): PassPage {
    return this.html(
      o,
      `<form method="post" action="${esc(o.returnUrl)}"><input type="hidden" name="txn" value="${esc(o.txn)}"><input type="hidden" name="step" value="send">
${o.ask === 'name' ? `<input name="name" value="${esc(name)}" required maxlength="40" autocomplete="name" placeholder="이름" aria-label="이름" autofocus>\n` : ''}<input name="phone" value="${esc(value)}" required maxlength="13" inputmode="numeric" autocomplete="tel" placeholder="휴대폰 번호" aria-label="휴대폰 번호"${o.ask === 'name' ? '' : ' autofocus'}>${warn ? `<p class="warn">${esc(warn)}</p>` : ''}
${o.ask ? `<p class="note">${MEMBER_NOTE}</p>\n` : ''}<button type="submit">${o.ask ? '동의하고 인증번호 받기' : '인증번호 받기'}</button></form>${this.reviewLogin === undefined ? '' : this.idForm(o, idWarn)}`,
    );
  }

  private idForm(o: PassPageOpts, warn: string): string {
    return `<details${warn ? ' open' : ''}><summary>아이디로 로그인</summary><form method="post" action="${esc(o.returnUrl)}"><input type="hidden" name="txn" value="${esc(o.txn)}"><input type="hidden" name="step" value="id">
<input name="id" required maxlength="40" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="아이디" aria-label="아이디">
<input name="password" type="password" required maxlength="80" autocomplete="current-password" placeholder="비밀번호" aria-label="비밀번호">${warn ? `<p class="warn">${esc(warn)}</p>` : ''}
<button type="submit">로그인</button></form></details>`;
  }

  private codePage(o: PassPageOpts, name: string, phone: string, st: string, exp: string, warn: string): PassPage {
    const hidden = (n: string, v: string) => `<input type="hidden" name="${n}" value="${esc(v)}">`;
    return this.html(
      o,
      `<form class="row" method="post" action="${esc(o.returnUrl)}">${hidden('txn', o.txn)}${hidden('step', 'send')}${name ? hidden('name', name) : ''}
<input name="phone" value="${esc(shown(phone))}" required maxlength="13" inputmode="numeric" autocomplete="tel" aria-label="휴대폰 번호"><button type="submit">다시 받기</button></form>
<form method="post" action="${esc(o.returnUrl)}">${hidden('txn', o.txn)}${hidden('step', 'verify')}${name ? hidden('name', name) : ''}${hidden('phone', phone)}${hidden('st', st)}${hidden('exp', exp)}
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
