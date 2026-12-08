// Acceptance tests for 20261208-armed-forces-state-protected (bug fix): Workday's US State list contains "Armed Forces
// Americas / Europe / Pacific", so the protected-question check read the options, found "armed forces", and treated
// State like a veteran question. The filler then stopped with "no offered choice means your saved answer" instead of
// using the ordinary same-meaning step.
//
// These call the real check (isProtected and classifyQuestion) in both copies: smart-filler/src/recovery.js and the
// extension's filler/workday/engine/recovery.js. Nothing is mocked; no page, site, server or AI is involved. The live
// end-to-end check (State shows California at Review) is `npm run test:workday-live`, per the owner's Workday rule.
//
// Real input: the State options below are exactly the list Workday showed, as recorded in filler_fields (rows 3218,
// 3290, ... question "State", listbox, status "left"); it is the public US state list, no personal data.
//
// Run: .claude/scripts/run-one-test.sh smart-filler/test/acceptance-20261208-armed-forces-state-protected.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as smartFiller from '../src/recovery.js';
import * as extension from '../../filler/workday/engine/recovery.js';

const COPIES = [['smart-filler/src/recovery.js', smartFiller], ['filler/workday/engine/recovery.js', extension]];

// The exact field from intent.md's reproduction.
const REPRO_STATE = { question: 'State', options: ['Alabama', 'Alaska', 'American Samoa', 'Arizona', 'Arkansas', 'Armed Forces Americas', 'Armed Forces Europe', 'Armed Forces Pacific', 'California'] };

// The list as Workday showed it on the owner's runs (recorded in filler_fields).
const RECORDED_STATE = { question: 'State', options: ['Alabama', 'Alaska', 'American Samoa', 'Arizona', 'Arkansas', 'Armed Forces Americas', 'Armed Forces Europe', 'Armed Forces Pacific', 'California', 'Colorado', 'Connecticut', 'Delaware', 'District of Columbia', 'Florida', 'Georgia', 'Guam', 'Hawaii', 'Idaho', 'Illinois', 'Indiana', 'Iowa', 'Kansas', 'Kentucky', 'Louisiana', 'Maine', 'Maryland', 'Massachusetts', 'Michigan', 'Minnesota', 'Mississippi'] };

for (const [name, { isProtected, classifyQuestion }] of COPIES) {
  test(`test_ac1_state_list_is_ordinary (${name})`, () => {
    // The reproduction must print "isProtected: false  classifyQuestion: ordinary".
    const line = `isProtected: ${isProtected(REPRO_STATE)}  classifyQuestion: ${classifyQuestion(REPRO_STATE)}`;
    assert.equal(line, 'isProtected: false  classifyQuestion: ordinary');
  });

  test(`test_ac1_recorded_workday_state_list_is_ordinary (${name})`, () => {
    assert.equal(isProtected(RECORDED_STATE), false, 'State with the recorded Workday list must not be protected');
    assert.equal(classifyQuestion(RECORDED_STATE), 'ordinary');
  });

  test(`test_ac2_armed_forces_veteran_question_stays_identity (${name})`, () => {
    const field = { question: 'Are you a veteran or active member of the United States Armed Forces?', options: ['Yes', 'No'] };
    assert.equal(isProtected(field), true);
    assert.equal(classifyQuestion(field), 'identity');
  });

  test(`test_ac3_veteran_status_stays_protected (${name})`, () => {
    const field = { question: 'Veteran status', options: ['I am not a protected veteran', 'I identify as one or more of the classifications of protected veteran'] };
    assert.equal(isProtected(field), true);
  });
}
