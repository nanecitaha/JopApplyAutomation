// Sign-up recording: what the site showed and answered around the Create Account click, so a sign-up that didn't
// work can be explained afterwards. Saved next to the filler's reports as <time>-<host>-signup.json plus screenshots.
//
// Never saved: the password (removed from every text), cookies and request headers, request bodies, URL query strings
// and fragments (they can hold tokens), and any JSON field whose name looks like a secret.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SECRET_KEY = /pass|token|secret|session|cookie|auth|csrf|xsrf|code|key|signature|otp/i;

// A URL without its query string or fragment.
export const bareUrl = (u) => { try { const x = new URL(u); return `${x.origin}${x.pathname}`; } catch { return String(u).split(/[?#]/)[0]; } };

// Removes the password, and JSON fields with secret-looking names, from a response body or page text.
export function scrub(text, password = '') {
  let t = String(text ?? '');
  try {
    const drop = (v) => Array.isArray(v) ? v.map(drop)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET_KEY.test(k) ? '[removed]' : drop(x)]))
        : v;
    t = JSON.stringify(drop(JSON.parse(t)));
  } catch { /* not JSON: plain text */ }
  if (password) t = t.split(password).join('[password]');
  return t.slice(0, 1500);
}

export function signupRecorder(page, { dir, password = () => '' }) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let host = 'site';
  try { host = new URL(page.url()).hostname; } catch { /* keep "site" */ }
  const base = `${stamp}-${host}-signup`;
  const out = { started: new Date().toISOString(), host, stages: [], responses: [], result: null, email: null };
  let listening = false;
  try { mkdirSync(dir, { recursive: true }); } catch { /* screenshots are then skipped */ }

  const onResponse = async (r) => {
    const req = r.request();
    if (!['POST', 'PUT', 'PATCH'].includes(req.method()) && req.resourceType() !== 'document') return;
    const entry = { at: new Date().toISOString(), method: req.method(), url: bareUrl(r.url()), status: r.status() };
    out.responses.push(entry);
    // The answer's text only when it can explain a refusal: an error status, or a small JSON reply.
    const type = r.headers()['content-type'] || '';
    if (r.status() >= 400 || /json/.test(type)) {
      const body = await r.text().catch(() => '');
      if (body.length < 20000) entry.body = scrub(body, password());
    }
  };

  return {
    file: join(dir, `${base}.json`),
    listen() { if (!listening) { page.on('response', onResponse); listening = true; } },
    async stage(name, state) {
      const shot = `${base}-${name}.png`;
      await page.screenshot({ path: join(dir, shot) }).catch(() => {});
      out.stages.push({ name, at: new Date().toISOString(), url: bareUrl(state?.url || page.url()), screenshot: shot,
        alerts: scrub(state?.alerts || '', password()), passwordBoxes: (state?.inputs || []).filter((i) => i.type === 'password').length,
        text: scrub(state?.body || '', password()).slice(0, 1500) });
    },
    note(key, value) { out[key] = value; },
    save() {
      if (listening) page.off('response', onResponse);
      listening = false;
      try { writeFileSync(join(dir, `${base}.json`), JSON.stringify(out, null, 2)); } catch { /* recording must never break a sign-up */ }
    },
  };
}
