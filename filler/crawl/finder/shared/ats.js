// Shared by the Node CLI and the browser extension: keep it free of Node and chrome.* APIs.
const ATS_RULES = [
  { ats: 'greenhouse', host: /(^|\.)greenhouse\.io$/ },
  { ats: 'lever', host: /(^|\.)lever\.co$/ },
  { ats: 'ashby', host: /(^|\.)ashbyhq\.com$/ },
  { ats: 'workday', host: /\.(myworkdayjobs|myworkdaysite)\.com$/ },
  { ats: 'icims', host: /(^|\.)icims\.com$/ },
  { ats: 'smartrecruiters', host: /(^|\.)smartrecruiters\.com$/ },
  { ats: 'workable', host: /(^|\.)workable\.com$/ },
  { ats: 'bamboohr', host: /(^|\.)bamboohr\.com$/ },
  { ats: 'jobvite', host: /(^|\.)jobvite\.com$/ },
  { ats: 'taleo', host: /(^|\.)taleo\.net$/ },
  { ats: 'successfactors', host: /(^|\.)successfactors\.(com|eu)$/ },
  { ats: 'oracle', host: /(^|\.)oraclecloud\.com$/ },
  { ats: 'paylocity', host: /(^|\.)paylocity\.com$/ },
  { ats: 'recruitee', host: /(^|\.)recruitee\.com$/ },
  { ats: 'breezy', host: /(^|\.)breezy\.hr$/ },
  { ats: 'teamtailor', host: /(^|\.)teamtailor\.com$/ },
  { ats: 'rippling', host: /(^|\.)rippling\.com$/ },
  { ats: 'dayforce', host: /(^|\.)dayforcehcm\.com$/ },
  { ats: 'adp', host: /(^|\.)adp\.com$/ },
  { ats: 'ultipro', host: /(^|\.)ultipro\.com$/ },
];

// Job boards are not employer ATSs: they are listed so they show up in the tally, but get their own category.
const BOARD_RULES = [
  { ats: 'linkedin', host: /(^|\.)linkedin\.com$/, path: /^\/jobs\// },
  { ats: 'indeed', host: /(^|\.)indeed\.com$/ },
];

// Returns { ats, category: 'ats' | 'board', host } or null. A bare host (marketing homepage) is never a job link.
export function classifyUrl(href) {
  let url;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol) || url.pathname === '/') return null;
  const host = url.hostname.toLowerCase();
  const ats = ATS_RULES.find((rule) => rule.host.test(host));
  if (ats) return { ats: ats.ats, category: 'ats', host };
  const board = BOARD_RULES.find((rule) => rule.host.test(host) && (!rule.path || rule.path.test(url.pathname)));
  return board ? { ats: board.ats, category: 'board', host } : null;
}
