-- 생성 파일: services/shared/src/supabase.ts(cd poc && node --conditions=development services/deploy/export-supabase.ts). 직접 고치지 않는다.

-- registry: 서비스 마이그레이션은 스키마 registry, 한도 표는 registry_limits. 기록은 registry.schema_migrations(상시 서버의 migrate와 같은 표).

SET search_path TO registry;

-- registry/migrations/002_log_docs.sql
-- 레지스트리 v2: 경로마다 마지막으로 로그에 올린 공개 문서(JSON·YAML) 원문. 재서명과 게시 관문의 롤백 기준선은 버킷 파일이 아니라 이 표다(ADR-043 결정 8). 패키지(.sxp)는 이름마다 불변이라 넣지 않는다.
CREATE TABLE log_docs (
  path TEXT PRIMARY KEY,
  idx BIGINT NOT NULL,                  -- 이 원문을 올린 로그 줄 순번
  doc TEXT NOT NULL                         -- 그 줄의 sha256이 가리키는 원문(UTF-8)
);

CREATE TABLE IF NOT EXISTS schema_migrations (service TEXT NOT NULL, version INTEGER NOT NULL, PRIMARY KEY (service, version));
INSERT INTO schema_migrations (service, version) VALUES ('registry', 2) ON CONFLICT DO NOTHING;

-- 권한: 이 서비스 역할만 행을 읽고 쓴다(DDL 없음). Supabase API 역할(anon·authenticated)과 PUBLIC에는 아무것도 없다.
REVOKE ALL ON ALL TABLES IN SCHEMA registry, registry_limits FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA registry, registry_limits TO sax_registry;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA registry, registry_limits TO sax_registry;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON ALL TABLES IN SCHEMA registry, registry_limits FROM anon, authenticated; END IF; END $$;
RESET search_path;
