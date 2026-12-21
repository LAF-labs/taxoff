import { WEB_BANKS, type WebBank } from '@sax/chat-core';
import type { BankStart } from './agent-chat.ts';

const BANK_HOSTS: Readonly<Record<WebBank, RegExp>> = {
  우리은행: /(^|\.)wooribank\.com$/,
  국민은행: /(^|\.)kbstar\.com$/,
  신한은행: /(^|\.)shinhan\.com$/,
  하나은행: /(^|\.)hanabank\.com$/,
  기업은행: /(^|\.)ibk\.co\.kr$/,
  농협은행: /(^|\.)nonghyup\.com$/,
};

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
};

export function bankOfTabs(urls: string[]): WebBank | null {
  for (const url of urls) {
    const host = hostOf(url);
    const bank = host ? WEB_BANKS.find((b) => BANK_HOSTS[b].test(host)) : undefined;
    if (bank) return bank;
  }
  return null;
}

export interface BankChatAccount {
  id: string;
  bank: string;
  linkProvider?: string | null;
  canRefresh?: boolean;
}

const short = (b: string) => b.replace(/은행$/, '');

export interface BankChatDeps {
  tabs(): string[];
  accounts(): Promise<BankChatAccount[]>;
  supported(bank: WebBank): Promise<boolean>;
  refresh(accountId: string): Promise<void>;
}

export async function bankStart(d: BankChatDeps, said: WebBank | null): Promise<BankStart> {
  const bank = said ?? bankOfTabs(d.tabs());
  if (bank) {
    const acct = (await d.accounts()).find((a) => a.linkProvider === 'bank_web' && a.canRefresh && short(a.bank) === short(bank));
    if (acct) {
      await d.refresh(acct.id);
      return { bank, state: 'fetching', accountId: acct.id };
    }
  }
  const ok = await Promise.all(WEB_BANKS.map((b) => d.supported(b)));
  const banks = WEB_BANKS.filter((_, i) => ok[i]);
  if (bank && !banks.includes(bank)) return { bank, state: 'unsupported' };
  return { bank, state: 'connect', banks };
}
