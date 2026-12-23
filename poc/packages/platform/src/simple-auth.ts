export const OACX_PROVIDERS: Readonly<Record<string, string>> = {
  kakao: '카카오톡',
  naver: '네이버',
  toss: '토스',
  pass: '통신사PASS',
  kb: '국민인증서',
  shinhan: '신한인증서',
  woori: '우리인증서',
  hana: '하나인증서',
  nh: 'NH인증서',
  ibk: 'IBK인증서',
  kakaobank: '카카오뱅크',
  samsung: '삼성패스',
  banksalad: '뱅크샐러드',
};
export const OACX_CARRIERS: Readonly<Record<string, string>> = { S: 'SKT', K: 'KT', L: 'LGU+', SA: 'SKT알뜰폰', KA: 'KT알뜰폰', LA: 'LGU+알뜰폰' };

export interface SimpleAuthIdentity {
  provider: string;
  name: string;
  birth: string;
  phone: string;
  carrier?: string;
}

export function checkIdentity(d: SimpleAuthIdentity): string | null {
  if (!Object.hasOwn(OACX_PROVIDERS, d.provider)) return 'simple.provider';
  if (typeof d.name !== 'string' || !/^[가-힣A-Za-z][가-힣A-Za-z ]{0,19}$/.test(d.name.trim())) return 'simple.name';
  if (typeof d.birth !== 'string' || !/^(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/.test(d.birth)) return 'simple.birth';
  if (typeof d.phone !== 'string' || !/^01[016789]\d{7,8}$/.test(d.phone)) return 'simple.phone';
  if (d.provider === 'pass' ? !d.carrier || !Object.hasOwn(OACX_CARRIERS, d.carrier) : d.carrier !== undefined) return 'simple.carrier';
  return null;
}

/**
 * 간편인증 창이 지금 어떤 상태인지 읽는 화면 스크립트(정부24와 홈택스가 같은 창을 쓴다). 안내 창이 떠 있으면 [확인]으로 닫고 notice를 돌려준다.
 * sent: 요청을 보내고 [인증 완료]를 기다리는 화면. 승인 전에 [인증 완료]를 누르면 안내 창이 뜨고 이 화면은 그대로 남는다(2026-12-23 정부24 실화면).
 */
export const OACX_STATE_SCRIPT = `((d) => {
  const shown = (e) => e.getClientRects().length > 0;
  const text = (e) => String(e.value || e.textContent || '').replace(/\\s+/g, ' ').trim();
  const close = [...d.querySelectorAll('*')].find((e) => e.children.length === 0 && shown(e) && text(e) === '확인' && (() => {
    for (let p = e.parentElement; p && text(p).length <= 400; p = p.parentElement) if (text(p).includes('인증')) return true;
    return false;
  })());
  if (close) { close.click(); return 'notice'; }
  return [...d.querySelectorAll('button')].some((e) => shown(e) && /인증\\s*완료/.test(text(e))) ? 'sent' : 'open';
})`;
export type OacxState = 'notice' | 'sent' | 'open' | 'gone';
export const OACX_ANSWER_MS = 15_000;

/** [인증 요청]이나 [인증 완료]를 누른 뒤 화면의 답을 기다린다. 시간 안에 답이 없으면 마지막 상태를 돌려준다. */
export async function oacxAnswer(read: () => Promise<OacxState>, until: readonly OacxState[], ms = OACX_ANSWER_MS): Promise<OacxState> {
  const end = Date.now() + ms;
  for (;;) {
    const now = await read();
    if (until.includes(now) || Date.now() > end) return now;
    await new Promise((done) => setTimeout(done, 300));
  }
}
