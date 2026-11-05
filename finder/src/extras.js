// Details the keyword prompt deliberately leaves out. Pattern-matched, so no model call and no cost.
const PATTERNS = {
  years: /\b\d+\s*\+?\s*(?:[-–]\s*\d+\s*)?(?:years?|yrs?)\b/i,
  education: /\b(?:bachelor|master'?s|ph\.?d|doctorate|associate'?s? degree|degree|diploma)\b|\b(?:BS|MS|BA|MBA)\b/,
  certifications: /\b(?:certif\w+|licen[sc]e\w*|CISSP|PMP|Security\+)\b/i,
  clearance: /\b(?:clearance|TS\/SCI|top secret|polygraph|public trust)\b/i,
  citizenship: /\b(?:citizen\w*|work authori[sz]ation|authori[sz]ed to work|sponsorship|visa|green card)\b/i,
  workModel: /\b(?:remote|hybrid|on-?site|relocat\w+)\b/i,
  salary: /\$\s?\d[\d,]*(?:\.\d+)?\s?[kK]?(?:\s*(?:-|–|to)\s*\$?\s?\d[\d,]*(?:\.\d+)?\s?[kK]?)?/,
  schedule: /\b(?:full[- ]time|part[- ]time|contract(?:or)?|shifts?|on-?call|weekends?|travel\w*)\b/i,
};

const MAX_SNIPPET = 240;
const MAX_PER_CATEGORY = 6;

function snippets(text) {
  return text
    .split('\n')
    .flatMap((line) => (line.length > MAX_SNIPPET ? line.split(/(?<=[.!?])\s+/) : [line]))
    .map((s) => s.replace(/^[*\-•]\s*/, '').trim())
    .filter(Boolean);
}

export function extractExtras(text) {
  const units = snippets(text);
  const extras = {};
  for (const [category, pattern] of Object.entries(PATTERNS)) {
    const hits = [...new Set(units.filter((u) => pattern.test(u)).map((u) => u.slice(0, MAX_SNIPPET)))];
    extras[category] = hits.slice(0, MAX_PER_CATEGORY);
  }
  return extras;
}
