-- 계정 서비스 v20: 회원 정보(ADR-108). 칸과 표를 더하기만 한다. accounts.admin_name은 새 코드가 운영에서 돈 뒤에 지운다.
ALTER TABLE accounts ADD COLUMN trial_until {{BIGINT}};   -- 가입 체험이 끝나는 시각(ms). 비어 있으면 가입한 날부터 1개월
ALTER TABLE pass_checks ADD COLUMN name TEXT;
ALTER TABLE pass_checks ADD COLUMN phone_sealed {{BLOB}};
CREATE TABLE member_info (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT,
  phone_sealed {{BLOB}}
);
INSERT INTO member_info (account_id, name) SELECT id, admin_name FROM accounts WHERE admin_name IS NOT NULL;
CREATE TABLE member_businesses (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  reg_no TEXT NOT NULL,
  added_at {{BIGINT}} NOT NULL,
  PRIMARY KEY (account_id, reg_no)
);
CREATE INDEX member_businesses_reg_no ON member_businesses (reg_no);
-- 결제한 회원이 떠난 뒤 따로 보관하는 결제자 정보(마지막 결제 5년)
CREATE TABLE payer_archive (
  account_id TEXT PRIMARY KEY,
  name TEXT,
  phone_sealed {{BLOB}},
  reg_nos TEXT,
  until {{BIGINT}} NOT NULL
);
-- 떠난 번호의 해시와 첫 가입일(1년). 같은 번호로 다시 가입하면 체험을 새로 주지 않는다
CREATE TABLE left_phones (
  ci_hmac TEXT PRIMARY KEY,
  joined_at {{BIGINT}} NOT NULL,
  until {{BIGINT}} NOT NULL
);
