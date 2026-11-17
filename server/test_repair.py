import json
import unittest
from unittest.mock import patch
import ai


class RepairTests(unittest.TestCase):
    def test_compact_structured_request(self):
        field = dict(question='Amount', original='100-200', value='100200', error='Too large', kind='text')
        with patch.object(ai, 'call_model', return_value=json.dumps(dict(action='set', value='150', reason='Use one number'))) as call:
            self.assertEqual(ai.repair_field(None, field)['value'], '150')
            self.assertEqual(call.call_args.kwargs['schema'], ai.REPAIR_SCHEMA)
            self.assertEqual(call.call_args.args[1], 'field_repair')

    def test_no_authorized_answer_does_not_call_model(self):
        with patch.object(ai, 'call_model') as call:
            self.assertEqual(ai.repair_field(None, {'question': 'Unknown'})['action'], 'stop')
            call.assert_not_called()

    def test_reject_private_and_oversized_evidence(self):
        for field in [{'question': 'Passport number'}, {'question': 'x' * 15000}]:
            with self.assertRaises(ai.AiUnavailable):
                ai.repair_field(None, field)

    def test_reject_executable_actions(self):
        with patch.object(ai, 'call_model', return_value='{"action":"eval","value":"code"}'):
            with self.assertRaises(ai.AiUnavailable):
                ai.repair_field(None, {'original': '100', 'question': 'Amount'})

    def test_navigation_search_is_scoped_to_the_offered_field(self):
        field = {'kind': 'navigation', 'question': 'Regions', 'controls': [], 'searchTarget': '12',
                 'original': 'West; East'}
        with patch.object(ai, 'call_model', return_value='{"action":"search","target":"12","value":"","reason":"Retry"}') as call:
            self.assertEqual(ai.repair_field(None, field)['target'], '12')
            self.assertNotIn('West; East', call.call_args.args[3])
            with self.assertRaises(ai.AiUnavailable):
                ai.repair_field(None, {**field, 'searchTarget': '13'})
            with self.assertRaises(ai.AiUnavailable):
                ai.repair_field(None, {**field, 'searchTarget': ''})


class ChoiceTests(unittest.TestCase):
    PACKET = dict(question='Are you legally authorized to work in the United States?', options=['Yes, I am authorized', 'No'],
                  facts=[dict(topic='work_authorized', question='Legally authorized to work?'), dict(topic='needs_sponsorship', question='Require sponsorship?')])

    def test_claims_come_back_as_the_model_listed_them(self):
        reply = dict(options=[dict(label='Yes, I am authorized', claims=[dict(quote='Yes, I am authorized', kind='fact', topic='work_authorized', value='yes', fact='')]),
                              dict(label='No', claims=[dict(quote='No', kind='fact', topic='work_authorized', value='no', fact='')])])
        with patch.object(ai, 'call_model', return_value=json.dumps(reply)) as call:
            self.assertEqual(ai.choose_option(None, self.PACKET), reply)
            self.assertEqual(call.call_args.args[1], 'choice_claims')
            self.assertEqual(call.call_args.kwargs['schema'], ai.CHOICE_SCHEMA)
            sent = json.loads(call.call_args.args[3])
            self.assertEqual(sent['options'], self.PACKET['options'])
            self.assertNotIn('answer', json.dumps(sent))  # the saved answers stay in the filler

    def test_bad_requests_and_replies_are_refused(self):
        with patch.object(ai, 'call_model') as call:
            for packet in [None, {}, dict(self.PACKET, options=['Yes']), dict(self.PACKET, facts=[]), dict(self.PACKET, question='Passport number')]:
                with self.assertRaises(ai.AiUnavailable):
                    ai.choose_option(None, packet)
            call.assert_not_called()
        with patch.object(ai, 'call_model', return_value='{"options":[{"label":"Yes"}]}'):
            with self.assertRaises(ai.AiUnavailable):
                ai.choose_option(None, self.PACKET)
