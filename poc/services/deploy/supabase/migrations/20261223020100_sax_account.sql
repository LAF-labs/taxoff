-- 생성 파일: services/shared/src/supabase.ts(cd poc && node --conditions=development services/deploy/export-supabase.ts). 직접 고치지 않는다.

-- account: 서비스 마이그레이션은 스키마 account, 한도 표는 account_limits. 기록은 account.schema_migrations(상시 서버의 migrate와 같은 표).

SET search_path TO account;

-- account/migrations/021_free_notice.sql
-- 계정 서비스 v21: 무료가 곧 끝난다고 문자로 알린 끝 시각과 매월 결제하는 날, 카드를 저장한 때(ADR-109). 칸을 더하기만 한다.
ALTER TABLE accounts ADD COLUMN free_notice_until BIGINT;   -- 끝나는 날이 뒤로 밀리면 값이 달라져 다시 한 번 알린다
ALTER TABLE subscriptions ADD COLUMN bill_day INTEGER;   -- 31일에 시작하면 2월은 말일, 3월은 다시 31일에 결제한다. 비었으면 갱신일의 날
ALTER TABLE subscriptions ADD COLUMN card_at BIGINT;   -- 첫 결제 7일 전보다 일찍 저장한 카드는 묻는 흐름을 켠 뒤 받지 않은 것으로 돌린다. 비었으면 이 칸이 생기기 전에 저장한 카드

CREATE TABLE IF NOT EXISTS schema_migrations (service TEXT NOT NULL, version INTEGER NOT NULL, PRIMARY KEY (service, version));
INSERT INTO schema_migrations (service, version) VALUES ('account', 21) ON CONFLICT DO NOTHING;

-- 권한: 이 서비스 역할만 행을 읽고 쓴다(DDL 없음). Supabase API 역할(anon·authenticated)과 PUBLIC에는 아무것도 없다.
REVOKE ALL ON ALL TABLES IN SCHEMA account, account_limits FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA account, account_limits TO sax_account;
REVOKE UPDATE, DELETE ON account.admin_log FROM sax_account;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA account, account_limits TO sax_account;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON ALL TABLES IN SCHEMA account, account_limits FROM anon, authenticated; END IF; END $$;
RESET search_path;
