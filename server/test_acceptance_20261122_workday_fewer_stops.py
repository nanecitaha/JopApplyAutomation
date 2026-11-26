"""Acceptance tests for 20261122-workday-fewer-stops: personal and legal questions are answered from your Standard
answers, saved answers or resume (with a quoted basis), and a question nothing you wrote covers is left for you.

Run from the project folder: .claude/scripts/run-one-test.sh server/test_acceptance_20261122_workday_fewer_stops.py
(the same as: server/venv/bin/python -m unittest discover -s server -p test_acceptance_20261122_workday_fewer_stops.py)

Real input: the seven NCR Atleos questions in the wording of the live run on 2026-11-20 (the same wording as
server/test_server.py `Answers.test_personal_and_legal_facts_never_go_to_the_ai`). Their option lists are the ones the
plan gives the mock Workday site (the live run didn't record them).

Nothing under test is faked: the real ai.answer_questions, the real server routes (Flask's test client), the real store
and a real SQLite database in a temp folder (test_server.Base). Only the paid Anthropic API is replaced, by
CarefulModel below: a stand-in for Claude Haiku that does what the prompt asks (it answers only from what it was sent in
<standard_answers>, <resume> and <applicant_facts>, and quotes the words it relied on). It never sees anything the
server doesn't send it, so what it is asked is exactly what the server would send the real model.

smart-filler/test/fixtures/fewer-stops-server.py imports CarefulModel from here, so the end-to-end Workday tests
(smart-filler/test/acceptance-20261122-workday-fewer-stops.test.js) use the same stand-in.
"""
import json
import os
import re
import types
import unittest
from unittest import mock

from test_server import ADMIN, Base, add_job, ai, reply, store

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')

# A resume shaped like a real one: a job with dates (so the years question can be answered from it), skills, a school.
RESUME = ('Testy Tester\nSenior Software Engineer, Acme Corp, Jan 2018 - Dec 2025\n'
          'Built C# and .NET services on Azure and SQL Server.\nState University, B.S. Computer Science, 2012 - 2016')
RESUME_LINE = 'Senior Software Engineer, Acme Corp, Jan 2018 - Dec 2025'

# The NCR Atleos questions, real wording (live run, 2026-11-20), with the mock site's option lists.
YES_NO = ['Yes', 'No']
NCR = {
    'sponsor': ('Do you now, or will you in the future, require sponsorship?', 'select', YES_NO),
    'notice': ('What is your notice period?', 'select', ['Immediately', 'Two weeks', 'One month', 'More than one month']),
    'years': ('How many years of related job experience do you have in the applied role?', 'select',
              ['Less than 1 year', '1-3 years', '4-6 years', '7-10 years', 'More than 10 years']),
    'government': ('Are you currently employed by any department, agency or instrumentality of any national, regional, state or local government?', 'radio', YES_NO),
    'relations': ('Do you now, or have you in the past, have any personal relationships, such as friendships or family relationships, with an NCR Atleos employee?', 'radio', YES_NO),
    'board': ('Do you have any Board of Director commitments and/or business relationships that may pose a competing interest?', 'radio', YES_NO),
    'noncompete': ('Are you subject to a non-compete agreement, a non-solicitation agreement, or any other potential restriction?', 'radio', YES_NO),
}
NCR_QUESTIONS = [{'id': k, 'question': q, 'kind': kind, 'options': opts} for k, (q, kind, opts) in NCR.items()]

# AC-1's Standard answers, and AC-2's (AC-1's plus the other four topics).
AC1_STANDARD = 'I will not require sponsorship. I have no non-compete.'
AC2_EXTRA = ('My notice period is two weeks. I have never worked for any government. I have no personal relationships with '
             'anyone at the companies I apply to. I hold no board seats and have no competing business interests.')
AC2_STANDARD = AC1_STANDARD + ' ' + AC2_EXTRA
AC2_ANSWERS = {'sponsor': 'No', 'notice': 'Two weeks', 'years': '7-10 years', 'government': 'No', 'relations': 'No', 'board': 'No', 'noncompete': 'No'}

WORK_STANDARD = 'I am authorized to work in the US and will not need sponsorship'


def words(text):
    """Lower case, punctuation ignored: how a quoted basis is compared with what was sent."""
    return ' '.join(re.findall(r'[a-z0-9]+', str(text or '').lower()))


def quoted_in(basis, *texts):
    return bool(words(basis)) and any(words(basis) in words(t) for t in texts)


# ---------------------------------------------------------------------------------------------------------------------
# The stand-in for the paid model.

def _block(system, tag):
    m = re.search(rf'<{tag}>\n(.*?)\n</{tag}>', system, re.S)
    return m.group(1) if m else ''


def _sentences(text):
    return [s.strip() for s in re.split(r'[.\n]+', text) if s.strip() and s.strip() != '(none)']


NEGATED = re.compile(r"\b(not|no|never|none)\b|n't", re.I)
# (question pattern, pattern of the sentence of yours that covers it, how that sentence answers it)
PERSONAL_RULES = [
    (r'sponsor', r'sponsor', lambda s: 'No' if re.search(r"\b(not|no|never)\b[^,.]{0,30}sponsor|n't[^,.]{0,30}sponsor", s, re.I) else 'Yes'),
    (r'notice period', r'notice', lambda s: 'Two weeks' if re.search(r'two weeks|2 weeks', s, re.I) else None),
    (r'government|instrumentality', r'government', lambda s: 'No' if NEGATED.search(s) else 'Yes'),
    (r'personal relationships|relatives?\b|related to', r'relationship|relative', lambda s: 'No' if NEGATED.search(s) else 'Yes'),
    (r'board of director|competing interest|conflicts? of interest', r'board|competing', lambda s: 'No' if NEGATED.search(s) else 'Yes'),
    (r'non-?compete|non-?solicit', r'non-?compete', lambda s: 'No' if NEGATED.search(s) else 'Yes'),
    (r'authori[sz]', r'authori[sz]ed to work', lambda s: 'No' if re.search(r'\b(not|never)\b[^,.]{0,20}authori[sz]ed', s, re.I) else 'Yes'),
]


def _option_for(answer, options):
    """The listed option a careful model would pick for a Yes/No/text answer: never one that claims more (citizenship)."""
    if not options:
        return answer
    for o in options:
        if o.lower() == answer.lower():
            return o
    for o in options:
        if o.lower().startswith(answer.lower()) and not re.search(r'citizen|permanent resident|green card', o, re.I):
            return o
    return None


def _years_option(n, options):
    for o in options:
        nums = [int(x) for x in re.findall(r'\d+', o)]
        if len(nums) == 2 and nums[0] <= n <= nums[1]:
            return o
    return options[-1] if options else str(n)


class CarefulModel:
    """Answers like a careful model following the prompt: personal questions only from a sentence it was sent (and it
    quotes that sentence as "basis"); work-status options read claim by claim; anything else as the mock form needs.
    Records every request, so a test can see what reached the "AI". answers_override: {question pattern: item} replies
    with that item instead (a model that goes wrong in a set way)."""

    def __init__(self, answers_override=None, on_request=None):
        self.calls = []
        self.answers_override = answers_override or {}
        self.on_request = on_request
        self.messages = types.SimpleNamespace(create=self.create)

    def sent_text(self):
        return '\n'.join(json.dumps(c, ensure_ascii=False, default=str) for c in self.calls)

    def create(self, **kwargs):
        self.calls.append(kwargs)
        user = kwargs['messages'][0]['content']
        if self.on_request:
            self.on_request(kwargs)
        found = re.search(r'<questions>\n(.*)\n</questions>', user, re.S)
        if found:
            return reply(json.dumps({'answers': [self.answer(q, kwargs['system']) for q in json.loads(found.group(1))]}))
        try:
            packet = json.loads(user)
        except ValueError:
            packet = None
        if isinstance(packet, dict) and 'options' in packet and 'topics' in packet:
            return reply(json.dumps(self.claims(packet)))
        return reply('{}')  # any other AI route: nothing usable, so the caller falls back as it would on a bad reply

    def answer(self, q, system):
        text = q['question']
        options = q.get('options') or []
        for pattern, item in self.answers_override.items():
            if re.search(pattern, text, re.I):
                return {'id': q['id'], **item}
        trusted = _block(system, 'standard_answers') + '\n' + _block(system, 'applicant_facts')
        if re.search(r'how many years of related|years of (related|relevant|professional)', text, re.I):
            span = re.search(r'Longest experience span on the resume: (\d+) years', system)
            line = next((s for s in _block(system, 'resume').split('\n') if re.search(r'(19|20)\d\d\s*[-–]\s*([a-z]+\.?\s+)?((19|20)\d\d|present)', s, re.I)
                         and not re.search(r'universit|college|school|b\.s', s, re.I)), '')
            if span and line:
                return {'id': q['id'], 'status': 'answered', 'answer': _years_option(int(span.group(1)), options), 'basis': line.strip()}
            return {'id': q['id'], 'status': 'unknown', 'answer': ''}
        for q_pattern, s_pattern, decide in PERSONAL_RULES:
            if not re.search(q_pattern, text, re.I):
                continue
            sentence = next((s for s in _sentences(trusted) if re.search(s_pattern, s, re.I)), None)
            said = decide(sentence) if sentence else None
            chosen = _option_for(said, options) if said else None
            if chosen:
                return {'id': q['id'], 'status': 'answered', 'answer': chosen, 'basis': sentence}
            return {'id': q['id'], 'status': 'unknown', 'answer': ''}
        # The mock Workday site's other questions, answered as engine.test.js's fake AI answers them.
        if re.search(r'worked for acme|previously worked|former employee', text, re.I):
            return {'id': q['id'], 'status': 'answered', 'answer': _option_for('No', options) or 'No'}
        if re.search(r'why are you interested', text, re.I):
            return {'id': q['id'], 'status': 'answered', 'answer': 'I build .NET services like the ones this team runs.'}
        if re.search(r'preferred shift', text, re.I):
            return {'id': q['id'], 'status': 'answered', 'answer': _option_for('Day', options) or 'Day'}
        return {'id': q['id'], 'status': 'unknown', 'answer': ''}

    def claims(self, packet):
        """/ai/choose: what each option claims, in its own words (it reads; the filler decides)."""
        topics = [t.get('topic') for t in packet.get('topics') or []]
        sponsor = bool(re.search(r'sponsor|visa', packet.get('question') or '', re.I))
        topic = 'needs_sponsorship' if sponsor and 'needs_sponsorship' in topics else 'work_authorized'
        out = []
        for label in packet['options']:
            if re.search(r'citizen|permanent resident|green card', label, re.I):
                claim = {'quote': label, 'kind': 'fact', 'topic': 'other', 'value': '', 'fact': 'Is the applicant a U.S. citizen?'}
            elif re.match(r'yes\b', label, re.I):
                claim = {'quote': label, 'kind': 'fact', 'topic': topic, 'value': 'yes', 'fact': ''}
            elif re.match(r'no\b', label, re.I):
                claim = {'quote': label, 'kind': 'fact', 'topic': topic, 'value': 'no', 'fact': ''}
            else:
                claim = {'quote': label, 'kind': 'acknowledgement', 'topic': '', 'value': '', 'fact': ''}
            out.append({'label': label, 'claims': [claim]})
        return {'options': out}


class FewerStops(Base):
    def ask(self, questions, model=None, standard=None):
        if standard is not None:
            store.set_setting(self.conn, 'standard_answers', standard)
        model = model or CarefulModel()
        with mock.patch.object(ai, 'client_factory', lambda: model):
            return ai.answer_questions(self.conn, questions, RESUME, 'We are hiring a Senior Software Engineer in Dallas, TX.'), model

    def assertNotSent(self, model, text):
        self.assertNotIn(text[:40], model.sent_text(), f'sent to the AI: {text}')


class AC1OnlyCoveredQuestionsAreAnswered(FewerStops):
    """AC-1: with "I will not require sponsorship. I have no non-compete." and nothing saved, sponsorship, non-compete and
    years of related experience are answered; notice period, government, relationships and board are left for you and
    never sent."""

    def test_ac1_only_covered_ncr_questions_are_answered(self):
        r, model = self.ask(NCR_QUESTIONS, standard=AC1_STANDARD)
        for key, want in (('sponsor', 'No'), ('noncompete', 'No'), ('years', '7-10 years')):
            self.assertEqual((r[key]['status'], r[key]['answer']), ('answered', want), f'{key}: {r[key]}')
        for key in ('notice', 'government', 'relations', 'board'):
            self.assertEqual((r[key]['status'], r[key]['answer']), ('needs_standard', ''), f'{key}: {r[key]}')
            self.assertEqual(r[key]['reason'], ai.NOT_COVERED, key)
            self.assertNotSent(model, NCR[key][0])
        sent = model.sent_text()
        for key in ('sponsor', 'noncompete', 'years'):
            self.assertIn(NCR[key][0][:40], sent, f'{key} should have gone to the AI')

    def test_ac1_your_saved_answer_covers_work_topics_but_an_unapproved_one_or_a_legal_topic_does_not(self):
        # Notice period counts from a bank answer you saved; the AI's own unapproved ("auto") answer never counts.
        # Government employment counts from a bank answer you saved too: it is tier 2 (owner's per-topic decision,
        # 2026-11-24; until then only Standard answers counted for it).
        store.upsert_bank(self.conn, [
            {'id': 'mine', 'q': 'Notice period', 'aliases': ['notice period'], 'answer': 'Two weeks'},
            {'id': 'auto_x', 'q': 'Do you require sponsorship?', 'aliases': ['do you require sponsorship'], 'answer': 'No', 'auto': True, 'source': 'ai'},
            {'id': 'gov', 'q': 'Have you worked for any government?', 'aliases': ['have you worked for any government'], 'answer': 'No'},
        ])
        qs = [q for q in NCR_QUESTIONS if q['id'] in ('notice', 'sponsor', 'government')]
        model = CarefulModel(answers_override={r'notice period': {'status': 'answered', 'answer': 'Two weeks', 'basis': 'Notice period: Two weeks'}})
        r, model = self.ask(qs, model=model, standard='')
        self.assertEqual((r['notice']['status'], r['notice']['answer']), ('answered', 'Two weeks'), r['notice'])
        self.assertEqual(r['sponsor']['status'], 'needs_standard', f"sponsor: {r['sponsor']}")
        self.assertNotSent(model, NCR['sponsor'][0])
        # The careful model quotes your saved government answer, so it is answered from it.
        self.assertEqual((r['government']['status'], r['government']['answer'], r['government'].get('source')), ('answered', 'No', 'ai'), r['government'])
        self.assertTrue(quoted_in(r['government'].get('basis'), 'Have you worked for any government?: No'), r['government'])
        self.assertIn(NCR['government'][0][:40], model.sent_text(), 'government should have gone to the AI')


class AC2CoveredQuestionsDontStop(FewerStops):
    """AC-2: with Standard answers covering all seven topics, all seven NCR questions are answered."""

    def test_ac2_all_seven_ncr_questions_are_answered(self):
        r, _ = self.ask(NCR_QUESTIONS, standard=AC2_STANDARD)
        self.assertEqual({k: (v['status'], v['answer']) for k, v in r.items()}, {k: ('answered', a) for k, a in AC2_ANSWERS.items()})


class AC3AnswersShowTheirBasis(FewerStops):
    """AC-3: every answer comes with a quote from the Standard answers or the resume; a quote that isn't in what you
    wrote throws the answer away."""

    def test_ac3_every_answer_quotes_your_standard_answers_or_resume(self):
        for standard in (AC1_STANDARD, AC2_STANDARD):
            r, _ = self.ask(NCR_QUESTIONS, standard=standard)
            answered = {k: v for k, v in r.items() if v['status'] == 'answered'}
            self.assertTrue(answered, standard)
            for key, result in answered.items():
                self.assertEqual(result.get('source'), 'ai', key)
                self.assertTrue(result.get('basis'), f'{key} has no basis: {result}')
                self.assertTrue(quoted_in(result['basis'], standard, RESUME), f'{key}: basis {result["basis"]!r} is not in what you wrote')
        self.assertTrue(quoted_in(r['years']['basis'], RESUME), r['years'])  # years of experience: from the resume

    def test_ac3_a_quote_that_is_not_in_what_you_wrote_is_thrown_away(self):
        made_up = CarefulModel(answers_override={
            r'non-?compete': {'status': 'answered', 'answer': 'No', 'basis': 'I have never signed any non-compete agreement'},
            r'sponsor': {'status': 'answered', 'answer': 'No'},  # no basis at all
        })
        qs = [q for q in NCR_QUESTIONS if q['id'] in ('noncompete', 'sponsor')]
        r, model = self.ask(qs, model=made_up, standard=AC1_STANDARD)
        for key in ('noncompete', 'sponsor'):
            self.assertNotEqual(r[key]['status'], 'answered', f'{key}: {r[key]}')
            self.assertEqual(r[key]['answer'], '', key)
        self.assertEqual(len(model.calls), 1, 'a thrown-away personal answer gets no second try')


class AC4NoGuessing(FewerStops):
    """AC-4: a covered personal question the AI returns "unknown" for stays unanswered: one AI call, no generic "Yes",
    no automatic "No"."""

    def test_ac4_unknown_stays_unanswered_after_one_call(self):
        standard = 'Non-compete: it depends on the employer. My notice period depends on the project.'
        unsure = CarefulModel(answers_override={r'.': {'status': 'unknown', 'answer': ''}})
        qs = [q for q in NCR_QUESTIONS if q['id'] in ('noncompete', 'notice')]
        r, model = self.ask(qs, model=unsure, standard=standard)
        self.assertEqual(len(model.calls), 1, 'no second try')
        for key in ('noncompete', 'notice'):
            self.assertEqual((r[key]['status'], r[key]['answer']), ('unknown', ''), f'{key}: {r[key]}')
            self.assertNotIn(r[key].get('source'), ('default', 'ai_generic'), key)
        self.assertIn(NCR['noncompete'][0][:40], model.sent_text(), 'covered, so it was sent once')


class AC8WorkStatusStaysCareful(FewerStops):
    """AC-8: Standard answers "I am authorized to work in the US and will not need sponsorship" and nothing in the bank."""

    AUTH = {'id': 'auth', 'question': 'Are you legally authorized to work in the United States?', 'kind': 'select', 'options': YES_NO}
    SPONSOR = {'id': 'sponsor', 'question': 'Will you now or in the future require sponsorship for employment visa status?', 'kind': 'select', 'options': YES_NO}
    CANADA = {'id': 'canada', 'question': 'Are you legally authorized to work in Canada?', 'kind': 'select', 'options': YES_NO}
    STATUS = {'id': 'status', 'question': 'What is your work authorization status?', 'kind': 'select',
              'options': ['Yes, I am a U.S. citizen', 'Yes, I am authorized to work in the U.S.', 'No']}

    def test_ac8_us_authorization_is_yes_and_sponsorship_is_no(self):
        r, _ = self.ask([self.AUTH, self.SPONSOR], standard=WORK_STANDARD)
        self.assertEqual((r['auth']['status'], r['auth']['answer']), ('answered', 'Yes'), r['auth'])
        self.assertEqual((r['sponsor']['status'], r['sponsor']['answer']), ('answered', 'No'), r['sponsor'])
        for key in ('auth', 'sponsor'):
            self.assertTrue(quoted_in(r[key].get('basis'), WORK_STANDARD), r[key])
            # Your Standard answers are your stated position for the filler's country and claim checks.
            self.assertEqual(r[key].get('stated'), {'work_authorized': 'yes', 'needs_sponsorship': 'no'}, r[key])

    def test_ac8_another_country_is_left_for_you_with_the_reason(self):
        r, model = self.ask([self.CANADA], standard=WORK_STANDARD)
        self.assertEqual((r['canada']['status'], r['canada']['answer']), ('needs_standard', ''), r['canada'])
        self.assertTrue(r['canada'].get('reason'), r['canada'])
        self.assertNotSent(model, self.CANADA['question'])

    def test_ac8_an_option_claiming_citizenship_is_never_chosen(self):
        r, _ = self.ask([self.STATUS], standard=WORK_STANDARD)
        self.assertEqual((r['status']['status'], r['status']['answer']), ('answered', 'Yes, I am authorized to work in the U.S.'), r['status'])
        # A model that goes for the citizenship option anyway: thrown away, left for you.
        wrong = CarefulModel(answers_override={r'work authorization status': {'status': 'answered', 'answer': 'Yes, I am a U.S. citizen',
                                                                              'basis': 'I am authorized to work in the US'}})
        r, model = self.ask([self.STATUS], model=wrong, standard=WORK_STANDARD)
        self.assertEqual((r['status']['status'], r['status']['answer']), ('unknown', ''), r['status'])
        self.assertEqual(len(model.calls), 1)


class AC9NotSavedByItself(FewerStops):
    """AC-9: no new `auto` bank entry for these questions; each one is in the dashboard's "AI answers to review" list."""

    def test_ac9_the_answer_route_answers_them_but_saves_no_auto_entry(self):
        store.set_setting(self.conn, 'standard_answers', AC2_STANDARD)
        url = add_job(self.conn, 1)
        model = CarefulModel()
        with mock.patch.object(ai, 'client_factory', lambda: model), mock.patch.object(ai, 'read_resume_text', lambda _: RESUME):
            r = self.web.post('/ai/answer', json={'url': url, 'questions': NCR_QUESTIONS}).get_json()
        self.assertTrue(r['ok'], r)
        self.assertEqual({k: v['answer'] for k, v in r['answers'].items()}, AC2_ANSWERS)
        auto = [e for e in store.get_bank(self.conn).values() if e.get('auto')]
        self.assertEqual(auto, [], 'an AI answer on a personal topic was saved as an auto bank entry')
        for q in NCR_QUESTIONS:
            self.assertFalse(ai.learnable(q, r['answers'][q['id']]), q['id'])

    def test_ac9_a_workday_run_report_puts_each_ai_answer_on_the_review_list_with_its_basis(self):
        add_job(self.conn, 1)
        run = self.web.post('/batch/start', json={'count': 1}).get_json()['runId']
        application = self.web.post('/batch/next', json={'runId': run}).get_json()['applicationId']
        basis = {'sponsor': 'I will not require sponsorship', 'notice': 'My notice period is two weeks', 'years': RESUME_LINE,
                 'government': 'I have never worked for any government',
                 'relations': 'I have no personal relationships with anyone at the companies I apply to',
                 'board': 'I hold no board seats and have no competing business interests', 'noncompete': 'I have no non-compete'}
        # The Workday engine's report rows, as the plan gives them: { question, answer, source, status, required, basis }.
        fields = [{'question': NCR[k][0], 'answer': AC2_ANSWERS[k], 'source': 'ai', 'status': 'filled', 'required': True, 'kind': NCR[k][1],
                   'options': NCR[k][2], 'basis': basis[k]} for k in NCR]
        fields.append({'question': 'Email', 'answer': 'testy@example.com', 'source': 'bank', 'status': 'filled', 'required': True})
        report = {'url': 'https://ncratleos.wd5.myworkdayjobs.com/x/job/1', 'status': 'ready', 'reason': '',
                  'pages': [{'step': 'Application Questions', 'fields': fields}], 'blockers': []}
        rec = self.web.post('/smart-fill/record', json={'report': report, 'events': [], 'applicationId': application}).get_json()
        self.assertTrue(rec['ok'], rec)
        # A Manual run that ends with no answers of its own keeps the ones the report logged.
        self.web.post(f'/applications/{application}/finish', json={'outcome': 'needs_human', 'reason': 'Waiting at Review.', 'answers': []})
        # The dashboard's "AI answers to review" list (finder/src/ui.js pendingAnswers): this person's pending answers.
        rows = self.conn.execute("""SELECT a.question, a.answer, a.source, a.note FROM application_answers a
                                    JOIN applications p ON p.id = a.application_id AND p.user_id = a.user_id
                                    WHERE a.user_id = ? AND a.review = 'pending' ORDER BY a.id""", (ADMIN,)).fetchall()
        self.assertEqual(sorted(r['question'] for r in rows), sorted(NCR[k][0] for k in NCR))
        for r in rows:
            key = next(k for k in NCR if NCR[k][0] == r['question'])
            self.assertEqual((r['answer'], r['source'], r['note']), (AC2_ANSWERS[key], 'ai', f'Based on: "{basis[key]}"'), key)
        self.assertEqual([e for e in store.get_bank(self.conn).values() if e.get('auto')], [])


class AC10UnchangedRulesStillHold(unittest.TestCase):
    """AC-10: these existing tests still pass, unchanged (they live in test_server.py; this runs them by name)."""

    def test_ac10_demographics_ids_citizenship_and_clearance_rules_still_pass(self):
        import test_server
        names = ['test_demographics_and_ids_never_reach_the_ai', 'test_work_authorization_says_nothing_about_citizenship_or_clearance']
        suite = unittest.TestSuite(test_server.Answers(n) for n in names)
        result = unittest.TestResult()
        suite.run(result)
        self.assertEqual((result.testsRun, result.failures, result.errors), (2, [], []))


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
