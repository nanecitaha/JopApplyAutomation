import { readFileSync } from 'node:fs';
import * as gemini from './providers/gemini.js';
import * as ollama from './providers/ollama.js';

const PROVIDERS = { gemini, ollama };

// The prompt asks for one comma-separated line; tolerate code fences, bullets and line breaks anyway.
export function parseKeywordLine(raw) {
  const flat = raw.replace(/```[a-z]*/gi, '').replace(/\s*\n+\s*/g, ', ');
  const seen = new Set();
  const keywords = [];
  for (const part of flat.split(',')) {
    const keyword = part.trim().replace(/^[-*•]\s*/, '');
    const key = keyword.toLowerCase();
    if (keyword && !seen.has(key)) {
      seen.add(key);
      keywords.push(keyword);
    }
  }
  return keywords;
}

// `complete` can be injected, which is how tests (and any future provider) plug in.
export async function extractKeywords({ posting, config, providerName = config.provider, complete }) {
  const impl = complete ?? PROVIDERS[providerName]?.complete;
  if (!impl) throw new Error(`Unknown provider "${providerName}". Use one of: ${Object.keys(PROVIDERS).join(', ')}.`);

  const system = readFileSync(config.keywordPrompt, 'utf8');
  const user = [posting.title && `Job title: ${posting.title}`, posting.text].filter(Boolean).join('\n\n');
  const providerConfig = config.providers[providerName] ?? {};
  const raw = await impl({ system, user, config: providerConfig });

  const keywords = parseKeywordLine(raw);
  if (keywords.length < 3) {
    throw new Error(`The model did not return a keyword line. Raw output: ${raw.slice(0, 300)}`);
  }
  return { keywords, provider: providerName, model: providerConfig.model ?? null };
}
