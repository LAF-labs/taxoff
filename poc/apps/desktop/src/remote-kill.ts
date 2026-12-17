import { PROTOCOL_VERSION } from '@sax/remote';

/** 서명 정책 remote.disabledFeatures로 끌 수 있는 폰 기능(D08 §9.8, policy.schema). */
export type RemoteFeature = 'queue' | 'remote_irreversible' | 'secret_relay' | 'captcha_relay' | 'file_offer' | 'query' | 'pairing';

export interface RemoteKill {
  minProtocol: number;
  off: ReadonlySet<string>;
}

/** 엔진 db.query.registry.remote 답. 모양이 틀리면 던진다(모르는 값으로 기능을 켜 두지 않는다). */
export function parseRemoteKill(v: unknown): RemoteKill {
  const x = v as { minProtocolVersion?: unknown; disabledFeatures?: unknown } | null;
  const min = x?.minProtocolVersion;
  const off = x?.disabledFeatures;
  if (!Number.isSafeInteger(min) || (min as number) < 0 || !Array.isArray(off) || !off.every((f) => typeof f === 'string')) throw Object.assign(new Error('remote.policy_unreadable'), { code: 'remote.policy_unreadable' });
  return { minProtocol: min as number, off: new Set(off as string[]) };
}

const same = (a: RemoteKill | null, b: RemoteKill): boolean => !!a && a.minProtocol === b.minProtocol && a.off.size === b.off.size && [...b.off].every((f) => a.off.has(f));

/**
 * 엔진이 검증해 저장한 정책의 remote 킬스위치. main은 폰과 연결·수신하기 전에 이것을 읽는다(D08 §9.8).
 * 한 번도 읽지 못했으면 모든 폰 기능이 꺼진 것으로 본다. 다시 읽다 실패하면 마지막으로 읽은 값을 그대로 쓴다.
 * 이 PC의 프로토콜이 정책 하한보다 낮으면 폰 기능 전부가 꺼진다.
 */
export class RemoteKillSwitch {
  #now: RemoteKill | null = null;
  #inflight: Promise<RemoteKill> | null = null;
  #read: () => Promise<unknown>;
  #onChange: (k: RemoteKill) => void;

  constructor(read: () => Promise<unknown>, onChange: (k: RemoteKill) => void = () => {}) {
    this.#read = read;
    this.#onChange = onChange;
  }

  current(): RemoteKill | null {
    return this.#now;
  }

  ready(): Promise<RemoteKill> {
    return this.#now ? Promise.resolve(this.#now) : this.refresh();
  }

  refresh(): Promise<RemoteKill> {
    return (this.#inflight ??= this.#read()
      .then(parseRemoteKill)
      .then((k) => {
        const changed = !same(this.#now, k);
        this.#now = k;
        if (changed) this.#onChange(k);
        return k;
      })
      .finally(() => (this.#inflight = null)));
  }

  /** 폰과 세션을 열어도 되는 상대 프로토콜 하한. 이 PC가 하한보다 낮으면 null. */
  minProtocol(): number | null {
    const k = this.#now;
    return k && k.minProtocol <= PROTOCOL_VERSION ? Math.max(k.minProtocol, PROTOCOL_VERSION) : null;
  }

  allows(f: RemoteFeature): boolean {
    return this.minProtocol() !== null && !this.#now!.off.has(f);
  }
}
