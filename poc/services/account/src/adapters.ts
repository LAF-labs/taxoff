import { hmacHex, randomToken, safeEqual } from '@sax/svc-shared';

/** 한 플랜(ADR-034 결정 3). 가격은 월 19,900원 부가세 포함(사용자 결정 2026-11-16, ADR-034의 9,900원을 바꿈). 세무사 요금은 다음 단계. */
export const PLAN = { id: 'standard', amountKrw: 19900, period: 'month' } as const;

/** `at` = PG가 이벤트를 만든 시각(ms, 서명 범위 안). 늦게 오거나 재전송된 이벤트를 거르는 순서 기준이다. */
export type PaymentEvent =
  | { type: 'subscription.activated'; pgCustomerRef: string; renewAt: number; at: number }
  | { type: 'subscription.renewed'; pgCustomerRef: string; renewAt: number; at: number }
  | { type: 'payment.failed'; pgCustomerRef: string; at: number }
  | { type: 'subscription.canceled'; pgCustomerRef: string; at: number };

/** 청구 결과. uncertain = 결제됐는지 모름(네트워크·5xx·처리 중·중복 주문번호·우리 설정 문제): 주문번호로 조회해 답을 알기 전에는 다시 청구하지 않고 카드 실패로 세지 않는다 */
export type ChargeResult = { ok: true; paymentKey?: string } | { ok: false; uncertain: boolean; code: string };

/** none = PG에 없는 주문, declined = PG에 있지만 승인되지 않았거나 취소된 주문 */
export type LookupResult = { state: 'paid'; paymentKey: string } | { state: 'none' } | { state: 'declined'; code: string } | { state: 'uncertain'; code: string };

/** 빌링키 방식 PG(토스페이먼츠 자동결제). PG가 매달 스스로 청구하지 않아서 우리가 갱신일에 청구한다(정리 cron). */
/** [계속 쓰기] 카드 창에 적는 날. 첫 결제 시각(null이면 오늘)과 매월 결제일을 세는 시각 */
export interface CardStart {
  firstChargeAt: number | null;
  billDay: number;
}

export interface BillingKeyGateway {
  readonly kind: 'billing_key';
  readonly mode: 'test' | 'live';
  cardPage(o: { customerKey: string; successUrl: string; failUrl: string; amountKrw: number; nonce: string; trialEndsAt?: number; start?: CardStart }): string;
  issueBillingKey(o: { authKey: string; customerKey: string }): Promise<{ billingKey: string } | null>;
  charge(o: { billingKey: string; customerKey: string; orderId: string; idempotencyKey: string; amountKrw: number; orderName: string }): Promise<ChargeResult>;
  /** 주문번호로 그 청구가 됐는지 묻는다. 돈은 움직이지 않는다. */
  lookup(o: { orderId: string; amountKrw: number }): Promise<LookupResult>;
  refund(o: { paymentKey: string; amountKrw: number; reason: string; idempotencyKey: string }): Promise<{ ok: true } | { ok: false; uncertain: boolean; code: string }>;
  /** 그 결제에서 이미 그 금액을 돌려줬는지 묻는다. 모르면 null. 돈은 움직이지 않는다. */
  refunded(o: { paymentKey: string; amountKrw: number }): Promise<boolean | null>;
}

export interface PaymentGateway {
  readonly billing?: BillingKeyGateway;
  createCheckout(o: { pgCustomerRef: string; plan: typeof PLAN; returnUrl: string }): Promise<{ checkoutUrl: string }>;
  verifyWebhook(raw: Buffer, headers: Record<string, string | string[] | undefined>): PaymentEvent | null;
  cancel(pgCustomerRef: string): Promise<void>;
}

/** 모의 PG(샌드박스 대용). 웹훅 서명 = HMAC-SHA256(secret, raw) hex, 헤더 x-mock-pg-signature. */
export class MockPaymentGateway implements PaymentGateway {
  readonly secret: string;
  readonly canceled: string[] = [];
  readonly checkouts: Array<{ pgCustomerRef: string; amountKrw: number }> = [];
  constructor(secret: string = randomToken()) {
    this.secret = secret;
  }
  async createCheckout(o: { pgCustomerRef: string; plan: typeof PLAN; returnUrl: string }): Promise<{ checkoutUrl: string }> {
    this.checkouts.push({ pgCustomerRef: o.pgCustomerRef, amountKrw: o.plan.amountKrw });
    return { checkoutUrl: `https://pg.mock.invalid/checkout/${o.pgCustomerRef}` };
  }
  sign(raw: Buffer): string {
    return hmacHex(this.secret, raw);
  }
  verifyWebhook(raw: Buffer, headers: Record<string, string | string[] | undefined>): PaymentEvent | null {
    const sig = headers['x-mock-pg-signature'];
    if (typeof sig !== 'string' || !safeEqual(sig, this.sign(raw))) return null;
    try {
      const e = JSON.parse(raw.toString('utf8')) as PaymentEvent;
      const types = ['subscription.activated', 'subscription.renewed', 'payment.failed', 'subscription.canceled'];
      if (!types.includes(e.type) || typeof e.pgCustomerRef !== 'string' || !Number.isSafeInteger(e.at)) return null;
      if ((e.type === 'subscription.activated' || e.type === 'subscription.renewed') && !Number.isSafeInteger(e.renewAt)) return null;
      return e;
    } catch {
      return null;
    }
  }
  async cancel(pgCustomerRef: string): Promise<void> {
    this.canceled.push(pgCustomerRef);
  }
}

/** 모의 빌링키 PG(시험용). 청구 결과를 차례로 정할 수 있다(기본 성공) */
export class MockBillingGateway implements PaymentGateway {
  readonly charges: Array<{ billingKey: string; customerKey: string; orderId: string; idempotencyKey: string; amountKrw: number }> = [];
  readonly refunds: Array<{ paymentKey: string; amountKrw: number; idempotencyKey: string }> = [];
  readonly nextRefund: Array<{ ok: true } | { ok: false; uncertain: boolean; code: string }> = [];
  readonly nextRefunded: Array<boolean | null> = [];
  readonly issued: string[] = [];
  readonly next: ChargeResult[] = [];
  readonly nextLookup: LookupResult[] = [];
  readonly lookups: string[] = [];
  readonly billing: BillingKeyGateway;
  readonly publicOrigin: string;
  constructor(publicOrigin = 'https://acct.test.invalid') {
    this.publicOrigin = publicOrigin;
    this.billing = {
      kind: 'billing_key',
      mode: 'test',
      cardPage: (o) => `<html data-customer="${o.customerKey}" data-success="${o.successUrl}" data-trial="${o.trialEndsAt ?? ''}"></html>`,
      issueBillingKey: async (o) => {
        if (o.authKey === 'bad') return null;
        const billingKey = `bk_${o.customerKey}_${this.issued.length}`;
        this.issued.push(billingKey);
        return { billingKey };
      },
      charge: async (o) => {
        this.charges.push({ billingKey: o.billingKey, customerKey: o.customerKey, orderId: o.orderId, idempotencyKey: o.idempotencyKey, amountKrw: o.amountKrw });
        return this.next.shift() ?? { ok: true, paymentKey: `pay_${o.orderId}` };
      },
      lookup: async (o) => {
        this.lookups.push(o.orderId);
        return this.nextLookup.shift() ?? { state: 'none' };
      },
      refund: async (o) => {
        this.refunds.push({ paymentKey: o.paymentKey, amountKrw: o.amountKrw, idempotencyKey: o.idempotencyKey });
        return this.nextRefund.shift() ?? { ok: true };
      },
      refunded: async () => {
        const next = this.nextRefunded.shift();
        return next === undefined ? false : next;
      },
    };
  }
  async createCheckout(o: { pgCustomerRef: string }): Promise<{ checkoutUrl: string }> {
    return { checkoutUrl: `${this.publicOrigin}/v1/billing/card?ref=${o.pgCustomerRef}` };
  }
  verifyWebhook(): PaymentEvent | null {
    return null;
  }
  async cancel(): Promise<void> {}
}

export type NoticeKind =
  | 'device_enrolled'
  | 'device_suspended'
  | 'device_delete_pending'
  | 'account_delete_pending'
  | 'device_revoked'
  | 'subscription_canceled'
  | 'subscription_refunded'
  | 'payment_failed'
  | 'subscription_ended'
  | 'free_ending';

/** 무료가 끝난다는 알림은 문자로만 보낸다 */
export type MailNoticeKind = Exclude<NoticeKind, 'free_ending'>;

export interface MailSender {
  sendNotice(to: string, kind: MailNoticeKind): Promise<void>;
  /** 거래처에게 세금계산서 PDF를 붙여 보낸다(대표 결정 2026-11-24). 본문은 고정 문구에 값만 넣는다. */
  sendInvoice(m: InvoiceMail): Promise<void>;
  sendFeedback(m: FeedbackMail): Promise<void>;
}

export interface FeedbackMail {
  from: 'pc' | 'phone';
  account: string;
  appVersion: string;
  note: string;
  shot: { type: 'png' | 'jpeg'; bytes: Uint8Array } | null;
  logs: string | null;
}

/** 세금계산서 PDF 메일 한 통. 값은 라우터가 검사를 마친 것이다. */
export interface InvoiceMail {
  to: string;
  supplierEmail: string | null;
  supplierName: string;
  buyerName: string;
  approvalNo: string;
  issueDate: string;
  total: number;
  pdf: Uint8Array;
}

/** 모의 메일. 받은 편지함을 메모리에만 둔다(표준 출력·로그에 쓰지 않는다). */
export class MockMailSender implements MailSender {
  readonly outbox: Array<{ to: string; kind: MailNoticeKind }> = [];
  readonly invoices: InvoiceMail[] = [];
  readonly feedback: FeedbackMail[] = [];
  async sendInvoice(m: InvoiceMail): Promise<void> {
    this.invoices.push(m);
  }
  async sendFeedback(m: FeedbackMail): Promise<void> {
    this.feedback.push(m);
  }
  async sendNotice(to: string, kind: MailNoticeKind): Promise<void> {
    this.outbox.push({ to, kind });
  }
}

/** 긴급 정지·폐기 알림을 받는 쪽(릴레이·푸시). 운영은 내부 HTTP, 시험은 in-process. */
export interface DeviceStopHook {
  stopped(deviceId: string): Promise<void>;
}

/**
 * 릴레이의 1회용 페어링 룸 소비 확인(팀장 결정 2026-11-06, D08 §4.2 7단계). PC가 폰을 대신 등록할 때
 * 그 PC가 만든 룸에 폰이 실제로 붙었고(정원 2가 찼고) 아직 등록에 쓰이지 않았으면 'ok'를 주고 룸을 소비 처리한다(룸은 닫지 않는다).
 */
export interface PairingRooms {
  redeem(roomId: string, desktopDeviceId: string): Promise<'ok' | 'used' | 'unavailable'>;
}
