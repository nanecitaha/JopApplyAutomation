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
