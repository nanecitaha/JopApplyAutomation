// Copies the finder's page-reading and board-list code into the extension (filler/crawl/finder/), so Smart Filler reads
// pages exactly the way the server's crawler does. Run after changing any of these files in finder/src:
//   node filler/crawl/sync-finder.mjs
// finder/test/extension-copy.test.js fails when a copy differs from its source.
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SHARED = ['crawlers/index.js', 'crawlers/linkedin.js', 'crawlers/greenhouseMy.js', 'crawlers/hiringcafe.js', 'workplace.js', 'adapters.js',
  'fetchPosting.js', 'http.js', 'boards.js', 'shared/ats.js', 'shared/capture.js', 'shared/page.js'];

const here = dirname(fileURLToPath(import.meta.url));
const from = join(here, '..', '..', 'finder', 'src');
const to = join(here, 'finder');

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const file of SHARED) {
    mkdirSync(dirname(join(to, file)), { recursive: true });
    copyFileSync(join(from, file), join(to, file));
  }
  console.log(`Copied ${SHARED.length} files into filler/crawl/finder.`);
}
