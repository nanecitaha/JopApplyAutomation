"""Acceptance tests for work item 20261217-other-skills-line: a visible "Other Skills" line instead of hidden keywords.

Run from the project folder: .claude/scripts/run-one-test.sh server/test_acceptance_20261217_other_skills_line.py

Each test tailors a resume through the real /tailor route, the real template filling and the real resume reading
(a small text PDF stands in for the person's backup resume), then opens the .docx that was made and reads what a
recruiter would see at the {{JOB_DETAILS}} spot. Two things are faked, and only these:
- LibreOffice: it is not on every computer. The fake keeps a copy of the .docx it is asked to convert and writes a PDF.
- The Anthropic API: a real call costs money. The fake answers the keyword-selection call with a fixed ranked list,
  in whatever JSON shape the server's own schema asks for. The real AI's choice is checked end to end by the
  Workday live run (spec, Real-world check).

AC-8 (the full keyword list from /tech-stack is unchanged) is covered by the existing server/test_real_ai.py R3;
the saved list staying the same after tailoring is checked in AC-5 here.
"""
import json
import os
import re
import shutil
import tempfile
import types
import unittest
from unittest import mock

TMP = tempfile.mkdtemp()
CONFIG = os.path.join(TMP, 'config.json')
# The owner's own private/config.json still says 1pt white (spec, Q4): the tests use the same two settings, so the
# made resume must ignore them.
with open(CONFIG, 'w') as f:
    json.dump({'template_path': os.path.join(TMP, 'Template.docx'), 'output_dir': os.path.join(TMP, 'resumes'),
               'file_name': 'Sam_Example_Resume.docx', 'backup_resume_path': os.path.join(TMP, 'resume-backup.pdf'),
               'db_path': os.path.join(TMP, 'jobs.db'), 'prompt_path': os.path.join(TMP, 'prompt.md'),
               'placeholder': '{{JOB_DETAILS}}', 'font_size_pt': 1, 'font_color_hex': 'FFFFFF'}, f)
with open(os.path.join(TMP, 'prompt.md'), 'w') as f:
    f.write('Extract keywords.')
os.environ['JOB_APPLY_CONFIG'] = CONFIG
os.environ['JOB_APPLY_KEY'] = 'test-key'

import ai  # noqa: E402
import resume_builder  # noqa: E402
import server  # noqa: E402
import store  # noqa: E402

from docx import Document  # noqa: E402
from docx.shared import Pt, RGBColor  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ADMIN = '00000000-0000-4000-8000-0000000000a1'
OTHER = '00000000-0000-4000-8000-0000000000b2'
LABEL = 'Other Skills:'

# A job's full keyword list, shaped like the lists the tech-stack step saves in job_details.tech_stack.
JOB_KEYWORDS = ['Kotlin', 'GraphQL', 'Apache Kafka', 'Terraform', 'Redis', 'gRPC', 'Snowflake', 'dbt', 'Airflow',
                'Elasticsearch', 'OpenTelemetry', 'Datadog', 'Helm', 'ArgoCD', 'event-driven architecture',
                'feature flags', 'load testing', 'Spark', 'Protobuf', 'on-call rotation']
assert len(JOB_KEYWORDS) == 20

# The person's resume, shaped like a real one-page software resume. None of JOB_KEYWORDS is on it.
RESUME_LINES = [
    'Sam Example', 'Seattle, WA | sam@example.com | linkedin.com/in/sam-example',
    'Experience',
    'Northwind Analytics, Senior Software Engineer, Jan 2019 - Feb 2025',
    'Built REST APIs in C# and .NET on Microsoft Azure; wrote SQL for the order database.',
    'Led the move of three services to containers and cut deploy time by half.',
    'Skills',
    'Languages: C#, Python, TypeScript, SQL',
    'Frameworks: .NET, ASP.NET Core, React',
    'Tools & Practices: Git, Azure DevOps, unit testing, code reviews, Agile',
    'Education', 'B.S. Computer Science, State University, 2018',
]


def text_pdf(path, lines):
    """A one-page PDF holding these lines as real text (what a resume exported from Word holds)."""
    def esc(s):
        return s.replace('\\', '\\\\').replace('(', '\\(').replace(')', '\\)')
    body = 'BT /F1 10 Tf 12 TL 50 750 Td ' + ' '.join(f'({esc(line)}) Tj T*' for line in lines) + ' ET'
    objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
            '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
            f'<< /Length {len(body.encode("latin-1"))} >>\nstream\n{body}\nendstream',
            '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>']
    out = b'%PDF-1.4\n'
    offsets = []
    for i, obj in enumerate(objs, 1):
        offsets.append(len(out))
        out += f'{i} 0 obj\n{obj}\nendobj\n'.encode('latin-1')
    xref = len(out)
    out += f'xref\n0 {len(objs) + 1}\n0000000000 65535 f \n'.encode() + b''.join(f'{o:010d} 00000 n \n'.encode() for o in offsets)
    out += f'trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n'.encode()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'wb') as f:
        f.write(out)


def make_template(path, size_pt=10.5, color='1F1F1F'):
    """The owner's planned template: the Skills section with Other Skills right after Tools & Practices."""
    doc = Document()
    doc.add_paragraph('Sam Example | {{LOCATION}}')
    doc.add_paragraph('Skills')
    for label, items in (('Languages: ', 'C#, Python, TypeScript, SQL'), ('Tools & Practices: ', 'Git, Azure DevOps, unit testing')):
        p = doc.add_paragraph()
        p.add_run(label).bold = True
        p.add_run(items)
    p = doc.add_paragraph()
    label = p.add_run(LABEL + ' ')
    label.bold = True
    spot = p.add_run('{{JOB_DETAILS}}')
    spot.font.size = Pt(size_pt)
    spot.font.color.rgb = RGBColor.from_string(color)
    doc.add_paragraph('Education')
    os.makedirs(os.path.dirname(path), exist_ok=True)
    doc.save(path)


def schema_reply(schema, picks):
    """The fake AI's answer in the shape the server's schema asks for (or a plain comma-separated line if none)."""
    def fill(node):
        kind = (node or {}).get('type')
        if kind == 'array':
            items = (node.get('items') or {})
            if items.get('type') == 'object':
                return [{k: (word if v.get('type') == 'string' else i + 1) for k, v in (items.get('properties') or {}).items()}
                        for i, word in enumerate(picks)]
            return list(picks)
        if kind == 'object':
            return {k: fill(v) for k, v in (node.get('properties') or {}).items()}
        if kind == 'string':
            return ', '.join(picks)
        if kind in ('integer', 'number'):
            return len(picks)
        if kind == 'boolean':
            return True
        return list(picks)
    if not schema:
        return ', '.join(picks)
    return json.dumps(fill(schema))


class FakeAi:
    """Stands in for the paid Anthropic API (a real call costs money). Every call gets the same ranked picks."""

    def __init__(self, picks):
        self.picks = list(picks)
        self.calls = []
        self.messages = self

    def create(self, **kwargs):
        self.calls.append(kwargs)
        schema = ((kwargs.get('output_config') or {}).get('format') or {}).get('schema')
        return types.SimpleNamespace(usage=types.SimpleNamespace(input_tokens=900, output_tokens=60), stop_reason='end_turn',
                                     content=[types.SimpleNamespace(type='text', text=schema_reply(schema, self.picks))])


def add_person(conn, user_id, key, role, name):
    import access_key
    conn.execute("""INSERT INTO users (id, name, email, role, status, password_hash, key_hash, created_at, folder)
                    VALUES (?, ?, ?, ?, 'approved', '!', ?, ?, ?)""",
                 (user_id, name, f'{user_id}@example.com', role, access_key.fingerprint(key), store.now(),
                  '.' if role == 'admin' else f'data/users/{user_id}'))
    conn.commit()


def visible(run):
    """True unless the tailor made this run hidden: 1pt, or white."""
    tiny = run.font.size is not None and run.font.size <= Pt(1)
    white = run.font.color is not None and run.font.color.type is not None and str(run.font.color.rgb).upper() == 'FFFFFF'
    return not tiny and not white


class Base(unittest.TestCase):
    def setUp(self):
        path = os.path.join(TMP, 'jobs.db')
        for suffix in ('', '-wal', '-shm'):
            if os.path.exists(path + suffix):
                os.remove(path + suffix)
        for folder in ('resumes', 'users'):
            shutil.rmtree(os.path.join(TMP, folder), ignore_errors=True)
        self.conn = store.connect(path)
        add_person(self.conn, ADMIN, 'test-key', 'admin', 'Sam Example')
        self.conn.uid = ADMIN
        self.web = server.app.test_client()
        self.web.environ_base['HTTP_X_JOB_APPLY_KEY'] = 'test-key'
        self.job = 'https://job-boards.greenhouse.io/fabrikam/jobs/4471002'
        self.conn.execute("""INSERT INTO jobs (url, ats, board, company, title, region, apply_url, first_seen, last_seen)
                             VALUES (?, 'greenhouse', 'fabrikam', 'Fabrikam', 'Senior Backend Engineer', 'us', ?, '2026-12-10', '2026-12-17')""",
                          (self.job, self.job))
        self.conn.execute("INSERT INTO user_jobs (user_id, url, status, added_at, updated_at) VALUES (?, ?, 'New', 'x', 'x')", (ADMIN, self.job))
        self.conn.execute('INSERT INTO job_details (url, description, tech_stack) VALUES (?, ?, ?)',
                          (self.job, 'Fabrikam is hiring a Senior Backend Engineer.', ', '.join(JOB_KEYWORDS)))
        self.conn.commit()
        self.template = os.path.join(TMP, 'Template.docx')
        make_template(self.template)
        text_pdf(os.path.join(TMP, 'resume-backup.pdf'), RESUME_LINES)
        self.made = []  # copies of each .docx handed to "LibreOffice"
        self.ai = FakeAi(JOB_KEYWORDS[:10])

        def fake_soffice(args, **kwargs):  # stands in for LibreOffice: keeps the .docx and writes a PDF next to it
            docx = args[args.index('--convert-to') + 2]
            keep = os.path.join(TMP, f'made-{len(self.made)}.docx')
            shutil.copy(docx, keep)
            self.made.append(keep)
            with open(os.path.splitext(docx)[0] + '.pdf', 'wb') as f:
                f.write(f'%PDF-1.4 resume {len(self.made)}'.encode())
        for patch in (mock.patch.object(server, 'find_libreoffice', lambda: 'soffice'),
                      mock.patch.object(server.subprocess, 'run', fake_soffice),
                      mock.patch.object(ai, 'client_factory', lambda: self.ai)):
            patch.start()
            self.addCleanup(patch.stop)

    def tearDown(self):
        self.conn.close()

    def tailor(self, headers=None):
        return self.web.post('/tailor', json={'jobUrl': self.job, 'techStack': list(JOB_KEYWORDS)}, headers=headers or {})

    def other_skills_paragraph(self, docx_path):
        doc = Document(docx_path)
        found = [p for p in doc.paragraphs if p.text.strip().startswith(LABEL)]
        self.assertEqual(len(found), 1, f'The made resume has one "{LABEL}" line: {[p.text for p in doc.paragraphs]}')
        return found[0]

    def spot_words(self, docx_path):
        """The keywords a reader sees after "Other Skills:" in the made resume."""
        text = self.other_skills_paragraph(docx_path).text.strip()[len(LABEL):].strip()
        self.assertNotIn('{{JOB_DETAILS}}', text, 'The placeholder was filled')
        return [w.strip() for w in text.split(',') if w.strip()]

    def tailored(self, response):
        self.assertEqual(response.status_code, 200, response.get_data(as_text=True)[:300])
        self.assertEqual(response.headers.get('X-Resume-Source'), 'tailored',
                         f"A tailored resume was sent, not the backup: {response.headers.get('X-Resume-Note')}")
        self.assertTrue(self.made, 'A resume .docx was made')
        return self.made[-1]


class OtherSkillsLine(Base):
    def test_ac1_twenty_keywords_none_on_resume_gives_7_to_10_from_the_list(self):
        """AC-1: 20 job keywords, none on the resume: the spot holds 7-10 of them, comma-separated, none from outside."""
        # The AI ranks 11 of the list (most important first) and slips in one word that is not in the job's list.
        ranked = ['event-driven architecture', 'Apache Kafka', 'Kotlin', 'gRPC', 'Kubernetes', 'Protobuf', 'OpenTelemetry',
                  'Terraform', 'Redis', 'GraphQL', 'load testing', 'Helm']
        self.ai.picks = ranked
        docx = self.tailored(self.tailor())
        words = self.spot_words(docx)
        text = self.other_skills_paragraph(docx).text.strip()[len(LABEL):].strip()
        self.assertEqual(text, ', '.join(words), 'One line, keywords separated by ", "')
        self.assertTrue(7 <= len(words) <= 10, f'7 to 10 keywords: {words}')
        self.assertEqual([w for w in words if w not in JOB_KEYWORDS], [], 'Every keyword comes from the job\'s list')
        self.assertNotIn('Kubernetes', words)
        in_ai_order = [w for w in ranked if w in words]
        self.assertEqual(words, in_ai_order, 'The AI\'s picks, most important first')
        kinds = [r[0] for r in self.conn.execute("SELECT purpose FROM ai_usage WHERE user_id = ?", (ADMIN,))]
        self.assertIn('other_skills', kinds, 'The selection was made by the AI and logged as other_skills')


class AlreadyOnResume(Base):
    def test_ac2_keywords_already_on_the_resume_are_left_out_any_case(self):
        """AC-2: job keywords that are already on the resume (any letter case) never appear in the spot."""
        on_resume = ['C#', '.NET', 'PYTHON', 'react', 'Unit Testing', 'Azure DevOps']
        keywords = on_resume + JOB_KEYWORDS[:14]
        # The AI ranks some of the resume's own words high; they must still be left out.
        self.ai.picks = ['PYTHON', 'Kotlin', 'C#', 'GraphQL', 'react', 'Apache Kafka', '.NET', 'Terraform', 'Redis',
                         'Unit Testing', 'gRPC', 'Azure DevOps', 'Snowflake', 'dbt']
        r = self.web.post('/tailor', json={'jobUrl': self.job, 'techStack': keywords})
        words = self.spot_words(self.tailored(r))
        lowered = {w.lower() for w in words}
        for word in on_resume:
            self.assertNotIn(word.lower(), lowered, f'{word!r} is already on the resume, so it is not repeated: {words}')
        self.assertTrue(words, 'New keywords still fill the spot')
        self.assertEqual([w for w in words if w not in keywords], [], f'Only the job\'s keywords: {words}')


class VisibleText(Base):
    def test_ac3_spot_keeps_the_templates_font_and_nothing_is_tiny_or_white(self):
        """AC-3: the spot keeps the template's own size and colour; no run is 1pt or white, though the config says so."""
        self.assertEqual((server.config.get('font_size_pt'), server.config.get('font_color_hex')), (1, 'FFFFFF'),
                         'The test config still asks for 1pt white, as the owner\'s does')
        docx = self.tailored(self.tailor())
        words = self.spot_words(docx)
        self.assertTrue(words)
        paragraph = self.other_skills_paragraph(docx)
        holding = [r for r in paragraph.runs if any(w in r.text for w in words)]
        self.assertTrue(holding, 'The keywords are in the Other Skills line')
        for run in holding:
            self.assertEqual(run.font.size, Pt(10.5), f'Same size as the template at that spot: {run.text!r}')
            self.assertEqual(str(run.font.color.rgb), '1F1F1F', f'Same colour as the template at that spot: {run.text!r}')
        doc = Document(docx)
        runs = [r for p in doc.paragraphs for r in p.runs if r.text.strip()]
        hidden = [r.text for r in runs if not visible(r)]
        self.assertEqual(hidden, [], 'No text in the resume is 1pt or white')


class WhenTheAiFails(Base):
    def expected_fallback(self):
        # The first 10 of the job's list that are not on the resume. The list here starts with two that are.
        return [w for w in self.keywords if w not in ('Python', 'SQL')][:10]

    def setUp(self):
        super().setUp()
        self.keywords = ['Python', 'Kotlin', 'SQL'] + JOB_KEYWORDS[1:]

    def check_fallback(self):
        r = self.web.post('/tailor', json={'jobUrl': self.job, 'techStack': self.keywords})
        self.assertNotEqual(r.headers.get('X-Resume-Source'), 'backup', 'The backup resume is not sent')
        words = self.spot_words(self.tailored(r))
        self.assertEqual(words, self.expected_fallback(), 'The first 10 job keywords that are not on the resume')

    def test_ac4_ai_unavailable_still_makes_a_tailored_resume(self):
        """AC-4: the AI can't be reached (no key): a tailored resume with the first 10 new keywords, not the backup."""
        def no_key():
            raise TypeError('Could not resolve authentication method')  # what the SDK raises with no key
        with mock.patch.object(ai, 'client_factory', no_key):
            self.check_fallback()

    def test_ac4_spending_limit_reached_still_makes_a_tailored_resume(self):
        """AC-4: the spending limit is reached: no AI call, and a tailored resume with the first 10 new keywords."""
        store.record_ai_usage(self.conn, 'answers', ai.ONLY_MODEL, 1000, 1000, store.spend_limit(self.conn) + 0.01)
        self.conn.commit()
        self.assertTrue(store.spend_reached(self.conn))
        self.check_fallback()
        self.assertEqual(self.ai.calls, [], 'No AI call past the limit')


class TwoPeople(Base):
    def setUp(self):
        super().setUp()
        add_person(self.conn, OTHER, 'other-key', 'user', 'Alex Other')
        self.conn.execute("INSERT INTO wallet_credits (user_id, amount_usd, at, by_user) VALUES (?, 10, 'x', ?)", (OTHER, ADMIN))
        self.conn.execute("INSERT INTO user_jobs (user_id, url, status, added_at, updated_at) VALUES (?, ?, 'New', 'x', 'x')", (OTHER, self.job))
        self.conn.commit()
        private = os.path.join(TMP, 'users', OTHER, 'private')
        make_template(os.path.join(private, 'Template.docx'))
        # Alex already knows Kotlin and Apache Kafka; Sam (the admin) knows neither.
        text_pdf(os.path.join(private, 'resume-backup.pdf'),
                 ['Alex Other', 'Backend Engineer', 'Languages: Kotlin, Java, SQL', 'Tools & Practices: Apache Kafka, Docker, Git'])
        # Sam's resume gets GraphQL and Terraform.
        text_pdf(os.path.join(TMP, 'resume-backup.pdf'), RESUME_LINES + ['Other: GraphQL, Terraform'])
        self.ai.picks = ['Kotlin', 'GraphQL', 'Apache Kafka', 'Terraform', 'Redis', 'gRPC', 'Snowflake', 'dbt', 'Airflow',
                         'Elasticsearch', 'OpenTelemetry', 'Datadog']

    def test_ac5_each_person_is_filtered_against_their_own_resume(self):
        """AC-5: two people, same job, different resumes: each spot is filtered against that person's own resume,
        and the job's saved keyword list is unchanged."""
        sam = self.spot_words(self.tailored(self.tailor()))
        alex = self.spot_words(self.tailored(self.tailor({'X-Job-Apply-Key': 'other-key'})))
        self.assertNotIn('GraphQL', sam)
        self.assertNotIn('Terraform', sam)
        self.assertIn('Kotlin', sam, f'Kotlin is new for Sam: {sam}')
        self.assertIn('Apache Kafka', sam, f'Apache Kafka is new for Sam: {sam}')
        self.assertNotIn('Kotlin', alex)
        self.assertNotIn('Apache Kafka', alex)
        self.assertIn('GraphQL', alex, f'GraphQL is new for Alex: {alex}')
        self.assertIn('Terraform', alex, f'Terraform is new for Alex: {alex}')
        saved = self.conn.execute('SELECT tech_stack FROM job_details WHERE url = ?', (self.job,)).fetchone()[0]
        self.assertEqual(saved, ', '.join(JOB_KEYWORDS), 'The job\'s full keyword list is unchanged by tailoring')
        listed = self.web.post('/tech-stack', json={'url': self.job}).get_json()
        self.assertEqual(listed.get('tools'), JOB_KEYWORDS, 'The filler still gets the full keyword list')


class Retries(Base):
    def test_ac6_same_resume_reuses_changed_resume_makes_a_new_one(self):
        """AC-6: tailoring the same job twice reuses the saved resume; after the resume changes, a new one is made."""
        first = self.tailor()
        self.tailored(first)
        again = self.tailor()
        self.assertEqual(again.data, first.data, 'The same resume is sent again')
        self.assertIn('saved resume reused', again.headers.get('X-Resume-Location', ''))
        self.assertEqual(len(self.made), 1, 'No new resume was made for the retry')
        # The person updates their resume: it now lists Kotlin and Redis.
        text_pdf(os.path.join(TMP, 'resume-backup.pdf'), RESUME_LINES + ['Other: Kotlin, Redis'])
        third = self.tailor()
        self.assertEqual(len(self.made), 2, 'A changed resume makes a new tailored resume')
        words = self.spot_words(self.tailored(third))
        self.assertNotIn('Kotlin', words)
        self.assertNotIn('Redis', words)


FIELDS = {
    'name': 'Sam Example', 'phone': '206-555-0100', 'email': 'sam@example.com', 'location': 'Seattle, WA',
    'linkedin': 'linkedin.com/in/sam-example', 'website': '', 'github': '', 'summary': 'Backend engineer, 6 years in C# and .NET.',
    'jobs': [{'company': 'Northwind Analytics', 'title': 'Senior Software Engineer', 'location': 'Seattle, WA',
              'dates': 'Jan 2019 to Feb 2025', 'tools': 'C#, .NET, Azure, SQL',
              'points': ['Built REST APIs in C# and .NET on Microsoft Azure.', 'Cut deploy time by half.']}],
    'skills': [{'category': 'Languages', 'items': 'C#, Python, TypeScript, SQL'},
               {'category': 'Tools & Practices', 'items': 'Git, Azure DevOps, unit testing'}],
    'education': ['B.S. Computer Science, State University, 2018'], 'sections': [],
}


def admin_style_without_marker(path):
    """An admin template complete enough for the builder to copy its styling, but with no {{JOB_DETAILS}} paragraph."""
    doc = Document()
    doc.add_heading('Sam Example', 1)
    doc.add_paragraph('206-555-0100 | sam@example.com | {{LOCATION}}')
    doc.add_heading('Experience', 2)
    doc.add_paragraph('Northwind Analytics\tJan 2019 to Feb 2025')
    doc.add_paragraph('Senior Software Engineer\tSeattle, WA')
    doc.add_paragraph().add_run('C#, .NET, Azure').italic = True
    doc.add_paragraph('Built REST APIs.', style='List Bullet')
    doc.add_heading('Skills', 2)
    p = doc.add_paragraph()
    p.add_run('Languages: ').bold = True
    p.add_run('C#, Python')
    doc.add_heading('Education', 2)
    doc.add_paragraph('B.S. Computer Science, State University, 2018')
    doc.save(path)


class ResumeBuilder(Base):
    def tailor_with(self, built):
        with mock.patch.object(server, 'TEMPLATE_PATH', built):
            return self.tailor()

    def check_other_skills(self, built):
        self.ai.picks = ['Kotlin', 'GraphQL', 'Apache Kafka', 'Terraform', 'Redis', 'gRPC', 'Snowflake', 'dbt']
        docx = self.tailored(self.tailor_with(built))
        words = self.spot_words(docx)
        self.assertEqual(words, self.ai.picks, 'The picked keywords follow "Other Skills:"')
        paragraph = self.other_skills_paragraph(docx)
        self.assertEqual([r.text for r in paragraph.runs if r.text.strip() and not visible(r)], [], 'The line is visible text')

    def test_ac7_plain_layout_shows_other_skills_label(self):
        """AC-7: a resume built in the plain layout (no admin template to follow) shows the picks after "Other Skills:"."""
        built = os.path.join(TMP, 'built-plain.docx')
        self.assertEqual(resume_builder.build(None, FIELDS, built), 'plain')
        self.check_other_skills(built)

    def test_ac7_styled_layout_from_a_template_without_marker_shows_other_skills_label(self):
        """AC-7: a resume built in the admin's style, from an admin template with no {{JOB_DETAILS}} marker, shows the
        picks after "Other Skills:"."""
        style = os.path.join(TMP, 'admin-style.docx')
        admin_style_without_marker(style)
        built = os.path.join(TMP, 'built-styled.docx')
        self.assertEqual(resume_builder.build(style, FIELDS, built), 'styled', 'The fixture is complete enough to copy styling')
        self.check_other_skills(built)


class Docs(unittest.TestCase):
    def test_ac9_readme_and_config_example_no_longer_describe_hidden_text(self):
        """AC-9: README.md has no "Redesign the tailor" item or hidden white text; config.example.json has no font settings."""
        with open(os.path.join(ROOT, 'README.md'), encoding='utf-8') as f:
            readme = f.read()
        self.assertNotIn('Redesign the tailor', readme)
        self.assertIsNone(re.search(r'hidden[^.\n]*white|white text|1\s?pt white', readme, re.I),
                          'README.md does not describe hidden white keyword text')
        with open(os.path.join(ROOT, 'config.example.json'), encoding='utf-8') as f:
            example = json.load(f)
        self.assertNotIn('font_size_pt', example)
        self.assertNotIn('font_color_hex', example)


if __name__ == '__main__':
    unittest.main()
