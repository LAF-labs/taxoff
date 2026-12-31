import { ChatLogRepo, ConsentRepo, CounterpartyRepo, FileCipher, FileCipherError, OnboardingRepo, ProfileRepo, RETIRED_SIGN_METHOD, ValidationError, type ChatSide, type ConsentInput, type ConsentKind, type Db, type OnboardingState } from '@sax/db';
import { appPaths, defaultAppRoot } from '@sax/platform';
import { parseBizCert } from './bizcert.ts';
import { BizVerifier, BizVerifyError } from './bizverify.ts';
import { DocumentService } from './documents.ts';
import { COMMANDS, READ_QUERIES } from './protocol.ts';
import { emptyNotifyPrefs, notifyPrefs } from './notify-prefs.ts';
import { checkIdentity, type SimpleAuthIdentity } from '@sax/platform';

export { COMMANDS, READ_QUERIES };

type Params = Record<string, unknown>;

const RESUME_KEY = 'shell.run_resume';
const SIMPLE_AUTH_KEY = 'report.simple_auth';
const VAT_DEFAULT_KEY = 'issue.vat_default';
function simpleIdentity(v: unknown): SimpleAuthIdentity | null {
  const r = (v ?? {}) as Record<string, unknown>;
  const d = { provider: r.provider, name: typeof r.name === 'string' ? r.name.trim() : r.name, birth: r.birth, phone: r.phone, ...(r.carrier === undefined ? {} : { carrier: r.carrier }) } as SimpleAuthIdentity;
  return checkIdentity(d) === null ? d : null;
}
const RESUME_MAX_CHARS = 1024 * 1024;
const BULK_LIST_KEY = 'shell.bulk_list.';
const DOC_REFRESH_KEY = 'docs.refresh';
const NOTIFY_KEY = 'notify.prefs';
const BOARD_SEEN_KEY = 'board.seen';
const BOARD_SEEN_MAX = 200;
const DOC_REFRESH_MAX = 40;

export interface DocRefresh {
  code: string;
  purpose: string;
  submitTo: string;
  issuedOn?: string;
  failedOn?: string;
  failure?: string;
}

const shortText = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 80;
const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

function docRefreshList(v: unknown): DocRefresh[] | null {
  if (!Array.isArray(v) || v.length > DOC_REFRESH_MAX) return null;
  const out: DocRefresh[] = [];
  for (const x of v as Record<string, unknown>[]) {
    if (!x || typeof x.code !== 'string' || !/^H-\d{2}$/.test(x.code) || !shortText(x.purpose) || !shortText(x.submitTo)) return null;
    if (out.some((o) => o.code === x.code)) return null;
    const failed = isDay(x.failedOn) ? { failedOn: x.failedOn, failure: typeof x.failure === 'string' && x.failure.length > 0 && x.failure.length <= 200 ? x.failure : 'unknown' } : {};
    out.push({ code: x.code, purpose: x.purpose, submitTo: x.submitTo, ...(isDay(x.issuedOn) ? { issuedOn: x.issuedOn } : {}), ...failed });
  }
  return out;
}

type BoardSeenEntry = { at: string; gone?: true; read?: true; about?: string[] };
const isIds = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length <= 100);
function boardSeen(v: unknown): Record<string, BoardSeenEntry> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const e = Object.entries(v as Record<string, { at?: unknown; gone?: unknown; read?: unknown; about?: unknown } | null>);
  if (e.length > BOARD_SEEN_MAX || e.some(([k, x]) => k.length > 300 || !x || typeof x.at !== 'string' || !Number.isFinite(Date.parse(x.at)) || (x.gone !== undefined && x.gone !== true) || (x.read !== undefined && x.read !== true) || (x.about !== undefined && !isIds(x.about)))) return null;
  return Object.fromEntries(e.map(([k, x]) => [k, { at: x!.at as string, ...(x!.gone ? { gone: true as const } : {}), ...(x!.read ? { read: true as const } : {}), ...(x!.about ? { about: x!.about as string[] } : {}) }]));
}

export type DataMethod = (typeof READ_QUERIES)[number] | (typeof COMMANDS)[number];

/**
 * 기동 때 한 번: 발급 인증이 보안카드인 프로필을 "고르지 않음"으로 되돌린다(대표 결정 2026-11-19 지원 안 함).
 * 앱은 '발급 인증을 아직 고르지 않았어요'를 보이고 사용자가 다시 고른다. 되돌린 뒤에는 바꿀 행이 없어 로그도 남지 않는다.
 */
export function resetRetiredAuth(profiles: Pick<ProfileRepo, 'resetRetiredSignMethod'>, log: { event(name: string, data?: Record<string, unknown>): void }): number {
  const n = profiles.resetRetiredSignMethod();
  if (n) log.event('engine.auth_reset', { from: RETIRED_SIGN_METHOD, profiles: n });
  return n;
}

export class DataError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

const id = (v: unknown): string => {
  if (typeof v !== 'string' || !v) throw new DataError('profile_not_found');
  return v;
};
const cpId = (v: unknown): string => {
  if (typeof v !== 'string' || !v) throw new DataError('not_found');
  return v;
};
const nullableId = (v: unknown): string | null => (v === null || v === undefined ? null : id(v));
const profileKind = (v: unknown): OnboardingState['profileKind'] => {
  if (v === undefined) return 'business';
  if (v === 'business' || v === 'personal') return v;
  throw new DataError('bad_profile_kind');
};

const str = (v: unknown, code: string): string => {
  if (typeof v !== 'string') throw new DataError(code);
  return v;
};
const optStr = (v: unknown, code: string): string | undefined => (v === undefined ? undefined : str(v, code));
const FILE_MAX = 16 * 1024 * 1024;
const fileBytes = (v: unknown, max: number): Uint8Array => {
  if (!(v instanceof Uint8Array) || v.length > max) throw new DataError('input_size');
  return v;
};
const INVOICE_LABEL = /^inv\|[\x21-\x7e]{1,190}$/;
const invoiceLabel = (v: unknown): string => {
  if (typeof v !== 'string' || !INVOICE_LABEL.test(v)) throw new DataError('bad_label');
  return v;
};
function consentInput(p: Params): ConsentInput {
  return {
    profileId: nullableId(p.profileId),
    kind: str(p.kind, 'bad_consent_kind') as ConsentKind,
    noticeKey: optStr(p.noticeKey, 'bad_notice_key'),
    noticeVersion: str(p.noticeVersion, 'bad_notice_version'),
    processorsVersion: optStr(p.processorsVersion, 'bad_processors_version'),
    choice: str(p.choice, 'bad_choice') as ConsentInput['choice'],
    at: str(p.at, 'bad_at'),
    via: str(p.via, 'bad_via') as ConsentInput['via'],
    deviceSig: optStr(p.deviceSig, 'bad_device_sig'),
  };
}

/** DB 소유는 엔진 하나다(D07 §1.3, A-24). 이 클래스만 Db 핸들을 갖는다. */
export class DataService {
  readonly profiles: ProfileRepo;
  readonly counterparties: CounterpartyRepo;
  readonly documents: DocumentService;
  readonly consents: ConsentRepo;
  readonly onboarding: OnboardingRepo;
  private readonly chatLog: ChatLogRepo;
  private readonly verifier: BizVerifier;
  private readonly files: FileCipher;
  private readonly db: Db;

  constructor(db: Db, verifier: BizVerifier, files: FileCipher, opts: { vaultDir?: string; now?: () => Date } = {}) {
    this.profiles = new ProfileRepo(db);
    this.counterparties = new CounterpartyRepo(db);
    this.documents = new DocumentService(db, () => opts.vaultDir ?? appPaths(defaultAppRoot()).vault, files, opts.now);
    this.consents = new ConsentRepo(db);
    this.onboarding = new OnboardingRepo(db);
    this.chatLog = new ChatLogRepo(db);
    this.verifier = verifier;
    this.files = files;
    this.db = db;
  }

  async handle(method: string, p: Params): Promise<unknown> {
    try {
      return await this.dispatch(method as DataMethod, p);
    } catch (e) {
      if (e instanceof ValidationError || e instanceof BizVerifyError || e instanceof FileCipherError) throw new DataError(e.code);
      throw e;
    }
  }

  private async dispatch(method: DataMethod, p: Params): Promise<unknown> {
    switch (method) {
      case 'db.query.profiles.list':
        return this.profiles.list();
      case 'db.query.counterparties.list':
        return p.deleted === true ? this.counterparties.listAll() : this.counterparties.list(typeof p.q === 'string' ? p.q : undefined);
      case 'db.query.counterparties.get':
        return this.counterparties.listed(String(p.id));
      case 'db.query.documents.list':
        return this.documents.list();
      case 'profile.upsert':
        return this.profiles.upsert(p as never);
      case 'profile.delete':
        return this.profiles.delete(String(p.id));
      case 'counterparty.create':
        return this.counterparties.create(p as never);
      case 'counterparty.update':
        return this.counterparties.update(String(p.id), (p.patch ?? {}) as never);
      case 'counterparty.delete':
        return this.counterparties.delete(String(p.id));
      case 'counterparty.getItems':
        return this.counterparties.getItems(cpId(p.id));
      case 'counterparty.setRemark':
        return this.counterparties.setRemark(Array.isArray(p.ids) ? p.ids.map(String) : [], p.remark == null ? null : String(p.remark));
      case 'counterparty.setItems':
        return this.counterparties.setItems(cpId(p.id), p.items);
      case 'counterparty.status': {
        if (!Array.isArray(p.ids) || p.ids.length > 5000) throw new DataError('bad_request');
        const cps = p.ids.map((x) => this.counterparties.listed(String(x)));
        if (cps.some((c) => !c)) throw new DataError('not_found');
        const r = await this.verifier.statusMany(cps.map((c) => c!.bizNo));
        const got = new Map(r.statuses.map((x) => [x.bizNo, x.statusCode]));
        const checked = cps.filter((c) => got.has(c!.bizNo)).map((c) => this.counterparties.setVerification(c!.id, `status:${got.get(c!.bizNo) || 'unregistered'}`));
        return { counterparties: checked, code: r.code };
      }
      case 'counterparty.verify': {
        const cp = this.counterparties.listed(String(p.id));
        if (!cp) throw new DataError('not_found');
        if (!cp.repName) throw new DataError('rep_name_required');
        const r = await this.verifier.validate({ bizNo: cp.bizNo, startDate: String(p.startDate ?? ''), repName: cp.repName, name: cp.name });
        const status = r.valid ? `valid:${r.status?.statusCode || '?'}` : 'invalid';
        return { counterparty: this.counterparties.setVerification(cp.id, status), result: r };
      }
      case 'bizcert.parse':
        return parseBizCert(String(p.text ?? ''));
      case 'bizverify.setKey':
        this.verifier.setServiceKey(typeof p.key === 'string' ? p.key : null);
        return { hasKey: this.verifier.hasKey };
      case 'bizverify.hasKey':
        return { hasKey: this.verifier.hasKey };
      case 'bizverify.statusMany': {
        if (!Array.isArray(p.bizNos) || p.bizNos.length > 5000 || !p.bizNos.every((b) => typeof b === 'string')) throw new DataError('bad_request');
        const r = await this.verifier.statusMany(p.bizNos as string[]);
        return { statuses: r.statuses.map((x) => ({ bizNo: x.bizNo, statusCode: x.statusCode, taxKind: x.taxKind, closedAt: x.closedAt })), code: r.code };
      }
      case 'document.import':
        return this.documents.import(p.bytes, p.extract, { ocr: p.ocr, final: p.final === true, name: p.name });
      case 'document.importFile':
        return this.documents.importFile(p.bytes, p.name, p.ocr);
      case 'document.update':
        return this.documents.update(String(p.id), (p.patch ?? {}) as never, p.seen);
      case 'document.rename':
        return this.documents.rename(String(p.id), p.name, p.seen);
      case 'document.read':
        return this.documents.read(String(p.id));
      case 'document.delete':
        return this.documents.remove(String(p.id));
      case 'file.seal':
        return this.files.seal(fileBytes(p.bytes, FILE_MAX), invoiceLabel(p.label));
      case 'file.open':
        return this.files.open(fileBytes(p.bytes, FILE_MAX + FileCipher.OVERHEAD), invoiceLabel(p.label));
      case 'file.openLegacy':
        return this.files.openLegacy(fileBytes(p.bytes, FILE_MAX + FileCipher.OVERHEAD));
      case 'consent.record':
        return this.consents.record(consentInput(p));
      case 'consent.latest':
        return this.consents.latest(nullableId(p.profileId), str(p.kind, 'bad_consent_kind') as ConsentKind);
      case 'consent.attach':
        return this.consents.attachToProfile(id(p.profileId));
      case 'resume.save': {
        if (p.value === null) return void this.db.prepare('DELETE FROM settings WHERE key = ?').run(RESUME_KEY);
        if (typeof p.value !== 'string' || p.value.length > RESUME_MAX_CHARS) throw new DataError('bad_resume');
        return void this.db.prepare('INSERT INTO settings(key, value_json) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json').run(RESUME_KEY, p.value);
      }
      case 'resume.load':
        return this.db.prepare('SELECT value_json FROM settings WHERE key = ?').pluck().get(RESUME_KEY) ?? null;
      case 'bulkList.save': {
        const key = BULK_LIST_KEY + str(p.id, 'bad_bulk_list');
        if (p.list === null) return void this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
        return void this.db.prepare('INSERT INTO settings(key, value_json) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json').run(key, str(p.list, 'bad_bulk_list'));
      }
      case 'bulkList.load':
        this.db.prepare("DELETE FROM settings WHERE key GLOB ? AND json_extract(value_json, '$.at') < ?").run(`${BULK_LIST_KEY}*`, p.since as number);
        return this.db.prepare("SELECT value_json FROM settings WHERE key GLOB ? ORDER BY json_extract(value_json, '$.at')").pluck().all(`${BULK_LIST_KEY}*`);
      case 'chat.append':
        return this.chatLog.append(p.side as ChatSide, p.text as string, p.at as number, p.card ?? null);
      case 'chat.page':
        return this.chatLog.page(p.before === null || p.before === undefined ? null : (p.before as number), p.limit as number);
      case 'simpleAuth.save': {
        if (p.value === null) return void this.db.prepare('DELETE FROM settings WHERE key = ?').run(SIMPLE_AUTH_KEY);
        const d = simpleIdentity(p.value);
        if (!d) throw new DataError('bad_simple_auth');
        return void this.db.prepare('INSERT INTO settings(key, value_json) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json').run(SIMPLE_AUTH_KEY, JSON.stringify(d));
      }
      case 'simpleAuth.load': {
        const v = this.db.prepare('SELECT value_json FROM settings WHERE key = ?').pluck().get(SIMPLE_AUTH_KEY) as string | undefined;
        return v ? simpleIdentity(JSON.parse(v)) : null;
      }
      case 'vatDefault.save': {
        if (p.vat !== 'separate' && p.vat !== 'included') throw new DataError('bad_vat_default');
        return void this.db.prepare('INSERT INTO settings(key, value_json) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json').run(VAT_DEFAULT_KEY, JSON.stringify(p.vat));
      }
      case 'vatDefault.load': {
        const v = this.db.prepare('SELECT value_json FROM settings WHERE key = ?').pluck().get(VAT_DEFAULT_KEY) as string | undefined;
        return v === '"included"' ? 'included' : 'separate';
      }
      case 'docRefresh.save': {
        const list = docRefreshList(p.list);
        if (!list) throw new DataError('bad_doc_refresh');
        return void this.db.prepare('INSERT INTO settings(key, value_json) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json').run(DOC_REFRESH_KEY, JSON.stringify(list));
      }
      case 'notify.save': {
        const v = notifyPrefs(p.value);
        if (!v) throw new DataError('bad_notify');
        return void this.db.prepare('INSERT INTO settings(key, value_json) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json').run(NOTIFY_KEY, JSON.stringify(v));
      }
      case 'notify.load': {
        const v = this.db.prepare('SELECT value_json FROM settings WHERE key = ?').pluck().get(NOTIFY_KEY) as string | undefined;
        return (v && notifyPrefs(JSON.parse(v))) || emptyNotifyPrefs();
      }
      case 'docRefresh.load': {
        const v = this.db.prepare('SELECT value_json FROM settings WHERE key = ?').pluck().get(DOC_REFRESH_KEY) as string | undefined;
        return (v && docRefreshList(JSON.parse(v))) || [];
      }
      case 'boardSeen.save': {
        const seen = boardSeen(p.seen);
        if (!seen) throw new DataError('bad_board_seen');
        return void this.db.prepare('INSERT INTO settings(key, value_json) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json').run(BOARD_SEEN_KEY, JSON.stringify(seen));
      }
      case 'boardSeen.load': {
        const v = this.db.prepare('SELECT value_json FROM settings WHERE key = ?').pluck().get(BOARD_SEEN_KEY) as string | undefined;
        return (v && boardSeen(JSON.parse(v))) || {};
      }
      case 'onboarding.load':
        return this.onboarding.load(profileKind(p.profileKind));
      case 'onboarding.save':
        return this.onboarding.save({ profileKind: profileKind(p.profileKind), profileId: nullableId(p.profileId), step: str(p.step, 'bad_step'), state: p.state });
      case 'profile.setSignMethod':
        if (p.signMethod !== 'cert' && p.signMethod !== 'simple_auth' && p.signMethod !== null) throw new DataError('bad_sign_method');
        return this.profiles.setSignMethod(profileKind(p.profileKind), p.signMethod);
      case 'profile.setPortalLoginId':
        if (p.loginId !== null && typeof p.loginId !== 'string') throw new DataError('bad_login_id');
        return this.profiles.setPortalLoginId(id(p.id), p.loginId);
      case 'profile.setCertName':
        if (p.name !== null && typeof p.name !== 'string') throw new DataError('bad_cert_name');
        return this.profiles.setCertName(id(p.id), p.name);
      case 'profile.refreshTaxKind': {
        const b = this.profiles.byKind('business');
        if (!b?.bizNo) return { taxKind: null, code: 'no_business' };
        const r = await this.verifier.statusMany([b.bizNo]);
        const got = r.statuses.find((x) => x.bizNo === b.bizNo);
        if (!got) return { taxKind: b.taxKind, code: r.code ?? 'no_answer' };
        return { taxKind: this.profiles.setTaxKind(b.id, b.bizNo, got.taxKind)?.taxKind ?? null, code: null };
      }
    }
    throw new DataError('unknown_method');
  }
}
