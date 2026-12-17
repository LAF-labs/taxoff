/**
 * 앱에서 할 수 있는 일 하나하나(대표 2026-12-07 "AI모델은 우리 앱의 모든 기능을 인지 및 안내할 수 있어야 한다").
 * 이 표가 하나뿐인 기준이다. 머리말의 "# 앱 안 화면"과 도구 표(OPEN_SCREENS·PHONE_SCREENS), 셸의 화면 짝(shell-screens.js)이 모두 여기서 나오고,
 * 시험(tests/app-features.test.ts)이 셋이 어긋나면 막는다. can은 사장님 말로 쓴다(앱 안 용어·가운데점 금지).
 * screen이 false인 것은 열 화면 없이 대화창에서 하는 일이다(open_screen의 screen이 아니다. 머리말에만 오른다).
 */
export interface AppFeature {
  id: string;
  where: 'pc' | 'phone';
  name: string;
  can: string;
  screen?: false;
}

export const APP_FEATURES = [
  { id: 'issue_auth', where: 'pc', name: '발급 설정', can: '공동인증서나 간편인증 중에서 고르기, 고를 인증서와 이 PC에 저장한 인증서 비밀번호 지우기, 세금계산서 금액을 부가세 별도나 포함으로 정하기(대화창에 금액 없이 "앞으로 부가세 포함으로 해 줘"라고 말해도 바뀐다)' },
  { id: 'business', where: 'pc', name: '내 사업장', can: '상호, 사업자번호, 대표자, 주소, 업태, 종목, 이메일 보기와 고치기, 사업자등록증 파일에서 읽어 채우기' },
  { id: 'bank', where: 'pc', name: '계좌 연결', can: '은행 계좌 이어서 입금 자동으로 받아 오기(이 PC 잠금이 풀려 있는 동안 한 시간마다 새 거래내역을 받는다), 지금 가져오기, 거래내역 파일 올리기, 연결 끊기' },
  { id: 'devices', where: 'pc', name: '기기', can: '폰 연결하기, 연결된 폰과 PC 보기와 연결 끊기, 연결한 폰이 발급을 승인할 수 있게 켜고 끄기' },
  { id: 'billing', where: 'pc', name: '계정과 구독', can: '구독 시작하기, 결제가 안 됐을 때 다른 카드로 다시 등록하기, 결제한 지 7일 안이면 환불받기, 해지하기, 이번 주 남은 대화 보기, 로그아웃, 탈퇴' },
  { id: 'counterparties', where: 'pc', name: '거래처', can: '거래처 추가하기와 고치기, 휴폐업과 오래 안 준 곳 보기, 거래처마다 발급 기록 보기, 거래처마다 세금계산서 비고 넣기(대화창에 "이 거래처들 비고에 입금 계좌 넣어 줘"라고 말해도 한 번에 바뀐다). 홈택스 거래처 관리에 있는 거래처는 홈택스 자료를 받을 때 같이 들어온다' },
  { id: 'docs', where: 'pc', name: '문서함', can: '발급한 증명서와 세금계산서 모아 보기, 증명서 새로 발급하기, PDF 넣기, 세 달마다 새로 발급 켜기' },
  { id: 'receivables', where: 'pc', name: '받을 돈', can: '아직 못 받은 돈과 낼 돈 보기, 통장 입금과 맞추기, 받을 날 적기, 계좌 관리' },
  { id: 'chrome', where: 'pc', name: 'Chrome 설치 안내', can: '발급에 쓰는 Chrome 설치하는 길 보기' },
  { id: 'security_program', where: 'pc', name: '보안 프로그램 설치 안내', can: '홈택스 발급에 필요한 보안 프로그램 설치하는 길 보기' },
  { id: 'report', where: 'pc', name: '리포트', can: '달마다 매출과 매입, 통장에 들어온 돈과 나간 돈, 거래처와 품목 순위 보기, 홈택스 자료 받기, PDF로 저장하기' },
  { id: 'bundle', where: 'pc', name: '세무사 꾸러미', can: '그달 매출 매입 파일과 종이 증빙 모으기, 세무사에게 보내기' },
  { id: 'activity', where: 'pc', name: '활동 기록', can: '앱이 홈택스와 정부24에서 한 일과 그 결과를 날짜로 보기' },
  { id: 'lock', where: 'pc', name: '이 PC 잠금', can: '이 PC 지금 잠그기, PIN 바꾸기, PIN을 잊었으면 PASS로 확인하고 새 PIN 만들기, 안 쓰면 잠기는 시간 고르기' },
  { id: 'notify', where: 'pc', name: '알림 설정', can: '알림함에 뜨는 알림을 종류마다 켜고 끄기(세금계산서, 서류, 받을 돈, 입금 확인, 통장), 창이 뒤에 있을 때 뜨는 PC 알림(승인할 일, 발급 결과) 켜고 끄기, 종류마다 마지막으로 받은 알림 보기' },
  { id: 'inbox', where: 'pc', name: '알림함', can: '지난달처럼 발급할 세금계산서 제안, 발급한 지 30일 지난 서류, 기한 지난 받을 돈, 입금 확인, 통장 내역을 못 받는 일을 알림으로 보기, 알림을 눌러 그 일 바로 하기, 다 본 알림 지우기' },
  { id: 'browser', where: 'pc', name: '브라우저', can: '앱 안 브라우저에서 홈택스, 정부24나 다른 사이트를 사장님이 직접 열기, 주소나 검색어 넣기, 새 탭 열기, 발급이 진행 중이면 그 홈택스 화면 보기. 이 브라우저의 로그인은 앱을 끄면 지워진다' },
  { id: 'general', where: 'pc', name: '일반 설정', can: '이용약관과 개인정보 처리방침 보기, 의견 보내기, 업데이트 확인하기, 앱 판 보기' },
  { id: 'bulk', where: 'pc', screen: false, name: '여러 건 발급', can: '대화창에 엑셀이나 CSV 파일을 올리거나 엑셀에서 복사한 표를 붙여 넣으면 앱이 읽어 여러 거래처의 세금계산서 목록을 만들기, 목록에서 확인하고 고치기, 확인할 건은 빼고 한 번만 승인하기, 앱 양식 받기. 지금 발급되는 것은 10건까지이고 작성일이 오늘이며 부가세가 공급가액의 10퍼센트인 건뿐이다. 11건부터이거나 작성일이 다른 건, 면세 건은 홈택스 일괄발급이 아직 준비 중이라 발급하지 않는다' },
  { id: 'capture', where: 'phone', name: '영수증 찍기', can: '영수증과 종이 증빙 찍어 올리기' },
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
export const SOON_FEATURES = ['급여대장', '사업용 카드 내역'] as const;
