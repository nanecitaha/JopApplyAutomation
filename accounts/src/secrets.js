import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

// The one job-site password. It is read when needed, typed into the sign-up form and never written anywhere else:
// not to the database, the logs or the console.
export const ENV_KEY = 'JOB_SITE_PASSWORD';

export function passwordRef(config) {
  return config.passwordSource === 'env' ? `env:${ENV_KEY}` : `keychain:${config.keychainService}`;
}

function fromEnvFile(path) {
  if (!existsSync(path)) return '';
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = /^\s*([A-Z_]+)\s*=\s*(.*)$/.exec(line);
    if (m && m[1] === ENV_KEY) return m[2].trim().replace(/^["']|["']$/g, '');
  }
  return '';
}

export function readPassword(config, { exec = execFileSync, env = process.env } = {}) {
  if (config.passwordSource === 'env') {
    const value = env[ENV_KEY] || fromEnvFile(config.envFile);
    if (!value) throw new Error(`No job-site password found. Add ${ENV_KEY}=... to private/.env.`);
    return value;
  }
  try {
    return exec('security', ['find-generic-password', '-s', config.keychainService, '-a', config.email, '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    throw new Error(`No job-site password in the Keychain. Add it once with:\n  security add-generic-password -s ${config.keychainService} -a ${config.email} -w`);
  }
}
