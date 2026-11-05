import { basename } from 'node:path';
import { matchBigTech } from './bigTech.js';
import { extractExtras } from './extras.js';
import { extractKeywords, parseKeywordLine } from './extractKeywords.js';
import { createJobFolder, findExisting, folderName, jobId } from './folder.js';
import { renderKeywordsTxt } from './renderKeywords.js';
import { keywordCoverage, readDocxText } from './resume.js';

function localDate(now) {
  return now.toLocaleDateString('en-CA');
}

// One job in, one folder out. `keywordsOverride` skips the model (paste a line made elsewhere).
export async function processJob({ config, bigTech, posting, company, title, keywordsOverride, providerName, complete, force = false, now = new Date() }) {
  const jobCompany = company ?? posting.company;
  const jobTitle = title ?? posting.title;
  const missing = [!jobCompany && '--company', !jobTitle && '--title'].filter(Boolean);
  if (missing.length) throw new Error(`Could not determine the company/title from the posting. Pass ${missing.join(' and ')}.`);

  const id = jobId({ url: posting.url, text: posting.text });
  const existing = findExisting(config.outputDir, id);
  if (existing && !force) return { existing, id };

  const extraction = keywordsOverride
    ? { keywords: parseKeywordLine(keywordsOverride), provider: 'manual', model: null }
    : await extractKeywords({ posting: { ...posting, title: jobTitle }, config, providerName, complete });

  let coverage = null;
  let resumeNote = '';
  try {
    coverage = keywordCoverage(extraction.keywords, readDocxText(config.masterResume));
  } catch (e) {
    resumeNote = `Not computed: ${e.message}`;
  }

  const bigTechMatch = matchBigTech(jobCompany, bigTech);
  const job = {
    id,
    url: posting.url ?? null,
    source: posting.source ?? 'pasted',
    company: jobCompany,
    title: jobTitle,
    location: posting.location ?? null,
    postedAt: posting.postedAt ?? null,
    updatedAt: posting.updatedAt ?? null,
    createdAt: now.toISOString(),
    status: bigTechMatch ? 'manual_priority' : 'new',
    flags: bigTechMatch ? ['big-tech'] : [],
    bigTech: bigTechMatch,
    resume: basename(config.masterResume),
    provider: extraction.provider,
    model: extraction.model,
    keywordCount: extraction.keywords.length,
    gapCount: coverage?.gaps.length ?? null,
    applyMode: null,
  };

  const keywordsTxt = renderKeywordsTxt({ job, keywords: extraction.keywords, extras: extractExtras(posting.text), coverage, resumeNote });
  const name = existing ? basename(existing) : folderName({ date: localDate(now), company: jobCompany, title: jobTitle, id });
  const dir = createJobFolder({ outputDir: config.outputDir, name, masterResume: config.masterResume, keywordsTxt, job });
  return { dir, job };
}
