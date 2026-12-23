-- 계정 서비스 v21: 무료가 곧 끝난다고 문자로 알린 끝 시각(ADR-102). 칸을 더하기만 한다.
ALTER TABLE accounts ADD COLUMN free_notice_until {{BIGINT}};   -- 끝나는 날이 뒤로 밀리면 값이 달라져 다시 한 번 알린다
