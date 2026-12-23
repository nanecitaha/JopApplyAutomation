import collections
import hashlib
import hmac
import os
import json
import uuid
import re
import subprocess
import time
from flask import Flask, g, request, jsonify, send_file
from flask_cors import CORS
from docx import Document

import access_key
import ai
import filler_record
import onboarding
import resume_builder
import store
from platform_tools import find_libreoffice
from resume_location import job_location, residency_conflict

app = Flask(__name__)
# The server holds your answers and can start applications, so only the filler extension may call it from a browser.
CORS(app, origins=[r'chrome-extension://.*'], expose_headers=['X-Resume-Source', 'X-Resume-Note', 'X-Resume-Location'])
LOCAL_HOSTS = {'localhost', '127.0.0.1'}

ROOT = store.ROOT

def load_private_env():
    """Read KEY=value lines from private/.env, such as ANTHROPIC_API_KEY."""
    path = os.path.join(ROOT, 'private', '.env')
    if os.path.isfile(path):
        with open(path, encoding='utf-8') as f:
            for line in f:
                if '=' in line and not line.lstrip().startswith('#'):
                    key, value = line.strip().split('=', 1)
                    os.environ[key.strip()] = value.strip().strip('"\'')

load_private_env()

# Load configuration. Relative paths start from the project folder.
CONFIG_PATH = os.environ.get('JOB_APPLY_CONFIG') or os.path.join(ROOT, 'private', 'config.json')
with open(CONFIG_PATH, 'r') as f:
    config = json.load(f)

def project_path(path):
    return path if os.path.isabs(path) else os.path.join(ROOT, path)

TEMPLATE_PATH = project_path(config.get("template_path"))
OUTPUT_DIR = project_path(config.get("output_dir"))
BACKUP_RESUME = project_path(config.get("backup_resume_path"))
DB_PATH = project_path(config.get("db_path"))
PROMPT_PATH = project_path(config.get("prompt_path"))
STYLE_PATH = project_path(config.get("answer_style_path", "private/answer-style.md"))
PLACEHOLDER = config.get("placeholder", "{{JOB_DETAILS}}")
FILE_NAME = config.get("file_name", "Resume.docx")
# One cover letter for every job (it isn't tailored). config cover_letter_path, else private/cover-letter.pdf or .docx.
COVER_LETTER_PATHS = [project_path(p) for p in ([config["cover_letter_path"]] if config.get("cover_letter_path")
                      else ["private/cover-letter.pdf", "private/cover-letter.docx"])]
# Where you live, for remote-only jobs. In-person jobs put their own city in the template's {{LOCATION}} instead.
LOCATION_PLACEHOLDER = config.get("location_placeholder", "{{LOCATION}}")
HOME_LOCATION = config.get("home_location", "")

# Each person's own files. The admin's are the ones in config.json (private/, as before); everyone else's are in their
# folder, data/users/<id>/, which only the app writes (uploads from their Account page).
Files = collections.namedtuple('Files', 'template output_dir backup_resume style cover_letters home_location file_name experience')
USERS_DIR = os.path.join(os.path.dirname(DB_PATH), 'users')
# Jobs and schools for Workday's My Experience page (smart-filler/experience.example.json).
EXPERIENCE_PATH = project_path(config.get('experience_path', 'private/experience.json'))


def files():
    if 'files' not in g:
        who = store.person(db(), store.uid(db()))
        folder = (who['folder'] if who else '') or '.'
        if folder == '.':
            g.files = Files(TEMPLATE_PATH, OUTPUT_DIR, BACKUP_RESUME, STYLE_PATH, COVER_LETTER_PATHS, HOME_LOCATION, FILE_NAME, EXPERIENCE_PATH)
        else:
            base = os.path.join(USERS_DIR, who['id'])
            if not re.fullmatch(r'[0-9a-f-]{36}', who['id']):
                raise PermissionError('This person has no folder.')
            settings = store.get_settings(db())
            private = os.path.join(base, 'private')
            g.files = Files(os.path.join(private, 'Template.docx'), os.path.join(base, 'resumes'), os.path.join(private, 'resume-backup.pdf'),
                            os.path.join(private, 'answer-style.md'),
                            [os.path.join(private, 'cover-letter.pdf'), os.path.join(private, 'cover-letter.docx')],
                            settings.get('home_location') or '', settings.get('file_name') or 'Resume.docx',
                            os.path.join(private, 'experience.json'))
    return g.files


def db():
    if 'conn' not in g:
        g.conn = store.connect(DB_PATH)
    return g.conn

@app.teardown_appcontext
def close_db(_):
    conn = g.pop('conn', None)
    if conn is not None:
        conn.close()

_extension_noted_at = 0

def note_extension_seen():
    """So the dashboard can say whether the extension is set up. Written at most once a minute."""
    global _extension_noted_at
    now = time.time()
    if now - _extension_noted_at > 60:
        _extension_noted_at = now
        path = os.path.join(os.path.dirname(DB_PATH), 'extension-seen')
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'w') as f:
            f.write(str(now))

_access_key = None


def server_access_key():
    """The admin's copy key (private/access-key), made on first use. On a database just migrated it becomes the admin's
    key (users.key_hash). Every other person has their own key, from their Account page."""
    global _access_key
    if _access_key is None:
        _access_key = access_key.load(CONFIG_PATH, create=True)
    return _access_key


def claim_admin_key(conn):
    """Right after the migration the admin has no key fingerprint yet: this copy's key becomes theirs."""
    admin = store.admin_without_key(conn)
    if admin:
        store.set_key_hash(conn, admin['id'], access_key.fingerprint(server_access_key()))


# Requests that need no key: a browser's CORS preflight (it never carries one) and the health check, which shows nothing.
OPEN_PATHS = {'/test'}
# The sign-in gateway asks for these for the person signed in there (docs/onboarding-and-messages.md), proving itself with
# its secret (private/gateway-secret) the way it does to the dashboard. Nothing else is reachable that way.
GATEWAY_PATHS = {'/onboarding/build-questions', '/onboarding/cover-letter', '/onboarding/prefill', '/onboarding/setup',
                 '/onboarding/resume-read', '/onboarding/resume-build'}
GATEWAY_SECRET_PATH = os.path.join(os.path.dirname(CONFIG_PATH), 'gateway-secret')
_gateway_secret = {'value': None, 'read': 0}


def gateway_secret():
    if time.time() - _gateway_secret['read'] > 30:
        try:
            with open(GATEWAY_SECRET_PATH, encoding='utf-8') as f:
                _gateway_secret['value'] = f.read().strip() or None
        except OSError:
            _gateway_secret['value'] = None
        _gateway_secret['read'] = time.time()
    return _gateway_secret['value']


def from_gateway():
    """The request carries the gateway's own secret (it came through the sign-in gateway)."""
    secret, given = gateway_secret(), request.headers.get('X-Job-Apply-Gateway') or ''
    return bool(secret and given and hmac.compare_digest(secret, given))


def person_from_gateway():
    if not from_gateway():
        return None
    who = store.person(db(), request.headers.get('X-Job-Apply-User') or '')
    return who if who and who['status'] == 'approved' else None
_devices_noted = {}


def caller_ip():
    """The caller's address: through the gateway (Smart Filler from anywhere), the one it was given; else this machine's."""
    if from_gateway():
        forwarded = (request.headers.get('X-Forwarded-For') or '').split(',')[-1].strip()
        if forwarded:
            return forwarded[:64]
    return request.remote_addr or ''


@app.before_request
def only_the_extension():
    host = (request.host or '').rsplit(':', 1)[0]
    origin = request.headers.get('Origin', '')
    if host not in LOCAL_HOSTS or (origin and not origin.startswith('chrome-extension://')):
        return jsonify({"error": "Forbidden"}), 403
    if request.method == 'OPTIONS' or request.path in OPEN_PATHS:
        return None
    given = request.headers.get(access_key.HEADER) or ''
    who = store.person_for_key_hash(db(), access_key.fingerprint(given)) if given else None
    if not who and request.path in GATEWAY_PATHS:
        who = person_from_gateway()
    if not who:
        return jsonify({"error": "Missing or wrong access key. Download Smart Filler again from the website."}), 401
    # Through the gateway, its secret and its person header must both be right and name the key's own person.
    if request.headers.get('X-Job-Apply-Gateway') and not (from_gateway() and request.headers.get('X-Job-Apply-User') == who['id']):
        return jsonify({"error": "Forbidden"}), 403
    # From here on every read and write is this person's own (store.uid).
    db().uid = who['id']
    g.person = who
    # The filler this request starts calls back with the same key, so it works for the same person.
    g.key = given
    store.seen(db(), who['id'], caller_ip())
    device = request.headers.get('X-Job-Apply-Device')
    if device and time.time() - _devices_noted.get((who['id'], device), 0) > 60:
        _devices_noted[(who['id'], device)] = time.time()
        store.note_device(db(), device, request.headers.get('X-Job-Apply-Version'), request.headers.get('User-Agent', '')[:200],
                          request.headers.get('Sec-CH-UA-Platform', '')[:40] or None, caller_ip())
    if origin:
        note_extension_seen()

def sanitize_filename(name):
    return re.sub(r'[<>:"/\\|?*]', '', name).strip().replace(" ", "_")

def replace_keeping_style(paragraph, placeholder, value):
    """Swaps the placeholder for the value in the template's own font, even when Word split it across several runs."""
    while placeholder in paragraph.text:
        runs = paragraph.runs
        text = ''.join(r.text for r in runs)
        start = text.index(placeholder)
        end = start + len(placeholder)
        pos, first = 0, None
        for run in runs:
            run_start, run_end = pos, pos + len(run.text)
            pos = run_end
            if run_end <= start or run_start >= end:
                continue
            keep_before = run.text[:max(0, start - run_start)] if first is None else ''
            keep_after = run.text[end - run_start:] if run_end > end else ''
            if first is None:
                first = run
                run.text = keep_before + value + keep_after
            else:
                run.text = keep_after
        if first is None:  # the placeholder is not in any run (a field or hyperlink); leave it rather than loop
            break

def fill_location(doc, value):
    paragraphs = list(doc.paragraphs)
    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                paragraphs += cell.paragraphs
    for section in doc.sections:
        for part in (section.header, section.footer):
            # Reading an absent header makes python-docx add an empty one, which takes space and can add a page.
            if not part.is_linked_to_previous:
                paragraphs += part.paragraphs
    for paragraph in paragraphs:
        if LOCATION_PLACEHOLDER in paragraph.text:
            replace_keeping_style(paragraph, LOCATION_PLACEHOLDER, value)

def copy_to_clipboard(text):
    if os.name == 'nt':
        subprocess.run(['clip.exe'], input=text.encode('utf-16'), check=False)
        return
    process = subprocess.Popen('pbcopy', env={'LANG': 'en_US.UTF-8'}, stdin=subprocess.PIPE)
    process.communicate(text.encode('utf-8'))

@app.route('/generate', methods=['POST'])
def generate_doc():
    data = request.json
    company = sanitize_filename(data.get('company', 'Unknown_Company'))
    role = sanitize_filename(data.get('role', 'Unknown_Role'))
    details = data.get('details', '')
    tech_stack = data.get('techStack', 'Not found')
    full_jd = data.get('fullJd', '')

    guid = str(uuid.uuid4())[:8]
    
    # 1. Create the unique application folder
    folder_name = f"{company}_{role}_{guid}"
    folder_path = os.path.join(files().output_dir, folder_name)
    os.makedirs(folder_path, exist_ok=True)

    # 2. Log it in the database (including the full JD)
    store.log_resume(db(), data.get('jobUrl'), company, role, tech_stack, folder_path, 'tailored', full_jd, data.get('contextKey'))

    # 3. Open template and replace text
    doc = Document(files().template)
    for paragraph in doc.paragraphs:
        replace_keeping_style(paragraph, PLACEHOLDER, details)
    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                for paragraph in cell.paragraphs:
                    replace_keeping_style(paragraph, PLACEHOLDER, details)
    fill_location(doc, data.get('location') or files().home_location)

    # 4. Save temporary .docx
    temp_docx_path = os.path.join(folder_path, files().file_name)
    doc.save(temp_docx_path)

    # 5. Convert to PDF using LibreOffice (Headless Mode)
    libreoffice_path = find_libreoffice()
    try:
        if not libreoffice_path:
            raise FileNotFoundError('LibreOffice was not found.')
        subprocess.run([
            libreoffice_path, 
            '--headless', 
            '--convert-to', 'pdf', 
            temp_docx_path, 
            '--outdir', folder_path
        ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        
        if os.path.exists(temp_docx_path):
            os.remove(temp_docx_path)
    except Exception as e:
        print(f"LibreOffice PDF Conversion failed: {e}")

    # 6. Copy folder path to clipboard (/tailor turns this off and copies the file path itself, if asked)
    if data.get('copyToClipboard', True):
        copy_to_clipboard(folder_path)

    return jsonify({"status": "success", "path": folder_path})

def resume_key(stack_text, location, resume_text=''):
    """Everything a tailored resume is made from: the template, the job's keywords, the location and the person's resume
    (which decides the Other Skills picks). None if the template can't be read, so a new one is made."""
    try:
        with open(files().template, 'rb') as f:
            template = hashlib.sha256(f.read()).hexdigest()
    except OSError:
        return None
    parts = [template, stack_text, location, files().file_name, PLACEHOLDER, LOCATION_PLACEHOLDER,
             hashlib.sha256((resume_text or '').encode('utf-8')).hexdigest()]
    return hashlib.sha256(json.dumps(parts, ensure_ascii=False).encode('utf-8')).hexdigest()

def resume_text():
    """The person's resume text, or '' when their backup resume can't be read."""
    try:
        return ai.read_resume_text(files().backup_resume)
    except Exception:
        return ''

def other_skills(conn, keywords, job_url=None, text=None):
    """The resume's Other Skills line: up to 10 job keywords not on the person's resume, most important first. When the
    AI can't pick, the first 10 not on the resume, in the posting's order."""
    text = resume_text() if text is None else text
    if text:
        try:
            return ai.select_other_skills(conn, keywords, text, job_url=job_url)
        except ai.AiUnavailable as e:
            print(f"Other Skills picked without the AI: {e}")
    return ai.keywords_not_on_resume(keywords, text)[:10]

def job_label(job):
    return f"{job['company'] or job['board']} - {job['title']}"

def stack_list(text):
    return [t.strip() for t in (text or '').split(',') if t.strip()]

# For the filler: this job's tech stack. Saved in the database after the first time, otherwise read by the AI.
@app.route('/tech-stack', methods=['POST'])
def tech_stack():
    data = request.json or {}
    conn = db()
    job = store.find_job(conn, data.get('url', ''))
    if job and job['tech_stack']:
        return jsonify({"ok": True, "tools": stack_list(job['tech_stack']), "source": "saved", "fullJd": job['description'] or ''})
    jd = (job['description'] if job else '') or data.get('jd', '')
    if not jd.strip():
        return jsonify({"ok": False, "message": "No job description to read the tech stack from."})
    try:
        tools = ai.extract_tech_stack(conn, jd, PROMPT_PATH, job_url=job['url'] if job else None)
    except ai.AiUnavailable as e:
        return jsonify({"ok": False, "message": str(e), "fullJd": jd})
    if job:
        store.save_tech_stack(conn, job['url'], tools)
    return jsonify({"ok": True, "tools": tools, "source": "ai", "fullJd": jd})

# Who did what (user_activity): every change a person makes through the server, by its path. Only ids and URLs go in,
# never what was typed.

@app.after_request
def note_activity(response):
    who = g.get('person')
    if who and request.method == 'POST' and response.status_code < 400 and request.path not in ('/bank/upsert',):
        try:
            data = request.get_json(silent=True) or {}
            target = next((str(data[k])[:500] for k in ('url', 'jobUrl', 'applicationId', 'runId') if data.get(k) not in (None, '')), None)
            detail = {k: data[k] for k in ('outcome', 'count', 'mode') if k in data}
            store.log_activity(db(), f'server{request.path}'[:120], target, detail or None, caller_ip(), 'extension')
            db().commit()
        except Exception:
            pass  # the log never stops a request
    return response


@app.after_request
def report_filler_ai_usage(response):
    if request.path in ('/ai/answer', '/ai/repair', '/ai/choose', '/ai/field-step', '/ai/workday-step'):
        response.headers['X-Filler-AI-Usage'] = json.dumps(getattr(g, 'filler_ai_usage', []), separators=(',', ':'))
    return response


@app.route('/ai/repair', methods=['POST'])
def ai_repair():
    try:
        result = ai.repair_field(db(), (request.json or {}).get('field'))
        return jsonify({'ok': True, 'repair': result})
    except ai.AiUnavailable as e:
        return jsonify({'ok': False, 'message': str(e)})

# The field agent (docs/no-stop-filler.md, step 5): one action at a time for a field no known pattern could fill.
@app.route('/ai/field-step', methods=['POST'])
def ai_field_step():
    try:
        return jsonify({'ok': True, 'step': ai.field_step(db(), request.json or {})})
    except ai.AiUnavailable as e:
        return jsonify({'ok': False, 'message': str(e)})


# The Workday field agent (docs/workday-field-agent.md): up to four actions for one Workday dropdown.
@app.route('/ai/workday-step', methods=['POST'])
def ai_workday_step():
    try:
        return jsonify({'ok': True, 'step': ai.workday_step(db(), request.json or {})})
    except ai.AiUnavailable as e:
        return jsonify({'ok': False, 'message': str(e)})


# Recipes: the steps that filled a field before, by site and the field's shape, replayed with no AI (step 5).
@app.route('/recipes/find', methods=['POST'])
def recipe_find():
    data = request.json or {}
    return jsonify({'ok': True, 'recipe': store.get_recipe(db(), str(data.get('site') or ''), str(data.get('signature') or ''))})


@app.route('/recipes/save', methods=['POST'])
def recipe_save():
    data = request.json or {}
    ok = store.save_recipe(db(), str(data.get('site') or ''), str(data.get('signature') or ''), data.get('steps'), str(data.get('question') or ''))
    return jsonify({'ok': ok})


@app.route('/recipes/forget', methods=['POST'])
def recipe_forget():
    data = request.json or {}
    store.forget_recipe(db(), str(data.get('site') or ''), str(data.get('signature') or ''))
    return jsonify({'ok': True})


# For the page-by-page filler: what each offered option claims, so it can check them against the saved facts.
@app.route('/ai/choose', methods=['POST'])
def ai_choose():
    try:
        return jsonify({'ok': True, 'choice': ai.choose_option(db(), (request.json or {}).get('choice'))})
    except ai.AiUnavailable as e:
        return jsonify({'ok': False, 'message': str(e)})



# For the filler: answers to the questions the answer bank couldn't answer.
@app.route('/ai/answer', methods=['POST'])
def ai_answer():
    data = request.json or {}
    conn = db()
    questions = data.get('questions') or []
    job = store.find_job(conn, data.get('url', ''))
    jd = (job['description'] if job else '') or data.get('jd', '')
    try:
        place = job_location(job, files().home_location)
        location_note = (f"For this application you live in {place['location']}: it's what this job's resume and form show. "
                         f"Use it for every question about where you live, reside or are based, state residency included; "
                         f"the resume's other address does not apply.") if place['inPerson'] else ''
        answers = ai.answer_questions(conn, questions, ai.read_resume_text(files().backup_resume), jd, job_url=job['url'] if job else None, style=ai.read_style(files().style), location_note=location_note)
        # Never a claim to live somewhere other than this application's location ("I am a California resident" on a
        # form that says Renton, WA): the question is left for you.
        for qid, result in list(answers.items()):
            other = result.get('status') == 'answered' and residency_conflict(result.get('answer'), place['location'])
            if other:
                answers[qid] = {'status': 'unknown', 'answer': '', 'reason': f"It said you live in {other}, but this application gives your location as {place['location']}."}
    except ai.AiUnavailable as e:
        return jsonify({"ok": False, "message": str(e), "answers": {}})
    return jsonify({"ok": True, "answers": answers})

# For the filler: the location the resume shows for this job. An in-person job's city also answers the form's
# location questions, so the form and the resume agree.
@app.route('/job-location', methods=['POST'])
def job_location_route():
    return jsonify(job_location(store.find_job(db(), (request.json or {}).get('url', '')), files().home_location))

# For the filler: does this form rule the job out for this person? Batches skip those.
@app.route('/job-check', methods=['POST'])
def job_check():
    settings = store.get_settings(db())
    for question in (request.json or {}).get('questions', []):
        reason = store.skip_reason(settings, str(question))
        if reason:
            return jsonify({"skipReason": reason})
    return jsonify({"skipReason": None})

# Getting started (docs/onboarding-and-messages.md), asked for by the sign-in gateway.
@app.route('/onboarding/build-questions', methods=['POST'])
def onboarding_build_questions():
    if g.person['role'] != 'admin':
        return jsonify({"ok": False, "message": "Only the admin builds the questions."}), 403
    try:
        style = ''
        if os.path.isfile(files().style):
            with open(files().style, encoding='utf-8') as f:
                style = f.read()
        n = onboarding.build_questions(db(), style)
    except ai.AiUnavailable as e:
        return jsonify({"ok": False, "message": str(e)})
    return jsonify({"ok": True, "count": n})


@app.route('/onboarding/prefill', methods=['POST'])
def onboarding_prefill():
    """Reads the person's resume and drafts answers and extra questions for them to check (onboarding.prefill_from_resume)."""
    try:
        answers, extra = onboarding.prefill_from_resume(db(), files().template)
    except ai.AiUnavailable as e:
        return jsonify({"ok": False, "message": str(e)})
    return jsonify({"ok": True, "answers": answers, "extra": extra})


@app.route('/onboarding/resume-read', methods=['POST'])
def onboarding_resume_read():
    """Their resume (the PDF they uploaded, or a .docx without the markers) read into fields for them to edit."""
    private = os.path.dirname(files().template)
    source = 'pdf' if (request.json or {}).get('source') == 'pdf' else 'docx'
    path = files().backup_resume if source == 'pdf' else os.path.join(private, 'resume-source.docx')
    try:
        fields = resume_builder.read_fields(db(), path)
    except ai.AiUnavailable as e:
        return jsonify({"ok": False, "message": str(e)})
    except ValueError:
        return jsonify({"ok": False, "message": "The AI returned something that could not be read."})
    conn = db()
    conn.execute("""INSERT INTO onboarding_resume (user_id, data, source, status, made_at) VALUES (?, ?, ?, 'draft', ?)
                    ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, source = excluded.source, status = 'draft',
                      made_at = excluded.made_at, built_at = NULL""", (store.uid(conn), json.dumps(fields, ensure_ascii=False), source, store.now()))
    conn.commit()
    return jsonify({"ok": True, "jobs": len(fields['jobs'])})


@app.route('/onboarding/resume-build', methods=['POST'])
def onboarding_resume_build():
    """Their template built from their (edited) fields in the admin's template's style, and its first page as a picture:
    template-built.docx and .png next to their files. It becomes their template only when they choose to use it."""
    fields = resume_builder.clean_fields(request.json or {})
    private = os.path.dirname(files().template)
    os.makedirs(private, exist_ok=True)
    out = os.path.join(private, 'template-built.docx')
    kind = resume_builder.build(TEMPLATE_PATH, fields, out)
    shown = resume_builder.preview(out, os.path.join(private, 'template-built.png'))
    conn = db()
    conn.execute("""UPDATE onboarding_resume SET data = ?, status = 'built', built_at = ? WHERE user_id = ?""",
                 (json.dumps(fields, ensure_ascii=False), store.now(), store.uid(conn)))
    conn.commit()
    return jsonify({"ok": True, "layout": kind, "preview": shown})


@app.route('/onboarding/setup', methods=['POST'])
def onboarding_setup():
    """The last step of Getting started: their job search set up from resume and answers, for them to check."""
    ai_ran, note = onboarding.setup_from_resume(db(), files().template)
    return jsonify({"ok": True, "ai": ai_ran, "note": note})


@app.route('/onboarding/cover-letter', methods=['POST'])
def onboarding_cover_letter():
    out = next((p for p in files().cover_letters if p.endswith('.docx')), None)
    if not out:
        return jsonify({"ok": False, "message": "No place to save a cover letter."})
    try:
        text = onboarding.write_cover_letter(db(), files().template, out)
    except ai.AiUnavailable as e:
        return jsonify({"ok": False, "message": str(e)})
    return jsonify({"ok": True, "text": text})


@app.route('/spend', methods=['GET'])
def spend():
    conn = db()
    settings = store.get_settings(conn)
    return jsonify({"spent": round(store.spent(conn), 4), "limit": settings['spend_limit_usd'], "model": ai.ONLY_MODEL})

# The filler's answer bank lives in the database; the extension keeps a copy for matching.
@app.route('/bank', methods=['GET'])
def get_bank():
    return jsonify({"entries": store.get_bank(db())})

@app.route('/bank/upsert', methods=['POST'])
def upsert_bank():
    data = request.json or {}
    # The AI's old entries stay deleted: an extension whose own copy of the bank still has them can send them back.
    entries = [e for e in data.get('entries', []) if e.get('id') and e.get('auto') is not True and not str(e['id']).startswith('reviewed_')]
    locked = store.upsert_bank(db(), entries, data.get('deleted', []),
                               admin=g.person['role'] == 'admin')
    # Locked entries (your name) stay as the admin set them; the extension takes these back into its own copy.
    bank = store.get_bank(db())
    return jsonify({"ok": True, "locked": {i: bank[i] for i in locked if i in bank}})

# Batches: the panel's Start button, then one job at a time.
@app.route('/batch/start', methods=['POST'])
def batch_start():
    data = request.json or {}
    try:
        count = int(data.get('count'))
    except (TypeError, ValueError):
        count = 0
    if count < 1:
        return jsonify({"ok": False, "message": "Enter how many jobs to apply to."})
    conn = db()
    return jsonify(store.start_batch(conn, count, 'auto' if data.get('mode') == 'auto' else 'manual'))

@app.route('/batch/next', methods=['POST'])
def batch_next():
    data = request.json or {}
    job = store.next_in_batch(db(), data.get('runId'), 'auto' if data.get('mode') == 'auto' else 'manual')
    if job.get('done') is False:
        job['filler'] = filler_for(job.get('applyUrl'))
    return jsonify(job)

@app.route('/batch/stop', methods=['POST'])
def batch_stop():
    conn = db()
    data = request.json or {}
    # Smart Filler stops a batch itself when 3 jobs in a row end the same way; any other stop is the person's.
    reason = 'Stopped: 3 jobs in a row ended the same way.' if data.get('why') == 'same_failure' else 'Stopped by you.'
    result = store.end_batch(conn, data.get('runId'), reason)
    store.clean_up_stale(conn)
    store.release_abandoned(conn)
    return jsonify(result)

@app.route('/applications/<int:application_id>/submitting', methods=['POST'])
def application_submitting(application_id):
    return jsonify({"ok": store.mark_submitting(db(), application_id)})

@app.route('/applications/<int:application_id>/finish', methods=['POST'])
def application_finish(application_id):
    data = request.json or {}
    try:
        ok = store.finish_application(db(), application_id, data.get('outcome'), data.get('reason'), data.get('answers'), data.get('resumeSource'))
    except ValueError as e:
        return jsonify({"ok": False, "message": str(e)}), 400
    return jsonify({"ok": ok})

# For the "Next job" button: the first job in the queue, without starting a batch.
@app.route('/next-job', methods=['GET'])
def next_job():
    job, stats = store.next_eligible(db())
    if not job:
        return jsonify({"found": False, "message": store.empty_queue_message(stats)})
    return jsonify({"found": True, "applyUrl": store.form_url(job['ats'], job['apply_url']), "companyAndTitle": f"{job['company'] or ''} - {job['title']}",
                    "remaining": len(stats['ready']), "platform": store.PLATFORM_NAMES.get(job['ats'], job['ats'])})

# For the "Mark as applied" button.
@app.route('/mark-applied', methods=['POST'])
def mark_applied():
    job = store.mark_applied(db(), (request.json or {}).get('url', ''))
    if not job:
        return jsonify({"ok": False, "message": "This page's job isn't in the database."}), 404
    return jsonify({"ok": True, "companyAndTitle": job_label(job)})

def company_and_role(title):
    """Best guess from the page title: "Job Application for <role> at <company>" or "<company> - <role>"."""
    title = re.sub(r'^\s*job application for\s+', '', title or '', flags=re.I).strip()
    m = re.match(r'(.+?)\s+at\s+(.+)$', title, re.I)
    if m:
        return m.group(2), m.group(1)
    parts = [p.strip() for p in re.split(r'\s+[-|\u2013]\s+', title) if p.strip()]
    if len(parts) >= 2:
        return parts[0], parts[1]
    return 'Unknown_Company', title or 'Unknown_Role'

def send_resume(file_path, name, source, note='', data=None, location=''):
    if data and data.get('copyPath'):  # the filler's displayResumePath setting
        copy_to_clipboard(file_path)
    response = send_file(file_path, as_attachment=True, download_name=name)
    response.headers['X-Resume-Source'] = source
    response.headers['X-Resume-Note'] = note.encode('ascii', 'ignore').decode()[:200]
    if location:
        response.headers['X-Resume-Location'] = location.encode('ascii', 'ignore').decode()[:200]
    return response

def send_backup(data, job_url, company, role, jd, reason):
    if not os.path.isfile(files().backup_resume):
        return jsonify({"status": "error", "message": f"{reason} No backup resume at {files().backup_resume}."}), 500
    store.log_resume(db(), job_url, company, role, '', files().backup_resume, 'backup', jd)
    print(f"Using the backup resume: {reason}")
    base = os.path.splitext(files().file_name)[0]
    return send_resume(files().backup_resume, base + '.pdf', 'backup', reason, data)

# For the filler: the tailored resume for this job as a PDF, or the backup resume if that can't be made.
@app.route('/tailor', methods=['POST'])
def tailor():
    data = request.json or {}
    stack = data.get('techStack') or []
    stack_text = ', '.join(stack) if isinstance(stack, list) else str(stack)
    job = store.find_job(db(), data.get('jobUrl', ''))
    if job and job['company']:
        company, role = job['company'], job['title']
    else:
        company, role = company_and_role(data.get('pageTitle', ''))
    job_url = job['url'] if job else data.get('jobUrl')
    jd = (job['description'] if job else '') or data.get('jd', '')
    if not stack_text:
        return send_backup(data, job_url, company, role, jd, data.get('stackError') or 'No tech stack for this job.')
    place = job_location(job, files().home_location)
    location, location_reason = place['location'], place['reason']
    print(f"Resume location for {company} - {role}: {location or '(none set)'} ({location_reason})")
    shown_location = f'{location} ({location_reason})' if location else ''
    # A retry of the same job reuses its resume, unless anything that goes into it changed.
    text = resume_text()
    key = resume_key(stack_text, location, text)
    saved = key and store.saved_resume(db(), job_url, key)
    saved_pdf = saved and os.path.join(saved['folder_path'], os.path.splitext(files().file_name)[0] + '.pdf')
    if saved_pdf and os.path.isfile(saved_pdf):
        print(f"Reusing the resume made {saved['created_at'][:16]} for {company} - {role}")
        return send_resume(saved_pdf, os.path.basename(saved_pdf), 'tailored', '', data, f'{shown_location}, saved resume reused'.lstrip(', '))
    try:
        picked = other_skills(db(), stack_list(stack_text), job_url, text)
        payload = {'company': company, 'role': role, 'details': ', '.join(picked), 'jobUrl': job_url, 'contextKey': key,
                   'techStack': stack_text, 'fullJd': jd, 'copyToClipboard': False, 'location': location}
        with app.test_request_context('/generate', method='POST', json=payload):
            folder_path = generate_doc().get_json()['path']
    except Exception as e:  # any tailoring failure still leaves a resume to send
        return send_backup(data, job_url, company, role, jd, f'Tailoring failed: {e}')
    pdf = os.path.join(folder_path, os.path.splitext(files().file_name)[0] + '.pdf')
    if os.path.isfile(pdf):
        return send_resume(pdf, os.path.basename(pdf), 'tailored', '', data, shown_location)
    return send_backup(data, job_url, company, role, jd, 'The tailored PDF was not created.')

def cover_letter_pdf():
    """The cover letter as a file to attach: a PDF as it is, a .docx turned into a PDF once (and again when it
    changes). Returns (path, name) or (None, reason)."""
    source = next((p for p in files().cover_letters if os.path.isfile(p)), None)
    if not source:
        return None, 'No cover letter is set up. Save it as private/cover-letter.pdf (or .docx), or set cover_letter_path in private/config.json.'
    base = os.path.splitext(files().file_name)[0]
    name = (re.sub(r'resume|cv', 'Cover_Letter', base, flags=re.I) if re.search(r'resume|cv', base, re.I) else base + '_Cover_Letter') + '.pdf'
    if source.lower().endswith('.pdf'):
        return source, name
    out_dir = os.path.join(files().output_dir, '_cover-letter')
    pdf = os.path.join(out_dir, os.path.splitext(os.path.basename(source))[0] + '.pdf')
    if not (os.path.isfile(pdf) and os.path.getmtime(pdf) >= os.path.getmtime(source)):
        os.makedirs(out_dir, exist_ok=True)
        try:
            soffice = find_libreoffice()
            if not soffice:
                raise FileNotFoundError('LibreOffice was not found')
            subprocess.run([soffice, '--headless', '--convert-to', 'pdf', source, '--outdir', out_dir], check=True,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
        except Exception as e:
            print(f"Cover letter PDF conversion failed: {e}")
    if os.path.isfile(pdf):
        return pdf, name
    return source, os.path.splitext(name)[0] + '.docx'  # the original, if it couldn't be turned into a PDF


# For the filler: the cover letter, the same file for every job.
@app.route('/cover-letter', methods=['GET'])
def cover_letter():
    path, name = cover_letter_pdf()
    if not path:
        return jsonify({"status": "none", "message": name}), 404
    return send_file(path, as_attachment=True, download_name=name)


# For Smart Filler's Workday filler: the person's jobs and schools (from Getting started or their Account page).
@app.route('/experience', methods=['GET'])
def experience():
    try:
        with open(files().experience, encoding='utf-8') as f:
            data = json.load(f)
    except (OSError, ValueError):
        data = None
    return jsonify({"experience": data if isinstance(data, dict) else None})


@app.route('/test', methods=['GET'])
def test():
    return jsonify({"status": "success"})

# ---------- the page-by-page filler (smart-filler/) ----------
# Multi-page sites that need an account (Workday) are filled by smart-filler in its own Chrome window. The extension
# starts it here and polls for its progress; one run at a time, since it has one browser profile.
SMART_HOSTS = re.compile(r'\.(myworkdayjobs|myworkdaysite)\.com$', re.I)
SMART_DIR = os.path.join(os.path.dirname(DB_PATH), 'smart-filler', 'runs')  # next to the database, like the filler's reports
SMART_CLI = os.path.join(ROOT, 'smart-filler', 'src', 'cli.js')
smart_runs = {}  # run id -> Popen
smart_owner = {}  # run id -> the user id of the person who started it
smart_meta = {}  # run id -> {application_id, recorded}: the run's fields and AI calls go into the database once it ends


def filler_for(url):
    """'smart' for a site the page-by-page filler handles, 'page' for the extension's own filler."""
    from urllib.parse import urlparse
    try:
        host = urlparse(url or '').hostname or ''
    except ValueError:
        host = ''
    return 'smart' if SMART_HOSTS.search(host) else 'page'


def node_path():
    import shutil
    for path in (shutil.which('node'), '/opt/homebrew/bin/node', '/usr/local/bin/node'):
        if path and os.path.isfile(path):
            return path
    return None


DONE_GRACE_S = 15  # a run that said it's done has this long to exit before it's stopped


def finished_but_alive(run_id):
    """A filler that wrote its final status a while ago but is still running is stuck, not busy."""
    path = os.path.join(SMART_DIR, f'{run_id}.json')
    try:
        with open(path) as f:
            done = json.load(f).get('state') == 'done'
        return done and time.time() - os.path.getmtime(path) > DONE_GRACE_S
    except (OSError, ValueError):
        return False


def end_run(proc):
    """Ask a filler to stop, and make it stop if it doesn't."""
    if proc.poll() is not None:
        return
    proc.terminate()
    try:
        proc.wait(5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(5)


def smart_running():
    for rid, p in smart_runs.items():
        if p.poll() is None and finished_but_alive(rid):
            end_run(p)
    return next((rid for rid, p in smart_runs.items() if p.poll() is None), None)


@app.route('/filler-for', methods=['POST'])
def which_filler():
    return jsonify({"filler": filler_for((request.json or {}).get('url', ''))})


def auto_submit_allowed(application_id, url):
    if isinstance(application_id, bool) or not isinstance(application_id, int):
        return False
    row = db().execute("""SELECT a.mode, a.status, a.apply_url, j.ats FROM applications a JOIN jobs j ON j.url = a.job_url
                          WHERE a.user_id = ? AND a.id = ?""", (store.uid(db()), application_id)).fetchone()
    return bool(row) and row['mode'] == 'auto' and row['status'] == 'in_progress' \
        and url in (row['apply_url'], store.form_url(row['ats'], row['apply_url']))


@app.route('/smart-fill/start', methods=['POST'])
def smart_fill_start():
    data = request.json or {}
    url = data.get('url', '')
    if not url.startswith('http'):
        return jsonify({"ok": False, "message": "No job address to fill."})
    busy = smart_running()
    if busy:
        return jsonify({"ok": False, "busy": True, "message": "The page-by-page filler is already filling a job. Finish or close that window first."})
    node = node_path()
    if not node:
        return jsonify({"ok": False, "message": "Node.js was not found, so the page-by-page filler can't run."})
    run_id = uuid.uuid4().hex[:10]
    os.makedirs(SMART_DIR, exist_ok=True)
    status_file = os.path.join(SMART_DIR, f'{run_id}.json')
    args = [node, SMART_CLI, 'fill', url, '--status-file', status_file, '--server', request.host_url.rstrip('/')]
    if data.get('company'):
        args += ['--company', str(data['company'])]
    if os.environ.get('SMART_FILL_HEADLESS'):  # tests only: no window to wait on
        args.append('--headless')
    # Submit only for a job an Auto batch is applying to right now, at that job's own address. Everything else (Manual
    # batches, the panel's Fill button) stops at Review, and you submit in the filler's window.
    # Where the app's own record puts this job (from its location): a question about "the country of this job" can
    # then use the saved U.S. answers even when the page doesn't spell the country out.
    row = db().execute('SELECT region FROM jobs WHERE url = ? OR apply_url = ? LIMIT 1', (url, url)).fetchone()  # shared posting
    if row and row['region'] == 'us':
        args += ['--job-region', 'us']
    if auto_submit_allowed(data.get('applicationId'), url):
        args += ['--submit', '--application-id', str(int(data['applicationId']))]
    log = open(os.path.join(SMART_DIR, f'{run_id}.log'), 'w')
    # Same process group as the server: quitting the app (the launcher stops the whole group) also stops the filler
    # and closes its Chrome window.
    # The filler calls back with the key of the person who started it, so it reads and writes only their rows.
    smart_runs[run_id] = subprocess.Popen(args, cwd=ROOT, stdout=log, stderr=subprocess.STDOUT,
                                          env={**os.environ, 'JOB_APPLY_KEY': g.key, 'JOB_APPLY_USER': store.uid(db())})
    smart_owner[run_id] = store.uid(db())
    application = data.get('applicationId')
    smart_meta[run_id] = {'application_id': application if isinstance(application, int) and not isinstance(application, bool) else None,
                          'recorded': False}
    print(f"Page-by-page filler started for {url} (run {run_id})")
    return jsonify({"ok": True, "id": run_id})


def own_run(run_id):
    """A filler run the person asking started (one they didn't is the same as none)."""
    return re.fullmatch(r'[0-9a-f]{10}', run_id) and smart_owner.get(run_id) == store.uid(db())


@app.route('/smart-fill/<run_id>', methods=['GET'])
def smart_fill_status(run_id):
    if not own_run(run_id):
        return jsonify({"state": "done", "status": "failed", "reason": "Unknown filler run."}), 404
    status = {}
    try:
        with open(os.path.join(SMART_DIR, f'{run_id}.json')) as f:
            status = json.load(f)
    except (OSError, ValueError):
        pass
    proc = smart_runs.get(run_id)
    if status.get('state') != 'done' and (proc is None or proc.poll() is not None):
        tail = ''
        try:
            with open(os.path.join(SMART_DIR, f'{run_id}.log')) as f:
                tail = ' '.join(f.read().strip().splitlines()[-2:])[:300]
        except OSError:
            pass
        status = {**status, "state": "done", "status": status.get('status') or 'failed',
                  "reason": status.get('reason') or f"The filler stopped unexpectedly. {tail}".strip()}
    meta = smart_meta.get(run_id)
    if status.get('state') == 'done' and meta and not meta['recorded'] and status.get('report'):
        meta['recorded'] = True
        try:
            filler_record.record_run(db(), status['report'], meta['application_id'], allowed_dir=os.path.dirname(SMART_DIR))
        except Exception as e:  # the record is for later reading; the run's own result still goes back to the panel
            print(f'Could not record filler run {run_id}: {type(e).__name__}')
    return jsonify(status or {"state": "starting", "message": "Starting…"})


@app.route('/smart-fill/record', methods=['POST'])
def smart_fill_record():
    """A Workday fill that ran in the person's own Smart Filler (docs/phase-3-workday.md): its fields and AI calls go
    into the database for them, the same way as a run on the server."""
    data = request.json or {}
    report, events = data.get('report'), data.get('events')
    if not isinstance(report, dict) or not isinstance(report.get('pages', []), list) or not isinstance(events or [], list):
        return jsonify({"ok": False, "message": "No report."}), 400
    application = data.get('applicationId')
    if application is not None:
        mine = isinstance(application, int) and not isinstance(application, bool) and db().execute(
            'SELECT 1 FROM applications WHERE user_id = ? AND id = ?', (store.uid(db()), application)).fetchone()
        if not mine:
            return jsonify({"ok": False, "message": "Not your application."}), 404
    fields, calls = filler_record.record_report(db(), report, events or [], application)
    # A stuck run's screenshot and page, for working out why later (data/smart-filler/stuck/<person>/).
    try:
        saved = filler_record.save_evidence(os.path.join(os.path.dirname(SMART_DIR), 'stuck'), store.uid(db()), application, data.get('evidence'))
    except OSError:
        saved = []
    return jsonify({"ok": True, "fields": fields, "calls": calls, "evidence": len(saved)})


@app.route('/smart-fill/<run_id>/stop', methods=['POST'])
def smart_fill_stop(run_id):
    proc = smart_runs.get(run_id) if own_run(run_id) else None
    if proc:
        end_run(proc)
    return jsonify({"ok": True})


if __name__ == '__main__':
    # Not 5000 (macOS AirPlay) or 5060 (Chrome blocks it).
    port = int(os.environ.get('PORT', 5070))
    server_access_key()
    with app.app_context():
        claim_admin_key(db())
    print(f"Listening for the filler extension on port {port}...")
    app.run(host='127.0.0.1', port=port)