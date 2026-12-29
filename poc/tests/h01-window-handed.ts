import assert from 'node:assert/strict';
import type { Db } from '@sax/db';
import { dropButton, realDryRun, type Outcome, type Scenario } from './h01-real-dryrun.ts';
import { kstToday, type FakeInvoice, type HometaxFake } from './hometax-fake.ts';

export const show = (o: Outcome) => `end=${JSON.stringify(o.end)} steps=${o.steps.join(' ')} journal=${o.journal.join(',')}`;
const commits = (o: Outcome) => o.actions.filter((a) => /^ATEETBAA002C0[458]$/.test(a));

type Turn = Parameters<NonNullable<Scenario['onTurn']>>[0];
export const tomorrow = () => new Date(Date.parse(kstToday()) + 86_400_000).toISOString().slice(0, 10);
/** 사장님이 맡은 창에서 로그인하고 발급 화면을 연다. */
export const openIssueScreen = async ({ fx, page }: Turn) => {
  fx.login();
  const used = page.waitForRequest((r) => r.method() === 'POST' && r.url().startsWith(`${fx.teetOrigin}/wqAction.do`));
  await page.goto(`${fx.origin}/websquare/websquare.html?w2xPath=/ui/pp/index_pp.xml&tmIdx=46&tm2lIdx=4601000000&tm3lIdx=4601010100`);
  await used;
};
export const loginTurn: Partial<Scenario> = { loggedIn: false, allTurns: true, human: () => {}, patchIssue: (f) => dropButton(f, 'hometax.login.certOpen') };

/** 사장님이 홈택스 창에서 직접 발급한 한 장 */
export const issueByHand = (fx: HometaxFake, over: Partial<FakeInvoice> = {}): string => {
  const etan = `${kstToday().replaceAll('-', '')}-10000077-00000077`;
  fx.state.invoices.push({ etan, wrtDt: kstToday(), dmnrTxprDscmNo: '214-86-51233', tnmNm: '에이상사', rprsFnm: '이대표', lsatNm: '테스트', totaAmtStr: '1,100', sumSplCftStr: '1,000', sumTxamtStr: '100', dmnrEmail: '', visibleAt: 0, isnDt: kstToday(), ...over });
  return etan;
};

export type Row = { state: string; reason: string | null; ref: string | null; baseline: string | null };
export const read = (db: Db) => db.prepare('SELECT state, reason, verify_ref AS ref, baseline_refs AS baseline FROM irreversible_log').all() as Row[];
export const turn = async (onTurn: Scenario['onTurn'], more: Partial<Scenario> = {}) => {
  let rows: Row[] = [];
  const o = await realDryRun({ loggedIn: true, knobs: { tamperPreview: true }, verifyMaxMs: 15_000, ...more, onTurn, afterRun: (db) => void (rows = read(db)) });
  assert.deepEqual(commits(o), [], show(o));
  return { o, rows };
};
