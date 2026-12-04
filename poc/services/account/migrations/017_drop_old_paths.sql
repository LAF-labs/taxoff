-- 계정 서비스 v17: ADR-080 결정 7에서 지운 길의 표와 칸을 지운다. 그 길이 없는 판(게이트웨이와 PC 앱 같은 커밋)을 배포한 뒤에 적용한다(옛 판은 정리 때 이 표를 쓴다, 결정 9).
-- 지우는 것: 이메일 숫자 로그인(login_codes), 이메일로 열기(unlock_email_shares, unlock_codes), 복구 코드(recovery_keys), 서버에 맡긴 열쇠(key_escrow, key_escrow_off),
-- 쓰던 PC 6자리(pc_links), 새 PC로 기록 옮기기(pc_moves), 계정 공유 기록(share_*), AIK 서명 기기 목록(accounts.aik_*, device_list_*), 이메일만으로 더한 기기의 대기(devices.email_hold_until).
DROP TABLE IF EXISTS login_codes;
DROP TABLE IF EXISTS unlock_codes;
DROP TABLE IF EXISTS unlock_email_shares;
DROP TABLE IF EXISTS recovery_keys;
DROP TABLE IF EXISTS key_escrow;
DROP TABLE IF EXISTS key_escrow_off;
DROP TABLE IF EXISTS pc_links;
DROP TABLE IF EXISTS pc_moves;
DROP TABLE IF EXISTS share_rows;
DROP TABLE IF EXISTS share_tasks;
DROP TABLE IF EXISTS share_heads;
ALTER TABLE accounts DROP COLUMN aik_pub;
ALTER TABLE accounts DROP COLUMN aik_pinned_at;
ALTER TABLE accounts DROP COLUMN device_list_version;
ALTER TABLE accounts DROP COLUMN device_list_json;
ALTER TABLE devices DROP COLUMN email_hold_until;
