import { greenhouseMy } from './greenhouseMy.js';
import { hiringcafe } from './hiringcafe.js';
import { linkedin } from './linkedin.js';

// One crawler per site, chosen by the search URL's host. To support a new site, add its crawler here.
const CRAWLERS = [greenhouseMy, linkedin, hiringcafe];

export function findCrawler(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Not a valid URL: ${url}`);
  }
  return CRAWLERS.find((crawler) => crawler.match(parsed)) ?? null;
}

export const crawlerNames = () => CRAWLERS.map((crawler) => crawler.name);
