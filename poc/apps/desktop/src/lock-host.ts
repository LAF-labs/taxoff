/**
 * PC 잠금 화면 뒤의 main 쪽(ADR-061 결정 5, ADR-080 결정 2, 3, 5). 금고의 lock.* 메서드를 부르고 렌더러에 화면 상태를 준다.
 * 열쇠와 비밀은 여기를 지나지 않는다. PIN은 금고 창에서만 오간다.
 */

export type LockStep = 'start' | 'pin' | 'blocked' | 'pass' | 'repin';

/** 렌더러 잠금 화면이 그리는 값. 기기 번호와 오류 코드는 없다. */
export interface LockView {
  locked: boolean;
  step: LockStep;
  /** 이 PC 생체인식으로 열 수 있으면 그 이름. */
  local: 'Touch ID' | 'Windows Hello' | null;
  /** 이 PC에 PIN이 있다. */
  pin: boolean;
  /** PIN을 더 틀릴 수 있는 횟수(틀린 뒤에만 0이 아니다). */
  pinLeft: number;
  /** PIN을 만들 때: 첫 6자리인지 한 번 더인지, 두 번이 달랐는지. */
  pinStage: 'first' | 'again';
  mismatch: boolean;
  busy: boolean;
  wrong: 'offline' | 'failed' | null;
}

export interface LockSettingsView {
  local: { name: 'Touch ID' | 'Windows Hello'; on: boolean } | null;
}

interface VaultLockState {
  exists: boolean;
  open: boolean;
  scope: 'screen' | 'remote' | null;
  local: boolean;
  localOff: boolean;
  localAvailable: boolean;
  pin: boolean;
  pinLeft: number;
  pass: boolean;
  pc: string | null;
  guarded: boolean;
}

export interface UnlockCloud {
  deviceId: string;
  putPassShare(sp: string): Promise<void>;
  releasePass(x: { session: string; Tx: string }): Promise<{ enc: string; ct: string }>;
}

export interface LockHostPorts {
  control: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  cloud: () => UnlockCloud | null;
  platform: NodeJS.Platform;
  /** 렌더러에 새 상태를 보낸다. */
  push: (view: LockView) => void;
  /** PIN 금고 창을 띄운다(화면의 PIN 칸 자리에). null이면 닫는다. */
  pinWindow: (w: { mode: 'pin_enter' | 'pin_create'; reqId: string } | null) => void;
  /** PIN을 새로 만들었다(가입이나 PASS로 연 뒤). */
  pinSet?: () => void;
  log: (name: string, data?: Record<string, string | number | boolean>) => void;
  /** 사람이 화면까지 금고를 열었다(앱을 켜고 처음 본 열린 상태 포함). 월 리포트 자동 받기가 듣는다. */
  screenOpened?: () => void;
  /** 메인 창이 보이나. 창이 숨어 있을 때는 Touch ID 창을 띄우지 않고 창이 보일 때 묻는다. 없으면 언제나 보인다고 본다. */
  visible?: () => boolean;
  now?: () => number;
}

export const PASS_SHARE_RETRY_MS = 30 * 60_000;

type ControlResult = { ok?: boolean; reason?: string };

const errorText = (e: unknown): string => String((e as Error | null)?.message ?? e).replace(/[^\w .:-]/g, '').slice(0, 80);

export class LockHost {
  readonly #o: LockHostPorts;
  #s: VaultLockState | null = null;
  #step: LockStep = 'start';
  #busy = false;
  #wrong: LockView['wrong'] = null;
  #asked = false;
  #wantId: string | null = null;
  #idDone = false;
  #passRetryAt = 0;
  #passJob: Promise<unknown> = Promise.resolve();
  #pin: { reqId: string; mode: 'pin_enter' | 'pin_create' } | null = null;
  #pinLeft = 0;
  #pinStage: LockView['pinStage'] = 'first';
  #mismatch = false;
  #repin = false;

  constructor(o: LockHostPorts) {
    this.#o = o;
  }

  #now(): number {
    return (this.#o.now ?? Date.now)();
  }

  get locked(): boolean {
    const s = this.#s;
    return this.#repin || (!!s && s.guarded && !(s.open && s.scope === 'screen'));
  }

  /** 이 PC 잠금 열쇠에 PIN이 아직 없다(가입에서 만든다). */
  get needsPin(): boolean {
    return !!this.#s && !this.#s.pin;
  }

  get localAvailable(): boolean {
    return !!this.#s?.localAvailable;
  }

  /** 잠금 사본이 묶인 기기 번호와 지금 잠겨 있는지. */
  async binding(): Promise<{ pc: string | null; locked: boolean }> {
    await this.refresh();
    return { pc: this.#s?.pc ?? null, locked: this.locked };
  }

  /** 금고가 열려 있다(화면이든 폰이 맡긴 일이든). */
  get open(): boolean {
    return !!this.#s?.open;
  }

  #localName(): LockView['local'] {
    const s = this.#s;
    if (!s?.local || !s.localAvailable) return null;
    return this.#o.platform === 'win32' ? 'Windows Hello' : 'Touch ID';
  }

  #boundTo(cloud: UnlockCloud | null): cloud is UnlockCloud {
    return !!cloud && this.#s?.pc === cloud.deviceId;
  }

  view(): LockView {
    const s = this.#s;
    const blocked = !!s?.pin && s.pinLeft === 0;
    return {
      locked: this.locked,
      step: blocked && (this.#step === 'start' || this.#step === 'pin') ? 'blocked' : this.#step,
      local: this.#localName(),
      pin: !!s?.pin,
      pinLeft: this.#pinLeft,
      pinStage: this.#pinStage,
      mismatch: this.#mismatch,
      busy: this.#busy,
      wrong: this.#wrong,
    };
  }

  settingsView(): LockSettingsView {
    const s = this.#s;
    return { local: s?.localAvailable || s?.local ? { name: this.#o.platform === 'win32' ? 'Windows Hello' : 'Touch ID', on: !!s?.local } : null };
  }

  #push(): void {
    this.#o.push(this.view());
  }

  async refresh(): Promise<LockView> {
    const was = this.locked;
    const wasScreen = !!this.#s?.open && this.#s.scope === 'screen';
    this.#s = (await this.#o.control('lock.state')) as VaultLockState;
    if (!wasScreen && this.#s?.open && this.#s.scope === 'screen') this.#o.screenOpened?.();
    if (!this.locked) {
      this.#step = 'start';
      this.#asked = false;
      this.#wrong = null;
    } else if (!was) this.#step = 'start';
    this.#push();
    this.#ensurePass();
    return this.view();
  }

  /** 잠금 화면이 보일 때 한 번: 생체인식이 되면 바로 묻는다. 취소하면 단추로 다시 연다. */
  async greet(): Promise<void> {
    if (!this.locked || this.#step !== 'start' || this.#asked || this.#busy || this.#o.visible?.() === false) return;
    this.#asked = true;
    if (this.#localName()) await this.openLocal();
  }

  /** 메인 창이 숨었다. 다음에 창이 보이면 다시 묻는다. */
  hidden(): void {
    if (!this.#busy) this.#asked = false;
  }

  async onVaultState(): Promise<void> {
    await this.refresh();
    if (this.#wantId && this.#s?.open) await this.identity(this.#wantId);
  }

  /** 이 PC를 계정에 연결했다. 금고가 사본을 이 기기 번호와 계정에 묶는다. 잠겨 있으면 열린 뒤에 한다. */
  async identity(deviceId: string): Promise<void> {
    if (this.#wantId === deviceId && this.#idDone) return;
    this.#wantId = deviceId;
    const r = (await this.#o.control('lock.identity', { deviceId }).catch(() => null)) as { result?: string } | null;
    if (r?.result === 'needs_open') return;
    this.#idDone = !!r?.result;
    this.#o.log('main.lock_identity', { result: r?.result ?? 'error' });
    if (r?.result === 'set' || r?.result === 'replaced') this.#passRetryAt = 0;
    await this.refresh();
  }

  #ensurePass(): void {
    const s = this.#s;
    const cloud = this.#o.cloud();
    if (!this.#idDone || !s?.open || s.scope !== 'screen' || s.pass || !s.pin || !this.#boundTo(cloud)) return;
    const now = this.#now();
    if (now < this.#passRetryAt) return;
    this.#passRetryAt = now + PASS_SHARE_RETRY_MS;
    void this.#sharePass(cloud).then((ok) => (ok ? this.refresh() : null), () => this.#o.log('main.lock_pass', { step: 'share', result: 'error' }));
  }

  /** PIN을 잊었을 때 쓸 PASS 사본을 맡긴다: 금고가 만든 조각을 서버가 받았다고 답한 뒤에만 사본을 바꾼다. */
  #sharePass(cloud: UnlockCloud, sp?: string): Promise<boolean> {
    const job = async (): Promise<boolean> => {
      const share = sp ?? ((await this.#o.control('lock.passShare')) as { ok: boolean; sp?: string }).sp;
      if (!share) return false;
      try {
        await cloud.putPassShare(share);
      } catch (e) {
        this.#o.log('main.lock_pass', { step: sp ? 'reshare' : 'share', result: (e as { code?: string }).code ?? 'error' });
        return false;
      }
      const r = (await this.#o.control('lock.passCommit')) as ControlResult;
      this.#o.log('main.lock_pass', { step: sp ? 'reshare' : 'share', result: r.ok ? 'ok' : 'no_copy' });
      return !!r.ok;
    };
    const p = this.#passJob.then(job, job);
    this.#passJob = p.catch(() => null);
    return p;
  }

  async #run<T>(fn: () => Promise<T>): Promise<T | null> {
    if (this.#busy) return null;
    this.#busy = true;
    this.#push();
    try {
      return await fn();
    } catch (e) {
      this.#o.log('main.lock_failed', { step: this.#step, error: errorText(e) });
      this.#wrong = 'failed';
      return null;
    } finally {
      this.#busy = false;
      await this.refresh().catch(() => this.#push());
    }
  }

  async openLocal(): Promise<boolean> {
    const r = await this.#run(() => this.#o.control('lock.openLocal', { reason: '잠금을 풀어요' }) as Promise<ControlResult>);
    this.#o.log('main.lock_open', { via: 'local', result: r?.ok ? 'ok' : (r?.reason ?? 'busy') });
    return !!r?.ok;
  }

  async lockNow(): Promise<void> {
    await this.#o.control('lock.now');
    await this.refresh();
  }

  setStep(step: 'start' | 'pass'): void {
    if (!this.locked || this.#repin) return;
    this.#closePin();
    this.#step = step;
    this.#wrong = null;
    this.#push();
  }

  /* PIN(금고 창) */

  #closePin(): void {
    if (!this.#pin) return;
    this.#pin = null;
    this.#o.pinWindow(null);
  }

  async #armPin(mode: 'enter' | 'create'): Promise<boolean> {
    const r = (await this.#o.control('lock.pinArm', { mode })) as { ok: boolean; reqId?: string; reason?: string };
    if (!r.ok || !r.reqId) {
      this.#o.log('main.lock_pin', { step: 'arm', result: r.reason ?? 'error' });
      return false;
    }
    this.#pin = { reqId: r.reqId, mode: mode === 'enter' ? 'pin_enter' : 'pin_create' };
    this.#pinStage = 'first';
    this.#o.pinWindow(this.#pin);
    return true;
  }

  /** 잠금 화면 [PIN으로 열기]. */
  async openPin(): Promise<void> {
    if (!this.locked || this.#repin || !this.#s?.pin) return;
    this.#step = 'pin';
    this.#wrong = null;
    this.#pinLeft = 0;
    this.#push();
    await this.#armPin('enter');
  }

  /** PIN을 만든다(가입, PASS로 연 뒤). 금고가 화면까지 열려 있어야 한다. [처음부터]도 이것으로 새로 연다. */
  async createPin(): Promise<boolean> {
    this.#mismatch = false;
    const ok = await this.#armPin('create');
    this.#push();
    return ok;
  }

  /** PIN 칸이 화면에서 사라졌다. */
  pinGone(): void {
    this.#closePin();
  }

  /** 금고 창의 진행(lock.pin): 틀린 횟수, 만들 때 두 번째 칸, 만들기 끝. */
  async onPinEvent(d: { reqId?: unknown; left?: unknown; stage?: unknown; mismatch?: unknown; set?: unknown }): Promise<void> {
    if (!this.#pin || d.reqId !== this.#pin.reqId) return;
    if (typeof d.left === 'number') this.#pinLeft = d.left;
    if (d.stage === 'again' || d.stage === 'first') this.#pinStage = d.stage;
    this.#mismatch = d.mismatch === true;
    if (d.set === true) {
      this.#pin = null;
      this.#o.pinWindow(null);
      this.#o.log('main.lock_pin', { step: this.#repin ? 'repin' : 'set', result: 'ok' });
      this.#repin = false;
      this.#step = 'start';
      this.#passRetryAt = 0;
      this.#o.pinSet?.();
      await this.refresh();
      return;
    }
    this.#push();
  }

  /** PIN을 잊었을 때(ADR-080 결정 5): 방금 PASS로 받은 세션으로 서버가 이 PC 조각을 봉인해 주고, 금고가 연다. 열리면 새 PIN을 만든다. */
  async openByPass(session: string): Promise<boolean> {
    const cloud = this.#o.cloud();
    if (!this.#boundTo(cloud) || !this.locked) return false;
    const r = await this.#run(async () => {
      const { tx } = (await this.#o.control('lock.passBegin')) as { tx: string };
      let sealed: { enc: string; ct: string };
      try {
        sealed = await cloud.releasePass({ session, Tx: tx });
      } catch (e) {
        this.#o.log('main.lock_pass', { step: 'release', result: (e as { code?: string }).code ?? 'error' });
        this.#wrong = 'offline';
        return false;
      }
      const o = (await this.#o.control('lock.passOpen', sealed)) as { ok: boolean; reason?: string; nextShare?: string | null };
      this.#o.log('main.lock_pass', { step: 'open', result: o.ok ? 'ok' : (o.reason ?? 'error') });
      if (!o.ok) {
        this.#wrong = 'failed';
        return false;
      }
      this.#repin = true;
      this.#step = 'repin';
      if (o.nextShare) await this.#sharePass(cloud, o.nextShare);
      return true;
    });
    if (r) await this.createPin();
    return !!r;
  }

  /* 설정 > 잠금 */

  async setLocal(on: boolean): Promise<boolean> {
    const r = (await this.#o.control('lock.setLocal', { on })) as ControlResult;
    await this.refresh();
    return !!r.ok;
  }
}
