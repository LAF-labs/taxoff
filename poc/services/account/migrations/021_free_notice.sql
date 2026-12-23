-- 계정 서비스 v21: 무료가 곧 끝난다고 문자로 알린 끝 시각과 매월 결제하는 날(ADR-109). 칸을 더하기만 한다.
ALTER TABLE accounts ADD COLUMN free_notice_until {{BIGINT}};   -- 끝나는 날이 뒤로 밀리면 값이 달라져 다시 한 번 알린다
ALTER TABLE subscriptions ADD COLUMN bill_day INTEGER;   -- 31일에 시작하면 2월은 말일, 3월은 다시 31일에 결제한다. 비었으면 갱신일의 날
