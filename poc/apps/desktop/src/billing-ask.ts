import fs from 'node:fs';
import type { BillingView } from './remote-ports.ts';

/** 지금 [계속 쓰기]를 물을지(ADR-109). 무료가 끝나는 날마다 한 번, 끝난 뒤 한 번. 스스로 해지한 사람에게는 묻지 않는다. 물었으면 적어 둔다. */
export function billingAsk(file: string, v: BillingView): { until: number | null } | null {
  if (v.entitlement.ask !== true || v.entitlement.state === 'paid' || v.subscription?.status === 'canceled') return null;
  const until = v.entitlement.until;
  const asked = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (asked === String(until)) return null;
  fs.writeFileSync(file, String(until));
  return { until };
}
