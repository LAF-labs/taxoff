# ADR-092: 대표자 개인 로그인으로만 받는 증명서 11종은 발급하지 않고 어디서 받는지 한 줄로 답한다

상태: 채택(대표 2026-12-21 캔버스 https://claude.ai/artifact/4JZYstG2NAzqNpRcwzrd6y "모두 권하는대로")
관련: ADR-091(인증서 창·간편인증), `packages/engine/playbooks/CAPTURE-hometax-cert.md`(2026-11-27 실화면)

## 맥락

홈택스 즉시발급 증명서 중 11종(H-30 소득금액증명, H-35 모범납세자증명, H-37 장려금 수급사실 증명, H-38 연금보험료 공제확인서, H-39~H-45 소득확인증명서 7종)은 사업자 인증서로 로그인하면 「해당 화면은 개인사업자는 이용할 수 없습니다」로 막힌다(2026-11-27 실화면). 앱은 사업장 인증서 하나로 로그인한다. 그런데 대화(PC·폰)와 입력창 해석은 이 서류들로 발급 카드를 만들었고, 실행은 매번 `portal.personal_login_required`로 멈췄다. 대화 머리말도 소득금액증명, 소득확인증명서를 앱이 떼는 서류로 적었다. 단추·메뉴에는 없다.

## 결정

1. `CertDocDef.personalLogin`을 서류 표(`packages/chat-core/src/cert-docs.ts`) 한 곳에 둔다. 11종은 표에 남는다(이름 알아듣기, 지난 실행 카드, 상황판 검사가 그대로 돈다).
2. 발급 카드를 만들던 길 다섯이 이 값을 보고 만들지 않는다: PC 대화 `cert_draft`(상태 `personal_login`), 폰 대화 `cert_draft`(같은 상태), 입력창 해석(`interpret`), 폰이 PC에 맡기는 증명서(`playbook_unavailable`), 문서함 자동 새로 받기 목록.
3. 답은 앱 문장 하나다: `personalLoginText` "소득금액증명은 대표자 개인 인증서로 홈택스에서 받아야 해요."(서류 이름과 조사만 바뀐다). PC는 그 차례를 모델 없이 닫고(카드 결과와 섞이면 카드 문장 뒤에 잇는다), 폰은 그 차례의 도구 결과가 모두 `personal_login`이면 닫는다. 카드와 단추는 없다.
4. 머리말(chat_agent, chat_phone, chat_reply)에서 두 서류 이름을 뗄 수 있는 서류 목록에서 빼고 `personal_login` 뜻을 적는다. 툴셋 판이 바뀌어 게이트웨이와 PC가 같은 커밋으로 나가고, 폰은 chat-core를 다시 받는다(`PHONE_TOOLSET_DIGESTS.chat_phone`).

## 결과

- 대표자 개인 인증서로 로그인하는 길(두 번째 인증서 칸)은 만들지 않았다. 필요해지면 이 값이 그 길의 갈림이 된다.
- 폰에서 카드 서류와 섞인 차례는 모델이 `personal_login` 뜻대로 말한다(고정 문장이 아니다).
