import { createHash } from 'node:crypto';
import type { EventLog } from '@sax/platform';
import { HUMAN_SETTLE_MS, RETYPE_AFTER_MS, SECRET_TTL_MS, SELF_SCAN_TIMEOUT_MS } from '../constants.ts';
import { scanDir } from '../leak/scanner.ts';
import { isBankKind, isSlotScope, isTypistKind, profileOf, type BankKind, type ProfileScope, type SecretKind, type SlotScope, type FillReason, type FillRequest, type OneShotBind, type RunTrigger, type VaultEventName } from '../protocol.ts';
import { hostAllowed, type RelayPolicy } from '../relay/policy.ts';
import type { Relay, TargetState } from '../relay/relay.ts';
import { findClose, findKey, imageKeys, KEYPAD_IMAGE_FN, KEYPAD_KEYS_FN, KEYPAD_SHOWN_FN, layerKeys, layoutSig, type KeypadImage, type KeypadKey, type KeypadWord } from './keypad.ts';
import { KNOWN_VALUE_MIN_LEN, knownValuePrefixVariants, knownValueVariants } from '../relay/sanitize.ts';

type Json = Record<string, unknown>;


interface HeldSecret {
  runId: string;
  kind: string;
  bytes: Uint8Array;
  timer: NodeJS.Timeout;
}

/**
 * PoC는 비밀을 저장하지 않는다(ADR-017). 사용자가 금고 직결 입력 창에서 넣은 값을 한 번만 쓰고 지운다.
 * main·렌더러 본체는 이 값을 중계하지 않는다(입력 창 포트는 금고에 직결).
 * 값은 실행(runId)에 묶이고 TTL이 지나거나 run.end면 0으로 덮어 지운다(N-44).
 */
export class OneShotSecrets {
  private readonly items = new Map<string, HeldSecret>();
  private readonly ttlMs: number;
  private readonly onExpire: (runId: string, kind: string) => void;

  constructor(ttlMs = SECRET_TTL_MS, onExpire: (runId: string, kind: string) => void = () => {}) {
    this.ttlMs = ttlMs;
    this.onExpire = onExpire;
  }

  private key(runId: string, kind: string, scope: string) {
    return `${runId}|${kind}/${scope}`;
  }

  private drop(k: string): HeldSecret | undefined {
    const v = this.items.get(k);
    if (!v) return undefined;
    clearTimeout(v.timer);
    this.items.delete(k);
    return v;
  }

  provide(bind: OneShotBind, bytes: Uint8Array): void {
    const k = this.key(bind.runId, bind.kind, bind.scope);
    this.drop(k)?.bytes.fill(0);
    const timer = setTimeout(() => {
      const v = this.drop(k);
      if (!v) return;
      v.bytes.fill(0);
      this.onExpire(v.runId, v.kind);
    }, this.ttlMs);
    timer.unref();
    this.items.set(k, { runId: bind.runId, kind: bind.kind, bytes, timer });
  }

  take(runId: string, kind: string, scope: string): Uint8Array | null {
    return this.drop(this.key(runId, kind, scope))?.bytes ?? null;
  }

  get size(): number {
    return this.items.size;
  }

  clearRun(runId: string): void {
    for (const [k, v] of [...this.items]) if (v.runId === runId) this.drop(k)?.bytes.fill(0);
  }

  clear(): void {
    for (const k of [...this.items.keys()]) this.drop(k)?.bytes.fill(0);
  }
}

interface Probe {
  type: string;
  active: boolean;
  connected: boolean;
  readOnly: boolean;
  len: number;
}

const PROBE_FN = `function () {
  let a = this.ownerDocument.activeElement;
  while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
  let type = String(this.type || '').toLowerCase();
  if (type === 'text') {
    const v = getComputedStyle(this).getPropertyValue('-webkit-text-security');
    if (v === 'disc' || v === 'circle' || v === 'square') type = 'password';
  }
  return { type, active: a === this, connected: this.isConnected, readOnly: this.readOnly === true, len: typeof this.value === 'string' ? this.value.length : 0 };
}`;

interface FieldSpot {
  x: number;
  y: number;
  w: number;
  h: number;
  /** 그 자리를 누르면 이 칸(또는 칸을 감싼 상자)이 받는가. 안내 창 같은 다른 층이 덮고 있으면 false */
  hit: boolean;
  /** 페이지를 연 뒤 지난 ms, 화면이 보이는 상태인지, 화면 크기. 키패드가 안 열린 까닭을 로그로 가르는 값이다 */
  page: { since_load: number; visible: boolean; focused: boolean; view: string };
}
const FIELD_SPOT_FN = `function () {
  this.scrollIntoView({ block: 'center' });
  const doc = this.ownerDocument, v = doc.defaultView;
  const r = this.getBoundingClientRect();
  let x = r.left + r.width / 2, y = r.top + r.height / 2, w = v;
  const top = doc.elementFromPoint(x, y), hit = !!top && (this.parentElement || this).contains(top);
  while (w && w.frameElement) { const f = w.frameElement.getBoundingClientRect(); x += f.left; y += f.top; w = w.parent; }
  return { x, y, w: Math.round(r.width), h: Math.round(r.height), hit, page: { since_load: Math.round(v.performance.now()), visible: doc.visibilityState === 'visible', focused: doc.hasFocus(), view: v.innerWidth + 'x' + v.innerHeight } };
}`;
/** 닫힌 키패드를 열려고 칸을 살펴 누르는 차례의 상한. 차례마다 KEYPAD_WAIT_TRIES × KEYPAD_WAIT_MS까지 기다린다 */
const KEYPAD_OPEN_ROUNDS = 4;
const KEYPAD_WAIT_TRIES = 20;
const KEYPAD_WAIT_MS = 150;
const KEYPAD_SETTLE_MS = 80;
/** 은행 화면 키패드가 칸에 붙기(칸이 읽기 전용이 되기)를 기다리는 상한 */
const BANK_KEYPAD_WAIT_MS = 10_000;
/** 그림 키패드를 찍는 배율. 작은 숫자도 글자 읽기가 알아보게 키운다 */
const KEYPAD_SHOT_SCALE = 3;
const placeSig = (keys: readonly KeypadKey[]): string => keys.map((k) => `${k.label}@${Math.round(k.x)},${Math.round(k.y)}`).join('\u0001');

interface HumanWatch {
  objectId: string;
  runId: string;
  scope?: string;
  timer: NodeJS.Timeout;
  idleSince?: number;
  lastLen?: number;
}

export type VaultEmit = (to: ReadonlyArray<'engine' | 'control'>, name: VaultEventName, data: Json) => void;

export interface SecretOpsOptions {
  secretTtlMs?: number;
  selfScan?: { roots: string[] };
  emit?: VaultEmit;
  usedSlots?: Set<string>;
  stored?: (kind: string, scope: string) => Promise<StoredRead>;
  storedWhileLocked?: (kind: BankKind, scope: SlotScope) => Promise<StoredRead>;
  now?: () => number;
  certMemory?: {
    scopeOf(runId: string): ProfileScope | undefined;
    read(scope: string): Promise<StoredRead>;
    hold(runId: string, scope: string, bytes: Uint8Array): void;
  };
  askApp?: () => boolean;
  /** 1회용 창으로 받은 은행 비밀번호를 은행이 받아들일 때(typist.authOk)까지 들고 있는다 */
  bankHeld?: (runId: string, kind: BankKind, scope: SlotScope, bytes: Uint8Array) => void;
  /** 그림 키패드 사진(PNG)을 PC 안 글자 읽기(main)에 맡긴다. 그림은 비밀이 아니다(누른 자리는 금고만 안다) */
  readKeypadImage?: (png: Uint8Array) => Promise<KeypadWord[] | null>;
}

export type StoredRead = { ok: true; bytes: Uint8Array } | { ok: false; reason: 'vault_locked' | 'secret_missing' | 'credential_suspect' | 'corrupt' | 'kek_unavailable' };

export type BankBirthResult = { ok: true; birth: string } | { ok: false; reason: 'needs_user' | 'locked' | 'no_answer' | 'cancelled' | 'denied' | 'not_found' | 'invalid' };

/** 생년월일 6자리(YYMMDD)로 읽히는가. 해는 두 자리라 윤년은 2000년대로 본다(00년 2월 29일도 있다) */
export function isBirth6(s: string): boolean {
  const m = /^(\d{2})(\d{2})(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(2000 + Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/** 실행당 종류별 1회 키. */
export const slotKey = (runId: string, kind: string): string => `${runId}|${kind}`;

/** 비밀 창(D05 §3.5)과 타이피스트(D05 §4). 모든 동작은 금고 감시 세션에서 한다. */
type AskEnd = 'typed' | 'failed' | 'cancelled';

export class SecretOps {
  private readonly relay: Relay;
  private readonly policy: RelayPolicy;
  private readonly log: EventLog;
  private readonly opts: SecretOpsOptions;
  private readonly emit: VaultEmit;
  readonly secrets: OneShotSecrets;
  readonly runTriggers = new Map<string, RunTrigger>();
  private readonly human = new Map<string, HumanWatch>();
  private readonly appAsk = new Map<string, { runId: string; kind: SecretKind; scope: string; objectId: string; done?: (r: AskEnd) => void; got?: (text: string) => void }>();
  private readonly opening = new Set<string>();
  private readonly imageKeypads = new WeakMap<TargetState, { seen: string; keys: KeypadKey[] }>();
  readonly usedSlots: Set<string>;
  selfScanDone: Promise<void> = Promise.resolve();
  openBlocker: () => Promise<string | null> = async () => 'profile_not_checked';

  constructor(relay: Relay, policy: RelayPolicy, log: EventLog, opts: SecretOpsOptions = {}) {
    this.relay = relay;
    this.policy = policy;
    this.log = log;
    this.opts = opts;
    this.emit = opts.emit ?? (() => {});
    this.usedSlots = opts.usedSlots ?? new Set();
    relay.activeValueHook = (targetId) => this.noteHumanValue(targetId);
    this.secrets = new OneShotSecrets(opts.secretTtlMs ?? SECRET_TTL_MS, (runId, kind) => {
      this.log.event('vault.secret_expired', { kind });
      this.emit(['control'], 'secret.expired', { runId, kind });
    });
  }

  private async resolve(t: TargetState, frame: string, selector: string): Promise<{ objectId: string; backendNodeId: number; frameId: string; frameUrl: string } | null> {
    const frameId = frame === 'main' ? t.mainFrameId : /^[0-9A-F]{16,64}$/i.test(frame) ? frame : await this.childFrame(t, frame);
    if (!frameId) return null;
    const { executionContextId } = await this.relay.send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId, worldName: '__sax_vault' }, t.vaultSession);
    const ev = await this.relay.send<{ result: Json }>('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(selector)})`, contextId: executionContextId }, t.vaultSession);
    const objectId = ev.result.objectId as string | undefined;
    if (!objectId) return null;
    const { node } = await this.relay.send<{ node: Json }>('DOM.describeNode', { objectId }, t.vaultSession);
    const { frameTree } = await this.relay.send<{ frameTree: Json }>('Page.getFrameTree', {}, t.vaultSession);
    return { objectId, backendNodeId: Number(node.backendNodeId), frameId, frameUrl: findFrameUrl(frameTree, frameId) ?? '' };
  }

  private async childFrame(t: TargetState, frameSelector: string): Promise<string | null> {
    if (!t.mainFrameId) return null;
    const { executionContextId } = await this.relay.send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId: t.mainFrameId, worldName: '__sax_vault' }, t.vaultSession);
    const ev = await this.relay.send<{ result: Json }>('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(frameSelector)})`, contextId: executionContextId }, t.vaultSession);
    const objectId = ev.result.objectId as string | undefined;
    if (!objectId) return null;
    const { node } = await this.relay.send<{ node: Json }>('DOM.describeNode', { objectId }, t.vaultSession);
    return typeof node.frameId === 'string' ? node.frameId : null;
  }

  private async probe(t: TargetState, objectId: string): Promise<Probe | null> {
    try {
      const r = await this.relay.send<{ result: { value: Probe } }>('Runtime.callFunctionOn', { objectId, functionDeclaration: PROBE_FN, returnByValue: true }, t.vaultSession);
      return r.result.value;
    } catch {
      return null;
    }
  }

  private refuse(reason: string): { ok: false; reason: 'secret_window_refused' } {
    this.log.event('vault.secret_window_refused', { reason });
    this.emit(['engine', 'control'], 'secret_window.refused', { reason });
    return { ok: false, reason: 'secret_window_refused' };
  }

  private certEntry(runId: string): 'human' | 'stored_only' | null {
    const trigger = this.runTriggers.get(runId);
    if (trigger === 'local' || trigger === 'remote') return 'human';
    // unlock은 저장된 비밀 입력만 한다. 사람 비밀 창은 열지 않는다(ADR-068 결정 6)
    return trigger === 'unlock' ? 'stored_only' : null;
  }

  private fillTriggerAllowed(req: FillRequest): boolean {
    const trigger = this.runTriggers.get(req.runId);
    return trigger === 'local' || trigger === 'unlock' || (trigger === 'remote' && req.startGate === true);
  }

  async fill(req: FillRequest): Promise<{ ok: boolean; reason?: FillReason }> {
    const t = this.relay.exposedTarget(req.targetId);
    if (!t) return { ok: false, reason: 'not_found' };
    if (!this.fillTriggerAllowed(req)) return { ok: false, reason: 'denied' };
    if (!isTypistKind(req.secret?.kind)) {
      this.log.event('vault.typist_kind_refused', { kind: String(req.secret?.kind).slice(0, 20) });
      return { ok: false, reason: 'denied' };
    }
    if (!req.slot || req.slot.secretKind !== req.secret?.kind) return { ok: false, reason: 'not_secret_slot' };
    const used = slotKey(req.runId, req.secret.kind);
    if (this.usedSlots.has(used)) return { ok: false, reason: 'denied' };
    if (t.win || this.opening.has(t.targetId)) return { ok: false, reason: 'denied' };
    this.opening.add(t.targetId);
    try {
      return await this.fillOpening(t, req, used);
    } finally {
      this.opening.delete(t.targetId);
    }
  }

  private async fillOpening(t: TargetState, req: FillRequest, used: string): Promise<{ ok: boolean; reason?: FillReason }> {
    const blocker = await this.openBlocker();
    if (blocker) return this.refuse(blocker);
    const el = await this.resolve(t, req.frame, req.element).catch(() => null);
    if (!el) return { ok: false, reason: 'not_found' };
    const hosts = this.policy.secretHosts[req.secret.kind] ?? [];
    if (!hostAllowed(hostOf(el.frameUrl), hosts)) return { ok: false, reason: 'origin_not_allowed' };
    const p0 = await this.probe(t, el.objectId);
    if (!p0 || p0.type !== 'password') return { ok: false, reason: 'not_secret_slot' };
    if (!p0.active && !p0.readOnly) return { ok: false, reason: 'denied' };
    let secret = this.secrets.take(req.runId, req.secret.kind, req.secret.scope);
    const oneShot = !!secret;
    if (!secret && this.opts.stored) {
      const r = await this.opts.stored(req.secret.kind, req.secret.scope);
      if (r.ok) secret = r.bytes;
      else if (r.reason === 'vault_locked' || r.reason === 'credential_suspect') return { ok: false, reason: r.reason };
    }
    if (!secret) {
      this.emit(['control'], 'secret.needed', { runId: req.runId, targetId: t.targetId, kind: req.secret.kind, scope: req.secret.scope });
      return { ok: false, reason: 'secret_missing' };
    }
    this.usedSlots.add(used);

    const text = new TextDecoder().decode(secret);
    secret.fill(0);
    this.relay.openWindow(t, 'typist', el.frameId, el.backendNodeId);
    this.relay.addKnownSecret(t.targetId, knownValuePrefixVariants(text));
    let ok = true;
    let reason: FillReason | undefined;
    const keyEvents = this.policy.typistInput === 'keyEvents';
    if (p0.readOnly) {
      try {
        ok = (await this.typeByKeypad(t, el.objectId, text)).ok;
        if (!ok) reason = 'blocked_by_module';
      } finally {
        this.relay.addKnownSecret(t.targetId, knownValueVariants(text));
        this.relay.deactivateWindow(t);
      }
      this.afterFill(req, text, ok, oneShot);
      return ok ? { ok } : { ok, reason };
    }
    try {
      if (!keyEvents) await this.relay.send('Input.setIgnoreInputEvents', { ignore: true }, t.vaultSession);
      for (const ch of text) {
        const p = await this.probe(t, el.objectId);
        if (!p || !p.active || p.type !== 'password' || !p.connected) {
          ok = false;
          reason = 'denied';
          break;
        }
        if (keyEvents) {
          await this.relay.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch }, t.vaultSession);
          await this.relay.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }, t.vaultSession);
        } else {
          await this.relay.send('Input.insertText', { text: ch }, t.vaultSession);
        }
        if (this.policy.keyDelayMs > 0) await sleep(this.policy.keyDelayMs);
      }
      if (ok) {
        const p = await this.probe(t, el.objectId);
        if (!p || p.len !== [...text].length) {
          ok = false;
          reason = 'blocked_by_module';
        }
      }
    } finally {
      if (!keyEvents) await this.relay.send('Input.setIgnoreInputEvents', { ignore: false }, t.vaultSession).catch(() => {});
      this.relay.addKnownSecret(t.targetId, knownValueVariants(text));
      this.relay.deactivateWindow(t);
    }
    this.afterFill(req, text, ok, oneShot);
    return ok ? { ok } : { ok, reason };
  }

  private afterFill(req: FillRequest, text: string, ok: boolean, oneShot: boolean): void {
    this.log.event('secret.used', { kind: req.secret.kind, viaTypist: true, ok });
    if (ok && oneShot && isBankKind(req.secret.kind) && isSlotScope(req.secret.kind, req.secret.scope)) this.opts.bankHeld?.(req.runId, req.secret.kind, req.secret.scope, new TextEncoder().encode(text));
    this.selfScan(text);
  }

  /** 칸을 읽지 못한 까닭(CDP 오류 첫 줄). 값은 담기지 않는다 */
  private async probeOrWhy(t: TargetState, objectId: string): Promise<Probe | string> {
    try {
      const r = await this.relay.send<{ result: { value?: Probe }; exceptionDetails?: unknown }>('Runtime.callFunctionOn', { objectId, functionDeclaration: PROBE_FN, returnByValue: true }, t.vaultSession);
      return r.exceptionDetails || !r.result.value ? 'exception' : r.result.value;
    } catch (e) {
      return String((e as Error)?.message ?? e).split('\n')[0]!.slice(0, 80);
    }
  }

  /**
   * 은행 비밀번호 칸은 은행 화면 키패드로만 넣는다. 보안 프로그램 없이 은행이 받는 길이 키패드뿐이고, 일반 칸으로 열려 있으면
   * 키 입력 암호화가 글자를 먹어 반쯤 찬 칸이 된다(2026-12-22 앱 안 브라우저: 읽기 전용이 아닌 칸에 넣은 네 글자가 덜 들어갔다).
   * 키패드가 늦게 붙는 화면을 BANK_KEYPAD_WAIT_MS까지 기다리고, 끝내 키패드 칸이 아니면 까닭을 남기고 false를 준다.
   */
  private async keypadField(t: TargetState, objectId: string): Promise<boolean> {
    let last: Probe | string;
    for (const end = Date.now() + BANK_KEYPAD_WAIT_MS; ; ) {
      last = await this.probeOrWhy(t, objectId);
      if (typeof last !== 'string' && ((await this.nppfsKeypad(t, objectId))?.on ?? last.readOnly)) return true;
      if (typeof last === 'string' || Date.now() >= end) break;
      await sleep(KEYPAD_WAIT_MS);
    }
    this.log.event('vault.type_failed', typeof last === 'string' ? { step: 'field_lost', why: last } : { step: 'not_keypad', type: last.type.slice(0, 20), connected: last.connected, readOnly: last.readOnly });
    return false;
  }

  /**
   * nProtect 키패드(칸에 nppfs-keypad-uuid)의 상태. nProtect 칸이 아니거나 화면 스크립트에서 못 읽으면 null이다.
   * 읽기 전용인지로 판단하지 않는다: 키패드가 숨을 때(다른 칸에 초점이 가거나 [확인]을 누름) nProtect가 readonly를 떼지만 키패드 칸인 것은 그대로다(nppfs 1.13.0 hide, isUseYn).
   */
  private async nppfsKeypad(t: TargetState, objectId: string): Promise<{ on: boolean; enter: string } | null> {
    const u = await this.relay.send<{ result: { value?: unknown } }>('Runtime.callFunctionOn', { objectId, functionDeclaration: 'function(){return this.getAttribute("nppfs-keypad-uuid")}', returnByValue: true }, t.vaultSession).catch(() => null);
    const uuid = u?.result.value;
    if (typeof uuid !== 'string' || !uuid) return null;
    const r = await this.relay
      .send<{ result: { value?: { on: boolean; enter: string } | null } }>('Runtime.evaluate', { expression: `(() => { const l = window.npVCtrl && Array.isArray(npVCtrl.keypadObject) ? npVCtrl.keypadObject : []; const o = l.find((x) => x && x._element && x._element.getAttribute && x._element.getAttribute('nppfs-keypad-uuid') === ${JSON.stringify(uuid)}); return o && o._keypadinfo && typeof o.isUseYn === 'function' ? { on: o.isUseYn() === true, enter: String(o._keypadinfo.enter) } : null; })()`, returnByValue: true }, t.vaultSession)
      .catch(() => null);
    return r?.result.value ?? null;
  }

  private async typeInto(t: TargetState, objectId: string, text: string, keypadOnly = false): Promise<{ ok: boolean }> {
    const failed = (step: string, extra: Record<string, unknown> = {}): { ok: false } => {
      this.log.event('vault.type_failed', { step, ...extra });
      return { ok: false };
    };
    const p0 = await this.probeOrWhy(t, objectId);
    if (typeof p0 === 'string') return failed('no_field', { why: p0 });
    if (keypadOnly) return (await this.keypadField(t, objectId)) ? this.typeByKeypad(t, objectId, text) : { ok: false };
    if (p0.readOnly) return this.typeByKeypad(t, objectId, text);
    if (p0.type !== 'password' || !p0.connected) return failed('not_password', { type: p0.type.slice(0, 20), connected: p0.connected });
    const keyEvents = this.policy.typistInput === 'keyEvents';
    try {
      if (!keyEvents) await this.relay.send('Input.setIgnoreInputEvents', { ignore: true }, t.vaultSession);
      await this.relay.send('Runtime.callFunctionOn', { objectId, functionDeclaration: 'function(){this.focus();this.value=""}' }, t.vaultSession);
      for (const ch of text) {
        const p = await this.probeOrWhy(t, objectId);
        if (typeof p === 'string') return failed('field_lost', { why: p });
        if (p.type !== 'password' || !p.connected) return failed('field_changed', { type: p.type.slice(0, 20), connected: p.connected });
        if (keyEvents) {
          await this.relay.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch }, t.vaultSession);
          await this.relay.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }, t.vaultSession);
        } else {
          await this.relay.send('Input.insertText', { text: ch }, t.vaultSession);
        }
        if (this.policy.keyDelayMs > 0) await sleep(this.policy.keyDelayMs);
      }
      const p = await this.probeOrWhy(t, objectId);
      if (typeof p === 'string') return failed('field_lost', { why: p });
      return p.len === [...text].length ? { ok: true } : failed('length', { short: p.len < [...text].length });
    } catch (e) {
      return failed('error', { why: String((e as Error)?.message ?? e).split('\n')[0]!.slice(0, 80) });
    } finally {
      if (!keyEvents) await this.relay.send('Input.setIgnoreInputEvents', { ignore: false }, t.vaultSession).catch(() => {});
    }
  }

  private async keypadKeys(t: TargetState, objectId: string): Promise<KeypadKey[]> {
    const r = await this.relay.send<{ result: { value?: KeypadKey[] } }>('Runtime.callFunctionOn', { objectId, functionDeclaration: KEYPAD_KEYS_FN, returnByValue: true }, t.vaultSession);
    const named = Array.isArray(r.result.value) ? r.result.value : [];
    return named.length || !this.opts.readKeypadImage ? named : this.imageKeypadKeys(t, objectId, this.opts.readKeypadImage);
  }

  /**
   * 그림 키패드: 읽을 때마다 찍고, 찍은 그림(화소 해시)과 자리가 지난번과 같을 때만 지난 단추를 쓴다.
   * 같은 주소로 새로 섞은 판이 와도(새로 고침, 다시 시도, 다음 실행) 화소가 달라 다시 읽는다. 0~9를 다 못 읽으면 [] → 입력하지 않는다
   */
  private async imageKeypadKeys(t: TargetState, objectId: string, read: (png: Uint8Array) => Promise<KeypadWord[] | null>): Promise<KeypadKey[]> {
    const r = await this.relay.send<{ result: { value?: KeypadImage | null } }>('Runtime.callFunctionOn', { objectId, functionDeclaration: KEYPAD_IMAGE_FN, returnByValue: true }, t.vaultSession);
    const img = r.result.value;
    if (!img) return [];
    const shot = await this.relay.send<{ data: string }>('Page.captureScreenshot', { format: 'png', clip: { x: img.px, y: img.py, width: img.w, height: img.h, scale: KEYPAD_SHOT_SCALE } }, t.vaultSession);
    const png = Buffer.from(shot.data, 'base64');
    const seen = `${createHash('sha256').update(png).digest('hex')}@${img.sig}`;
    const last = this.imageKeypads.get(t);
    if (last?.seen === seen) return last.keys;
    const words = await read(png).catch(() => null);
    const keys = imageKeys(words ?? [], img);
    this.log.event('vault.keypad_image_read', { words: words?.length ?? -1, keys: keys.length });
    this.imageKeypads.set(t, { seen, keys });
    return keys;
  }

  /** 단추 이름과 자리가 KEYPAD_SETTLE_MS 사이 두 번 같게 읽힐 때까지 읽는다 */
  private async lengthAfterTap(t: TargetState, objectId: string, before: number): Promise<number> {
    let len = -1;
    for (let i = 0; i < KEYPAD_WAIT_TRIES; i++) {
      len = (await this.probe(t, objectId))?.len ?? -1;
      if (len !== before) break;
      await sleep(KEYPAD_WAIT_MS);
    }
    return len;
  }

  private async settledKeys(t: TargetState, objectId: string): Promise<KeypadKey[]> {
    let keys = await this.keypadKeys(t, objectId);
    for (let i = 0; i < KEYPAD_WAIT_TRIES; i++) {
      await sleep(KEYPAD_SETTLE_MS);
      const again = await this.keypadKeys(t, objectId);
      if (placeSig(again) === placeSig(keys)) return again;
      keys = again;
    }
    return keys;
  }

  private async tap(t: TargetState, at: { x: number; y: number }): Promise<void> {
    await this.relay.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y }, t.vaultSession);
    for (const type of ['mousePressed', 'mouseReleased'] as const) await this.relay.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 }, t.vaultSession);
    if (this.policy.keyDelayMs > 0) await sleep(this.policy.keyDelayMs);
  }

  /**
   * nProtect 키패드(칸에 nppfs-keypad-uuid)의 [확인]은 화면 설정(enter)에 따라 키패드만 닫거나(hide, hideall) 칸의 양식을 바로 보낸다.
   * 보내는 설정이면 은행이 금고가 [조회]를 누르기 전에 값을 받으므로 누르지 않고 키패드를 열어 둔다. 설정을 못 읽어도 누르지 않는다.
   * nProtect가 아닌 키패드는 그대로 [확인]으로 닫는다(우리 기업 빠른조회는 hide, 2026-12-22 화면 실행 값에서 읽음).
   */
  private async doneOnlyHides(t: TargetState, objectId: string): Promise<boolean> {
    const u = await this.relay.send<{ result: { value?: unknown } }>('Runtime.callFunctionOn', { objectId, functionDeclaration: 'function(){return this.getAttribute("nppfs-keypad-uuid")}', returnByValue: true }, t.vaultSession);
    const uuid = u.result.value;
    if (typeof uuid !== 'string' || !uuid) return true;
    const enter = (await this.nppfsKeypad(t, objectId))?.enter;
    const hides = enter === 'hide' || enter === 'hideall';
    if (!hides) this.log.event('vault.keypad_done_skipped', { enter: typeof enter === 'string' ? (enter.startsWith('function') ? 'function' : enter.slice(0, 12)) : 'unknown' });
    return hides;
  }

  private async fieldSpot(t: TargetState, objectId: string): Promise<FieldSpot | null> {
    const r = await this.relay.send<{ result: { value?: FieldSpot } }>('Runtime.callFunctionOn', { objectId, functionDeclaration: FIELD_SPOT_FN, returnByValue: true }, t.vaultSession);
    return r.result.value ?? null;
  }

  /**
   * 칸이 멈추고 누르면 칸이 받을 때까지 기다린 자리. 우리 기업 빠른조회 창은 뜬 뒤 0.2초쯤 미끄러져 올라오며 칸을 50px 가까이 옮긴다(2026-12-22 실화면):
   * 기억한 값은 창이 뜨자마자 넣으므로, 그동안 잰 자리를 누르면 칸 밖이 눌려 키패드가 열리지 않는다.
   */
  private async stillSpot(t: TargetState, objectId: string): Promise<FieldSpot | null> {
    let at = await this.fieldSpot(t, objectId);
    for (let i = 0; i < KEYPAD_WAIT_TRIES; i++) {
      await sleep(KEYPAD_WAIT_MS);
      const again = await this.fieldSpot(t, objectId);
      const still = !!at && !!again && again.w > 0 && again.hit && again.x === at.x && again.y === at.y;
      at = again;
      if (still) break;
    }
    return at;
  }

  private async keypadShown(t: TargetState, objectId: string): Promise<boolean> {
    const r = await this.relay.send<{ result: { value?: boolean } }>('Runtime.callFunctionOn', { objectId, functionDeclaration: KEYPAD_SHOWN_FN, returnByValue: true }, t.vaultSession);
    return r.result.value === true;
  }

  /**
   * 닫힌 키패드를 칸을 눌러 연다. 키패드는 칸이 초점을 새로 받을 때 열리므로, 이미 초점이 있으면 먼저 뗀다.
   * 키패드가 안 떠 있을 때만 다시 누르고, 다른 층이 칸을 덮고 있으면 걷힐 때까지 누르지 않는다. 키패드가 떠 있는데 단추를 못 읽으면 누르지 않고 false다.
   */
  private async openKeypad(t: TargetState, objectId: string): Promise<boolean> {
    let taps = 0;
    let at: FieldSpot | null = null;
    const done = (opened: boolean, shown = opened): boolean => {
      this.log.event('vault.keypad_open', { opened, shown, taps, ...(at ? { field: `${at.w}x${at.h}`, hit: at.hit, ...at.page } : { field: 'none' }) });
      return opened;
    };
    for (let round = 0; round < KEYPAD_OPEN_ROUNDS; round++) {
      at = await this.stillSpot(t, objectId);
      if (!at?.hit) continue;
      await this.relay.send('Runtime.callFunctionOn', { objectId, functionDeclaration: 'function(){this.blur()}' }, t.vaultSession);
      await this.tap(t, at);
      taps++;
      for (let i = 0; i < KEYPAD_WAIT_TRIES; i++) {
        await sleep(KEYPAD_WAIT_MS);
        if ((await this.keypadKeys(t, objectId)).length) return done(true);
      }
      if (await this.keypadShown(t, objectId)) return done(false, true);
    }
    return done(false);
  }

  /**
   * 넣는 동안 페이지가 초점을 가진 것으로 둔다: 앱 창이 숨었거나(잠긴 채 하루 한 번 받기) 초점이 다른 곳에 있으면, 누름이 늦어지고 칸의 focus 이벤트가 안 나와 키패드가 안 열린다.
   */
  private async typeByKeypad(t: TargetState, objectId: string, text: string): Promise<{ ok: boolean }> {
    const focus = (enabled: boolean) => this.relay.send('Emulation.setFocusEmulationEnabled', { enabled }, t.vaultSession);
    try {
      await focus(true);
      return await this.tapKeypad(t, objectId, text);
    } catch (e) {
      this.log.event('vault.keypad_failed', { step: 'error', keys: 0, why: String((e as Error)?.message ?? e).split('\n')[0]!.slice(0, 80) });
      return { ok: false };
    } finally {
      await focus(false).catch(() => {});
    }
  }

  private async tapKeypad(t: TargetState, objectId: string, text: string): Promise<{ ok: boolean }> {
    const failed = (step: string, keys: readonly KeypadKey[] = []): { ok: false } => {
      this.log.event('vault.keypad_failed', { step, keys: keys.length });
      return { ok: false };
    };
    let typed = (await this.probe(t, objectId))?.len ?? 0;
    for (const ch of text) {
      let keys = await this.settledKeys(t, objectId);
      if (!keys.length) {
        if (!(await this.openKeypad(t, objectId))) return failed('keypad_closed');
        keys = await this.settledKeys(t, objectId);
      }
      let k = findKey(keys, ch);
      const tried = new Set<string>();
      while (!k) {
        const layer = layerKeys(keys).find((x) => !tried.has(x.label));
        if (!layer) return failed('no_key', keys);
        tried.add(layer.label);
        const before = layoutSig(keys);
        await this.tap(t, layer);
        for (let i = 0; i < KEYPAD_WAIT_TRIES; i++) {
          await sleep(KEYPAD_WAIT_MS);
          keys = await this.keypadKeys(t, objectId);
          if (layoutSig(keys) !== before) break;
        }
        keys = await this.settledKeys(t, objectId);
        k = findKey(keys, ch);
      }
      await this.tap(t, k);
      const len = await this.lengthAfterTap(t, objectId, typed);
      const enteredExactlyOneChar = len === typed + 1;
      if (!enteredExactlyOneChar) return failed(len === typed ? 'tap_ignored' : 'tap_miscount', keys);
      typed = len;
    }
    const p = await this.probe(t, objectId);
    const close = findClose(await this.keypadKeys(t, objectId));
    if (close && (await this.doneOnlyHides(t, objectId))) await this.tap(t, close);
    return p && p.len === [...text].length ? { ok: true } : failed('length');
  }

  private selfScan(text: string): void {
    const roots = this.opts.selfScan?.roots;
    if (!roots?.length || text.length < KNOWN_VALUE_MIN_LEN) return;
    const scan = (async () => {
      let files = 0;
      let findings = 0;
      for (const root of roots) {
        const r = await scanDir(root, [text]);
        files += r.files;
        findings += r.findings.length;
      }
      return { files, findings };
    })().catch(() => null);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((r) => {
      timer = setTimeout(() => r('timeout'), SELF_SCAN_TIMEOUT_MS);
      timer.unref();
    });
    this.selfScanDone = Promise.race([scan, timeout]).then((r) => {
      clearTimeout(timer);
      if (r === 'timeout' || r === null) {
        this.log.event('vault.leak_scan_skipped');
        return;
      }
      this.log.event('vault.leak_scan', r);
      if (r.findings > 0) this.emit(['engine', 'control'], 'secret_window.leak_suspected', { hits: r.findings });
    });
  }

  /**
   * 사람 비밀 칸(인증서 창 비밀번호). secret을 주면 은행 비밀번호 칸이다(ADR-095 결정 5): 그 종류·범위의 기억값을 넣고, 없으면 앱 입력 창으로 묻는다.
   * 범위의 프로필은 이 실행의 프로필이어야 한다.
   */
  async openForHuman(req: { runId: string; targetId: string; frame: string; element: string; secret?: { kind: string; scope: string } }): Promise<{ ok: boolean; auto?: boolean; reason?: 'secret_window_refused' | 'origin_not_allowed' | 'not_found' | 'denied' }> {
    const t = this.relay.exposedTarget(req.targetId);
    if (!t || t.win?.phase === 'active' || this.opening.has(t.targetId)) return { ok: false, reason: 'not_found' };
    const entry = this.certEntry(req.runId);
    if (!entry) return { ok: false, reason: 'denied' };
    const runScope = this.opts.certMemory?.scopeOf(req.runId);
    let bank: { kind: BankKind; scope: SlotScope } | null = null;
    if (req.secret !== undefined) {
      const { kind, scope } = req.secret;
      if (!isBankKind(kind) || kind === 'bank_owner_birth' || !isSlotScope(kind, scope) || (runScope !== undefined && profileOf(scope) !== runScope)) return { ok: false, reason: 'denied' };
      bank = { kind, scope };
    }
    const kind: SecretKind = bank?.kind ?? 'cert_password';
    this.opening.add(t.targetId);
    try {
      const blocker = await this.openBlocker();
      if (blocker) return this.refuse(blocker);
      const el = await this.resolve(t, req.frame, req.element).catch(() => null);
      if (!el) return { ok: false, reason: 'not_found' };
      const hosts = bank ? (this.policy.secretHosts[bank.kind] ?? []) : Object.values(this.policy.secretHosts).flat();
      if (!hostAllowed(hostOf(el.frameUrl), hosts)) return { ok: false, reason: 'origin_not_allowed' };
      const mem = this.opts.certMemory;
      const scope: SlotScope | undefined = bank?.scope ?? runScope;
      const read = bank ? this.opts.stored && ((s: string) => this.opts.stored!(bank.kind, s)) : mem && ((s: string) => mem.read(s));
      if (read && scope) {
        const r = await read(scope).catch(() => null);
        if (r?.ok) {
          const text = new TextDecoder().decode(r.bytes);
          r.bytes.fill(0);
          this.relay.openWindow(t, 'typist', el.frameId, el.backendNodeId);
          this.relay.addKnownSecret(t.targetId, knownValuePrefixVariants(text));
          let typed = await this.typeInto(t, el.objectId, text, !!bank);
          // 인증서 창이 막 뜬 직후에는 칸이 다시 그려지며 글자가 빠질 수 있다(실화면 2026-11-24). 잠깐 뒤 한 번 더 넣는다.
          if (!typed.ok) {
            await sleep(RETYPE_AFTER_MS);
            typed = await this.typeInto(t, el.objectId, text, !!bank);
          }
          this.relay.addKnownSecret(t.targetId, knownValueVariants(text));
          this.log.event('secret.used', { kind, viaTypist: true, ok: typed.ok, remembered: true });
          this.selfScan(text);
          // 실패했을 때는 창을 닫았다고 알리지 않는다: 엔진이 그 알림을 "입력 끝"으로 읽고, 아래에서 사람에게 묻는 동안 확인을 눌러 버린다(실화면 2026-11-24, 서명 없이 in_doubt).
          if (typed.ok || entry === 'stored_only') {
            this.relay.deactivateWindow(t);
            return typed.ok ? { ok: true, auto: true } : { ok: false, reason: 'denied' };
          }
        }
      }
      if (entry === 'stored_only') return { ok: false, reason: 'denied' };
      if (this.opts.askApp?.()) {
        const askScope = scope ?? 'business';
        this.relay.openWindow(t, 'human', el.frameId, el.backendNodeId);
        this.appAsk.set(t.targetId, { runId: req.runId, kind, scope: askScope, objectId: el.objectId });
        this.emit(['control'], 'secret.needed', { runId: req.runId, targetId: t.targetId, kind, scope: askScope });
        this.log.event('vault.secret_asked_app', { kind });
        return { ok: true };
      }
      if (bank) return { ok: false, reason: 'secret_window_refused' };
      this.relay.openWindow(t, 'human', el.frameId, el.backendNodeId);
      const watch: HumanWatch = {
        objectId: el.objectId,
        runId: req.runId,
        timer: setInterval(() => void this.tickHuman(t), 250),
        ...(scope ? { scope } : {}),
      };
      this.human.set(t.targetId, watch);
      return { ok: true };
    } finally {
      this.opening.delete(t.targetId);
    }
  }

  private async noteHumanValue(targetId: string): Promise<void> {
    const w = this.human.get(targetId);
    const t = this.relay.targets.get(targetId);
    if (!w || !t) return;
    try {
      const r = await this.relay.send<{ result: { value?: string } }>('Runtime.callFunctionOn', { objectId: w.objectId, functionDeclaration: 'function(){return typeof this.value==="string"?this.value:""}', returnByValue: true }, t.vaultSession);
      if (typeof r.result.value === 'string' && r.result.value) this.relay.addKnownSecret(targetId, knownValuePrefixVariants(r.result.value));
    } catch {
      // 노드가 사라졌으면 tick이 창을 닫는다
    }
  }

  private async tickHuman(t: TargetState): Promise<void> {
    const w = this.human.get(t.targetId);
    if (!w) return;
    if (t.win?.phase !== 'active') {
      this.stopHuman(t.targetId);
      return;
    }
    const p = await this.probe(t, w.objectId);
    if (!p || !p.connected) return this.closeHuman(t);
    if (p.len > 0) await this.noteHumanValue(t.targetId);
    if (p.active || p.len === 0) {
      w.idleSince = undefined;
      return;
    }
    const now = this.opts.now?.() ?? Date.now();
    if (w.idleSince === undefined || w.lastLen !== p.len) {
      w.idleSince = now;
      w.lastLen = p.len;
      return;
    }
    if (now - w.idleSince >= HUMAN_SETTLE_MS) await this.closeHuman(t);
  }

  private stopHuman(targetId: string): void {
    const ask = this.appAsk.get(targetId);
    this.appAsk.delete(targetId);
    ask?.done?.('failed');
    if (ask) this.emit(['control'], 'secret.ask_closed', { runId: ask.runId, kind: ask.kind });
    const w = this.human.get(targetId);
    if (w) clearInterval(w.timer);
    this.human.delete(targetId);
  }

  private async closeHuman(t: TargetState): Promise<void> {
    const w = this.human.get(t.targetId);
    this.stopHuman(t.targetId);
    const kind = t.win?.kind ?? 'human';
    let empty = false;
    if (w) {
      try {
        const r = await this.relay.send<{ result: { value?: string } }>('Runtime.callFunctionOn', { objectId: w.objectId, functionDeclaration: 'function(){return typeof this.value==="string"?this.value:""}', returnByValue: true }, t.vaultSession);
        empty = !r.result.value;
        if (r.result.value) {
          this.relay.addKnownSecret(t.targetId, knownValueVariants(r.result.value));
          this.selfScan(r.result.value);
          if (this.opts.certMemory && w.scope) this.opts.certMemory.hold(w.runId, w.scope, new TextEncoder().encode(r.result.value));
        }
      } catch {
        // 노드가 이미 분리됨
      }
    }
    this.relay.deactivateWindow(t);
    this.log.event(w ? 'secret.used' : 'secret.window_closed', { kind, viaTypist: false });
    if (empty) await this.scrubTainted(t);
  }

  async appProvided(bind: { runId: string; kind: string; scope: string }): Promise<void> {
    const entry = [...this.appAsk].find(([, a]) => a.runId === bind.runId && a.kind === bind.kind && a.scope === bind.scope);
    if (!entry) return;
    const [targetId, ask] = entry;
    this.appAsk.delete(targetId);
    const bytes = this.secrets.take(bind.runId, ask.kind, bind.scope);
    const t = this.relay.targets.get(targetId);
    if (!bytes) return ask.done?.('failed');
    const text = new TextDecoder().decode(bytes);
    bytes.fill(0);
    if (ask.got) {
      this.selfScan(text);
      return ask.got(text);
    }
    if (!t || t.win?.phase !== 'active') {
      this.log.event('vault.secret_app_late', { kind: ask.kind });
      return ask.done?.('failed');
    }
    this.relay.addKnownSecret(t.targetId, knownValuePrefixVariants(text));
    const typed = await this.typeInto(t, ask.objectId, text, isBankKind(ask.kind));
    this.relay.addKnownSecret(t.targetId, knownValueVariants(text));
    if (typed.ok) {
      if (isBankKind(ask.kind) && isSlotScope(ask.kind, ask.scope)) this.opts.bankHeld?.(bind.runId, ask.kind, ask.scope, new TextEncoder().encode(text));
      else if (ask.kind === 'cert_password') this.opts.certMemory?.hold(bind.runId, ask.scope, new TextEncoder().encode(text));
    }
    this.relay.deactivateWindow(t);
    this.log.event('secret.used', { kind: ask.kind, viaTypist: true, ok: typed.ok, fromApp: true });
    this.selfScan(text);
    ask.done?.(typed.ok ? 'typed' : 'failed');
  }

  /** 사장님이 앱 입력 창을 닫았다(취소, 닫기, Esc, 바깥 누르기). 기다리던 은행 비밀번호 물음을 바로 끝낸다. 인증서 창은 닫힘이 "입력 끝"으로 읽히므로 여기서 닫지 않는다 */
  appCancelled(bind: { runId: string; kind: string; scope: string }): { ok: boolean } {
    const entry = [...this.appAsk].find(([, a]) => a.done && a.runId === bind.runId && a.kind === bind.kind && a.scope === bind.scope);
    if (!entry) return { ok: false };
    const [targetId, ask] = entry;
    this.appAsk.delete(targetId);
    const t = this.relay.targets.get(targetId);
    if (t) this.relay.deactivateWindow(t);
    this.log.event('vault.secret_app_cancelled', { kind: ask.kind });
    ask.done?.('cancelled');
    return { ok: true };
  }

  /**
   * 은행 비밀번호 칸(ADR-095 결정 3·5). 금고 고정 스크립트(BankQuickReader, BankRegistrar)가 부른다. kind를 비우면 계좌 비밀번호다.
   * 기억값이 있으면 넣고, 없으면 사람이 연 실행에서만 앱 입력 창으로 물어 넣는다. 잠금 풀기 실행은 기억값만 쓴다.
   */
  async bankSecret(req: { runId: string; targetId: string; selector: string; kind?: BankKind; scope: SlotScope; waitMs: number; storedOnly?: boolean }): Promise<{ ok: true; fresh: boolean } | { ok: false; reason: 'needs_user' | 'locked' | 'typing_failed' | 'no_answer' | 'cancelled' | 'denied' | 'not_found' }> {
    const kind: BankKind = req.kind ?? 'bank_account_password';
    const t = this.relay.exposedTarget(req.targetId);
    if (!t || t.win || this.opening.has(t.targetId)) return { ok: false, reason: 'not_found' };
    const entry = this.bankEntry(req.runId, kind, req.scope);
    if (!entry || kind === 'bank_owner_birth') return { ok: false, reason: 'denied' };
    let asked: Promise<AskEnd>;
    this.opening.add(t.targetId);
    try {
      const blocker = await this.openBlocker();
      if (blocker) {
        this.refuse(blocker);
        return { ok: false, reason: 'denied' };
      }
      const el = await this.resolve(t, 'main', req.selector).catch(() => null);
      if (!el) return { ok: false, reason: 'not_found' };
      if (!hostAllowed(hostOf(el.frameUrl), this.policy.secretHosts[kind] ?? [])) return { ok: false, reason: 'denied' };
      if (!(await this.keypadField(t, el.objectId))) return { ok: false, reason: 'typing_failed' };
      const r = await this.bankStored(req.runId, kind, req.scope);
      if (r?.ok) {
        const text = new TextDecoder().decode(r.bytes);
        r.bytes.fill(0);
        this.relay.openWindow(t, 'typist', el.frameId, el.backendNodeId);
        this.relay.addKnownSecret(t.targetId, knownValuePrefixVariants(text));
        let typed = { ok: false };
        try {
          typed = await this.typeInto(t, el.objectId, text, true);
        } finally {
          this.relay.addKnownSecret(t.targetId, knownValueVariants(text));
          this.relay.deactivateWindow(t);
        }
        this.log.event('secret.used', { kind, viaTypist: true, ok: typed.ok, remembered: true });
        this.selfScan(text);
        return typed.ok ? { ok: true, fresh: false } : { ok: false, reason: 'typing_failed' };
      }
      if (r && !r.ok && r.reason === 'vault_locked') return { ok: false, reason: 'locked' };
      if (entry === 'stored_only' || req.storedOnly || !this.opts.askApp?.()) return { ok: false, reason: 'needs_user' };
      this.relay.openWindow(t, 'human', el.frameId, el.backendNodeId);
      asked = new Promise<AskEnd>((resolve) => this.appAsk.set(t.targetId, { runId: req.runId, kind, scope: req.scope, objectId: el.objectId, done: resolve }));
      this.emit(['control'], 'secret.needed', { runId: req.runId, targetId: t.targetId, kind, scope: req.scope });
      this.log.event('vault.secret_asked_app', { kind });
    } finally {
      this.opening.delete(t.targetId);
    }
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<'late'>((r) => {
      timer = setTimeout(() => r('late'), req.waitMs);
    });
    const got = await Promise.race([asked, late]).finally(() => clearTimeout(timer));
    if (got === 'late') {
      this.stopHuman(t.targetId);
      if (t.win) this.relay.deactivateWindow(t);
      return { ok: false, reason: 'no_answer' };
    }
    return got === 'typed' ? { ok: true, fresh: true } : { ok: false, reason: got === 'cancelled' ? 'cancelled' : 'typing_failed' };
  }

  private bankEntry(runId: string, kind: BankKind, scope: SlotScope): ReturnType<SecretOps['certEntry']> {
    const runScope = this.opts.certMemory?.scopeOf(runId);
    if (!isSlotScope(kind, scope) || (runScope !== undefined && profileOf(scope) !== runScope)) return null;
    return this.runTriggers.get(runId) === 'daemon' ? 'stored_only' : this.certEntry(runId);
  }

  private async bankStored(runId: string, kind: BankKind, scope: SlotScope): Promise<StoredRead | null> {
    const r = this.opts.stored ? await this.opts.stored(kind, scope).catch(() => null) : null;
    const lockedDailyRun = this.runTriggers.get(runId) === 'daemon' && r?.ok === false && r.reason === 'vault_locked';
    return lockedDailyRun ? ((await this.opts.storedWhileLocked?.(kind, scope).catch(() => null)) ?? null) : r;
  }

  /**
   * 개인사업자 대표 생년월일 6자리(ADR-095 결정 5). 화면 칸에 바로 넣지 않고 BankQuickReader에 준다: 계좌 비밀번호까지 넣어 엔진이 화면을 못 읽는 동안에만 넣고 보낸 뒤 비운다.
   * 날짜가 아니면 들고 있지 않고 invalid로 답한다.
   */
  async bankBirth(req: { runId: string; targetId: string; scope: SlotScope; waitMs: number; storedOnly: boolean }): Promise<BankBirthResult> {
    const kind = 'bank_owner_birth' as const;
    const t = this.relay.exposedTarget(req.targetId);
    if (!t || t.win || this.appAsk.has(t.targetId)) return { ok: false, reason: 'not_found' };
    const entry = this.bankEntry(req.runId, kind, req.scope);
    if (!entry) return { ok: false, reason: 'denied' };
    const r = await this.bankStored(req.runId, kind, req.scope);
    let birth: string | null = null;
    if (r?.ok) {
      birth = new TextDecoder().decode(r.bytes);
      r.bytes.fill(0);
    } else if (r?.reason === 'vault_locked') return { ok: false, reason: 'locked' };
    else if (entry === 'stored_only' || req.storedOnly || !this.opts.askApp?.()) return { ok: false, reason: 'needs_user' };
    if (birth === null) {
      let timer: NodeJS.Timeout | undefined;
      const got = await new Promise<{ text: string } | AskEnd | 'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), req.waitMs);
        this.appAsk.set(t.targetId, { runId: req.runId, kind, scope: req.scope, objectId: '', done: resolve, got: (text) => resolve({ text }) });
        this.emit(['control'], 'secret.needed', { runId: req.runId, targetId: t.targetId, kind, scope: req.scope });
        this.log.event('vault.secret_asked_app', { kind });
      }).finally(() => clearTimeout(timer));
      if (got === 'late') {
        this.stopHuman(t.targetId);
        return { ok: false, reason: 'no_answer' };
      }
      if (typeof got === 'string') return { ok: false, reason: got === 'cancelled' ? 'cancelled' : 'not_found' };
      if (!isBirth6(got.text)) return { ok: false, reason: 'invalid' };
      birth = got.text;
      this.opts.bankHeld?.(req.runId, kind, req.scope, new TextEncoder().encode(birth));
    }
    this.relay.addKnownSecret(t.targetId, knownValueVariants(birth));
    this.log.event('vault.bank_birth_ready', { remembered: r?.ok === true });
    return { ok: true, birth };
  }

  async userDone(targetId: string): Promise<void> {
    const t = this.relay.exposedTarget(targetId);
    if (t?.win?.phase === 'active' && t.win.kind === 'human') await this.closeHuman(t);
  }

  async requestClose(req: { runId: string; targetId: string }): Promise<{ ok: boolean }> {
    const t = this.relay.exposedTarget(req.targetId);
    if (!t?.win || t.win.phase !== 'active') return { ok: true };
    if (t.win.kind !== 'human') {
      this.log.event('vault.secret_window_close_denied', { target: t.targetId.slice(0, 8), kind: t.win.kind });
      return { ok: false };
    }
    const w = this.human.get(t.targetId);
    const p = w ? await this.probe(t, w.objectId) : null;
    if (w && p && p.active) {
      this.log.event('vault.secret_window_close_denied', { target: t.targetId.slice(0, 8) });
      return { ok: false };
    }
    await this.closeHuman(t);
    return { ok: true };
  }

  async scrubTainted(t: TargetState): Promise<boolean> {
    if (!t.win) return true;
    if (t.win.phase !== 'tainted') return false;
    for (const backendNodeId of t.secretBackendIds) {
      const r = await this.relay.send<{ object: { objectId?: string } }>('DOM.resolveNode', { backendNodeId }, t.vaultSession).catch(() => null);
      const objectId = r?.object?.objectId;
      if (!objectId) continue;
      const left = await this.relay
        .send<{ result: { value?: unknown } }>('Runtime.callFunctionOn', { objectId, functionDeclaration: 'function(){if(typeof this.value!=="string")return 0;this.value="";return this.value.length}', returnByValue: true }, t.vaultSession)
        .catch(() => null);
      if (left?.result.value !== 0) return false;
    }
    if (t.win?.phase !== 'tainted') return false;
    this.relay.endWindow(t, 'scrubbed');
    this.log.event('vault.secret_window_scrubbed', { target: t.targetId.slice(0, 8) });
    return true;
  }

  shutdown(): void {
    for (const id of [...this.human.keys()]) this.stopHuman(id);
    this.appAsk.clear();
    this.secrets.clear();
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

function findFrameUrl(tree: Json, frameId: string): string | undefined {
  const frame = tree.frame as Json;
  if (frame.id === frameId) return String(frame.url) + String(frame.urlFragment ?? '');
  for (const c of (tree.childFrames as Json[]) ?? []) {
    const u = findFrameUrl(c, frameId);
    if (u) return u;
  }
  return undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
