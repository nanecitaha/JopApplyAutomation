// Functions Smart Filler runs inside a search page (chrome.scripting.executeScript sends their source, so each one stands
// alone: no imports, no outside names).

// A check or a wall the person has to deal with themselves. Smart Filler stops at once and never tries to get past it.
export function pageCheck() {
  const text = (document.body?.innerText || '').slice(0, 6000);
  const frame = document.querySelector('iframe[src*="captcha" i], iframe[title*="challenge" i], iframe[src*="challenge" i], #captcha-internal, [id*="captcha" i]');
  if (frame) return { blocked: true, reason: 'a check (CAPTCHA)' };
  if (/verify (that )?you( a|'|’)?re (a )?human|security verification|unusual activity|let'?s do a quick security check|are you a robot/i.test(text)) {
    return { blocked: true, reason: 'a security check' };
  }
  if (/you('|’)ve reached the (weekly|commercial use|search) limit/i.test(text)) return { blocked: true, reason: 'a search limit' };
  return { blocked: false };
}

// LinkedIn's next result page, the way the server's crawler pages (crawlers/linkedin.js nextPage), inside the page:
// the numbered "Page N" buttons of the newer layout, else the older Next button. Returns whether it moved.
export function nextLinkedInPage() {
  const current = document.querySelector('button[aria-label^="Page "][aria-current="true"]');
  const number = Number((/^Page (\d+)$/.exec(current?.getAttribute('aria-label') || '') || [])[1]);
  if (number) {
    const following = document.querySelector(`button[aria-label="Page ${number + 1}"]`);
    if (!following || following.offsetParent === null) return false;
    following.click();
    return true;
  }
  const bars = document.querySelectorAll('.jobs-search-results-list__pagination, .jobs-search-pagination, .artdeco-pagination');
  for (const bar of bars) {
    const next = [...bar.querySelectorAll('button')].find((b) => /^(next|next page)$/i.test((b.getAttribute('aria-label') || b.innerText || '').trim()));
    if (next && !next.disabled && next.getAttribute('aria-disabled') !== 'true') {
      next.click();
      return true;
    }
  }
  return false;
}
