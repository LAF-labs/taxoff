import { CHAT_TEXT_MAX, OPEN_SITES, WEB_BANKS } from '@sax/chat-core';
import { NOTIFY_KEYS, type NotifyPrefs } from '@sax/engine/notify-prefs';
import type { WebFrameMain } from 'electron';
import { PACK_SHELL_METHODS } from './accountant-pack.ts';
import { BANK_SHELL_METHODS } from './bank-ipc.ts';
import { BULK_DATA_MAX, BULK_LIST_MAX, BULK_ROWS_MAX, BULK_TEXT_MAX } from './bulk-issue.ts';
import { BIZ_FIELD_KEYS, BIZ_FIELD_MAX, ONB_ALL_CHOICES, ONB_STEPS, ONB_TASKS } from './onboarding.ts';
import { PANEL_KINDS, TOP_LAYERS } from './native-surfaces.ts';
import { THEMES } from './theme-pref.ts';

import type { ProfileScope } from '@sax/vault';
import type { ReportSyncProgress } from './report-sync.ts';
import type { WebTab } from './web-browser.ts';

export const IPC = {
  call: 'sax',
  event: 'sax:event',
  secretPort: 'vault-secret-port',
  vaultField: 'vault-field',
  docparsePort: 'docparse-port',
} as const;


type Opt = { required?: false };
type Req = { required: true };
type FieldSpec =
  | ({ t: 'string'; max: number; nullable?: boolean } & (Opt | Req))
  | ({ t: 'number' } & (Opt | Req))
  | ({ t: 'boolean' } & (Opt | Req))
  | ({ t: 'enum'; of: readonly string[]; nullable?: boolean } & (Opt | Req))
  | ({ t: 'object'; fields: Readonly<Record<string, FieldSpec>> } & (Opt | Req));
type MethodSpec = Readonly<Record<string, FieldSpec>>;

type Nul<F> = F extends { nullable: true } ? null : never;
type ValueOf<F> = F extends { t: 'string' }
  ? string | Nul<F>
  : F extends { t: 'number' }
    ? number
    : F extends { t: 'boolean' }
      ? boolean
      : F extends { t: 'enum'; of: readonly (infer E)[] }
        ? E | Nul<F>
        : F extends { t: 'object'; fields: infer O }
          ? ParamsOf<O>
          : never;
type RequiredKeys<S> = { [K in keyof S]: S[K] extends { required: true } ? K : never }[keyof S];
type Simplify<T> = { [K in keyof T]: T[K] };
export type ParamsOf<S> = Simplify<{ [K in RequiredKeys<S>]: ValueOf<S[K]> } & { [K in Exclude<keyof S, RequiredKeys<S>>]?: ValueOf<S[K]> }>;

const ID = { t: 'string', max: 128, required: true } as const;
const DROP_DATA_MAX = Math.ceil((15 * 1024 * 1024 * 4) / 3) + 4;
const RECT_FIELDS = { x: { t: 'number', required: true }, y: { t: 'number', required: true }, width: { t: 'number', required: true }, height: { t: 'number', required: true } } as const;
const RECT = { t: 'object', fields: RECT_FIELDS } as const;
const SECRET_SLOT = { t: 'object', fields: { ...RECT_FIELDS, ask: { t: 'string', max: 40 }, focus: { t: 'boolean' }, invalid: { t: 'boolean' }, disabled: { t: 'boolean' }, font: { t: 'number' }, card: { t: 'boolean' }, pad: { t: 'number' } } } as const;
const DOC_FIELDS = {
  docType: { t: 'string', max: 64, nullable: true },
  issuedOn: { t: 'string', max: 32, nullable: true },
} as const;
const ONB_BIZ_MAX = BIZ_FIELD_MAX;
const ONB_ANSWER = {
  step: { t: 'enum', of: ONB_STEPS.filter((x) => x !== 'done'), required: true },
  choice: { t: 'enum', of: ONB_ALL_CHOICES, required: true },
  fields: { t: 'object', fields: Object.fromEntries(BIZ_FIELD_KEYS.map((k) => [k, { t: 'string', max: ONB_BIZ_MAX[k] }])) as Record<(typeof BIZ_FIELD_KEYS)[number], { t: 'string'; max: number }> },
  certId: { t: 'string', max: 64 },
  tasks: { t: 'object', fields: Object.fromEntries(ONB_TASKS.map((x) => [x.id, { t: 'boolean' }])) as Record<string, { t: 'boolean' }> },
} as const;

export const SHELL_METHODS = {
  'shell.bootstrap': {},
  'chat.history': { before: { t: 'number', required: true } },
  'profile.set': { kind: { t: 'enum', of: ['business', 'personal'] satisfies ProfileScope[], required: true } },
  'vatDefault.set': { vat: { t: 'enum', of: ['separate', 'included'], required: true } },
  'theme.set': { theme: { t: 'enum', of: THEMES, required: true } },
  'notify.set': { key: { t: 'enum', of: NOTIFY_KEYS, required: true }, on: { t: 'boolean', required: true } },
  'request.send': { text: { t: 'string', max: CHAT_TEXT_MAX, required: true }, vat: { t: 'enum', of: ['separate', 'included'], nullable: true }, retry: { t: 'boolean' }, counterpartyId: { ...ID, required: false } },
  'doc.request': { doc: { t: 'string', max: 64, required: true } },
  'board.again': { counterpartyId: { t: 'string', max: 128, required: true } },
  'board.againAll': {},
  'board.dismiss': { id: { t: 'string', max: 200, required: true } },
  'board.clear': {},
  'board.read': {},
  'run.redraft': { id: ID },
  'issue.check': { id: ID },
  'draft.update': { id: ID, vat: { t: 'enum', of: ['separate', 'included'] }, amount: { t: 'number' }, amountText: { t: 'string', max: 200 }, item: { t: 'string', max: 200 }, email: { t: 'string', max: 320 }, remark: { t: 'string', max: 300 }, counterpartyId: { t: 'string', max: 128 } },
  'amend.open': { approvalNo: { t: 'string', max: 64, required: true } },
  'amend.update': { id: ID, pick: { t: 'number' }, tick: { t: 'number' }, many: { t: 'boolean' }, set: { t: 'boolean' }, reopen: { t: 'boolean' }, what: { t: 'string', max: 32 }, repick: { t: 'boolean' }, field: { t: 'enum', of: ['issueDate', 'counterpartBizNo', 'item', 'supply', 'tax', 'total'] }, value: { t: 'string', max: 200 } },
  'cert.update': { id: ID, key: { t: 'enum', of: ['purpose', 'submitTo', 'rrnDisclosure'], required: true }, value: { t: 'string', max: 100, required: true } },
  'amend.preview': { id: ID, field: { t: 'enum', of: ['supply', 'tax', 'total'], required: true }, value: { t: 'string', max: 200, required: true } },
  'run.prepare': { id: ID },
  'run.stop': { id: ID },
  'run.resume': { id: ID },
  'run.retryCert': { id: ID },
  'run.resendMail': { id: ID },
  'run.simpleDone': { id: ID },
  'run.simpleRequest': { id: ID, provider: { t: 'string', max: 12, required: true }, name: { t: 'string', max: 20, required: true }, birth: { t: 'string', max: 8, required: true }, phone: { t: 'string', max: 11, required: true }, carrier: { t: 'string', max: 2 } },
  'run.address': { id: ID },
  'run.addressFind': { id: ID, search: { t: 'string', max: 60, required: true } },
  'run.addressPick': { id: ID, road: { t: 'string', max: 100, required: true }, detail: { t: 'string', max: 40, required: true } },
  'run.manualDone': { id: ID },
  'run.showBrowser': { id: ID },
  'browser.toggle': { show: { t: 'boolean', required: true } },
  'browser.input': {
    kind: { t: 'enum', of: ['mouse', 'wheel', 'key', 'text'], required: true },
    type: { t: 'enum', of: ['mousePressed', 'mouseReleased', 'mouseMoved'] },
    x: { t: 'number' },
    y: { t: 'number' },
    button: { t: 'enum', of: ['left', 'right'] },
    clickCount: { t: 'number' },
    dx: { t: 'number' },
    dy: { t: 'number' },
    key: { t: 'string', max: 16 },
    text: { t: 'string', max: 2000 },
    modifiers: { t: 'number' },
  },
  'browser.resize': { width: { t: 'number', required: true } },
  'shell.surface': { layer: { t: 'enum', of: TOP_LAYERS, required: true }, chat: { t: 'boolean', required: true }, slot: RECT, pin: RECT, secret: SECRET_SLOT, panel: { t: 'enum', of: PANEL_KINDS, required: true } },
  'web.state': {},
  'web.open': { site: { t: 'enum', of: OPEN_SITES }, query: { t: 'string', max: 200 } },
  'web.go': { id: ID, input: { t: 'string', max: 2000, required: true } },
  'web.nav': { id: ID, to: { t: 'enum', of: ['back', 'forward', 'reload', 'stop'], required: true } },
  'web.select': { id: ID },
  'web.close': { id: ID },
  'chrome.check': {},
  'chrome.install': {},
  'security.check': {},
  'security.install': {},
  'security.start': {},
  'legal.open': { doc: { t: 'enum', of: ['terms', 'privacy'], required: true } },
  'feedback.capture': {},
  'feedback.send': { note: { t: 'string', max: 4000, required: true }, shot: { t: 'boolean', required: true }, logs: { t: 'boolean', required: true } },
  'certMemory.status': {},
  'certMemory.forget': {},
  'certMemory.save': {},
  'auth.pick': { choice: { t: 'enum', of: ['cert', 'simple'], required: true }, certId: { t: 'string', max: 128 } },
  'secret.answer': { reqId: { t: 'string', max: 40, required: true }, cancel: { t: 'boolean' } },
  'certName.status': {},
  'certName.clear': {},
  'incident.open': { id: ID },
  'incident.close': { id: ID },
  'bulk.read': { data: { t: 'string', max: BULK_DATA_MAX }, text: { t: 'string', max: BULK_TEXT_MAX }, mapping: { t: 'string', max: 4_000 } },
  'bulk.template': {},
  'bulk.keep': { id: { t: 'string', max: 40, required: true }, list: { t: 'string', max: BULK_LIST_MAX } },
  'bulk.issue': { list: { t: 'string', max: 40, required: true }, rows: { t: 'string', max: BULK_ROWS_MAX, required: true }, again: { t: 'boolean' } },
  'docs.list': {},
  'docs.refresh': {},
  'docs.refreshSet': { code: { t: 'string', max: 8, required: true }, on: { t: 'boolean', required: true } },
  'issued.list': {},
  'docs.import': { pick: { t: 'boolean' }, pickId: { t: 'string', max: 128 }, password: { t: 'string', max: 4096 }, file: { t: 'object', fields: { name: { t: 'string', max: 255, required: true }, data: { t: 'string', max: DROP_DATA_MAX, required: true } } } },
  'docs.importCancel': { pickId: { t: 'string', max: 128, required: true } },
  'docs.update': { id: ID, patch: { t: 'object', fields: DOC_FIELDS }, seen: { t: 'object', fields: DOC_FIELDS } },
  'docs.rename': { id: ID, name: { t: 'string', max: 400, required: true }, seen: { t: 'string', max: 400, required: true } },
  'docs.open': { id: ID },
  'docs.preview': { id: ID },
  'docs.reveal': { id: ID },
  'docs.delete': { id: ID },
  'chat.file': { how: { t: 'enum', of: ['open', 'save', 'print'], required: true }, doc: { t: 'string', max: 128 }, report: { t: 'string', max: 200 } },
  'counterparties.list': {},
  'profiles.list': {},
  'counterparty.save': {
    id: { t: 'string', max: 128, nullable: true },
    name: { t: 'string', max: 200, nullable: true },
    bizNo: { t: 'string', max: 40, nullable: true },
    rep: { t: 'string', max: 100, nullable: true },
    email: { t: 'string', max: 320, nullable: true },
    phone: { t: 'string', max: 40, nullable: true },
    item: { t: 'string', max: 200, nullable: true },
    remark: { t: 'string', max: 300, nullable: true },
    certHold: { t: 'string', max: 64, nullable: true },
  },
  'counterparty.setEmail': { id: ID, email: { t: 'string', max: 320, required: true } },
  'counterparty.readCert': {},
  'counterparty.delete': { id: ID },
  'clipboard.copy': { text: { t: 'string', max: 2000, required: true } },
  'update.view': {},
  'update.check': {},
  'update.install': {},
  'account.view': {},
  'account.pass': {},
  'account.wipe': { confirm: { t: 'boolean', required: true } },
  'account.signOut': {},
  'account.deletion': {},
  'account.delete': {},
  'account.phone': {},
  'account.deleteCancel': {},
  'pair.open': {},
  'pair.submit': { code: { t: 'string', max: 6, required: true } },
  'pair.retry': {},
  'pair.cancel': {},
  'lock.view': {},
  'lock.step': { step: { t: 'enum', of: ['start', 'pass'], required: true } },
  'lock.pin': {},
  'lock.pinCreate': {},
  'lock.pinChange': {},
  'lock.pinChangeCancel': {},
  'lock.idleSet': { min: { t: 'number', required: true } },
  'lock.now': {},
  'devices.list': {},
  'devices.unlink': { deviceId: { t: 'string', max: 36, required: true } },
  'devices.px': { deviceId: { t: 'string', max: 36, required: true }, on: { t: 'boolean', required: true } },
  'devices.leave': {},
  'billing.view': {},
  'billing.ask': {},
  'terms.notice': {},
  'chat.usage': {},
  'billing.subscribe': {},
  'billing.cancel': {},
  'billing.refund': {},
  'onboarding.reply': ONB_ANSWER,
  'onboarding.reopen': { item: { t: 'enum', of: ['biz', 'auth', 'customers'], required: true } },
  'onboarding.findBiz': { certId: { t: 'string', max: 64, required: true } },
  'onboarding.findStop': {},
  'profile.edit': { fields: { t: 'object', required: true, fields: ONB_ANSWER.fields.fields }, confirmUnverified: { t: 'boolean' } },
  'profile.readCert': {},
  'bankChat.start': {},
  'bankWeb.connect': { bank: { t: 'enum', of: WEB_BANKS, required: true }, account: { t: 'string', max: 16, required: true }, mistyped: { t: 'string', max: 128 } },
  'bankWeb.register': { bank: { t: 'enum', of: WEB_BANKS, required: true }, account: { t: 'string', max: 16, required: true }, method: { t: 'enum', of: ['idpw'], required: true }, loginId: { t: 'string', max: 40, required: true } },
  ...BANK_SHELL_METHODS,
  ...PACK_SHELL_METHODS,
} as const satisfies Record<string, MethodSpec>;

export const SHELL_METHODS_WHILE_LOCKED: ReadonlySet<string> = new Set<keyof typeof SHELL_METHODS>([
  'shell.bootstrap', 'shell.surface', 'update.view', 'account.view', 'account.pass', 'account.wipe',
  'lock.view', 'lock.step', 'lock.pin', 'lock.pinCreate', 'lock.pinChange', 'lock.pinChangeCancel', 'lock.idleSet', 'lock.now',
]);

export type ShellMethod = keyof typeof SHELL_METHODS;
export type ShellHandlers = { [M in ShellMethod]: (p: ParamsOf<(typeof SHELL_METHODS)[M]>) => unknown };

export const USER_ACTION_METHODS: Readonly<Partial<Record<ShellMethod, number>>> = { 'run.prepare': 2_000, 'issue.check': 3_000, 'docs.import': 3_000, 'docs.open': 3_000, 'docs.reveal': 3_000, 'docs.delete': 3_000, 'chat.file': 3_000, 'docs.refreshSet': 3_000, 'onboarding.reply': 3_000, 'onboarding.reopen': 3_000, 'onboarding.findBiz': 3_000, 'onboarding.findStop': 3_000, 'profile.edit': 3_000, 'profile.readCert': 3_000, 'counterparty.readCert': 3_000, 'counterparty.delete': 3_000, 'account.pass': 3_000, 'account.wipe': 3_000, 'account.signOut': 3_000, 'account.delete': 3_000, 'account.phone': 2_000, 'account.deleteCancel': 3_000, 'pair.open': 3_000, 'pair.submit': 3_000, 'pair.retry': 3_000, 'devices.unlink': 3_000, 'lock.pin': 2_000, 'lock.pinCreate': 2_000, 'lock.now': 3_000, 'lock.pinChange': 2_000, 'lock.idleSet': 3_000, 'update.check': 3_000, 'devices.leave': 3_000, 'devices.px': 3_000, 'billing.subscribe': 3_000, 'billing.cancel': 3_000, 'billing.refund': 3_000, 'run.resume': 3_000, 'run.retryCert': 3_000, 'run.resendMail': 3_000, 'run.simpleDone': 3_000, 'run.simpleRequest': 3_000, 'run.addressPick': 3_000, 'run.manualDone': 3_000, 'incident.open': 3_000, 'bankChat.start': 3_000, 'run.showBrowser': 3_000, 'browser.toggle': 3_000, 'web.open': 3_000, 'web.go': 3_000, 'certName.clear': 3_000, 'certMemory.save': 3_000, 'auth.pick': 3_000, 'secret.answer': 3_000, 'security.install': 3_000, 'chrome.install': 3_000, 'security.start': 3_000, 'legal.open': 3_000, 'feedback.send': 3_000, 'bank.pickStatement': 3_000, 'bank.pickInvoices': 3_000, 'bank.refresh': 3_000, 'bank.reportPdf': 3_000, 'bank.reportFile': 3_000, 'bank.reportSync': 3_000, 'bank.reportStop': 3_000, 'bank.reportCertUse': 3_000, 'pack.reveal': 3_000, 'pack.share': 3_000, 'pack.paperAdd': 3_000, 'pack.paperSave': 3_000, 'pack.paperRemove': 3_000, 'doc.request': 3_000, 'bulk.template': 3_000, 'bulk.issue': 3_000, 'certMemory.forget': 3_000, 'bank.reportSimpleAuth': 3_000, 'update.install': 3_000, 'clipboard.copy': 3_000 };

/** 다른 앱에서 돌아오며 누른 첫 클릭으로는 하지 않는 일(ADR-094): 승인, 발급, 결제, 비밀번호 보내기, 지우기 */
export const WAKE_PRESS_REFUSED: ReadonlySet<string> = new Set<ShellMethod>([
  'run.prepare', 'run.resume', 'run.retryCert', 'run.resendMail', 'run.simpleDone', 'run.simpleRequest', 'run.addressPick', 'run.manualDone', 'bulk.issue', 'doc.request', 'docs.refreshSet',
  'browser.input', 'bank.reportSimpleAuth', 'pair.submit', 'devices.px',
  'billing.subscribe', 'billing.cancel', 'billing.refund',
  'secret.answer', 'certMemory.save', 'onboarding.findBiz', 'account.pass', 'bankWeb.connect', 'bankWeb.register', 'bank.reportCertUse',
  'docs.delete', 'counterparty.delete', 'pack.paperRemove', 'bank.deleteAccount', 'bank.deleteCpAccount', 'bank.deleteAlias', 'board.dismiss', 'board.clear',
  'certMemory.forget', 'certName.clear', 'devices.unlink', 'devices.leave', 'account.wipe', 'account.delete',
]);

/** 그만두는 답([취소])은 보내거나 지우는 것이 없어 첫 클릭으로도 받는다 */
export function refusedOnWakePress(method: string, params: unknown): boolean {
  if (!WAKE_PRESS_REFUSED.has(method)) return false;
  const p = isPlain(params) ? params : {};
  return !((method === 'secret.answer' && p.cancel === true) || (method === 'account.wipe' && p.confirm === false));
}

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

function checkField(f: FieldSpec, v: unknown): boolean {
  if (v === null) return (f.t === 'string' || f.t === 'enum') && f.nullable === true;
  switch (f.t) {
    case 'string':
      return typeof v === 'string' && v.length <= f.max;
    case 'number':
      return typeof v === 'number' && Number.isFinite(v);
    case 'boolean':
      return typeof v === 'boolean';
    case 'enum':
      return typeof v === 'string' && f.of.includes(v);
    case 'object':
      return isPlain(v) && checkParams(f.fields, v);
  }
}

export function checkParams(spec: MethodSpec, params: Record<string, unknown>): boolean {
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined) continue;
    const f = Object.hasOwn(spec, k) ? spec[k] : undefined;
    if (!f || !checkField(f, v)) return false;
  }
  for (const [k, f] of Object.entries(spec)) if (f.required && params[k] === undefined) return false;
  return true;
}

export function parseRendererRequest<T extends Record<string, MethodSpec>>(methods: T, req: unknown): { method: keyof T & string; params: Record<string, unknown> } {
  if (!isPlain(req) || typeof req.method !== 'string') throw new Error('bad_request');
  const method = req.method;
  if (!Object.hasOwn(methods, method)) throw new Error('unknown_method');
  const params = req.params ?? {};
  if (!isPlain(params) || !checkParams(methods[method]!, params)) throw new Error('bad_request');
  return { method, params };
}

export function isTopFrame(frame: Pick<WebFrameMain, 'url' | 'parent'> | null | undefined, url: string): boolean {
  return !!frame && frame.url === url && frame.parent === null;
}

export async function dispatchShell(frame: Pick<WebFrameMain, 'url' | 'parent'> | null | undefined, url: string, handlers: ShellHandlers, req: unknown): Promise<unknown> {
  if (!isTopFrame(frame, url)) throw new Error('forbidden');
  const { method, params } = parseRendererRequest(SHELL_METHODS, req);
  return (handlers[method] as (p: Record<string, unknown>) => unknown)(params);
}

export type ShellEvent =
  | { type: 'bar'; active: true; band: boolean; height: number }
  | { type: 'bar'; active: false; reason: string }
  | { type: 'bar-layout'; band: boolean; height: number }
  | { type: 'run'; run: unknown }
  | { type: 'secretField'; key: 'enter' | 'escape' | 'typed' }
  | { type: 'vaultPointer'; at: { x: number; y: number } | null }
  | { type: 'secretAsk'; reqId: string; state: 'open' | 'done' | 'closed'; runId?: string; kind?: string; label?: string; note?: string; wrong?: boolean; report?: boolean; find?: boolean }
  | { type: 'screen'; runId: string; frame?: string; w?: number; h?: number; url?: string; title?: string; paused?: boolean; ended?: boolean; gone?: boolean }
  | { type: 'browser'; shown: boolean; available: boolean; runId: string | null; focus?: boolean; embedded?: boolean; width?: number }
  | { type: 'web'; tabs: WebTab[]; active: string }
  | { type: 'doc'; doc: unknown }
  | { type: 'docs-reload' }
  | { type: 'vat-default'; vat: 'separate' | 'included' }
  | { type: 'notify'; notify: NotifyPrefs }
  | { type: 'past'; past: unknown[] }
  | { type: 'board'; board: unknown }
  | { type: 'account'; account: unknown }
  | { type: 'lock'; lock: unknown }
  | { type: 'pin-changed' }
  | { type: 'phone-changed'; error: string | null }
  | { type: 'pair'; pair: unknown }
  | { type: 'phones'; paired: boolean }
  | { type: 'chat-progress'; phase: 'thinking' | 'reading' | 'drafting' }
  | { type: 'chat-reaction'; reaction: 'thumbs_up' | 'eyes' | 'check' | 'pray' }
  /** 장부 자료가 바뀜(ADR-068 결정 5). 열려 있는 돈 화면이 다시 읽는다 */
  | { type: 'ledger' }
  | { type: 'report-sync'; sync: ReportSyncProgress | null }
  | { type: 'open'; to: 'run'; id: string }
  | { type: 'say'; text: string }
  | { type: 'update'; ready: boolean };
