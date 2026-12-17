-- 레지스트리 v2: 경로마다 마지막으로 로그에 올린 공개 문서(JSON·YAML) 원문. 재서명과 게시 관문의 롤백 기준선은 버킷 파일이 아니라 이 표다(ADR-043 결정 8). 패키지(.sxp)는 이름마다 불변이라 넣지 않는다.
CREATE TABLE log_docs (
  path TEXT PRIMARY KEY,
  idx {{BIGINT}} NOT NULL,                  -- 이 원문을 올린 로그 줄 순번
  doc TEXT NOT NULL                         -- 그 줄의 sha256이 가리키는 원문(UTF-8)
);
