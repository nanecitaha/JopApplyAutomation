// Is Job Apply ready for a live Workday run? One plain line per missing thing; an empty list means ready.
// It looks only at the settings Job Apply's own loader gives (accounts/src/config.js loadConfig), at whether files
// exist, and, once everything else is ready and a posting will need an email, at whether the Gmail token still works
// (through Job Apply's own Gmail reader). It opens no site and prints nothing from private/.
import { existsSync } from 'node:fs';
import { createGmail, loadCredentials } from '../../../accounts/src/gmail.js';

// The token is tried with a search for mail after a future time: Google signs the reader in, and no message is read.
async function gmailWorks(file) {
  try {
    await createGmail(loadCredentials(file)).recent(new Date(Date.now() + 3600_000));
    return null;
  } catch (e) {
    return e.message;
  }
}

export async function preflight({ config, server, fetchImpl = fetch, gmailCheck = gmailWorks, needsGmail = true }) {
  const missing = [];
  if (!config.email) missing.push('your job-site email: add accounts.email to private/config.json');
  if (!existsSync(config.gmailFile)) missing.push(`the read-only Gmail token: ${config.gmailFile} is missing (README, Gmail setup)`);
  let up = false;
  try {
    const r = await fetchImpl(`${server}/test`, { signal: AbortSignal.timeout(5000) });
    up = r.ok && (await r.json()).status === 'success';
  } catch { /* not answering */ }
  if (!up) missing.push(`the Job Apply server at ${server} is not answering: start Job Apply`);
  // Without a working token no verification email can be read, so a new account would be left unverified. Needed only
  // when a posting's site has no verified account yet (needsGmail); a saved, verified account signs in without email.
  if (!missing.length && needsGmail) {
    const problem = await gmailCheck(config.gmailFile);
    if (problem) {
      const said = problem.replace(/\s*Run gmail-setup again\.?$/, '').replace(/\.$/, '');
      missing.push(`a working Gmail token: ${said}. Set it up again: node accounts/src/cli.js gmail-setup`);
    }
  }
  return missing;
}
