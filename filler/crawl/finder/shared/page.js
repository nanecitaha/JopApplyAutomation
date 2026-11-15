// These run inside the page via chrome.scripting.executeScript, so each one must be fully self-contained.

// Every link's absolute URL plus the page source; all filtering happens outside the page.
export function collectHrefs() {
  return {
    pageUrl: location.href,
    hrefs: [...document.querySelectorAll('a[href]')].map((a) => a.href),
    html: document.documentElement.outerHTML,
  };
}

// One "scroll for more" step: click a "Load more" button if there is one, then scroll the results container to its end.
export function scrollStep() {
  const more = [...document.querySelectorAll('button, [role="button"]')].find((b) => /^(load|show|see) more( jobs| results)?$/i.test((b.textContent || '').trim()));
  more?.click();
  // The results list may scroll inside its own container rather than the window.
  const scrollers = [...document.querySelectorAll('div, main, section, ul')].filter(
    (el) => el.scrollHeight > el.clientHeight + 100 && /(auto|scroll)/.test(getComputedStyle(el).overflowY),
  );
  const target = [document.scrollingElement, ...scrollers].filter(Boolean).sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
  target?.scrollTo({ top: target.scrollHeight });
  return { clicked: Boolean(more), scrolled: Boolean(target) };
}

// Markup facts about the Apply controls, to paste back when no link is found.
export function describePage() {
  const tagOf = (el) => el.outerHTML.slice(0, el.outerHTML.indexOf('>') + 1).slice(0, 300);
  const applyControls = [...document.querySelectorAll('a, button, [role="button"]')]
    .filter((el) => /\bapply\b/i.test(el.textContent || '') && (el.textContent || '').trim().length < 60)
    .slice(0, 12)
    .map((el) => {
      const chain = [];
      for (let p = el.parentElement; p && chain.length < 3; p = p.parentElement) chain.push(`${p.tagName.toLowerCase()}.${String(p.className).slice(0, 60)}`);
      return `${tagOf(el)}  <-  ${chain.join(' < ')}`;
    });
  const prefixes = {};
  for (const a of document.querySelectorAll('a[href]')) {
    try {
      const u = new URL(a.href);
      const key = `${u.hostname}/${u.pathname.split('/')[1] ?? ''}`;
      prefixes[key] = (prefixes[key] ?? 0) + 1;
    } catch {
      // Ignore unparsable hrefs.
    }
  }
  return JSON.stringify(
    {
      page: location.origin + location.pathname,
      nextDataChars: document.getElementById('__NEXT_DATA__')?.textContent.length ?? null,
      linkPrefixes: Object.entries(prefixes).sort((a, b) => b[1] - a[1]).slice(0, 10),
      applyControls,
    },
    null,
    2,
  );
}
