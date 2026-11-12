// Authentication recovery exposes only status/error text, never credentials.
export async function needsEmailVerification(saved, result, repair) {
  if (result.ok) return false;
  if (result.verify) return true;
  if (!repair || !['created', 'verification_pending'].includes(saved.status)) return false;
  const decision = await repair({ question: 'New account returned to sign in but credentials were refused',
    kind: 'account-state', original: 'Check verification email once for an unconfirmed new account. Do not reset passwords or retry credentials blindly.',
    value: saved.status, error: String(result.reason || '').slice(0, 500),
    constraints: {}, options: ['verify_email', 'stop'], history: [] });
  return decision?.action === 'set' && decision.value === 'verify_email';
}

export function plainUrl(value) {
  const text = String(value || '').trim();
  return /^\[[^\]]*\]\((https?:\/\/[^\s]+)\)$/.exec(text)?.[1] || text;
}

// Some Workday sites answer a sign-up for an email that already has an account exactly like a new sign-up: back to
// Sign In, no error, no email. The new password then doesn't work. So when a password from our own sign-up (one that
// only returned to Sign In) is refused, the account most likely existed already.
// How long to look in Gmail for a new account's verification email before deciding it isn't coming. Workday's emails
// often take a few minutes; at 30 seconds, brand-new accounts (SchoolsFirst, Alight) were taken for existing ones and
// their sites put on hold.
export const VERIFY_EMAIL_WAIT_MS = 180_000;

export const LIKELY_EXISTS = 'This email probably already has an account on this site: the sign-up went straight back to Sign In with no email, and the new password was refused. Sign in with your own password or use "Forgot your password?", then run this again.';
export function likelyExisting(saved, result) {
  if (!saved || result.ok || result.verify) return false;
  return saved.status === 'exists' || (saved.status === 'verification_pending' && /^Signup returned to Sign In/.test(saved.reason || ''));
}
