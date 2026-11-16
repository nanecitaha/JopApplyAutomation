"""Makes the sample resume template people can download in Getting started, and the pictures that show it
(gateway/static/extension/): the template with its two markers highlighted, and the same resume as a company gets it
for one job. Made-up person and companies. Needs python-docx (server/venv) and LibreOffice for the pictures:
    server\\venv\\Scripts\\python gateway\\make_sample_template.py"""
import os
import shutil
import subprocess
import sys
import tempfile

from docx import Document
from docx.enum.text import WD_COLOR_INDEX
from docx.shared import Pt, RGBColor

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'static', 'extension')
SOFFICE = next((p for p in (shutil.which('soffice'), r'C:\Program Files\LibreOffice\program\soffice.exe',
                            '/Applications/LibreOffice.app/Contents/MacOS/soffice') if p and os.path.isfile(p)), None)


def resume(location, details, mark):
    doc = Document()
    style = doc.styles['Normal']
    style.font.name, style.font.size = 'Calibri', Pt(10.5)

    def line(parts, size=None, bold=False, space=4):
        p = doc.add_paragraph()
        p.paragraph_format.space_after = Pt(space)
        for text, marker in parts:
            run = p.add_run(text)
            run.bold, run.font.size = bold, Pt(size) if size else None
            if marker and mark:
                run.font.highlight_color = WD_COLOR_INDEX.YELLOW
                run.bold = True
        return p

    def heading(text):
        p = line([(text.upper(), False)], 11, True, 2)
        p.runs[0].font.color.rgb = RGBColor(0x1f, 0x4e, 0x79)

    line([('Sam Example', False)], 20, True, 2)
    line([(location, True), ('  ·  sam@example.com  ·  (555) 010-0100  ·  linkedin.com/in/samexample', False)], 10)
    heading('Summary')
    line([('Software engineer with 6 years building web services and data pipelines for product teams.', False)])
    heading('Skills')
    line([('Skills for this role: ', False), (details, True)])
    line([('Also: Git, CI/CD, REST APIs, SQL, Agile', False)])
    heading('Experience')
    line([('Senior Software Engineer, Example Co', False)], bold=True, space=0)
    line([('01/2021 to now', False)], 9, space=2)
    line([('• Built and ran the order service handling 2M requests a day.', False)], space=0)
    line([('• Cut page load time by 40% by caching product data.', False)])
    line([('Software Engineer, Sample Labs', False)], bold=True, space=0)
    line([('06/2018 to 12/2020', False)], 9, space=2)
    line([('• Wrote data pipelines feeding the analytics dashboards.', False)])
    heading('Education')
    line([('B.S. Computer Science, State University, 2018', False)])
    return doc


def picture(docx_path, png_path):
    if not SOFFICE:
        print('LibreOffice not found: no picture for', os.path.basename(png_path))
        return
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run([SOFFICE, '--headless', '--convert-to', 'png', '--outdir', tmp, docx_path], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
        made = os.path.join(tmp, os.path.splitext(os.path.basename(docx_path))[0] + '.png')
        shutil.copyfile(made, png_path)
    print('saved', os.path.basename(png_path))


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    template = os.path.join(OUT, 'sample-resume-template.docx')
    resume('{{LOCATION}}', '{{JOB_DETAILS}}', mark=True).save(template)
    print('saved', os.path.basename(template))
    with tempfile.TemporaryDirectory() as tmp:
        marked = os.path.join(tmp, 'template-example.docx')
        resume('{{LOCATION}}', '{{JOB_DETAILS}}', mark=True).save(marked)
        picture(marked, os.path.join(OUT, 'template-example.png'))
        tailored = os.path.join(tmp, 'template-tailored.docx')
        resume('Austin, TX', 'Python, AWS, PostgreSQL, React, Docker', mark=False).save(tailored)
        picture(tailored, os.path.join(OUT, 'template-tailored.png'))
    sys.exit(0)
