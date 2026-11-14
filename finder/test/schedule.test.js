import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { lastRun, parseTime, renderPlist, renderTaskScript, scheduleCommand, stableNodePath, TASK_NAME } from '../src/schedule.js';

// A fake launchd: records calls and tracks whether the job is loaded.
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'auto-apply-sched-'));
  const config = { root: join(dir, 'proj & co'), dbPath: join(dir, 'proj & co', 'data', 'jobs.db') };
  const calls = [];
  let loaded = false;
  const launchctl = (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'print') {
      if (!loaded) throw new Error('Could not find service');
    } else if (args[0] === 'bootstrap') loaded = true;
    else if (args[0] === 'bootout') loaded = false;
    return '';
  };
  const run = (...args) => scheduleCommand(args, { config, launchctl, platform: 'darwin', home: dir, uid: 501, nodePath: '/opt/homebrew/bin/node' });
  return { dir, config, calls, run, plist: join(dir, 'Library', 'LaunchAgents', 'com.autoapply.discover.plist'), state: join(config.root, 'data', 'schedule.json') };
}

test('parseTime accepts 24-hour HH:MM and rejects everything else', () => {
  assert.deepEqual(parseTime('7:30'), { hour: 7, minute: 30, text: '07:30' });
  assert.deepEqual(parseTime('18:05'), { hour: 18, minute: 5, text: '18:05' });
  for (const bad of ['24:00', '7:60', '730', '7pm', '', undefined]) assert.throws(() => parseTime(bad), /HH:MM/, String(bad));
});

test('renderPlist sets the time and arguments, and XML-escapes paths', () => {
  const plist = renderPlist({ label: 'x.y', nodePath: '/n/node', cliPath: '/p & q/src/cli.js', workingDir: '/p & q', logPath: '/p & q/data/d.log', hour: 7, minute: 30 });
  assert.match(plist, /<key>Hour<\/key><integer>7<\/integer><key>Minute<\/key><integer>30<\/integer>/);
  assert.match(plist, /<string>\/p &amp; q\/src\/cli\.js<\/string>\s*<string>discover<\/string>/);
  assert.doesNotMatch(plist, /p & q/);
});

test('stableNodePath swaps a Homebrew Cellar path for its stable bin symlink', () => {
  const cellar = '/opt/homebrew/Cellar/node/23.11.0/bin/node';
  assert.equal(stableNodePath(cellar, () => true), '/opt/homebrew/bin/node');
  assert.equal(stableNodePath(cellar, () => false), cellar);
  assert.equal(stableNodePath('/usr/local/bin/node', () => true), '/usr/local/bin/node');
});

test('schedule on writes the plist and saved time, then loads it; status reports ON', async () => {
  const f = fixture();
  assert.match(await f.run('status'), /OFF \(time 07:30\)/);
  assert.match(await f.run('on', '8:15'), /ON at 08:15/);
  assert.ok(existsSync(f.plist));
  assert.deepEqual(JSON.parse(readFileSync(f.state, 'utf8')), { time: '08:15' });
  assert.match(readFileSync(f.plist, 'utf8'), /<integer>8<\/integer><key>Minute<\/key><integer>15<\/integer>/);
  assert.equal(f.calls.at(-1), `bootstrap gui/501 ${f.plist}`);
  assert.match(await f.run('status'), /ON \(time 08:15\)/);
});

test('schedule set reloads a running job and only saves the time when it is off', async () => {
  const f = fixture();
  assert.match(await f.run('set', '09:00'), /Saved 09:00\. The schedule is OFF/);
  assert.ok(!existsSync(f.plist));
  await f.run('on');
  assert.match(readFileSync(f.plist, 'utf8'), /<integer>9<\/integer><key>Minute<\/key><integer>0<\/integer>/);

  f.calls.length = 0;
  assert.match(await f.run('set', '21:45'), /ON at 21:45/);
  assert.deepEqual(f.calls.map((c) => c.split(' ')[0]), ['print', 'bootout', 'bootstrap']);
  await assert.rejects(f.run('set'), /Usage/);
  await assert.rejects(f.run('set', '25:00'), /HH:MM/);
});

test('schedule off unloads and removes the plist but remembers the time; off twice is harmless', async () => {
  const f = fixture();
  await f.run('on', '06:10');
  assert.match(await f.run('off'), /OFF\. The time \(06:10\) is remembered/);
  assert.ok(!existsSync(f.plist));
  assert.match(await f.run('status'), /OFF \(time 06:10\)/);
  assert.match(await f.run('off'), /already OFF/);
  assert.match(await f.run('on'), /ON at 06:10/);
});

test('status flags a plist that launchd has not loaded', async () => {
  const f = fixture();
  await f.run('on');
  f.calls.length = 0;
  // Simulate a reboot-less unload done outside this tool.
  const unloaded = await scheduleCommand(['status'], { config: f.config, launchctl: () => { throw new Error('not loaded'); }, platform: 'darwin', home: f.dir, uid: 501 });
  assert.match(unloaded, /OFF/);
  assert.match(unloaded, /plist exists but launchd has not loaded it/);
});

test('status shows the last run from the log', async () => {
  const f = fixture();
  mkdirSync(join(f.config.root, 'data'), { recursive: true });
  writeFileSync(
    join(f.config.root, 'data', 'discover.log'),
    'Discovery run at 11/1/2026, 7:30:02 AM\nashby/a   3 jobs\n\n12/12 boards polled: 711 open jobs, 0 new (0 in your queue), 0 closed.\nDiscovery run at 11/2/2026, 7:30:01 AM\nashby/a   3 jobs\n\n12/12 boards polled: 714 open jobs, 3 new (1 in your queue), 0 closed.\n',
  );
  const status = await f.run('status');
  assert.match(status, /Last run: Discovery run at 11\/2\/2026, 7:30:01 AM\n  12\/12 boards polled: 714 open jobs, 3 new/);
  assert.equal(lastRun('nothing here'), null);
});

test('unknown subcommands print usage, and non-macOS systems get a clear error', async () => {
  const f = fixture();
  assert.match(await f.run(), /Usage:/);
  await assert.rejects(scheduleCommand(['on'], { config: f.config, platform: 'linux', home: f.dir, uid: 1 }), /launchd/);
});

// A fake Windows Task Scheduler: records calls and tracks whether the task exists.
function windowsFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'auto-apply-sched-win-'));
  const config = { root: join(dir, 'proj'), dbPath: join(dir, 'proj', 'data', 'jobs.db') };
  const calls = [];
  let task = null;
  const schtasks = (args) => {
    calls.push(args);
    if (args[0] === '/Query' && !task) throw new Error('ERROR: The system cannot find the file specified.');
    if (args[0] === '/Create') task = args;
    if (args[0] === '/Delete') task = null;
    return '';
  };
  const launchctl = () => { throw new Error('launchctl must not be used on Windows'); };
  const run = (...args) => scheduleCommand(args, { config, schtasks, launchctl, platform: 'win32', home: dir, nodePath: 'C:\\Program Files\\nodejs\\node.exe' });
  return { dir, config, calls, run, task: () => task, script: join(config.root, 'data', 'discover-task.cmd') };
}

test('on Windows, schedule on creates a daily Task Scheduler task that runs discovery; status, set and off follow it', async () => {
  const f = windowsFixture();
  assert.match(await f.run('status'), /Daily discovery: OFF/);
  const on = await f.run('on', '6:45');
  assert.match(on, /ON at 06:45/);
  assert.match(on, /signed in to Windows/);
  assert.deepEqual(f.task(), ['/Create', '/TN', TASK_NAME, '/SC', 'DAILY', '/ST', '06:45', '/TR', `"${f.script}"`, '/F']);
  const script = readFileSync(f.script, 'utf8');
  assert.match(script, /"C:\\Program Files\\nodejs\\node\.exe" ".*cli\.js" discover >> ".*discover\.log" 2>&1/);
  assert.match(script, /\r\n/, 'Windows line endings');
  assert.match(await f.run('status'), /Daily discovery: ON \(time 06:45\)/);
  await f.run('set', '20:10');
  assert.equal(f.task()[6], '20:10');
  assert.match(await f.run('off'), /OFF\. The time \(20:10\) is remembered/);
  assert.equal(f.task(), null);
  assert.match(await f.run('off'), /already OFF/);
  assert.match(await f.run('set', '09:00'), /Saved 09:00\. The schedule is OFF/);
  assert.equal(f.task(), null, 'set while off only saves the time');
});

test('renderTaskScript quotes paths with spaces and goes to the project folder first', () => {
  const text = renderTaskScript({ nodePath: 'C:\\n\\node.exe', cliPath: 'C:\\My Projects\\finder\\src\\cli.js', workingDir: 'C:\\My Projects\\finder', logPath: 'C:\\My Projects\\data\\discover.log' });
  assert.deepEqual(text.split('\r\n').slice(0, 2), ['@echo off', 'cd /d "C:\\My Projects\\finder"']);
  assert.match(text, /"C:\\My Projects\\finder\\src\\cli\.js" discover/);
});

test('other systems are told to use cron', async () => {
  const f = windowsFixture();
  await assert.rejects(scheduleCommand(['on'], { config: f.config, platform: 'linux' }), /from cron/);
});
