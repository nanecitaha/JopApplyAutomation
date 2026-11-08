import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// The account settings live in private/config.json with the rest of the app's settings. Paths are relative to the
// project folder, as they are for the server.
export function loadConfig(path = resolve(ROOT, 'private', 'config.json')) {
  const config = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  const a = config.accounts ?? {};
  return {
    email: a.email ?? '',
    passwordSource: a.password_source ?? 'keychain', // keychain or env
    keychainService: a.keychain_service ?? 'job-apply-sites',
    acceptTerms: a.accept_terms === true, // ticking a site's terms box is the owner's decision, so it's off by default
    profileDir: resolve(ROOT, a.profile_dir ?? 'data/accounts-profile'),
    gmailFile: resolve(ROOT, a.gmail_file ?? 'private/gmail.json'),
    dbPath: resolve(ROOT, config.db_path ?? 'data/jobs.db'),
    envFile: resolve(ROOT, 'private', '.env'),
  };
}
