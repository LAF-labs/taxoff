import { createHash } from 'node:crypto';
import { bizNoKind } from '@sax/db';
import type { LocateCandidate, LocateModel } from '../core/locate.ts';
import { SourceError, type SourceFetchResult, type SourceRow, type TxnSource } from './source.ts';

/** 은행 누리집 원천(ADR-095). 빠른조회 화면 걷기와 표 읽기는 금고 고정 스크립트(bank.quickStatement)가 한다. */
export const BANK_WEB_PROVIDER = 'bank_web';
/** [새로고침]은 마지막으로 받은 지 이만큼 지나야 다시 받는다(대표 결정 2026-12-21) */
export const BANK_WEB_MIN_GAP_MS = 5 * 60_000;
/** 사람이 누른 받기는 앱의 다른 실행(홈택스 로그인, 리포트 받기)이 끝나기를 이만큼까지 기다렸다가 스스로 시작한다. 사람 없이 도는 받기는 기다리지 않는다 */
export const BANK_WEB_HUMAN_TURN_MS = 10 * 60_000;
/** 금고가 받기를 끝내는 상한. 처음 받기에는 사장님이 앱 입력 창에 계좌 비밀번호를 넣는 시간(5분)이 들어간다. */
export const BANK_WEB_READ_MS = 12 * 60_000;

/** 은행 코드 → 이름과 빠른조회 여부. 빠른조회가 되는 은행만 둔다(우리 기업, 실화면 2026-12-21). */
export const BANK_WEB_BANKS: Readonly<Record<string, { name: string; quick: boolean }>> = {
  '0020': { name: '우리은행', quick: true },
};

export function bankWebCode(bank: string): string | null {
  const b = bank.trim();
  if (BANK_WEB_BANKS[b]) return b;
  return Object.entries(BANK_WEB_BANKS).find(([, v]) => v.name === b || v.name.replace(/은행$/, '') === b)?.[0] ?? null;
}

/** 계좌 비밀번호를 금고에 두는 칸(ADR-095 결정 5). 계좌번호 해시라 같은 계좌를 지웠다 다시 넣어도 같은 칸이다. */
export function bankAccountScope(code: string, number: string): string {
  return `business-b${code}-${createHash('sha256').update(`${code}|${number}`).digest('hex').slice(0, 16)}`;
}

/** 금고가 거절한 까닭 → 원천 코드. 사람 손이 필요한 것(source.pw_*, needs_register, needs_user)은 연결을 오류로 바꾼다.
 * 비밀번호를 보냈는데 은행이 받았는지 모르면(unconfirmed) source.login_unclear다: 틀린 비밀번호일 수 있어 다음 날 스스로 다시 넣지 않는다. */
const VAULT_CODES: Readonly<Record<string, string>> = {
  pw_wrong: 'source.pw_wrong',
  pw_locked: 'source.pw_locked',
  needs_register: 'source.needs_register',
  needs_user: 'source.needs_user',
  no_answer: 'source.needs_user',
  locked: 'source.locked',
  busy: 'source.bank_busy',
  secret_window_open: 'source.bank_busy',
  too_many_rows: 'source.too_many_rows',
  site_unreachable: 'source.unavailable',
  tab_lost: 'source.unavailable',
  typing_failed: 'source.typing_failed',
  cancelled: 'source.cancelled',
  site_timeout: 'source.failed',
  site_alert: 'source.failed',
  period_not_set: 'source.failed',
  timeout: 'source.failed',
  vault_error: 'source.failed',
};

type QuickHint = { id: string } | { name: string };
interface QuickMiss {
  slot: string;
  role: string;
  describe: string;
  namePattern: string;
  listing: Array<{ n: number; name: string; id: string | null }>;
}
type Read = { ok?: boolean; reason?: string; rows?: QuickRow[]; misses?: QuickMiss[]; unconfirmed?: boolean; signedIn?: boolean };

/** 화면이 바뀌어 고정 선택자로 못 찾을 때 위치 찾기 모델을 부르는 횟수: 칸·단추마다, 그리고 한 번 받기 전체 */
export const BANK_WEB_LOCATE_PER_SLOT = 2;
export const BANK_WEB_LOCATE_MAX = 10;

/** 모델 후보를 금고가 받는 힌트로. 목록에 있는 id나 접근성 이름만 받는다 */
export function hintFromCandidates(miss: QuickMiss, cands: LocateCandidate[]): QuickHint | null {
  for (const c of cands) {
    if (c.kind === 'css') {
      const id = /^#([A-Za-z][A-Za-z0-9_-]{0,63})$/.exec(c.value)?.[1];
      if (id && miss.listing.some((x) => x.id === id)) return { id };
    } else {
      const name = c.kind === 'role' ? c.name : c.value;
      if (name && miss.listing.filter((x) => x.name === name).length === 1) return { name };
    }
  }
  return null;
}

interface QuickRow {
  at: string;
  memo: string;
  note: string;
  out: number;
  in: number;
  balance: number;
}

export interface BankWebPorts {
  /** 실행 브라우저 탭을 연다. 다른 실행이 돌고 있으면 열지 않는다(busy) */
  open(): Promise<{ targetId: string }>;
  vault: { rpc<T>(method: string, params: Record<string, unknown>): Promise<T> };
  /** 빠른조회 1단계 본인 확인 칸: 법인은 사업자등록번호 10자리, 개인사업자는 'birth'(대표 생년월일, 금고가 묻는다). 모르면 null */
  ownerNo(profileId: string): string | null;
  busy(): boolean;
  /** 받는 동안 실행 탭을 잡아 둔다. 그동안 홈택스 실행은 시작하지 않는다. 돌려준 함수로 놓는다 */
  hold(): () => void;
  /** 이 실행의 위치 찾기 모델(결정 모델 먼저, 그다음 생성 모델). 없으면 화면이 바뀐 것으로 끝낸다 */
  locate?(runId: string): LocateModel | null;
  now?(): number;
}

/** 은행 안내 "개인사업자 생년월일 6자리 입력"(우리 빠른조회 실화면 2026-12-22) */
export function bankOwner(p: { bizNo: string | null; corpNo: string | null }): string | null {
  const no = p.bizNo?.replace(/\D/g, '') ?? '';
  if (!no) return null;
  const kind = bizNoKind(no);
  return !p.corpNo && (kind === 'individual' || kind === 'exempt') ? 'birth' : no;
}

function sameTimeAmountBalanceKey(r: QuickRow): string {
  return `${r.at}|${r.in}|${r.out}|${r.balance}`;
}

export function bankWebRows(rows: QuickRow[]): SourceRow[] {
  return rows.map((r) => ({
    sourceId: sameTimeAmountBalanceKey(r),
    occurredAt: r.at,
    deposit: r.in,
    withdrawal: r.out,
    balance: r.balance,
    remarks: [r.note || null, r.memo || null],
    memo: null,
  }));
}

/**
 * 빠른조회 원천. 금고 실행 안에서만 돈다(needsRun): BankService가 main에 실행을 빌려(runLease) runId를 준다.
 * 사람이 연 실행이면 처음 한 번 앱 입력 창으로 계좌 비밀번호를 묻고, 자동(unattended)이면 기억한 값만 쓴다.
 */
export function bankWebSource(i: BankWebPorts): TxnSource {
  const last = new Map<string, number>();
  return {
    kind: 'auto',
    provider: BANK_WEB_PROVIDER,
    needsRun: true,
    runsWhileLocked: true,
    async fetch(account, range, opts): Promise<SourceFetchResult> {
      const now = (i.now ?? Date.now)();
      const runId = opts.run?.runId;
      if (!runId) throw new SourceError('source.needs_run');
      const code = bankWebCode(account.bank);
      if (!code || !BANK_WEB_BANKS[code]?.quick) throw new SourceError('source.unsupported_bank');
      const prev = last.get(account.id);
      if (prev !== undefined && now - prev < BANK_WEB_MIN_GAP_MS) throw new SourceError('source.too_soon', new Date(prev + BANK_WEB_MIN_GAP_MS).toISOString());
      const owner = i.ownerNo(account.profileId);
      if (!owner) throw new SourceError('source.not_linked');
      if (i.busy()) throw new SourceError('source.bank_busy');
      if (opts.signal?.aborted) throw new SourceError('source.cancelled');
      last.set(account.id, now);
      opts.onProgress?.({ state: 'requested' });
      const release = i.hold();
      let res: Read;
      try {
        const { targetId } = await i.open();
        opts.onProgress?.({ state: 'running' });
        let timer: NodeJS.Timeout | undefined;
        let over = false;
        const late = new Promise<Read>((r) => {
          timer = setTimeout(() => {
            over = true;
            r({ ok: false, reason: 'timeout' });
          }, BANK_WEB_READ_MS);
        });
        let onAbort: (() => void) | undefined;
        const aborted = new Promise<Read>((r) => {
          onAbort = () => {
            over = true;
            r({ ok: false, reason: 'cancelled' });
          };
          opts.signal?.addEventListener('abort', onAbort, { once: true });
        });
        const hints: Record<string, QuickHint> = {};
        const rejected = new Map<string, string[]>();
        let model: LocateModel | null | undefined;
        const locateModel = () => (model === undefined ? (model = i.locate?.(runId) ?? null) : model);
        const read = () =>
          i.vault.rpc<Read>('bank.quickStatement', {
            runId, targetId, bank: code, account: account.number, owner, scope: bankAccountScope(code, account.number), from: range.from, to: range.to, unattended: opts.unattended === true, hints,
          }).catch((): Read => ({ ok: false, reason: 'vault_error' }));
        const readWithLocate = async (): Promise<Read> => {
          let r = await read();
          let calls = 0;
          while (!over && r.reason === 'site_changed' && r.misses?.length && locateModel()) {
            let found = 0;
            for (const m of r.misses) {
              if (over) break;
              const was = rejected.get(m.slot) ?? [];
              if (was.length >= BANK_WEB_LOCATE_PER_SLOT || calls >= BANK_WEB_LOCATE_MAX) continue;
              calls++;
              const cands = await locateModel()!.propose({ stepId: `bank.quick.${m.slot}`, key: m.slot, purpose: m.role === 'button' ? 'click' : m.role === 'column' ? 'select' : 'fill', role: m.role, namePattern: m.namePattern, describe: m.describe, listing: m.listing, rejected: was }).catch(() => null);
              const hint = cands ? hintFromCandidates(m, cands) : null;
              rejected.set(m.slot, [...was, hint ? ('id' in hint ? `#${hint.id}` : hint.name) : 'not_found']);
              if (!hint) continue;
              hints[m.slot] = hint;
              found++;
            }
            if (!found || over) break;
            r = await read();
          }
          return r;
        };
        res = await Promise.race<Read>([readWithLocate(), late, aborted]).finally(() => {
          clearTimeout(timer);
          if (onAbort) opts.signal?.removeEventListener('abort', onAbort);
        });
      } catch {
        res = { ok: false, reason: 'busy' };
      } finally {
        release();
      }
      if (!res.ok || !Array.isArray(res.rows)) {
        const c = res.unconfirmed ? 'source.login_unclear' : (VAULT_CODES[String(res.reason)] ?? 'source.site_changed');
        const canRetryRightAfterFix = c !== 'source.site_changed' && c !== 'source.too_many_rows';
        if (canRetryRightAfterFix) last.delete(account.id);
        if (res.signedIn) opts.onProgress?.({ state: 'running', signedIn: true });
        opts.onProgress?.({ state: 'failed', code: c });
        throw new SourceError(c);
      }
      const rows = bankWebRows(res.rows);
      opts.onProgress?.({ state: 'done', rows: rows.length });
      return { rows, range: { from: range.from, to: range.to } };
    },
  };
}

/** main 전용 호출(ADR-095 결과). bankWeb.runReady는 main이 bankWeb {phase: 'run_needed'} 알림에 금고 실행을 열어 답하는 것이다 */
export const BANK_WEB_COMMANDS = ['bankWeb.methods', 'bankWeb.connect', 'bankWeb.register', 'bankWeb.runReady'] as const;

/** 은행별로 되는 연결 방법. 빠른조회가 되는 은행만 연결할 수 있다. login은 빠른조회 등록에 쓰는 은행 로그인 방법이다(우리 기업: 아이디·비밀번호 idpw) */
export function bankWebMethods(bank: unknown): { quick: boolean; login: string[] } {
  const code = typeof bank === 'string' ? bankWebCode(bank) : null;
  return code && BANK_WEB_BANKS[code]?.quick ? { quick: true, login: ['idpw'] } : { quick: false, login: [] };
}

interface BankHandle {
  handle(method: string, p: Record<string, unknown>): Promise<unknown>;
}

/**
 * 계좌를 은행 누리집 받기로 잇고 첫 받기를 시작한다(사람이 시작한 받기라 처음 한 번 계좌 비밀번호를 앱 입력 창으로 묻는다).
 * 같은 번호 계좌가 있으면 그것을 잇는다(파일로 먼저 넣은 계좌). accountId를 주면 그 계좌를 번호를 다시 묻지 않고 잇는다([다시 연결]).
 * 은행이 계좌 비밀번호를 받아 첫 받기가 끝나기 전에는 연결이 덜 끝난 것이다: 이미 이 원천으로 받고 있던 계좌가 아니면 자동 오류(source.needs_user)로 두고,
 * 첫 받기가 성공하면 BankService가 자동 연결로 바꾼다. 그 전에는 하루 한 번 받기가 은행에 가지 않는다(2026-12-22: 비밀번호를 못 넣은 계좌가 "자동으로 가져와요"로 보였다).
 */
export async function bankWebConnect(bank: BankHandle, profileId: string, p: { bank?: unknown; account?: unknown; accountId?: unknown; mistyped?: unknown }): Promise<{ ok: true; accountId: string } | { ok: false; code: string }> {
  const code = typeof p.bank === 'string' ? bankWebCode(p.bank) : null;
  if (!code || !BANK_WEB_BANKS[code]?.quick) return { ok: false, code: 'source.unsupported_bank' };
  const accounts = (await bank.handle('db.query.bank.accounts', { profileId })) as Array<{ id: string; linkState?: string; linkProvider?: string | null; linkError?: string | null; txnCount?: number; lastImportAt?: string | null }>;
  let number = typeof p.account === 'string' ? p.account.replace(/[\s-]/g, '') : '';
  let accountId: string | null = null;
  if (typeof p.accountId === 'string') {
    if (!accounts.some((a) => a.id === p.accountId)) return { ok: false, code: 'bad_account' };
    accountId = p.accountId;
    const r = (await bank.handle('bank.revealAccount', { profileId, accountId })) as { number?: unknown };
    number = typeof r.number === 'string' ? r.number.replace(/\D/g, '') : '';
  }
  if (!/^\d{10,14}$/.test(number)) return { ok: false, code: 'bad_account' };
  for (const a of accountId ? [] : accounts) {
    const r = (await bank.handle('bank.revealAccount', { profileId, accountId: a.id })) as { number?: unknown };
    if (typeof r.number === 'string' && r.number.replace(/\D/g, '') === number) accountId = a.id;
  }
  const had = accounts.find((a) => a.id === accountId);
  accountId ??= ((await bank.handle('bank.addAccount', { profileId, bank: BANK_WEB_BANKS[code]!.name, number })) as { id: string }).id;
  if (!(had?.linkState === 'auto_connected' && had.linkProvider === BANK_WEB_PROVIDER)) await bank.handle('bank.setLink', { profileId, accountId, state: 'auto_error', provider: BANK_WEB_PROVIDER, error: 'source.needs_user' });
  const wrong = accounts.find((a) => a.id === p.mistyped && a.id !== accountId);
  if (wrong?.linkError === 'source.login_unclear' && wrong.txnCount === 0 && wrong.lastImportAt === null) await bank.handle('bank.deleteAccount', { profileId, id: wrong.id });
  await bank.handle('bank.refresh', { profileId, accountId });
  return { ok: true, accountId };
}

/** 빠른조회 등록을 금고가 끝내는 상한. 로그인 비밀번호와 계좌 비밀번호를 앱 입력 창으로 한 번씩(각 5분까지) 묻는다 */
export const BANK_WEB_REGISTER_MS = 15 * 60_000;

/**
 * 등록에서 금고가 거절한 까닭 → 코드. login_wrong, account_pw_wrong, not_master_id는 화면 로그인 창 안에서 다시 묻는 갈래다(화면 PR #410의 SHEET_FAIL).
 * 나머지는 받기와 같다(VAULT_CODES).
 */
const REGISTER_CODES: Readonly<Record<string, string>> = {
  login_pw_wrong: 'login_wrong',
  login_failed: 'source.login_failed',
  pw_wrong: 'account_pw_wrong',
  not_master_id: 'not_master_id',
  login_pw_locked: 'source.pw_locked',
  bank_extra_step: 'source.bank_extra_step',
};

export interface BankWebRegisterPorts extends Pick<BankWebPorts, 'open' | 'vault' | 'busy' | 'hold'> {
  /** 사람이 연 실행(local)을 빌린다. 다른 실행이 돌고 있으면 null */
  lease(): Promise<{ runId: string; release(): void } | null>;
  log?(name: string, data: Record<string, string | number | boolean>): void;
}

/**
 * 빠른조회 등록(ADR-095 결정 3). 은행이 "스피드계좌에 등록되지 않은 계좌"라고 하면 화면이 사장님 은행 아이디를 받아 부른다.
 * 로그인과 등록 화면은 금고 고정 스크립트(bank.quickRegister)가 걷는다. 아이디는 비밀이 아니라 칸에 넣을 값으로만 넘기고 남기지 않는다.
 * 등록 뒤 받기는 화면이 bankWeb.connect로 다시 시작한다.
 */
export async function bankWebRegister(i: BankWebRegisterPorts, p: { bank?: unknown; account?: unknown; method?: unknown; loginId?: unknown }): Promise<{ ok: true; already: boolean } | { ok: false; code: string }> {
  if (p.method !== undefined && p.method !== 'idpw') return { ok: false, code: 'bad_method' };
  const code = typeof p.bank === 'string' ? bankWebCode(p.bank) : null;
  if (!code || !BANK_WEB_BANKS[code]?.quick) return { ok: false, code: 'source.unsupported_bank' };
  const number = typeof p.account === 'string' ? p.account.replace(/[\s-]/g, '') : '';
  if (!/^\d{10,14}$/.test(number)) return { ok: false, code: 'bad_account' };
  const loginId = typeof p.loginId === 'string' ? p.loginId.trim() : '';
  if (!/^[A-Za-z0-9]{4,10}$/.test(loginId)) return { ok: false, code: 'login_wrong' };
  if (i.busy()) return { ok: false, code: 'source.bank_busy' };
  const lease = await i.lease();
  if (!lease) return { ok: false, code: 'source.bank_busy' };
  const release = i.hold();
  let res: { ok?: boolean; already?: boolean; signedOut?: boolean; reason?: string };
  try {
    const { targetId } = await i.open();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<{ ok: false; reason: string }>((done) => {
      timer = setTimeout(() => done({ ok: false, reason: 'timeout' }), BANK_WEB_REGISTER_MS);
    });
    res = await Promise.race([
      i.vault.rpc<{ ok?: boolean; already?: boolean; signedOut?: boolean; reason?: string }>('bank.quickRegister', {
        runId: lease.runId, targetId, bank: code, account: number, loginId, scope: bankAccountScope(code, number),
      }).catch(() => ({ ok: false, reason: 'vault_error' })),
      late,
    ]).finally(() => clearTimeout(timer));
  } catch {
    res = { ok: false, reason: 'busy' };
  } finally {
    release();
    lease.release();
  }
  if (res.signedOut === false) i.log?.('engine.bank_register_sign_out_failed', { ok: res.ok === true });
  if (!res.ok) return { ok: false, code: REGISTER_CODES[String(res.reason)] ?? VAULT_CODES[String(res.reason)] ?? 'source.site_changed' };
  return { ok: true, already: res.already === true };
}
