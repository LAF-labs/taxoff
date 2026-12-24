/**
 * 월 리포트 홈택스 자동 받기 예약(ADR-068 결정 6, ADR-069). 사람이 앱을 열면(금고 화면 잠금 풀기) 받을 때가 됐는지 장부에 묻고,
 * 됐으면 금고에 unlock 실행을 열고(풀기 뒤 120초 안, 풀기 한 번에 한 번) 엔진에 읽기 전용 받기 실행을 시킨다.
 * [최신화]는 사람이 누른 것이라 금고 실행을 local로 연다. 받은 줄은 엔진이 장부에 넣고 장부 알림으로 화면이 다시 읽는다.
 * 받기는 화면에 카드가 없는 뒤쪽 일이라 사람을 기다리지 않는다. 핸드오프가 오면 바로 멈추고, 사람이 서류나 발급을 시작하면 비켜 준다(stop).
 * 사람이 누른 받기의 간편인증 차례만 예외다. 리포트 화면이 요청을 보내고 휴대폰 승인을 기다린다.
 */

export const REPORT_PLAYBOOK = 'hometax.report.sync';
/** 받기 한 번의 상한. 처음 받기(12개월, 52구간)도 이 안에 끝난다. 넘으면 멈추고 다음 풀기에 남은 구간부터 받는다. */
export const REPORT_RUN_CAP_MS = 15 * 60_000;
/** 간편인증 요청 뒤 휴대폰 승인을 기다리는 시간. 발급 카드와 같다. */
export const REPORT_SIMPLE_AUTH_MS = 5 * 60_000;
const SIMPLE_AUTH_TURN = 'login.simple_auth';

export type ReportSyncWhy = 'unlock' | 'human' | 'run';
interface PlanStep {
  kind: string;
  from: string;
  to: string;
}
export interface ReportSyncProgress {
  done: number;
  total: number;
  next: PlanStep | null;
  kinds: Array<{ kind: string; done: number; total: number; failed: number }>;
  /** 간편인증 차례. ask: 정보를 받아 요청을 보낼 때, sent: 휴대폰 승인을 기다리는 중, missed: 승인을 확인하지 못함 */
  auth?: ReportSyncAuth;
}
export interface ReportSyncAuth {
  state: 'ask' | 'sent' | 'missed';
  /** 승인까지 된 적이 있는 정보를 기억하고 있다. missed에서 [다시 요청]이 입력 없이 바로 보낼 수 있다. */
  known?: boolean;
  provider?: string;
  deadline?: number;
}
export interface ReportSimpleIdentity {
  provider: string;
  name: string;
  birth: string;
  phone: string;
  carrier?: string;
}
export type ReportSyncResult = 'done' | 'failed' | 'not_due' | 'busy' | 'setup' | 'no_password' | 'password_wrong' | 'password_locked' | 'cert_expired' | 'simple_auth' | 'stopped' | 'yielded' | 'not_live';
const HANDOFF_RESULT: Readonly<Record<string, ReportSyncResult>> = { 'sign.password_needed': 'no_password', 'sign.password_wrong': 'password_wrong', 'sign.password_retry_limit': 'password_locked' };

export interface ReportSyncPorts {
  /** 엔진이 준비될 때까지 기다린다. */
  ready(): Promise<unknown>;
  /** 엔진 rpc. */
  rpc(method: string, params: Record<string, unknown>): Promise<unknown>;
  /** 금고 control. */
  control(method: string, params: Record<string, unknown>): Promise<unknown>;
  /** 엔진 실행 알림을 듣는다. 엔진이 꺼지면 runId 없는 end가 온다. 돌려준 함수로 끊는다. */
  onRun(cb: (e: { type?: string; runId?: string; status?: string; code?: string; done?: number; ok?: boolean }) => void): () => void;
  profileId(): Promise<string | null>;
  /** 사람 없이 홈택스에 로그인할 수 있나. ready = 공동인증서 비밀번호를 기억함, simple_auth = 간편인증 사업자(폰 승인이 있어야 해서 받지 않는다), setup = 처음 설정(사업자·발급 인증·Chrome·보안 프로그램)이 덜 됨, no_password = 비밀번호를 기억하지 않음, cert_expired = 고른 인증서 기간이 끝남 */
  login(): Promise<'ready' | 'simple_auth' | 'not_ready' | 'setup' | 'no_password' | 'cert_expired'>;
  /** 발급, 미리 로그인 같은 다른 실행이 돌고 있나. */
  busy(): boolean;
  live(): Promise<boolean>;
  /** 이 PC에 기억해 둔 간편인증 정보. 없으면 null. */
  identity(): Promise<ReportSimpleIdentity | null>;
  /** 승인까지 확인된 간편인증 정보를 이 PC에 기억한다. */
  remember(d: ReportSimpleIdentity): Promise<unknown>;
  log(name: string, data?: Record<string, string | number | boolean>): void;
  progress(p: ReportSyncProgress | null): void;
  now?(): number;
}

export class ReportSync {
  readonly #o: ReportSyncPorts;
  #running: Promise<ReportSyncResult> | null = null;
  #why: ReportSyncWhy | null = null;
  #runId: string | null = null;
  #yield = false;
  #handedOff = '';
  #unlocks = 0;
  #progress: ReportSyncProgress | null = null;
  #base: ReportSyncProgress | null = null;
  #auth: ReportSyncAuth | null = null;
  #approved: ReportSyncAuth | null = null;
  #typed: ReportSimpleIdentity | null = null;

  constructor(o: ReportSyncPorts) {
    this.#o = o;
  }

  get running(): boolean {
    return !!this.#running;
  }

  get runId(): string | null {
    return this.#runId;
  }

  get progress(): ReportSyncProgress | null {
    return this.#progress;
  }

  #report(p: ReportSyncProgress | null): void {
    this.#base = p;
    if (!p) {
      this.#auth = this.#approved = null;
      this.#typed = null;
    }
    this.#emit();
  }

  #turn(auth: ReportSyncAuth | null): void {
    this.#auth = auth;
    this.#emit();
  }

  #emit(): void {
    this.#progress = this.#base ? { ...this.#base, ...(this.#auth ? { auth: this.#auth } : {}) } : null;
    this.#o.progress(this.#progress);
  }

  /** 간편인증 차례에 요청을 보낸다(정보를 채우고 [인증 요청]). 정보를 주지 않으면 기억해 둔 것을 쓴다. 실패하면 코드를 던진다. */
  async simpleRequest(d?: ReportSimpleIdentity): Promise<void> {
    const runId = this.#runId;
    if (!runId || !this.#auth) throw new Error('not_simple_turn');
    const known = d ? null : await this.#o.identity();
    const use = d ?? known;
    if (!use) throw new Error('simple.input');
    await this.#request(runId, use, !!known);
  }

  async #request(runId: string, d: ReportSimpleIdentity, known: boolean): Promise<void> {
    const r = (await this.#o.rpc('run.simpleAuth', { runId, op: 'request', ...d })) as { ok?: boolean; code?: string } | null;
    this.#o.log('main.report_simple_auth', { op: 'request', result: r?.ok ? 'ok' : String(r?.code ?? 'failed').slice(0, 40) });
    if (!r?.ok) throw new Error(String(r?.code ?? 'simple.failed'));
    if (this.#runId !== runId) return;
    this.#approved = null;
    this.#typed = known ? null : d;
    this.#turn({ state: 'sent', provider: d.provider, deadline: (this.#o.now ?? Date.now)() + REPORT_SIMPLE_AUTH_MS, ...(known ? { known } : {}) });
  }

  /** 엔진이 간편인증 차례를 알렸다. 요청을 보낸 뒤 다시 오면 승인을 확인하지 못한 것이다. 기억해 둔 정보가 있으면 묻지 않고 바로 요청을 보낸다. */
  async #simpleTurn(runId: string): Promise<void> {
    if (this.#approved) return this.#turn({ ...this.#approved, state: 'missed' });
    if (this.#auth) return;
    const known = await this.#o.identity().catch(() => null);
    if (this.#runId !== runId || this.#auth) return;
    if (known) {
      const sent = await this.#request(runId, known, true).then(() => true, () => false);
      if (sent || this.#runId !== runId) return;
    }
    this.#turn({ state: 'ask' });
  }

  /** 승인 뒤 받기가 이어졌다. 방금 넣은 정보가 맞았으니 기억한다. */
  #proven(): void {
    const d = this.#typed;
    if (!d || !this.#approved) return;
    this.#typed = null;
    void this.#o.remember(d).catch(() => {});
  }

  /** 휴대폰에서 승인했다. [인증 완료]를 누르고 받기를 잇는다. 승인이 확인되지 않으면 엔진이 다시 간편인증 차례를 알리고, 그때 missed가 된다. */
  async simpleDone(): Promise<void> {
    const runId = this.#runId;
    if (!runId || this.#auth?.state !== 'sent') throw new Error('not_simple_turn');
    const r = (await this.#o.rpc('run.simpleAuth', { runId, op: 'complete' })) as { ok?: boolean; code?: string } | null;
    this.#o.log('main.report_simple_auth', { op: 'complete', result: r?.ok ? 'ok' : String(r?.code ?? 'failed').slice(0, 40) });
    if (this.#runId !== runId) return;
    if (r?.code === 'simple.not_approved') throw new Error(r.code);
    if (!r?.ok) return this.#turn({ ...this.#auth, state: 'missed' });
    this.#approved = this.#auth;
    this.#turn(null);
  }

  /** 스스로 시작한 받기가 비밀번호를 물으면 답할 사람이 없으니 멈춘다. 멈췄으면 true. */
  passwordNeeded(runId: unknown): boolean {
    if (!this.#runId || runId !== this.#runId || this.#why === 'human') return false;
    this.#handOff('sign.password_needed');
    return true;
  }

  #handOff(code: string): void {
    this.#handedOff ||= code;
    void this.#o.rpc('run.stop', { runId: this.#runId }).catch(() => {});
  }

  /** 사람이 홈택스 일을 시작한다. 돌고 있는 받기를 멈추고 끝날 때까지 기다린다. 남은 구간은 다음 받기가 이어 받는다. */
  async stop(): Promise<void> {
    const p = this.#running;
    if (!p) return;
    this.#yield = true;
    const runId = this.#runId;
    if (runId) await this.#o.rpc('run.stop', { runId }).catch(() => {});
    await p;
  }

  /** 화면 잠금이 풀렸다. 앱을 켠 뒤 처음 풀기면 언제나 받고, 그다음부터는 마지막 받기에서 6시간이 지났을 때만 받는다. */
  screenOpened(): Promise<ReportSyncResult> {
    return this.start('unlock', { first: ++this.#unlocks === 1 });
  }

  /** first: 앱을 켠 뒤 처음 풀기. [최신화](human)는 언제나 받는다. consent: 리포트 화면에서 [홈택스 자료 받기]를 눌렀다. */
  async start(why: 'unlock' | 'human', { first = false, consent = false } = {}): Promise<ReportSyncResult> {
    if (why === 'human' && this.#why === 'run') await this.stop();
    return this.#start(why, why === 'human' || first, null, consent);
  }

  settle(read: PlanStep[], login: 'open' | 'cert' | 'human' = 'open'): Promise<ReportSyncResult> {
    return this.#start(login === 'human' ? 'human' : 'run', true, read, false, login === 'cert');
  }

  #start(why: ReportSyncWhy, always: boolean, read: PlanStep[] | null, consent: boolean, signIn = false): Promise<ReportSyncResult> {
    if (this.#running) return Promise.resolve('busy');
    this.#yield = false;
    this.#handedOff = '';
    this.#why = why;
    const p = this.#run(why, always, read, consent, signIn).finally(() => {
      if (this.#running === p) {
        this.#running = null;
        this.#runId = null;
        this.#why = null;
      }
    });
    this.#running = p;
    return p;
  }

  async #run(why: ReportSyncWhy, always: boolean, read: PlanStep[] | null, consent: boolean, signIn: boolean): Promise<ReportSyncResult> {
    const o = this.#o;
    const t0 = (o.now ?? Date.now)();
    const out = (result: ReportSyncResult, extra: Record<string, string | number> = {}) => {
      o.log('main.report_sync', { why, result, ms: (o.now ?? Date.now)() - t0, ...extra });
      return result;
    };
    let plan: { due?: boolean; steps?: PlanStep[] };
    try {
      await o.ready();
      if (o.busy()) return out('busy');
      const login = await o.login();
      if (login === 'not_ready') return out('failed', { code: 'not_ready' });
      if (why === 'run') {
        if (login === 'setup') return out(login);
        if (!(await o.live()) && !(signIn && login === 'ready')) return out('not_live');
      } else {
        if (login === 'setup' || login === 'no_password' || login === 'cert_expired') return out(login);
        if (login === 'simple_auth' && why !== 'human') return out('simple_auth');
      }
      const profileId = await o.profileId();
      if (!profileId) return out('failed', { code: 'no_profile' });
      plan = read ? { due: true, steps: read } : ((await o.rpc('db.query.bank.hometaxPlan', { profileId, firstUnlock: always, trigger: why, consent })) as typeof plan);
    } catch (e) {
      return out('failed', { code: String((e as Error)?.message ?? 'error').slice(0, 60) });
    }
    if (!plan?.due || !Array.isArray(plan.steps) || plan.steps.length === 0) return out('not_due');
    if (o.busy()) return out('busy');
    if (this.#yield) return out('yielded');
    const runId = `report-${(o.now ?? Date.now)().toString(36)}`;
    const steps = plan.steps;
    const kinds = [...new Set(steps.map((x) => x.kind))];
    const failedAt = new Set<number>();
    const at = (done: number): ReportSyncProgress => ({
      done, total: steps.length, next: steps[done] ?? null,
      kinds: kinds.map((kind) => ({
        kind,
        done: steps.slice(0, done).filter((x) => x.kind === kind).length,
        total: steps.filter((x) => x.kind === kind).length,
        failed: [...failedAt].filter((n) => steps[n]?.kind === kind).length,
      })),
    });
    let off = () => {};
    let cap: ReturnType<typeof setTimeout> | undefined;
    try {
      // unlock 실행은 금고가 풀기 뒤 120초 안, 풀기 한 번에 한 번만 연다(unlock_expired면 이번 풀기로는 받지 않는다)
      await o.control('run.begin', why === 'unlock' ? { runId, trigger: 'unlock', playbook: REPORT_PLAYBOOK } : { runId, trigger: 'local' });
      let capped = false;
      const ended = new Promise<{ status?: string; code?: string }>((resolve) => {
        cap = setTimeout(() => {
          capped = true;
          void o.rpc('run.stop', { runId }).catch(() => {});
        }, REPORT_RUN_CAP_MS);
        cap.unref?.();
        off = o.onRun((e) => {
          if (e.runId !== undefined && e.runId !== runId) return;
          if (e.type === 'handoff' && why === 'human' && e.code === SIMPLE_AUTH_TURN && !this.#handedOff) return void this.#simpleTurn(runId);
          if (e.type === 'handoff' && !this.#handedOff) return this.#handOff(e.code || 'handoff');
          if (e.type === 'progress' && typeof e.done === 'number') {
            if (e.ok === false) failedAt.add(e.done - 1);
            this.#proven();
            return this.#report(at(e.done));
          }
          if (e.type !== 'end') return;
          if (e.status === 'success' || e.status === 'completed_with_issues') this.#proven();
          clearTimeout(cap);
          resolve(capped ? { status: 'stopped', code: 'report.timeout' } : e);
        });
      });
      this.#runId = runId;
      this.#report(at(0));
      await o.rpc('run.startReport', { runId, plan: plan.steps, trigger: read ? 'run' : why });
      if (this.#yield) void o.rpc('run.stop', { runId }).catch(() => {});
      const e = await ended;
      if (this.#handedOff) return out(HANDOFF_RESULT[this.#handedOff] ?? 'failed', { steps: plan.steps.length, code: this.#handedOff.slice(0, 60) });
      return out(this.#yield ? 'yielded' : e.status === 'success' || e.status === 'completed_with_issues' ? 'done' : e.status === 'stopped' ? 'stopped' : 'failed', { steps: plan.steps.length, ...(e.code ? { code: e.code.slice(0, 60) } : {}) });
    } catch (e) {
      return out('failed', { code: String((e as Error)?.message ?? 'error').slice(0, 60) });
    } finally {
      off();
      clearTimeout(cap);
      this.#report(null);
      await o.control('run.end', { runId }).catch(() => {});
    }
  }
}
