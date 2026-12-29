# 계정 서비스 환경 변수

비밀(⚿)은 배포 환경의 KMS·비밀 관리자가 주입한다. 저장소·이미지·CI에 두지 않는다. 값이 없거나 형식이 틀리면 기동하지 않는다(`config_<이름>`).

| 이름 | 필수 | 형식 | 설명 |
|---|---|---|---|
| `DATABASE_URL` | 둘 중 하나 | `postgres://…?sslmode=verify-full` | 운영 DB(PostgreSQL). 원격은 `sslmode=verify-full`(고정 앵커 검증, `services/shared/src/pg-tls.ts`) |
| `SAX_SQLITE_FILE` | 둘 중 하나 | 경로 | 개발·시험용 node:sqlite 파일 |
| `DATABASE_POOL_MAX` | 아니오(`10`) | 1~99 | 인스턴스당 PostgreSQL 연결 수. 함수는 `1` |
| `MIGRATE_ON_START` | 아니오(`1`) | `0`·`1` | `0`이면 기동 때 마이그레이션을 하지 않는다(DDL 권한 없는 서비스 역할, [deploy/README](../deploy/README.md) 4절) |
| `TOKEN_SIGNING_SEED` ⚿ | 예 | hex 64자 | 기기 범위 토큰 서명 키(Ed25519 시드). 공개키는 게이트웨이·릴레이·푸시에 `TOKEN_PUBLIC_KEYS`로 준다 |
| `TOKEN_KID` | 아니오(`k1`) | 문자열 | 토큰 키 ID. 회전 시 새 kid로 바꾸고 검증 쪽에는 둘 다 둔다 |
| `ACCT_CLAIM_SIGNING_KEY` ⚿ | 아니오(없으면 `GET /v1/acct-claim` 404) | hex 64자 | `acct_claim` 전용 서명 키(Ed25519 시드). 기기 토큰 키·레지스트리 키와 섞지 않는다(`TOKEN_SIGNING_SEED`와 같으면 기동하지 않음). 공개키는 폰 앱에 고정한다. `cd poc && node --conditions=development services/account/src/acct-claim-pubkey-cli.ts < 시드_파일`(시드는 표준 입력으로, 셸 기록에 남기지 않는다) |
| `KEY_ESCROW_KEY` ⚿ | 아니오(없으면 `/v1/key-escrow` 경로 404, 새 PC는 쓰던 PC의 6자리 승인으로만 붙는다) | hex 64자 | 계정 열쇠 보관 키(X25519 시드, ADR-050). PC가 이 키의 공개키로 계정 열쇠(RK)를 봉인해 맡긴다. DB에 없다(DB만 새면 열리지 않고, 이 값과 함께 새면 모든 계정의 RK가 열린다). 다른 비밀(`TOKEN_SIGNING_SEED`·`ACCT_CLAIM_SIGNING_KEY`·`INTERNAL_CALL_KEY`·`CODE_MAC_KEY`·`LIMIT_ID_KEY`·`BILLING_KEY_SEAL_KEY`)과 같으면 기동하지 않는다. **잃거나 바꾸면** 맡긴 줄이 열리지 않아 PC들이 다시 켜져 새로 맡길 때까지 새 PC는 6자리 승인으로만 붙는다(자료 손실은 없다). 만들기: `openssl rand -hex 32` |
| `PASS_PROVIDER` | 아니오(없으면 `/v1/pass`·`/v1/unlock-pass` 경로 404) | `mock` \| `sms` | 본인확인(ADR-080 결정 8). 대행사 계약 전이라 `mock`(창에 적은 이름과 앱 설치가 신원, 개발·시험용) 또는 `sms`(휴대폰 문자 인증번호, 운영 2026-12-21~, 아래 `SOLAPI_*`와 `RELAY_INTERNAL_URL` 필요)다. 다른 값이면 기동하지 않는다. 대행사 CI로는 모의·문자 계정을 찾지 못한다 |
| `PASS_CI_KEY` ⚿ | `PASS_PROVIDER`가 있을 때 | hex 64자 | PASS 결과(CI)의 HMAC 키. 계정은 이 HMAC으로 찾는다. DB에 없다. **바꾸면 모든 계정을 PASS로 다시 찾을 수 없다.** 다른 비밀과 같으면 기동하지 않는다. 만들기: `openssl rand -hex 32` |
| `MEMBER_INFO_FROM` | 아니오(없으면 회원 정보를 모으지 않는다) | `YYYY-MM-DD` | 회원 정보 처리방침을 게시한 날(한국 시간, ADR-108). **게시하기 전에는 넣지 않는다** |
| `MEMBER_INFO_KEY` ⚿ | `MEMBER_INFO_FROM`이 있을 때 | hex 64자 | 회원 휴대폰 번호 봉인 키(AES-256-GCM). 다른 비밀과 같으면 기동하지 않는다. 바꾸거나 잃으면 저장한 번호를 볼 수 없다 |
| `SOLAPI_API_KEY` | `sms`일 때 | 영문·숫자 | 솔라피 API 키(v3, 문자 발송·잔액 조회 권한). 솔라피 문자 키는 등록한 고정 IP에서만 쓰여서 룸 호스트 고정 IP만 허용하고, 계정 서버는 `RELAY_INTERNAL_URL`의 `/internal/v1/solapi`로 보낸다. 30일 안 쓰면 꺼져서 정리 작업이 하루 한 번 잔액을 묻는다(`account.solapi.balance_ok`·`balance_low`) |
| `SOLAPI_API_SECRET` ⚿ | `sms`일 때 | 영문·숫자 | 위 키의 비밀. 계정 서버에만 둔다(룸 호스트는 서명된 요청만 넘긴다) |
| `SOLAPI_SENDER` | `sms`일 때 | 숫자(`-` 허용) | 솔라피에 등록한 발신번호. 등록이 만료되기 전에 솔라피에서 다시 인증한다 |
| `REVIEW_LOGIN_SHA256` | 아니오(없으면 아이디 로그인 꺼짐) | hex 64자 | 결제 심사자용 계정 하나의 `SHA-256(아이디 ‖ 0x00 ‖ 비밀번호)`(ADR-080 개정 2026-12-24). `sms`일 때만 쓴다. 비밀번호는 무작위 80비트 이상으로 만들고 원문은 서버에 두지 않는다. 심사가 끝나면 지우고 재배포한다 |
| `LIMIT_ID_KEY` ⚿ | 예 | hex 64자 | 한도 키(계정·기기 ID) HMAC 비밀. DB에 없다(DB를 읽어도 한도 키를 다시 계산할 수 없음, [CONTRACT §10](../shared/CONTRACT.md)). 바꾸면 진행 중인 한도 창(≤ 1시간)만 처음부터 센다 |
| `ACCOUNT_PUBLIC_ORIGIN` | 예 | `https://…` | DPoP `htu` 검증에 쓰는 공개 origin |
| `BILLING_RETURN_URL` | 예 | URL | 결제 창이 돌아올 주소 |
| `FREE_TO_PAID_ASK` | 아니오(없으면 예전처럼 무료 중에도 카드를 받는다) | `1` | 무료가 끝나기 7일 전부터 [계속 쓰기]를 묻고 그때부터 카드를 받는다(ADR-109). 카드 창 모양이 바뀌므로 **토스 심사가 끝나고 이용약관을 고친 뒤에 켠다** |
| `PG_PROVIDER` | 예 | `mock` \| `toss` | `mock`은 웹훅 모의 PG. `toss`면 토스페이먼츠 자동결제(빌링키, 아래 셋 필요). 다른 값이면 기동하지 않는다 |
| `TOSS_CLIENT_KEY` | `toss`일 때 | `test_ck_…` \| `live_ck_…` | 토스 개발자센터 **API 개별 연동 키**의 클라이언트 키(결제위젯 키 `gck`는 거부). 카드 등록 창에 나간다(공개 값) |
| `TOSS_SECRET_KEY` ⚿ | `toss`일 때 | `test_sk_…` \| `live_sk_…` | 같은 키 묶음의 시크릿 키. 클라이언트 키와 테스트/라이브가 다르면 기동하지 않는다. `test_` 키면 실제 청구가 없다 |
| `BILLING_KEY_SEAL_KEY` ⚿ | `toss`일 때 | hex 64자 | 빌링키 봉인 키(AES-256-GCM). DB만 유출되면 빌링키를 쓸 수 없다. 다른 비밀과 같은 값이면 기동하지 않는다. 바꾸면 기존 빌링키를 못 열어 카드를 다시 등록해야 한다 |
| `MOCK_PG_SECRET` ⚿ | 아니오 | 문자열 | 모의 PG 웹훅 서명 비밀(없으면 기동마다 무작위) |
| `MAIL_PROVIDER` | 예 | `mock` \| `ses` | 기본은 `mock`(모의 메일). `ses`면 AWS SES v2(서울)로 보낸다(아래 셋 필요, deploy README 3절 6번). 다른 값이면 기동하지 않는다 |
| `SES_FROM_ADDRESS` | `ses`일 때 | 이메일 주소 | 보내는 주소(SES에서 인증한 도메인 안) |
| `SES_ACCESS_KEY_ID` ⚿ | `ses`일 때 | 영대문자·숫자 | `ses:SendEmail`만 가진 IAM 키 ID |
| `SES_SECRET_ACCESS_KEY` ⚿ | `ses`일 때 | 문자열 | 위 키의 비밀 키 |
| `INTERNAL_CALL_KEY` ⚿ | 예 | hex 64자 | 내부 호출 서명 키(HMAC-SHA256: 메서드·경로·본문 SHA-256·시각 ±60초·1회용 nonce, 상수 시간 비교, 팀장 결정 2026-11-06 #135). 서비스·룸 호스트가 같은 값. `TOKEN_SIGNING_SEED`·`ACCT_CLAIM_SIGNING_KEY`와 같으면 기동하지 않는다 |
| `STOP_HOOK_URLS` | 아니오 | 쉼표 구분 내부 URL | 긴급 정지·폐기를 알릴 **다른 호스트**의 릴레이·푸시(서명 호출). 함수 배포에서는 같은 배포 안 푸시를 함수로 부르고 여기에는 룸 호스트만 둔다 |
| `RELAY_INTERNAL_URL` | `sms`일 때 | 내부 URL | 룸 호스트 릴레이 내부 주소(`INTERNAL_CALL_KEY` 서명). 폰 대리 등록 때 페어링 룸 소비 확인(`/internal/v1/rooms/:id/redeem`)과 본인 확인 문자 발송(`/internal/v1/solapi`)에 쓴다. 없으면 데스크톱 기기 토큰의 폰 등록은 `404 relay.room_unavailable` |
| `TRUST_PROXY` | 아니오 | `1` | 앞단 프록시의 `X-Forwarded-For`를 한도 키에 쓴다(IP는 저장하지 않고 당일 솔트 HMAC만, CONTRACT §10) |
| `PORT` / `HOST` | 아니오(`8080` / `0.0.0.0`) | | |
