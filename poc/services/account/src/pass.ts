/**
 * PASS 본인확인 대행사(ADR-080 결정 1, 8). 공급사 종속 코드는 이 인터페이스 뒤에 둔다(ADR-015).
 * 대행사 계약 전이라 모의 대행사와 문자 확인(pass-sms.ts)만 있다. 계약하면 같은 인터페이스로 붙인다.
 */
export interface PassProvider {
  readonly mode: 'mock' | 'sms' | 'live';
  /** 본인확인 창. 사용자가 휴대폰으로 확인을 마치면 대행사가 returnUrl로 결과를 보낸다(폼 POST). */
  page(o: PassPageOpts): Promise<PassPage>;
  /**
   * 창이 returnUrl로 보낸 폼. 확인이 끝났으면 거래 번호와 CI, 단계가 남았으면 다음 화면, 위조·변조·다른 대행사 값이면 null.
   * 서비스는 창 키와 거래(열려 있고 아직 끝나지 않음)를 확인한 뒤에만 부른다.
   */
  result(form: Record<string, string>, o: PassPageOpts): Promise<{ txn: string; ci: string; name?: string } | PassPage | null>;
}

export interface PassPageOpts {
  txn: string;
  returnUrl: string;
  nonce: string;
  /** 회원 정보에 동의를 받는 창(ADR-108). name이면 이름 칸도 둔다. */
  ask?: 'phone' | 'name' | null;
}

export interface PassPage {
  html: string;
  csp: string;
}

const TXN = /^[A-Za-z0-9_-]{43}$/;
const MOCK_NAME = /^[\p{L}\p{N}][\p{L}\p{N} .'’-]{0,19}$/u;

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const CSS = `body{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;background:#fff;color:#191f28}
main,form{max-width:360px;margin:64px auto;padding:0 24px;display:flex;flex-direction:column;gap:16px}
form{margin:0;padding:0}
h1{font-size:22px;margin:0}p{margin:0;color:#4e5968;font-size:15px}
input{font:inherit;font-size:17px;padding:14px;border:1px solid #d1d6db;border-radius:12px}
input:focus{outline:none;border-color:#4e5968}
button{font:inherit;font-size:17px;font-weight:600;padding:16px;border:0;border-radius:12px;background:#3182f6;color:#fff;cursor:pointer}
.row{flex-direction:row;align-items:center;gap:8px;border:1px solid #d1d6db;border-radius:12px;padding:0 6px 0 14px}
.row:focus-within{border-color:#4e5968}
.row input{flex:1;min-width:0;border:0;padding:14px 0}
.row button{font-size:15px;padding:8px 10px;border-radius:8px;background:#f3f4f5;color:#4e5968}
.warn{color:#8a5a0b;font-size:14px;margin:-8px 0 0 4px}
.note{font-size:14px;word-break:keep-all}
summary{padding:12px 0;list-style:none;text-align:center;color:#4e5968;font-size:15px;cursor:pointer}summary::-webkit-details-marker{display:none}`;

export const passPageCsp = (nonce: string, extra = '') => `default-src 'none'; style-src 'nonce-${nonce}'${extra}; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;

/** 모의 대행사. 창에서 적은 이름이 CI가 된다(CI = "mock:" + 띄어쓰기를 뺀 소문자 이름). 계정은 이 CI와 앱 설치의 비밀로 찾는다(ADR-080 결정 8). */
export class MockPassProvider implements PassProvider {
  readonly mode = 'mock' as const;

  async page(o: PassPageOpts): Promise<PassPage> {
    const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>본인 확인</title><style nonce="${esc(o.nonce)}">${CSS}</style></head><body><main>
<h1>본인 확인</h1>
<form method="post" action="${esc(o.returnUrl)}"><input type="hidden" name="txn" value="${esc(o.txn)}">
<input name="name" required maxlength="20" autocomplete="off" placeholder="실명" aria-label="실명"><button type="submit" data-pass="confirm">확인</button></form>
</main></body></html>`;
    return { html, csp: passPageCsp(o.nonce) };
  }

  async result(form: Record<string, string>): Promise<{ txn: string; ci: string } | null> {
    const txn = form.txn ?? '';
    const name = (form.name ?? '').normalize('NFC').trim();
    if (!TXN.test(txn) || !MOCK_NAME.test(name)) return null;
    return { txn, ci: `mock:${name.replace(/\s+/g, '').toLowerCase()}` };
  }
}

/** 확인을 마친 창. 앱의 창이 이 주소에 닿으면 창을 닫고 결과를 가져간다(data-pass로 상태를 읽는다). */
export function passDonePage(state: 'done' | 'failed' | 'expired', nonce: string): string {
  const [title, body] =
    state === 'done' ? ['확인했어요', '앱으로 돌아가요.'] : state === 'expired' ? ['시간이 지났어요', '앱에서 다시 시작해 주세요.'] : ['확인하지 못했어요', '앱에서 다시 시작해 주세요.'];
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style nonce="${esc(nonce)}">${CSS}</style></head><body><main data-pass="${state}">
<h1>${title}</h1><p>${body}</p></main></body></html>`;
}

export const isPassTxn = (s: string) => TXN.test(s);

/** 확인을 시작한 앱의 창만 내는 쿠키. 그 거래의 창 키(passWindowKey)가 실려야 창을 주고 결과를 받는다. */
export const PASS_WINDOW_COOKIE = 'sax_pass_window';

/** 쿠키 머리글에서 창 키를 꺼낸다. 없으면 빈 문자열. */
export function passWindowCookie(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header.join('; ') : (header ?? '');
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === PASS_WINDOW_COOKIE) return part.slice(i + 1).trim();
  }
  return '';
}
