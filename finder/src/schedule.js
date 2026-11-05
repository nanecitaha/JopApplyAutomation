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

// Everything that touches the machine is injectable so the logic can be tested without launchd.
export async function scheduleCommand(args, {
  config,
  label = LABEL,
  platform = process.platform,
  home = homedir(),
  uid = process.getuid?.(),
  launchctl = (a) => execFileSync('launchctl', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
  nodePath = stableNodePath(process.execPath),
}) {
  const [sub, timeArg] = args;
  if (!['on', 'off', 'set', 'status'].includes(sub)) return USAGE;
  if (platform !== 'darwin') throw new Error('The scheduler uses macOS launchd. On other systems, run `node src/cli.js discover` from cron.');

  const dataDir = dirname(config.dbPath);
  const statePath = join(dataDir, 'schedule.json');
  const logPath = join(dataDir, 'discover.log');
  const plistPath = join(home, 'Library', 'LaunchAgents', `${label}.plist`);
  const domain = `gui/${uid}`;
  const saved = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {};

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
  const install = (time) => {
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(dirname(plistPath), { recursive: true });
    writeFileSync(statePath, `${JSON.stringify({ time: time.text })}\n`);
    writeFileSync(plistPath, renderPlist({ label, nodePath, cliPath: join(config.root, 'src', 'cli.js'), workingDir: config.root, logPath, hour: time.hour, minute: time.minute }));
    unload();
    launchctl(['bootstrap', domain, plistPath]);
  };

  if (sub === 'on' || sub === 'set') {
    if (sub === 'set' && !timeArg) throw new Error('Usage: node src/cli.js schedule set HH:MM');
    const time = parseTime(timeArg ?? saved.time ?? DEFAULT_TIME);
    if (sub === 'set' && !existsSync(plistPath)) {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(statePath, `${JSON.stringify({ time: time.text })}\n`);
      return `Saved ${time.text}. The schedule is OFF; turn it on with: node src/cli.js schedule on`;
    }
    install(time);
    return `Daily discovery is ON at ${time.text}. Log: ${logPath}\nIf the Mac is asleep then, it runs when the Mac wakes.`;
  }

  if (sub === 'off') {
    const was = existsSync(plistPath) || isLoaded();
    unload();
    if (existsSync(plistPath)) unlinkSync(plistPath);
    return was ? `Daily discovery is OFF. The time (${saved.time ?? DEFAULT_TIME}) is remembered for next time.` : 'Daily discovery was already OFF.';
  }

  const loaded = isLoaded();
  const lines = [`Daily discovery: ${existsSync(plistPath) && loaded ? 'ON' : 'OFF'} (time ${saved.time ?? DEFAULT_TIME})`];
  if (existsSync(plistPath) && !loaded) lines.push('The plist exists but launchd has not loaded it; run `schedule on` to repair.');
  const last = existsSync(logPath) ? lastRun(readFileSync(logPath, 'utf8')) : null;
  lines.push(last ? `Last run: ${last}` : 'Last run: none logged yet', `Log: ${logPath}`);
  return lines.join('\n');
}
