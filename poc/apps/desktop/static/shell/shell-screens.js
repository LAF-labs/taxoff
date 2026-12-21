/** 대화의 [이동]이 여는 곳. 열쇠는 chat-core APP_FEATURES의 PC 화면 이름이고, 시험(tests/app-features.test.ts)이 빠진 것을 막는다. */
export const SCREEN_TARGET = {
  issue_auth: { tab: 'auth' },
  business: { tab: 'biz' },
  bank: { view: 'bank', sub: 'accounts' },
  devices: { tab: 'devices' },
  billing: { tab: 'account' },
  lock: { tab: 'devices' },
  notify: { tab: 'notify' },
  general: { tab: 'general' },
  counterparties: { view: 'cps' },
  docs: { view: 'docs' },
  receivables: { view: 'bank' },
  report: { view: 'report' },
  activity: { view: 'activity' },
  security_program: { guide: 'security' },
  inbox: { panel: 'inbox' },
  browser: { panel: 'browser' },
};
