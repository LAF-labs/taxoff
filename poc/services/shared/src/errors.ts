export const ERROR_STATUS = {
  'gateway.unauthorized': 401,
  'gateway.quota_exceeded': 429,
  'gateway.weekly_limit': 429,
  'gateway.digest_mismatch': 409,
  'gateway.param_rejected': 400,
  'gateway.upstream_error': 503,
  'gateway.spend_paused': 503,
  'gateway.pii_tripwire': 400,
  'policy.rate_limited': 429,
  'registry.signature_insufficient': 422,
  'registry.version_jump_rejected': 422,
  'registry.key_revoked': 422,
  'request.param_rejected': 400,
  'request.too_large': 413,
  'request.not_found': 404,
  'request.method_not_allowed': 405,
  'request.unsupported_media': 415,
  'server.internal': 500,
  'account.unauthorized': 401,
  'account.scope_denied': 403,
  'account.dpop_invalid': 401,
  'account.slot_limit': 409,
  'account.slot_not_found': 404,
  'account.rebind_too_soon': 409,
  'account.device_limit': 409,
  'account.last_desktop': 409,
  'account.issue_locked': 409,
  'account.issue_lock_lost': 409,
  'account.unlock_pass_off': 409,
  'account.pass_pending': 409,
  'account.mail_rejected': 422,
  'account.mail_unavailable': 503,
  'account.device_churn_limit': 429,
  'account.phone_taken': 409,
  'account.device_not_found': 404,
  'account.device_suspended': 403,
  'account.cert_invalid': 401,
  'account.not_pending': 409,
  'account.billing_signature_invalid': 400,
  'account.subscription_required': 402,
  'account.refund_unavailable': 409,
  'account.refund_failed': 502,
  'account.charge_running': 409,
  'gateway.run_token_invalid': 401,
  'gateway.run_budget_exceeded': 429,
  'gateway.device_suspended': 403,
  'registry.issued_in_future': 422,
  'registry.not_found': 404,
  'registry.schema_invalid': 422,
  'registry.key_epoch_mismatch': 422,
  'registry.key_epoch_rollback': 422,
  'registry.version_rollback': 422,
  'registry.timestamp_invalid': 422,
  'registry.expired_on_arrival': 422,
  'registry.status_validity_too_long': 422,
  'registry.revoked_validity_too_long': 422,
  'registry.index_validity_too_long': 422,
  'registry.release_validity_too_long': 422,
  'registry.revoked_shrunk': 422,
  'policy.rejected_not_conservative': 422,
  'policy.validity_too_long': 422,
  'policy.issued_in_future': 422,
  'policy.expired_on_arrival': 422,
  'hotfix.validity_too_long': 422,
  'hotfix.expired': 422,
  'sxp.too_large': 422,
  'sxp.malformed': 422,
  'sxp.not_canonical': 422,
  'sxp.unknown_format': 422,
  'registry.portal_blocked': 422,
  'registry.content_digest_mismatch': 422,
  'registry.unauthorized': 401,
  'registry.unavailable': 503,
  'relay.mailbox_limit': 409,
  'relay.queue_full': 429,
  'relay.mailbox_not_found': 404,
  'relay.unauthorized': 401,
  'relay.device_suspended': 403,
  'relay.room_unavailable': 404,
  'relay.room_used': 409,
  'push.unauthorized': 401,
  'push.device_suspended': 403,
  'push.target_not_found': 404,
  'push.token_not_found': 404,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export class ServiceError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly retryAfterSec?: number;
  constructor(code: ErrorCode, opts: { retryAfterSec?: number } = {}) {
    super(code);
    this.code = code;
    this.status = ERROR_STATUS[code];
    this.retryAfterSec = opts.retryAfterSec;
  }
}

export const fail = (code: ErrorCode, opts?: { retryAfterSec?: number }): never => {
  throw new ServiceError(code, opts);
};
