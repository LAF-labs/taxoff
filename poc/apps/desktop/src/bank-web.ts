/**
 * 은행 누리집 받기의 금고 실행(ADR-095 결정 10). 빠른조회는 금고 실행 안에서만 돌고, 금고 실행은 main만 연다(control 포트).
 * 엔진 BankService가 받기를 시작하며 bankWeb {phase: 'run_needed', reqId, unattended}를 알리면 실행을 열어 bankWeb.runReady로 답하고,
 * 받기가 끝나 {phase: 'run_done', runId}가 오면 닫는다. 사람 없이 도는 하루 한 번 받기는 daemon 실행(조회만, 기억한 값만, 앱이 잠겨 있어도, 결정 7)이고 사람이 누른 받기는 local 실행이다. 다른 실행(홈택스 발급, 리포트 받기)이 돌고 있으면 열지 않는다: 엔진은 10분 뒤 한 번 더 받는다.
 */
export interface BankWebRunPorts {
  rpc(method: string, params: Record<string, unknown>): Promise<unknown>;
  control(method: string, params: Record<string, unknown>): Promise<unknown>;
  busy(): boolean;
  ended(runId: string): void;
  log(name: string, data: Record<string, string | number | boolean>): void;
  now?(): number;
}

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

  async #begin(reqId: string, unattended: boolean): Promise<void> {
    const why = unattended ? 'auto' : 'human';
    if (this.running || this.#o.busy()) {
      this.#o.log('main.bank_web_run', { why, result: 'busy' });
      await this.#o.rpc('bankWeb.runReady', { reqId, runId: null }).catch(() => {});
      return;
    }
    const runId = `bank-${(this.#o.now ?? Date.now)().toString(36)}`;
    try {
      await this.#o.control('run.begin', unattended ? { runId, trigger: 'daemon', playbook: 'bank.quickStatement', profile: 'business' } : { runId, trigger: 'local', profile: 'business' });
    } catch (e) {
      this.#o.log('main.bank_web_run', { why, result: 'refused', code: String((e as Error)?.message ?? 'error').slice(0, 40) });
      await this.#o.rpc('bankWeb.runReady', { reqId, runId: null }).catch(() => {});
      return;
    }
    this.#open.add(runId);
    const r = (await this.#o.rpc('bankWeb.runReady', { reqId, runId }).catch(() => null)) as { ok?: boolean } | null;
    this.#o.log('main.bank_web_run', { why, result: r?.ok ? 'open' : 'late' });
    if (!r?.ok && this.#open.delete(runId)) {
      this.#o.ended(runId);
      await this.#o.control('run.end', { runId }).catch(() => {});
    }
  }
}
