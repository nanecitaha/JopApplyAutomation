// Tier 1, ID numbers (owner's rule, 2026-11-24, CLAUDE.md "Answers by tier"): a form field that asks for an ID number
// is never filled, never saved to the bank and never sent to the AI; the owner fills it, and Auto Submit holds the
// application. The extension decides this with its sensitive-field list (filler/lib/match.js, JAFMatch.SENSITIVE), and
// Smart Filler uses the same list (isPrivateId in src/answers.js, also copied into the Workday engine).
//
// Review of PR #41, finding 2 (work item 20261124-injection-skip-invent-answers, 2026-11-26): the list missed other
// countries' national ID numbers, bank numbers and plain "ID number" fields. Today a Social Security Number field is
// left for the owner, but a Social Insurance Number field is filled with the saved answer, and with nothing saved it
// goes to the AI. The labels are the ones real application forms print: Canada's Social Insurance Number (SIN), the
// UK's National Insurance number, an IBAN for payroll, India's Aadhaar number, and the plain ID number fields of many
// countries' forms (Sweden's "Personal identity number"). Nothing here opens a browser or calls the AI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { bankAnswer, isPrivateId } from '../src/answers.js';

createRequire(import.meta.url)('../../filler/lib/match.js'); // the extension's own file (answers.js loads the same one)
const M = globalThis.JAFMatch;

const ID_NUMBERS = ['Social Insurance Number', 'National Insurance number', 'SIN', 'IBAN', 'Aadhaar number', 'ID number',
  'Identification number', 'Personal identity number'];
// Ordinary questions that share letters with those labels: "Since" starts with "sin", "did" ends in "id", the identity
// here is a brand's, and a yes-or-no license question does not ask for the license number.
const ORDINARY = ["Do you have a valid driver's license?", 'Since when have you used C#?', 'How did you hear about us?',
  'Business identity and brand experience?'];
const field = (question) => ({ question, kind: 'text' });

test('AC-4 tier 1 ID numbers of other countries and banks are on the extension sensitive-field list, ordinary questions are not', () => {
  assert.deepEqual(ID_NUMBERS.filter((q) => !M.SENSITIVE.test(q)), [], 'ID number fields the extension would fill or send to the AI');
  assert.deepEqual(ORDINARY.filter((q) => M.SENSITIVE.test(q)), [], 'ordinary questions held back as ID numbers');
});

test('AC-4 tier 1 Smart Filler never fills a SIN, IBAN, Aadhaar or other ID number field, even from a saved answer', () => {
  // A saved answer for each, as if the owner had once typed it into a form.
  const bank = M.seedBank().entries;
  ID_NUMBERS.forEach((q, i) => {
    bank[`id_${i}`] = { id: `id_${i}`, q, aliases: [M.normalize(q)], notAliases: [], answer: `SECRET-${i}`, hints: [], verify: false,
      options: [], uses: 1 };
  });
  assert.deepEqual(ID_NUMBERS.filter((q) => bankAnswer(field(q), bank)?.answer), [], 'ID number fields Smart Filler fills from the bank');
  assert.deepEqual(ID_NUMBERS.filter((q) => !isPrivateId(field(q))), [], 'ID number fields Smart Filler does not treat as private');
  assert.deepEqual(ORDINARY.filter((q) => isPrivateId(field(q))), [], 'ordinary questions held back as ID numbers');
});
