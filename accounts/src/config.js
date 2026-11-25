import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
// The folder that holds private/ and data/: this project folder, or the one JOB_APPLY_HOME names. The live Workday
// tests set it, so a run from a worktree uses the owner's real settings and database.
export const HOME = process.env.JOB_APPLY_HOME ? resolve(process.env.JOB_APPLY_HOME) : ROOT;

// The account settings live in private/config.json with the rest of the app's settings. Paths are relative to the
// project folder (HOME), as they are for the server.
// JOB_APPLY_CONFIG points everything at another config (the server sets it for tests, and the filler it starts inherits it).
export const CONFIG_PATH = process.env.JOB_APPLY_CONFIG || resolve(HOME, 'private', 'config.json');

export function loadConfig(path = CONFIG_PATH) {
  const config = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  const a = config.accounts ?? {};
  return {
    email: a.email ?? '',
    // Terms and privacy boxes are ticked unless the owner wrote "accept_terms": false (the owner's decision, 2026-11-23).
    acceptTerms: a.accept_terms !== false,
    // JOB_APPLY_PROFILE_DIR: the live Workday tests give each site its own Chrome profile, so each window can stay open.
    profileDir: resolve(HOME, process.env.JOB_APPLY_PROFILE_DIR || (a.profile_dir ?? 'data/accounts-profile')),
    gmailFile: resolve(HOME, a.gmail_file ?? 'private/gmail.json'),
    dbPath: resolve(HOME, config.db_path ?? 'data/jobs.db'),
    experiencePath: resolve(HOME, config.experience_path ?? 'private/experience.json'),
    // Other people's job-site passwords are sealed with <keyRoot>/private/site-accounts.key: the project's own for the app.
    keyRoot: resolve(dirname(path), '..'),
  };
}
