# 제품 플레이북 원본(서명 전)

레지스트리에 게시할 제품 패키지의 원본이다. 앱은 이 폴더를 읽지 않는다. 엔진은 레지스트리에서 받은 서명된 `.sxp`만 로드한다(D03 §3.1, `RegistrySync`).

| 폴더 = 패키지 id | 종류 | 버전 |
|---|---|---|
| `hometax.invoice.issue` | playbook(H-01 전자세금계산서 발급) | 2.7.0 |
| `hometax.invoice.lookup` | lookup(발급 목록 조회, 기간 구분 발급일자, 쪽 크기 50, 총 건수) | 1.4.0 |
| `hometax.invoice.amend` | playbook(H-06 수정세금계산서 발급, ADR-058. 다섯 사유, 내국신용장은 2차) | 1.3.1 |
| `hometax.invoice.email_status` | lookup(메일 발송 상태) | 1.4.0 |
| `hometax.cert.taxpayment` | playbook(H-04 납세증명서(국세) 발급) | 1.1.2 |
| `hometax.cert.issued_list` | lookup(민원신청 처리결과 조회. 민원증명 공통: H-04 verify, H-03·H-08·H-09도 같이 쓴다) | 1.0.1 |
| `hometax.cert.biz_registration` | playbook(H-03 사업자등록증명) | 1.1.2 |
| `hometax.cert.vat_tax_base` | playbook(H-08 부가가치세 과세표준증명) | 1.1.2 |
| `hometax.cert.financial_statements` | playbook(H-09 표준재무제표증명) | 1.1.2 |
| `hometax.report.sync` | playbook(월 리포트 홈택스 자동 받기, ADR-069. 읽기 전용, 조회 화면은 금고 `report.readScreen`) | 1.0.2 |

- 파일: `manifest.json`·`playbook.json`·`selectors.json`·`strings.ko.json`.
- manifest의 `contentDigests`·`lookupsUsed[].digest`·`signatures`는 자리표시다. 게시 도구가 원시 바이트로 채우고 package 키 2개로 서명한다(클라우드 트랙 게시 도구, 서명은 사용자).
- 홈택스 셀렉터: H-01 3종(`hometax.invoice.*` 2.3.0·1.2.0)은 2026-11-11 실제 발급 1건 캡처(부장 세션, 레포 밖 기록)에 맞춰 다시 썼다. 실제 id(`mf_txppWframe_…`)·직접 주소·창 순서·요청(actionId)·그리드 `data-col_id`.
  캡처가 없는 부분(로그인 절차 세부, 보안카드·사업자 간편인증 갈래, 인증서 창 [취소] 뒤 화면, 세션 만료, 접근성 이름 일부)은 가정이고 사람 차례로 둔다. 가정 목록은 PR 본문. 건조 실행: `tests/h01-real-dryrun.test.ts`(가짜 홈택스 `tests/hometax-fake.ts`).
  민원증명(`hometax.cert.*`) 셀렉터는 아직 실제 화면과 대조하지 않았다(PoC-3 뒤, ADR-025 PoC 상한).
- 시험은 이 원본을 골든 패키지로 쓴다(`tests/core-fixtures.ts`). 바꾸면 레지스트리 샘플(`tests/fixtures/registry`)을 다시 만든다.
- fixture 포털(가짜 페이지) 패키지는 여기 두지 않는다. `tests/`에서만 만든다(ADR-039).
- `hometax.report.sync`는 `scripts/playbooks/hometax-report-sync.ts`에서 만든다(`node --conditions=development scripts/gen-report-playbook.ts`).
- `hometax.cert.{biz_registration,vat_tax_base,financial_statements}` 3개는 공유 템플릿 `scripts/playbooks/hometax-certificate.ts`(ADR-018 결정 2: 즉시발급 민원증명 하나)에서 만든다. 발급 확인 조회는 H-04와 같이 쓰는 `hometax.cert.issued_list`(LAF-labs/taxoff#247)를 참조만 한다. 손으로 고치지 말고 템플릿을 고친 뒤 `node --conditions=development scripts/gen-cert-playbooks.ts`로 다시 만든다(시험 `tests/cert-playbooks.test.ts`가 같은지 본다).
- 민원증명 셀렉터·메뉴·조회 열은 실기기 캡처 전이다. 캡처할 것은 `CAPTURE-hometax-cert.md`(템플릿이 같이 만든다).
- 민원증명 승인 카드(`cert.confirm`)의 요약 칸(서류·사용 용도·제출처·주민번호 공개 여부, H-04와 공통)은 앱 내장 승인 바 요약 표(`core/loader.ts` APPROVAL_SUMMARIES)·fieldKey 닫힌 목록(`gate.ts` FIELD_KEYS)·데스크톱 카드 라벨(`approval-gate.ts` summarizeCert)에 있다. 게이트 요청(`buildGateRequest`·`gateSelfCheck`·`run/card.ts` readbackCard)은 승인 카드 id별 앱 내장 표 `gate.ts` GATE_CARDS를 본다: `invoice.confirm` = docType `H-01`·13칸, `cert.confirm` = docType `cert`·4칸(CERT_READBACK_KEYS). 데스크톱 승인 바가 docType `cert`에 summarizeCert를 고르기 전에는 민원증명 게이트가 무장 거부(요약 칸 없음)로 닫힌다.

## H-04 납세증명서(국세) — 캡처 필요(실기기, S16)

H-04 패키지(`hometax.cert.taxpayment`·`hometax.cert.issued_list`)의 셀렉터는 대부분 **실제 화면과 대조하지 않은 자리표시**다.

2026-11-10 캡처(개인사업자 사업자 인증서 로그인)로 확정·반영한 것:
- 메뉴 직접 주소: 납세증명서 `tm2lIdx=4315010000&tm3lIdx=4315010300`, 처리결과 조회 `4315050000`(둘 다 `websquare.html?w2xPath=/ui/pp/index_pp.xml&tmIdx=43…`).
- **납세증명서는 개인사업자(사업자 인증서) 로그인으로 열리지 않는다.** 알림 "해당 화면은 개인사업자는 이용할 수 없습니다."(`mf_wfHeader_info<숫자>`)가 뜬다. 그래서 양식 체크포인트(`s11`, 양식 또는 알림)를 지난 뒤 `s11a`가 이 문구를 보면 `portal.personal_login_required`(H-03·08·09와 같은 코드·알림 항목 `hometax.cert.alert`·문구 `cert.block.personalOnly`)로 멈추고, 데스크톱이 "대표자 개인 인증서로 다시 로그인" 안내를 보인다. 양식은 대표자 개인(주민번호) 로그인으로 다시 캡처한다.
- 처리결과 조회: 조회기간은 [1주일]·[1개월] 버튼, 민원명 칸 `#mf_txppWframe_ibx_cvaKndNm`, [조회] `#mf_txppWframe_btn_search`. 결과는 카드 목록이고 접수번호(`…_tbx_rcatNo`)를 눌러 들어간다. **용도·제출처 열이 없어** verify `match`는 민원명(`certDoc`)뿐이다. `bind` 변수 이름은 즉시발급 3종과 같은 `issueNo`이고 값은 목록의 접수번호다.

나머지는 아래 화면을 실기기에서 캡처해 확정한다. 이름·역할은 H-01과 같은 틀로 적었다(`lastVerified`는 원본을 쓴 날). 실기기에서 아래 화면을 캡처해 셀렉터(role·접근성 이름·css 후보)·URL·선택지를 확정한다. 그 전에는 레지스트리에 게시하지 않는다.

| # | 화면 | 확정할 것 |
|---|---|---|
| CAP-1 | 홈택스 첫 화면(로그인 전·후) | `hometax.nav.home`, 로그인 성공 표지(`hometax.login.successMarker` 문구) |
| CAP-2 | 로그인 화면: **대표자 개인** 공동·금융인증서 / 간편인증 선택 | `hometax.login.startButton`(지금 이름 "공동·금융인증서"), 인증서 창이 뜨는 프레임(금고 비밀 창 b 대상), 메뉴 차단 알림의 접근성 역할·이름(`hometax.cert.alert`, 지금 dialog "알림") |
| CAP-3 | 자동입력 방지 문자(나오는 경우) | `hometax.captcha.*` |
| CAP-4 | 민원증명 › 납세증명서(국세완납증명) 신청 화면(**대표자 개인 로그인**) | 진입 URL(`s10`·`s11`), 양식 랜드마크 이름, 칸 7개(사업자등록번호·상호·민원명·사용용도·제출처·주민등록번호 공개여부·발급부수)의 역할·이름, 양식 안 다른 입력 칸(V-03j: 전부 readback 대상) |
| CAP-5 | 사용용도·제출처 드롭다운 펼친 상태 | 선택지 문구 → IR `inputs.purpose.values`·`inputs.submitTo.values`. 주민등록번호 비공개 선택지 문구(`allowedConstants` "공개안함"). 민원명 표시 문구(`strings` `cert.doc.taxpayment`) |
| CAP-6 | [신청하기] 직후(확인 대화상자·전자서명 창이 뜨는지) | 확인 문구가 있으면 `submit.expectConfirm`, 서명이 있으면 `submit.signFlow`(지금 없음), 실패·취소 신호 → `verify.failSignals` |
| CAP-7 | 신청 요청의 HAR(`/wqAction.do` actionId) | `selectors.commitEndpoints`(지금 비어 있음: H-01 항목과 합집합이라 실행은 되지만 커밋 가드가 이 요청을 분류하지 못한다) |
| CAP-8 | 민원신청 처리결과 조회의 카드 목록·접수번호를 눌러 들어간 화면(신청 뒤, 사용자 승인 필요) | 목록·카드의 접근성 역할·이름(`hometax.certlookup.rows`, 지금 list), 민원명 칸이 searchbox인지(V-22: 조회 fill은 searchbox·combobox만), 접수번호 → 열람 창 |
| CAP-9 | 처리결과의 [출력]·[열람] → 증명서 화면 | `hometax.cert.taxpayment.result.printButton`, 문서 화면 랜드마크(`doc.root`), 새 창(팝업)인지, 인쇄 PDF에 유효기간 글자가 남는지(docmeta `national_tax_cert`) |
| CAP-10 | 사업자용 간편인증으로 민원증명이 발급되는지(ADR-018 결정 10) | 안 되면 H-04는 공동·금융인증서 경로만 |

- 로그인·비밀: 인증서 비밀번호는 사용자가 전용 Chrome의 인증서 창에 직접 넣는다(`sign` → `human:secret`, 금고 비밀 창 (b), ADR-020 결정 2). 보안카드는 전자(세금)계산서 발급 전용이라 H-04에 없다(02 §5.1).
- 개인 프로필(02 §10 "개인/사업자")은 v1.0.0에 없다. 신청인 대조가 `$profile.bizNo`라 business만 받는다(V-12). 대표자 개인 로그인 양식에 사업자번호 칸이 없으면(주민번호로 신청) 이 대조와 프로필 종류를 다시 정한다(CAP-4 뒤).
- 승인 카드는 민원증명 공통 `cert.confirm`이고 요약 칸은 `certDoc`·`certPurpose`·`certSubmitTo`·`rrnDisclosure`다(팀장 결정 2026-11-09). 요약 표(`APPROVAL_SUMMARIES`)·`FIELD_KEYS` 항목은 데이터 세션 PR이 넣는다.
- 조회 `hometax.cert.issued_list`는 IR 조회 패키지다(H-01 조회와 같은 방식, 서명 대상). 입력 `certDoc`은 민원명이고(verify match 키와 같은 이름, IR 조회 관례), 건수 `hometax.certlookup.count`·카드 목록 이름·값 쌍(strings `lookup.table.labelCss`·`valueCss`)은 캡처 전 자리표시이고, 즉시발급 3종도 같은 패키지를 쓴다.
- 엔진: 게이트 카드는 GATE_CARDS(`cert.confirm` 4칸), 제품이 받는 id는 `registry-sync.ts` PRODUCT_PACKAGE_IDS(H-01·H-03·H-04·H-08·H-09, 조회는 lookupsUsed로 따라온다). RunService(세금계산서 입력·원장 재료)는 아직 `invoice.confirm`만 게이트를 연다(민원증명 실행 입력·원장 재료는 후속).

- 2.2.1(2026-11-13): 실제 0.1.10 실행이 s12 등록번호 칸에서 R-A1 동일성 불일치로 사람 차례가 됐다. 실화면 접근성 이름은 빈 칸이다(reports/raw/poc-3-mac-landmarks.json). title에서 가져온 정확 일치 이름 패턴 3개(등록번호·[확인]·1행 품목)를 빈 이름도 통과하게 풀고 label·role 후보를 더했다. 등록번호 입력 칸에 fieldKey counterpartBizNo를 주어 하이픈을 정규화하고, 미리보기 글은 readbackOf로 바꿨다. recovery.default는 {retry 2}이고, 게이트 뒤·제출·verify·save_pdf·로그인 대기 s5는 retry 0이다. 가짜 홈택스는 실화면처럼 그 칸들의 title을 뺐다.
- 2.2.2(2026-11-13, 앱 0.1.11 이상, 게시 minAppVersion 0.1.11): 로그인 s4~s5를 사람 600초 대기에서 공동인증서 로그인으로 바꿨다. 인증서 탭 → [공동·금융인증서] → 인증서 창(iframe#dscert) 목록 첫 행 → 금고 비밀번호(human kind secret, 칸 hometax.cert.password는 frame `iframe#dscert`) → [확인] → "로그아웃" 대기. 발급 서명 signFlow.steps.cert는 human:secret과 confirmTarget(인증서 [확인], 커밋)이고, readyTarget은 인증서 창 안 첫 행이다(창 문서가 다 뜬 뒤에 금고 창을 연다). 인증서 창 id는 공개 정적 파일(UI/ML4Web_Main.html 등)에서 읽었다. 인증서는 MagicLine이 처음 골라 둔 행(0번)을 쓴다. 이름으로 고르기는 아직 없다.
- 2.3.0(2026-11-13, IR rev v1.3.6, 앱 0.1.12 이상, 게시 minAppVersion 0.1.12. 2.2.2는 게시하지 않았다): 대표 지시 "정확하고 프로답게". 공급받는자·품목·비고 칸은 실기록 id + 영역 landmark + 실기록 이름(빈 이름만 허용) + expect visible·enabled·editable. 처리 중 표시(`[id$="_wq_processMsgComp"]`)는 `wait gone`으로 기다린다(s0a·s3a·s11a·s13b·s18b, 고정 지연 없음). 인증서는 이름으로 고른다: 로그인 s4d `pick`(하나면 그것, 여럿이면 프로필 cert_name과 같은 행), 못 고르면 s4e 핸드오프 → 사람이 한 번 누르고 [다 했어요] → s4f `pick use:selected remember:certName`(이름을 프로필에 저장). 발급 서명은 `signFlow.certPick`(같은 규칙, 못 고르면 서명 차례), readyTarget은 인증서 목록(0번 행 고정 없음). [공동·금융인증서]가 여는 안내 새 창("크롬,엣지 이용자에 대한 공동인증서 로그인 시 팝업")은 `closeWindows`로 닫는다. 공지 레이어·세션 연장은 엔진 AI 판정 몫.
- 2.3.10(2026-11-27): 로그인은 별도 로그인 페이지의 [공동·금융인증서] 단추를 바로 누르고 인증서 창 루트를 기다린다(창이 뜨면 단추가 가려져 재클릭은 실패한다). 창이 안 뜨면 간편인증으로 넘긴다. 판을 올린 8개 패키지에 같이 적용한다.
- 2.4.1(2026-12-14): 인증서 창 드라이브는 이름(`HardDisk`) 대신 드라이브 메뉴 첫 항목(`#hdd_driver_0`)을 누른다. 한국어 Windows의 MagicLine4NX 1.0.0.32는 같은 항목을 "로컬 디스크 (C:)"로 보여 s8a가 15초 기다리다 간편인증으로 넘어갔다(Windows 실기기 1214b). 첫 드라이브에 인증서가 없으면 s4d가 사람에게 고르게 한다. `hometax.cert.driveHdd`를 쓰는 24개 패키지의 판을 올렸다(민원증명 기본판 1.0.1).
- 2.4.2(2026-12-16): 공급받는자 사업장 주소 칸을 건드리지 않는다. 등록번호 [확인] 뒤 홈택스가 등록된 사업장 주소를 채우는데, s14b가 장부 주소로 덮거나(장부에 다른 주소가 있을 때) 비웠다(장부에 주소가 없을 때, 대표 실화면 확인). 주소는 세금계산서 필요적 기재사항이 아니라 홈택스 조회 값을 그대로 쓴다. s14b와 `hometax.invoice.form.counterpartAddress`를 빼고, s19f의 주소 대조를 뺐다. 미리보기 주소는 s19b가 계속 읽어 빈 장부 주소를 채운다.
- 2.5.0(2026-12-16): 비고를 넣는다. 거래처마다 저장한 비고(입금 계좌 안내 등)가 있으면 s16b가 `hometax.invoice.form.remark`에 넣고, 없으면 칸을 비운다. s19f가 미리보기 비고를 입력과 대조한다(비고가 없으면 빈 칸이어야 한다). 입력 `remark`(선택)를 더했다. 길이는 표준 비고 150바이트(한글 2바이트)로 앱이 자른다. 실홈택스 길이 셈은 맥 묶음에서 확인.
- 2.5.1(2026-12-16): 공급받는자 성명 칸도 건드리지 않는다. 등록번호 [확인] 뒤 홈택스가 등록된 대표자 성명을 채우는데, s14a가 장부 대표자명으로 덮었다(장부 값이 옛 대표자거나 잘못 적혔을 때 홈택스 등록 값과 다른 성명으로 발급). 성명은 사업장 주소처럼 필요적 기재사항이 아니라 홈택스 조회 값을 그대로 쓴다. s14a와 `hometax.invoice.form.counterpartRepName`을 빼고, s19f의 성명 대조를 뺐다. 미리보기 성명은 s19b가 계속 읽어 빈 장부 대표자명을 채운다.
- 2.5.2(2026-12-16): 홈택스 로그인 시작이 느리고 로그인을 두 번 하던 문제. 실화면(로그아웃 상태, 로그인 없음)에서 확인한 원인 셋을 고쳤다. ① 머리말 링크(#mf_wfHeader_group1503)는 첫 화면 틀에 "로그아웃"으로 들어 있고, 세션 확인 요청(ATXPPCBA001R17)이 끝나야 "로그인"/"로그아웃"으로 바뀐다. 확인이 늦으면 s2가 로그아웃 상태를 로그인으로 읽었다. ② 앱 안 홈택스 화면은 요청이 멎지 않아, 로그아웃일 때 s2가 매번 상한 8초를 다 기다렸다. ③ 로그인 화면 안내 글 "…반드시 [로그아웃]을 하시기 바랍니다." 때문에 s5·s7f("로그아웃" 글 기다림)가 인증서 확인 직후 바로 통과했고, s10이 로그인 마무리(SSO) 중에 주소를 옮겨 로그인이 풀렸다. 고침: s0은 세션 확인이 끝난 표시(로그인 사용자 줄 `hometax.header.userInfo` #mf_wfHeader_memUserInfo·#mf_wfHeader_nonMemUserInfo가 보임, 또는 링크가 "로그인")를 기다리고, s2는 사용자 줄로 바로 가른다. s5·s7f는 로그인 화면 [공동·금융 인증] 탭이 사라질 때까지 기다리고(로그인이 끝나면 홈택스가 그 자리에서 메인을 그린다), s6·s7g는 링크 글 "로그아웃"으로 가른다(글은 숨어도 읽힌다. 아래로 60px 넘게 내리면 머리말 윗줄이 숨는다). s6이 아니면 간편인증(s7)으로 넘긴다. `hometax.login.successMarker`는 뺐다. 로그인 단계를 쓰는 24개 패키지의 판을 올렸다(민원증명 기본판 1.0.2).
- 2.6.0(2026-12-20, IR rev v1.3.10, 게시 minAppVersion 0.1.54, ADR-091): 간편인증 사장님은 인증서 창을 열지 않는다. 로그인 화면(s4) 뒤 s4s가 `signMethodIs: simple_auth`이면 간편인증 탭(s7c)으로 간다. 인증서 목록 `pick`은 프로필 이름(`certName`)이 있으면 행이 하나여도 이름이 같아야 고르고(다르면 s4e 사람 차례, 서명은 서명 차례), 같은 이름이 여럿이면 넷째 칸 만료일(`rows.expires`)이 가장 늦은 행을 고른다. 넷째 칸이 만료일인지는 실화면 확인 전(가정, 못 읽으면 전처럼 사람 차례). 로그인 단계를 쓰는 24개 패키지의 판을 올렸다(민원증명 기본판 1.0.3).
- 2.6.1(2026-12-21, ADR-091 개정): 로그인 직후 머리말 [로그아웃] 링크를 읽어 로그인을 가르지 않는다. 실로그인(0.1.54)에서 홈택스가 세션 확인 전 틀을 그리는 동안 링크 글이 비어("") s6이 거짓 → 간편인증 길로 빠지고, s7b가 머리말 링크를 눌러 로그아웃시켰다. 공동인증서 로그인 뒤 s5a가 홈택스의 로그인 사용자 줄(`hometax.header.userInfo`)을 60초까지 기다리고, s6a가 그 줄로 로그인을 확인한다. s2a·s7h는 링크가 '로그인'일 때만 링크를 누르고, 간편인증 뒤(s7j·s7g)도 같은 줄로 확인한다. 정하지 못하면 사람 차례. 24개 패키지 판을 올렸다(민원증명 기본판 1.0.4).
- 2.6.2, 조회 1.4.0, 수정세금계산서 1.1.8(2026-12-22, ADR-042 결정 9): 발급목록을 하루 10건이 넘어도 다 읽는다. 조회 1.4.0은 화면이 준비되기를 기다려 쪽 크기 50을 고르고 총 건수(`#mf_txppWframe_txtTotal`)를 함께 읽는다. 목록 요청의 actionId(`lookup.table.request`)도 적어, 그 요청이 답을 받아야만 0건으로 읽는다. 발급과 수정세금계산서는 쓰는 조회 판만 바뀌었다. 하루 50건까지는 앱 0.1.54부터 그대로 돈다(게시 minAppVersion 그대로). 51건부터는 쪽을 넘길 줄 아는 앱이 있어야 다 읽고, 그 전 앱은 "확인 못 함"으로 끝낸다. 실홈택스 통과 때 볼 것: 그날 발급이 0건인 목록에서 총 건수 칸이 `0`인지, 11건 넘는 날 50줄이 모두 표에 있는지.
- 수정세금계산서 1.1.9(2026-12-23, 실화면 실행): 작성일자 두 칸(`calWrtDtTop_input`, `calWrtDtBot_input`)을 날짜로 견준다. 실화면의 칸은 이름이 「작성일자」이고 칸에 있는 동안 줄표 없이 `20261223`으로 보여, `2026-12-23`과 글자로 견주던 s80이 맞게 넣고도 멈췄다. 0.1.55용은 같은 고침에 조회 1.3.0을 쓰는 1.1.8이다(`claude/amend-date-0155`). main의 1.1.8은 게시하지 않는다.
- 2.7.0, 수정세금계산서 1.3.0(2026-12-28, ADR-059): 카드의 세액이 홈택스 셈(공급가액의 10%, 원 미만 버림)과 1원 다를 때만 세액 칸(`genEtxivLsatTop_0_edtLsatTxamtTop`, 수정의 아래 칸은 `…Bot_0_edtLsatTxamtBot`)을 카드 값으로 고친다(선택 입력 `tax`, s17f~s17p, s72f~s72p, s75g~s75q). 공급가액 합계(`edtSumSplCftTop`, `…Bot`)가 카드와 같아진 뒤에 고치고, 합계금액이 카드와 같아진 뒤에 미리보기로 간다. 전에는 부가세 포함 100,000원이 9,090원과 9,091원으로 어긋나 s19f에서 멈췄다. 세액이 같은 건은 갈래 하나(s17f)만 더 지나고, 옛 앱은 `tax`를 넘기지 않아 전과 같다. 세액 칸을 고칠 수 있는 근거: 아래 칸은 실측(2026-12-23), 위 칸은 녹화(2026-12-22)에서 잠겨 있지 않다. 합계가 따라오는 것과 `edtSumSplCftBot`은 실화면에서 확인하지 않았다. 게시 전에 부가세 포함 98원(89원 + 9원)으로 실발급해 확인한다.
- 수정세금계산서 1.3.1(2026-12-30, 실화면 실행, ADR-058 개정 메모): 미리보기 [발급하기]에 확인창 문구 `amend.confirmOverOriginal`을 건다(`submit.expectConfirm`). 줄이는 금액이 당초분 공급가액보다 크면 홈택스가 「감소금액이 당초분의 공급가액을 초과합니다. 발급하시겠습니까?」라고 묻는다(늘려 고친 계산서를 남김없이 줄일 때. 11원을 12원으로 고친 뒤 취소한 건에서 봤다). 전에는 이 물음을 닫아 인증 창이 뜨지 않았고 3분 뒤 확인 필요로 끝났다. 이제 이 문구만 수락하고, 다른 물음은 닫은 뒤 인증 창을 기다리지 않고 확정 조회로 간다(ADR-063 결정 4). 물음이 없는 보통 수정발급은 누른 뒤 확인창을 5초까지 기다린 다음 인증으로 간다(엔진 `CONFIRM_SEEN_MS`). 셀렉터와 다른 스텝은 그대로다.
- 2.3.1(2026-11-13, IR rev v1.3.7, 앱 0.1.13 이상, 게시 minAppVersion 0.1.13. 0.1.12 엔진 스키마는 최상위 closeLayers를 거부한다): 실화면 첫 실행(0.1.12 + 2.3.0)이 메인에서 멈췄다. 같은 날 실제 hometax.go.kr 로그인 전 구간을 headless 스크래치 프로필로 돌려(로그인·입력 없음) 고쳤다. ① 직접 주소 `menuCd=index3`은 실화면에서 메인을 그린다 → s3을 머리말 [로그인] 클릭으로(2.3.0 멈춤의 직접 원인). ② 메인 공지 레이어(`mf_txppWframe_A_<숫자>` w2popup_window, [닫기] `_wframe_btnClose`) → `closeLayers{targets, until:"s12"}`. ③ 인증서 창 `#ML_window`의 실제 역할은 dialog(로그인 [확인]·발급 서명 [확인]의 landmark) → cert.root·invoice.sign.root 역할 고침. ④ 새 프로필의 인증서 창은 [브라우저] 저장 위치라 목록이 비어 있다 → s8 [하드디스크/이동식] → s8a·s8b 드라이브 [HardDisk]. ⑤ 공동인증서 로그인이 안 되면(창·목록 안 뜸 s4c·s8~s8b, 인증서 없음 s4d, 비밀번호 틀림·로그인 글 안 보임 s4g·s5) `checkpoint:simple_login`(s7~s7g): 메인 → [로그인] → [개인용 간편인증] → 핸드오프 login.simple_auth(휴대폰 확인만 사람) → 로그인 확인. ⑥ 로그인 전 처리 표시 기다림(s0a·s3a) 삭제, `wait gone`은 여럿이거나 계속 보이면 지나간다. ⑦ session 체크포인트 재진입은 로그아웃이어도 핸드오프하지 않는다(s2→s3 자동 로그인).
- 2.3.2(2026-11-13, 앱 0.1.13 이상, 게시 minAppVersion 0.1.13): 대표 지시 "불필요한 홈택스 기본 팝업은 바로 닫거나 아예 안 뜨게". 금고 일반 장치(desktop-2)가 읽는 strings 넷: `popup.hide`(새 문서마다 display:none, 메인 공지 `div[id^="mf_txppWframe_A_"].w2popup_window.pop`만), `popup.hide.idPrefix`·`popup.hide.cookie`(숨긴 공지마다 "오늘 하루 보지 않기"와 같은 쿠키 `https://hometax.go.kr?openPopCheck<A_공지번호>`, 24시간), `popup.window.close`(공동인증서 안내 새 창 UTXPPABC14를 주소로 즉시 닫음). 알림(.msg)·미리보기·발급 확인·인증유형·발급 완료·#dscert는 숨기지 않는다. 실측: 실제 hometax.go.kr 공개 화면 headless 스크래치 프로필. `cert.pickOne` 글의 [다 했어요]를 앱 버튼 이름 [이어서]로.
- 2.3.3(2026-11-13): 실화면 예행 run-ff36aa3e(0.1.17, 2.3.2)가 s12 [등록번호]에서 step.identity_mismatch로 멈췄다. 2.3.0에서 넣은 영역 landmark(`counterpartArea` #grpDmnr1000Top table·caption, `itemArea` #grpLsat2002Top)는 실화면 접근성 트리로 확인한 적이 없었다(실화면은 공급자·공급받는자가 한 표에 나란히). 공급받는자 칸 7개·품목 칸 3개의 landmark를 실화면에서 통과한(s11) `form.root`로 바꾸고 두 영역 항목을 뺐다. 칸 자체는 고유 id·역할·이름(실기록 빈 이름)·editable 그대로.
- 민원증명 1.1.0(H-03·H-04·H-08·H-09)과 조회 1.0.1(2026-11-24, IR rev v1.3.9, ADR-062): 발급 확인 뒤 `s31` 처리결과 조회(상위 메뉴 4315000000, 실화면) → `s31b` pick rows.button(접수번호가 같은 행의 [출력]) → 경고 「예」 → `s32 save_pdf original`(금고 `pdf.original`이 원본 뷰어에서 원본 PDF). 조회 패키지 첫 주소의 상위 메뉴를 4315050000에서 4315000000으로(틀린 주소가 로그아웃을 일으켰다). H-04 결과 화면 [출력] 가정은 지웠다.
