-- 생성 파일: services/shared/src/supabase.ts(cd poc && node --conditions=development services/deploy/export-supabase.ts). 직접 고치지 않는다.

-- account: 서비스 마이그레이션은 스키마 account, 한도 표는 account_limits. 기록은 account.schema_migrations(상시 서버의 migrate와 같은 표).

SET search_path TO account;

-- account/migrations/016_pass.sql
-- 계정 서비스 v16: PASS 본인확인으로 가입하고 PIN을 잊으면 PASS로 연다(ADR-080 결정 1, 5). 칸과 표를 더하기만 한다(옛 판 코드가 그대로 돈다).
-- SQLite는 ALTER COLUMN이 없어 같은 변경을 016_pass.sqlite.sql로 한다. 두 파일은 함께 고친다.

-- PASS로 만든 계정에는 이메일이 없다. 계정을 찾는 열쇠는 CI의 HMAC 하나다(서버 비밀 PASS_CI_KEY, CI 원문·이름·생년월일·전화번호는 두지 않는다).
ALTER TABLE accounts ALTER COLUMN email DROP NOT NULL;
ALTER TABLE accounts ADD COLUMN pass_ci_hmac TEXT;
ALTER TABLE accounts ADD COLUMN pass_at BIGINT;
CREATE UNIQUE INDEX accounts_pass_ci ON accounts (pass_ci_hmac);

-- 진행 중인 PASS 확인(10분). 앱이 받은 비밀 passId는 해시만, 대행사 창에 실리는 거래 번호 txn은 따로 둔다(창 주소가 새도 결과를 가져갈 수 없다).
CREATE TABLE pass_checks (
  id_hash TEXT PRIMARY KEY,                 -- sha256(passId)
  txn TEXT NOT NULL UNIQUE,                 -- 대행사 거래 번호(무작위)
  ci_hmac TEXT,                             -- 확인이 끝나면 HMAC(PASS_CI_KEY, CI)
  verified_at BIGINT,
  expires_at BIGINT NOT NULL
);

-- PIN을 잊었을 때 PC 잠금 열쇠를 여는 조각(Sp, 결정 5). PC마다 32바이트. 그 PC 디스크의 봉인문과 기기 결박 키가 함께 있어야 쓸모가 있다.
CREATE TABLE unlock_pass_shares (
  device_id TEXT PRIMARY KEY REFERENCES devices(device_id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  sp TEXT NOT NULL,                         -- Sp(base64 32B)
  set_at BIGINT NOT NULL
);
CREATE INDEX unlock_pass_shares_account ON unlock_pass_shares (account_id);

-- 세션 로그인 방식에 pass를 더한다. CHECK를 바꾸려면 표를 다시 만든다(002와 같은 방법).
CREATE TABLE sessions_v3 (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  auth_method TEXT NOT NULL CHECK (auth_method IN ('email_code', 'passkey', 'password', 'refresh', 'pass')),
  created_at BIGINT NOT NULL,
  auth_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL
);
INSERT INTO sessions_v3 (token_hash, account_id, auth_method, created_at, auth_at, expires_at) SELECT token_hash, account_id, auth_method, created_at, auth_at, expires_at FROM sessions;
DROP TABLE sessions;
ALTER TABLE sessions_v3 RENAME TO sessions;
CREATE INDEX sessions_account ON sessions (account_id);

CREATE TABLE IF NOT EXISTS schema_migrations (service TEXT NOT NULL, version INTEGER NOT NULL, PRIMARY KEY (service, version));
INSERT INTO schema_migrations (service, version) VALUES ('account', 16) ON CONFLICT DO NOTHING;

-- 권한: 이 서비스 역할만 행을 읽고 쓴다(DDL 없음). Supabase API 역할(anon·authenticated)과 PUBLIC에는 아무것도 없다.
REVOKE ALL ON ALL TABLES IN SCHEMA account, account_limits FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA account, account_limits TO sax_account;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA account, account_limits TO sax_account;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON ALL TABLES IN SCHEMA account, account_limits FROM anon, authenticated; END IF; END $$;
RESET search_path;
