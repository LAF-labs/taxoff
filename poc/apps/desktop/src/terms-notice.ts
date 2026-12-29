export const TERMS_FROM = '2027-01-12';
export const TERMS_VERSION = `terms-${TERMS_FROM}`;

export const termsNotice = (today: string): string | null => (today < TERMS_FROM ? TERMS_FROM : null);
