import { WEB_BANKS, type BoardTabs, type OpenSite, type TabSite, type WebBank } from '@sax/chat-core';

export const SEARCH_URL = 'https://search.naver.com/search.naver?query=';
export const SITE_URL: Record<TabSite, string> = { hometax: 'https://hometax.go.kr/', gov24: 'https://www.gov.kr/', wetax: 'https://www.wetax.go.kr/' };
export const siteUrl = (site: OpenSite, query: string): string | null => (site === 'search' ? (query.trim() ? SEARCH_URL + encodeURIComponent(query.trim()) : null) : SITE_URL[site]);

const SITE_HOSTS = (Object.keys(SITE_URL) as TabSite[]).map((site) => ({ site, host: new URL(SITE_URL[site]).hostname.replace(/^www\./, '') }));
const BANK_HOSTS: Readonly<Record<WebBank, string>> = { 우리은행: 'wooribank.com', 국민은행: 'kbstar.com', 신한은행: 'shinhan.com', 하나은행: 'hanabank.com', 기업은행: 'ibk.co.kr', 농협은행: 'nonghyup.com' };

const onHost = (url: string, site: string): boolean => {
  const host = URL.canParse(url) ? new URL(url).hostname : '';
  return host === site || host.endsWith(`.${site}`);
};

export function siteOf(url: string): TabSite | null {
  return SITE_HOSTS.find((s) => onHost(url, s.host))?.site ?? null;
}

export function bankOfTabs(urls: string[]): WebBank | null {
  for (const url of urls) {
    const bank = WEB_BANKS.find((b) => onHost(url, BANK_HOSTS[b]));
    if (bank) return bank;
  }
  return null;
}

export function boardTabs(tabs: ReadonlyArray<{ id: string; url: string }>, active: string): BoardTabs {
  const front = siteOf(tabs.find((t) => t.id === active)?.url ?? '');
  const behind = tabs.filter((t) => t.id !== active).map((t) => siteOf(t.url));
  return { front, behind: [...new Set(behind)].filter((s): s is TabSite => s !== null && s !== front) };
}
