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
