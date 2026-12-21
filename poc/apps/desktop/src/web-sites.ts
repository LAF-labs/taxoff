import type { BoardTabs, OpenSite, TabSite } from '@sax/chat-core';

export const SEARCH_URL = 'https://search.naver.com/search.naver?query=';
export const SITE_URL: Record<TabSite, string> = { hometax: 'https://hometax.go.kr/', gov24: 'https://www.gov.kr/', wetax: 'https://www.wetax.go.kr/' };
export const siteUrl = (site: OpenSite, query: string): string | null => (site === 'search' ? (query.trim() ? SEARCH_URL + encodeURIComponent(query.trim()) : null) : SITE_URL[site]);

const SITE_HOSTS = (Object.keys(SITE_URL) as TabSite[]).map((site) => ({ site, host: new URL(SITE_URL[site]).hostname.replace(/^www\./, '') }));

export function siteOf(url: string): TabSite | null {
  const host = URL.canParse(url) ? new URL(url).hostname : '';
  return SITE_HOSTS.find((s) => host === s.host || host.endsWith(`.${s.host}`))?.site ?? null;
}

export function boardTabs(tabs: ReadonlyArray<{ id: string; url: string }>, active: string): BoardTabs {
  const front = siteOf(tabs.find((t) => t.id === active)?.url ?? '');
  const behind = tabs.filter((t) => t.id !== active).map((t) => siteOf(t.url));
  return { front, behind: [...new Set(behind)].filter((s): s is TabSite => s !== null && s !== front) };
}
