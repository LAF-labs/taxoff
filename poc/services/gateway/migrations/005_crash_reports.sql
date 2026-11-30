-- 게이트웨이 v5: 베타 오류 보고(대표 결정 2026-11-30, 베타 판만 자동). 계정·기기·IP 컬럼은 없다. install은 설치마다 날마다 새로 뽑는 무작위 값이다.
-- 글 컬럼은 @sax/redaction isCrashReport를 통과한 값만 들어온다(한글·숫자·경로·메일·긴 토큰 없음). 30일 지나면 정리 cron이 지운다.
CREATE TABLE crash_reports (
  id TEXT PRIMARY KEY,
  at {{BIGINT}} NOT NULL,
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
