import { fetchPosting } from './fetchPosting.js';
import { HttpError, RateLimitError } from './http.js';
import { jobsToDescribe, markClosed, saveDescribeError, saveDescription } from './db.js';

const DELAY_MS = 400;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Stage 2: fetches and stores the description of jobs that lack one. A 404/410 means the posting is gone, so the job is closed;
// any other failure is recorded and the job is retried on the next run. A 429 skips only that site for the rest of the run.
export async function describeJobs({ db, all, limit, fetchImpl = fetch, sleep = wait, now = () => new Date() }) {
  const jobs = jobsToDescribe(db, { all, limit });
  const outcome = { described: 0, closed: 0, failed: [], chars: 0, stoppedEarly: false, remaining: 0 };
  // A site that says "too many requests" is left alone for the rest of the run; the other sites still get their turn.
  const limited = new Set();
  for (const job of jobs) {
    const host = new URL(job.url).host;
    if (limited.has(host)) {
      outcome.remaining++;
      continue;
    }
    try {
      const posting = await fetchPosting(job.url, fetchImpl);
      saveDescription(db, job.url, posting, now());
      outcome.described++;
      outcome.chars += posting.text.length;
    } catch (e) {
      if (e instanceof HttpError && (e.status === 404 || e.status === 410)) {
        markClosed(db, job.url, now());
        outcome.closed++;
      } else {
        saveDescribeError(db, job.url, e.message, now());
        outcome.failed.push({ url: job.url, title: job.title, error: e.message });
        if (e instanceof RateLimitError || (e instanceof HttpError && e.status === 429)) {
          outcome.stoppedEarly = true;
          limited.add(host);
        }
      }
    }
    await sleep(DELAY_MS);
  }
  return outcome;
}

export function formatDescribe({ described, closed, failed, chars, stoppedEarly, remaining }) {
  const lines = [`Described ${described} jobs (${chars.toLocaleString()} characters of cleaned text), ${closed} found closed, ${failed.length} failed.`];
  for (const f of failed.slice(0, 5)) lines.push(`  FAILED ${f.title}: ${f.error}\n         ${f.url}`);
  if (failed.length > 5) lines.push(`  ...and ${failed.length - 5} more failures (stored on each job as describe_error).`);
  if (stoppedEarly) lines.push(`Stopped early after a rate limit; ${remaining} jobs were not tried. Run again later.`);
  return lines.join('\n');
}
