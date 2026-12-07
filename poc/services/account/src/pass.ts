/**
 * PASS 본인확인 대행사(ADR-080 결정 1, 8). 공급사 종속 코드는 이 인터페이스 뒤에 둔다(ADR-015).
 * 대행사 계약 전이라 모의 대행사로 운영한다. 계약하면 같은 인터페이스로 붙인다.
 */
export interface PassProvider {
  readonly mode: 'mock' | 'live';
  /** 본인확인 창. 사용자가 휴대폰으로 확인을 마치면 대행사가 returnUrl로 결과를 보낸다(폼 POST). */
  page(o: { txn: string; returnUrl: string; nonce: string }): Promise<{ html: string; csp: string }>;
  /** 대행사가 returnUrl로 보낸 폼에서 거래 번호와 CI를 꺼낸다. 위조·변조·다른 대행사 값이면 null. */
  result(form: Record<string, string>): Promise<{ txn: string; ci: string } | null>;
}

const TXN = /^[A-Za-z0-9_-]{43}$/;
const MOCK_NAME = /^[\p{L}\p{N} ]{1,20}$/u;
const MOCK_SECRET = /^[^\p{Cc}]{8,64}$/u;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const CSS = `body{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;background:#fff;color:#191f28}
main,form{max-width:360px;margin:64px auto;padding:0 24px;display:flex;flex-direction:column;gap:16px}
form{margin:0;padding:0}
h1{font-size:22px;margin:0}p{margin:0;color:#4e5968;font-size:15px}
input{font:inherit;font-size:17px;padding:14px;border:1px solid #d1d6db;border-radius:12px}
button{font:inherit;font-size:17px;font-weight:600;padding:16px;border:0;border-radius:12px;background:#3182f6;color:#fff;cursor:pointer}`;

export const passPageCsp = (nonce: string, extra = '') => `default-src 'none'; style-src 'nonce-${nonce}'${extra}; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;

/**
 * 모의 대행사. 이름과 비밀 단어가 신원이다(CI = "mock:" + 이름 + 0x00 + 비밀 단어). 둘 다 같아야 같은 계정이다.
 * 비밀 단어를 모르면 남의 계정에 들어가지 못하고, 이름이 같은 두 사람이 한 계정이 되지 않는다.
 */
export class MockPassProvider implements PassProvider {
  readonly mode = 'mock' as const;

  async page(o: { txn: string; returnUrl: string; nonce: string }): Promise<{ html: string; csp: string }> {
    const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>본인 확인</title><style nonce="${esc(o.nonce)}">${CSS}</style></head><body><main>
<h1>본인 확인</h1><p>비밀 단어는 PIN을 잊었을 때 다시 넣어요.</p>
<form method="post" action="${esc(o.returnUrl)}"><input type="hidden" name="txn" value="${esc(o.txn)}">
<input name="name" required maxlength="20" autocomplete="off" placeholder="이름" aria-label="이름">
<input name="secret" type="password" required minlength="8" maxlength="64" autocomplete="off" placeholder="비밀 단어 8자 이상" aria-label="비밀 단어"><button type="submit" data-pass="confirm">확인</button></form>
</main></body></html>`;
    return { html, csp: passPageCsp(o.nonce) };
  }

  async result(form: Record<string, string>): Promise<{ txn: string; ci: string } | null> {
    const txn = form.txn ?? '';
    const name = (form.name ?? '').normalize('NFC').trim();
    const secret = (form.secret ?? '').normalize('NFC');
    if (!TXN.test(txn) || !MOCK_NAME.test(name) || !MOCK_SECRET.test(secret)) return null;
    return { txn, ci: `mock:${name}\u0000${secret}` };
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
