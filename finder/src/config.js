import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// Paths in config.json are relative to the config file itself.
export function loadConfig(path = resolve(ROOT, 'config.json')) {
  const config = JSON.parse(readFileSync(path, 'utf8'));
  const base = dirname(path);
  return {
    ...config,
    masterResume: resolve(base, config.masterResume),
    keywordPrompt: resolve(base, config.keywordPrompt),
    bigTechFile: resolve(base, config.bigTechFile),
    outputDir: resolve(base, config.outputDir),
    dbPath: resolve(base, config.dbPath),
    crawl: { ...config.crawl, profileDir: resolve(base, config.crawl.profileDir) },
    root: ROOT,
  };
}

export function loadBigTech(config) {
  return JSON.parse(readFileSync(config.bigTechFile, 'utf8'));
}
