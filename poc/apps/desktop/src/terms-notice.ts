import fs from 'node:fs';

export const TERMS_FROM = '2027-02-04';
export const TERMS_VERSION = `terms-${TERMS_FROM}`;

/** 바뀐 약관을 알릴 시행일. 이 PC에서 한 번만 답하고 답했으면 적어 둔다. 새 약관에 이미 동의하고 시작한 사람에게는 알리지 않는다. */
export function termsNotice(file: string, today: string, agreed: string | null): string | null {
  if (today >= TERMS_FROM || agreed === TERMS_VERSION) return null;
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === TERMS_FROM) return null;
  fs.writeFileSync(file, TERMS_FROM);
  return TERMS_FROM;
}
