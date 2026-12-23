import { normalizeName } from './constants.ts';
import type { ElementRef } from './page.ts';
import { resolveTarget } from './resolve.ts';
import { isAbsent, isRef, readRef, scalar } from './scope.ts';
import { NEXT, waitTarget, type Outcome, type StepEnv } from './steps.ts';
import type { SelectorEntry, StepOf } from './types.ts';

const PICK_SELECT_WAIT_MS = 3_000;
const GONE_QUIET_MS = 300;

type PickResult = { ok: true; name: string } | { ok: false; code: string; none?: boolean };

const none = (code: string): PickResult => ({ ok: false, code, none: true });

type Row = { el: ElementRef; name: string; expires: string | null };

const sameRow = (a: { name: string; expires: string | null }, b: { name: string; expires: string | null }) => a.name === b.name && a.expires === b.expires;

function expiryDay(text: string): string | null {
  const m = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/.exec(normalizeName(text));
  return m ? `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}` : null;
}

function byName(rows: Row[], name: string): Row | PickResult {
  const hits = rows.filter((r) => r.name === normalizeName(name));
  if (hits.length === 0) return none('pick.no_match');
  if (hits.length === 1) return hits[0]!;
  if (hits.some((r) => r.expires === null)) return none('pick.ambiguous');
  const [a, b] = [...hits].sort((x, y) => y.expires!.localeCompare(x.expires!));
  return a!.expires === b!.expires ? none('pick.ambiguous') : a!;
}

const css = (value: string) => ({ kind: 'css' as const, value });

async function readRow(env: StepEnv, entry: SelectorEntry, el: ElementRef): Promise<Row> {
  const { name, expires, nameBefore } = entry.rows!;
  const cellText = async (sel: string): Promise<string> => {
    const cell = (await env.page.query(css(sel), entry.frame, el))[0];
    return cell ? normalizeName(await env.page.text(cell)) : '';
  };
  const text = await cellText(name);
  const cut = nameBefore ? text.indexOf(nameBefore) : -1;
  return { el, name: cut < 0 ? text : normalizeName(text.slice(0, cut)), expires: expires ? expiryDay(await cellText(expires)) : null };
}

async function readRows(env: StepEnv, entry: SelectorEntry, root: ElementRef): Promise<Row[]> {
  const out: Row[] = [];
  for (const el of await env.page.query(css(entry.rows!.item), entry.frame, root)) {
    const r = await readRow(env, entry, el);
    if (r.name !== '') out.push(r);
  }
  return out;
}

export async function rowNames(env: StepEnv, key: string): Promise<string[]> {
  const t = await resolveTarget(env.page, env.dict, key);
  return t.ok ? [...new Set((await readRows(env, t.t.entry, t.t.el)).map((r) => r.name))] : [];
}

const isRow = (x: Row | PickResult): x is Row => 'el' in x;

/** 목록(key)에서 행 하나를 고르고 선택돼 있게 만든다. by는 값 참조($profile.certName 등) 또는 없음. */
export async function pickRow(env: StepEnv, key: string, o: { by?: string; use?: 'selected' }, timeoutMs: number): Promise<PickResult> {
  const entry = env.dict.entries[key];
  if (!entry?.rows) return { ok: false, code: 'step.selector_miss' };
  const t = await waitTarget(env, key, timeoutMs);
  if (!t.ok) return { ok: false, code: t.code };
  const { selected, button } = entry.rows;
  const deadline = env.clock.now() + timeoutMs;
  // 실화면 인증서 창은 저장 위치·드라이브를 고른 뒤 목록을 비동기로 다시 그린다(행 요소가 바뀌고 0번 행이 다시 골라진다).
  // 그래서 행은 요소가 아니라 이름(과 만료일)으로 잇고, 고를 때와 확인할 때마다 지금 그려진 목록을 다시 읽는다.
  const drawn = () => readRows(env, entry, t.t.el);
  let rows: Row[];
  for (;;) {
    rows = await drawn();
    if (rows.length > 0) break;
    if (env.stopRequested?.()) return { ok: false, code: 'run.stopped' };
    if (env.clock.now() >= deadline) return button ? none('step.timeout') : { ok: false, code: 'step.timeout' };
    await env.clock.sleep(Math.min(env.pollMs, Math.max(0, deadline - env.clock.now())));
  }
  const v = o.by && isRef(o.by) ? readRef(env.scope, o.by) : undefined;
  const by = isAbsent(v) ? null : scalar(v);
  if (button) {
    if (o.use === 'selected') return { ok: false, code: 'step.cond_unsupported' };
    if (by === null && (o.by !== undefined || rows.length !== 1)) return none('pick.name_absent');
    const hit = by === null ? rows[0]! : byName(rows, by);
    if (!isRow(hit)) return hit;
    if (!env.act.pickButton) return { ok: false, code: 'step.cond_unsupported' };
    const c = await env.act.pickButton(t.t, hit.el);
    return c.ok ? { ok: true, name: hit.name } : { ok: false, code: c.code };
  }
  if (!selected) return { ok: false, code: 'step.selector_miss' };
  const selectedRow = async (): Promise<Row | null> => {
    const sel = await env.page.query(css(selected), entry.frame, t.t.el);
    if (sel.length !== 1) return null;
    const r = await readRow(env, entry, sel[0]!);
    return r.name === '' ? null : r;
  };
  let want: Row;
  if (o.use === 'selected') {
    const n = await selectedRow();
    if (n === null || !rows.some((r) => sameRow(r, n))) return none('pick.none_selected');
    want = n;
  } else if (by !== null) {
    const hit = byName(rows, by);
    if (!isRow(hit)) return hit;
    want = hit;
  } else if (rows.length === 1) want = rows[0]!;
  else return none('pick.name_absent');
  // 고른 행이 선택될 때까지: 지금 그려진 목록에서 그 행을 누른다. 목록이 다시 그려지면(누른 행이 사라짐) 새 목록에서 한 번 더 누른다.
  let clicked: ElementRef | null = null;
  let until = Math.min(deadline, env.clock.now() + PICK_SELECT_WAIT_MS);
  for (;;) {
    const now = await selectedRow();
    if (now && sameRow(now, want)) break;
    const row = (await drawn()).find((r) => sameRow(r, want))?.el;
    if (row && !(clicked && (await env.page.same(row, clicked)))) {
      if (!env.act.pickRow) return { ok: false, code: 'step.cond_unsupported' };
      const c = await env.act.pickRow(t.t, row);
      // identity_mismatch: 읽은 뒤 누르기 전에 목록이 다시 그려졌다. 새 목록을 다시 읽는다.
      if (!c.ok && c.code !== 'step.identity_mismatch') return { ok: false, code: c.code };
      if (c.ok) {
        clicked = row;
        until = Math.min(deadline, env.clock.now() + PICK_SELECT_WAIT_MS);
      }
    }
    if (env.stopRequested?.()) return { ok: false, code: 'run.stopped' };
    if (env.clock.now() >= until) return { ok: false, code: 'pick.not_selected' };
    await env.clock.sleep(Math.min(env.pollMs, Math.max(0, until - env.clock.now())));
  }
  return { ok: true, name: want.name };
}

/** pick 스텝(IR rev v1.3.6). 못 고르면 ifNone(없으면 실패), 고르면 remember 뒤 then 또는 다음 스텝. */
export async function pickStep(s: StepOf<'pick'>, env: StepEnv): Promise<Outcome> {
  const r = await pickRow(env, s.target, { ...(s.by !== undefined ? { by: s.by } : {}), ...(s.use ? { use: s.use } : {}) }, s.timeoutMs ?? env.defaultTimeoutMs);
  if (!r.ok) return r.none && s.ifNone ? { t: 'jump', to: s.ifNone } : { t: 'fail', code: r.code };
  if (s.remember) {
    await env.profileWrite?.(s.remember, r.name).catch(() => false);
    env.scope.profile = { ...env.scope.profile, [s.remember]: r.name };
  }
  return s.then ? { t: 'jump', to: s.then } : NEXT;
}

/**
 * wait for:'gone'(IR rev v1.3.6, v1.3.7에서 바꿈): 보이는 대상이 하나뿐일 때만 기다린다. 없거나 안 보이는 상태가 GONE_QUIET_MS 이어지면 통과.
 * v1.3.7(부장 2026-11-13): 보이는 것이 여럿이거나 timeoutMs까지 계속 보이면 실패하지 않고 지나간다(처리 표시는 다음 스텝을 막는 조건이 아니다).
 */
export async function waitGone(key: string, env: StepEnv, timeoutMs: number): Promise<Outcome> {
  if (!env.dict.entries[key]) return { t: 'fail', code: 'step.selector_miss' };
  const deadline = env.clock.now() + timeoutMs;
  let since: number | null = null;
  for (;;) {
    const r = await resolveTarget(env.page, env.dict, key);
    const now = env.clock.now();
    if (!r.ok && r.ambiguous) return NEXT;
    if (r.ok || r.code !== 'step.selector_miss') since = null;
    else if (since === null) since = now;
    if (since !== null && now - since >= GONE_QUIET_MS) return NEXT;
    if (env.stopRequested?.()) return { t: 'fail', code: 'run.stopped' };
    if (now >= deadline) return NEXT;
    await env.clock.sleep(Math.min(env.pollMs, Math.max(0, deadline - now)));
  }
}
