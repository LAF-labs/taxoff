import type { DesktopKeys, DeviceToken, DpopSigner, MailboxTokens, RelayQueue, WebSocketLike } from '@sax/remote';

export type DeviceAuth = (htm: 'GET' | 'POST' | 'PUT' | 'DELETE', htu: string) => Promise<Record<string, string>>;

export interface AccountLogin {
  session: string;
  expiresInSec: number;
  refreshToken?: string;
  refreshExpiresInSec?: number;
}

export interface BillingView {
  entitlement: { state: 'trial' | 'paid' | 'none'; until: number | null; /** 지금 [계속 쓰기]를 보일지. 묻는 흐름을 켜지 않은 서버는 주지 않는다 */ ask?: boolean };
  subscription: { status: 'pending' | 'active' | 'past_due' | 'canceled'; renewAt: number | null; amountKrw: number; refund: { refundableUntil: number; amountKrw: number; state: 'refunding' | 'refused' | null } | null } | null;
}

/** 거래처에 보내는 세금계산서 PDF 메일(대표 결정 2026-11-24, services/account/API.md). pdf는 PDF 바이트. */
export interface InvoiceMailRequest {
  to: string;
  supplierEmail: string | null;
  supplierName: string;
  buyerName: string;
  approvalNo: string;
  issueDate: string;
  total: number;
  pdf: Uint8Array;
}

export interface FeedbackRequest {
  appVersion: string;
  note: string;
  shot: Uint8Array | null;
  logs: string | null;
}

export interface AccountClient {
  logout(session: string): Promise<void>;
  /** 방금(10분 안) PASS로 확인한 세션으로 이 PC를 계정 기기 목록에 넣는다(ADR-080 결정 4). */
  enrollDesktop(session: string, b: { deviceId: string; platform: 'windows' | 'macos'; name: string; Sx: string; Vx: string }): Promise<void>;
  deviceToken(deviceId: string, dpop: DpopSigner, scopes?: readonly string[], model?: string): Promise<DeviceToken>;
  billing(auth: DeviceAuth): Promise<BillingView>;
  billingCheckout(auth: DeviceAuth): Promise<{ checkoutUrl: string }>;
  billingCancel(auth: DeviceAuth): Promise<void>;
  billingRefund(auth: DeviceAuth): Promise<{ amountKrw: number }>;
  enrollPhone(auth: DeviceAuth, b: { deviceId: string; role: 'mobile'; platform: 'ios' | 'android'; name: string; Sx: string; Vx: string; roomId: string }): Promise<void>;
  devices(auth: DeviceAuth): Promise<ServerDevice[]>;
  /** 이 계정의 다른 기기를 멈춘다. 정해진 날 뒤 목록에서 빠진다. */
  stopDevice(auth: DeviceAuth, deviceId: string): Promise<{ deleteAfter: number }>;
  leaveDevice(auth: DeviceAuth): Promise<void>;
  /** windowKey는 이 확인을 시작한 창만 쿠키로 낸다(PASS_WINDOW_COOKIE). 그 창이 아니면 서버가 확인 창도 결과도 받지 않는다. */
  startPass(install: string): Promise<{ passId: string; url: string; expiresInSec: number; windowKey: string }>;
  /** 끝난 PASS 확인으로 로그인한다. 확인이 아직이면 account.pass_pending. 세션은 기억하지 않는 한 번용이다. */
  redeemPass(passId: string): Promise<{ session: string; accountId: string; created: boolean }>;
  putPassShare(auth: DeviceAuth, sp: string, install: string): Promise<void>;
  deletePassShare(auth: DeviceAuth): Promise<void>;
  /** PIN을 잊은 잠긴 PC: 방금 받은 PASS 세션으로 이 PC의 조각 Sp를 Tx에 봉인해 받는다. */
  releasePass(auth: DeviceAuth, x: { session: string; Tx: string }): Promise<{ enc: string; ct: string }>;
  issueLock(auth: DeviceAuth): Promise<{ held: boolean; deviceId: string | null; expiresAt: number | null; mine: boolean }>;
  acquireIssueLock(auth: DeviceAuth): Promise<{ lockId: string; expiresAt: number }>;
  renewIssueLock(auth: DeviceAuth, lockId: string): Promise<{ expiresAt: number }>;
  releaseIssueLock(auth: DeviceAuth, lockId: string): Promise<void>;
  wakePhone(auth: DeviceAuth, deviceId: string, kind: 'approve' | 'update'): Promise<{ sent: boolean }>;
  sendInvoiceMail(auth: DeviceAuth, m: InvoiceMailRequest): Promise<void>;
  sendFeedback(auth: DeviceAuth, m: FeedbackRequest): Promise<void>;
  accountDeletion(auth: DeviceAuth): Promise<{ deleteAfter: number | null }>;
  requestAccountDelete(auth: DeviceAuth): Promise<{ deleteAfter: number }>;
  cancelAccountDelete(auth: DeviceAuth): Promise<void>;
  /** 새 번호로 문자 확인을 끝낸 passId로 이 계정의 번호를 바꾼다. 확인이 아직이면 account.pass_pending. */
  changePhone(auth: DeviceAuth, passId: string): Promise<void>;
  /** 서버가 사업자번호를 모으는 때인지. 아니면 보내지 않는다(ADR-108). */
  wantsBusiness(auth: DeviceAuth): Promise<boolean>;
  putBusiness(auth: DeviceAuth, regNo: string): Promise<void>;
}

export interface ServerDevice {
  deviceId: string;
  role: 'desktop' | 'mobile';
  platform: 'windows' | 'macos' | 'ios' | 'android';
  name: string;
  state: 'pending' | 'active' | 'suspended' | 'revoked';
  registeredAt: number;
  Sx: string;
  Vx: string;
  deleteAfter: number | null;
  lastSeenAt: number | null;
}

export interface RelayHttpClient {
  createRoom(auth: DeviceAuth, roomId: Uint8Array): Promise<{ expiresAt: number }>;
  registerMailbox(auth: DeviceAuth, mbxId: Uint8Array, tokRead: Uint8Array, tokWrite: Uint8Array, peer?: string): Promise<void>;
  deleteMailbox(auth: DeviceAuth, mbxId: Uint8Array, tokWrite: Uint8Array, peer?: string): Promise<void>;
}

export interface CloudPorts {
  account: AccountClient;
  relay: RelayHttpClient;
  relayHost: string;
  accountOrigin?: string;
  insecureLocal: boolean;
  openSocket(url: string, headers?: Record<string, string>): WebSocketLike;
  mailboxQueue?(mbxId: Uint8Array, tok: MailboxTokens, auth: DeviceAuth): RelayQueue;
}

export type VaultKeysFactory = (control: (method: string, params?: Record<string, unknown>) => Promise<unknown>) => Promise<DesktopKeys>;
