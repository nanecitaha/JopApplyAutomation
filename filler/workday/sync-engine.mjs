// Copies the page-by-page filler's engine into the extension (filler/workday/engine/), so Smart Filler fills Workday
// exactly the way the server's filler does (docs/phase-3-workday.md). Run after changing any of these files in
// smart-filler/src:
//   node filler/workday/sync-engine.mjs
// filler/workday/test/workday.test.js fails when a copy differs from its source.
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ENGINE = ['engine.js', 'page.js', 'recovery.js', 'audit.js', 'answers.js'];

const here = dirname(fileURLToPath(import.meta.url));
export const FROM = join(here, '..', '..', 'smart-filler', 'src');
export const TO = join(here, 'engine');

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(TO, { recursive: true });
  for (const file of ENGINE) copyFileSync(join(FROM, file), join(TO, file));
  console.log(`Copied ${ENGINE.length} files into filler/workday/engine.`);
}
