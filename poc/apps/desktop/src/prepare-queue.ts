import { sameInvoice } from './shell-model.ts';
import { QUEUED_NOTE, REPLACED_NOTE, REPLACING_NOTE, SAME_NOTE, type ShellRuns } from './shell-runs.ts';

type QueueRuns = Pick<ShellRuns, 'get' | 'list' | 'activeRun' | 'anyActive' | 'replaceable' | 'startable' | 'say' | 'unsay' | 'markStarting' | 'stop' | 'on'>;

export interface PrepareQueue {
  prepareNow(id: string): Promise<unknown>;
  queueIfBusy(id: string): boolean;
  stopReplaced(id: string, by: string): void;
}

export function prepareQueue(runs: QueueRuns, log: (name: string, data: Record<string, string>) => void, prepareOnce: (id: string) => Promise<unknown>): PrepareQueue {
  const nextUp: string[] = [];
  let replacer: string | null = null;
  const sameAs = new Set<string>();
  const replacing = new Set<string>();
  const correctedBy = new Map<string, string>();
  const preparing = new Map<string, Promise<unknown>>();

  const leave = (id: string): void => {
    const at = nextUp.indexOf(id);
    if (at >= 0) nextUp.splice(at, 1);
    if (replacer === id) replacer = null;
    runs.unsay(id, QUEUED_NOTE);
    runs.unsay(id, REPLACING_NOTE);
  };
  const startNext = (): void => {
    if (runs.anyActive() || preparing.size) return;
    const id = nextUp[0];
    if (id === undefined) {
      const same = [...sameAs];
      sameAs.clear();
      for (const x of same) runs.unsay(x, SAME_NOTE);
      return;
    }
    if (runs.get(id)?.status !== 'draft') {
      leave(id);
      runs.markStarting(id, false);
      return startNext();
    }
    prepareNow(id).catch((e: Error) => {
      if (e.message !== 'busy' || runs.get(id)?.status !== 'draft') return log('main.prepare_next_failed', { code: e.message.slice(0, 60) });
      log('main.prepare_next_held', {});
      nextUp.unshift(id);
      runs.markStarting(id, true);
      runs.say(id, QUEUED_NOTE);
      whenFree();
    });
  };
  const whenFree = (): void => {
    if ((!nextUp.length && !sameAs.size) || runs.anyActive() || preparing.size) return;
    setImmediate(startNext);
  };
  runs.on('update', whenFree);

  const prepareNow = (id: string): Promise<unknown> => {
    const going = preparing.get(id);
    if (going) return going;
    leave(id);
    for (const [old, by] of correctedBy) if (by === id) correctedBy.delete(old);
    const p = prepareOnce(id).finally(() => {
      preparing.delete(id);
      runs.markStarting(id, false);
      whenFree();
    });
    preparing.set(id, p);
    return p;
  };
  const stopReplaced = (id: string, by: string): void => {
    correctedBy.set(id, by);
    if (replacing.has(id)) return;
    replacing.add(id);
    runs.stop(id).then(
      () => {
        const prev = runs.get(id);
        if (prev) prev.replaced = true;
        runs.say(id, REPLACED_NOTE);
      },
      (e: Error) => log('main.prepare_replace_failed', { code: e.message.slice(0, 60) }),
    ).finally(() => replacing.delete(id));
  };
  const queueIfBusy = (id: string): boolean => {
    const d = runs.get(id);
    if (!d || preparing.has(id)) return false;
    const active = runs.activeRun();
    const ahead = runs.list().filter((x) => x.id !== id && (x.id === active?.id || x.settling === true || preparing.has(x.id) || (x.status === 'draft' && nextUp.includes(x.id))));
    if (!ahead.length) return false;
    runs.startable(id);
    const corrects = active && correctedBy.get(active.id) === id && runs.replaceable(active.id) ? active : null;
    if (ahead.some((x) => x.id !== corrects?.id && sameInvoice(x, d))) {
      log('main.prepare_same', {});
      sameAs.add(id);
      runs.say(id, SAME_NOTE);
      return true;
    }
    if (corrects) {
      log('main.prepare_replace', {});
      stopReplaced(corrects.id, id);
      if (replacer && replacer !== id) {
        const old = replacer;
        leave(old);
        runs.markStarting(old, false);
      }
      leave(id);
      nextUp.unshift(id);
      replacer = id;
      runs.markStarting(id, true);
      runs.say(id, REPLACING_NOTE);
    } else {
      log('main.prepare_queued', {});
      if (!nextUp.includes(id)) nextUp.push(id);
      runs.markStarting(id, true);
      runs.say(id, QUEUED_NOTE);
    }
    whenFree();
    return true;
  };
  return { prepareNow, queueIfBusy, stopReplaced };
}
