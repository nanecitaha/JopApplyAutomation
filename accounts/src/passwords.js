// The Web Crypto random source: the same in Node and in Chrome, where Smart Filler runs a copy of the account creator
// (filler/workday/accounts/, docs/site-accounts.md). A whole number from 0 to n - 1, without bias.
function randomInt(n) {
  const limit = Math.floor(0x100000000 / n) * n;
  const box = new Uint32Array(1);
  for (;;) {
    globalThis.crypto.getRandomValues(box);
    if (box[0] < limit) return box[0] % n;
  }
}

// A new random password for each site. The default passes the usual rules everywhere (Workday: 8+ characters with
// upper, lower, number and special): 16 characters, at least 2 of each kind, only specials sites accept.
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const DIGIT = '23456789';
const SPECIAL = '!@#$%';
const DEFAULT_LENGTH = 16;

const pickFrom = (set) => set[randomInt(set.length)];

export function generatePassword(rules = {}) {
  const min = Math.max(rules.min ?? 8, 8);
  const max = rules.max ?? 64;
  const length = Math.max(Math.min(DEFAULT_LENGTH, max), Math.min(min, max));
  const kinds = [UPPER, LOWER, DIGIT, ...(rules.noSpecial ? [] : [SPECIAL])];
  const each = length >= kinds.length * 2 ? 2 : 1;
  const chars = kinds.flatMap((k) => Array.from({ length: each }, () => pickFrom(k)));
  const all = kinds.join('');
  while (chars.length < length) chars.push(pickFrom(all));
  for (let i = chars.length - 1; i > 0; i--) { const j = randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  let out = chars.join('');
  // No character three times in a row ("aaa"), which some sites refuse.
  while (/(.)\1\1/.test(out)) out = out.replace(/(.)\1\1/, (m, c) => c + c + pickFrom(all.replace(c, '')));
  return out;
}

// Rules a site states in words, from the hint next to the password box or the error after a refusal.
export function readRules(text = '', { minLength, maxLength } = {}) {
  const t = String(text).replace(/\s+/g, ' ');
  const rules = {};
  const num = (re) => { const m = re.exec(t); return m ? Number(m.slice(1).find(Boolean)) : null; };
  const between = /between (\d+) (?:and|to) (\d+) characters|(\d+)\s*(?:-|–|to)\s*(\d+) characters/i.exec(t);
  if (between) { rules.min = Number(between[1] || between[3]); rules.max = Number(between[2] || between[4]); }
  const min = num(/(?:minimum|min\.?) (?:of )?(\d+) characters|at least (\d+) characters|(\d+) or more characters|(\d+)\+ characters|must be (\d+) characters/i);
  const max = num(/(?:maximum|max\.?) (?:of )?(\d+) characters|no (?:more|longer) than (\d+) characters|(\d+) characters or (?:fewer|less)|up to (\d+) characters|cannot exceed (\d+)/i);
  if (min) rules.min = min;
  if (max) rules.max = max;
  if (/(?:no|not (?:contain|include|use)|cannot (?:contain|include)|can't (?:contain|include)|without|must not (?:contain|include)) (?:any )?special characters|only letters and (?:numbers|digits)|alphanumeric only/i.test(t)) rules.noSpecial = true;
  if (minLength > 0) rules.min = Math.max(rules.min ?? 0, minLength);
  if (maxLength > 0 && maxLength < 1000) rules.max = Math.min(rules.max ?? Infinity, maxLength);
  return rules;
}

// A refusal that is about the password, so a different password may pass.
export const PASSWORD_ERROR = /password/i;
