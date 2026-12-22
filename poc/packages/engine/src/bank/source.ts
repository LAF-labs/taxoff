/** 원천에 넘기는 계좌. number는 계좌번호 전체(숫자만): 자동 조회 요청에 필요하다. 로그·이벤트에 쓰지 않는다. 로그인 정보(connectedId 등)는 원천이 금고에서 따로 갖는다 */
export interface SourceAccount {
  id: string;
  profileId: string;
  bank: string;
  number: string;
  last4: string;
}

/** 'YYYY-MM-DD'부터 'YYYY-MM-DD'까지(양끝 포함, 한국 날짜) */
export interface SourceRange {
  from: string;
  to: string;
}

/** 원천이 돌려주는 거래 행 하나 */
export interface SourceRow {
  sourceId: string | null;
  occurredAt: string;
  deposit: number;
  withdrawal: number;
  balance: number | null;
  remarks: Array<string | null>;
  memo: string | null;
}

export type SourceProgress =
  | { state: 'requested'; jobs?: number }
  | { state: 'waiting' | 'running'; done?: number; jobs?: number; /** 은행이 계좌와 비밀번호를 받아들였다 */ signedIn?: true }
  | { state: 'done'; rows: number }
  | { state: 'failed'; code: string };

export interface SourceFetchResult {
  rows: SourceRow[];
  range: SourceRange;
}

export interface TxnSource {
  readonly kind: 'auto';
  readonly provider: string;
  /** 금고 실행 안에서만 받는다(은행 누리집). main이 실행을 열고 bank.refresh에 run을 준다. bank.autoRefresh는 마지막으로 원천에 간 뒤 20시간이 지나야 이런 원천을 받는다 */
  readonly needsRun?: boolean;
  /** 앱이 잠긴 동안에도 받을 수 있다(ADR-095 결정 7, 빠른조회처럼 조회만 하고 금고가 잠긴 동안 꺼낼 수 있는 값만 쓴다) */
  readonly runsWhileLocked?: boolean;
  fetch(account: SourceAccount, range: SourceRange, opts: { onProgress?: (p: SourceProgress) => void; signal?: AbortSignal; unattended?: boolean; firstOpen?: boolean; run?: { runId: string } }): Promise<SourceFetchResult>;
}

/**
 * 원천 실패. code는 짧은 코드(예: source.not_linked, source.login_failed, source.cert_expired, source.unsupported_bank, source.rate_limited, source.needs_user). 메시지에 값을 넣지 않는다.
 * source.too_soon은 실패가 아니라 "방금 가져왔다"이다: 원천을 부르지 않았고, retryAt(ISO) 뒤에 다시 가져올 수 있다.
 * source.daily_limit도 실패가 아니라 "오늘은 다 가져왔다"이다(원천의 하루 상한). source.locked는 금고가 잠겨 지금 못 받는다.
 * 연결 상태를 오류(auto_error)로 바꾸는 것은 SOURCE_NEEDS_USER뿐이다. 나머지 실패는 다음 자동 최신화가 다시 한다.
 */
export class SourceError extends Error {
  readonly code: string;
  readonly retryAt: string | null;
  constructor(code: string, retryAt: string | null = null) {
    super(code);
    this.code = code;
    this.retryAt = retryAt;
  }
}

export const SOURCE_NEEDS_USER: ReadonlySet<string> = new Set([
  'source.login_failed',
  'source.login_locked',
  'source.cert_expired',
  'source.cert_not_registered',
  'source.cert_kind',
  'source.cert_missing',
  'source.needs_user',
  'source.not_remembered',
  'source.not_linked',
  'source.pw_wrong',
  'source.pw_locked',
  'source.needs_register',
  'source.login_unclear',
]);
