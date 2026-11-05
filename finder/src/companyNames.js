import { applyCompanyNames, boardsMissingCompany, saveCompanyName } from './db.js';
import { parsePosting } from './fetchPosting.js';
import { HEADERS, HttpError } from './http.js';

const DELAY_MS = 400;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Reads each unnamed company's real name once, from the page data of one of its job pages, and remembers it.
// A board whose page can't be read stays unnamed (the board name is shown instead) and is tried again next run.
export async function resolveCompanyNames({ db, bigTech, fetchImpl = fetch, sleep = wait, now = () => new Date() }) {
  applyCompanyNames(db, bigTech);
  const resolved = [];
  const failed = [];
  for (const { ats, board, url } of boardsMissingCompany(db)) {
    try {
      const res = await fetchImpl(url, { headers: { ...HEADERS, accept: 'text/html' }, redirect: 'follow' });
      if (!res.ok) throw new HttpError(`HTTP ${res.status}`, res.status);
      const company = parsePosting(await res.text(), url).company;
      if (!company) throw new Error('no company name on the page');
      saveCompanyName(db, ats, board, company, now());
      resolved.push(`${ats}/${board} = ${company}`);
    } catch (e) {
      failed.push(`${ats}/${board}: ${e.message}`);
    }
    await sleep(DELAY_MS);
  }
  applyCompanyNames(db, bigTech);
  return { resolved, failed };
}
