// Acceptance tests for work item 20261221-signup-privacy-and-jobs-box (work/20261221-signup-privacy-and-jobs-box/spec.md).
//
// The bug: a sign-up form had one "I Agree" box for the privacy notice and for contact about future jobs together. The
// account creator took it for a marketing opt-in and left it empty; where the site requires it, no account was made.
// The owner's answer (2026-12-21): "Tick it". Boxes that are only an opt-in still stay empty.
//
// These are generic local sign-up forms on localhost, like the ones in signup.test.js: no saved or imitated Workday
// page, no real site, no real account. The real account creator drives a real browser, and the tests read what the
// "site" received. No AI is involved: `repair` is not passed, and nothing stands in for it.
// AC-6 (the existing accounts tests still pass) is `cd accounts && npm test`; it has no test of its own here.
//
// The AC-3, AC-4 and AC-5 tests, the "stays empty" retry test and the copy test are guards: they describe what must not
// change, so they pass before the fix too.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { createAccount } from '../src/signup.js';

const page = (body) => `<!doctype html><meta charset=utf-8><title>Example Co careers</title>${body}`;

const NOTICE = 'Privacy notice: we use your data to contact you about future job opportunities.'; // the intent's words
const AGREE_BOTH = 'I agree to the privacy policy and to be contacted about future job opportunities.';
// Accenture's two sentences, as AC-3 gives them: no space after the first full stop.
const RUN_TOGETHER = 'By creating the account I confirm that I have read the privacy statement.By ticking this box, I agree to receive information (including feedback surveys) about the company and new job opportunities.';
const SEPARATE = 'I have read the privacy policy. You may contact me about future job opportunities.';

// AC-5, one case for each, then the other opt-ins requirement 2 names. Each is one sentence with privacy wording and
// contact about future jobs.
const MIXED = [
  ['marketing', 'Privacy notice: we use your data to contact you about future job opportunities and for marketing.'],
  ['a newsletter', 'Privacy notice: we use your data to contact you about future job opportunities and to send our newsletter.'],
  ['job alerts', 'Privacy notice: we use your data to contact you about future job opportunities and to send you job alerts.'],
  ['text messages', 'Privacy notice: we use your data to contact you about future job opportunities by email and text messages.'],
  ['feedback surveys', 'Privacy notice: we use your data to contact you about future job opportunities and feedback surveys.'],
  ['news and offers', 'I agree to the privacy policy, to be contacted about future job opportunities and to receive news and offers.'],
  ['company information', 'I agree to the privacy policy, to be contacted about future job opportunities and to receive information about the company.'],
];

const box = (label, attrs = '') => `<div class=field><input type=checkbox id=box name=box ${attrs}><label for=box>${label}</label></div>`;
// The text and its box together in one section.
const section = (text, label = 'I Agree', attrs = '') => `<div class=section><p>${text}</p>${box(label, attrs)}</div>`;
// The text directly in the form, and the box several wrappers deep with only its label beside it.
const deep = (text) => `<p>${text}</p><div><div><div><div><div>${box('I Agree')}</div></div></div></div></div>`;

// The plan's extra cases.
// A heading and its own paragraph, with no whitespace between the tags: the page shows two lines, the raw text runs them
// together ("Privacy noticeContact me about…").
const HEADED = '<h3>Privacy notice</h3><p>Contact me about future job opportunities.</p>';
const AGREE_LONG = 'I agree to the privacy policy and to be contacted about future job opportunities by email or by phone at the number I gave above, and to receive marketing.';
const NEWSLETTER = 'By ticking this box, I agree to receive our newsletter.';
const AGREE_ADDRESS = 'I agree to the privacy policy at https://www.example.com/privacy.html and to be contacted about future job opportunities.';

const signupForm = (route, boxes, script = '') => page(`<h1>Create Account</h1><form method=post action="${route}">
  <label for=e>Email Address*</label><input id=e name=email type=email required>
  <label for=p>Password*</label><input id=p name=password type=password required>
  <label for=p2>Verify New Password*</label><input id=p2 name=password2 type=password required>
  ${boxes}
  <button type=submit>Create Account</button></form>${script}`);

// A site that shows the box only after the first Create Account, with its error, and refuses the form while it is
// empty. The first fill can't tick a box that isn't shown yet, so only the retry can.
const askAfterClick = (route, text) => signupForm(route, `<div id=late style="display:none">${section(text)}</div>`, `<script>
document.querySelector('form').addEventListener('submit', (e) => {
  const b = document.getElementById('box');
  if (b.checked) return;
  e.preventDefault();
  document.getElementById('late').style.display = '';
  b.setAttribute('aria-invalid', 'true');
  if (document.getElementById('err')) return;
  const err = document.createElement('div');
  err.id = 'err'; err.setAttribute('role', 'alert'); err.textContent = 'Error: Please check the box to continue';
  b.closest('.field').appendChild(err);
});
</script>`);

const FORMS = {
  '/notice': section(NOTICE),
  '/notice-deep': deep(NOTICE),
  '/notice-accept': section(NOTICE, 'I accept'),
  '/notice-required': section(NOTICE, 'I Agree', 'required'),
  '/both-beside': section(AGREE_BOTH),
  '/both-beside-required': section(AGREE_BOTH, 'I Agree', 'required'),
  '/both-label': box(AGREE_BOTH),
  '/both-label-required': box(AGREE_BOTH, 'required'),
  '/run-together': section(RUN_TOGETHER),
  '/run-together-deep': deep(RUN_TOGETHER),
  '/separate': section(SEPARATE),
  '/headed': `<div class=section>${HEADED}${box('I Agree')}</div>`,
  '/headed-deep': `${HEADED}<div><div><div><div><div>${box('I Agree')}</div></div></div></div></div>`,
  '/long-label': box(AGREE_LONG),
  '/label-beside-newsletter': section(NEWSLETTER, AGREE_BOTH),
  '/label-beside-newsletter-deep': `<p>${NEWSLETTER}</p><div><div>${box(AGREE_BOTH)}</div></div>`,
  '/after-newsletter-box': `<div class=field><input type=checkbox id=news name=news><label for=news>Send me the newsletter</label></div>${box(AGREE_BOTH)}`,
  '/address-beside': section(AGREE_ADDRESS),
  '/address-label': box(AGREE_ADDRESS),
  ...Object.fromEntries(MIXED.map(([, text], i) => [`/mixed-${i}`, section(text)])),
};
const ROUTES = {
  ...Object.fromEntries(Object.entries(FORMS).map(([route, boxes]) => [route, signupForm(route, boxes)])),
  '/late-notice': askAfterClick('/late-notice', NOTICE),
  '/late-run-together': askAfterClick('/late-run-together', RUN_TOGETHER),
};

const posts = {}; // route -> the forms the site received
let server, base, browser;
before(async () => {
  server = createServer((req, res) => {
    const route = req.url.split('?')[0];
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (req.method !== 'POST') return res.end(ROUTES[route] || 'not found');
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      (posts[route] = posts[route] || []).push(new URLSearchParams(body));
      res.end(page('<h1>Account created</h1><p>You are signed in.</p><a href=/x>Sign out</a>'));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); server?.close(); });

const run = async (route) => {
  delete posts[route];
  const lines = [];
  const ctx = await browser.newContext();
  try {
    const result = await createAccount(await ctx.newPage(), { url: base + route, email: 'testy@example.com', password: 'Test-Only-Pa55!',
      acceptTerms: true, log: (l) => lines.push(l) });
    return { result, lines, posts: posts[route] || [] };
  } finally {
    await ctx.close();
  }
};

const assertCreated = (r, what) => {
  assert.ok(['verified', 'created'].includes(r.result.status), `${what}: the account was not created: ${r.result.status}: ${r.result.reason}`);
  assert.equal(r.posts.length, 1, `${what}: the site should receive the sign-up once`);
};
const assertTicked = async (route, what) => {
  const r = await run(route);
  assertCreated(r, what);
  assert.equal(r.posts[0].get('box'), 'on', `${what}: the box was empty when the form was sent`);
  return r;
};
const assertLeft = async (route, what, label = 'I Agree') => {
  const r = await run(route);
  assertCreated(r, what);
  assert.equal(r.posts[0].get('box'), null, `${what}: the box was ticked when the form was sent`);
  assert.ok(r.lines.includes(`Left the box "${label.slice(0, 80)}" unticked.`), `${what}: the log does not say the box was left: ${JSON.stringify(r.lines)}`);
};

// ---- AC-1: the bug as reported -----------------------------------------------------------------------------------------

test('test_ac1_an_i_agree_box_under_a_privacy_notice_about_future_jobs_is_ticked_and_the_account_is_created', async () => {
  await assertTicked('/notice', 'the notice beside the box');
});

test('test_ac1_the_box_is_ticked_when_the_notice_sits_directly_in_the_form', async () => {
  await assertTicked('/notice-deep', 'the notice in the form');
});

test('test_ac1_an_i_accept_box_under_the_same_notice_is_ticked', async () => {
  await assertTicked('/notice-accept', 'an "I accept" box');
});

test('test_ac1_the_box_is_ticked_when_the_site_marks_it_required', async () => {
  await assertTicked('/notice-required', 'a required box');
});

test('test_ac1_agreeing_to_the_privacy_policy_and_job_contact_beside_the_box_is_ticked', async () => {
  await assertTicked('/both-beside', 'the sentence beside the box');
  await assertTicked('/both-beside-required', 'the sentence beside a required box');
});

test('test_ac1_agreeing_to_the_privacy_policy_and_job_contact_as_the_label_is_ticked', async () => {
  await assertTicked('/both-label', 'the sentence as the label');
  await assertTicked('/both-label-required', 'the sentence as the label of a required box');
});

test('test_ac1_a_web_address_inside_the_sentence_does_not_stop_the_tick', async () => {
  await assertTicked('/address-beside', 'a web address in the sentence beside the box');
  await assertTicked('/address-label', 'a web address in the label');
});

test('test_ac1_right_after_an_optional_newsletter_box_only_the_privacy_and_jobs_box_is_ticked', async () => {
  const r = await assertTicked('/after-newsletter-box', 'the box after the newsletter box');
  assert.equal(r.posts[0].get('news'), null, 'the newsletter box was ticked');
});

// ---- AC-2: the retry after the site refuses the form -------------------------------------------------------------------

test('test_ac2_the_retry_ticks_the_box_the_site_demands_and_the_account_is_created', async () => {
  const r = await assertTicked('/late-notice', 'the retry');
  assert.ok(r.lines.includes('The site asked for the box "I Agree" to be ticked. Ticked it and trying once more.'), JSON.stringify(r.lines));
});

// Requirement 4, a guard: the retry judges sentences the same way as the first fill.
test('test_ac2_the_retry_still_leaves_a_separate_opt_in_sentence_empty', async () => {
  const r = await run('/late-run-together');
  assert.equal(r.posts.length, 0, 'the sign-up was sent with the opt-in box ticked');
  assert.equal(r.result.status, 'needs_human', r.result.reason);
  assert.equal(r.result.reason, 'The site requires the box "I Agree" before creating the account, and it was not ticked: it is a marketing, job-alert or text-message box.');
});

// ---- AC-3, AC-4, AC-5: opt-ins stay empty (guards) ---------------------------------------------------------------------

test('test_ac3_two_sentences_run_together_like_accentures_leave_the_box_empty', async () => {
  await assertLeft('/run-together', 'text beside the box');
  await assertLeft('/run-together-deep', 'text in the form');
});

test('test_ac4_job_contact_in_its_own_sentence_after_a_privacy_sentence_leaves_the_box_empty', async () => {
  await assertLeft('/separate', 'separate sentences');
});

test('test_ac4_job_contact_in_its_own_paragraph_under_a_privacy_notice_heading_leaves_the_box_empty', async () => {
  await assertLeft('/headed', 'heading and paragraph beside the box');
  await assertLeft('/headed-deep', 'heading and paragraph in the form');
});

test('test_ac5_marketing_past_the_120th_character_of_the_label_leaves_the_box_empty', async () => {
  assert.ok(AGREE_LONG.indexOf('marketing') > 120, 'the marketing wording must come after the 120th character');
  await assertLeft('/long-label', 'marketing late in the label', AGREE_LONG);
});

test('test_ac5_a_newsletter_sentence_beside_a_privacy_and_jobs_label_leaves_the_box_empty', async () => {
  await assertLeft('/label-beside-newsletter', 'the newsletter sentence in the same section', AGREE_BOTH);
  await assertLeft('/label-beside-newsletter-deep', 'the newsletter sentence in the form', AGREE_BOTH);
});

for (const [i, [kind]] of MIXED.entries()) {
  test(`test_ac5_a_privacy_and_jobs_sentence_that_also_mentions_${kind.replace(/ /g, '_')}_leaves_the_box_empty`, async () => {
    await assertLeft(`/mixed-${i}`, kind);
  });
}

// ---- AC-7: the documents and the extension's copy ----------------------------------------------------------------------

const repoFile = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

for (const path of ['README.md', 'docs/site-accounts.md']) {
  test(`test_ac7_${path.replace(/\W+/g, '_')}_says_a_box_for_privacy_and_future_jobs_is_ticked`, () => {
    // What the document says about "I agree" boxes: from that sentence up to the one about the site's refusal.
    const rule = repoFile(path).replace(/\s+/g, ' ').match(/labeled only "I agree" or "I accept".*?(?=If the site still answers)/)?.[0];
    assert.ok(rule, `${path} has no sentence about boxes labeled only "I agree" or "I accept"`);
    assert.match(rule, /privacy/i, `${path} does not mention a privacy notice in the "I agree" rule: ${rule}`);
    assert.match(rule, /\bjobs?\b/i, `${path} does not mention jobs in the "I agree" rule: ${rule}`);
    assert.match(rule, /\b(ticked|ticks)\b/i, `${path} does not say such a box is ticked: ${rule}`);
    assert.match(rule, /unticked|not ticked|never ticked|stays empty|left empty/i, `${path} no longer says opt-in boxes stay unticked: ${rule}`);
  });
}

test('test_ac7_the_extensions_copy_matches_the_account_creator', () => {
  assert.equal(repoFile('filler/workday/accounts/signup.js') === repoFile('accounts/src/signup.js'), true,
    'the copy differs: run node filler/workday/sync-engine.mjs');
});
