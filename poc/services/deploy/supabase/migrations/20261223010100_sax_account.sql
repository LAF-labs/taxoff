-- 생성 파일: services/shared/src/supabase.ts(cd poc && node --conditions=development services/deploy/export-supabase.ts). 직접 고치지 않는다.

-- account: 서비스 마이그레이션은 스키마 account, 한도 표는 account_limits. 기록은 account.schema_migrations(상시 서버의 migrate와 같은 표).

SET search_path TO account;

-- account/migrations/020_member_info.sql
-- 계정 서비스 v20: 회원 정보(ADR-108). 칸과 표를 더하기만 한다. accounts.admin_name은 새 코드가 운영에서 돈 뒤에 지운다.
ALTER TABLE accounts ADD COLUMN trial_until BIGINT;   -- 가입 체험이 끝나는 시각(ms). 비어 있으면 가입한 날부터 1개월
ALTER TABLE pass_checks ADD COLUMN name TEXT;
ALTER TABLE pass_checks ADD COLUMN phone_sealed BYTEA;
CREATE TABLE member_info (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT,
  phone_sealed BYTEA
);
INSERT INTO member_info (account_id, name) SELECT id, admin_name FROM accounts WHERE admin_name IS NOT NULL;
CREATE TABLE member_businesses (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  reg_no TEXT NOT NULL,
  added_at BIGINT NOT NULL,
  PRIMARY KEY (account_id, reg_no)
);
CREATE INDEX member_businesses_reg_no ON member_businesses (reg_no);
-- 결제한 회원이 떠난 뒤 따로 보관하는 결제자 정보(마지막 결제 5년)
CREATE TABLE payer_archive (
  account_id TEXT PRIMARY KEY,
  name TEXT,
  phone_sealed BYTEA,
  reg_nos TEXT,
  until BIGINT NOT NULL
);
-- 떠난 번호의 해시와 첫 가입일(1년). 같은 번호로 다시 가입하면 체험을 새로 주지 않는다
CREATE TABLE left_phones (
  ci_hmac TEXT PRIMARY KEY,
  joined_at BIGINT NOT NULL,
  until BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS schema_migrations (service TEXT NOT NULL, version INTEGER NOT NULL, PRIMARY KEY (service, version));
INSERT INTO schema_migrations (service, version) VALUES ('account', 20) ON CONFLICT DO NOTHING;

-- 권한: 이 서비스 역할만 행을 읽고 쓴다(DDL 없음). Supabase API 역할(anon·authenticated)과 PUBLIC에는 아무것도 없다.
REVOKE ALL ON ALL TABLES IN SCHEMA account, account_limits FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA account, account_limits TO sax_account;
REVOKE UPDATE, DELETE ON account.admin_log FROM sax_account;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA account, account_limits TO sax_account;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON ALL TABLES IN SCHEMA account, account_limits FROM anon, authenticated; END IF; END $$;
RESET search_path;
