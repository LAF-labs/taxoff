import { WEB_BANKS, type WebBank } from '@sax/chat-core';
import type { BankStart } from './agent-chat.ts';
import { bankOfTabs } from './web-sites.ts';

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
