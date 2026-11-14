import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const LABEL = 'com.autoapply.discover';
export const DEFAULT_TIME = '07:30';

export function parseTime(text) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text ?? '');
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) {
    throw new Error(`Time must be HH:MM in 24-hour form (for example 07:30 or 18:05), got "${text}".`);
  }
  return { hour: Number(match[1]), minute: Number(match[2]), text: `${match[1].padStart(2, '0')}:${match[2]}` };
}

// Homebrew's node lives under a versioned Cellar path that disappears on upgrade; its bin/ symlink is stable.
export function stableNodePath(execPath, exists = existsSync) {
  const match = /^(.*)\/Cellar\/node(?:@\d+)?\/[^/]+\/bin\/node$/.exec(execPath);
  const link = match && `${match[1]}/bin/node`;
  return link && exists(link) ? link : execPath;
}

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function renderPlist({ label, nodePath, cliPath, workingDir, logPath, hour, minute }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(nodePath)}</string>
    <string>${xml(cliPath)}</string>
    <string>discover</string>
  </array>
  <key>WorkingDirectory</key><string>${xml(workingDir)}</string>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>${hour}</integer><key>Minute</key><integer>${minute}</integer></dict>
  <key>EnvironmentVariables</key>
  <dict><key>NODE_NO_WARNINGS</key><string>1</string></dict>
  <key>StandardOutPath</key><string>${xml(logPath)}</string>
  <key>StandardErrorPath</key><string>${xml(logPath)}</string>
</dict>
</plist>
`;
}

// The log holds one block per run ("Discovery run at ..." then the summary); report the latest.
export function lastRun(logText) {
  const start = logText.lastIndexOf('Discovery run at');
  if (start < 0) return null;
  const block = logText.slice(start).split('\n');
  return [block[0], block.find((line) => line.includes('boards polled'))].filter(Boolean).join('\n  ');
}

const USAGE = `Usage:
  node src/cli.js schedule on [HH:MM]   Turn the daily run on (optionally at a new time; default ${DEFAULT_TIME})
  node src/cli.js schedule off          Turn it off (the time is remembered)
  node src/cli.js schedule set HH:MM    Change the time (applies right away if it is on)
  node src/cli.js schedule status       Show on/off, time, and the last run
  node src/cli.js schedule run          Run discovery now (same as: discover)`;

// Windows: Task Scheduler runs this small script every day. It sits beside the database, so the task's command stays short.
export const TASK_NAME = 'JobApply\\Discover';
export function renderTaskScript({ nodePath, cliPath, workingDir, logPath }) {
  return ['@echo off', `cd /d "${workingDir}"`, 'set NODE_NO_WARNINGS=1', `"${nodePath}" "${cliPath}" discover >> "${logPath}" 2>&1`, ''].join('\r\n');
}

// Each system's way to run discovery daily: install(time), remove(), isOn(), and a note for the ON message.
function macScheduler({ label, home, uid, launchctl, nodePath, config, logPath }) {
  const plistPath = join(home, 'Library', 'LaunchAgents', `${label}.plist`);
  const domain = `gui/${uid}`;
  const isLoaded = () => {
    try {
      launchctl(['print', `${domain}/${label}`]);
      return true;
    } catch {
      return false;
    }
  };
  const unload = () => {
    if (isLoaded()) launchctl(['bootout', `${domain}/${label}`]);
  };
  return {
    installed: () => existsSync(plistPath),
    isOn: () => existsSync(plistPath) && isLoaded(),
    broken: () => existsSync(plistPath) && !isLoaded() ? 'The plist exists but launchd has not loaded it; run `schedule on` to repair.' : null,
    install(time) {
      mkdirSync(dirname(plistPath), { recursive: true });
      writeFileSync(plistPath, renderPlist({ label, nodePath, cliPath: join(config.root, 'src', 'cli.js'), workingDir: config.root, logPath, hour: time.hour, minute: time.minute }));
      unload();
      launchctl(['bootstrap', domain, plistPath]);
    },
    remove() {
      const was = existsSync(plistPath) || isLoaded();
      unload();
      if (existsSync(plistPath)) unlinkSync(plistPath);
      return was;
    },
    note: 'If the Mac is asleep then, it runs when the Mac wakes.',
  };
}

function windowsScheduler({ schtasks, nodePath, config, logPath, dataDir }) {
  const scriptPath = join(dataDir, 'discover-task.cmd');
  const exists = () => {
    try {
      schtasks(['/Query', '/TN', TASK_NAME]);
      return true;
    } catch {
      return false;
    }
  };
  return {
    installed: exists,
    isOn: exists,
    broken: () => null,
    install(time) {
      writeFileSync(scriptPath, renderTaskScript({ nodePath, cliPath: join(config.root, 'src', 'cli.js'), workingDir: config.root, logPath }));
      schtasks(['/Create', '/TN', TASK_NAME, '/SC', 'DAILY', '/ST', time.text, '/TR', `"${scriptPath}"`, '/F']);
    },
    remove() {
      if (!exists()) return false;
      schtasks(['/Delete', '/TN', TASK_NAME, '/F']);
      return true;
    },
    note: 'It runs while you are signed in to Windows (a disconnected Remote Desktop session counts; signing out does not).',
  };
}

// Everything that touches the machine is injectable so the logic can be tested without launchd or Task Scheduler.
export async function scheduleCommand(args, {
  config,
  label = LABEL,
  platform = process.platform,
  home = homedir(),
  uid = process.getuid?.(),
  launchctl = (a) => execFileSync('launchctl', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
  schtasks = (a) => execFileSync('schtasks', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }),
  nodePath = stableNodePath(process.execPath),
}) {
  const [sub, timeArg] = args;
  if (!['on', 'off', 'set', 'status'].includes(sub)) return USAGE;
  if (!['darwin', 'win32'].includes(platform)) throw new Error('The daily run uses macOS launchd or Windows Task Scheduler. On other systems, run `node src/cli.js discover` from cron.');

  const dataDir = dirname(config.dbPath);
  const statePath = join(dataDir, 'schedule.json');
  const logPath = join(dataDir, 'discover.log');
  const saved = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {};
  const scheduler = platform === 'win32'
    ? windowsScheduler({ schtasks, nodePath, config, logPath, dataDir })
    : macScheduler({ label, home, uid, launchctl, nodePath, config, logPath });
  const remember = (time) => {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(statePath, `${JSON.stringify({ time: time.text })}\n`);
  };

  if (sub === 'on' || sub === 'set') {
    if (sub === 'set' && !timeArg) throw new Error('Usage: node src/cli.js schedule set HH:MM');
    const time = parseTime(timeArg ?? saved.time ?? DEFAULT_TIME);
    if (sub === 'set' && !scheduler.installed()) {
      remember(time);
      return `Saved ${time.text}. The schedule is OFF; turn it on with: node src/cli.js schedule on`;
    }
    remember(time);
    scheduler.install(time);
    return `Daily discovery is ON at ${time.text}. Log: ${logPath}\n${scheduler.note}`;
  }

  if (sub === 'off') {
    return scheduler.remove() ? `Daily discovery is OFF. The time (${saved.time ?? DEFAULT_TIME}) is remembered for next time.` : 'Daily discovery was already OFF.';
  }

  const lines = [`Daily discovery: ${scheduler.isOn() ? 'ON' : 'OFF'} (time ${saved.time ?? DEFAULT_TIME})`];
  const broken = scheduler.broken();
  if (broken) lines.push(broken);
  const last = existsSync(logPath) ? lastRun(readFileSync(logPath, 'utf8')) : null;
  lines.push(last ? `Last run: ${last}` : 'Last run: none logged yet', `Log: ${logPath}`);
  return lines.join('\n');
}
