import { test } from 'node:test';
import assert from 'node:assert/strict';
import { M, bankAnswer } from '../src/answers.js';

const bank = () => {
  const b = M.seedBank().entries;
  b.phone.answer = '(555) 555-0123';
  b.address.answer = '1 Test St';
  b.first_name.answer = 'Testy';
  return b;
};

test('an explicit instruction to enter today’s date uses today without inferring applicant dates', () => {
  const question = "Acknowledgement: If there are any changes in the responses provided herein, you will promptly share those updates with your assigned recruiter. Please acknowledge this by entering today's date.";
  const d = new Date();
  const expected = `${String(d.getMonth()+1).padStart(2,'0')}/${String(d.getDate()).padStart(2,'0')}/${d.getFullYear()}`;
  assert.deepEqual(bankAnswer({ question, kind:'text' }, {}), { answer:expected, source:'today', kind:'exact' });
  assert.equal(bankAnswer({ question:'Were you employed as of today’s date?', kind:'text' }, {}), null);
  assert.equal(bankAnswer({ question:'Please provide your graduation date.', kind:'date' }, {}), null);
});

test('a phone extension, middle name or second address line never takes a look-alike answer', () => {
  for (const question of ['Phone Extension', 'Middle Name', 'Address Line 2']) assert.equal(bankAnswer({ question, kind: 'text' }, bank()), null, question);
  assert.equal(bankAnswer({ question: 'Phone Number', kind: 'text' }, bank()).answer, '(555) 555-0123');
});

test('a date field takes only a whole date from the bank, never a saved date piece', () => {
  const b = bank();
  const add = (id, q, answer) => { b[id] = { id, q, aliases: [M.normalize(q)], notAliases: [], answer, hints: [], verify: false, options: [], uses: 1 }; };
  add('piece', 'Start Date - Date Day', '31');
  assert.equal(bankAnswer({ question: 'What is your desired start date?', kind: 'date' }, b), null);
  b.start_date.answer = '12/01/2026'; // the standard start-date entry, given a whole date
  assert.equal(bankAnswer({ question: 'Available start date', kind: 'date' }, b).answer, '12/01/2026');
});
