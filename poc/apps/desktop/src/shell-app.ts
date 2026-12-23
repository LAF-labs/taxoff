import { randomBytes, randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { type ChatCard, type ChatLogPage, type ChatSide, type Counterparty as DbCounterparty, type PayrollLine, type PortalProfileKey, type Profile as DbProfile } from '@sax/db';
import type { OpenSite, Vat } from '@sax/chat-core';
import type { EnginePortal } from '@sax/engine/protocol';
import { gateSelfCheck } from '@sax/engine/gate';
import type { Channel, Revocation, TrustRoot } from '@sax/updater';
import type { Egress } from '@sax/net';
import { CAP, wsRelayClient, type DesktopKeys, type DesktopPairResult, type RelayClient } from '@sax/remote';
import { admission, appPaths, defaultAppRoot, FileEventLog, newProfile, profileOwner, setProfileOwner, startOver } from '@sax/platform';
import { findInstalledChrome, pageAddress, SESSION_IDLE_REPORT_MS } from '@sax/vault';
import { execFile } from 'node:child_process';
import { app, autoUpdater as nativeUpdater, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, Notification, powerMonitor, powerSaveBlocker, protocol, safeStorage, screen, session, ShareMenu, shell as desktop, type Session } from 'electron';
import { deviceModel } from './device-model.ts';
import { pcSeat } from './pc-seat.ts';
import { devGateway, recordRuns, runVersion } from './run-version.ts';
import { FEEDBACK_NOTE_MAX, recentLogs, sendFeedback } from './feedback.ts';
import { AccountantPack, isPackMonth, packEvidence, type PackEvidenceSource, type PackReceiptRow } from './accountant-pack.ts';
import { packPaper } from './pack-paper.ts';
import { osOcrText } from './paper-ocr.ts';
import { readKeypadImage } from './keypad-ocr.ts';
import { prepareExistingExports, writeOpenCopy } from './private-exports.ts';
import { batchAllowed, issueLocalApproval, kstToday, verifyLocalApproval, verifyLocalAttestation, type LocalApproval } from './approval-gate.ts';
import { CERT_DOCS_SHOWN, CHAT_TEXT_MAX, certDocByCode, certDocOf, certInputsFor, chatSecretShaped, isSoleProprietor, type CertCode, type CertDocDef, type CertPickKey } from '@sax/chat-core';
import { normalizeForRedaction, numericSpans } from '@sax/redaction';
import { certRows, keepIssuedOn, nextToRun, refreshEndKey, refreshEndOf, settleRefresh, type DocRefresh, type RefreshEnd } from './doc-refresh.ts';
import { ACTIVE_RUN, againCps, againDraft, againFor, boardIds, buildBoard, dismissSeen, groupAgain, issuedFromSales, lastMonthIssued, stampSeen, type Board, type BoardItem, type BoardKind, type BoardSeen, type PartnerSale } from './board.ts';
import { BankHost, bankShellHandlers, type PickKind } from './bank-host.ts';
import { bulkTemplate, TEMPLATE_NAME } from './bulk-template.ts';
import { againRows, bulkRoute, EACH_MAX, issueRowsFrom, mappingFrom, readBulkFile, readBulkText, statusMap, statusTargets, type BizStatusCode, type BulkRead, type IssueRow } from './bulk-issue.ts';
import { CONSENT_CONFIG, OnboardingFlow, onboardingTodos, type BizFields, type RedoItem } from './onboarding.ts';
import { EngineOnboardingStore, engineBizCheck, onboardingPorts, type OnboardingExternal } from './onboarding-store.ts';
import { listNpkiCerts } from './npki-certs.ts';
import { openBillingCheckout, openExternalKey } from './external-links.ts';
import { CLOUD_ORIGIN } from '@sax/net';
import { securityBlocks, securityStatus, startSecurityProgram, type SecurityStatus } from './security-programs.ts';
import { APPROVAL_SCHEME, ApprovalBar } from './approval-bar.ts';
import { nativeSurfaces, NOTHING_REPORTED, type PanelKind, type SecretSlot } from './native-surfaces.ts';
import { startDaemonHost, type DaemonHost, type ShowNotification } from './daemon-host.ts';
import { billingAsk } from './billing-ask.ts';
import { loadTheme, saveTheme, type Theme } from './theme-pref.ts';
import { startUpdateHost, updatePolicy, type UpdateHost } from './update-host.ts';
import type { AppUpdaterLike, ProviderBase } from './update-electron.ts';
import { certInfoInSandbox, DocparseError, DOCPARSE_SCHEME, ocrImageInSandbox, paperRasterInSandbox, previewPagesInSandbox, printPagesInSandbox, paperWordsInSandbox, parsePdfInSandbox, readSheetInSandbox } from './docparse.ts';
import { EngineHost } from './engine-host.ts';
import type { FixtureMode } from './fixture-mode.ts';
import { GestureClock, isGestureKey, isTypingKey, RateWindow, WakePress } from './gesture.ts';
import { appHeaders, assertNoDebugSwitches, confineNavigation, hardenApp, hardenSession, hardenWindow, NAV_EXEMPT_SESSIONS, SECRET_CSP } from './harden.ts';
import { dispatchShell, IPC, refusedOnWakePress, SHELL_METHODS_WHILE_LOCKED, type ShellEvent, type ShellHandlers } from './ipc.ts';
import { SECRET_LABELS, SecretWindowCoordinator, type SecretInputBind as OneShotInputBind } from './secret-labels.ts';
import { bankStart, type BankChatDeps } from './bank-chat.ts';
import { BANK_CONSENT_VERSION } from './bank-ipc.ts';
import { openVaultFieldWindow, openVaultOverlayWindow, overlayBounds } from './secret-window.ts';
import { barBounds, browserPanelWidth, fitInto, SHELL, WINDOW_MIN, windowMinimum } from './shell-layout.ts';
import { EmbeddedBrowser, keepDrawingWhenHidden } from './embedded-browser.ts';
import { onlyHttp1 } from './send-once.ts';
import { WebBrowser, type WebNav } from './web-browser.ts';
import { boardTabs, siteUrl } from './web-sites.ts';
import { engineIntentResolver, INTENT_UNAVAILABLE_TEXT, MODEL_CONSENT_FIRST_TEXT, routed, type IntentResolver } from './intent-route.ts';
import { CHAT_ERROR_TEXT, engineChatResponder, suggestChips, type ChatErrorCode, type ChatResponder } from './chat-reply.ts';
import { answersPending, parseAmount, emptyDocStore, NO_AUTH, SETUP_LABEL, setupMissing, setupText, type SetupItem, SIGN_LABEL, interpret, parseRegex, QUICK, sentFromGateway, type Counterparty, type DocStore, g24DocOf, type Parsed, type Profile, type RunView, type SentTo, EMPTY_REQUEST_TEXT } from './shell-model.ts';
import { engineDocsProvider, type DocsProvider } from './shell-docs.ts';
import { AMEND_PLAYBOOK, readPastRuns, type PastRun } from './run-history.ts';
import { IssueCheck, issueUnsure } from './issue-check.ts';
import { pendingWork, resumePlan, RunResumeStore } from './run-resume.ts';
import { ADDRESS_ASK, BATCH_AUTO_NOTE, BATCH_CHANGED_NOTE, CERT_ISSUE_NOTE, DOC_REFRESH_NOTE, fatalText, REHEARSAL, ShellRuns, vaultNotice, type SimpleIdentity, QUEUED_NOTE, REPLACED_NOTE, REPLACING_NOTE, SAME_NOTE } from './shell-runs.ts';
import { AgentChat, type AgentPhase, type AuthChoices } from './agent-chat.ts';
import { AGENT_HISTORY_LIMIT, agentPorts } from './agent-wiring.ts';
import { DOC_TYPE_CHOICES, type DocPhoneRow, type DocumentView, type ReportResult, type RunHistoryRow, type StepParams, type StepResult } from '@sax/engine';
import { emptyNotifyPrefs, type NotifyKey, type NotifyPrefs } from '@sax/engine/notify-prefs';
import { bundleCss, tokensCss } from './shell-tokens.ts';
import { cancelPick, importPdf, pickFileBytes, sandboxPdfOcr, type DocOcr } from './vault-import.ts';
import { readBizCert, type BizCertReadPorts } from './bizcert-read.ts';
import { CounterpartyBook } from './counterparty-book.ts';
import { nameMissing, ProfileEditLog, ProfileEditor } from './profile-edit.ts';
import { DesktopAccount, RemoteIdentityFile, type AccountView } from './remote-account.ts';
import { PASS_WINDOW_COOKIE, PassInstall, PendingPassFile, runPass, waitPass, type PassCheck, type PassWindow } from './pass-host.ts';
import { GatewayAuthHost } from './gateway-auth.ts';
import { IssueLockHost } from './issue-lock-host.ts';
import type { AccountClient, BillingView, CloudPorts, DeviceAuth, VaultKeysFactory } from './remote-ports.ts';
import { PairingHost, type PairView } from './remote-pairing.ts';
import { RemoteKillSwitch } from './remote-kill.ts';
import { buildPhoneCopy } from './phone-copy.ts';
import { ApprovalLog, PhoneGate, recentApprover } from './phone-gate.ts';
import { PhoneWaker } from './phone-wake.ts';
import { CmdLog, PhoneIssue } from './phone-issue.ts';
import { DESKTOP_CAPS, PhoneLink, PhoneStore, type PhoneSessionHook, type PhoneView, type TokenSeal } from './phone-link.ts';
import { APPROVE_CAPS, phoneSession, SESSION_CAPS } from './phone-session.ts';
import { DocPush } from './doc-push.ts';
import { LockHost, type UnlockCloud } from './lock-host.ts';
import { ReportSync, type ReportSimpleIdentity } from './report-sync.ts';
import { BankWebRuns } from './bank-web.ts';
import { BizFind } from './biz-find.ts';
import { DeviceManager, type DeviceView } from './remote-devices.ts';
import { phoneReceiver } from './phone-receive.ts';
import { closeAction, shouldStartPhones, shouldStayAwake, StayAwake } from './phone-presence.ts';
import type { VaultDesktopKeys } from './remote-keys.ts';
import { qrSvgDataUrl } from './remote-qr.ts';
import { formFromRun, type InvoiceForm } from './invoice-form.ts';
import { InvoiceFiles, invoicePdf, mailInvoice, type InvoiceMailResult } from './invoice-pdf.ts';
import { htmlToPdf, PRINT_SCHEME, PRINTABLE, printPngs } from './pdf-render.ts';
import { pdfPageCount, reportDoc, reportFileName, reportPdfHtml, saveReportPdf } from './report-pdf.ts';
import type { CrashSink } from './crash-host.ts';

/** 문서함 [열기]가 기본 앱으로 여는 서류 종류. 실행 파일·스크립트는 열지 않고 [폴더에서 보기]만 된다. */
const OPENABLE_DOC_EXT = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.gif', '.heic', '.heif', '.webp', '.tif', '.tiff', '.bmp', '.hwp', '.hwpx', '.doc', '.docx', '.xls', '.xlsx', '.csv', '.ppt', '.pptx', '.txt', '.rtf', '.odt', '.ods', '.odp', '.pages', '.numbers', '.key', '.zip', '.eml', '.md']);
const STATIC = path.join(import.meta.dirname, '../static');
const SHELL_SCHEME = 'sax-shell';
const NO_BUSINESS: Profile = { kind: 'business', name: '내 사업장', email: '', auth: '', placeholder: true };

const NO_PERSONAL: Profile = { kind: 'personal', name: '개인', email: '', auth: '', placeholder: true };
const SHELL_URL = `${SHELL_SCHEME}://shell/shell.html`;

export function registerShellSchemes(): void {
  hardenApp(app, [`${SHELL_SCHEME}:`, `${APPROVAL_SCHEME}:`, `${DOCPARSE_SCHEME}:`]);
  keepDrawingWhenHidden(app);
  onlyHttp1(app);
  protocol.registerSchemesAsPrivileged([
    { scheme: SHELL_SCHEME, privileges: { standard: true, secure: true } },
    { scheme: APPROVAL_SCHEME, privileges: { standard: true, secure: true } },
    { scheme: DOCPARSE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
    { scheme: PRINT_SCHEME, privileges: { standard: true, secure: true } },
  ]);
}

const DOC_CODES = new Set([
  'bad_request', 'busy', 'profile_required', 'not_pdf', 'input_size', 'read_failed', 'invalid_pdf', 'timeout', 'memory_limit', 'session_failed', 'renderer_gone',
  'pick_expired', 'password_too_long', 'schema', 'issued_in_future', 'invalid_issued_on',
  'not_found', 'invalid_doc_type', 'file_missing', 'open_failed', 'open_blocked', 'seen_required', 'stale',
  'worker_failed', 'parse_failed', 'render_failed', 'too_many_pages', 'print_blocked', 'ocr_failed', 'bad_extract',
  'gesture_required', 'throttled', 'pick_password_tries',
]);

const NO_PREVIEW = new Set(['password_required', 'invalid_pdf', 'input_size']);

function docsError(e: unknown): Error {
  const code = (e as { code?: unknown }).code ?? (e as Error).message;
  if (typeof code === 'string' && DOC_CODES.has(code)) return new Error(code);
  console.error('docs failed', typeof code === 'string' ? code.split(':')[0] : (e as Error).name);
  return new Error('failed');
}

const FILES: Record<string, string> = {
  '/shell.html': 'text/html; charset=utf-8',
  '/shell.css': 'text/css',
  '/shell.js': 'text/javascript',
  '/shell-views.js': 'text/javascript',
  '/shell-lists.js': 'text/javascript',
  '/mark.svg': 'image/svg+xml',
  '/issuer-hometax.svg': 'image/svg+xml',
  '/issuer-wetax.png': 'image/png',
  '/fields.js': 'text/javascript',
  '/shell-g24.js': 'text/javascript',
  '/shell-address.js': 'text/javascript',
  '/shell-chat-cards.js': 'text/javascript',
  '/shell-simple.js': 'text/javascript',
  '/shell-onboarding.js': 'text/javascript',
  '/shell-account.js': 'text/javascript',
  '/shell-biz.js': 'text/javascript',
  '/shell-bank.js': 'text/javascript',
  '/shell-billing.js': 'text/javascript',
  '/shell-devices.js': 'text/javascript',
  '/shell-pack.js': 'text/javascript',
  '/shell-report.js': 'text/javascript',
  '/shell-pair.js': 'text/javascript',
  '/secret.css': 'text/css',
  '/secret-keys.js': 'text/javascript',
  '/vault-window.css': 'text/css',
  '/pin.js': 'text/javascript',
  '/pin.css': 'text/css',
  '/pin-window.css': 'text/css',
  '/vault-field.js': 'text/javascript',
  '/vault-field.css': 'text/css',
  '/shell-lock.js': 'text/javascript',
  '/shell-bank-chat.js': 'text/javascript',
  '/shell-bulk.js': 'text/javascript',
  '/bulk-model.js': 'text/javascript',
  '/shell-ui.js': 'text/javascript',
  '/shell-feedback.js': 'text/javascript',
  '/shell-screens.js': 'text/javascript',
};

function serve(): void {
  protocol.handle(SHELL_SCHEME, async (req) => {
    const p = new URL(req.url).pathname;
    if (p === '/tokens.css') return new Response(tokensCss(), { headers: appHeaders('text/css') });
    if (p === '/pin-enter.html' || p === '/pin-create.html' || p === '/vault-field.html') return new Response(await fs.readFile(path.join(STATIC, 'shell', p.slice(1))), { headers: appHeaders('text/html; charset=utf-8', SECRET_CSP) });
    if (p === '/bundle.css') return new Response(bundleCss(), { headers: appHeaders('text/css') });
    const type = FILES[p];
    if (!type) return new Response('', { status: 404 });
    return new Response(await fs.readFile(path.join(STATIC, 'shell', p.slice(1))), { headers: appHeaders(type) });
  });
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !d.url.startsWith(`${SHELL_SCHEME}://`) && !d.url.startsWith('devtools://') }));
  hardenSession(session.defaultSession);
}

export interface ShellOptions {
  daemon?: boolean;
  crash?: CrashSink;
  /** 여러 건 발급 양식을 저장할 폴더(시험용). 주면 폴더를 열지 않는다. */
  downloadsDir?: string;
  width?: number;
  height?: number;
  show?: boolean;
  engine?: { root?: string; portal: EnginePortal };
  headful?: boolean;
  docs?: DocsProvider;
  preparePerMin?: number;
  chromeReady?: () => boolean;
  externalChrome?: boolean;
  billingOpen?: (url: string, accountOrigin: string) => Promise<void>;
  security?: { status(): SecurityStatus; install?(key: string): Promise<void>; start?(): boolean };
  dev?: ShellDev;
  buildBadges?: string[];
  onboarding?: boolean;
  update?: UpdateWiring;
  remote?: RemoteWiring;
  /** 계정마다 데이터 폴더를 따로 쓴다(profiles.ts). base는 예전 폴더, relaunch는 고른 폴더로 다시 켠다. */
  profiles?: { base: string; relaunch: () => void };
  bankPick?: (kind: PickKind) => Promise<Uint8Array | null>;
  intent?: IntentResolver;
  chat?: ChatResponder;
  agent?: {
    step(p: StepParams): Promise<StepResult>;
    route?(p: Record<string, unknown>): Promise<unknown>;
    history?(p: Record<string, unknown>): Promise<unknown>;
  };
}

const CHAT_REACTIONS_ON = true;
const CHAT_PAGE = 40;
/** 금고가 보내는 은행 그림 키패드 사진 상한(3배로 찍은 키패드 한 장) */
const KEYPAD_PNG_MAX_BYTES = 4 * 1024 * 1024;

export interface RemoteWiring {
  cloud: CloudPorts | null;
  keys: VaultKeysFactory | null;
  deviceName?: string;
  relayClient?: RelayClient;
  pairing?: boolean;
}

export interface UpdateWiring {
  channel: Channel;
  origin: string;
  egress: Pick<Egress, 'getRegistry' | 'getRegistryBytes'>;
  trust?: TrustRoot;
  loopback?: boolean;
  relaunch?: boolean;
  testBuild: boolean;
  setting?: { requireTransparency?: unknown } | null;
  updater?: AppUpdaterLike;
}

/** 시험용 가짜 홈택스(ADR-039)로 띄울 때 넘기는 연결. 화면에 보일 견본 데이터는 두지 않는다. */
export interface ShellDev {
  startFixture(opts: { headful?: boolean }): Promise<FixtureMode>;
  onboarding(): OnboardingExternal;
  cpCert: BizFields;
}

export interface Shell {
  win: BrowserWindow;
  bar: ApprovalBar;
  runs: ShellRuns;
  store: DocStore;
  host: EngineHost;
  fixture: FixtureMode | null;
  ready: Promise<void>;
  methods: string[];
  secretAsk(): { reqId: string; kind: string; runId: string } | null;
  close(): Promise<void>;
}


const SHELL_BIZ_KEY: Record<PortalProfileKey, NonNullable<Profile['fromHometax']>[number]> = { displayName: 'name', repName: 'rep', bizType: 'bizType', bizItem: 'bizItem', address: 'address', email: 'email' };

function profileView(p: DbProfile): Profile {
  const unnamed = p.kind === 'business' && nameMissing(p);
  const fromHometax = p.fromPortal.map((k) => SHELL_BIZ_KEY[k]);
  return { kind: p.kind, name: unnamed ? NO_BUSINESS.name : p.displayName, ...(unnamed ? { nameMissing: true } : {}), ...(fromHometax.length ? { fromHometax } : {}), bizNo: p.bizNo ?? undefined, rep: p.repName ?? undefined, bizType: p.bizType ?? undefined, bizItem: p.bizItem ?? undefined, address: p.address ?? undefined, email: p.email ?? '', auth: p.signMethod ? SIGN_LABEL[p.signMethod] : NO_AUTH };
}

function counterpartyView(c: DbCounterparty, items: Record<string, string>, saved?: string): Counterparty {
  return {
    id: c.id,
    name: c.name,
    bizNo: c.bizNo,
    rep: c.repName ?? '',
    email: c.email ?? '',
    phone: c.phone ?? '',
    item: saved || (items[c.bizNo] ?? ''),
    remark: c.remark ?? '',
    status: c.verifiedStatus ?? '확인 전',
    checkedOn: c.verifiedAt ? kstToday(Date.parse(c.verifiedAt)) : '',
    lastIssuedOn: c.lastUsedAt ? kstToday(Date.parse(c.lastUsedAt)) : null,
    addedSeq: c.addedSeq,
  };
}

const onScreenRect = (r: Electron.Rectangle | undefined): Electron.Rectangle | null => (r && [r.x, r.y, r.width, r.height].every((n) => n >= 0 && n <= 10_000) && r.width > 0 && r.height > 0 ? r : null);
const secretSlotOf = (r: { x: number; y: number; width: number; height: number; ask?: string; focus?: boolean; invalid?: boolean; disabled?: boolean; font?: number; card?: boolean; pad?: number } | undefined): SecretSlot | null => {
  const at = onScreenRect(r);
  if (!r || !at) return null;
  const font = Number(r.font);
  return { x: at.x, y: at.y, width: at.width, height: at.height, ask: r.ask || null, focus: r.focus === true, invalid: r.invalid === true, disabled: r.disabled === true, font: font >= 8 && font <= 40 ? font : 14, card: r.card === true, pad: r.pad === 4 || r.pad === 6 ? r.pad : 0 };
};

const INBOX_NOTIFY: Readonly<Record<BoardKind, NotifyKey>> = { invoice: 'inbox.invoice', doc: 'inbox.doc', recv: 'inbox.recv', deposit: 'inbox.deposit', bank: 'inbox.bank' };

export async function startShell(opts: ShellOptions = {}): Promise<Shell> {
  assertNoDebugSwitches(app);
  serve();
  const key = new Uint8Array(randomBytes(32));
  const store: DocStore = emptyDocStore();
  if (!opts.engine && !opts.dev) throw new Error('shell.no_portal');
  const fixture = opts.engine ? null : await opts.dev!.startFixture({ headful: opts.headful });
  const made: { host?: EngineHost } = {};
  try {
    return await wireShell(opts, fixture, key, store, made);
  } catch (e) {
    await made.host?.shutdown().catch(() => {});
    await fixture?.close().catch(() => {});
    throw e;
  }
}

const WARM_WAIT_NOTE = '홈택스에 로그인하고 있어요';
const REVERIFY_WAIT_NOTE = '지난 발급을 홈택스에서 확인하고 있어요';

async function wireShell(opts: ShellOptions, fixture: FixtureMode | null, key: Uint8Array, store: DocStore, made: { host?: EngineHost }): Promise<Shell> {
  const dev = fixture ? opts.dev! : null;
  const root = fixture?.root ?? opts.engine?.root;
  const paths = appPaths(root ?? defaultAppRoot());
  const ownPdfDir = path.join(paths.userData, 'issued-pdf');
  const packDir = path.join(paths.userData, '세무사 꾸러미');
  const openDir = path.join(paths.userData, '열어 본 서류');
  const log = new FileEventLog(paths.logs, 'main');
  const exportCleanupFailed = (entry: string, error: NodeJS.ErrnoException) =>
    log.diag('main.export_cleanup_failed', { error: error.code }, { path: path.relative(paths.userData, entry) });
  /** 꾸러미 zip과 열어 본 서류의 평문 사본은 앱이 켜져 있는 동안만 둔다(ADR-081). 업데이트 종료(app.exit)는 다음에 켤 때 지운다 */
  const wipePlainCopies = () => {
    for (const dir of [openDir, packDir]) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch (e) {
        exportCleanupFailed(dir, e as NodeJS.ErrnoException);
      }
    }
  };
  wipePlainCopies();
  await prepareExistingExports(ownPdfDir, exportCleanupFailed);
  const embedded = opts.externalChrome !== true;
  const host = new EngineHost({ vault: fixture ? fixture.vault : 'process', root, portal: fixture?.portal ?? opts.engine!.portal, log, appVersion: runVersion(app.isPackaged, process.env, () => app.getVersion()), ...(!app.isPackaged && process.env.SAX_DEV_PACKAGES ? { devPackages: process.env.SAX_DEV_PACKAGES } : {}), devGateway: devGateway(app.isPackaged, process.env), record: recordRuns(app.isPackaged, process.env), embeddedBrowser: embedded, crash: opts.crash });
  made.host = host;
  let business: Profile | null = null;
  let businessId: string | null = null;
  let businessSole = false;
  let cps: Counterparty[] = [];
  let saleScale: { count: number; max: number } | null = null;
  let vatDefault: Vat = 'separate';
  let notify: NotifyPrefs = emptyNotifyPrefs();
  let taxKindAsked: string | null = null;
  let tellBusiness = (): void => {};
  const refresh = async () => {
    const ps = (await host.rpc('db.query.profiles.list')) as DbProfile[];
    const b = ps.find((p) => p.kind === 'business');
    business = b ? profileView(b) : null;
    businessId = b?.id ?? null;
    businessSole = !!b && isSoleProprietor(b.bizNo, b.corpNo);
    if (b?.bizNo && b.bizNo !== taxKindAsked) {
      taxKindAsked = b.bizNo;
      void host.rpc('profile.refreshTaxKind', {}).then(
        (r) => log.event('main.tax_kind', { kind: (r as { taxKind: string | null }).taxKind ?? 'unknown', code: (r as { code: string | null }).code ?? 'ok' }),
        (e: Error) => log.event('main.tax_kind', { code: e.message.slice(0, 40) }),
      );
    }
    const lastDoc = (name: string) => store.docs.filter((d) => d.kind === '세금계산서' && d.name.replace(/^세금계산서 (?:\u00b7 )?/, '') === name).reduce<string | null>((m, d) => (d.issuedOn && (!m || d.issuedOn > m) ? d.issuedOn : m), null);
    const rows = (await host.rpc('db.query.counterparties.list')) as DbCounterparty[];
    const firsts = await Promise.all(rows.map((c) => host.rpc('counterparty.getItems', { id: c.id }).then((r) => (Array.isArray(r) ? (r[0] as { name?: string } | undefined)?.name : undefined), () => undefined)));
    // 최근 발급: 앱 발급 기록, 문서함, 홈택스에서 받은 매출(앱 밖에서 끊은 것)에서 가장 늦은 날(대형 사업자 시험 11-28 B5).
    const sold = new Map((businessId ? ((await host.rpc('db.query.bank.lastSales', { profileId: businessId })) as Array<{ counterpartyId: string; day: string }>) : []).map((x) => [x.counterpartyId, x.day]));
    const latest = (...ds: Array<string | null | undefined>) => ds.reduce<string | null>((m, d) => (d && (!m || d > m) ? d : m), null);
    cps = rows.map((c, i) => counterpartyView(c, fixture?.itemHints ?? {}, firsts[i])).map((c) => ({ ...c, lastIssuedOn: latest(c.lastIssuedOn, lastDoc(c.name), sold.get(c.id)) }));
    saleScale = businessId ? ((await host.rpc('db.query.bank.saleScale', { profileId: businessId })) as { count: number; max: number }) : null;
    vatDefault = (await host.rpc('vatDefault.load', {})) as Vat;
    notify = (await host.rpc('notify.load', {})) as NotifyPrefs;
    runs.syncAuth();
    tellBusiness();
  };
  const businessProfileId = async () => ((await host.rpc('db.query.profiles.list')) as DbProfile[]).find((p) => p.kind === 'business')?.id ?? null;
  const bank = new BankHost({
    rpc: (m, p) => host.rpc(m, p ?? {}),
    profileId: businessProfileId,
    pick: (kind) =>
      opts.bankPick
        ? opts.bankPick(kind)
        : pickFileBytes([{ name: kind === 'statement' ? '은행 거래내역(엑셀/CSV)' : '홈택스 발급 목록(엑셀)', extensions: ['xlsx', 'xls', 'csv', 'htm', 'html'] }], win),
    readSheet: async (bytes) => {
      const r = await readSheetInSandbox(bytes);
      return { format: r.format, encoding: r.encoding, sheets: r.sheets, flags: r.flags };
    },
    log: (n, d) => log.event(n, d),
  });
  /** 이번에 켠 뒤 마지막으로 저장한 리포트 PDF. 화면은 경로를 받지 않고 [열기] [폴더에서 보기]만 부른다 */
  let reportSaved: string | null = null;
  const reportFiles = new Map<string, string>();
  const profiles = () => ({ business: business ?? NO_BUSINESS, personal: NO_PERSONAL });
  const chromeReady = opts.chromeReady ?? (() => embedded || findInstalledChrome() !== null);
  const securityNow = opts.security ? () => opts.security!.status() : () => securityStatus();
  const securityMissing = () => profile === 'business' && profiles().business.auth === SIGN_LABEL.cert && securityBlocks(securityNow());
  const setupNeeds = (): SetupItem[] => [...setupMissing(profiles().business), ...(chromeReady() ? [] : (['chrome'] as const)), ...(securityMissing() ? (['security'] as const) : [])];
  const setupBlocked = () => setupNeeds().length > 0;
  const runs = new ShellRuns(host, { counterparties: () => cps, auth: () => profiles().business.auth, chromeReady, certAlone: () => certAlone(), log: (n, d) => log.event(n, d), crash: opts.crash, prepare: (id: string): Promise<unknown> => prepareNow(id), saleScale: () => saleScale, vatDefault: () => vatDefault, soleProprietor: () => businessSole, playbookReady: (id: string) => localPlaybooks || installedPkgs === null || installedPkgs.has(id), simpleIdentity: async () => (await host.rpc('simpleAuth.load', {})) as SimpleIdentity | null, rememberIdentity: (value) => host.rpc('simpleAuth.save', { value }) });
  let profile: Profile['kind'] = 'business';
  const osText = (b: Uint8Array, kind: 'image' | 'pdf') => osOcrText(b, kind, { sandbox: { raster: paperRasterInSandbox }, dir: openDir, log: (n, d) => log.event(n, d) });
  const pdfOcr = async (b: Uint8Array, o: { password?: string }) => {
    const os = o.password ? null : await osText(b, 'pdf');
    return os === null ? sandboxPdfOcr(b, o) : { text: os, confidence: null };
  };
  const docOcr: DocOcr = (b, o) => pdfOcr(b, o).catch((e: unknown) => (log.event('docs.ocr_failed', { error: e instanceof DocparseError ? e.code : 'failed' }), null));
  const ocrErr = (e: unknown) => (e instanceof DocparseError ? e.code : 'failed');
  const imageOcr = async (b: Uint8Array): Promise<{ text: string; confidence: number | null } | null> => {
    const os = await osText(b, 'image').catch((e: unknown) => (log.event('docs.image_ocr_failed', { step: 'os', error: ocrErr(e) }), null));
    if (os !== null) return { text: os, confidence: null };
    const r = await ocrImageInSandbox(b, { mode: 'document' }).catch((e: unknown) => (log.event('docs.image_ocr_failed', { step: 'sandbox', error: ocrErr(e) }), null));
    return r && { text: r.text, confidence: r.confidence };
  };
  const docs = opts.docs ?? engineDocsProvider((m, p) => host.rpc(m, p), (params, engine) => importPdf(params, engine, docOcr, win, imageOcr));
  const listDocs = async () => {
    try {
      const vault = await docs.list();
      for (const d of vault) if (d.runId) docRun.set(d.id, d.runId);
      const mem = new Map(store.docs.map((d) => [d.id, d]));
      const named = vault.map((d) => {
        const m = d.runId ? mem.get(`d-${d.runId}`) : undefined;
        return m ? { ...d, name: m.name, purpose: m.purpose, issuedAt: m.issuedAt ?? d.issuedAt } : d;
      });
      const runs = new Set(vault.flatMap((d) => (d.runId ? [`d-${d.runId}`] : [])));
      return [...named, ...store.docs.filter((d) => !runs.has(d.id))];
    } catch (e) {
      throw docsError(e);
    }
  };
  const docsCall =
    (fn: (p: Record<string, unknown>) => unknown) =>
    async (p: Record<string, unknown>): Promise<unknown> => {
      try {
        const r = await fn(p);
        pushBoard();
        return r;
      } catch (e) {
        throw docsError(e);
      }
    };
  let importing = false;
  /** 세금계산서 PDF는 홈택스 화면을 찍은 것 대신 앱이 표준 양식으로 만든 파일을 먼저 연다(대표 11-23). */
  const invoiceFiles = new InvoiceFiles(ownPdfDir, {
    seal: async (bytes, label) => (await host.rpc('file.seal', { bytes, label })) as Uint8Array,
    open: async (bytes, label) => (await host.rpc('file.open', { bytes, label })) as Uint8Array,
    openLegacy: async (bytes) => (await host.rpc('file.openLegacy', { bytes })) as Uint8Array,
  });
  const docRun = new Map<string, string>();
  /** 앱이 만든 PDF가 지워졌어도 저장해 둔 양식 값이 있으면 다시 그린다(홈택스 화면 인쇄로 돌아가지 않는다). */
  const ownDoc = async (id: string): Promise<{ name: string; bytes: Uint8Array } | null> => {
    const runId = docRun.get(id) ?? (id.startsWith('d-') ? id.slice(2) : null);
    if (!runId) return null;
    const kept = await invoiceFiles.read(runId);
    if (kept) return kept;
    const form = await invoiceFiles.form(runId);
    if (!form) return null;
    const pdf = await invoicePdf(form, STATIC, htmlToPdf);
    return { name: path.basename(await invoiceFiles.save(runId, form, pdf)), bytes: pdf };
  };
  const docBytes = async (id: string) => (await ownDoc(id)) ?? (await docs.read(id));
  const cardFile = async (p: Record<string, unknown>): Promise<{ key: string; name: string; bytes: Uint8Array; file: string | null }> => {
    if (typeof p.doc === 'string') return { key: p.doc, file: null, ...(await docBytes(p.doc)) };
    const file = typeof p.report === 'string' ? reportFiles.get(p.report) : undefined;
    if (!file || !(await fs.access(file).then(() => true, () => false))) throw new Error('not_found');
    return { key: 'report', name: path.basename(file), bytes: new Uint8Array(await fs.readFile(file)), file };
  };
  const openFile = async (f: { key: string; name: string; bytes: Uint8Array; file: string | null }) => {
    if (!OPENABLE_DOC_EXT.has(path.extname(f.name).toLowerCase())) throw new Error('open_blocked');
    if (await desktop.openPath(f.file ?? (await writeOpenCopy(openDir, f.key, f.name, f.bytes)))) throw new Error('open_failed');
  };
  const makeReportPdf = async (month: string, months: number): Promise<string> => {
    const r = (await bank.call('db.query.bank.report', { month, months })) as ReportResult;
    const b = profiles().business;
    const md = (iso: string | null) => (iso ? `${Number(iso.slice(5, 7))}월 ${Number(iso.slice(8, 10))}일까지` : null);
    const doc = reportDoc(r, { name: b.name, bizNo: b.bizNo ?? null, bankTo: r.bank.hasAccounts ? md(r.through.bank) : null, hometaxTo: md(r.through.hometax) }, Date.now());
    const html = await reportPdfHtml(doc, STATIC);
    reportSaved = await saveReportPdf(opts.downloadsDir ?? app.getPath('downloads'), reportFileName(r.month, r.months), html, htmlToPdf);
    reportFiles.set(path.basename(reportSaved), reportSaved);
    log.event('bank.report_pdf', { months: r.months });
    return reportSaved;
  };

  const themeFile = path.join(paths.userData, 'theme.json');
  let theme: Theme = loadTheme(themeFile);
  nativeTheme.themeSource = theme;
  const win = new BrowserWindow({
    width: Math.max(opts.width ?? 1280, WINDOW_MIN.width),
    height: Math.max(opts.height ?? 820, WINDOW_MIN.height),
    useContentSize: true,
    show: opts.show ?? true,
    title: fixture ? '택스오프 (PoC 데모, 가짜 홈택스 페이지)' : '택스오프',
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 18, y: 19 }, acceptFirstMouse: true } : { autoHideMenuBar: true }),
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      disableDialogs: true,
      spellcheck: false,
      devTools: !app.isPackaged,
      preload: path.join(STATIC, 'preload-shell.cjs'),
    },
  });
  const fitToDisplay = () => {
    const area = screen.getDisplayMatching(win.getBounds()).workArea;
    const outer = win.getBounds();
    const content = win.getContentBounds();
    const min = windowMinimum({ width: outer.width - content.width, height: outer.height - content.height }, area);
    win.setMinimumSize(min.width, min.height);
    if (win.isMaximized() || win.isFullScreen()) return;
    const fitted = fitInto(win.getBounds(), area);
    if (fitted) win.setBounds(fitted);
  };
  fitToDisplay();
  screen.on('display-metrics-changed', fitToDisplay);
  win.once('closed', () => screen.off('display-metrics-changed', fitToDisplay));
  win.on('page-title-updated', (e) => e.preventDefault());
  const wc = win.webContents;
  hardenWindow(win);
  const gesture = new GestureClock();
  const typing = new GestureClock();
  const panelInput = new GestureClock();
  const wake = new WakePress();
  const onActive = () => wake.woke(performance.now());
  app.on('did-become-active', onActive);
  win.once('closed', () => app.off('did-become-active', onActive));
  wc.on('before-mouse-event', (_e, m) => {
    if (m.type === 'mouseDown') wake.press(performance.now());
    panelInput.note(performance.now());
    if (m.type === 'mouseUp') {
      gesture.note(performance.now());
      typing.note(performance.now());
    }
  });
  wc.on('before-input-event', (_e, i) => {
    if (i.type === 'keyDown') wake.key();
    if (i.type === 'keyDown' || i.type === 'keyUp') panelInput.note(performance.now());
    if (isGestureKey(i)) gesture.note(performance.now());
    if (isTypingKey(i)) typing.note(performance.now());
  });
  const prepareRate = new RateWindow(opts.preparePerMin ?? 6, 60_000);
  const openRate = new RateWindow(5, 60_000);
  const copyRate = new RateWindow(10, 60_000);
  const needGesture = (ms: number) => {
    if (gesture.within(performance.now(), ms)) return;
    log.event('main.gesture_required', { kind: 'gesture' });
    throw new Error('gesture_required');
  };
  const refuseWakePress = () => {
    if (!wake.on) return;
    log.event('main.gesture_required', { kind: 'wake' });
    throw new Error('gesture_required');
  };
  const needTyping = (ms: number) => {
    if (typing.within(performance.now(), ms)) return;
    log.event('main.gesture_required', { kind: 'typing' });
    throw new Error('gesture_required');
  };

  let browserAvailable = false;
  let browserShown = false;
  let browserWant: number | null = null;
  let panelKind: PanelKind = 'other';
  const browserWidth = (): number => (win.isDestroyed() ? SHELL.panel : browserPanelWidth(win.getContentSize()[0]!, browserWant, browserShown, bar.active));
  const panelNow = (): number => {
    if (panelKind === 'web' || (panelKind === 'run' && embedded && browserAvailable)) return browserWidth();
    return panelKind === 'inbox' ? SHELL.inbox : SHELL.panel;
  };
  let phoneIssue: PhoneIssue | null = null;
  let phoneGate: PhoneGate | null = null;
  const REMOTE_APPROVED_NOTE = '폰에서 승인했어요. 2초 안에 [중지]하면 발급하지 않아요';
  const bar: ApprovalBar = new ApprovalBar(win, key, (w, h, wide, height) => barBounds(w, h, wide, height, panelNow()), { log });
  const keepChat = (side: ChatSide, text: string, card: ChatCard | null = null) => {
    if (!text.trim()) return;
    host.rpc('chat.append', { side, text, at: Date.now(), card }).catch((e: Error) => log.event('main.chat_log_failed', { code: e.message.slice(0, 60) }));
  };
  const carded = new Set<string>();
  const keepRunCard = (run: RunView) => {
    if ((run.status !== 'done' && run.status !== 'stopped') || run.replaced || run.discarded || carded.has(run.id)) return;
    carded.add(run.id);
    const title = run.cert ? run.cert.name : run.amend ? run.amend.view.title : `${run.counterparty.name} 세금계산서`;
    keepChat('app', `${title} ${run.status === 'done' ? '발급 완료' : '중지함'}`, {
      id: run.id,
      status: run.status,
      total: run.cert ? null : run.total,
      cert: run.cert ? { name: run.cert.name, portal: run.cert.portal } : null,
      amend: run.amend ? { view: { title: run.amend.view.title, icon: run.amend.view.icon } } : null,
      counterparty: { name: run.counterparty.name },
    });
  };
  const chatPage = async (before: number | null) => (await host.rpc('chat.page', { before, limit: CHAT_PAGE })) as ChatLogPage;
  const send = (ev: ShellEvent) => {
    if (ev.type === 'say') keepChat('app', ev.text);
    if (!win.isDestroyed()) wc.send(IPC.event, ev);
  };
  let pageNow: { url: string; title: string } | null = null;
  const eb = embedded
    ? new EmbeddedBrowser({
        win,
        post: (m) => host.browserPost(m),
        log,
        onPage: (p) => {
          if (pageNow?.url === p?.url && pageNow?.title === p?.title) return;
          pageNow = p;
          const addr = p?.url ? pageAddress(p.url) : '';
          if (mirrorRun && addr) send({ type: 'screen', runId: mirrorRun, url: addr, title: p!.title.slice(0, 120) });
        },
      })
    : null;
  host.on('browser', (m: unknown) => eb?.feed(m));
  win.once('closed', () => eb?.closeAll('window'));
  const web = new WebBrowser({ win, log, changed: (st) => send({ type: 'web', ...st }) });
  win.once('closed', () => web.closeAll());
  if (eb) {
    win.on('hide', () => log.event('main.window_hide', { visible: win.isVisible(), minimized: win.isMinimized() }));
    win.on('show', () => log.event('main.window_show', { visible: win.isVisible(), minimized: win.isMinimized() }));
  }
  const issuedInvoices = async () => {
    const pid = await businessProfileId();
    return pid ? issuedFromSales((await host.rpc('db.query.bank.partnerSales', { profileId: pid })) as PartnerSale[], cps) : [];
  };
  const againDue = (issued: Awaited<ReturnType<typeof issuedInvoices>>) => {
    const shown = new Set(againCps(boardShown));
    const open = new Set(runs.list().flatMap((r) => (!r.cert && ACTIVE_RUN.has(r.status) ? [r.counterparty.id] : [])));
    return lastMonthIssued(issued, kstToday(Date.now()).slice(0, 7)).filter((x) => shown.has(x.cpId) && !open.has(x.cpId));
  };
  let boardDay = '';
  let phoneSess: PhoneSessionHook | null = null;
  let boardShown: BoardItem[] = [];
  let boardKnown = false;
  let boardDocs: Array<{ id: string; kind?: string; code?: CertCode; issuedOn?: string | null }> = [];
  let boardAll: BoardItem[] = [];
  let seenLock: Promise<unknown> = Promise.resolve();
  const withSeen = <T>(fn: (seen: BoardSeen) => { seen: BoardSeen; out: T }): Promise<T> => {
    const next = seenLock.then(async () => {
      const before = (await host.rpc('boardSeen.load', {})) as BoardSeen;
      const r = fn(before);
      if (JSON.stringify(r.seen) !== JSON.stringify(before)) await host.rpc('boardSeen.save', { seen: r.seen });
      return r.out;
    });
    seenLock = next.catch(() => undefined);
    return next;
  };
  let notifyWrite: Promise<unknown> = Promise.resolve();
  const changeNotify = (change: (n: NotifyPrefs) => NotifyPrefs) => {
    const value = change(notify);
    notify = value;
    send({ type: 'notify', notify });
    notifyWrite = notifyWrite.catch(() => {}).then(() => host.rpc('notify.save', { value }));
    return notifyWrite;
  };
  const setNotify = async (key: NotifyKey, on: boolean) => {
    await changeNotify((n) => {
      const off = n.off.filter((k) => k !== key);
      return { ...n, off: on ? off : [...off, key] };
    });
    pushBoard();
  };
  const notifyOn = (key: NotifyKey) => !notify.off.includes(key);
  const noteShown = (key: NotifyKey, text: string) => {
    if (notify.last[key] === text) return;
    changeNotify((n) => ({ ...n, last: { ...n.last, [key]: text } })).catch((e: Error) => log.event('main.notify_save_failed', { key, error: e.message.slice(0, 60) }));
  };
  const boardNow = async (): Promise<Board> => {
    const today = kstToday(Date.now());
    const docsNow = await listDocs().catch((e: unknown) => {
      boardDay = '';
      throw e;
    });
    boardDay = today;
    const money = profile === 'business' ? await bank.boardItems() : [];
    const issued = profile === 'business' ? await issuedInvoices() : [];
    const board = buildBoard({
      today,
      issued,
      runs: runs.list().flatMap((r) => (r.cert ? [] : [{ id: r.id, status: r.status, who: r.counterparty.name }])),
      docs: docsNow.flatMap((d) => (d.kind === '증명서' ? [{ id: d.id, name: d.name, issuedOn: d.issuedOn }] : [])),
      setup: [...onboardingTodos(onb?.state ?? null).filter((t) => t.id !== 'counterparties' || !cps.length), ...(profile === 'business' && !chromeReady() ? [{ id: 'chrome', label: SETUP_LABEL.chrome, view: 'chrome' as const }] : []), ...(securityMissing() ? [{ id: 'security', label: SETUP_LABEL.security, view: 'security' as const }] : [])],
      money,
    });
    const stamped = await withSeen((before) => {
      const r = stampSeen(board, before, profile, new Date().toISOString());
      return { seen: r.seen, out: r.board };
    });
    const items = stamped.items.filter((x) => notifyOn(INBOX_NOTIFY[x.kind]));
    const newest = new Map<NotifyKey, BoardItem>();
    for (const x of items) {
      const key = INBOX_NOTIFY[x.kind];
      const had = newest.get(key);
      if (!had || (x.at ?? '') > (had.at ?? '')) newest.set(key, x);
    }
    for (const [key, x] of newest) noteShown(key, x.detail);
    boardShown = items;
    boardKnown = true;
    boardDocs = docsNow;
    const was = boardAll;
    boardAll = stamped.items;
    if (JSON.stringify(was.map((x) => [x.id, x.detail])) !== JSON.stringify(boardAll.map((x) => [x.id, x.detail]))) void phoneSess?.refreshCopy?.();
    return { ...stamped, items: groupAgain(items) };
  };
  let boardQueued = false;
  let boardGen = 0;
  // 설정, 말, 폰 어디서 바꿔도 여기로 온다. 폰에서 바꾼 것은 그 연결에 사본이 따로 가므로 다시 보내지 않는다.
  const setVatDefault = async (vat: Vat, from: 'pc' | 'phone' = 'pc') => {
    await host.rpc('vatDefault.save', { vat });
    vatDefault = vat;
    log.event('main.vat_default', { vat, from });
    send({ type: 'vat-default', vat });
    if (from === 'pc') void phoneSess?.refreshCopy?.();
  };
  const pushBoard = () => {
    if (boardQueued) return;
    boardQueued = true;
    setImmediate(() => {
      boardQueued = false;
      const gen = ++boardGen;
      void boardNow().then(
        (board) => gen === boardGen && send({ type: 'board', board }),
        (e: Error) => log.event('main.board_failed', { error: e.message.slice(0, 80) }),
      );
    });
  };
  const bootBoard = () => {
    boardGen++;
    return boardNow();
  };
  let day = kstToday(Date.now());
  const boardDayTimer = setInterval(() => {
    if (kstToday(Date.now()) !== boardDay) pushBoard();
    const today = kstToday(Date.now());
    if (today === day) return;
    day = today;
    runs.syncDay();
    ledgerChanged();
  }, 60_000);
  boardDayTimer.unref();
  bar.on('shown', (e: { band: boolean; height: number }) => {
    send({ type: 'bar', active: true, band: e.band, height: e.height });
    if (embedded && browserAvailable) sendBrowserState();
  });
  bar.on('layout', (e: { band: boolean; height: number }) => send({ type: 'bar-layout', band: e.band, height: e.height }));
  bar.on('hidden', (reason: string) => {
    send({ type: 'bar', active: false, reason });
    if (embedded && browserAvailable) sendBrowserState();
  });
  const settled = new Map<string, string>();
  runs.on('update', (run) => {
    send({ type: 'run', run });
    keepRunCard(run);
    if (['waiting', 'done', 'stopped', 'attention'].includes(run.status) && settled.get(run.id) !== run.status) {
      settled.set(run.id, run.status);
      void refresh().then(pushBoard, () => {});
    }
    pushBoard();
  });
  const makeOwnPdf = async (run: RunView) => {
    const cp = ((await host.rpc('db.query.counterparties.list', { deleted: true })) as Array<{ bizNo: string; repName: string | null; address: string | null }>).find((c) => c.bizNo === run.counterparty.bizNo) ?? null;
    const b = profiles().business;
    const form = formFromRun(run, runs.readback(run.id), { bizNo: b.bizNo, name: b.name, rep: b.rep, address: b.address, bizType: b.bizType, bizItem: b.bizItem, email: b.email }, cp);
    if (!form) return;
    const pdf = await invoicePdf(form, STATIC, htmlToPdf);
    await invoiceFiles.save(run.id, form, pdf);
    const kept = store.docs.find((d) => d.id === `d-${run.id}`);
    if (kept) Object.assign(kept, { noFile: false, runId: run.id });
    if (run.result?.noFile) {
      run.result.noFile = false;
      run.warnings = run.warnings.filter((w) => !/PDF는 받지 못했어요/.test(w));
      send({ type: 'run', run });
    }
    log.event('main.own_pdf_saved', {});
    void sendInvoiceMail(run, form, pdf).catch((e) => log.event('main.invoice_mail_failed', { error: (e as Error).message.slice(0, 120) }));
  };
  /** 거래처에 PDF를 붙여 택스오프 메일로 보낸다(대표 결정 2026-11-24). 잠깐 안 된 것이면 30초, 5분 뒤 두 번 더 해 본다. */
  let lastScreen: Uint8Array | null = null;
  const mailDeps = () => ({
    files: invoiceFiles,
    client: opts.remote?.keys ? (opts.remote.cloud?.account ?? null) : null,
    device: async () => {
      await accountInit();
      return account.device();
    },
    log: (n: string, d: Record<string, string | number | boolean>) => log.event(n, d),
  });
  const MAIL_FAILED = '거래처에 PDF 메일을 못 보냈어요';
  const sendInvoiceMail = async (run: RunView, form: InvoiceForm, pdf: Uint8Array) => {
    for (const wait of [0, 30_000, 300_000]) {
      if (wait) await new Promise((r) => setTimeout(r, wait).unref?.());
      const r = await mailInvoice(mailDeps(), run.id, form, pdf);
      if (r === 'failed') break;
      if (r !== 'retry') return;
    }
    run.warnings = [...run.warnings, MAIL_FAILED];
    send({ type: 'run', run });
  };
  /** [다시 보내기]: 저장해 둔 양식과 PDF로 한 번 보낸다. 보내면 실패 안내를 거둔다. */
  const resendInvoiceMail = async (id: string): Promise<{ result: InvoiceMailResult }> => {
    const run = runs.get(id);
    const form = await invoiceFiles.form(id);
    const pdf = form ? ((await invoiceFiles.read(id))?.bytes ?? null) : null;
    if (!run || !form || !pdf) throw new Error('mail_unavailable');
    const result = await mailInvoice(mailDeps(), id, form, pdf);
    if ((result === 'sent' || result === 'already') && run.warnings.includes(MAIL_FAILED)) {
      run.warnings = run.warnings.filter((w) => w !== MAIL_FAILED);
      send({ type: 'run', run });
    }
    return { result };
  };
  runs.on('doc', (doc) => {
    store.docs.unshift(doc);
    const run = runs.get(doc.id.slice(2));
    if (run && !run.cert && run.result?.approvalNo) void makeOwnPdf(run).catch((e) => log.event('main.own_pdf_failed', { error: (e as Error).message.slice(0, 120) }));
    send({ type: 'doc', doc });
    pushBoard();
    void refresh().catch(() => {});
  });
  runs.on('docs', () => send({ type: 'docs-reload' }));
  runs.on('gate-closed', (runId: string, reqId: string, reason: string) => {
    phoneGate?.close(runId, reqId, reason === 'expired' ? 'expired' : 'stopped');
    bar.close(reason, reqId);
  });

  const secrets = new SecretWindowCoordinator((runId) => runs.isActive(runId) || bankWebRuns.isOpen(runId));
  let runChromePid = 0;
  const appToFront = () => {
    if (win.isDestroyed()) return;
    app.focus({ steal: true });
    win.moveTop();
    win.focus();
  };
  let frontWatch: NodeJS.Timeout | null = null;
  let frontBusy = false;
  const frontPid = (cb: (pid: number) => void) =>
    execFile('lsappinfo', ['front'], { timeout: 1_000 }, (e, asn) => {
      if (e || !String(asn).trim()) return cb(0);
      execFile('lsappinfo', ['info', '-only', 'pid', String(asn).trim()], { timeout: 1_000 }, (e2, out) => {
        const m = !e2 && /"pid"\s*=\s*(\d+)/i.exec(String(out));
        cb(m ? Number(m[1]) : 0);
      });
    });
  const watchChromeFront = (on: boolean) => {
    if (process.platform !== 'darwin') return;
    if (!on) {
      if (frontWatch) clearInterval(frontWatch);
      frontWatch = null;
      return;
    }
    if (frontWatch) return;
    frontWatch = setInterval(() => {
      if (frontBusy || !runChromePid) return;
      frontBusy = true;
      frontPid((pid) => {
        frontBusy = false;
        if (pid && pid === runChromePid) {
          appToFront();
          log.event('main.chrome_front_refocus', { guard: true });
        }
      });
    }, 400);
  };
  let mainClosing = false;
  win.once('close', () => {
    mainClosing = true;
  });
  let secretAsk: { reqId: string; bind: OneShotInputBind } | null = null;
  let certPwWrongRun: string | null = null;
  const closeSecret = (then = false) => {
    if (!secretAsk) return;
    send({ type: 'secretAsk', reqId: secretAsk.reqId, state: 'closed' });
    secretAsk = null;
    syncField();
    const next = secrets.closed();
    if (then && next) openSecret(next);
  };
  const openSecret = (data: unknown): void => {
    if (mainClosing || win.isDestroyed()) return log.event('main.secret_needed_ignored');
    const r = secrets.request(data);
    if (!r) return log.event(secrets.open ? 'main.secret_needed_queued' : 'main.secret_needed_ignored');
    const bind: OneShotInputBind = { runId: r.runId, kind: r.kind, scope: r.scope };
    secretAsk = { reqId: randomUUID().slice(0, 18), bind };
    const label = SECRET_LABELS[r.kind];
    const note = r.kind !== 'cert_password'
      ? '이번 실행에서 한 번만 쓰고 저장하지 않아요.'
      : certPwWrongRun === r.runId
        ? '방금 넣은 비밀번호가 홈택스에서 맞지 않았어요. 여러 번 틀리면 인증서가 잠길 수 있어요.'
        : '처음 한 번만 넣으면 이 PC 금고에 두고 다음부터 묻지 않아요.';
    send({ type: 'secretAsk', reqId: secretAsk.reqId, state: 'open', runId: r.runId, kind: r.kind, label, note, wrong: certPwWrongRun === r.runId, report: !!reportSync?.runId && reportSync.runId === r.runId, find: !!bizFind.runId && bizFind.runId === r.runId });
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    app.focus({ steal: true });
    win.focus();
    log.event('main.secret_ask_shown', { kind: r.kind });
  };
  const storeCertField = async (): Promise<{ remembered: boolean }> => {
    refuseWakePress();
    try {
      await takeField('store');
    } catch (e) {
      log.event('main.cert_memory_saved', { ok: false, error: (e as Error).message.slice(0, 40) });
      throw e;
    }
    log.event('main.cert_memory_saved', { ok: true });
    return { remembered: true };
  };
  const answerSecret = async (p: { reqId?: unknown; cancel?: unknown }): Promise<{ ok: true }> => {
    const ask = secretAsk;
    if (!ask || p.reqId !== ask.reqId) throw new Error('not_requested');
    if (p.cancel === true) {
      secretAsk = null;
      send({ type: 'secretAsk', reqId: ask.reqId, state: 'closed' });
      syncField();
      const next = secrets.closed();
      log.event('main.secret_ask_cancelled', { kind: ask.bind.kind });
      void host.control('secret.appCancel', { ...ask.bind }).catch((e: Error) => log.event('main.secret_cancel_failed', { error: e.message.slice(0, 40) }));
      if (next) openSecret(next);
      return { ok: true };
    }
    try {
      await takeField(`ask:${ask.reqId}`);
    } catch (e) {
      log.event('main.secret_ask_answered', { kind: ask.bind.kind, ok: false, error: (e as Error).message.slice(0, 40) });
      throw e;
    }
    log.event('main.secret_ask_answered', { kind: ask.bind.kind, ok: true });
    if (secretAsk === ask) secretAsk = null;
    send({ type: 'secretAsk', reqId: ask.reqId, state: 'done' });
    syncField();
    const next = secrets.closed();
    if (next) openSecret(next);
    return { ok: true };
  };
  const tokenSeal: TokenSeal = {
    seal: (b) => (safeStorage.isEncryptionAvailable() ? `ss1:${safeStorage.encryptString(Buffer.from(b).toString('base64')).toString('base64')}` : `b64:${Buffer.from(b).toString('base64')}`),
    open: (v) => new Uint8Array(Buffer.from(v.startsWith('ss1:') ? safeStorage.decryptString(Buffer.from(v.slice(4), 'base64')) : v.startsWith('b64:') ? v.slice(4) : '', 'base64')),
  };
  const passInstall = new PassInstall(`${opts.profiles?.base ?? root ?? defaultAppRoot()}.pass-install`, tokenSeal, (result) => log.event('main.pass_install', { result }));
  const unlockCloud = (): UnlockCloud | null => {
    const c = opts.remote?.cloud?.account;
    const d = account.device();
    if (!c || !d) return null;
    return {
      deviceId: d.deviceId,
      putPassShare: async (sp) => c.putPassShare(d.auth, sp, await passInstall.tag()),
      deletePassShare: () => c.deletePassShare(d.auth),
      releasePass: (x) => c.releasePass(d.auth, x),
    };
  };
  // 월 리포트 홈택스 자동 받기(ADR-068 결정 6). 아래에서 만든다. 그 전에 금고가 열리면 기억했다가 만든 뒤 바로 받는다
  let reportSync: ReportSync | null = null;
  let screenOpenedEarly = false;
  const unlockWaiters: Array<() => void> = [];
  let issueCheck: IssueCheck | null = null;
  let wasLocked = false;
  const lockHost = new LockHost({
    control: (m, p) => host.control(m, p ?? {}),
    cloud: unlockCloud,
    push: (view) => {
      applySurfaces();
      send({ type: 'lock', lock: view });
      if (!view.locked) for (const go of unlockWaiters.splice(0)) go();
      if (wasLocked && !view.locked) issueCheck?.back();
      wasLocked = view.locked;
    },
    pinWindow: (w) => openPinWindow(w),
    pinSet: () => send({ type: 'account', account: account.view() }),
    pinChanged: () => send({ type: 'pin-changed' }),
    log: (n, d) => log.event(n, d ?? {}),
    passTag: { done: (id) => passInstall.sharedWith(id), mark: (id) => passInstall.markShared(id) },
    screenOpened: async () => {
      const loaded = await refresh().then(() => true, (e: Error) => (log.event('main.unlock_sync', { error: e.message.slice(0, 40) }), false));
      if (!loaded) return;
      if (!businessId) return void log.event('main.unlock_sync', { skipped: 'no_business' });
      if (reportSync) void reportSync.screenOpened();
      else screenOpenedEarly = true;
    },
  });
  let markLock: (p: Promise<void>) => void = () => {};
  const lockReady = new Promise<void>((r) => (markLock = (p) => void p.finally(r)));
  let pinWin: BrowserWindow | null = null;
  let pinWant: { mode: 'pin_enter' | 'pin_create'; reqId: string } | null = null;
  let surface = NOTHING_REPORTED;
  let pinCells: Electron.Rectangle | null = null;
  const screenRect = (r: Electron.Rectangle | null): Electron.Rectangle | null => {
    if (!r || win.isDestroyed()) return null;
    const c = win.getContentBounds();
    const z = win.webContents.getZoomFactor();
    return { x: Math.round(c.x + r.x * z), y: Math.round(c.y + r.y * z), width: Math.round(r.width * z), height: Math.round(r.height * z) };
  };
  const pinPlace = (): Electron.Rectangle | null => screenRect(pinCells);
  const placePin = () => {
    if (!pinWin || pinWin.isDestroyed()) return;
    const cells = pinPlace();
    if (!cells) return void pinWin.setOpacity(0);
    const p = overlayBounds(cells);
    const b = pinWin.getBounds();
    if (b.x !== p.x || b.y !== p.y || b.width !== p.width || b.height !== p.height) pinWin.setBounds(p);
    pinWin.setOpacity(1);
  };
  win.on('move', placePin);
  win.on('resize', placePin);
  let fieldSlot: SecretSlot | null = null;
  type VaultField = { win: BrowserWindow; key: string; ready: boolean; used: boolean; waiting: ((r: { ok: boolean; error: string }) => void) | null };
  let field: VaultField | null = null;
  const STORE_FIELD = { mode: 'store', kind: 'cert_password', scope: 'business', notice: { version: 'cert-settings-2026-11-14' } } as const;
  const fieldWant = (): { key: string; bind: Parameters<typeof host.secretInputPort>[0]; label: string; pad: number; show?: boolean } | null => {
    const s = fieldSlot;
    if (!s) return null;
    if (!s.ask) return { key: 'store', bind: STORE_FIELD, label: SECRET_LABELS.cert_password, pad: 0 };
    return secretAsk && secretAsk.reqId === s.ask ? { key: `ask:${s.ask}`, bind: secretAsk.bind, label: SECRET_LABELS[secretAsk.bind.kind], pad: s.pad, show: secretAsk.bind.kind === 'bank_owner_birth' } : null;
  };
  const placeField = () => {
    if (!field || field.win.isDestroyed()) return;
    const at = screenRect(fieldSlot);
    if (!at) return void field.win.setOpacity(0);
    const p = overlayBounds(at);
    const b = field.win.getBounds();
    if (b.x !== p.x || b.y !== p.y || b.width !== p.width || b.height !== p.height) field.win.setBounds(p);
    field.win.setOpacity(1);
  };
  win.on('move', placeField);
  win.on('resize', placeField);
  let pointerTimer: NodeJS.Timeout | null = null;
  let pointerAt: { x: number; y: number } | null = null;
  const fieldHasKeys = () => !!field && !field.win.isDestroyed() && field.win.isFocused();
  const followPointer = () => {
    if (!fieldHasKeys() || win.isDestroyed()) return stopPointer();
    const p = screen.getCursorScreenPoint();
    const c = win.getContentBounds();
    const f = field!.win.getBounds();
    const inside = (r: Electron.Rectangle) => p.x >= r.x && p.y >= r.y && p.x < r.x + r.width && p.y < r.y + r.height;
    const at = inside(c) && !inside(f) ? { x: p.x - c.x, y: p.y - c.y } : null;
    if (at?.x === pointerAt?.x && at?.y === pointerAt?.y) return;
    send({ type: 'vaultPointer', at });
    pointerAt = at;
  };
  const followPointerStart = () => {
    if (process.platform !== 'darwin' || pointerTimer) return;
    pointerAt = null;
    pointerTimer = setInterval(followPointer, 16);
  };
  function stopPointer(): void {
    if (pointerTimer) clearInterval(pointerTimer);
    if (pointerAt) send({ type: 'vaultPointer', at: null });
    pointerTimer = null;
    pointerAt = null;
  }
  const focusField = () => {
    if (!field?.ready || field.win.isDestroyed()) return;
    field.win.show();
    field.win.focus();
    field.win.webContents.send(IPC.vaultField, { t: 'focus' });
  };
  const lookField = () => {
    const s = fieldSlot;
    if (!field?.ready || !s || field.win.isDestroyed()) return;
    field.win.webContents.send(IPC.vaultField, { t: 'look', invalid: s.invalid, disabled: s.disabled, font: s.font, card: s.card });
    if (s.focus) focusField();
    else if (!field.win.isVisible()) field.win.showInactive();
  };
  let fieldGone: NodeJS.Timeout | null = null;
  const closeField = () => {
    if (fieldGone) clearTimeout(fieldGone);
    fieldGone = null;
    const f = field;
    if (!f) return;
    field = null;
    f.waiting?.({ ok: false, error: 'closed' });
    if (!f.win.isDestroyed()) f.win.close();
  };
  function syncField(): void {
    const want = fieldWant();
    if (field && (field.used || (field.key !== 'store' && field.key !== `ask:${secretAsk?.reqId}`) || (want && want.key !== field.key))) closeField();
    if (field && !want) {
      placeField();
      fieldGone ??= setTimeout(() => {
        fieldGone = null;
        if (!fieldWant()) closeField();
      }, 1_500);
      return;
    }
    if (fieldGone) clearTimeout(fieldGone);
    fieldGone = null;
    if (!want || mainClosing || win.isDestroyed()) return;
    if (field) {
      placeField();
      lookField();
      return;
    }
    const at = screenRect(fieldSlot);
    if (!at) return;
    let port: ReturnType<typeof host.secretInputPort> | null = null;
    try {
      port = host.secretInputPort(want.bind);
      const q = new URLSearchParams({ mode: want.key === 'store' ? 'store' : 'provide', label: want.label, ...(want.pad ? { pad: String(want.pad) } : {}), ...(want.show ? { show: '1' } : {}) });
      const fw = openVaultFieldWindow(win, port, `${SHELL_SCHEME}://shell/vault-field.html?${q}`, at, (n, d) => log.event(n, d));
      const f: VaultField = { win: fw, key: want.key, ready: false, used: false, waiting: null };
      field = f;
      fw.on('focus', followPointerStart);
      fw.on('blur', stopPointer);
      fw.webContents.once('did-finish-load', () => {
        if (field !== f || fw.isDestroyed()) return;
        f.ready = true;
        placeField();
        lookField();
      });
      fw.on('closed', () => {
        if (field !== f) return;
        field = null;
        f.waiting?.({ ok: false, error: 'closed' });
      });
    } catch (e) {
      port?.close();
      log.event('main.secret_field_failed', { error: (e as Error).message.slice(0, 120) });
    }
  }
  const takeField = (key: string): Promise<void> =>
    new Promise((resolve, reject) => {
      const f = field;
      if (!f || f.key !== key || !f.ready || f.used || f.win.isDestroyed()) return reject(new Error('field_missing'));
      if (f.waiting) return reject(new Error('busy'));
      let timer: NodeJS.Timeout | null = null;
      const finish = (r: { ok: boolean; error: string }) => {
        if (f.waiting !== finish) return;
        if (timer) clearTimeout(timer);
        f.waiting = null;
        if (r.error !== 'empty' && r.error !== 'not_ready') {
          f.used = true;
          if (r.ok && field === f) closeField();
          setTimeout(syncField, r.ok ? 600 : 0);
        }
        if (r.ok) resolve();
        else reject(new Error(r.error === 'empty' ? 'empty' : 'vault_refused'));
      };
      f.waiting = finish;
      timer = setTimeout(() => finish({ ok: false, error: 'timeout' }), 10_000);
      f.win.webContents.send(IPC.vaultField, { t: 'submit' });
    });
  const onVaultField = (e: Electron.IpcMainEvent, m: unknown) => {
    const f = field;
    if (!f || f.win.isDestroyed() || e.sender !== f.win.webContents) return;
    const d = (m ?? {}) as { t?: unknown; key?: unknown; ok?: unknown; error?: unknown };
    if (d.t === 'typed' || d.t === 'key') wake.key();
    if (d.t === 'result') return f.waiting?.({ ok: d.ok === true, error: typeof d.error === 'string' ? d.error.slice(0, 40) : '' });
    if (d.t === 'typed') return send({ type: 'secretField', key: 'typed' });
    if (d.t !== 'key' || (d.key !== 'enter' && d.key !== 'escape')) return;
    if (d.key === 'enter') gesture.note(performance.now());
    send({ type: 'secretField', key: d.key });
  };
  ipcMain.on(IPC.vaultField, onVaultField);
  const showPinWindow = (): void => {
    const w = pinWant;
    const at = pinPlace();
    if (!w || !at || pinWin || mainClosing || win.isDestroyed()) return;
    pinWant = null;
    let port: ReturnType<typeof host.secretInputPort> | null = null;
    try {
      port = host.secretInputPort({ mode: w.mode, reqId: w.reqId } as never);
      const pw = openVaultOverlayWindow(win, port, `${SHELL_SCHEME}://shell/${w.mode === 'pin_enter' ? 'pin-enter' : 'pin-create'}.html`, '금고', at, (n, d) => log.event(n, d));
      pinWin = pw;
      pw.on('closed', () => {
        if (pinWin !== pw) return;
        pinWin = null;
        lockHost.pinGone();
      });
    } catch (e) {
      port?.close();
      log.event('main.pin_window_failed', { error: (e as Error).message.slice(0, 120) });
    }
  };
  const openPinWindow = (w: { mode: 'pin_enter' | 'pin_create'; reqId: string } | null): void => {
    if (pinWin && !pinWin.isDestroyed()) pinWin.close();
    pinWin = null;
    pinWant = w;
    showPinWindow();
  };
  const inPanel = (r: { x: number; y: number; width: number; height: number } | null) => {
    if (!r || win.isDestroyed()) return null;
    const [cw, ch] = win.getContentSize() as [number, number];
    const left = cw - panelNow();
    const x = Math.max(left, Math.round(r.x));
    const y = Math.max(SHELL.titlebar, Math.round(r.y));
    const right = Math.min(cw, Math.round(r.x + r.width));
    const bottom = Math.min(ch, Math.round(r.y + r.height));
    return right - x >= 80 && bottom - y >= 80 ? { x, y, width: right - x, height: bottom - y } : null;
  };
  const applySurfaces = () => {
    const s = nativeSurfaces(lockHost.locked, surface);
    bar.setAway(!s.approvalBar);
    eb?.setSlot(browserAvailable ? inPanel(s.run) : null);
    web.setSlot(inPanel(s.web));
    pinCells = s.pinCells;
    placePin();
    showPinWindow();
    fieldSlot = s.secretField;
    syncField();
  };
  // 은행 누리집 받기(ADR-095): 엔진이 청하면 금고 실행을 열고, 받기가 끝나면 닫는다
  const bankWebRuns = new BankWebRuns({
    rpc: (m, p) => host.rpc(m, p),
    control: (m, p) => host.control(m, p),
    busy: () => runs.anyActive() || !!warm || !!reverifying || !!reportSync?.running,
    ended: (runId) => {
      if (secrets.open?.runId === runId) closeSecret();
    },
    log: (n, d) => log.event(n, d),
  });
  host.on('bankWeb', (data: unknown) => void bankWebRuns.onEvent(data));
  const reportBlocked = () => runs.anyActive() || !!reverifying || screenLocked || bankWebRuns.running;
  const answerKeypadRead = async (data: unknown) => {
    const d = (data ?? {}) as { reqId?: unknown; png?: unknown };
    if (typeof d.reqId !== 'string' || !(d.png instanceof Uint8Array) || d.png.byteLength > KEYPAD_PNG_MAX_BYTES) return log.event('main.keypad_read_bad_request');
    const sandbox = { raster: (b: Uint8Array, k: 'image' | 'pdf') => paperRasterInSandbox(b, k), words: (b: Uint8Array, k: 'image' | 'pdf') => paperWordsInSandbox(b, k) };
    const got = await readKeypadImage(d.png, { sandbox, dir: openDir, log: (n, x) => log.event(n, x) }).catch((e: unknown) => {
      log.event('main.keypad_read_failed', { error: e instanceof DocparseError ? e.code : 'error' });
      return null;
    });
    await host.control('keypad.words', { reqId: d.reqId, words: got?.words ?? null }).catch(() => log.event('main.keypad_read_reply_failed'));
  };
  host.on('vault-event', (name: string, data: unknown) => {
    if (name === 'vault.state') return void lockHost.onVaultState().catch(() => log.event('main.lock_state_failed'));
    if (name === 'lock.pin') return void lockHost.onPinEvent((data ?? {}) as { reqId?: unknown; left?: unknown; stage?: unknown; mismatch?: unknown; set?: unknown; ok?: unknown });
    if (name === 'screen.frame' || name === 'screen.paused') {
      if (!mirrorRun) return;
      const d = (data ?? {}) as { data?: unknown; w?: unknown; h?: unknown; url?: unknown; paused?: unknown };
      if (name === 'screen.paused') return send({ type: 'screen', runId: mirrorRun, paused: d.paused === true });
      if (typeof d.data !== 'string' || d.data.length > 2_000_000) return;
      return send({ type: 'screen', runId: mirrorRun, frame: `data:image/jpeg;base64,${d.data}`, w: Number(d.w) || 0, h: Number(d.h) || 0, url: typeof d.url === 'string' ? d.url.slice(0, 200) : '' });
    }
    if (name === 'browser.blocked') {
      const on = (data as { blocked?: unknown } | null)?.blocked === true;
      eb?.setBlocked(on);
      if (mirrorRun) send({ type: 'screen', runId: mirrorRun, paused: on });
      return;
    }
    if (name === 'browser.launched') {
      const pid = Number((data as { pid?: unknown } | null)?.pid);
      if (Number.isSafeInteger(pid) && pid > 0) runChromePid = pid;
      watchChromeFront(true);
      appToFront();
      for (const ms of [250, 600, 1_000, 1_600, 2_400]) setTimeout(appToFront, ms);
      log.event('main.chrome_front_refocus', { popup: (data as { popup?: unknown } | null)?.popup === true });
      return;
    }
    if (name === 'browser.closed') {
      log.event('main.browser_closed', { reason: (data as { reason?: unknown } | null)?.reason === 'chrome' ? 'chrome' : 'tab' });
      if (mirrorRun) send({ type: 'screen', runId: mirrorRun, gone: true });
      if ((data as { reason?: unknown } | null)?.reason === 'chrome') {
        runChromePid = 0;
        watchChromeFront(false);
      }
      runs.browserClosed();
      return;
    }
    if (name === 'keypad.read_needed') return void answerKeypadRead(data);
    if (name === 'secret.needed') return openSecret(data);
    if (name === 'secret.ask_closed') {
      const d = data as { runId?: unknown; kind?: unknown } | null;
      if (secretAsk && secretAsk.bind.runId === d?.runId && secretAsk.bind.kind === d?.kind) {
        log.event('main.secret_ask_closed', { kind: secretAsk.bind.kind });
        closeSecret(true);
      }
      return;
    }
    const n = vaultNotice(name, data);
    if (n?.quiet) runs.say(n.runId, n.text);
    else if (n) runs.notice(n.runId, n.text, n.retry);
  });
  runs.on('update', (run: { id: string }) => {
    if (secrets.open?.runId === run.id && !runs.isActive(run.id)) closeSecret();
  });
  host.on('exit', (who: string) => {
    if (who === 'engine') bar.close('engine_exit');
  });
  runs.on('gate', (runId: string, req) => {
    if (runs.get(runId)?.rehearsal) {
      log.event('main.rehearsal_gate_refused', { runId });
      return void runs.stop(runId).catch(() => {});
    }
    const sendApproval = async (approval: LocalApproval, note?: string) => {
      phoneGate?.close(runId, req.reqId, 'pc');
      runs.approved(runId, note);
      await saveResume().catch(() => {});
      const r = await host.answerGate(approval);
      if (!r.ok) log.event('main.gate_answer_not_ok', { code: r.code ?? '', verdict: r.verdict });
      await runs.onAnswer(runId, r);
    };
    if (req.docType === 'cert' || req.docType === 'gov24') {
      if (gateSelfCheck(req) !== null) return void runs.abortGate(runId, 'gate.self_check');
      return void sendApproval(issueLocalApproval(key, req, 'click'), refreshRuns.has(runId) ? DOC_REFRESH_NOTE : CERT_ISSUE_NOTE);
    }
    if (runs.batchAutoApprove(runId, req)) return void sendApproval(issueLocalApproval(key, req, 'click+batch'), BATCH_AUTO_NOTE);
    const gr = runs.get(runId);
    void phoneGateOf()
      .offer(runId, req, {
        approve: async () => {
          bar.close('remote_approved', req.reqId);
          const name = runs.get(runId)?.counterparty.name ?? '';
          runNotify('gate', runId, '폰에서 승인했어요', `세금계산서${name ? ` ${name}` : ''} 발급을 시작해요`);
          await sendApproval(issueLocalApproval(key, req, 'remote+px'), REMOTE_APPROVED_NOTE);
        },
        deny: async () => {
          phoneIssue?.deniedByPhone(runId);
          await runs.stop(runId).catch((e: Error) => log.event('main.phone_deny_stop_failed', { error: e.message.slice(0, 80) }));
        },
      })
      .catch((e: Error) => log.event('main.phone_gate_offer_failed', { error: e.message.slice(0, 80) }));
    const offer = runs.batchOffer(runId);
    const manyShown = !!offer && batchAllowed(req);
    if (gr) runNotify('gate', runId, '승인이 필요해요', manyShown ? `세금계산서 ${offer.count}건, ${gr.counterparty.name} 외 ${offer.count - 1}건` : `세금계산서 ${gr.counterparty.name} ${wonText(gr.total)}`);
    void (async () => {
      const auth = gr?.cert?.portal === 'gov24' || (gr?.auth === SIGN_LABEL.cert && (await certMemory.has())) ? undefined : gr?.auth;
      if (runs.get(runId)?.status !== 'waiting') return;
      const o = await bar.open(req, auth, offer);
      if (o.decision === 'approve') {
        if (!verifyLocalApproval(key, o.approval)) return runs.abortGate(runId, 'answer.rejected');
        if (offer && o.batch === offer.count && !runs.batchApproved(runId, offer)) send({ type: 'say', text: BATCH_CHANGED_NOTE });
        await sendApproval(o.approval);
      } else if (o.reason === 'stopped') {
        await runs.stop(runId).catch((e: Error) => log.event('main.card_stop_failed', { error: e.message.slice(0, 80) }));
      } else if (o.reason === 'load_failed') await runs.abortGate(runId, 'bar.load_failed');
      else if (o.reason === 'busy') log.event('main.gate_while_open');
    })();
  });

  let incidentOpen: string | null = null;
  const showAttest = (runId: string) => {
    const req = runs.attestFor(runId);
    if (!req || incidentOpen !== runId || bar.visible) return;
    void bar.openAttest(req).then(async (o) => {
      if (o.decision !== 'attest') {
        if (o.reason === 'load_failed') log.event('main.attest_bar_load_failed');
        if (o.reason === 'dismissed' && incidentOpen === runId) incidentOpen = null;
        return;
      }
      if (!verifyLocalAttestation(key, o.attestation) || o.attestation.attestReqId !== req.attestReqId) return log.event('main.attest_self_check_failed');
      runs.attestUsed(runId, req.attestReqId);
      const r = await host.answerAttest(o.attestation);
      if (!r.ok) log.event('main.attest_answer_not_ok', { code: String(r.code ?? ''), verdict: r.verdict });
      runs.onAttestAnswer(runId, r);
    });
  };
  const incidents = {
    open(id: string): { ready: boolean } {
      if (!runs.get(id)?.inDoubt) throw new Error('not_in_doubt');
      if (incidentOpen && incidentOpen !== id) bar.closeAttest('card_switched', { runId: incidentOpen });
      incidentOpen = id;
      showAttest(id);
      return { ready: !!runs.attestFor(id) };
    },
    close(id: string): { ok: true } {
      if (incidentOpen === id) incidentOpen = null;
      bar.closeAttest('card_closed', { runId: id });
      return { ok: true };
    },
  };
  runs.on('attest-ready', (runId: string) => showAttest(runId));
  runs.on('attest-withdrawn', (_runId: string, attestReqId: string, reason: string) => bar.closeAttest(`withdrawn.${reason}`, { attestReqId }));
  bar.on('hidden', (_reason: string, kind: string) => {
    if (kind === 'gate' && incidentOpen) setTimeout(() => incidentOpen && showAttest(incidentOpen), 0);
  });

  let daemon: DaemonHost | null = null;
  const liveNotices = new Set<Notification>();
  const showOsNotification: ShowNotification = (t, onClick) => {
    if (!Notification.isSupported()) throw new Error('notify_unsupported');
    const n = new Notification({ title: t.title, body: t.body });
    liveNotices.add(n);
    n.on('click', () => {
      liveNotices.delete(n);
      onClick();
    });
    n.on('close', () => liveNotices.delete(n));
    n.show();
  };
  const runNotify = (kind: 'gate' | 'turn' | 'end', runId: string, title: string, body: string) => {
    if (win.isDestroyed() || (win.isFocused() && win.isVisible() && !win.isMinimized())) return;
    const key: NotifyKey = kind === 'end' ? 'os.end' : 'os.gate';
    if (!notifyOn(key)) return log.event('main.run_notify', { kind, off: true });
    const shown = body.slice(0, 120);
    try {
      showOsNotification({ title, body: shown }, () => {
        if (win.isDestroyed()) return;
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
        send({ type: 'open', to: 'run', id: runId });
      });
      noteShown(key, shown ? `${title}, ${shown}` : title);
      log.event('main.run_notify', { kind });
    } catch (e) {
      log.event('main.run_notify_failed', { error: (e as Error).message.slice(0, 60) });
    }
  };
  const resumeStore = new RunResumeStore({ save: (value) => host.rpc('resume.save', { value }), take: () => host.rpc('resume.take', {}) });
  let restored = false;
  const saveResume = async (): Promise<void> => {
    if (!restored) return;
    const work = pendingWork(
      runs.list(),
      (r) => runs.batchWaiting(r),
      (id) => cps.find((c) => c.id === id),
      (r) => runs.followed(r.id),
    );
    await resumeStore.save({ ...work, phone: phoneIssue?.saved() ?? [] }, Date.now());
  };
  runs.on('update', () => void saveResume());
  runs.on('created', () => queueMicrotask(() => void saveResume()));
  const restoreRuns = async () => {
    if (restored) return;
    restored = true;
    const work = await resumeStore.take(Date.now());
    const gone = { items: work.items.filter((it) => !runs.get(it.from)), approved: work.approved.filter((a) => !runs.get(a.from)) };
    void saveResume();
    const { items, unsure } = resumePlan(gone, gone.items.length || gone.approved.length ? await pastNow() : []);
    if (work.phone) phoneIssueOf().restore(work.phone);
    runs.restoreCerts(work.certs.filter((c) => !runs.get(c.from)));
    runs.restoreUnsure(unsure);
    issueCheck?.back();
    const first = items.length ? runs.restore(items) : null;
    phoneIssue?.dropGone();
    if (!items.length) return;
    pushBoard();
    if (!first || (onb && !onb.done)) return;
    try {
      await needLogin();
    } catch {
      return log.event('main.restore_prepare_skipped', { why: 'login' });
    }
    prepareNow(first.id).catch((e: Error) => log.event('main.restore_prepare_failed', { code: e.message.slice(0, 60) }));
  };
  const wonText = (n: number) => `${Number(n).toLocaleString('ko-KR')}원`;
  /**
   * 앱이 들고 있던 홈택스 로그인이 연장 중에 풀렸으면 같은 인증서로 다른 곳(사장님 브라우저 등)이 로그인한 것이다.
   * 그때는 미리 로그인으로 되찾지 않고 다음 발급이 시작될 때까지 기다린다. 되찾으면 그쪽이 이중 로그인으로 끊긴다(11-25).
   */
  let hometaxHeld = false;
  let hometaxYielded = false;
  const runLast = new Map<string, string>();
  const settlingRuns = new Set<string>();
  runs.on('update', (r: RunView) => {
    const prev = runLast.get(r.id);
    runLast.set(r.id, r.status);
    if (r.status === 'preparing' && prev !== 'preparing') hometaxYielded = false;
    if (r.settling) settlingRuns.add(r.id);
    else if (settlingRuns.delete(r.id)) setTimeout(() => void prewarmForm('run_end'), 3_000).unref();
    if (prev === r.status || r.discarded) return;
    const what = r.cert ? r.cert.name : `세금계산서 ${r.counterparty.name} ${wonText(r.total)}`;
    if (r.status === 'turn') return runNotify('turn', r.id, '홈택스에서 할 일이 있어요', r.turn?.text ?? what);
    if (!['done', 'attention', 'stopped'].includes(r.status) || !prev || prev === 'draft') return;
    if (!r.inDoubt) setTimeout(() => void prewarmForm('run_end'), 3_000).unref();
    if (r.batch) {
      const all = runs.batchRuns(r.batch.id);
      if (runs.batchOpen(r.batch.id)) return;
      const done = all.filter((x) => x.status === 'done').length;
      return runNotify('end', all[0]!.id, done === all.length ? `${all.length}건 모두 발급했어요` : `${all.length}건 중 ${done}건 발급했어요`, all.map((x) => `${x.counterparty.name} ${x.status === 'done' ? '발급' : x.status === 'draft' ? '남음' : '멈춤'}`).join(', '));
    }
    if (r.rehearsal) return runNotify('end', r.id, '예행을 마쳤어요', '승인 직전까지 갔고 발급하지 않았어요');
    if (r.status === 'done') return runNotify('end', r.id, '발급했어요', `${what}${r.result?.approvalNo ? `, 승인번호 ${r.result.approvalNo}` : ''}`);
    if (r.inDoubt && !r.cert) return;
    runNotify('end', r.id, r.status === 'attention' ? '확인이 필요해요' : '멈췄어요', `${what}, ${r.stoppedNote ?? ''}`);
  });
  let updater: UpdateHost | null = null;
  let screenLocked = false;
  const UPDATE_AWAY_SEC = 30 * 60;
  const UPDATE_QUIT_GRACE_MS = 2 * 60_000;
  const REGISTRY_EVERY_MS = 15 * 60_000;
  const HOMETAX_KEEPALIVE_MS = 10 * 60_000;
  const DOC_REFRESH_EVERY_MS = 60 * 60_000;
  const BANK_DAILY_CHECK_MS = 30 * 60_000;
  let registryAt = 0;
  /** 레지스트리 동기화가 알려 준, 이 PC에 받아 둔 제품 플레이북. 첫 동기화 전에는 모른다(null). */
  let installedPkgs: ReadonlySet<string> | null = null;
  const localPlaybooks = !!fixture || (!app.isPackaged && !!process.env.SAX_DEV_PACKAGES);
  const amendReady = (): boolean => !!fixture || installedPkgs?.has(AMEND_PLAYBOOK) === true;
  let registryInflight: Promise<void> | null = null;
  const remoteKill = new RemoteKillSwitch(
    () => host.rpc('db.query.registry.remote', {}),
    (k) => {
      log.event('main.remote_policy', { min: k.minProtocol, off: [...k.off].sort().join(',') });
      phoneLink?.remoteChanged();
      if (!remoteKill.allows('pairing')) pairHost?.cancel();
    },
  );
  const registrySync = (why: string): Promise<void> => {
    if (fixture) return Promise.resolve();
    return (registryInflight ??= host
      .rpc('registry.sync', {})
      .then(
        (r) => {
          const x = (r ?? {}) as { index?: unknown; policy?: unknown; packages?: Record<string, unknown>; installed?: unknown; reached?: unknown };
          if (x.reached === true) registryAt = Date.now();
          if (Array.isArray(x.installed)) installedPkgs = new Set(x.installed.filter((v): v is string => typeof v === 'string'));
          log.event('main.registry_sync', { why, index: String(x.index ?? ''), policy: String(x.policy ?? ''), h01: String(x.packages?.['hometax.invoice.issue'] ?? '') });
          void remoteKill.refresh().catch((e: unknown) => log.event('main.remote_policy', { result: String((e as Error)?.message ?? 'failed').slice(0, 60) }));
        },
        (e: unknown) => log.event('main.registry_sync', { why, result: String((e as Error)?.message ?? 'failed').slice(0, 60) }),
      )
      .finally(() => (registryInflight = null)));
  };
  const registryFresh = async (): Promise<void> => {
    if (fixture || Date.now() - registryAt < REGISTRY_EVERY_MS) return;
    let t: NodeJS.Timeout | undefined;
    await Promise.race([registrySync('run'), new Promise<void>((r) => (t = setTimeout(r, 10_000)))]);
    clearTimeout(t);
  };
  const registryTimer = setInterval(() => void registrySync('timer'), REGISTRY_EVERY_MS);
  registryTimer.unref();
  const keepHometax = async (why: string) => {
    if (!eb || runs.list().some((r) => r.status === 'preparing' || r.status === 'issuing' || r.settling === true || r.approvedPending === true || r.handoff?.afterGate === true)) return;
    const result = await eb.keepSession().catch(() => 'error');
    if (result === 'extended') hometaxHeld = true;
    if (result !== 'none') log.event('main.hometax_keepalive', { why, result });
    if (result !== 'none') void prewarmForm(why).finally(() => result === 'extended' && olderDay !== kstToday(Date.now()) && reverify());
    else void warmLogin(why);
  };
  const WARM_GAP_MS = 30 * 60_000;
  const WARM_PER_DAY = 4;
  let warm: { runId: string; stopping: boolean; ended: Promise<void> } | null = null;
  const warmed = { at: 0, day: '', n: 0 };
  /**
   * 미리 로그인: 인증서 비밀번호를 기억하고 있을 때만, 쉬는 동안 홈택스에 로그인해 발급 화면까지 가 둔다(대표 결정 2026-11-23).
   * 간편인증은 폰 승인이 필요해서 하지 않는다. 30분에 한 번, 하루 네 번까지.
   */
  const warmLogin = async (why: string): Promise<void> => {
    if (hometaxYielded) return;
    if (fixture || !eb || warm || profile !== 'business' || profiles().business.auth !== SIGN_LABEL.cert) return;
    if (setupBlocked()) return;
    if (runs.anyActive() || reverifying || screenLocked || reportSync?.running) return;
    const now = Date.now();
    const day = new Date(now).toDateString();
    if (warmed.day !== day) Object.assign(warmed, { day, n: 0 });
    if (now - warmed.at < WARM_GAP_MS || warmed.n >= WARM_PER_DAY) return;
    if (!(await certMemory.has())) return;
    if (runs.anyActive() || warm) return;
    Object.assign(warmed, { at: now, n: warmed.n + 1 });
    const runId = `warm-${now.toString(36)}`;
    let capped = false;
    const ended = new Promise<void>((resolve) => {
      const done = (result: string) => {
        clearTimeout(cap);
        host.removeListener('run', on);
        host.removeListener('exit', gone);
        void host.control('run.end', { runId }).catch(() => {});
        warm = null;
        if (result !== 'warm.ready') warmed.at = 0;
        else hometaxHeld = true;
        log.event('main.warm_login', { why, result: result.slice(0, 60) });
        resolve();
      };
      const cap = setTimeout(() => {
        capped = true;
        void host.rpc('run.stop', { runId }).catch(() => {});
      }, 120_000);
      const on = (e: { type?: string; runId?: string; status?: string; code?: string }) => {
        if (e.runId === runId && e.type === 'end') done(capped ? 'timeout' : (e.code ?? e.status ?? 'end'));
      };
      const gone = (who: string) => {
        if (who === 'engine') done('engine_exit');
      };
      host.on('run', on);
      host.on('exit', gone);
      host
        .control('run.begin', { runId, trigger: 'local' })
        .then(() => (warm?.stopping ? done('yielded') : host.rpc('run.warm', { runId })))
        .catch((e: Error) => done(String(e?.message ?? 'failed')));
    });
    warm = { runId, stopping: false, ended };
  };
  const stopWarm = async (): Promise<void> => {
    const w = warm;
    if (!w) return;
    w.stopping = true;
    await host.rpc('run.stop', { runId: w.runId }).catch(() => {});
    await w.ended;
  };
  let prewarmDay = '';
  const prewarmForm = async (why: string) => {
    if (fixture || runs.list().some((r) => ['preparing', 'waiting', 'issuing', 'turn'].includes(r.status) || r.settling === true || r.approvedPending === true || r.handoff?.afterGate === true)) return;
    const day = new Date().toDateString();
    const r = (await host.rpc('run.prewarm', { force: prewarmDay !== '' && prewarmDay !== day }).catch(() => null)) as { result?: string } | null;
    const result = String(r?.result ?? 'error');
    if (result === 'ok' || result === 'already') prewarmDay = day;
    if (result !== 'already' && result !== 'no_page' && result !== 'busy') log.event('main.prewarm', { why, result });
    if (result === 'logged_out' && hometaxHeld) {
      hometaxHeld = false;
      hometaxYielded = true;
      log.event('main.warm_login_yield', { why });
      return;
    }
    if (result === 'logged_out' || result === 'no_page' || result === 'elsewhere') void warmLogin(why);
  };
  const keepTimer = setInterval(() => void keepHometax('timer'), HOMETAX_KEEPALIVE_MS);
  keepTimer.unref();
  setTimeout(() => void keepHometax('start'), 8_000).unref();
  const onResume = () => {
    hometaxHeld = false;
    void keepHometax('resume');
    void registrySync('resume').then(() => {
      void updater?.check();
    });
    daemon?.requestReload();
  };
  let onb: OnboardingFlow | null = null;
  let onbShow = true;
  const onbStore = new EngineOnboardingStore((m, p) => host.rpc(m, p));
  const legacyOnbFile = path.join(appPaths(root ?? defaultAppRoot()).userData, 'onboarding-state.json');
  const bizCertPorts: BizCertReadPorts = {
    pick: () => pickFileBytes([{ name: '사업자등록증(PDF/사진)', extensions: ['pdf', 'png', 'jpg', 'jpeg'] }], win),
    pdfText: async (b, o) => (o.forceOcr ? (await pdfOcr(b, {})).text : (await parsePdfInSandbox(b, { ocrPages: 0 })).text),
    imageText: async (b) => (await osText(b, 'image')) ?? (await ocrImageInSandbox(b, { mode: 'document' })).text,
    parse: (text) => host.rpc('bizcert.parse', { text }),
    log: (n, d) => log.event(n, d),
  };
  const certNames = new Map<string, string>();
  const bizFind = new BizFind({
    rpc: (m, p) => host.rpc(m, p),
    control: (m, p) => host.control(m, p),
    onRun: (cb) => {
      const gone = (who: string) => {
        if (who === 'engine') cb({ type: 'end', status: 'failed', code: 'engine_exit' });
      };
      host.on('run', cb);
      host.on('exit', gone);
      return () => {
        host.removeListener('run', cb);
        host.removeListener('exit', gone);
      };
    },
    busy: () => runs.anyActive() || !!warm || !!reverifying || !!reportSync?.running,
    log: (n, d) => log.event(n, d),
  });
  const onbExternal: OnboardingExternal = fixture
    ? dev!.onboarding()
    : {
        recognizeBizCert: () => readBizCert(bizCertPorts),
        checkBizNo: engineBizCheck((m, p) => host.rpc(m, p), (n, d) => log.event(n, d)),
        consentConfig: async () => structuredClone(CONSENT_CONFIG),
        findCerts: () => listNpkiCerts((m, p) => host.control(m, p), (der) => certInfoInSandbox(der), { today: kstToday(Date.now()), log: (n, d) => log.event(n, d), names: certNames }),
        certName: async (id) => {
          if (!certNames.has(id)) await onbExternal.findCerts();
          return certNames.get(id) || null;
        },
        findBiz: async (certId) => {
          const name = await onbExternal.certName!(certId);
          return name ? bizFind.run(name) : { result: 'failed', code: 'no_cert_name' };
        },
      };
  const onbPorts = onboardingPorts(onbExternal, onbStore, refresh);
  const cpBook = new CounterpartyBook(
    (m, p) => host.rpc(m, p),
    fixture
      ? async () => ({ ...dev!.cpCert })
      : async () => {
          let picked = false;
          const pick = async () => {
            const b = await bizCertPorts.pick();
            picked = b !== null;
            return b;
          };
          return (await readBizCert({ ...bizCertPorts, pick })) ?? (picked ? 'unreadable' : null);
        },
  );
  const editLog = new ProfileEditLog(appPaths(root ?? defaultAppRoot()).userData);
  const editor = new ProfileEditor({
    list: async () => (await host.rpc('db.query.profiles.list')) as DbProfile[],
    upsert: async (row) => (await host.rpc('profile.upsert', row)) as DbProfile,
    checkBizNo: (n) => onbExternal.checkBizNo(n),
    saved: async (biz, changed) => {
      try {
        if (onb?.done) await onb.syncBiz(biz);
      } finally {
        if (changed.length) editLog.add({ at: new Date().toISOString(), kind: 'business', fields: changed });
        log.event('main.profile_edit', { fields: changed.join('.') || 'none' });
        await refresh();
        pushBoard();
      }
    },
  });
  const readOwnCert = async (): Promise<BizFields | 'unreadable' | null> => {
    if (fixture) return onbExternal.recognizeBizCert();
    let picked = false;
    const pick = async () => {
      const b = await bizCertPorts.pick();
      picked = b !== null;
      return b;
    };
    return (await readBizCert({ ...bizCertPorts, pick })) ?? (picked ? 'unreadable' : null);
  };
  let readingCert = false;
  const keepItem = async (runId: string) => {
    const r = runs.get(runId);
    if (!r || r.rehearsal || r.itemGuessed || !r.item) return;
    const cp = cps.find((c) => c.id === r.counterparty.id);
    if (!cp || cp.item) return;
    try {
      await cpBook.setFirstItem(cp.id, r.item);
      await refresh();
      runs.say(r.id, `이 품목을 ${cp.name} 품목으로 남겼어요`);
      log.event('main.item_kept', { result: 'ok' });
    } catch (e) {
      log.event('main.item_kept', { result: (e as Error).message === 'bad_item_name' ? 'bad_item_name' : 'failed' });
    }
  };
  const intent: IntentResolver = opts.intent ?? engineIntentResolver((m, p) => host.rpc(m, p));
  const chatReply: ChatResponder = opts.chat ?? engineChatResponder((m, p) => host.rpc(m, p));
  /** 이번 주 대화 사용량({percent, resetAt}). 렌더러 처리기는 엔진 RPC를 직접 부르지 않는다(h01). */
  const chatUsage = () => host.rpc('chat.usage', {});
  let agentCreated: RunView[] = [];
  let lockAfter = false;
  const phoneApprove = async (on: boolean): Promise<'no_phone' | undefined> => {
    if (on && !sendByUser) throw new Error('gesture_required');
    await accountInit();
    const pairs = phoneLink?.list() ?? [];
    if (!pairs.length) return 'no_phone';
    for (const x of pairs) await (on ? phoneLink!.allowPx(x.pairId) : phoneLink!.revokePx(x.pairId));
    log.event('main.agent_phone_approve', { on, phones: pairs.length });
    return undefined;
  };
  const bankWebConnect = async (p: Record<string, unknown>) => (await bank.call('bank.consent', { version: BANK_CONSENT_VERSION }), host.rpc('bankWeb.connect', { bank: p.bank, account: p.account, accountId: p.accountId }));
  const bankWebRegister = (p: Record<string, unknown>) => host.rpc('bankWeb.register', { bank: p.bank, account: p.account, method: p.method, loginId: p.loginId });
  const bankChatDeps = (withTabs: boolean): BankChatDeps => ({
    tabs: () => {
      if (!withTabs) return [];
      const st = web.state();
      return [...st.tabs.filter((t) => t.id === st.active), ...st.tabs.filter((t) => t.id !== st.active)].map((t) => t.url);
    },
    accounts: async () => (await bank.call('db.query.bank.accounts')) as Awaited<ReturnType<BankChatDeps['accounts']>>,
    supported: async (b) => ((await host.rpc('bankWeb.methods', { bank: b })) as { quick?: unknown } | null)?.quick === true,
    refresh: async (accountId) => void (await bank.call('bank.refresh', { accountId })),
  });
  const agentReads = agentPorts({
    rpc: (m, p) => (m === 'chat.step' && opts.agent ? opts.agent.step(p as unknown as StepParams) : m === 'chat.route' && opts.agent?.route ? opts.agent.route(p) : m === 'db.query.runs.history' && opts.agent?.history ? opts.agent.history(p) : host.rpc(m, p)),
    route: CHAT_REACTIONS_ON && (!opts.agent || !!opts.agent.route),
    onReaction: (reaction) => send({ type: 'chat-reaction', reaction }),
    profileId: () => businessId,
    runs,
    setupMissing: setupBlocked,
    onCreated: (run) => agentCreated.push(run),
    receivables: () => bank.receivables(),
    payables: () => bank.payables(),
    invoices: (kind, month) => bank.invoices(kind, month),
    cashFlow: (month) => bank.cashFlowValues(month),
    vat: () => bank.vat(),
    report: (month, months) => bank.report(month, months),
    outsideSales: (counterpartyId) => bank.outsideSales(counterpartyId),
    onProgress: (phase: AgentPhase) => send({ type: 'chat-progress', phase }),
    amendReady,
    setRemarks: async (ids, remark) => {
      await host.rpc('counterparty.setRemark', { ids, remark });
      await refresh();
    },
    checkBiz: async (ids) => {
      const r = (await host.rpc('counterparty.status', { ids })) as { counterparties: unknown[]; code: string | null };
      if (r.code) log.event('chat.biz_check_partial', { code: r.code, asked: ids.length, answered: r.counterparties.length });
      await refresh();
    },
    documents: async () => (await listDocs()).filter((d) => d.kind !== '세금계산서' && !d.deleted).map((d) => ({ id: d.id, name: d.name, code: d.code ?? null, issuedOn: d.issuedOn, printable: !d.ext || PRINTABLE.has(d.ext.toLowerCase()) })),
    myBusiness: () => (business ? { name: business.name, email: business.email || null } : null),
    bizStatus: async (bizNo) => {
      try {
        const r = (await host.rpc('bizverify.statusMany', { bizNos: [bizNo] })) as { statuses?: Array<{ bizNo?: unknown; statusCode?: unknown; closedAt?: unknown }>; code?: string | null };
        const x = r.statuses?.find((v) => v.bizNo === bizNo);
        if (!x) {
          log.event('chat.biz_status_missing', { code: String(r.code ?? 'none').slice(0, 40) });
          return null;
        }
        const state = ({ '01': 'active', '02': 'paused', '03': 'closed', '': 'unregistered' } as const)[String(x.statusCode) as '01' | '02' | '03' | ''];
        if (!state) {
          log.event('chat.biz_status_missing', { code: 'status_code' });
          return null;
        }
        const closed = /^(\d{4})(\d{2})(\d{2})$/.exec(String(x.closedAt ?? ''));
        return { state, closedOn: closed ? `${closed[1]}-${closed[2]}-${closed[3]}` : null };
      } catch (e) {
        log.event('chat.biz_status_failed', { code: (e as Error).message.slice(0, 60) });
        return null;
      }
    },
    reportPdf: async (month) => {
      try {
        const file = await makeReportPdf(month, 1);
        return { name: path.basename(file), pages: pdfPageCount(await fs.readFile(file)) };
      } catch (e) {
        log.event('chat.report_pdf_failed', { code: (e as Error).message.slice(0, 60) });
        return null;
      }
    },
    setting: async (key, value, doc) => {
      if (key === 'vat_default') return setVatDefault(value as Vat);
      if (key === 'phone_approve') return phoneApprove(value === 'on');
      if (key !== 'doc_refresh') return setNotify(key, value === 'on');
      if (!doc) throw new Error('cert.unknown_doc');
      const r = await setRefresh(doc, value === 'on');
      return value === 'on' && !r.auto ? 'refresh_manual' : undefined;
    },
    reportSync: async () => {
      if (!sendByUser) throw new Error('gesture_required');
      if (reportSync?.running) return 'running';
      const login = await reportLogin();
      if (login === 'setup') return 'setup';
      if (login !== 'ready' && login !== 'simple_auth') return 'screen';
      if (reportBlocked()) return 'busy';
      if (warm) await stopWarm();
      void reportSync!.start('human', { consent: true }).then((result) => log.event('main.agent_report_sync', { result }));
      return login === 'simple_auth' ? 'simple' : 'started';
    },
    lockAfterTurn: () => {
      lockAfter = true;
    },
    again: async (counterpartyId) => againFor(await issuedInvoices(), kstToday(Date.now()).slice(0, 7), counterpartyId),
    promise: async (counterpartyId, on) => {
      const rows = await bank.promise(counterpartyId, on);
      pushBoard();
      return rows;
    },
    depositMatch: (counterpartyId, name) => bank.depositMatch(counterpartyId, name),
    canChangePin: () => lockHost.view().pin,
    canPair: () => opts.remote?.pairing !== false && !!opts.remote?.cloud && !!account.device(),
    authChoices: () => authChoices(),
    bank: (said) => bankStart(bankChatDeps(true), said),
    background: () => [...(reportSync?.running ? (['report'] as const) : []), ...(reverifying ? (['reverify'] as const) : []), ...(warm ? (['login'] as const) : [])],
    stopBackground: async (job) => {
      if (job === 'report') await reportSync?.stop();
      else if (job === 'login') await stopWarm();
    },
    boardFacts: async () => {
      const today = kstToday(Date.now());
      const count = (kind: BoardItem['kind']) => boardShown.filter((x) => x.kind === kind).length;
      const accounts = await bank.call('db.query.bank.accounts').then((a) => (Array.isArray(a) ? a.length > 0 : null), () => null);
      const payroll = businessId ? await host.rpc('db.query.payroll.enabled', { profileId: businessId }).then((r) => (typeof (r as { enabled?: unknown })?.enabled === 'boolean' ? (r as { enabled: boolean }).enabled : null), () => null) : null;
      return {
        payroll,
        inbox: boardKnown
          ? {
              count: { invoice: count('invoice'), doc: count('doc'), recv: count('recv'), deposit: count('deposit'), bank: count('bank') },
              again: againCps(boardShown),
              docs: boardShown.flatMap(({ target: t }) => {
                const code = t.to === 'doc' ? boardDocs.find((d) => d.id === t.id)?.code : undefined;
                return code ? [code] : [];
              }),
            }
          : null,
        bank: accounts,
        phone: pairedPhones() > 0,
        tabs: boardTabs(web.state().tabs, web.state().active),
        certsToday: boardDocs.flatMap((d) => {
          const code = d.kind === '증명서' && d.issuedOn === today ? d.code : undefined;
          return code ? [code] : [];
        }),
      };
    },
  });
  const agent = new AgentChat(agentReads);
  const finishReply = (reply: ReturnType<typeof interpret>, via: 'model' | 'offline', note: string | null, sent: SentTo[], prepare = sendByUser) => {
    if (reply.kind === 'draft') {
      reply.run.interp = via;
      reply.run.sent = sent;
      pushBoard();
      if (prepare) autoPrepare(reply.run.id);
    }
    return { ...reply, via, note, sent };
  };
  // 대량 발급(ADR-059): 거래처 휴폐업 조회와 거래처 맞추기. 조회한 상태는 10분 동안 다시 묻지 않는다.
  const statusSeen = new Map<string, { code: BizStatusCode | '01'; at: number }>();
  const bizStatus = async (bizNos: string[]): Promise<Record<string, BizStatusCode>> => {
    const now = Date.now();
    const want = [...new Set(bizNos)].filter((b) => !(now - (statusSeen.get(b)?.at ?? -Infinity) < 10 * 60_000));
    if (want.length) {
      try {
        const r = (await host.rpc('bizverify.statusMany', { bizNos: want })) as { statuses?: unknown; code?: string | null };
        const got = statusMap(r);
        const answered = new Set(Array.isArray(r?.statuses) ? (r.statuses as Array<{ bizNo?: unknown }>).map((x) => String(x?.bizNo ?? '')) : []);
        for (const b of want) if (answered.has(b)) statusSeen.set(b, { code: got[b] ?? '01', at: now });
        if (r?.code) log.event('bulk.status_partial', { code: String(r.code).slice(0, 40), asked: want.length, answered: answered.size });
      } catch (e) {
        log.event('bulk.status_failed', { code: (e as Error).message.slice(0, 60), asked: want.length });
      }
    }
    const out: Record<string, BizStatusCode> = {};
    for (const b of bizNos) {
      const c = statusSeen.get(b)?.code;
      if (c === '02' || c === '03' || c === '') out[b] = c;
    }
    return out;
  };
  const bulkCounterparty = async (row: IssueRow): Promise<Counterparty> => {
    const known = (row.cpId && cps.find((c) => c.id === row.cpId && c.bizNo === row.bizNo)) || cps.find((c) => c.bizNo === row.bizNo);
    if (known) return known;
    await cpBook.save({ name: row.name, bizNo: row.bizNo });
    await refresh();
    const made = cps.find((c) => c.bizNo === row.bizNo);
    if (!made) throw new Error('bulk.counterparty_failed');
    log.event('bulk.counterparty_added', {});
    return made;
  };
  const startBulkSheet = async (rows: IssueRow[]): Promise<unknown> => {
    log.event('bulk.sheet_not_ready', { rows: rows.length });
    throw new Error(rows.length > EACH_MAX ? 'bulk.sheet_not_ready' : 'bulk.rows_not_each');
  };
  let sendByUser = false;
  const autoPrepare = (id: string) => {
    const r = runs.get(id);
    if (!r || r.status !== 'draft' || (!r.cert && !String(r.item ?? '').trim())) return;
    setImmediate(() => {
      log.event('main.prepare_auto', {});
      if (queueIfBusy(id)) return;
      prepareNow(id).catch((e: Error) => log.event('main.prepare_auto_failed', { code: e.message.slice(0, 60) }));
    });
  };
  let nextUp: string | null = null;
  const queueIfBusy = (id: string): boolean => {
    const active = runs.activeRun();
    const d = runs.get(id);
    if (!active || !d || active.id === id) return false;
    if (!active.cert && !d.cert && active.counterparty.id === d.counterparty.id && active.supply === d.supply && active.item === d.item && active.vat === d.vat && active.email.value === d.email.value) {
      log.event('main.prepare_same', {});
      runs.say(id, SAME_NOTE);
      return true;
    }
    if (nextUp && nextUp !== id) {
      runs.unsay(nextUp, QUEUED_NOTE);
      runs.markStarting(nextUp, false);
    }
    nextUp = id;
    runs.markStarting(id, true);
    if (runs.replaceable(active.id) && active.counterparty.id === d.counterparty.id) {
      log.event('main.prepare_replace', {});
      runs.say(id, REPLACING_NOTE);
      runs.stop(active.id).then(
        () => {
          const prev = runs.get(active.id);
          if (prev) prev.replaced = true;
          runs.say(active.id, REPLACED_NOTE);
        },
        (e: Error) => log.event('main.prepare_replace_failed', { code: e.message.slice(0, 60) }),
      );
    } else {
      log.event('main.prepare_queued', {});
      runs.say(id, QUEUED_NOTE);
    }
    return true;
  };
  runs.on('update', () => {
    if (!nextUp || runs.anyActive()) return;
    const id = nextUp;
    nextUp = null;
    runs.unsay(id, QUEUED_NOTE);
    runs.unsay(id, REPLACING_NOTE);
    if (runs.get(id)?.status !== 'draft') return;
    setImmediate(() => prepareNow(id).catch((e: Error) => log.event('main.prepare_next_failed', { code: e.message.slice(0, 60) })));
  });
  // 준비가 시작을 기다리는 동안(미리 로그인·지난 발급 확인) 같은 건의 [준비]를 다시 눌러도 횟수를 쓰지 않고 그 준비를 이어 준다(대표 지적 2026-11-24).
  const preparing = new Map<string, Promise<unknown>>();
  const prepareNow = (id: string): Promise<unknown> => {
    const going = preparing.get(id);
    if (going) return going;
    const p = prepareOnce(id).finally(() => {
      preparing.delete(id);
      runs.markStarting(id, false);
    });
    preparing.set(id, p);
    return p;
  };
  const prepareOnce = async (id: string) => {
    const now = performance.now();
    if (!prepareRate.take(now)) {
      log.event('main.prepare_throttled', { why: 'rate' });
      throw new Error(`throttled.rate:${Math.max(1, Math.ceil(prepareRate.waitMs(now) / 1000))}`);
    }
    const waitReverify = async () => {
      while (reverifying) {
        runs.say(id, REVERIFY_WAIT_NOTE);
        await reverifying;
        runs.unsay(id, REVERIFY_WAIT_NOTE);
      }
    };
    runs.markStarting(id, true);
    await waitReverify();
    await registryFresh();
    await waitReverify();
    if (warm) {
      runs.say(id, WARM_WAIT_NOTE);
      await stopWarm();
      runs.unsay(id, WARM_WAIT_NOTE);
    }
    // 뒤에서 도는 리포트 받기는 사람이 시작한 일에 자리를 비켜 준다(안 그러면 엔진이 busy로 거절한다, 2026-11-26 대표 지적)
    if (reportSync?.running) {
      log.event('main.report_yield', {});
      await reportSync.stop();
    }
    const r = await runs.prepare(id);
    await keepItem(id);
    return r;
  };
  let remoteKeys: Promise<DesktopKeys> | null = null;
  const keysOf = (): Promise<DesktopKeys> => {
    const f = opts.remote?.keys;
    if (!f) return Promise.reject(Object.assign(new Error('keys'), { code: 'account.keys_unavailable' }));
    remoteKeys ??= f((m, p) => host.control(m, p)).catch((e: unknown) => {
      remoteKeys = null;
      throw e;
    });
    return remoteKeys;
  };
  const dataRoot = root ?? defaultAppRoot();
  const accountClient = opts.remote?.cloud?.account ?? null;
  const passOrigin = opts.remote?.cloud?.accountOrigin ?? CLOUD_ORIGIN;
  const onPassSite = (u: string) => URL.canParse(u) && new URL(u).origin === passOrigin;
  let passSession: Session | null = null;
  const passWindow = (url: string, windowKey: string): PassWindow => {
    if (!passSession) {
      passSession = session.fromPartition('pass');
      hardenSession(passSession);
      NAV_EXEMPT_SESSIONS.add(passSession);
    }
    const s = passSession;
    const w = new BrowserWindow({ parent: win, ...(process.platform === 'darwin' ? { minimizable: false, fullscreenable: false } : { modal: true }), width: 480, height: 720, title: '본인 확인', autoHideMenuBar: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, session: s } });
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    confineNavigation(w.webContents, onPassSite);
    const secure = passOrigin.startsWith('https:');
    void s.cookies
      .set({ url: passOrigin, name: PASS_WINDOW_COOKIE, value: windowKey, path: '/v1/pass/', httpOnly: true, secure, sameSite: secure ? 'no_restriction' : 'lax' })
      .then(() => w.loadURL(url))
      .catch((e: Error) => log.event('main.pass_window', { error: e.message.slice(0, 80) }));
    const withMain = () => {
      if (!win.isVisible()) w.hide();
      else if (!w.isVisible()) w.show();
    };
    win.on('hide', withMain);
    win.on('show', withMain);
    const closed = new Promise<void>((r) =>
      w.on('closed', () => {
        win.off('hide', withMain);
        win.off('show', withMain);
        r();
      }),
    );
    return { closed, close: () => (w.isDestroyed() ? undefined : w.close()) };
  };
  const passFile = (r: string) => new PendingPassFile(appPaths(r).userData, tokenSeal);
  let wipeAsk: PassCheck | null = null;
  /** PASS로 확인한 계정을 이 PC에 들인다. 주인이 다른 계정이면 들이지 않고 지울지 묻는다(ADR-080 결정 6). */
  const admit = async (c: PassCheck): Promise<'signed_in' | 'opened' | 'wipe_ask' | 'failed'> => {
    const who = admission({ base: opts.profiles?.base ?? null, root: dataRoot, accountId: c.accountId, known: account.identity?.accountId ?? null });
    if (who === 'other' || who === 'unknown') {
      wipeAsk = c;
      log.event('main.profile_owner', { result: who });
      return 'wipe_ask';
    }
    if (lockHost.locked) {
      if (!account.device()) afterAccount(await account.signIn(c.session, c.accountId, (await lockHost.binding()).pc, true));
      if (!account.device() || !(await lockHost.openByPass(c.session))) return 'failed';
      setProfileOwner(dataRoot, { accountId: c.accountId });
      return 'opened';
    }
    if (!account.device()) afterAccount(await account.signIn(c.session, c.accountId, (await lockHost.binding()).pc));
    if (!account.device()) return 'failed';
    setProfileOwner(dataRoot, { accountId: c.accountId });
    return 'signed_in';
  };
  const startOverWith = async (c: PassCheck): Promise<void> => {
    const p = opts.profiles;
    if (!p) throw new Error('profile_switch_unavailable');
    if (runs.anyActive()) throw new Error('run_active');
    const next = newProfile(p.base);
    await passFile(next).save(c);
    startOver(p.base, dataRoot, next);
    if (account.device()) await devicesOf().leave().catch(() => log.event('main.profile_wipe', { step: 'leave', result: 'error' }));
    log.event('main.profile_wipe', { step: 'start_over', result: 'ok' });
    p.relaunch();
  };
  const account: DesktopAccount = new DesktopAccount({
    client: opts.remote?.keys ? (opts.remote.cloud?.account ?? null) : null,
    keys: keysOf,
    identity: new RemoteIdentityFile(appPaths(root ?? defaultAppRoot()).userData),
    platform: process.platform === 'darwin' ? 'macos' : 'windows',
    deviceName: opts.remote?.deviceName ?? (process.platform === 'darwin' ? 'Mac PC' : 'Windows PC'),
    seat: () => pcSeat(),
    model: deviceModel,
    pairing: opts.remote?.pairing !== false,
    passed: () => !!profileOwner(dataRoot),
    log: (n, d) => log.event(n, d),
  });
  const afterAccount = <T extends AccountView>(v: T): T => {
    const dev = account.device();
    if (dev) void lockHost.identity(dev.deviceId);
    tellBusiness();
    if (shouldStartPhones({ signedIn: !!account.device(), running: !!phoneLink })) {
      void Promise.resolve(phones()?.start())
        .then(() => syncAwake())
        .catch((e: Error) => log.event('main.phone_link', { step: 'start', result: e.message.slice(0, 40) }));
    }
    return v;
  };
  let toldBusiness: string | null = null;
  tellBusiness = () => {
    const regNo = business?.bizNo?.replace(/\D/g, '');
    const dev = account.device();
    if (!regNo || !dev || account.view().step !== 'signed_in') return;
    const key = `${dev.accountId} ${regNo}`;
    if (toldBusiness === key) return;
    toldBusiness = key;
    dev.tellBusiness(regNo).catch((e: { code?: string }) => {
      toldBusiness = null;
      log.event('main.account_business', { result: e.code ?? 'error' });
    });
  };
  let phoneChanging = false;
  /** 새 번호로 문자 확인을 받아 이 계정의 번호를 바꾼다. 확인하지 않고 창을 닫으면 아무 일도 없다. */
  const changePhone = async (): Promise<void> => {
    const client = accountClient;
    const dev = account.device();
    if (!client || !dev || phoneChanging) return;
    phoneChanging = true;
    try {
      const done = await waitPass({ client, install: await passInstall.tag(), open: passWindow }, (passId) => dev.changePhone(passId).then(() => true));
      log.event('main.account_phone', { result: done ? 'ok' : 'closed' });
      if (done) send({ type: 'phone-changed', error: null });
    } catch (e) {
      const code = (e as { code?: string }).code ?? 'account.pass_failed';
      log.event('main.account_phone', { result: code });
      send({ type: 'phone-changed', error: code });
    } finally {
      phoneChanging = false;
    }
  };
  let accountReady: Promise<unknown> | null = null;
  const accountInit = () =>
    (accountReady ??= account.init().then(async () => {
      const pending = await passFile(dataRoot).take().catch(() => null);
      if (pending && !account.device()) await admit(pending).catch((e: Error) => log.event('main.pass_resume', { result: e.message.slice(0, 40) }));
      tellBusiness();
      return account.view();
    }));
  let gwSeq = 0;
  let gwLog: Array<[number, string]> = [];
  const gwIssuedSince = (n: number) => gwLog.filter(([i]) => i > n).map(([, p]) => p);
  const gwAuth = new GatewayAuthHost({
    device: async () => {
      await accountInit().catch(() => null);
      return account.device();
    },
    log: (n, d) => log.event(n, d),
    onIssued: (path) => {
      gwLog = [...gwLog.slice(-199), [++gwSeq, path]];
    },
    modelAllowed: () => modelOk(),
  });
  host.setGatewayAuth((m) => gwAuth.handle(m));
  const issueLock = new IssueLockHost({
    client: opts.remote?.keys ? (opts.remote.cloud?.account ?? null) : null,
    device: async () => {
      await accountInit();
      return account.device();
    },
    log: (n, d) => log.event(n, d),
  });
  host.setIssueLock((m) => issueLock.handle(m));
  host.setPdfText(async (b) => (await parsePdfInSandbox(b, { ocrPages: 0 })).text);
  host.on('exit', () => void issueLock.release());
  let pairHost: PairingHost | null = null;
  const pairedThisRun: DesktopPairResult[] = [];
  let pairShielded = false;
  const pairShield = (v: PairView) => {
    const on = v.step === 'waiting_phone' || v.step === 'awaiting_sas' || v.step === 'checking';
    if (on === pairShielded || win.isDestroyed()) return;
    pairShielded = on;
    win.setContentProtection(on);
  };
  const pairPush = (v: PairView) => {
    pairShield(v);
    send({ type: 'pair', pair: v });
  };
  const pairing = (): PairingHost => {
    if (pairHost) return pairHost;
    const cloud = opts.remote?.cloud;
    const device = account.device();
    if (opts.remote?.pairing === false) throw new Error('pair_unavailable');
    if (!cloud || !device) throw new Error(device ? 'pair_unavailable' : 'account_required');
    pairHost = new PairingHost({
      account: cloud.account,
      relayHttp: cloud.relay,
      relay: opts.remote?.relayClient ?? wsRelayClient({ host: cloud.relayHost, open: cloud.openSocket, insecureLocal: cloud.insecureLocal }),
      relayHost: cloud.relayHost,
      device,
      keys: keysOf,
      qr: qrSvgDataUrl,
      desktopName: opts.remote?.deviceName ?? (process.platform === 'darwin' ? 'Mac PC' : 'Windows PC'),
      log: (n, d) => log.event(n, d),
      onView: pairPush,
      knownPhone: (id) => !!phones()?.list().some((x) => x.deviceId === id),
      onPaired: (r) => {
        pairedThisRun.push(r);
        const link = phones();
        if (!link) log.event('main.phone_link', { step: 'add', result: account.device() ? 'no_cloud' : 'signed_out' });
        void link?.add(r).catch((e: Error) => log.event('main.phone_link', { step: 'add', result: e.message.slice(0, 40) }));
        void reconcileDevices();
      },
    });
    return pairHost;
  };
  /** 서명 정책이 폰 연결(pairing)을 껐으면 새 연결을 열지 않는다(D08 §9.8). */
  const pairAllowed = async (): Promise<void> => {
    await remoteKill.ready().catch(() => null);
    if (!remoteKill.allows('pairing')) {
      log.event('main.pair', { step: 'policy_off' });
      throw new Error('pair_unavailable');
    }
  };
  const pairReset = () => {
    pairHost?.cancel();
    pairHost = null;
  };
  const billingCall = async <T>(f: (c: AccountClient, auth: DeviceAuth) => Promise<T>): Promise<T> => {
    await accountInit().catch(() => null);
    const cloud = opts.remote?.cloud;
    const device = account.device();
    if (!cloud || !device) throw new Error('account_required');
    try {
      return await f(cloud.account, device.auth);
    } catch (e) {
      if ((e as { code?: string }).code !== 'account.unauthorized') throw e;
      device.clearToken();
      return f(cloud.account, device.auth);
    }
  };
  let phoneLink: PhoneLink | null = null;
  const docPush = new DocPush({
    source: {
      list: async () => (await host.rpc('db.query.docs.phone', {})) as DocPhoneRow[],
      read: async (id) => ((await host.rpc('document.read', { id })) as { bytes: Uint8Array }).bytes,
    },
    log: (n, d) => log.event(n, d),
  });
  // 큐로 온 발급은 거래처 목록을 읽은 뒤에 시작한다. 켜자마자 큐를 비우면 목록이 비어 counterparty_unknown으로 버려진다.
  let markBooted: () => void = () => {};
  const booted = new Promise<void>((r) => (markBooted = r));
  const phoneIssueOf = (): PhoneIssue => {
    phoneIssue ??= new PhoneIssue({
      allows: (f) => remoteKill.allows(f),
      approver: (pairId) => phoneGateOf().canApprove(pairId),
      approveCode: (id) => phoneGate?.codeOf(id),
      counterparty: (ref) => cps.find((c) => c.id === ref) ?? null,
      // 폰이 넣거나 고친 거래처(ADR-066). 장부를 다시 읽고 PC 화면 목록도 새로 그린다.
      putCounterparty: async (sv, o) => {
        const r = await cpBook.saveFromPhone(sv, o);
        if (typeof r === 'string') return r;
        await refresh();
        send({ type: 'docs-reload' });
        log.event('phone.counterparty_saved', { added: r.added });
        return r.id;
      },
      createDraft: (cp, supply, item) => runs.createDraft(cp, supply, 'separate', item),
      setVatDefault: (vat) => setVatDefault(vat, 'phone'),
      createCert: (code, inputs) => runs.createCertDraft(code, inputs),
      certOffered: (code) => runs.certOffered(code),
      createAmend: async (req) => {
        const row = (await agentReads.issued()).find((x) => x.approvalNo === req.original && !x.amendOf);
        const cp = row?.counterpartyId ? cps.find((c) => c.id === row.counterpartyId) : undefined;
        if (!row || !cp || typeof row.supply !== 'number' || typeof row.tax !== 'number') return null;
        const a = row.amend ?? null;
        const src = {
          approvalNo: req.original, issueDate: row.issueDate ?? row.date, issuedOn: row.date, counterpartyId: cp.id, counterpartName: cp.name, counterpartBizNo: cp.bizNo,
          item: row.item ?? cp.item ?? '', supply: row.supply, tax: row.tax, adjusted: a?.adjusted ?? null, cancelled: a?.cancelled ?? false, replaced: a?.replaced ?? false, unconfirmed: a?.unconfirmed ?? false,
        };
        return runs.createAmendFrom(src, req.what, req.values);
      },
      prepare: (id) => prepareNow(id),
      anyActive: () => runs.anyActive(),
      retryCert: (id) => runs.retryCert(id),
      checkIssue: (id) => void issueCheck?.again(id, false).catch(() => {}),
      changed: () => void saveResume(),
      simpleAuth: (id, op, d) => runs.simpleAuth(id, op, d),
      address: { read: (id) => runs.address(id), find: (id, search) => runs.findAddress(id, search), pick: (id, road, detail) => runs.pickAddress(id, road, detail), stop: (id) => runs.stop(id) },
      get: (id) => runs.get(id),
      onDraft: () => pushBoard(),
      held: (d) => runs.emit('update', d),
      keyHolder: (pairId) => !!phoneLink?.px(pairId),
      cmds: new CmdLog(path.join(appPaths(root ?? defaultAppRoot()).userData, 'remote-cmds.json')),
      log: (n, d) => log.event(n, d ?? {}),
      wake: (pairId, kind) => void phoneWaker.wake(pairId, kind),
    });
    return phoneIssue;
  };
  const wakeClient = opts.remote?.keys ? (opts.remote.cloud?.account ?? null) : null;
  const phoneWaker = new PhoneWaker({
    deviceOf: (pairId) => phoneLink?.deviceOf(pairId) ?? null,
    call: wakeClient
      ? async (deviceId, kind) => {
          const d = account.device();
          if (!d) throw Object.assign(new Error('account'), { code: 'account.signed_out' });
          try {
            return await wakeClient.wakePhone(d.auth, deviceId, kind);
          } catch (e) {
            if ((e as { code?: unknown }).code !== 'account.unauthorized' && (e as { code?: unknown }).code !== 'push.unauthorized') throw e;
            d.clearToken();
            return wakeClient.wakePhone(d.auth, deviceId, kind);
          }
        }
      : null,
    log: (n, d) => log.event(n, d),
  });
  const approvalLog = new ApprovalLog(path.join(appPaths(root ?? defaultAppRoot()).userData, 'remote-approvals.json'));
  const approvedAt = new Map<string, number>();
  void approvalLog.lastByPhone().then((m) => {
    for (const [pairId, at] of m) approvedAt.set(pairId, Math.max(approvedAt.get(pairId) ?? 0, at));
  });
  const phoneGateOf = (): PhoneGate => {
    phoneGate ??= new PhoneGate({
      px: (pairId) => phoneLink?.px(pairId) ?? null,
      tracked: (id) => phoneIssue?.trackedOf(id) ?? null,
      adopt: (id) => {
        const approver = runs.get(id)?.batch ? undefined : recentApprover(phoneLink?.list() ?? [], approvedAt);
        return approver ? phoneIssueOf().adopt(id, approver.pairId) : null;
      },
      release: (id) => phoneIssue?.release(id),
      poke: (id) => phoneIssue?.poke(id),
      wake: (pairId, kind) => void phoneWaker.wake(pairId, kind),
      attached: (pairId) => phoneWaker.forget(pairId),
      approvals: {
        put: async (row) => {
          await approvalLog.put(row);
          approvedAt.set(row.pairId, row.at);
        },
      },
      log: (n, d) => log.event(n, d ?? {}),
    });
    return phoneGate;
  };
  runs.on('restart', (x: { from: string; to: string }) => phoneIssue?.relink(x.from, x.to));
  runs.on('update', (run) => {
    phoneIssue?.update(run);
    if (run.status !== 'waiting') phoneGate?.close(run.id, undefined, run.status === 'issuing' || run.status === 'done' ? 'pc' : 'stopped');
  });
  const phones = (): PhoneLink | null => {
    if (phoneLink) return phoneLink;
    const cloud = opts.remote?.cloud;
    if (fixture || !cloud?.mailboxQueue || !account.device()) return null;
    const auth = (htm: 'GET' | 'POST' | 'PUT' | 'DELETE', htu: string) => {
      const d = account.device();
      if (!d) return Promise.reject(Object.assign(new Error('account'), { code: 'account.signed_out' }));
      return d.auth(htm, htu);
    };
    const live = wsRelayClient({ host: cloud.relayHost, open: cloud.openSocket, insecureLocal: cloud.insecureLocal, deviceAuth: (htm, htu) => auth(htm, htu) });
    phoneLink = new PhoneLink({
      store: new PhoneStore(path.join(appPaths(root ?? defaultAppRoot()).userData, 'remote-phones.json')),
      seal: tokenSeal,
      keys: async () => {
        const k = (await keysOf()) as Partial<VaultDesktopKeys> & DesktopKeys;
        if (!k.hpkeOpen || !k.qdPublic) throw Object.assign(new Error('keys'), { code: 'account.keys_unavailable' });
        return { noise: k.noise, vd: k.vd, hpkeOpen: k.hpkeOpen, qdPublic: k.qdPublic };
      },
      joinMailbox: opts.remote?.relayClient ? undefined : (id, tok) => live.joinMailbox(id, tok, 'desktop'),
      queue: (id, tok) => cloud.mailboxQueue!(id, tok, auth),
      deleteMailbox: (id, w, peer) => cloud.relay.deleteMailbox(auth, id, w, peer),
      kill: remoteKill,
      receiver: () =>
        phoneReceiver((m, p) => host.rpc(m, p), {
          onReceipt: () => pushBoard(),
          onCash: () => pushBoard(),
          keyHolder: (pairId) => !!phoneLink?.px(pairId),
          log: (n, d) => log.event(n, d),
        }),
      // 폰이 PC가 꺼져 있을 때 맡긴 발급: 켜지자마자 시작한다. 진행은 폰이 다시 붙을 때 이어 받는다(attach).
      queuedCmd: async (pairId, body) => {
        await booted;
        await phoneIssueOf().handle(pairId, { send: () => undefined }, body);
      },
      appVersion: runVersion(app.isPackaged, process.env, () => app.getVersion()),
      // 수정 발급 패키지가 없으면 폰에 amend.v1을 알리지 않는다(폰에 [고치기]와 수정 카드가 뜨지 않는다)
      capabilities: () => [...DESKTOP_CAPS, ...SESSION_CAPS.filter((c) => c !== CAP.amend || amendReady()), ...APPROVE_CAPS],
      session: (phoneSess = phoneSession({
        issue: phoneIssueOf(),
        copy: (pairId, want) =>
          buildPhoneCopy({
            counterparties: () => cps,
            runs: () => runs.list(),
            bank: (m, p) => bank.call(m, p ?? {}),
            approver: () => !!phoneLink?.px(pairId),
            ...(want.issued ? { issued: () => agentReads.issued(), today: () => kstToday(Date.now()), amend: !!want.amend, issuedFrom: !!want.issuedFrom } : {}),
            tel: !!want.tel,
            ...(want.prefs ? { vatDefault: () => vatDefault } : {}),
            ...(want.inbox ? { notices: () => boardAll } : {}),
            report: want.report,
            reportV2: want.reportV2,
            reportV3: want.reportV3,
            reportV4: want.reportV4,
            reportV5: want.reportV5,
            reportV6: want.reportV6,
            reportV7: want.reportV7,
            moneyV2: want.moneyV2,
            biz: () => {
              const b = profiles().business;
              return b.nameMissing ? null : { name: b.name, bizNo: b.bizNo ?? null };
            },
            log: (n, d) => log.event(n, d),
          }),
        approve: { gate: phoneGateOf(), enroll: (pairId, body) => (phoneLink ? phoneLink.enrollPx(pairId, body) : Promise.resolve({ state: 'rejected' as const, pxId: '0'.repeat(16) })) },
        docs: docPush,
        allows: (f) => remoteKill.allows(f),
        log: (n, d) => log.event(n, d ?? {}),
      })),
      log: (n, d) => log.event(n, d ?? {}),
      onChange: () => {
        send({ type: 'account', account: account.view() });
        syncAwake();
      },
    });
    return phoneLink;
  };
  let deviceMgr: DeviceManager | null = null;
  const withApproval = (devices: DeviceView[]): Array<DeviceView & { approval?: PhoneView['approver']; live?: 'on' | 'off' | 'relink' }> => {
    const phones = phoneLink?.list() ?? [];
    return devices.map((d) => {
      if (d.role !== 'mobile') return d;
      const x = phones.find((ph) => ph.deviceId === d.deviceId);
      return x ? { ...d, approval: x.approver, live: x.online ? 'on' : x.relink ? 'relink' : 'off' } : d;
    });
  };
  const devicesOf = (): DeviceManager => {
    const client = opts.remote?.cloud?.account;
    if (!client || !account.device()) throw new Error('account_required');
    return (deviceMgr ??= new DeviceManager({
      client,
      session: () => account.device(),
      dropPhone: async (id) => {
        await phones()?.removeDevice(id);
      },
      log: (n, d) => log.event(n, d),
    }));
  };
  const reconcileDevices = async (): Promise<void> => {
    try {
      await devicesOf().reconcile();
      send({ type: 'account', account: account.view() });
    } catch (e) {
      log.event('main.device_sync', { result: typeof (e as { code?: unknown }).code === 'string' ? ((e as { code: string }).code) : 'skipped' });
    }
  };
  const stayAwake = new StayAwake(powerSaveBlocker, (on) => log.event('main.phone_stay_awake', { on }));
  const pairedPhones = () => phoneLink?.list().length ?? 0;
  const syncAwake = () => {
    const n = pairedPhones();
    stayAwake.set(shouldStayAwake({ phones: n, onBattery: powerMonitor.isOnBatteryPower() }));
    send({ type: 'phones', paired: n > 0 });
  };
  let quitting = false;
  let quitInstallTried = false;
  let backgroundNoted = false;
  const onBeforeQuit = (e?: { preventDefault?: () => void }) => {
    if (!quitting) log.event('main.quit', { active: runs.anyActive() });
    quitting = true;
    if (typeof e?.preventDefault !== 'function' || !updater?.ready() || quitInstallTried) return;
    quitInstallTried = true;
    e.preventDefault();
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.hide();
    setTimeout(() => app.exit(0), UPDATE_QUIT_GRACE_MS).unref();
    void updater.installOnQuit().then(
      (ok) => ok || app.quit(),
      () => app.quit(),
    );
  };
  app.on('before-quit', onBeforeQuit);
  app.on('will-quit', wipePlainCopies);
  if (process.platform === 'darwin') nativeUpdater.on('before-quit-for-update', onBeforeQuit);
  win.on('close', (e) => {
    const act = closeAction({ phones: pairedPhones(), quitting, platform: process.platform });
    if (act === 'quit') return;
    e.preventDefault();
    if (act === 'hide') win.hide();
    else win.minimize();
    log.event('main.window_background', { act });
    if (!backgroundNoted) {
      backgroundNoted = true;
      try {
        showOsNotification({ title: '택스오프가 계속 켜져 있어요', body: `폰에서 시킨 발급을 바로 하려고 창만 내렸어요. 끝내려면 ${process.platform === 'darwin' ? '' : 'Alt 키를 누르고 '}메뉴 [택스오프 > 택스오프 끝내기]를 누르세요.` }, () => onActivate());
      } catch {
        /* 알림을 못 띄우는 OS */
      }
    }
  });
  const onActivate = () => {
    if (win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
  };
  app.on('activate', onActivate);
  const onPowerSource = () => syncAwake();
  powerMonitor.on('on-ac', onPowerSource);
  powerMonitor.on('on-battery', onPowerSource);
  void accountInit()
    .then(() => phones()?.start())
    .then(() => syncAwake())
    .then(() => reconcileDevices())
    .catch(() => undefined);
  const onbView = async () => (onb && onbShow ? await onb.view() : null);
  const termsOk = () => !onb || onb.state.consents.terms?.choice === 'agreed';
  const modelOk = () => !onb || onb.modelAllowed();
  const loginRequired = !fixture;
  const signedIn = async () => {
    await accountInit().catch(() => null);
    return account.view().step === 'signed_in';
  };
  const needLogin = async () => {
    if (loginRequired && !(await signedIn())) throw new Error('account_required');
  };
  const setupGate = (parsed: Parsed) => {
    if (profile !== 'business') return null;
    if (!(parsed.intent === 'invoice' || parsed.intent === 'cert' || answersPending(parsed, runs))) return null;
    const missing = setupNeeds();
    if (!missing.length) return null;
    runs.pending.asked = null;
    return { kind: 'setup' as const, text: setupText(parsed.intent === 'cert' ? 'cert' : 'invoice', missing), missing: missing.map((id) => ({ id, label: SETUP_LABEL[id] })) };
  };

  const pastNow = (): Promise<PastRun[]> => readPastRuns((m, p) => host.rpc(m, p), (n, d) => log.event(n, d));
  const pack = new AccountantPack({
    rows: (month) => bank.call('db.query.bank.packRows', { month }) as never,
    payroll: async (month) => {
      if (!businessId) return null;
      const [r, people] = await Promise.all([
        host.rpc('db.query.payroll.month', { profileId: businessId, month }) as Promise<{ current: { status: string } | null; lines: PayrollLine[] }>,
        host.rpc('db.query.payroll.employees', { profileId: businessId }) as Promise<Array<{ id: string; name: string }>>,
      ]);
      if (r.current?.status !== 'confirmed' || !r.lines.length) return null;
      const nameOf = new Map(people.map((e) => [e.id, e.name]));
      return r.lines.map((l) => ({
        name: nameOf.get(l.employeeId) ?? '이름 없음', gross: l.gross, nontax: l.nontax, incomeTax: l.incomeTax, localIncomeTax: l.localIncomeTax,
        pension: l.pensionNotice ?? l.pensionEst, health: l.healthNotice ?? l.healthEst, ltc: l.ltcNotice ?? l.ltcEst, employment: l.employmentNotice ?? l.employmentEst, netPay: l.netPay,
      }));
    },
    businessName: () => (businessId ? profiles().business.name || null : null),
    businessBizNo: () => (businessId ? profiles().business.bizNo || null : null),
    evidence: async (month) => {
      if (!businessId) return [];
      const out: PackEvidenceSource[] = [];
      const seen = new Set<string>();
      const myBiz = profiles().business.bizNo || null;
      const last = kstToday(Date.now()).slice(0, 7);
      for (let mm = shiftMonth(month, -1), n = 0; mm <= last && n < 14; mm = shiftMonth(mm, 1), n++) {
        const r = (await host.rpc('db.query.receipt.list', { profileId: businessId, month: mm })) as { receipts: PackReceiptRow[] };
        for (const x of r.receipts) {
          if (seen.has(x.docId)) continue;
          seen.add(x.docId);
          const e = packEvidence(x, myBiz, mm);
          if (e.month === month) out.push({ ...e, doc: await docBytes(x.docId) });
        }
      }
      return out;
    },
    outRoot: packDir,
  });
  const packMonth = (m: unknown) => {
    if (!isPackMonth(m)) throw new Error('bad_request');
    return m;
  };
  const shiftMonth = (m: string, d: number) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)) - 1 + d, 1)).toISOString().slice(0, 7);
  const paperSandbox = { raster: (b: Uint8Array, k: 'image' | 'pdf') => paperRasterInSandbox(b, k), words: (b: Uint8Array, k: 'image' | 'pdf') => paperWordsInSandbox(b, k) };
  const packProfile = () => businessId ?? (() => {
    throw new Error('profile_required');
  })();
  const paper = packPaper({
    rpc: (m, p) => host.rpc(m, p),
    sandbox: paperSandbox,
    dir: openDir,
    profileId: packProfile,
    myBizNo: () => profiles().business.bizNo || null,
    read: async (id) => (await docBytes(id)).bytes,
    log: (n, d) => log.event(n, d),
  });
  const packZip = async (m: unknown) => pack.zipPath((await pack.make(packMonth(m))).month);

  // 수정세금계산서가 끝나면 당초분 줄의 상태(취소됨, 고침, 줄임)와 수정분 줄이 바뀐다. 발급 기록을 다시 읽어 보낸다(ADR-058 결정 7).
  const amendDone = new Set<string>();
  const sendPast = () => pastNow().then((past) => send({ type: 'past', past }), (e: Error) => log.event('main.past_failed', { error: e.message.slice(0, 60) }));
  runs.on('update', (r: RunView) => {
    if (!r.amend || r.status !== 'done' || amendDone.has(r.id)) return;
    amendDone.add(r.id);
    void sendPast();
  });
  type SalePlan = Array<{ kind: string; from: string; to: string }>;
  interface Reverified {
    ok?: boolean;
    code?: string;
    checked?: number;
    committed?: number;
    unknown?: number;
    skipped?: number;
    older?: SalePlan;
    open?: SalePlan;
  }
  let reverifying: Promise<void> | null = null;
  let olderDay = '';
  const OLDER_AGAIN = new Set(['busy', 'yielded', 'not_live', 'setup']);
  const settleOlder = async (steps: SalePlan) => {
    const day = kstToday(Date.now());
    if (!reportSync || olderDay === day) return;
    const result = await reportSync.settle(steps);
    if (!OLDER_AGAIN.has(result)) olderDay = day;
  };
  const readIssued = (again: boolean): Promise<Reverified | null> => {
    const p = host.rpc('run.reverify', { again }).then(
      (x) => {
        const r = x as Reverified;
        if (r?.checked || r?.skipped || !r?.ok) log.event('main.reverify', { ok: r?.ok === true, code: r?.code ?? '', checked: r?.checked ?? 0, committed: r?.committed ?? 0, unknown: r?.unknown ?? 0, skipped: r?.skipped ?? 0, older: r?.older?.length ?? 0, again });
        return r;
      },
      (e: Error) => {
        log.event('main.reverify_failed', { error: e.message.slice(0, 60) });
        return null;
      },
    );
    reverifying = p.then(() => {
      reverifying = null;
    });
    return p;
  };
  const reverify = () => {
    if (reverifying || runs.anyActive()) return;
    void readIssued(false).then((r) => {
      if (r?.older?.length) void settleOlder(r.older);
      else if (r?.older) olderDay = kstToday(Date.now());
    });
  };
  const lookIssued = async (human: boolean): Promise<string> => {
    const r = await readIssued(true);
    if (r?.ok && !r.skipped && !r.older?.length) return 'read';
    if (!r?.open?.length || !reportSync) return r?.ok ? 'read' : 'failed';
    const result = await reportSync.settle(r.open, human ? 'human' : hometaxYielded ? 'open' : 'cert');
    log.event('main.issue_check', { result, human });
    return result === 'yielded' ? 'busy' : result;
  };
  const check = new IssueCheck({
    runs: () => runs.list(),
    set: (id, check) => runs.setCheck(id, check),
    busy: () => reportBlocked() || !!warm || !!reportSync?.running || lockHost.locked,
    look: lookIssued,
  });
  issueCheck = check;
  runs.on('update', (r: RunView) => {
    if (issueUnsure(r) && !r.check) check.tick();
  });
  // 장부 변경 알림(ADR-068 결정 5): 쓰기가 여럿 몰려도 0.5초에 한 번만 돈 화면과 거래처 목록을 다시 읽고 폰 사본을 다시 보낸다.
  // 발급이 끝난 것도 장부 변경이다(원장 줄은 다음 계산 때 받을 돈으로 옮겨진다).
  let ledgerTimer: ReturnType<typeof setTimeout> | null = null;
  const ledgerChanged = () => {
    if (ledgerTimer) return;
    ledgerTimer = setTimeout(() => {
      ledgerTimer = null;
      send({ type: 'ledger' });
      void refresh().then(pushBoard, () => {});
      void phoneSess?.refreshCopy?.();
      void docPush.refresh();
    }, 500);
    ledgerTimer.unref?.();
  };
  host.on('ledger', ledgerChanged);
  host.on('run', (e: { type?: string }) => {
    if (e.type === 'end' || e.type === 'settled') ledgerChanged();
    if (e.type === 'settled') void sendPast();
    if (e.type !== 'end') return;
    setTimeout(() => {
      if (!check.tick()) reverify();
    }, 3_000);
  });

  let mirrorRun: string | null = null;

  const CHROME_BEHIND = { width: 1280, height: 900 };
  function sendBrowserState(focus = false) {
    send({ type: 'browser', shown: browserShown, available: browserAvailable, runId: mirrorRun, ...(embedded ? { embedded: true, width: browserWidth() } : {}), ...(focus ? { focus: true } : {}) });
  }
  const placeBehind = async (): Promise<boolean> => {
    if (embedded) {
      browserAvailable = true;
      return true;
    }
    if (win.isDestroyed()) return false;
    const c = win.getContentBounds();
    const r = (await host.control('browser.place', { x: c.x, y: c.y, ...CHROME_BEHIND, front: false }).catch(() => null)) as { placed?: unknown } | null;
    if (r?.placed !== true) return false;
    browserAvailable = true;
    if (process.platform === 'darwin') app.focus({ steal: true });
    win.moveTop();
    win.focus();
    log.event('main.chrome_placed', { front: false, width: CHROME_BEHIND.width });
    return true;
  };
  const setPanelBig = (big: boolean, focus = false) => {
    if (browserShown === big && !focus) return;
    browserShown = big;
    sendBrowserState(focus);
    if (embedded) bar.layoutChanged();
    if (focus) eb?.focus();
  };
  const setPanelKind = (kind: PanelKind) => {
    if (panelKind === kind) return;
    panelKind = kind;
    bar.layoutChanged();
  };
  const resizeBrowser = (width: number) => {
    browserWant = Math.round(width);
    browserShown = false;
    sendBrowserState();
    bar.layoutChanged();
    return { width: browserWidth() };
  };
  win.on('resize', () => {
    if (embedded && browserAvailable) sendBrowserState();
  });
  const panelBrowserInput = async (p: Record<string, unknown>) => {
    if (!mirrorRun || embedded) return { ok: false };
    if (!panelInput.within(performance.now(), 1_000)) throw new Error('gesture_required');
    const r = (await host.control('screen.input', p).catch(() => null)) as { ok?: unknown } | null;
    return { ok: r?.ok === true };
  };
  const businessRow = async () => ((await host.rpc('db.query.profiles.list', {})) as DbProfile[]).find((x) => x.kind === 'business');
  const certNameStatus = async () => {
    const name = (await businessRow())?.certName ?? null;
    return { set: !!name, owner: name ? name.replace(/\(\)[0-9A-Za-z]*$/, '').trim().slice(0, 60) : null };
  };
  const clearCertName = async () => {
    const p = await businessRow();
    if (p?.certName) await host.rpc('profile.setCertName', { id: p.id, name: null });
    log.event('main.cert_name_cleared', { had: p?.certName ? 1 : 0 });
    return { set: false, owner: null };
  };
  const useReportCert = async (certId: string | undefined) => {
    const row = await businessRow();
    if (!row) throw new Error('profile_missing');
    let name: string | null = null;
    if (certId) {
      const c = (await onbExternal.findCerts()).find((x) => x.id === certId);
      name = c?.usable ? (certNames.get(c.id) ?? null) : null;
      if (!name) throw new Error('cert_unusable');
    }
    await storeCertField();
    if (name && name !== row.certName) await host.rpc('profile.setCertName', { id: row.id, name });
    log.event('main.report_cert_used', { picked: name ? 1 : 0 });
  };
  const showRunBrowser = async (id: string) => {
    if (!runs.isActive(id)) throw new Error('not_running');
    setPanelBig(true, true);
    return { focused: true };
  };
  const toggleBrowser = async (show: boolean) => {
    setPanelBig(show, show);
    return { shown: show };
  };
  let followTimer: NodeJS.Timeout | null = null;
  const follow = () => {
    if (!browserAvailable || !mirrorRun || embedded) return;
    if (followTimer) clearTimeout(followTimer);
    followTimer = setTimeout(() => {
      followTimer = null;
      void placeBehind();
    }, 120);
  };
  win.on('move', follow);
  win.on('resize', follow);
  const mirrorTick = setInterval(() => {
    if (embedded) return;
    const r = mirrorRun ? runs.get(mirrorRun) : undefined;
    if (r && runs.isActive(r.id) && r.status !== 'draft') void host.control('screen.start').catch(() => {});
  }, 1_000);
  mirrorTick.unref();
  runs.on('update', (r: RunView) => {
    const live = (runs.isActive(r.id) && r.status !== 'draft') || (r.starting === true && !runs.activeRun());
    if (live && mirrorRun !== r.id) {
      mirrorRun = r.id;
      browserAvailable = true;
      sendBrowserState();
      if (embedded) bar.layoutChanged();
      else void host.control('screen.start').catch(() => {});
    } else if (!live && mirrorRun === r.id) {
      mirrorRun = null;
      browserAvailable = false;
      browserShown = false;
      sendBrowserState();
      send({ type: 'screen', runId: r.id, ended: true });
      if (embedded) {
        applySurfaces();
        bar.layoutChanged();
      } else void host.control('screen.stop').catch(() => {});
    }
  });
  const chromeSpot = new Map<string, string>();
  runs.on('update', (r: RunView) => {
    if (!runs.isActive(r.id) || r.status === 'draft') {
      chromeSpot.delete(r.id);
      return;
    }
    const turn = r.status === 'turn' && r.handoff?.code !== ADDRESS_ASK ? `turn:${r.handoff?.phase ?? ''}` : r.status === 'issuing' && !r.cert && r.steps[5]?.state === 'now' ? 'sign' : null;
    const want = turn ?? 'back';
    if (chromeSpot.get(r.id) === want) return;
    if (want === 'back' && chromeSpot.has(r.id)) {
      if (chromeSpot.get(r.id) !== 'back') chromeSpot.set(r.id, 'away');
      return;
    }
    chromeSpot.set(r.id, want);
    if (turn) {
      setPanelBig(true, true);
      return;
    }
    void (async () => {
      for (let i = 0; i < 40 && chromeSpot.get(r.id) === 'back' && runs.isActive(r.id); i++) {
        if (await placeBehind()) return;
        await new Promise((res) => setTimeout(res, 500));
      }
    })();
  });

  const CERT_SLOT = { kind: 'cert_password', scope: 'business' } as const;
  const certMemory = {
    has: async () => (await host.control('secret.has', CERT_SLOT).catch(() => false)) === true,
    forget: async (why: string) => {
      const r = await host.control('secret.forget', CERT_SLOT).catch(() => false);
      log.event('main.cert_memory_forget', { why, removed: r === true });
    },
  };
  host.on('run', (e: { runId?: string; type?: string; code?: string; why?: string }) => {
    if (e.type === 'secret' && typeof e.runId === 'string' && typeof e.why === 'string') certPwWrongRun = e.why === 'password_wrong' || e.why === 'retry_limit' ? e.runId : null;
    if ((e.type === 'handoff' || e.type === 'end') && (e.code === 'sign.password_wrong' || e.code === 'sign.password_retry_limit')) void certMemory.forget(e.code);
  });
  const myCerts = async () => {
    const all = await onbExternal.findCerts();
    const name = (await businessRow())?.certName ?? null;
    return { all, mine: name ? all.filter((c) => certNames.get(c.id) === name) : all };
  };
  const authChoices = async (): Promise<AuthChoices | null> => {
    if (!onb?.done || profile !== 'business' || !(await businessRow())) return null;
    const label = profiles().business.auth;
    const auth = label === SIGN_LABEL.simple_auth ? 'simple' : label === SIGN_LABEL.cert ? 'cert' : null;
    const { all, mine } = await myCerts();
    const latest = (cs: typeof all) => cs.filter((c) => c.usable !== false).sort((a, b) => b.expiresOn.localeCompare(a.expiresOn))[0]?.id ?? null;
    return { auth, pick: auth === 'simple' ? 'simple' : auth === 'cert' ? latest(mine) : null, certs: all.filter((c) => c.usable !== false).map((c) => ({ id: c.id, owner: c.owner, kind: c.kind ?? null, expiresOn: c.expiresOn })) };
  };
  const certLogin = async (): Promise<'ready' | 'not_ready' | 'setup' | 'no_password' | 'cert_expired'> => {
    if (profile !== 'business') return 'not_ready';
    if (setupBlocked()) return 'setup';
    if (fixture || profiles().business.auth !== SIGN_LABEL.cert) return 'not_ready';
    const { mine } = await myCerts();
    if (mine.length > 0 && mine.every((c) => c.why === 'expired')) return 'cert_expired';
    return (await certMemory.has()) ? 'ready' : 'no_password';
  };
  const certLoginReady = async () => (await certLogin()) === 'ready';
  const certAlone = async (): Promise<'ready' | 'wait' | 'person'> => (screenLocked || warm || reverifying || reportSync?.running ? 'wait' : (await certLoginReady()) ? 'ready' : 'person');
  // 미리 로그인과 같은 조건: 공동인증서 비밀번호를 기억하고 있고 홈택스에 들어갈 준비가 됐을 때만(간편인증은 폰 승인이 있어야 한다)
  const reportLogin = async (): Promise<'ready' | 'simple_auth' | 'not_ready' | 'setup' | 'no_password' | 'cert_expired'> => {
    if (profiles().business.auth !== SIGN_LABEL.simple_auth) return certLogin();
    if (profile !== 'business') return 'not_ready';
    if (setupBlocked()) return 'setup';
    return fixture ? 'not_ready' : 'simple_auth';
  };
  reportSync = new ReportSync({
    ready: () => host.ready,
    rpc: (m, p) => host.rpc(m, p),
    control: (m, p) => host.control(m, p),
    onRun: (cb) => {
      const gone = (who: string) => {
        if (who === 'engine') cb({ type: 'end', status: 'failed', code: 'engine_exit' });
      };
      host.on('run', cb);
      host.on('exit', gone);
      return () => {
        host.removeListener('run', cb);
        host.removeListener('exit', gone);
      };
    },
    profileId: async () => ((await host.rpc('db.query.profiles.list')) as DbProfile[]).find((p) => p.kind === 'business')?.id ?? null,
    login: reportLogin,
    busy: () => !!warm || reportBlocked(),
    live: async () => !fixture && !!eb && (await eb.keepSession().catch(() => 'error')) === 'extended',
    identity: async () => (await host.rpc('simpleAuth.load', {})) as ReportSimpleIdentity | null,
    remember: (value) => host.rpc('simpleAuth.save', { value }),
    log: (n, d) => log.event(n, d ?? {}),
    progress: (sync) => send({ type: 'report-sync', sync }),
  });
  if (screenOpenedEarly) void reportSync.screenOpened();
  let refreshList: DocRefresh[] = [];
  const refreshRuns = new Set<string>();
  const refreshEnded = new Map<string, string>();
  const vaultDocs = async () => (await host.rpc('db.query.documents.list', {})) as DocumentView[];
  const refreshNow = async () => certRows(refreshList, await vaultDocs(), kstToday(Date.now()), businessSole);
  const saveRefresh = async (list: DocRefresh[]) => {
    await host.rpc('docRefresh.save', { list });
    refreshList = list;
    send({ type: 'docs-reload' });
  };
  const refreshFor = (code: string) => refreshList.find((x) => x.code === code);
  const lastCertInputs = async (code: string): Promise<{ purpose: string; submitTo: string }> => {
    const def = certDocByCode(code)!;
    const newest = (await refreshNow()).find((x) => x.code === code)?.docIds[0];
    const rows = newest ? ((await host.rpc('db.query.runs.history', { limit: AGENT_HISTORY_LIMIT })) as RunHistoryRow[]) : [];
    const last = rows.find((x) => x.documentId === newest)?.certInputs;
    const base = certInputsFor(def, '', kstToday(Date.now()));
    return {
      purpose: last?.purpose && def.picks?.purposes.includes(last.purpose) ? last.purpose : base.purpose!,
      submitTo: last?.submitTo && def.picks?.submitTo.includes(last.submitTo) ? last.submitTo : base.submitTo!,
    };
  };
  const setRefresh = async (code: string, on: boolean) => {
    if (certDocByCode(code)?.portal !== 'hometax') throw new Error('cert.unknown_doc');
    const rest = refreshList.filter((x) => x.code !== code);
    await saveRefresh(on ? [...rest, { code, ...(await lastCertInputs(code)) }] : rest);
    log.event('main.doc_refresh_set', { code, on });
    if (on) setTimeout(() => void refreshTick('set'), 5_000).unref();
    return { rows: await refreshNow(), auto: await certLoginReady() };
  };
  let refreshing = false;
  const refreshTick = async (why: string) => {
    if (refreshing || !refreshList.length) return;
    if (runs.anyActive() || warm || reverifying || screenLocked || reportSync?.running) return;
    refreshing = true;
    try {
      const next = nextToRun(await refreshNow());
      if (!next || !(await certLoginReady()) || runs.anyActive()) return;
      const want = refreshFor(next.code)!;
      const def = certDocByCode(next.code)!;
      const run = runs.createCertDraft(def.code, { ...certInputsFor(def, '', kstToday(Date.now())), purpose: want.purpose, submitTo: want.submitTo });
      refreshRuns.add(run.id);
      log.event('main.doc_refresh_start', { why, code: def.code });
      send({ type: 'run', run });
      await prepareNow(run.id).catch(async (e: Error) => {
        log.event('main.doc_refresh_prepare_failed', { code: e.message.slice(0, 60) });
        if (runs.get(run.id)?.status !== 'draft') return;
        refreshEnded.set(run.id, 'stopped:false');
        endRefresh(def.code, { ok: false, failure: 'stopped', wait: false });
        await runs.stop(run.id).catch(() => {});
      });
    } catch (e) {
      log.event('main.doc_refresh_failed', { why, error: String((e as Error)?.message ?? e).slice(0, 80) });
    } finally {
      refreshing = false;
    }
  };
  const endRefresh = (code: string, end: RefreshEnd) => {
    log.event('main.doc_refresh_end', { code, ok: end.ok });
    void saveRefresh(settleRefresh(refreshList, code, end, kstToday(Date.now()))).catch((e: Error) => log.event('main.doc_refresh_save_failed', { error: e.message.slice(0, 80) }));
  };
  runs.on('update', (r: RunView) => {
    const from = r.certRetryOf ?? (r.checkOnly ? r.resumedFrom : undefined);
    if (from && refreshRuns.has(from)) refreshRuns.add(r.id);
    const end = r.cert && refreshRuns.has(r.id) ? refreshEndOf(r) : null;
    if (!end || refreshEnded.get(r.id) === refreshEndKey(r)) return;
    refreshEnded.set(r.id, refreshEndKey(r));
    endRefresh(r.cert!.code, end);
  });
  void host.ready
    .then(async () => {
      refreshList = (await host.rpc('docRefresh.load', {})) as DocRefresh[];
      setTimeout(() => void refreshTick('start'), 60_000).unref();
    })
    .catch((e: Error) => log.event('main.doc_refresh_load_failed', { error: e.message.slice(0, 80) }));
  const refreshTimer = setInterval(() => void refreshTick('timer'), DOC_REFRESH_EVERY_MS);
  refreshTimer.unref();
  const bankDaily = async () => {
    if (!businessId) return;
    const r = await bank.call<{ started: number }>('bank.autoRefresh', { firstOpen: false, locked: lockHost.locked });
    log.event('main.bank_daily', { started: r.started });
  };
  const bankDailyTick = () => void bankDaily().catch((e: Error) => log.event('main.bank_daily', { error: e.message.slice(0, 40) }));
  void host.ready.then(() => setTimeout(bankDailyTick, 60_000).unref());
  setInterval(bankDailyTick, BANK_DAILY_CHECK_MS).unref();
  const handlers: ShellHandlers = {
    'bankChat.start': () => {
      needGesture(3_000);
      return bankStart(bankChatDeps(false), null);
    },
    'bankWeb.connect': bankWebConnect,
    'bankWeb.register': bankWebRegister,
    'shell.bootstrap': async () => (await booted, setTimeout(() => void restoreRuns(), 1_000).unref(), {
      board: await bootBoard(),
      layout: SHELL,
      profiles: profiles(),
      profile,
      counterparties: cps,
      docs: await listDocs(),
      docTypes: DOC_TYPE_CHOICES,
      chat: await chatPage(null),
      quick: QUICK.filter((q) => q.label === '세금계산서 발급' || q.cert || q.soon),
      loginRequired,
      build: opts.buildBadges ?? [],
      version: { app: runVersion(app.isPackaged, process.env, () => app.getVersion()), channel: opts.update?.channel ?? null },
      update: updater?.ready() === true,
      past: await pastNow(),
      onboarding: await onbView(),
      phonePaired: pairedPhones() > 0,
      profileEdits: editLog.list(),
      authReopen: !!onb,
      vatDefault,
      notify,
      theme,
      chatTextMax: CHAT_TEXT_MAX,
    }),
    'chat.history': (p) => chatPage(p.before),
    'profile.set': (p) => {
      if (p.kind !== 'business' && p.kind !== 'personal') throw new Error('bad_profile');
      profile = p.kind;
      return { profile };
    },
    'vatDefault.set': async (p) => {
      await setVatDefault(p.vat as Vat);
      return { vatDefault };
    },
    'theme.set': (p) => {
      const next = p.theme as Theme;
      saveTheme(themeFile, next);
      theme = next;
      nativeTheme.themeSource = next;
      log.event('main.theme', { theme: next });
      return { theme };
    },
    'notify.set': async (p) => {
      await setNotify(p.key as NotifyKey, !!p.on);
      return { notify };
    },
    'request.send': async (p) => {
      sendByUser = !wake.on && gesture.within(performance.now(), 2_000);
      const vat = p.vat === 'separate' || p.vat === 'included' ? (p.vat as Vat) : null;
      if (!termsOk()) throw new Error('onboarding_terms');
      await needLogin();
      const text = String(p.text ?? '');
      if (p.retry !== true && !chatSecretShaped(text) && !numericSpans(normalizeForRedaction(text)).some((x) => x.kind === 'RRN')) keepChat('me', text);
      const t0 = performance.now();
      if (profile === 'business' && (!fixture || opts.agent)) {
        if (!text.trim()) return { kind: 'say', text: EMPTY_REQUEST_TEXT, via: 'model', note: null, sent: [] };
        if (!modelOk()) return { kind: 'say', text: MODEL_CONSENT_FIRST_TEXT, via: 'model', note: null, sent: [] };
        const mark = gwSeq;
        agentCreated = [];
        lockAfter = false;
        const r = await agent.turn(text);
        if (lockAfter) {
          lockAfter = false;
          setImmediate(() => void lockHost.lockNow().then(() => log.event('main.lock_now', { result: lockHost.view().locked ? 'locked' : 'not_guarded', via: 'agent' }), (e: Error) => log.event('main.lock_now', { result: 'failed', via: 'agent', code: e.message.slice(0, 40) })));
        }
        const sent = sentFromGateway(gwIssuedSince(mark));
        for (const run of agentCreated) {
          run.interp = 'model';
          run.sent = sent;
        }
        if (agentCreated.length) pushBoard();
        const batched = runs.makeBatch(agentCreated.map((x) => x.id));
        if (sendByUser) for (const run of batched ? agentCreated.filter((x) => x.batch?.index === 0) : agentCreated) if (!run.cert || certDocByCode(run.cert.code)?.match.test(text)) autoPrepare(run.id);
        log.event('main.agent', r.kind === 'agent' ? { result: 'ok', filtered: r.filtered ?? 'none', show: r.show.length, ask: r.ask?.kind ?? 'none', ms: Math.round(performance.now() - t0) } : r.kind === 'reaction' ? { result: 'reaction', reaction: r.reaction, ms: Math.round(performance.now() - t0) } : { result: r.code, ...(r.cause ? { cause: r.cause } : {}), ms: Math.round(performance.now() - t0) });
        if (r.kind === 'unavailable') return { kind: 'unavailable', text: r.text, retry: r.retry, ...(r.relogin ? { relogin: true } : {}), via: 'model', note: null, sent };
        if (r.kind === 'reaction') return { kind: 'reaction', reaction: r.reaction, via: 'model', note: null, sent };
        type Shown = { type: 'card'; run: RunView } | Exclude<(typeof r.show)[number], { type: 'card' }>;
        const show = r.show.flatMap((x): Shown[] => {
          if (x.type !== 'card') return [x];
          const run = runs.get(x.runId);
          return run ? [{ type: 'card', run }] : [];
        });
        const missing = r.setup ? setupNeeds() : [];
        return { kind: 'agent', text: r.text, show, ask: r.ask, filtered: r.filtered, setup: missing.map((id) => ({ id, label: SETUP_LABEL[id] })), unknown: r.unknown ?? null, via: 'model', note: null, sent };
      }
      const local = parseRegex(text, runs.counterparties);
      if (fixture && !opts.intent) return setupGate(local) ?? finishReply(interpret(text, vat, profile, runs, local), 'offline', null, []);
      if (!text.trim()) return { kind: 'say', text: EMPTY_REQUEST_TEXT, via: 'model', note: null, sent: [] };
      if (!modelOk()) return { kind: 'say', text: MODEL_CONSENT_FIRST_TEXT, via: 'model', note: null, sent: [] };
      const mark = gwSeq;
      const r = await intent.resolve(text);
      log.event('main.interpret', { path: r.route ? `engine.${r.route.via}` : `unavailable.${r.fallback ?? 'none'}`, outcome: r.route?.outcome ?? 'unavailable', ms: Math.round(performance.now() - t0) });
      if (!r.route && r.fallback && Object.hasOwn(CHAT_ERROR_TEXT, r.fallback)) return { kind: 'unavailable', ...CHAT_ERROR_TEXT[r.fallback as ChatErrorCode], via: 'model', note: null, sent: sentFromGateway(gwIssuedSince(mark)) };
      if (!r.route) return { kind: 'unavailable', text: INTENT_UNAVAILABLE_TEXT, retry: true, via: 'model', note: null, sent: sentFromGateway(gwIssuedSince(mark)) };
      const via = 'model';
      if (r.route.outcome === 'unknown' && !answersPending(local, runs, text)) {
        const c = await chatReply.respond(text);
        const sent = sentFromGateway(gwIssuedSince(mark));
        log.event('main.chat', 'reply' in c ? { result: 'ok', kind: c.reply.kind, filtered: c.reply.filtered ?? 'none', suggest: c.reply.suggest.length } : { result: c.error });
        if ('error' in c) return { kind: 'unavailable', ...CHAT_ERROR_TEXT[c.error], via, note: null, sent };
        runs.pending.asked = null;
        return { kind: 'chat', text: c.reply.reply, suggest: suggestChips(c.reply.suggest), filtered: c.reply.filtered, via, note: null, sent };
      }
      const sent = sentFromGateway(gwIssuedSince(mark));
      const to = routed(r.route, local);
      if ('say' in to) {
        runs.pending.asked = null;
        return { kind: 'say', text: to.say, via, note: null, sent };
      }
      const gate = setupGate(to.parsed);
      if (gate) return { ...gate, via, note: to.note, sent };
      return finishReply(interpret(text, vat, profile, runs, to.parsed), via, to.note, sent);
    },
    'doc.request': async (p) => {
      needGesture(3_000);
      if (!termsOk()) throw new Error('onboarding_terms');
      await needLogin();
      const name = String(p.doc);
      const cert = certDocOf(name);
      const g24 = !cert || !runs.certOffered(cert.code) ? g24DocOf(name) : null;
      if (g24) return { kind: 'g24', doc: g24, via: 'offline', note: null, sent: [] };
      if (!cert) throw new Error('bad_doc');
      sendByUser = true;
      const parsed: Parsed = { intent: 'cert', cert: cert.code, counterparties: [], amount: null, vat: null, item: null };
      return setupGate(parsed) ?? finishReply(interpret(name, null, profile, runs, parsed), 'offline', null, []);
    },
    'board.again': async (p) => {
      if (profile !== 'business') throw new Error('profile_required');
      if (!termsOk()) throw new Error('onboarding_terms');
      await needLogin();
      const cp = cps.find((c) => c.id === p.counterpartyId);
      if (!cp) throw new Error('counterparty_missing');
      const open = runs.list().find((r) => !r.cert && r.counterparty.id === cp.id && ACTIVE_RUN.has(r.status));
      if (open) return { kind: 'draft', run: open, via: 'offline', note: null, sent: [] };
      const last = lastMonthIssued(await issuedInvoices(), kstToday(Date.now()).slice(0, 7)).find((x) => x.cpId === cp.id);
      if (!last) throw new Error('nothing_last_month');
      const { amount, vat, item } = againDraft(last);
      return setupGate({ intent: 'invoice', counterparties: [cp.name], amount, vat, item }) ?? finishReply({ kind: 'draft', run: runs.createDraft(cp, amount, vat, item) }, 'offline', null, [], false);
    },
    'board.againAll': async () => {
      const today = kstToday(Date.now());
      const rows = againRows(againDue(await issuedInvoices()).slice(0, EACH_MAX), cps, today);
      return { kind: 'rows', source: 'again', rows, assumed: null, status: await bizStatus(statusTargets(rows, cps)) };
    },
    'board.dismiss': async (p) => {
      await withSeen((s) => ({ seen: dismissSeen(s, profile, boardShown, boardIds(boardShown, String(p.id))), out: null }));
      return bootBoard();
    },
    'board.clear': async () => {
      await withSeen((s) => ({ seen: dismissSeen(s, profile, boardShown, boardShown.map((x) => x.id)), out: null }));
      return bootBoard();
    },
    'run.redraft': (p) => {
      const d = runs.redraft(String(p.id));
      pushBoard();
      return d;
    },
    'issue.check': async (p) => {
      needGesture(3_000);
      const result = await check.again(String(p.id));
      return result === 'setup' ? { result, setup: setupNeeds() } : { result };
    },
    'draft.update': (p) =>
      runs.updateDraft(String(p.id), {
        vat: p.vat === 'separate' || p.vat === 'included' ? p.vat : undefined,
        amount: typeof p.amount === 'number' ? p.amount : undefined,
        amountText: typeof p.amountText === 'string' ? p.amountText.slice(0, 100) : undefined,
        item: typeof p.item === 'string' ? p.item : undefined,
        email: typeof p.email === 'string' ? p.email : undefined,
        remark: typeof p.remark === 'string' ? p.remark : undefined,
        counterpartyId: typeof p.counterpartyId === 'string' ? p.counterpartyId : undefined,
      }),
    'cert.update': (p) => runs.updateCert(String(p.id), p.key as CertPickKey, String(p.value)),
    'amend.preview': (p) => {
      const raw = String(p.value ?? '').trim();
      const v = /^[\d,]+$/.test(raw) ? Number(raw.replace(/,/g, '')) : parseAmount(raw);
      if (v === null || !Number.isSafeInteger(v)) return null;
      return runs.previewAmend(String(p.id), { field: p.field as 'supply' | 'tax' | 'total', value: v });
    },
    'amend.update': (p) => {
      const id = String(p.id);
      if (typeof p.pick === 'number') return runs.updateAmend(id, { pick: p.pick });
      if (typeof p.what === 'string') return runs.updateAmend(id, { what: p.what });
      if (p.repick === true) return runs.updateAmend(id, { repick: true });
      if (typeof p.field !== 'string') throw new Error('bad_params');
      const raw = String(p.value ?? '').trim();
      if (p.field === 'supply' || p.field === 'tax' || p.field === 'total') {
        const v = /^[\d,]+$/.test(raw) ? Number(raw.replace(/,/g, '')) : parseAmount(raw);
        if (v === null || !Number.isSafeInteger(v)) throw new Error('bad_amount');
        return runs.updateAmend(id, { field: p.field, value: v });
      }
      return runs.updateAmend(id, { field: p.field as 'issueDate' | 'counterpartBizNo' | 'item', value: raw });
    },
    'run.prepare': async (p) => {
      needGesture(2_000);
      const id = String(p.id);
      if (queueIfBusy(id)) return runs.get(id);
      return prepareNow(id);
    },
    'run.stop': (p) => runs.stop(String(p.id)),
    'run.resendMail': (p) => {
      needGesture(3_000);
      return resendInvoiceMail(String(p.id));
    },
    'run.retryCert': (p) => {
      needGesture(3_000);
      return runs.retryCert(String(p.id));
    },
    'run.simpleDone': (p) => {
      needGesture(3_000);
      return runs.simpleAuth(String(p.id), 'complete');
    },
    'run.simpleRequest': (p) => {
      needGesture(3_000);
      return runs.simpleAuth(String(p.id), 'request', { provider: String(p.provider), name: String(p.name), birth: String(p.birth), phone: String(p.phone), ...(p.carrier ? { carrier: String(p.carrier) } : {}) });
    },
    'run.resume': (p) => {
      needGesture(3_000);
      return runs.resume(String(p.id));
    },
    'run.address': (p) => runs.address(String(p.id)),
    'run.addressFind': (p) => runs.findAddress(String(p.id), String(p.search)),
    'run.addressPick': (p) => {
      needGesture(3_000);
      return runs.pickAddress(String(p.id), String(p.road), String(p.detail));
    },
    'run.manualDone': (p) => {
      needGesture(3_000);
      return runs.manualDone(String(p.id));
    },
    'run.showBrowser': async (p) => {
      needGesture(3_000);
      return showRunBrowser(String(p.id));
    },
    'browser.toggle': async (p) => {
      needGesture(3_000);
      return toggleBrowser(p.show === true);
    },
    'browser.input': (p) => panelBrowserInput(p as Record<string, unknown>),
    'web.state': () => web.state(),
    'web.open': (p) => {
      needGesture(3_000);
      return web.open(p.site === undefined ? null : siteUrl(p.site as OpenSite, typeof p.query === 'string' ? p.query : ''));
    },
    'web.go': (p) => {
      needGesture(3_000);
      return web.go(String(p.id), String(p.input));
    },
    'web.nav': (p) => web.nav(String(p.id), p.to as WebNav),
    'web.select': (p) => web.select(String(p.id)),
    'web.close': (p) => web.close(String(p.id)),
    'browser.resize': (p) => resizeBrowser(Number(p.width)),
    'shell.surface': (p) => {
      surface = { layer: p.layer, chat: p.chat, slot: onScreenRect(p.slot), pin: onScreenRect(p.pin), secret: secretSlotOf(p.secret), panel: p.panel };
      setPanelKind(surface.panel);
      applySurfaces();
      return {};
    },
    'incident.open': (p) => {
      needGesture(3_000);
      return incidents.open(String(p.id));
    },
    'incident.close': (p) => incidents.close(String(p.id)),
    'bulk.read': async (p) => {
      const today = kstToday(Date.now());
      const loose = vatDefault === 'included' ? 'total' : 'supply';
      let r: BulkRead;
      if (typeof p.data === 'string') {
        const mapping = typeof p.mapping === 'string' ? mappingFrom(p.mapping) : null;
        if (typeof p.mapping === 'string' && !mapping) throw new Error('bad_request');
        r = await readBulkFile(p.data, { readSheet: readSheetInSandbox, today: () => today }, mapping, loose);
      } else if (typeof p.text === 'string') r = readBulkText(p.text, today, loose);
      else throw new Error('bad_request');
      if (r.kind === 'rows') r.status = await bizStatus(statusTargets(r.rows, cps));
      log.event('bulk.read', { source: typeof p.data === 'string' ? 'file' : 'text', kind: r.kind, rows: r.kind === 'rows' ? r.rows.length : 0, reason: r.kind === 'none' ? r.reason : undefined, mapped: typeof p.mapping === 'string' ? 'yes' : undefined, closed: r.kind === 'rows' ? Object.keys(r.status ?? {}).length : undefined });
      return r;
    },
    'bulk.template': async () => {
      needGesture(3_000);
      if (!openRate.take(performance.now())) throw new Error('throttled');
      const dir = opts.downloadsDir ?? app.getPath('downloads');
      const stem = TEMPLATE_NAME.replace(/\.xlsx$/, '');
      let file = path.join(dir, TEMPLATE_NAME);
      for (let i = 2; i < 100; i++) {
        try {
          await fs.writeFile(file, await bulkTemplate(), { flag: 'wx' });
          break;
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw new Error('save_failed', { cause: e });
          file = path.join(dir, `${stem} (${i}).xlsx`);
        }
      }
      log.event('bulk.template', {});
      if (!opts.downloadsDir) desktop.showItemInFolder(file);
      return { name: path.basename(file) };
    },
    'bulk.issue': async (p) => {
      needGesture(3_000);
      if (!termsOk()) throw new Error('onboarding_terms');
      await needLogin();
      const today = kstToday(Date.now());
      const parsed = issueRowsFrom(String(p.rows ?? ''), today);
      if (!parsed.ok) {
        log.event('bulk.issue_refused', { code: parsed.code });
        throw new Error(parsed.code);
      }
      const rows = parsed.rows;
      const status = await bizStatus(rows.map((r) => r.bizNo));
      const blocked = rows.filter((r) => status[r.bizNo] === '03' || status[r.bizNo] === '');
      if (blocked.length) {
        log.event('bulk.issue_status', { blocked: blocked.length });
        return { kind: 'status', status };
      }
      const route = bulkRoute(rows, today);
      log.event('bulk.issue', { route, rows: rows.length });
      const parties: Counterparty[] = [];
      if (route !== 'sheet') for (const row of rows) parties.push(await bulkCounterparty(row));
      if (p.again === true) {
        const issued = await issuedInvoices();
        const due = new Set(againDue(issued).map((x) => x.cpId));
        if (parties.length !== rows.length || parties.some((c) => !due.has(c.id))) throw new Error('bulk.again_changed');
      }
      if (route === 'sheet') return startBulkSheet(rows);
      const made: Array<{ key: string; runId: string }> = [];
      for (const [i, row] of rows.entries()) {
        const d = runs.createDraft(parties[i]!, row.supply, 'separate', row.item, { writeDate: row.date });
        made.push({ key: row.key, runId: d.id });
      }
      pushBoard();
      const batched = runs.makeBatch(made.map((m) => m.runId));
      const first = batched ? runs.batchRuns(batched)[0] : runs.get(made[0]!.runId);
      if (!batched && first) runs.emit('update', first);
      if (first) autoPrepare(first.id);
      return { kind: 'started', route, runs: made, batchId: batched };
    },
    'docs.list': () => listDocs(),
    'docs.refresh': async () => ({ rows: await refreshNow(), auto: await certLoginReady() }),
    'docs.refreshSet': (p) => {
      needGesture(3_000);
      return setRefresh(String(p.code), p.on === true);
    },
    'issued.list': () => pastNow(),
    'pack.make': (p) => pack.make(packMonth(p.month)),
    'pack.paperAdd': async (p) => {
      needGesture(3_000);
      const month = packMonth(p.month);
      packProfile();
      const bytes = await pickFileBytes([{ name: '종이 증빙(사진, PDF)', extensions: ['jpg', 'jpeg', 'png', 'pdf'] }], win);
      if (!bytes) return { picked: false };
      return { picked: true, ...(await paper.add(bytes, month)) };
    },
    'pack.paperThumb': (p) => paper.thumb(p.docId),
    'pack.paperSave': async (p) => {
      needGesture(3_000);
      return paper.save(p);
    },
    'pack.paperRemove': async (p) => {
      needGesture(3_000);
      return paper.remove(p.docId);
    },
    'pack.reveal': async (p) => {
      needGesture(3_000);
      desktop.showItemInFolder(await packZip(p.month));
      return {};
    },
    'pack.share': async (p) => {
      needGesture(3_000);
      const file = await packZip(p.month);
      if (process.platform !== 'darwin') {
        desktop.showItemInFolder(file);
        return { via: 'folder' };
      }
      new ShareMenu({ filePaths: [file] }).popup({ window: win });
      return { via: 'share' };
    },
    'docs.import': docsCall(async (p) => {
      if (p.pick !== true && typeof p.pickId !== 'string' && !p.file) throw new Error('bad_request');
      if (typeof p.pickId !== 'string') needGesture(3_000);
      if (importing) throw new Error('busy');
      importing = true;
      try {
        const r = await docs.importPdf({ pickId: p.pickId, password: p.password, file: p.file });
        if (r?.status === 'imported') void docPush.refresh();
        return r;
      } finally {
        importing = false;
      }
    }),
    'docs.importCancel': (p) => {
      cancelPick(p.pickId);
      return {};
    },
    'docs.update': docsCall(async (p) => {
      const patch = (p.patch ?? {}) as Record<string, unknown>;
      const seen = (p.seen ?? {}) as Record<string, unknown>;
      const d = await docs.update(String(p.id), { docType: patch.docType, issuedOn: patch.issuedOn }, { docType: seen.docType, issuedOn: seen.issuedOn });
      void docPush.refresh();
      return d;
    }),
    'docs.rename': docsCall(async (p) => {
      const d = await docs.rename(String(p.id), String(p.name), String(p.seen));
      void docPush.refresh();
      return d;
    }),
    'docs.open': docsCall(async (p) => {
      needGesture(3_000);
      if (!openRate.take(performance.now())) throw new Error('throttled');
      await openFile(await cardFile({ doc: p.id }));
      return {};
    }),
    'docs.preview': async (p) => {
      try {
        const d = await docBytes(String(p.id));
        const ext = path.extname(d.name).slice(1).toLowerCase();
        if (!PRINTABLE.has(ext)) return { pages: [], total: 0 };
        const { pngs, totalPages } = await previewPagesInSandbox(d.bytes, ext === 'pdf' ? 'pdf' : 'image');
        return { pages: pngs.map((b) => `data:image/png;base64,${Buffer.from(b).toString('base64')}`), total: totalPages };
      } catch (e) {
        if (e instanceof DocparseError && NO_PREVIEW.has(e.code)) return { pages: [], total: 0, password: e.code === 'password_required' };
        throw docsError(e);
      }
    },
    'chat.file': docsCall(async (p) => {
      needGesture(3_000);
      if (!openRate.take(performance.now())) throw new Error('throttled');
      const f = await cardFile(p);
      if (p.how === 'open') {
        await openFile(f);
        return { done: true };
      }
      if (p.how === 'save') {
        const to = await dialog.showSaveDialog(win, { defaultPath: path.join(opts.downloadsDir ?? app.getPath('downloads'), f.name) });
        if (to.canceled || !to.filePath) return { done: false };
        await fs.writeFile(to.filePath, f.bytes);
        log.event('chat.card_file', { how: 'save' });
        return { done: true };
      }
      const ext = path.extname(f.name).slice(1).toLowerCase();
      if (!PRINTABLE.has(ext)) throw new Error('print_blocked');
      const done = await printPngs(await printPagesInSandbox(f.bytes, ext === 'pdf' ? 'pdf' : 'image'));
      log.event('chat.card_file', { how: 'print', done });
      return { done };
    }),
    'docs.delete': docsCall(async (p) => {
      needGesture(3_000);
      const d = await docs.remove(String(p.id));
      const mem = d.runId ? store.docs.findIndex((x) => x.id === `d-${d.runId}`) : -1;
      if (mem >= 0) store.docs.splice(mem, 1);
      docRun.delete(d.id);
      const kept = keepIssuedOn(refreshList, d.docType, d.issuedOn);
      if (kept) await saveRefresh(kept);
      void docPush.refresh();
      return {};
    }),
    'docs.reveal': docsCall(async (p) => {
      needGesture(3_000);
      if (!openRate.take(performance.now())) throw new Error('throttled');
      const d = await docBytes(String(p.id));
      desktop.showItemInFolder(await writeOpenCopy(openDir, String(p.id), d.name, d.bytes));
      return {};
    }),
    'counterparty.save': async (p) => {
      const saved = await cpBook.save(p);
      if (fixture) delete fixture.itemHints[saved.bizNo];
      try {
        await cpBook.setFirstItem(saved.id, p.item);
      } finally {
        await refresh();
      }
      return { id: saved.id, counterparties: cps };
    },
    'counterparty.setEmail': async (p) => {
      await cpBook.setEmail(String(p.id), String(p.email));
      await refresh();
      return { counterparties: cps };
    },
    'counterparty.delete': async (p) => {
      needGesture(3_000);
      await cpBook.remove(String(p.id));
      await refresh();
      pushBoard();
      return { counterparties: cps };
    },
    'counterparty.readCert': () => {
      needGesture(3_000);
      return cpBook.readCert();
    },
    'counterparties.list': async () => {
      await refresh();
      return cps;
    },
    'profiles.list': async () => {
      await refresh();
      return profiles();
    },
    'account.view': async () => {
      await accountInit();
      return account.view();
    },
    'account.pass': async () => {
      needGesture(3_000);
      await accountInit();
      const client = accountClient;
      if (!client) throw new Error('account_unavailable');
      const c = await runPass({ client, install: await passInstall.tag(), open: passWindow, log: (n, d) => log.event(n, d) });
      if (!c) return { result: 'closed' as const, account: account.view(), lock: lockHost.view() };
      const result = await admit(c);
      return { result, account: account.view(), lock: lockHost.view() };
    },
    'account.wipe': async (p) => {
      needGesture(3_000);
      const c = wipeAsk;
      wipeAsk = null;
      if (!c || !p.confirm) {
        log.event('main.profile_wipe', { step: 'ask', result: c ? 'cancel' : 'none' });
        return { result: 'cancelled' as const };
      }
      try {
        await startOverWith(c);
      } catch (e) {
        wipeAsk = c;
        throw e;
      }
      return { result: 'restarting' as const };
    },
    'account.signOut': async () => {
      needGesture(3_000);
      await accountInit();
      if (runs.anyActive()) throw new Error('run_active');
      pairReset();
      phoneLink?.stop();
      phoneLink = null;
      syncAwake();
      const v = afterAccount(await account.signOut());
      await web.reset();
      pushBoard();
      return v;
    },
    'billing.view': async () => billingCall((c, a) => c.billing(a)),
    'billing.ask': async () => ({ ask: billingAsk(path.join(paths.userData, 'billing-ask'), await billingCall((c, a) => c.billing(a))) }),
    'chat.usage': async () => chatUsage(),
    'billing.subscribe': async () => {
      needGesture(3_000);
      const { checkoutUrl } = await billingCall<{ checkoutUrl: string }>((c, a) => c.billingCheckout(a));
      await (opts.billingOpen ?? openBillingCheckout)(checkoutUrl, opts.remote?.cloud?.accountOrigin ?? CLOUD_ORIGIN);
      log.event('main.billing_checkout_opened');
      return {};
    },
    'billing.cancel': async () => {
      needGesture(3_000);
      await billingCall((c, a) => c.billingCancel(a));
      log.event('main.billing_canceled');
      return billingCall((c, a) => c.billing(a));
    },
    'billing.refund': async () => {
      needGesture(3_000);
      const r = await billingCall<{ amountKrw: number }>((c, a) => c.billingRefund(a));
      log.event('main.billing_refunded');
      return { ...(await billingCall<BillingView>((c, a) => c.billing(a))), refundedKrw: r.amountKrw };
    },
    'account.deletion': async () => {
      await accountInit();
      const d = account.device();
      if (!d) throw new Error('account_signed_out');
      return d.deletion();
    },
    'account.delete': async () => {
      needGesture(3_000);
      await accountInit();
      const d = account.device();
      if (!d) throw new Error('account_signed_out');
      const r = await d.requestDelete();
      log.event('main.account_delete_request', { result: 'ok' });
      return r;
    },
    'account.phone': async () => {
      needGesture(2_000);
      await accountInit();
      if (!account.device()) throw new Error('account_signed_out');
      await lockHost.startChange(() => void changePhone());
      return lockHost.view();
    },
    'account.deleteCancel': async () => {
      needGesture(3_000);
      await accountInit();
      const d = account.device();
      if (!d) throw new Error('account_signed_out');
      await d.cancelDelete();
      log.event('main.account_delete_cancel', { result: 'ok' });
      return { deleteAfter: null };
    },
    'pair.open': async () => {
      needGesture(3_000);
      await accountInit();
      await pairAllowed();
      return pairing().start();
    },
    'pair.view': async () => pairHost?.view() ?? { step: 'idle', qr: null, expiresAt: null, phoneName: null, triesLeft: null, error: null },
    'pair.submit': async (p) => {
      needTyping(3_000);
      return pairing().submitSas(String(p.code).slice(0, 6));
    },
    'pair.retry': async () => {
      needGesture(3_000);
      await accountInit();
      await pairAllowed();
      const h = pairing();
      h.cancel();
      return h.start();
    },
    'pair.cancel': async () => pairHost?.dismiss() ?? { step: 'idle', qr: null, expiresAt: null, phoneName: null, triesLeft: null, error: null },
    'lock.view': async () => {
      await lockReady;
      return lockHost.view();
    },
    'lock.step': async (p) => {
      lockHost.setStep(p.step);
      return lockHost.view();
    },
    'lock.pin': async () => {
      needGesture(2_000);
      await lockHost.openPin();
      return lockHost.view();
    },
    'lock.pinCreate': async () => {
      needGesture(2_000);
      await lockHost.createPin();
      return lockHost.view();
    },
    'lock.pinGone': async () => {
      lockHost.pinGone();
      return lockHost.view();
    },
    'lock.pinChange': async () => {
      needGesture(2_000);
      await lockHost.startChange();
      return lockHost.view();
    },
    'lock.pinChangeCancel': async () => {
      lockHost.cancelChange();
      return lockHost.view();
    },
    'lock.idleSet': async (p) => {
      needGesture(3_000);
      await lockHost.setIdleMin(Number(p.min));
      return lockHost.view();
    },
    'lock.now': async () => {
      try {
        needGesture(3_000);
      } catch (e) {
        log.event('main.lock_now', { result: 'gesture_required' });
        throw e;
      }
      await lockHost.lockNow();
      const v = lockHost.view();
      log.event('main.lock_now', { result: v.locked ? 'locked' : lockHost.open ? 'not_guarded' : 'closed' });
      return v;
    },
    'devices.list': async () => {
      await accountInit();
      return { devices: withApproval(await devicesOf().list()) };
    },
    'devices.px': async (p) => {
      needGesture(3_000);
      await accountInit();
      const id = String(p.deviceId);
      const pairs = (phoneLink?.list() ?? []).filter((x) => x.deviceId === id);
      if (!pairs.length) throw new Error('device.not_phone');
      for (const x of pairs) await (p.on === true ? phoneLink!.allowPx(x.pairId) : phoneLink!.revokePx(x.pairId));
      return { devices: withApproval(await devicesOf().list()) };
    },
    'devices.unlink': async (p) => {
      needGesture(3_000);
      await accountInit();
      const devices = await devicesOf().unlink(String(p.deviceId));
      send({ type: 'account', account: account.view() });
      syncAwake();
            return { devices };
    },
    'devices.leave': async () => {
      needGesture(3_000);
      await accountInit();
      if (runs.anyActive()) throw new Error('run_active');
      await devicesOf().leave();
      pairReset();
      phoneLink?.stop();
      phoneLink = null;
      deviceMgr = null;
      syncAwake();
      const v = afterAccount(await account.signOut());
      await web.reset();
      pushBoard();
      return v;
    },
    'onboarding.reply': async (p) => {
      needGesture(3_000);
      if (!onb) throw new Error('onboarding_done');
      if (p.step !== 'terms') await needLogin();
      const r = await onb.answer({ step: p.step, choice: p.choice, fields: p.fields, certId: p.certId, tasks: p.tasks } as Parameters<OnboardingFlow['answer']>[0]);
      if (onb.done) pushBoard();
      return { onboarding: await onbView(), request: r.request ?? null, profiles: profiles() };
    },
    'onboarding.findBiz': async (p) => {
      needGesture(3_000);
      await needLogin();
      if (!onb) throw new Error('onboarding_done');
      if (onb.state.step !== 'biz-find') throw new Error('stale_step');
      const cert = onb.state.certs.find((c) => c.id === p.certId);
      if (!cert || cert.usable === false) throw new Error('bad_cert');
      await storeCertField();
      const r = await onbExternal.findBiz(cert.id);
      await onb.found(cert.id, r);
      return { onboarding: await onbView(), result: r.result };
    },
    'onboarding.findStop': async () => {
      needGesture(3_000);
      await bizFind.stop();
      return { ok: true };
    },
    'auth.pick': async (p) => {
      needGesture(3_000);
      await needLogin();
      if (!onb) throw new Error('onboarding_unavailable');
      await onb.changeAuth(p.choice, p.choice === 'cert' ? (p.certId ?? null) : null);
      pushBoard();
      return { profiles: profiles(), edits: editLog.list() };
    },
    'certMemory.status': async () => ({ remembered: await certMemory.has() }),
    'certName.status': () => certNameStatus(),
    'certName.clear': async () => {
      needGesture(3_000);
      return clearCertName();
    },
    'certMemory.forget': async () => {
      needGesture(3_000);
      await certMemory.forget('user');
      return { remembered: await certMemory.has() };
    },
    'certMemory.save': async () => {
      needGesture(3_000);
      return storeCertField();
    },
    'secret.answer': (p) => {
      if (p.cancel !== true) needGesture(3_000);
      return answerSecret(p);
    },
    'security.check': async () => {
      const st = securityNow();
      pushBoard();
      return st;
    },
    'security.install': async () => {
      needGesture(3_000);
      const st = securityNow();
      if (!st.installKey) throw new Error('no_installer');
      await (opts.security?.install ?? openExternalKey)(st.installKey);
      log.event('main.security_install_open', { platform: process.platform === 'darwin' ? 1 : 0 });
      return { opened: true };
    },
    'feedback.capture': async () => {
      const img = await win.webContents.capturePage();
      const sized = img.getSize().width > 1600 ? img.resize({ width: 1600 }) : img;
      lastScreen = new Uint8Array(sized.toJPEG(80));
      return { preview: sized.resize({ width: 240 }).toDataURL() };
    },
    'feedback.send': async (p) => {
      needGesture(3_000);
      const note = p.note.trim().slice(0, FEEDBACK_NOTE_MAX);
      if (!note) throw new Error('bad_note');
      const result = await sendFeedback(
        { client: opts.remote?.keys ? (opts.remote.cloud?.account ?? null) : null, device: mailDeps().device, log: (n, d) => log.event(n, d) },
        { appVersion: runVersion(app.isPackaged, process.env, () => app.getVersion()), note, shot: p.shot ? lastScreen : null, logs: p.logs ? await recentLogs(paths.logs) : null },
      );
      if (result === 'sent') lastScreen = null;
      return { result };
    },
    'legal.open': async (p) => {
      needGesture(3_000);
      await openExternalKey(p.doc === 'privacy' ? 'legal.privacy' : 'legal.terms');
      return { opened: true };
    },
    'security.start': async () => {
      needGesture(3_000);
      const ok = opts.security?.start ? opts.security.start() : startSecurityProgram();
      for (let i = 0; i < 20 && ok && securityBlocks(securityNow()); i++) await new Promise((r) => setTimeout(r, 250));
      const st = securityNow();
      pushBoard();
      return st;
    },
    'chrome.install': async () => {
      needGesture(3_000);
      await openExternalKey('chrome');
      return { opened: true };
    },
    'chrome.check': async () => {
      const ready = chromeReady();
      pushBoard();
      return { ready };
    },
    'onboarding.reopen': async (p) => {
      needGesture(3_000);
      await needLogin();
      if (!onb) throw new Error('onboarding_unavailable');
      await onb.reopen(p.item as RedoItem);
      onbShow = true;
      pushBoard();
      return { onboarding: await onbView(), profiles: profiles() };
    },
    'profile.edit': async (p) => {
      needGesture(3_000);
      await needLogin();
      if (onb && !onb.done) throw new Error('onboarding_open');
      const r = await editor.save((p.fields ?? {}) as Record<string, unknown>, p.confirmUnverified === true);
      return { ...r, profiles: profiles(), edits: editLog.list() };
    },
    ...bankShellHandlers(bank, () => pushBoard()),
    'bank.pickStatement': () => {
      needGesture(3_000);
      return bank.pickStatement();
    },
    'bank.refresh': (p) => {
      needGesture(3_000);
      return bank.call('bank.refresh', { accountId: p.accountId });
    },
    // 월 리포트 PDF(ADR-068 결정 11). 화면을 찍지 않고 같은 리포트 값으로 그려 다운로드 폴더에 둔다
    'bank.reportPdf': async (p) => {
      needGesture(3_000);
      if (!openRate.take(performance.now())) throw new Error('throttled');
      return { name: path.basename(await makeReportPdf(String(p.month), Number(p.months))) };
    },
    // 리포트 [최신화]: 사람이 눌러 지금 받는다. 끝나면 장부 알림으로 화면이 다시 읽는다
    'bank.reportSync': async (p) => {
      needGesture(3_000);
      if (warm) await stopWarm();
      const result = await reportSync!.start('human', { consent: p.consent === true });
      return result === 'setup' ? { result, setup: setupNeeds() } : { result };
    },
    'bank.reportSyncState': async () => ({ sync: reportSync!.progress, simpleAuth: profiles().business.auth === SIGN_LABEL.simple_auth, needPassword: profiles().business.auth === SIGN_LABEL.cert && !(await certMemory.has()) }),
    'bank.reportCert': async () => {
      const { all, mine } = await myCerts();
      const cur = [...mine].sort((a, b) => Number(b.usable) - Number(a.usable) || b.expiresOn.localeCompare(a.expiresOn))[0] ?? null;
      const view = (c: (typeof all)[number]) => ({ id: c.id, owner: c.owner, expiresOn: c.expiresOn, usable: c.usable, ...(c.why ? { why: c.why } : {}) });
      return { cert: cur ? view(cur) : null, certs: all.map(view) };
    },
    'bank.reportCertUse': async (p) => {
      needGesture(3_000);
      await useReportCert(p.certId);
      return {};
    },
    'bank.reportStop': async () => {
      needGesture(3_000);
      await reportSync!.stop();
      return {};
    },
    'bank.reportSimpleAuth': async (p) => {
      needGesture(3_000);
      if (p.op === 'complete') await reportSync!.simpleDone();
      else await reportSync!.simpleRequest(p.provider ? { provider: p.provider, name: String(p.name ?? ''), birth: String(p.birth ?? ''), phone: String(p.phone ?? ''), ...(p.carrier ? { carrier: p.carrier } : {}) } : undefined);
      return {};
    },
    'bank.reportFile': async (p) => {
      needGesture(3_000);
      if (!reportSaved) throw new Error('not_found');
      const file = reportSaved;
      if (!(await fs.access(file).then(() => true, () => false))) throw new Error('not_found');
      if (p.how === 'reveal') desktop.showItemInFolder(file);
      else if (await desktop.openPath(file)) throw new Error('open_failed');
      return {};
    },
    'bank.pickInvoices': async () => {
      needGesture(3_000);
      const r = await bank.pickInvoices();
      pushBoard();
      return r;
    },
    'profile.readCert': async () => {
      needGesture(3_000);
      await needLogin();
      if (readingCert) throw new Error('busy');
      readingCert = true;
      try {
        const f = await readOwnCert();
        if (f === null) return { found: false, reason: 'cancelled' };
        if (f === 'unreadable') return { found: false, reason: 'unreadable' };
        return { found: true, fields: f };
      } finally {
        readingCert = false;
      }
    },
    'update.view': () => ({ ready: updater?.ready() === true, waits: updater?.installWaits() === true }),
    'update.check': async () => {
      needGesture(3_000);
      if (!updater) return { state: 'none' };
      if (updater.ready()) return { state: 'ready' };
      const r = await updater.check();
      log.event('main.update_check_asked', { result: r.result });
      if (updater.ready()) return { state: 'ready' };
      return { state: r.result === 'none' ? 'none' : 'failed' };
    },
    'update.install': async () => {
      needGesture(3_000);
      return { result: (await updater?.requestInstall()) ?? 'none' };
    },
    'clipboard.copy': (p) => {
      needGesture(3_000);
      if (!copyRate.take(performance.now())) throw new Error('throttled');
      clipboard.writeText(String(p.text ?? '').slice(0, 200));
      return {};
    },
  };
  const answerRequest = handlers['request.send'];
  handlers['request.send'] = async (p) => {
    const reply = (await answerRequest(p)) as { kind: string; text?: unknown };
    if (reply.kind !== 'reaction' && typeof reply.text === 'string') keepChat('app', reply.text);
    return reply;
  };
  const answerDoc = handlers['doc.request'];
  handlers['doc.request'] = async (p) => {
    const reply = (await answerDoc(p)) as { text?: unknown };
    if (typeof reply.text === 'string') keepChat('app', reply.text);
    return reply;
  };

  wc.on('console-message', (ev) => {
    const m = ev.level === 'error' ? /^Uncaught (?:\(in promise\) )?(?:([A-Za-z][A-Za-z0-9_]*): )?([\s\S]*)$/.exec(ev.message) : null;
    if (!m || !opts.crash) return;
    const err = new Error(m[2]);
    err.name = m[1] ?? 'Error';
    err.stack = `    at ${ev.sourceId}:${ev.lineNumber}:0`;
    opts.crash.report('pc.renderer.error', err);
  });

  const heldWhileLocked = new Map<string, Promise<unknown>>();
  ipcMain.handle('sax', async (e, req: { method?: unknown; params?: unknown }) => {
    if (e.sender !== wc || e.senderFrame?.url !== SHELL_URL) throw new Error('forbidden');
    if (refusedOnWakePress(String(req?.method), req?.params)) refuseWakePress();
    if (!lockHost.locked || SHELL_METHODS_WHILE_LOCKED.has(String(req?.method))) return dispatchShell(e.senderFrame, SHELL_URL, handlers, req);
    const from = { url: e.senderFrame.url, parent: e.senderFrame.parent };
    const key = JSON.stringify([req?.method, req?.params ?? null]);
    const held = heldWhileLocked.get(key) ?? (async () => {
      while (lockHost.locked) await new Promise<void>((go) => unlockWaiters.push(go));
      heldWhileLocked.delete(key);
      return dispatchShell(from, SHELL_URL, handlers, req);
    })();
    heldWhileLocked.set(key, held);
    return held;
  });

  const startAppUpdater = async (w: UpdateWiring): Promise<UpdateHost | null> => {
    try {
      const { electronInstaller } = await import('./update-electron.ts');
      const { egressUpdateSources } = await import('./update-sources.ts');
      const eu = (await import('electron-updater')).default;
      const u = w.updater ?? (eu.autoUpdater as unknown as AppUpdaterLike);
      const trust = w.trust ?? ((await host.rpc('db.query.registry.pins', {})) as TrustRoot);
      const revocation = async (): Promise<Revocation> => {
        const r = (await host.rpc('db.query.registry.revocation', {})) as { keyIds?: unknown; fresh?: unknown } | null;
        return { keyIds: new Set(Array.isArray(r?.keyIds) ? r.keyIds.filter((k): k is string => typeof k === 'string') : []), fresh: r?.fresh === true };
      };
      const h = startUpdateHost({
        sources: egressUpdateSources({ egress: w.egress, trust, revocation }),
        installer: electronInstaller(u, { origin: w.origin, channel: w.channel, Provider: eu.Provider as unknown as ProviderBase, loopback: w.loopback, relaunch: w.relaunch }),
        channel: w.channel,
        platform: process.platform === 'darwin' ? 'darwin' : 'win32',
        installedVersion: app.getVersion(),
        stateFile: path.join(appPaths(root ?? defaultAppRoot()).userData, 'updater-state.json'),
        policy: updatePolicy({ testBuild: w.testBuild, setting: w.setting, log: (n, d) => log.event(n, d) }),
        idle: () => {
          const list = runs.list();
          return {
            runActive: list.some((r) => runs.isActive(r.id)),
            commitZone: bar.visible || list.some((r) => r.status === 'issuing' || r.inDoubt === true),
            daemonRunning: false,
          };
        },
        onStale: () => {
          try {
            showOsNotification({ title: '택스오프', body: '14일 동안 업데이트를 확인하지 못했어요. 인터넷 연결을 확인해 주세요.' }, () => {});
          } catch {
            // 알림을 못 띄우는 환경이면 로그(main.update_stale_notice)만 남는다
          }
        },
        onReady: () => send({ type: 'update', ready: true }),
        away: () => !win.isDestroyed() && !win.isFocused() && (screenLocked || powerMonitor.getSystemIdleTime() >= UPDATE_AWAY_SEC),
        log: (n, d) => log.event(n, d),
      });
      void registrySync('update').finally(() => void h.check());
      return h;
    } catch (e) {
      log.event('main.update_start_failed', { error: (e as Error).message.slice(0, 80) });
      return null;
    }
  };
  const reportIdle = () => void host.control('session.idle', { idleSec: powerMonitor.getSystemIdleTime() }).catch(() => {});
  const idleTimer = setInterval(reportIdle, SESSION_IDLE_REPORT_MS);
  idleTimer.unref();
  const SESSION_KINDS = ['lock-screen', 'unlock-screen', 'suspend', 'resume'] as const;
  const onSession = SESSION_KINDS.map((kind) => {
    const fn = () => {
      void host.control('session.event', { kind }).catch(() => {});
      if (kind === 'lock-screen') screenLocked = true;
      else if (kind === 'unlock-screen') screenLocked = false;
      if (kind === 'unlock-screen' || kind === 'resume') reportIdle();
      if (kind === 'resume') phoneLink?.wake('resume');
      else if (kind === 'unlock-screen') phoneLink?.wake('unlock');
      if (kind === 'unlock-screen') setTimeout(() => void keepHometax('unlock'), 20_000).unref();
      if (kind === 'unlock-screen' || (kind === 'resume' && !screenLocked)) issueCheck?.back(20_000);
      if (kind === 'resume') {
        runs.woke();
        if (fixture) void keepHometax('resume');
      }
    };
    powerMonitor.on(kind as 'resume', fn);
    return { kind, fn };
  });
  markLock(lockHost.refresh().then(() => undefined, () => log.event('main.lock_state_failed')));
  // 잠긴 채 켜면 엔진은 잠금이 풀릴 때까지 DB 열쇠를 기다린다. 화면은 먼저 띄워 잠금 화면이 보이게 한다.
  const page = win.loadURL(SHELL_URL);
  const ready = (async () => {
    try {
      await host.ready;
      reportIdle();
      void invoiceFiles.sealOld().then(
        (r) => (r.sealed || r.failed.length) && log.event('main.files_sealed', { sealed: r.sealed, failed: r.failed.length, ...(r.failed[0] ? { error: r.failed[0].code } : {}) }),
        (e: NodeJS.ErrnoException) => log.event('main.files_sealed', { sealed: 0, failed: 1, error: e.code ?? 'error' }),
      );
    } catch (e) {
      const text = fatalText((e as Error).message);
      if (text) dialog.showErrorBox('택스오프', text);
      throw e;
    }
    if (fixture) await fixture.seed(host);
    void accountInit()
      .catch(() => null)
      .then(() => {
        const dev = account.device();
        return dev ? lockHost.identity(dev.deviceId) : undefined;
      });
    void registrySync('boot');
    await refresh();
    if (opts.onboarding) onb = new OnboardingFlow(onbPorts);
    else if (!fixture) {
      const saved = (await onbStore.load()) ?? (await onbStore.importLegacyFile(legacyOnbFile));
      if (saved) {
        onb = new OnboardingFlow(onbPorts, saved);
        onbShow = !onb.done;
      } else if (!business) onb = new OnboardingFlow(onbPorts);
    }
    markBooted();
    await page;
    if (!fixture && opts.daemon !== false) {
      daemon = startDaemonHost({
        rpc: (m, p) => host.rpc(m, p),
        show: showOsNotification,
        onDelivered: () => pushBoard(),
        onOpen: () => {
          if (win.isDestroyed()) return;
          if (win.isMinimized()) win.restore();
          win.show();
          win.focus();
        },
        stateFile: path.join(appPaths(root ?? defaultAppRoot()).userData, 'daemon-state.json'),
        log: (n, d) => log.event(n, d),
      });
    }
    if (!fixture) powerMonitor.on('resume', onResume);
    if (!fixture && app.isPackaged && opts.update) updater = await startAppUpdater(opts.update);
  })();
  const rehearse = async () => {
    try {
      if (lockHost.locked) throw new Error('locked');
      if (runs.anyActive()) throw new Error('busy');
      const find = () => cps.find((c) => c.bizNo.replace(/\D/g, '') === REHEARSAL.bizNo);
      if (!find()) {
        await cpBook.save({ name: REHEARSAL.name, bizNo: REHEARSAL.bizNo });
        await refresh();
      }
      const cp = find();
      if (!cp) throw new Error('no_counterparty');
      const d = runs.rehearsalDraft(cp);
      pushBoard();
      log.event('main.rehearsal_started', { runId: d.id });
      await prepareNow(d.id);
    } catch (e) {
      log.event('main.rehearsal_failed', { error: (e as Error).message.slice(0, 60) });
    }
  };
  const stopRehearsals = () => {
    for (const r of runs.list()) {
      if (!r.rehearsal || !runs.isActive(r.id)) continue;
      log.event('main.rehearsal_stop', { runId: r.id });
      void runs.stop(r.id).catch((e: Error) => log.event('main.rehearsal_stop_failed', { error: e.message.slice(0, 60) }));
    }
  };
  const certRehearse = async (doc: CertDocDef) => {
    try {
      if (lockHost.locked) throw new Error('locked');
      if (runs.anyActive()) throw new Error('busy');
      const d = runs.createCertDraft(doc.code, certInputsFor(doc, '', kstToday(Date.now())), { rehearsal: true });
      pushBoard();
      log.event('main.rehearsal_started', { runId: d.id, playbook: doc.playbookId });
      await prepareNow(d.id);
    } catch (e) {
      log.event('main.rehearsal_failed', { error: (e as Error).message.slice(0, 60) });
    }
  };
  if (process.platform === 'win32') app.setAboutPanelOptions({ applicationName: '택스오프', applicationVersion: app.getVersion() });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        role: 'appMenu',
        label: '택스오프',
        submenu: [
          { role: 'about', label: '택스오프 정보' },
          { type: 'separator' },
          { role: 'services', label: '서비스' },
          { type: 'separator' },
          { role: 'hide', label: '택스오프 가리기' },
          { role: 'hideOthers', label: '기타 가리기' },
          { role: 'unhide', label: '모두 보기' },
          { type: 'separator' },
          { role: 'quit', label: '택스오프 끝내기', accelerator: 'CmdOrCtrl+Q' },
        ],
      },
      {
        label: '편집',
        submenu: [
          { role: 'undo', label: '실행 취소' },
          { role: 'redo', label: '실행 복귀' },
          { type: 'separator' },
          { role: 'cut', label: '오려두기' },
          { role: 'copy', label: '복사하기' },
          { role: 'paste', label: '붙여넣기' },
          { role: 'selectAll', label: '모두 선택' },
        ],
      },
      {
        label: '도구',
        submenu: [
          { id: 'rehearsal', label: '홈택스 예행(발급 안 함)', click: () => void rehearse() },
          { label: '민원증명 예행(발급 안 함)', submenu: CERT_DOCS_SHOWN.filter((d) => d.portal === 'hometax').map((d) => ({ id: `certRehearsal.${d.code}`, label: d.label, click: () => void certRehearse(d) })) },
          { id: 'rehearsalStop', label: '예행 중지', click: () => stopRehearsals() },
        ],
      },
      { label: '창', submenu: [{ role: 'minimize', label: '최소화' }, { role: 'close', label: '창 닫기' }] },
    ]),
  );
  const close = async () => {
    clearInterval(boardDayTimer);
    clearInterval(registryTimer);
    clearInterval(keepTimer);
    daemon?.stop();
    powerMonitor.removeListener('resume', onResume);
    clearInterval(idleTimer);
    for (const { kind, fn } of onSession) powerMonitor.removeListener(kind as 'resume', fn);
    updater?.stop();
    pairHost?.cancel();
    for (const r of pairedThisRun) r.channel.close();
    phoneLink?.stop();
    stayAwake.set(false);
    app.removeListener('before-quit', onBeforeQuit);
    app.removeListener('will-quit', wipePlainCopies);
    wipePlainCopies();
    if (process.platform === 'darwin') nativeUpdater.removeListener('before-quit-for-update', onBeforeQuit);
    app.removeListener('activate', onActivate);
    powerMonitor.removeListener('on-ac', onPowerSource);
    powerMonitor.removeListener('on-battery', onPowerSource);
    watchChromeFront(false);
    closeSecret();
    closeField();
    ipcMain.removeListener(IPC.vaultField, onVaultField);
    await host.shutdown().catch(() => {});
    await fixture?.close().catch(() => {});
  };
  return { win, bar, runs, store, host, fixture, ready, methods: Object.keys(handlers), secretAsk: () => (secretAsk ? { reqId: secretAsk.reqId, kind: secretAsk.bind.kind, runId: secretAsk.bind.runId } : null), close };
}
