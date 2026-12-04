-- 계정 서비스 v16: PASS 본인확인으로 가입하고 PIN을 잊으면 PASS로 연다(ADR-080 결정 1, 5). 칸과 표를 더하기만 한다(옛 판 코드가 그대로 돈다).
-- 016_pass.sql의 SQLite 판(시험·로컬). NOT NULL만 빼는 변경은 SQLite 문서(ALTER TABLE 7절)가 허용한 writable_schema로 한다(openSqlite는 그래서 defensive를 끈다). 두 파일은 함께 고친다.

-- PASS로 만든 계정에는 이메일이 없다. 계정을 찾는 열쇠는 CI의 HMAC 하나다(서버 비밀 PASS_CI_KEY, CI 원문·이름·생년월일·전화번호는 두지 않는다).
PRAGMA writable_schema = ON;
UPDATE sqlite_schema SET sql = replace(sql, 'email TEXT NOT NULL UNIQUE', 'email TEXT UNIQUE') WHERE type = 'table' AND name = 'accounts';
PRAGMA writable_schema = RESET;
ALTER TABLE accounts ADD COLUMN pass_ci_hmac TEXT;
ALTER TABLE accounts ADD COLUMN pass_at {{BIGINT}};
CREATE UNIQUE INDEX accounts_pass_ci ON accounts (pass_ci_hmac);

-- 진행 중인 PASS 확인(10분). 앱이 받은 비밀 passId는 해시만, 대행사 창에 실리는 거래 번호 txn은 따로 둔다(창 주소가 새도 결과를 가져갈 수 없다).
CREATE TABLE pass_checks (
  id_hash TEXT PRIMARY KEY,                 -- sha256(passId)
  txn TEXT NOT NULL UNIQUE,                 -- 대행사 거래 번호(무작위)
  ci_hmac TEXT,                             -- 확인이 끝나면 HMAC(PASS_CI_KEY, CI)
  verified_at {{BIGINT}},
  expires_at {{BIGINT}} NOT NULL
);

-- PIN을 잊었을 때 PC 잠금 열쇠를 여는 조각(Sp, 결정 5). PC마다 32바이트. 그 PC 디스크의 봉인문과 기기 결박 키가 함께 있어야 쓸모가 있다.
CREATE TABLE unlock_pass_shares (
  device_id TEXT PRIMARY KEY REFERENCES devices(device_id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  sp TEXT NOT NULL,                         -- Sp(base64 32B)
  set_at {{BIGINT}} NOT NULL
);
CREATE INDEX unlock_pass_shares_account ON unlock_pass_shares (account_id);

-- 세션 로그인 방식에 pass를 더한다. CHECK를 바꾸려면 표를 다시 만든다(002와 같은 방법).
CREATE TABLE sessions_v3 (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  auth_method TEXT NOT NULL CHECK (auth_method IN ('email_code', 'passkey', 'password', 'refresh', 'pass')),
  created_at {{BIGINT}} NOT NULL,
  auth_at {{BIGINT}} NOT NULL,
  expires_at {{BIGINT}} NOT NULL
);
INSERT INTO sessions_v3 (token_hash, account_id, auth_method, created_at, auth_at, expires_at) SELECT token_hash, account_id, auth_method, created_at, auth_at, expires_at FROM sessions;
DROP TABLE sessions;
ALTER TABLE sessions_v3 RENAME TO sessions;
CREATE INDEX sessions_account ON sessions (account_id);
