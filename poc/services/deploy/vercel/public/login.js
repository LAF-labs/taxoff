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
const back = $('[data-back]');
let byId = location.hash === '#id';

const day = (ms) => {
  const k = new Date(ms + 9 * 3600_000);
  return `${k.getUTCFullYear()}년 ${k.getUTCMonth() + 1}월 ${k.getUTCDate()}일`;
};
const REFUND_NOTE = { refunding: '환불을 확인하고 있어요.', refused: '환불을 처리하지 못했어요. 잠시 뒤 다시 해 주세요. 계속 안 되면 contact@laf-co.com으로 알려 주세요.' };
const won = (n) => `${n.toLocaleString('ko-KR')}원`;

const form = passForm({
  idMode: () => byId,
  onVerified: async (passId, id) => {
    const r = await post('/v1/pass/redeem', id ? { passId } : { passId, login: true });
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
  const v = await r.json();
  show(v);
  return v;
}

function rowsOf({ subscription: sub, entitlement: e }) {
  if (sub?.checking) return [['상태', '결제 확인 중']];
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
  const sub = v.subscription;
  const failed = sub?.status === 'past_due' && !sub.checking;
  const live = failed || sub?.status === 'active' || (sub?.checking && sub.status !== 'canceled');
  note.textContent = REFUND_NOTE[sub?.refund?.state] ?? '';
  main.hidden = !!sub?.checking || (live && !failed);
  main.textContent = failed ? '다른 카드로 등록' : v.entitlement.state === 'paid' ? '다시 구독하기' : '구독하기';
  main.onclick = subscribe;
  quiet.hidden = !live;
  quiet.textContent = '해지하기';
  quiet.onclick = () => ask(v, '해지하기', failed || sub.checking ? '해지하면 다음 결제가 없어요.' : `해지해도 ${day(sub.renewAt)}까지 쓸 수 있어요.`, cancel);
  back.hidden = !sub?.refund;
  if (!sub?.refund) return;
  back.textContent = `청약철회(${day(sub.refund.refundableUntil)}까지)`;
  back.onclick = () => void askRefund();
}

function ask(v, label, text, run) {
  note.textContent = text;
  back.hidden = true;
  main.hidden = quiet.hidden = false;
  main.textContent = '그대로 둘게요';
  main.onclick = () => buttons(v);
  quiet.textContent = label;
  quiet.onclick = (e) => e.detail < 2 && run();
}

async function askRefund() {
  main.disabled = quiet.disabled = back.disabled = true;
  try {
    const v = await load();
    if (v?.subscription?.refund) ask(v, '환불받고 끝내기', `구독이 바로 끝나고 ${won(v.subscription.refund.amountKrw)}을 돌려받아요.`, refund);
  } catch {
    note.textContent = LATER;
  } finally {
    main.disabled = quiet.disabled = back.disabled = false;
  }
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
const reload = () => load().catch(() => location.reload());
const cancel = () =>
  act('/v1/billing/cancel', async (r) => {
    if (r.status !== 204) return false;
    await reload();
    return true;
  });
const refund = () =>
  act('/v1/billing/refund', async (r) => {
    if (r.status !== 200 && r.status !== 202) return false;
    await reload();
    if (r.status === 200) note.textContent = `${won(r.body.amountKrw)} 환불을 요청했어요.`;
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
