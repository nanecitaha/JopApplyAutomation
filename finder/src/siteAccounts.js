// Each person's job-site accounts for Smart Filler (docs/site-accounts.md): the email and a password per site, made by
// the account creator in their own Chrome. The password is kept encrypted (accounts.secret, AES-256-GCM) with a key only
// the app reads (private/site-accounts.key), and handed only to that person's Smart Filler, for one site at a time.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { uidOf } from './shared/scoped.js';

// The key file, made on first use. Returns a 32-byte key.
export function loadAccountsKey(root) {
  const file = join(root, 'private', 'site-accounts.key');
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, randomBytes(32).toString('base64') + '\n', { flag: 'wx', mode: 0o600 });
  }
  const key = Buffer.from(readFileSync(file, 'utf8').trim(), 'base64');
  if (key.length !== 32) throw new Error('private/site-accounts.key is not a 32-byte key.');
  return key;
}

// "v1.<iv>.<tag>.<ciphertext>", base64url. The person's id and the site are bound in, so a value can't be moved to
// another person's or another site's row and still open.
export function seal(key, password, context) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(context));
  const data = Buffer.concat([cipher.update(String(password), 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), data].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
}

export function open(key, sealed, context) {
  const [v, iv, tag, data] = String(sealed ?? '').split('.');
  if (v !== 'v1' || !iv || !tag || data === undefined) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return null; // another key, or a changed value
  }
}

const SITE = /^[a-z0-9.-]{3,253}$/;
const STATUSES = new Set(['created', 'verified', 'exists', 'not_needed', 'closed', 'needs_human', 'failed', 'verification_pending', 'account_issue']);
const context = (uid, siteKey, email) => `site-account:${uid}:${siteKey}:${email.toLowerCase()}`;
export const siteKeyOf = (value) => String(value ?? '').trim().toLowerCase().replace(/^www\./, '');

// The person's switch and email (dashboard, Smart Filler section). Email: theirs for job sites, else their sign-in email.
export function accountSettings(my, fillerSettings) {
  const own = my.prepare('SELECT email FROM users WHERE id = ?').get(uidOf(my))?.email ?? '';
  return { enabled: Boolean(fillerSettings.siteAccounts), email: String(fillerSettings.accountEmail || own).trim() };
}

// What Smart Filler needs on one site: { enabled, email, password (or null), status }. Off: no password, ever.
export function siteAccount(my, key, fillerSettings, site) {
  const siteKey = siteKeyOf(site);
  if (!SITE.test(siteKey)) throw Object.assign(new Error('Not a site.'), { status: 400 });
  const { enabled, email } = accountSettings(my, fillerSettings);
  if (!enabled || !email) return { enabled: false, email, password: null, status: null, site: siteKey };
  const uid = uidOf(my);
  const row = my.prepare('SELECT password, secret, status FROM accounts WHERE user_id = ? AND site_key = ? AND lower(email) = lower(?)').get(uid, siteKey, email);
  // An account the server's account creator made (an admin's) keeps its password as it was.
  const password = row?.secret ? open(key, row.secret, context(uid, siteKey, email)) : (row?.password ?? null);
  return { enabled, email, password, status: row?.status ?? null, site: siteKey };
}

// What happened on one site: its status and reason, and a new password when one was sent to the site.
export function saveSiteAccount(my, key, fillerSettings, body, now = new Date()) {
  const siteKey = siteKeyOf(body.site);
  if (!SITE.test(siteKey)) throw Object.assign(new Error('Not a site.'), { status: 400 });
  const { enabled, email } = accountSettings(my, fillerSettings);
  if (!enabled || !email) throw Object.assign(new Error('Job-site accounts are off. Turn them on in the Smart Filler section of the dashboard.'), { status: 409 });
  const status = STATUSES.has(body.status) ? body.status : 'needs_human';
  const password = typeof body.password === 'string' && body.password.length >= 4 && body.password.length <= 200 ? body.password : null;
  const uid = uidOf(my);
  const stamp = now.toISOString();
  const secret = password ? seal(key, password, context(uid, siteKey, email)) : null;
  my.prepare(`INSERT INTO accounts (user_id, site_key, site, company, email, password, secret, status, reason, signup_url, created_at, updated_at, verified_at)
              VALUES (?, ?, 'workday', ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT (user_id, site_key, email) DO UPDATE SET secret = COALESCE(excluded.secret, secret),
                company = COALESCE(excluded.company, company), status = excluded.status, reason = excluded.reason,
                signup_url = COALESCE(excluded.signup_url, signup_url), updated_at = excluded.updated_at,
                verified_at = COALESCE(excluded.verified_at, verified_at)`)
    .run(uid, siteKey, body.company ? String(body.company).slice(0, 200) : null, email, secret, status,
      body.reason ? String(body.reason).slice(0, 500) : null, typeof body.signupUrl === 'string' ? body.signupUrl.slice(0, 2000) : null,
      stamp, stamp, status === 'verified' ? stamp : null);
  return { saved: true, status, passwordSaved: Boolean(secret) };
}
