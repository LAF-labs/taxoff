-- 게이트웨이 v6: 모든 계정을 합친 하루 사용 금액(전체 하루 차단기). 금액은 주간 한도와 같은 한도 단가로 센다. 35일 지난 줄은 정리 cron이 지운다.
CREATE TABLE spend_daily (
  day TEXT PRIMARY KEY,
  cost_micro_usd {{BIGINT}} NOT NULL DEFAULT 0
);
