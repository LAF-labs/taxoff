import { checkFields, emailInput, field, keys } from './fields.js';
import { btn, dayText, fmtBiz, h, icon, won } from './shell-views.js';

const DONE_TEXT = { save: '저장했어요', print: '인쇄했어요', delete: '지웠어요', add: '추가했어요', change: '바꿨어요', received: '받았어요', part: '일부 받았어요', sent: '보냈어요', cancel: '취소했어요' };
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

/** 입금 맞추기: 받을 돈 한 건에 들어온 입금 하나나 현금을 고른다. 앱이 맞을 법하다고 본 입금만 미리 골라 둔다 */
export function depositCard(p, { call, toast, errOf }) {
  const billed = `${dayText(p.writtenOn)} 발급, ${won(p.total)}${p.remaining < p.total ? `, 남은 돈 ${won(p.remaining)}` : ''}`;
  const c = chatCard('deposit', { iconName: 'coin', title: `${p.name} 받을 돈`, sub: billed });
  const cash = { txnId: 'cash' };
  let pick = p.deposits[0]?.accept ? p.deposits[0].txnId : null;
  const yes = btn('맞추기', null, 'sx-btn-primary', { 'data-act': 'deposit-yes' });
  const rows = [...p.deposits, cash].map((d) => {
    const dot = h('span', { class: 'sx-cc-dot' });
    const row = h(
      'button',
      { type: 'button', class: 'sx-cc-pick', role: 'radio', 'data-deposit': d.txnId },
      dot,
      d === cash ? h('span', { class: 'sx-cc-pt' }, h('span', {}, '현금으로 받았어요')) : h('span', { class: 'sx-cc-pt' }, h('span', {}, `${dayText(d.day)} ${d.payer ?? '이름 없음'}`), d.account ? h('span', { class: 'sx-cc-p2' }, d.account) : null),
      d === cash ? null : h('span', { class: 'sx-cc-amt' }, won(d.amount)),
    );
    row.addEventListener('click', () => ((pick = d.txnId), paint()));
    return { row, dot, id: d.txnId };
  });
  function paint() {
    for (const r of rows) {
      r.row.setAttribute('aria-checked', String(r.id === pick));
      r.dot.replaceChildren(r.id === pick ? icon('check') : '');
    }
    yes.disabled = pick === null;
  }
  yes.onclick = c.run(
    async () => {
      if (pick === cash.txnId) {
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
  c.card.replaceChildren(c.head(), h('div', { class: 'sx-cc-picks', role: 'radiogroup', 'aria-label': `${p.name} 받을 돈` }, ...rows.map((r) => r.row)), c.actions(yes, no));
  paint();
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
