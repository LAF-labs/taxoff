import { createHash, createHmac, randomUUID } from 'node:crypto';
import { LEGAL_FORMS } from '@sax/chat-core';
import type { ColumnCipher } from './column.ts';
import type { Db } from './open.ts';
import { ValidationError } from './repo.ts';

export type BankUsage = 'in' | 'out' | 'both';
/** 거래내역 원천: 파일 | 자동 연결(공급자는 bank_imports.provider) */
export type BankImportSource = 'file' | 'auto';
/** 계좌의 원천 연결 상태: 파일만 / 자동 연결됨 / 자동 오류 */
export type BankLinkState = 'file_only' | 'auto_connected' | 'auto_error';
export type AllocMethod = 'account' | 'cash' | 'other_account' | 'offset' | 'other' | 'fee';
export type AllocDecider = 'auto' | 'candidate' | 'manual';
export type AliasSource = 'manual' | 'learned' | 'holder';
export type EventActor = 'auto' | 'user' | 'rematch';

/** 결제 조건(거래처별, 없으면 사업장 기본). days: 작성일 + n일, next_month_day: 다음 달 d일, month_end: 다음 달 말일, none: 기한 없음 */
export type PayTerms = { kind: 'days'; n: number } | { kind: 'next_month_day'; d: number } | { kind: 'month_end' } | { kind: 'none' };

export interface BankAccount {
  id: string;
  profileId: string;
  bank: string;
  last4: string;
  alias: string | null;
  usage: BankUsage;
  linkState: BankLinkState;
  linkProvider: string | null;
  linkError: string | null;
  linkCheckedAt: string | null;
  createdAt: string;
}

export interface CpBankAccount {
  id: string;
  counterpartyId: string;
  bank: string | null;
  last4: string;
  holder: string | null;
  usage: BankUsage;
  memo: string | null;
  createdAt: string;
}

export interface PayerAlias {
  id: string;
  counterpartyId: string;
  nameNorm: string;
  nameRaw: string;
  source: AliasSource;
  createdAt: string;
}

export interface BankTxn {
  id: string;
  profileId: string;
  accountId: string;
  importId: string;
  rowKey: string;
  occurredAt: string;
  day: string;
  direction: 'in' | 'out';
  amount: number;
  balance: number | null;
  payer: string | null;
  memo: string | null;
  counterAccountHmac: string | null;
  counterAccountLast4: string | null;
  ignoredAt: string | null;
  ignoredReason: string | null;
  assignedCounterpartyId: string | null;
}

export interface TxnInput {
  rowKey: string;
  occurredAt: string;
  day: string;
  direction: 'in' | 'out';
  amount: number;
  balance: number | null;
  payer: string | null;
  memo: string | null;
  counterAccount?: string | null;
}

export interface BankImport {
  id: string;
  profileId: string;
  accountId: string;
  source: BankImportSource;
  provider: string | null;
  rangeFrom: string | null;
  rangeTo: string | null;
  rowCount: number;
  newCount: number;
  documentId: string | null;
  createdAt: string;
}

export interface Receivable {
  id: string;
  profileId: string;
  kind: 'sale' | 'purchase';
  approvalNo: string | null;
  runId: string | null;
  counterpartyId: string | null;
  cpBizNo: string | null;
  cpName: string | null;
  cpRep: string | null;
  item: string | null;
  writtenOn: string;
  supply: number | null;
  tax: number | null;
  total: number;
  fromLedger: boolean;
  fromHometax: boolean;
  promisedOn: string | null;
  excludedReason: string | null;
  excludedAt: string | null;
  /** 홈택스 영수/청구 칸. 영수는 이미 받은 돈이라 받을 돈이 아니다(F10). 모르면 null(청구처럼 다루되 기한 지남으로 치지 않는다) */
  receipt: '영수' | '청구' | null;
  /** 홈택스 목록의 수정분이 고친 당초분의 승인번호. 수정분이 아니거나 모르면 null */
  amendOf: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReceivableInput {
  kind?: 'sale' | 'purchase';
  approvalNo: string | null;
  runId?: string | null;
  counterpartyId: string | null;
  cpBizNo: string | null;
  cpName: string | null;
  cpRep: string | null;
  item: string | null;
  writtenOn: string;
  supply: number | null;
  tax: number | null;
  total: number;
  from: 'ledger' | 'hometax';
  receipt?: '영수' | '청구' | null;
  amendOf?: string | null;
}

export interface Alloc {
  id: string;
  profileId: string;
  receivableId: string;
  txnId: string | null;
  amount: number;
  method: AllocMethod;
  decidedBy: AllocDecider;
  reason: string | null;
  receivedOn: string | null;
  memo: string | null;
  createdAt: string;
  removedAt: string | null;
  removedBy: string | null;
}

export interface ReceivableEvent {
  seq: number;
  receivableId: string | null;
  txnId: string | null;
  allocId: string | null;
  at: string;
  actor: EventActor;
  action: string;
  reason: string | null;
  undoOf: number | null;
}

const BANK_MAX = 40;
const ALIAS_MAX = 60;
const MEMO_MAX = 200;
export const AMOUNT_MAX = 999_999_999_999;

/** 계좌번호: 숫자만 6~20자리(하이픈·공백은 지운다). */
export function normalizeAccountNumber(raw: unknown): string {
  if (typeof raw !== 'string') throw new ValidationError('bad_account_number');
  const d = raw.replace(/[\s-]/g, '');
  if (!/^\d{6,20}$/.test(d)) throw new ValidationError('bad_account_number');
  return d;
}

const BANK_WORDS = /^(cms|펌뱅킹|인터넷|모바일|타행|스마트|폰뱅킹|오픈뱅킹)+|(cms|펌뱅킹|인터넷|모바일|타행|스마트|폰뱅킹)+$/;
const TXN_KIND_ONLY = /^(?:건별|대체|입금|출금|이체|송금|지급|당행|타행|자동|계좌|현금|창구|일괄|뱅킹|전자금융|인터넷|모바일|스마트|폰|텔레|오픈|펌|cms|fbs|fb|ib|atm|cd)+$/;

/** 통장 글을 띄어쓰기, 부호, 숫자, 법인 표기에서 나눈 낱말(NFKC, 영문 소문자). 은행 표기 낱말은 지우지 않는다('스마트로'의 '스마트') */
export const payerWords = (raw: string | null | undefined): string[] =>
  (raw ?? '').normalize('NFKC').toLowerCase().replace(LEGAL_FORMS, ' ').split(/[^\p{L}]+/u).filter(Boolean);

/**
 * 이름 다듬기(09 §6.1): NFKC(전각→반각), 법인 표기·공백·점·괄호·하이픈 제거, 영문 소문자, 앞뒤 은행 표기 낱말 제거.
 * 다듬은 뒤 빈 글이거나 거래 구분 낱말(대체입금, 타행건별 등)뿐이면 ''(이름이 아니다. 신호로 쓰지 않는다).
 */
export function normalizePayerName(raw: string | null | undefined): string {
  if (!raw) return '';
  let s = raw.normalize('NFKC').toLowerCase();
  s = s.replace(LEGAL_FORMS, '');
  s = s.replace(/[\s.·,()[\]{}<>_\-/\\'"`~!@#$%^&*+=:;?|]/g, '');
  s = s.replace(BANK_WORDS, '');
  return TXN_KIND_ONLY.test(s) ? '' : s;
}

const last4 = (d: string) => d.slice(-4);
const contentKey = (r: Pick<TxnInput, 'day' | 'direction' | 'amount' | 'balance'>) => createHash('sha256').update([r.day, r.direction, r.amount, r.balance ?? ''].join('|')).digest('hex').slice(0, 32);
const optText = (v: unknown, max: number, code: string): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || v.length > max) throw new ValidationError(code);
  const t = v.trim();
  return t || null;
};
const usageOf = (v: unknown): BankUsage => {
  if (v === undefined || v === null) return 'both';
  if (v === 'in' || v === 'out' || v === 'both') return v;
  throw new ValidationError('bad_usage');
};

type Row = Record<string, unknown>;
const s = (v: unknown) => (v === null || v === undefined ? null : String(v));
const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));

const toAccount = (r: Row): BankAccount => ({
  id: String(r.id), profileId: String(r.profile_id), bank: String(r.bank), last4: String(r.last4), alias: s(r.alias), usage: r.usage as BankUsage,
  linkState: r.link_state as BankLinkState, linkProvider: s(r.link_provider), linkError: s(r.link_error), linkCheckedAt: s(r.link_checked_at), createdAt: String(r.created_at),
});
const toCpAccount = (r: Row): CpBankAccount => ({ id: String(r.id), counterpartyId: String(r.counterparty_id), bank: s(r.bank), last4: String(r.last4), holder: s(r.holder), usage: r.usage as BankUsage, memo: s(r.memo), createdAt: String(r.created_at) });
const toAlias = (r: Row): PayerAlias => ({ id: String(r.id), counterpartyId: String(r.counterparty_id), nameNorm: String(r.name_norm), nameRaw: String(r.name_raw), source: r.source as AliasSource, createdAt: String(r.created_at) });
const toTxn = (r: Row): BankTxn => ({
  id: String(r.id), profileId: String(r.profile_id), accountId: String(r.account_id), importId: String(r.import_id), rowKey: String(r.row_key),
  occurredAt: String(r.occurred_at), day: String(r.day), direction: r.direction as 'in' | 'out', amount: Number(r.amount), balance: n(r.balance),
  payer: s(r.payer), memo: s(r.memo), counterAccountHmac: s(r.counter_account_hmac), counterAccountLast4: s(r.counter_account_last4),
  ignoredAt: s(r.ignored_at), ignoredReason: s(r.ignored_reason), assignedCounterpartyId: s(r.assigned_counterparty_id),
});
const toImport = (r: Row): BankImport => ({ id: String(r.id), profileId: String(r.profile_id), accountId: String(r.account_id), source: r.source as BankImportSource, provider: s(r.provider), rangeFrom: s(r.range_from), rangeTo: s(r.range_to), rowCount: Number(r.row_count), newCount: Number(r.new_count), documentId: s(r.document_id), createdAt: String(r.created_at) });
const toReceivable = (r: Row): Receivable => ({
  id: String(r.id), profileId: String(r.profile_id), kind: r.kind as 'sale' | 'purchase', approvalNo: s(r.approval_no), runId: s(r.run_id),
  counterpartyId: s(r.counterparty_id), cpBizNo: s(r.cp_biz_no), cpName: s(r.cp_name), cpRep: s(r.cp_rep), item: s(r.item),
  writtenOn: String(r.written_on), supply: n(r.supply), tax: n(r.tax), total: Number(r.total), fromLedger: r.from_ledger === 1, fromHometax: r.from_hometax === 1,
  promisedOn: s(r.promised_on), excludedReason: s(r.excluded_reason), excludedAt: s(r.excluded_at), receipt: r.receipt === '영수' || r.receipt === '청구' ? r.receipt : null, amendOf: s(r.amend_of), createdAt: String(r.created_at), updatedAt: String(r.updated_at),
});
const toAlloc = (r: Row): Alloc => ({
  id: String(r.id), profileId: String(r.profile_id), receivableId: String(r.receivable_id), txnId: s(r.txn_id), amount: Number(r.amount), method: r.method as AllocMethod,
  decidedBy: r.decided_by as AllocDecider, reason: s(r.reason), receivedOn: s(r.received_on), memo: s(r.memo), createdAt: String(r.created_at), removedAt: s(r.removed_at), removedBy: s(r.removed_by),
});
const toEvent = (r: Row): ReceivableEvent => ({ seq: Number(r.seq), receivableId: s(r.receivable_id), txnId: s(r.txn_id), allocId: s(r.alloc_id), at: String(r.at), actor: r.actor as EventActor, action: String(r.action), reason: s(r.reason), undoOf: n(r.undo_of) });

/** 결제 조건 검사(저장 전). 잘못된 값은 bad_pay_terms */
export function normalizePayTerms(v: unknown): PayTerms | null {
  if (v === null || v === undefined) return null;
  const o = v as Record<string, unknown>;
  if (typeof o !== 'object') throw new ValidationError('bad_pay_terms');
  if (o.kind === 'days' && Number.isInteger(o.n) && (o.n as number) >= 0 && (o.n as number) <= 365) return { kind: 'days', n: o.n as number };
  if (o.kind === 'next_month_day' && Number.isInteger(o.d) && (o.d as number) >= 1 && (o.d as number) <= 31) return { kind: 'next_month_day', d: o.d as number };
  if (o.kind === 'month_end') return { kind: 'month_end' };
  if (o.kind === 'none') return { kind: 'none' };
  throw new ValidationError('bad_pay_terms');
}

export interface SaleAdjust {
  runId: string;
  receivableId: string;
  cpBizNo: string | null;
  day: string;
  approvalNo: string | null;
  supply: number;
  tax: number;
  total: number;
  supplyLeft: number | null;
  taxLeft: number | null;
}

export function wroteSaleInvoice(db: Db, profileId: string, from: string, to: string): boolean {
  return db.prepare("SELECT 1 FROM receivables WHERE profile_id = ? AND kind = 'sale' AND written_on BETWEEN ? AND ? LIMIT 1").get(profileId, from, to) !== undefined;
}

export class BankRepo {
  private readonly db: Db;
  private readonly cipher: ColumnCipher;
  private readonly hmacKey = Buffer.alloc(32);

  constructor(db: Db, cipher: ColumnCipher, hmacKey: Uint8Array) {
    if (hmacKey.length !== 32) throw new Error('bank hmac key must be 32 bytes');
    this.db = db;
    this.cipher = cipher;
    this.hmacKey.set(hmacKey);
  }

  accountHmac(digits: string): string {
    return createHmac('sha256', this.hmacKey).update(`acct:${digits}`).digest('hex');
  }

  addAccount(input: { profileId: string; bank: unknown; number: unknown; alias?: unknown; usage?: unknown }, at: string): BankAccount {
    const bank = optText(input.bank, BANK_MAX, 'bad_bank');
    if (!bank) throw new ValidationError('bad_bank');
    const digits = normalizeAccountNumber(input.number);
    const hmac = this.accountHmac(digits);
    if (this.db.prepare('SELECT 1 FROM bank_accounts WHERE profile_id = ? AND number_hmac = ?').get(input.profileId, hmac)) throw new ValidationError('duplicate_account');
    const id = randomUUID();
    this.db
      .prepare('INSERT INTO bank_accounts (id, profile_id, bank, number_enc, number_hmac, last4, alias, usage, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, input.profileId, bank, this.cipher.seal(digits, `bank_accounts.number_enc:${id}`), hmac, last4(digits), optText(input.alias, ALIAS_MAX, 'bad_alias'), usageOf(input.usage), at);
    return this.account(id)!;
  }

  account(id: string): BankAccount | null {
    const r = this.db.prepare('SELECT * FROM bank_accounts WHERE id = ?').get(id) as Row | undefined;
    return r ? toAccount(r) : null;
  }

  accounts(profileId: string): BankAccount[] {
    return (this.db.prepare('SELECT * FROM bank_accounts WHERE profile_id = ? ORDER BY created_at, rowid').all(profileId) as Row[]).map(toAccount);
  }

  revealAccount(id: string): string | null {
    const r = this.db.prepare('SELECT number_enc FROM bank_accounts WHERE id = ?').get(id) as { number_enc: Uint8Array } | undefined;
    return r ? this.cipher.open(r.number_enc, `bank_accounts.number_enc:${id}`) : null;
  }

  updateAccount(id: string, patch: { alias?: unknown; usage?: unknown; bank?: unknown }): BankAccount {
    const cur = this.account(id);
    if (!cur) throw new ValidationError('not_found');
    const alias = patch.alias === undefined ? cur.alias : optText(patch.alias, ALIAS_MAX, 'bad_alias');
    const usage = patch.usage === undefined ? cur.usage : usageOf(patch.usage);
    const bank = patch.bank === undefined ? cur.bank : optText(patch.bank, BANK_MAX, 'bad_bank');
    if (!bank) throw new ValidationError('bad_bank');
    this.db.prepare('UPDATE bank_accounts SET alias = ?, usage = ?, bank = ? WHERE id = ?').run(alias, usage, bank, id);
    return this.account(id)!;
  }

  setLink(id: string, link: { state: BankLinkState; provider?: string | null; error?: string | null }, at: string): BankAccount {
    if (!['file_only', 'auto_connected', 'auto_error'].includes(link.state)) throw new ValidationError('bad_link_state');
    const provider = link.state === 'file_only' ? null : optText(link.provider ?? this.account(id)?.linkProvider ?? null, 40, 'bad_provider');
    if (link.state !== 'file_only' && !provider) throw new ValidationError('bad_provider');
    const error = link.state === 'auto_error' ? (optText(link.error ?? 'source.failed', 80, 'bad_error') ?? 'source.failed') : null;
    if (this.db.prepare('UPDATE bank_accounts SET link_state = ?, link_provider = ?, link_error = ?, link_checked_at = ? WHERE id = ?').run(link.state, provider, error, at, id).changes === 0) throw new ValidationError('not_found');
    return this.account(id)!;
  }

  deleteAccount(id: string): { removedAllocs: number } {
    return this.db.transaction(() => {
      const removed = this.db.prepare('SELECT count(*) FROM receivable_allocs a JOIN bank_txns t ON t.id = a.txn_id WHERE t.account_id = ? AND a.removed_at IS NULL').pluck().get(id) as number;
      if (this.db.prepare('DELETE FROM bank_accounts WHERE id = ?').run(id).changes === 0) throw new ValidationError('not_found');
      return { removedAllocs: removed };
    })();
  }

  addCpAccount(input: { counterpartyId: string; bank?: unknown; number: unknown; holder?: unknown; usage?: unknown; memo?: unknown }, at: string): CpBankAccount {
    if (!this.db.prepare('SELECT 1 FROM counterparties WHERE id = ? AND deleted_at IS NULL').get(input.counterpartyId)) throw new ValidationError('not_found');
    const digits = normalizeAccountNumber(input.number);
    const hmac = this.accountHmac(digits);
    if (this.db.prepare('SELECT 1 FROM cp_bank_accounts WHERE counterparty_id = ? AND number_hmac = ?').get(input.counterpartyId, hmac)) throw new ValidationError('duplicate_account');
    const id = randomUUID();
    this.db
      .prepare('INSERT INTO cp_bank_accounts (id, counterparty_id, bank, number_enc, number_hmac, last4, holder, usage, memo, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, input.counterpartyId, optText(input.bank, BANK_MAX, 'bad_bank'), this.cipher.seal(digits, `cp_bank_accounts.number_enc:${id}`), hmac, last4(digits), optText(input.holder, ALIAS_MAX, 'bad_holder'), usageOf(input.usage), optText(input.memo, MEMO_MAX, 'bad_memo'), at);
    return this.cpAccount(id)!;
  }

  cpAccount(id: string): CpBankAccount | null {
    const r = this.db.prepare('SELECT * FROM cp_bank_accounts WHERE id = ?').get(id) as Row | undefined;
    return r ? toCpAccount(r) : null;
  }

  cpAccounts(counterpartyId?: string): CpBankAccount[] {
    const rows = counterpartyId === undefined ? this.db.prepare('SELECT * FROM cp_bank_accounts ORDER BY created_at, rowid').all() : this.db.prepare('SELECT * FROM cp_bank_accounts WHERE counterparty_id = ? ORDER BY created_at, rowid').all(counterpartyId);
    return (rows as Row[]).map(toCpAccount);
  }

  cpAccountsByHmac(hmac: string): CpBankAccount[] {
    return (this.db.prepare('SELECT * FROM cp_bank_accounts WHERE number_hmac = ?').all(hmac) as Row[]).map(toCpAccount);
  }

  revealCpAccount(id: string): string | null {
    const r = this.db.prepare('SELECT number_enc FROM cp_bank_accounts WHERE id = ?').get(id) as { number_enc: Uint8Array } | undefined;
    return r ? this.cipher.open(r.number_enc, `cp_bank_accounts.number_enc:${id}`) : null;
  }

  deleteCpAccount(id: string): boolean {
    return this.db.prepare('DELETE FROM cp_bank_accounts WHERE id = ?').run(id).changes > 0;
  }

  addAlias(counterpartyId: string, raw: unknown, source: AliasSource, at: string): PayerAlias {
    const name = optText(raw, ALIAS_MAX, 'bad_alias');
    const norm = normalizePayerName(name);
    if (!name || norm.length < 2) throw new ValidationError('bad_alias');
    if (!this.db.prepare('SELECT 1 FROM counterparties WHERE id = ? AND deleted_at IS NULL').get(counterpartyId)) throw new ValidationError('not_found');
    const prev = this.db.prepare('SELECT * FROM cp_payer_aliases WHERE counterparty_id = ? AND name_norm = ?').get(counterpartyId, norm) as Row | undefined;
    if (prev) return toAlias(prev);
    const id = randomUUID();
    this.db.prepare('INSERT INTO cp_payer_aliases (id, counterparty_id, name_norm, name_raw, source, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, counterpartyId, norm, name, source, at);
    return toAlias(this.db.prepare('SELECT * FROM cp_payer_aliases WHERE id = ?').get(id) as Row);
  }

  aliases(counterpartyId?: string): PayerAlias[] {
    const rows = counterpartyId === undefined ? this.db.prepare('SELECT * FROM cp_payer_aliases ORDER BY created_at, rowid').all() : this.db.prepare('SELECT * FROM cp_payer_aliases WHERE counterparty_id = ? ORDER BY created_at, rowid').all(counterpartyId);
    return (rows as Row[]).map(toAlias);
  }

  aliasOwners(norm: string): string[] {
    return this.db.prepare('SELECT DISTINCT counterparty_id FROM cp_payer_aliases WHERE name_norm = ?').pluck().all(norm) as string[];
  }

  deleteAlias(id: string): boolean {
    return this.db.prepare('DELETE FROM cp_payer_aliases WHERE id = ?').run(id).changes > 0;
  }

  payTerms(counterpartyId: string, side: 'in' | 'out' = 'in'): PayTerms | null {
    const v = this.db.prepare(`SELECT ${side === 'out' ? 'pay_out_terms_json' : 'pay_terms_json'} FROM counterparties WHERE id = ?`).pluck().get(counterpartyId) as string | null | undefined;
    if (!v) return null;
    try {
      return normalizePayTerms(JSON.parse(v));
    } catch {
      return null;
    }
  }

  setPayTerms(counterpartyId: string, terms: unknown, side: 'in' | 'out' = 'in'): PayTerms | null {
    const t = normalizePayTerms(terms);
    if (this.db.prepare(`UPDATE counterparties SET ${side === 'out' ? 'pay_out_terms_json' : 'pay_terms_json'} = ? WHERE id = ?`).run(t ? JSON.stringify(t) : null, counterpartyId).changes === 0) throw new ValidationError('not_found');
    return t;
  }

  importTxns(input: { profileId: string; accountId: string; source: BankImportSource; provider?: string | null; documentId: string | null; format: unknown; rows: TxnInput[]; period?: { from: string; to: string } | null }, at: string): { import: BankImport; newIds: string[]; crossSkipped: number } {
    return this.db.transaction(() => {
      const acct = this.account(input.accountId);
      if (!acct || acct.profileId !== input.profileId) throw new ValidationError('account_not_found');
      const id = randomUUID();
      const provider = input.source === 'auto' ? (input.provider ?? null) : null;
      const p = input.period && /^\d{4}-\d{2}-\d{2}$/.test(input.period.from) && /^\d{4}-\d{2}-\d{2}$/.test(input.period.to) && input.period.from <= input.period.to ? input.period : null;
      const days = [...input.rows.map((r) => r.day), ...(p ? [p.from, p.to] : [])].sort();
      this.db
        .prepare('INSERT INTO bank_imports (id, profile_id, account_id, source, provider, range_from, range_to, row_count, new_count, document_id, format_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)')
        .run(id, input.profileId, input.accountId, input.source, provider, days[0] ?? null, days[days.length - 1] ?? null, input.rows.length, input.documentId, input.format === undefined ? null : JSON.stringify(input.format), at);
      const ins = this.db.prepare(`INSERT OR IGNORE INTO bank_txns (id, profile_id, account_id, import_id, row_key, content_key, occurred_at, day, direction, amount, balance, payer, memo, counter_account_hmac, counter_account_last4)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      // 다른 원천(파일 ↔ 자동 연결, 자동 연결끼리는 공급자가 다르면 다른 원천)에서 이미 받은 같은 거래: 날짜, 방향, 금액이 같고 잔액이 같거나 한쪽이 잔액을 모른다.
      // 잔액을 모르는 원천이 있어도 두 번 세지 않는다. 이미 짝지은 줄은 다시 쓰지 않는다(같은 날 같은 금액 두 건은 두 건이다, 데이터 검증 F17).
      const twins = this.db
        .prepare(
          `SELECT t.id FROM bank_txns t JOIN bank_imports i ON i.id = t.import_id
           WHERE t.account_id = ? AND t.day = ? AND t.direction = ? AND t.amount = ? AND NOT (i.source = ? AND i.provider IS ?) AND (t.balance IS NULL OR ? IS NULL OR t.balance = ?)
           ORDER BY (t.balance IS ?) DESC, t.rowid`,
        )
        .pluck();
      const stored = this.db.prepare('SELECT 1 FROM bank_txns WHERE account_id = ? AND row_key = ?').pluck();
      const paired = new Set<string>();
      const newIds: string[] = [];
      let crossSkipped = 0;
      for (const r of input.rows) {
        if (!Number.isSafeInteger(r.amount) || r.amount <= 0 || r.amount > AMOUNT_MAX) throw new ValidationError('bad_amount');
        if (stored.get(input.accountId, r.rowKey) !== undefined) continue;
        let ch: string | null = null;
        let cl: string | null = null;
        if (r.counterAccount) {
          try {
            const d = normalizeAccountNumber(r.counterAccount);
            ch = this.accountHmac(d);
            cl = last4(d);
          } catch {
            // 번호가 아니면(이름 등) 버린다
          }
        }
        const ck = contentKey(r);
        const twin = (twins.all(input.accountId, r.day, r.direction, r.amount, input.source, provider, r.balance, r.balance, r.balance) as string[]).find((x) => !paired.has(x));
        if (twin) {
          paired.add(twin);
          crossSkipped++;
          continue;
        }
        const tid = randomUUID();
        if (ins.run(tid, input.profileId, input.accountId, id, r.rowKey, ck, r.occurredAt, r.day, r.direction, r.amount, r.balance, r.payer, r.memo, ch, cl).changes > 0) newIds.push(tid);
      }
      this.db.prepare('UPDATE bank_imports SET new_count = ? WHERE id = ?').run(newIds.length, id);
      return { import: toImport(this.db.prepare('SELECT * FROM bank_imports WHERE id = ?').get(id) as Row), newIds, crossSkipped };
    })();
  }

  imports(profileId: string, accountId?: string): BankImport[] {
    const rows = accountId ? this.db.prepare('SELECT * FROM bank_imports WHERE profile_id = ? AND account_id = ? ORDER BY created_at DESC, rowid DESC').all(profileId, accountId) : this.db.prepare('SELECT * FROM bank_imports WHERE profile_id = ? ORDER BY created_at DESC, rowid DESC').all(profileId);
    return (rows as Row[]).map(toImport);
  }

  txn(id: string): BankTxn | null {
    const r = this.db.prepare('SELECT * FROM bank_txns WHERE id = ?').get(id) as Row | undefined;
    return r ? toTxn(r) : null;
  }

  txns(profileId: string, q: { direction?: 'in' | 'out'; from?: string; to?: string } = {}): BankTxn[] {
    const where = ['profile_id = ?'];
    const args: unknown[] = [profileId];
    if (q.direction) {
      where.push('direction = ?');
      args.push(q.direction);
    }
    if (q.from) {
      where.push('day >= ?');
      args.push(q.from);
    }
    if (q.to) {
      where.push('day <= ?');
      args.push(q.to);
    }
    return (this.db.prepare(`SELECT * FROM bank_txns WHERE ${where.join(' AND ')} ORDER BY day, occurred_at, rowid`).all(...args) as Row[]).map(toTxn);
  }

  /**
   * 거래내역으로 입금(in)이나 출금(out)을 볼 수 있는 구간. 돈은 어느 계좌로든 들어올 수 있어 계좌마다 받은 구간을 구하고
   * 시작은 가장 늦은 계좌, 끝은 가장 이른 계좌를 쓴다. 한 계좌만 늦어도 그 날 뒤는 모른다(데이터 검증 F15).
   * 거래내역을 한 번도 받지 않은 계좌는 세지 않는다. 받은 계좌가 없으면 둘 다 null이다.
   * accounts는 계좌마다 실제로 받은 구간들이다. 시작과 끝 사이에 받지 않은 달이 있을 수 있어, 어떤 날부터 다 봤는지는 이것으로 판단한다.
   */
  coverage(profileId: string, side: 'in' | 'out'): { from: string | null; to: string | null; accounts: Array<Array<{ from: string; to: string }>> } {
    const rows = this.db
      .prepare(
        `SELECT a.id AS id, (SELECT min(range_from) FROM bank_imports i WHERE i.account_id = a.id) AS rf, (SELECT max(range_to) FROM bank_imports i WHERE i.account_id = a.id) AS rt,
           (SELECT min(day) FROM bank_txns t WHERE t.account_id = a.id) AS d0, (SELECT max(day) FROM bank_txns t WHERE t.account_id = a.id) AS d1
         FROM bank_accounts a WHERE a.profile_id = ? AND a.usage IN ('both', ?)`,
      )
      .all(profileId, side) as Array<{ id: string; rf: string | null; rt: string | null; d0: string | null; d1: string | null }>;
    const ranges = new Map<string, Array<{ from: string; to: string }>>();
    for (const r of this.db.prepare('SELECT account_id AS a, range_from AS f, range_to AS t FROM bank_imports WHERE profile_id = ? AND range_from IS NOT NULL AND range_to IS NOT NULL').all(profileId) as Array<{ a: string; f: string; t: string }>)
      ranges.set(r.a, [...(ranges.get(r.a) ?? []), { from: r.f, to: r.t }]);
    const spans = rows.map((r) => ({ id: r.id, f: r.rf ?? r.d0, t: [r.rt, r.d1].filter((x): x is string => x !== null).sort().at(-1) ?? null })).filter((x) => x.f !== null || x.t !== null);
    if (!spans.length) return { from: null, to: null, accounts: [] };
    // 한 계좌라도 시작이나 끝을 모르면 그 쪽은 모른다(null)
    const fs = spans.map((x) => x.f);
    const ts = spans.map((x) => x.t);
    const from = fs.includes(null) ? null : (fs as string[]).sort().at(-1)!;
    const to = ts.includes(null) ? null : (ts as string[]).sort()[0]!;
    return { from, to, accounts: spans.map((x) => ranges.get(x.id) ?? (x.f && x.t ? [{ from: x.f, to: x.t }] : [])) };
  }

  setIgnored(txnId: string, reason: string | null, at: string): void {
    if (this.db.prepare('UPDATE bank_txns SET ignored_at = ?, ignored_reason = ? WHERE id = ?').run(reason ? at : null, reason, txnId).changes === 0) throw new ValidationError('not_found');
  }

  assignTxn(txnId: string, counterpartyId: string | null): void {
    if (this.db.prepare('UPDATE bank_txns SET assigned_counterparty_id = ? WHERE id = ?').run(counterpartyId, txnId).changes === 0) throw new ValidationError('not_found');
  }

  receivable(id: string): Receivable | null {
    const r = this.db.prepare('SELECT * FROM receivables WHERE id = ?').get(id) as Row | undefined;
    return r ? toReceivable(r) : null;
  }

  receivables(profileId: string, kind: 'sale' | 'purchase' = 'sale'): Receivable[] {
    return (this.db.prepare(`SELECT * FROM receivables WHERE profile_id = ? AND kind = ? ORDER BY written_on, rowid`).all(profileId, kind) as Row[]).map(toReceivable);
  }

  byApproval(profileId: string, approvalNo: string): Receivable | null {
    const r = this.db.prepare('SELECT * FROM receivables WHERE profile_id = ? AND approval_no = ?').get(profileId, approvalNo) as Row | undefined;
    return r ? toReceivable(r) : null;
  }

  /**
   * 승인번호 없이 원장에서 온 줄(사장님이 홈택스에서 직접 발급한 observed_manual 등)과 홈택스 목록의 한 장은 어느 쪽이 먼저 와도 한 줄로 본다.
   * 거래처 사업자번호, 작성일자, 합계가 같고 아직 짝이 없는 줄이 같은 발급이다(파이프라인 점검 11-28 F19, 두 번 세지 않게).
   */
  private sameIssue(profileId: string, input: ReceivableInput): Receivable | null {
    const other = input.from === 'hometax' ? (input.approvalNo ? 'approval_no IS NULL AND from_ledger = 1 AND from_hometax = 0' : null)
      : !input.approvalNo && input.runId ? 'run_id IS NULL AND from_ledger = 0 AND from_hometax = 1' : null;
    if (!other || !input.cpBizNo) return null;
    const r = this.db
      .prepare(`SELECT * FROM receivables WHERE profile_id = ? AND kind = ? AND ${other} AND cp_biz_no = ? AND written_on = ? AND total = ? ORDER BY created_at, id LIMIT 1`)
      .get(profileId, input.kind ?? 'sale', input.cpBizNo, input.writtenOn, input.total) as Row | undefined;
    return r ? toReceivable(r) : null;
  }

  byRun(runId: string): Receivable | null {
    const r = this.db.prepare('SELECT * FROM receivables WHERE run_id = ?').get(runId) as Row | undefined;
    return r ? toReceivable(r) : null;
  }

  upsertReceivable(profileId: string, input: ReceivableInput, at: string): { receivable: Receivable; created: boolean } {
    if (!Number.isSafeInteger(input.total) || input.total === 0 || Math.abs(input.total) > AMOUNT_MAX || (input.total < 0 && input.from !== 'hometax')) throw new ValidationError('bad_amount');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.writtenOn)) throw new ValidationError('bad_date');
    return this.db.transaction(() => {
      const prev = (input.approvalNo ? this.byApproval(profileId, input.approvalNo) : null) ?? (input.runId ? this.byRun(input.runId) : null) ?? this.sameIssue(profileId, input);
      if (prev) {
        if (prev.kind !== (input.kind ?? 'sale')) throw new ValidationError('kind_mismatch');
        const ledger = input.from === 'ledger';
        const keepLedger = prev.fromLedger && !ledger;
        // 홈택스 목록이 당초분을 처음 금액으로 다시 실어 와도, 이미 적용한 수정분(음수)은 다시 더한다(ADR-068 결정 10).
        const adj = keepLedger ? { supply: 0, tax: 0, total: 0 } : this.adjustSum(prev.id);
        const amount = (cur: number | null, listed: number | null, d: number) => (keepLedger ? (cur ?? listed) : listed === null ? cur : listed + d);
        this.db
          .prepare(`UPDATE receivables SET approval_no = coalesce(approval_no, ?), run_id = coalesce(run_id, ?), counterparty_id = coalesce(counterparty_id, ?), cp_biz_no = coalesce(cp_biz_no, ?),
            cp_name = coalesce(cp_name, ?), cp_rep = coalesce(cp_rep, ?), item = coalesce(item, ?), written_on = ?, supply = ?, tax = ?, total = ?,
            from_ledger = max(from_ledger, ?), from_hometax = max(from_hometax, ?), receipt = coalesce(?, receipt), amend_of = coalesce(?, amend_of), updated_at = ? WHERE id = ?`)
          .run(input.approvalNo, input.runId ?? null, input.counterpartyId, input.cpBizNo, input.cpName, input.cpRep, input.item,
            keepLedger ? prev.writtenOn : input.writtenOn, amount(prev.supply, input.supply, adj.supply), amount(prev.tax, input.tax, adj.tax), keepLedger ? prev.total : input.total < 0 ? input.total : Math.max(0, input.total + adj.total),
            ledger ? 1 : 0, ledger ? 0 : 1, input.receipt ?? null, input.amendOf ?? null, at, prev.id);
        return { receivable: this.receivable(prev.id)!, created: false };
      }
      const id = randomUUID();
      this.db
        .prepare(`INSERT INTO receivables (id, profile_id, kind, approval_no, run_id, counterparty_id, cp_biz_no, cp_name, cp_rep, item, written_on, supply, tax, total, from_ledger, from_hometax, receipt, amend_of, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, profileId, input.kind ?? 'sale', input.approvalNo, input.runId ?? null, input.counterpartyId, input.cpBizNo, input.cpName, input.cpRep, input.item, input.writtenOn, input.supply, input.tax, input.total,
          input.from === 'ledger' ? 1 : 0, input.from === 'hometax' ? 1 : 0, input.receipt ?? null, input.amendOf ?? null, at, at);
      return { receivable: this.receivable(id)!, created: true };
    })();
  }

  saleAdjusts(profileId: string): SaleAdjust[] {
    return this.db
      .prepare(`SELECT a.run_id AS runId, a.receivable_id AS receivableId, r.cp_biz_no AS cpBizNo, CASE WHEN m.what IN ('wrong_entry','local_lc') THEN r.written_on ELSE a.written_on END AS day,
          CASE WHEN m.what IN ('wrong_entry','local_lc') THEN NULL ELSE m.approval_no END AS approvalNo, a.supply, a.tax, a.total, r.supply AS supplyLeft, r.tax AS taxLeft
        FROM receivable_adjusts a JOIN receivables r ON r.id = a.receivable_id LEFT JOIN invoice_amends m ON m.run_id = a.run_id WHERE a.profile_id = ? AND r.kind = 'sale' ORDER BY a.created_at, a.run_id`)
      .all(profileId) as SaleAdjust[];
  }

  adjustSum(receivableId: string): { supply: number; tax: number; total: number } {
    const r = this.db.prepare('SELECT coalesce(sum(supply), 0) AS supply, coalesce(sum(tax), 0) AS tax, coalesce(sum(total), 0) AS total FROM receivable_adjusts WHERE receivable_id = ?').get(receivableId) as { supply: number; tax: number; total: number };
    return r;
  }

  /** 수정세금계산서 실행 하나를 이미 당초분에 적용했는가 */
  adjusted(runId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM receivable_adjusts WHERE run_id = ?').get(runId);
  }

  /**
   * 수정세금계산서(음수)를 당초분 줄에 적용한다(ADR-058 결정 7, ADR-068 결정 10). 실행마다 한 번만 적용하고, 원래 금액은 적용 기록에 남는다.
   * 남은 금액이 0이면 그 줄은 "수정으로 없어짐"으로 뺀다. 적용했으면 true.
   */
  adjustReceivable(profileId: string, receivableId: string, runId: string, delta: { supply: number; tax: number; total: number }, writtenOn: string, at: string): boolean {
    if (![delta.supply, delta.tax, delta.total].every(Number.isSafeInteger) || delta.total > 0) throw new ValidationError('bad_amount');
    return this.db.transaction(() => {
      const ins = this.db
        .prepare('INSERT OR IGNORE INTO receivable_adjusts (run_id, profile_id, receivable_id, supply, tax, total, written_on, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(runId, profileId, receivableId, delta.supply, delta.tax, delta.total, writtenOn, at);
      if (!ins.changes) return false;
      this.db
        .prepare(`UPDATE receivables SET supply = CASE WHEN supply IS NULL THEN NULL ELSE supply + ? END, tax = CASE WHEN tax IS NULL THEN NULL ELSE tax + ? END,
          total = max(0, total + ?), updated_at = ? WHERE id = ?`)
        .run(delta.supply, delta.tax, delta.total, at, receivableId);
      this.db.prepare(`UPDATE receivables SET excluded_reason = 'amended', excluded_at = ? WHERE id = ? AND total = 0 AND excluded_at IS NULL`).run(at, receivableId);
      return true;
    })();
  }

  setPromised(id: string, on: string | null, at: string): void {
    if (on !== null && !/^\d{4}-\d{2}-\d{2}$/.test(on)) throw new ValidationError('bad_date');
    if (this.db.prepare('UPDATE receivables SET promised_on = ?, updated_at = ? WHERE id = ?').run(on, at, id).changes === 0) throw new ValidationError('not_found');
  }

  setExcluded(id: string, reason: string | null, at: string): void {
    const r = optText(reason, MEMO_MAX, 'bad_reason');
    if (this.db.prepare('UPDATE receivables SET excluded_reason = ?, excluded_at = ?, updated_at = ? WHERE id = ?').run(r, r ? at : null, at, id).changes === 0) throw new ValidationError('not_found');
  }

  setReceivableCounterparty(id: string, counterpartyId: string, at: string): void {
    this.db.prepare('UPDATE receivables SET counterparty_id = ?, updated_at = ? WHERE id = ?').run(counterpartyId, at, id);
  }

  addAlloc(input: { profileId: string; receivableId: string; txnId: string | null; amount: number; method: AllocMethod; decidedBy: AllocDecider; reason?: string | null; receivedOn?: string | null; memo?: unknown }, at: string): Alloc {
    if (!Number.isSafeInteger(input.amount) || input.amount <= 0 || input.amount > AMOUNT_MAX) throw new ValidationError('bad_amount');
    const id = randomUUID();
    this.db
      .prepare('INSERT INTO receivable_allocs (id, profile_id, receivable_id, txn_id, amount, method, decided_by, reason, received_on, memo, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, input.profileId, input.receivableId, input.txnId, input.amount, input.method, input.decidedBy, input.reason ?? null, input.receivedOn ?? null, optText(input.memo, MEMO_MAX, 'bad_memo'), at);
    return this.alloc(id)!;
  }

  alloc(id: string): Alloc | null {
    const r = this.db.prepare('SELECT * FROM receivable_allocs WHERE id = ?').get(id) as Row | undefined;
    return r ? toAlloc(r) : null;
  }

  liveAllocs(profileId: string, q: { receivableId?: string; txnId?: string } = {}): Alloc[] {
    if (q.receivableId) return (this.db.prepare('SELECT * FROM receivable_allocs WHERE receivable_id = ? AND removed_at IS NULL ORDER BY created_at, rowid').all(q.receivableId) as Row[]).map(toAlloc);
    if (q.txnId) return (this.db.prepare('SELECT * FROM receivable_allocs WHERE txn_id = ? AND removed_at IS NULL ORDER BY created_at, rowid').all(q.txnId) as Row[]).map(toAlloc);
    return (this.db.prepare('SELECT * FROM receivable_allocs WHERE profile_id = ? AND removed_at IS NULL ORDER BY created_at, rowid').all(profileId) as Row[]).map(toAlloc);
  }

  /** 받을 돈마다 마지막으로 돈이 들어온 날: 입금이면 입금일, 통장 밖이면 받은 날. 수수료로 닫은 몫과 지운 할당은 뺀다 */
  lastReceivedDays(profileId: string): Map<string, string> {
    const rows = this.db
      .prepare(
        `SELECT a.receivable_id AS id, max(coalesce(t.day, a.received_on)) AS day FROM receivable_allocs a LEFT JOIN bank_txns t ON t.id = a.txn_id
         WHERE a.profile_id = ? AND a.removed_at IS NULL AND a.method != 'fee' GROUP BY a.receivable_id`,
      )
      .all(profileId) as Array<{ id: string; day: string | null }>;
    return new Map(rows.flatMap((r) => (r.day ? [[r.id, r.day] as [string, string]] : [])));
  }

  allocsOf(receivableId: string): Alloc[] {
    return (this.db.prepare('SELECT * FROM receivable_allocs WHERE receivable_id = ? ORDER BY created_at, rowid').all(receivableId) as Row[]).map(toAlloc);
  }

  strandedAllocs(profileId: string): Array<{ alloc: Alloc; replacedBy: string | null }> {
    const rows = this.db
      .prepare(`SELECT a.* FROM receivables r JOIN receivable_allocs a ON a.receivable_id = r.id AND a.removed_at IS NULL
        WHERE r.profile_id = ? AND r.kind = 'sale' AND r.total = 0 ORDER BY a.method = 'fee', a.txn_id IS NOT NULL, a.created_at, a.rowid`)
      .all(profileId) as Row[];
    const next = this.db
      .prepare(`SELECT n.id, n.total, n.excluded_at FROM receivable_adjusts d JOIN invoice_amends m ON m.run_id = d.run_id AND m.what IN ('wrong_entry','local_lc') JOIN receivables n ON n.run_id = d.run_id
        WHERE d.receivable_id = ? ORDER BY d.created_at DESC, d.rowid DESC LIMIT 1`);
    const last = (id: string): string | null => {
      const n = next.get(id) as { id: string; total: number; excluded_at: string | null } | undefined;
      return !n || n.id === id ? null : n.total === 0 ? last(n.id) : n.excluded_at ? null : n.id;
    };
    return rows.map((r) => ({ alloc: toAlloc(r), replacedBy: last(String(r.receivable_id)) }));
  }

  releasedTxns(profileId: string): Set<string> {
    return new Set(this.db.prepare(`SELECT DISTINCT a.txn_id FROM receivable_allocs a JOIN receivables r ON r.id = a.receivable_id WHERE a.profile_id = ? AND r.kind = 'sale' AND a.txn_id IS NOT NULL AND a.removed_at IS NOT NULL AND a.removed_by IS NULL`).pluck().all(profileId) as string[]);
  }

  removeAlloc(id: string, by: 'user' | 'undo' | null, at: string): Alloc {
    if (this.db.prepare('UPDATE receivable_allocs SET removed_at = ?, removed_by = ? WHERE id = ? AND removed_at IS NULL').run(at, by, id).changes === 0) throw new ValidationError('not_found');
    return this.alloc(id)!;
  }

  restoreAlloc(id: string): Alloc {
    if (this.db.prepare('UPDATE receivable_allocs SET removed_at = NULL, removed_by = NULL WHERE id = ? AND removed_at IS NOT NULL').run(id).changes === 0) throw new ValidationError('not_found');
    return this.alloc(id)!;
  }

  addReject(receivableId: string, txnId: string, at: string): void {
    this.db.prepare('INSERT OR IGNORE INTO match_rejects (receivable_id, txn_id, at) VALUES (?, ?, ?)').run(receivableId, txnId, at);
  }

  removeReject(receivableId: string, txnId: string): void {
    this.db.prepare('DELETE FROM match_rejects WHERE receivable_id = ? AND txn_id = ?').run(receivableId, txnId);
  }

  rejects(profileId: string): Set<string> {
    const rows = this.db.prepare('SELECT m.receivable_id, m.txn_id FROM match_rejects m JOIN receivables r ON r.id = m.receivable_id WHERE r.profile_id = ?').all(profileId) as Array<{ receivable_id: string; txn_id: string }>;
    return new Set(rows.map((r) => `${r.receivable_id}|${r.txn_id}`));
  }

  addEvent(profileId: string, e: Omit<ReceivableEvent, 'seq' | 'at'>, at: string): number {
    return Number(
      this.db
        .prepare('INSERT INTO receivable_events (profile_id, receivable_id, txn_id, alloc_id, at, actor, action, reason, undo_of) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(profileId, e.receivableId, e.txnId, e.allocId, at, e.actor, e.action, e.reason, e.undoOf).lastInsertRowid,
    );
  }

  assignedAlone(txnId: string): boolean {
    return this.db.prepare("SELECT action FROM receivable_events WHERE txn_id = ? AND action IN ('assign_alone', 'assign_fits', 'attach') ORDER BY seq DESC LIMIT 1").pluck().get(txnId) === 'assign_alone';
  }

  event(profileId: string, seq: number): ReceivableEvent | null {
    const r = this.db.prepare('SELECT * FROM receivable_events WHERE profile_id = ? AND seq = ?').get(profileId, seq) as Row | undefined;
    return r ? toEvent(r) : null;
  }

  events(receivableId: string): ReceivableEvent[] {
    return (this.db.prepare('SELECT * FROM receivable_events WHERE receivable_id = ? ORDER BY seq').all(receivableId) as Row[]).map(toEvent);
  }

  undone(profileId: string, seq: number): boolean {
    return this.db.prepare('SELECT 1 FROM receivable_events WHERE profile_id = ? AND undo_of = ?').get(profileId, seq) !== undefined;
  }

  dispose(): void {
    this.hmacKey.fill(0);
  }
}
