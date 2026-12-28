import { BIZ_FIELD_KEYS, type BizFields, type BizFindResult } from './onboarding.ts';

export const BIZ_FIND_CAP_MS = 5 * 60_000;

type RunEvent = { type?: string; runId?: string; status?: string; code?: string; biz?: unknown };

export interface BizFindPorts {
  rpc(method: string, params: Record<string, unknown>): Promise<unknown>;
  control(method: string, params: Record<string, unknown>): Promise<unknown>;
  onRun(cb: (e: RunEvent) => void): () => void;
  busy(): boolean;
  log(name: string, data: Record<string, string | number>): void;
}

function bizOf(x: unknown): BizFields | null {
  const r = x as Record<string, unknown> | null;
  if (!r || typeof r !== 'object' || typeof r.bizNo !== 'string' || !/^[0-9]{10}$/.test(r.bizNo)) return null;
  return Object.fromEntries(BIZ_FIELD_KEYS.map((k) => [k, typeof r[k] === 'string' ? r[k] : ''])) as unknown as BizFields;
}

export class BizFind {
  readonly #o: BizFindPorts;
  #runId: string | null = null;
  #stopped = false;

  constructor(o: BizFindPorts) {
    this.#o = o;
  }

  get runId(): string | null {
    return this.#runId;
  }

  async stop(): Promise<void> {
    const runId = this.#runId;
    if (!runId) return;
    this.#stopped = true;
    await this.#o.rpc('run.stop', { runId }).catch(() => {});
  }

  async run(certName: string): Promise<BizFindResult> {
    const o = this.#o;
    const t0 = Date.now();
    const out = (r: BizFindResult): BizFindResult => {
      o.log('main.biz_find', { result: r.result, ms: Date.now() - t0, ...(r.result !== 'found' && r.code ? { why: r.code.slice(0, 60) } : {}) });
      return r;
    };
    if (this.#runId || o.busy()) return out({ result: 'failed', code: 'busy' });
    const runId = `find-${t0.toString(36)}`;
    this.#runId = runId;
    this.#stopped = false;
    let off = () => {};
    let cap: ReturnType<typeof setTimeout> | undefined;
    let handedOff = '';
    let found: BizFields | null = null;
    try {
      await o.control('run.begin', { runId, trigger: 'local' });
      let capped = false;
      const ended = new Promise<RunEvent>((resolve) => {
        cap = setTimeout(() => {
          capped = true;
          void o.rpc('run.stop', { runId }).catch(() => {});
        }, BIZ_FIND_CAP_MS);
        cap.unref?.();
        off = o.onRun((e) => {
          if (e.runId !== undefined && e.runId !== runId) return;
          if (e.type === 'found') found = bizOf(e.biz);
          else if (e.type === 'handoff' && !handedOff) {
            handedOff = e.code || 'handoff';
            void o.rpc('run.stop', { runId }).catch(() => {});
          } else if (e.type === 'end') resolve(capped ? { status: 'stopped', code: 'find.timeout' } : e);
        });
      });
      if (this.#stopped) return out({ result: 'stopped' });
      await o.rpc('run.startFind', { runId, certName });
      const e = await ended;
      if (this.#stopped) return out({ result: 'stopped' });
      if (handedOff === 'sign.password_wrong') return out({ result: 'password', code: handedOff });
      if (handedOff) return out({ result: 'failed', code: handedOff });
      if (e.status !== 'success' && e.status !== 'completed_with_issues') return out({ result: 'failed', code: e.code ?? e.status ?? 'failed' });
      return out(found ? { result: 'found', biz: found } : { result: 'none' });
    } catch (e) {
      return out({ result: this.#stopped ? 'stopped' : 'failed', code: String((e as Error)?.message ?? 'error') });
    } finally {
      off();
      clearTimeout(cap);
      this.#runId = null;
      await o.control('run.end', { runId }).catch(() => {});
    }
  }
}
