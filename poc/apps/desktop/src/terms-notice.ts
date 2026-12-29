import fs from 'node:fs';

export const TERMS_FROM = '2027-01-12';
export const TERMS_VERSION = `terms-${TERMS_FROM}`;

export function termsNotice(file: string, today: string): string | null {
  if (today >= TERMS_FROM || (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === TERMS_FROM)) return null;
  fs.writeFileSync(file, TERMS_FROM);
  return TERMS_FROM;
}
