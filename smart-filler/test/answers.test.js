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

test('a phone extension, middle name or second address line never takes a look-alike answer', () => {
  for (const question of ['Phone Extension', 'Middle Name', 'Address Line 2']) assert.equal(bankAnswer({ question, kind: 'text' }, bank()), null, question);
  assert.equal(bankAnswer({ question: 'Phone Number', kind: 'text' }, bank()).answer, '(555) 555-0123');
});
