import { g24Card, g24Panel } from './shell-g24.js';
import { authPickCard, certPwCard, cpAddCard, createCertSheet, depositAskCard, depositCard, emailCard, feedbackCard, fileCard, phoneCard, phonePaint, phoneRelease, pinCard, pinChanged } from './shell-chat-cards.js';
import { introDone, onboardingView, showOnbError } from './shell-onboarding.js';
import { accountErrText, loginScreen, wipeScreen } from './shell-account.js';
import { pairButton, pairErrText, pairLeftText, pairModal, pairOpen, pairStage, pairTtlText } from './shell-pair.js';
import { BIZ_EDIT_ERR, bizEditStart, bizProfileCard } from './shell-biz.js';
import { createBilling } from './shell-billing.js';
import { createDevices } from './shell-devices.js';
import { BANK_ERR, createBankScreen, owedByCp } from './shell-bank.js';
import { createBankChat } from './shell-bank-chat.js';
import { createReportScreen, neverFetched, SYNC_ERR } from './shell-report.js';
import { simpleDraft, simpleForm, simpleIdentity, SIMPLE_ERR } from './shell-simple.js';
import { createBulk } from './shell-bulk.js';
import { CPS_ASK, createCpsImport } from './shell-cps-import.js';
import { createAddressCards } from './shell-address.js';
import { SCREEN_TARGET } from './shell-screens.js';
import { createFeedback, FEEDBACK_DONE } from './shell-feedback.js';
import { actions, isModalBackdrop, modal, pickModal } from './shell-ui.js';
import { chipRow, cpState, docIssuer, docMark, findBox, findCps, findIn, firstSound, sortMenu } from './shell-lists.js';
import { lockScreen } from './shell-lock.js';
import { bizDigits, bizNoInput, checkFields, dateInput, emailInput, field, fieldBox, fieldError, keys, LIMITS, onScreen, secretInput, selectInput, shownFor, textInput, vaultSecret } from './fields.js';
import { pressHold } from './press-hold.js';
import { approvalText, dayText, historyCard, setMore, setWatch, DONE_MAIL_TEXT, GESTURE_TEXT, josa, batchCard, btn, cpGroup, setHead, setItem, setLink, setList, CHIP, emptyState, noteGroup, CHROME_GUIDE_TEXT, ISSUE_DATE_HELD_TEXT, securityBox, NO_FILE_TEXT, CERT_NO_FILE_TEXT, fileBtns, museStamp, ISSUE_AGE_TEXT, issuedLongAgo, fmtBiz, h, icon, kv, note, num, replyOptions, runPanel, runSteps, runTitle, settling, steps, browserPane, webPane, browserTabs, webNavButtons, webScreen, runDock, browserTabTitle, browserUrlParts, portalOf, taskCard, modelRow, serverRow, whereRows, amendWhatModal, certPickModal, won as wonText, bigWon, detailHead, listGroup, listRow, pageHead, clockText, hmText, pageBack, kstDay, kstToday, seenAgo } from './shell-views.js';

const call = (m, p) => window.sax.call(m, p);
const $ = (s) => document.querySelector(s);

const state = {
  reask: null,
  screen: null,
  browser: { shown: false, available: false, runId: null, embedded: false, width: 0 },
  web: null,
  webOn: false,
  runTabClosed: null,
  dockOpen: false,
  amendAll: new Set(),
  stepsOpen: new Set(),
  boot: null,
  today: kstToday(),
  view: 'chat',
  profile: 'business',
  sending: false,
  runs: new Map(),
  batchGone: new Map(),
  g24: new Map(),
  docs: [],
  cps: [],
  load: { cps: null, docs: null },
  panel: null,
  runWatch: null,
  inboxOpen: false,
  menu: false,
  editing: null,
  editingFields: null,
  editingCp: null,
  vat: null,
  composing: false,
  asking: false,
  lastMe: null,
  waitEl: null,
  barActive: false,
  board: null,
  onb: null,
  docFilter: 'all',
  docQ: '',
  docSort: 'recent',
  docSel: null,
  actSel: null,
  authAsk: null,
  docChecking: false,
  issueChecking: 0,
  cpQ: '',
  cpShown: { key: '', n: 0 },
  cpSort: 'recent',
  cpChip: 'all',
  cpSel: null,
  cpInv: null,
  cpInvAll: null,
  cpUnpaid: [],
  cpSales: new Map(),
  pop: null,
  docImport: null,
  docLocked: new Set(),
  docPreview: new Map(),
  docPreviewing: false,
  docPreviewFailed: null,
  docRefresh: { rows: [], auto: false },
  docBusy: false,
  docDraft: null,
  docEdit: null,
  docAsk: null,
  docUpdating: false,
  docsRev: 0,
  setTab: 'biz',
  deletion: null,
  account: null,
  login: null,
  pair: null,
  pairBusy: false,
  pairCode: '',
  updateAsk: null,
  lock: null,
};

let toastTimer;
/** 잠깐 알리는 글. 마친 일은 kind 'done'으로 체크를, 나머지(실패·안내)는 안내 표를 앞에 둔다 */
function toast(text, kind = 'note', acts = []) {
  const t = $('#toast');
  const hideLater = () => {
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), acts.length ? 10_000 : 6000);
  };
  t.className = [kind === 'done' ? 'is-done' : '', acts.length ? 'has-acts' : ''].filter(Boolean).join(' ');
  t.replaceChildren(icon(kind === 'done' ? 'check' : 'info'), h('span', {}, text), ...(acts.length ? [h('div', { class: 'toast-acts' }, ...acts)] : []));
  t.onmouseenter = () => clearTimeout(toastTimer);
  t.onmouseleave = hideLater;
  t.hidden = false;
  hideLater();
}
const errText = (e) => String(e?.message || e).replace(/^Error invoking remote method 'sax': (\w*Error: )?/, '');
const COMMON_ERR = {
  gesture_required: GESTURE_TEXT,
  account_required: '먼저 로그인해 주세요.',
  busy: '처리 중이에요. 잠시 뒤에 다시 해 주세요.',
  throttled: '잠시 뒤 다시 눌러 주세요.',
  not_found: '찾지 못했어요. 화면을 다시 열어 주세요.',
  run_active: '발급이 진행 중이라 지금은 할 수 없어요. 끝난 뒤에 해 주세요.',
};
const GENERIC_ERR = '처리하지 못했어요. 잠시 뒤 다시 해 주세요.';
const human = (e, table = {}) => {
  const c = errText(e);
  return table[c] || COMMON_ERR[c] || GENERIC_ERR;
};

const DOC_ERR = {
  profile_required: '내 사업장을 먼저 등록해 주세요', not_pdf: 'PDF 파일이 아니에요', input_size: '파일이 비었거나 15MB를 넘어요', read_failed: '파일을 읽지 못했어요',
  invalid_pdf: 'PDF를 열 수 없어요(손상)', timeout: '읽는 데 너무 오래 걸려 멈췄어요', memory_limit: '파일이 너무 커서 멈췄어요', session_failed: 'PDF를 여는 데 실패했어요. 다시 해 주세요',
  pick_expired: '파일을 다시 골라 주세요', password_too_long: '암호가 너무 길어요', schema: '읽은 결과를 확인하지 못했어요',
  issued_in_future: '발급일이 오늘보다 뒤예요',
  invalid_issued_on: '발급일 형식이 아니에요', not_found: '보관함에 없는 서류예요',
  invalid_doc_type: '고를 수 없는 종류예요', invalid_name: '이름은 1~60자로 써 주세요', bad_request: '요청을 처리하지 못했어요', file_missing: '삭제된 서류예요', open_failed: '파일을 열지 못했어요', open_blocked: '앱에서 바로 열지 않는 파일이에요. [폴더에서 보기]로 확인해 주세요',
  stale: '서류가 그사이 바뀌었어요. 지금 값을 다시 보고 확인해 주세요', seen_required: '요청을 처리하지 못했어요', busy: '다른 파일을 읽는 중이에요', renderer_gone: '읽던 창이 멈췄어요. 다시 해 주세요',
  closed: '보관함이 닫혔어요', failed: '처리하지 못했어요. 다시 해 주세요',
  worker_failed: '읽는 창을 준비하지 못했어요. 다시 해 주세요', parse_failed: 'PDF를 읽지 못했어요', render_failed: 'PDF 쪽을 그리지 못했어요',
  ocr_failed: '그림 글자를 읽지 못했어요', bad_extract: '읽은 결과를 확인하지 못했어요',
  pick_password_tries: '암호가 5번 틀려 이 파일은 닫았어요. 파일을 다시 골라 주세요.',
  too_many_pages: '20쪽이 넘어 인쇄하지 못했어요', print_blocked: '인쇄할 수 없는 파일이에요',
};
const docErr = (e) => human(e, DOC_ERR);
const DOC_ERR_FIELD = { issued_in_future: 'issuedOn', invalid_issued_on: 'issuedOn', invalid_doc_type: 'docType' };
const DOC_REASON = {
  doc_type_unknown: '서류 종류를 알아보지 못했어요',
  issued_on_not_found: '발급일을 찾지 못했어요', issued_on_ambiguous: '발급일 후보가 여러 개예요', issued_on_unparseable: '발급일을 읽지 못했어요',
  issued_on_out_of_range: '발급일이 오늘보다 뒤이거나 너무 일러요', issued_on_uncertain: '발급일 라벨을 못 찾아 위치로 짐작했어요', issued_on_missing: '발급일이 비어 있어요',
  read_by_ocr: '글자 층이 없어 그림에서 읽었어요', scanned_text_layer: '스캔 파일에 덧입힌 글자로 읽었어요',
  subject_mismatch: '내 사업장과 사업자번호가 달라요', subject_unverified: '사업자번호를 읽지 못했어요',
};

let slotDrag = false;
let surfaceSent = '';
const rectOf = (el) => {
  const r = el?.getBoundingClientRect();
  return r && r.width > 0 && r.height > 0 ? { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) } : undefined;
};
const moving = (el) => document.getAnimations().some((a) => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity && a.effect?.target instanceof Element && a.effect.target.contains(el));
const surfaceLayer = () => (topLayer?.coversWindow || $('#onb') ? 'cover' : topLayer ? 'modal' : 'none');
const LAYOUT_EVENTS = ['resize', 'scroll', 'load', 'focusin', 'focusout', 'pointerover', 'pointerout', 'pointerdown', 'pointerup', 'pointercancel', 'keydown', 'keyup', 'input', 'change', 'toggle', 'animationstart', 'transitionrun'];
let surfaceFrame = 0;
let secretSlot = null;
const uncovered = (el, r) =>
  r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight &&
  [[r.left + 1, r.top + 1], [r.right - 2, r.top + 1], [r.left + 1, r.bottom - 2], [r.right - 2, r.bottom - 2], [(r.left + r.right) / 2, (r.top + r.bottom) / 2]].every(([x, y]) => el.contains(document.elementFromPoint(x, y)));
function secretSurface() {
  secretSlot = [...document.querySelectorAll('[data-vault-slot]')].find((el) => {
    const box = el.closest('.sx-field-box') ?? el;
    const r = box.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && !moving(box) && uncovered(box, r);
  }) ?? null;
  if (!secretSlot) return undefined;
  const ask = secretSlot.dataset.vaultSlot;
  return {
    ...rectOf(secretSlot.closest('.sx-field-box') ?? secretSlot),
    ask: ask === 'store' ? undefined : ask,
    focus: document.hasFocus() && document.activeElement === secretSlot,
    invalid: secretSlot.getAttribute('aria-invalid') === 'true',
    disabled: secretSlot.disabled,
    font: parseFloat(getComputedStyle(secretSlot).fontSize) || 14,
    card: !!secretSlot.closest('.sx-card'),
    pad: Number(secretSlot.dataset.vaultPad) || 0,
  };
}
function pointerHover(at) {
  const el = at && document.elementFromPoint(at.x, at.y)?.closest('button:not(:disabled), a[href], .onb-opt');
  for (const old of document.querySelectorAll('.is-pointer')) if (old !== el) old.classList.remove('is-pointer');
  el?.classList.add('is-pointer');
}
function onSecretField(ev) {
  const el = secretSlot;
  if (!el?.isConnected) return;
  if (ev.key === 'typed') return void el.dispatchEvent(new Event('input', { bubbles: true }));
  if (ev.key === 'escape') return void el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  if (el.vaultEnter) el.vaultEnter();
  else el.form?.requestSubmit();
}
function surfaceTick() {
  surfaceFrame = 0;
  const pin = document.querySelector('.pin-cells');
  const pane = document.querySelector('#panel > .bp');
  const surface = {
    layer: surfaceLayer(),
    chat: state.view === 'chat',
    slot: !slotDrag && (pane?.dataset.pane === 'web' || (state.browser.embedded && state.browser.available)) ? rectOf(pane?.querySelector('.run-screen')) : undefined,
    pin: pin && !moving(pin) ? rectOf(pin) : undefined,
    secret: secretSurface(),
    panel: pane?.dataset.pane ?? (document.querySelector('#panel > [data-board-panel]') ? 'inbox' : 'other'),
  };
  const key = JSON.stringify(surface);
  if (key !== surfaceSent) {
    surfaceSent = key;
    void call('shell.surface', surface).catch(() => {});
    wakeSurface();
  } else if (document.getAnimations().some((a) => a.playState === 'running')) wakeSurface();
}
function wakeSurface() {
  surfaceFrame ||= requestAnimationFrame(surfaceTick);
}
new MutationObserver(wakeSurface).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
for (const type of LAYOUT_EVENTS) window.addEventListener(type, wakeSurface, { capture: true, passive: true });
window.addEventListener('focus', () => {
  if (document.activeElement?.matches('[data-vault-slot]')) document.activeElement.blur();
});
for (const type of ['focus', 'blur']) window.addEventListener(type, wakeSurface);
document.fonts.addEventListener('loadingdone', wakeSurface);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', wakeSurface);
wakeSurface();

const AMEND_ERR = {
  bad_amount: '금액을 다시 확인해 주세요. 예: 3,000,000',
  bad_issue_date: '날짜를 다시 확인해 주세요.',
  bad_bizno: '거래처 번호 10자리를 확인해 주세요.',
  item_required: '품목을 적어 주세요.',
  not_draft: '이미 진행 중인 카드예요.',
  too_many: '한 번에 10건까지 취소할 수 있어요.',
  'amend.not_amendable': '이 계산서는 고칠 수 없어요.',
  amend_not_ready: '아직 고칠 수 없어요. 앱이 홈택스 작업 정보를 받으면 바로 쓸 수 있어요.',
};
let amendPreviewSeq = 0;
/** 금액 칸을 치는 동안: 저장하지 않고 계산만 받아 다른 금액 칸의 글자만 바꾼다(카드를 다시 그리지 않아 입력 칸이 그대로다). */
async function amendPreview(id, field, value) {
  const seq = ++amendPreviewSeq;
  const amounts = await call('amend.preview', { id, field, value }).catch(() => null);
  if (seq !== amendPreviewSeq || !Array.isArray(amounts)) return;
  const card = $(`[data-run="${id}"]`);
  for (const a of amounts) {
    if (a.field === field) continue;
    const b = card?.querySelector(`.sx-amend-field[data-field="${a.field}"]`);
    if (b) b.textContent = wonText(a.after);
  }
}
async function amendCall(p) {
  try {
    putRun(await call('amend.update', p));
  } catch (e) {
    toast(human(e, AMEND_ERR));
    const r = state.runs.get(p.id);
    if (r) renderRun(r);
  }
}

function draftError(id, msg, field = null, vals = null) {
  state.draftErr = { id, msg, field, vals };
  const r = state.runs.get(id);
  if (r) renderRun(r);
}

const act = {
  toast,
  browserSize: (big) => void call('browser.toggle', { show: big }).catch(() => {}),
  browserDrag: (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    slotDrag = true;
    document.body.classList.add('bp-dragging');
    let want = null;
    let queued = false;
    const flush = () => {
      queued = false;
      if (want !== null) void call('browser.resize', { width: want }).catch(() => {});
    };
    const move = (ev) => {
      want = Math.round(window.innerWidth - ev.clientX);
      if (!queued) {
        queued = true;
        requestAnimationFrame(flush);
      }
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      slotDrag = false;
      document.body.classList.remove('bp-dragging');
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  },
  openDoc: (id) =>
    call('docs.open', { id }).catch((e) => {
      toast(docErr(e));
      if (errText(e) === 'file_missing') void loadDocs();
    }),
  revealDoc: (id) => call('docs.reveal', { id }).catch((e) => toast(docErr(e))),
  openRunDoc: (run, reveal = false) => withRunDoc(run, (d) => (reveal ? act.revealDoc(d.id) : act.openDoc(d.id))),
  supplier: () => state.boot.profiles.business.name,
  open: (id) => openPanel({ kind: 'run', id }),
  runShown: (id) => state.panel?.kind === 'run' && state.panel.id === id,
  webOpen: () => webCall('web.open', {}, true),
  webSelect: (id) => webCall('web.select', { id }),
  webClose: (id) => call('web.close', { id }).catch((e) => toast(human(e))),
  runTabClose,
  webGo: (id, input) => webCall('web.go', { id, input }),
  webNav: (id, to) => webCall('web.nav', { id, to }),
  openRunDetail: async (run) => {
    if (state.runs.has(run.id)) return act.open(run.id);
    await withRunDoc(run, (d) => boardGo({ to: 'doc', id: d.id }));
  },
  openG24: (id) => openPanel({ kind: 'g24', id }),
  closePanel: () => openPanel(null),
  importDoc: (o) => importDoc(o),
  copy: async (text) => {
    await call('clipboard.copy', { text });
    toast('복사했어요', 'done');
  },
  prepare: async (id) => {
    try {
      putRun(await call('run.prepare', { id }));
    } catch (e) {
      const c = errText(e);
      toast(c === 'amend.not_ready' ? '카드의 값을 먼저 확인해 주세요.' : c === 'busy' ? '진행 중인 작업이 끝난 뒤에 시작할 수 있어요' : c === 'item_required' ? '품목이 비어 있어요. 카드의 품목을 눌러 넣고 다시 준비해 주세요.' : c === 'amount_zero' ? '합계가 0원이에요. 카드의 금액을 눌러 고치고 다시 준비해 주세요.' : c === 'issue_date.not_supported' ? ISSUE_DATE_HELD_TEXT : c === 'issue_date.out_of_range' ? '이 작성일로는 발급할 수 없어요. 대화로 작성일을 다시 정해 주세요.' : c === 'bad_email' ? '받는 이메일 모양이 맞지 않아요. 카드의 받는 이메일을 눌러 고치고 다시 준비해 주세요.' : c === 'chrome.not_installed' ? 'Chrome을 찾지 못했어요. Chrome을 설치한 뒤 다시 눌러 주세요.' : prepareRefusal(c) ?? human(e));
    }
  },
  amendPick: (id, pick) => amendCall({ id, pick }),
  amendTick: (id, tick) => amendCall({ id, tick }),
  amendMany: (id, many) => amendCall({ id, many }),
  amendSet: (id) => amendCall({ id, set: true }),
  amendReopen: (id) => amendCall({ id, reopen: true }),
  amendMore: (id) => {
    state.amendAll.add(id);
    renderRun(state.runs.get(id));
  },
  amendPreview: (id, field, value) => void amendPreview(id, field, value),
  amendWhat: (id, what) => amendCall({ id, what }),
  amendRepick: (id) => amendCall({ id, repick: true }),
  amendMenuToggle: (id) => {
    const prev = state.amendMenu;
    state.amendMenu = id && prev !== id ? id : null;
    renderModal();
    if (!state.amendMenu && prev) $(`[data-run="${prev}"] [data-act=amend-repick]`)?.focus({ focusVisible: false });
  },
  certPick: async (id, key, value) => {
    try {
      putRun(await call('cert.update', { id, key, value }));
    } catch (e) {
      toast(human(e));
    }
  },
  certMenuToggle: (id, key) => {
    const prev = state.certMenu;
    state.certMenu = id && !(prev?.id === id && prev.key === key) ? { id, key } : null;
    renderModal();
    if (!state.certMenu && prev) $(`[data-run="${prev.id}"] [data-cert-row="${prev.key}"] [data-act=cert-pick]`)?.focus({ focusVisible: false });
  },
  amendEditOn: (id, field) => {
    state.amendEdit = { id, field };
    const r = state.runs.get(id);
    if (r) renderRun(r);
  },
  amendEditOff: (id) => {
    state.amendEdit = null;
    const r = state.runs.get(id);
    if (r) renderRun(r);
  },
  amendSave: async (id, field, value, next) => {
    state.amendEdit = next ? { id, field: next } : null;
    await amendCall({ id, field, value: String(value) });
  },
  vat: async (id, vat) => {
    try {
      putRun(await call('draft.update', { id, vat }));
    } catch (e) {
      toast(human(e));
    }
  },
  editAmount: (id) => {
    state.draftErr = null;
    state.editing = id;
    state.editingFields = null;
    state.editingCp = null;
    for (const r of state.runs.values()) renderRun(r);
  },
  editFields: (id, focus = 'item') => {
    state.draftErr = null;
    state.editingFields = id;
    state.editingFocus = focus;
    state.editing = null;
    state.editingCp = null;
    for (const r of state.runs.values()) renderRun(r);
  },
  editCp: (id) => {
    state.draftErr = null;
    state.editingCp = id;
    state.editing = null;
    state.editingFields = null;
    for (const r of state.runs.values()) renderRun(r);
  },
  saveCp: async (id, counterpartyId) => {
    try {
      putRun(await call('draft.update', { id, counterpartyId: String(counterpartyId) }));
      state.editingCp = null;
      state.draftErr = null;
      renderRun(state.runs.get(id));
    } catch (e) {
      draftError(id, errText(e) === 'no_counterparty' ? '거래처 목록에 없는 이름이에요. 거래처 화면에서 확인해 주세요' : '바꾸지 못했어요. 다시 해 주세요', 'counterparty');
    }
  },
  saveFields: async (id, item, email, remark) => {
    try {
      const kept = String(item).trim() === state.runs.get(id)?.item;
      putRun(await call('draft.update', { id, ...(kept ? {} : { item: String(item) }), email: String(email), remark: String(remark ?? '') }));
      state.editingFields = null;
      state.draftErr = null;
      renderRun(state.runs.get(id));
    } catch (e) {
      const c = errText(e);
      const field = { item_required: 'item', bad_email: 'email', remark_too_long: 'remark' }[c] ?? null;
      draftError(id, c === 'item_required' ? '품목을 넣어 주세요. 예: 컨설팅 용역' : c === 'bad_email' ? '이메일 주소 모양이 맞지 않아요' : c === 'remark_too_long' ? '비고가 너무 길어요' : '바꾸지 못했어요. 다시 해 주세요', field, { item: String(item), email: String(email), remark: String(remark ?? '') });
    }
  },
  saveAmount: async (id, text) => {
    try {
      putRun(await call('draft.update', { id, amountText: String(text) }));
      state.editing = null;
      state.draftErr = null;
      renderRun(state.runs.get(id));
    } catch (e) {
      draftError(id, human(e, { bad_amount: '금액을 다시 확인해 주세요. 예: 330만원, 3,300,000' }), 'amount', { amount: String(text) });
    }
  },
  addressCard: (run, title) => addresses.card(run, title),
  addressLine: (id) => addresses.line(id),
  resume: (id) => handoffCall('run.resume', id),
  retryCert: (id) => handoffCall('run.retryCert', id),
  simpleDone: (id) => handoffCall('run.simpleDone', id),
  simpleForm: (id) => {
    state.simple = { id, draft: state.simple?.draft ?? simpleDraft(), busy: false, key: '', node: null };
    render();
  },
  manualDone: (id) => handoffCall('run.manualDone', id),
  showBrowser: async (id) => {
    try {
      await call('run.showBrowser', { id });
    } catch (e) {
      toast(human(e, { not_running: '이 작업은 지금 진행 중이 아니에요.' }));
    }
  },
  stop: async (id) => {
    try {
      putRun(await call('run.stop', { id }));
    } catch (e) {
      toast(human(e, { already_issuing: '이미 발급을 시작해서 멈출 수 없어요' }));
    }
  },
  restart: async (id) => {
    try {
      const d = await call('run.redraft', { id });
      putRun(d);
      if (d.status === 'draft') await act.prepare(d.id);
    } catch {
      toast('다시 시작하지 못했어요. 같은 요청을 대화에 다시 말해 주세요');
    }
  },
  checkIssued: async (id) => {
    state.issueChecking++;
    const r = await call('issue.check', { id }).catch(() => null);
    state.issueChecking--;
    const result = r?.result ?? 'failed';
    if (result === 'setup') void reopenSetup(r.setup[0]);
    else if (SYNC_ERR[result] && state.runs.get(id)?.inDoubt) toast(SYNC_ERR[result]);
  },
  redraft: async (id) => {
    if (state.runs.get(id)?.cert) return act.restart(id);
    try {
      const d = await call('run.redraft', { id });
      putRun(d);
    } catch (e) {
      toast(errText(e) === 'no_counterparty' ? '거래처 목록에 없는 이름이에요. 거래처 화면에서 확인해 주세요' : '다시 준비하지 못했어요. 같은 요청을 대화에 다시 말해 주세요');
    }
  },
  again: (run) => {
    if (run.cert) return act.restart(run.id);
    state.vat = run.vat;
    sendPrompt(`${run.counterparty.name}에 ${num(run.amount)}원 세금계산서 끊고 메일 보내 줘`, run.counterparty.id);
  },
  go: (v) => go(v),
  g24Saved: (id) => {
    const g = state.g24.get(id);
    if (g.stage !== 'guide') return;
    g.stage = 'pick';
    renderG24(g);
  },
  g24Stop: (id) => {
    const g = state.g24.get(id);
    g.stage = 'stopped';
    renderG24(g);
    if (state.panel?.id === id) openPanel(null);
  },
};

const RAIL_SHORT = { chat: '대화', docs: '문서함', cps: '거래처', bank: '받을 돈', report: '리포트', biz: '사업장', payroll: '급여', activity: '기록', settings: '설정' };

const RAIL = [
  ['chat', '대화', 'chat'],
  ['docs', '문서함', 'docs'],
  ['cps', '거래처', 'cps'],
  ['bank', '받을 돈', 'money', () => state.profile === 'business'],
  ['report', '리포트', 'report', () => state.profile === 'business'],
  ['payroll', '급여대장', 'payroll', () => !!state.boot?.payrollEnabled],
];
const PARENT = { activity: 'docs' };

function renderTitlebar() {
  const p = state.boot.profiles;
  const cur = p[state.profile];
  const item = (kind, label) =>
    h(
      'button',
      { type: 'button', role: 'menuitemradio', 'aria-checked': String(state.profile === kind), class: 'menu-item', 'data-profile': kind, onclick: () => setProfile(kind) },
      h('span', { class: 'menu-check' }, state.profile === kind ? icon('check') : null),
      h('span', {}, label),
    );
  const two = !!p.personal && !p.personal.placeholder;
  $('#titlebar').replaceChildren(
    ...[
    h(
      'div',
      { class: 'tb-profile' },
      two
        ? h('button', { type: 'button', class: 'tb-co', 'aria-haspopup': 'menu', 'aria-expanded': String(state.menu), onclick: (e) => toggleMenu(!state.menu, e.detail === 0) }, cur.name, icon('chevron'))
        : h('span', { class: 'tb-co is-plain' }, cur.name),
      two && state.menu ? h('div', { class: 'menu', role: 'menu', 'aria-label': '프로필' }, item('business', `사업자 ${p.business.name}`), item('personal', `개인 ${p.personal.name}`)) : null,
    ),
    state.barActive && state.view !== 'chat' ? btn('승인하러 가기', () => go('chat'), 'tb-waiting', { 'data-act': 'bar-go' }) : null,
    onbActive() && !state.browser.available ? null : browserButton(),
    ...(state.boot?.build ?? []).map((t) => h('span', { class: 'mock-badge', 'data-build-badge': '' }, t)),
    onbActive() ? null : inboxButton(),
    ].filter(Boolean),
  );
}

function browserButton() {
  const open = state.view === 'chat' && !!$('#panel > .bp');
  return h('button', { type: 'button', class: 'tb-browser', 'data-act': 'browser-toggle', 'aria-label': '브라우저', title: '브라우저', 'aria-pressed': String(open), onclick: () => void toggleBrowserPanel(open) }, icon('globe'));
}

async function toggleBrowserPanel(open) {
  if (open) return openPanel(null);
  if (state.view !== 'chat') await go('chat');
  if (state.browser.available && state.browser.runId && (!state.webOn || state.runTabClosed === state.browser.runId)) return openPanel({ kind: 'run', id: state.browser.runId });
  state.web ??= await call('web.state');
  if (!state.web.tabs.length) return webCall('web.open', {});
  openPanel({ kind: 'browser' });
}

async function webCall(method, params, focusAddr = false) {
  state.web = await call(method, params).catch((e) => {
    toast(human(e));
    return state.web;
  });
  state.webOn = true;
  if (state.panel?.kind === 'browser') paintWeb();
  else openPanel({ kind: 'browser' });
  if (focusAddr) $('#panel .bp-addr-in')?.focus();
}

const liveRunTab = () => {
  const id = state.browser.available ? state.browser.runId : null;
  const run = id ? state.runs.get(id) : null;
  if (!run || id === state.runTabClosed) return null;
  const url = state.screen?.runId === id ? (state.screen.url ?? '') : '';
  return { id, url, title: browserTabTitle(url, portalOf(run)) };
};
const browserBits = (on) => ({ run: liveRunTab(), web: state.web ?? { tabs: [], active: '' }, on, big: state.browser.shown });

function syncWeb() {
  if (state.panel?.kind !== 'browser') return void $('#panel .bp-tabs')?.replaceWith(browserTabs(browserBits('run'), act));
  if (state.web.tabs.length) return paintWeb();
  state.webOn = false;
  const run = liveRunTab();
  openPanel(run ? { kind: 'run', id: run.id } : null);
}

function runTabClose(id) {
  state.runTabClosed = id;
  if (state.panel?.kind === 'browser') return paintWeb();
  state.webOn = !!state.web?.tabs.length;
  openPanel(state.webOn ? { kind: 'browser' } : null);
}

function paintWeb() {
  const pane = $('#panel > .bp[data-pane=web]');
  if (!pane || pane.dataset.tab !== state.web.active) return renderPanel();
  const t = state.web.tabs.find((x) => x.id === state.web.active);
  pane.querySelector('.bp-tabs').replaceWith(browserTabs(browserBits('web'), act));
  const nav = pane.querySelector('.bp-nav');
  const addr = nav.querySelector('.bp-addr');
  nav.replaceChildren(...webNavButtons(t, act), addr);
  const input = addr.querySelector('.bp-addr-in');
  if (document.activeElement !== input) input.value = t.url;
  pane.querySelector('.run-screen').replaceChildren(...webScreen(t));
}

const hasUnread = () => [...(state.board?.items ?? []), ...(state.board?.setup ?? [])].some((x) => x.unread);

function inboxButton() {
  const open = state.view === 'chat' && state.panel?.kind === 'board';
  const any = hasUnread();
  return h('button', { type: 'button', class: 'tb-browser tb-inbox', 'data-act': 'inbox-toggle', 'aria-label': any && !open ? '알림함, 새 알림' : '알림함', title: '알림함', 'aria-pressed': String(open), onclick: () => void toggleInbox() }, icon('bell'), any && !open ? h('i', { class: 'tb-inbox-dot' }) : null);
}

async function toggleInbox() {
  state.inboxOpen = !(state.view === 'chat' && state.panel?.kind === 'board');
  if (state.inboxOpen && state.view !== 'chat') await go('chat');
  openPanel(state.inboxOpen ? { kind: 'board' } : null);
}

/** [업데이트]는 바로 다시 시작하지 않고 확인 모달로 한 번 묻는다. 발급 중이면 끝난 뒤 다시 시작한다고 알린다 */
async function installUpdate() {
  const v = await call('update.view').catch((e) => (toast(COMMON_ERR[errText(e)] ?? COMMON_ERR.throttled), null));
  if (!v?.ready) return;
  state.updateAsk = { waits: v.waits === true };
  renderModal();
}

function closeUpdateAsk() {
  if (!state.updateAsk) return;
  state.updateAsk = null;
  renderModal();
  $('#rail [data-act=update-install]')?.focus({ focusVisible: false });
}

async function confirmUpdate() {
  closeUpdateAsk();
  const r = await call('update.install').catch(() => null);
  if (r?.result === 'waiting') toast('발급이 끝나면 다시 시작할게요');
}

function updateModal() {
  const waits = state.updateAsk.waits;
  return modal({
    id: 'update',
    title: '업데이트할까요?',
    body: waits ? ['지금 발급 중이에요.', h('br'), '발급이 끝나면 앱이 종료되고 다시 시작돼요.'] : ['앱이 종료되고 다시 시작돼요.'],
    acts: actions(btn(waits ? '발급 끝나고 업데이트' : '업데이트', () => void confirmUpdate(), 'sx-btn-primary', { 'data-act': 'update-confirm' }), btn('취소', closeUpdateAsk, 'sx-btn-quiet', { 'data-act': 'update-cancel' })),
    onClose: closeUpdateAsk,
    attrs: { 'data-update-confirm': waits ? 'after-issue' : 'now' },
  });
}

function toggleMenu(open = !state.menu, byKey = false) {
  if (state.menu === open) return;
  state.menu = open;
  renderTitlebar();
  if (open) $('#titlebar .menu-item[aria-checked=true]')?.focus({ focusVisible: byKey });
}

async function setProfile(kind) {
  toggleMenu(false);
  if (kind === state.profile) return;
  await call('profile.set', { kind });
  state.profile = kind;
  renderTitlebar();
  void askDeposit();
  appendThread(h('div', { class: 'sx-app' }, `새 요청은 ${kind === 'business' ? '사업자' : '개인'} 프로필로 할게요.`));
}

function renderRail() {
  const sync = reportUi.sync();
  const item = ([v, label, ic]) =>
    h(
      'button',
      { type: 'button', class: state.view === v || PARENT[state.view] === v ? 'is-on' : null, title: label, 'aria-label': v === 'report' && sync ? `${label}, 홈택스 자료 받는 중` : label, 'aria-current': state.view === v ? 'page' : null, 'data-view': v, onclick: () => go(v) },
      h('span', { class: 'rail-ic' }, icon(ic)),
      h('span', { class: 'rail-label', 'aria-hidden': 'true' }, RAIL_SHORT[v] ?? label),
    );
  const update = state.update
    ? h('button', { type: 'button', class: 'rail-update', 'data-act': 'update-install', title: '업데이트', onclick: () => void installUpdate() }, h('span', { class: 'rail-ic' }, icon('update')), h('span', { class: 'rail-label' }, '업데이트'))
    : null;
  const pair = state.account?.step === 'signed_in' && pairable() && !state.phonePaired && !onbActive()
    ? h('button', { type: 'button', class: 'rail-update', 'data-act': 'rail-pair', title: '폰 연결', onclick: () => PAIR_ACT.open() }, h('span', { class: 'rail-ic' }, icon('phone')), h('span', { class: 'rail-label' }, '폰 연결'))
    : null;
  $('#rail').replaceChildren(...[h('i'), ...RAIL.filter((r) => !r[3] || r[3]()).map(item), h('i'), update, pair, item(['settings', '설정', 'settings'])].filter(Boolean));
}

/** 입력창 안내는 물어볼 만한 말 하나. 보낼 때마다 다음 것으로 바뀐다 */
const EXAMPLES = ['이번 달 매출 얼마야?', '부가세 언제까지 내?', '아직 안 들어온 돈 있어?', '세금계산서 발급해 줘'];
let exampleAt = Math.floor(Math.random() * EXAMPLES.length);
const nextExample = () => EXAMPLES[exampleAt++ % EXAMPLES.length];

const chat = {
  root: null,
  thread: null,
  scroll: null,
  quick: null,
  input: null,
  today: null,
};

function buildChat() {
  chat.thread = h('div', { class: 'sx-thread' });
  chat.scroll = h('div', { class: 'thread-scroll' }, h('div', { class: 'col' }, chat.thread));
  chat.newReply = h('button', { type: 'button', class: 'sx-new-reply', 'data-act': 'new-reply', hidden: '', onclick: () => scrollToEnd(true) }, icon('chevron'), '새 답');
  chat.scroll.addEventListener('scroll', () => {
    if (nearEnd()) chat.newReply.hidden = true;
    if (chat.scroll.scrollTop < OLDER_PX) void loadOlder();
  }, { passive: true });
  chat.today = h('section', { class: 'col sx-board', 'aria-label': '이번 달 판', 'data-board': '' });
  chat.handoff = h('div', { class: 'col sx-handoff', role: 'status', 'data-handoff-band': '', hidden: '' });
  chat.quick = h('div', { class: 'sx-quick', id: 'quick' });
  chat.input = h('textarea', { rows: '1', placeholder: nextExample(), 'aria-label': '입력창', id: 'composer', maxlength: String(state.boot.chatTextMax) });
  chat.input.addEventListener('input', () => {
    state.composing = true;
    autoGrow();
    renderQuick();
  });
  for (const on of [true, false]) chat.input.addEventListener(on ? 'compositionstart' : 'compositionend', () => (chat.imeOn = on));
  chat.input.addEventListener('pointerdown', () => ((state.composing = true), renderQuick()));
  chat.input.addEventListener('blur', () => {
    if (chat.input.value.trim() || !state.composing) return;
    state.composing = false;
    renderQuick();
  });
  chat.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      send();
    }
  });
  const sendBtn = h('button', { type: 'button', class: 'sx-send', 'aria-label': '보내기', onclick: () => (void send(), chat.input.focus()) }, icon('send'));
  const attach = h('button', { type: 'button', class: 'sx-attach', 'aria-label': '서류 업로드', title: '서류 업로드', onclick: () => importDoc({ pick: true }) }, icon('plus'));
  chat.chipSlot = h('div', { class: 'bk-chip-row', hidden: '' });
  chat.input.addEventListener('paste', (e) => bulk.onPaste(e));
  const inputBox = h('div', { class: 'sx-input', onpointerdown: (e) => { if (!e.target.closest('button, textarea')) { e.preventDefault(); chat.input.focus(); } } }, chat.chipSlot, attach, chat.input, sendBtn);
  chat.root = h(
    'section',
    { class: 'chat', 'data-view': 'chat' },
    chat.handoff,
    chat.today,
    h('div', { class: 'thread-wrap' }, chat.scroll, chat.newReply),
    h('div', { class: 'quick-zone col' }, chat.quick),
    h('div', { class: 'bar-slot', 'aria-hidden': 'true' }),
    h('div', { class: 'composer-zone' }, h('div', { class: 'col sx-composer' }, inputBox)),
  );
  showHistory(state.boot.chat);
  bulk.restore(state.boot.bulkLists);
  renderOnboarding();
  renderQuick();
  renderToday();
}

const AUTH_ERR = { bad_cert: '인증서를 다시 골라 주세요.', onboarding_open: '처음 설정을 마친 뒤에 바꿀 수 있어요.', biz_missing: '처음 설정을 마친 뒤에 바꿀 수 있어요.' };
const ONB_ERR = {
  bad_biz_no: '사업자번호가 맞지 않아요. 10자리를 다시 확인해 주세요.',
  biz_inactive: '이 사업자는 지금 등록할 수 없는 상태예요.',
  bad_cert: '인증서를 다시 골라 주세요.',
  bad_email: '이메일 주소 모양이 맞지 않아요. 다시 확인해 주세요.',
  name_required: '상호를 넣어 주세요. [고칠게요]에서 채울 수 있어요.',
  no_tasks: '지금 되는 일 중 하나 이상 골라 주세요.',
  stale_step: '이미 답한 질문이에요.',
  gesture_required: GESTURE_TEXT,
  account_required: '먼저 로그인해 주세요.',
};
function applyOnb(r) {
  const was = state.onb?.step;
  const redo = state.onb?.redo ?? null;
  if (r.onboarding !== undefined) state.onb = r.onboarding;
  onbPairStep(was);
  if (r.profiles) state.boot.profiles = r.profiles;
  renderOnboarding();
  renderTitlebar();
  renderRail();
  renderToday();
  if (loginGate()) renderModal();
  if (was && was !== 'done' && (!redo || redo === 'biz') && state.onb?.step === 'done' && state.onb.biz && !state.onb.skipped?.includes('biz') && !r.request) bizReady(state.onb.biz);
  if (r.request) sendPrompt(r.request);
}
const NEXT_ASKS = ['이번 달 매출', '받을 돈', '사업자등록증명 발급', '세금계산서 발급'];
function bizReady(b) {
  if (state.view !== 'chat') go('chat');
  appendThread(h('div', { class: 'sx-app', 'data-biz-ready': '' }, h('p', {}, `${b.name || '사업자'} 등록을 마쳤어요. 이제 이렇게 물어보면 돼요.`), replyOptions(NEXT_ASKS.map((t) => ({ label: t, onPick: () => sendPrompt(t), act: 'biz-next', lock: false })))));
}
const onbAct = {
  pairable: () => pairable(),
  reply: async (step, choice, extra = {}) => {
    try {
      const r = await call('onboarding.reply', { step, choice, ...extra });
      if (r.onboarding?.step === 'customers' && state.onb?.step !== 'customers') state.onbCps = await cpsImport.ask().catch(() => ({ ...CPS_ASK }));
      applyOnb(r);
      return true;
    } catch (e) {
      showOnbError(step, ONB_ERR[errText(e)] ?? '다시 해 주세요', errText(e));
      renderOnboarding();
      return false;
    }
  },
  go: (v) => go(v),
  toast,
  legal: (doc) => openLegal(doc),
  rerender: () => (renderOnboarding(), loginGate() && renderModal()),
  pair: () => {
    const shake = !!state.pairShake;
    state.pairShake = false;
    return { view: state.pair, act: PAIR_ACT, busy: state.pairBusy, shake, paired: state.phonePaired };
  },
  pairStage: () => pairStage(state.pair, state.phonePaired),
  get signup() {
    return !!state.boot?.loginRequired;
  },
  cps: () => state.onbCps ?? CPS_ASK,
  cpsStart: (askPw, cert) => cpsImport.start(askPw, cert),
  cpsLater: () => cpsLater(),
  find: () => state.onbFind ?? FIND_ASK,
  findStart: (certId) => findStart(certId),
  findStop: () => findStop(),
  get security() {
    return securityOps;
  },
};
const cpsImport = createCpsImport({
  call,
  errText: (e) => errText(e),
  toast: (text) => toast(text),
  get: () => state.onbCps,
  put: (v) => (state.onbCps = v),
  redraw: () => onbActive() && renderOnboarding(),
  moveOn: () => onbAct.reply('customers', 'started'),
  reportBusy: () => reportUi.sync(),
  listShown: () => state.view === 'cps' && void loadCps(),
});
const FIND_ASK = { state: 'ask', error: null, reqId: null, running: false, busy: false };
const setFind = (patch) => {
  state.onbFind = { ...(state.onbFind ?? FIND_ASK), ...patch };
  if (onbActive()) renderOnboarding();
};
function findFailed(e) {
  state.onbFind = null;
  showOnbError('biz-find', ONB_ERR[errText(e)] ?? '다시 해 주세요', errText(e));
  renderOnboarding();
}
async function findStart(certId) {
  const f = state.onbFind ?? FIND_ASK;
  if (f.state === 'working' || f.busy) return;
  if (f.reqId) {
    setFind({ busy: true });
    try {
      await call('secret.answer', { reqId: f.reqId });
    } catch (e) {
      const code = errText(e);
      setFind({ error: code === 'empty' ? code : null, busy: false });
      if (code === 'empty') return;
      showOnbError('biz-find', ONB_ERR[code] ?? '다시 해 주세요', code);
      return renderOnboarding();
    }
    return setFind({ state: 'working', error: null, reqId: null, busy: false });
  }
  setFind({ state: 'working', error: null, running: true });
  try {
    const r = await call('onboarding.findBiz', { certId });
    state.onbFind = r.result === 'password' ? { ...FIND_ASK, error: 'password' } : null;
    applyOnb(r);
  } catch (e) {
    if (errText(e) === 'empty') return setFind({ state: 'ask', error: 'empty', running: false });
    findFailed(e);
  }
}
function findSecret(ev) {
  if (ev.state === 'open') return setFind({ state: 'ask', error: ev.wrong ? 'password' : null, reqId: ev.reqId });
  if (state.onbFind?.reqId === ev.reqId) setFind({ reqId: null });
}
async function findStop() {
  const f = state.onbFind ?? FIND_ASK;
  if (!f.running) {
    state.onbFind = null;
    return onbAct.reply('biz-find', 'stop');
  }
  if (f.reqId) await call('secret.answer', { reqId: f.reqId, cancel: true }).catch(() => {});
  await call('onboarding.findStop', {}).catch(() => {});
}
async function cpsLater() {
  const reqId = state.onbCps?.reqId;
  if (reqId) await call('secret.answer', { reqId, cancel: true }).catch(() => {});
  await onbAct.reply('customers', 'later');
}
async function openLegal(doc) {
  try {
    await call('legal.open', { doc });
  } catch {
    toast('열지 못했어요. tax.laf-co.com에서 볼 수 있어요.');
  }
}
function renderOnboarding() {
  const old = $('#onb');
  if (!onbActive()) {
    old?.remove();
    shade();
    if (chat.input) chat.input.disabled = false;
    return;
  }
  const at = old?.contains(document.activeElement) ? document.activeElement : null;
  const keep = at && ['name', 'data-cert', 'data-auth', 'data-onb'].map((k) => (at.hasAttribute(k) ? `[${k}="${at.getAttribute(k)}"]` : null)).find(Boolean);
  const view = onboardingView(state.onb, onbAct);
  view.id = 'onb';
  if (old) old.replaceWith(view);
  else document.body.insertBefore(view, $('#modal'));
  shade();
  if (chat.input) chat.input.disabled = true;
  if (view.inert) return;
  const target = (keep && view.querySelector(keep)) || view.querySelector('[aria-invalid="true"]') || (view.classList.contains('is-still') ? null : view.querySelector('.onb-left input, .onb-art input, .onb-cta .sx-btn-primary'));
  target?.focus({ preventScroll: true, focusVisible: false });
}
const pairable = () => state.account?.pairable !== false;
const onbActive = () => !!state.onb && state.onb.step !== 'done';
/** 처음 설정의 폰 단계: 들어오면 QR을 바로 띄우고, 나가면 남은 연결 화면을 닫는다 */
function onbPairStep(was) {
  const now = state.onb?.step;
  if (now === was) return;
  if (now === 'phone' && !state.phonePaired && !pairOpen(state.pair)) void PAIR_ACT.start();
  else if (was === 'phone' && pairOpen(state.pair) && !state.pairShown) void pairCall('pair.cancel');
}

function chromeGuide() {
  if (state.view !== 'chat') go('chat');
  chat.thread.querySelector('[data-chrome-guide]')?.remove();
  const box = h('div', { class: 'sx-app', 'data-chrome-guide': '' }, h('p', {}, CHROME_GUIDE_TEXT), h('div', { class: 'sx-actions' }, btn('Chrome 설치', () => call('chrome.install').catch((e) => toast(human(e))), 'sx-btn-primary', { 'data-act': 'chrome-install' })));
  const check = async () => {
    if (!box.isConnected) return window.removeEventListener('focus', check);
    if (!(await call('chrome.check').then((r) => r.ready, () => false))) return;
    window.removeEventListener('focus', check);
    box.remove();
    toast('Chrome을 찾았어요. 이제 발급을 요청할 수 있어요.', 'done');
  };
  window.addEventListener('focus', check);
  appendThread(box);
}

const securityOps = {
  check: () => call('security.check'),
  install: () => call('security.install'),
  start: () => call('security.start'),
};
async function securityGuide() {
  if (state.view !== 'chat') go('chat');
  chat.thread.querySelector('[data-security-guide]')?.remove();
  let st;
  try {
    st = await call('security.check');
  } catch {
    return toast('다시 해 주세요');
  }
  if (st.state !== 'missing' && st.state !== 'stopped') return toast('보안 프로그램이 준비돼 있어요', 'done');
  const wrap = h('div', { class: 'sx-app', 'data-security-guide': '' });
  wrap.append(securityBox(st, securityOps, () => (wrap.remove(), toast('보안 프로그램이 준비됐어요. 이제 발급을 요청할 수 있어요.', 'done'))));
  appendThread(wrap);
}

const GUIDE = { security: securityGuide };
const PANEL = { inbox: () => state.view === 'chat' && state.panel?.kind === 'board' ? null : toggleInbox(), browser: () => toggleBrowserPanel(false) };
async function openSite(site, query) {
  if (state.view !== 'chat') await go('chat');
  await webCall('web.open', { site, ...(query ? { query } : {}) });
}
function openScreen(screen) {
  const t = Object.hasOwn(SCREEN_TARGET, screen) ? SCREEN_TARGET[screen] : null;
  if (!t) return;
  if (t.guide) return GUIDE[t.guide]();
  if (t.panel) return void PANEL[t.panel]();
  if (t.sub) bankUi.show({ tab: t.sub });
  if (t.view) return go(t.view);
  state.setTab = t.tab;
  void go('settings').then(() => setTab(t.tab));
}

const setupTodo = (id) => {
  const t = state.board?.setup?.find((x) => x.id === id);
  return t ? { label: t.label, run: () => reopenSetup(id) } : null;
};
async function reopenSetup(item) {
  if (item === 'chrome') return chromeGuide();
  if (item === 'security') return securityGuide();
  try {
    if (item === 'customers') state.onbCps = await cpsImport.ask();
    const r = await call('onboarding.reopen', { item });
    state.onb = r.onboarding;
    if (r.profiles) state.boot.profiles = r.profiles;
    if (item !== 'customers' && state.view !== 'chat') go('chat');
    renderOnboarding();
    renderTitlebar();
    renderToday();
  } catch (e) {
    const c = errText(e);
    if (c === 'onboarding_unavailable') go('biz');
    else toast(c === 'nothing_to_reopen' ? '이미 등록돼 있어요' : (ONB_ERR[c] ?? '다시 해 주세요'));
  }
}

const history = { oldest: null, more: false, loading: false, shownAt: 0 };
const historyBubble = (it) => {
  const el = it.card ? historyCard(it.card, it.at, act) : h('div', { class: it.side === 'me' ? 'sx-me' : 'sx-app' }, it.text);
  el.dataset.history = String(it.seq);
  el.dataset.at = String(it.at);
  return el;
};
const threadTime = (el) => Number(el.dataset.stamp ?? el.dataset.at ?? Infinity);
const isPastReply = (el) => el.matches('.sx-app[data-history]');
function placeByTime(el, at) {
  const next = [...chat.thread.children].find((x) => x !== el && threadTime(x) > at && !isPastReply(x)) ?? null;
  if (el.isConnected && el.nextElementSibling === next) return;
  next?.previousElementSibling?.classList.remove('is-joined-next');
  next?.classList.remove('is-joined-prev');
  el.dataset.at = String(at);
  chat.thread.insertBefore(el, next);
}
function showHistory(page) {
  history.shownAt = Date.now();
  for (const it of page.items) {
    const el = historyBubble(it);
    stampFor(el, it.at);
    chat.thread.append(el);
  }
  history.oldest = page.items[0]?.seq ?? null;
  history.more = page.more;
  scrollToEnd();
}
const OLDER_PX = 240;
async function loadOlder() {
  if (history.loading || !history.more) return;
  history.loading = true;
  try {
    const page = await call('chat.history', { before: history.oldest });
    const older = document.createDocumentFragment();
    let prev = null;
    for (const it of page.items) {
      if (startsStamp(prev?.at ?? null, it.at)) older.append(stampEl(it.at));
      older.append(historyBubble(it));
      prev = it;
    }
    const height = chat.scroll.scrollHeight;
    const first = chat.thread.querySelector(':scope > .sx-stamp');
    if (prev && first && !startsStamp(prev.at, Number(first.dataset.stamp))) first.remove();
    const restored = chat.thread.querySelectorAll(':scope > [data-at]:not([data-history])');
    chat.thread.prepend(older);
    for (const el of restored) placeByTime(el, Number(el.dataset.at));
    chat.scroll.scrollTop += chat.scroll.scrollHeight - height;
    history.oldest = page.items[0]?.seq ?? history.oldest;
    history.more = page.more;
  } catch (e) {
    toast(human(e));
  } finally {
    history.loading = false;
  }
}

function onSecretAsk(ev) {
  if (bankChat.onSecret(ev)) return;
  if (state.onb?.step === 'biz-find' && (ev.state === 'open' ? ev.find : state.onbFind?.reqId === ev.reqId)) return findSecret(ev);
  if (state.onb?.step === 'customers' && (ev.state === 'open' ? ev.report && ev.kind === 'cert_password' : state.onbCps?.reqId === ev.reqId)) return cpsImport.secret(ev);
  if (ev.state === 'open' ? ev.report && ev.kind === 'cert_password' : reportUi.asking(ev.reqId)) {
    if (ev.state === 'open' && state.view !== 'report') void go('report');
    return reportUi.onSecret(ev);
  }
  const card = () => document.querySelector(`[data-secret-ask="${CSS.escape(ev.reqId)}"]`);
  if (ev.state !== 'open') {
    const c = card();
    // 넣은 뒤에는 대화에 흔적을 남기지 않는다(대표 11-25: "비밀번호 입력함"이 안 떴으면 좋겠음).
    if (c && c.querySelector('form')) {
      if (ev.state === 'done') c.remove();
      else c.replaceChildren(h('p', { class: 'sx-meta' }, '입력 요청이 끝났어요'));
    }
    return;
  }
  if (card()) return;
  if (state.view !== 'chat') void go('chat');
  const input = vaultSecret({ ask: ev.reqId, 'aria-label': ev.label || '비밀번호' });
  const msg = h('p', { class: 'sx-meta secret-ask-msg', role: 'status' });
  const send = h('button', { type: 'submit', class: 'sx-btn sx-btn-primary' }, '넣기');
  const cancel = h('button', { type: 'button', class: 'sx-btn sx-btn-quiet', 'data-act': 'secret-cancel' }, '취소');
  const form = h('form', { class: 'secret-ask-form', autocomplete: 'off' }, fieldBox(input), send, cancel);
  const box = h(
    'div',
    { class: 'sx-app secret-ask', 'data-secret-ask': ev.reqId, 'data-label': ev.label || '비밀번호' },
    h('p', { class: 'secret-ask-q' }, ev.kind === 'cert_password' ? '공동인증서 비밀번호를 넣어 주세요' : `${ev.label || '비밀번호'}를 넣어 주세요`),
    ev.note ? h('p', { class: 'sx-meta' }, ev.note) : null,
    form,
    msg,
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (send.disabled) return;
    send.disabled = cancel.disabled = input.disabled = true;
    msg.textContent = '확인하는 중이에요';
    call('secret.answer', { reqId: ev.reqId }).then(
      () => box.remove(),
      (err) => {
        send.disabled = cancel.disabled = input.disabled = false;
        msg.textContent = errText(err) === 'empty' ? '' : '비밀번호를 받지 못했어요. 다시 넣어 주세요.';
        input.focus();
      },
    );
  });
  cancel.addEventListener('click', () => {
    void call('secret.answer', { reqId: ev.reqId, cancel: true }).catch(() => {});
    box.replaceChildren(h('p', { class: 'sx-meta' }, '입력하지 않았어요'));
  });
  appendThread(box, false);
  requestAnimationFrame(() => {
    box.scrollIntoView({ block: 'start' });
    input.focus({ preventScroll: true });
  });
}

const STAMP_GAP_MS = 30 * 60 * 1000;
const JOIN_MS = 2 * 60 * 1000;
const clock = { at: null, side: null, el: null };
const startsStamp = (prevAt, at) => prevAt == null || new Date(prevAt).toDateString() !== new Date(at).toDateString() || at - prevAt > STAMP_GAP_MS;
const stampEl = (at) => h('div', { class: 'sx-stamp', 'data-stamp': String(at) }, museStamp(at));
const msgSide = (el) => (el.classList?.contains('sx-me') ? 'me' : el.classList?.contains('sx-app') && !el.dataset.agentProgress ? 'app' : null);
function stampFor(el, at) {
  const side = msgSide(el);
  if (!side) return;
  if (startsStamp(clock.at, at)) chat.thread.append(stampEl(at)); else if (side === clock.side && at - clock.at < JOIN_MS && clock.el?.isConnected && chat.thread.lastElementChild === clock.el) {
    clock.el.classList.add('is-joined-next');
    el.classList.add('is-joined-prev');
  }
  Object.assign(clock, { at, side, el });
}

function appendThread(el, scroll = true, mine = false) {
  if (scroll) stampFor(el, Date.now());
  const follow = mine || nearEnd();
  chat.thread.append(el);
  if (!scroll) return;
  if (follow) scrollToEnd();
  else showNewReply();
}
const FOLLOW_PX = 80;
const nearEnd = () => !chat.scroll || chat.scroll.scrollHeight - chat.scroll.scrollTop - chat.scroll.clientHeight <= FOLLOW_PX;
const showNewReply = () => chat.newReply && (chat.newReply.hidden = false);
const scrollToEnd = (smooth = false) =>
  requestAnimationFrame(() => {
    if (chat.newReply) chat.newReply.hidden = true;
    const top = chat.scroll.scrollHeight;
    if (smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches) chat.scroll.scrollTo({ top, behavior: 'smooth' });
    else chat.scroll.scrollTop = top;
  });
const followEnd = (wasNear) => {
  if (wasNear) scrollToEnd();
  else showNewReply();
};

function autoGrow() {
  const el = chat.input;
  el.style.height = 'auto';
  const max = (state.barActive ? 3 : 6) * 24;
  el.style.height = `${Math.min(el.scrollHeight, max)}px`;
}

const BUSY = ['draft', 'preparing', 'turn', 'waiting', 'issuing', 'attention'];
const cardWork = () => [...state.runs.values()].some((r) => BUSY.includes(r.status)) || [...state.g24.values()].some((g) => g.stage === 'guide' || g.stage === 'pick');

function prompts() {
  return state.boot.quick
    .filter((q) => !q.soon)
    .slice(0, 2)
    .map((q) => {
      const t = q.text.trim();
      return /줘$/.test(t) ? t : `${t} 발급해 줘`;
    });
}

function renderQuick() {
  if (onbActive()) return chat.quick.replaceChildren();
  const text = chat.input.value;
  if (!text.trim()) {
    state.vat = null;
    if (state.composing || state.asking) {
      chat.quick.replaceChildren();
    } else if (!cardWork()) {
      chat.quick.replaceChildren(...prompts().map((p) => h('button', { type: 'button', class: 'is-prompt', 'data-prompt': p, onclick: () => sendPrompt(p) }, p, icon('send'))));
    } else {
      chat.quick.replaceChildren();
    }
  } else {
    chat.quick.replaceChildren();
  }
}

function sendPrompt(text, cp) {
  if (state.view !== 'chat') go('chat');
  void send(text, cp);
  chat.input.focus();
}

function prepareRefusal(c) {
  if (c === 'gesture_required') return GESTURE_TEXT;
  const m = /^throttled\.rate:(\d{1,3})$/.exec(c);
  if (m) return `너무 빨리 눌렀어요. ${m[1]}초 뒤에 다시 눌러 주세요.`;
  return c === 'throttled' ? '조금 뒤에 다시 눌러 주세요.' : null;
}

async function withRunDoc(run, open) {
  const find = () => state.docs.find((d) => d.runId === run.id);
  try {
    if (!find()) state.docs = await call('docs.list');
  } catch (e) {
    return toast(docErr(e));
  }
  const d = find();
  return d ? open(d) : toast(run.cert ? DOC_ERR.file_missing : NO_FILE_TEXT);
}

async function addCpFromAsk(name) {
  await go('cps');
  openPanel({ kind: 'cp-edit', id: null, name: String(name ?? ''), ask: true });
}

function cpAskForm(name, again) {
  const inputs = {
    name: textInput({ name: 'name', value: name, max: LIMITS.name, required: '상호를 넣어 주세요.', compact: true }),
    bizNo: bizNoInput({ name: 'bizNo', required: true, compact: true }),
  };
  const msg = h('p', { class: 'form-msg is-bad', role: 'status', hidden: true });
  let saving = false;
  const form = h(
    'form',
    {
      class: 'cp-form',
      novalidate: true,
      'data-cp-ask': name,
      oninput: () => (msg.hidden = true),
      onsubmit: async (e) => {
        e.preventDefault();
        if (saving || state.sending || !checkFields(form)) return;
        saving = true;
        const f = new FormData(form);
        const bizNo = bizDigits(f.get('bizNo'));
        try {
          state.cps = (await call('counterparty.save', { id: null, name: f.get('name'), bizNo, rep: '', phone: '', email: '', item: '', certHold: null })).counterparties;
          form.remove();
          again(form);
        } catch (err) {
          const same = errText(err) === 'duplicate_biz_no' ? state.cps.find((x) => x.bizNo === bizNo) : null;
          if (same) {
            form.remove();
            return sendPrompt(same.name, same.id);
          }
          const at = inputs[CP_ERR_FIELD[errText(err)]];
          if (at) fieldError(at, human(err, CP_ERR));
          else {
            msg.textContent = human(err, CP_ERR);
            msg.hidden = false;
          }
        } finally {
          saving = false;
        }
      },
    },
    field({ label: '상호', input: inputs.name }),
    field({ label: '사업자번호', input: inputs.bizNo }),
    msg,
    h('div', { class: 'sx-actions' }, h('button', { type: 'submit', class: 'sx-btn sx-btn-primary', 'data-act': 'cp-ask-save' }, '추가하고 만들기')),
  );
  return form;
}

async function send(said, cp) {
  const typed = said === undefined;
  const text = (typed ? chat.input.value : said).trim();
  if (typed && bulk.pending()) return sendBulk(text);
  if (!text || state.sending) return;
  const vat = state.vat;
  state.vat = null;
  state.asking = false;
  if (typed) {
    chat.input.value = '';
    chat.input.placeholder = nextExample();
    state.composing = false;
  }
  for (const b of chat.thread.querySelectorAll('[data-act="intent-retry"], [data-agent-chip], [data-ask-chip]')) b.disabled = true;
  autoGrow();
  renderQuick();
  const me = h('div', { class: 'sx-me' }, text);
  const was = { clock: { ...clock }, lastMe: state.lastMe };
  appendThread(me, true, true);
  state.lastMe = me;
  if (await ask(text, vat, null, cp)) return;
  unsend(me, was);
  state.vat ??= vat;
  const putBack = () => {
    const typing = chat.input.value;
    chat.input.setRangeText(typing ? `${text}\n` : text, 0, 0, typing ? 'preserve' : 'end');
    state.composing = true;
    autoGrow();
    renderQuick();
  };
  if (chat.imeOn) chat.input.addEventListener('compositionend', putBack, { once: true });
  else putBack();
}

function unsend(me, was) {
  const stamp = me.previousElementSibling;
  if (stamp?.classList.contains('sx-stamp')) stamp.remove();
  if (me.classList.contains('is-joined-prev')) was.clock.el?.classList.remove('is-joined-next');
  if (clock.el === me) Object.assign(clock, was.clock);
  if (state.lastMe === me) state.lastMe = was.lastMe;
  me.remove();
}

async function sendBulk(text) {
  if (state.sending) return;
  chat.input.value = '';
  state.composing = false;
  autoGrow();
  renderQuick();
  state.sending = true;
  try {
    await bulk.send(text);
  } finally {
    state.sending = false;
  }
}

const addresses = createAddressCards({ call, putRun, stop: (id) => act.stop(id), toast });
const bulk = createBulk({
  call,
  importDoc: (o) => importDoc(o),
  errText,
  toast,
  appendThread: (el, scroll, mine) => appendThread(el, scroll, mine),
  placeAt: placeByTime,
  human,
  today: kstToday,
  cps: () => state.cps ?? [],
  renderModal: () => renderModal(),
  composer: {
    get chipSlot() {
      return chat.chipSlot;
    },
    get input() {
      return chat.input;
    },
    refresh: () => {
      if (state.view !== 'chat') go('chat');
      autoGrow();
      renderQuick();
    },
  },
});
bulk.wireDrop(document.body, () => !!chat.root && !onbActive() && !$('#modal').firstChild);

const REACTION_EMOJI = { thumbs_up: '👍', eyes: '👀', check: '✅', pray: '🙏' };
const REACTION_LABEL = { thumbs_up: '좋아요', eyes: '보고 있어요', check: '확인', pray: '감사해요' };
function reactTo(el, reaction) {
  if (!el?.isConnected || !Object.hasOwn(REACTION_EMOJI, reaction)) return;
  el.querySelector(':scope > .sx-react')?.remove();
  el.classList.add('has-reaction');
  el.dataset.reaction = reaction;
  el.append(h('span', { class: 'sx-react', role: 'img', 'aria-label': REACTION_LABEL[reaction] }, REACTION_EMOJI[reaction]));
}

const typingDots = () => h('div', { class: 'sx-app sx-typing', role: 'status', 'aria-label': PROGRESS_TEXT.thinking, 'data-agent-progress': 'thinking' }, h('i'), h('i'), h('i'));

async function ask(text, vat, retryBox = null, cp = undefined) {
  let r;
  state.sending = true;
  const waitEl = typingDots();
  state.waitEl = waitEl;
  const waitTimer = setTimeout(() => waitEl.isConnected || appendThread(waitEl), 180);
  try {
    r = await call('request.send', { text, vat, retry: retryBox !== null, ...(cp ? { counterpartyId: cp } : {}) });
  } catch (e) {
    toast(human(e));
    if (retryBox) appendThread(retryBox);
    return retryBox !== null;
  } finally {
    clearTimeout(waitTimer);
    waitEl.remove();
    state.waitEl = null;
    state.sending = false;
  }
  showReply(r, (box) => void ask(text, vat, box, cp));
  return true;
}

async function getDoc(name) {
  if (state.view !== 'chat') await go('chat');
  if (state.sending) return;
  state.sending = true;
  let r;
  try {
    r = await call('doc.request', { doc: name });
  } catch (e) {
    toast(human(e));
    return;
  } finally {
    state.sending = false;
  }
  showReply(r, () => void getDoc(name));
}

function showReply(r, again) {
  if (r.kind === 'unavailable') {
    const box = h('div', { class: 'sx-app', 'data-intent-unavailable': '' }, h('p', {}, r.text));
    appendThread(box);
    if (r.relogin) state.reask = { box, again };
    if (r.relogin) box.append(h('div', { class: 'sx-actions' }, btn('다시 로그인', () => void relogin(), 'sx-btn-primary', { 'data-act': 'chat-relogin' })));
    if (r.retry === false) return;
    const retry = btn(
      '다시 시도',
      () => {
        if (state.sending) return;
        box.remove();
        again(box);
      },
      'sx-btn-primary',
      { 'data-act': 'intent-retry' },
    );
    box.append(h('div', { class: 'sx-actions' }, retry));
    return;
  }
  if (r.kind === 'setup') {
    const box = h('div', { class: 'sx-app', 'data-setup-needed': r.missing.map((m) => m.id).join(' ') }, h('p', {}, r.text));
    box.append(h('div', { class: 'sx-actions' }, ...r.missing.map((m, i) => btn(m.label, () => reopenSetup(m.id), i ? '' : 'sx-btn-primary', { 'data-act': `setup-${m.id}` }))));
    appendThread(box);
    return;
  }
  if (r.kind === 'agent') return renderAgent(r, again);
  if (r.kind === 'reaction') return void reactTo(state.lastMe, r.reaction);
  if (r.kind === 'chat') {
    const box = h('div', { class: 'sx-app', 'data-chat-reply': r.filtered ?? '' }, h('p', {}, r.text));
    if (r.suggest?.length) box.append(h('div', { class: 'sx-actions' }, ...r.suggest.map((c) => btn(c.label, () => sendPrompt(c.text), '', { 'data-chat-suggest': c.playbook }))));
    appendThread(box);
    return;
  }
  if (r.note) appendThread(h('div', { class: 'sx-app sx-meta', 'data-advice-note': '' }, r.note));
  if (r.kind === 'draft') {
    if (r.text) appendThread(h('div', { class: 'sx-app', 'data-cert-reply': r.run.cert?.code ?? '' }, r.text));
    putRun(r.run);
  } else if (r.kind === 'g24') {
    appendThread(h('div', { class: 'sx-app' }, `${josa(r.doc, '은')} 정부24 서류라 직접 발급해 주셔야 해요. 받은 PDF를 문서함에 넣으면 보관해 드려요.`));
    startG24(r.doc, r.via, r.sent);
  } else {
    const box = h('div', { class: 'sx-app' }, h('p', {}, r.text));
    const opts = (r.chips ?? []).map((c) => ({ label: c.label, onPick: () => sendPrompt(c.text), attrs: { 'data-ask-chip': r.ask ?? '' } }));
    if (r.addCp?.name) opts.push({ label: `${josa(r.addCp.name, '을')} 거래처로 추가`, onPick: () => addCpFromAsk(r.addCp.name), act: 'ask-cp-add', lock: false });
    else if (r.ask === 'counterparty') opts.push({ label: '새 거래처 추가', onPick: () => addCpFromAsk(''), act: 'ask-cp-add', lock: false });
    if (opts.length) box.append(replyOptions(opts));
    appendThread(box);
    state.asking = !!r.ask;
    renderQuick();
  }
}

const PROGRESS_TEXT = { thinking: '말씀을 읽고 있어요…', reading: '기록을 찾아보고 있어요…', drafting: '카드를 만들고 있어요…' };
const AGENT_TABLE_ROWS = 10;

const MAIL_TEXT = { sent: '메일 보냄', none: '메일 보내지 않음' };

function agentIssued(x, noted, filed) {
  return [
    noted ? h(
      'td',
      { class: 'sx-meta' },
      x.amend ? h('div', { class: 'sx-amend-state', 'data-amend-state': '' }, x.amend) : null,
      x.approvalNo ? h('div', { 'data-approval': '' }, `승인 ${approvalText(x.approvalNo)}`) : null,
      x.mail ? h('div', { 'data-mail': x.mail }, MAIL_TEXT[x.mail]) : null,
    ) : null,
    filed ? h('td', {}, x.documentId ? btn('PDF', () => act.openDoc(x.documentId), '', { 'data-act': 'agent-pdf' }) : null) : null,
  ];
}

/** 답 표 제목 뒤 "오늘 오후 2:05까지 받은 것". 홈택스 자료를 받은 적이 없으면 붙이지 않는다 */
const asOfText = (asOf) => {
  const at = asOf ? Date.parse(asOf) : NaN;
  if (!Number.isFinite(at)) return '';
  const now = new Date();
  return `, ${new Date(at).toDateString() === now.toDateString() ? '오늘 ' : ''}${museStamp(at, now)}까지 받은 것`;
};

function agentRows(t) {
  const rows = t.rows.slice(0, AGENT_TABLE_ROWS);
  const issued = t.table === 'sales' || t.table === 'history';
  const noted = rows.some((x) => x.amend || x.approvalNo || x.mail);
  const filed = rows.some((x) => x.documentId);
  return [
    rows.length
      ? h('table', { class: 'list' }, h('tbody', {}, ...rows.map((x) => h('tr', {}, h('td', { class: 'num-l' }, mdKo(x.date)), h('td', { class: 'name' }, x.counterparty), h('td', { class: x.total === null ? 'num is-none' : 'num' }, x.total === null ? '금액 모름' : `${num(x.total)}원`), ...(issued ? agentIssued(x, noted, filed) : [])))))
      : h('p', { class: 'sx-meta' }, '해당하는 건이 없어요.'),
    t.rows.length > rows.length ? h('p', { class: 'sx-meta' }, `외 ${t.rows.length - rows.length}건`) : null,
  ];
}

function agentTable(t) {
  // 매출·매입 답은 합계를 이룬 갈래(카드, 현금영수증, 세금계산서 …)를 줄로 보이고, 그달 세금계산서는 그 아래에 둔다. [리포트에서 보기]로 그달 리포트를 연다
  if (t.sources?.length && t.month) {
    return h(
      'div',
      { class: 'sx-agent-table', 'data-agent-table': t.table },
      h('div', { class: 'sx-agent-table-title' }, `${t.title}${asOfText(t.asOf)}`),
      h('table', { class: 'list', 'data-agent-sources': '' }, h('tbody', {}, ...t.sources.map((x) => h('tr', {}, h('td', { class: 'name' }, x.name), h('td', { class: x.amount === null ? 'num is-none' : 'num' }, x.amount === null ? '확인 못 함' : `${num(x.amount)}원`))))),
      ...(t.rows.length ? [h('div', { class: 'sx-agent-table-title' }, '세금계산서'), ...agentRows(t)] : []),
      h('div', { class: 'sx-agent-table-foot' }, btn('리포트에서 보기', () => openReport(t.month), 'sx-btn-quiet', { 'data-act': 'agent-report' })),
    );
  }
  return h('div', { class: 'sx-agent-table', 'data-agent-table': t.table }, h('div', { class: 'sx-agent-table-title' }, t.title), ...(t.table === 'vat' && !t.rows.length ? [] : agentRows(t)));
}

function startG24(doc, via, sent) {
  const now = new Date();
  const g = { id: `g24-${now.getTime()}-${state.g24.size}`, doc, stage: 'guide', startedAt: now.toTimeString().slice(0, 5), today: kstDay(now.getTime()), interp: via, sent };
  state.g24.set(g.id, g);
  renderG24(g);
}

function renderAgent(r, again) {
  const chatCards = r.show.filter((x) => x.type === 'doc' || x.type === 'report' || x.type === 'cp_add' || x.type === 'email' || x.type === 'deposit' || x.type === 'pin' || x.type === 'feedback' || x.type === 'auth' || x.type === 'cert_pw' || x.type === 'phone');
  const box = h('div', { class: 'sx-app', 'data-agent-reply': r.filtered ?? '' }, chatCards.length && r.filtered === 'closed' ? null : h('p', {}, r.text));
  for (const x of chatCards) {
    if (x.type === 'cp_add') box.append(cpAddCard(x, { call, toast, errOf: (e) => human(e, CP_ERR), onAdded: (res) => void (state.cps = res.counterparties) }));
    else if (x.type === 'deposit') box.append(depositCard(x, { call, toast, errOf: (e) => human(e, BANK_ERR) }));
    else if (x.type === 'phone') box.append(phoneCard({ act: PAIR_ACT }));
    else if (x.type === 'pin') box.append(pinCard({ startChange: () => lockCall('lock.pinChange') }));
    else if (x.type === 'feedback') box.append(feedbackCard(x, { call, toast, sentText: (r) => FEEDBACK_DONE[r] ?? FEEDBACK_DONE.failed }));
    else if (x.type === 'auth') box.append(authPickCard(x, { call, toast, errOf: (e) => human(e, AUTH_ERR), onPicked: savedProfile }));
    else if (x.type === 'cert_pw') box.append(certPwCard(x, { openSheet: certSheet.open }));
    else if (x.type === 'email') box.append(emailCard(x, { call, toast, errOf: (e) => human(e, x.target === 'cp' ? CP_ERR : BIZ_EDIT_ERR), onSaved: (res) => (x.target === 'cp' ? void (state.cps = res.counterparties) : savedProfile(res)) }));
    else box.append(fileCard(x, { call, toast, errOf: docErr, onDeleted: () => void loadDocs() }));
  }
  for (const x of r.show) if (x.type === 'table') box.append(agentTable(x));
  const screens = r.show.filter((x) => x.type === 'screen');
  if (screens.length) box.append(replyOptions(screens.map((x) => ({ label: '이동', onPick: () => (x.site ? openSite(x.site, x.query) : openScreen(x.screen)), act: `agent-go-${x.screen}`, lock: false }))));
  if (r.setup?.length) box.append(replyOptions(r.setup.map((m) => ({ label: m.label, onPick: () => reopenSetup(m.id), act: `setup-${m.id}`, lock: false }))));
  if (r.unknown) box.append(cpAskForm(r.unknown.name, again));
  if (r.ask) {
    const opts = r.ask.chips.map((c) => ({ label: c.label, onPick: () => sendPrompt(c.text, c.counterpartyId), attrs: { 'data-agent-chip': r.ask.kind } }));
    if (r.ask.kind === 'counterparty' && !r.unknown && !r.ask.noAdd) opts.push({ label: '새 거래처 추가', onPick: () => addCpFromAsk(''), act: 'ask-cp-add', lock: false });
    if (opts.length) box.append(replyOptions(opts));
  }
  appendThread(box);
  for (const x of r.show) if (x.type === 'bank') bankChat.start(x);
  state.asking = !!r.ask;
  const cards = r.show.filter((x) => x.type === 'card');
  for (const c of cards) {
    putRun(c.run);
    const el = c.run.amend && !c.run.batch && chat.thread.querySelector(`[data-run="${c.run.id}"]`);
    if (el && el !== chat.thread.lastElementChild) appendThread(el);
  }
  for (const x of r.show) if (x.type === 'g24') startG24(x.doc, r.via, r.sent);
  renderQuick();
}

const depositAsk = { stale: true, resting: false, sig: null, box: null };
const NEXT_ASK_MS = 1_000;
const otherCardOpen = () => {
  const last = chat.thread?.lastElementChild;
  return !!last && last !== depositAsk.box && !!last.querySelector('[data-chat-card]:not([data-chat-card=doc], [data-chat-card=report], :has([data-card-done]))');
};
/** 확실하지 않은 입금을 먼저 묻는다(ADR-111). 대화가 비어 있을 때 한 번에 하나. 두 번 누른 것이 다음 카드에 닿지 않게 조금 쉬고 잇는다 */
const canAskDeposit = () => state.view === 'chat' && state.profile === 'business' && !loginGate() && !onbActive() && !state.lock?.locked && !state.sending && !state.composing && !state.asking && !cardWork() && !otherCardOpen() && !state.boot.profiles.business.placeholder;
async function askDeposit() {
  if (state.profile !== 'business') {
    depositAsk.box?.remove();
    return void Object.assign(depositAsk, { stale: true, sig: null, box: null });
  }
  if (!depositAsk.stale || depositAsk.resting || !canAskDeposit()) return;
  depositAsk.stale = false;
  const xs = await bankUi.asks().catch(() => null);
  const answering = !!depositAsk.box?.isConnected && !depositAsk.box.querySelector('[data-act=deposit-ask-no]:enabled');
  if (!xs || answering || !canAskDeposit()) return void (depositAsk.stale = true);
  const nextAsk = () => {
    Object.assign(depositAsk, { stale: true, resting: false, sig: null, box: null });
    void askDeposit();
  };
  if (depositAsk.box?.isConnected) {
    if (xs.some((x) => x.key === depositAsk.sig)) return;
    depositAsk.box.remove();
    depositAsk.resting = true;
    return void setTimeout(nextAsk, NEXT_ASK_MS);
  }
  if (!xs.length) return;
  depositAsk.sig = xs[0].key;
  depositAsk.box = depositAskCard(xs[0], { call, toast, errOf: (e) => human(e, BANK_ERR), onDone: () => setTimeout(nextAsk, NEXT_ASK_MS) });
  appendThread(depositAsk.box);
}

function closeSimple() {
  const id = state.simple?.id;
  state.simple = null;
  render();
  $(`[data-run="${id}"] [data-act=simple-form]`)?.focus({ focusVisible: false });
}

function simpleModal() {
  const sm = state.simple;
  const key = [sm.busy, sm.draft.provider].join('|');
  if (sm.node && sm.key === key) return sm.node;
  sm.key = key;
  sm.node = simpleForm({ id: 'run-simple', attrs: { 'data-run-simple': sm.id }, draft: sm.draft, busy: sm.busy, onRequest: () => void simpleRequest(), onCancel: closeSimple, rerender: render });
  return sm.node;
}

async function simpleRequest() {
  const sm = state.simple;
  if (!sm || sm.busy) return;
  sm.busy = true;
  render();
  try {
    putRun(await call('run.simpleRequest', { id: sm.id, ...simpleIdentity(sm.draft) }));
    if (state.simple === sm) state.simple = null;
  } catch (e) {
    sm.busy = false;
    toast(SIMPLE_ERR[errText(e)] ?? '간편인증 요청을 보내지 못했어요. 다시 눌러 주세요.');
  }
  render();
}

async function handoffCall(method, id) {
  try {
    putRun(await call(method, { id }));
  } catch (e) {
    const c = errText(e);
    toast(
      c === 'gesture_required'
        ? GESTURE_TEXT
        : c === 'not_handed_off'
          ? '이미 이어서 진행하고 있어요'
          : c === 'simple.not_approved' || c === 'simple.no_complete_button' || c === 'simple.complete_failed'
            ? '간편인증이 아직 끝나지 않았어요. 인증 앱에서 승인한 뒤 다시 눌러 주세요.'
          : c === 'sign.turn_resume_only'
            ? '홈택스 창에서 서명한 뒤 [다 했어요]를 눌러 주세요.'
            : c === 'refused' || /^[a-z_]+\.[a-z_.]+$/.test(c)
              ? '지금은 이어서 할 수 없어요. 홈택스 창을 확인한 뒤 다시 눌러 주세요.'
              : '앱이 바빠서 받지 못했어요. 잠시 뒤 다시 눌러 주세요.',
    );
  }
}

let handoffSeen = null;
function renderHandoff() {
  if (!chat.handoff) return;
  handoffSeen?.disconnect();
  handoffSeen = null;
  const r = [...state.runs.values()].find((x) => x.status === 'turn' && x.handoff);
  const cardOf = () => (r ? chat.thread.querySelector(`[data-run="${CSS.escape(r.id)}"]`) : null);
  const el = cardOf();
  if (!el || chat.handoff.dataset.card !== r.id) chat.handoff.hidden = true;
  chat.handoff.dataset.card = r?.id ?? '';
  if (!el) return chat.handoff.replaceChildren();
  chat.handoff.replaceChildren(
    h(
      'div',
      { class: 'sx-handoff-pill' },
      h('span', { class: 'sx-handoff-text' }, `${runTitle(r)}, 지금 사람이 필요해요`),
      h('button', { type: 'button', class: 'sx-btn sx-btn-quiet', 'data-act': 'handoff-go', onclick: () => cardOf()?.scrollIntoView({ block: 'center' }) }, '카드로 가기'),
    ),
  );
  handoffSeen = new IntersectionObserver(
    (entries) => {
      const e = entries[entries.length - 1];
      if (cardOf() !== e.target) return void queueMicrotask(renderHandoff);
      chat.handoff.hidden = e.intersectionRatio >= 0.5;
    },
    { root: chat.scroll, threshold: [0, 0.5, 1] },
  );
  handoffSeen.observe(el);
}

function putRun(run) {
  if (run.discarded) {
    if (run.batch) state.batchGone.set(run.id, run);
    renderRun(run);
    state.runs.delete(run.id);
    if (state.panel?.kind === 'run' && state.panel.id === run.id) openPanel(null);
    renderQuick();
    renderToday();
    return;
  }
  const follows = !state.runs.has(run.id) && run.resumedFrom && state.panel?.kind === 'run' && state.panel.id === run.resumedFrom;
  state.runs.set(run.id, run);
  renderRun(run);
  renderHandoff();
  renderQuick();
  if (follows) openPanel({ kind: 'run', id: run.id });
  else if (state.panel?.kind === 'run' && state.panel.id === run.id) renderPanel();
  renderToday();
}

function putCard(old, el, run, wasNear) {
  if (old) {
    if (old.dataset.at) el.dataset.at = old.dataset.at;
    if (old !== el) keepFocus(old, el, () => old.replaceWith(el));
    if (chat.thread.lastElementChild === el || run.status === 'waiting') followEnd(wasNear);
  } else if (run.madeAt < history.shownAt) {
    placeByTime(el, run.madeAt);
    if (wasNear) scrollToEnd();
  } else appendThread(el);
}

const pressing = pressHold(window, (run) => renderRun(run));

function renderRun(run) {
  if (pressing.puts(run.id, `[data-run="${run.id}"], [data-batch="${run.batch?.id}"]`, run)) return;
  const wasNear = nearEnd();
  const cardAct = { ...act, amendAll: state.amendAll, amendEdit: state.amendEdit, editing: state.editing, editingFields: state.editingFields, editingFocus: state.editingFocus, draftErr: state.draftErr, editingCp: state.editingCp, counterparties: state.cps, stepsOpen: state.stepsOpen, toggleSteps: (id, open) => (open ? state.stepsOpen.add(id) : state.stepsOpen.delete(id)) };
  if (run.batch) {
    const mates = [...state.runs.values(), ...state.batchGone.values()].filter((x) => x.batch?.id === run.batch.id && x.id !== run.id);
    const all = [...mates, run].sort((a, b) => a.batch.index - b.batch.index);
    const el = batchCard(all, cardAct);
    const alone = [...chat.thread.querySelectorAll(`[data-run="${run.id}"]`)].find((x) => !x.closest('[data-batch]'));
    const old = chat.thread.querySelector(`[data-batch="${run.batch.id}"]`) ?? alone;
    if (alone !== old) alone?.remove();
    putCard(old, el, run, wasNear);
    return;
  }
  const el = taskCard(run, cardAct);
  // 승인 카드(별도 화면)가 떠 있는 동안 승인 대기 줄은 숨긴다: 카드 머리와 같은 내용이다(인수 시험 11-28 #10). 렌더러는 카드가 어느 실행 것인지 받지 않으므로 상태로 고른다.
  el.hidden = state.barActive && run.status === 'waiting';
  const old = chat.thread.querySelector(`[data-run="${run.id}"]`);
  putCard(old, el, run, wasNear);
  renderHandoff();
}

function renderG24(g) {
  const el = g24Card(g, act);
  const old = chat.thread.querySelector(`[data-g24="${g.id}"]`);
  if (old) old.replaceWith(el);
  else appendThread(el);
  if (state.panel?.kind === 'g24' && state.panel.id === g.id) renderPanel();
  renderToday();
  renderQuick();
}

function renderToday() {
  if (!chat.today) return;
  chat.today.hidden = onbActive();
  if (onbActive()) return;
  const sum = state.monthSum;
  const sumBtn = (label, v, act, onclick) => h('button', { type: 'button', class: 'board-line is-sum', 'data-act': act, onclick }, h('span', { class: 'board-count' }, `${label} `, h('b', {}, bigWon(v))));
  const sums = [sum?.sales ? sumBtn('매출', sum.sales, 'board-report', () => openReport(sum.month)) : null, sum?.left ? sumBtn('받을 돈', sum.left, 'board-bank', () => (bankUi.show(), go('bank'))) : null];
  chat.today.hidden = !sums.some(Boolean);
  chat.today.replaceChildren(h('div', { class: 'board-top' }, ...sums));
  if (state.panel?.kind === 'board') {
    renderPanel();
    void readBoard();
  }
  renderTitlebar();
}

/** 맨 위 줄의 이번 달 매출(리포트와 같은 장부)과 받을 돈(받을 돈 화면의 남은 돈과 같은 값, 계좌를 이었을 때만) */
async function loadMonthSum() {
  if (state.boot.profiles.business.placeholder) return;
  const [r, s] = await Promise.all([call('bank.report', { months: 1 }).catch(() => null), call('bank.summary').catch(() => null)]);
  const left = s?.hasAccounts ? s.unpaidTotal : null;
  state.monthSum = r || left ? { month: r?.month ?? null, sales: r && !neverFetched(r) && !r.without.sales ? r.sales.total.amount : null, left } : null;
  renderToday();
}
// 홈택스나 은행 받기 중에는 장부 소식이 잇달아 온다. 잠깐 모아 한 번만 다시 읽는다
let monthSumTimer = null;
const reloadMonthSum = () => {
  clearTimeout(monthSumTimer);
  monthSumTimer = setTimeout(() => void loadMonthSum(), 1_000);
};


function boardPanel() {
  const b = state.board;
  const setup = b?.setup ?? [];
  const items = [...(b?.items ?? [])].sort((x, y) => (y.at ?? '').localeCompare(x.at ?? ''));
  return h(
    'section',
    { class: 'board-pane', 'data-board-panel': '', 'aria-label': '알림' },
    h('div', { class: 'bp-bar' }, h('h2', { class: 'bp-tab' }, '알림함'), h('i', { class: 'bp-gap' }), items.length ? h('button', { type: 'button', class: 'board-clear', 'data-act': 'board-clear', onclick: () => void boardDismiss(null) }, '모두 지우기') : null),
    h(
      'div',
      { class: 'board-body' },
      setup.length
        ? h('div', { class: 'board-setup', 'data-board-setup': '' }, ...setup.map((x) => h('button', { type: 'button', class: 'board-setup-item', 'data-setup': x.id, onclick: () => (x.id === 'biz' || x.id === 'auth' || x.id === 'chrome' || x.id === 'security' ? reopenSetup(x.id) : go(x.view)) }, x.label)))
        : null,
      items.length ? h('ul', { class: 'board-inbox' }, ...items.map(boardRow)) : h('p', { class: 'board-empty' }, '알림이 없어요'),
    ),
  );
}

let boardReading = false;
async function readBoard() {
  if (boardReading || !hasUnread()) return;
  boardReading = true;
  try {
    state.board = await call('board.read');
  } catch (e) {
    return toast(COMMON_ERR[errText(e)] ?? COMMON_ERR.throttled);
  } finally {
    boardReading = false;
  }
  renderToday();
}

async function boardDismiss(id) {
  let board;
  try {
    board = await call(id ? 'board.dismiss' : 'board.clear', id ? { id } : {});
  } catch (e) {
    return toast(COMMON_ERR[errText(e)] ?? COMMON_ERR.throttled);
  }
  state.board = board;
  renderToday();
}

const BOARD_ICON = { invoice: 'doc', doc: 'file', recv: 'money', deposit: 'money', bank: 'money' };

function boardRow(it) {
  const at = it.at ? seenAgo(it.at) : null;
  return h(
    'li',
    {},
    h('button', { type: 'button', class: 'board-x', 'data-act': 'board-dismiss', 'aria-label': `${it.label} 알림 지우기`, onclick: () => void boardDismiss(it.id) }, icon('close')),
    h(
      'button',
      { type: 'button', class: `board-row${it.tone ? ` is-${it.tone}` : ''}`, 'data-board-item': it.id, onclick: () => boardGo(it.target) },
      h('span', { class: 'board-row-icon', 'aria-hidden': 'true' }, icon(BOARD_ICON[it.kind])),
      h('span', { class: 'board-row-main' }, h('span', { class: 'board-row-title' }, it.label, at ? h('span', { class: 'board-row-at', 'data-at': it.at }, at) : null), h('span', { class: 'board-row-text' }, it.detail)),
    ),
  );
}

async function openRun(id) {
  if (state.view !== 'chat') await go('chat');
  openPanel({ kind: 'run', id });
  (document.querySelector(`[data-run="${CSS.escape(id)}"]`) ?? document.querySelector(`[data-batch-row="${CSS.escape(id)}"]`))?.scrollIntoView({ block: 'center' });
}

async function boardGo(t) {
  if (t.to === 'doc') {
    state.docFilter = 'all';
    await go('docs');
    openPanel({ kind: 'doc', id: t.id });
  } else if (t.to === 'again') {
    if (state.view !== 'chat') await go('chat');
    if (state.sending) return;
    state.sending = true;
    let r;
    try {
      r = await call('board.again', { counterpartyId: t.counterpartyId });
    } catch (e) {
      toast(human(e));
      return;
    } finally {
      state.sending = false;
    }
    showReply(r, () => void boardGo(t));
  } else if (t.to === 'againAll') {
    if (state.view !== 'chat') await go('chat');
    await bulk.again().then((b) => b || toast('발급할 건이 없어요'), (e) => toast(human(e)));
  } else if (t.to === 'view') {
    bankUi.show({ filter: t.filter, tab: t.tab });
    await go(t.view);
  }
}

let incidentId = null;
function syncIncident(p) {
  const next = p?.kind === 'run' && state.runs.get(p.id)?.inDoubt ? p.id : null;
  if (next === incidentId) return;
  if (incidentId) void call('incident.close', { id: incidentId }).catch(() => {});
  incidentId = next;
  if (next)
    void call('incident.open', { id: next }).catch(() => {
      if (incidentId === next) incidentId = null;
    });
}

function openPanel(p) {
  if (p?.kind === 'doc' || p?.kind === 'cp') {
    if (p.kind === 'doc') pickDoc(p.id);
    else state.cpSel = p.id;
    openPanel(null);
    render();
    return;
  }
  syncIncident(p);
  if (p?.kind === 'run') {
    state.webOn = false;
    if (p.id === state.runTabClosed) state.runTabClosed = null;
    state.runWatch = p.id;
  } else if (state.view === 'chat') state.runWatch = null;
  state.panel = p;
  $('#app').classList.toggle('panel-closed', !p);
  $('#app').classList.toggle('panel-inbox', p?.kind === 'board');
  for (const b of document.querySelectorAll('[data-more-run]')) setMore(b, act.runShown(b.dataset.moreRun));
  for (const b of document.querySelectorAll('[data-watch-run]')) setWatch(b, act.runShown(b.dataset.watchRun));
  renderPanel();
  renderTitlebar();
  if (p?.kind === 'board') void readBoard();
}

const modBits = (e) => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
const SCREEN_KEYS = new Set(['Enter', 'Backspace', 'Tab', 'Escape', 'Delete', 'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);
const SCREEN_CMD_KEYS = new Set(['a', 'z', 'x', 'c']);
const screenInput = (p) => call('browser.input', p).catch(() => {});

function wireScreen(box, img, input) {
  const at = (e) => {
    const b = img.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)), y: Math.min(1, Math.max(0, (e.clientY - b.top) / b.height)) };
  };
  let lastMove = 0;
  img.addEventListener('mousedown', (e) => {
    e.preventDefault();
    input.focus({ preventScroll: true });
    void screenInput({ kind: 'mouse', type: 'mousePressed', ...at(e), button: e.button === 2 ? 'right' : 'left', clickCount: Math.min(3, Math.max(1, e.detail || 1)), modifiers: modBits(e) });
  });
  img.addEventListener('mouseup', (e) => {
    e.preventDefault();
    void screenInput({ kind: 'mouse', type: 'mouseReleased', ...at(e), button: e.button === 2 ? 'right' : 'left', clickCount: Math.min(3, Math.max(1, e.detail || 1)), modifiers: modBits(e) });
  });
  img.addEventListener('mousemove', (e) => {
    const now = performance.now();
    if (now - lastMove < 50) return;
    lastMove = now;
    void screenInput({ kind: 'mouse', type: 'mouseMoved', ...at(e), modifiers: modBits(e) });
  });
  img.addEventListener('wheel', (e) => {
    e.preventDefault();
    const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
    void screenInput({ kind: 'wheel', ...at(e), dx: Math.max(-5000, Math.min(5000, e.deltaX * k)), dy: Math.max(-5000, Math.min(5000, e.deltaY * k)), modifiers: modBits(e) });
  }, { passive: false });
  img.addEventListener('contextmenu', (e) => e.preventDefault());
  const flush = () => {
    const v = input.value;
    input.value = '';
    if (v) void screenInput({ kind: 'text', text: v.slice(0, 2000) });
  };
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const mods = modBits(e);
    if ((e.metaKey || e.ctrlKey) && !e.altKey) {
      if (SCREEN_CMD_KEYS.has(e.key.toLowerCase())) {
        e.preventDefault();
        void screenInput({ kind: 'key', key: e.key.toLowerCase(), modifiers: mods });
      }
      return;
    }
    if (SCREEN_KEYS.has(e.key)) {
      e.preventDefault();
      flush();
      void screenInput({ kind: 'key', key: e.key, modifiers: mods });
    }
  });
  input.addEventListener('input', (e) => {
    if (!e.isComposing) flush();
  });
  input.addEventListener('compositionend', () => flush());
  input.addEventListener('paste', (e) => {
    e.preventDefault();
    const t = e.clipboardData?.getData('text/plain') ?? '';
    if (t) void screenInput({ kind: 'text', text: t.slice(0, 2000) });
  });
  box.addEventListener('focusin', () => box.classList.add('is-focused'));
  box.addEventListener('focusout', () => box.classList.remove('is-focused'));
}
function focusScreen() {
  const runId = state.screen?.runId ?? state.browser.runId;
  if (!runId || state.view !== 'chat') return;
  if (state.panel?.kind !== 'run' || state.panel.id !== runId) openPanel({ kind: 'run', id: runId });
  requestAnimationFrame(() => {
    const box = document.querySelector(`[data-run-screen="${CSS.escape(runId)}"]`);
    box?.closest('[data-browser-pane]')?.scrollIntoView({ block: 'start' });
    box?.querySelector('.run-screen-input')?.focus({ preventScroll: true });
  });
}

function paintScreen() {
  const s = state.screen;
  const box = s ? document.querySelector(`[data-run-screen="${CSS.escape(s.runId)}"]`) : null;
  if (!box) return;
  const pill = box.parentElement?.querySelector('[data-bp-state]');
  const mark = (st, text) => {
    if (pill && pill.dataset.bpState !== st) {
      pill.dataset.bpState = st;
      pill.textContent = text;
    }
  };
  if (s.gone) mark('gone', '연결 끊김');
  else if (s.paused) mark('paused', '비밀번호 입력 중');
  else if (s.frame || (state.browser.embedded && s.url)) mark('live', '실시간');
  if (state.browser.embedded) {
    box.dataset.state = s.gone ? 'gone' : s.paused ? 'paused' : 'live';
    if (s.gone) box.replaceChildren(h('p', { class: 'sx-meta' }, '연결 끊김, 브라우저가 닫혔어요'));
    return;
  }
  if (s.gone) {
    box.dataset.state = 'gone';
    box.replaceChildren(h('p', { class: 'sx-meta' }, '연결 끊김, 브라우저가 닫혔어요'));
    return;
  }
  if (s.paused) {
    box.dataset.state = 'paused';
    box.replaceChildren(h('p', { class: 'sx-meta' }, '비밀번호 입력 중이라 화면을 잠시 가렸어요'));
    return;
  }
  if (!s.frame) return;
  let img = box.querySelector('img');
  if (!img) {
    img = h('img', { alt: '홈택스 화면', draggable: 'false' });
    const input = h('textarea', { class: 'run-screen-input', 'aria-label': '홈택스 화면에 입력', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', rows: 1 });
    box.replaceChildren(img, input);
    wireScreen(box, img, input);
  }
  box.dataset.state = 'live';
  img.src = s.frame;
}

function renderPanel() {
  paintPanel();
  syncBrowserLayout();
}

function syncBrowserLayout() {
  const kind = $('#panel > .bp')?.dataset.pane;
  const web = kind === 'web';
  document.body.classList.toggle('browser-embedded', state.browser.embedded || web);
  document.body.classList.toggle('browser-live', web || (kind === 'run' && state.browser.available));
  document.body.classList.toggle('browser-big', state.browser.shown && (web || (kind === 'run' && state.browser.available)));
}

function paintPanel() {
  const el = $('#panel');
  const p = state.panel;
  if (!p) return el.replaceChildren();
  if (p.kind === 'run') {
    const run = state.runs.get(p.id);
    const pane = run ? browserPane(run, state.screen?.runId === run.id ? (state.screen.url ?? '') : '', browserBits('run'), act) : null;
    const detail = run ? runPanel(run, act) : h('div');
    el.replaceChildren(...(pane ? [pane, runDock(run, detail, state.dockOpen, (o) => (state.dockOpen = o))] : [detail]));
    paintScreen();
  } else if (p.kind === 'cp-edit') {
    p.form ??= cpEditPanel(p.id ? state.cps.find((x) => x.id === p.id) : null, p.id ? null : { name: p.name ?? '', ask: !!p.ask });
    if (el.firstElementChild !== p.form) el.replaceChildren(p.form);
  } else if (p.kind === 'g24' || p.kind === 'board') {
    const next = p.kind === 'g24' ? g24Panel(state.g24.get(p.id), act) : boardPanel();
    if (!keepTyping(el.firstElementChild, next)) el.replaceChildren(next);
  } else if (p.kind === 'browser') {
    el.replaceChildren(state.web ? webPane(browserBits('web'), act) : '');
  }
}

function syncBar() {
  const here = state.view === 'chat';
  const waits = state.barActive && !here;
  document.body.classList.toggle('bar-active', state.barActive && here);
  if (waits !== !!$('#titlebar .tb-waiting')) renderTitlebar();
}

const panelHead = (title, ...extra) => h('div', { class: 'sx-card-hd' }, h('div', { class: 'sx-card-title' }, title), ...extra, h('button', { type: 'button', class: 'panel-x', 'aria-label': '패널 닫기', onclick: act.closePanel }, icon('close')));

const railHead = (title, meta, ...right) =>
  h(
    'div',
    { class: 'rs-head' },
    h('h1', { class: 'title-screen' }, title),
    meta ? h('span', { class: 'sx-meta' }, meta) : null,
    right.length ? h('div', { class: 'rs-right' }, ...right) : null,
  );


const DOC_TABS = [
  ['all', '전체'],
  ['cert', '증명서'],
  ['tax', '세금계산서'],
  ['mine', '직접 올린 서류'],
];
const DOC_SORTS = [
  ['recent', '최근순'],
  ['name', '이름순'],
];
const DOC_GROUP = { check: ['확인할 서류', 0], cert: ['증명서', 1], mine: ['직접 올린 서류', 2], tax: ['세금계산서', 3] };
const DOC_GETS = ['사업자등록증명', '지방세 납세증명서', '부가세 과세표준증명', '표준재무제표증명'];
const mdKo = (s) => dayText(s) ?? '';

const refreshOf = (d) => (d ? state.docRefresh.rows.find((r) => r.docIds.includes(d.id)) ?? null : null);
const olderCopy = (d) => (refreshOf(d)?.docIds.indexOf(d.id) ?? 0) > 0;
const refreshLate = (rf) => !!rf?.on && (!!rf.failure || (!!rf.due && !state.docRefresh.auto));

function docEntries() {
  const docsById = new Map(state.docs.map((d) => [d.id, d]));
  const taxByRun = new Map(state.docs.filter((d) => d.runId && d.kind === '세금계산서').map((d) => [d.runId, d]));
  const issued = (state.issued ?? [])
    .filter((x) => x.kind === 'issued' || x.kind === 'unsure')
    .map((x) => ({ key: `run:${x.runId}`, kind: 'tax', name: `${x.who ?? '거래처 없음'} 세금계산서`, on: x.day, issuer: '홈택스', issued: x, doc: (x.documentId && docsById.get(x.documentId)) || taxByRun.get(x.runId) || null }));
  const taken = new Set(issued.map((e) => e.doc?.id).filter(Boolean));
  const own = state.docs
    .filter((d) => !d.noFile && !taken.has(d.id) && !olderCopy(d))
    .map((d) => {
      const issuer = d.kind === '세금계산서' ? null : docIssuer(d);
      const kind = d.kind === '세금계산서' ? 'tax' : issuer ? 'cert' : 'mine';
      return { key: d.id, kind, name: d.name, on: d.issuedOn ?? (kind === 'mine' ? d.addedOn : null) ?? null, issuer, doc: d };
    });
  return [...issued, ...own];
}

const longAgo = (e) => issuedLongAgo(e.doc, state.today);
const canOpen = (d) => !!d && !d.noFile && !d.deleted;

function pickDoc(key) {
  if (state.docDraft?.id !== key) state.docDraft = null;
  if (state.docEdit !== key) state.docEdit = null;
  state.docSel = key;
  state.docPreviewFailed = null;
}

const docGroup = (e) => (e.doc?.vault?.needsUser || e.issued?.kind === 'unsure' ? 'check' : e.kind);

function docNameInput(d) {
  const save = (inp) => {
    const v = inp.value.replace(/\s+/g, ' ').trim();
    if (!v || v === d.name) {
      inp.value = d.name;
      return;
    }
    void renameDoc(d.id, v, d.name);
  };
  return h('input', {
    type: 'text',
    class: 'doc-name-in',
    value: d.name,
    maxlength: '60',
    'aria-label': '서류 이름',
    'data-field': 'doc-name',
    autocomplete: 'off',
    spellcheck: 'false',
    onkeydown: (ev) => {
      if (ev.isComposing) return;
      if (ev.key === 'Enter') ev.target.blur();
      else if (ev.key === 'Escape') {
        ev.target.value = d.name;
        ev.target.blur();
      }
    },
    onchange: (ev) => save(ev.target),
  });
}

async function renameDoc(id, name, seen) {
  try {
    const d = await call('docs.rename', { id, name, seen });
    state.docsRev++;
    state.docs = state.docs.map((x) => (x.id === d.id ? d : x));
    toast('이름을 바꿨어요', 'done');
  } catch (e) {
    toast(docErr(e));
  }
  render();
}

function docRow(e, on) {
  const named = on && e.doc && e.kind !== 'tax' && !e.doc.deleted;
  const flag = e.doc?.vault?.needsUser || e.issued?.kind === 'unsure';
  const rf = e.kind === 'cert' ? refreshOf(e.doc) : null;
  const late = refreshLate(rf);
  const row = listRow({
    mark: docMark(e.kind, e.issuer),
    name: [named ? docNameInput(e.doc) : e.name, e.doc && state.docLocked.has(e.doc.id) ? lockMark() : null, rf?.on ? repeatMark() : null],
    sub: [
      [e.doc?.vault?.subjectName, e.kind === 'mine' && !e.doc?.issuedOn && e.on ? `${mdKo(e.on)} 올림` : [e.kind === 'mine' ? '직접 올림' : e.kind === 'tax' ? null : e.issuer, mdKo(e.on)].filter(Boolean).join(', '), e.doc?.deleted ? '삭제됐어요' : null].filter(Boolean).join(', '),
      flag ? [checkingNow(e.issued) ? '확인 중' : '확인 필요', 'attention'] : late ? [rf.failure ? '새로 발급하지 못했어요' : '새로 발급할 때예요', 'attention'] : null,
      e.doc?.profile === 'personal' ? '개인' : null,
    ],
    end: e.kind === 'tax' && e.issued?.total != null ? bigWon(e.issued.total) : null,
    on,
    still: named,
    onclick: () => (pickDoc(e.key), render()),
    attrs: {
      role: e.kind === 'cert' || (e.kind === 'mine' && canOpen(e.doc)) ? null : 'listitem',
      'data-doc-row': e.doc?.id ?? null,
      'data-issued-row': e.issued?.runId ?? null,
      'data-kind': e.issued?.kind ?? null,
    },
  });
  if (e.kind === 'tax' || !e.doc) return row;
  const d = e.doc;
  if (e.kind === 'mine' && !canOpen(d)) return row;
  const rowAct = canOpen(d) ? btn('열기', () => act.openDoc(d.id), '', { 'data-act': 'doc-row-open' }) : btn('다시 발급', () => getDoc(d.docName ?? e.name), '', { 'data-act': 'doc-row-again' });
  return h('div', { class: on ? 'doc-crow is-on' : 'doc-crow', role: 'listitem' }, row, rowAct);
}

const checkingNow = (x) => x?.kind === 'unsure' && (state.docChecking || (state.runs.has(x.runId) && settling(state.runs.get(x.runId))));

function docStatus(e) {
  const x = e.issued;
  if (e.kind === 'tax' && x?.kind === 'unsure') return { text: state.docChecking ? '홈택스 자료를 받고 있어요' : checkingNow(x) ? '발급됐는지 확인하고 있어요' : '발급됐는지 확인하지 못했어요', warn: true };
  if (e.kind === 'tax' && x) return { text: null, warn: false };
  if (e.doc?.vault?.needsUser) return { text: null, warn: true };
  const rf = e.kind === 'cert' ? refreshOf(e.doc) : null;
  if (rf?.on && rf.failure) return { text: '새로 발급하지 못했어요', warn: true };
  if (rf?.on && rf.due) return { text: '새로 발급할 때예요', warn: true };
  if (e.doc?.deleted) return { text: '삭제됐어요', warn: false };
  if (longAgo(e)) return { text: ISSUE_AGE_TEXT, warn: true };
  return { text: null, warn: false };
}

async function checkUnsure(x) {
  if (state.docChecking) return;
  state.docChecking = true;
  render();
  const r = await call('bank.reportSync', {}).catch(() => null);
  const result = r?.result ?? 'failed';
  state.issued = await call('issued.list').then((rows) => (Array.isArray(rows) ? rows : state.issued), () => state.issued);
  state.docChecking = false;
  const kind = (state.issued ?? []).find((r) => r.runId === x.runId)?.kind;
  const what = `${x.who ?? ''} ${wonText(x.total)} 세금계산서는`;
  if (kind === 'not_issued') toast(`${what} 발급되지 않았어요. 필요하면 다시 발급해 주세요.`);
  else if (kind === 'issued') toast(`${what} 발급된 것으로 확인했어요.`, 'done');
  else if (result === 'done' || result === 'not_due') toast('아직 확인하지 못했어요. 앱이 계속 확인할게요.');
  else if (result === 'setup') void reopenSetup(r.setup[0]);
  else toast(SYNC_ERR[result] ?? SYNC_ERR.failed);
  if (state.view === 'docs') render();
}

const SUBJECT_MISMATCH_TEXT = '내 사업장과 사업자번호가 다른 서류예요(확인함).';

const canDelete = (e) => e.kind !== 'tax' && !!(e.doc?.vault || e.doc?.runId);
const deleteBtn = (e) => btn('삭제', () => ((state.docAsk = { id: e.doc.id, name: e.name }), render()), 'sx-btn-quiet', { 'data-act': 'doc-delete' });
const closeDocAsk = () => ((state.docAsk = null), render());

async function deleteDoc(id) {
  closeDocAsk();
  try {
    await call('docs.delete', { id });
  } catch (err) {
    return toast(docErr(err));
  }
  if (state.docSel === id) state.docSel = null;
  state.docPreview.delete(id);
  toast('지웠어요', 'done');
  await loadDocs();
  renderRail();
}

const closeCpAsk = () => ((state.cpAsk = null), render());
async function deleteCp(id) {
  closeCpAsk();
  try {
    state.cps = (await call('counterparty.delete', { id })).counterparties;
  } catch (e) {
    return toast(human(e));
  }
  if (state.cpSel === id) state.cpSel = null;
  toast('지웠어요', 'done');
  render();
}
function cpAskModal() {
  const c = state.cpAsk;
  return modal({
    id: 'cp-delete',
    title: `${josa(c.name, '을')} 삭제할까요?`,
    body: ['지난 계산서와 받을 돈은 남아요.'],
    acts: actions(btn('삭제', () => deleteCp(c.id), 'sx-btn-primary', { 'data-act': 'cp-delete-yes' }), btn('취소', closeCpAsk, 'sx-btn-quiet', { 'data-act': 'cp-delete-no' })),
    onClose: closeCpAsk,
    attrs: { 'data-cp-delete': c.id },
  });
}

/** 무료가 끝나기 7일 전부터와 끝난 뒤에 한 번씩 묻는다. 물었는지는 main이 기억한다(ADR-109) */
async function billingAskCheck() {
  if (state.billingAskDay === state.today || state.account?.step !== 'signed_in' || state.lock?.locked || onbActive() || topLayer) return;
  const r = await call('billing.ask', {}).catch(() => null);
  if (!r) return;
  state.billingAskDay = state.today;
  if (r.ask) state.billingAsk = r.ask;
  renderModal();
}
async function termsNoticeCheck() {
  if (document.hidden || state.termsNoticed || state.account?.step !== 'signed_in' || state.lock?.locked || onbActive() || topLayer) return;
  const r = await call('terms.notice', {}).catch(() => null);
  if (!r) return;
  state.termsNoticed = true;
  if (!r.from) return;
  const [, m, d] = r.from.split('-').map(Number);
  toast(`${m}월 ${d}일부터 이용약관과 개인정보 처리방침이 바뀌어요`, 'note', [btn('보기', () => openLegal('terms'), '', { 'data-act': 'terms-notice-open' })]);
}
async function askAndNotice() {
  await billingAskCheck();
  await termsNoticeCheck();
}
async function continueUse() {
  closeBillingAsk();
  await go('settings');
  setTab('account');
  await billing.subscribe();
}
const closeBillingAsk = () => ((state.billingAsk = null), renderModal());
function billingAskModal() {
  const { until } = state.billingAsk;
  const d = until === null ? null : new Date(until + 9 * 3600_000);
  return modal({
    id: 'billing-ask',
    title: !d ? '무료가 끝났어요' : `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일에 무료가 끝나요`,
    body: ['매월 19,900원에 계속 쓸 수 있어요.'],
    acts: actions(btn('계속 쓰기', () => void continueUse(), 'sx-btn-primary sx-btn-lg', { 'data-act': 'billing-ask-yes' }), btn('나중에', closeBillingAsk, 'sx-btn-lg', { 'data-act': 'billing-ask-no' })),
    onClose: closeBillingAsk,
  });
}

function docAskModal() {
  const ask = state.docAsk;
  return modal({
    id: 'doc-delete',
    title: `${josa(ask.name, '을')} 삭제할까요?`,
    body: [state.phonePaired ? '이 PC와 폰에서 지워요.' : '이 PC에서 지워요.'],
    acts: actions(btn('삭제', () => void deleteDoc(ask.id), 'sx-btn-primary', { 'data-act': 'doc-delete-yes' }), btn('취소', closeDocAsk, 'sx-btn-quiet', { 'data-act': 'doc-delete-no' })),
    onClose: closeDocAsk,
    attrs: { 'data-doc-delete': ask.id },
  });
}

const DOC_PREVIEWS_KEPT = 8;
async function loadPreview(id) {
  state.docPreviewing = true;
  const got = await call('docs.preview', { id }).catch((e) => {
    if (errText(e) === 'file_missing') void loadDocs();
    return null;
  });
  state.docPreviewing = false;
  if (state.lock?.locked) return;
  if (got) {
    if (state.docPreview.size >= DOC_PREVIEWS_KEPT) state.docPreview.delete(state.docPreview.keys().next().value);
    state.docPreview.set(id, previewPane(id, got));
  } else state.docPreviewFailed = id;
  if (state.view === 'docs') render();
}

const previewPane = (id, { pages, total, password }) =>
  pages.length
    ? h(
        'div',
        { class: 'doc-pv', 'data-doc-preview': id },
        h('button', { type: 'button', class: 'doc-pv-pages', 'aria-label': '열기', 'data-act': 'doc-preview-open', onclick: () => act.openDoc(id) }, ...pages.map((src) => h('img', { src, alt: '' }))),
        total > pages.length ? btn(`전체 ${total}쪽 열기`, () => act.openDoc(id), '', { 'data-act': 'doc-preview-more' }) : null,
      )
    : noPreview(id, password ? '암호가 걸린 파일이에요' : '미리보기가 없는 파일이에요');

const noPreview = (id, text) => h('div', { class: 'doc-pv-none', 'data-doc-preview': id }, icon('doc'), text);

function docPreview(d) {
  if (!canOpen(d)) return null;
  const pane = state.docPreview.get(d.id);
  if (pane) return pane;
  if (state.docPreviewFailed === d.id) return noPreview(d.id, '미리보기를 불러오지 못했어요');
  if (!state.docPreviewing && !state.lock?.locked) void loadPreview(d.id);
  return h('div', { class: 'doc-pv-wait', 'data-doc-preview-wait': d.id });
}

/** 고칠 수 있는 장인가(chat-core amendable과 같은 뜻): 취소분, 금액만 바꾼 장, 이미 취소하거나 고친 장은 아니다. */
const fixable = (x) => !!x?.approvalNo && x.total > 0 && x.amend !== '취소됨' && x.amend !== '고침' && !x.nothingLeft && (!x.amendOf || (state.issued ?? []).some((o) => o.approvalNo === x.amendOf && o.amend === '고침'));
async function amendOpen(approvalNo) {
  try {
    const run = await call('amend.open', { approvalNo });
    if (state.view !== 'chat') go('chat');
    putRun(run);
  } catch (e) {
    toast(human(e, AMEND_ERR));
  }
}

function docDetail(e) {
  const d = e.doc;
  const x = e.issued;
  const again = () => getDoc(d?.docName ?? e.name);
  const rf = e.kind === 'cert' ? refreshOf(d) : null;
  const files = canOpen(d) ? fileBtns(() => act.openDoc(d.id), () => act.revealDoc(d.id), 'doc-') : [];
  const rows =
    e.kind === 'tax'
      ? [
          ['작성일', mdKo(e.on)],
          ['승인번호', approvalText(x?.approvalNo), { long: true }],
          ['받는 이메일', x?.mail ? DONE_MAIL_TEXT[x.mail] : null, {}],
        ]
      : [
          ['발급일', d.issuedOn ? `${mdKo(d.issuedOn)}${d.issuedAt ? ` ${hmText(d.issuedAt)}` : ''}` : null],
          ['올린 날', e.kind === 'mine' && d.addedOn ? mdKo(d.addedOn) : null],
          ['상호', d.vault?.subjectName ?? null],
          ['사업자번호', d.vault?.subjectBizNo ? fmtBiz(d.vault.subjectBizNo) : null, { mono: true }],
          ['용도', d.purpose || null],
          d.profile === 'personal' ? ['명의', '개인'] : null,
          e.kind === 'cert' && refreshOf(d) ? ['새로 발급', refreshValue(refreshOf(d))] : null,
        ];
  let acts;
  if (e.kind === 'tax' && x?.kind === 'unsure') acts = [btn(state.docChecking ? '확인하는 중' : '지금 확인', () => void checkUnsure(x), 'sx-btn-primary', { 'data-act': 'doc-check', disabled: state.docChecking ? true : null })];
  else if (e.kind === 'tax') acts = [...files, fixable(x) ? btn('고치기', () => void amendOpen(x.approvalNo), '', { 'data-act': 'doc-amend' }) : null];
  else if (e.kind === 'cert' && (longAgo(e) || refreshLate(rf) || !canOpen(d))) acts = [btn('다시 발급', again, 'sx-btn-primary', { 'data-act': 'doc-again' }), ...files.map((b) => (b.classList.remove('sx-btn-primary'), b))];
  else if (e.kind === 'cert') acts = [...files, btn('다시 발급', again, '', { 'data-act': 'doc-again' })];
  else acts = files;
  if (d?.vault) acts.push(btn('수정', () => ((state.docEdit = d.id), render()), 'sx-btn-quiet', { 'data-act': 'doc-edit' }));
  if (canDelete(e)) acts.push(deleteBtn(e));
  const st = docStatus(e);
  const head = detailHead(e.name, x?.total != null ? bigWon(x.total) : null, st.text ? (st.warn ? [st.text, 'attention'] : st.text) : null);
  return h(
    'section',
    { class: 'pg-detail', 'data-panel-doc': d?.id ?? null, 'data-issued-card': x?.runId ?? null, 'aria-label': e.name },
    head,
    d?.vault && (d.vault.needsUser || state.docEdit === d.id) ? docReview(d) : [h('div', { class: 'sx-actions' }, ...acts.filter(Boolean)), rf?.on && rf.failure ? note(rf.failure.split(/(?<=[.요])\s/)[0], true) : null, d?.vault?.subjectMismatch ? note(SUBJECT_MISMATCH_TEXT) : null, kv(rows.filter((r) => r && r[1])), e.kind === 'cert' ? docHistory(rf) : null, x?.kind === 'unsure' && x.note ? h('p', { class: 'pg-none' }, x.note) : null, d?.noFile ? h('p', { class: 'pg-none', 'data-doc-nofile': '' }, e.kind === 'tax' ? NO_FILE_TEXT : CERT_NO_FILE_TEXT) : null],
    docPreview(d),
  );
}


function docsView() {
  const tab = state.docFilter;
  const q = state.docQ.trim().toLowerCase();
  const all = docEntries();
  const count = (k) => (k === 'all' ? all.length : all.filter((e) => e.kind === k).length);
  const list = findIn(all.filter((e) => tab === 'all' || e.kind === tab), q, (e) => [e.name, e.issuer, e.issued?.approvalNo]);
  const sort = state.docSort;
  const byOn = (a, b) => (b.on ?? '').localeCompare(a.on ?? '');
  if (sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  else list.sort((a, b) => (tab === 'all' ? DOC_GROUP[docGroup(a)][1] - DOC_GROUP[docGroup(b)][1] : 0) || byOn(a, b));
  const head = (e) => (sort !== 'recent' ? null : tab === 'all' ? DOC_GROUP[docGroup(e)][0] : e.on ? `${e.on.slice(0, 4) === state.today.slice(0, 4) ? '' : `${e.on.slice(0, 4)}년 `}${Number(e.on.slice(5, 7))}월` : '날짜 모름');
  const sel = list.find((e) => e.key === state.docSel || e.doc?.id === state.docSel) ?? list[0] ?? null;
  let prev = null;
  const rows = [];
  for (const e of list) {
    const g = head(e);
    if (g && g !== prev) rows.push(listGroup(g, !rows.length));
    prev = g;
    rows.push(docRow(e, e === sel));
  }
  const pop = state.pop;
  const getMenu = h(
    'div',
    { class: 'ls-pop', 'data-pop': 'doc-get' },
    h('button', { type: 'button', class: 'sx-btn sx-btn-primary', 'aria-haspopup': 'menu', 'aria-expanded': String(pop === 'doc-get'), 'data-act': 'doc-get', onclick: () => togglePop('doc-get') }, '서류 발급', icon('chevron')),
    pop === 'doc-get'
      ? h('div', { class: 'menu', role: 'menu', 'aria-label': '서류 발급' }, ...DOC_GETS.map((n) => h('button', { type: 'button', role: 'menuitem', class: 'menu-item', 'data-doc-get': n, onclick: () => (togglePop(null), getDoc(n)) }, n)), h('button', { type: 'button', role: 'menuitem', class: 'menu-item', onclick: () => (togglePop(null), go('chat')) }, '다른 서류는 대화로'))
      : null,
  );
  const importBtn = btn(state.docBusy ? '올리는 중…' : '서류 업로드', () => importDoc({ pick: true }), '', { 'data-act': 'doc-import', disabled: state.docBusy });
  const activityBtn = btn('활동 기록', () => go('activity'), 'sx-btn-quiet', { 'data-act': 'go-activity' });
  return h(
    'section',
    { class: 'rail-screen pg-screen', 'data-view': 'docs' },
    h(
      'div',
      { class: 'pg-col' },
      all.length
        ? [
            pageHead('문서함', getMenu, importBtn, activityBtn),
            h(
              'div',
              { class: 'pg-split' },
              h(
                'div',
                { class: 'pg-list' },
                chipRow(DOC_TABS.map(([k, label]) => [k, label, count(k)]), tab, (k) => ((state.docFilter = k), render()), '서류 종류'),
                h('div', { class: 'ls-tools' }, findBox({ value: state.docQ, placeholder: '서류 이름, 거래처', label: '서류 찾기', field: 'doc-find', onInput: (v) => ((state.docQ = v), renderFind('doc-find')) }), sortMenu({ name: 'doc-sort', value: sort, options: DOC_SORTS, open: pop === 'doc-sort', onToggle: () => togglePop('doc-sort'), onPick: (k) => ((state.docSort = k), togglePop(null)) })),
                list.length ? h('div', { class: 'pg-rows', role: 'list' }, ...rows) : h('p', { class: 'pg-none' }, q ? `'${state.docQ.trim()}' 서류가 없어요.` : '이 종류의 서류가 없어요.'),
              ),
              sel ? docDetail(sel) : h('section', { class: 'pg-detail' }),
            ),
          ]
        : (loadState('docs', '서류 목록', () => void loadDocs()) ?? emptyState('아직 서류가 없어요', null, h('div', { class: 'sx-actions' }, getMenu, importBtn, activityBtn))),
    ),
  );
}

const thisMonth = () => state.today.slice(0, 7);
const CP_SORTS = [
  ['recent', '최근 발급순'],
  ['az', '가나다순'],
  ['added', '추가된 순'],
  ['big', '올해 발급 많은 순'],
];

const CP_PAGE = 50;
const CP_AHEAD = 10;

/** 거래처 줄을 CP_PAGE곳씩 그린다. 끝에서 CP_AHEAD번째 줄이 보이면 다음 줄을 이어 붙인다(다시 그리지 않아 스크롤과 글 칸이 그대로다) */
function growingRows(box, rowsAt, total, shown) {
  const watch = new IntersectionObserver((seen) => {
    if (!seen.some((e) => e.isIntersecting)) return;
    watch.disconnect();
    const from = shown.n;
    shown.n = Math.min(total, from + CP_PAGE);
    box.append(...rowsAt(from, shown.n));
    follow();
  });
  const follow = () => {
    if (shown.n < total) watch.observe(box.children[Math.max(0, box.children.length - CP_AHEAD)]);
  };
  box.append(...rowsAt(0, shown.n));
  follow();
  return box;
}

function cpsView() {
  const month = thisMonth();
  const q = state.cpQ;
  const closed = (c) => /0[23]$/.test(c.status ?? '');
  const yearTotal = (c) => state.cpSales.get(c.id)?.yearTotal ?? 0;
  const due = owedByCp(state.cpUnpaid ?? []);
  const late = (c) => !!due.get(c.id)?.late;
  const chip = state.cpChip;
  const sort = state.cpSort;
  const CHIP_TEST = { all: () => true, month: (c) => !!c.lastIssuedOn?.startsWith(month), late, closed };
  const list = findCps(state.cps, q).filter(CHIP_TEST[chip]);
  if (sort === 'az') list.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  else if (sort === 'added') list.sort((a, b) => b.addedSeq - a.addedSeq);
  else if (sort === 'big') list.sort((a, b) => yearTotal(b) - yearTotal(a) || a.name.localeCompare(b.name, 'ko'));
  else list.sort((a, b) => (b.lastIssuedOn ?? '').localeCompare(a.lastIssuedOn ?? '') || a.name.localeCompare(b.name, 'ko'));
  const sel = list.find((c) => c.id === state.cpSel) ?? list[0] ?? null;
  const count = (k) => state.cps.filter(CHIP_TEST[k]).length;
  const found = chip !== 'all' || !!q.trim();
  const key = `${chip}|${sort}|${q}`;
  if (state.cpShown.key !== key) state.cpShown = { key, n: CP_PAGE };
  const shown = state.cpShown;
  shown.n = Math.min(list.length, Math.max(shown.n, CP_PAGE, list.indexOf(sel) + 1));
  const rowsAt = (from, to) => list.slice(from, to).flatMap((c, k) => {
    const i = from + k;
    const g = sort === 'az' ? firstSound(c.name) : null;
    const head = g && (!i || g !== firstSound(list[i - 1].name)) ? [listGroup(g, !i && !found)] : [];
    const [st, stCls] = cpState(c.status);
    const end = sort === 'big' ? bigWon(yearTotal(c)) || '0원' : c.lastIssuedOn ? mdKo(c.lastIssuedOn) : '발급 전';
    return [
      ...head,
      listRow({
        name: c.name,
        sub: [fmtBiz(c.bizNo), stCls ? [st, 'attention'] : late(c) ? ['기한 지남', 'late'] : null],
        end,
        on: c === sel,
        onclick: () => ((state.cpSel = c.id), (state.cpInv = null), render()),
        attrs: { role: 'listitem', 'data-cp-row': c.id },
      }),
    ];
  });
  const add = (name) => openPanel({ kind: 'cp-edit', id: null, name });
  const typed = q.trim();
  const chips = [['all', '전체'], ['month', '이번 달 발급한 곳'], ['late', '기한 지남'], ['closed', '휴폐업', 'is-attention']]
    .map(([k, label, cls]) => [k, label, count(k), cls])
    .filter(([k, , n]) => k === 'all' || k === 'month' || n > 0 || k === chip);
  return h(
    'section',
    { class: 'rail-screen pg-screen', 'data-view': 'cps' },
    h(
      'div',
      { class: 'pg-col' },
      state.onb?.step === 'counterparties'
        ? h('div', { class: 'sx-note', 'data-onb-band': 'cps' }, h('div', {}, '거래처를 다 넣으면 대화로 돌아가 [다 했어요]를 눌러 주세요.'), btn('대화로 돌아가기', () => go('chat'), 'sx-btn-primary', { 'data-act': 'onb-back' }))
        : null,
      state.cps.length
        ? [
            pageHead('거래처', btn('홈택스에서 가져오기', () => reopenSetup('customers'), 'sx-btn-quiet', { 'data-act': 'cp-import' }), btn('거래처 추가', () => add(''), 'sx-btn-primary', { 'data-act': 'cp-add' })),
            h(
              'div',
              { class: 'pg-split' },
              h(
                'div',
                { class: 'pg-list' },
                chipRow(chips, chip, (k) => ((state.cpChip = k), render()), '거래처 거르기'),
                h('div', { class: 'ls-tools' }, findBox({ value: q, placeholder: '상호, 사업자번호, 대표자, 전화번호', label: '거래처 찾기', field: 'cp-find', onInput: (v) => ((state.cpQ = v), renderFind('cp-find')) }), sortMenu({ name: 'cp-sort', value: sort, options: CP_SORTS, open: state.pop === 'cp-sort', onToggle: () => togglePop('cp-sort'), onPick: (k) => ((state.cpSort = k), togglePop(null)) })),
                list.length
                  ? growingRows(h('div', { class: 'pg-rows', role: 'list' }, found ? listGroup('찾은 거래처', true) : null), rowsAt, list.length, shown)
                  : typed
                    ? h('div', { class: 'ls-none' }, h('p', {}, icon('search'), `'${typed}' 거래처가 없어요.`), btn(`'${typed}' 추가`, () => add(/^\d[\d-]*$/.test(typed) ? '' : typed), 'sx-btn-primary', { 'data-act': 'cp-add-typed' }))
                    : h('p', { class: 'pg-none' }, '이 조건의 거래처가 없어요.'),
              ),
              sel ? cpCard(sel, due.get(sel.id)) : h('section', { class: 'pg-detail' }),
            ),
          ]
        : (loadState('cps', '거래처 목록', () => void loadCps()) ?? emptyState('아직 거래처가 없어요.', null, h('div', { class: 'sx-actions' }, btn('홈택스에서 가져오기', () => reopenSetup('customers'), 'sx-btn-primary', { 'data-act': 'cp-import' }), btn('거래처 추가', () => add(''), '', { 'data-act': 'cp-add' })))),
    ),
  );
}

const CP_INV_FIRST = 3;

function cpCard(c, due) {
  const sales = state.cpSales.get(c.id) ?? { yearCount: 0, yearTotal: 0, recent: [] };
  const [st, stCls] = cpState(c.status);
  const runOf = (x) => (x.runId ? (state.issued ?? []).find((i) => i.runId === x.runId) : null);
  const docOf = (x) => (x.runId ? (runOf(x)?.documentId ?? state.docs.find((d) => d.runId === x.runId)?.id ?? null) : null);
  const invRow = (x) => {
    const open = state.cpInv === x.id;
    return [
      listRow({ name: x.item ?? mdKo(x.day), sub: x.item ? [mdKo(x.day)] : [], end: x.total != null ? bigWon(x.total) : '', on: open, onclick: () => ((state.cpInv = open ? null : x.id), render()), attrs: { 'aria-expanded': String(open), 'data-cp-issued': x.id } }),
      open
        ? h(
            'div',
            { class: 'pg-line-more' },
            kv([
              ['공급가액', x.supply != null ? bigWon(x.supply) : null],
              ['부가세', x.tax != null ? bigWon(x.tax) : null],
              ['승인번호', approvalText(x.approvalNo), { long: true }],
              ['받는 이메일', runOf(x)?.mail ? DONE_MAIL_TEXT[runOf(x).mail] : null],
            ]),
            docOf(x) ? btn('열기', () => act.openDoc(docOf(x)), 'sx-btn-text', { 'data-act': 'cp-issued-open' }) : null,
          )
        : null,
    ];
  };
  return h(
    'section',
    { class: 'pg-detail cp-detail', 'data-panel-cp': c.id, 'aria-label': c.name },
    detailHead(c.name, null, stCls ? [st, 'attention'] : null),
    h('div', { class: 'sx-actions' }, btn('세금계산서 발급', () => sendPrompt(`${c.name}에 세금계산서`, c.id), 'sx-btn-primary'), btn('수정', () => openPanel({ kind: 'cp-edit', id: c.id }), 'sx-btn-quiet', { 'data-act': 'cp-edit' }), btn('삭제', () => ((state.cpAsk = c), render()), 'sx-btn-quiet', { 'data-act': 'cp-delete' })),
    kv([
      ['사업자번호', h('button', { type: 'button', class: 'pg-val-btn', title: '눌러서 복사', onclick: () => act.copy(fmtBiz(c.bizNo)) }, fmtBiz(c.bizNo))],
      ['대표자', c.rep],
      ['전화번호', c.phone],
      ['받는 이메일', c.email],
      ['품목', c.item],
      ['비고', c.remark],
      sales.yearCount ? ['올해 발급', bigWon(sales.yearTotal)] : null,
      due?.left ? ['받을 돈', h('button', { type: 'button', class: 'pg-val-btn', title: '받을 돈에서 보기', 'data-act': 'cp-due-open', 'data-cp-due': '', onclick: () => (bankUi.show({ cp: c.id }), go('bank')) }, bigWon(due.left)), { state: due.late ? 'late' : null }] : null,
    ].filter((r) => r && r[1])),
    cpGroup(
      '발급한 세금계산서',
      null,
      { class: 'cp-group-body pg-lines', role: 'list', 'aria-label': '발급한 세금계산서' },
      ...(sales.recent.length ? (state.cpInvAll === c.id ? sales.recent : sales.recent.slice(0, CP_INV_FIRST)).flatMap(invRow) : [h('p', { class: 'pg-none' }, '아직 발급한 계산서가 없어요')]),
      state.cpInvAll !== c.id && sales.recent.length > CP_INV_FIRST ? btn(`${sales.recent.length - CP_INV_FIRST}장 더 보기`, () => ((state.cpInvAll = c.id), render()), 'sx-btn-text', { 'data-act': 'cp-issued-more' }) : null,
    ),
    state.profile === 'business' ? bankUi.cpSection(c) : null,
  );
}

const CP_ERR = { bad_item_name: '품목 이름을 확인해 주세요', too_many_items: '품목은 20개까지 넣을 수 있어요', invalid_biz_no: '사업자번호가 맞지 않아요(10자리, 검증 숫자)', duplicate_biz_no: '이미 있는 거래처 번호예요', own_biz_no: '내 사업자번호예요. 거래처 번호를 넣어 주세요', name_required: '상호를 넣어 주세요', invalid_email: '이메일 형식이 아니에요', unsupported: '이 모드에서는 바꿀 수 없어요', busy: '등록증을 읽는 중이에요', remark_too_long: '비고가 너무 길어요' };
const CP_ERR_FIELD = { invalid_biz_no: 'bizNo', duplicate_biz_no: 'bizNo', own_biz_no: 'bizNo', name_required: 'name', invalid_email: 'email', bad_item_name: 'item', too_many_items: 'item', remark_too_long: 'remark' };

async function showCp(id) {
  state.cpChip = 'all';
  state.cpQ = '';
  if (state.view !== 'cps') await go('cps');
  openPanel({ kind: 'cp', id });
}

function cpEditPanel(c, add = null) {
  const inputs = {
    name: textInput({ name: 'name', value: c?.name ?? add?.name, max: LIMITS.name, required: '상호를 넣어 주세요.', compact: true }),
    bizNo: bizNoInput({ name: 'bizNo', value: c?.bizNo, required: !c, disabled: !!c, compact: true }),
    rep: textInput({ name: 'rep', value: c?.rep, max: LIMITS.rep, compact: true }),
    phone: textInput({ name: 'phone', value: c?.phone, max: LIMITS.phone, type: 'tel', inputmode: 'tel', placeholder: '예: 02-123-4567', compact: true }),
    email: emailInput({ name: 'email', value: c?.email, compact: true }),
    item: textInput({ name: 'item', value: c?.item, max: LIMITS.item, placeholder: '예: 컨설팅 용역', compact: true }),
    remark: textInput({ name: 'remark', value: c?.remark, max: LIMITS.remark, placeholder: '예: 입금 국민 123-45-6789 홍길동', compact: true }),
  };
  const cancel = () => openPanel(c ? { kind: 'cp', id: c.id } : null);
  let saving = false;
  let reading = false;
  let certHold = null;
  const msg = h('p', { class: 'form-msg', role: 'status', 'data-cp-msg': '', hidden: true });
  const say = (text, bad) => {
    msg.textContent = text;
    msg.className = `form-msg${bad ? ' is-bad' : ''}`;
    msg.dataset.cpMsg = bad ? 'bad' : 'ok';
    msg.hidden = false;
  };
  const fillFromCert = async () => {
    if (reading) return;
    reading = true;
    try {
      const r = await call('counterparty.readCert', {});
      if (!r.found) {
        if (r.reason === 'unreadable') say('등록증을 읽지 못했어요. 번호로 입력해 주세요', true);
        return;
      }
      if (r.name) form.elements.name.value = r.name;
      if (r.bizNo) form.elements.bizNo.value = fmtBiz(r.bizNo);
      if (r.rep) form.elements.rep.value = r.rep;
      certHold = r.hold ?? null;
      const itemIn = form.elements.namedItem('item');
      const itemFilled = !!r.item && !!itemIn && !String(itemIn.value).trim();
      if (itemFilled) itemIn.value = r.item;
      for (const i of Object.values(inputs)) fieldError(i, null);
      say(!r.bizNo ? '등록증에서 읽었어요. 사업자번호는 읽지 못했으니 직접 넣어 주세요' : itemFilled ? '등록증에서 읽었어요. 품목은 등록증의 종목으로 채웠어요. 발급할 품목과 다르면 고친 뒤 추가해 주세요' : '등록증에서 읽었어요. 맞는지 보고 추가해 주세요', !r.bizNo);
    } catch (err) {
      say(human(err, CP_ERR), true);
    } finally {
      reading = false;
    }
  };
  const form = h(
    'form',
    {
      class: 'cp-form',
      novalidate: true,
      oninput: () => (msg.hidden = true),
      onkeydown: keys(() => form.requestSubmit(), cancel),
      onsubmit: async (e) => {
        e.preventDefault();
        if (saving || !checkFields(form)) return;
        saving = true;
        const f = new FormData(form);
        const no = f.get('bizNo');
        const now = c && state.cps.find((x) => x.id === c.id);
        for (const k of ['name', 'rep', 'phone', 'email', 'item', 'remark']) if (now && f.get(k) === (c[k] ?? '')) f.set(k, now[k] ?? '');
        try {
          const r = await call('counterparty.save', { id: c?.id ?? null, name: f.get('name'), bizNo: no === null ? null : bizDigits(no), rep: f.get('rep'), phone: f.get('phone'), email: f.get('email'), item: f.get('item'), remark: f.get('remark'), certHold });
          state.cps = r.counterparties;
          const savedName = String(f.get('name') ?? '').trim();
          if (!c && add?.ask) {
            await go('chat');
            toast('거래처를 추가했어요', 'done');
            sendPrompt(state.cps.find((x) => x.id === r.id)?.name ?? savedName, r.id);
            return;
          }
          render();
          openPanel({ kind: 'cp', id: r.id });
          toast(c ? '저장했어요' : '거래처를 추가했어요', 'done');
        } catch (err) {
          const same = errText(err) === 'duplicate_biz_no' ? state.cps.find((x) => x.bizNo === bizDigits(no)) : null;
          const at = inputs[CP_ERR_FIELD[errText(err)]];
          if (same) {
            fieldError(at, `${josa(same.name, '으로')} 이미 있는 번호예요`);
            msg.replaceChildren(btn(`${same.name} 보기`, () => showCp(same.id), 'sx-btn-text', { 'data-act': 'cp-dup-open' }));
            msg.className = 'form-msg';
            msg.hidden = false;
          } else if (at && !at.disabled) fieldError(at, human(err, CP_ERR));
          else say(human(err, CP_ERR), true);
        } finally {
          saving = false;
        }
      },
    },
    c ? null : h('div', { class: 'cp-cert-row' }, btn('등록증으로 채우기', fillFromCert, '', { 'data-act': 'cp-cert' })),
    field({ label: '상호', input: inputs.name }),
    field({ label: '사업자번호', input: inputs.bizNo }),
    field({ label: '대표자', input: inputs.rep }),
    field({ label: '전화번호', input: inputs.phone }),
    field({ label: '받는 이메일', input: inputs.email }),
    field({ label: '품목', input: inputs.item }),
    field({ label: '비고', input: inputs.remark }),
    msg,
    h('div', { class: 'sx-actions' }, h('button', { type: 'submit', class: 'sx-btn sx-btn-primary', 'data-act': 'cp-save' }, c ? '저장' : '추가'), btn('취소', cancel, 'sx-btn-quiet')),
  );
  return h('div', { class: 'panel-in', 'data-panel-cp-edit': c?.id ?? 'new' }, panelHead(c ? `${c.name} 수정` : '거래처 추가'), form);
}

function savedProfile(r) {
  state.boot.profiles = r.profiles;
  state.boot.profileEdits = r.edits;
  renderTitlebar();
  renderToday();
}

function bizCard() {
  const b = state.boot.profiles.business;
  return bizProfileCard({
    b,
    edit: state.bizEdit,
    call,
    toast,
    rerender: render,
    onEdit: () => {
      state.bizEdit = bizEditStart(b);
      render();
    },
    onCancel: () => {
      state.bizEdit = null;
      render();
    },
    onSaved: (r) => {
      state.boot.profiles = r.profiles;
      state.boot.profileEdits = r.edits;
      state.bizEdit = null;
      render();
      renderTitlebar();
      renderToday();
      toast(r.changed.length ? '저장했어요' : '바뀐 것이 없어요', r.changed.length ? 'done' : 'note');
    },
  });
}

function bizBody() {
  const col = bizView().querySelector('.rs-col');
  col.classList.add('set-body');
  return col;
}

function bizView() {
  const p = state.boot.profiles;
  const personal = p.personal && !p.personal.placeholder ? p.personal : null;
  return h(
    'section',
    { class: 'rail-screen', 'data-view': 'biz' },
    h(
      'div',
      { class: 'rs-col' },
      bizCard(),
      state.bizEdit ? null : setList({ 'data-biz-bank': '' }, setLink('사업자 계좌', () => openScreen('bank'), { 'data-act': 'biz-accounts' })),
      personal
        ? h(
            'article',
            { class: 'sx-card', 'data-personal-card': '' },
            h('div', { class: 'sx-card-hd' }, h('div', { class: 'sx-card-title' }, `개인 ${personal.name}`)),
            kv(
              [
                ['이름', personal.name],
                ['이메일', personal.email],
                ['로그인', personal.auth],
              ],
              true,
            ),
          )
        : null,
    ),
  );
}

const PAST = {
  issued: { status: 'done', result: '발급 완료', hometax: '전자세금계산서 1건 발급' },
  unsure: { status: 'attention', result: '확인 필요', hometax: '발급됐는지 확인하지 못함' },
  not_issued: { status: 'stopped', result: '발급 안 함', hometax: '발급하지 않음' },
  stopped_before_gate: { status: 'stopped', result: '승인 전에 멈춤', hometax: '발급하지 않음(승인 전에 앱이 꺼짐)' },
};
/** 지난 증명서 실행은 세금계산서 판정에 신청함 하나를 더한다(신청은 나갔고 이 실행에 달린 서류는 없다) */
const PAST_DOC = { ...PAST, applied: { status: 'done', result: '신청함' } };

function activityRows() {
  const today = state.today;
  const rows = [];
  for (const r of [...state.runs.values()].reverse()) {
    if (r.status === 'draft') continue;
    rows.push({ id: r.id, run: r, day: today, hm: r.result?.doneAt ?? r.createdAt, what: runTitle(r), portal: portalOf(r), status: r.status, result: r.status === 'done' ? '발급 완료' : CHIP[r.status][0] });
  }
  for (const g of [...state.g24.values()].reverse()) {
    const result = { guide: '내 차례', pick: '내 차례', saved: '문서함에 넣음', stopped: '그만둠' }[g.stage];
    rows.push({ id: g.id, g24: g, day: g.today ?? today, hm: g.startedAt, what: g.doc, portal: '정부24', personal: true, status: { guide: 'turn', pick: 'turn', saved: 'done', stopped: 'stopped' }[g.stage], result });
  }
  const LABEL = { name: '상호', bizNo: '사업자번호', rep: '대표자', bizType: '업태', bizItem: '종목', address: '주소', email: '이메일' };
  for (const [i, e] of [...(state.boot.profileEdits ?? []).entries()].reverse()) {
    const d = new Date(e.at);
    rows.push({ id: `edit-${i}`, edit: e, day: kstDay(d.getTime()), hm: d.toTimeString().slice(0, 5), what: `내 사업장 ${e.fields.map((f) => LABEL[f] ?? f).join(', ')} 고침`, portal: null, status: 'done', result: '저장함' });
  }
  for (const p of state.boot.past ?? []) {
    if (state.runs.has(p.runId)) continue;
    rows.push({ id: `past-${p.runId}`, past: p, day: p.day, hm: p.time, what: [p.who, p.amendOf ? '수정세금계산서' : '세금계산서'].filter(Boolean).join(' '), portal: '홈택스', status: PAST[p.kind].status, result: p.amend ?? PAST[p.kind].result });
  }
  for (const p of state.boot.pastDocs ?? []) {
    if (state.runs.has(p.runId)) continue;
    rows.push({ id: `past-${p.runId}`, pastDoc: p, day: p.day, hm: p.time, what: p.name, portal: portalOf({ cert: p }), status: PAST_DOC[p.kind].status, result: PAST_DOC[p.kind].result });
  }
  return rows.sort((a, b) => `${b.day ?? ''} ${b.hm ?? ''}`.localeCompare(`${a.day ?? ''} ${a.hm ?? ''}`));
}

const actClock = (r) => (r.hm && r.day ? clockText(`${r.day}T${r.hm}`) : null);

function activityView() {
  const rows = activityRows();
  const sel = rows.find((r) => r.id === state.actSel) ?? rows[0] ?? null;
  const list = [];
  let prev;
  for (const r of rows) {
    if (r.day !== prev) list.push(listGroup(r.day ? mdKo(r.day) : '날짜 모름', !list.length));
    prev = r.day;
    list.push(
      listRow({
        name: r.what,
        sub: [[r.portal, actClock(r)].filter(Boolean).join(', ') || null],
        end: [r.result, r.status === 'attention' ? 'attention' : 'quiet'],
        on: r === sel,
        onclick: () => ((state.actSel = r.id), render()),
        attrs: { role: 'listitem', 'data-act-row': r.id },
      }),
    );
  }
  return h(
    'section',
    { class: 'rail-screen pg-screen', 'data-view': 'activity' },
    h(
      'div',
      { class: 'pg-col' },
      pageBack('문서함', () => go('docs'), '활동 기록'),
      rows.length ? h('div', { class: 'pg-split' }, h('div', { class: 'pg-list' }, h('div', { class: 'pg-rows', role: 'list', 'aria-label': '활동 기록' }, ...list)), activityDetail(sel)) : emptyState('아직 기록이 없어요'),
    ),
  );
}

/** 활동 기록에는 카드의 [다시 ...] 단추도, 카드 아래 홈택스 안내도 없다 */
const factsOf = (note) => note?.split(/(?<=\.)\s+/).filter((s) => !/\[다시 |아래 홈택스 안내/.test(s)).join(' ');

function activityDetail(row) {
  const r = row.run;
  const when = [row.day ? mdKo(row.day) : null, actClock(row)].filter(Boolean).join(' ');
  const issued = row.result === '발급 완료';
  const kept = row.past ?? row.pastDoc;
  const where = r?.result
    ? whereRows(r).filter((x) => x && x[0] !== '홈택스')
    : row.g24
      ? [['보관', row.g24.stage === 'saved' ? '이 PC 문서함' : '넣지 않음'], modelRow(row.g24.sent), serverRow(row.g24.sent)]
      : kept
        ? [kept.documentId ? ['보관', '이 PC 문서함'] : null]
        : r
          ? [modelRow(r.sent), serverRow(r.sent)]
          : [];
  return h(
    'section',
    { class: 'pg-detail', 'data-panel-act': row.id, 'aria-label': row.what },
    detailHead(row.what, null, row.status === 'attention' ? [row.result, 'attention'] : row.result),
    kept?.kind === 'issued' ? (kept.documentId ? h('div', { class: 'sx-actions' }, btn('PDF 열기', () => act.openDoc(kept.documentId), '', { 'data-act': 'past-pdf' })) : h('p', { class: 'pg-none' }, NO_FILE_TEXT)) : null,
    kv(
      [
        [issued ? '발급한 때' : '시각', when || '모름'],
        row.personal ? ['명의', `개인 ${state.boot.profiles.personal?.name ?? ''}`.trim()] : null,
        r?.result ? ['승인번호', approvalText(r.result.approvalNo), { long: true }] : row.past?.approvalNo ? ['승인번호', approvalText(row.past.approvalNo), { long: true, copy: () => act.copy(row.past.approvalNo) }] : null,
        row.past?.total != null ? ['합계', `${num(row.past.total)}원`] : null,
        row.past?.amend ? ['수정', row.past.amend] : null,
        ...where,
      ].filter((x) => x && x[1]),
    ),
    noteGroup([r?.stoppedNote, kept?.note].map(factsOf), r?.status === 'attention' || kept?.kind === 'unsure'),
    r && !['done', 'stopped', 'discarded'].includes(r.status) ? steps(runSteps(r)) : null,
  );
}

const SETTINGS_NAV = [
  [
    ['biz', '내 사업장'],
    ['auth', '발급'],
  ],
  [
    ['account', '계정'],
    ['devices', '기기'],
  ],
  [
    ['notify', '알림'],
    ['general', '일반'],
  ],
];
const feedback = createFeedback({ call, toast, rerender: () => renderModal() });
const billing = createBilling({ call, rerender: () => render(), errText: (e) => errText(e), relogin, subscribed: () => void loadDeletion() });
const devices = createDevices({
  call,
  toast,
  rerender: () => state.view === 'settings' && (state.setTab === 'devices' || state.setTab === 'account') && render(),
  errText: (e) => errText(e),
  signedIn: () => state.account?.step === 'signed_in',
  onAccount: (v) => {
    setAccount(v);
    state.login = null;
    render();
  },
  relogin,
  pairable,
  openPair: () => PAIR_ACT.open(),
  pairRow: () => (pairable() ? pairRow() : null),
  signOut,
});
const BANK_TYPING_MS = 900;
async function bankConnect() {
  if (state.sending) return toast('지금 답하는 중이에요. 끝나면 다시 눌러 주세요.');
  state.sending = true;
  const dots = typingDots();
  const was = { clock: { ...clock }, lastMe: state.lastMe };
  let me = null;
  try {
    const [show] = await Promise.all([
      call('bankChat.start'),
      go('chat').then(() => {
        me = h('div', { class: 'sx-me' }, '은행 연결해줘');
        appendThread(me, true, true);
        state.lastMe = me;
        appendThread(dots);
        return new Promise((ok) => setTimeout(ok, BANK_TYPING_MS));
      }),
    ]);
    dots.remove();
    appendThread(h('div', { class: 'sx-app' }, h('p', {}, show.text)));
    bankChat.start(show);
  } catch {
    dots.remove();
    if (me) unsend(me, was);
    toast('앱이 바빠서 받지 못했어요. 잠시 뒤 다시 눌러 주세요.');
  } finally {
    state.sending = false;
  }
}
async function bankReconnect(a) {
  await go('chat');
  appendThread(h('div', { class: 'sx-me' }, `${a.bank} 다시 연결해줘`), true, true);
  bankChat.reconnect(a);
}
const certSheet = createCertSheet({ call, errText, rerender: () => renderModal(), onStored: () => (state.certMemory = true) });
const bankChat = createBankChat({ call, say: (el) => appendThread(el), errText, openBank: () => void go('bank'), openFileAccount: () => (bankUi.addFileAccount(), void go('bank')), rerender: () => render() });

async function loadCertMemory() {
  try {
    state.certMemory = (await call('certMemory.status', {})).remembered === true;
  } catch {
    state.certMemory = false;
  }
  try {
    state.certName = await call('certName.status', {});
  } catch {
    state.certName = null;
  }
  if (state.view === 'settings') render();
}
function certMemorySaveRow() {
  const input = vaultSecret({ oninput: () => (state.certMemoryErr = null) });
  const save = h('button', { type: 'submit', class: 'sx-btn' }, '저장');
  const form = h('form', { class: 'cert-memory-form', autocomplete: 'off', novalidate: true, 'data-cert-memory-save': '' }, field({ label: '공동인증서 비밀번호', input, after: save, error: state.certMemoryErr }));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (save.disabled) return;
    save.disabled = input.disabled = true;
    state.certMemoryErr = null;
    try {
      state.certMemory = (await call('certMemory.save', {})).remembered === true;
      toast('인증서 비밀번호를 이 PC에 저장했어요', 'done');
    } catch (err) {
      state.certMemoryErr = errText(err) === 'empty' ? '공동인증서 비밀번호를 넣어 주세요.' : '저장하지 못했어요. 다시 넣어 주세요.';
    }
    render();
  });
  return h('div', { class: 'set-item', 'data-cert-memory': '' }, form);
}
async function forgetCertMemory() {
  try {
    state.certMemory = (await call('certMemory.forget', {})).remembered === true;
    toast('인증서 비밀번호를 지웠어요', 'done');
  } catch {
    toast('다시 해 주세요');
  }
  render();
}

async function clearCertName() {
  try {
    state.certName = await call('certName.clear', {});
    toast('쓰는 인증서를 지웠어요', 'done');
  } catch {
    toast('다시 해 주세요');
  }
  render();
}

function setTab(tab) {
  state.setTab = tab;
  render();
  if (tab === 'auth') void loadCertMemory();
  if (tab === 'general') void checkUpdate();
  if (tab === 'devices') void refreshAccount();
  if (tab === 'account') void Promise.all([refreshAccount(), billing.load()]);
}

const LOCK_ACT = {
  step: (step) => lockCall('lock.step', { step }),
  pin: () => lockCall('lock.pin'),
  pinCreate: () => lockCall('lock.pinCreate'),
  pass: () => passStart(),
  changeCancel: () => lockCall('lock.pinChangeCancel'),
};
async function lockCall(m, p = {}) {
  let ok = false;
  try {
    state.lock = await call(m, p);
    ok = true;
  } catch (e) {
    toast(human(e));
  }
  renderModal();
  return ok;
}
async function lockNow() {
  if ((await lockCall('lock.now')) && state.lock && !state.lock.locked) toast('PIN을 만든 뒤에 잠글 수 있어요');
}

/** 로그인이 풀려 답을 못 받은 마지막 말을, 다시 로그인하고 잠금까지 풀린 뒤 한 번 다시 보낸다. */
function resumeAsk() {
  const held = state.reask;
  if (!held || state.passBusy || state.sending || state.lock?.locked || signupStage() !== null) return;
  state.reask = null;
  chat.root?.querySelectorAll('[data-act=chat-relogin]').forEach((b) => b.closest('.sx-actions').remove());
  held.box.remove();
  held.again(held.box);
}

function setAccount(v) {
  const was = state.account?.step === 'signed_in';
  state.account = v;
  const now = v?.step === 'signed_in';
  if (was !== now) {
    devices.reset();
    billing.reset();
    if (now && state.view === 'settings' && state.setTab === 'account') void Promise.all([loadDeletion(), billing.load()]);
    resumeAsk();
  }
  if (state.view === 'settings' && state.setTab === 'devices') void devices.load();
}

async function refreshAccount() {
  try {
    setAccount(await call('account.view', {}));
  } catch {
    setAccount({ step: 'unavailable', error: null, phones: 0 });
  }
  render();
  if (state.account?.step === 'signed_in') await loadDeletion();
}

async function loadDeletion() {
  try {
    const r = await call('account.deletion', {});
    state.deletion = { deleteAfter: r.deleteAfter ?? null, confirm: false };
  } catch {
    state.deletion = null;
  }
  if (state.view === 'settings') render();
}
async function deletionAct(method) {
  try {
    const r = await call(method, {});
    state.deletion = { deleteAfter: r.deleteAfter ?? null, confirm: false };
    toast(r.deleteAfter ? '탈퇴를 요청했어요. 7일 안에 취소할 수 있어요.' : '탈퇴를 취소했어요.', 'done');
    void billing.load();
  } catch (err) {
    toast(accountErrText(errText(err)));
  }
  render();
}
const ymd = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`;
};
function deletionCard() {
  const d = state.deletion;
  if (state.account?.step !== 'signed_in' || !d) return null;
  const meta = (t) => h('p', { class: 'sx-meta' }, t);
  if (d.deleteAfter)
    return h(
      'div',
      { class: 'sx-card', 'data-account-delete': 'pending' },
      h('div', { class: 'sx-card-hd' }, h('div', { class: 'sx-card-title' }, '탈퇴 예정')),
      meta(`${ymd(d.deleteAfter)}에 계정 정보가 지워져요. 구독은 해지돼 다음 결제가 없어요. 그 전에는 취소할 수 있어요.`),
      h('div', { class: 'sx-actions' }, btn('탈퇴 취소', () => deletionAct('account.deleteCancel'), 'sx-btn-primary', { 'data-act': 'account-delete-cancel' })),
    );
  if (d.confirm)
    return h(
      'div',
      { class: 'sx-card', 'data-account-delete': 'confirm' },
      h('div', { class: 'sx-card-hd' }, h('div', { class: 'sx-card-title' }, '정말 탈퇴할까요?')),
      meta('구독은 바로 해지되고, 7일 뒤 계정이 지워져요. 그 전에는 취소할 수 있어요.'),
      meta('이 PC에 있는 사업장/거래처/발급 기록은 앱을 지우기 전까지 그대로 남아요.'),
      h('div', { class: 'sx-actions' }, btn('탈퇴하기', () => deletionAct('account.delete'), 'sx-btn-primary', { 'data-act': 'account-delete' }), btn('취소', () => ((state.deletion = { ...d, confirm: false }), render()), 'sx-btn-quiet', { 'data-act': 'account-delete-back' })),
    );
  return null;
}

async function relogin() {
  await signOut();
  if (state.account?.step !== 'signed_in' && !state.login) openLogin();
}

function openLogin() {
  state.login = { busy: false, error: null };
  render();
}

function signupStage() {
  if (state.account?.step !== 'signed_in') return 'pass';
  if (state.lock && !state.lock.pin) return 'pin';
  return null;
}

function loginGate() {
  if (!state.boot?.loginRequired) return false;
  if (state.onb?.step === 'terms' && !introDone()) return false;
  return signupStage() !== null;
}

async function passStart() {
  if (state.passBusy) return;
  state.passBusy = true;
  state.passError = null;
  renderModal();
  try {
    if (state.onb?.step === 'terms' && loginGate()) applyOnb(await call('onboarding.reply', { step: 'terms', choice: 'agree' }));
    const r = await call('account.pass', {});
    setAccount(r.account);
    state.lock = r.lock;
    if (r.result === 'wipe_ask') state.wipe = { at: 'warn', busy: false, error: null };
    else if (r.result === 'failed') state.passError = r.account?.error ?? 'account.pass_failed';
    else if (r.result === 'signed_in') state.login = null;
  } catch (err) {
    state.passError = errText(err);
  }
  state.passBusy = false;
  if (state.passError && state.lock?.locked) {
    toast(accountErrText(state.passError));
    state.passError = null;
  }
  render();
  resumeAsk();
}

const WIPE_ACT = {
  wipe: async () => {
    if (state.wipe?.busy) return;
    state.wipe = { at: 'working', busy: true, error: null };
    renderModal();
    try {
      await call('account.wipe', { confirm: true });
    } catch (err) {
      state.wipe = { at: 'warn', busy: false, error: errText(err) };
      renderModal();
    }
  },
  keep: async () => {
    state.wipe = null;
    renderModal();
    try {
      await call('account.wipe', { confirm: false });
    } catch (err) {
      toast(accountErrText(errText(err)));
    }
  },
};

async function signOut() {
  try {
    setAccount(await call('account.signOut', {}));
    state.login = null;
    render();
  } catch (err) {
    toast(accountErrText(errText(err)));
  }
}

function pairRow() {
  return pairButton(PAIR_ACT, state.pairBusy);
}
function pairModalOpen() {
  return state.pairShown && pairOpen(state.pair);
}
async function pairCall(method, params = {}) {
  if (state.pairBusy) return;
  const prev = state.pair?.step;
  state.pairBusy = true;
  pairRender(prev);
  try {
    state.pair = await call(method, params);
    if (method === 'pair.submit' && state.pair?.error) {
      state.pairCode = '';
      state.pairShake = true;
    }
  } catch (err) {
    if (method === 'pair.open') state.pairShown = false;
    toast(pairErrText(errText(err)));
  } finally {
    state.pairBusy = false;
    pairRender(prev);
  }
}
const PAIR_ACT = {
  open: () => ((state.pairCode = ''), (state.pairShown = true), pairCall('pair.open')),
  start: () => ((state.pairCode = ''), (state.pairShown = false), pairCall('pair.open')),
  retry: () => ((state.pairCode = ''), pairCall('pair.retry')),
  cancel: () => ((state.pairCode = ''), (state.pairShown = false), pairCall('pair.cancel')),
  submit: (code) => pairCall('pair.submit', { code: String(code).slice(0, 6) }),
  codeOf: () => state.pairCode,
  setCode: (v) => (state.pairCode = v),
};
function pairRender(prevStep) {
  const step = state.pair?.step;
  if (step === 'paired' && !state.phonePaired) {
    state.phonePaired = true;
    renderRail();
  }
  if (state.onb?.step === 'phone' && !state.pairShown) return void renderOnboarding();
  if (!state.pairShown) {
    const shake = !!state.pairShake;
    state.pairShake = false;
    phonePaint({ view: state.pair, busy: state.pairBusy, shake });
  } else phoneRelease();
  if (state.view === 'settings' && state.setTab === 'devices') render();
  else if (state.pairShown || $('#modal [data-pair-modal]')) renderModal();
  if (prevStep && prevStep !== step && (step === 'idle' || !step)) ($('[data-act=pair-open]') ?? $('#rail [data-act=rail-pair]'))?.focus({ focusVisible: false });
}
setInterval(() => {
  for (const t of document.querySelectorAll('[data-pair-ttl]')) t.textContent = pairTtlText(Number(t.dataset.pairTtl));
  for (const l of document.querySelectorAll('[data-pair-left]')) l.textContent = pairLeftText(Number(l.dataset.pairLeft));
}, 1000);

function closeLogin() {
  if (!state.login) return;
  if (loginGate()) return;
  state.login = null;
  render();
  $('[data-act=account-login]')?.focus({ focusVisible: false });
}

const loginCtx = () => ({
  view: state.account ?? { step: 'signed_out', error: null, phones: 0 },
  stage: signupStage() ?? 'pass',
  pin: { again: state.lock?.pinStage === 'again', mismatch: !!state.lock?.mismatch },
  busy: !!state.passBusy || !!state.login?.busy,
  error: state.passError ?? state.login?.error ?? null,
  gate: loginGate(),
  onClose: loginGate() ? null : closeLogin,
  pass: passStart,
  legal: (doc) => openLegal(doc),
  pinOpen: () => lockCall('lock.pinCreate'),
});

const AUTHS = ['사업자 간편인증', '공동/금융인증서'];
const AUTH_ASK = {
  name: ['쓰는 인증서를 지울까요?', '다음 발급 때 홈택스 인증서 창에서 한 번 골라요.', () => clearCertName()],
  memory: ['인증서 비밀번호를 지울까요?', '다음 발급 때 한 번 다시 넣어요.', () => forgetCertMemory()],
};

const closeAuthAsk = () => ((state.authAsk = null), render());
function authAskModal() {
  const ask = AUTH_ASK[state.authAsk];
  if (!ask) return null;
  return modal({
    id: 'auth-ask',
    title: ask[0],
    body: [ask[1]],
    acts: actions(btn('지우기', () => ((state.authAsk = null), void ask[2]()), 'sx-btn-primary', { 'data-act': 'auth-ask-yes' }), btn('취소', closeAuthAsk, 'sx-btn-quiet', { 'data-act': 'auth-ask-back' })),
    onClose: closeAuthAsk,
    attrs: { 'data-auth-ask': state.authAsk },
  });
}

function authCard() {
  const auth = state.boot.profiles.business.auth;
  const known = AUTHS.includes(auth);
  const ask = (k) => () => ((state.authAsk = k), render());
  const clear = (k, act) => btn('지우기', ask(k), 'sx-btn-quiet', { 'data-act': `${act}-clear` });
  return setList(
    { 'data-auth-card': '' },
    setHead('발급 인증'),
    setItem('인증 방식', known ? auth : '아직 고르지 않았어요', {}, state.boot.authReopen ? btn(known ? '바꾸기' : '고르기', () => reopenSetup('auth'), 'sx-btn-quiet', { 'data-act': 'auth-reopen' }) : null),
    state.certName?.set ? setItem('쓰는 인증서', state.certName.owner, { 'data-cert-name': '' }, clear('name', 'cert-name')) : null,
    state.certMemory === true ? setItem('인증서 비밀번호', '이 PC에 저장됨', { 'data-cert-memory': '' }, clear('memory', 'cert-memory')) : state.certMemory === false && auth === '공동/금융인증서' ? certMemorySaveRow() : null,
  );
}

const generalBody = () =>
  h(
    'div',
    { class: 'set-body', 'data-set-general': '' },
    themeRow(),
    setList({ 'data-legal-row': '' }, setLink('의견 보내기', () => feedback.open(), { 'data-feedback-open': '' }), setLink('이용약관', () => openLegal('terms'), { 'data-legal': 'terms' }), setLink('개인정보 처리방침', () => openLegal('privacy'), { 'data-legal': 'privacy' })),
    setList({}, versionRow()),
  );
const THEME_PICKS = [['system', '시스템'], ['light', '라이트'], ['dark', '다크']];
const themeRow = () => {
  const cur = state.boot?.theme ?? 'system';
  const pick = async (theme) => {
    try {
      state.boot.theme = (await call('theme.set', { theme })).theme;
    } catch (e) {
      toast(human(e));
    }
    render();
  };
  return setList(
    {},
    setItem(
      '화면 테마',
      null,
      { 'data-set-theme': cur },
      h(
        'div',
        { class: 'sx-seg', role: 'group', 'aria-label': '화면 테마' },
        ...THEME_PICKS.map(([v, label]) => h('button', { type: 'button', class: cur === v ? 'is-on' : null, 'aria-pressed': String(cur === v), 'data-theme-pick': v, onclick: cur === v ? null : () => pick(v) }, label)),
      ),
    ),
  );
};
const vatDefaultRow = () => {
  const cur = state.boot?.vatDefault ?? 'separate';
  const pick = async (vat) => {
    try {
      state.boot.vatDefault = (await call('vatDefault.set', { vat })).vatDefault;
    } catch (e) {
      toast(human(e));
    }
    render();
  };
  return setList(
    {},
    setItem(
      '세금계산서 금액',
      null,
      { 'data-set-vat': cur },
      h(
      'div',
      { class: 'sx-seg', role: 'group', 'aria-label': '세금계산서 금액' },
      ...[['separate', '부가세 별도'], ['included', '부가세 포함']].map(([v, label]) =>
        h('button', { type: 'button', class: cur === v ? 'is-on' : null, 'aria-pressed': String(cur === v), 'data-vat-default': v, onclick: cur === v ? null : () => pick(v) }, label),
        ),
      ),
    ),
  );
};
const CHANNEL_TEXT = { beta: '베타', hotfix: '긴급 수정판' };
const versionText = () => {
  const v = state.boot?.version;
  return v?.app ? [`택스오프 ${v.app}`, CHANNEL_TEXT[v.channel]].filter(Boolean).join(' ') : null;
};

const loginCard = () => {
  const v = state.account ?? { step: 'unavailable' };
  if (v.step === 'signed_in') return null;
  return setList({ 'data-account': v.step }, v.step === 'unavailable' ? setItem('이 빌드에서는 아직 계정에 연결할 수 없어요') : setLink('로그인', openLogin, { 'data-act': 'account-login' }));
};
const accountLinks = () =>
  state.account?.step === 'signed_in' && !devices.gone()
    ? setList({ 'data-account': 'signed_in' }, state.lock?.pin ? setItem('휴대폰 번호', null, {}, btn('바꾸기', () => lockCall('account.phone'), 'sx-btn-quiet', { 'data-act': 'phone-change' })) : null, setLink('로그아웃', devices.askSignOut, { 'data-act': 'account-signout' }), state.deletion && !state.deletion.deleteAfter && !state.deletion.confirm ? setLink('탈퇴', () => ((state.deletion = { ...state.deletion, confirm: true }), render()), { 'data-act': 'account-delete-open' }) : null)
    : null;
const IDLE_LOCK = [[5, '5분'], [15, '15분'], [30, '30분'], [60, '1시간']];
const lockCard = () => {
  const v = state.lock;
  if (!v?.pin || state.account?.step !== 'signed_in' || devices.gone()) return null;
  return setList(
    { 'data-lock-card': '' },
    setHead('이 PC 잠금', btn('지금 잠그기', () => lockNow(), 'sx-btn-quiet', { 'data-act': 'lock-now' })),
    setItem('PIN', null, {}, btn('바꾸기', () => lockCall('lock.pinChange'), 'sx-btn-quiet', { 'data-act': 'pin-change' })),
    setItem(
      '자동 잠금',
      null,
      { 'data-idle-lock': String(v.idleMin) },
      h(
        'div',
        { class: 'sx-seg', role: 'group', 'aria-label': '자동 잠금' },
        ...IDLE_LOCK.map(([min, label]) => h('button', { type: 'button', class: v.idleMin === min ? 'is-on' : null, 'aria-pressed': String(v.idleMin === min), 'data-idle-min': String(min), onclick: v.idleMin === min ? null : () => lockCall('lock.idleSet', { min }).then(render) }, label)),
      ),
    ),
  );
};
const UPDATE_TEXT = { busy: '새 버전 확인하는 중', none: '최신 버전이에요', ready: '새 버전을 받았어요', failed: '새 버전을 확인하지 못했어요' };
async function checkUpdate() {
  if (state.update || state.updateCheck === 'busy') return;
  state.updateCheck = 'busy';
  render();
  state.updateCheck = await call('update.check').then((r) => r.state, (e) => (errText(e) === 'gesture_required' ? null : 'failed'));
  if (state.updateCheck === 'ready') state.update = true;
  if (state.view === 'settings') render();
  renderRail();
}
const versionRow = () => {
  const s = state.update ? 'ready' : state.updateCheck;
  return setItem(
    h('span', { class: 'opt-main' }, '버전', UPDATE_TEXT[s] ? h('span', { class: 'sx-meta set-last', role: 'status' }, UPDATE_TEXT[s]) : null),
    versionText(),
    { 'data-app-version': '', 'data-update-check': s ?? '' },
    s === 'ready' ? btn('업데이트', () => void installUpdate(), 'sx-btn-primary', { 'data-act': 'update-install-settings' }) : null,
  );
};
const NOTIFY_ROWS = [
  ['inbox', [
    ['invoice', '세금계산서'],
    ['doc', '서류'],
    ['recv', '받을 돈'],
    ['deposit', '입금 확인'],
    ['bank', '통장'],
  ]],
  ['os', [
    ['gate', '승인할 일'],
    ['end', '발급 결과'],
  ]],
];
const NOTIFY_HEAD = { inbox: '알림함', os: 'PC 알림' };
const notifyBody = () => {
  const { off } = state.boot?.notify ?? { off: [] };
  const set = async (key, on) => {
    try {
      state.boot.notify = (await call('notify.set', { key, on })).notify;
    } catch (e) {
      toast(human(e));
    }
    render();
  };
  const row = (group, [name, label]) => {
    const key = `${group}.${name}`;
    const on = !off.includes(key);
    return h(
      'div',
      { class: 'set-item', 'data-notify-row': key },
      h('span', { class: 'set-k' }, label),
      h('button', { type: 'button', class: 'sx-switch', role: 'switch', 'aria-checked': String(on), 'aria-label': label, 'data-notify': key, onclick: () => void set(key, !on) }),
    );
  };
  return h('div', { class: 'set-body', 'data-set-notify': '' }, ...NOTIFY_ROWS.map(([group, rows]) => setList({}, setHead(NOTIFY_HEAD[group]), ...rows.map((r) => row(group, r)))));
};
const SETTINGS_BODY = {
  notify: notifyBody,
  general: generalBody,
  biz: bizBody,
  account: () => h('div', { class: 'set-body', 'data-set-account': '' }, loginCard(), ...(state.account?.step === 'signed_in' ? billing.view() : []), deletionCard(), accountLinks()),
  devices: () => h('div', { class: 'set-body' }, loginCard(), lockCard(), ...devices.view()),
  auth: () => h('div', { class: 'set-body' }, authCard(), vatDefaultRow()),
};

function settingsView() {
  const tab = (t, label) => {
    const on = t === state.setTab;
    return h('button', { type: 'button', class: on ? 'is-on' : null, 'aria-current': on ? 'page' : null, 'data-set-tab': t, onclick: () => setTab(t) }, label);
  };
  return h(
    'section',
    { class: 'rail-screen settings', 'data-view': 'settings' },
    h(
      'div',
      { class: 'rs-col' },
      pageHead('설정'),
      h('div', { class: 'set-cols' }, h('nav', { class: 'set-nav', 'aria-label': '설정 항목' }, SETTINGS_NAV.map((group) => h('div', { class: 'set-nav-g' }, group.map(([t, label]) => tab(t, label))))), SETTINGS_BODY[state.setTab]()),
    ),
  );
}

const LATER = {
  payroll: ['급여대장', 'D-06', '직원 목록과 이번 달 급여대장이 여기에 들어와요.'],
};
const laterView = (v) => () => {
  const [title, id, text] = LATER[v];
  return h('section', { class: 'rail-screen', 'data-view': v, 'data-screen': id }, h('div', { class: 'rs-col' }, railHead(title, '준비 중'), h('article', { class: 'sx-card later-card' }, h('p', { class: 'sx-body-sm is-muted' }, text))));
};
const bankUi = createBankScreen({ call, toast, rerender: () => state.view === 'bank' && render(), errText: (e) => errText(e), counterparties: () => state.cps, connectInChat: () => void bankConnect(), reconnectInChat: (a) => void bankReconnect(a), goReport: () => go('report'), pop: { open: () => state.pop, toggle: togglePop }, setupTodo });
const reportUi = createReportScreen({ call, toast, rerender: () => (state.view === 'report' ? render() : state.onb?.step === 'customers' && renderModal()), errText: (e) => errText(e), goBank: () => go('bank'), connectBank: () => void bankConnect(), goChat: (text) => sendPrompt(text), fixSetup: (item) => reopenSetup(item), setupTodo });
const VIEWS = { bank: () => bankUi.view(), report: () => reportUi.view(), docs: docsView, cps: cpsView, payroll: laterView('payroll'), activity: activityView, settings: settingsView };

async function loadCps() {
  state.load.cps = 'loading';
  try {
    state.cps = await call('counterparties.list');
    state.load.cps = null;
  } catch (e) {
    state.load.cps = 'error';
    if (state.cps.length) toast(human(e));
  }
  if (state.view === 'cps' || state.view === 'bank') render();
}
const loadRefresh = () =>
  call('docs.refresh').then(
    (r) => {
      state.docRefresh = r;
      if (state.view === 'docs') render();
    },
    () => {},
  );

async function loadDocs() {
  const rev = state.docsRev;
  state.load.docs = 'loading';
  void loadRefresh();
  try {
    const docs = await call('docs.list');
    state.load.docs = null;
    if (rev !== state.docsRev) return;
    state.docs = docs;
  } catch (e) {
    state.load.docs = 'error';
    if (state.docs.length && state.view === 'docs') toast(human(e));
  }
  if (state.view === 'docs') render();
}
const loadState = (k, what, retry) =>
  state.load[k] === 'loading'
    ? emptyState('불러오는 중이에요', null, null, { 'data-load': k, 'aria-busy': 'true' })
    : state.load[k] === 'error'
      ? emptyState(`${what}을 불러오지 못했어요`, '앱이 잠깐 멈췄어요. 넣은 내용은 그대로예요.', btn('다시 시도', retry, 'sx-btn-primary', { 'data-act': `${k}-retry` }), { 'data-load': `${k}-error`, role: 'alert' })
      : null;

function openReport(month) {
  reportUi.at(month);
  if (state.view === 'report') void reportUi.load();
  else void go('report');
}

async function go(v) {
  if (v === 'biz') {
    state.setTab = 'biz';
    v = 'settings';
    state.boot.profiles = await call('profiles.list').catch(() => state.boot.profiles);
  }
  if (state.view === v && v !== 'docs' && v !== 'settings') return;
  if (v === 'settings' && state.view !== 'settings') await feedback.capture();
  state.view = v;
  state.docPreviewFailed = null;
  const own = { chat: ['run', 'g24', 'board', 'browser'], cps: ['cp-edit'] }[v] ?? [];
  if (state.panel && !own.includes(state.panel.kind)) openPanel(null);
  if (v === 'docs' || v === 'cps') {
    call('issued.list')
      .then((rows) => {
        state.issued = Array.isArray(rows) ? rows : [];
        if (state.view === 'docs' || state.view === 'cps') render();
      })
      .catch(() => {});
  }
  if (v === 'cps' && state.profile === 'business' && !state.boot.profiles.business.placeholder) {
    call('bank.overview')
      .then((o) => {
        state.cpUnpaid = Array.isArray(o?.unpaid) ? o.unpaid : [];
        if (state.view === 'cps') render();
      })
      .catch(() => {});
    call('bank.partnerSales')
      .then((rows) => {
        state.cpSales = new Map((Array.isArray(rows) ? rows : []).map((x) => [x.counterpartyId, x]));
        if (state.view === 'cps') render();
      })
      .catch(() => {});
  }
  if (v === 'cps' || v === 'bank') {
    render();
    await loadCps();
    if (v === 'bank') await bankUi.load();
  }
  if (v === 'settings' && state.setTab === 'auth') void loadCertMemory();
  if (v === 'settings' && state.setTab === 'general') void checkUpdate();
  if (v === 'report') void reportUi.load();
  if (v === 'docs') void loadDocs();
  if (v === 'chat') {
    const r = state.runs.get(state.runWatch);
    if (r && ['turn', 'waiting', 'preparing', 'issuing'].includes(r.status)) openPanel({ kind: 'run', id: r.id });
    else if (state.inboxOpen && !onbActive()) openPanel({ kind: 'board' });
    else if (state.panel && state.panel.kind !== 'run' && state.panel.kind !== 'g24') openPanel(null);
  }
  render();
  if (v === 'chat') void askDeposit();
}

function render() {
  renderRail();
  syncBar();
  const center = $('#center');
  if (state.view === 'chat') {
    if (center.firstChild !== chat.root) center.replaceChildren(chat.root);
    scrollToEnd();
  } else {
    const prev = center.firstElementChild;
    const same = prev && prev.dataset?.view === state.view;
    const scrolls = same ? scrolled(prev) : [];
    const el = VIEWS[state.view]();
    if (!same || !keepTyping(prev, el)) center.replaceChildren(el);
    for (const [key, top] of scrolls) scrollers(center.firstElementChild).get(key)?.scrollTo(0, top);
  }
  renderPanel();
  renderModal();
}

const scrollers = (view) => new Map([['view', view], ...[...view.querySelectorAll('.pg-rows, .pg-detail')].map((e) => [e.matches('.pg-rows') ? 'rows' : JSON.stringify([e.dataset, e.firstElementChild?.dataset, e.querySelector('h2')?.textContent]), e])]);
const scrolled = (view) => [...scrollers(view)].map(([key, e]) => [key, e.scrollTop]).filter(([, top]) => top);

function keepTyping(cur, next) {
  const at = document.activeElement;
  if (!cur || !at?.matches?.('input:not([type=checkbox]):not([type=radio]):not([type=file]), textarea') || !cur.contains(at) || !graftable(cur, next, at)) return false;
  graft(cur, next, at);
  return true;
}
const FIELD_KEYS = ['data-field', 'data-act', 'name', 'aria-label'];
function graftable(cur, next, keep) {
  if (cur === keep) return next.tagName === keep.tagName && FIELD_KEYS.every((k) => next.getAttribute(k) === keep.getAttribute(k)) && FIELD_KEYS.some((k) => keep.hasAttribute(k));
  if (cur.tagName !== next.tagName || cur.children.length !== next.children.length) return false;
  const i = [...cur.children].findIndex((c) => c.contains(keep));
  return i >= 0 && graftable(cur.children[i], next.children[i], keep);
}
function keepFocus(cur, next, swap) {
  const at = document.activeElement;
  const key = cur.contains(at) && FIELD_KEYS.find((k) => at.hasAttribute(k));
  const sel = key && `[${key}="${CSS.escape(at.getAttribute(key))}"]`;
  const shown = at.matches(':focus-visible');
  const runOf = (e) => e.closest('[data-run]')?.dataset.run;
  const run = sel && runOf(at);
  const same = (card) => [...card.querySelectorAll(sel)].filter((e) => runOf(e) === run);
  const i = sel ? same(cur).indexOf(at) : -1;
  swap();
  if (i >= 0) same(next)[i]?.focus({ preventScroll: true, focusVisible: shown });
}
const pairedWith = (c, keep) => !!keep.id && c.id?.startsWith(`${keep.id}-`);
/**
 * 글을 치던 칸(keep)과 거기까지 가는 틀은 옛 것을 남기고 나머지만 새로 그린 것으로 바꾼다.
 * 남긴 것의 새 짝은 화면에 붙지 않으므로, 새로 그린 손잡이가 그 짝을 써도 화면의 것을 찾게 짝을 적어 둔다(fields.js onScreen).
 */
function graft(cur, next, keep) {
  shownFor(next, cur);
  if (cur === keep) return;
  for (const a of [...cur.attributes]) if (!next.hasAttribute(a.name)) cur.removeAttribute(a.name);
  for (const a of [...next.attributes]) if (cur.getAttribute(a.name) !== a.value) cur.setAttribute(a.name, a.value);
  const nexts = [...next.children];
  [...cur.children].forEach((c, i) => {
    if (c.contains(keep)) return graft(c, nexts[i], keep);
    if (pairedWith(c, keep)) return shownFor(nexts[i], c);
    c.replaceWith(nexts[i]);
  });
}

function togglePop(name) {
  state.pop = name && state.pop !== name ? name : null;
  render();
}

function renderFind(field) {
  const old = $(`[data-field="${field}"]`);
  const at = old?.selectionStart ?? null;
  render();
  const input = $(`[data-field="${field}"]`);
  if (input === old) return;
  input?.focus();
  if (input && at !== null) input.setSelectionRange(at, at);
}

const repeatMark = () => h('span', { class: 'doc-repeat', role: 'img', 'aria-label': '3개월마다 새로 발급', title: '3개월마다 새로 발급', 'data-doc-repeat': '' }, icon('repeat'));

function refreshValue(rf) {
  const toggle = (on) =>
    call('docs.refreshSet', { code: rf.code, on }).then(
      (r) => {
        state.docRefresh = r;
        render();
      },
      (err) => toast(human(err)),
    );
  const late = rf.on && (rf.due || rf.failure);
  return h(
    'span',
    { class: `doc-refresh-v${late ? ' is-attention' : ''}`, 'data-doc-refresh': rf.code },
    rf.on && rf.dueOn ? `3개월마다, ${late ? '' : '다음 '}${mdKo(rf.dueOn)}` : '3개월마다',
    h('button', { type: 'button', class: 'sx-switch', role: 'switch', 'aria-checked': String(rf.on), 'aria-label': '3개월마다 새로 발급', 'data-act': 'doc-refresh-switch', onclick: () => toggle(!rf.on) }),
  );
}

function docHistory(rf) {
  const past = (rf?.docIds.slice(1) ?? []).map((id) => state.docs.find((d) => d.id === id)).filter(Boolean);
  if (!past.length) return null;
  return h(
    'div',
    { class: 'pg-lines', role: 'list', 'aria-label': '지난 것' },
    listGroup('지난 것', true),
    ...past.map((d) => listRow({ name: d.issuedOn ? `${mdKo(d.issuedOn)} 발급` : '날짜 모름', onclick: () => act.openDoc(d.id), attrs: { role: 'listitem', 'data-act': 'doc-past-open' } })),
  );
}

const lockMark = () => h('span', { class: 'doc-lock', role: 'img', 'aria-label': '열기 암호 있음', title: '열기 암호 있음', 'data-doc-lock': '' }, icon('lock'));

function passwordModal() {
  const imp = state.docImport;
  const input = secretInput({ label: 'PDF 열기 암호', cls: 'doc-pw', oninput: () => (imp.pw = input.value) });
  input.value = imp.pw ?? '';
  const submit = () => {
    if (state.docBusy) return;
    const password = imp.pw ?? '';
    imp.pw = '';
    importDoc({ pickId: imp.pickId, password });
  };
  input.addEventListener('keydown', (e) => e.key === 'Enter' && submit());
  return pickModal(
    {
      id: 'pw',
      title: '열기 암호 넣기',
      onClose: cancelPassword,
      attrs: { tabindex: null, 'data-doc-password': '' },
    },
    field({ label: 'PDF 열기 암호', input }),
    imp.wrong ? note('암호가 맞지 않아요. 다시 넣어 주세요.', true) : null,
    actions(btn('열기', submit, 'sx-btn-primary', { 'data-act': 'doc-password' }), btn('취소', cancelPassword, 'sx-btn-quiet', { 'data-act': 'doc-password-cancel' })),
  );
}

const focusIn = (root, sel) => root.querySelector(sel)?.focus({ focusVisible: false });
const mountLayer = (sel) => (root, el, focus) => {
  if (keepTyping(root.firstElementChild, el)) return;
  root.replaceChildren(el);
  if (focus) focusIn(root, sel);
};
const mountOnce = (sel) => (root, el) => {
  if (root.firstChild === el) return;
  root.replaceChildren(el);
  focusIn(root, sel);
};
function showWipe(root) {
  const was = root.firstChild?.dataset?.wipe;
  root.replaceChildren(wipeScreen(state.wipe.at, { ...WIPE_ACT, busy: state.wipe.busy, error: state.wipe.error }));
  if (was !== state.wipe.at) focusIn(root, '[data-wipe] .sx-btn-primary');
}
function showLock(root) {
  const view = { ...state.lock, busy: state.lock.busy || !!state.passBusy };
  const key = JSON.stringify(view);
  if (root.firstChild?.dataset?.lockKey === key) return;
  const a = document.activeElement;
  const focus = root.firstChild?.dataset?.lock !== state.lock.step || !a || a === document.body || root.contains(a);
  const el = lockScreen(view, LOCK_ACT);
  el.dataset.lockKey = key;
  root.replaceChildren(el);
  if (focus) (root.querySelector('.lk-center .sx-btn-primary:not(:disabled)') ?? root.querySelector('.lk-center :is(.pin-cells, .onb-opt, .sx-btn):not(:disabled)'))?.focus({ focusVisible: false });
}
function showPassword(root, _open, focus) {
  root.replaceChildren(passwordModal());
  const i = focus ? root.querySelector('.doc-pw') : null;
  if (!i) return;
  i.focus();
  i.setSelectionRange(i.value.length, i.value.length);
}
function showLogin(root, _open, focus) {
  root.replaceChildren(loginScreen(loginCtx()));
  if (focus) focusIn(root, '[data-acct-screen] .onb-left .sx-btn-primary:not(:disabled), [data-acct-screen] .pin-cells');
}
function showPair(root, _open, focus) {
  const shake = !!state.pairShake;
  root.replaceChildren(pairModal(state.pair, PAIR_ACT, state.pairBusy, Date.now(), shake));
  if (focus || shake) (root.querySelector('.sas-box:not(:disabled)') ? root.querySelectorAll('.sas-box')[Math.min(state.pairCode.length, 5)] : root.querySelector('.modal-acts .sx-btn-primary:not(:disabled)'))?.focus({ focusVisible: false });
}
function showReportModal(root, el) {
  if (el === root.firstChild) return;
  // 목록 모달은 고를 때마다 다시 그린다. 처음 열 때만 면에 초점을 두고, 그 뒤에는 쓰던 칸을 지킨다
  const first = !root.querySelector('[data-list-modal]');
  const keep = document.activeElement?.dataset?.act === 'report-search' ? 'report-search' : null;
  const scroll = root.querySelector('.modal-list')?.scrollTop ?? 0;
  if (!first || root.querySelector('[data-report-auth]')) el.querySelector('.modal')?.classList.add('is-still');
  const kept = keepTyping(root.firstElementChild, el);
  if (!kept) root.replaceChildren(el);
  const list = root.querySelector('.modal-list');
  if (list) list.scrollTop = scroll;
  if (kept) return;
  if (keep) {
    const i = root.querySelector('[data-act=report-search]');
    i?.focus({ focusVisible: false });
    i?.setSelectionRange(i.value.length, i.value.length);
  } else if (first) (root.querySelector('[data-focus]') ?? root.querySelector('[role=dialog], [role=alertdialog] .sx-btn-primary'))?.focus({ focusVisible: false });
}
function showSimple(root, el, focus) {
  if (keepTyping(root.firstElementChild, el)) return;
  root.replaceChildren(el);
  if (focus && !root.contains(document.activeElement)) (root.querySelector('[data-focus]') ?? root.querySelector('[role=dialog]'))?.focus({ focusVisible: false });
}
function openAmendMenu() {
  const run = state.amendMenu ? state.runs.get(state.amendMenu) : null;
  const el = run?.amend ? amendWhatModal(run, act) : null;
  if (!el) state.amendMenu = null;
  return el;
}
function openCertMenu() {
  const run = state.certMenu ? state.runs.get(state.certMenu.id) : null;
  const el = run?.cert && run.status === 'draft' ? certPickModal(run, state.certMenu.key, act) : null;
  if (!el) state.certMenu = null;
  return el;
}
function openSimple() {
  const run = state.simple ? state.runs.get(state.simple.id) : null;
  if (run?.handoff?.code === 'login.simple_ask') return simpleModal();
  if (!run) state.simple = null;
  return null;
}

const LAYERS = [
  { id: 'wipe', coversWindow: true, keepsLowerState: true, open: () => !!state.wipe, show: showWipe, dismiss: () => state.wipe.at === 'warn' && WIPE_ACT.keep() },
  { id: 'lock', coversWindow: true, keepsLowerState: true, open: () => !!state.lock?.locked, show: showLock, dismiss: () => state.lock.change && LOCK_ACT.changeCancel() },
  { id: 'cp-delete', open: () => (state.view === 'cps' && state.cpAsk ? cpAskModal() : null), show: mountLayer('[data-act=cp-delete-no]'), dismiss: () => closeCpAsk() },
  { id: 'doc-delete', open: () => (state.view === 'docs' && state.docAsk ? docAskModal() : null), show: mountLayer('[data-act=doc-delete-no]'), dismiss: () => closeDocAsk() },
  { id: 'doc-password', open: () => state.view === 'docs' && !!state.docImport && !state.docBusy, show: showPassword, dismiss: () => cancelPassword() },
  { id: 'login', coversWindow: true, open: () => !!state.login, show: showLogin, dismiss: () => closeLogin() },
  { id: 'pair', open: () => pairModalOpen(), show: showPair, dismiss: () => PAIR_ACT.cancel() },
  { id: 'settings', open: () => (state.view === 'settings' ? (state.setTab === 'devices' || state.setTab === 'account' ? devices.modal() : state.setTab === 'auth' ? authAskModal() : null) : null), show: mountLayer('[data-act=device-confirm-back], [data-act=px-confirm-back], [data-act=auth-ask-back]'), dismiss: () => (state.setTab === 'auth' ? closeAuthAsk() : devices.close()) },
  { id: 'cp-ask', open: () => (state.view === 'cps' ? bankUi.cpAskModal() : null), show: mountLayer('[data-act=bank-cp-ask-back]'), dismiss: () => bankUi.closeCpAsk() },
  { id: 'bulk', open: () => (bulk.modalOpen() ? bulk.modal() : null), show: mountOnce('[role=dialog]'), dismiss: () => bulk.close() },
  { id: 'report', open: () => ((state.view === 'report' || state.onb?.step === 'customers') && reportUi.modalOpen() ? reportUi.modal() : null), show: showReportModal, dismiss: () => reportUi.close() },
  { id: 'billing-ask', open: () => (state.billingAsk ? billingAskModal() : null), show: mountLayer('[data-act=billing-ask-no]'), dismiss: () => closeBillingAsk() },
  { id: 'update', open: () => (state.updateAsk ? updateModal() : null), show: mountLayer('[data-act=update-confirm]'), dismiss: () => closeUpdateAsk() },
  { id: 'amend', open: openAmendMenu, whenCovered: () => (state.amendMenu = null), show: mountLayer('[role=dialog]'), dismiss: () => act.amendMenuToggle(null) },
  { id: 'cert', open: openCertMenu, whenCovered: () => (state.certMenu = null), show: mountLayer('[role=dialog]'), dismiss: () => act.certMenuToggle(null) },
  { id: 'simple', open: openSimple, whenCovered: () => (state.simple = null), show: showSimple, dismiss: () => closeSimple() },
  { id: 'feedback', open: () => feedback.modal(), show: mountOnce('[data-focus]'), dismiss: () => feedback.close() },
  { id: 'bank-sheet', open: () => bankChat.sheet(), show: mountOnce('[data-bank-login]'), dismiss: () => bankChat.closeSheet() },
  { id: 'cert-sheet', open: () => certSheet.modal(), show: mountOnce('[data-focus]'), dismiss: () => certSheet.close() },
];

let topLayer = null;
function shade() {
  const onb = $('#onb');
  $('#app').inert = !!topLayer || !!onb;
  if (onb) onb.inert = !!topLayer;
}
function syncLoginGate() {
  if (loginGate() && !state.login) state.login = { busy: false, error: null };
  if (state.login && !loginGate() && state.account?.step === 'signed_in') state.login = null;
  if (state.login && !state.signupPin && signupStage() === 'pin' && loginGate()) state.signupPin = true;
}

function renderModal() {
  const root = $('#modal');
  const locked = !!state.lock?.locked;
  const lockTurned = document.body.classList.contains('is-locked') !== locked;
  document.body.classList.toggle('is-locked', locked);
  if (lockTurned) {
    state.docPreview.clear();
    state.docPreviewFailed = null;
    if (state.view === 'docs') return render();
  }
  if (!state.wipe && !locked) {
    if (root.firstChild?.classList?.contains('lk-screen')) root.replaceChildren();
    syncLoginGate();
  }
  topLayer = null;
  let opened = null;
  for (const layer of LAYERS) {
    if (!topLayer) {
      opened = layer.open();
      if (opened) topLayer = layer;
    } else if (!topLayer.keepsLowerState) layer.whenCovered?.();
  }
  const a = document.activeElement;
  const focus = !root.firstChild || !a || a === document.body || root.contains(a);
  shade();
  if (topLayer) topLayer.show(root, opened, focus);
  else root.replaceChildren();
  if (!topLayer?.keepsLowerState) state.pairShake = false;
}

function cancelPassword() {
  if (!state.docImport || state.docBusy) return;
  call('docs.importCancel', { pickId: state.docImport.pickId }).catch(() => {});
  state.docImport = null;
  render();
  $('[data-act=doc-import]')?.focus({ focusVisible: false });
}

async function importDoc(input) {
  if (state.docBusy) return;
  const { g24: g24Id, ...params } = input;
  if (g24Id) state.g24Import = g24Id;
  else if (params.pick) state.g24Import = null;
  if (params.pick && state.docImport) cancelPassword();
  state.docBusy = true;
  render();
  try {
    const r = await call('docs.import', params);
    if (!r) return;
    if (r.status === 'needs_password' || r.status === 'wrong_password') {
      state.docImport = { pickId: r.pickId, wrong: r.status === 'wrong_password', pw: '' };
      if (state.view !== 'docs') toast('열기 암호가 필요해요. 문서함에서 넣어 주세요');
      return;
    }
    state.docImport = null;
    const d = r.doc;
    if (params.password) state.docLocked.add(d.id);
    state.docsRev++;
    state.docs = [d, ...state.docs.filter((x) => x.id !== d.id)];
    const g24 = state.g24Import ? state.g24.get(state.g24Import) : null;
    state.g24Import = null;
    if (g24 && g24.stage === 'pick') {
      g24.stage = 'saved';
      renderG24(g24);
    }
    const msg = r.document?.duplicate ? '이미 보관함에 있는 파일이에요' : d.vault?.needsUser ? '보관함에 넣었어요. 확인할 칸이 있어요' : '보관함에 넣었어요';
    if (state.view === 'docs') {
      toast(msg, r.document?.duplicate ? 'note' : 'done');
      openPanel({ kind: 'doc', id: d.id });
    } else toast(`${msg}, 문서함에서 볼 수 있어요`, r.document?.duplicate ? 'note' : 'done');
  } catch (e) {
    state.docImport = null;
    toast(docErr(e));
  } finally {
    state.docBusy = false;
    renderRail();
    renderToday();
    render();
  }
}

const DOC_CONFIRM_HOLD_MS = 700;

async function updateDoc(id, patch, seen) {
  if (state.docUpdating) return;
  state.docUpdating = true;
  try {
    const d = await call('docs.update', { id, patch, seen });
    state.docsRev++;
    state.docs = state.docs.map((x) => (x.id === d.id ? d : x));
    if (state.docDraft?.id === id) state.docDraft = null;
    const editing = state.docEdit === id;
    if (editing) state.docEdit = null;
    toast(d.vault?.needsUser ? '저장했어요. 남은 칸을 확인해 주세요' : editing ? '저장했어요' : '확인했어요', 'done');
  } catch (e) {
    const at = DOC_ERR_FIELD[errText(e)];
    if (at && state.docDraft?.id === id) state.docDraft.err = { field: at, text: docErr(e) };
    else toast(docErr(e));
    if (errText(e) === 'stale') {
      const rev = ++state.docsRev;
      await call('docs.list')
        .then((docs) => {
          if (rev === state.docsRev) state.docs = docs;
        })
        .catch(() => {});
      if (state.docDraft?.id === id) state.docDraft = null;
    }
  } finally {
    state.docUpdating = false;
    renderRail();
    renderToday();
    render();
  }
}

function docDraft(doc) {
  if (state.docDraft?.id !== doc.id) {
    const seen = { docType: doc.vault.docType, issuedOn: doc.issuedOn };
    state.docDraft = { id: doc.id, seen, createdAt: Date.now(), docType: seen.docType, issuedOn: doc.issuedOn ?? '' };
  }
  return state.docDraft;
}

function docReview(doc) {
  const v = doc.vault;
  const draft = docDraft(doc);
  const errFor = (f) => (draft.err?.field === f ? draft.err.text : null);
  const typeSel = selectInput(
    [...state.boot.docTypes, ['other', '그 밖의 서류']],
    { value: draft.docType, compact: true, 'data-field': 'docType' },
  );
  typeSel.addEventListener('change', () => {
    draft.docType = typeSel.value;
    draft.err = null;
    render();
  });
  const issued = dateInput({ value: draft.issuedOn, compact: true, 'data-field': 'issuedOn' });
  issued.addEventListener('input', () => ((draft.issuedOn = issued.value), (draft.err = null)));
  const hint = v.suggested.issuedOn && v.suggested.issuedOn !== draft.issuedOn ? `발급일 후보 ${v.suggested.issuedOn}` : null;
  const held = () => Date.now() - draft.createdAt < DOC_CONFIRM_HOLD_MS;
  const save = () => {
    if (state.docUpdating || held()) return;
    if (onScreen(issued).validity.badInput) return fieldError(issued, '날짜를 끝까지 넣어 주세요.');
    if (!draft.issuedOn && doc.issuedOn) return fieldError(issued, '발급일을 넣어 주세요.');
    draft.err = null;
    const patch = {};
    if (draft.docType !== draft.seen.docType) patch.docType = draft.docType;
    if (draft.issuedOn && draft.issuedOn !== draft.seen.issuedOn) patch.issuedOn = draft.issuedOn;
    confirmBtn.disabled = true;
    updateDoc(doc.id, patch, draft.seen);
  };
  const confirmBtn = btn(v.needsUser ? '확인' : '저장', save, 'sx-btn-primary', { 'data-act': 'doc-confirm', disabled: state.docUpdating || held() });
  if (held()) {
    const wait = DOC_CONFIRM_HOLD_MS - (Date.now() - draft.createdAt);
    setTimeout(() => {
      if (confirmBtn.isConnected && !state.docUpdating) confirmBtn.disabled = false;
    }, wait + 20);
  }
  return h(
    'div',
    { class: 'doc-review', 'data-doc-review': doc.id },
    kv([
      ['발급기관', v.issuer],
      ['발급번호', v.docNo, { mono: true }],
    ]),
    v.needsUser ? note(v.reasons.map((r) => DOC_REASON[r]).filter(Boolean).join(', ') || '값을 확인해 주세요', true) : null,
    !v.needsUser && v.subjectMismatch ? note(SUBJECT_MISMATCH_TEXT) : null,
    h(
      'div',
      { class: 'doc-form' },
      field({ label: '종류', input: typeSel, error: errFor('docType') }),
      field({ label: '발급일', input: issued, error: errFor('issuedOn') }),
    ),
    hint
      ? h(
          'div',
          { class: 'sx-meta doc-hint', 'data-doc-hint': '' },
          `${hint} (PDF에서 확인하세요) `,
          btn(
            '후보 넣기',
            () => {
              draft.issuedOn = v.suggested.issuedOn;
              render();
            },
            'sx-btn-quiet',
            { 'data-act': 'doc-use-suggested' },
          ),
        )
      : null,
    h(
      'div',
      { class: 'sx-actions' },
      confirmBtn,
      btn(doc.ext && doc.ext !== 'pdf' ? '열기' : 'PDF 열기', () => call('docs.open', { id: doc.id }).catch((e) => toast(docErr(e))), '', { 'data-act': 'doc-open' }),
      v.needsUser ? deleteBtn({ doc, name: doc.name }) : btn('취소', () => ((state.docEdit = null), (state.docDraft = null), render()), 'sx-btn-quiet', { 'data-act': 'doc-edit-cancel' }),
    ),
  );
}

function addDoc(doc) {
  state.docsRev++;
  if (!state.docs.find((d) => d.id === doc.id)) state.docs.unshift(doc);
  renderRail();
  renderToday();
  if (state.view === 'docs') render();
}

window.sax.onEvent((ev) => {
  if (ev.type === 'update') {
    state.update = ev.ready === true;
    if (!state.update) state.updateCheck = null;
    renderToday();
    if (state.view === 'settings' && state.setTab === 'general') render();
    return renderRail();
  }
  if (ev.type === 'open' && ev.to === 'run' && typeof ev.id === 'string') return void openRun(ev.id);
  if (ev.type === 'say' && typeof ev.text === 'string') return void appendThread(h('div', { class: 'sx-app' }, ev.text.slice(0, 300)));
  if (ev.type === 'report-sync') {
    void cpsImport.sync(ev.sync);
    reportUi.onSync(ev.sync);
    if (ev.sync?.auth && ((state.docChecking && state.view === 'docs') || (state.issueChecking && state.view === 'chat'))) void go('report');
    return renderRail();
  }
  // 장부가 바뀌면 열려 있는 돈 화면만 다시 읽는다(ADR-068 결정 5). 닫힌 화면은 열 때 읽는다. 거래처 목록은 대화의 표도 쓰므로 늘 다시 읽는다
  if (ev.type === 'ledger') {
    bankUi.ledgerChanged();
    reloadMonthSum();
    depositAsk.stale = true;
    void askDeposit();
    void loadCps();
    if (state.view === 'bank') void bankUi.load().then(() => state.view === 'bank' && render());
    if (state.view === 'report') void reportUi.load();
    return;
  }
  if (ev.type === 'phones') {
    state.phonePaired = !!ev.paired;
    return void renderRail();
  }
  if (ev.type === 'pair') {
    const prev = state.pair?.step;
    state.pair = ev.pair;
    if (state.pair?.step !== 'awaiting_sas' && state.pair?.step !== 'checking') state.pairCode = '';
    return void pairRender(prev);
  }
  if (ev.type === 'lock') {
    state.lock = ev.lock;
    if (state.signupPin && state.lock?.pin) {
      state.signupPin = false;
      if (loginGate()) return render();
    }
    if (!state.lock?.locked && state.view === 'settings' && state.setTab === 'devices') render();
    renderModal();
    void askAndNotice();
    void askDeposit();
    return resumeAsk();
  }
  if (ev.type === 'pin-changed') return void (pinChanged() || toast('PIN을 바꿨어요', 'done'));
  if (ev.type === 'phone-changed') return void (ev.error ? toast(accountErrText(ev.error)) : toast('번호를 바꿨어요', 'done'));
  if (ev.type === 'account') {
    setAccount(ev.account);
    if (state.view === 'settings' || loginGate()) render();
    else renderRail();
    return;
  }
  if (ev.type === 'chat-reaction') return void reactTo(state.lastMe, ev.reaction);
  if (ev.type === 'chat-progress') {
    const el = state.waitEl;
    if (el && Object.hasOwn(PROGRESS_TEXT, ev.phase)) {
      el.setAttribute('aria-label', PROGRESS_TEXT[ev.phase]);
      el.dataset.agentProgress = ev.phase;
      if (!el.isConnected) appendThread(el);
    }
    return;
  }
  if (ev.type === 'browser') {
    const wasLive = state.browser.available;
    state.browser = { shown: ev.shown === true, available: ev.available === true, runId: ev.runId ?? null, embedded: ev.embedded === true, width: Number(ev.width) || 0 };
    if (state.browser.embedded) {
      document.documentElement.style.setProperty('--l-browser', `${state.browser.width}px`);
      document.body.classList.toggle('browser-no-room', state.browser.width === 0);
    }
    const runShown = state.panel?.kind === 'run' && state.panel.id === state.browser.runId;
    const started = !wasLive && state.browser.available;
    if (started) {
      state.webOn = state.panel?.kind === 'browser';
      state.runTabClosed = null;
    }
    if (state.browser.available && ev.focus && !runShown) openPanel({ kind: 'run', id: state.browser.runId });
    else if (wasLive !== state.browser.available && state.panel?.kind === 'browser') {
      paintWeb();
      syncBrowserLayout();
    } else if (wasLive !== state.browser.available) renderPanel();
    else syncBrowserLayout();
    renderTitlebar();
    if (wasLive === state.browser.available) {
      const size = document.querySelector('[data-act=browser-size]');
      const big = state.browser.shown;
      if (size && size.getAttribute('aria-pressed') !== String(big)) {
        size.setAttribute('aria-pressed', String(big));
        size.title = big ? '브라우저 작게' : '브라우저 크게';
        size.setAttribute('aria-label', size.title);
        size.replaceChildren(icon(big ? 'shrink' : 'expand'));
        size.onclick = () => act.browserSize(!big);
      }
    }
    if (ev.focus) focusScreen();
    return;
  }
  if (ev.type === 'web') {
    state.web = { tabs: ev.tabs, active: ev.active };
    return syncWeb();
  }
  if (ev.type === 'secretAsk') return onSecretAsk(ev);
  if (ev.type === 'secretField') return onSecretField(ev);
  if (ev.type === 'vaultPointer') return pointerHover(ev.at);
  if (ev.type === 'screen') {
    if (ev.ended) {
      if (state.screen?.runId === ev.runId) state.screen = null;
      return;
    }
    const was = state.screen?.runId === ev.runId ? state.screen : { runId: ev.runId, frame: null, paused: false };
    state.screen = { ...was, ...(ev.gone ? { gone: true } : {}), ...(ev.frame ? { frame: ev.frame, paused: false, gone: false } : {}), ...(typeof ev.paused === 'boolean' ? { paused: ev.paused } : {}), ...(typeof ev.url === 'string' && ev.url ? { url: ev.url } : {}) };
    const addr = document.getElementById('browser-addr');
    if (addr && state.screen.url && addr.title !== state.screen.url) {
      addr.title = state.screen.url;
      addr.replaceChildren(...browserUrlParts(state.screen.url).filter(Boolean));
      const tab = document.getElementById('browser-tab-title');
      if (tab) tab.textContent = browserTabTitle(state.screen.url, portalOf(state.runs.get(ev.runId) ?? {}));
      tab?.parentElement?.setAttribute('title', state.screen.url);
    }
    paintScreen();
    return;
  }
  if (ev.type === 'run') {
    const prev = state.runs.get(ev.run.id);
    putRun(ev.run);
    if (state.view === 'docs' && prev && settling(prev) !== settling(ev.run)) render();
  } else if (ev.type === 'bar') {
    state.barActive = ev.active;
    for (const r of state.runs.values()) if (r.status === 'waiting' && !r.batch) renderRun(r);
    if (ev.active) setBarHeight(ev.height);
    syncBar();
    document.body.classList.toggle('bar-band', !!ev.band);
    autoGrow();
    if (state.view === 'chat') scrollToEnd();
    else render();
  } else if (ev.type === 'bar-layout') {
    document.body.classList.toggle('bar-band', !!ev.band);
    setBarHeight(ev.height);
  } else if (ev.type === 'doc') {
    addDoc(ev.doc);
  } else if (ev.type === 'board') {
    state.board = ev.board;
    renderToday();
  } else if (ev.type === 'past') {
    if (state.boot) state.boot.past = ev.past;
    if (state.view !== 'chat') render();
  } else if (ev.type === 'notify') {
    if (state.boot) state.boot.notify = ev.notify;
    if (state.view === 'settings' && state.setTab === 'notify') render();
  } else if (ev.type === 'vat-default') {
    if (state.boot) state.boot.vatDefault = ev.vat;
    if (state.view === 'settings') render();
  } else if (ev.type === 'docs-reload') {
    const rev = ++state.docsRev;
    void loadRefresh();
    Promise.all([call('docs.list'), call('counterparties.list')])
      .then(([docs, cps]) => {
        if (rev !== state.docsRev) return;
        state.docs = docs;
        state.cps = cps;
        if (state.view !== 'chat') render();
        renderToday();
      })
      .catch(() => {});
  }
});

/** 떠 있는 창 닫기: Esc와 딤 바깥 누르기가 같은 길로 간다(대표 2026-11-23: 딤을 눌러도 닫히지 않았다) */
const dismissModal = () => topLayer?.dismiss?.();
$('#modal').addEventListener('mousedown', (e) => {
  if (e.button === 0 && isModalBackdrop(e.target)) dismissModal();
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('#modal').firstChild) {
    dismissModal();
    return;
  }
  if (e.key === 'Escape' && state.menu) {
    toggleMenu(false);
    $('#titlebar .tb-co')?.focus();
    return;
  }
  if (e.key === 'Escape' && state.pop) {
    togglePop(null);
    return;
  }
  if (e.key === 'Escape' && state.panel && document.activeElement?.tagName !== 'INPUT') {
    if (state.panel.kind === 'board') state.inboxOpen = false;
    openPanel(null);
  }
});
const nameOf = (b) => (b.closest('.rp-month') ? b.dataset.act : `${b.getAttribute('aria-label') ?? ''}|${b.textContent}`);
let firstPress = null;
document.addEventListener(
  'click',
  (e) => {
    const b = e.target instanceof Element ? e.target.closest('button') : null;
    if (e.detail < 2) firstPress = b && { b, name: nameOf(b) };
    else if (b && b !== firstPress?.b && nameOf(b) !== firstPress?.name) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  },
  { capture: true },
);
document.addEventListener('mousedown', (e) => {
  if (state.menu && !e.target.closest('.tb-profile')) toggleMenu(false);
  if (state.pop && !e.target.closest('.ls-pop')) togglePop(null);
});
window.addEventListener('resize', () => {
  if (state.barActive) scrollToEnd();
});
new ResizeObserver(() => {
  const w = $('#center').clientWidth;
  const L = state.boot?.layout;
  if (L) document.documentElement.style.setProperty('--col-w', `${Math.min(L.chatMax, w - L.gutter * 2)}px`);
}).observe($('#center'));
const scrollTimers = new WeakMap();
document.addEventListener(
  'scroll',
  (e) => {
    const el = e.target === document ? document.documentElement : e.target;
    if (!(el instanceof Element)) return;
    el.classList.add('is-scrolling');
    clearTimeout(scrollTimers.get(el));
    scrollTimers.set(el, setTimeout(() => el.classList.remove('is-scrolling'), 800));
  },
  { capture: true, passive: true },
);
setInterval(() => {
  state.today = kstToday();
  renderToday();
  renderRail();
  void askAndNotice();
  void askDeposit();
}, 60_000);

function setBarHeight(px) {
  const v = Number.isInteger(px) && px > 0 && px <= 600 ? px : state.boot?.layout?.barHeight;
  if (v) document.documentElement.style.setProperty('--l-bar-h', `${v}px`);
}

async function boot() {
  document.body.dataset.platform = window.sax.platform;
  state.lock = await call('lock.view', {}).catch(() => null);
  renderModal();
  state.boot = await call('shell.bootstrap');
  state.update = state.boot.update === true;
  state.today = kstToday();
  state.profile = state.boot.profile;
  state.docs = [...state.boot.docs];
  state.cps = state.boot.counterparties;
  state.board = state.boot.board ?? null;
  state.onb = state.boot.onboarding ?? null;
  state.phonePaired = !!state.boot.phonePaired;
  const L = state.boot.layout;
  const root = document.documentElement.style;
  for (const [k, v] of Object.entries({ rail: L.rail, panel: L.panel, inbox: L.inbox, titlebar: L.titlebar, 'chat-max': L.chatMax, 'chat-min': L.chatMin, gutter: L.gutter, 'composer-reserve': L.composerReserve, gap: L.gap, 'bar-h': L.barHeight })) root.setProperty(`--l-${k}`, `${v}px`);
  renderTitlebar();
  buildChat();
  if (state.boot.loginRequired) await refreshAccount();
  render();
  document.body.dataset.ready = '1';
  void askAndNotice();
  void askDeposit();
  void loadMonthSum();
}

void boot();
