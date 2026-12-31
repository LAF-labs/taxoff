import { accountInput, textInput } from './fields.js';
import { pickModal, sheetHead } from './shell-ui.js';
import { atText, btn, h, icon } from './shell-views.js';

const BANK_PHONE = { 우리은행: '1588-5000' };


const shape = (bank, d) => (bank === '우리은행' && d.length === 13 ? `${d.slice(0, 4)}-${d.slice(4, 7)}-${d.slice(7)}` : d);

const FAIL = {
  not_this_bank: (b) => `${b} 계좌번호가 아니에요.`,
  pw_locked: (b) => `은행에서 비밀번호를 막았어요.${BANK_PHONE[b] ? ` ${b} ${BANK_PHONE[b]}` : ''}`,
  not_member: (b) => `${b} 인터넷뱅킹에 가입돼 있지 않아요.`,
  site_changed: () => '지금은 못 가져왔어요. 거래내역 파일을 올려 주세요.',
  cancelled: () => '입력하지 않았어요.',
  too_many_rows: () => '거래가 많아 다 못 가져왔어요. 거래내역 파일을 올려 주세요.',
  unavailable: () => '연결이 안 돼요. 인터넷을 확인하고 다시 해 주세요.',
  bank_busy: () => '다른 일을 하는 중이에요. 끝나면 다시 눌러 주세요.',
  bank_extra_step: (b) => `${b}에서 한 번 더 확인할 게 있어요. ${b} 사이트에서 한 번 로그인해 마치고 다시 해 주세요.`,
  too_soon: (b, at) => `방금 가져왔어요. ${Math.max(1, Math.ceil((Date.parse(at) - Date.now()) / 60_000)) || 5}분 뒤에 다시 할 수 있어요.`,
};
const CAN_RETRY = ['bank_extra_step', 'cancelled', 'unavailable'];
const PRESS_AGAIN = ['bank_busy', 'too_soon'];
const SHEET_FAIL = {
  account_pw_wrong: '비밀번호가 맞지 않아요. 다시 눌러 주세요.',
  login_wrong: '아이디나 비밀번호가 맞지 않아요.',
  not_master_id: '대표 아이디로 넣어 주세요.',
};

function checklist(items) {
  return h(
    'div',
    { class: 'bk-steps' },
    ...items.map(([t, st]) => h('div', { class: `bk-step is-${st}`, 'data-bank-step': st }, h('span', { class: 'bk-mark' }, st === 'done' ? icon('check') : st === 'fail' ? icon('close') : st === 'now' ? h('span', { class: 'pair-spin' }) : null), t)),
  );
}

export function createBankChat({ call, say, errText, openBank, openFileAccount, rerender }) {
  let sheet = null;
  let ask = null;
  let wantPin = null;
  let memo = null;

  const lockCard = (title, sub, onPut) => {
    const put = btn('넣기', () => onPut(card), 'sx-btn-primary', { 'data-act': 'bank-put' });
    const right = h('span', { class: 'bk-lock-right' }, put);
    const card = h('div', { class: 'sx-card bk-lock' }, h('span', { class: 'bk-lock-tile' }, icon('lock')), h('span', { class: 'bk-lock-tx' }, h('span', { class: 'bk-lock-t' }, title), h('span', { class: 'bk-lock-s' }, sub)), right);
    card.busy = (on) => {
      put.disabled = on;
      put.replaceChildren(on ? h('span', { class: 'pair-spin' }) : '넣기');
    };
    card.pressable = () => card.isConnected && put.isConnected;
    card.spent = () => {
      put.disabled = true;
    };
    card.done = () => right.replaceChildren(h('span', { class: 'bk-lock-done', 'data-bank-put': 'done' }, icon('check'), '넣었어요'));
    return card;
  };

  const openSheet = (s) => {
    sheet = { reqId: null, err: null, typed: false, ...s };
    ask = null;
    rerender();
  };
  const closeSheet = (cancelled) => {
    const s = sheet;
    sheet = null;
    if (cancelled && ask) void call('secret.answer', { reqId: ask, cancel: true }).catch(() => {});
    ask = null;
    rerender();
    if (cancelled) s?.onCancel?.();
  };

  function sheetView() {
    if (!sheet) return null;
    const s = sheet;
    const key = JSON.stringify([s.kind, s.reqId, s.err, s.title, s.sub]);
    if (memo?.key === key && memo.s === s) return memo.node;
    const head = sheetHead('bank-sheet', s.title, s.sub, () => closeSheet(true));
    const slot = (pad) =>
      s.reqId && !s.waiting
        ? h('span', { class: pad ? 'sx-field-box bk-pad' : 'sx-field-box' }, h('input', { type: 'password', readonly: true, class: 'sx-field-input is-secret', 'data-vault-slot': s.reqId, 'data-vault-pad': pad ? String(s.digits ?? 4) : null, 'aria-label': s.title, 'aria-invalid': s.err ? 'true' : null }))
        : h('span', { class: pad ? 'sx-field-box bk-pad is-wait' : 'sx-field-box is-wait', 'aria-busy': 'true' }, h('span', { class: 'pair-spin' }));
    if (s.reqId)
      queueMicrotask(() => {
        const el = document.querySelector(`[data-vault-slot="${CSS.escape(s.reqId)}"]`);
        if (!el) return;
        el.vaultEnter = () => submit();
        el.addEventListener('input', onTyped);
        if (s.kind === 'pin') el.focus({ preventScroll: true });
      });
    const err = s.err ? h('p', { class: 'bk-sheet-err', role: 'alert' }, s.err) : null;
    let body;
    if (s.kind === 'pin') {
      body = [slot(true), err, h('div', { class: 'bk-sheet-acts' }, btn('취소', () => closeSheet(true), 'sx-btn-quiet', { 'data-act': 'bank-sheet-cancel' }))];
    } else {
      const id = textInput({ value: s.loginId ?? '', max: 40, 'aria-label': '아이디', 'data-bank-login': '', onkeydown: (e) => e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && (e.preventDefault(), s.commitId(id.value.trim())) });
      id.addEventListener('input', () => ((s.loginId = id.value), (go.disabled = !(s.reqId && s.typed && id.value.trim()))));
      id.addEventListener('blur', () => id.value.trim() && s.commitId(id.value.trim()));
      const go = btn('등록하기', () => submit(), 'sx-btn-primary', { 'data-act': 'bank-register', disabled: !(s.reqId && s.typed && (s.loginId ?? '').trim()) });
      s.typedNow = () => (go.disabled = !(s.loginId ?? '').trim());
      body = [
        h('div', { class: s.err ? 'bk-idbox is-invalid' : 'bk-idbox' }, h('label', { class: 'bk-idrow' }, h('span', {}, '아이디'), id), h('div', { class: 'bk-idrow' }, h('span', {}, '비밀번호'), slot(false))),
        err,
        h('div', { class: 'bk-sheet-acts is-two' }, go, btn('취소', () => closeSheet(true), 'sx-btn-quiet', { 'data-act': 'bank-sheet-cancel' })),
      ];
      if (!s.loginId) queueMicrotask(() => id.isConnected && document.activeElement !== id && id.focus());
    }
    const node = pickModal({ id: 'bank-sheet', head, attrs: { class: 'bk-sheet', 'data-bank-sheet': s.kind } }, ...body);
    memo = { key, s, node };
    return node;
  }

  function submit() {
    if (!sheet?.reqId || sheet.sending) return;
    const s = sheet;
    s.sending = true;
    call('secret.answer', { reqId: s.reqId }).then(
      () => {
        s.sending = false;
        if (sheet !== s) return;
        s.waiting = true;
        s.reqId = null;
        s.err = null;
        rerender();
      },
      (e) => {
        s.sending = false;
        if (errText(e) !== 'empty' && sheet === s) {
          s.err = '비밀번호를 받지 못했어요. 다시 넣어 주세요.';
          rerender();
        }
      },
    );
  }

  function onSecret(ev) {
    if (ev.state === 'open') {
      if (ev.kind === 'bank_owner_birth') {
        const again = sheet?.birth;
        wantPin?.card?.busy(false);
        if (wantPin) wantPin.flow.birth = true;
        openSheet({ kind: 'pin', birth: true, digits: 6, title: '대표님 생년월일', sub: '6자리, 예) 900101', err: again ? '생년월일을 다시 확인해 주세요.' : null, flow: wantPin?.flow ?? null });
      } else if (ev.kind === 'bank_account_password' && wantPin) {
        const w = wantPin;
        wantPin = null;
        w.card?.busy(false);
        openSheet({ kind: 'pin', title: w.title, sub: w.sub, err: w.err, flow: w.flow });
      } else if (ev.kind === 'bank_account_password') openSheet({ kind: 'pin', title: '계좌 비밀번호', sub: null, err: null, flow: null });
      else if (ev.kind !== 'bank_login_password') return false;
      else if (sheet?.kind !== 'login') {
        void call('secret.answer', { reqId: ev.reqId, cancel: true }).catch(() => {});
        return true;
      }
      sheet.reqId = ev.reqId;
      sheet.typed = false;
      sheet.waiting = false;
      ask = ev.reqId;
      rerender();
      return true;
    }
    if (ask !== ev.reqId) return false;
    ask = null;
    if (ev.state === 'done' && sheet?.birth) return true;
    if (ev.state === 'done' && sheet?.kind === 'pin') {
      const f = sheet.flow;
      closeSheet(false);
      if (!f) return true;
      f.items = [...(f.preItems ?? []), ['계좌 확인', 'now'], ['거래내역 가져오기', 'todo']];
      progress(f, f.items);
    } else if (ev.state === 'closed' && sheet && !sheet.waiting) closeSheet(false);
    return true;
  }

  function onTyped() {
    if (!sheet?.reqId || sheet.typed) return;
    sheet.typed = true;
    sheet.typedNow?.();
  }

  function progress(f, items) {
    const box = h('div', { class: 'sx-card bk-progress', 'data-bank-progress': f.bank }, checklist(items));
    f.progress?.replaceWith(box);
    if (!f.progress) say(box);
    f.progress = box;
  }

  const stopSpin = (f, to = 'todo') => f.items && progress(f, f.items.map(([t, st]) => [t, st === 'now' ? to : st]));

  async function poll(accountId) {
    for (;;) {
      await new Promise((ok) => setTimeout(ok, 1500));
      const j = await call('bank.refreshStatus', { accountId }).catch(() => null);
      if (!j || j.state === 'done' || j.state === 'failed') return j;
    }
  }

  function finish(f, j) {
    progress(f, f.items.map(([t]) => [t, 'done']));
    const n = Number.isInteger(j.result?.newCount) ? j.result.newCount : null;
    say(h('div', { class: 'sx-app' }, h('p', {}, f.connected ? (n === null ? `${f.bank}에서 가져왔어요.` : `${f.bank}에서 새 거래 ${n}건을 가져왔어요.`) : n === null ? '연결했어요. 이제 매일 알아서 가져올게요.' : `연결했어요. 거래내역 ${n}건을 가져왔어요. 이제 매일 알아서 가져올게요.`)));
    say(doneCard(f, new Date().toISOString()));
  }

  async function fetchAll(f, accountId, started = false) {
    f.items = [['거래내역 가져오기', 'now']];
    progress(f, f.items);
    const again = () => fetchAll(f, accountId);
    const want = { card: null, flow: f, title: '계좌 비밀번호', sub: f.bank, err: f.pwErr ?? null };
    f.pwErr = null;
    wantPin = want;
    const refused = started ? null : await call('bank.refresh', { accountId }).then(() => null, (e) => errText(e));
    const j = refused ? null : await poll(accountId);
    if (wantPin === want) wantPin = null;
    if (sheet?.flow === f) closeSheet(false);
    if (j?.state === 'done') return finish(f, j);
    const code = (refused ?? j?.code)?.replace(/^source\./, '') ?? null;
    if (code === 'pw_wrong') {
      f.pwErr = SHEET_FAIL.account_pw_wrong;
      return fetchAll(f, accountId);
    }
    if (code === 'needs_register') {
      const number = f.reconnect ? await call('bank.revealAccount', { id: accountId }).then((r) => r.number, () => null) : null;
      if (!number) return stopSpin(f), askNumber(f, `${f.bank} 계좌번호를 알려 주세요.`);
      f.account = number.replace(/\D/g, '');
      f.pwCard = passwordCard(f);
      return register(f);
    }
    if (code === 'login_unclear') {
      f.account ??= await call('bank.revealAccount', { id: accountId }).then((r) => r.number.replace(/\D/g, ''), () => undefined);
      return mistyped(f, accountId);
    }
    fail(f, code, again, j?.retryAt, false);
  }

  function mistyped(f, accountId) {
    stopSpin(f, 'fail');
    f.progress = null;
    const line = `계좌번호, ${f.birth ? '생년월일, ' : ''}비밀번호 중에 맞지 않는 게 있는 것 같아요. 다시 넣어 주세요.`;
    askNumber(f, f.mistyped ? `${line} 계속 안 되면 거래내역 파일을 올려 주세요.` : line);
    f.mistyped = accountId;
  }

  function doneCard(f, lastAt) {
    return h(
      'div',
      { class: 'sx-card bk-done', 'data-bank-done': f.bank },
      icon('money'),
      h('span', { class: 'bk-lock-tx' }, h('span', { class: 'bk-lock-t' }, f.last4 ? `${f.bank} 끝 ${f.last4}` : f.bank), h('span', { class: 'bk-lock-s' }, `${atText(lastAt)}에 가져왔어요`)),
      btn('받을 돈 보기', () => openBank(), '', { 'data-act': 'bank-open' }),
    );
  }

  function retryBtn(retry) {
    const b = btn('다시 하기', async () => {
      b.disabled = true;
      b.replaceChildren(h('span', { class: 'pair-spin' }));
      await retry();
      b.disabled = false;
      b.replaceChildren('다시 하기');
    }, '', { 'data-act': 'bank-retry' });
    return b;
  }

  function fail(f, code, retry, retryAt, hasCard = true) {
    code = code?.replace(/^source\./, '') ?? null;
    const text = (FAIL[code] ?? (() => '지금은 못 가져왔어요. 조금 뒤 다시 해 주세요.'))(f.bank, retryAt);
    stopSpin(f, code === 'cancelled' ? 'todo' : 'fail');
    const again = !FAIL[code] || CAN_RETRY.includes(code) || (!hasCard && PRESS_AGAIN.includes(code));
    say(h('div', { class: 'sx-app', 'data-bank-fail': code ?? 'other' }, h('p', {}, text), again ? h('div', { class: 'sx-actions' }, retryBtn(retry)) : null));
  }

  async function connect(f, card) {
    card.busy(true);
    wantPin = { card, flow: f, title: '계좌 비밀번호', sub: `${f.bank} ${shape(f.bank, f.account)}`, err: f.pwErr ?? null };
    const r = await call('bankWeb.connect', { bank: f.bank, account: f.account, ...(f.mistyped ? { mistyped: f.mistyped } : {}) }).catch((e) => ({ ok: false, code: errText(e) }));
    const j = r?.ok ? await poll(r.accountId) : null;
    const code = (r?.ok ? (j?.state === 'done' ? null : (j?.code ?? 'other')) : r?.code)?.replace(/^source\./, '') ?? null;
    if (wantPin?.flow === f) wantPin = null;
    card.busy(false);
    if (sheet?.flow === f) closeSheet(false);
    if (code === 'cancelled' || code === 'needs_user') {
      stopSpin(f);
      return showPasswordCard(f);
    }
    if (code === 'pw_wrong') {
      f.pwErr = SHEET_FAIL.account_pw_wrong;
      return connect(f, card);
    }
    f.pwErr = null;
    if (code && j?.signedIn && f.items) f.items = f.items.map(([t]) => [t, t === '거래내역 가져오기' ? 'now' : 'done']);
    if (!code) {
      card.done();
      f.last4 = f.account.slice(-4);
      f.items ??= [['계좌 확인', 'done'], ['거래내역 가져오기', 'done']];
      return finish(f, j);
    }
    if (code === 'needs_register') {
      card.done();
      return register(f);
    }
    if (code === 'not_this_bank') return askNumber(f, FAIL.not_this_bank(f.bank));
    if (code === 'login_unclear') {
      card.spent();
      return mistyped(f, r.accountId);
    }
    fail(f, code, () => connect(f, card), j?.retryAt);
    if (PRESS_AGAIN.includes(code)) showPasswordCard(f);
    else card.spent();
  }

  function register(f) {
    f.progress?.remove();
    f.progress = null;
    say(h('div', { class: 'sx-app' }, h('p', {}, `${f.bank}에 빠른조회를 한 번 등록할게요. 기업뱅킹 대표 아이디로 로그인해요.`)));
    say(lockCard('대표 아이디', `${f.bank} 기업뱅킹`, (c) => openLogin(f, c)));
  }

  function openLogin(f, card, err = null, loginId = '') {
    let started = null;
    const commitId = (id, why = null) => {
      if (!id || started === id) return;
      if (started && ask) void call('secret.answer', { reqId: ask, cancel: true }).catch(() => {});
      started = id;
      const mine = sheet;
      mine.reqId = null;
      mine.typed = false;
      mine.err = why;
      rerender();
      void call('bankWeb.register', { bank: f.bank, account: f.account, method: 'idpw', loginId: id })
        .catch((e) => ({ ok: false, code: errText(e) }))
        .then((r) => {
          if (sheet !== mine || started !== id) return;
          if (r?.ok) {
            closeSheet(false);
            card.done();
            f.preItems = [['빠른조회 등록', 'done']];
            f.items = [...f.preItems, ['계좌 확인', 'now']];
            progress(f, f.items);
            return void connect(f, f.pwCard);
          }
          if (SHEET_FAIL[r?.code]) {
            closeSheet(false);
            return openLogin(f, card, SHEET_FAIL[r.code], r.code === 'not_master_id' ? '' : id);
          }
          closeSheet(false);
          fail(f, r?.code, () => openLogin(f, card));
          if (!PRESS_AGAIN.includes(r?.code?.replace(/^source\./, ''))) card.spent();
        });
    };
    openSheet({ kind: 'login', title: '대표 아이디', sub: `${f.bank} 기업뱅킹`, err, loginId, commitId, onCancel: () => (started = null) });
    if (loginId) commitId(loginId, err);
  }

  const passwordCard = (f) => lockCard('계좌 비밀번호', `${f.bank} ${shape(f.bank, f.account)}`, (c) => connect(f, c));

  function showPasswordCard(f) {
    if (f.pwCard.pressable()) return;
    f.pwCard = passwordCard(f);
    say(f.pwCard);
  }

  function askNumber(f, line) {
    if (line) say(h('div', { class: 'sx-app' }, h('p', {}, line)));
    const input = accountInput({ value: f.account, 'aria-label': '계좌번호', 'data-bank-account': '' });
    const next = btn('다음', () => submitNo(), 'sx-btn-primary', { 'data-act': 'bank-account-next' });
    const form = h('form', { class: 'sx-card bk-number', autocomplete: 'off' }, h('label', { class: 'bk-field' }, h('span', {}, '계좌번호'), input), next);
    const submitNo = () => {
      const d = input.value.replace(/\D/g, '');
      if (!/^\d{10,16}$/.test(d)) return input.setAttribute('aria-invalid', 'true');
      form.replaceWith(h('div', { class: 'sx-me' }, shape(f.bank, d)));
      f.account = d;
      say(h('div', { class: 'sx-app' }, h('p', {}, '계좌 비밀번호 4자리를 넣어 주세요.')));
      f.pwCard = passwordCard(f);
      say(f.pwCard);
    };
    form.addEventListener('submit', (e) => (e.preventDefault(), submitNo()));
    say(form);
    requestAnimationFrame(() => input.focus({ preventScroll: true }));
  }

  function pickBank(f, banks) {
    const row = h('div', { class: 'bk-chips', role: 'group', 'aria-label': '은행' });
    for (const b of banks)
      row.append(
        btn(b, () => {
          row.replaceWith(h('div', { class: 'sx-me' }, b));
          f.bank = b;
          askNumber(f, `${f.bank} 계좌번호를 알려 주세요.`);
        }, '', { 'data-bank-pick': b }),
      );
    row.append(
      btn('다른 은행', () => {
        row.replaceWith(h('div', { class: 'sx-me' }, '다른 은행'));
        say(h('div', { class: 'sx-app' }, h('p', {}, `아직 ${banks.join(', ')}만 자동으로 가져와요. 다른 은행은 계좌를 추가하고 거래내역 파일을 올려 주세요.`), h('div', { class: 'sx-actions' }, btn('계좌 추가', openFileAccount, 'sx-btn-primary', { 'data-act': 'bank-other-file' }))));
      }, '', { 'data-bank-pick': 'other' }),
    );
    say(row);
  }

  function start(show) {
    const f = { bank: show.bank, connected: show.state !== 'connect' };
    if (show.state === 'connect' && show.bank) return askNumber(f, null);
    if (show.state === 'connect') return pickBank(f, show.banks ?? []);
    f.items = [];
    void fetchAll(f, show.accountId, true);
  }

  const reconnect = (a) => fetchAll({ bank: a.bank, last4: a.last4, reconnect: true }, a.id);

  return { start, reconnect, onSecret, sheet: () => sheetView(), closeSheet: () => closeSheet(true) };
}
