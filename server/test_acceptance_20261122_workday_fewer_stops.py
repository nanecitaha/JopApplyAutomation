"""Acceptance tests for 20261122-workday-fewer-stops, the doc-text checks only (AC-11).

The rest of this file asked Workday-worded questions of a stand-in AI and was deleted by 20261123-workday-real-url-tests
(Amendment 3). These three checks read the dashboard help, the README and docs/no-stop-filler.md: nothing is faked.

Run from the project folder: .claude/scripts/run-one-test.sh server/test_acceptance_20261122_workday_fewer_stops.py
"""
import os
import re
import unittest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')


def read(path):
    with open(os.path.join(ROOT, path), encoding='utf-8') as f:
        return f.read()


COVERED = re.compile(r'standard answers', re.I)
FROM_RESUME = re.compile(r'resume', re.I)
FROM_SAVED = re.compile(r'saved answers?|answer bank|your bank', re.I)
LEFT = re.compile(r"\b(left|leaves?|waits?|comes?)\b[^.;)]{0,30}\b(for|to) you\b|nothing you.ve written", re.I)
OLD_RULE = re.compile(r'never answered by the AI|never go to the AI|only a bank answer you saved fills them|never the AI', re.I)


class AC11HelpText(unittest.TestCase):
    """AC-11: the dashboard's Standard answers help, the README's AI safety section and docs/no-stop-filler.md say these
    topics are answered from your Standard answers, saved answers or resume, and a topic nothing covers is left for you."""

    def check(self, where, text):
        self.assertTrue(re.search(r'notice period', text, re.I), f'{where} does not name the personal topics')
        self.assertFalse(OLD_RULE.search(text), f'{where} still states the 2026-11-20 rule: {OLD_RULE.search(text).group(0) if OLD_RULE.search(text) else ""}')
        for what, pattern in (('Standard answers', COVERED), ('the resume', FROM_RESUME), ('saved answers', FROM_SAVED), ('left for you', LEFT)):
            self.assertTrue(pattern.search(text), f'{where} does not mention {what}')

    def test_ac11_dashboard_standard_answers_help(self):
        label = re.search(r'<label>Standard answers.*?</label>', read('finder/src/ui.html'), re.S)
        self.assertIsNotNone(label)
        self.check('The dashboard help', re.sub(r'<textarea.*?</textarea>', '', label.group(0), flags=re.S))

    def test_ac11_readme_ai_safety_section(self):
        section = re.search(r'^## AI safety\n(.*?)(?=^## )', read('README.md'), re.S | re.M)
        self.assertIsNotNone(section)
        bullets = [b for b in section.group(1).split('\n- ') if re.search(r'notice period', b, re.I)]
        self.assertTrue(bullets, 'the AI safety section does not mention these topics')
        self.check('README AI safety', '\n'.join(bullets))

    def test_ac11_no_stop_filler_doc(self):
        bullets = [b for b in read('docs/no-stop-filler.md').split('\n- ') if re.search(r'PERSONAL_FACTS|PERSONAL_TOPICS', b)]
        self.assertTrue(bullets, 'docs/no-stop-filler.md no longer describes the personal topics rule')
        self.check('docs/no-stop-filler.md', '\n'.join(bullets))


if __name__ == '__main__':
    unittest.main()
