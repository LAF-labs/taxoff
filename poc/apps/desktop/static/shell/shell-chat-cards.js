import { btn, dayText, h, icon } from './shell-views.js';

const DONE_TEXT = { save: '저장했어요', print: '인쇄했어요', delete: '지웠어요' };

export function fileCard(f, { call, toast, errOf, onDeleted }) {
  const doc = f.type === 'doc';
  const card = h('div', { class: 'sx-card sx-file-card', 'data-file-card': f.type });
  const title = doc ? f.name : `${Number(f.month.slice(5))}월 리포트`;
  const sub = doc ? (dayText(f.issuedOn) ? `${dayText(f.issuedOn)} 발급` : null) : f.pages ? `PDF ${f.pages}쪽` : 'PDF';
  const target = doc ? { doc: f.id } : { report: f.name };
  const head = (iconName, text, done) =>
    h(
      'div',
      { class: 'sx-file-hd' },
      h('span', { class: 'sx-file-ic' }, icon(iconName)),
      h('span', { class: 'sx-file-t' }, h('span', { class: 'sx-file-title' }, text), sub ? h('span', { class: 'sx-file-sub' }, sub) : null),
      done ? h('span', { class: 'sx-file-done', role: 'status', 'data-file-done': done }, icon('check'), DONE_TEXT[done]) : null,
    );
  const run = (el, work) => async () => {
    const all = [...card.querySelectorAll('button')];
    for (const b of all) b.disabled = true;
    try {
      await work();
    } catch (e) {
      toast(errOf(e));
    } finally {
      if (el.isConnected) for (const b of all) b.disabled = false;
    }
  };
  const fileAct = (how) => async () => {
    const r = await call('chat.file', { how, ...target });
    if (how !== 'open' && r?.done) show(how);
  };
  const actions = (...buttons) => h('div', { class: 'sx-file-acts' }, ...buttons);
  function show(state) {
    if (state === 'confirm') {
      const yes = btn('지우기', null, 'sx-btn-primary', { 'data-act': 'file-delete-yes' });
      yes.onclick = run(yes, async () => {
        await call('docs.delete', { id: f.id });
        show('delete');
        onDeleted();
      });
      card.replaceChildren(head('trash', `${title} 지울까요?`), actions(yes, btn('취소', () => show('actions'), 'sx-btn-quiet', { 'data-act': 'file-delete-no' })));
      return;
    }
    if (state !== 'actions') {
      card.replaceChildren(head(state === 'delete' ? 'trash' : doc ? 'doc' : 'report', title, state));
      return;
    }
    const open = btn('열기', null, 'sx-btn-primary', { 'data-act': 'file-open' });
    const save = btn('저장', null, '', { 'data-act': 'file-save' });
    const print = doc && !f.print ? null : btn('인쇄', null, '', { 'data-act': 'file-print' });
    const del = doc ? btn('지우기', () => show('confirm'), 'sx-btn-quiet', { 'data-act': 'file-delete' }) : null;
    open.onclick = run(open, fileAct('open'));
    save.onclick = run(save, fileAct('save'));
    if (print) print.onclick = run(print, fileAct('print'));
    card.replaceChildren(head(doc ? 'doc' : 'report', title), actions(open, save, print, del));
  }
  show(doc && f.confirm ? 'confirm' : 'actions');
  return card;
}
