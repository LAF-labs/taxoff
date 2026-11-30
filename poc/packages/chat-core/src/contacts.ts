/**
 * 대화가 안내하는 공공기관 상담 번호. 앱이 가진 표에서만 나온다(모델은 기관 이름만 고르고 번호는 슬롯으로 채운다, ADR-076).
 * 출처(2026-11-30 확인): 홈택스 첫 화면 아래 "국세상담센터 126 상담시간 평일 09시 - 18시", gov.kr 콜센터 안내 "1588-2188 (09:00 ~ 18:00 평일)",
 * 110.go.kr "국번없이 110, 365일 24시간", nhis.or.kr "대표전화 1577-1000(유료, 평일 09시~18시)".
 */
export const OFFICIAL_CONTACTS = {
  nts: { name: '국세청 국세상담센터', phone: '126', hours: '평일 9시부터 18시까지' },
  gov24: { name: '정부24 콜센터', phone: '1588-2188', hours: '평일 9시부터 18시까지' },
  civil: { name: '정부민원안내콜센터', phone: '110', hours: '365일 24시간' },
  nhis: { name: '국민건강보험공단 고객센터', phone: '1577-1000', hours: '평일 9시부터 18시까지' },
} as const;
export type OfficialOrg = keyof typeof OFFICIAL_CONTACTS;
export const OFFICIAL_ORGS = Object.keys(OFFICIAL_CONTACTS) as OfficialOrg[];
