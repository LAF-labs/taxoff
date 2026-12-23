import { randomUUID } from 'node:crypto';
import { isValidBizNo, normalizeBizNo, type TaxKind } from './bizno.ts';
import type { Db } from './open.ts';

export function deviceId(db: Db): string {
  const r = db.prepare(`SELECT value_json FROM settings WHERE key = 'device.id'`).get() as { value_json: string } | undefined;
  if (r) return JSON.parse(r.value_json) as string;
  const id = randomUUID();
  db.prepare(`INSERT INTO settings (key, value_json) VALUES ('device.id', ?)`).run(JSON.stringify(id));
  return id;
}

export type ProfileKind = 'personal' | 'business';
/**
 * 발급 인증. 보안카드는 지원 안 함(대표 결정 2026-11-19). v1 DDL의 CHECK에는 옛 값 'security_card'가 남아 있지만(배포한 판의 SQL은 고치지 않는다)
 * 그 값의 프로필은 엔진 기동 때 resetRetiredSignMethod가 "고르지 않음"(NULL)으로 되돌린다.
 */
export type SignMethod = 'cert' | 'simple_auth' | null;
/** 지원을 끝낸 발급 인증 값(DB에 남았을 수 있는 옛 값). */
export const RETIRED_SIGN_METHOD = 'security_card';

export interface Profile {
  id: string;
  kind: ProfileKind;
  displayName: string;
  bizNo: string | null;
  corpNo: string | null;
  repName: string | null;
  bizType: string | null;
  bizItem: string | null;
  address: string | null;
  email: string | null;
  signMethod: SignMethod;
  keepSession: boolean;
  portalLoginId: string | null;
  certName: string | null;
  /** 국세청에 물어 받은 과세 유형. 묻지 못했으면 null. 사업자번호가 바뀌면 지운다 */
  taxKind: TaxKind | null;
  createdAt: string;
  updatedAt: string;
  fromPortal: PortalProfileKey[];
}

/** 홈택스 화면(공급자 칸)에서 비어 있을 때만 채우는 프로필 칸. */
export const PORTAL_PROFILE_MAX = { displayName: 100, repName: 100, bizType: 100, bizItem: 100, address: 200, email: 320 } as const;
export type PortalProfileKey = keyof typeof PORTAL_PROFILE_MAX;
const PORTAL_PROFILE_COL: Record<PortalProfileKey, string> = { displayName: 'display_name', repName: 'rep_name', bizType: 'biz_type', bizItem: 'biz_item', address: 'address', email: 'email' };
const certAddressKey = (profileId: string) => `profile.cert_address.${profileId}`;
const portalMarksKey = (profileId: string) => `profile.portal_filled.${profileId}`;

/** 상호가 비었거나 사업자번호를 이름으로 저장한 프로필(0.1.6: O-02가 상호 없이 확정되면 displayName = 번호였다). */
export function nameMissing(p: Pick<Profile, 'displayName' | 'bizNo'>): boolean {
  const n = p.displayName.trim();
  return !n || (!!p.bizNo && !/[^0-9\s-]/.test(n) && n.replace(/[^0-9]/g, '') === p.bizNo);
}

/** portalLoginId를 빼면(undefined) 저장된 값을 그대로 둔다(금고 등록 결과로 따로 들어온다) */
export type ProfileInput = Omit<Profile, 'id' | 'createdAt' | 'updatedAt' | 'keepSession' | 'portalLoginId' | 'certName' | 'taxKind' | 'fromPortal'> & { keepSession?: boolean; portalLoginId?: string | null };

export interface Counterparty {
  id: string;
  bizNo: string;
  name: string;
  repName: string | null;
  address: string | null;
  email: string | null;
  verifiedAt: string | null;
  verifiedStatus: string | null;
  source: 'manual' | 'ocr' | 'hometax';
  lastUsedAt: string | null;
  useCount: number;
  localApprovedAt: string | null;
  /** 연결된 폰이 장부에 넣은 때(ADR-066). 이 거래처는 처음 발급도 폰에서 승인한다. */
  phoneAddedAt: string | null;
  phone: string | null;
  remark: string | null;
  /** 장부에 넣은 차례(SQLite rowid). 클수록 나중에 넣었다. */
  addedSeq: number;
  /** 사장님이 삭제한 때(ADR-103). 목록과 찾기에서는 숨고, 지난 계산서와 받을 돈은 이 줄에서 이름을 읽는다. */
  deletedAt: string | null;
}

/** 거래처 저장 품목(08 §144 "자주 쓰는 품목을 저장한다"). 세금계산서 요청 때 고르는 후보일 뿐 발급 값이 아니다 */
export interface CounterpartyItem {
  name: string;
  unitPrice: number | null;
  unit: string | null;
}

export const BIZNO_OK_STATUS = '정상';
/** 거래처 하나에 저장하는 품목 수 상한 */
export const COUNTERPARTY_ITEMS_MAX = 20;
export const COUNTERPARTY_ITEM_NAME_MAX = 100;
export const COUNTERPARTY_ITEM_UNIT_MAX = 20;
const ITEM_PRICE_MAX = 999_999_999_999;

export type CounterpartyInput = Pick<Counterparty, 'bizNo' | 'name'> & Partial<Pick<Counterparty, 'repName' | 'address' | 'email' | 'phone' | 'remark' | 'source'>> & { phoneAdded?: boolean };

export class ValidationError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

const now = () => new Date().toISOString();
type Row = Record<string, unknown>;

const toProfile = (r: Row): Omit<Profile, 'fromPortal'> => ({
  id: String(r.id),
  kind: r.kind as ProfileKind,
  displayName: String(r.display_name),
  bizNo: (r.biz_no as string) ?? null,
  corpNo: (r.corp_no as string) ?? null,
  repName: (r.rep_name as string) ?? null,
  bizType: (r.biz_type as string) ?? null,
  bizItem: (r.biz_item as string) ?? null,
  address: (r.address as string) ?? null,
  email: (r.email as string) ?? null,
  signMethod: r.sign_method === 'cert' || r.sign_method === 'simple_auth' ? r.sign_method : null,
  keepSession: r.keep_session === 1,
  portalLoginId: (r.portal_login_id as string) ?? null,
  certName: (r.cert_name as string) ?? null,
  taxKind: (r.tax_kind as TaxKind | null) ?? null,
  createdAt: String(r.created_at),
  updatedAt: String(r.updated_at),
});

const toCounterparty = (r: Row): Counterparty => ({
  id: String(r.id),
  bizNo: String(r.biz_no),
  name: String(r.name),
  repName: (r.rep_name as string) ?? null,
  address: (r.address as string) ?? null,
  email: (r.email as string) ?? null,
  verifiedAt: (r.verified_at as string) ?? null,
  verifiedStatus: (r.verified_status as string) ?? null,
  source: r.source as Counterparty['source'],
  lastUsedAt: (r.last_used_at as string) ?? null,
  useCount: Number(r.use_count),
  localApprovedAt: (r.local_approved_at as string) ?? null,
  phoneAddedAt: (r.phone_added_at as string) ?? null,
  phone: (r.phone as string) ?? null,
  remark: (r.remark as string) ?? null,
  addedSeq: Number(r.seq ?? 0),
  deletedAt: (r.deleted_at as string) ?? null,
});

export const REMARK_MAX_BYTES = 150;

const oneLine = (v: string): string => v.replace(/\s+/g, ' ').trim();
const lineOrNull = (v: string | null | undefined): string | null => (v ? oneLine(v) || null : null);

export function cleanRemark(v: string | null | undefined): string | null {
  const t = oneLine(v ?? '');
  if ([...t].reduce((n, ch) => n + (ch.charCodeAt(0) < 0x80 ? 1 : 2), 0) > REMARK_MAX_BYTES) throw new ValidationError('remark_too_long');
  return t || null;
}

/** 메일이 닿을 수 있는 이메일 모양. 끝에 붙은 마침표·쉼표·괄호, 이어진 마침표, 하이픈으로 시작하거나 끝나는 도메인 단계는 받지 않는다. */
export const EMAIL_SHAPE = /^(?=[^@]{1,64}@)[\w!#$%&'*+/=?^`{|}~-]+(?:\.[\w!#$%&'*+/=?^`{|}~-]+)*@(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}{2,}$/u;

/** 포털 아이디: 앞뒤 공백을 뗀 1~64자, 공백·제어 문자 없음. 틀리면 bad_login_id */
export function normalizeLoginId(raw: string): string {
  const id = raw.trim();
  if (!id || id.length > 64 || /[\s\p{Cc}]/u.test(id)) throw new ValidationError('bad_login_id');
  return id;
}

const itemText = (v: unknown, max: number, code: string, required: boolean): string | null => {
  if (v === undefined || v === null || (typeof v === 'string' && !v.trim() && !required)) {
    if (required) throw new ValidationError(code);
    return null;
  }
  if (typeof v !== 'string') throw new ValidationError(code);
  const t = v.trim();
  if (!t || [...t].length > max || /\p{Cc}/u.test(t)) throw new ValidationError(code);
  return t;
};

/** 저장 품목 목록 검사: 배열, 상한 이하, 이름 필수·겹치지 않음, 단가는 0 이상 정수 또는 null. 다른 칸은 버린다 */
export function normalizeCounterpartyItems(raw: unknown): CounterpartyItem[] {
  if (!Array.isArray(raw)) throw new ValidationError('bad_items');
  if (raw.length > COUNTERPARTY_ITEMS_MAX) throw new ValidationError('too_many_items');
  const seen = new Set<string>();
  return raw.map((it) => {
    if (typeof it !== 'object' || it === null || Array.isArray(it)) throw new ValidationError('bad_items');
    const r = it as Record<string, unknown>;
    const name = itemText(r.name, COUNTERPARTY_ITEM_NAME_MAX, 'bad_item_name', true)!;
    if (seen.has(name)) throw new ValidationError('item_name_twice');
    seen.add(name);
    const p = r.unitPrice;
    if (p !== undefined && p !== null && !(Number.isSafeInteger(p) && (p as number) >= 0 && (p as number) <= ITEM_PRICE_MAX)) throw new ValidationError('bad_item_price');
    return { name, unitPrice: (p as number | null | undefined) ?? null, unit: itemText(r.unit, COUNTERPARTY_ITEM_UNIT_MAX, 'bad_item_unit', false) };
  });
}

function checkEmail(email: string | null | undefined): void {
  if (email && !EMAIL_SHAPE.test(email)) throw new ValidationError('invalid_email');
}

/** 프로필: 개인 1 + 사업자 1(ux_profiles_kind). 비밀 컬럼 없음. */
export class ProfileRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  list(): Profile[] {
    return this.db.prepare('SELECT * FROM profiles ORDER BY kind').all().map((r) => this.withMarks(r as Row));
  }

  get(id: string): Profile | null {
    const r = this.db.prepare('SELECT * FROM profiles WHERE id = ?').get(id);
    return r ? this.withMarks(r as Row) : null;
  }

  byKind(kind: ProfileKind): Profile | null {
    const r = this.db.prepare('SELECT * FROM profiles WHERE kind = ?').get(kind);
    return r ? this.withMarks(r as Row) : null;
  }

  private marks(id: string): Partial<Record<PortalProfileKey, string>> {
    const v = this.db.prepare('SELECT value_json FROM settings WHERE key = ?').pluck().get(portalMarksKey(id)) as string | undefined;
    try {
      return v ? (JSON.parse(v) as Partial<Record<PortalProfileKey, string>>) : {};
    } catch {
      return {};
    }
  }

  private withMarks(r: Row): Profile {
    const p = toProfile(r);
    const m = this.marks(p.id);
    return { ...p, fromPortal: (Object.keys(PORTAL_PROFILE_COL) as PortalProfileKey[]).filter((k) => m[k] !== undefined && m[k] === p[k]) };
  }

  fillFromPortal(id: string, values: Partial<Record<PortalProfileKey, string>>): PortalProfileKey[] {
    return this.db.transaction(() => {
      const cur = this.get(id);
      if (!cur) throw new ValidationError('profile_not_found');
      const filled: PortalProfileKey[] = [];
      for (const k of Object.keys(PORTAL_PROFILE_COL) as PortalProfileKey[]) {
        const v = values[k]?.replace(/\s+/g, ' ').trim().slice(0, PORTAL_PROFILE_MAX[k]);
        if (!v) continue;
        const empty = k === 'displayName' ? nameMissing(cur) : !cur[k]?.trim();
        if (!empty || (k === 'email' && !EMAIL_SHAPE.test(v))) continue;
        this.db.prepare(`UPDATE profiles SET ${PORTAL_PROFILE_COL[k]} = ?, updated_at = ? WHERE id = ?`).run(v, now(), id);
        filled.push(k);
      }
      if (filled.length) {
        const m = this.marks(id);
        const next = this.get(id)!;
        for (const k of filled) m[k] = next[k] as string;
        this.db
          .prepare('INSERT INTO settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json')
          .run(portalMarksKey(id), JSON.stringify(m));
      }
      return filled;
    })();
  }

  resetRetiredSignMethod(): number {
    return this.db.prepare('UPDATE profiles SET sign_method = NULL, updated_at = ? WHERE sign_method = ?').run(now(), RETIRED_SIGN_METHOD).changes;
  }

  upsert(input: ProfileInput): Profile {
    if (!input.displayName.trim()) throw new ValidationError('display_name_required');
    let bizNo = input.bizNo ? normalizeBizNo(input.bizNo) : null;
    if (input.kind === 'business') {
      if (!bizNo || !isValidBizNo(bizNo)) throw new ValidationError('invalid_biz_no');
    } else {
      bizNo = null;
    }
    checkEmail(input.email);
    const existing = this.byKind(input.kind);
    const t = now();
    const row = {
      id: existing?.id ?? randomUUID(),
      kind: input.kind,
      display_name: input.displayName.trim(),
      biz_no: bizNo,
      corp_no: input.corpNo ? input.corpNo.replace(/\D/g, '') : null,
      rep_name: input.repName ?? null,
      biz_type: input.bizType ?? null,
      biz_item: input.bizItem ?? null,
      address: input.address ?? null,
      email: input.email ?? null,
      sign_method: input.signMethod ?? existing?.signMethod ?? 'cert',
      keep_session: input.keepSession ? 1 : 0,
      portal_login_id: input.portalLoginId === undefined ? (existing?.portalLoginId ?? null) : input.portalLoginId === null ? null : normalizeLoginId(input.portalLoginId),
      created_at: existing?.createdAt ?? t,
      updated_at: t,
    };
    this.db
      .prepare(`INSERT INTO profiles (id, kind, display_name, biz_no, corp_no, rep_name, biz_type, biz_item, address, email, sign_method, keep_session, portal_login_id, created_at, updated_at)
        VALUES (@id, @kind, @display_name, @biz_no, @corp_no, @rep_name, @biz_type, @biz_item, @address, @email, @sign_method, @keep_session, @portal_login_id, @created_at, @updated_at)
        ON CONFLICT(id) DO UPDATE SET display_name=excluded.display_name, biz_no=excluded.biz_no, corp_no=excluded.corp_no, rep_name=excluded.rep_name,
          biz_type=excluded.biz_type, biz_item=excluded.biz_item, address=excluded.address, email=excluded.email, sign_method=excluded.sign_method,
          keep_session=excluded.keep_session, portal_login_id=excluded.portal_login_id, updated_at=excluded.updated_at,
          tax_kind=CASE WHEN profiles.biz_no IS excluded.biz_no THEN profiles.tax_kind END`)
      .run(row);
    return this.get(row.id)!;
  }

  /** 국세청 답을 그 답을 받은 사업자번호에만 적는다(묻는 사이 번호를 바꿨으면 적지 않는다) */
  setTaxKind(id: string, bizNo: string, taxKind: TaxKind | null): Profile | null {
    this.db.prepare('UPDATE profiles SET tax_kind = ? WHERE id = ? AND biz_no = ?').run(taxKind, id, bizNo);
    return this.get(id);
  }

  setSignMethod(kind: ProfileKind, signMethod: NonNullable<SignMethod>): Profile | null {
    this.db.prepare('UPDATE profiles SET sign_method = ?, updated_at = ? WHERE kind = ?').run(signMethod, now(), kind);
    return this.byKind(kind);
  }

  setPortalLoginId(id: string, loginId: string | null): Profile {
    const v = loginId === null ? null : normalizeLoginId(loginId);
    const n = this.db.prepare('UPDATE profiles SET portal_login_id = ?, updated_at = ? WHERE id = ?').run(v, now(), id).changes;
    if (!n) throw new ValidationError('profile_not_found');
    return this.get(id)!;
  }

  certAddress(id: string): { search: string; road: string; detail: string } | null {
    const v = this.db.prepare('SELECT value_json FROM settings WHERE key = ?').pluck().get(certAddressKey(id)) as string | undefined;
    if (!v) return null;
    const { of, search, road, detail } = JSON.parse(v) as { of: string | null; search: string; road: string; detail: string };
    return of === (this.get(id)?.address ?? null) ? { search, road, detail } : null;
  }

  setCertAddress(id: string, a: { search: string; road: string; detail: string }): void {
    this.db
      .prepare('INSERT INTO settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json')
      .run(certAddressKey(id), JSON.stringify({ of: this.get(id)?.address ?? null, ...a }));
  }

  setCertName(id: string, name: string | null): Profile {
    const v = name === null ? null : name.normalize('NFKC').replace(/\s+/g, ' ').trim().slice(0, 100) || null;
    const n = this.db.prepare('UPDATE profiles SET cert_name = ?, updated_at = ? WHERE id = ?').run(v, now(), id).changes;
    if (!n) throw new ValidationError('profile_not_found');
    return this.get(id)!;
  }

  delete(id: string): boolean {
    return this.db.prepare('DELETE FROM profiles WHERE id = ?').run(id).changes > 0;
  }
}

export class CounterpartyRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  list(q?: string): Counterparty[] {
    if (q?.trim()) {
      const like = `%${q.trim()}%`;
      const digits = normalizeBizNo(q);
      return this.db
        .prepare(`SELECT rowid AS seq, * FROM counterparties WHERE deleted_at IS NULL AND (name LIKE ? OR (? <> '' AND biz_no LIKE ?)) ORDER BY use_count DESC, name`)
        .all(like, digits, `%${digits}%`)
        .map((r) => toCounterparty(r as Row));
    }
    return this.listAll().filter((c) => c.deletedAt === null);
  }

  /** 삭제한 거래처까지 모두. 지난 기록에 남은 이름과 번호를 다룰 때만 쓴다 */
  listAll(): Counterparty[] {
    return this.db.prepare('SELECT rowid AS seq, * FROM counterparties ORDER BY use_count DESC, name').all().map((r) => toCounterparty(r as Row));
  }

  /** 거래처 목록에 있는 것만. 삭제했으면 null이다 */
  listed(id: string): Counterparty | null {
    const c = this.get(id);
    return c?.deletedAt === null ? c : null;
  }

  /** 삭제한 거래처도 준다(지난 계산서와 받을 돈이 가리킨다) */
  get(id: string): Counterparty | null {
    const r = this.db.prepare('SELECT rowid AS seq, * FROM counterparties WHERE id = ?').get(id);
    return r ? toCounterparty(r as Row) : null;
  }

  byBizNo(bizNo: string): Counterparty | null {
    const r = this.db.prepare('SELECT rowid AS seq, * FROM counterparties WHERE biz_no = ?').get(normalizeBizNo(bizNo));
    return r ? toCounterparty(r as Row) : null;
  }

  isOwnBizNo(bizNo: string): boolean {
    const want = normalizeBizNo(bizNo);
    return (this.db.prepare('SELECT biz_no FROM profiles WHERE biz_no IS NOT NULL').pluck().all() as string[]).some((b) => normalizeBizNo(b) === want);
  }

  /** 삭제한 번호를 다시 넣으면 같은 거래처를 새 값으로 되살려 지난 계산서와 받을 돈이 이어진다(ADR-103) */
  create(input: CounterpartyInput): Counterparty {
    const bizNo = normalizeBizNo(input.bizNo);
    if (!isValidBizNo(bizNo)) throw new ValidationError('invalid_biz_no');
    const name = oneLine(input.name);
    if (!name) throw new ValidationError('name_required');
    checkEmail(input.email);
    if (this.isOwnBizNo(bizNo)) throw new ValidationError('own_biz_no');
    const old = this.byBizNo(bizNo);
    if (old && old.deletedAt === null) throw new ValidationError('duplicate_biz_no');
    const id = old?.id ?? randomUUID();
    // 폰 표시와 전화번호는 따로 적는다. 열이 없는 옛 판 DB에도 PC 추가는 그대로 들어간다.
    this.db.transaction(() => {
      const values = [name, lineOrNull(input.repName), input.address ?? null, input.email ?? null, input.source ?? 'manual'];
      if (old) this.db.prepare(`UPDATE counterparties SET name = ?, rep_name = ?, address = ?, email = ?, source = ?, verified_at = NULL, verified_status = NULL, phone_added_at = NULL, deleted_at = NULL, rowid = (SELECT MAX(rowid) + 1 FROM counterparties) WHERE id = ?`).run(...values, id);
      else this.db.prepare(`INSERT INTO counterparties (name, rep_name, address, email, source, id, biz_no) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(...values, id, bizNo);
      if (input.phone) this.db.prepare('UPDATE counterparties SET phone = ? WHERE id = ?').run(input.phone, id);
      if (input.remark?.trim()) this.db.prepare('UPDATE counterparties SET remark = ? WHERE id = ?').run(cleanRemark(input.remark), id);
      if (input.phoneAdded === true) this.db.prepare('UPDATE counterparties SET phone_added_at = ? WHERE id = ?').run(now(), id);
    })();
    return this.get(id)!;
  }

  update(id: string, patch: Partial<Omit<CounterpartyInput, 'bizNo'>>): Counterparty {
    const cur = this.listed(id);
    if (!cur) throw new ValidationError('not_found');
    checkEmail(patch.email);
    const next = { ...cur, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) };
    next.name = oneLine(String(next.name));
    next.repName = lineOrNull(next.repName);
    if (!next.name) throw new ValidationError('name_required');
    const changed = next.name !== oneLine(cur.name) || next.repName !== lineOrNull(cur.repName);
    this.db
      .prepare(`UPDATE counterparties SET name=?, rep_name=?, address=?, email=?, verified_at=?, verified_status=? WHERE id=?`)
      .run(next.name, next.repName ?? null, next.address ?? null, next.email ?? null, changed ? null : cur.verifiedAt, changed ? null : cur.verifiedStatus, id);
    if (patch.phone !== undefined) this.db.prepare('UPDATE counterparties SET phone = ? WHERE id = ?').run(patch.phone, id);
    if (patch.remark !== undefined) this.setRemark([id], patch.remark);
    return this.get(id)!;
  }

  setRemark(ids: readonly string[], remark: string | null): number {
    const v = cleanRemark(remark);
    const put = this.db.prepare('UPDATE counterparties SET remark = ? WHERE id = ?');
    return this.db.transaction(() => {
      for (const id of ids) if (put.run(v, id).changes !== 1) throw new ValidationError('not_found');
      return ids.length;
    })();
  }

  fillFromPortal(id: string, values: { repName?: string; address?: string; email?: string }): Array<'repName' | 'address' | 'email'> {
    const cur = this.get(id);
    if (!cur) throw new ValidationError('not_found');
    const filled: Array<'repName' | 'address' | 'email'> = [];
    for (const [k, col, max] of [['repName', 'rep_name', 100], ['address', 'address', 200], ['email', 'email', 200]] as const) {
      const v = values[k]?.replace(/\s+/g, ' ').trim().slice(0, max);
      if (!v || cur[k]?.trim() || (k === 'email' && !EMAIL_SHAPE.test(v))) continue;
      this.db.prepare(`UPDATE counterparties SET ${col} = ? WHERE id = ?`).run(v, id);
      filled.push(k);
    }
    return filled;
  }

  setVerification(id: string, status: string, at: string = now()): Counterparty {
    if (this.db.prepare('UPDATE counterparties SET verified_status=?, verified_at=? WHERE id=?').run(status, at, id).changes === 0) throw new ValidationError('not_found');
    return this.get(id)!;
  }

  getItems(id: string): CounterpartyItem[] {
    const r = this.db.prepare('SELECT saved_items_json FROM counterparties WHERE id = ? AND deleted_at IS NULL').get(id) as { saved_items_json: string | null } | undefined;
    if (!r) throw new ValidationError('not_found');
    if (!r.saved_items_json) return [];
    try {
      return normalizeCounterpartyItems(JSON.parse(r.saved_items_json));
    } catch {
      return [];
    }
  }

  setItems(id: string, items: unknown): CounterpartyItem[] {
    const list = normalizeCounterpartyItems(items);
    const json = list.length ? JSON.stringify(list) : null;
    if (this.db.prepare('UPDATE counterparties SET saved_items_json = ? WHERE id = ? AND deleted_at IS NULL').run(json, id).changes === 0) throw new ValidationError('not_found');
    return list;
  }

  markUsed(id: string): void {
    this.db.prepare('UPDATE counterparties SET use_count = use_count + 1, last_used_at = ? WHERE id = ?').run(now(), id);
  }

  /** 이 번호로 계산서를 냈으면 삭제한 거래처도 목록으로 돌아온다 */
  restore(bizNos: readonly string[]): void {
    const put = this.db.prepare('UPDATE counterparties SET deleted_at = NULL WHERE biz_no = ? AND deleted_at IS NOT NULL');
    for (const b of bizNos) put.run(normalizeBizNo(b));
  }

  /** 목록에서 숨긴다(ADR-103). 저장한 계좌, 입금자 이름, 품목, 비고, 전화번호는 실제로 지우고, 지난 기록이 쓰는 이름, 번호, 결제 조건은 둔다 */
  delete(id: string): boolean {
    return this.db.transaction(() => {
      if (this.db.prepare('UPDATE counterparties SET deleted_at = ?, saved_items_json = NULL, remark = NULL, phone = NULL WHERE id = ? AND deleted_at IS NULL').run(now(), id).changes === 0) return false;
      this.db.prepare('DELETE FROM cp_bank_accounts WHERE counterparty_id = ?').run(id);
      this.db.prepare('DELETE FROM cp_payer_aliases WHERE counterparty_id = ?').run(id);
      return true;
    })();
  }
}
