import { checkFields, emailInput, field, fieldBox, keys, vaultSecret } from './fields.js';
import { pairErrText, pairLeftText, pairOnQr, pairTtlText, qrImg, SAS_LEN, sasBoxes, sasDigits } from './shell-pair.js';
import { pickModal, sheetHead } from './shell-ui.js';
import { btn, dateKo, dayText, fmtBiz, h, icon, won } from './shell-views.js';

const DONE_TEXT = { save: '저장했어요', print: '인쇄했어요', delete: '지웠어요', add: '추가했어요', change: '바꿨어요', received: '받았어요', part: '일부 받았어요', merged: '합쳤어요', apart: '별개예요', sent: '보냈어요', stored: '넣었어요', paired: '연결했어요', cancel: '취소했어요' };
const CERT_KIND = { corp: '사업자', personal: '개인' };
const certName = (c) => [c.owner, CERT_KIND[c.kind]].filter(Boolean).join(' ');
const CP_STATE = { active: '계속사업자', paused: '휴업' };
const CP_NEXT = '세금계산서 받을 이메일도 알려 주시면 넣어 둘게요.';

function chatCard(kind, { iconName, title, sub: firstSub }) {
  let sub = firstSub;
  const card = h('div', { class: 'sx-card sx-chat-card', 'data-chat-card': kind });
  const head = (text, done, ic = iconName, subText = sub) =>
    h(
      'div',
      { class: 'sx-cc-hd' },
      h('span', { class: 'sx-cc-ic' }, icon(ic)),
      h('span', { class: 'sx-cc-t' }, h('span', { class: 'sx-cc-title' }, text ?? title), subText ? h('span', { class: 'sx-cc-sub' }, subText) : null),
      done ? h('span', { class: 'sx-cc-done', role: 'status', 'data-card-done': done }, icon('check'), DONE_TEXT[done]) : null,
    );
  const run = (work, toast, errOf) => async () => {
    const all = [...card.querySelectorAll('button')];
    for (const b of all) b.disabled = true;
    try {
      await work();
    } catch (e) {
      toast(errOf(e));
    } finally {
      if (card.isConnected) for (const b of all) b.disabled = false;
    }
  };
  const actions = (...buttons) => h('div', { class: 'sx-cc-acts' }, ...buttons);
  const done = (state, ic, doneSub) => {
    if (doneSub !== undefined) sub = doneSub;
    card.replaceChildren(head(null, state, ic));
  };
  return { card, head, run, actions, done };
}

export function fileCard(f, { call, toast, errOf, onDeleted }) {
  const doc = f.type === 'doc';
  const title = doc ? f.name : `${Number(f.month.slice(5))}월 리포트`;
  const sub = doc ? (dayText(f.issuedOn) ? `${dayText(f.issuedOn)} 발급` : null) : f.pages ? `PDF ${f.pages}쪽` : 'PDF';
  const c = chatCard(f.type, { iconName: doc ? 'doc' : 'report', title, sub });
  const target = doc ? { doc: f.id } : { report: f.name };
  const act = (work) => c.run(work, toast, errOf);
  const fileAct = (how) => async () => {
    const r = await call('chat.file', { how, ...target });
    if (how !== 'open' && r?.done) c.done(how);
  };
  function confirm() {
    const yes = btn('지우기', null, 'sx-btn-primary', { 'data-act': 'file-delete-yes' });
    yes.onclick = act(async () => {
      await call('docs.delete', { id: f.id });
      c.done('delete', 'trash');
      onDeleted();
    });
    c.card.replaceChildren(c.head(`${title} 지울까요?`, null, 'trash'), c.actions(yes, btn('취소', actions, 'sx-btn-quiet', { 'data-act': 'file-delete-no' })));
  }
  function actions() {
    const open = btn('열기', null, 'sx-btn-primary', { 'data-act': 'file-open' });
    const save = btn('저장', null, '', { 'data-act': 'file-save' });
    const print = doc && !f.print ? null : btn('인쇄', null, '', { 'data-act': 'file-print' });
    const del = doc ? btn('지우기', confirm, 'sx-btn-quiet', { 'data-act': 'file-delete' }) : null;
    open.onclick = act(fileAct('open'));
    save.onclick = act(fileAct('save'));
    if (print) print.onclick = act(fileAct('print'));
    c.card.replaceChildren(c.head(), c.actions(open, save, print, del));
  }
  if (doc && f.confirm) confirm();
  else actions();
  return c.card;
}

const row = (label, value, cls) => h('div', { class: 'sx-cc-row' }, h('span', {}, label), h('span', cls ? { class: cls } : {}, value));

export function cpAddCard(p, { call, toast, errOf, onAdded }) {
  const c = chatCard('cp_add', { iconName: 'building', title: p.name, sub: fmtBiz(p.bizNo) });
  const off = p.state === 'paused' || p.state === 'closed';
  const closed = p.closedOn ? `${Number(p.closedOn.slice(0, 4))}년 ${Number(p.closedOn.slice(5, 7))}월` : '';
  const stateText = p.state === null ? '확인 못 함' : p.state === 'closed' ? `폐업 ${closed}`.trim() : CP_STATE[p.state];
  const rows = h('div', { class: 'sx-cc-rows' }, row('상태', stateText, off ? 'is-attention' : p.state === null ? 'is-none' : null), off ? null : row('받는 이메일', '없음', 'is-none'));
  const add = btn(off ? '그래도 추가' : '추가하기', null, off ? '' : 'sx-btn-primary', { 'data-act': 'cp-add-yes' });
  add.onclick = c.run(
    async () => {
      const r = await call('counterparty.save', { id: null, name: p.name, bizNo: p.bizNo, rep: '', phone: '', email: '', item: '', certHold: null });
      c.done('add');
      c.card.after(h('p', { 'data-cp-next': '' }, CP_NEXT));
      onAdded(r);
    },
    toast,
    errOf,
  );
  const no = btn('취소', () => c.done('cancel'), 'sx-btn-quiet', { 'data-act': 'cp-add-no' });
  c.card.replaceChildren(c.head(), rows, c.actions(add, no));
  return c.card;
}

export function emailCard(p, { call, toast, errOf, onSaved }) {
  const c = chatCard('email', { iconName: 'mail', title: p.target === 'cp' ? `${p.name} 받는 이메일` : `${p.name} 이메일`, sub: null });
  const input = p.next ? null : emailInput({ name: 'email', value: p.now ?? '', required: true, 'data-cc-email': '' });
  const body = input ? field({ label: '이메일', input }) : h('div', { class: 'sx-cc-rows' }, row('지금', p.now ?? '없음', 'is-none'), row('바꿀 것', p.next, 'is-strong'));
  const change = btn('바꾸기', null, 'sx-btn-primary', { 'data-act': 'email-change' });
  change.onclick = c.run(
    async () => {
      if (input && !checkFields([input])) return;
      const email = p.next ?? input.value.trim();
      const r = p.target === 'cp' ? await call('counterparty.setEmail', { id: p.id, email }) : await call('profile.edit', { fields: { email } });
      c.done('change', undefined, email);
      onSaved(r);
    },
    toast,
    errOf,
  );
  const no = btn('취소', () => c.done('cancel'), 'sx-btn-quiet', { 'data-act': 'email-no' });
  if (input) input.addEventListener('keydown', keys(() => change.click(), () => no.click()));
  c.card.replaceChildren(c.head(), body, c.actions(change, no));
  if (input)
    queueMicrotask(() => {
      if (!input.isConnected) return;
      input.focus();
      input.select();
    });
  return c.card;
}

/** 고르기 줄: 하나만 고른다. 고른 줄이 바뀔 때마다 onPick(id) */
function pickRows(label, items, first, onPick) {
  let pick = first;
  const rows = items.map((x) => {
    const dot = h('span', { class: 'sx-cc-dot' });
    const row = h('button', { type: 'button', class: 'sx-cc-pick', role: 'radio', ...x.attrs }, dot, h('span', { class: 'sx-cc-pt' }, h('span', {}, x.title), x.sub ? h('span', { class: 'sx-cc-p2' }, x.sub) : null), x.tail ?? null);
    row.addEventListener('click', () => ((pick = x.id), paint()));
    return { row, dot, id: x.id };
  });
  function paint() {
    for (const r of rows) {
      r.row.setAttribute('aria-checked', String(r.id === pick));
      r.dot.replaceChildren(r.id === pick ? icon('check') : '');
    }
    onPick(pick);
  }
  paint();
  return { el: h('div', { class: 'sx-cc-picks', role: 'radiogroup', 'aria-label': label }, ...rows.map((r) => r.row)), pick: () => pick };
}

/** 입금 맞추기: 받을 돈 한 건에 들어온 입금 하나나 현금을 고른다. 앱이 맞을 법하다고 본 입금만 미리 골라 둔다 */
export function depositCard(p, { call, toast, errOf }) {
  const billed = `${dayText(p.writtenOn)} 발급, ${won(p.total)}${p.remaining < p.total ? `, 남은 돈 ${won(p.remaining)}` : ''}`;
  const c = chatCard('deposit', { iconName: 'coin', title: `${p.name} 받을 돈`, sub: billed });
  const yes = btn('맞추기', null, 'sx-btn-primary', { 'data-act': 'deposit-yes' });
  const items = [
    ...p.deposits.map((d) => ({ id: d.txnId, title: `${dayText(d.day)} ${d.payer ?? '이름 없음'}`, sub: d.account, tail: h('span', { class: 'sx-cc-amt' }, won(d.amount)), attrs: { 'data-deposit': d.txnId } })),
    { id: 'cash', title: '현금으로 받았어요', attrs: { 'data-deposit': 'cash' } },
  ];
  const picks = pickRows(`${p.name} 받을 돈`, items, p.deposits[0]?.accept ? p.deposits[0].txnId : null, (id) => (yes.disabled = id === null));
  yes.onclick = c.run(
    async () => {
      const pick = picks.pick();
      if (pick === 'cash') {
        await call('bank.markReceived', { receivableId: p.receivableId, method: 'cash' });
        return c.done('received', undefined, `현금, ${won(p.remaining)}`);
      }
      const d = p.deposits.find((x) => x.txnId === pick);
      if (d.accept) await call('bank.accept', { txnId: d.txnId, ids: d.accept.ids.join(','), closeFee: d.accept.closeFee });
      else await call('bank.attach', { txnId: d.txnId, receivableId: p.receivableId });
      c.done(d.full ? 'received' : 'part', undefined, `${dayText(d.day)} 입금, ${won(d.amount)}`);
    },
    toast,
    errOf,
  );
  const no = btn('취소', () => c.done('cancel'), 'sx-btn-quiet', { 'data-act': 'deposit-no' });
  c.card.replaceChildren(c.head(), picks.el, c.actions(yes, no));
  return c.card;
}

const BILL_ROWS = 3;
const gapText = (gap, fee) => (gap > 0 ? [fee ? '수수료' : '더 받을 돈', won(gap)] : gap < 0 ? ['더 들어온 돈', won(-gap)] : null);
const billText = (day, more) => `${dayText(day)} ${more ? `외 ${more}장 ` : ''}계산서`;

/** 앱이 먼저 묻는 입금 하나(ADR-111). x = 받을 돈의 asks() 한 줄 */
export function depositAskCard(x, { call, toast, errOf, onDone }) {
  const mixed = new Set(x.txns.map((t) => t.payer)).size > 1;
  const from = (t) => (mixed ? t.payer : x.payer) ?? '입금';
  const paid = `${x.txns.map((t) => dayText(t.day)).join(', ')} ${mixed ? '입금' : (x.payer ?? '입금')} ${won(x.amount)}`;
  const split = x.txns.length > 1;
  const c = chatCard('deposit_ask', { iconName: 'coin', title: x.name, sub: x.picks ? paid : null });
  const yes = btn('합치기', null, 'sx-btn-primary', { 'data-act': 'deposit-ask-yes' });
  const no = btn('별개예요', null, 'sx-btn-quiet', { 'data-act': 'deposit-ask-no' });
  const picks = x.picks && pickRows(x.name, x.picks.map((p, i) => ({ id: i, title: p.name ?? billText(p.day, p.ids.length - 1), sub: [p.name && billText(p.day, p.ids.length - 1), gapText(p.gap, p.fee)?.join(' ')].filter(Boolean).join(', ') || null, tail: h('span', { class: 'sx-cc-amt' }, won(p.amount)), attrs: { 'data-deposit-bill': p.ids[0] } })), x.picks.findIndex((p) => p.first), () => {});
  const bills = x.bills.length > BILL_ROWS ? [row(billText(x.bills[0].writtenOn, x.bills.length - 1), won(x.bills.reduce((n, v) => n + v.remaining, 0)))] : x.bills.map((v) => row(`${billText(v.writtenOn)}${v.remaining < v.total ? ' 남은 돈' : ''}`, won(v.remaining)));
  const gap = gapText(x.gap, x.accept?.some((a) => a[2]));
  const body = picks ? picks.el : h('div', { class: 'sx-cc-rows' }, ...x.txns.map((t) => row(`${dayText(t.day)} ${from(t)}`, won(t.amount), 'is-strong')), ...bills, gap && row(...gap));
  const text = split ? `${x.txns.length === 2 ? '두' : '세'} 번에 나눠 들어온 것 같아요. 합칠까요?` : picks ? '어느 계산서와 합칠까요?' : '이 입금, 계산서와 합칠까요?';
  const box = h('div', { class: 'sx-app', 'data-deposit-ask': '' }, h('p', {}, text), c.card);
  const end = (state) => {
    c.done(state, undefined, paid);
    box.replaceChildren(c.card);
    onDone();
  };
  yes.onclick = c.run(
    async () => {
      const p = picks && x.picks[picks.pick()];
      const accept = p ? [[x.txns[0].id, p.ids, p.fee]] : x.accept;
      await call('bank.acceptMany', { items: accept.map(([t, ids, f]) => `${t}>${ids.join(',')}>${f ? 1 : 0}`).join(';') });
      end('merged');
    },
    toast,
    errOf,
  );
  no.onclick = c.run(
    async () => {
      await call('bank.apart', { txnIds: x.txns.map((t) => t.id).join() });
      end('apart');
    },
    toast,
    errOf,
  );
  c.card.replaceChildren(c.head(), body, c.actions(yes, no));
  return box;
}

/** 홈택스 로그인 고르기: 이 PC에서 쓸 수 있는 인증서와 간편인증 가운데 하나. 지금 쓰는 것을 미리 골라 둔다 */
export function authPickCard(p, { call, toast, errOf, onPicked }) {
  const c = chatCard('auth', { iconName: 'shield', title: '홈택스 로그인', sub: null });
  const yes = btn('이걸로 하기', null, 'sx-btn-primary', { 'data-act': 'auth-card-yes' });
  const items = [
    ...p.certs.map((x) => ({ id: x.id, title: certName(x), sub: `${dateKo(x.expiresOn)}까지`, attrs: { 'data-auth-pick': x.id } })),
    { id: 'simple', title: '간편인증', sub: '카카오, 네이버, 토스', attrs: { 'data-auth-pick': 'simple' } },
  ];
  const picks = pickRows('홈택스 로그인', items, p.pick, (id) => (yes.disabled = id === null));
  yes.onclick = c.run(
    async () => {
      const id = picks.pick();
      const r = await call('auth.pick', id === 'simple' ? { choice: 'simple' } : { choice: 'cert', certId: id });
      c.done('change', undefined, items.find((x) => x.id === id).title);
      onPicked(r);
    },
    toast,
    errOf,
  );
  const no = btn('취소', () => c.done('cancel'), 'sx-btn-quiet', { 'data-act': 'auth-card-no' });
  c.card.replaceChildren(c.head(), picks.el, c.actions(yes, no));
  return c.card;
}

/** 인증서 비밀번호: [넣기]는 금고 창을 띄우고, 넣은 비밀번호는 설정의 인증서 비밀번호 저장과 같은 자리에 둔다 */
export function certPwCard(p, { openSheet }) {
  const name = certName(p);
  const c = chatCard('cert_pw', { iconName: 'lock', title: '인증서 비밀번호', sub: name });
  const put = btn('넣기', null, 'sx-btn-approve', { 'data-act': 'cert-pw-card-put' });
  put.onclick = () => openSheet({ title: '인증서 비밀번호', sub: name, onSaved: () => c.card.isConnected && c.done('stored') });
  const hd = c.head();
  hd.append(put);
  c.card.replaceChildren(hd);
  return c.card;
}

/** 인증서 비밀번호 금고 창. 비밀번호는 금고 칸에만 있고 이 창은 저장만 부른다 */
export function createCertSheet({ call, errText, rerender, onStored }) {
  let s = null;
  const close = () => {
    s = null;
    rerender();
  };
  async function save() {
    if (!s || s.busy) return;
    const cur = s;
    cur.busy = true;
    try {
      await call('certMemory.save', {});
      onStored();
    } catch (e) {
      cur.busy = false;
      if (s !== cur) return;
      cur.err = errText(e) === 'empty' ? '인증서 비밀번호를 넣어 주세요.' : '넣지 못했어요. 다시 넣어 주세요.';
      cur.node = null;
      return rerender();
    }
    if (s === cur) close();
    cur.onSaved();
  }
  function view() {
    if (!s) return null;
    if (s.node) return s.node;
    const input = vaultSecret({ onEnter: () => void save(), 'aria-label': s.title, 'aria-invalid': s.err ? 'true' : null, 'data-focus': '' });
    s.node = pickModal(
      { id: 'cert-sheet', head: sheetHead('cert-sheet', s.title, s.sub, close), attrs: { class: 'bk-sheet', 'data-cert-sheet': '' } },
      h('div', { class: s.err ? 'bk-idbox is-invalid' : 'bk-idbox' }, h('div', { class: 'bk-idrow' }, h('span', {}, '비밀번호'), fieldBox(input))),
      s.err ? h('p', { class: 'bk-sheet-err', role: 'alert' }, s.err) : null,
      h('div', { class: 'bk-sheet-acts is-two' }, btn('넣기', () => void save(), 'sx-btn-approve', { 'data-act': 'cert-sheet-put' }), btn('취소', close, 'sx-btn-quiet', { 'data-act': 'cert-sheet-cancel' })),
    );
    return s.node;
  }
  return {
    open(o) {
      s = { ...o, busy: false, err: null, node: null };
      rerender();
    },
    modal: view,
    close,
  };
}

let phoneOwner = null;
/** 폰 연결 상태가 바뀌면 [QR 띄우기]를 누른 카드를 다시 그린다 */
export function phonePaint(p) {
  phoneOwner?.paint(p);
}
/** 다른 카드나 설정의 폰 연결 창이 연결을 새로 열면, 앞 카드는 [QR 띄우기]로 돌아간다 */
export function phoneRelease() {
  const o = phoneOwner;
  phoneOwner = null;
  o?.reset();
}

/** 폰 연결: [QR 띄우기]는 설정의 폰 연결과 같은 연결을 카드 안에서 연다. 폰에 뜬 6자리를 카드에 넣으면 끝난다 */
export function phoneCard({ act }) {
  const c = chatCard('phone', { iconName: 'phone', title: '폰 연결', sub: '폰 택스오프 앱으로 찍기' });
  let started = false;
  const start = btn('QR 띄우기', null, 'sx-btn-primary', { 'data-act': 'phone-card-start' });
  const owner = {
    paint: (p) => paint(p),
    reset: () => {
      started = false;
      if (c.card.isConnected) first(false);
    },
  };
  start.onclick = () => {
    phoneRelease();
    phoneOwner = owner;
    started = false;
    void act.start();
  };
  function first(busy) {
    start.disabled = busy;
    const hd = c.head();
    hd.append(start);
    c.card.replaceChildren(hd);
  }
  const qrBox = (v, busy) => {
    const qr = v.step === 'waiting_phone' ? qrImg(v.qr) : null;
    const expired = v.step === 'failed';
    return h(
      'div',
      { class: 'sx-cc-qr', 'data-pair': v.step },
      qr ? h('div', { class: 'pair-qr' }, qr) : h('div', { class: 'pair-qr is-empty' }, expired ? btn('새 QR', act.retry, 'sx-btn-primary', { 'data-act': 'phone-card-retry', disabled: busy }) : h('span', { class: 'pair-spin', 'aria-hidden': 'true' })),
      expired ? h('span', { class: 'sx-cc-ttl' }, 'QR 시간이 지났어요') : qr && v.expiresAt ? h('span', { class: 'sx-cc-ttl', 'data-pair-ttl': String(v.expiresAt) }, pairTtlText(v.expiresAt)) : null,
    );
  };
  function sas(v, busy, shake) {
    const checking = v.step === 'checking';
    const submit = (code) => !busy && !checking && sasDigits(code).length === SAS_LEN && act.submit(sasDigits(code));
    const wrong = (v.error === 'pair.sas_wrong' || v.error === 'pair.sas_shape') && !act.codeOf();
    const boxes = sasBoxes(act, { disabled: checking || busy, wrong, shake: wrong && shake, onFull: submit });
    const msg = v.error
      ? h('span', { class: 'is-err', role: 'alert', 'data-pair-error': v.error }, v.error === 'pair.sas_wrong' ? `숫자가 달라요.${v.triesLeft ? ` ${v.triesLeft}번 더 넣을 수 있어요.` : ''}` : pairErrText(v.error))
      : h('span', {}, checking ? '폰과 맞춰 보는 중이에요…' : '다 넣으면 바로 확인해요.');
    const go = btn(checking ? '확인하는 중…' : '연결', () => submit(act.codeOf()), 'sx-btn-primary', { 'data-act': 'phone-card-submit', disabled: busy || checking });
    const no = btn('취소', act.cancel, 'sx-btn-quiet', { 'data-act': 'phone-card-cancel', disabled: busy });
    c.card.replaceChildren(
      c.head('폰에 뜬 6자리를 넣어 주세요', null, undefined, `${v.phoneName || '폰'} 화면에 뜬 숫자예요`),
      boxes,
      h('div', { class: 'sx-cc-line' }, msg, checking || !v.expiresAt ? null : h('span', { 'data-pair-left': String(v.expiresAt) }, pairLeftText(v.expiresAt))),
      c.actions(go, no),
    );
    if (!busy && !checking) boxes.querySelectorAll('.sas-box')[Math.min(act.codeOf().length, SAS_LEN - 1)]?.focus({ preventScroll: true });
  }
  function paint({ view: v, busy, shake }) {
    if (!c.card.isConnected) return void (phoneOwner === owner && (phoneOwner = null));
    const step = v?.step ?? 'idle';
    if (!started && (step === 'opening' || step === 'waiting_phone' || step === 'awaiting_sas' || step === 'checking')) started = true;
    if (!started) return first(busy);
    if (step === 'idle' || step === 'paired') {
      phoneOwner = null;
      return step === 'paired' ? c.done('paired', undefined, v.phoneName || '폰') : c.done('cancel');
    }
    if (step === 'awaiting_sas' || step === 'checking') return sas(v, busy, shake);
    if (pairOnQr(v)) return c.card.replaceChildren(c.head(), qrBox(v, busy));
    const expired = v.error === 'pair.expired';
    c.card.replaceChildren(c.head('연결이 멈췄어요', null, 'warn', null), h('p', { class: 'sx-cc-line', 'data-pair-error': v.error ?? '' }, h('span', {}, expired ? '6자리는 QR을 띄운 뒤 2분 안에 넣어야 해요.' : pairErrText(v.error))), c.actions(btn('새 QR로 다시', act.retry, 'sx-btn-primary', { 'data-act': 'phone-card-retry', disabled: busy })));
  }
  first(false);
  return c.card;
}

const pinWaits = new Set();
/** PIN을 바꿨다는 알림이 오면 [바꾸기]를 누른 PIN 카드를 바꿨어요로 닫는다. 닫은 카드가 있으면 true */
export function pinChanged() {
  const had = pinWaits.size > 0;
  for (const done of pinWaits) done();
  pinWaits.clear();
  return had;
}

/** PIN 바꾸기: [바꾸기]는 설정의 PIN 바꾸기와 같은 금고 창을 띄운다 */
export function pinCard({ startChange }) {
  const c = chatCard('pin', { iconName: 'lock', title: 'PIN 바꾸기', sub: null });
  const change = btn('바꾸기', null, 'sx-btn-approve', { 'data-act': 'pin-card-change' });
  const done = () => c.card.isConnected && c.done('change');
  change.onclick = async () => {
    change.disabled = true;
    pinWaits.add(done);
    if (!(await startChange())) pinWaits.delete(done);
    change.disabled = false;
  };
  const hd = c.head();
  hd.append(change);
  c.card.replaceChildren(hd);
  return c.card;
}

/** 의견 보내기: 앱이 적어 둔 말을 고쳐 보낸다. 화면은 켰을 때만 이 창을 찍어 같이 보낸다 */
export function feedbackCard(p, { call, toast, sentText }) {
  const c = chatCard('feedback', { iconName: 'chat', title: '의견 보내기', sub: null });
  const note = h('textarea', { class: 'sx-cc-note', maxlength: '2000', rows: '3', 'aria-label': '의견', placeholder: '불편한 점이나 바라는 점을 적어 주세요', 'data-cc-note': '' });
  note.value = p.note;
  let shot = false;
  const sw = h('button', { type: 'button', class: 'sx-switch', role: 'switch', 'aria-checked': 'false', 'aria-label': '화면 함께 보내기', 'data-act': 'feedback-shot' });
  sw.onclick = () => sw.setAttribute('aria-checked', String((shot = !shot)));
  const send = btn('보내기', null, 'sx-btn-primary', { 'data-act': 'feedback-card-send' });
  send.onclick = c.run(
    async () => {
      const text = note.value.trim();
      if (!text) return note.focus();
      if (shot) await call('feedback.capture');
      const r = await call('feedback.send', { note: text, shot, logs: true });
      if (r.result === 'sent') c.done('sent');
      else toast(sentText(r.result));
    },
    toast,
    () => sentText('failed'),
  );
  const no = btn('취소', () => c.done('cancel'), 'sx-btn-quiet', { 'data-act': 'feedback-card-no' });
  c.card.replaceChildren(c.head(), note, h('div', { class: 'sx-cc-row is-switch' }, h('span', {}, '화면 함께 보내기'), sw), c.actions(send, no));
  return c.card;
}
