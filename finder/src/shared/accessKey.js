// The copy's access key, shared by every part of the app (see server/access_key.py, which this mirrors).
// JOB_APPLY_KEY wins; otherwise it's the access-key file next to the config (private/access-key).
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, openSync, readFileSync, writeSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HEADER = 'X-Job-Apply-Key';
export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
export const configPath = () => process.env.JOB_APPLY_CONFIG || resolve(PROJECT_ROOT, 'private', 'config.json');
export const keyPath = (config = configPath()) => resolve(dirname(config), 'access-key');

export function loadAccessKey({ config = configPath(), create = false } = {}) {
  const env = (process.env.JOB_APPLY_KEY ?? '').trim();
  if (env) return env;
  const path = keyPath(config);
  try {
    const key = readFileSync(path, 'utf8').trim();
    if (key) return key;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  if (!create) return null;
  const key = randomBytes(32).toString('base64url');
  let fd;
  try {
    fd = openSync(path, 'wx', 0o600);
  } catch (e) {
    if (e.code === 'EEXIST') return loadAccessKey({ config, create: false });
    throw e;
  }
  try {
    writeSync(fd, `${key}\n`);
  } finally {
    closeSync(fd);
  }
  return key;
}

export const sign = (key, message) => createHmac('sha256', key).update(message).digest('hex');

// What users.key_hash holds: a key's SHA-256 (server/access_key.py fingerprint). Keys themselves are never stored.
export const fingerprint = (key) => createHash('sha256').update(String(key)).digest('hex');

// The secret the sign-in gateway sends to prove a request comes from it: JOB_APPLY_GATEWAY_SECRET, or
// private/gateway-secret next to the access key. None: the dashboard accepts no gateway requests.
export function loadGatewaySecret({ config = configPath() } = {}) {
  const env = (process.env.JOB_APPLY_GATEWAY_SECRET ?? '').trim();
  if (env) return env;
  try {
    return readFileSync(resolve(dirname(config), 'gateway-secret'), 'utf8').trim() || null;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return null;
  }
}

export function sameSecret(expected, given) {
  if (!expected || typeof given !== 'string' || !given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Headers for a request to the server: the key when there is one, plus any others.
export function keyHeaders(headers = {}, key = loadAccessKey()) {
  return key ? { ...headers, [HEADER]: key } : headers;
}
