/**
 * 앱에서 할 수 있는 일 하나하나(대표 2026-12-07 "AI모델은 우리 앱의 모든 기능을 인지 및 안내할 수 있어야 한다").
 * 이 표가 하나뿐인 기준이다. 머리말의 "# 앱 안 화면"과 도구 표(OPEN_SCREENS·PHONE_SCREENS), 셸의 화면 짝(shell-screens.js)이 모두 여기서 나오고,
 * 시험(tests/app-features.test.ts)이 셋이 어긋나면 막는다. can은 사장님 말로 쓴다(앱 안 용어·가운데점 금지).
 * screen이 false인 것은 열 화면 없이 대화창에서 하는 일이다(open_screen의 screen이 아니다. 머리말에만 오른다).
 * chat은 그 화면의 일 가운데 대화에서 도구나 카드로 끝내는 것이다. 도구가 있는 머리말(chat_agent)에만 오른다.
 */
export interface AppFeature {
  id: string;
  where: 'pc' | 'phone';
  name: string;
  can: string;
  chat?: string;
  screen?: false;
}

export const APP_FEATURES = [
  { id: 'issue_auth', where: 'pc', name: '발급 설정', can: '공동인증서나 간편인증 고르기, 인증서 고르기, 저장한 인증서 비밀번호 지우기, 세금계산서 부가세 별도나 포함 기본값', chat: '인증서나 간편인증 바꾸기는 card auth, 바뀐 인증서 비밀번호 넣기는 card cert_password, 부가세 기본값은 setting_set' },
  { id: 'business', where: 'pc', name: '내 사업장', can: '상호, 사업자번호, 대표자, 주소, 업태, 종목, 이메일 보기와 고치기, 사업자등록증 파일로 채우기', chat: '이메일 바꾸기는 card my_email' },
  { id: 'bank', where: 'pc', name: '계좌 관리(받을 돈 안)', can: '계좌 보기, 거래내역 파일 올리기, 계좌 지우기. 연결한 계좌는 하루 한 번(PC가 잠겨 있어도) 저절로 받는다', chat: '새 연결과 거래내역 가져오기는 bank_fetch' },
  { id: 'devices', where: 'pc', name: '기기', can: '폰 연결, 연결된 폰과 PC 보기와 끊기, 폰으로 발급 승인 켜고 끄기', chat: '폰으로 발급 승인 켜기는 setting_set phone_approve, 새 폰 연결은 card phone_pair' },
  { id: 'billing', where: 'pc', name: '계정과 구독', can: '구독, 결제 카드 바꾸기, 결제 7일 안 환불, 해지, 이번 주 남은 대화, 로그아웃, 탈퇴' },
  { id: 'counterparties', where: 'pc', name: '거래처', can: '거래처 추가와 고치기, 휴폐업과 오래 안 준 곳 보기, 거래처마다 발급 기록과 비고. 홈택스 거래처 관리의 거래처는 홈택스 자료를 받을 때 같이 들어온다', chat: '거래처 추가는 card counterparty_add, 이메일 바꾸기는 card email, 휴폐업과 이메일과 비고 보기는 counterparty_info' },
  { id: 'docs', where: 'pc', name: '문서함', can: '발급한 증명서와 세금계산서 보기, 증명서 발급, 서류 업로드, 세 달마다 새로 발급 켜기', chat: '받아 둔 서류 보기, 인쇄, 저장, 지우기는 card document, 새로 발급은 cert_draft' },
  { id: 'receivables', where: 'pc', name: '받을 돈', can: '못 받은 돈과 낼 돈 보기, 통장 입금과 맞추기, 받을 날 적기, 계좌 관리, 위 작은 시각을 눌러 통장 바로 받기(5분에 한 번)', chat: '돈이 들어왔다는 말은 card deposit_match' },
  { id: 'security_program', where: 'pc', name: '보안 프로그램 설치 안내', can: '홈택스 발급에 필요한 보안 프로그램 설치' },
  { id: 'report', where: 'pc', name: '리포트', can: '달마다 매출과 매입, 통장 돈, 거래처와 품목 순위 보기, 홈택스 자료 받기, PDF 저장', chat: 'PDF는 card report_pdf, 홈택스 자료 받기는 report_sync' },
  { id: 'activity', where: 'pc', name: '활동 기록', can: '앱이 홈택스와 정부24에서 한 일을 날짜로 보기' },
  { id: 'lock', where: 'pc', name: '이 PC 잠금', can: '지금 잠그기, PIN 바꾸기, PIN을 잊으면 문자로 새 PIN 만들기, 자동 잠금 시간', chat: '지금 잠그기는 lock_now, PIN 바꾸기는 card pin_change' },
  { id: 'notify', where: 'pc', name: '알림 설정', can: '알림함 알림을 종류마다 켜고 끄기(세금계산서, 서류, 받을 돈, 입금 확인, 통장), PC 알림(승인할 일, 발급 결과) 켜고 끄기' },
  { id: 'inbox', where: 'pc', name: '알림함', can: '지난달처럼 발급할 세금계산서, 발급 30일 지난 서류, 기한 지난 받을 돈, 입금 확인, 통장 못 받음 알림 보기와 그 일 하기, 지우기' },
  { id: 'browser', where: 'pc', name: '브라우저', can: '홈택스, 정부24나 다른 사이트를 사장님이 직접 열기, 주소나 검색어 넣기, 발급 중인 홈택스 화면 보기. 앱을 끄면 로그인이 지워진다' },
  { id: 'general', where: 'pc', name: '일반 설정', can: '약관과 개인정보 처리방침, 의견 보내기, 업데이트 확인, 앱 판', chat: '의견 보내기와 오류 알리기는 card feedback' },
  { id: 'bulk', where: 'pc', screen: false, name: '여러 건 발급', can: '대화창에 엑셀이나 CSV 파일, 복사한 표를 넣으면 여러 거래처 세금계산서 목록을 만들어 한 번에 승인하기, 앱 양식 받기. 지금은 10건까지, 작성일이 오늘이고 부가세가 10퍼센트인 건만 발급한다' },
  { id: 'cash', where: 'phone', name: '현금 매출', can: '현금으로 받은 매출 적기' },
  { id: 'bizreg', where: 'phone', name: '거래처 추가', can: '사업자등록증 찍어서 거래처 추가하기' },
  { id: 'issue', where: 'phone', name: '발급 작성', can: '거래처를 직접 골라 세금계산서 작성하기' },
] as const satisfies readonly AppFeature[];

type Feature = (typeof APP_FEATURES)[number];
const screens = <W extends AppFeature['where']>(w: W) => (f: Feature): f is Exclude<Extract<Feature, { where: W }>, { screen: false }> => f.where === w && !('screen' in f);

export const OPEN_SCREENS = APP_FEATURES.filter(screens('pc')).map((f) => f.id);
export type OpenScreen = (typeof OPEN_SCREENS)[number];
export const PHONE_SCREENS = APP_FEATURES.filter(screens('phone')).map((f) => f.id);
export type PhoneScreen = (typeof PHONE_SCREENS)[number];

/** 아직 없는 것. 모델이 있다고 말하지 않게 머리말에 이름만 적는다(열 화면이 없다). */
export const SOON_FEATURES = ['급여대장', '사업용 카드 내역', '세무사 꾸러미', '영수증 찍기'] as const;
