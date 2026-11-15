#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadBigTech, loadConfig } from './config.js';
import { crawlCommand } from './crawl.js';
import { listBoards, openDb, setStatus } from './db.js';
import { cliPerson } from './shared/scoped.js';
import { exportRecords, toJsonl } from './export.js';
import { describeJobs, formatDescribe } from './describe.js';
import { discover, formatBoards, formatDiscovery, formatJobs } from './discover.js';
import { fetchPosting } from './fetchPosting.js';
import { scheduleCommand } from './schedule.js';
import { processJob } from './processJob.js';
import { uiCommand } from './ui.js';

const USAGE = `Usage:
  node src/cli.js ui [--port N] [--no-open]    Open the local dashboard (jobs, run buttons, schedule) in your browser
  node src/cli.js crawl "<search URL>" [--max-jobs N] [--max-scrolls N] [--json out.json] [--headless]
                                               Scroll a site's search results and log the jobs (site picked from the URL)
  node src/cli.js crawl --login "<search URL>" | --inspect "<search URL>"   One-time sign-in / save page markup for selectors
  node src/cli.js boards list
  node src/cli.js discover [--board ats/slug]  Pull every open job from the registered boards into the database
  node src/cli.js schedule on [HH:MM] | off | set HH:MM | status | run   Daily discovery (macOS launchd)
  node src/cli.js describe [--all] [--limit N]   Stage 2: fetch descriptions for jobs that lack one (default: your queue)
  node src/cli.js jobs [--new] [--manual] [--status S] [--region us|global|non_us|unknown|all] [--limit N]
                                               List open jobs. --new = your queue (status New, not manualOnly);
                                               --manual = your special-care companies; --status New|ReadyToApply|Applied|Skipped
  node src/cli.js status <job-url> <New|ReadyToApply|Applied|Skipped>   Set a job's status (the crawlers never change it)
  node src/cli.js add <link>[,<link>...]       Add jobs by link (comma separated); each posting is read and the job goes in the queue
  node src/cli.js export [--out file.jsonl]    Write every job as a record (platform, company, title, jdText, status, ...)
  node src/cli.js <job-url> [options]
  node src/cli.js --file posting.txt [--url <job-url>] [options]
  pbpaste | node src/cli.js --stdin [options]

Options:
  --company <name>    Override the company (required if it can't be read from the page)
  --title <title>     Override the job title (same)
  --provider <name>   gemini (default) or ollama; see config.json
  --keywords "<line>" Skip the model and use this comma-separated keyword line
  --out <dir>         Output folder (default: applications/)
  --config <file>     Alternate config.json
  --db <file>         Alternate database file (boards, discover, jobs)
  --force             Rebuild the folder even if this job was already processed
`;

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function runDatabaseCommand(args, values, config) {
  const [command, sub, file] = args;
  // Whose list: --user, or JOB_APPLY_USER (the dashboard sets it for what its buttons start), else the admin.
  const db = cliPerson(await openDb(config.dbPath), values.user ?? process.env.JOB_APPLY_USER);
  if (command === 'boards' && sub === 'list') {
    console.log(formatBoards(listBoards(db)));
  } else if (command === 'add') {
    const { addJobs, formatAdd } = await import('./addJobs.js');
    console.log(formatAdd(await addJobs(db, args.slice(1).join(','), { bigTech: loadBigTech(config) })));
  } else if (command === 'discover') {
    console.log(`Discovery run at ${new Date().toLocaleString()}`);
    const outcome = await discover({ db, bigTech: loadBigTech(config), only: values.board });
    console.log(formatDiscovery(outcome));
  } else if (command === 'describe') {
    console.log(formatDescribe(await describeJobs({ db, all: values.all, limit: Number(values.limit ?? 50) })));
  } else if (command === 'jobs') {
    console.log(formatJobs(db, { queue: values.new, status: values.status, manual: values.manual, region: values.region, limit: Number(values.limit ?? 50) }));
  } else if (command === 'status') {
    if (!sub || !file) throw new Error('Usage: node src/cli.js status <job-url> <New|ReadyToApply|Applied|Skipped>');
    console.log(`${sub}\n  -> ${setStatus(db, sub, file)}`);
  } else if (command === 'export') {
    const records = exportRecords(db);
    const out = resolve(values.out ?? join(dirname(config.dbPath), 'jobs.jsonl'));
    writeFileSync(out, toJsonl(records));
    console.log(`Wrote ${records.length} job records to ${out}`);
  } else {
    console.log(USAGE);
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      file: { type: 'string' },
      stdin: { type: 'boolean' },
      url: { type: 'string' },
      company: { type: 'string' },
      title: { type: 'string' },
      provider: { type: 'string' },
      keywords: { type: 'string' },
      out: { type: 'string' },
      config: { type: 'string' },
      user: { type: 'string' },
      'search-id': { type: 'string' },
      db: { type: 'string' },
      board: { type: 'string' },
      manual: { type: 'boolean' },
      status: { type: 'string' },
      all: { type: 'boolean' },
      new: { type: 'boolean' },
      limit: { type: 'string' },
      region: { type: 'string' },
      login: { type: 'boolean' },
      inspect: { type: 'boolean' },
      headless: { type: 'boolean' },
      json: { type: 'string' },
      'max-jobs': { type: 'string' },
      'max-scrolls': { type: 'string' },
      force: { type: 'boolean' },
      port: { type: 'string' },
      'no-open': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || (!positionals[0] && !values.file && !values.stdin)) {
    console.log(USAGE);
    return;
  }


  const config = loadConfig(values.config && resolve(values.config));
  if (values.out) config.outputDir = resolve(values.out);
  if (values.db) config.dbPath = resolve(values.db);

  if (positionals[0] === 'crawl') {
    await crawlCommand({ url: positionals[1], values, config });
    return;
  }
  if (positionals[0] === 'ui') {
    await uiCommand({ config, values });
    return;
  }
  if (positionals[0] === 'schedule' && positionals[1] === 'run') positionals.splice(0, 2, 'discover');
  if (positionals[0] === 'schedule') {
    console.log(await scheduleCommand(positionals.slice(1), { config }));
    return;
  }

  if (['boards', 'discover', 'jobs', 'describe', 'status', 'export', 'add'].includes(positionals[0])) {
    await runDatabaseCommand(positionals, values, config);
    return;
  }
  try {
    process.loadEnvFile(resolve(config.root, '.env'));
  } catch {
    // No .env file; the provider will say if it needs a key.
  }

  let posting;
  if (positionals[0]) {
    posting = await fetchPosting(positionals[0]);
  } else {
    const text = values.file ? readFileSync(resolve(values.file), 'utf8') : await readStdin();
    posting = { url: values.url ?? null, source: 'pasted', title: null, company: null, location: null, text: text.trim() };
  }

  const result = await processJob({
    config,
    bigTech: loadBigTech(config),
    posting,
    company: values.company,
    title: values.title,
    keywordsOverride: values.keywords,
    providerName: values.provider,
    force: values.force,
  });

  if (result.existing) {
    console.log(`Already processed (job ${result.id}): ${result.existing}\nUse --force to rebuild it.`);
    return;
  }
  const { job, dir } = result;
  console.log(`Created ${dir}`);
  console.log(`  ${job.company} — ${job.title}`);
  console.log(`  ${job.keywordCount} keywords, ${job.gapCount ?? '?'} not found in the master résumé (${job.provider})`);
  if (job.bigTech) console.log(`  FLAG: big tech (${job.bigTech.company}, matched "${job.bigTech.alias}"). Status manual_priority: apply yourself.`);
}

main().catch((e) => {
  console.error(`Error: ${e.message}`);
  process.exit(1);
});
