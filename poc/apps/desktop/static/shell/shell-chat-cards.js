import { checkFields, emailInput, field, fieldBox, keys, vaultSecret } from './fields.js';
import { pickModal, sheetHead } from './shell-ui.js';
import { btn, dateKo, dayText, fmtBiz, h, icon, won } from './shell-views.js';

const DONE_TEXT = { save: '저장했어요', print: '인쇄했어요', delete: '지웠어요', add: '추가했어요', change: '바꿨어요', received: '받았어요', part: '일부 받았어요', sent: '보냈어요', stored: '넣었어요', cancel: '취소했어요' };
const CERT_KIND = { corp: '사업자', personal: '개인' };
const certName = (c) => [c.owner, CERT_KIND[c.kind]].filter(Boolean).join(' ');
const CP_STATE = { active: '계속사업자', paused: '휴업' };
const CP_NEXT = '세금계산서 받을 이메일도 알려 주시면 넣어 둘게요.';

function chatCard(kind, { iconName, title, sub: firstSub }) {
  let sub = firstSub;
  const card = h('div', { class: 'sx-card sx-chat-card', 'data-chat-card': kind });
  const head = (text, done, ic = iconName) =>
    h(
      'div',
      { class: 'sx-cc-hd' },
      h('span', { class: 'sx-cc-ic' }, icon(ic)),
      h('span', { class: 'sx-cc-t' }, h('span', { class: 'sx-cc-title' }, text ?? title), sub ? h('span', { class: 'sx-cc-sub' }, sub) : null),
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

export function cpAddCard(p, { call, toast, errOf, onAdded }) {
  const c = chatCard('cp_add', { iconName: 'building', title: p.name, sub: fmtBiz(p.bizNo) });
  const off = p.state === 'paused' || p.state === 'closed';
  const closed = p.closedOn ? `${Number(p.closedOn.slice(0, 4))}년 ${Number(p.closedOn.slice(5, 7))}월` : '';
  const stateText = p.state === null ? '확인 못 함' : p.state === 'closed' ? `폐업 ${closed}`.trim() : CP_STATE[p.state];
  const row = (label, value, cls) => h('div', { class: 'sx-cc-row' }, h('span', {}, label), h('span', cls ? { class: cls } : {}, value));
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
  const row = (label, value, cls) => h('div', { class: 'sx-cc-row' }, h('span', {}, label), h('span', cls ? { class: cls } : {}, value));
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
      h('div', { class: 'bk-sheet-acts is-two' }, btn('취소', close, 'sx-btn-quiet', { 'data-act': 'cert-sheet-cancel' }), btn('넣기', () => void save(), 'sx-btn-approve', { 'data-act': 'cert-sheet-put' })),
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
  const change = btn('바꾸기', null, 'sx-btn-primary', { 'data-act': 'pin-card-change' });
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
