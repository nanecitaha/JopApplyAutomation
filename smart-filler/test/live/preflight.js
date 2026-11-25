// Is Job Apply ready for a live Workday run? One plain line per missing thing; an empty list means ready.
// It looks only at the settings Job Apply's own loader gives (accounts/src/config.js loadConfig) and at whether files
// exist. It opens no site and reads no private file.
import { existsSync } from 'node:fs';

export async function preflight({ config, server, fetchImpl = fetch }) {
  const missing = [];
  if (!config.email) missing.push(`your job-site email: add accounts.email to private/config.json`);
  if (!existsSync(config.gmailFile)) missing.push(`the read-only Gmail token: ${config.gmailFile} is missing (README, Gmail setup)`);
  let up = false;
  try {
    const r = await fetchImpl(`${server}/test`, { signal: AbortSignal.timeout(5000) });
    up = r.ok && (await r.json()).status === 'success';
  } catch { /* not answering */ }
  if (!up) missing.push(`the Job Apply server at ${server} is not answering: start Job Apply`);
  return missing;
}
