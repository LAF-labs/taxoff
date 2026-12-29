-- 계정 서비스 v21: 무료가 곧 끝난다고 문자로 알린 끝 시각과 매월 결제하는 날, 카드를 저장한 때(ADR-109). 칸을 더하기만 한다.
ALTER TABLE accounts ADD COLUMN free_notice_until {{BIGINT}};   -- 끝나는 날이 뒤로 밀리면 값이 달라져 다시 한 번 알린다
ALTER TABLE subscriptions ADD COLUMN bill_day INTEGER;   -- 31일에 시작하면 2월은 말일, 3월은 다시 31일에 결제한다. 비었으면 갱신일의 날
ALTER TABLE subscriptions ADD COLUMN card_at {{BIGINT}};   -- 첫 결제 7일 전보다 일찍 저장한 카드는 묻는 흐름을 켠 뒤 받지 않은 것으로 돌린다. 비었으면 이 칸이 생기기 전에 저장한 카드
