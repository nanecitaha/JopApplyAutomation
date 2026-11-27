import unittest
from unittest.mock import patch
import ai


class RepairTests(unittest.TestCase):
    def test_no_authorized_answer_does_not_call_model(self):
        with patch.object(ai, 'call_model') as call:
            self.assertEqual(ai.repair_field(None, {'question': 'Unknown'})['action'], 'stop')
            call.assert_not_called()

    def test_reject_private_and_oversized_evidence(self):
        for field in [{'question': 'Passport number'}, {'question': 'x' * 15000}]:
            with self.assertRaises(ai.AiUnavailable):
                ai.repair_field(None, field)
