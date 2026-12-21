# ADR-093: 홈택스 로그인 상태는 세션 확인 표시로만 셋으로 가르고, 홈택스 패키지는 실홈택스 통과 기록 없이 게시하지 않는다

상태: 채택(대표 2026-12-21 "이번 오류가 발생한 원인이었던 변경사항을 추적해서 모두 다 고치는 세션")
관련: ADR-039(가짜 홈택스 시험 패키지), ADR-091(H-01 2.6.0 로그인), #219(361c76f, 로그인 2.5.2), #364(66a4ef0, H-01 2.6.0)

## 맥락

2026-12-21 PC 0.1.54와 H-01 2.6.0에서 공동인증서 로그인이 끝난 뒤 s6(`hometax.header.loginLink`가 `^로그아웃$`인가)가 8초 동안 빈 글을 읽고 간편인증 길(s7)로 갔다. s7b가 머리말 링크(`#mf_wfHeader_group1503`)를 눌렀고, 로그인된 화면에서 그 링크는 `doTopLogout()`이라 사장님을 로그아웃시키고 처음으로 돌아갔다.

원인은 #219가 가짜 홈택스에서만 맞는 가정을 넣은 것이다.

- 링크 글은 머리말이 숨으면 빈 글로 읽힌다(`innerText`). 신원 검사는 이름을 받아들여서, 링크를 찾았는데 글이 빈 상태가 된다.
- 링크의 "로그아웃"은 화면 틀에 처음부터 들어 있다. 세션 확인(ATXPPCBA001R17)이 끝나야 로그인/로그아웃이 정해진다.
- "로그아웃이 아니다"를 "로그인 안 됨"으로 읽었다(0.1.53은 같은 경우 사장님께 넘겼다).

엔진에도 같은 가정이 셋 있었다. 재조회(`reverify`)와 체크포인트 재진입은 링크 글로 참/거짓을 정했고, 미리 로그인(`prewarm`)은 플레이북의 첫 `textMatches` 갈림을 빌려 로그인 여부를 읽었다. 미리 로그인의 오독은 뒤에서 인증서 로그인 실행을 다시 띄운다. 게시는 가짜 홈택스 시험만 통과하면 됐다.

## 결정

1. 엔진의 홈택스 로그인 판정 `portalLogin`(`packages/engine/src/run/reverify.ts`)은 셋 중 하나다.
   - `in`: 사용자 줄(`hometax.header.userInfo`)이 보인다. 세션 확인 뒤에만 보인다.
   - `out`: 머리말 링크 글이 `login.loggedOut`("로그인")이다.
   - `unknown`: 그 밖. "로그아웃" 글과 빈 글은 어느 쪽으로도 정하지 않는다.
2. 쓰는 곳은 세 곳이다. 재조회는 `out`일 때만 `reverify.not_logged_in`이다. 체크포인트 재진입은 `out`이 아니면 세션 체크포인트로 간다. 미리 로그인은 `out`이면 `logged_out`, `unknown`이면 `login_unknown`(아무것도 하지 않음)이다. 플레이북 갈림을 빌리지 않는다.
3. 패키지 부분 `packageParts`(`packages/engine/src/core/package-parts.ts`): `login`은 s10 앞 스텝, `closeWindows`, `closeLayers.targets`, 이것들이 쓰는 셀렉터(랜드마크 포함)와 글이다. `own`은 나머지다(판, 생성 시각, 서명, 내용 다이제스트, `lookupsUsed` 제외). 값은 정규 JSON sha256 앞 16자다. 로그인 스텝이 없는 조회 패키지는 `login`이 없다. 홈택스 플레이북 24개는 같은 `login` 값을 쓴다.
4. 엔진은 실행마다 `engine.log`에 `run.package`(실행 id, 주 패키지·조회, id, 판, `login`, `own`, 도메인, 예행 여부)를 남긴다. 도메인은 `manifest.domains[0]`이다. `goto`는 실행 중 manifest 도메인 밖으로 가지 못한다(`step.url_not_allowed`).
5. `scripts/real-pass.mjs record --run <실행 id>`가 맥의 `engine.log`에서 `hometax.go.kr` 실행을 읽어 통과한 부분을 `~/sax-publish/real-pass/<실행 id>.json`에 적는다.
   - 성공: `login`, 주 패키지 `own`, 조회 패키지 `own`
   - 예행 관문 도달(`rehearsal.gate_reached`): `login`, 주 패키지 `own`
   - 미리 로그인 끝(`warm.ready`), `completed_with_issues`: `login`만
6. 게시 CLI의 `prepare`와 `dry-run`은 홈택스 패키지마다 운영 레지스트리의 현재 판과 다른 `login`·`own`에 통과 기록이 없으면 서명 전에 `publish.real_pass_missing`으로 멈춘다. 관문을 끄는 옵션은 두지 않는다.

## 결과

- 가짜 홈택스 시험만으로는 홈택스 패키지를 게시할 수 없다. 로그인 스텝을 바꾸면 실홈택스 로그인 1번, 업무 스텝을 바꾸면 그 업무 실행(예행 포함) 1번이 필요하다.
- 기록은 `run.package`를 남기는 엔진(PC 0.1.55)부터 나온다. 0.1.54 설치본 로그로는 만들 수 없다.
- 다른 포털(정부24 등)은 아직 관문 밖이다.
- 로그인 스텝을 만드는 생성기 네 곳(발급, 신고 받기, 수정, 대량)이 로그인 글 목록을 따로 들고 있다. 이 ADR은 바꾸지 않았다.
