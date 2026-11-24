// Settings for the live Workday tests. They come only from one folder outside the repo (~/.jobapply-live/, or the
// folder named by JOBAPPLY_LIVE_DIR), never from the project's private or data folders. A missing file is an error that says what to add.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

export const REQUIRED = ['config.json', 'gmail.json', 'accounts.db'];

export function liveDir() {
  return process.env.JOBAPPLY_LIVE_DIR || join(homedir(), '.jobapply-live');
}

export class LiveSettingsMissing extends Error {
  constructor(dir, missing) {
    super(`The live Workday tests need these files in ${dir}: ${missing.join(', ')}. ` +
      'Add them there; no site was opened.');
    this.name = 'LiveSettingsMissing';
    this.missing = missing;
  }
}

export function loadLiveSettings({ dir = liveDir() } = {}) {
  const missing = REQUIRED.filter((f) => !existsSync(join(dir, f)));
  if (missing.length) throw new LiveSettingsMissing(dir, missing);
  const config = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  return { dir, config, gmailFile: join(dir, 'gmail.json'), dbPath: join(dir, 'accounts.db') };
}
