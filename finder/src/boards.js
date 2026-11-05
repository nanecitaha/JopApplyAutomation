import { classifyUrl } from './shared/ats.js';
import { canonicalUrl } from './shared/capture.js';

// A "board" is one company's job list on an ATS, e.g. jobs.ashbyhq.com/supabase. Only ATSs with a public list API are supported.
export const SUPPORTED = ['greenhouse', 'lever', 'ashby'];

export function boardOf(href) {
  let url;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const slug = url.pathname.split('/').filter(Boolean)[0];
  if (!slug) return null;
  if (/^(job-boards|boards)\.greenhouse\.io$/.test(host) && slug !== 'embed') return { ats: 'greenhouse', region: '', slug };
  if (host === 'jobs.lever.co') return { ats: 'lever', region: '', slug };
  if (host === 'jobs.eu.lever.co') return { ats: 'lever', region: 'eu', slug };
  if (host === 'jobs.ashbyhq.com') return { ats: 'ashby', region: '', slug };
  return null;
}

const PLATFORM_NAMES = {
  greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby', workable: 'Workable', recruitee: 'Recruitee', smartrecruiters: 'SmartRecruiters',
  icims: 'iCIMS', workday: 'Workday', bamboohr: 'BambooHR', jobvite: 'Jobvite', taleo: 'Taleo', successfactors: 'SuccessFactors', oracle: 'Oracle',
  paylocity: 'Paylocity', breezy: 'Breezy', teamtailor: 'Teamtailor', rippling: 'Rippling', dayforce: 'Dayforce', adp: 'ADP', ultipro: 'UKG',
  linkedin: 'LinkedIn', indeed: 'Indeed',
};

// The platform as it is shown on a job record; the lowercase key (greenhouse) stays internal.
export const platformName = (ats) => PLATFORM_NAMES[ats] ?? (ats ? ats[0].toUpperCase() + ats.slice(1) : 'Unknown');

// The posting's own id: Greenhouse .../jobs/<id>, otherwise the last path segment (Lever and Ashby .../<board>/<id>).
export function postingIdOf(href) {
  try {
    const { pathname } = new URL(href);
    return /\/jobs\/(\d+)/.exec(pathname)?.[1] ?? pathname.split('/').filter(Boolean).at(-1) ?? null;
  } catch {
    return null;
  }
}

export const boardId = (board) => (board.region ? `${board.region}:${board.slug}` : board.slug);
export const boardLabel = (board) => `${board.ats}/${boardId(board)}`;

// Splits captured URLs into boards we can poll and a count of links on ATSs we can't (yet).
export function boardsFromUrls(urls) {
  const boards = new Map();
  const unsupported = {};
  for (const href of urls) {
    const board = boardOf(href);
    if (board) {
      boards.set(boardLabel(board), board);
      continue;
    }
    const ats = classifyUrl(canonicalUrl(href))?.ats ?? 'other';
    unsupported[ats] = (unsupported[ats] ?? 0) + 1;
  }
  return { boards: [...boards.values()], unsupported };
}
