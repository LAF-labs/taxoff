import { btn, chip, h, icon, titleWithIcon } from './shell-views.js';

const LINE = '정부24에서 직접 발급해 주세요. 받은 PDF를 문서함에 넣으면 보관해 드려요.';
const importPdf = (act, id) => act.importDoc({ pick: true, g24: id });

const open = (g) => g.stage === 'guide' || g.stage === 'pick';
const p = (text, muted) => h('p', { class: `sx-body-sm${muted ? ' is-muted' : ''}` }, text);
const row = (...kids) => h('div', { class: 'sx-actions' }, ...kids);

export function g24Card(g, act) {
  const card = h('section', { class: 'sx-card', 'data-g24': g.id });
  if (open(g))
    card.addEventListener('click', (e) => {
      if (!e.target.closest('button')) act.openG24(g.id);
    });
  const stop = () => btn('그만두기', () => act.g24Stop(g.id), 'sx-btn-quiet');
  const body = {
    guide: [p('정부24에서 직접 발급해 주세요.'), row(btn('안내 보기', () => act.openG24(g.id), 'sx-btn-primary'), stop())],
    pick: [p('받은 PDF를 문서함에 넣어 주세요.'), row(btn('파일 고르기', () => act.openG24(g.id), 'sx-btn-primary'), stop())],
    saved: [p('문서함에 넣었어요.')],
    stopped: [p('그만뒀어요. 문서함에는 아무것도 넣지 않았어요.', true)],
  }[g.stage];
  const mark = g.stage === 'saved' ? 'doneCircle' : g.stage === 'stopped' ? 'cancel' : 'doc';
  const tone = g.stage === 'stopped' ? 'cancel' : open(g) ? 'wait' : '';
  card.append(h('div', { class: 'sx-card-hd' }, titleWithIcon(mark, `${g.doc}, 정부24`, tone)), ...body);
  return card;
}

export function g24Panel(g, act) {
  const head = h(
    'div',
    { class: 'sx-card-hd' },
    h('div', { class: 'sx-card-title' }, `${g.doc}, 정부24`),
    chip(g.stage === 'saved' ? 'done' : g.stage === 'stopped' ? 'stopped' : 'turn'),
    h('button', { type: 'button', class: 'panel-x', 'aria-label': '패널 닫기', onclick: act.closePanel }, icon('close')),
  );
  const panel = (stage, ...kids) => h('div', { class: 'panel-in', 'data-g24-panel': stage }, head, ...kids);
  if (g.stage === 'guide')
    return panel(
      'guide',
      p(LINE),
      row(btn('출력/저장했어요', () => act.g24Saved(g.id), 'sx-btn-primary', { 'data-act': 'g24-saved' })),
    );
  if (g.stage === 'pick') return panel('pick', p(LINE), row(btn('PDF 가져오기', () => importPdf(act, g.id), 'sx-btn-primary', { 'data-act': 'g24-import' })));
  if (g.stage === 'stopped') return panel('stopped', p('그만뒀어요. 문서함에는 아무것도 넣지 않았어요.', true));
  return panel('saved', p('문서함에 넣었어요.'), row(btn('문서함 보기', () => act.go('docs'))));
}
