import type { HumanPort } from '../run/controller.ts';
import type { SelectorDict } from '../core/types.ts';
import { VaultSecretPort, type SecretVault } from './secret.ts';

export type SecretOutcome = 'done' | 'ttl' | { code: string };

/** 사람이 홈택스 인증서 창에서 직접 넣는다(B3 사람 대기로 기다린다). */
export const CERT_WAITING = 'human.cert_waiting';
/** 로그인 [확인] 뒤 인증서 창에 틀린 비밀번호가 아닌 안내(만료·폐지·잠김 등)가 떠서 이 인증서로는 더 못 간다. */
export const CERT_LOGIN_BLOCKED = 'login.cert_blocked';
/** 홈택스 인증서 선택창(DreamSecurity MagicLine4, 2026-11-11 실화면): 다른 출처 iframe. 떠 있으면 금고 창으로 채울 수 없다. */
export const CERT_FRAME_CSS = 'iframe#dscert[src*="/ML4Web/"]';
/** 인증서 창(ML4Web) 경고 창의 [확인](실화면 정적 사본 ML4Web_Main·Popup과 가짜가 같은 id). 틀린 비밀번호 안내를 닫는다. */
export const CERT_ALERT_OK_CSS = '#btn_alert_confirm';
/** 인증서 창(ML4Web) 경고 창의 안내 글(ML4Web_Main·Child·Mgmt 사본의 id). 보이는 동안만 그 안내다(닫힌 창도 DOM에 남는다). */
export const CERT_ALERT_MSG_CSS = '#alert_msg, #outside_alert_msg, #mgmt_alert_msg';

/** main에 알리는 금고 비밀 창 차례(값 없음, "홈택스 창의 칸에 직접 입력" 안내). 사람 직접 입력은 이 이벤트가 아니라 B3 handoff로 보인다. */
export type SecretTurnEvent =
  | { state: 'open'; stepId: string; ttlMs: number; wrong?: number }
  | { state: 'closed'; stepId: string; why: 'done' | 'ttl' | 'aborted' | 'password_wrong' | 'retry_limit' };

export interface CertSecretInput {
  vault: SecretVault;
  targetId(): string;
  dict: SelectorDict;
  strings: Readonly<Record<string, string>>;
  page: {
    alertText(): Promise<string>;
    certFrame(): Promise<boolean>;
    dismissAlert(): Promise<void>;
  };
  journal(type: string, payload?: Record<string, string | number | boolean>): void;
  event?(e: SecretTurnEvent): void;
  signal?: AbortSignal;
  scope?: string;
  setTimer?: (fn: () => void, ms: number) => () => void;
  sleep?: (ms: number) => Promise<void>;
  settleMs?: number;
}

/** 이 실행에서 틀린 비밀번호를 이만큼 보면 창을 더 열지 않는다(인증서 비밀번호 오류 누적 잠김을 피한다). */
export const MAX_WRONG = 3;
const WRONG_DEFAULT = /(인증서\s*)?(비밀번호|암호)가\s*(틀렸|틀립|일치하지\s*않|올바르지\s*않|맞지\s*않)/;
const STRING_KEY = 'cert.passwordWrong';
/**
 * 비밀번호를 넣은 직후(확인 단추를 누르기 전)에 틀림 안내를 살피는 시간. 안내는 확인을 누른 뒤에야 뜨고, 그때는 afterLoginConfirm·afterSignConfirm이
 * 제 시간만큼 다시 살핀다. 여기서 3초를 다 쓰면 로그인과 서명마다 그만큼 늦어진다.
 */
const AFTER_TYPING_MS = 500;
/** 로그인 [확인] 뒤 인증서 창(ML4Web)이 닫히거나(맞음, 홈택스가 #dscertContainer를 숨긴다) 창 안에 틀림 안내가 뜨기를 기다리는 시간. */
const LOGIN_SETTLE_MS = 10_000;
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class CertSecretPort implements Pick<HumanPort, 'secret' | 'afterLoginConfirm' | 'afterSignConfirm'> {
  private readonly i: CertSecretInput;
  private readonly vaultPort: VaultSecretPort;
  private wrong = 0;
  private signRetried = false;
  private alert = '';

  constructor(i: CertSecretInput) {
    this.i = i;
    this.vaultPort = new VaultSecretPort({
      vault: i.vault, targetId: i.targetId, dict: i.dict, journal: i.journal,
      announce: (x) => i.event?.({ state: 'open', stepId: x.stepId, ttlMs: x.ttlMs, ...(this.wrong ? { wrong: this.wrong } : {}) }),
      ...(i.setTimer ? { setTimer: i.setTimer } : {}),
    });
  }

  targetKey(target?: string): string | null {
    if (target) return target;
    const ks = Object.keys(this.i.dict.entries).filter((k) => this.i.dict.entries[k]!.secretKind === 'cert_password');
    return ks.length === 1 ? ks[0]! : null;
  }

  async secret(r: { runId: string; stepId: string; target?: string; prompt?: string; ttlMs: number }): Promise<SecretOutcome> {
    if (this.wrong >= MAX_WRONG) {
      this.i.journal('human.secret_retry_limit', { stepId: r.stepId, wrong: this.wrong });
      return { code: 'sign.password_retry_limit' };
    }
    const manual = (reason: string): SecretOutcome => {
      this.i.journal('human.secret_manual', { stepId: r.stepId, reason });
      return { code: CERT_WAITING };
    };
    const key = this.targetKey(r.target);
    if (!key) return manual('no_field');
    if (this.i.dict.entries[key]?.frame === 'main' && (await this.i.page.certFrame().catch(() => false))) return manual('cert_frame');
    if (await this.wrongShown()) {
      await this.i.page.dismissAlert().catch(() => {});
      if (await this.wrongShown()) return manual('alert_open');
    }
    const out = await this.vaultPort.open({ ...r, target: key, ...(this.i.signal ? { signal: this.i.signal } : {}) });
    if (typeof out !== 'string') return manual(out.refused);
    if (out !== 'done') {
      this.i.event?.({ state: 'closed', stepId: r.stepId, why: out });
      return 'ttl';
    }
    if (await this.passwordWrong(AFTER_TYPING_MS)) {
      await this.markWrong(r.runId, r.stepId);
      return { code: this.wrong >= MAX_WRONG ? 'sign.password_retry_limit' : 'sign.password_wrong' };
    }
    this.i.event?.({ state: 'closed', stepId: r.stepId, why: 'done' });
    return 'done';
  }

  async afterLoginConfirm(r: { runId: string; stepId: string }): Promise<'ok' | 'wrong' | { code: string }> {
    const seen = await this.loginOutcome();
    if (seen === 'wrong') {
      await this.markWrong(r.runId, r.stepId);
      return 'wrong';
    }
    if (seen === 'blocked') {
      this.i.journal('human.secret_login_blocked', { stepId: r.stepId, alert: this.alert.slice(0, 80) });
      await this.i.page.dismissAlert().catch(() => {});
      return { code: CERT_LOGIN_BLOCKED };
    }
    if (seen === 'open') {
      this.i.journal('human.secret_login_unconfirmed', { stepId: r.stepId });
      return 'ok';
    }
    this.i.journal('human.secret_login_confirmed', { stepId: r.stepId });
    await this.i.vault.rpc('typist.authOk', { runId: r.runId, kind: 'cert_password', scope: this.i.scope ?? 'business' }).catch(() => {});
    return 'ok';
  }

  async afterSignConfirm(r: { runId: string; stepId: string; done?: () => boolean }): Promise<'ok' | 'wrong'> {
    if (await this.passwordWrong(undefined, async () => r.done?.() === true || (await this.i.page.certFrame().catch(() => true)) === false)) {
      await this.markWrong(r.runId, r.stepId);
      return 'wrong';
    }
    if (this.signRetried) {
      this.signRetried = false;
      await this.i.vault.rpc('typist.authOk', { runId: r.runId, kind: 'cert_password', scope: this.i.scope ?? 'business' }).catch(() => {});
      this.i.journal('human.secret_sign_confirmed', { stepId: r.stepId });
    }
    return 'ok';
  }

  private async markWrong(runId: string, stepId: string): Promise<void> {
    this.signRetried = true;
    const forgotten = await this.i.vault.rpc('typist.authFailed', { runId, kind: 'cert_password', scope: this.i.scope ?? 'business' }).then(() => true, () => false);
    this.wrong = forgotten ? this.wrong + 1 : MAX_WRONG;
    if (!forgotten) this.i.journal('human.secret_forget_failed', { stepId });
    this.i.journal('human.secret_password_wrong', { stepId, wrong: this.wrong, alert: this.alert.slice(0, 80) });
    this.i.event?.({ state: 'closed', stepId, why: this.wrong >= MAX_WRONG ? 'retry_limit' : 'password_wrong' });
    await this.i.page.dismissAlert().catch(() => {});
  }

  private async loginOutcome(): Promise<'wrong' | 'blocked' | 'closed' | 'open'> {
    const until = Date.now() + (this.i.settleMs ?? LOGIN_SETTLE_MS);
    const sleep = this.i.sleep ?? defaultSleep;
    do {
      const text = await this.alertShown();
      if (text) {
        this.alert = text;
        return this.isWrong(text) ? 'wrong' : 'blocked';
      }
      if ((await this.i.page.certFrame().catch(() => true)) === false) return 'closed';
      if (this.i.signal?.aborted) return 'open';
      await sleep(250);
    } while (Date.now() < until);
    return 'open';
  }

  private async passwordWrong(settleMs = this.i.settleMs ?? 3_000, settled?: () => Promise<boolean>): Promise<boolean> {
    const until = Date.now() + settleMs;
    const sleep = this.i.sleep ?? defaultSleep;
    do {
      if (await this.wrongShown()) return true;
      if (this.i.signal?.aborted || (await settled?.())) return false;
      await sleep(250);
    } while (Date.now() < until);
    return false;
  }

  private async wrongShown(): Promise<boolean> {
    const text = await this.alertShown();
    if (!this.isWrong(text)) return false;
    this.alert = text;
    return true;
  }

  private async alertShown(): Promise<string> {
    return (await this.i.page.alertText().catch(() => '')).normalize('NFKC').replace(/\s+/g, ' ').trim();
  }

  private isWrong(text: string): boolean {
    let re = WRONG_DEFAULT;
    const p = this.i.strings[STRING_KEY];
    if (p) {
      try {
        re = new RegExp(p);
      } catch {
        // 패턴이 틀리면 내장 모양(로더 V-01이 먼저 거른다)
      }
    }
    return re.test(text);
  }
}
