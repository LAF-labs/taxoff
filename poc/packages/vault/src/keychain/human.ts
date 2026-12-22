import { randomBytes } from 'node:crypto';
import type { EventLog } from '@sax/platform';
import {
  isSlotScope, PROFILE_SCOPES, STORABLE_KINDS,
  type ConsentRecord, type SlotScope, type KeyTier, type PortalField, type ProfileScope, type StorableKind, type StoredSecretInfo, type VaultLockReason,
} from '../protocol.ts';
import { ITEM_MAX_BYTES, open, seal, type KeychainBackend } from './backend.ts';
import { AccountRefreshStore } from './account.ts';
import { LockKeyStore, type UnlockResult } from './lockkey.ts';
import { SessionLock, type SessionLockOptions } from './session.ts';

/** 칸 하나의 평문 상한(포털·인증서 비밀번호). 넘으면 거부한다. */
export const HUMAN_SECRET_MAX_BYTES = 256;

const INDEX_ITEM = 'index/human';
const DB_KEY_SLOT = 'db-key';
const DB_KEY_ITEM = `kek/${DB_KEY_SLOT}/lk`;
/** 옛 판의 엄격 모드 설정(ADR-026 결정 4). 이제는 설정 > 잠금의 여는 기기 스위치다. 기동 때 지운다. */
const RETIRED_STRICT_ITEM = 'settings/strict';

/**
 * 지원을 끝낸 보안카드 슬롯(대표 결정 2026-11-19). 옛 판의 색인 종류 이름, 슬롯 이름, 칸 번호 상한이다.
 * 기동 때 색인에 이 종류가 있으면 칸·KEK·동의 레코드를 지우고 색인에서 뺀다(purgeRetiredCard). 값은 읽지 않는다.
 */
export const RETIRED_CARD = { kind: 'security_card', slot: 'securitycard', rows: 35 } as const;

/** 뺀 CODEF 계좌 자동조회(2026-12-21)가 인증서마다 남긴 비밀번호 사본과 그 KEK(옛 기기 결박 사본 포함) 항목 이름 */
const retiredCodefItems = (scope: ProfileScope, certId: string): string[] => [`codef/${scope}/${certId}`, `kek/codef/${scope}/${certId}/lk`, `kek/codef/${scope}/${certId}/device`];

const SLOT_PREFIX: Record<StorableKind, string> = { cert_password: 'cert', portal_password: 'portal', bank_account_password: 'bankacct', bank_login_password: 'banklogin', bank_owner_birth: 'bankbirth' };
export const slotName = (kind: StorableKind, scope: SlotScope): string => `${SLOT_PREFIX[kind]}/${scope}`;
/** 슬롯 KEK 항목: 잠금 열쇠와 기기 결박으로 두 번 감싼 것 하나다(ADR-061 결정 5). 빠른조회 계좌 비밀번호만 lockedKekItem 사본이 더 있다(ADR-095 결정 7). */
export const slotKekItem = (slot: string): string => `kek/${slot}/lk`;
/**
 * 잠긴 동안에도 꺼낼 수 있는 종류(ADR-095 결정 7): 빠른조회 계좌 비밀번호와 대표 생년월일만. 같은 슬롯 KEK를 기기 결박으로만 한 번 더 감싸 둔다.
 * 꺼내는 길은 readWhileLocked 하나이고, 금고는 daemon 실행의 빠른조회에서만 부른다.
 */
const LOCKED_READ_KINDS: readonly StorableKind[] = ['bank_account_password', 'bank_owner_birth'];
export const lockedKekItem = (slot: string): string => `kek/${slot}/locked-read`;
/** 옛 판의 슬롯 KEK 사본(기기 결박만, Hello). 처음 열릴 때 옮기고 지운다. */
const legacyKekItems = (slot: string): [device: string, hello: string] => [`kek/${slot}/device`, `kek/${slot}/hello`];

/** 사람 비밀의 KEK를 잠금 열쇠로 감싸고 푸는 길. 잠겨 있으면 open()이 false이고 감싸기와 풀기가 던진다. */
export interface SlotKeks {
  open(): boolean;
  wrap(kek: Uint8Array, label: string): Promise<Uint8Array>;
  unwrap(blob: Uint8Array, label: string): Promise<Uint8Array>;
}

export function itemName(kind: StorableKind, scope: SlotScope, cell: { field?: PortalField }): string {
  if (cell.field !== 'pw') throw new Error('bad_cell');
  return `${slotName(kind, scope)}/${cell.field}`;
}

interface SlotIndex {
  v: 1;
  kind: StorableKind;
  scope: SlotScope;
  cells: string[];
  tier: KeyTier;
  suspect: boolean;
}

export interface HumanVaultOptions extends SessionLockOptions {
  backend: KeychainBackend;
  log: EventLog;
}

/**
 * 꺼내기 결과. `vault_locked`는 금고가 닫혀 사람 확인(잠금 화면)이 필요할 때만이다.
 * `kek_unavailable`은 금고는 열렸지만 슬롯 KEK를 못 얻은 것(사본 없음, 다른 기기, 래핑 해제 실패)이다.
 */
export type ReadResult = { ok: true; bytes: Uint8Array } | { ok: false; reason: 'vault_locked' | 'secret_missing' | 'credential_suspect' | 'corrupt' | 'kek_unavailable' };

export class HumanSecretVault implements SlotKeks {
  private readonly b: KeychainBackend;
  private readonly log: EventLog;
  readonly lock: SessionLock;
  readonly lk: LockKeyStore;
  private readonly keks = new Map<string, Uint8Array>();
  private indexP: Promise<Map<string, SlotIndex>> | null = null;
  private readonly readyP: Promise<void>;
  readonly account: AccountRefreshStore;

  constructor(opts: HumanVaultOptions) {
    this.b = opts.backend;
    this.log = opts.log;
    this.lk = new LockKeyStore({ backend: this.b, log: this.log, now: opts.now });
    this.lock = new SessionLock(opts);
    this.lock.guarded = () => this.lk.guarded;
    this.lock.onLock = (reason) => this.wipe(reason);
    this.readyP = this.boot();
    this.account = new AccountRefreshStore({ backend: this.b, ready: () => this.readyP, log: this.log });
  }

  /** 잠금 열쇠가 없으면 만들고, 첫 사본만 있으면 그것으로 연다. 사본이 있으면 잠긴 채로 둔다. */
  private async boot(): Promise<void> {
    await this.b.items.delete(RETIRED_STRICT_ITEM).catch(() => false);
    try {
      const s = await this.lk.state();
      const idleMin = await this.lk.idleMin();
      if (idleMin !== null) this.lock.setIdleLock(idleMin * 60);
      if (!s.exists) await this.lk.create();
      else if (!s.guarded) await this.lk.openDevice();
    } catch (e) {
      this.log.event('vault.lock_boot_failed', { reason: e instanceof Error ? e.message.slice(0, 60) : 'unknown' });
      return;
    }
    if (this.lk.isOpen) await this.opened({ ok: true, via: 'device', scope: 'screen' });
  }

  ready(): Promise<void> {
    return this.readyP;
  }

  private markOpened: () => void = () => {};
  private readonly firstOpen = new Promise<void>((resolve) => (this.markOpened = resolve));

  /** 잠금 열쇠가 처음 열릴 때(앱을 켠 뒤 사람이 열거나, 첫 사본만 있어 바로 열림). */
  untilOpen(): Promise<void> {
    return this.firstOpen;
  }

  /** 장부 키(ADR-080 결정 3). 잠금 열쇠 아래에 두고, 예전 판이 키체인에 그대로 둔 키는 처음 열 때 옮기고 지운다. */
  async dbKey(legacy: { get(): Promise<Uint8Array | null>; delete(): Promise<void> }, fresh: () => Uint8Array | null): Promise<Uint8Array> {
    const sealed = await this.b.items.get(DB_KEY_ITEM);
    if (sealed) return this.unwrap(sealed, DB_KEY_SLOT);
    const old = await legacy.get();
    const key = old ?? fresh();
    if (!key) throw new Error('db.key_missing');
    await this.b.items.set(DB_KEY_ITEM, await this.wrap(key, DB_KEY_SLOT));
    const back = await this.unwrap((await this.b.items.get(DB_KEY_ITEM))!, DB_KEY_SLOT);
    if (Buffer.compare(Buffer.from(back), Buffer.from(key)) !== 0) throw new Error('vault.keystore_mismatch');
    if (old) {
      await legacy.delete();
      this.log.event('vault.dbkey_moved');
    }
    return key;
  }

  get tier(): KeyTier {
    return this.b.wrapper.tier;
  }

  open(): boolean {
    return this.lk.isOpen && this.lock.check().open;
  }

  wrap(kek: Uint8Array, label: string): Promise<Uint8Array> {
    return this.lk.wrapKek(kek, label);
  }

  unwrap(blob: Uint8Array, label: string): Promise<Uint8Array> {
    return this.lk.unwrapKek(blob, label);
  }

  /** 잠금 열쇠가 열린 뒤: 세션을 열고, 옛 슬롯 KEK를 옮긴다. */
  async opened(r: UnlockResult): Promise<UnlockResult> {
    if (!r.ok) return r;
    this.lock.opened(r.scope);
    this.markOpened();
    await this.migrateLegacy().catch(() => this.log.event('vault.kek_migrate_failed', { why: 'index' }));
    await this.lk.dropRetired().catch(() => this.log.event('vault.lock_retired_failed'));
    await this.lk.ensureDevice().catch(() => this.log.event('vault.lock_device_failed'));
    return r;
  }

  private wipe(reason: VaultLockReason): void {
    for (const k of this.keks.values()) k.fill(0);
    this.log.event('vault.locked', { reason, slots: this.keks.size });
    this.keks.clear();
    this.lk.wipe();
  }

  /** 옛 판 슬롯 KEK(기기 결박만)를 잠금 열쇠 아래로 옮기고 옛 항목을 지운다. Hello 사본은 실제로 만든 적이 없어 지우기만 한다. */
  private async migrateLegacy(): Promise<void> {
    for (const s of (await this.index()).values()) {
      const slot = slotName(s.kind, s.scope);
      const [device, hello] = legacyKekItems(slot);
      const old = await this.b.items.get(device);
      if (old && !(await this.b.items.get(slotKekItem(slot)))) {
        let kek: Uint8Array;
        try {
          kek = await this.b.wrapper.unwrap(old, slot);
        } catch {
          this.log.event('vault.kek_migrate_failed', { why: 'unwrap' });
          continue;
        }
        try {
          await this.b.items.set(slotKekItem(slot), await this.wrap(kek, slot));
        } finally {
          kek.fill(0);
        }
        this.log.event('vault.kek_migrated', { kind: s.kind });
      }
      await this.b.items.delete(device);
      await this.b.items.delete(hello);
    }
  }

  private index(): Promise<Map<string, SlotIndex>> {
    this.indexP ??= (async () => {
      const raw = await this.b.items.get(INDEX_ITEM);
      const m = new Map<string, SlotIndex>();
      if (!raw) return m;
      const retired: Array<{ scope: ProfileScope; cells: number }> = [];
      try {
        const arr = JSON.parse(Buffer.from(raw).toString('utf8')) as Array<Omit<SlotIndex, 'kind'> & { kind: string }>;
        for (const s of arr) {
          if (s?.v !== 1 || !isSlotScope(s.kind, s.scope)) continue;
          if (s.kind === RETIRED_CARD.kind) retired.push({ scope: s.scope as ProfileScope, cells: Array.isArray(s.cells) ? s.cells.length : 0 });
          else if ((STORABLE_KINDS as readonly string[]).includes(s.kind)) m.set(slotName(s.kind as StorableKind, s.scope), s as SlotIndex);
        }
      } catch {
        this.log.event('vault.index_corrupt');
      }
      if (retired.length) await this.purgeRetiredCard(m, retired);
      return m;
    })();
    const p = this.indexP;
    p.catch(() => {
      if (this.indexP === p) this.indexP = null;
    });
    return p;
  }

  private async saveIndex(m: Map<string, SlotIndex>): Promise<void> {
    await this.b.items.set(INDEX_ITEM, new TextEncoder().encode(JSON.stringify([...m.values()])));
  }

  private async purgeRetiredCard(m: Map<string, SlotIndex>, retired: ReadonlyArray<{ scope: ProfileScope; cells: number }>): Promise<void> {
    try {
      for (const { scope } of retired) {
        const slot = `${RETIRED_CARD.slot}/${scope}`;
        for (let r = 1; r <= RETIRED_CARD.rows; r++) await this.b.items.delete(`${slot}/${r}`);
        for (const n of [...legacyKekItems(slot), `consent/${slot}`]) await this.b.items.delete(n);
      }
      await this.saveIndex(m);
      this.log.event('vault.card_purged', { items: retired.reduce((n, s) => n + s.cells, 0) });
    } catch {
      this.log.event('vault.card_purge_failed');
    }
  }

  async store(kind: StorableKind, scope: SlotScope, entries: Array<{ field?: PortalField; bytes: Uint8Array }>, notice: { version: string }): Promise<ConsentRecord> {
    const wipe = () => entries.forEach((e) => e.bytes?.fill?.(0));
    try {
      if (!(STORABLE_KINDS as readonly string[]).includes(kind) || !isSlotScope(kind, scope)) throw new Error('bad_slot');
      if (!entries.length) throw new Error('bad_entries');
      const names = entries.map((e) => itemName(kind, scope, e));
      if (new Set(names).size !== names.length) throw new Error('duplicate_cell');
      for (const e of entries) if (!(e.bytes instanceof Uint8Array) || e.bytes.length === 0 || e.bytes.length > HUMAN_SECRET_MAX_BYTES) throw new Error('bad_value');
      if (kind === 'portal_password' && !names.some((n) => n.endsWith('/pw'))) throw new Error('portal_pw_required');
      await this.readyP;
      if (!this.open()) throw new Error('vault_locked');

      const slot = slotName(kind, scope);
      const backup = await this.snapshotSlot(kind, scope);
      const kek = new Uint8Array(randomBytes(32));
      try {
        await this.forget(kind, scope, 'replace');
        await this.b.items.set(slotKekItem(slot), await this.wrap(kek, slot));
        if (LOCKED_READ_KINDS.includes(kind)) await this.b.items.set(lockedKekItem(slot), await this.b.wrapper.wrap(kek, slot));
        for (let i = 0; i < entries.length; i++) {
          const blob = seal(kek, entries[i]!.bytes, names[i]!);
          if (blob.length > ITEM_MAX_BYTES) throw new Error('vault.item_too_large');
          await this.b.items.set(names[i]!, blob);
        }
        const consent: ConsentRecord = { v: 1, kind, scope, items: entries.length, tier: this.tier, noticeVersion: notice.version, at: new Date().toISOString(), via: 'T-06' };
        await this.b.items.set(`consent/${slot}`, new TextEncoder().encode(JSON.stringify(consent)));
        const idx = await this.index();
        idx.set(slot, { v: 1, kind, scope, cells: names, tier: this.tier, suspect: false });
        await this.saveIndex(idx);
        this.log.event('vault.secret_stored', { kind, items: entries.length, tier: this.tier });
        return consent;
      } catch (e) {
        await this.forget(kind, scope, 'replace').catch(() => {});
        await this.restoreSlot(kind, scope, backup).catch(() => this.log.event('vault.restore_failed', { kind }));
        throw e;
      } finally {
        kek.fill(0);
      }
    } finally {
      wipe();
    }
  }

  private async snapshotSlot(kind: StorableKind, scope: SlotScope): Promise<{ info: SlotIndex; items: Array<[string, Uint8Array]> } | null> {
    const slot = slotName(kind, scope);
    const info = (await this.index()).get(slot);
    if (!info) return null;
    const items: Array<[string, Uint8Array]> = [];
    for (const n of [...info.cells, slotKekItem(slot), lockedKekItem(slot), `consent/${slot}`]) {
      const raw = await this.b.items.get(n);
      if (raw) items.push([n, raw]);
    }
    return { info: { ...info, cells: [...info.cells] }, items };
  }

  private async restoreSlot(kind: StorableKind, scope: SlotScope, backup: Awaited<ReturnType<HumanSecretVault['snapshotSlot']>>): Promise<void> {
    if (!backup) return;
    for (const [n, raw] of backup.items) await this.b.items.set(n, raw);
    const idx = await this.index();
    idx.set(slotName(kind, scope), backup.info);
    await this.saveIndex(idx);
  }

  async readOne(kind: StorableKind, scope: SlotScope, cell: { field?: PortalField }): Promise<ReadResult> {
    let name: string;
    try {
      name = itemName(kind, scope, cell);
    } catch {
      return { ok: false, reason: 'secret_missing' };
    }
    await this.readyP;
    const slot = slotName(kind, scope);
    const info = (await this.index()).get(slot);
    if (!info || !info.cells.includes(name)) return { ok: false, reason: 'secret_missing' };
    if (info.suspect) return { ok: false, reason: 'credential_suspect' };
    if (!this.open()) return { ok: false, reason: 'vault_locked' };
    const got = await this.slotKek(slot, info);
    if (!('kek' in got)) return { ok: false, reason: got.reason };
    const kek = got.kek;
    const blob = await this.b.items.get(name);
    if (!blob) return { ok: false, reason: 'secret_missing' };
    try {
      return { ok: true, bytes: open(kek, blob, name) };
    } catch {
      this.log.event('vault.item_corrupt', { kind });
      return { ok: false, reason: 'corrupt' };
    }
  }

  /** 금고가 잠긴 동안의 꺼내기(ADR-095 결정 7). LOCKED_READ_KINDS만, 기기 결박 사본으로. 의심 표시된 값은 꺼내지 않는다. */
  async readWhileLocked(kind: StorableKind, scope: SlotScope): Promise<ReadResult> {
    if (!LOCKED_READ_KINDS.includes(kind) || !isSlotScope(kind, scope)) return { ok: false, reason: 'secret_missing' };
    await this.readyP;
    const slot = slotName(kind, scope);
    const name = itemName(kind, scope, { field: 'pw' });
    const info = (await this.index()).get(slot);
    if (!info || !info.cells.includes(name)) return { ok: false, reason: 'secret_missing' };
    if (info.suspect) return { ok: false, reason: 'credential_suspect' };
    const wrapped = await this.b.items.get(lockedKekItem(slot));
    const blob = await this.b.items.get(name);
    if (!wrapped || !blob) return { ok: false, reason: 'kek_unavailable' };
    let kek: Uint8Array;
    try {
      kek = await this.b.wrapper.unwrap(wrapped, slot);
    } catch {
      this.log.event('vault.kek_unwrap_failed', { tier: info.tier, why: 'locked_read' });
      return { ok: false, reason: 'kek_unavailable' };
    }
    try {
      return { ok: true, bytes: open(kek, blob, name) };
    } catch {
      this.log.event('vault.item_corrupt', { kind });
      return { ok: false, reason: 'corrupt' };
    } finally {
      kek.fill(0);
    }
  }

  private async slotKek(slot: string, info: SlotIndex): Promise<{ kek: Uint8Array } | { reason: 'vault_locked' | 'kek_unavailable' }> {
    const cached = this.keks.get(slot);
    if (cached) return { kek: cached };
    const wrapped = await this.b.items.get(slotKekItem(slot));
    if (!wrapped) {
      this.log.event('vault.kek_unwrap_failed', { tier: info.tier, why: 'missing' });
      return { reason: 'kek_unavailable' };
    }
    let kek: Uint8Array;
    try {
      kek = await this.unwrap(wrapped, slot);
    } catch {
      if (!this.open()) return { reason: 'vault_locked' };
      this.log.event('vault.kek_unwrap_failed', { tier: info.tier, why: 'unwrap' });
      return { reason: 'kek_unavailable' };
    }
    if (!this.open()) {
      kek.fill(0);
      return { reason: 'vault_locked' };
    }
    this.keks.set(slot, kek);
    return { kek };
  }

  /** CODEF를 쓴 PC에서 엔진이 한 번 부른다. 값은 읽지 않고 지운다. 지운 항목 수 */
  async retireCodef(certIds: readonly string[]): Promise<number> {
    let removed = 0;
    for (const certId of certIds) for (const scope of PROFILE_SCOPES) for (const name of retiredCodefItems(scope, certId)) if (await this.b.items.delete(name)) removed++;
    return removed;
  }

  async has(kind: StorableKind, scope: SlotScope): Promise<boolean> {
    return (await this.index()).has(slotName(kind, scope));
  }

  async list(): Promise<StoredSecretInfo[]> {
    const out: StoredSecretInfo[] = [];
    for (const s of (await this.index()).values()) {
      const raw = await this.b.items.get(`consent/${slotName(s.kind, s.scope)}`);
      let at = '';
      try {
        at = raw ? String((JSON.parse(Buffer.from(raw).toString('utf8')) as ConsentRecord).at) : '';
      } catch {
        // 동의 레코드가 깨졌으면 시각만 비운다
      }
      out.push({ kind: s.kind, scope: s.scope, items: s.cells.length, tier: s.tier, suspect: s.suspect, consentAt: at });
    }
    return out;
  }

  async consent(kind: StorableKind, scope: SlotScope): Promise<ConsentRecord | null> {
    const raw = await this.b.items.get(`consent/${slotName(kind, scope)}`);
    if (!raw) return null;
    return JSON.parse(Buffer.from(raw).toString('utf8')) as ConsentRecord;
  }

  async forget(kind: StorableKind, scope: SlotScope, why: 'user' | 'replace' = 'user'): Promise<boolean> {
    const slot = slotName(kind, scope);
    const idx = await this.index();
    const info = idx.get(slot);
    const names = new Set(info?.cells ?? []);
    for (const f of ['id', 'pw']) names.add(`${slot}/${f}`);
    for (const n of [...names, slotKekItem(slot), lockedKekItem(slot), ...legacyKekItems(slot), `consent/${slot}`]) await this.b.items.delete(n);
    this.keks.get(slot)?.fill(0);
    this.keks.delete(slot);
    if (info) {
      idx.delete(slot);
      await this.saveIndex(idx);
      if (why === 'user') this.log.event('vault.secret_forgotten', { kind });
    }
    return !!info;
  }

  /** 의심 표시(다시 묻기 전에는 꺼내지 않는다). on=false면 푼다. 바뀌었으면 true */
  async markSuspect(kind: StorableKind, scope: SlotScope, on = true): Promise<boolean> {
    const idx = await this.index();
    const info = idx.get(slotName(kind, scope));
    if (!info || info.suspect === on) return false;
    info.suspect = on;
    try {
      await this.saveIndex(idx);
    } catch (e) {
      info.suspect = !on;
      throw e;
    }
    this.log.event(on ? 'vault.credential_suspect' : 'vault.credential_trusted', { kind });
    return true;
  }
}
