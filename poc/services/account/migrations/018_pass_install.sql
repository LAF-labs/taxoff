-- 계정 서비스 v18: 모의 PASS 신원을 그 앱 설치의 비밀(HMAC)과 묶는다(ADR-080 결정 8 개정 2026-12-17). 칸을 더하기만 한다.
ALTER TABLE pass_checks ADD COLUMN tag_hash TEXT;
ALTER TABLE unlock_pass_shares ADD COLUMN tag_hash TEXT;
