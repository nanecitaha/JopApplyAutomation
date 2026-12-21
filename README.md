# Job Apply Automation

Finds jobs, makes a resume for each one, fills the application form and submits it, with a log of every answer. Everything runs on your own computer. The only paid part is the Anthropic API, which has a spending limit.

Paths below are relative to this folder.

## How it works

1. **Find jobs.** The dashboard polls company job boards (Greenhouse, Lever, Ashby) and crawls Greenhouse search pages. Jobs go into the database, and Describe fetches their descriptions.
2. **Start a batch.** In the filler panel, choose a count and press Start. It takes the next eligible job from the database.
3. **Make the resume.** The server gets the tech stack from the job description (Haiku), then runs the tailor: the AI picks the 7–10 most important of those keywords that aren't already on your resume, and they go into the resume as a visible Other Skills line. If the AI can't pick, the first 10 not on your resume are used. If tailoring fails, it uses your backup resume.
4. **Fill the form.** Answers come from the answer bank first. The AI handles questions the bank can't answer.
5. **Log it.** Every question and answer is saved with its source.
6. **Submit and move on.** In Manual you click Submit. In Auto Submit the extension clicks it.

## Parts

| Folder | What it is |
|---|---|
| `finder/` | Node: finds jobs and runs the dashboard. Written to be moved to Python later. |
| `launcher.py` | Starts, watches and closes everything. `Job Apply.command` and `Close Job Apply.command` run it on macOS, `Job Apply.cmd` and `Close Job Apply.cmd` on Windows. |
| `server/` | Python (Flask): queue, batches, resume, AI, answer bank. |
| `filler/` | Chrome extension: side panel, form filling, Manual/Auto switch. |
| `db/schema.sql` | The tables. Both Node and Python read this file. |
| `prompts/` | The tech stack prompt. |
| `private/` | Your files. Never committed. |
| `data/` | Database, resumes, descriptions, Chrome profile. Never committed. |

## Setup

You need Python 3, Node.js 22.13 or newer, Google Chrome and LibreOffice (it makes the PDFs). The app runs on macOS and Windows from the same code: each part checks which system it's on and uses that system's way (where Chrome is installed, which scheduler runs the daily search). Linux should work for the launcher but hasn't been tested.

Double-click **Job Apply** (`Job Apply.command` on macOS, `Job Apply.cmd` on Windows). The first time, it installs what it needs, which takes a few minutes.

The dashboard then lists what's still missing at the top:

| File in `private/` | What |
|---|---|
| `Template.docx` | Your resume with `{{JOB_DETAILS}}` where the Other Skills words go, for example a line `Other Skills: {{JOB_DETAILS}}` after Tools & Practices. The words take the font, size and colour you give `{{JOB_DETAILS}}` in Word. |
| `resume-backup.pdf` | Your general resume. Used when tailoring fails, and it's what the AI reads about you. |
| `.env` | `ANTHROPIC_API_KEY=your-key` |
| `answer-style.md` | Optional. Samples of your writing, so AI answers sound like you. |
| `answer-bank.json` | Optional. Load it with `server/venv/bin/python server/import_bank.py private/answer-bank.json` (on Windows: `server\venv\Scripts\python.exe server\import_bank.py private\answer-bank.json`). |

`private/config.json` is created for you. In it, set:
- `file_name`: your resume's file name.
- `home_location`: where you live, like `Irvine, CA`.

**Location on the resume:** put `{{LOCATION}}` in `Template.docx` where your city goes, in the font you want. A job you'd work in person, hybrid or on-site, gets its own city there, like `Arlington, VA`. A remote-only job gets your `home_location`. If a job offers remote and in-person, the in-person city wins. Anything unclear, such as "Chicago Office" or a location with no city, gets your `home_location`. The panel shows which location each resume used. The form's location questions, like "Location (City)", get the same city, and the AI is told to use it too. That city is never saved to your answer bank, so your home stays your answer for every other job.

**The extension is one step you do yourself, once.** Chrome doesn't let programs install an unpacked extension. The first start opens `chrome://extensions` and shows the folder: turn on Developer mode, click **Load unpacked**, and choose `filler`. Chrome remembers it. Then open the side panel's Settings and paste the text in `private/access-key` (made on the first start) into **Access key**: the server refuses the extension without it. (This is the server's own copy, for the admin on this machine. Everyone else, and the admin on another computer, downloads **Smart Filler** from the website's Smart Filler page: it is linked already and only asks to sign in once. See docs/phase-2-extension.md.) The dashboard's setup list clears this item once the side panel has been opened.

## On Windows (including a Windows VPS)

- Install Python 3, Node.js 22.13 or newer, Google Chrome and LibreOffice, then double-click `Job Apply.cmd`. More in `windows/README.md`.
- **Daily search:** `node src/cli.js schedule on` (in `finder/`) or the dashboard's switch uses Windows Task Scheduler. The task runs while you're signed in to Windows. On a VPS, close the Remote Desktop window to disconnect; don't sign out, or Chrome, running batches and the daily task stop.
- **Moving from a Mac:** copy `private/` and `data/` with the app closed, but not `data/chrome-profile` or `data/accounts-profile`. Chrome's saved sign-ins only work on the system that made them, so sign in again (LinkedIn, MyGreenhouse) on the new machine. Run only one copy of the app at a time, or the two databases drift apart.
- **Keep it private:** the database holds site passwords and `private/` holds your API key. The app only listens on the machine itself; keep ports 5070 and 4173 closed to the internet, and allow Remote Desktop only from your own address.
- **Several people:** one Job Apply serves everyone, each with their own jobs, searches, queue, answers, files and AI use, in the one database (`docs/multi-user.md`). People ask for access on the gateway's Request access page, the admin approves them on its Admin page, and each person's Account page gives them their key for the extension and takes their uploads. Their files go in `data/users/<id>/`. Everyone uses the owner's Anthropic key; each person's AI use is recorded and capped, and billed monthly.
- **On this Mac:** Job Apply also starts the sign-in gateway at `http://localhost:8470` (this machine only; use Chrome). The window prints the **Smart Filler download** link and asks once for your gateway password if you have none. Open the link, sign in, download your copy, load it in Chrome and remove the old one: it then uses and saves job-site accounts. `--no-gateway` or `"gateway": false` in the config skips it; `--gateway-port N` or `"ports": {"gateway": N}` changes the port.
- **From a phone or another computer:** the sign-in gateway in `gateway/` puts the dashboard behind HTTPS and a password. See `gateway/README.md`.
- **Moving an existing database to several people** (once, with a backup): `python -m server.multi_user_migrate --db data/jobs.db --admin-name "Your Name" --admin-email you@example.com`. The app refuses to start on the old one-person database until then.

## Setting up for a new person

Each person's answers differ, so nothing carries over. **Whoever sets this up, including an AI agent, must ask the person these before their first run:**

1. **Are you a U.S. citizen?** Turn on "Skip jobs that require U.S. citizenship" on the dashboard unless they are. Off by default.
2. **Do you hold a security clearance, or can you get one?** Turn on "Skip jobs that require a security clearance" unless they do. Off by default.
3. **Standard answers:** target salary, in-office and relocation, background check, driver's license, consents. Write each in their words. Never copy another person's answers.
4. **Their own files:** resume, template, API key and answer bank. The answer bank must hold their own answers on work authorization, sponsorship, non-compete and notice period: only a saved bank answer fills those, never the AI.


## Running

**Start:** double-click **Job Apply**. It starts the server and dashboard, opens the dashboard signed in, and restarts anything that crashes. The dashboard only opens this way (or through the gateway): a bookmark of it says to open Job Apply. If something keeps crashing, it stops trying and the dashboard shows that. Keep its window open.

**Close:** use one of these. Each one also stops anything the app started, such as a running search. Close also frees the app's ports (5070, 4173 and 8470, or the ones in your config) by stopping whatever program is still on them, even if the Job Apply window is already gone:
- **Close app** at the top of the dashboard
- double-click **Close Job Apply**
- press Ctrl+C in the app's window, or close that window

Logs are in `data/logs/`. Opening it a second time just brings up the dashboard.

If it says a port is in use, another program has it, most often servers started by hand. Close that program and open Job Apply again.

**For developers:** `launcher.py --help` lists the options. To run the parts by hand:

```bash
PORT=5070 server/venv/bin/python server/server.py
```

```bash
cd finder && npm run ui
```

To sign in to Greenhouse ahead of time, without running a search:

```bash
cd finder && node src/cli.js crawl --login "https://my.greenhouse.io/jobs/search?query=engineer"
```

## Using it

**On the dashboard:**
1. Under "What to apply to", enter job titles. Leave it empty to apply to every title. Words under "Titles to skip" still rule jobs out.
2. Under **Standard answers**, write your position on salary, in-office work, background checks and consents. Work authorization, sponsorship, non-compete and notice period go in your answer bank instead: the AI never answers them.
3. Add Greenhouse keywords under Saved searches, or company board URLs for Lever, Ashby and Greenhouse under Company boards.
4. Click **Find new jobs**. It runs your boards and saved searches, then fetches the descriptions.
   The first time a Greenhouse search runs, a Chrome window opens on Greenhouse's sign-in page, and the dashboard says it's waiting for you. Sign in there, with any method, including Google. The window closes by itself and the search continues. The sign-in is kept for later searches, until Greenhouse signs you out.

**In the filler panel:** choose a count and press Start. It always opens on Manual. Switch to Auto Submit when you want it to send forms itself; a switch during a batch applies from that point on.

A batch stops by itself when:
- it reaches your count,
- no jobs are left (it says so; run the scraper),
- spending reaches the limit.

**Back on the dashboard:** check Applications for results. Click a job to see its answers and edit any of them; saving puts the answer in your bank for next time, without changing anything already sent. **Reapply** puts a job back in the queue as ReadyToApply, ahead of every New job. It isn't offered for `Applied` or `Unconfirmed` jobs, which may already be with the employer. AI answers are listed there with their source, and the AI's answers are never saved to your answer bank; only what you save yourself is.

**Apply order:** the Jobs list in **Custom** order is the order batches apply in: ReadyToApply jobs first, then New, each newest posting first. Newly found or reposted jobs are placed by their posting date. Drag a row by ⠿ to move it (Custom order, no filters), or open a job and press **Move to top**; both save right away. The other sorts (Date posted, Date found, Status, Company) only change what you see. A **Needs you** job is never picked by a batch again: open it and use **Open to fill**, then finish and submit it yourself, or set its status back to New to return it to the queue.

## What gets queued

US, open, not big tech (`finder/bigTech.json`), Greenhouse/Ashby/Lever, matching your titles (any title if none are set), with a description, and not ruled out by your citizenship and clearance boxes. Jobs with an unknown region stay in the database marked `unknown` and aren't queued.

## Job statuses

| Status | Meaning |
|---|---|
| `New`, `ReadyToApply` | Waiting. `ReadyToApply` goes first. |
| `Applying` | In the current batch. |
| `Applied` | A confirmation page appeared, or you marked it. On Workday, a Submit click counts as Applied unless Workday shows an error (owner's decision, 2026-11-27). |
| `NeedsHuman` | Not sent, or stopped after Submit by a CAPTCHA or email code (not on Workday, where only an error shown after Submit does this). The reason is on the dashboard. |
| `Unconfirmed` | Submit was clicked with no confirmation (not on Workday, where that counts as Applied). Check it yourself. It's never retried. |
| `Skipped` | You skipped it. |

## Rules for Auto Submit

- **It goes to `NeedsHuman` instead of guessing** (with **Wait for me** on, a Workday job waits for you first; see the page-by-page filler section) on a visible CAPTCHA, login, email verification, SSN or other ID field, a required question with no answer (not counting a question skipped as AI-instruction text, which is left blank and the application goes on, or a question the AI may answer by itself under tier 3: the application is sent and that answer is in the job's answers with its source; owner's decision, 2026-11-24), a failed resume upload, or a form with more steps than one Submit button. CAPTCHAs are never solved or bypassed.
- **`Applied` means a confirmation was seen. On Workday, a Submit click counts as Applied** unless Workday shows an error within 2.5 seconds of the click (owner's decision, 2026-11-27). A CAPTCHA or email code after the click is not checked. The job is marked `Unconfirmed` before the click, so a crash can't cause a second application.
- **Limits:** spending ($5), applications per day (50), per company per day (2). All are on the dashboard.

## AI safety

Form and job text comes from other people's sites and may try to instruct the AI. In `server/ai.py`:

- Form text reaches the model only as marked data, and the model has no tools.
- Questions that try to instruct the AI are flagged, never sent to it, and skipped (left blank, logged with the reason); the application goes on.
- ID questions (SSN, driver's license number, passport, tax ID, bank details) are never sent, and neither are your bank answers on them. Date of birth follows the sensitive tier below; demographic questions follow the rule above. Other license questions, such as FINRA, CPA or "do you have a valid driver's license?", are ordinary questions.
- Gender, race and disability questions go to the AI, which picks the closest saved answer or, with none, any option (including "I don't wish to answer"). Veteran status follows the sensitive tier below. You fill an ID if the form asks for one. (Owner's rule, 2026-11-24.)
- Personal questions go to the AI only when something you wrote covers that topic or a similar one, checked before any AI call: work authorization, sponsorship and visas, notice period, government employment, family and personal relationships, board seats and conflicts of interest, and non-compete, from your **Standard answers**, your saved bank answers or your resume (owner's decision, 2026-11-24: tier 2). Years of related experience come from your resume. The AI must quote the words of yours it reasoned from, and an answer whose quote isn't in what you wrote is thrown away. There is no second try and no generic answer, and they are never saved to the bank. For these sensitive topics (and veteran status, criminal history, dates of employment, degrees and school names, date of birth), a topic nothing you've written covers is left for you, and the stop names it. Any other question the bank can't answer the AI may answer by itself, and the answer is logged with source `ai`. On Workday, a work-authorization or sponsorship answer also gets the country and claim checks a saved answer gets. A citizenship answer may claim citizenship or permanent residency when it follows from what you wrote; it is never invented (owner's decision, 2026-11-24).
- Whether you're 18 or older goes to the AI only when you've written your position down (in Standard answers or the bank), and it may only apply that. Pay questions use your written position when there is one; with none, the AI may answer by itself, logged with source `ai` (owner's decision, 2026-11-24: tier 3). Criminal record and citizenship follow the sensitive tier above. Clearance still counts only from **Standard answers** on the dashboard.
- Contact details from the bank aren't sent. Your resume is, and it includes whatever it says.
- The AI answers from your resume, bank and standard answers, including what plainly follows from them (finished degree and full-time work: not a student; years of experience from your dates). Opinion or rating questions about the company get a favorable, believable choice. It returns "unknown" only for a specific fact it can't work out, and never invents an employer, date, degree, certification or skill. Every AI call uses Claude Haiku 5.5 only. What it leaves unknown on a sensitive topic comes to you; there is no second try on a bigger model. For any other question it may make an answer up (logged with source `ai`, never saved to the bank).
- Every answer is checked before use: exact option match, length limit, no links or emails that aren't yours, no markup, and no claim that a person wrote it or that no AI was used.

## Accounts on application sites

Sites like Workday want an account at each company before you can apply. `accounts/` makes one with your job-site email and a new random password for that site, reads the verification email from Gmail, and records it in the `accounts` table. It works on any sign-up form without site-specific code. It's separate from the filler.

Smart Filler uses it by itself, on by default, in your tab and in batch runs in its own window. When a Workday application needs an account and none is saved for that company's site, it makes one, accepts the site's terms and privacy notice (never marketing, job alerts or text messages), and saves the password. A box labeled only "I understand" (or "I have read", "Understood") right under the site's terms, privacy or data-use notice is ticked like an "I accept" box; a personal statement (age, a licence, work authorization) never is. A box labeled only "I agree" or "I accept" is judged by the text it belongs to: when that asks to receive information, surveys, news, offers or job opportunities, it stays unticked. One exception: when a single sentence is both a privacy, terms or data-use notice and about contact for future jobs, and nothing in the text asks for anything else, the box is ticked. If the site still answers "Please check the box to continue", it ticks that box and sends the form once more, only when the box is a terms, privacy or data-use box and accepting terms is on; otherwise the job stops as Needs you, naming the box. When the site emails you, open the verification link, or type the code where Smart Filler asks (in the panel, or on the Workday page in the Job Apply Chrome window). It tries to sign in every 20 seconds for up to 10 minutes, then carries on to Review; if nobody verifies in time, the job stops as Needs you and the account stays saved for the next run. Next time it signs in with the saved password. To turn it off, untick "Let Smart Filler create and sign in to job-site accounts for me" in the dashboard's Smart Filler section and press Save: then you sign in yourself. See `docs/site-accounts.md`.

**Once:**
1. In `private/config.json`, add `"accounts": { "email": "you@example.com" }`. Terms and privacy boxes are ticked unless you add `"accept_terms": false`.
2. Gmail, read-only: create a "Desktop app" OAuth client in Google Cloud with the Gmail API turned on, then run `node accounts/src/cli.js gmail-setup --client-id ... --client-secret ...` and approve in your browser. `gmail-check` tests it.

**Use:** `node accounts/src/cli.js create <job, apply or sign-up page> --company Acme`, `node accounts/src/cli.js list` to see them, and `node accounts/src/cli.js password <site>` to copy a site's password to the clipboard (`--show` prints it).

**Passwords:** each site gets its own 16-character password with upper and lower case letters, numbers and `! @ # $ %`, which passes Workday's rules and most others. It follows any length or character rules the page states, and if the site refuses it, it makes one that fits the error and tries again, up to 3 times. The password is saved in the `accounts` table in plain text for now, so treat `data/jobs.db` as private; encrypting it is planned.

What it does on its own: from a job page it clicks Apply, then Apply Manually or another guest path if the site has one; a site that then shows the application form with no password is recorded as `not_needed`. A closed job is recorded as `closed` and nothing is made. Otherwise it opens "Create account" from the sign-in page, fills email, password and confirm password, fills name and phone from your answer bank, sends the form, and enters the emailed code or opens the emailed link. It stops and leaves the window open for you on a CAPTCHA, a terms box while `accept_terms` is false, a field it can't fill, or a code the site rejects. An email that already has an account is recorded as `exists`.

## Page-by-page filler (Workday first)

**From the extension:** you don't have to start it yourself. The extension picks a filler by the page's domain: Workday (`*.myworkdayjobs.com`, `*.myworkdaysite.com`) goes to this filler, every other site is filled in your tab as before. Fill on a Workday page, or a Workday job in a batch, asks the server to start the filler in its own window, and the panel shows its progress. In an **Auto** batch the filler submits the application itself once Review shows nothing blocking it (the same checks as `--submit`); the app marks the job as being sent just before the click, so it's never sent twice, and if that can't be recorded nothing is sent. In a **Manual** batch, or with Fill on a Workday page, it stops at Review and you check it and click Submit in that window. On Workday, a Submit click counts as Applied: the panel records Applied once the filler clicks Submit, unless Workday shows an error, with or without a confirmation. It records Needs you if you close the window first, or if anything stopped the run. One filler runs at a time.

**Wait for me** (Workday in this Chrome only; owner, 2026-12-03). The extension's Run screen has a **Wait for me** box, off by default, with a minutes box (1 to 30, 5 by default), and the **Pause between Auto jobs (seconds)** box (5 to 60; it used to be on Settings). Both are remembered. With Wait for me off, a Workday job that hits a stop ends as Needs you at once, as before. With it on, any stop that would end the job as Needs you (a CAPTCHA, a required question with no answer, Next not moving on, and the rest) waits instead: the job's tab and window come to the front, and the panel shows the reason, a countdown, **I fixed it, continue** and **Skip now**. Fix it in the window and press continue: the filler reads the page again and goes on, with every Review and Auto Submit check as before; a later stop waits again with a fresh countdown. Skip now, or the countdown reaching 0, ends the job as Needs you with the same reason ("nobody answered in N minutes" is added on a timeout), and a batch moves on. Stop, or closing the window, ends it as before. The filler itself still never types an ID number or solves a CAPTCHA: you do those in the window. The 10-minute sign-in and email-verification waits are unchanged. Each wait is listed in the run's report. When Workday is set to fill on the server, the switch does nothing and the panel says so.

**Sound** (owner, 2026-12-08). Next to **Wait for me** is a **Sound** box, on by default and remembered. With it on, a short alarm (a beep made by Chrome itself, no sound file) plays each time the Workday filler starts waiting for you, and repeats about every 30 seconds until the wait ends: **I fixed it, continue**, **Skip now**, the countdown reaching 0, Stop, or closing the window. A later stop rings again. The 10-minute sign-in wait and the email-verification wait (the box with **Retry now**) ring too, even with Wait for me off: the Sound box alone decides. Unticking Sound stops a ringing alarm at once. Chrome must be open and the computer's sound on; the Start or Fill click lets Chrome play it. If Chrome still refuses, the wait goes on silently and the Run screen says the sound could not play.

`smart-filler/` fills multi-page applications with no per-site code. On each page it reads the fields (text boxes, dropdowns, Workday's search lists, radio buttons, check boxes, uploads), answers from your answer bank first, asks the AI (through the server, with its usual safety checks and spend limit) for what the bank doesn't cover, uploads your resume, then clicks Next. It stops at Review and does not submit unless you pass `--submit`.

```bash
node smart-filler/src/cli.js fill <job or apply page> [--submit] [--no-ai] [--resume file] [--company Acme]
```

It runs in its own Chrome profile (shared with the account creator) and leaves the window open at the end so you can look it over. If the site wants an account and job-site accounts are on (the default), it signs in with the one saved for that site, or makes one with the account creator and waits while you verify it (`--sign-in-wait-ms`, 10 minutes). A required consent ("I have read and agree to the terms", "I acknowledge the privacy notice", "I certify this is true") that your bank doesn't answer is accepted, since declining ends the application; questions about what you have done are never treated as consents. It never fills private IDs (SSN, date of birth, driver's license number), leaves an optional check box the bank doesn't cover unticked, sends a required yes/no box that isn't a consent to the AI, and stops for you on a CAPTCHA, a required field it couldn't answer, or an error it couldn't fix. Work Experience and Education come from `private/experience.json` (copy `smart-filler/experience.example.json`): one Add per job and school, with dates as MM/YYYY and `"current": true` for your present job. On the job page it asks the server for the resume tailored to that posting (`/tech-stack`, then `/tailor`, the same as the extension) and uploads that; if the server can't make one, it uses the backup resume, named First_Last_Resume.pdf. A report of every page goes to `data/smart-filler/`. `node smart-filler/probe/probe.mjs --csv <file>` tries the filler on many job pages without applying (it reads account pages without typing, and fills a guest form's first page as a made-up person, stopping before Next) and writes a summary of what works. `npm run test:workday-live` in `smart-filler/` tests the whole Workday path (server, filler, account creation, every page to Review) on the real postings in `smart-filler/test/live/postings.json`, with your real account and the real AI, and leaves each window open on Review. The server must be running for AI answers and the skip rules (citizenship, clearance).

**Choices.** A dropdown, radio group or search list is answered only when exactly one option says your saved answer: the same words, or a known equal form of the whole answer (Yes/Y, United States/USA/United States of America, CA/California, one complete "prefer not to answer" phrase for another). "How did you hear about us?" also takes the next job source on its list, in order, and a Degree list takes the degree's other names ("B.S." is "Bachelor of Science", or "Bachelor's Degree" where the list only has levels). An option that only starts with, contains or resembles your answer is never chosen: "Yes" is not "Yes (requires sponsorship)", "Remote" is not "Remote after relocation", "Bachelor's" is not "Bachelor of Science", and a bank entry's hints don't choose either. Such a field is left as it was. A required one stops the run before Next and says why; an optional one stays blank. Both are listed at the end of the run and in the report (`review`) with your saved answer and the reason; saving the site's own wording as your answer fills it next time. When the AI is on, such a field first goes to it: it is given your saved answer and the offered options and picks the one that means the same, or failing that the one it works out from your resume and saved answers; only an option the page offers is ever used. The AI can interpret an answer but not override a known fact. On a work-authorization or sponsorship question it is not asked to choose: it is given the question and the options (not your answers) and lists what each option claims, quoting the option's own words; the filler then selects an option only when every claim in it matches your saved work-authorization and sponsorship answers, and exactly one option does. An option that contradicts them, combines them with a fact you haven't saved (the run names that fact), or has a clause the reading skipped or called a mere acknowledgement, is not chosen. These picks are printed at the end of the run so you check them on Review. Voluntary disclosures use your saved answer or a known decline phrase. If a required disclosure still blocks and you saved a decline, the repair model can identify which offered opt-out expresses it. The filler verifies that the choice stayed selected and records it under protected AI picks. The field is left as described only when the AI picks none or is off (`--no-ai`). Each AI pick is in the report (`aiChoices`, and source `ai-choice` on its row) with your saved answer beside it. A protected choice the page already holds that is not your saved answer is never changed: the run stops for you. In `private/experience.json`, give the degree by name ("B.S.", "Bachelor of Science"), not only its level.

Not yet: adding Work Experience and Education entries with the Add buttons (the resume upload is relied on), and the extension's batches don't use it yet.

## Tests

```bash
python3 -m unittest test_launcher
```

```bash
cd finder && npm test
```

```bash
server/venv/bin/python -m unittest discover -s server
```

```bash
node filler/test-harness/match-tests.js
```

```bash
cd accounts && npm test
```

```bash
cd smart-filler && npm test
```

Workday, live (the Job Apply server must be running; it fills the real postings and stops at Review):

```bash
cd smart-filler && npm run test:workday-live
```

`npm run test:workday-live -- --list` shows the live postings' accounts and what the live tests have submitted (no passwords). `-- --submit` asks at each posting's Review and sends it only if you type `submit` (once per posting, at most 3 per run). Agents never pass it.

End-to-end, on mock forms on localhost with a fake AI (needs `cd filler && npm i` and `npx playwright install chromium`):

```bash
node --no-warnings filler/test-harness/e2e-batch.js
```

`filler/test-harness/run.js` fill-tests real forms and never submits. Use it with the fake `test-bank.json`. It doesn't contact the server, so it never loads your real bank or calls the AI.

## Rules for working on this

- The owner's own words in chat override this file and CLAUDE.md. Follow them, name the rule they override, and write the change down here.
- Workday is tested only on real postings, with your real account, and the test stops at Review: `npm run test:workday-live` in `smart-filler/`. It submits only when you run it with `--submit` and type `submit` for that posting; agents never do. `npm test` opens no real site. There are no mock Workday tests (owner's choice, 2026-11-24). Real batches start only when the owner starts them.
- Never commit `private/`, `data/` or anything personal. Agents may read the database in `data/`.
- Don't change the AI safety checks or the Auto Submit rules without asking. The owner's chat approval counts as asking.
- Answers follow the three tiers in CLAUDE.md: ID numbers stop the filler, sensitive topics only from saved answers, everything else the AI may answer or invent (logged, never saved to the bank). Never delete answer bank entries without being asked.
- Fix the filler's generic engine first. Add site-specific code only when that's impossible.
- The extension stays plain JavaScript with no build step. Playwright is for tests only.
- Don't change the tailor without discussing it with the owner.

## Open items

- Ashby and Lever have no keyword search; companies are added one at a time.
- Move the Node code to Python.

### Observe a Smart Filler run in Chrome

```bash
node smart-filler/src/cli.js fill "<job or apply URL>" --observe
```

Smart Filler launches visible Chrome with its configured filler profile and prints a session ID, a loopback monitor URL, and the local diagnostics directory. Open the monitor URL in the official Codex or Claude Chrome integration on the same machine. Match the session ID in the page to the one printed by the CLI. Close the filler window when inspection is complete. The monitor also exits with the filler process and the local artifacts remain available.

The monitor is read-only. It shows main-page transitions, browser error categories, filler action outcomes, and the final status. It publishes no page HTML, console message text, live tab URLs, screenshots, or form values. The private diagnostics directory under `data/smart-filler/diagnostics/` contains the full ordered event timeline in `events.jsonl` and screenshots at page checkpoints and when filling stops. Screenshots mask inputs, editable fields, comboboxes, and iframes. Other rendered content can still contain applicant information, so review screenshots locally before sharing. Existing Smart Filler audit and report files are separate and can also contain applicant information.

Observation mode rejects `--headless`, `--submit`, and `--application-id`. It uses the existing fill-only workflow and does not alter authentication, access challenges, field filling, or Review behavior. The existing CLI and server entry points behave as before when observation mode is omitted. The Chrome integration sees the monitor rather than the filler tab. It cannot inspect that tab's DOM, interact with the form, or transfer its browser session to the filler. The event timeline is a structured trace; native Playwright trace archives and raw console or network payload capture are excluded from this mode.

The local integration check used the real CLI in visible Chrome with a temporary profile, an empty test database, and a two-step loopback fixture. Codex Chrome displayed the running timeline, browser errors, and the stop at Review. The fixture counted zero submission requests. Direct access to the separate filler tab was unavailable through the connected extension. Claude Chrome and live Workday were outside this check.

### Automatic field recovery

The smart filler asks `/ai/repair` only after ordinary filling fails, a required field stays blank, or Next reports a validation error. It sends the affected field's label, current and original answer, constraints, related error text, choices (up to 60), and prior failed corrections. It does not send full-page HTML or screenshots. The AI returns only `set` with a replacement value, or `stop`; browser code executes the existing field interaction and checks progress by retrying Next. Corrections stay in the run report, not the answer bank.

Recovery uses the configured AI model and existing spending limit. It allows two requests per field and eight per application, with at most six fields considered per pass. `--no-ai` disables it. It adapts an existing answer rather than inventing missing personal facts; private identifiers and checkbox declarations are excluded. If no truthful correction works, it reports the remaining issue. Submission still requires `--submit`. Restart the Python server after updating so `/ai/repair` is available.

Account creation also uses the recovery service for ambiguous checkbox labels. With accepting terms on (the default; `"accept_terms": false` in `private/config.json` turns it off), it sends only the checkbox label and nearby explanatory text; AI may identify terms/privacy consent, but must decline marketing, personal declarations, or unclear context. Passwords and account form values are never included in this request.

A signup redirect to Sign In is recorded as `verification_pending`, not confirmed account creation. On an ambiguous login refusal for an unconfirmed new account, AI may recommend one email check. Only verification links for the exact account hostname are accepted, and success is recorded only after a successful login. No automatic password guessing or resets are performed. CLI URL arguments also accept pasted Markdown links.

Every Next click, including AI recovery retries, re-reads the current button label and refuses buttons that are no longer Next/Continue. Application filling blocks implicit form submissions and final Submit clicks. Only the explicit final submission path with `--submit` enables submission after re-reading current validation state; visible errors, invalid fields (including optional ones), and missing required values block it. This validation check does not independently verify every factual statement in a read-only review summary. Without `--submit`, the final page is left for manual review.
