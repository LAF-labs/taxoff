/* global document, location, history, addEventListener */
(() => {
  const app = document.getElementById('app');
  const TAB = 'sax-admin-tab';
  const NAME = 'sax-admin-name';

  const h = (tag, props = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    el.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false));
    return el;
  };
  const btn = (text, cls, onclick, props = {}) => h('button', { type: 'button', class: `btn ${cls}`, onclick, ...props }, text);

  const kst = (ms) => new Date(ms + 9 * 3600_000);
  const dayOf = (ms) => kst(ms).toISOString().slice(0, 10);
  const today = () => dayOf(Date.now());
  const md = (ms) => {
    const k = kst(ms);
    const y = k.getUTCFullYear() === kst(Date.now()).getUTCFullYear() ? '' : `${k.getUTCFullYear()}년 `;
    return `${y}${k.getUTCMonth() + 1}월 ${k.getUTCDate()}일`;
  };
  const near = (ms) => {
    const gap = Math.round((Date.parse(today()) - Date.parse(dayOf(ms))) / 86400_000);
    return gap === 0 ? '오늘' : gap === 1 ? '어제' : gap === -1 ? '내일' : md(ms);
  };
  const time = (ms) => `${near(ms)} ${kst(ms).toISOString().slice(11, 16)}`;
  const won = (n) => `${n.toLocaleString('ko-KR')}원`;
  const usd = (n) => `$${n.toFixed(2)}`;
  const addMonths = (n) => {
    const [y, m, d] = today().split('-').map(Number);
    const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
    return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
  };

  const eul = (w) => {
    const c = w.charCodeAt(w.length - 1) - 0xac00;
    return `${w}${(c >= 0 && c < 11172 ? c % 28 : /[013678LMNR]$/i.test(w)) ? '을' : '를'}`;
  };

  const STATE = { trial: '체험', paid: '구독', failed: '결제 실패', promo: '프로모션', ended: '끝남', deleted: '삭제됨' };
  const PAY = { paid: '결제됨', failed: '결제 실패', refunding: '환불 확인 중', refunded: '환불됨' };
  const when = (w) => {
    if (!w) return '';
    if (w.kind === 'charge') return `${near(w.at)} 결제`;
    if (w.kind === 'retry') return `${near(w.at)} 다시 결제`;
    if (w.kind === 'leave') return `${near(w.at)} 탈퇴`;
    return `${near(w.at)} 끝`;
  };
  const ERR = {
    'account.phone_taken': '다른 회원이 쓰는 번호예요',
    'policy.rate_limited': '15분 뒤에 다시 해 주세요',
    'account.charge_running': '지금 결제하는 중이에요. 15분 뒤에 다시 해 주세요',
    'account.refund_unavailable': '환불할 수 없는 결제예요',
    'account.refund_failed': '토스가 환불을 거절했어요. 돈은 그대로예요',
  };
  const say = (e) => ERR[e.code] ?? '잠시 뒤 다시 해 주세요';

  const call = async (path, body = {}) => {
    const r = await fetch(`/admin/api${path}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-admin-tab': sessionStorage.getItem(TAB) ?? '' }, body: JSON.stringify(body) });
    const out = await r.json().catch(() => ({}));
    if (r.ok) return out;
    throw Object.assign(new Error('admin'), { code: out.error, status: r.status });
  };
  const signedOut = () => {
    sessionStorage.removeItem(TAB);
    sessionStorage.removeItem(NAME);
    login();
  };

  const field = (id, label, props) => {
    const input = h('input', { id, class: 'in', ...props });
    return { input, el: h('div', {}, h('label', { for: id }, label), input) };
  };
  const enter = (r) => {
    sessionStorage.setItem(TAB, r.tab);
    sessionStorage.setItem(NAME, r.name);
    route();
  };
  const gate = (title, fields, go, wrong, submit) => {
    turn += 1;
    const err = h('p', { class: 'err', role: 'alert' });
    const ok = h('button', { class: 'btn pri' }, go);
    app.replaceChildren(
      h('form', { class: 'login', onsubmit: async (e) => {
        e.preventDefault();
        ok.disabled = true;
        err.textContent = '';
        try {
          enter(await submit());
        } catch (x) {
          if (x.status === 401 && sessionStorage.getItem(TAB)) return signedOut();
          err.textContent = x.code === 'account.unauthorized' || x.code === 'request.param_rejected' ? wrong : say(x);
          ok.disabled = false;
        }
      } }, h('h1', {}, title), ...fields.map((f) => f.el), err, ok),
    );
    fields.find((f) => !f.input.value)?.input.focus();
  };
  const login = () => {
    const n = field('n', '이메일', { autocomplete: 'username', required: true, maxlength: 254 });
    const p = field('p', '비밀번호', { type: 'password', autocomplete: 'current-password', required: true });
    gate('택스오프 관리', [n, p], '들어가기', '이메일이나 비밀번호가 달라요', () => call('/login', { name: n.input.value, pw: p.input.value }));
  };
  const setEmail = () => {
    const e = field('e', '이메일', { type: 'email', autocomplete: 'email', required: true, maxlength: 254, placeholder: 'name@example.com' });
    gate('로그인할 이메일', [e], '정하기', '쓸 수 없는 이메일이에요', async () => ({ name: (await call('/email', { email: e.input.value })).name, tab: sessionStorage.getItem(TAB) }));
  };
  const invited = async (token) => {
    history.replaceState(null, '', '/admin');
    let name;
    try {
      name = (await call('/invite', { token })).name;
    } catch (x) {
      app.replaceChildren(h('div', { class: 'login' }, h('h1', {}, x.code === 'account.unauthorized' ? '쓸 수 없는 링크예요' : say(x)), btn('들어가기', 'pri', login)));
      return;
    }
    const n = field('n', '이메일', { autocomplete: 'username', readonly: true, value: name });
    const p = field('p', '비밀번호 (10자 이상)', { type: 'password', autocomplete: 'new-password', required: true, minlength: 10 });
    gate('비밀번호 정하기', [n, p], '정하고 들어가기', '쓸 수 없는 링크예요', () => call('/password', { token, pw: p.input.value }));
  };

  const TABS = [['', '대시보드'], ['members?all', '회원'], ['payments', '결제'], ['log', '기록'], ['operators', '운영자']];
  const frame = (mine, tab, ...kids) =>
    mine === turn && app.replaceChildren(
      h('header', { class: 'top' }, h('strong', {}, '택스오프'), ...TABS.map(([to, text]) => h('a', { href: `#${to}`, 'aria-current': to.split('?')[0] === tab ? 'page' : null }, text)), h('span', { class: 'me' }, sessionStorage.getItem(NAME) ?? ''), h('button', { type: 'button', onclick: () => call('/logout').then(signedOut, signedOut) }, '나가기')),
      h('main', { class: tab === 'payments' ? 'pay' : '' }, ...kids),
    );

  const ask = (title, body, go, cls, run) =>
    new Promise((done) => {
      const err = h('p', { class: 'err', role: 'alert' });
      const ok = h('button', { class: `btn ${cls}` }, go);
      const d = h('dialog', { 'aria-label': title, onclose: () => (d.remove(), done(false)) }, h('form', { onsubmit: async (e) => {
        e.preventDefault();
        if (ok.disabled) return;
        ok.disabled = true;
        err.textContent = '';
        try {
          const r = await run();
          done(r ?? true);
          d.close();
        } catch (x) {
          if (x.status === 401) return d.close(), signedOut();
          err.textContent = x.code === 'request.param_rejected' ? '적은 것을 확인해 주세요' : say(x);
          ok.disabled = false;
        }
      } }, h('h2', {}, title), ...body, err, h('div', { class: 'acts' }, btn('닫기', '', () => d.close()), ok)));
      document.body.append(d);
      d.showModal();
    });

  const big = (label, value, sub, to) => h(to === undefined ? 'div' : 'a', to === undefined ? {} : { href: to }, h('span', {}, label), h('b', {}, value), h('span', {}, sub ?? ''));
  const chart = (label, days, floor, text) => {
    const max = Math.max(floor, ...days.map((x) => x.n));
    const bars = days.map((x) => {
      const i = h('i', { class: x.n ? '' : 'zero', title: `${md(Date.parse(x.day))} ${text(x.n)}` });
      if (x.n) i.style.height = `${Math.max(2, (x.n / max) * 92)}%`;
      return i;
    });
    return [h('div', { class: 'bars', role: 'img', 'aria-label': label }, bars), h('div', { class: 'ends' }, h('span', {}, md(Date.parse(days[0].day))), h('span', {}, '오늘'))];
  };
  const lastDays = (n) => Array.from({ length: n }, (_, i) => dayOf(Date.now() - (n - 1 - i) * 86400_000));
  const sinceOf = (since, from) => (since && since > from ? `${Number(since.slice(5, 7))}/${Number(since.slice(8, 10))}부터` : '');
  const home = async (mine) => {
    const d = await call('/home');
    const joined = d.joined.reduce((a, x) => a + x.n, 0);
    const sms = h('b', {}, '');
    const left = big('OpenRouter 잔액', '');
    const since = sinceOf(d.ai.since, `${today().slice(0, 7)}-01`);
    const todo = (label, value, to) => h('li', {}, h('span', {}, label), h('span', {}, value, to ? h('a', { href: to }, btn('보기', 'sm', () => (location.hash = to))) : null));
    frame(mine, '', h('h1', {}, md(Date.now())),
      h('section', { class: 'nums' }, big('회원', `${d.members}명`, `체험 ${d.trial}, 끝남 ${d.ended}`, '#members?all'), big('구독', `${d.paid}명`, d.failed ? `결제 실패 ${d.failed}` : '', '#members?paid'), big('프로모션', `${d.promo}명`, '', '#members?promo'), big('이번 달 결제', won(d.month.amount), `${d.month.count}건`, '#payments')),
      h('div', { class: 'two' },
        h('section', {}, h('h2', {}, '가입 ', h('small', {}, `최근 30일 ${joined}명`)), chart(`최근 30일 하루 가입자 수, 모두 ${joined}명`, d.joined, 3, (n) => `${n}명`)),
        h('section', {}, h('h2', {}, '확인할 것'), h('ul', { class: 'todo' },
          todo('결제 실패', h('b', { class: d.failed ? 'late' : '' }, `${d.failed}명`), '#members?failed'),
          todo('체험 3일 안에 끝남', h('b', {}, `${d.endingSoon}명`), '#members?soon'),
          todo('문자 잔액', sms)))),
      h('section', { class: 'ai' }, h('h2', {}, 'AI 비용'),
        h('div', { class: 'nums' }, big('오늘', h('span', { class: d.ai.usd >= d.ai.capUsd * 0.8 ? 'late' : '' }, usd(d.ai.usd)), `한도 $${d.ai.capUsd}`), big('이번 달', usd(d.ai.monthUsd), since), big('체험 회원', usd(d.ai.trialMonthUsd), since || '이번 달'), left),
        d.ai.top.length ? [h('h3', {}, '이번 달 많이 쓴 회원'), h('ul', { class: 'todo' }, d.ai.top.map((m) => todo(h('a', { href: `#members/${m.id}` }, m.name), h('b', {}, usd(m.usd)))))] : null));
    call('/openrouter').then((r) => {
      left.replaceWith(big('OpenRouter 잔액', r.balanceUsd === null ? '확인 못 함' : usd(r.balanceUsd), `이번 달 청구 ${r.monthUsd === null ? '확인 못 함' : usd(r.monthUsd)}`));
    }, () => left.replaceWith(big('OpenRouter 잔액', '확인 못 함')));
    call('/sms').then((r) => {
      sms.textContent = r.won === null ? '연결 안 됨' : won(r.won);
      if (r.won !== null && r.won < 3000) sms.className = 'late';
    }, () => (sms.textContent = '못 불러왔어요'));
  };

  const dim = (text) => (text ? h('span', { class: 'dim' }, text) : null);
  const bizNo = (n) => `${n.slice(0, 3)}-${n.slice(3, 5)}-${n.slice(5)}`;
  const none = (text) => h('p', { class: 'none' }, text);
  const table = (head, rows) => h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, head.map(([t, cls]) => h('th', { scope: 'col', class: cls }, t)))), h('tbody', {}, rows)));
  const stateCell = (s) => h('span', { class: s === 'failed' ? 'late' : s === 'paid' ? '' : 'dim' }, STATE[s]);
  const payCell = (p) => h('span', { class: p.status === 'failed' ? 'late' : p.status === 'refunding' ? 'att' : p.status === 'refunded' ? 'dim' : '' }, p.status === 'refunded' && p.refund !== p.amount ? `${won(p.refund)} 환불됨` : PAY[p.status]);
  const refund = (p) => ask(`${p.name}에 ${won(p.amount)}을 환불할까요?`, [h('p', {}, '마지막 결제면 구독도 지금 끝나요.')], `${won(p.amount)} 환불`, 'red', () => call(`/payment/${p.id}/refund`));
  const payAct = (p, again) => {
    if (p.refundable) return btn('환불', 'sm', async () => (await refund(p)) && again());
    if (p.status !== 'refunding') return null;
    return btn('다시 확인', 'sm', async (e) => {
      e.target.disabled = true;
      await call(`/payment/${p.id}/refund`).catch((x) => x.status === 401 && signedOut());
      again();
    });
  };

  const promoFields = (optional) => {
    const day = field('until', '프로모션 끝나는 날', { type: 'date', min: today(), max: addMonths(36), required: !optional, value: optional ? '' : addMonths(3) });
    const picks = [[1, '1개월'], [3, '3개월'], [12, '1년']].map(([n, t]) => h('button', { type: 'button', 'aria-pressed': 'false', onclick: () => ((day.input.value = addMonths(n)), sync()) }, t));
    const sync = () => [1, 3, 12].forEach((n, i) => picks[i].setAttribute('aria-pressed', String(day.input.value === addMonths(n))));
    day.input.addEventListener('input', sync);
    sync();
    return { input: day.input, els: [h('div', { class: 'seg' }, picks), day.el] };
  };

  let find = { q: '', state: null };
  const members = async (mine, id, preset) => {
    if (preset !== undefined) find = { q: '', state: preset === 'all' ? null : preset };
    const side = h('aside', { class: 'side' });
    const list = h('div', { class: 'list' });
    const chips = h('div', { class: 'chips' });
    const split = h('div', { class: `split${id ? ' open' : ''}` }, list, id ? side : null);
    const q = h('input', { class: 'find', type: 'search', 'aria-label': '찾기', placeholder: '이름, 휴대폰 번호, 사업자번호', value: find.q, autocomplete: 'off' });
    const go = () => (id ? (location.hash = 'members') : route());
    const add = async () => {
      const t = field('t', '휴대폰 번호', { inputmode: 'numeric', autocomplete: 'off', required: true, maxlength: 13 });
      const n = field('m', '이름', { maxlength: 40, placeholder: '상호나 이름', autocomplete: 'off' });
      const p = promoFields(true);
      const r = await ask('회원 추가', [t.el, n.el, ...p.els], '추가', 'pri', () => call('/members/add', { phone: t.input.value, name: n.input.value, until: p.input.value || null }));
      if (r) location.hash = `members/${r.id}`;
    };
    let rows = [];
    const load = async (offset) => {
      const d = await call('/members', { q: find.q, state: find.state, offset });
      rows = offset ? [...rows, ...d.rows] : d.rows;
      chips.replaceChildren(...[[null, '전체', 'all'], ...['trial', 'paid', 'failed', 'promo', 'ended', 'deleted'].map((s) => [s, STATE[s], s])].map(([s, t, c]) => h('button', { type: 'button', 'aria-pressed': String(find.state === s || (s === 'trial' && find.state === 'soon')), onclick: () => ((find.state = s), go()) }, `${t} ${d.counts[c]}`)));
      list.replaceChildren(
        rows.length
          ? table([['회원'], ...(id ? [] : [['휴대폰', 'wide'], ['사업자번호', 'wide']]), ['상태'], [''], ...(id ? [] : [['이번 달 AI', 'r wide']]), ['마지막 접속', 'r']], rows.map((m) => h('tr', { class: m.id === id ? 'sel' : '' },
              h('td', {}, h('a', { href: `#members/${m.id}` }, m.name)),
              id ? null : [h('td', { class: 'wide' }, m.phone ?? dim('없음')), h('td', { class: 'wide' }, m.businesses.length ? bizNo(m.businesses[0]) + (m.businesses.length > 1 ? ` 외 ${m.businesses.length - 1}` : '') : dim('없음'))],
              h('td', {}, stateCell(m.state)), h('td', {}, when(m.when)),
              id ? null : h('td', { class: 'r wide' }, usd(m.aiUsd)),
              h('td', { class: 'r' }, m.seenAt ? near(m.seenAt) : ''))))
          : none(find.q ? '찾는 회원이 없어요' : '아직 없어요'),
        ...(rows.length < d.total ? [btn('더 보기', 'more', () => load(rows.length))] : []),
      );
    };
    const [m] = await Promise.all([id ? call(`/member/${id}`) : null, load(0)]);
    frame(mine, 'members', h('div', { class: 'bar' }, h('h1', {}, '회원'), h('form', { onsubmit: (e) => (e.preventDefault(), (find = { q: q.value, state: null }), go()) }, q), btn('회원 추가', 'pri', add)), chips, split);
    if (!m) return;
    const kv = (k, ...v) => h('div', {}, h('dt', {}, k), h('dd', {}, ...v));
    const act = (path, body) => call(`/member/${id}${path}`, body);
    const rename = async () => {
      const n = field('m', '이름', { maxlength: 40, placeholder: '상호나 이름', autocomplete: 'off', value: m.named ? m.name : '' });
      if (await ask('이름 바꾸기', [n.el], '바꾸기', 'pri', () => act('/name', { name: n.input.value }))) route();
    };
    const phone = async () => {
      const t = field('t', '새 휴대폰 번호', { inputmode: 'numeric', autocomplete: 'off', required: true, maxlength: 13 });
      if (await ask(`${m.name} 번호 바꾸기`, [t.el], '바꾸기', 'pri', () => act('/phone', { phone: t.input.value }))) route();
    };
    const monthStart = `${today().slice(0, 7)}-01`;
    const spent = new Map(m.ai.days.map((x) => [x.day, x.chatUsd + x.taskUsd]));
    const number = h('span', { class: m.phone ? '' : 'dim' }, m.phone ?? '없음');
    const show = m.phone ? btn('보기', 'sm', async () => {
      show.disabled = true;
      try {
        const { phone: p } = await act('/phone/show');
        number.textContent = `${p.slice(0, 3)}-${p.slice(3, -4)}-${p.slice(-4)}`;
      } catch (x) {
        if (x.status === 401) return signedOut();
        number.textContent = say(x);
        show.disabled = false;
      }
    }) : null;
    const promo = async () => {
      const p = promoFields(false);
      if (await ask(m.state === 'promo' ? '프로모션 바꾸기' : '프로모션 주기', p.els, m.state === 'promo' ? '바꾸기' : '주기', 'pri', () => act('/promo', { until: p.input.value }))) route();
    };
    const sure = (title, text, goText, path) => async () => (await ask(title, [h('p', {}, text)], goText, 'red', () => act(path))) && route();
    side.setAttribute('aria-label', m.name);
    side.replaceChildren(
      h('header', {}, h('h2', {}, m.name), btn('이름 바꾸기', 'sm', rename)),
      h('dl', {}, kv('휴대폰', [number, show, m.state === 'deleted' ? null : btn('바꾸기', 'sm', phone)]), kv('사업자번호', m.businesses.length ? h('span', { class: 'stack' }, m.businesses.map((b) => h('span', {}, bizNo(b.no), b.others ? dim(` 다른 회원 ${b.others}명`) : null))) : dim('없음')), kv('상태', m.when && m.when.kind !== 'charge' ? `${STATE[m.state]}, ${when(m.when)}` : STATE[m.state]), m.nextCharge ? kv('다음 결제', `${near(m.nextCharge.at)} ${won(m.nextCharge.amount)}`) : null, kv('가입', near(m.joinedAt)), kv('기기', m.devices.join(', ') || '없음')),
      h('h3', {}, 'AI 비용'),
      h('dl', {}, kv('이번 달', [usd(m.aiUsd), dim(sinceOf(m.ai.since, monthStart))]), kv('지난달', !m.ai.since || m.ai.since >= monthStart ? '확인 못 함' : [usd(m.ai.lastMonthUsd), dim(sinceOf(m.ai.since, `${dayOf(Date.parse(`${monthStart}T00:00:00+09:00`) - 1).slice(0, 7)}-01`))])),
      ...chart('최근 30일 하루 AI 비용', lastDays(30).map((day) => ({ day, n: spent.get(day) ?? 0 })), 0.01, usd),
      h('h3', {}, '결제'),
      ...(m.payments.length ? m.payments.map((p) => h('div', { class: 'line' }, h('span', {}, md(p.at)), h('span', {}, won(p.amount), p.status === 'paid' ? null : payCell(p), payAct(p, route)))) : [h('div', { class: 'line dim' }, '아직 없어요')]),
      h('div', { class: 'acts' }, ...(m.state === 'deleted' ? [btn('되돌리기', 'pri', () => act('/restore').then(route, (x) => (x.status === 401 ? signedOut() : route())))] : [
        btn(m.state === 'promo' ? '프로모션 바꾸기' : '프로모션 주기', 'pri', promo),
        m.nextCharge ? btn('구독 해지', '', sure(`${m.name}의 구독을 해지할까요?`, `${near(m.nextCharge.at - 1)}까지 쓰고 더 결제되지 않아요.`, '해지', '/cancel')) : null,
        btn('삭제', 'del', sure(`${eul(m.name)} 삭제할까요?`, '구독이 끝나고 앱을 못 써요. 되돌릴 수 있어요.', '삭제', '/delete')),
      ])),
    );
  };

  const arrow = (d) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    for (const [k, v] of Object.entries({ width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v);
    p.setAttribute('d', d);
    s.append(p);
    return s;
  };
  const payments = async (mine, month = today().slice(0, 7)) => {
    const d = await call('/payments', { month });
    const [y, m] = month.split('-').map(Number);
    const go = (n) => () => (location.hash = `payments/${new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7)}`);
    frame(mine, 'payments',
      h('div', { class: 'bar' }, btn(arrow('M10 3 5 8l5 5'), 'round', go(-1), { 'aria-label': '지난달' }), h('h1', {}, `${String(y) === today().slice(0, 4) ? '' : `${y}년 `}${m}월`), btn(arrow('m6 3 5 5-5 5'), 'round', go(1), { 'aria-label': '다음 달', disabled: month >= today().slice(0, 7) }), d.test ? h('span', { class: 'att' }, '시험 결제') : null),
      h('section', { class: 'nums' }, big('결제', won(d.paid), `${d.count}건`), big('환불', won(d.refunded), `${d.refundCount}건`), big('남은 금액', won(d.paid - d.refunded))),
      d.rows.length
        ? table([['날짜'], ['회원'], ['금액', 'r'], ['상태'], ['', 'r']], d.rows.map((p) => h('tr', {}, h('td', {}, md(p.at)), h('td', {}, h('a', { href: `#members/${p.accountId}` }, p.name)), h('td', { class: 'r' }, won(p.amount)), h('td', {}, payCell(p)), h('td', { class: 'r' }, payAct(p, route)))))
        : none('이 달에는 결제가 없어요'));
  };

  const did = (r) => {
    const v = r.val;
    return { login: '로그인', refund: `환불 ${won(v ?? 0)}`, refund_failed: `환불 실패 ${won(v ?? 0)}`, promo: `프로모션 ${md(v ?? 0)}까지`, cancel: '구독 해지', delete: '삭제', restore: '되돌리기', add: '회원 추가', name: '이름 바꾸기', phone: '번호 바꾸기', phone_view: '번호 보기', operator_add: `운영자 추가 ${r.target}`, operator_link: `비밀번호 링크 ${r.target}`, operator_remove: `운영자 빼기 ${r.target}`, operator_email: '이메일 정하기' }[r.act];
  };
  const log = async (mine) => {
    let rows = [];
    const box = h('div');
    const load = async () => {
      const d = await call('/log', { offset: rows.length });
      rows = [...rows, ...d.rows];
      box.replaceChildren(table([['언제'], ['누가'], ['회원'], ['한 일']], rows.map((r) => h('tr', {}, h('td', {}, time(r.at)), h('td', {}, r.by), h('td', {}, r.member ?? ''), h('td', {}, did(r))))), ...(d.more ? [btn('더 보기', 'more', load)] : []));
    };
    await load();
    frame(mine, 'log', h('h1', {}, '기록'), box);
  };

  const operators = async (mine) => {
    const d = await call('/operators');
    const link = (email, r) => {
      const url = `${location.origin}/admin#invite=${r.token}`;
      return ask(`${email}에게 이 링크를 보내 주세요`, [h('div', { class: 'link' }, url), h('p', {}, `${time(r.exp)}까지 한 번만 쓸 수 있어요.`)], '복사', 'pri', () => navigator.clipboard.writeText(url));
    };
    const made = async (email, r) => {
      if (!r) return;
      await link(email, r);
      route();
    };
    const add = () => {
      const e = field('e', '이메일', { type: 'email', autocomplete: 'off', required: true, maxlength: 254, placeholder: 'name@example.com' });
      return ask('운영자 추가', [e.el], '추가', 'pri', () => call('/operators/add', { email: e.input.value })).then((r) => made(e.input.value.trim().toLowerCase(), r));
    };
    const fresh = async (email) => made(email, await call('/operator/link', { email }).catch((x) => (x.status === 401 ? signedOut() : route())));
    const remove = async (email) => (await ask(`${eul(email)} 뺄까요?`, [h('p', {}, '지금 바로 로그아웃돼요.')], '빼기', 'red', () => call('/operator/remove', { email }))) && route();
    frame(mine, 'operators', h('div', { class: 'bar' }, h('h1', {}, '운영자'), btn('운영자 추가', 'pri', add)),
      table([['이메일'], ['마지막 로그인'], ['', 'r']], d.rows.map((o) => h('tr', {}, h('td', { class: 'wrap' }, o.email, o.me ? h('span', { class: 'dim' }, ' 나') : null), h('td', { class: o.seenAt ? '' : 'dim' }, o.seenAt ? time(o.seenAt) : '아직 안 들어옴'), h('td', { class: 'r' }, h('span', { class: 'row' }, btn('비밀번호 링크', 'sm', () => fresh(o.email)), o.me ? null : btn('빼기', 'sm del', () => remove(o.email))))))));
  };

  let turn = 0;
  const route = async () => {
    const invite = /^#invite=([A-Za-z0-9_-]{43})$/.exec(location.hash);
    if (invite) return invited(invite[1]);
    if (!sessionStorage.getItem(TAB)) return login();
    if (!(sessionStorage.getItem(NAME) ?? '').includes('@')) return setEmail();
    const mine = ++turn;
    const [path, preset] = location.hash.slice(1).split('?');
    const [tab, arg] = path.split('/');
    try {
      if (tab === 'members') await members(mine, arg, preset);
      else if (tab === 'payments') await payments(mine, arg);
      else if (tab === 'log') await log(mine);
      else if (tab === 'operators') await operators(mine);
      else await home(mine);
      if (preset && mine === turn) history.replaceState(null, '', `#${path}`);
    } catch (x) {
      if (x.status === 401) signedOut();
      else frame(mine, tab, none(x.status === 404 ? '없는 회원이에요' : say(x)), btn('다시', 'more', route));
    }
  };
  addEventListener('hashchange', route);
  setTimeout(route);
})();
