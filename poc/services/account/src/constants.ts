const H = 3600_000;
const D = 24 * H;

export const ACCOUNT = {
  sessionTtlMs: H,
  deleteGraceDays: 7,
} as const;

/** 알림 메일 발송 큐(notice_outbox). 응답 경로 밖에서 보낸다(ADR-038 (b)·(d)) */
export const NOTICE = {
  batch: 50,
  leaseMs: 5 * 60_000,
  retryBaseMs: 5 * 60_000,
  retryMaxMs: 6 * H,
  maxAttempts: 8,
} as const;

export const DEVICE = {
  maxDesktops: 2,
  maxMobiles: 3,
  churnWindowDays: 30,
  churnDesktop: 5,
  pendingTtlDays: 7,
  deviceTokensPerHour: 60,
  lastSeenWriteMs: 10 * 60_000,
  deviceTokenAttemptsPerIpHour: 600,
  stopsPerDeviceDay: 5,
} as const;

/** PASS 본인확인(ADR-080 결정 1, 5). 확인 한 번마다 대행사 비용이 든다 */
export const PASS = {
  ttlMs: 10 * 60_000,
  unlockFreshMs: 5 * 60_000,
  /** PC를 기기 목록에 넣는 세션은 방금 PASS로 받은 것만(결정 4) */
  enrollFreshMs: 10 * 60_000,
  startsPerIpHour: 20,
  returnsPerIpHour: 40,
  redeemsPerIpHour: 8000,
  /** 번호 바꾸기는 창을 연 10분 동안 1.5초마다 묻는다 */
  redeemsPerDeviceHour: 1200,
  sharePutsPerDeviceHour: 30,
  unlocksPerDeviceHour: 5,
} as const;

/** 문자 본인 확인(ADR-080 개정 2026-12-21). 받기 한도는 솔라피 문자 요금(통당 18원)을 막는 값이다 */
export const SMS = {
  codeTtlMs: 3 * 60_000,
  triesPerCode: 5,
  sendsPerTxn: 5,
  sendsPerPhoneHour: 5,
  sendsPerPhoneDay: 10,
  sendsPerDay: 300,
  /** 하루 상한은 가입이 끝난 계정 수만큼 늘어난다. 문자만 받고 가입하지 않는 요청은 상한을 올리지 못한다 */
  sendsPerSignup: 5,
  noticeFromHour: 9,
  noticeUntilHour: 20,
  sendTimeoutMs: 10_000,
  lowBalanceWon: 3000,
} as const;

/** 발급 잠금(ADR-048 결정 7) */
export const ISSUE_LOCK = {
  ttlMs: 90_000,
  callsPerDeviceHour: 1200,
} as const;

/**
 * 세금계산서 PDF 메일(대표 결정 2026-11-24). PDF는 보내는 동안만 메모리에 있고 저장하지 않는다.
 * PDF 상한은 품목 16줄·모든 칸을 서로 다른 한글로 채운 양식(재어 보니 약 314KB)보다 넉넉하게 잡는다.
 * 구독하지 않은 계정은 하루 상한이 낮다. 거래처는 홈택스가 보내는 발급 메일을 따로 받는다.
 */
export const INVOICE_MAIL = {
  pdfMaxBytes: 512 * 1024,
  bodyMaxBytes: 720_000,
  perAccountDay: 300,
  perUnpaidAccountDay: 50,
  perApprovalDay: 5,
  allAccountsDay: 3000,
  perDeviceHour: 120,
} as const;

/** 의견 보내기. 메일로 팀에 넘기고 저장하지 않는다. 화면 사진은 PNG·JPEG, 앱 기록은 보낸 기기가 거른 글 */
export const FEEDBACK = {
  to: 'contact@laf-co.com',
  noteMaxChars: 2000,
  shotMaxBytes: 1_500_000,
  logsMaxChars: 200_000,
  bodyMaxBytes: 2_400_000,
  perDeviceHour: 5,
  perAccountDay: 20,
} as const;

export const PROFILE = {
  slotMax: 2,
  rebindMinDays: 90,
} as const;

/** 카드 정기결제(빌링키 PG, 토스페이먼츠 자동결제) */
export const BILLING = {
  /** 청구 함수(60초) 안에서 새 청구를 시작하는 시간. 마지막 한 건이 토스 응답 제한 두 번(15초씩)을 다 써도 끝난다 */
  chargeRunMs: 25_000,
  chargeBatch: 200,
  chargeLeaseMs: 15 * 60_000,
  retryAfterMs: D,
  maxFailedCharges: 3,
  orderName: '택스오프 월 구독',
  trialMonths: 1,
  /** 무료가 끝나기 이만큼 전부터 카드를 받고, 앱과 문자로 한 번 묻는다 */
  askBeforeMs: 7 * D,
  refundWindowMs: 7 * D,
  pastDueGraceMs: 3 * D,
  refundSettleAfterMs: 5 * 60_000,
  refundSettleForMs: 14 * D,
} as const;

/** 회원 정보(ADR-108) */
export const MEMBER = {
  noticeMs: 30 * D,
  payerKeepYears: 5,
  leftPhoneKeepMs: 365 * D,
  blockedKeepMs: 7 * D,
  consent: 'member-info-1',
  businessPutsPerDeviceDay: 60,
} as const;

export const MS = { H, D };
