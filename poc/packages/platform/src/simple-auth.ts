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
