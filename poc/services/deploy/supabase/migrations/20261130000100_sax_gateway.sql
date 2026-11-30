-- 생성 파일: services/shared/src/supabase.ts(cd poc && node --conditions=development services/deploy/export-supabase.ts). 직접 고치지 않는다.

-- gateway: 서비스 마이그레이션은 스키마 gateway, 한도 표는 gateway_limits. 기록은 gateway.schema_migrations(상시 서버의 migrate와 같은 표).

SET search_path TO gateway;

-- gateway/migrations/005_crash_reports.sql
-- 게이트웨이 v5: 베타 오류 보고(대표 결정 2026-11-30, 베타 판만 자동). 계정·기기·IP 컬럼은 없다. install은 설치마다 날마다 새로 뽑는 무작위 값이다.
-- 글 컬럼은 @sax/redaction isCrashReport를 통과한 값만 들어온다(한글·숫자·경로·메일·긴 토큰 없음). 30일 지나면 정리 cron이 지운다.
CREATE TABLE crash_reports (
  id TEXT PRIMARY KEY,
  at BIGINT NOT NULL,
  platform TEXT NOT NULL,
  build TEXT NOT NULL,
  app TEXT NOT NULL,
  os TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  message TEXT NOT NULL,
  frames TEXT NOT NULL,
  code TEXT NOT NULL,
  install TEXT NOT NULL
);
CREATE INDEX crash_reports_at ON crash_reports (at);

CREATE TABLE IF NOT EXISTS schema_migrations (service TEXT NOT NULL, version INTEGER NOT NULL, PRIMARY KEY (service, version));
INSERT INTO schema_migrations (service, version) VALUES ('gateway', 5) ON CONFLICT DO NOTHING;

-- 권한: 이 서비스 역할만 행을 읽고 쓴다(DDL 없음). Supabase API 역할(anon·authenticated)과 PUBLIC에는 아무것도 없다.
REVOKE ALL ON ALL TABLES IN SCHEMA gateway, gateway_limits FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA gateway, gateway_limits TO sax_gateway;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA gateway, gateway_limits TO sax_gateway;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON ALL TABLES IN SCHEMA gateway, gateway_limits FROM anon, authenticated; END IF; END $$;
RESET search_path;
