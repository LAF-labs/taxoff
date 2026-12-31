-- 게이트웨이 v7: 회원·날짜별 AI 사용(ADR-067 개정 2026-12-23). day = KST 날짜, kind = chat(대화 범위) | task(실행 범위).
-- 주간 한도, 월 토큰 한도, 하루 전체 상한, 백오피스 금액을 모두 이 표에서 센다. 12개월 지난 줄은 정리 cron이 지운다.
-- 옛 표 usage_monthly·usage_weekly·spend_daily는 이 코드가 운영에서 돈 뒤 따로 지운다.
CREATE TABLE usage_by_day (
  account_id TEXT NOT NULL,
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  calls {{BIGINT}} NOT NULL DEFAULT 0,
  input_tokens {{BIGINT}} NOT NULL DEFAULT 0,
  output_tokens {{BIGINT}} NOT NULL DEFAULT 0,
  cost_micro_usd {{BIGINT}} NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, day, kind)
);
CREATE INDEX usage_by_day_day ON usage_by_day (day, account_id);
