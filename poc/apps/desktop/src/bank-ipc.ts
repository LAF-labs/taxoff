const ID = { t: 'string', max: 128, required: true } as const;
const COLS = {
  t: 'object',
  fields: {
    headerRow: { t: 'number' }, date: { t: 'number' }, time: { t: 'number' }, in: { t: 'number' }, out: { t: 'number' }, amount: { t: 'number' }, kind: { t: 'number' },
    balance: { t: 'number' }, payer: { t: 'number' }, memo: { t: 'number' }, counter_account: { t: 'number' },
  },
} as const;
/** 비우면 이번 달 */
const MONTH = { t: 'string', max: 7 } as const;
const WINDOW = { t: 'number', required: true } as const;
/** 리포트 통장 갈래(ADR-068 결정 4). 받을 돈과 낼 돈에 붙은 줄도 목록으로는 본다 */
const REPORT_LINE_CATEGORIES = ['receivable', 'payable', 'payroll', 'card_payment', 'tax', 'card_sales', 'interest', 'other'] as const;
const BANK_METHODS_LIST = ['account', 'cash', 'other_account', 'offset', 'other'] as const;

export const BANK_SHELL_METHODS = {
  'bank.overview': {},
  'bank.summary': {},
  'bank.partnerSales': {},
  'bank.receivable': { id: ID },
  'bank.consent': {},
  'bank.addAccount': { bank: { t: 'string', max: 40, required: true }, number: { t: 'string', max: 40, required: true }, alias: { t: 'string', max: 60 } },
  'bank.deleteAccount': { id: ID },
  'bank.revealAccount': { id: ID },
  'bank.refresh': { accountId: ID },
  'bank.refreshStatus': { accountId: ID },
  'bank.pickStatement': {},
  'bank.previewStatement': { token: { t: 'string', max: 32, required: true }, columns: COLS },
  'bank.commitStatement': { token: { t: 'string', max: 32, required: true }, accountId: ID, columns: COLS },
  'bank.cancelStatement': {},
  'bank.pickInvoices': {},
  'bank.accept': { txnId: ID, ids: { t: 'string', max: 19_000, required: true }, closeFee: { t: 'boolean' } },
  'bank.acceptMany': { items: { t: 'string', max: 90000, required: true } },
  'bank.attach': { txnId: ID, receivableId: ID },
  'bank.detach': { allocId: ID },
  'bank.detachTxn': { txnId: ID },
  'bank.reject': { txnId: ID, receivableId: ID },
  'bank.apart': { txnIds: { t: 'string', max: 1000, required: true } },
  'bank.markReceived': { receivableId: ID, method: { t: 'enum', of: BANK_METHODS_LIST, required: true }, amount: { t: 'number' }, on: { t: 'string', max: 10 }, memo: { t: 'string', max: 200 } },
  'bank.closeFee': { receivableId: ID },
  'bank.ignoreTxn': { txnId: ID, reason: { t: 'enum', of: ['unrelated', 'interest', 'own_transfer', 'card_sales', 'other'], nullable: true, required: true } },
  'bank.assignTxn': { txnId: ID, counterpartyId: ID, remember: { t: 'boolean' } },
  'bank.setPromised': { receivableId: ID, on: { t: 'string', max: 10, nullable: true, required: true } },
  'bank.exclude': { receivableId: ID, reason: { t: 'string', max: 200, nullable: true, required: true } },
  'bank.undo': { seq: { t: 'number', required: true } },
  'bank.cpBanking': { counterpartyId: ID },
  'bank.addCpAccount': { counterpartyId: ID, bank: { t: 'string', max: 40 }, number: { t: 'string', max: 40, required: true }, holder: { t: 'string', max: 60 } },
  'bank.deleteCpAccount': { id: ID },
  'bank.addAlias': { counterpartyId: ID, name: { t: 'string', max: 60, required: true }, learned: { t: 'boolean' } },
  'bank.deleteAlias': { id: ID },
  'bank.report': { month: MONTH, months: WINDOW },
  'bank.reportAll': { month: MONTH, months: WINDOW },
  'bank.reportLines': { month: MONTH, months: WINDOW, side: { t: 'enum', of: ['in', 'out'], required: true }, category: { t: 'enum', of: REPORT_LINE_CATEGORIES, required: true } },
  'bank.categorize': { txnId: ID, category: { t: 'enum', of: ['own_transfer', 'tax', 'card_payment', 'payroll', 'card_sales', 'interest', 'other', 'unrelated'], nullable: true, required: true } },
  'bank.reportPdf': { month: MONTH, months: WINDOW },
  'bank.reportFile': { how: { t: 'enum', of: ['open', 'reveal'], required: true } },
  /** 리포트 [최신화]: 홈택스 자료를 지금 받는다(ADR-068 결정 6). */
  'bank.reportSync': { consent: { t: 'boolean' } },
  'bank.reportSyncState': {},
  'bank.reportStop': {},
  'bank.reportCert': {},
  'bank.reportCertUse': { certId: { t: 'string', max: 200 } },
  /** 사람이 누른 받기의 간편인증 차례: request는 정보를 채워 요청을 보내고, complete는 휴대폰 승인 뒤 잇는다. */
  'bank.reportSimpleAuth': { op: { t: 'enum', of: ['request', 'complete'], required: true }, provider: { t: 'string', max: 12 }, name: { t: 'string', max: 20 }, birth: { t: 'string', max: 8 }, phone: { t: 'string', max: 11 }, carrier: { t: 'string', max: 2 } },
  'bank.setPayTerms': { counterpartyId: ID, kind: { t: 'enum', of: ['default', 'days', 'next_month_day', 'month_end', 'none'], required: true }, n: { t: 'number' } },
} as const;

export const BANK_CONSENT_VERSION = '09-file-v1';
