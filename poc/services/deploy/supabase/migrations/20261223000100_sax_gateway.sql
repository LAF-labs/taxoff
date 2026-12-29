-- 생성 파일: services/shared/src/supabase.ts(cd poc && node --conditions=development services/deploy/export-supabase.ts). 직접 고치지 않는다.

-- gateway: 서비스 마이그레이션은 스키마 gateway, 한도 표는 gateway_limits. 기록은 gateway.schema_migrations(상시 서버의 migrate와 같은 표).

SET search_path TO gateway;

-- gateway/migrations/007_usage_by_day.sql
-- 게이트웨이 v7: 회원·날짜별 AI 사용(ADR-067 개정 2026-12-23). day = KST 날짜, kind = chat(대화 범위) | task(실행 범위).
-- 주간 한도, 월 토큰 한도, 하루 전체 상한, 백오피스 금액을 모두 이 표에서 센다. 12개월 지난 줄은 정리 cron이 지운다.
-- 옛 표 usage_monthly·usage_weekly·spend_daily는 이 코드가 운영에서 돈 뒤 따로 지운다.
CREATE TABLE usage_by_day (
  account_id TEXT NOT NULL,
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  calls BIGINT NOT NULL DEFAULT 0,
  input_tokens BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  cost_micro_usd BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, day, kind)
);
CREATE INDEX usage_by_day_day ON usage_by_day (day, account_id);

CREATE TABLE IF NOT EXISTS schema_migrations (service TEXT NOT NULL, version INTEGER NOT NULL, PRIMARY KEY (service, version));
INSERT INTO schema_migrations (service, version) VALUES ('gateway', 7) ON CONFLICT DO NOTHING;

-- 권한: 이 서비스 역할만 행을 읽고 쓴다(DDL 없음). Supabase API 역할(anon·authenticated)과 PUBLIC에는 아무것도 없다.
REVOKE ALL ON ALL TABLES IN SCHEMA gateway, gateway_limits FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA gateway, gateway_limits TO sax_gateway;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA gateway, gateway_limits TO sax_gateway;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON ALL TABLES IN SCHEMA gateway, gateway_limits FROM anon, authenticated; END IF; END $$;
RESET search_path;
