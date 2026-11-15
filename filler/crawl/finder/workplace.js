// Maps a site's own label to remote / hybrid / onsite / unknown. Nothing is guessed from the description.
export function workplaceFrom(label) {
  const t = String(label ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (t === 'remote') return 'remote';
  if (t === 'hybrid') return 'hybrid';
  if (['onsite', 'inperson'].includes(t)) return 'onsite';
  return 'unknown';
}

// Greenhouse's API has no work-mode field; a location that itself says "Remote" is the site's own label.
export const workplaceFromLocation = (location) => (/\bremote\b/i.test(location ?? '') ? 'remote' : 'unknown');
