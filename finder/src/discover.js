import { listJobs } from './adapters.js';
import { boardLabel, boardsFromUrls } from './boards.js';
import { resolveCompanyNames } from './companyNames.js';
import { addBoards, listBoards, queryJobs, recordPoll, recordPollFailure } from './db.js';
import { RateLimitError } from './http.js';
import { admins } from './shared/scoped.js';

const DELAY_MS = 400;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function importBoards(db, urls, now = new Date()) {
  const { boards, unsupported } = boardsFromUrls(urls);
  return { found: boards.length, added: addBoards(db, boards, now), unsupported };
}

// Polls every registered board once and logs every job it lists: the board APIs have no search, so nothing is filtered here.
// One bad board never stops the run; a 429 does, to stay polite. Afterwards each unnamed company's real name is looked up once.
export async function discover({ db, bigTech, only, fetchImpl = fetch, sleep = wait, now = () => new Date() }) {
  const boards = listBoards(db).filter((b) => !only || boardLabel(b) === only);
  const results = [];
  let stoppedEarly = false;
  for (const board of boards) {
    try {
      const jobs = await listJobs(board, fetchImpl);
      // The VPS polls for admins only; everyone else's Smart Filler reads the boards they follow (extCrawl.js).
      results.push({ board: boardLabel(board), ...recordPoll(db, board, jobs, { now: now(), bigTech, people: admins(db) }) });
    } catch (e) {
      recordPollFailure(db, board, e.message, now());
      results.push({ board: boardLabel(board), error: e.message });
      if (e instanceof RateLimitError) {
        stoppedEarly = true;
        break;
      }
    }
    await sleep(DELAY_MS);
  }
  const names = stoppedEarly ? null : await resolveCompanyNames({ db, bigTech, fetchImpl, sleep, now });
  return { results, stoppedEarly, skipped: boards.length - results.length, names };
}

export function formatDiscovery({ results, stoppedEarly, skipped, names }) {
  const lines = results.map((r) => (r.error ? `${r.board.padEnd(34)} FAILED: ${r.error}` : `${r.board.padEnd(34)} ${String(r.total).padStart(4)} jobs   +${r.added} new${r.closed ? `   ${r.closed} closed` : ''}`));
  const ok = results.filter((r) => !r.error);
  const sum = (key) => ok.reduce((n, r) => n + r[key], 0);
  lines.push('', `${ok.length}/${results.length} boards polled: ${sum('total')} open jobs, ${sum('added')} new, ${sum('closed')} closed.`);
  if (names?.resolved.length) lines.push(`Company names looked up: ${names.resolved.length}.`);
  if (names?.failed.length) lines.push(`Company name not found for: ${names.failed.join('; ')} (the board name is shown; retried next run).`);
  if (stoppedEarly) lines.push(`Stopped early after a rate limit; ${skipped} boards were not polled. Run again later.`);
  return lines.join('\n');
}

export function formatBoards(boards) {
  const lines = boards.map((b) => `${boardLabel(b).padEnd(34)} ${b.last_status ?? 'never polled'}${b.job_count != null ? `  (${b.job_count} jobs)` : ''}`);
  return lines.length ? lines.join('\n') : 'No boards yet. Run: node src/cli.js boards import <captured-jobs.json>';
}

export function formatJobs(db, filters) {
  const jobs = queryJobs(db, filters);
  if (!jobs.length) return 'No matching jobs.';
  return jobs
    .map((j) => {
      const tags = [j.status !== 'New' && j.status, j.manual_only && 'manualOnly', j.workplace !== 'unknown' && j.workplace, j.region !== 'us' && j.region].filter(Boolean);
      return `${j.title}  |  ${j.company ?? j.board}  |  ${j.location ?? 'n/a'}${tags.length ? `  [${tags.join(', ')}]` : ''}\n  ${j.url}`;
    })
    .join('\n');
}
