-- 생성 파일: services/shared/src/supabase.ts(cd poc && node --conditions=development services/deploy/export-supabase.ts). 직접 고치지 않는다.

-- account: 서비스 마이그레이션은 스키마 account, 한도 표는 account_limits. 기록은 account.schema_migrations(상시 서버의 migrate와 같은 표).

SET search_path TO account;

-- account/migrations/017_drop_old_paths.sql
-- 계정 서비스 v17: ADR-080 결정 7에서 지운 길의 표와 칸을 지운다. 그 길이 없는 판(게이트웨이와 PC 앱 같은 커밋)을 배포한 뒤에 적용한다(옛 판은 정리 때 이 표를 쓴다, 결정 9).
-- 지우는 것: 이메일 숫자 로그인(login_codes), 이메일로 열기(unlock_email_shares, unlock_codes), 복구 코드(recovery_keys), 서버에 맡긴 열쇠(key_escrow, key_escrow_off),
-- 쓰던 PC 6자리(pc_links), 새 PC로 기록 옮기기(pc_moves), 계정 공유 기록(share_*), AIK 서명 기기 목록(accounts.aik_*, device_list_*), 이메일만으로 더한 기기의 대기(devices.email_hold_until).
DROP TABLE IF EXISTS login_codes;
DROP TABLE IF EXISTS unlock_codes;
DROP TABLE IF EXISTS unlock_email_shares;
DROP TABLE IF EXISTS recovery_keys;
DROP TABLE IF EXISTS key_escrow;
DROP TABLE IF EXISTS key_escrow_off;
DROP TABLE IF EXISTS pc_links;
DROP TABLE IF EXISTS pc_moves;
DROP TABLE IF EXISTS share_rows;
DROP TABLE IF EXISTS share_tasks;
DROP TABLE IF EXISTS share_heads;
ALTER TABLE accounts DROP COLUMN aik_pub;
ALTER TABLE accounts DROP COLUMN aik_pinned_at;
ALTER TABLE accounts DROP COLUMN device_list_version;
ALTER TABLE accounts DROP COLUMN device_list_json;
ALTER TABLE devices DROP COLUMN email_hold_until;

CREATE TABLE IF NOT EXISTS schema_migrations (service TEXT NOT NULL, version INTEGER NOT NULL, PRIMARY KEY (service, version));
INSERT INTO schema_migrations (service, version) VALUES ('account', 17) ON CONFLICT DO NOTHING;

-- 권한: 이 서비스 역할만 행을 읽고 쓴다(DDL 없음). Supabase API 역할(anon·authenticated)과 PUBLIC에는 아무것도 없다.
REVOKE ALL ON ALL TABLES IN SCHEMA account, account_limits FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA account, account_limits TO sax_account;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA account, account_limits TO sax_account;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON ALL TABLES IN SCHEMA account, account_limits FROM anon, authenticated; END IF; END $$;
RESET search_path;
