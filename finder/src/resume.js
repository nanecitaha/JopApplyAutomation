import { execFileSync } from 'node:child_process';
import { extname } from 'node:path';
import { decodeEntities } from './fetchPosting.js';

// A .docx is a zip; the visible text lives in word/document.xml.
export function readDocxText(path) {
  if (extname(path).toLowerCase() !== '.docx') {
    throw new Error(`Résumé gap check needs a .docx, got ${extname(path) || 'no extension'}.`);
  }
  const xml = execFileSync('unzip', ['-p', path, 'word/document.xml'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return decodeEntities(
    xml
      .replace(/<w:tab\b[^>]*\/>/g, '\t')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<[^>]+>/g, ''),
  );
}

function normalize(s) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9+#.\s]/g, ' ')
    .replace(/\.+(?=\s|$)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// A slash group like "Bazel/Pants/Buck" counts as covered when any one alternative appears in the résumé.
export function keywordCoverage(keywords, resumeText) {
  const haystack = ` ${normalize(resumeText)} `;
  const covered = [];
  const gaps = [];
  for (const keyword of keywords) {
    const alternatives = keyword.split('/').map(normalize).filter(Boolean);
    const found = alternatives.some((alt) => haystack.includes(` ${alt} `));
    (found ? covered : gaps).push(keyword);
  }
  return { covered, gaps };
}
