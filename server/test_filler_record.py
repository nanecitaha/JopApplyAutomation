"""Narrow tests for filler_record: a list request doesn't lose the record, and stuck-run evidence is saved safely."""
import base64
import os
import tempfile
import unittest

import filler_record


class AiCallsTests(unittest.TestCase):
    def test_a_list_request_is_kept_without_a_question(self):
        # Nov 16: WEX's record was lost because one AI request was a list, not an object.
        calls = filler_record.ai_calls_from([
            {'type': 'ai.request', 'id': 1, 'kind': 'answer', 'request': [{'question': 'A'}, {'question': 'B'}]},
            {'type': 'ai.response', 'id': 1, 'response': ['x', 'y']},
            {'type': 'repair.outcome', 'field': ['not', 'a', 'dict']},
        ])
        self.assertEqual(len(calls), 1)
        self.assertIsNone(calls[0]['question'])
        self.assertEqual(calls[0]['response'], ['x', 'y'])


class EvidenceTests(unittest.TestCase):
    JPEG = base64.b64encode(b'\xff\xd8\xff\xe0' + b'0' * 100).decode()

    def test_a_jpeg_and_html_are_saved_under_the_person(self):
        with tempfile.TemporaryDirectory() as folder:
            names = filler_record.save_evidence(folder, 'user-1', 42, {'image': self.JPEG, 'html': '<p>Apply</p>'})
            self.assertEqual(sorted(n.rsplit('.', 1)[1] for n in names), ['html', 'jpg'])
            self.assertTrue(all(n.endswith(('-42.jpg', '-42.html')) for n in names))
            self.assertEqual(sorted(os.listdir(os.path.join(folder, 'user-1'))), sorted(names))

    def test_anything_else_is_dropped(self):
        with tempfile.TemporaryDirectory() as folder:
            png = base64.b64encode(b'\x89PNG\r\n' + b'0' * 50).decode()
            self.assertEqual(filler_record.save_evidence(folder, 'user-1', 1, {'image': png}), [])
            self.assertEqual(filler_record.save_evidence(folder, 'user-1', 1, {'image': 'not base64!'}), [])
            self.assertEqual(filler_record.save_evidence(folder, 'user-1', 1, ['image']), [])
            # A person id can't climb out of the folder.
            names = filler_record.save_evidence(folder, '../../x', 1, {'html': '<p></p>'})
            self.assertEqual(os.listdir(folder), ['x'])
            self.assertEqual(len(names), 1)


if __name__ == '__main__':
    unittest.main()
