import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { crawlerNames, findCrawler } from './crawlers/index.js';

const MAX_LINES = 500;

const fail = (status, message) => Object.assign(new Error(message), { status });

function intIn(value, fallback, min, max, name) {
  if (value == null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw fail(400, `${name} must be a whole number from ${min} to ${max}.`);
  return n;
}

// Turns a dashboard request into CLI arguments. Only these three commands can be started, and every value is validated,
// so the page can never run anything else. Arguments are passed as an array, never through a shell.
export function buildArgs(task, params, config) {
  if (task === 'discover') return ['discover'];
  if (task === 'describe') {
    return ['describe', '--limit', String(intIn(params.limit, 50, 1, 500, 'Limit')), ...(params.all ? ['--all'] : [])];
  }
  if (task === 'crawl') {
    const url = String(params.url ?? '').trim();
    if (!/^https?:\/\//i.test(url)) throw fail(400, 'Paste a full search URL that starts with https://');
    if (!findCrawler(url)) throw fail(400, `No crawler for ${new URL(url).hostname} yet. Supported: ${crawlerNames().join(', ')}.`);
    return ['crawl', url, '--max-jobs', String(intIn(params.maxJobs, config.crawl.maxJobs, 1, 1000, 'Max jobs')), ...(params.headless ? ['--headless'] : [])];
  }
  throw fail(400, `Unknown task "${task}".`);
}

export function searchCommands(searches, config) {
  if (!Array.isArray(searches) || !searches.length) throw fail(400, 'There are no saved searches to run.');
  return searches.map((search) => buildArgs('crawl', search, config));
}

// The whole search in one go: poll the boards, run the saved searches, then fetch every missing description.
export function findJobsCommands({ boards = 0, searches = [] }, config) {
  if (!boards && !searches.length) throw fail(400, 'Add a saved search or a company board first.');
  return [
    ...(boards ? [buildArgs('discover', {}, config)] : []),
    ...searches.map((search) => buildArgs('crawl', search, config)),
    buildArgs('describe', { limit: 500 }, config),
  ];
}

// Crawl and Discover only save a job's title and link, and the queue needs its text, so they fetch descriptions afterwards.
function commandsFor(task, params, config) {
  const describe = buildArgs('describe', { limit: 500 }, config);
  if (task === 'findJobs') return findJobsCommands(params, config);
  if (task === 'searches') return [...searchCommands(params.searches, config), describe];
  if (task === 'crawl' || task === 'discover') return [buildArgs(task, params, config), describe];
  return [buildArgs(task, params, config)];
}

// Runs one CLI command at a time as a child process and keeps its output for the page. Finished runs are appended to a
// history file so "last run" survives restarting the dashboard.
export function createRunner({ config, cliPath, extraArgs = [], historyPath, spawnImpl = spawn, now = () => new Date() }) {
  let current = null;
  let last = null;

  // One run at a time for everyone (crawls share one Chrome profile), but each run is its starter's: only they see its
  // output, stop it, or find it in their recent runs. `user` is that person's id; the commands run for them
  // (JOB_APPLY_USER), so what they find goes into their list.
  const recent = (count = 8, user = null) => {
    if (!historyPath || !existsSync(historyPath)) return [];
    const runs = readFileSync(historyPath, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
      .filter((r) => !user || r.user === user).slice(-count);
    return runs.reverse();
  };

  function finish(run, code, signal) {
    const record = { task: run.task, label: run.label, user: run.user, startedAt: run.startedAt, endedAt: now().toISOString(), code, stopped: run.stopped };
    run.result = record;
    last = record;
    current = null;
    if (historyPath) {
      mkdirSync(dirname(historyPath), { recursive: true });
      appendFileSync(historyPath, `${JSON.stringify(record)}\n`);
    }
    run.lines.push(run.stopped ? 'Stopped.' : code === 0 ? 'Finished.' : 'Finished with errors.');
  }

  // A run is one or more CLI commands executed in order ("run all searches" is several crawls). Output goes to one log.
  function start(task, params = {}, { user = null } = {}) {
    if (current) {
      throw fail(409, current.user === user ? `A ${current.task} run is already in progress. Wait for it or stop it first.`
        : "Someone else's search is running. Try again in a few minutes.");
    }
    const commands = commandsFor(task, params, config);
    const label = task === 'crawl' ? `crawl ${commands[0][1]}` : task === 'searches' ? `${params.searches.length} saved searches` : task === 'findJobs' ? 'Find new jobs' : task;
    const run = { task, label, user, startedAt: now().toISOString(), lines: [], stopped: false, child: null, failed: false };
    current = run;

    let carry = '';
    const take = (chunk) => {
      const parts = (carry + chunk.toString()).split('\n');
      carry = parts.pop();
      run.lines.push(...parts);
      if (run.lines.length > MAX_LINES) run.lines.splice(0, run.lines.length - MAX_LINES);
    };
    const next = (index) => {
      if (index >= commands.length) return finish(run, run.failed ? 1 : 0);
      const args = commands[index];
      run.lines.push(`${index ? '\n' : ''}$ ${['node', 'src/cli.js', ...args].join(' ')}`);
      const child = spawnImpl(process.execPath, [cliPath, ...args, ...extraArgs], { cwd: config.root,
        env: { ...process.env, NODE_NO_WARNINGS: '1', ...(user ? { JOB_APPLY_USER: user } : {}) } });
      run.child = child;
      let ended = false;
      const done = (code, signal) => {
        if (ended) return;
        ended = true;
        if (carry) run.lines.push(carry);
        carry = '';
        if (current !== run) return;
        if (run.stopped) return finish(run, code, signal);
        if (code !== 0) {
          run.failed = true;
          run.lines.push(`Exited with code ${code ?? signal}.`);
        }
        next(index + 1);
      };
      child.stdout?.on('data', take);
      child.stderr?.on('data', take);
      child.on('error', (e) => {
        run.lines.push(`Could not start: ${e.message}`);
        done(1);
      });
      child.on('close', done);
    };
    next(0);
    return snapshot(user);
  }

  function stop(user = null) {
    if (!current || (user && current.user !== user)) throw fail(409, 'Nothing of yours is running.');
    current.stopped = true;
    current.child.kill('SIGTERM');
    return snapshot(user);
  }

  // While running: the live run. Otherwise: the run that just finished (output kept until the next one starts).
  let shown = null;
  function snapshot(user = null) {
    if (current) shown = current;
    if (user && shown && shown.user !== user) {
      return { running: false, busy: Boolean(current), task: null, label: null, startedAt: null, lines: [], result: null };
    }
    return {
      running: Boolean(current),
      task: shown?.task ?? null,
      label: shown?.label ?? null,
      startedAt: shown?.startedAt ?? null,
      lines: shown ? [...shown.lines] : [],
      result: shown?.result ?? null,
    };
  }

  return { start, stop, snapshot, recent, get last() { return last; } };
}
