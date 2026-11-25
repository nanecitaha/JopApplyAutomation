"""Acceptance tests for 20261123-looser-ai-answers (server side): which questions the AI may answer.

Run: .claude/scripts/run-one-test.sh server/test_acceptance_20261123_looser_ai_answers.py

Real code under test: ai.classify_question and ai.repair_field. Only the paid Anthropic API (ai.call_model) is replaced
by a stand-in model; it is told what to answer by each test, so the tests check what the server lets through and what it
never asks. Nothing touches a real site. The questions are hand-made, in the wording of a Workday form.
"""
import json
import unittest
from unittest.mock import patch

import ai

GENDER = 'Please select your gender.'
THREE = ['Female', 'Male', 'Undisclosed']


def model(value, action='select'):
    return patch.object(ai, 'call_model', return_value=json.dumps(
        {'action': action, 'target': 't1', 'value': value, 'reason': 'test', 'match': 'closest'}))


def field(question, original='', options=None, kind='select', **kw):
    return {'target': 't1', 'action': 'select' if options else 'fill', 'question': question, 'kind': kind,
            'original': original, 'options': options or [], 'value': '', **kw}


class Classify(unittest.TestCase):
    def test_ac1_questions_fall_in_three_groups(self):
        for q in (GENDER, 'Are you Hispanic or Latino?', 'Veteran status', 'Disability status', 'What are your pronouns?'):
            self.assertEqual(ai.classify_question(q, []), 'identity', q)
        for q in ('Are you legally authorized to work in the US?', 'Will you require visa sponsorship?',
                  'Desired salary', 'I agree to the terms and conditions', 'Social security number',
                  'Have you ever been convicted of a crime?', 'Date of birth'):
            self.assertEqual(ai.classify_question(q, []), 'strict', q)
        for q in ('How did you hear about us?', 'Why do you want to work here?'):
            self.assertEqual(ai.classify_question(q, []), 'ordinary', q)


class Repair(unittest.TestCase):
    def test_ac1_saved_prefer_not_to_say_picks_undisclosed(self):
        with model('Undisclosed') as call:
            r = ai.repair_field(None, field(GENDER, 'Prefer not to say', THREE))
        call.assert_called_once()
        self.assertEqual((r['action'], r['value'], r.get('match'), r.get('source')), ('select', 'Undisclosed', 'closest', 'closest-match'))

    def test_ac2_saved_male_never_yields_another_choice(self):
        with model('Female'):
            r = ai.repair_field(None, field(GENDER, 'Male', THREE))
        self.assertNotEqual(r.get('value'), 'Female')
        self.assertEqual(r['action'], 'stop')

    def test_ac3_ac4_identity_with_nothing_saved_never_asks_the_ai(self):
        with model('Male') as call:
            r = ai.repair_field(None, field(GENDER, '', THREE))
        call.assert_not_called()
        self.assertEqual(r['action'], 'stop')
        self.assertEqual(r['value'], '')

    def test_ac5_ordinary_question_with_nothing_saved_gets_an_ai_guess(self):
        with model('Job board', action='fill') as call:
            r = ai.repair_field(None, field('How did you hear about us?', '', kind='text'))
        call.assert_called_once()
        self.assertEqual((r['action'], r['value'], r.get('source')), ('fill', 'Job board', 'ai-guess'))

    def test_ac6_ac7_strict_questions_with_nothing_saved_never_ask_the_ai(self):
        for q, opts in (('Are you legally authorized to work in the US?', ['Yes', 'No']),
                        ('Will you now or in the future require sponsorship?', ['Yes', 'No']),
                        ('Desired salary', None), ('I agree to the terms and conditions', ['Yes', 'No']),
                        ('Have you ever been convicted of a crime?', ['Yes', 'No'])):
            with model('Yes') as call:
                r = ai.repair_field(None, field(q, '', opts))
            call.assert_not_called()
            self.assertEqual(r['action'], 'stop', q)

    def test_ac6_private_ids_still_refused(self):
        with model('123'):
            with self.assertRaises(ai.AiUnavailable):
                ai.repair_field(None, field('Social security number', '', kind='text'))

    def test_ac8_no_choice_means_the_saved_answer_is_a_stop(self):
        with model('Male', action='stop'):
            r = ai.repair_field(None, field(GENDER, 'Prefer not to say', ['Female', 'Male']))
        self.assertEqual(r['action'], 'stop')
        # even if the model wrongly picks one, the server does not pass it on as a match
        with model('Male'):
            r = ai.repair_field(None, field(GENDER, 'Prefer not to say', ['Female', 'Male']))
        self.assertEqual(r['action'], 'stop')

    def test_ac9_every_answer_names_its_source(self):
        with model('Undisclosed'):
            a = ai.repair_field(None, field(GENDER, 'Prefer not to say', THREE))
        with model('Job board', action='fill'):
            b = ai.repair_field(None, field('How did you hear about us?', '', kind='text'))
        self.assertEqual((a.get('source'), b.get('source')), ('closest-match', 'ai-guess'))

    def test_r2_identity_same_meaning_through_the_real_repair_field(self):
        # Saved "I decline to answer"; the page offers "Prefer not to disclose": the same meaning, so it is chosen.
        opts = ['Protected veteran', 'Not a veteran', 'Prefer not to disclose']
        with model('Prefer not to disclose') as call:
            r = ai.repair_field(None, field('Veteran status', 'I decline to answer', opts))
        call.assert_called_once()
        self.assertEqual((r['action'], r['value'], r.get('source')), ('select', 'Prefer not to disclose', 'closest-match'))

    def test_r2_work_status_with_related_saved_facts_is_reasoned_never_from_nothing(self):
        q, opts = 'Will you now or in the future require visa sponsorship?', ['Yes', 'No']
        with model('Yes') as call:
            r = ai.repair_field(None, field(q, '', opts, related=['Is the applicant legally authorized to work in the US? Saved answer: Yes']))
        call.assert_called_once()
        self.assertEqual((r['action'], r['value'], r.get('source')), ('select', 'Yes', 'ai-reasoned'))
        with model('Yes') as call:
            r = ai.repair_field(None, field(q, '', opts))
        call.assert_not_called()
        self.assertEqual(r['action'], 'stop')


if __name__ == '__main__':
    unittest.main()
