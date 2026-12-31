// 받을 돈(09 D-09) 화면: 못 받은 돈 · 받은 돈 · 확인할 입금 · 내 계좌. 거래처 상세의 계좌·입금자 이름 칸, 대화 답 카드.
// 값(거래처·금액·입금자명)은 main이 엔진 로컬 조회로 준 것을 그대로 그린다. 계산·판정은 하지 않는다(엔진 몫).
// 모든 고치기는 한 번 누르면 되고, 10초 동안 [되돌리기]가 뜬다(그 뒤에도 건 상세 기록에서 되돌린다, 09 §7.5).
// 결과·오류는 토스트 대신 이 화면 안 글로 남긴다(대표 2026-11-13). 한 덩어리에 주요 단추는 하나, 줄마다 붙는 단추는 조용한 단추다(v2.0).
import { atText, bigWon, btn, clockText, cpGroup, dayText, detailHead, emptyState, h, icon, iconBtn, josa, kstToday, listGroup, listRow, monthStep, note, num, pageBack, pageHero, pageTabs, replyOptions, shortWon, won as exactWon } from './shell-views.js';
import { actions, modal } from './shell-ui.js';
import { findBox, findIn } from './shell-lists.js';
import { accountInput, amountInput, amountOf, checkFields, dateInput, field, fieldBox, keys, LIMITS, onScreen, selectInput, textInput } from './fields.js';

const won = bigWon;
const md = (iso) => dayText(iso) ?? '—';
const BANKS = ['국민', '신한', '우리', '하나', '농협', '기업', '카카오뱅크', '토스뱅크', '케이뱅크', '새마을금고', '우체국', '수협', '부산', '아이엠뱅크', '경남', '광주', '전북', '제주', 'SC제일', '씨티', '신협', '기타'];
const ROLE_LABEL = { date: '거래일(시)', time: '시간', in: '입금', out: '출금', amount: '금액(한 칸)', kind: '입출 구분', balance: '잔액', payer: '입금자/보낸분', memo: '적요', counter_account: '상대 계좌' };
const METHOD_LABEL = { account: '계좌', cash: '현금', other_account: '다른 계좌', offset: '상계', other: '기타', fee: '수수료' };
export const BANK_ERR = {
  consent_required: '먼저 안내를 읽고 동의해 주세요.',
  duplicate_account: '이미 등록한 계좌예요.',
  bad_account_number: '계좌번호를 숫자로 6~20자리 넣어 주세요.',
  bad_bank: '은행을 골라 주세요.',
  preview_expired: '미리보기가 끝났어요. 파일을 다시 올려 주세요.',
  no_rows: '읽은 줄이 없어요. 열을 확인해 주세요.',
  unsupported_format: '엑셀(xlsx/xls)이나 CSV 파일을 올려 주세요.',
  password_required: '암호가 걸린 파일이에요. 은행에서 암호 없이 다시 내려받아 주세요.',
  profile_not_found: '내 사업장을 먼저 등록해 주세요.',
  already_undone: '이미 되돌렸어요.',
  mixed_counterparties: '한 입금은 한 거래처 건에만 붙일 수 있어요.',
  alias_conflict: '다른 거래처가 이미 쓰는 입금자 이름이에요.',
  txn_used_elsewhere: '이 입금은 다른 계산서에 맞춰져 있어요. 그 계산서에서 먼저 연결을 끊어 주세요.',
  receivable_settled: '그 건은 이미 다 받아서 되돌릴 수 없어요.',
  nothing_to_attach: '붙일 금액이 없어요.',
  account_not_found: '계좌를 골라 주세요.',
  bad_amount: '받은 금액을 확인해 주세요. 남은 돈보다 많을 수 없어요.',
  bad_date: '날짜를 다시 골라 주세요.',
  bad_alias: '이름을 두 글자 이상 넣어 주세요.',
  bad_holder: '예금주 이름을 확인해 주세요.',
  'source.not_linked': '이 계좌는 자동 연결이 안 돼 있어요. 거래내역 파일을 올려 주세요.',
  'source.not_available': '자동 연결을 지금 쓸 수 없어요. 거래내역 파일을 올려 주세요.',
};
/** 원천 연결 상태(원천 이름은 쓰지 않는다) */
const ACTION_LABEL = { attach: '입금을 연결했어요', detach: '연결을 끊었어요', reject: '이 건이 아니라고 했어요', mark_received: '받았다고 적었어요', close_fee: '차액을 수수료로 닫았어요', promise: '기다리는 날을 정했어요', exclude: '숨겼어요', undo: '되돌렸어요' };
const LINK_LABEL = { file_only: '파일로 올려요', auto_connected: '자동으로 가져와요' };
const SOURCE_ERR = {
  'source.pw_wrong': '계좌 비밀번호가 맞지 않아요. 다시 연결해 주세요.',
  'source.pw_locked': '은행에서 비밀번호를 막았어요. 은행에 전화해 풀어 주세요.',
  'source.not_member': '인터넷뱅킹에 가입돼 있지 않아요.',
  'source.needs_register': '빠른조회 등록이 풀렸어요. 다시 연결해 주세요.',
  'source.needs_user': '계좌 비밀번호를 넣어야 해요. 다시 연결해 주세요.',
  'source.login_unclear': '입력한 정보가 맞지 않는 것 같아요. 다시 연결해 주세요.',
  'source.site_changed': '지금은 못 가져왔어요. 거래내역 파일을 올려 주세요.',
  'source.bank_busy': '다른 일을 하는 중이에요. 끝나면 다시 눌러 주세요.',
  'source.too_many_rows': '거래가 많아 다 못 가져왔어요. 거래내역 파일을 올려 주세요.',
  'source.unavailable': '연결이 안 돼요. 인터넷을 확인하고 다시 해 주세요.',
};
const sourceErrText = (code) => SOURCE_ERR[code] ?? '새 거래내역을 못 가져왔어요. 넣어 둔 거래내역은 그대로예요. 다시 해 주세요.';
/** 원천의 하루 상한(오류 아님) */
const DAILY_TEXT = '오늘은 다 가져왔어요. 내일 다시 가져올 수 있어요.';
/** 방금 가져와서 이번엔 은행에 묻지 않았다(오류 아님). retryAt까지 남은 분 */
const soonText = (retryAt) => {
  const min = Math.max(1, Math.ceil((Date.parse(retryAt) - Date.now()) / 60_000));
  return Number.isFinite(min) ? `${min}분 뒤에 다시 할 수 있어요` : '조금 뒤에 다시 할 수 있어요';
};
const LOAD_FAIL = '받을 돈을 불러오지 못했어요.';
const REFRESH_STEP = { requested: '요청함', waiting: '은행 응답 기다리는 중', running: '받는 중' };

function statusText(v) {
  if (v.status === 'received') return v.via === 'auto' ? '입금 확인' : v.via === 'card' ? '카드로 냄' : v.via === null ? '영수 계산서' : v.offAccount ? `직접 받음(${METHOD_LABEL[v.offAccount] ?? '기타'})` : '직접 받음';
  return { unpaid: '못 받음', unknown: '입금 확인 전', partial: '일부 받음', waiting: '아직 기다려요', arrived: '입금 들어옴', excluded: '숨김' }[v.status];
}
const bucket = (v) => (v.status === 'arrived' || v.status === 'unknown' ? v.status : 'owed');

export function owedByCp(unpaid) {
  const m = new Map();
  for (const v of unpaid) {
    if (!v.counterpartyId || bucket(v) !== 'owed') continue;
    const d = m.get(v.counterpartyId) ?? { left: 0, late: false };
    d.left += v.remaining;
    d.late ||= v.overdue;
    m.set(v.counterpartyId, d);
  }
  return m;
}

/** main이 거절한 까닭이 칸 하나의 것이면 그 칸(data-field) 아래에 쓴다. 나머지는 폼 끝 한 줄. */
const ERR_FIELD = { bad_amount: 'amount', bad_date: 'on', bad_account_number: 'number', duplicate_account: 'number', bad_bank: 'bank', bad_alias: 'alias', bad_holder: 'holder' };
/** 화면 안 알림 한 줄(되돌리기 띠와 같은 모양): 아이콘 · 글 · 단추 0~2개. bad = 확인 필요 */
const bar = (text, { bad = false, action = null, attrs = {} } = {}) =>
  h('div', { class: `sx-note${bad ? ' is-attention' : ''}`, role: bad ? 'alert' : 'status', ...attrs }, icon(bad ? 'warn' : 'info'), h('div', {}, text), action);
/**
 * 폼 안에서 하나 고르기(v2.0: select 대신 답 후보 줄). 고른 줄은 실선 + 체크, 다시 눌러 바꿀 수 있다(저장 전이라 굳히지 않는다).
 * opts = [[값, 글]]. 많으면(거래처 수십 곳) 줄이 화면을 덮으므로 그때만 select를 쓴다.
 */
const PICK_MAX = 6;
const pickRows = (opts, value, onPick, attrs = {}) =>
  h(
    'div',
    { class: 'sx-replies bank-pick', role: 'radiogroup', ...attrs },
    ...opts.map(([k, label]) =>
      h('button', { type: 'button', class: `sx-reply${k === value ? ' is-picked' : ''}`, role: 'radio', 'aria-checked': String(k === value), 'data-pick': k, onclick: () => onPick(k) }, h('span', {}, label), k === value ? icon('check') : null),
    ),
  );

export function createBankScreen({ call, toast, rerender: draw, errText, counterparties, connectInChat, reconnectInChat, goReport, pop, setupTodo }) {
  const s = {
    tab: 'unpaid',
    data: null,
    loading: false,
    sel: null, // 고른 건 id
    detail: null,
    form: null, // { kind: 'received'|'promise'|'exclude', ... }
    formErr: null, // { where: 'form'|'account'|'import', text } 폼 안에 보이는 까닭
    notice: null, // { text, load?, fix?: 등록 할 일, retry?: [단추 글, 할 일] } 실패를 알리는 화면 위 한 줄
    preview: null, // 거래내역 미리보기(main)
    cols: null, // 열 고르기(사람이 고친 것)
    previewAccount: null,
    adding: null, // 계좌 추가 입력 { bank, number, alias }
    confirmDel: null, // [지우기]를 한 번 누른 계좌 id(그 줄이 확인 줄로 바뀐다)
    offer: null, // 별칭 제안 { name, counterpartyId, cpName }
    assign: null, // [이 거래처 입금으로] 연 입금 { id, cp, remember }
    mkey: null, // 맞춰 볼 입금에서 고른 줄 열쇠
    checks: new Map(), // 줄 열쇠 → 골랐는지(사람이 바꾼 것만. 나머지는 딱 맞는 입금만 골라 둔다)
    rpick: null, // 고른 입금의 후보 { id, i }
    undo: null, // { seq, text, until }
    busy: false,
    refreshing: {}, // 계좌 id → 최신화 진행(엔진 RefreshJob)
    q: '', // 거래처 찾기
    filter: 'open', // 목록 거르기: open | overdue | review | hidden
    view: 'list', // 보기: cal(달력) | list(목록)
    month: null, // 달력 달(YYYY-MM)
    day: null, // 달력에서 고른 날
    logFor: null, // 기록을 펼친 건 id
    got: null, // 받은 돈에서 고른 줄 id
    gotLog: null, // 받은 돈에서 펼친 기록 { id, events }
    pickOther: null, // [다른 입금 고르기]를 연 건 id
    side: 'recv', // recv(받을 돈) | got(받은 돈) | pay(낼 돈)
    cp: null, // 목록에서 고른 거래처 열쇠
    cpAll: false, // 거래처 표를 다 펼쳤는지
  };
  /** 거래처 상세(cpSection)는 받을 돈 화면 밖이라 토스트로 알린다 */
  const say = (e) => toast(BANK_ERR[errText(e)] ?? '처리하지 못했어요. 다시 해 주세요.');
  const errMsg = (e) => BANK_ERR[errText(e)] ?? '처리하지 못했어요. 다시 해 주세요.';
  const tell = (text, o = {}) => (s.notice = { text, ...o });
  /** 실패는 그 폼 안(where)의 그 칸 아래, 칸을 모르면 폼 끝 한 줄, 폼이 없으면 화면 위 알림 한 줄로 */
  const fail = (e, where) => (where ? (s.formErr = { where, text: errMsg(e), field: ERR_FIELD[errText(e)] ?? null }) : tell(errMsg(e)));
  const formMsg = (where) => (s.formErr?.where === where && !s.formErr.field ? h('p', { class: 'form-msg is-bad', role: 'alert' }, s.formErr.text) : null);
  /** 그 폼 그 칸의 까닭(field의 error) */
  const errAt = (where, f) => (s.formErr?.where === where && s.formErr.field === f ? s.formErr.text : null);

  /** 다시 그리면 DOM을 새로 만든다. 입력 중이던 칸(data-field)의 포커스와 커서를 지킨다([최신화] 진행이 1.5초마다 다시 그려도 칸에서 튕기지 않게) */
  const rerender = () => {
    const a = document.activeElement;
    const f = a?.closest?.('[data-view="bank"]') ? a.dataset.field : null;
    const at = f && typeof a.selectionStart === 'number' ? [a.selectionStart, a.selectionEnd] : null;
    draw();
    if (!f) return;
    const b = document.querySelector(`[data-view="bank"] [data-field="${f}"]`);
    if (!b || b === a) return;
    b.focus();
    if (at) {
      try {
        b.setSelectionRange(...at);
      } catch {
        // 커서를 못 두는 칸(날짜 등)은 포커스만
      }
    }
  };
  const focusLater = (sel) => setTimeout(() => document.querySelector(`[data-view="bank"] ${sel}`)?.focus({ focusVisible: false }), 0);

  async function load() {
    s.loading = true;
    try {
      s.data = await call('bank.overview');
      if (s.notice?.load) s.notice = null;
      for (const a of s.data?.accounts ?? []) if (a.refresh && !['done', 'failed'].includes(a.refresh.state) && !s.refreshing[a.id]) watchRefresh(a.id, a.refresh);
      if (s.sel) s.detail = await call('bank.receivable', { id: s.sel }).catch(() => null);
      const logged = s.gotLog && gotRows().find((x) => x.id === s.gotLog.id);
      s.gotLog = logged ? await readGotLog(logged).catch(() => null) : null;
    } catch (e) {
      const fix = errText(e) === 'profile_not_found' ? setupTodo('biz') : null;
      tell(BANK_ERR[errText(e)] ?? LOAD_FAIL, { load: true, fix, retry: ['다시 시도', refresh] });
    } finally {
      s.loading = false;
    }
  }
  const refresh = async () => {
    await load();
    rerender();
  };
  /** 고치기 하나: 부르고 → 되돌리기 띠(10초) → 다시 읽기. 성공하면 main 응답(없으면 true), 실패하면 null. where = 실패 까닭을 보일 폼. method가 함수면 그것이 부르고 { seqs }를 준다 */
  async function act(method, params, text, where) {
    if (s.busy) return null;
    s.busy = true;
    s.notice = null;
    s.formErr = null;
    let out = null;
    try {
      const r = typeof method === 'function' ? await method() : await call(method, params);
      const seq = r?.seq ?? r?.seqs?.[0];
      if (seq !== undefined && text) {
        s.undo = { seq, seqs: r.seqs ?? [seq], text, until: Date.now() + 10_000 };
        setTimeout(() => {
          if (s.undo && Date.now() >= s.undo.until) {
            s.undo = null;
            rerender();
          }
        }, 10_200);
      }
      out = r ?? true;
    } catch (e) {
      fail(e, where);
    } finally {
      s.busy = false;
    }
    await refresh();
    return out;
  }
  async function undoNow() {
    const u = s.undo;
    s.undo = null;
    if (!u) return;
    try {
      for (const seq of [...u.seqs].reverse()) await call('bank.undo', { seq });
      toast('되돌렸어요', 'done');
    } catch (e) {
      fail(e);
    }
    await refresh();
  }

  // ---- 파일 올리기 ----

  /** 미리보기가 끝났으면 올린 파일을 버리고 다시 올리게 한다 */
  const lostPreview = () => {
    s.preview = null;
    s.tab = 'unpaid';
    tell(BANK_ERR.preview_expired, { retry: ['파일 다시 올리기', pickStatement] });
  };
  async function pickStatement() {
    try {
      const p = await call('bank.pickStatement');
      if (!p) return;
      s.preview = p;
      s.cols = { ...p.mapping };
      s.previewAccount = p.suggestedAccountId ?? s.data?.accounts?.[0]?.id ?? null;
      s.tab = 'import';
      s.formErr = null;
      s.notice = null;
    } catch (e) {
      fail(e);
    }
    rerender();
  }
  async function repreview() {
    try {
      s.preview = await call('bank.previewStatement', { token: s.preview.token, columns: s.cols });
      s.formErr = null;
    } catch (e) {
      if (errText(e) === 'preview_expired') lostPreview();
      else fail(e, 'import');
    }
    rerender();
  }
  const openSide = (k) => Object.assign(s, { side: k, cp: null, sel: null, detail: null, form: null, filter: 'open', day: null, got: null, gotLog: null });
  async function commitStatement() {
    if (!s.previewAccount) {
      s.formErr = { where: 'import', text: '어느 계좌의 거래내역인지 골라 주세요.' };
      return rerender();
    }
    s.busy = true;
    s.formErr = null;
    rerender();
    try {
      const r = await call('bank.commitStatement', { token: s.preview.token, accountId: s.previewAccount, columns: s.cols });
      s.preview = null;
      openSide('recv');
      s.tab = 'unpaid';
      s.view = 'list';
      s.filter = r.match.review || r.match.unknown ? 'review' : 'open';
      s.notice = null;
      toast(r.newCount ? `거래내역 ${r.newCount}줄을 넣었어요` : '새 거래가 없어요', 'done');
    } catch (e) {
      if (errText(e) === 'preview_expired') lostPreview();
      else fail(e, 'import');
    } finally {
      s.busy = false;
    }
    await refresh();
  }
  const importedText = (r) => {
    const already = r.merged + r.purchase - r.purchaseCreated;
    return [`새로 ${r.created + r.purchaseCreated}건을 더했어요`, already ? `${already}건은 이미 있었어요` : null].filter(Boolean).join('. ');
  };
  async function pickInvoices() {
    try {
      const r = await call('bank.pickInvoices');
      if (!r) return;
      if (!r.ok) tell('발급 목록 칸(작성일자/승인번호/합계금액)을 찾지 못했어요. 홈택스 [내려받기] 파일인지 확인해 주세요.');
      else {
        s.notice = null;
        toast(`세금계산서 ${r.rows}건을 읽었어요. ${importedText(r)}`, 'done');
      }
    } catch (e) {
      fail(e);
    }
    await refresh();
  }

  // ---- 그리기 ----


  /** 받을 돈(매출) / 낼 돈(매입) 한 쪽의 값과 말. 낼 돈은 엔진 overview.payables(같은 모양) */
  const side = () => {
    const d = s.data ?? {};
    if (s.side === 'pay') {
      const p = d.payables ?? {};
      return { pay: true, unpaid: p.unpaid ?? [], done: p.paid ?? [], hidden: p.excluded ?? [], review: [], recent: p.recent ?? [], doneWord: '낸 돈', mark: '지급 처리', flow: '출금 내역', none: '아직 나간 돈이 없어요.', allDone: '낼 돈이 없어요.' };
    }
    return { pay: false, unpaid: d.unpaid ?? [], done: d.received ?? [], hidden: d.excluded ?? [], review: d.review ?? [], recent: d.recent ?? [], doneWord: '받은 돈', mark: '수금 처리', flow: '입금 내역', none: '아직 들어온 돈이 없어요.', allDone: '못 받은 돈이 없어요.' };
  };
  const gotRows = () => s.data?.got?.rows ?? [];
  const sumOf = (xs) => xs.reduce((t, x) => t + (x.method === 'offset' ? 0 : x.amount), 0);
  const monthGot = (ym) => sumOf(gotRows().filter((x) => x.day.startsWith(ym)));
  const monthSeen = (ym) => {
    const seen = s.data?.got?.seen;
    return !seen || seen.includes(ym) || ym > (s.data.summary?.today ?? kstToday()).slice(0, 7);
  };
  const UNSEEN = '확인 못 함';
  const plus = (n, text) => (n < 0 ? text(n) : `+${text(n)}`);
  /** 거래처 묶음 열쇠(거래처를 모르면 이름으로) */
  const cpKey = (v) => v.counterpartyId ?? `name:${v.cpName ?? ''}`;
  const owedOnly = (list) => list.filter((v) => bucket(v) === 'owed');
  const groupKey = (v) => (bucket(v) === 'owed' ? cpKey(v) : `${bucket(v)}:${cpKey(v)}`);
  const arrivedTxns = (sd) => new Set(sd.unpaid.filter((v) => v.arrival).map((v) => v.arrival.txnId));
  /** 못 받은 건을 거래처로 묶는다. 건은 엔진이 기한 이른 순으로 주므로 첫 건이 가장 늦은 건 */
  const groups = (list) => {
    const m = new Map();
    for (const v of list) {
      const k = groupKey(v);
      const g = m.get(k) ?? { key: k, cp: cpKey(v), bucket: bucket(v), name: v.cpName ?? '거래처 미상', items: [], remaining: 0 };
      g.items.push(v);
      g.remaining += v.remaining;
      m.set(k, g);
    }
    return [...m.values()];
  };
  /** 만 원 단위 짧은 금액(달력 칸) */
  const man = (n) => shortWon(n).replace(/원$/, '');
  /** 연결된 금액(입금에서 아직 안 붙은 것을 뺀 것) */
  const used = (t) => t.amount - (t.unallocated ?? 0);
  const gotOf = (sd) => {
    const arrived = arrivedTxns(sd);
    return (t) => used(t) + (arrived.has(t.id) ? (t.unallocated ?? 0) : 0);
  };

  const nothingYet = () => {
    const sd = side();
    return !sd.unpaid.length && !sd.done.length && !sd.review.length && !(s.side === 'got' && gotRows().length);
  };

  function nothingYetView() {
    const sd = side();
    const sum = s.data.summary;
    const fetched = !!sum.hometaxAt;
    const [title, sub] = !fetched
      ? sd.pay
        ? ['홈택스 자료를 받으면 낼 돈이 보여요', null]
        : [`홈택스 자료를 받으면 ${s.side === 'got' ? '받은 돈' : '받을 돈'}이 보여요`, null]
      : sd.pay
        ? ['매입 세금계산서가 없어요', '세금계산서를 받으면 낼 날과 출금을 여기서 챙겨요.']
        : ['발급한 세금계산서가 없어요', '세금계산서를 발급하면 받을 날과 입금을 여기서 챙겨요.'];
    return emptyState(
      title,
      sub,
      h(
        'div',
        { class: 'sx-actions' },
        fetched ? null : btn('홈택스 자료 받기', goReport, 'sx-btn-primary', { 'data-act': 'bank-hometax' }),
        sum.hasAccounts ? null : btn('계좌 연결', openConnect, fetched ? 'sx-btn-primary' : '', { 'data-act': 'bank-go-accounts' }),
        accountsBtn(),
      ),
      { 'data-bank-empty': fetched ? 'none' : 'unfetched' },
    );
  }

  /** 계좌가 없거나 아직 보일 돈이 없어도 계좌 관리로 가는 길은 늘 둔다. 파일로 쓸 계좌는 거기서만 더할 수 있다 */
  const toAccounts = () => ((s.tab = 'accounts'), (s.sel = null), (s.detail = null), rerender());
  const accountsBtn = () => btn('계좌 관리', toAccounts, 'sx-btn-quiet', { 'data-bank-tab': 'accounts' });

  function head() {
    const pickSide = (k) => (openSide(k), rerender());
    return pageTabs([['recv', '받을 돈'], ['got', '받은 돈'], ['pay', '낼 돈']], s.side, pickSide, ...(s.data && s.tab === 'unpaid' && !nothingYet() ? [...sourceActs(), viewSwitch()] : []));
  }

  function sourceActs() {
    const d = s.data;
    const accounts = d?.accounts ?? [];
    const sum = d?.summary;
    const open = pop.open() === 'bank-file';
    const run = (fn) => () => (pop.toggle(null), void fn());
    const menu = h(
      'div',
      { class: 'bank-menu', role: 'menu', hidden: open ? null : '' },
      accounts.length ? h('button', { type: 'button', role: 'menuitem', 'data-act': 'bank-statement', onclick: run(pickStatement) }, h('b', {}, '은행 거래내역 파일')) : null,
      h('button', { type: 'button', role: 'menuitem', 'data-act': 'bank-invoices', onclick: run(pickInvoices) }, h('b', {}, '홈택스 발급목록 파일')),
    );
    const right = !d
      ? []
      : [
          refreshBtn(accounts),
          !sum?.hasAccounts ? h('span', { class: 'bank-basis', 'data-bank-basis': '' }, '통장을 연결하면 보여요') : sum?.stale && sum.latestDay ? h('span', { class: 'bank-basis is-attention', 'data-bank-basis': '' }, `${md(sum.latestDay)}까지만 반영`) : null,
          sum?.hasAccounts ? null : btn('계좌 연결', openConnect, '', { 'data-act': 'bank-go-accounts' }),
          accountsBtn(),
          h('div', { class: 'bank-menu-wrap ls-pop', 'data-pop': 'bank-file' }, btn('파일 올리기', () => pop.toggle('bank-file'), 'sx-btn-quiet', { 'aria-haspopup': 'menu', 'aria-expanded': String(open), 'data-act': 'bank-file-menu' }), menu),
        ];
    return right;
  }

  function refreshBtn(accounts) {
    const auto = accounts.filter((a) => a.linkState !== 'file_only');
    if (!auto.length) return null;
    const last = auto.map((a) => a.lastImportAt).filter(Boolean).sort().at(-1);
    const busy = auto.some((a) => s.refreshing[a.id]);
    const broken = auto.find((a) => a.linkState === 'auto_error');
    if (broken) return h('span', { class: 'bank-refresh-slot' }, reconnectBtn(broken));
    const today = last && new Date(last).toDateString() === new Date().toDateString();
    const button = h(
      'button',
      { type: 'button', class: 'sx-btn sx-btn-quiet bank-refresh', 'aria-label': '새로고침', 'data-act': 'bank-refresh', disabled: busy, onclick: () => refreshAll(auto) },
      last ? (today ? clockText(last) : atText(last)) : null,
      busy ? h('span', { class: 'pair-spin' }) : icon('refresh'),
    );
    return h('span', { class: 'bank-refresh-slot' }, button);
  }

  const reconnectBtn = (a) => btn('다시 연결', () => reconnectInChat(a), 'sx-btn-primary', { 'data-act': 'bank-reconnect', title: sourceErrText(a.linkError), disabled: !!s.refreshing[a.id] });

  async function refreshAll(auto) {
    for (const a of auto) await startRefresh(a.id);
  }

  /** 줄 아래 작은 글: 상태와 기한을 한 마디로 */
  const invSub = (v) => {
    if (v.status === 'received') return statusText(v);
    if (v.status === 'excluded') return v.excludedOn ? `${md(v.excludedOn)} 숨김` : '숨김';
    if (v.status === 'arrived') return `${md(v.arrival.day)} 입금 들어옴`;
    if (v.status === 'unknown') return '입금 확인 전';
    if (v.status === 'waiting' && v.promisedOn) return `${md(v.promisedOn)} 예정`;
    if (v.status === 'partial') return v.overdue ? `일부, ${-v.dueIn}일 지남` : '일부 받음';
    return v.overdue ? `${-v.dueIn}일 지남` : v.dueIn === 0 ? '오늘까지' : v.dueOn ? `${md(v.dueOn)}까지` : '기한 없음';
  };

  /** 보기 바꾸기(달력, 목록) */
  const viewSwitch = () =>
    h(
      'div',
      { class: 'sx-seg', role: 'group', 'aria-label': '보기' },
      ['cal', 'list'].map((k) => h('button', { type: 'button', class: s.view === k ? 'is-on' : null, 'aria-pressed': String(s.view === k), 'data-bank-view': k, onclick: () => ((s.view = k), rerender()) }, k === 'cal' ? '달력' : '목록')),
    );

  function hero(sd, today) {
    const sum = s.data?.summary;
    const own = sd.pay ? sum?.payable : sum;
    const remaining = own?.unpaidTotal ?? 0;
    const overdue = own?.overdueTotal ?? 0;
    const unsure = own?.unconfirmedCount ?? 0;
    const linked = gotOf(sd);
    const got = sd.pay ? sd.recent.filter((t) => t.day.startsWith(today.slice(0, 7))).reduce((a, t) => a + linked(t), 0) : 0;
    return pageHero(
      remaining > 0 ? `${won(remaining)} 남았어요` : unsure > 0 ? `${sd.pay ? '낼 돈' : '받을 돈'} ${unsure}건, 입금 확인 전` : sd.allDone.replace(/\.$/, ''),
      [overdue > 0 ? ['그중 기한 지남', won(overdue), 'late'] : null, sd.pay && (sum?.hasAccounts || got) ? [`이번 달 ${sd.doneWord}`, won(got)] : null].filter(Boolean),
    );
  }

  function gotHero(today) {
    const month = today.slice(0, 7);
    const [y, m] = month.split('-').map(Number);
    const lastMonth = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
    const now = monthGot(month);
    const before = monthGot(lastMonth);
    const title = !monthSeen(month) ? `이번 달 받은 돈 ${UNSEEN}` : now ? `이번 달 ${won(now)} 받았어요` : '이번 달 받은 돈이 없어요';
    const last = !monthSeen(lastMonth) ? UNSEEN : before || s.data?.summary?.hasAccounts ? won(before) : null;
    return pageHero(title, last ? [['지난달', last]] : []);
  }

  // ---- 맞춰 볼 입금: 딱 맞음(미리 골라 둠) · 봐 주세요 · 모름. 고른 것을 한 번에 맞춘다 ----

  /** 입금 하나(나눠 들어온 묶음은 묶음 하나)가 한 줄. kind: exact(입금 들어옴, fee = 수수료 빼고) | split | cand | unknown. accept = [[입금 id, 건 id들, 차액 수수료]], 없으면 고를 수 없다 */
  function matchItems(d = s.data ?? {}) {
    const unpaid = d.unpaid ?? [];
    const review = d.review ?? [];
    const byId = new Map(unpaid.map((v) => [v.id, v]));
    const byTxn = new Map(review.map((t) => [t.id, t]));
    const left = (ids) => ids.reduce((n, id) => n + (byId.get(id)?.remaining ?? 0), 0);
    const seen = new Set();
    const out = [];
    for (const v of unpaid) {
      const a = v.status === 'arrived' ? v.arrival : null;
      if (!a || seen.has(a.txnId)) continue;
      seen.add(a.txnId);
      const fee = a.fit === 'fee';
      const txn = { id: a.txnId, day: a.day, amount: a.amount, payer: a.payer, bank: a.bank, accountLast4: a.accountLast4 };
      out.push({ key: a.txnId, kind: 'exact', fee, v, bills: a.receivableIds.map((id) => byId.get(id)).filter(Boolean), txns: [txn], name: v.cpName ?? '거래처 미상', day: a.day, amount: a.amount, payer: a.otherPayer, gap: left(a.receivableIds) - a.amount, def: true, named: true, accept: [[a.txnId, a.receivableIds, fee]] });
    }
    for (const sp of d.splits ?? []) {
      const v = byId.get(sp.receivableId);
      const ts = sp.txnIds.map((id) => byTxn.get(id));
      if (!v || ts.some((t) => !t)) continue;
      for (const t of ts) seen.add(t.id);
      const txns = ts.map((t) => ({ ...t, amount: t.unallocated })).sort((x, y) => (x.day < y.day ? -1 : 1));
      out.push({ key: `split:${v.id}`, kind: 'split', v, bills: [v], txns, name: v.cpName ?? '거래처 미상', day: txns.at(-1).day, amount: txns.reduce((n, t) => n + t.amount, 0), payer: sp.otherPayer, gap: 0, def: false, named: sp.named, accept: txns.map((t) => [t.id, [v.id], false]) });
    }
    for (const t of review) {
      if (seen.has(t.id)) continue;
      const c = t.candidates[0];
      const one = t.candidates.length === 1;
      const base = { key: t.id, t, txns: [{ ...t, amount: t.unallocated }], day: t.day, amount: t.unallocated, def: false };
      if (!c) out.push({ ...base, kind: 'unknown', bills: [], name: t.payer ?? '이름 없는 입금', gap: 0, accept: null });
      else out.push({ ...base, kind: 'cand', c, bills: c.receivableIds.map((id) => byId.get(id)).filter(Boolean), name: (one ? c.cpName : null) ?? t.payer ?? '이름 없는 입금', payer: one && c.cpName ? c.otherPayer : null, gap: one ? left(c.receivableIds) - t.unallocated : 0, named: c.named, accept: one ? [[t.id, c.receivableIds, c.fit === 'fee']] : null });
    }
    return out.sort((x, y) => (x.day < y.day ? 1 : x.day > y.day ? -1 : 0));
  }
  /** 대화에서 먼저 물을 입금(ADR-111). picks = 맞는 계산서가 둘 이상일 때만. 다른 입금이 이미 들어온 건은 그 입금부터 묻는다 */
  async function asks() {
    const d = await call('bank.overview');
    const byId = new Map((d.unpaid ?? []).map((v) => [v.id, v]));
    const free = (txnId) => (c) => c.receivableIds.every((id) => [undefined, txnId].includes(byId.get(id)?.arrival?.txnId));
    const fits = new Map((d.recent ?? []).map((t) => [t.id, t.candidates.some((c) => c.held) ? [] : t.candidates.filter(free(t.id))]));
    return matchItems({ ...d, review: (d.review ?? []).map((t) => ({ ...t, candidates: fits.get(t.id) })) })
      .filter((x) => x.kind !== 'unknown')
      .map((x) => {
        const cs = x.kind === 'split' ? [] : fits.get(x.key).filter((c) => x.kind === 'cand' || c.fit === x.v.arrival.fit);
        const first = x.kind === 'exact' ? cs.find((c) => c.receivableIds[0] === x.v.id) : cs[0];
        const many = cs.length > 1 && !!first;
        const same = many && new Set(cs.map((c) => c.cpName)).size === 1;
        const picks = cs.map((c) => {
          const amount = c.receivableIds.reduce((n, id) => n + byId.get(id).remaining, 0);
          return { ids: c.receivableIds, name: same ? null : c.cpName, day: c.writtenOn, amount, gap: amount - x.amount, fee: c.fit === 'fee', first: c === first };
        });
        const key = JSON.stringify([x.txns.map((t) => [t.id, t.amount]), many ? picks.map((p) => [p.ids, p.amount]) : [x.accept, x.gap]]);
        return { key, name: same ? first.cpName : x.name, payer: same ? first.otherPayer : x.payer, txns: x.txns, amount: x.amount, bills: x.bills, gap: x.gap, accept: x.accept, picks: many ? picks.sort((a, b) => (a.day < b.day ? -1 : 1)) : null };
      });
  }
  const ARRIVED_KINDS = new Set(['exact', 'split']);
  const isOn = (x) => !!x.accept && (s.checks.has(x.key) ? s.checks.get(x.key) : x.def);
  const setOn = (xs, on, one = false) => {
    for (const x of xs) if (x.accept && (x.named || !on || one)) s.checks.set(x.key, on);
    rerender();
  };
  /** 고를 수 있는 줄들의 상태: on | off | some, 고를 줄이 없으면 null */
  const stateOf = (xs) => {
    const ys = xs.filter((x) => x.accept && x.named);
    const n = ys.filter(isOn).length;
    return !ys.length ? null : n === 0 ? 'off' : n === ys.length ? 'on' : 'some';
  };
  const chkBox = (state, label, onclick) =>
    h('button', { type: 'button', class: 'bank-chk', role: 'checkbox', 'aria-checked': state === 'some' ? 'mixed' : String(state === 'on'), 'aria-label': label, onclick }, h('span', { class: 'sx-chk' }, state === 'on' ? icon('check') : state === 'some' ? icon('minus') : ''));
  const noBox = () => h('span', { class: 'bank-chk', 'aria-hidden': 'true' });
  /** short = 전체 목록(계산서 장 수), 아니면 맞춰 볼 입금(계산서 날짜) */
  const itemSub = (x, short) => {
    const many = x.kind === 'cand' && x.t.candidates.length > 1;
    const tail =
      x.kind === 'split' ? [`${x.txns.length}번에 나눠 들어옴`, 'attention']
      : many ? [`후보 ${x.t.candidates.length}건`, 'attention']
      : x.fee ? `수수료 ${won(x.gap)}`
      : x.gap > 0 ? [`${won(x.gap)} 덜 들어옴`, 'attention']
      : x.gap < 0 ? [`${won(-x.gap)} 더 들어옴`, 'attention']
      : !x.bills.length ? null
      : short ? `${x.bills.length}건`
      : x.bills.length > 1 ? `계산서 ${x.bills.length}장`
      : `${md(x.bills[0].writtenOn)} 계산서`;
    return [x.payer ? [`${md(x.day)} ${x.payer} 입금`, 'payer'] : `${md(x.day)} 입금`, tail];
  };
  const openItem = (x) => () => ((s.mkey = x.key), (s.cp = null), (s.sel = null), (s.detail = null), (s.form = null), (s.assign = null), rerender());
  const itemRow = (x, on, short = false, boxed = true) =>
    h(
      'div',
      { class: on ? 'bank-crow is-on' : 'bank-crow', role: 'listitem' },
      x.accept ? chkBox(isOn(x) ? 'on' : 'off', `${x.name} 고르기`, () => setOn([x], !isOn(x), true)) : boxed ? noBox() : null,
      listRow({ name: x.name, sub: itemSub(x, short), end: won(x.amount), on, onclick: openItem(x), attrs: { 'data-bank-match': x.key, 'data-bank-kind': x.kind } }),
    );
  const checkGroup = (title, xs, first) => {
    const st = stateOf(xs);
    return h('div', { class: `pg-group bank-cgroup${first ? ' is-first' : ''}`, role: 'presentation' }, st ? chkBox(st, `${title} 모두 고르기`, () => setOn(xs, st !== 'on')) : noBox(), h('b', {}, title));
  };
  function bulkBar(xs) {
    const on = xs.filter(isOn);
    if (!on.length) return null;
    return h(
      'div',
      { class: 'bank-bulk', 'data-bank-bulk': '' },
      h('span', {}, h('span', { class: 'bank-bulk-k' }, '고른 입금 '), h('b', {}, won(on.reduce((n, x) => n + x.amount, 0)))),
      h('span', { class: 'bank-bulk-acts' }, btn(`${on.length}건 맞아요`, () => acceptItems(on), 'sx-btn-primary', { 'data-act': 'bank-bulk-yes' }), btn('선택 풀기', () => setOn(xs, false), '', { 'data-act': 'bank-bulk-clear' })),
    );
  }
  async function acceptItems(xs) {
    const items = xs.flatMap((x) => x.accept.map(([t, ids, fee]) => `${t}>${ids.join(',')}>${fee ? 1 : 0}`)).join(';');
    const r = await act('bank.acceptMany', { items }, xs.length === 1 ? `${xs[0].name} 건을 맞췄어요` : `${xs.length}건 맞췄어요`);
    if (r) {
      for (const x of xs) s.checks.delete(x.key);
      s.mkey = null;
    }
    rerender();
  }
  const findItems = (xs, q) => findIn(xs, q, (x) => [x.name, ...x.txns.map((t) => t.payer)]);
  const find = () => findBox({ value: s.q, placeholder: '거래처 찾기', label: '거래처 찾기', field: 'bank-find', onInput: (v) => ((s.q = v), rerender()) });

  // ---- 목록 보기: 숫자 셋 → 왼쪽 거래처, 오른쪽 고른 거래처(또는 고른 건) ----

  function listView() {
    const d = s.data;
    const sd = side();
    const today = d?.summary?.today ?? kstToday();
    const q = s.q.trim().toLowerCase();
    const items = sd.pay ? [] : matchItems();
    const arrivals = items.filter((x) => ARRIVED_KINDS.has(x.kind));
    const splitIds = new Set(arrivals.filter((x) => x.kind === 'split').map((x) => x.v.id));
    const rank = (g) => (g.items.some((v) => v.overdue) ? 0 : { owed: 1, unknown: 2 }[g.bucket]);
    const all = groups(sd.unpaid.filter((v) => v.status !== 'arrived' && !splitIds.has(v.id))).sort((a, b) => rank(a) - rank(b));
    const late = all.filter((g) => g.items.some((v) => v.overdue));
    const base = s.filter === 'overdue' ? late : all;
    const list = findIn(base, q, (g) => [g.name]);
    const arr = s.filter === 'open' ? findItems(arrivals, q) : [];
    const hiddenGroups = groups(sd.hidden);
    const pick = (f) => () => ((s.filter = f), (s.cp = null), (s.sel = null), (s.mkey = null), (s.detail = null), (s.form = null), rerender());
    const chip = (f, label, n, tab, then = null) =>
      h('button', { type: 'button', class: s.filter === f ? 'is-on' : null, 'aria-pressed': String(s.filter === f), 'data-bank-tab': tab, onclick: () => (pick(f)(), then?.()) }, label, h('span', {}, ` ${n}`));
    const openCp = (g) => {
      s.cp = g.key;
      s.cpAll = false;
      s.mkey = null;
      // 건이 하나면 거래처 단계를 건너뛰고 그 건을 바로 연다
      if (g.items.length === 1) void select(g.items[0].id, true);
      else {
        s.sel = null;
        s.detail = null;
        s.form = null;
        rerender();
      }
    };
    let rows;
    let right = null;
    let bulk = null;
    let top = find();
    if (s.filter === 'review') {
      const shown = findItems(items, q);
      const on = shown.find((x) => x.key === s.mkey) ?? shown[0] ?? null;
      const st = stateOf(shown);
      if (st) top = h('div', { class: 'bank-all' }, chkBox(st, '모두 고르기', () => setOn(shown, st !== 'on')), h('span', { class: 'bank-all-t' }, '전체 선택'), find());
      const parts = [
        ['딱 맞아요', shown.filter((x) => x.kind === 'exact')],
        ['봐 주세요', shown.filter((x) => x.kind === 'split' || x.kind === 'cand')],
        ['어디 돈인지 몰라요', shown.filter((x) => x.kind === 'unknown')],
      ].filter(([, xs]) => xs.length);
      rows = shown.length
        ? h('div', { class: 'bank-items pg-rows', role: 'list', 'data-bank-review': '' }, ...parts.flatMap(([title, xs], i) => [listGroup(title, i === 0), ...xs.map((x) => itemRow(x, x === on, false, !!st))]))
        : h('p', { class: 'bank-none bank-items-empty' }, q ? `'${s.q}' 입금이 없어요.` : '맞춰 볼 입금이 없어요.');
      right = on ? matchPane(on) : null;
      bulk = bulkBar(shown);
    } else if (s.filter === 'hidden') {
      const shown = findIn(hiddenGroups, q, (g) => [g.name]);
      const on = s.cp ?? shown[0]?.key ?? null;
      rows = shown.length
        ? h(
            'div',
            { class: 'bank-items pg-rows', role: 'list' },
            listGroup('숨김', true),
            ...shown.map((g) => listRow({ name: g.name, sub: [`${md(g.items[0].writtenOn)} 발급`, `${g.items.length}건`], end: [won(g.remaining), 'dim'], on: on === g.key, onclick: () => openCp(g), attrs: { role: 'listitem', 'data-bank-cust': g.key, 'data-bank-row': g.items.length === 1 ? g.items[0].id : null, 'data-bank-status': 'excluded' } })),
          )
        : h('p', { class: 'bank-none bank-items-empty' }, q ? `'${s.q}' 거래처가 없어요.` : '숨긴 계산서가 없어요.');
      const g = shown.find((x) => x.key === on);
      right = s.sel ? detailCard(g && g.items.length > 1 ? g : null) : g ? cpCard(g, sd) : null;
    } else {
      const mOn = !s.cp && !s.sel ? (arr.find((x) => x.key === s.mkey) ?? arr[0] ?? null) : null;
      const on = mOn ? null : (s.cp ?? list[0]?.key ?? null);
      rows = list.length || arr.length
        ? h('div', { class: 'bank-items pg-rows', role: 'list' }, ...cpRows(list, on, openCp, base === late, arr, mOn))
        : q || s.filter === 'overdue' ? h('p', { class: 'bank-none bank-items-empty' }, q ? `'${s.q}' 거래처가 없어요.` : '기한 지난 곳이 없어요.') : null;
      if (mOn) right = matchPane(mOn);
      else if (list.length) {
        const g = all.find((x) => x.key === on);
        right = s.sel ? detailCard(g && g.items.length > 1 ? g : null) : g ? cpCard(g, sd) : null;
      }
      bulk = bulkBar(arr);
    }
    const left = h(
      'section',
      { class: 'bank-list pg-list', 'aria-label': s.filter === 'review' ? '맞춰 볼 입금' : s.filter === 'hidden' ? '숨긴 계산서' : '거래처' },
      h(
        'div',
        { class: 'ls-chips', role: 'group', 'aria-label': '거르기' },
        chip('open', '전체', all.length + arrivals.length, 'unpaid'),
        chip('overdue', '기한 지남', late.length, null),
        items.length || s.filter === 'review' ? chip('review', '맞춰 볼 입금', items.length, 'review') : null,
        hiddenGroups.length || s.filter === 'hidden' ? chip('hidden', '숨김', sd.hidden.length, 'hidden', () => hiddenGroups[0] && openCp(hiddenGroups[0])) : null,
      ),
      top,
      rows,
      bulk,
    );
    return [hero(sd, today), h('div', { class: 'pg-split' }, left, h('section', { class: 'pg-detail', 'aria-label': right ? '고른 거래처' : '상세' }, right))];
  }

  const stat = (v) => (v.overdue ? [invSub(v), 'late'] : invSub(v));
  const rowSub = (v) => (v.status === 'unknown' ? `${md(v.writtenOn)} 작성` : stat(v));

  function cpRows(list, on, openCp, lateOnly, arr = [], mOn = null) {
    const boxed = arr.length > 0;
    const row = (g) => {
      const worst = g.items[0];
      const r = listRow({
        name: g.name,
        sub: [rowSub(worst), g.items.length > 1 ? `${g.items.length}건` : null],
        end: g.bucket === 'owed' ? won(g.remaining) : [won(g.remaining), 'dim'],
        on: on === g.key,
        onclick: () => openCp(g),
        attrs: { role: boxed ? null : 'listitem', 'data-bank-cust': g.key, 'data-bank-row': g.items.length === 1 ? worst.id : null, 'data-bank-status': worst.status },
      });
      return boxed ? h('div', { class: on === g.key ? 'bank-crow is-on' : 'bank-crow', role: 'listitem' }, noBox(), r) : r;
    };
    const part = (test) => groups(list.filter((g) => g.bucket === 'owed').flatMap((g) => g.items.filter(test)));
    const late = part((v) => v.overdue);
    const rest = lateOnly ? [] : part((v) => !v.overdue);
    const unknown = lateOnly ? [] : list.filter((g) => g.bucket === 'unknown');
    const parts = [
      ['기한 지남', late],
      [late.length || arr.length || unknown.length ? '기다리는 중' : '전체', rest],
      ['입금 확인 전', unknown],
    ].filter(([, gs]) => gs.length);
    const head = arr.length ? [checkGroup('입금 들어옴', arr, true), ...arr.map((x) => itemRow(x, x === mOn, true))] : [];
    return [...head, ...parts.flatMap(([title, gs], i) => [boxed ? h('div', { class: 'pg-group bank-cgroup', role: 'presentation' }, noBox(), h('b', {}, title)) : listGroup(title, i === 0), ...gs.map(row)])];
  }

  function cpCard(g, sd) {
    const doneHere = sd.done.filter((v) => cpKey(v) === g.cp).reduce((t, v) => t + v.total, 0) + g.items.reduce((t, v) => t + (v.received ?? 0), 0);
    const shown = s.cpAll ? g.items : g.items.slice(0, 8);
    const worst = g.items[0];
    return [
      h('div', { 'data-bank-cpcard': g.key }, detailHead(g.name, won(g.remaining), worst.overdue ? [invSub(worst), 'late'] : invSub(worst), doneHere > 0 ? `${sd.doneWord} ${won(doneHere)}` : null)),
      h(
        'div',
        { class: 'pg-lines', role: 'list', 'aria-label': '계산서' },
        listGroup('계산서', true),
        ...shown.map((v) => listRow({ name: v.item ?? '품목 없음', sub: [md(v.writtenOn), stat(v)], end: won(v.remaining), onclick: () => select(v.id, true), attrs: { role: 'listitem', 'data-bank-row': v.id, 'data-bank-status': v.status } })),
      ),
      g.items.length > shown.length ? btn(`나머지 ${g.items.length - shown.length}건 보기`, () => ((s.cpAll = true), rerender()), 'sx-btn-text bank-more', { 'data-act': 'bank-cp-all' }) : null,
    ];
  }

  // ---- 달력 보기: 달력(받을 돈은 받기로 한 돈, 받은 돈은 들어온 돈, 낼 돈은 둘 다) + 고른 날 ----

  function calView() {
    const d = s.data;
    const sd = side();
    const today = d?.summary?.today ?? kstToday();
    const ym = s.month ?? today.slice(0, 7);
    const [y, m] = ym.split('-').map(Number);
    const shift = (n) => () => {
      const t = new Date(Date.UTC(y, m - 1 + n, 1));
      s.month = t.toISOString().slice(0, 7);
      s.day = null;
      rerender();
    };
    const dueOf = (v) => v.promisedOn ?? v.dueOn;
    const got = s.side === 'got';
    const linked = gotOf(sd);
    const owed = got ? [] : owedOnly(sd.unpaid);
    const due = got ? [] : sd.unpaid.filter((v) => bucket(v) !== 'arrived');
    const sure = (v) => bucket(v) === 'owed';
    const toGot = (x) => () => ((s.view = 'list'), (s.q = ''), (s.got = x.id), rerender());
    const flows = got
      ? gotRows().filter((x) => x.method !== 'offset').map((x) => ({ day: x.day, amount: x.amount, name: gotName(x), sub: [x.otherPayer || x.from !== 'bank' ? gotHow(x) : null, x.confirmed ? null : UNSURE], onclick: toGot(x) }))
      : sd.pay ? sd.recent.filter((t) => linked(t) > 0).map((t) => ({ day: t.day, amount: linked(t), name: t.payer ?? '이름 없음' })) : [];
    const inMap = new Map();
    const dueMap = new Map();
    for (const t of flows) if (t.day.startsWith(ym)) inMap.set(t.day, (inMap.get(t.day) ?? 0) + t.amount);
    for (const v of due) {
      const k = dueOf(v);
      if (!k?.startsWith(ym)) continue;
      const c = dueMap.get(k) ?? { sum: 0, sure: 0 };
      dueMap.set(k, { sum: c.sum + v.remaining, sure: c.sure + (sure(v) ? v.remaining : 0) });
    }
    const monthDue = owed.filter((v) => dueOf(v)?.startsWith(ym)).reduce((t, v) => t + v.remaining, 0);
    const monthUnsure = due.filter((v) => !sure(v) && dueOf(v)?.startsWith(ym)).length;
    const monthText = got ? (monthSeen(ym) ? won(monthGot(ym)) : UNSEEN) : !monthUnsure ? won(monthDue) : monthDue ? `${won(monthDue)}, 입금 확인 전 ${monthUnsure}건` : `${monthUnsure}건, 입금 확인 전`;
    const monthOf = (n) => new Date(Date.UTC(y, m - 1 + n, 1)).getUTCMonth() + 1;
    const first = new Date(Date.UTC(y, m - 1, 1));
    const lead = (first.getUTCDay() + 6) % 7;
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const pickDay = s.day ?? (today.startsWith(ym) ? today : null);
    const cells = [];
    for (let i = 0; i < lead; i++) cells.push(h('span', { class: 'bank-day is-out' }));
    for (let n = 1; n <= days; n++) {
      const iso = `${ym}-${String(n).padStart(2, '0')}`;
      cells.push(
        h(
          'button',
          { type: 'button', class: `bank-day${iso === today ? ' is-today' : ''}${pickDay === iso ? ' is-on' : ''}`, 'data-bank-day': iso, 'aria-pressed': String(pickDay === iso), onclick: () => ((s.day = iso), rerender()) },
          h('span', { class: 'bank-day-n' }, String(n)),
          inMap.get(iso) ? h('span', { class: 'bank-day-v is-in' }, plus(inMap.get(iso), man)) : null,
          dueMap.get(iso) ? h('span', { class: `bank-day-v${!dueMap.get(iso).sure ? ' is-unsure' : iso < today ? ' is-late' : ''}` }, man(dueMap.get(iso).sum)) : null,
        ),
      );
    }
    while (cells.length % 7) cells.push(h('span', { class: 'bank-day is-out' }));
    const weeks = [];
    for (let i = 0; i < cells.length; i += 7) weeks.push(h('div', { class: 'bank-week' }, ...cells.slice(i, i + 7)));
    const toCp = (v) => () => {
      s.view = 'list';
      s.filter = 'open';
      s.q = '';
      s.cp = groupKey(v);
      s.cpAll = false;
      const g = groups(sd.unpaid).find((x) => x.key === s.cp);
      if (g?.items.length === 1) void select(g.items[0].id, true);
      else {
        s.sel = null;
        s.detail = null;
        rerender();
      }
    };
    const dueList = pickDay ? due.filter((v) => dueOf(v) === pickDay) : [];
    const inList = pickDay ? flows.filter((t) => t.day === pickDay) : [];
    const past = pickDay && pickDay < today && dueList.some(sure);
    const dueSum = dueList.reduce((t, v) => t + v.remaining, 0);
    const inSum = sumOf(inList);
    const dueWord = sd.pay ? '낼 돈' : '받을 돈';
    const inWord = sd.pay ? '나간 돈' : '받은 돈';
    return [
      got ? gotHero(today) : hero(sd, today),
      h(
        'div',
        { class: 'pg-split' },
        h(
          'section',
          { class: 'pg-list bank-cal', 'aria-label': `${m}월 달력` },
          h(
            'div',
            { class: 'pg-list-hd' },
            monthStep(`${y}년 ${m}월`, { label: `${monthOf(-1)}월 보기`, onclick: shift(-1) }, { label: `${monthOf(1)}월 보기`, onclick: shift(1) }, 'bank-month'),
            h('span', { class: 'pg-hero-sub' }, h('span', {}, h('span', { class: 'k' }, `${m}월에 ${got ? inWord : dueWord}`), ' ', h('b', {}, monthText))),
          ),
          h('div', { class: 'bank-cal-hd' }, ...['월', '화', '수', '목', '금', '토', '일'].map((w) => h('span', {}, w))),
          h('div', { class: 'bank-cal-grid' }, ...weeks),
        ),
        h(
          'section',
          { class: 'pg-detail', 'aria-label': pickDay ? md(pickDay) : '날짜' },
          pickDay
            ? [
                detailHead(md(pickDay), dueSum ? won(dueSum) : inSum ? plus(inSum, won) : null, past && dueSum ? ['기한 지남', 'late'] : null),
                dueList.length
                  ? h('div', { class: 'pg-lines', role: 'list', 'aria-label': dueWord }, listGroup(dueWord, true), ...dueList.map((v) => listRow({ name: v.cpName ?? '거래처 미상', sub: [`${md(v.writtenOn)} 작성`, sure(v) ? null : '입금 확인 전'].filter(Boolean), end: sure(v) ? won(v.remaining) : [won(v.remaining), 'dim'], onclick: toCp(v), attrs: { role: 'listitem', 'data-bank-side-row': v.id } })))
                  : null,
                inList.length ? h('div', { class: 'pg-lines', role: 'list', 'aria-label': inWord }, listGroup(inWord, !dueList.length), ...inList.map((t) => listRow({ name: t.name, sub: t.sub, end: plus(t.amount, won), onclick: t.onclick, attrs: { role: 'listitem' } }))) : null,
                !dueList.length && !inList.length ? h('p', { class: 'pg-none' }, '이날은 없어요.') : null,
              ]
            : h('p', { class: 'pg-none' }, '날짜를 골라 주세요.'),
        ),
      ),
    ];
  }

  function noticeBar() {
    const n = s.notice;
    if (!n) return null;
    const [label, fn] = n.retry ?? ['닫기', null];
    const onclick = async () => {
      s.notice = null;
      if (fn) await fn();
      else rerender();
    };
    return bar(n.text, { bad: true, action: btn(label, onclick, 'sx-btn-quiet', { 'data-act': fn ? 'bank-retry' : 'bank-notice-close' }), attrs: { 'data-bank-notice': '' } });
  }

  function undoBar() {
    if (!s.undo || Date.now() >= s.undo.until) return null;
    return h('div', { class: 'sx-card is-line bank-undo', role: 'status', 'data-bank-undo': '' }, icon('doneCircle'), h('span', { class: 'sx-card-title' }, s.undo.text), btn('되돌리기', undoNow, 'sx-btn-text is-main', { 'data-act': 'bank-undo' }));
  }

  function offerBar() {
    const o = s.offer;
    if (!o) return null;
    const close = () => ((s.offer = null), rerender());
    return bar(`다음부터 '${o.name}' 입금은 ${josa(o.cpName ?? '이 거래처', '로')} 볼까요?`, {
      attrs: { 'data-bank-offer': '' },
      action: [
        btn('기억하기', async () => {
          s.offer = null;
          if (await act('bank.addAlias', { counterpartyId: o.counterpartyId, name: o.name, learned: true })) toast('기억했어요', 'done');
        }, 'sx-btn-primary', { 'data-act': 'bank-alias-remember' }),
        btn('이번만', close, 'sx-btn-quiet', { 'data-act': 'bank-alias-once' }),
      ],
    });
  }

  // ---- 받은 돈: 들어온 돈 하나가 한 줄, 들어온 달로 묶는다 ----

  const UNSURE = ['확인 전', 'attention'];
  const gotName = (x) => x.cpName ?? '거래처 미상';
  const gotHow = (x) => (x.from === 'receipt' ? '영수 계산서' : x.from === 'hand' ? METHOD_LABEL[x.method] ?? '기타' : x.otherPayer ? [`${x.otherPayer} 입금`, 'payer'] : '입금');
  const gotWhen = (x) => {
    const how = gotHow(x);
    return Array.isArray(how) ? [`${md(x.day)} ${how[0]}`, how[1]] : `${md(x.day)} ${how}`;
  };
  const readGotLog = async (x) => {
    const details = await Promise.all(x.bills.map((b) => call('bank.receivable', { id: b.id })));
    const mine = (e) => (x.txnId ? e.txnId === x.txnId : x.allocIds.includes(e.allocId));
    return { id: x.id, events: details.flatMap((d) => d.events.filter(mine)).sort((a, b) => a.seq - b.seq) };
  };
  async function toggleGotLog(x) {
    try {
      s.gotLog = s.gotLog?.id === x.id ? null : await readGotLog(x);
    } catch (e) {
      fail(e);
    }
    rerender();
  }

  function gotView() {
    const today = s.data?.summary?.today ?? kstToday();
    const all = gotRows();
    if (!all.length) return emptyState('아직 받은 돈이 없어요', null);
    const q = s.q.trim().toLowerCase();
    const shown = findIn(all, q, (x) => [x.cpName, x.payer]);
    const on = shown.find((x) => x.id === s.got) ?? shown[0] ?? null;
    const months = Map.groupBy(shown, (x) => x.day.slice(0, 7));
    const label = (ym) => (ym.startsWith(today.slice(0, 4)) ? `${Number(ym.slice(5))}월` : `${ym.slice(0, 4)}년 ${Number(ym.slice(5))}월`);
    const row = (x) => listRow({ name: gotName(x), sub: [gotWhen(x), x.confirmed ? null : UNSURE], end: x.method === 'offset' ? [won(x.amount), 'dim'] : won(x.amount), on: x === on, onclick: () => ((s.got = x.id), rerender()), attrs: { role: 'listitem', 'data-bank-got': x.id } });
    const rows = shown.length
      ? h('div', { class: 'pg-rows', role: 'list' }, ...[...months].flatMap(([ym, xs], i) => [listGroup(label(ym), i === 0, monthSeen(ym) ? won(sumOf(xs)) : UNSEEN), ...xs.map(row)]))
      : h('p', { class: 'bank-none bank-items-empty' }, `'${s.q}' 거래처가 없어요.`);
    return [gotHero(today), h('div', { class: 'pg-split' }, h('section', { class: 'pg-list', 'aria-label': '받은 돈' }, find(), rows), h('section', { class: 'pg-detail', 'aria-label': '상세' }, on ? gotCard(on) : null))];
  }

  function gotCard(x) {
    if (!x.confirmed) return matchCard(matchItems().find((m) => m.key === x.txnId));
    const log = s.gotLog?.id === x.id ? s.gotLog.events : null;
    const detach = () => (x.txnId ? act('bank.detachTxn', { txnId: x.txnId }, '연결을 끊었어요') : act('bank.detach', { allocId: x.allocIds[0] }, '연결을 끊었어요'));
    const from = x.from === 'bank' ? [x.payer ?? '이름 없음', [md(x.day), `${x.bank} ${x.accountLast4}`]] : [`${METHOD_LABEL[x.method] ?? '기타'}으로 받음`, [md(x.day)]];
    return h(
      'section',
      { class: 'bank-pane', 'data-bank-detail': x.id, 'aria-label': `${gotName(x)} 받은 돈` },
      paneHead(gotName(x), exactWon(x.amount), [gotWhen(x)]),
      x.from === 'receipt' ? null : h('div', { class: 'sx-actions' }, btn(log ? '기록 닫기' : '기록', () => void toggleGotLog(x), '', { 'data-act': 'bank-log' })),
      x.from === 'receipt' ? null : paneSection('입금', [h('div', { class: 'bank-got-from' }, paneRow(from[0], from[1], exactWon(x.amount)), detachBtn(detach))]),
      paneSection('계산서', x.bills.map((b) => paneRow(b.item ?? '품목 없음', [`${md(b.writtenOn)} 발급`], exactWon(b.total), { 'data-bank-row': b.id }))),
      log?.length ? h('div', { class: 'bank-log' }, ...log.map(logRow)) : null,
    );
  }

  /** 건 하나 열기. keep = 같은 건을 다시 눌러도 닫지 않는다(거래처 표에서 연다) */
  async function select(id, keep = false) {
    s.sel = s.sel === id && !keep ? null : id;
    s.form = null;
    s.formErr = null;
    s.detail = null;
    if (s.sel) s.detail = await call('bank.receivable', { id: s.sel }).catch(() => (tell('이 건을 열지 못했어요.', { retry: ['다시 시도', () => ((s.sel = null), select(id))] }), null));
    rerender();
  }

  const paneHead = (name, amount, parts) => detailHead(name, amount, ...parts);
  const paneTotal = (amount) => h('div', { class: 'bank-pane-total' }, h('b', {}, '합계'), h('b', {}, exactWon(amount)));
  const paneSection = (title, rows) => h('div', { class: 'pg-lines', role: 'list', 'aria-label': title }, listGroup(title, true), ...rows);
  const paneRow = (name, parts, amount, attrs = {}) =>
    listRow({ name, sub: parts, end: amount, still: true, attrs: { role: 'listitem', ...attrs } });
  const dueOf = (v) => (v.promisedOn ?? v.dueOn ? `${md(v.promisedOn ?? v.dueOn)}까지` : '기한 없음');
  const backTo = (g) => (g ? h('button', { type: 'button', class: 'bank-card-back', 'data-act': 'bank-cp-back', onclick: () => ((s.sel = null), (s.detail = null), (s.form = null), rerender()) }, icon('chevronLeft'), g.name) : null);

  const logRow = (e) => h('div', { class: 'bank-log-row' }, h('span', {}, md(e.at.slice(0, 10))), h('span', {}, `${e.actor === 'auto' ? '앱이' : '사장님이'} ${ACTION_LABEL[e.action] ?? '고쳤어요'}`), e.undoOf === null && !e.undone && e.action !== 'undo' ? btn('되돌리기', () => act('bank.undo', { seq: e.seq }, '되돌렸어요'), 'sx-btn-quiet', { 'data-act': 'bank-event-undo' }) : null);
  const detachBtn = (onclick) => h('button', { type: 'button', class: 'bank-dep2-x', 'aria-label': '연결 끊기', title: '연결 끊기', 'data-act': 'bank-detach', onclick }, icon('close'));

  /** 건 하나. g = 거래처 표에서 열었으면 그 거래처(위에 돌아가기) */
  function detailCard(g = null) {
    const d = s.detail;
    if (!d) return null;
    const v = d.receivable;
    if (v.status === 'arrived') {
      const x = v.id === s.sel ? matchItems().find((m) => ARRIVED_KINDS.has(m.kind) && m.bills.some((b) => b.id === v.id)) : null;
      return x ? matchCard(x, g) : null;
    }
    const open = v.status !== 'received' && v.status !== 'excluded';
    const hidden = v.status === 'excluded';
    const allocs = d.allocs.filter((a) => !a.removedAt);
    const form = s.form;
    const today = kstToday();
    const close = () => ((s.form = null), (s.formErr = null), rerender());
    /** 폼을 열면 그 폼만 보인다(한 번에 한 가지). sel = 처음 포커스할 칸 */
    const openForm = (f, sel) => {
      s.form = f;
      s.formErr = null;
      rerender();
      focusLater(`[data-bank-form] ${sel}`);
    };
    /** 폼 저장: 성공하면 닫고, 실패하면 폼 안에 까닭을 남긴다 */
    const done = (run) => async () => {
      if (await run()) {
        s.form = null;
        rerender();
      }
    };
    const formActs = (label, submit, attrs = {}) => h('div', { class: 'sx-actions' }, btn(label, submit, 'sx-btn-primary', attrs), btn('취소', close, 'sx-btn-quiet'));
    let formEl = null;
    if (form?.kind === 'received') {
      // 칸 검사(금액 0·빈 값, 덜 넣은 날짜)를 먼저 하고, 맞으면 main에 보낸다
      const submit = done(() => checkFields(formEl) && act('bank.markReceived', { receivableId: v.id, method: form.method, amount: form.amount, on: form.on }, '받았다고 적었어요', 'form'));
      const pw = side().pay;
      formEl = h(
        'div',
        { class: 'cp-form bank-mark-form', 'data-bank-form': 'received', onkeydown: keys(submit, close) },
        h('h3', {}, pw ? '얼마 냈어요?' : '얼마 받았어요?'),
        h(
          'div',
          { class: 'bank-mark-grid' },
          field({ label: '금액', error: errAt('form', 'amount'), input: amountInput({ value: form.amount, compact: true, 'data-field': 'amount', oninput: (e) => (form.amount = amountOf(e.target)) }) }),
          field({ label: pw ? '낸 날' : '받은 날', error: errAt('form', 'on'), input: dateInput({ value: form.on, required: true, compact: true, 'data-field': 'on', oninput: (e) => (form.on = e.target.value) }) }),
        ),
        pickRows(['cash', 'other_account', 'offset', 'other'].map((m) => [m, METHOD_LABEL[m]]), form.method, (m) => ((form.method = m), rerender()), { 'data-field': 'method', 'aria-label': pw ? '낸 방법' : '받은 방법' }),
        formMsg('form'),
        formActs(pw ? '냈어요' : '받았어요', submit, { 'data-act': 'bank-mark-save' }),
      );
    } else if (form?.kind === 'promise') {
      const submit = done(() => checkFields(formEl) && act('bank.setPromised', { receivableId: v.id, on: form.on }, '기다리는 날을 정했어요', 'form'));
      formEl = h(
        'div',
        { class: 'cp-form', 'data-bank-form': 'promise', onkeydown: keys(submit, close) },
        field({ label: '언제 받기로 했어요?', error: errAt('form', 'on'), input: dateInput({ value: form.on, required: true, compact: true, 'data-field': 'promise-on', oninput: (e) => (form.on = e.target.value) }) }),
        formMsg('form'),
        formActs('정하기', submit),
      );
    }
    if (!d || d.receivable.id !== s.sel) return null;
    const sd = side();
    const flowWord = sd.pay ? '출금' : '입금';
    const flowName = (t) => t.payer ?? '이름 없음';
    const depRow = (date, name, amt, end, attrs = {}) => h('div', { class: 'bank-dep2', ...attrs }, h('span', { class: 'bank-dep2-day' }, date), h('span', { class: 'bank-dep2-name' }, name), h('span', { class: 'bank-dep2-amt' }, won(amt)), end);
    const sugg = sd.review.flatMap((t) => t.candidates.filter((c) => c.fit !== 'lump' && c.receivableIds.includes(v.id)).map((c) => ({ t, c })));
    const suggIds = new Set(sugg.map((x) => x.t.id));
    const others = open ? d.attachable.filter((t) => !suggIds.has(t.id)).slice(0, 5) : [];
    const picking = s.pickOther === v.id;
    const logRows = s.logFor === v.id ? d.events.map(logRow) : [];
    const due = v.status === 'received' ? statusText(v) : v.promisedOn ? `${md(v.promisedOn)} 예정` : v.overdue ? `${-v.dueIn}일 지남` : v.dueOn ? `${md(v.dueOn)}까지` : '기한 없음';
    const got = v.total - v.remaining;
    const paidBar = got > 0 && v.status !== 'received'
      ? h('div', { class: 'bank-paid', 'data-bank-paid': '' }, h('progress', { class: 'bank-paid-bar', max: String(v.total), value: String(got), 'aria-label': sd.pay ? '낸 만큼' : '받은 만큼' }), h('div', { class: 'bank-paid-k' }, h('span', {}, h('b', {}, won(got)), sd.pay ? ' 냄' : ' 받음'), h('span', {}, `합계 ${won(v.total)}`)))
      : null;
    const x = (a) => detachBtn(() => act('bank.detach', { allocId: a.id }, '연결을 끊었어요'));
    const rows = [
      ...allocs.map((a) => depRow(md(a.txn ? a.txn.day : a.receivedOn), a.txn ? flowName(a.txn) : `${METHOD_LABEL[a.method] ?? '직접'}${sd.pay ? '으로 냄' : '으로 받음'}`, a.amount, x(a), { 'data-bank-alloc': a.id })),
      ...sugg.map(({ t, c }) =>
        h(
          'div',
          { class: 'bank-dep2 is-sugg', title: c.reason },
          h('span', { class: 'bank-dep2-day' }, md(t.day)),
          h('span', { class: 'bank-dep2-name' }, flowName(t), h('small', {}, sd.pay ? '이 출금 같아요' : '이 입금 같아요')),
          h('span', { class: 'bank-dep2-acts' }, h('span', { class: 'bank-dep2-amt' }, won(t.unallocated)), btn('맞아요', () => accept(t, c), 'sx-btn-primary', { 'data-act': 'bank-accept' }), c.receivableIds.length === 1 ? btn('아니요', () => act('bank.reject', { txnId: t.id, receivableId: v.id }, '이 건이 아니라고 했어요'), '', { 'data-act': 'bank-reject' }) : null),
        ),
      ),
    ];
    const leave = () => {
      s.sel = null;
      s.detail = null;
      s.cp = null;
      if (s.filter === 'hidden' && !side().hidden.length) s.filter = 'open';
      rerender();
    };
    const hide = async () => (await act('bank.exclude', { receivableId: v.id, reason: '숨김' }, `${v.cpName ?? '거래처'} 계산서를 숨겼어요`)) && leave();
    const unhide = async () => (await act('bank.exclude', { receivableId: v.id, reason: null }, `${v.cpName ?? '거래처'} 계산서를 다시 보이게 했어요`)) && leave();
    const log = d.events.length ? btn(s.logFor === v.id ? '기록 닫기' : '기록', () => ((s.logFor = s.logFor === v.id ? null : v.id), rerender()), '', { 'data-act': 'bank-log' }) : null;
    const acts = hidden
      ? [btn('다시 보이기', unhide, 'sx-btn-primary', { 'data-act': 'bank-unhide' }), log]
      : [
          open ? btn(sd.pay ? '냈어요' : '받았어요', () => openForm({ kind: 'received', method: 'cash', amount: v.remaining, on: today }, '[data-field="amount"]'), 'sx-btn-primary', { 'data-act': 'bank-mark' }) : null,
          open ? btn('아직 기다려요', () => openForm({ kind: 'promise', on: v.promisedOn ?? today }, '[data-field="promise-on"]'), '', { 'data-act': 'bank-promise' }) : null,
          open && v.remaining > 0 && v.remaining <= 1000 && v.received > 0 ? btn('차액은 수수료', () => act('bank.closeFee', { receivableId: v.id }, '차액을 수수료로 닫았어요'), '', { 'data-act': 'bank-close-fee' }) : null,
          log,
          open ? btn('숨기기', hide, '', { 'data-act': 'bank-hide' }) : null,
        ];
    const pickBtn = others.length && !picking ? h('button', { type: 'button', class: 'sx-btn bank-pick-btn', 'data-act': 'bank-pick-other', onclick: () => ((s.pickOther = v.id), rerender()) }, rows.length ? `다른 ${flowWord} 고르기` : `${flowWord} 고르기`, icon('chevronRight')) : null;
    const title = g ? v.item || `${md(v.writtenOn)} 계산서` : (v.cpName ?? '거래처 미상');
    const what = g ? null : v.item;
    const sub = hidden ? [what, `${md(v.writtenOn)} 발급`, v.excludedOn ? `${md(v.excludedOn)} 숨김` : '숨김'] : [what, `${md(v.writtenOn)} 발급`, v.overdue && v.status !== 'received' ? [due, 'late'] : due];
    return h(
      'section',
      { class: 'bank-pane', 'data-bank-detail': v.id, 'aria-label': `${v.cpName ?? '거래처 미상'} 계산서` },
      backTo(g),
      paneHead(title, exactWon(v.status === 'received' ? v.total : v.remaining), sub),
      paidBar,
      formEl ? h('div', { class: 'bank-card-form' }, formEl) : h('div', { class: 'sx-actions' }, ...acts),
      rows.length || others.length
        ? paneSection(flowWord, [
            ...rows,
            pickBtn,
            ...(picking ? others.map((t) => depRow(md(t.day), flowName(t), t.unallocated, btn('연결', () => attach(t, v), '', { 'data-act': 'bank-attach' }), { 'data-bank-attach': t.id })) : []),
          ])
        : null,
      logRows.length ? h('div', { class: 'bank-log' }, ...logRows) : null,
    );
  }

  /** 입금 들어옴(딱 맞음·조금 덜)과 나눠 들어옴: 맞아요 / 아니에요, 입금 줄, 계산서 줄 */
  function matchCard(x, g = null) {
    const split = x.kind === 'split';
    const yes = split ? () => acceptItems([x]) : () => accept({ id: x.txns[0].id }, { cpName: x.v.cpName, receivableIds: x.accept[0][1] }, x.fee);
    const no = split
      ? () =>
          act(async () => {
            const seqs = [];
            for (const t of x.txns) seqs.push((await call('bank.reject', { txnId: t.id, receivableId: x.v.id })).seq);
            return { seqs };
          }, null, '이 건이 아니라고 했어요')
      : () => act('bank.reject', { txnId: x.txns[0].id, receivableId: x.v.id }, '이 건이 아니라고 했어요');
    const status = split ? [`${x.txns.length}번에 나눠 들어왔어요`] : [`${md(x.day)} 입금 들어옴`, x.fee ? `수수료 ${won(x.gap)}` : null];
    return h(
      'section',
      { class: 'bank-pane', 'data-bank-detail': x.v.id, 'data-bank-match': x.key, 'aria-label': `${x.name} 입금` },
      backTo(g),
      paneHead(x.name, exactWon(x.amount), status),
      h('div', { class: 'sx-actions' }, btn('맞아요', yes, 'sx-btn-primary', { 'data-act': 'bank-arrived-yes' }), btn('아니에요', no, '', { 'data-act': 'bank-arrived-no' })),
      paneSection('입금', [
        ...x.txns.map((t) => paneRow(t.payer ?? '이름 없음', [md(t.day), t.bank ? `${t.bank} ${t.accountLast4}` : null], exactWon(t.amount), { 'data-bank-txn': t.id })),
        split ? paneTotal(x.amount) : null,
      ]),
      paneSection('계산서', x.bills.map((v) => paneRow(v.item ?? '품목 없음', [md(v.writtenOn), dueOf(v)], exactWon(v.remaining), { 'data-bank-row': v.id }))),
    );
  }

  const matchPane = (x) => (ARRIVED_KINDS.has(x.kind) ? matchCard(x) : reviewCard(x.t));

  async function attach(t, v) {
    const r = await act('bank.attach', { txnId: t.id, receivableId: v.id }, '입금을 연결했어요');
    if (r?.aliasOffer) s.offer = { ...r.aliasOffer, cpName: v.cpName };
    rerender();
  }

  async function accept(t, c, closeFee = false) {
    const r = await act('bank.accept', { txnId: t.id, ids: c.receivableIds.join(','), closeFee }, `${c.cpName ?? '거래처'} 건에 붙였어요`);
    if (r?.aliasOffer) s.offer = { ...r.aliasOffer, cpName: c.cpName };
    rerender();
  }

  /** 후보가 있거나(봐 주세요) 없는(어디 돈인지 몰라요) 입금 하나 */
  function billsOf(c) {
    const byId = new Map((s.data?.unpaid ?? []).map((v) => [v.id, v]));
    const bills = c.receivableIds.map((id) => byId.get(id)).filter(Boolean);
    return paneSection('계산서', [...bills.map((v) => paneRow(v.item ?? '품목 없음', [md(v.writtenOn), dueOf(v)], exactWon(v.remaining), { 'data-bank-row': v.id })), bills.length > 1 ? paneTotal(c.total) : null]);
  }
  function reviewCard(t) {
    const cps = counterparties();
    const g = s.assign?.id === t.id ? s.assign : null;
    const cancel = () => ((s.assign = null), rerender());
    const save = async () => {
      const { cp: counterpartyId, remember } = g;
      s.assign = null;
      const r = await act('bank.assignTxn', { txnId: t.id, counterpartyId, remember: !!t.payer && remember }, '거래처를 정했어요');
      if (r?.conflict) toast(`'${t.payer}'는 다른 거래처 입금자 이름이기도 해서 기억하지 않았어요`);
      rerender();
    };
    const pick = t.candidates[Math.min(s.rpick?.id === t.id ? s.rpick.i : 0, t.candidates.length - 1)];
    const lone = t.candidates.length === 1 && pick.receivableIds.length > 1;
    const others = [
      cps.length
        ? btn('거래처 고르기', () => {
            s.assign = { id: t.id, cp: null, remember: true };
            rerender();
            focusLater(`[data-bank-assign="${CSS.escape(t.id)}"] [data-field="cp"]${cps.length > PICK_MAX ? '' : ' button'}`);
          }, pick ? '' : 'sx-btn-primary', { 'data-act': 'bank-assign' })
        : null,
      btn('상관없음', () => act('bank.ignoreTxn', { txnId: t.id, reason: 'other' }, '상관없는 입금으로 뺐어요'), '', { 'data-act': 'bank-ignore' }),
    ];
    return h(
      'section',
      { class: 'bank-pane', 'data-bank-txn': t.id, 'aria-label': `${t.payer ?? '이름 없는'} 입금` },
      paneHead(t.payer ?? '이름 없는 입금', exactWon(t.unallocated), [`${md(t.day)} 입금`, t.bank ? `${t.bank} ${t.accountLast4}` : null]),
      g
        ? h(
            'div',
            { class: 'cp-form', 'data-bank-assign': t.id, onkeydown: keys(null, cancel) },
            cps.length > PICK_MAX
              ? field({ label: '거래처', input: selectInput([['', ''], ...cps.map((c) => [c.id, c.name])], { value: g.cp ?? '', compact: true, 'data-field': 'cp', onchange: (e) => ((g.cp = e.target.value || null), rerender()) }) })
              : h('div', { class: 'sx-field' }, h('span', { class: 'sx-field-label', id: `bank-assign-${t.id}` }, '어느 거래처 입금인가요?'), pickRows(cps.map((c) => [c.id, c.name]), g.cp, (k) => ((g.cp = k), rerender()), { 'data-field': 'cp', 'aria-labelledby': `bank-assign-${t.id}` })),
            t.payer ? h('label', { class: 'auth-row' }, h('input', { type: 'checkbox', 'data-field': 'remember', checked: g.remember, onchange: (e) => (g.remember = e.target.checked) }), h('span', { class: 'sx-body-sm' }, `다음부터 '${t.payer}' 입금은 이 거래처로`)) : null,
            h('div', { class: 'sx-actions' }, btn('저장', save, 'sx-btn-primary', { 'data-act': 'bank-assign-save', disabled: !g.cp }), btn('취소', cancel, 'sx-btn-quiet')),
          )
        : pick
          ? [
              lone ? null : h(
                'div',
                { class: 'sx-field' },
                h('span', { class: 'sx-field-label', id: `bank-cand-${t.id}` }, '어느 건인가요?'),
                pickRows(
                  t.candidates.map((c, i) => [i, `${c.cpName ?? '거래처'} ${c.receivableIds.length > 1 ? `계산서 ${c.receivableIds.length}장` : md(c.writtenOn)} ${won(c.total)}`]),
                  t.candidates.indexOf(pick),
                  (i) => ((s.rpick = { id: t.id, i }), rerender()),
                  { 'data-bank-cands': t.id, 'aria-labelledby': `bank-cand-${t.id}` },
                ),
              ),
              h(
                'div',
                { class: 'sx-actions' },
                btn('맞아요', () => accept(t, pick), 'sx-btn-primary', { 'data-act': 'bank-accept' }),
                pick.fit === 'fee' ? btn('맞아요(차액 수수료)', () => accept(t, pick, true), '', { 'data-act': 'bank-accept-fee' }) : null,
                pick.receivableIds.length === 1 ? btn('아니요', () => act('bank.reject', { txnId: t.id, receivableId: pick.receivableIds[0] }, '이 건이 아니라고 했어요'), '', { 'data-act': 'bank-reject' }) : null,
                ...(lone ? others : []),
              ),
              lone ? null : h('div', { class: 'sx-actions' }, ...others),
              pick.receivableIds.length > 1 ? billsOf(pick) : null,
            ]
          : h('div', { class: 'sx-actions' }, ...others),
    );
  }

  function openConnect() {
    connectInChat();
  }

  /** [최신화]: 원천 → 넣기 → 맞추기. 진행을 1.5초마다 본다. 결과는 화면 위 알림 한 줄 */
  async function startRefresh(id) {
    if (s.refreshing[id]) return;
    try {
      const job = await call('bank.refresh', { accountId: id });
      watchRefresh(id, job);
    } catch (e) {
      fail(e);
      rerender();
    }
  }
  function watchRefresh(id, job) {
    s.refreshing[id] = job;
    rerender();
    const tick = async () => {
      const j = await call('bank.refreshStatus', { accountId: id }).catch(() => null);
      if (!j || j.state === 'done' || j.state === 'failed') {
        delete s.refreshing[id];
        if (j?.state === 'done') {
          s.notice = null;
          toast(j.result?.newCount ? `새 거래 ${j.result.newCount}줄을 넣었어요` : '새 거래가 없어요', 'done');
        } else if (j?.state === 'failed') {
          if (j.code === 'source.too_soon') toast(soonText(j.retryAt));
          else if (j.code === 'source.daily_limit') toast(DAILY_TEXT);
          else if (['source.bank_busy', 'source.site_changed', 'source.pw_locked', 'source.not_member', 'source.too_many_rows'].includes(j.code)) tell(sourceErrText(j.code));
          else if (['source.pw_wrong', 'source.needs_register', 'source.needs_user', 'source.login_unclear'].includes(j.code)) tell(sourceErrText(j.code), { retry: ['다시 연결', () => reconnectInChat(s.data.accounts.find((a) => a.id === id))] });
          else tell(sourceErrText(j.code), { retry: ['다시 시도', () => startRefresh(id)] });
        }
        await refresh();
        return;
      }
      s.refreshing[id] = j;
      rerender();
      setTimeout(tick, 1500);
    };
    setTimeout(tick, 1500);
  }
  /** [계좌 추가]: 눌렀을 때만 폼(처음이면 동의 카드)을 연다 */
  const openAdd = () => {
    s.adding = { bank: '국민', number: '', alias: '' };
    s.formErr = null;
    rerender();
    focusLater('[data-bank-account-form] [data-field="number"]');
  };

  function accountsTab() {
    const list = s.data?.accounts ?? [];
    const a = s.adding;
    const consent = s.data?.consent;
    const cancel = () => ((s.adding = null), (s.formErr = null), rerender());
    const save = async () => {
      if (!checkFields(form)) return;
      const r = await act('bank.addAccount', { bank: a.bank, number: a.number, alias: a.alias || undefined }, undefined, 'account');
      if (r) {
        s.adding = null;
        toast(r.bank ? `${r.bank} 끝 ${r.last4} 계좌를 등록했어요` : '계좌를 등록했어요', 'done');
      }
      rerender();
    };
    const form = !a
      ? null
      : !consent
        ? h(
            'article',
            { class: 'sx-card', 'data-bank-consent': '', onkeydown: keys(null, cancel) },
            h('h2', { class: 'board-card-title' }, '계좌 거래내역을 이 PC에서만 맞춰요'),
            h('p', { class: 'sx-body-sm' }, '넣으신 거래내역과 계좌번호는 이 PC에 암호화해 저장해요. 우리 서버와 AI 모델로 보내지 않아요.'),
            h('p', { class: 'sx-body-sm' }, '거래내역에는 입금하신 분의 이름처럼 다른 사람의 정보도 들어 있어요. 사업 거래 확인에만 써 주세요.'),
            h('p', { class: 'sx-body-sm' }, '앱은 돈을 보내거나 이체하지 않아요.'),
            h('p', { class: 'sx-body-sm' }, '언제든 받을 돈 > 계좌 관리에서 계좌와 거래내역을 지울 수 있어요.'),
            formMsg('account'),
            h(
              'div',
              { class: 'sx-actions' },
              btn('동의하고 계좌 추가', async () => {
                if (!(await act('bank.consent', {}, undefined, 'account'))) return;
                rerender();
                focusLater('[data-bank-account-form] [data-field="number"]');
              }, 'sx-btn-primary', { 'data-act': 'bank-consent' }),
              btn('취소', cancel, 'sx-btn-quiet'),
            ),
          )
        : h(
            'div',
            { class: 'cp-form', 'data-bank-account-form': '', onkeydown: keys(save, cancel) },
            field({ label: '은행', error: errAt('account', 'bank'), input: selectInput(BANKS.map((b) => [b, b]), { value: a.bank, 'data-field': 'bank', onchange: (e) => (a.bank = e.target.value) }) }),
            field({ label: '계좌번호', error: errAt('account', 'number'), input: accountInput({ value: a.number, 'data-field': 'number', oninput: (e) => (a.number = e.target.value) }) }),
            field({ label: '부르는 이름(선택)', error: errAt('account', 'alias'), input: textInput({ value: a.alias, max: LIMITS.accountAlias, spellcheck: 'false', placeholder: '예: 주거래 국민', 'data-field': 'alias', oninput: (e) => (a.alias = e.target.value) }) }),
            formMsg('account'),
            h('div', { class: 'sx-actions' }, btn('저장', save, 'sx-btn-primary', { 'data-act': 'bank-account-save' }), btn('취소', cancel, 'sx-btn-quiet')),
          );
    const addBtn = (kind) => btn('파일로 쓸 계좌 추가', openAdd, kind, { 'data-act': 'bank-account-add' });
    /** [지우기]를 한 번 누르면 그 줄이 확인 줄로 바뀐다(창 confirm은 셸 창에서 막혀 있다) */
    const confirmRow = (x) => {
      const no = () => ((s.confirmDel = null), rerender());
      const yes = async () => {
        s.confirmDel = null;
        if (await act('bank.deleteAccount', { id: x.id })) {
          toast(`${x.bank} 끝 ${x.last4} 계좌와 그 거래내역을 지웠어요`, 'done');
          rerender();
        }
      };
      return h(
        'div',
        { class: 'bank-acct-confirm', onkeydown: keys(null, no) },
        h('div', {}, h('div', {}, `${x.bank} 끝 ${x.last4} 계좌와 그 거래내역을 지울까요?`), h('div', { class: 'sx-meta' }, '그 입금으로 받음이 된 건은 못 받음으로 돌아가요.')),
        h('div', { class: 'sx-actions' }, btn('지우기', yes, 'sx-btn-primary', { 'data-act': 'bank-account-delete-yes' }), btn('취소', no, 'sx-btn-quiet', { 'data-act': 'bank-account-delete-no' })),
      );
    };
    const row = (x) => {
      const job = s.refreshing[x.id];
      const reveal = async (e) => {
        const cell = e.target.closest('[data-bank-account]').querySelector('[data-bank-number]');
        const r = await call('bank.revealAccount', { id: x.id }).catch(() => null);
        if (!r?.number) return;
        cell.textContent = r.number;
        setTimeout(() => (cell.textContent = `끝 ${x.last4}`), 3000);
      };
      return h(
        'div',
        { class: `bank-acct${s.confirmDel === x.id ? ' is-on' : ''}`, 'data-bank-account': x.id, ...(s.confirmDel === x.id ? { 'data-bank-account-confirm': '' } : {}) },
        h('span', { class: 'bank-av', 'aria-hidden': 'true' }, x.bank.slice(0, 1)),
        h(
          'span',
          { class: 'bank-row-main' },
          h('span', { class: 'bank-row-name' }, `${x.bank} `, h('span', { class: 'sx-id', 'data-bank-number': x.id }, `끝 ${x.last4}`), x.alias ? h('span', { class: 'bank-acct-alias' }, x.alias) : null),
          h('span', { class: 'bank-row-meta', 'data-bank-refresh-state': job?.state ?? null }, job ? `${REFRESH_STEP[job.state] ?? '받는 중'}${job.jobs ? ` ${job.done ?? 0}/${job.jobs}` : ''}` : !x.lastDay ? '아직 거래내역이 없어요' : x.linkState !== 'file_only' && x.lastImportAt ? `${atText(x.lastImportAt)}에 가져왔어요, ${num(x.txnCount)}건` : `${md(x.lastDay)}까지, ${num(x.txnCount)}건`),
        ),
        h(
          'span',
          { class: 'bank-acct-end' },
          h('span', { class: 'bank-link-slot', 'data-bank-link': x.linkState }, x.linkState === 'auto_error' ? reconnectBtn(x) : h('span', { class: `bank-link bank-link-${x.linkState}` }, LINK_LABEL[x.linkState] ?? LINK_LABEL.file_only)),
          btn('번호 보기', reveal, 'sx-btn-quiet'),
          btn('지우기', () => {
            s.confirmDel = x.id;
            rerender();
            focusLater('[data-act="bank-account-delete-no"]');
          }, 'sx-btn-quiet', { 'data-act': 'bank-account-delete' }),
        ),
        s.confirmDel === x.id ? confirmRow(x) : null,
      );
    };
    return h(
      'div',
      { class: 'bank-tab' },
      list.length ? h('div', { class: 'bank-rows' }, ...list.map(row)) : a ? null : h('div', { class: 'empty' }, h('div', {}, '등록한 계좌가 없어요.'), h('div', { class: 'sx-actions' }, btn('은행 연결하기', openConnect, 'sx-btn-primary', { 'data-act': 'bank-connect' }), addBtn('sx-btn-quiet'))),
      form ?? (list.length ? h('div', { class: 'sx-actions' }, btn('은행 연결하기', openConnect, '', { 'data-act': 'bank-connect' }), addBtn('sx-btn-quiet')) : null),
    );
  }

  function importTab() {
    const p = s.preview;
    if (!p) return h('div', { class: 'empty' }, '올린 파일이 없어요.');
    const accounts = s.data?.accounts ?? [];
    const cancel = async () => {
      s.preview = null;
      s.tab = 'unpaid';
      s.formErr = null;
      await call('bank.cancelStatement').catch(() => {});
      rerender();
    };
    const roleSel = (i, name) => {
      const cur = Object.entries(s.cols).find(([r, v]) => r !== 'headerRow' && v === i)?.[0] ?? '';
      return fieldBox(
        selectInput([['', '쓰지 않음'], ...Object.entries(ROLE_LABEL)], {
          value: cur,
          compact: true,
          'data-col': String(i),
          'aria-label': `${name} 열은 무엇인가요`,
          onchange: async (e) => {
            for (const [r, v] of Object.entries(s.cols)) if (v === i && r !== 'headerRow') delete s.cols[r];
            if (e.target.value) s.cols[e.target.value] = i;
            await repreview();
          },
        }),
      );
    };
    return h(
      'article',
      { class: 'sx-card', 'data-bank-preview': '', onkeydown: keys(null, cancel) },
      h('h2', { class: 'board-card-title' }, p.ok ? `${p.bankHint ?? ''} 거래내역 ${p.period.from ? `${md(p.period.from)}~${md(p.period.to)}` : ''}, 입금 ${p.totals.inCount}줄 출금 ${p.totals.outCount}줄` : '칸 이름을 못 읽었어요. 칸마다 무엇인지 골라 주세요.'),
      p.skipped ? h('p', { class: 'sx-meta' }, `날짜/금액을 읽지 못해 뺀 줄 ${p.skipped}줄`) : null,
      field({ label: '어느 계좌의 거래내역인가요?', input: selectInput(accounts.map((a) => [a.id, `${a.bank} 끝 ${a.last4}${a.alias ? ` ${a.alias}` : ''}`]), { value: s.previewAccount, compact: true, 'data-field': 'account', onchange: (e) => (s.previewAccount = e.target.value) }) }),
      p.accountLast4 && !accounts.some((a) => a.last4 === p.accountLast4) ? note(`파일의 계좌 끝자리(${p.accountLast4})와 같은 등록 계좌가 없어요. 맞는 계좌인지 확인해 주세요.`, true) : null,
      h(
        'div',
        { class: 'list-box' },
        h(
          'table',
          { class: 'list bank-cols' },
          h('thead', {}, h('tr', {}, ...p.headers.map((hd, i) => h('th', {}, h('label', {}, h('div', { class: 'sx-meta' }, hd || `${i + 1}열`), roleSel(i, hd || `${i + 1}열`)))))),
          h('tbody', {}, ...p.sample.map((r) => h('tr', {}, ...p.headers.map((_, i) => h('td', {}, r[i] ?? ''))))),
        ),
      ),
      formMsg('import'),
      h('div', { class: 'sx-actions' }, btn(s.busy ? '넣는 중…' : '넣고 맞추기', commitStatement, 'sx-btn-primary', { 'data-act': 'bank-commit', disabled: !p.ok || s.busy }), btn('취소', cancel, 'sx-btn-quiet')),
      h('p', { class: 'sx-meta' }, '파일은 이 PC에서만 읽어요. 고른 칸은 같은 모양의 파일에 다시 써요.'),
    );
  }

  function view() {
    const d = s.data;
    const home = s.tab === 'unpaid';
    const back = () => ((s.tab = 'unpaid'), (s.filter = 'open'), (s.sel = null), (s.detail = null), (s.confirmDel = null), rerender());
    const subTitle = { accounts: '계좌 관리', import: '올린 파일' }[s.tab];
    const body = [
      home ? head() : pageBack('받을 돈', back, subTitle, s.tab === 'accounts' && d?.accounts?.length ? btn('거래내역 올리기', pickStatement, 'sx-btn-quiet', { 'data-act': 'bank-statement' }) : null),
      // 처음 불러오기에 실패하면 화면 가운데 [다시 시도] 하나(알림 줄과 같은 말을 두 번 쓰지 않는다)
      d ? noticeBar() : null,
      undoBar(),
      offerBar(),
      !d && !s.preview
        ? s.notice?.load && !s.loading
          ? emptyState(s.notice.text.replace(/\.$/, ''), s.notice.text === LOAD_FAIL ? '앱이 잠깐 멈췄어요. 넣은 내용은 그대로예요.' : null, s.notice.fix ? btn(s.notice.fix.label, s.notice.fix.run, 'sx-btn-primary', { 'data-act': 'bank-setup' }) : btn('다시 시도', () => ((s.notice = null), rerender(), void refresh()), 'sx-btn-primary', { 'data-act': 'bank-retry' }), { role: 'alert', 'data-bank-load': 'error' })
          : emptyState('불러오는 중이에요', null, null, { 'aria-busy': 'true', 'data-bank-load': 'loading' })
        : null,
      d && home
        ? [
            nothingYet() ? nothingYetView() : s.view === 'cal' ? calView() : s.side === 'got' ? gotView() : listView(),
          ]
        : null,
      d && s.tab === 'accounts' ? accountsTab() : null,
      s.tab === 'import' ? importTab() : null,
    ];
    return h('section', { class: 'rail-screen bank-screen pg-screen', 'data-view': 'bank', 'data-screen': 'D-09' }, h('div', { class: 'pg-col' }, ...body));
  }

  // ---- 거래처 상세: 계좌·입금자 이름·결제 조건 ----

  const cpCache = new Map();
  const cpFresh = new Set();
  let cpAdd = null;
  let cpAsk = null;
  const closeCpAsk = () => ((cpAsk = null), pop.toggle(null));
  /** 거래처 계좌·입금자 이름을 지우기 전에 한 번 묻는다 */
  function cpAskModal() {
    if (!cpAsk) return null;
    const { cp, what, id, name } = cpAsk;
    const yes = async () => {
      closeCpAsk();
      const ok = await call(what, { id }).then(() => true, (e) => (say(e), false));
      cpFresh.delete(cp);
      pop.toggle(null);
      if (ok) toast('지웠어요', 'done');
    };
    return modal({
      id: 'cp-ask',
      title: `${josa(name, '을')} 지울까요?`,
      body: [what === 'bank.deleteAlias' ? '입금을 알아볼 때 이 이름을 쓰지 않아요.' : '입금을 알아볼 때 이 계좌를 쓰지 않아요.'],
      acts: actions(btn('지우기', () => void yes(), 'sx-btn-primary', { 'data-act': 'bank-cp-ask-yes' }), btn('취소', closeCpAsk, 'sx-btn-quiet', { 'data-act': 'bank-cp-ask-back' })),
      onClose: closeCpAsk,
    });
  }
  /** 폼을 열었거나 거절되어 다시 그렸을 때 칸에 포커스를 둔다. 어느 칸에서든 글을 치는 중이면(그 사이 화면이 다시 그려져도) 포커스를 옮기지 않는다 */
  const focusFirst = (input) =>
    setTimeout(() => {
      if (!document.activeElement?.matches?.('input, textarea, select')) onScreen(input).focus();
    }, 0);
  function cpSection(c) {
    const box = h('div', { class: 'cp-bank', 'data-bank-cp': c.id });
    // 상세 패널은 보는 자리다. 더하는 폼은 [더하기]에서 골랐을 때만 연다(빈 폼을 늘 펼쳐 두지 않는다, v2.0).
    let adding = cpAdd?.id === c.id ? cpAdd.kind : null; // 'account' | 'alias' | null
    // 거절되어 다시 그려도 넣던 값이 남게 둔다(저장하거나 닫으면 비운다). formErr: { text, field }
    let vals = cpAdd?.id === c.id ? cpAdd.vals : {};
    let formErr = null;
    let pickingTerms = false;
    /**
     * into = 그릴 상자. 사람이 누른 것(저장, 닫기, 고르기)은 화면에 있는 상자에 그린다(글을 치는 중에 화면이 다시 그려졌으면 이 상자가 아니라 옛 상자가 화면에 남아 있다).
     * 처음 그릴 때와 뒤에서 다시 읽은 것은 제 상자에만 그려, 화면에 남은 폼에서 치던 글을 건드리지 않는다.
     */
    const draw = (info, into = onScreen(box)) => {
      const accounts = info?.accounts ?? [];
      const aliases = info?.aliases ?? [];
      const terms = info?.terms;
      const termsKey = terms ? (terms.kind === 'days' ? `days:${terms.n}` : terms.kind === 'next_month_day' ? `next_month_day:${terms.d}` : terms.kind) : 'default';
      const TERMS = [['default', '발급하고 30일 안'], ['days:60', '발급하고 60일 안'], ['days:15', '발급하고 15일 안'], ['next_month_day:10', '다음 달 10일까지'], ['month_end', '다음 달 말일까지'], ['none', '정하지 않음']];
      const termsLabel = (TERMS.find(([k]) => k === termsKey) ?? TERMS[0])[1];
      const pickTerms = async (key) => {
        const [kind, n] = key.split(':');
        const ok = await call('bank.setPayTerms', { counterpartyId: c.id, kind, n: n ? Number(n) : undefined }).then(() => true, (e) => (say(e), false));
        pickingTerms = false;
        if (!ok) return draw(info);
        toast('받기로 한 날을 바꿨어요', 'done');
        void reload();
      };
      const termsRow = pickingTerms
        ? replyOptions(
            TERMS.map(([k, label]) => ({ label, act: `bank-cp-terms-${k}`, onPick: () => void pickTerms(k), attrs: { 'aria-current': k === termsKey ? 'true' : null } })),
            { 'data-field': 'terms', 'aria-label': '받기로 한 날' },
          )
        : h('div', { class: 'cp-term' }, h('span', {}, '받기로 한 날'), h('button', { type: 'button', class: 'pg-val-btn', 'data-field': 'terms', 'aria-label': `받기로 한 날 ${termsLabel}, 눌러서 바꾸기`, onclick: () => ((pickingTerms = true), draw(info)) }, termsLabel, icon('chevron')));
      const close = () => ((cpAdd = null), (adding = null), (formErr = null), (vals = {}), draw(cpCache.get(c.id)));
      const errAt = (f) => (formErr?.field === f ? formErr.text : null);
      const fail = (e, fallback) => {
        const code = errText(e);
        formErr = { text: BANK_ERR[code] ?? fallback, field: ERR_FIELD[code] ?? null };
      };
      const formLine = () => (formErr && !formErr.field ? h('p', { class: 'form-msg is-bad', role: 'alert' }, formErr.text) : null);
      const saved = () => ((cpAdd = null), (adding = null), (formErr = null), (vals = {}), reload());
      let form = null;
      /** 저장할 값은 화면의 폼에서 읽는다(글을 치는 중에 화면이 다시 그려졌으면 그릴 때 만든 칸에는 그때까지 친 값만 있다) */
      const typed = (name) => onScreen(form).querySelector(`[data-field="${name}"]`)?.value ?? '';
      if (adding === 'account') {
        const bankSel = selectInput(BANKS.map((b) => [b, b]), { value: vals.bank, name: 'bank', compact: true, 'data-field': 'cp-bank', onchange: (e) => (vals.bank = e.target.value) });
        const num_ = accountInput({ value: vals.number, name: 'account', compact: true, 'data-field': 'cp-number', oninput: (e) => (vals.number = e.target.value) });
        const holder = textInput({ value: vals.holder, max: LIMITS.holder, name: 'holder', compact: true, 'data-field': 'cp-holder', oninput: (e) => (vals.holder = e.target.value) });
        const submit = async () => {
          if (!checkFields(form)) return;
          const r = await call('bank.addCpAccount', { counterpartyId: c.id, bank: typed('cp-bank'), number: typed('cp-number'), holder: typed('cp-holder') || undefined }).catch((e) => (fail(e, '저장하지 못했어요. 계좌번호를 확인해 주세요.'), null));
          if (!r) return draw(cpCache.get(c.id));
          toast(r.holderOffer ? `저장했어요. 예금주 '${r.holderOffer}' 이름으로 온 입금도 이 거래처로 봐요.` : '저장했어요. 이 PC에만 저장돼요.', 'done');
          saved();
        };
        form = h(
          'div',
          { class: 'cp-form', 'data-bank-cp-form': 'account', onkeydown: keys(submit, close) },
          field({ label: '은행', input: bankSel, error: errAt('bank') }),
          field({ label: '계좌번호', input: num_, error: errAt('number') }),
          field({ label: '예금주(선택)', input: holder, error: errAt('holder') }),
          formLine(),
          h('p', { class: 'sx-meta' }, '거래처 계좌번호와 예금주는 입금을 알아보는 데만 써요. 이 PC에만 저장돼요.'),
          h('div', { class: 'sx-actions' }, btn('저장', submit, 'sx-btn-primary', { 'data-act': 'bank-cp-account-add' }), btn('취소', close, 'sx-btn-quiet')),
        );
        focusFirst(errAt('holder') ? holder : num_);
      } else if (adding === 'alias') {
        const alias = textInput({ value: vals.alias, max: LIMITS.payer, required: '입금자 이름을 넣어 주세요.', name: 'alias', compact: true, 'data-field': 'cp-alias', oninput: (e) => (vals.alias = e.target.value) });
        const submit = async () => {
          if (!checkFields(form)) return;
          const ok = await call('bank.addAlias', { counterpartyId: c.id, name: typed('cp-alias') }).then(() => true, (e) => (fail(e, '저장하지 못했어요. 이름을 확인해 주세요.'), false));
          if (!ok) return draw(cpCache.get(c.id));
          saved();
        };
        form = h(
          'div',
          { class: 'cp-form', 'data-bank-cp-form': 'alias', onkeydown: keys(submit, close) },
          field({ label: '통장에 찍히는 입금자 이름', input: alias, error: errAt('alias') }),
          formLine(),
          h('div', { class: 'sx-actions' }, btn('저장', submit, 'sx-btn-primary', { 'data-act': 'bank-cp-alias-add' }), btn('취소', close, 'sx-btn-quiet')),
        );
        focusFirst(alias);
      }
      const popName = `cp-add-${c.id}`;
      const menuOn = pop.open() === popName;
      const add = (kind) => () => ((cpAdd = { id: c.id, kind, vals: {} }), pop.toggle(null));
      const addBtn = h(
        'div',
        { class: 'ls-pop', 'data-pop': popName },
        iconBtn('plus', '계좌나 입금자 이름 더하기', () => pop.toggle(popName), { 'aria-haspopup': 'menu', 'aria-expanded': String(menuOn), 'data-act': 'bank-cp-add' }),
        menuOn
          ? h(
              'div',
              { class: 'menu is-right', role: 'menu', 'aria-label': '더하기' },
              h('button', { type: 'button', role: 'menuitem', class: 'menu-item', 'data-act': 'bank-cp-account-open', onclick: add('account') }, '계좌'),
              h('button', { type: 'button', role: 'menuitem', class: 'menu-item', 'data-act': 'bank-cp-alias-open', onclick: add('alias') }, '입금자 이름'),
            )
          : null,
      );
      const del = (what, id, name) => iconBtn('minus', `${name} 지우기`, () => ((cpAsk = { cp: c.id, what, id, name }), pop.toggle(null)), { 'data-act': 'bank-cp-del' });
      const accountRow = (a) => h('div', { class: 'cp-row', 'data-bank-cp-account': a.id }, h('span', { class: 'cp-row-main' }, `${a.bank ?? ''} 끝 ${a.last4}`), h('span', { class: 'cp-row-meta' }, a.holder ? `예금주 ${a.holder}` : ''), del('bank.deleteCpAccount', a.id, `${a.bank ?? ''} 끝 ${a.last4}`));
      const aliasRow = (a) => h('div', { class: 'cp-row', 'data-bank-alias': a.id }, h('span', { class: 'cp-row-main' }, a.nameRaw), h('span', { class: 'cp-row-meta' }, a.source === 'manual' ? '직접 입력' : a.source === 'learned' ? '확인에서 배움' : '계좌 예금주'), del('bank.deleteAlias', a.id, a.nameRaw));
      const empty = !accounts.length && !aliases.length && !form;
      into.replaceChildren(
        cpGroup('계좌와 입금자 이름', form ? null : addBtn, {}, accounts.map(accountRow), aliases.map(aliasRow), empty ? h('p', { class: 'pg-none' }, '등록한 계좌와 입금자 이름이 없어요') : null, form),
        h('section', { class: 'cp-group', 'aria-label': '받기로 한 날' }, h('div', { class: 'cp-group-body' }, termsRow)),
      );
    };
    const reload = async (into) => {
      const info = await call('bank.cpBanking', { counterpartyId: c.id }).catch(() => null);
      cpCache.set(c.id, info);
      if (info) cpFresh.add(c.id);
      draw(info, into);
    };
    draw(cpCache.get(c.id), box);
    if (!cpFresh.has(c.id)) void reload(box);
    return box;
  }

  function show({ cp = null, filter = null, tab = 'unpaid' } = {}) {
    Object.assign(s, { tab, side: 'recv', filter: filter ?? 'open', cp, cpAll: false, q: '', sel: null, detail: null, form: null }, cp || filter ? { view: 'list' } : {});
    rerender();
  }

  function addFileAccount() {
    show({ tab: 'accounts' });
    openAdd();
  }

  return { load, view, addFileAccount, cpSection, cpAskModal, closeCpAsk, ledgerChanged: () => cpFresh.clear(), show, asks };
}
