-- 생성 파일: services/shared/src/supabase.ts(cd poc && node --conditions=development services/deploy/export-supabase.ts). 직접 고치지 않는다.

-- account: 서비스 마이그레이션은 스키마 account, 한도 표는 account_limits. 기록은 account.schema_migrations(상시 서버의 migrate와 같은 표).

SET search_path TO account;

-- account/migrations/019_admin.sql
-- 계정 서비스 v19: 백오피스(ADR-102). 칸과 표를 더하기만 한다.
ALTER TABLE accounts ADD COLUMN promo_until BIGINT;   -- 프로모션이 끝나는 시각(ms). 그때까지 돈을 받지 않고 다 쓴다
ALTER TABLE accounts ADD COLUMN admin_name TEXT;          -- 운영자가 백오피스에서 적은 회원 이름
-- 결제 한 건마다 한 줄. 계정이 지워져도 남긴다(전자상거래법 5년)
CREATE TABLE payments (
  order_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('test', 'live')),
  payment_key TEXT UNIQUE,
  amount INTEGER NOT NULL,
  at BIGINT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('charging', 'paid', 'failed', 'refunding', 'refunded')),
  refund_amount INTEGER,
  refund_at BIGINT,
  refund_tries INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX payments_at ON payments (at);
CREATE INDEX payments_account ON payments (account_id, at);
CREATE TABLE admin_users (
  name TEXT PRIMARY KEY,
  pw_salt BYTEA NOT NULL,
  pw_hash BYTEA NOT NULL,
  invite_hash TEXT NOT NULL,
  set_at BIGINT NOT NULL
);
CREATE TABLE admin_sessions (
  token_hash TEXT PRIMARY KEY,
  tab_hash TEXT NOT NULL,
  name TEXT NOT NULL REFERENCES admin_users(name) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL
);
-- 더하기만 한다. 고치거나 지우는 코드가 없다
CREATE TABLE admin_log (
  id TEXT PRIMARY KEY,
  at BIGINT NOT NULL,
  name TEXT NOT NULL,
  account_id TEXT,
  act TEXT NOT NULL,
  val BIGINT
);
CREATE INDEX admin_log_at ON admin_log (at);

CREATE TABLE IF NOT EXISTS schema_migrations (service TEXT NOT NULL, version INTEGER NOT NULL, PRIMARY KEY (service, version));
INSERT INTO schema_migrations (service, version) VALUES ('account', 19) ON CONFLICT DO NOTHING;

-- 권한: 이 서비스 역할만 행을 읽고 쓴다(DDL 없음). Supabase API 역할(anon·authenticated)과 PUBLIC에는 아무것도 없다.
REVOKE ALL ON ALL TABLES IN SCHEMA account, account_limits FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA account, account_limits TO sax_account;
REVOKE UPDATE, DELETE ON account.admin_log FROM sax_account;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA account, account_limits TO sax_account;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON ALL TABLES IN SCHEMA account, account_limits FROM anon, authenticated; END IF; END $$;
RESET search_path;
