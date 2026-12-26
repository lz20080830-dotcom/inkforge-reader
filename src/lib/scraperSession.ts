import type { CatalogResult, ScrapeLogEntry } from '../types';

export interface ScraperDraftSession {
  url: string;
  ruleId: string;
  catalog: CatalogResult | null;
  startChap: number;
  endChap: number;
  logs: ScrapeLogEntry[];
}

const DEFAULT_SAMPLE_URL = 'https://www.sdbwx.net/wx_360/';

let session: ScraperDraftSession = {
  url: DEFAULT_SAMPLE_URL,
  ruleId: 'auto',
  catalog: null,
  startChap: 1,
  endChap: 1,
  logs: [],
};

export function getScraperSession(): ScraperDraftSession {
  return session;
}

export function patchScraperSession(patch: Partial<ScraperDraftSession>): void {
  session = { ...session, ...patch };
}
