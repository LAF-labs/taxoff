import type { CmdRunBody } from './envelope.ts';

/** 폰에서 바꾼 사장님 설정(prefs.v1). PC가 주인이고, 바꾼 값은 phone.copy의 vatDefault로 돌아온다. */
export const VAT_DEFAULT_PLAYBOOK = 'prefs.vat_default';

export type VatDefault = 'separate' | 'included';

export function vatDefaultCmd(cmdId: string, vat: VatDefault): CmdRunBody {
  return { cmdId, playbookId: VAT_DEFAULT_PLAYBOOK, inputs: { vat } };
}

/** PC가 받은 inputs를 읽는다. 키가 vat 하나가 아니거나 값이 맞지 않으면 null. */
export function parseVatDefault(inputs: unknown): VatDefault | null {
  if (typeof inputs !== 'object' || inputs === null || Array.isArray(inputs)) return null;
  const o = inputs as Record<string, unknown>;
  if (Object.keys(o).length !== 1) return null;
  return o.vat === 'separate' || o.vat === 'included' ? o.vat : null;
}
