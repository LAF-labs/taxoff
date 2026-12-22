/**
 * 은행 누리집 받기의 금고 실행(ADR-095 결정 10). 빠른조회는 금고 실행 안에서만 돌고, 금고 실행은 main만 연다(control 포트).
 * 엔진 BankService가 받기를 시작하며 bankWeb {phase: 'run_needed', reqId, unattended}를 알리면 실행을 열어 bankWeb.runReady로 답하고,
 * 받기가 끝나 {phase: 'run_done', runId}가 오면 닫는다. 사람 없이 도는 하루 한 번 받기는 daemon 실행(조회만, 기억한 값만, 앱이 잠겨 있어도, 결정 7)이고 사람이 누른 받기는 local 실행이다.
 * 다른 실행(홈택스 로그인·발급, 리포트 받기)이 돌고 있으면 사람이 누른 받기는 그것이 끝나기를 BANK_WEB_HUMAN_TURN_MS까지 기다렸다가 연다(잠금을 풀면 바로 리포트 받기가 돈다).
 * 사람 없이 도는 받기는 기다리지 않고 busy로 답한다: 엔진이 10분 뒤 한 번 더 받는다.
 */
import { BANK_WEB_HUMAN_TURN_MS } from '@sax/engine';

export interface BankWebRunPorts {
  rpc(method: string, params: Record<string, unknown>): Promise<unknown>;
  control(method: string, params: Record<string, unknown>): Promise<unknown>;
  busy(): boolean;
  ended(runId: string): void;
  log(name: string, data: Record<string, string | number | boolean>): void;
  now?(): number;
  sleep?(ms: number): Promise<void>;
}

/** 차례를 기다리는 동안 다른 실행이 끝났는지 보는 간격 */
const TURN_CHECK_MS = 500;

export class BankWebRuns {
  readonly #o: BankWebRunPorts;
  readonly #open = new Set<string>();

  constructor(o: BankWebRunPorts) {
    this.#o = o;
  }

  get running(): boolean {
    return this.#open.size > 0;
  }

  isOpen(runId: string): boolean {
    return this.#open.has(runId);
  }

  async onEvent(e: unknown): Promise<void> {
    const d = (e ?? {}) as { phase?: unknown; reqId?: unknown; runId?: unknown; unattended?: unknown };
    if (d.phase === 'run_needed' && typeof d.reqId === 'string') return this.#begin(d.reqId, d.unattended === true);
    if (d.phase === 'run_done' && typeof d.runId === 'string' && this.#open.delete(d.runId)) {
      this.#o.ended(d.runId);
      await this.#o.control('run.end', { runId: d.runId }).catch(() => {});
    }
  }

  async #turn(): Promise<void> {
    const now = this.#o.now ?? Date.now;
    const sleep = this.#o.sleep ?? ((ms: number) => new Promise<void>((ok) => setTimeout(ok, ms)));
    const until = now() + BANK_WEB_HUMAN_TURN_MS;
    let waited = false;
    while ((this.running || this.#o.busy()) && now() < until) {
      if (!waited) this.#o.log('main.bank_web_waiting', {});
      waited = true;
      await sleep(TURN_CHECK_MS);
    }
    if (waited) this.#o.log('main.bank_web_turn', { ready: !(this.running || this.#o.busy()) });
  }

  async #begin(reqId: string, unattended: boolean): Promise<void> {
    const why = unattended ? 'auto' : 'human';
    if (!unattended) await this.#turn();
    if (this.running || this.#o.busy()) {
      this.#o.log('main.bank_web_run', { why, result: 'busy' });
      await this.#o.rpc('bankWeb.runReady', { reqId, runId: null }).catch(() => {});
      return;
    }
    const runId = `bank-${(this.#o.now ?? Date.now)().toString(36)}`;
    this.#open.add(runId);
    try {
      await this.#o.control('run.begin', unattended ? { runId, trigger: 'daemon', playbook: 'bank.quickStatement', profile: 'business' } : { runId, trigger: 'local', profile: 'business' });
    } catch (e) {
      this.#open.delete(runId);
      this.#o.log('main.bank_web_run', { why, result: 'refused', code: String((e as Error)?.message ?? 'error').slice(0, 40) });
      await this.#o.rpc('bankWeb.runReady', { reqId, runId: null }).catch(() => {});
      return;
    }
    const r = (await this.#o.rpc('bankWeb.runReady', { reqId, runId }).catch(() => null)) as { ok?: boolean } | null;
    this.#o.log('main.bank_web_run', { why, result: r?.ok ? 'open' : 'late' });
    if (!r?.ok && this.#open.delete(runId)) {
      this.#o.ended(runId);
      await this.#o.control('run.end', { runId }).catch(() => {});
    }
  }
}
