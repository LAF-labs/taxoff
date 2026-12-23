import type { Frame, Page } from 'playwright-core';
import { checkIdentity, OACX_PROVIDERS, OACX_STATE_SCRIPT, oacxAnswer, type OacxState, type SimpleAuthIdentity } from '@sax/platform';

const OACX_URL = /^https:\/\/(www\.)?hometax\.go\.kr\/oacx\//;
const findOacx = (page: Page): Frame | null => page.frames().find((f) => OACX_URL.test(f.url())) ?? null;

async function waitOacx(page: Page, ms: number): Promise<Frame | null> {
  const end = Date.now() + ms;
  for (;;) {
    const f = findOacx(page);
    if (f && (await f.locator('#oacx_name').count().catch(() => 0)) > 0) return f;
    if (Date.now() > end) return null;
    await page.waitForTimeout(300);
  }
}

const doneButton = (f: Frame) => f.getByRole('button', { name: /인증\s*완료/ }).first();
const answer = (page: Page, until: readonly OacxState[]): Promise<OacxState> =>
  oacxAnswer(async () => {
    const f = findOacx(page);
    return f ? await f.evaluate<OacxState>(`${OACX_STATE_SCRIPT}(document)`).catch((): OacxState => 'open') : 'gone';
  }, until);

type SimpleAuthResult = { ok: true } | { ok: false; code: string };

/** 간편인증 창을 열고(이미 열려 있으면 그대로) 칸을 채운 뒤 [인증 요청]을 누른다. */
export async function oacxRequest(page: Page, d: SimpleAuthIdentity): Promise<SimpleAuthResult> {
  const bad = checkIdentity(d);
  if (bad) return { ok: false, code: bad };
  let f = findOacx(page);
  if (f && (await doneButton(f).isVisible().catch(() => false))) {
    await f.getByRole('button', { name: '닫기', exact: true }).first().click({ timeout: 5_000 }).catch(() => {});
    if ((await oacxAnswer(async () => (findOacx(page) ? 'open' : 'gone'), ['gone'], 5_000)) !== 'gone') return { ok: false, code: 'simple.no_window' };
    f = null;
  }
  if (!f) {
    const open = page.locator('a.certibtn:visible').filter({ hasText: '개인용' }).first();
    if ((await open.count().catch(() => 0)) === 0) return { ok: false, code: 'simple.no_open_button' };
    await open.click({ timeout: 10_000 }).catch(() => {});
    f = await waitOacx(page, 15_000);
  }
  if (!f) return { ok: false, code: 'simple.no_window' };
  try {
    await f.getByText(OACX_PROVIDERS[d.provider]!, { exact: true }).first().click({ timeout: 10_000 });
    await f.locator('#oacx_name').fill(d.name.trim(), { timeout: 5_000 });
    await f.locator('#oacx_birth').fill(d.birth, { timeout: 5_000 });
    const prefix = d.phone.slice(0, 3);
    await f.locator('#oacx_phone2').locator('xpath=preceding::select[1]').selectOption(prefix, { timeout: 5_000 });
    await f.locator('#oacx_phone2').fill(d.phone.slice(3), { timeout: 5_000 });
    if (d.carrier) {
      const sel = f.locator('select').filter({ has: f.locator('option[value="SA"]') }).first();
      await sel.selectOption(d.carrier, { timeout: 5_000 });
    }
    const all = f.locator('#totalAgree');
    if (!(await all.isChecked().catch(() => false))) await f.locator('label[for="totalAgree"], #totalAgree').first().click({ timeout: 5_000 });
    if (!(await all.isChecked().catch(() => false))) return { ok: false, code: 'simple.agree' };
    await f.locator('#oacx-request-btn-pc').click({ timeout: 5_000 });
  } catch {
    return { ok: false, code: 'simple.fill_failed' };
  }
  return (await answer(page, ['sent', 'notice', 'gone'])) === 'notice' ? { ok: false, code: 'simple.refused' } : { ok: true };
}

/** 휴대폰 승인 뒤 [인증 완료]를 누르고 답을 기다린다. 아직 승인 전이면 창의 안내를 닫고 simple.not_approved다. 창이 이미 닫혔으면(홈택스가 스스로 넘어감) 그대로 성공으로 본다. */
export async function oacxComplete(page: Page): Promise<SimpleAuthResult> {
  const f = findOacx(page);
  if (!f) return { ok: true };
  const done = doneButton(f);
  if ((await done.count().catch(() => 0)) === 0) return { ok: false, code: 'simple.no_complete_button' };
  try {
    await done.click({ timeout: 5_000 });
  } catch {
    return { ok: false, code: 'simple.complete_failed' };
  }
  return (await answer(page, ['notice', 'gone'])) === 'notice' ? { ok: false, code: 'simple.not_approved' } : { ok: true };
}

export interface SimpleAuthPort {
  request(d: SimpleAuthIdentity): Promise<SimpleAuthResult>;
  complete(): Promise<SimpleAuthResult>;
}

export const pageSimpleAuth = (page: Page): SimpleAuthPort => ({ request: (d) => oacxRequest(page, d), complete: () => oacxComplete(page) });

const VAULT_REASON = /^simple\.[a-z_]{1,40}$/;

/** 로그인 화면을 엔진이 만질 수 없는 포털(정부24, ADR-078): 금고의 고정 스크립트가 간편인증 창을 채우고 누른다. */
export function vaultSimpleAuth(i: { vault: { rpc<T>(method: string, params: Record<string, unknown>): Promise<T> }; targetId(): string }): SimpleAuthPort {
  const call = async (method: 'oacx.request' | 'oacx.complete', params: Record<string, unknown>): Promise<SimpleAuthResult> => {
    const r = await i.vault.rpc<{ ok?: unknown; reason?: unknown }>(method, { targetId: i.targetId(), ...params }).catch(() => ({ ok: false, reason: 'simple.vault_failed' }));
    if (r.ok === true) return { ok: true };
    return { ok: false, code: typeof r.reason === 'string' && VAULT_REASON.test(r.reason) ? r.reason : 'simple.vault_failed' };
  };
  return { request: (d) => call('oacx.request', { ...d }), complete: () => call('oacx.complete', {}) };
}
