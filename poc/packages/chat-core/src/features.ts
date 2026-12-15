/**
 * 앱에서 할 수 있는 일 하나하나(대표 2026-12-07 "AI모델은 우리 앱의 모든 기능을 인지 및 안내할 수 있어야 한다").
 * 이 표가 하나뿐인 기준이다. 머리말의 "# 앱 안 화면"과 도구 표(OPEN_SCREENS·PHONE_SCREENS), 셸의 화면 짝(shell-screens.js)이 모두 여기서 나오고,
 * 시험(tests/app-features.test.ts)이 셋이 어긋나면 막는다. can은 사장님 말로 쓴다(앱 안 용어·가운데점 금지).
 */
export interface AppFeature {
  id: string;
  where: 'pc' | 'phone';
  name: string;
  can: string;
}

export const APP_FEATURES = [
  { id: 'issue_auth', where: 'pc', name: '발급 설정', can: '공동인증서나 간편인증 중에서 고르기, 고를 인증서와 이 PC에 저장한 인증서 비밀번호 지우기, 세금계산서 금액을 부가세 별도나 포함으로 정하기' },
  { id: 'business', where: 'pc', name: '내 사업장', can: '상호, 사업자번호, 대표자, 주소, 업태, 종목, 이메일 보기와 고치기, 사업자등록증 파일에서 읽어 채우기' },
  { id: 'bank', where: 'pc', name: '계좌 연결', can: '은행 계좌 이어서 입금 자동으로 받아 오기, 거래내역 파일 올리기, 연결 끊기' },
  { id: 'devices', where: 'pc', name: '기기', can: '폰 연결하기, 연결된 폰과 PC 보기와 연결 끊기, 연결한 폰이 발급을 승인할 수 있게 켜고 끄기' },
  { id: 'billing', where: 'pc', name: '계정과 구독', can: '구독 시작하기, 결제가 안 됐을 때 다른 카드로 다시 등록하기, 결제한 지 7일 안이면 환불받기, 해지하기, 이번 주 남은 대화 보기, 로그아웃, 탈퇴' },
  { id: 'counterparties', where: 'pc', name: '거래처', can: '거래처 추가하기와 고치기, 휴폐업과 오래 안 준 곳 보기, 거래처마다 발급 기록 보기' },
  { id: 'docs', where: 'pc', name: '문서함', can: '발급한 증명서와 세금계산서 모아 보기, 증명서 새로 발급하기, PDF 넣기, 세 달마다 새로 발급 켜기' },
  { id: 'receivables', where: 'pc', name: '받을 돈', can: '아직 못 받은 돈과 낼 돈 보기, 통장 입금과 맞추기, 받을 날 적기, 계좌 관리' },
  { id: 'chrome', where: 'pc', name: 'Chrome 설치 안내', can: '발급에 쓰는 Chrome 설치하는 길 보기' },
  { id: 'security_program', where: 'pc', name: '보안 프로그램 설치 안내', can: '홈택스 발급에 필요한 보안 프로그램 설치하는 길 보기' },
  { id: 'report', where: 'pc', name: '리포트', can: '달마다 매출과 매입, 통장에 들어온 돈과 나간 돈, 거래처와 품목 순위 보기, 홈택스 자료 받기, PDF로 저장하기' },
  { id: 'bundle', where: 'pc', name: '세무사 꾸러미', can: '그달 매출 매입 파일과 종이 증빙 모으기, 세무사에게 보내기' },
  { id: 'activity', where: 'pc', name: '활동 기록', can: '앱이 홈택스와 정부24에서 한 일과 그 결과를 날짜로 보기' },
  { id: 'lock', where: 'pc', name: '이 PC 잠금', can: '이 PC 지금 잠그기, PIN 바꾸기, 안 쓰면 잠기는 시간 고르기' },
  { id: 'general', where: 'pc', name: '일반 설정', can: '이용약관과 개인정보 처리방침 보기, 의견 보내기, 업데이트 확인하기, 앱 판 보기' },
  { id: 'capture', where: 'phone', name: '영수증 찍기', can: '영수증과 종이 증빙 찍어 올리기' },
  { id: 'cash', where: 'phone', name: '현금 매출', can: '현금으로 받은 매출 적기' },
  { id: 'bizreg', where: 'phone', name: '거래처 추가', can: '사업자등록증 찍어서 거래처 추가하기' },
  { id: 'issue', where: 'phone', name: '발급 작성', can: '거래처를 직접 골라 세금계산서 작성하기' },
] as const satisfies readonly AppFeature[];

type Feature = (typeof APP_FEATURES)[number];
const where = <W extends AppFeature['where']>(w: W) => (f: Feature): f is Extract<Feature, { where: W }> => f.where === w;

export const OPEN_SCREENS = APP_FEATURES.filter(where('pc')).map((f) => f.id);
export type OpenScreen = (typeof OPEN_SCREENS)[number];
export const PHONE_SCREENS = APP_FEATURES.filter(where('phone')).map((f) => f.id);
export type PhoneScreen = (typeof PHONE_SCREENS)[number];

/** 아직 없는 것. 모델이 있다고 말하지 않게 머리말에 이름만 적는다(열 화면이 없다). */
export const SOON_FEATURES = ['급여대장', '사업용 카드 내역'] as const;
