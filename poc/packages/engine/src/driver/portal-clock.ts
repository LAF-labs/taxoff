import type { BrowserContext, Response } from 'playwright-core';
import type { Clock } from '../core/page.ts';
import { hostAllowed } from '../core/validate.ts';

/**
 * 포털 서버의 시각. 실행 창들이 받는 포털 응답의 Date 머리글에서 안다(PC 시계는 틀릴 수 있다).
 * 브라우저가 보관하던 응답은 지난 시각을 주므로 가장 앞선 것을 쓴다.
 */
export class PortalClock {
  private readonly clock: Clock;
  private readonly off: () => void;
  private aheadMs: number | null = null;

  constructor(ctx: BrowserContext, domains: readonly string[], clock: Clock) {
    this.clock = clock;
    const onResponse = (r: Response) => {
      if (!hostAllowed(URL.parse(r.url())?.hostname ?? '', domains)) return;
      const ahead = Date.parse(r.headers()['date'] ?? '') - clock.now();
      if (ahead > (this.aheadMs ?? -Infinity)) this.aheadMs = ahead;
    };
    ctx.on('response', onResponse);
    this.off = () => ctx.off('response', onResponse);
  }

  /** 지금의 포털 시각(epoch ms). 포털이 아직 알려 주지 않았으면 null이다. */
  now(): number | null {
    return this.aheadMs === null ? null : this.clock.now() + this.aheadMs;
  }

  dispose(): void {
    this.off();
  }
}
