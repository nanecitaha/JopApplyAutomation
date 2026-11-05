import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadBigTech } from './config.js';
import { loginChrome, openChrome } from './crawlers/browser.js';
import { crawlerNames, findCrawler } from './crawlers/index.js';
import { inspectSearch, runCrawl } from './crawlers/run.js';
import { describeReason } from './crawlers/scroll.js';
import { openDb, recordCrawled } from './db.js';

const USAGE = `Usage:
  node src/cli.js crawl --login "<search URL>"     Open Chrome once to sign in; the session is kept for later runs
  node src/cli.js crawl "<search URL>" [--max-jobs N] [--max-scrolls N] [--json out.json] [--headless]
  node src/cli.js crawl --inspect "<search URL>"   Save a markup summary (data/inspect.json) for writing a site's selectors`;

// Entry point for the "crawl" command: picks the site's crawler from the URL and runs it in the dedicated Chrome profile.
export async function crawlCommand({ url, values, config }) {
  if (!url) return console.log(USAGE);
  const crawler = findCrawler(url);
  if (!crawler) throw new Error(`No crawler for ${new URL(url).hostname} yet. Supported: ${crawlerNames().join(', ')}.`);

  if (values.login) return login(url, config);

  const session = await openChrome({ profileDir: config.crawl.profileDir, headless: Boolean(values.headless) });
  try {
    if (values.inspect) return await inspect({ url, crawler, context: session.context, config });
    await crawl({ url, crawler, context: session.context, values, config });
  } finally {
    await session.close();
  }
}

async function login(url, config) {
  console.log(`A normal Chrome window is opening. Sign in there (any method, including Google), open the search page to confirm it loads, then QUIT that Chrome (Cmd+Q while its window is active; closing the window alone leaves Chrome running).\nThe session is kept in ${config.crawl.profileDir}`);
  await loginChrome({ profileDir: config.crawl.profileDir, url });
  console.log('Window closed. Next: node src/cli.js crawl --inspect "<search URL>"');
}

async function inspect({ url, crawler, context, config }) {
  const report = await inspectSearch({ url, crawler, context });
  const path = join(dirname(config.dbPath), 'inspect.json');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Saved ${path}\n  ${report.before.anchorCount} links, ${report.before.jobLike.length} job-like links sampled; ${report.afterOneScroll.anchorCount} links after one scroll.`);
}

async function crawl({ url, crawler, context, values, config }) {
  const options = {
    ...config.crawl,
    ...(values['max-jobs'] && { maxJobs: Number(values['max-jobs']) }),
    ...(values['max-scrolls'] && { maxScrolls: Number(values['max-scrolls']) }),
  };
  console.log(`Crawl run at ${new Date().toLocaleString()}\n${crawler.name}: ${url}`);
  const { jobs, reason, scrolls } = await runCrawl({ url, crawler, context, options });
  console.log(`Found ${jobs.length} jobs in ${scrolls} scrolls (${describeReason(reason)}).`);
  for (const job of jobs.slice(0, 3)) console.log(`  e.g. ${job.title} | ${job.company ?? '?'} | ${job.location ?? '?'} | ${job.workMode ?? '?'} | ${job.postedAt?.slice(0, 10) ?? '?'}\n       from: ${job.raw ?? job.url}`);

  const db = await openDb(config.dbPath);
  const result = recordCrawled(db, jobs, { bigTech: loadBigTech(config) });
  console.log(`${result.added} new, ${result.existing} already known.`);
  if (!jobs.length) console.log('No jobs matched. If the page loaded, its markup may differ from what this crawler expects: run with --inspect.');

  if (values.json) {
    writeFileSync(resolve(values.json), `${JSON.stringify(jobs, null, 2)}\n`);
    console.log(`Wrote ${values.json}`);
  }
}
