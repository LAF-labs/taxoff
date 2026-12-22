import type { RunView } from './shell-model.ts';

export const CHECK_TRIES = 3;
export const CHECK_MS = 10 * 60_000;
export const LAST_CHECK_MS = 3 * 60_000;
const WAIT_MS = [3_000, 60_000, 5 * 60_000];
const BUSY_MS = 5_000;
const TIMER_MAX_MS = 60_000;
const VERIFY_STEP = 6;

export interface IssueCheckState {
  tries: number;
  until: number;
  last?: true;
  over?: true;
}

export const issueUnsure = (r: RunView): boolean => r.inDoubt === true && r.status === 'attention' && r.endedAt !== undefined && !r.cert && !r.rehearsal;

const checkingSince = (r: RunView, now: number): number => (r.steps[VERIFY_STEP]?.state === 'attention' ? (r.stepAt ?? now) : now);

interface IssueCheckPorts {
  runs(): RunView[];
  set(id: string, check: IssueCheckState): void;
  busy(): boolean;
  look(human: boolean): Promise<string>;
  now?(): number;
  later?(fn: () => void, ms: number): () => void;
}

const timer = (fn: () => void, ms: number): (() => void) => {
  const t = setTimeout(fn, ms);
  t.unref?.();
  return () => clearTimeout(t);
};

export class IssueCheck {
  readonly #o: IssueCheckPorts;
  readonly #next = new Map<string, number>();
  readonly #asked = new Map<string, { done(result: string): void; human: boolean }>();
  #looking = false;
  #cancel = () => {};

  constructor(o: IssueCheckPorts) {
    this.#o = o;
  }

  tick(): boolean {
    this.#cancel();
    const now = this.#now();
    const unsure = new Set(this.#unsure().map((r) => r.id));
    for (const id of this.#asked.keys()) if (!unsure.has(id)) this.#answer(id, 'read');
    for (const r of this.#unsure()) {
      const c = r.check;
      if (!c) this.#put(r.id, { tries: 0, until: Math.max(checkingSince(r, now) + CHECK_MS, now + LAST_CHECK_MS) }, now + WAIT_MS[0]!);
      else if (!c.over && (now >= c.until || (c.tries >= CHECK_TRIES && !this.#looking))) this.#finish(r.id, c);
    }
    const open = this.#unsure().filter((r) => !r.check!.over);
    if (!open.length) return false;
    const due = open.filter((r) => now >= (this.#next.get(r.id) ?? now));
    let at = Math.min(...open.map((r) => r.check!.until));
    if (!this.#looking) {
      if (due.length && !this.#o.busy()) {
        void this.#look(due);
      } else at = Math.min(at, due.length ? now + BUSY_MS : Math.min(...open.map((r) => this.#next.get(r.id) ?? now)));
    }
    this.#cancel();
    this.#cancel = (this.#o.later ?? timer)(() => this.tick(), Math.max(0, Math.min(TIMER_MAX_MS, at - now)));
    return true;
  }

  back(wait = WAIT_MS[0]!): void {
    const now = this.#now();
    for (const r of this.#unsure()) {
      const c = r.check;
      if (!c || c.last || c.tries >= CHECK_TRIES) continue;
      this.#next.set(r.id, now + wait);
      if (now >= c.until) this.#o.set(r.id, { tries: CHECK_TRIES - 1, until: now + LAST_CHECK_MS, last: true });
    }
    this.tick();
  }

  again(id: string, human = true): Promise<string> {
    const r = this.#unsure().find((x) => x.id === id);
    if (!r) return Promise.reject(new Error('not_in_doubt'));
    this.#answer(id, 'busy');
    return new Promise((resolve) => {
      this.#asked.set(id, { done: resolve, human });
      const now = this.#now();
      this.#put(id, { tries: CHECK_TRIES - 1, until: now + CHECK_MS, last: true }, now);
      this.tick();
    });
  }

  #now(): number {
    return (this.#o.now ?? Date.now)();
  }

  #unsure(): RunView[] {
    return this.#o.runs().filter(issueUnsure);
  }

  #put(id: string, check: IssueCheckState, next: number): void {
    this.#next.set(id, next);
    this.#o.set(id, check);
  }

  #finish(id: string, c: IssueCheckState): void {
    this.#next.delete(id);
    this.#o.set(id, { ...c, over: true });
    this.#answer(id, 'over');
  }

  #answer(id: string, result: string): void {
    this.#asked.get(id)?.done(result);
    this.#asked.delete(id);
  }

  async #look(due: RunView[]): Promise<void> {
    this.#looking = true;
    const mine = new Map(due.map((r) => [r.id, { ...r.check!, tries: r.check!.tries + 1 }]));
    for (const [id, c] of mine) this.#o.set(id, c);
    const result = await this.#o.look(due.some((r) => this.#asked.get(r.id)?.human)).catch(() => 'failed');
    this.#looking = false;
    const now = this.#now();
    for (const r of this.#unsure()) {
      const c = mine.get(r.id);
      if (!c || r.check !== c) continue;
      if (result === 'busy') this.#put(r.id, { ...c, tries: c.tries - 1 }, now + BUSY_MS);
      else {
        this.#next.set(r.id, now + Math.min(WAIT_MS[c.tries] ?? 0, Math.max(0, c.until - now) / 2));
        this.#answer(r.id, result);
      }
    }
    this.tick();
  }
}
