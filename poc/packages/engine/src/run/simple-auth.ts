import type { Frame, Page } from 'playwright-core';
import { checkIdentity, OACX_PROVIDERS, type SimpleAuthIdentity } from '@sax/platform';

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

type SimpleAuthResult = { ok: true } | { ok: false; code: string };

/** 간편인증 창을 열고(이미 열려 있으면 그대로) 칸을 채운 뒤 [인증 요청]을 누른다. */
export async function oacxRequest(page: Page, d: SimpleAuthIdentity): Promise<SimpleAuthResult> {
  const bad = checkIdentity(d);
  if (bad) return { ok: false, code: bad };
  let f = findOacx(page);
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
  return { ok: true };
}

/** 휴대폰 승인 뒤 [인증 완료]를 누른다. 창이 이미 닫혔으면(홈택스가 스스로 넘어감) 그대로 성공으로 본다. */
export async function oacxComplete(page: Page): Promise<SimpleAuthResult> {
  const f = findOacx(page);
  if (!f) return { ok: true };
  const done = f.getByRole('button', { name: /인증\s*완료/ }).first();
  if ((await done.count().catch(() => 0)) === 0) return { ok: false, code: 'simple.no_complete_button' };
  try {
    await done.click({ timeout: 5_000 });
  } catch {
    return { ok: false, code: 'simple.complete_failed' };
  }
  return { ok: true };
}
