import { sameDetail, sameInvoice, type RunView } from './shell-model.ts';
import { QUEUED_NOTE, REPLACED_NOTE, REPLACING_NOTE, SAME_NOTE, type ShellRuns } from './shell-runs.ts';

type QueueRuns = Pick<ShellRuns, 'get' | 'list' | 'activeRun' | 'anyActive' | 'replaceable' | 'startable' | 'say' | 'unsay' | 'markStarting' | 'stop' | 'on'>;

export interface PrepareQueue {
  prepareNow(id: string): Promise<unknown>;
  queueIfBusy(id: string): boolean;
  stopReplaced(id: string): void;
}

export function prepareQueue(runs: QueueRuns, log: (name: string, data: Record<string, string>) => void, prepareOnce: (id: string) => Promise<unknown>): PrepareQueue {
  const nextUp: string[] = [];
  let replacer: string | null = null;
  const sameAs = new Set<string>();
  const replacing = new Set<string>();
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

  // 준비가 시작을 기다리는 동안(미리 로그인·지난 발급 확인) 같은 건의 [준비]를 다시 눌러도 횟수를 쓰지 않고 그 준비를 이어 준다(대표 지적 2026-11-24).
  const prepareNow = (id: string): Promise<unknown> => {
    const going = preparing.get(id);
    if (going) return going;
    leave(id);
    const p = prepareOnce(id).finally(() => {
      preparing.delete(id);
      runs.markStarting(id, false);
      whenFree();
    });
    preparing.set(id, p);
    return p;
  };
  const stopReplaced = (id: string): void => {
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
    const waits = (x: RunView) => x.status === 'draft' && nextUp.includes(x.id);
    if (ahead.some((x) => sameInvoice(x, d) && (sameDetail(x, d) || !(runs.replaceable(x.id) || waits(x))))) {
      log('main.prepare_same', {});
      sameAs.add(id);
      runs.say(id, SAME_NOTE);
      return true;
    }
    const older = d.cert ? undefined : ahead.find((x) => waits(x) && !x.cert && x.counterparty.id === d.counterparty.id);
    if (active && runs.replaceable(active.id) && active.counterparty.id === d.counterparty.id) {
      log('main.prepare_replace', {});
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
      stopReplaced(active.id);
    } else if (older && !nextUp.includes(id)) {
      log('main.prepare_replace', {});
      const at = nextUp.indexOf(older.id);
      leave(older.id);
      runs.markStarting(older.id, false);
      nextUp.splice(at, 0, id);
      runs.markStarting(id, true);
      runs.say(id, QUEUED_NOTE);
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
