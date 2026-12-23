import { keys, LIMITS, textInput } from './fields.js';
import { btn, h, icon, titleWithIcon } from './shell-views.js';
import { stage } from './shell-onboarding.js';

const shortSido = (road) => road.replace(/^(\S+?)(특별시|광역시|특별자치시|특별자치도)(?= )/, '$1');

export function createAddressCards({ call, putRun, stop, toast }) {
  const asks = new Map();
  const askOf = (id) => {
    if (!asks.has(id)) asks.set(id, { id, node: null, turn: null, road: null, detail: '', busy: false, chosen: null });
    return asks.get(id);
  };

  const row = (a, road) =>
    h(
      'button',
      { type: 'button', class: `sx-reply${road === a.road ? ' is-picked' : ''}`, 'data-road': road, onclick: () => ((a.road = road), paint(a), a.node.querySelector('.addr-detail input').focus()) },
      h('span', {}, shortSido(road)),
      road === a.road ? icon('check') : null,
    );

  function area(a) {
    if (a.busy || !a.turn) return h('div', { class: 'addr-area' });
    if (a.road) {
      const detail = textInput({ value: a.detail, max: LIMITS.addressDetail, placeholder: '예: 101호' });
      detail.addEventListener('input', () => (a.detail = detail.value));
      detail.addEventListener('keydown', keys(() => pick(a)));
      return h('div', { class: 'addr-area' }, row(a, a.road), h('label', { class: 'addr-detail' }, h('span', {}, '동/호'), detail));
    }
    if (a.turn.rows.length || !a.turn.search) return h('div', { class: 'addr-area' }, a.turn.rows.map((r) => row(a, r)));
    return h('div', { class: 'addr-area is-none', role: 'status' }, h('b', {}, '찾는 주소가 없어요'), h('span', {}, '길 이름과 번호를 넣어 주세요', h('br'), '예: 신탄진로 12'));
  }

  function paint(a) {
    a.node.querySelector('.addr-area').replaceWith(area(a));
    const find = a.node.querySelector('[data-act=address-find]');
    find.replaceChildren(a.busy ? stage.spinner() : '찾기');
    find.disabled = a.busy;
    a.node.querySelector('[data-act=address-pick]').disabled = a.busy || !a.road;
  }

  function show(a, turn) {
    a.busy = false;
    if (!turn) return void Object.assign(a, { turn: null, node: null });
    Object.assign(a, { turn, road: turn.road, detail: turn.detail });
    if (a.node) paint(a);
  }

  async function run(a, work) {
    a.busy = true;
    if (a.node) paint(a);
    try {
      await work();
    } catch {
      a.busy = false;
      if (a.node) paint(a);
      toast('앱이 바빠서 받지 못했어요. 잠시 뒤 다시 눌러 주세요.');
    }
  }

  const find = (a, input) => {
    const search = input.value.trim();
    if (search && !a.busy) void run(a, async () => show(a, await call('run.addressFind', { id: a.id, search })));
  };

  const pick = (a) => {
    if (!a.road || a.busy) return;
    const { road, detail } = a;
    void run(a, async () => {
      const next = await call('run.addressPick', { id: a.id, road, detail });
      a.chosen = [shortSido(road), detail.trim()].filter(Boolean).join(', ');
      show(a, null);
      putRun(next);
    });
  };

  function build(a, title) {
    const input = textInput({ max: LIMITS.addressSearch, 'aria-label': '주소' });
    input.addEventListener('input', () => {
      if (!a.turn) return;
      Object.assign(a, { turn: { ...a.turn, search: '', rows: [] }, road: null, detail: '' });
      paint(a);
    });
    input.addEventListener('keydown', keys(() => find(a, input)));
    a.node = h(
      'section',
      { class: 'sx-card addr-card', 'data-run': a.id, 'data-status': 'turn' },
      h('div', { class: 'sx-card-hd sx-run-hd' }, titleWithIcon('doc', title), btn('중지', () => stop(a.id), 'sx-btn-quiet', { 'data-act': 'stop' })),
      h('p', { class: 'addr-q' }, '주소를 골라 주세요'),
      h('div', { class: 'addr-find' }, input, btn('찾기', () => find(a, input), '', { 'data-act': 'address-find' })),
      h('div', { class: 'addr-area' }),
      btn('이 주소로 하기', () => pick(a), 'sx-btn-primary addr-go', { 'data-act': 'address-pick' }),
    );
    void run(a, async () => {
      const turn = await call('run.address', { id: a.id });
      input.value = turn?.search ?? '';
      show(a, turn);
    });
  }

  return {
    card(r, title) {
      const a = askOf(r.id);
      if (!a.node) build(a, title);
      return a.node;
    },
    line: (id) => asks.get(id)?.chosen ?? null,
  };
}
