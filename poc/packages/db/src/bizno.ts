export function normalizeBizNo(input: string): string {
  return input.replace(/\D/g, '');
}

export function isValidBizNo(input: string): boolean {
  const d = normalizeBizNo(input);
  if (!/^\d{10}$/.test(d)) return false;
  const w = [1, 3, 7, 1, 3, 7, 1, 3, 5];
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(d[i]) * w[i]!;
  sum += Math.floor((Number(d[8]) * 5) / 10);
  return (10 - (sum % 10)) % 10 === Number(d[9]);
}

export function formatBizNo(input: string): string {
  const d = normalizeBizNo(input);
  return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}` : d;
}

/** 테스트용 합성 사업자번호(체크섬 유효, D13 §2). */
export function syntheticBizNo(seed: number): string {
  const base = String(100000000 + ((seed * 7919) % 899999999)).slice(0, 9);
  for (let c = 0; c <= 9; c++) if (isValidBizNo(base + c)) return base + c;
  throw new Error('unreachable');
}

export { bizNoKind } from '@sax/chat-core';

/** 국세청 사업자 상태 조회의 과세 유형. 일반, 간이, 간이(세금계산서 발급사업자), 면세 */
export type TaxKind = 'general' | 'simple' | 'simple_invoice' | 'exempt';

/** 국세청 tax_type_cd. 과세특례자(03), 비영리·고유번호 단체(05, 06)는 null(모름)로 둔다 */
export function taxKindOfNtsCode(code: string): TaxKind | null {
  return ({ '01': 'general', '02': 'simple', '04': 'exempt', '07': 'simple_invoice' } as const)[code as '01'] ?? null;
}

/** 세금계산서를 낼 수 없는 과세 유형(부가가치세법 32조, 36조의2) */
export const noTaxInvoice = (k: TaxKind | null): k is 'simple' | 'exempt' => k === 'simple' || k === 'exempt';
