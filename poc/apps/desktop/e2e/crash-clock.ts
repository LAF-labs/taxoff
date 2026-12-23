import { readFileSync } from 'node:fs';

const file = process.env.CRASH_CLOCK;
if (file) {
  const Real = Date;
  const real = Real.now.bind(Real);
  let readAt = -Infinity;
  let ahead = 0;
  const now = () => {
    if (performance.now() - readAt > 100) {
      readAt = performance.now();
      ahead = Number(readFileSync(file, 'utf8'));
    }
    return real() + ahead;
  };
  globalThis.Date = new Proxy(Real, {
    construct: (t, a, n) => Reflect.construct(t, a.length ? a : [now()], n) as object,
    get: (t, k) => (k === 'now' ? now : (Reflect.get(t, k) as unknown)),
  });
}
