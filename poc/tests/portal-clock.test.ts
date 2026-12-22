import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { it } from 'node:test';
import { PortalClock } from '../packages/engine/src/driver/portal-clock.ts';

it('포털 시각은 포털 응답의 Date 머리글로 안다. 다른 곳의 응답과 보관하던 응답은 따르지 않는다', () => {
  const ctx = new EventEmitter();
  let pc = 1_000_000;
  const c = new PortalClock(ctx as never, ['hometax.go.kr', '*.hometax.go.kr'], { now: () => pc, sleep: async () => {} });
  const got = (url: string, at: number | null) => ctx.emit('response', { url: () => url, headers: (): Record<string, string> => (at === null ? {} : { date: new Date(at).toUTCString() }) });
  got('https://cdn.example.com/a.js', 9_000_000);
  got('about:blank', 9_000_000);
  got('https://hometax.go.kr/', null);
  assert.equal(c.now(), null);
  got('https://hometax.go.kr/', 1_720_000);
  assert.equal(c.now(), 1_720_000);
  pc += 5_000;
  got('https://teht.hometax.go.kr/a.png', 1_000_000);
  assert.equal(c.now(), 1_725_000);
  c.dispose();
  got('https://hometax.go.kr/', 9_000_000);
  assert.equal(c.now(), 1_725_000);
});
