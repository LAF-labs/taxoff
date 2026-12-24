/* global document, location, window */
import { LATER, bearer, openCardPage, passForm, post } from './pass.js';

const KEY = 'sax.session';
const $ = (s) => document.querySelector(s);
const login = $('[data-login]');
const plan = $('[data-plan]');
const out = $('[data-out]');
const swap = $('[data-swap]');
const main = $('[data-main]');
const quiet = $('[data-quiet]');
const note = $('[data-note]');
let byId = location.hash === '#id';

const day = (ms) => {
  const k = new Date(ms + 9 * 3600_000);
  return `${k.getUTCFullYear()}년 ${k.getUTCMonth() + 1}월 ${k.getUTCDate()}일`;
};
const won = (n) => `${n.toLocaleString('ko-KR')}원`;

const form = passForm({
  idMode: () => byId,
  onVerified: async (passId) => {
    const r = await post('/v1/pass/redeem', byId ? { passId } : { passId, login: true });
    if (r.status === 404) return form.fail('가입하지 않은 번호예요');
    if (r.status !== 200) return form.fail();
    sessionStorage.setItem(KEY, r.body.session);
    await load();
  },
});

function mode() {
  for (const el of document.querySelectorAll('[data-by="phone"]')) el.hidden = byId;
  for (const el of document.querySelectorAll('[data-by="id"]')) el.hidden = !byId;
  swap.textContent = byId ? '휴대폰으로 로그인' : '아이디로 로그인';
  form.say('');
  form.sync();
}

function signedOut() {
  sessionStorage.removeItem(KEY);
  location.reload();
}

const auth = () => bearer(sessionStorage.getItem(KEY));

async function load() {
  const r = await fetch('/v1/billing/subscription', { headers: auth(), cache: 'no-store' });
  if (r.status === 401) return signedOut();
  if (!r.ok) throw new Error('subscription');
  show(await r.json());
}

function rowsOf({ subscription: sub, entitlement: e }) {
  if (sub?.status === 'past_due') return [['상태', '결제 실패']];
  if (sub?.status === 'active') return [['상태', '구독 중'], ['다음 결제', `${day(sub.renewAt)}, ${won(sub.amountKrw)}`]];
  if (e.state === 'trial') return [['상태', '무료 체험 중'], ['체험 끝', day(e.until)]];
  if (e.state === 'paid') return [['상태', '해지함'], ['쓸 수 있는 날', `${day(e.until)}까지`]];
  return [['상태', '구독 안 함']];
}

function show(v) {
  const rows = [['요금', '월 19,900원(부가세 포함)'], ...rowsOf(v)].flatMap(([k, t]) => {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = k;
    dd.textContent = t;
    return [dt, dd];
  });
  $('[data-rows]').replaceChildren(...rows);
  login.hidden = true;
  plan.hidden = false;
  out.textContent = '로그아웃';
  buttons(v);
}

function buttons(v) {
  const failed = v.subscription?.status === 'past_due';
  const live = failed || v.subscription?.status === 'active';
  note.textContent = '';
  main.hidden = live && !failed;
  main.textContent = failed ? '다른 카드로 등록' : v.entitlement.state === 'paid' ? '다시 구독하기' : '구독하기';
  main.onclick = subscribe;
  quiet.hidden = !live;
  quiet.textContent = '해지하기';
  quiet.onclick = () => {
    note.textContent = failed ? '해지하면 더 결제되지 않아요.' : `해지해도 ${day(v.subscription.renewAt)}까지 쓸 수 있어요.`;
    main.hidden = false;
    main.textContent = '그대로 둘게요';
    main.onclick = () => buttons(v);
    quiet.onclick = (e) => e.detail < 2 && cancel();
  };
}

async function act(path, done) {
  main.disabled = quiet.disabled = true;
  try {
    const r = await post(path, {}, auth());
    if (r.status === 401) return signedOut();
    if (!(await done(r))) note.textContent = LATER;
  } catch {
    note.textContent = LATER;
  } finally {
    main.disabled = quiet.disabled = false;
  }
}
const subscribe = () => act('/v1/billing/checkout', openCardPage);
const cancel = () =>
  act('/v1/billing/cancel', async (r) => {
    if (r.status !== 204) return false;
    await load();
    return true;
  });

swap.addEventListener('click', () => {
  byId = !byId;
  mode();
});
login.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('[data-code], [data-id], [data-pw]')) $('[data-go]').click();
});
out.addEventListener('click', async (e) => {
  if (plan.hidden) return;
  e.preventDefault();
  await post('/v1/auth/logout', {}, auth()).catch(() => null);
  signedOut();
});
window.addEventListener('pageshow', (e) => e.persisted && !plan.hidden && void load().catch(() => null));

mode();
if (sessionStorage.getItem(KEY)) load().catch(() => form.fail());
