import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { canonicalUrl } from './shared/capture.js';

export { canonicalUrl };

export function slug(s, max = 40) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');
}

// The id comes from the job URL (or the text when there is none), so reprocessing a job finds the same folder.
export function jobId({ url, text }) {
  return createHash('sha1').update(url ? canonicalUrl(url) : text).digest('hex').slice(0, 8);
}

export function folderName({ date, company, title, id }) {
  return `${date}_${slug(company)}_${slug(title)}_${id}`;
}

export function findExisting(outputDir, id) {
  if (!existsSync(outputDir)) return null;
  const match = readdirSync(outputDir).find((name) => name.endsWith(`_${id}`));
  return match ? join(outputDir, match) : null;
}

export function createJobFolder({ outputDir, name, masterResume, keywordsTxt, job }) {
  const dir = join(outputDir, name);
  mkdirSync(dir, { recursive: true });
  copyFileSync(masterResume, join(dir, basename(masterResume)));
  writeFileSync(join(dir, 'keywords.txt'), keywordsTxt);
  writeFileSync(join(dir, 'job.json'), `${JSON.stringify(job, null, 2)}\n`);
  return dir;
}
