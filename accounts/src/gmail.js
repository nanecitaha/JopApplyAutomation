import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';

// Reads verification emails with the Gmail API, read-only. It looks only at mail that arrived after the sign-up started,
// and only takes a code or a link out of it. Nothing is sent, changed or deleted.
export const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- reading a code or link out of an email ----------
const decode = (data) => Buffer.from(String(data).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');

function textOf(payload) {
  const parts = [];
  const walk = (p) => {
    if (!p) return;
    if (p.body?.data && /^text\/(plain|html)/.test(p.mimeType || 'text/plain')) parts.push({ type: p.mimeType, text: decode(p.body.data) });
    (p.parts || []).forEach(walk);
  };
  walk(payload);
  const html = parts.filter((p) => p.type === 'text/html').map((p) => p.text).join('\n');
  const plain = parts.filter((p) => p.type !== 'text/html').map((p) => p.text).join('\n');
  return { html, plain };
}

const stripHtml = (html) => html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

// A code is 4 to 8 characters with at least one digit, close after a word like "code" (or a 6-digit number on its own).
export function extractCode(text) {
  const t = String(text || '');
  const near = /(?:passcode|code|pin|one[- ]time|otp)\b[^A-Za-z0-9]{0,60}?(?:(?:is|:)\s*)?((?=[A-Z0-9]*\d)[A-Z0-9]{4,8})\b/gi;
  for (const m of t.matchAll(near)) return m[1];
  const alone = /(?:^|\s)(\d{6})(?:\s|$)/m.exec(t);
  return alone ? alone[1] : null;
}

// A link that verifies or activates the account, preferring one on the site that sent it.
export function extractLink(html, plain, hostHint = '') {
  const links = [...String(html || '').matchAll(/href=["']([^"']+)["']/gi)].map((m) => m[1].replace(/&amp;/g, '&'))
    // Bare addresses too, in the plain text and in the HTML's text (Workday writes its link out without an <a>).
    .concat([...`${plain || ''} ${html || ''}`.matchAll(/https?:\/\/[^\s<>"')]+/g)].map((m) => m[0].replace(/&amp;/g, '&')));
  const verifying = links.filter((l) => /^https?:/i.test(l) && /verif|confirm|activat|validat|token|registration/i.test(l) && !/unsubscribe|privacy|terms/i.test(l));
  const base = hostHint.split('.').slice(-2).join('.');
  return verifying.find((l) => base && l.includes(base)) || verifying[0] || null;
}

// ---------- the API ----------
export function loadCredentials(file) {
  if (!existsSync(file)) throw new Error(`Gmail isn't set up yet. Run: node accounts/src/cli.js gmail-setup`);
  return JSON.parse(readFileSync(file, 'utf8'));
}

async function accessToken(creds, fetchImpl) {
  const res = await fetchImpl(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: creds.client_id, client_secret: creds.client_secret, refresh_token: creds.refresh_token, grant_type: 'refresh_token' }) });
  if (!res.ok) throw new Error(`Gmail sign-in failed (HTTP ${res.status}). Run gmail-setup again.`);
  return (await res.json()).access_token;
}

export function createGmail(creds, { fetchImpl = fetch } = {}) {
  let token = null;
  const get = async (path) => {
    token = token || (await accessToken(creds, fetchImpl));
    const res = await fetchImpl(`${API}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`Gmail API HTTP ${res.status}`);
    return res.json();
  };
  return {
    // Messages that arrived since `since`, newest first, with their text.
    async recent(since) {
      const after = Math.floor(since.getTime() / 1000) - 60;
      const list = await get(`/messages?q=${encodeURIComponent(`after:${after}`)}&maxResults=20`);
      const out = [];
      for (const { id } of list.messages || []) {
        const m = await get(`/messages/${id}?format=full`);
        if (Number(m.internalDate) < since.getTime() - 60_000) continue;
        const header = (name) => (m.payload?.headers || []).find((h) => h.name.toLowerCase() === name)?.value || '';
        out.push({ id, from: header('from'), subject: header('subject'), date: Number(m.internalDate), ...textOf(m.payload) });
      }
      return out.sort((a, b) => b.date - a.date);
    },
  };
}

// Waits for the site's verification email and returns { code, link } from the newest one that has either.
export async function waitForVerification(gmail, { since, hostHint = '', company = '', want = 'any', expectedHost = '', timeoutMs = 180_000, pollMs = 5000, pause = sleep }) {
  const deadline = Date.now() + timeoutMs;
  const words = [hostHint.split('.')[0], company].filter((w) => w && w.length > 2).map((w) => w.toLowerCase());
  while (Date.now() < deadline) {
    const mails = (await gmail.recent(since)).filter((m) => /verif|confirm|activat|code|account|welcome|registration/i.test(`${m.subject} ${m.plain} ${m.html}`));
    // Mail that names this site or company first, so a code from another sign-up isn't used.
    mails.sort((a, b) => Number(words.some((w) => `${b.from} ${b.subject}`.toLowerCase().includes(w))) - Number(words.some((w) => `${a.from} ${a.subject}`.toLowerCase().includes(w))));
    for (const m of mails) {
      const text = `${m.subject}\n${m.plain}\n${stripHtml(m.html)}`;
      const code = want === 'link' ? null : extractCode(text);
      const link = want === 'code' ? null : extractLink(m.html, m.plain, hostHint);
      if (expectedHost && (!link || new URL(link).hostname !== expectedHost)) continue;
      if (code || link) return { code, link, from: m.from, subject: m.subject };
    }
    await pause(pollMs);
  }
  return null;
}

// ---------- one-time setup ----------
// Desktop-app OAuth with a local redirect: the person signs in to Google in their own browser and approves read-only
// access; the refresh token is kept in private/gmail.json.
export async function setupGmail({ clientId, clientSecret, file, open = (url) => console.log(`Open this address and approve read-only access:\n${url}`), fetchImpl = fetch }) {
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const redirect = `http://127.0.0.1:${server.address().port}`;
  const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent' })}`;
  const code = await new Promise((resolve, reject) => {
    server.on('request', (req, res) => {
      const q = new URL(req.url, redirect).searchParams;
      res.end(q.get('code') ? 'Gmail is connected. You can close this tab.' : 'Gmail access was not approved.');
      q.get('code') ? resolve(q.get('code')) : reject(new Error(q.get('error') || 'No code'));
    });
    open(url);
  }).finally(() => server.close());
  const res = await fetchImpl(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirect, grant_type: 'authorization_code' }) });
  if (!res.ok) throw new Error(`Google refused the sign-in (HTTP ${res.status}).`);
  const { refresh_token } = await res.json();
  if (!refresh_token) throw new Error('Google returned no refresh token. Remove the app at myaccount.google.com/permissions and try again.');
  writeFileSync(file, JSON.stringify({ client_id: clientId, client_secret: clientSecret, refresh_token }, null, 2), { mode: 0o600 });
}
