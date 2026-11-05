import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { classifyUrl } from '../src/shared/ats.js';
import { externalHosts, mergeCaptured, urlsInText } from '../src/shared/capture.js';
import { matchBigTech } from '../src/bigTech.js';
import { loadBigTech, loadConfig } from '../src/config.js';
import { extractExtras } from '../src/extras.js';
import { extractKeywords, parseKeywordLine } from '../src/extractKeywords.js';
import { fetchPosting, htmlToText, parsePosting } from '../src/fetchPosting.js';
import { canonicalUrl, folderName, jobId, slug } from '../src/folder.js';
import { processJob } from '../src/processJob.js';
import * as gemini from '../src/providers/gemini.js';
import * as ollama from '../src/providers/ollama.js';
import { keywordCoverage, readDocxText } from '../src/resume.js';

const POSTING = `Senior Software Engineer (Java/Cloud)
Acme builds mortgage analytics.
* 5+ years of production development experience with Java
* Bachelor's degree in Computer Science or equivalent
* Experienced in unit, integration, and load testing
* Active TS/SCI clearance required; must be a U.S. citizen
* Hybrid in Austin, TX. Salary $150,000 - $180,000. Relocation assistance available.
* Experience with Docker and Kubernetes, plus PostgreSQL and Terraform and a lot more text to pass the minimum length.`.repeat(2);

function makeDocx(dir, bodyText) {
  const root = join(dir, 'docx-src');
  mkdirSync(join(root, 'word'), { recursive: true });
  const paragraphs = bodyText.split('\n').map((t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`).join('');
  writeFileSync(join(root, 'word', 'document.xml'), `<w:document><w:body>${paragraphs}</w:body></w:document>`);
  const out = join(dir, 'master.docx');
  execFileSync('zip', ['-qr', out, 'word'], { cwd: root });
  return out;
}

function testConfig(dir) {
  const config = loadConfig();
  return { ...config, outputDir: join(dir, 'applications'), masterResume: makeDocx(dir, 'Java developer\nDocker, Kubernetes\nJenkins & Gradle') };
}

test('htmlToText keeps list structure and decodes entities', () => {
  const text = htmlToText('<h2>Role</h2><ul><li>Java &amp; Go</li><li>C#.NET</li></ul><script>x()</script>');
  assert.equal(text, 'Role\n\n* Java & Go\n* C#.NET');
});

test('htmlToText handles entity-escaped markup from JSON-LD', () => {
  assert.equal(htmlToText('&lt;p&gt;Hello &amp;amp; welcome&lt;/p&gt;'), 'Hello & welcome');
});

test('parsePosting reads title, company, location and text from JSON-LD', () => {
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: 'Backend Engineer',
    hiringOrganization: { name: 'Acme Co' },
    jobLocation: { address: { addressLocality: 'Austin', addressRegion: 'TX', addressCountry: 'US' } },
    description: '<p>Build <b>APIs</b></p>',
  };
  const posting = parsePosting(`<html><script type="application/ld+json">${JSON.stringify(ld)}</script></html>`, 'https://x.test/j/1');
  assert.deepEqual(
    { title: posting.title, company: posting.company, location: posting.location, text: posting.text, source: posting.source },
    { title: 'Backend Engineer', company: 'Acme Co', location: 'Austin, TX, US', text: 'Build APIs', source: 'json-ld' },
  );
});

test('parsePosting falls back to page data and <title> when there is no JSON-LD (Greenhouse job-boards)', () => {
  const html = '<html><head><title>Job Application for AI Owner, CRO at GitLab</title><meta property="og:title" content="AI Owner, CRO"/></head><body><p>Hello</p></body></html>';
  assert.equal(parsePosting(html).company, 'GitLab');
  assert.equal(parsePosting(html.replace('<title>', '<title>x').replace(' at GitLab', ''), null).company, null);
  assert.equal(parsePosting(`${html}<script>{"company_name":"Acme &amp; Co"}</script>`).company, 'Acme & Co');
});

test('fetchPosting uses the Greenhouse API for Greenhouse URLs', async () => {
  let requested;
  const fetchImpl = async (url) => {
    requested = url;
    return {
      ok: true,
      json: async () => ({
        title: 'AI Owner',
        company_name: 'GitLab',
        location: { name: 'Remote, United States' },
        first_published: '2026-10-01T00:00:00-04:00',
        content: `&lt;p&gt;${'Build things. '.repeat(40)}&lt;/p&gt;`,
      }),
    };
  };
  const posting = await fetchPosting('https://job-boards.greenhouse.io/gitlab/jobs/8638232002?gh_src=x', fetchImpl);
  assert.equal(requested, 'https://boards-api.greenhouse.io/v1/boards/gitlab/jobs/8638232002');
  assert.deepEqual(
    { title: posting.title, company: posting.company, location: posting.location, postedAt: posting.postedAt },
    { title: 'AI Owner', company: 'GitLab', location: 'Remote, United States', postedAt: '2026-10-01T00:00:00-04:00' },
  );
  assert.match(posting.text, /^Build things\./);
});

test('fetchPosting refuses a page too thin to be the full posting', async () => {
  const fetchImpl = async () => ({ ok: true, text: async () => '<html><body>Loading...</body></html>' });
  await assert.rejects(fetchPosting('https://x.test/j/1', fetchImpl), /--file/);
});

test('parseKeywordLine dedupes case-insensitively and strips fences and bullets', () => {
  assert.deepEqual(parseKeywordLine('```\nJava, Docker,\n- Kubernetes, java\n```'), ['Java', 'Docker', 'Kubernetes']);
});

test('extractExtras finds the details the keyword prompt leaves out', () => {
  const extras = extractExtras(POSTING);
  assert.match(extras.years[0], /5\+ years/);
  assert.match(extras.education[0], /Bachelor/);
  assert.match(extras.clearance[0], /TS\/SCI/);
  assert.match(extras.citizenship[0], /citizen/);
  assert.match(extras.workModel[0], /Hybrid/);
  assert.match(extras.salary[0], /\$150,000/);
});

test('keywordCoverage matches whole terms and treats slash groups as any-of', () => {
  const { covered, gaps } = keywordCoverage(['Java', 'Bazel/Pants/Gradle', 'Terraform', 'Go'], 'Built services in Java and Gradle, plus Jenkins.');
  assert.deepEqual(covered, ['Java', 'Bazel/Pants/Gradle']);
  assert.deepEqual(gaps, ['Terraform', 'Go']);
});

test('matchBigTech matches whole words and subsidiaries only', () => {
  const list = loadBigTech(loadConfig());
  assert.deepEqual(matchBigTech('Amazon Web Services', list), { company: 'Amazon', alias: 'amazon' });
  assert.equal(matchBigTech('Starlink', list).company, 'SpaceX');
  assert.equal(matchBigTech('Anthropic, PBC', list).company, 'Anthropic');
  assert.equal(matchBigTech('Ring', list).company, 'Amazon');
  assert.equal(matchBigTech('Blink Charging', list), null);
  assert.equal(matchBigTech('Pineapple Labs', list), null);
  assert.equal(matchBigTech('Microsoft', list).company, 'Microsoft');
  assert.equal(matchBigTech('LinkedIn', list).company, 'Microsoft');
  assert.equal(matchBigTech('Acme', list), null);
});

test('job ids ignore tracking params and trailing slashes; folder names are slugged', () => {
  const a = jobId({ url: 'https://boards.greenhouse.io/acme/jobs/1/?gh_src=abc#apply' });
  assert.equal(a, jobId({ url: 'https://boards.greenhouse.io/acme/jobs/1' }));
  assert.equal(canonicalUrl('https://x.test/j/1?utm_source=a&id=2'), 'https://x.test/j/1?id=2');
  assert.equal(slug('Senior Software Engineer (Java/Cloud)'), 'senior-software-engineer-java-cloud');
  assert.equal(folderName({ date: '2026-11-02', company: 'Acme, Inc.', title: 'SDE II', id: 'abcd1234' }), '2026-11-02_acme-inc_sde-ii_abcd1234');
});

test('classifyUrl recognizes ATS hosts, boards, and ignores marketing roots', () => {
  assert.deepEqual(classifyUrl('https://job-boards.greenhouse.io/gitlab/jobs/1'), { ats: 'greenhouse', category: 'ats', host: 'job-boards.greenhouse.io' });
  assert.equal(classifyUrl('https://jobs.lever.co/acme/abc-123').ats, 'lever');
  assert.equal(classifyUrl('https://jobs.ashbyhq.com/acme/uuid').ats, 'ashby');
  assert.equal(classifyUrl('https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/X_R1').ats, 'workday');
  assert.deepEqual(classifyUrl('https://www.linkedin.com/jobs/view/123'), { ats: 'linkedin', category: 'board', host: 'www.linkedin.com' });
  assert.equal(classifyUrl('https://www.linkedin.com/in/someone'), null);
  assert.equal(classifyUrl('https://greenhouse.io/'), null);
  assert.equal(classifyUrl('https://example.com/careers/1'), null);
  assert.equal(classifyUrl('not a url'), null);
  assert.equal(classifyUrl('mailto:a@greenhouse.io'), null);
});

test('mergeCaptured dedupes by canonical URL and keeps only the URL, source and time', () => {
  const now = new Date('2026-11-02T12:00:00Z');
  const first = mergeCaptured([], ['https://jobs.lever.co/acme/1?lever-source=x', 'https://jobs.lever.co/acme/1/', 'https://jobs.lever.co/acme/2'], { source: 'example-listing.test', now });
  assert.deepEqual(first.added, [
    { url: 'https://jobs.lever.co/acme/1', source: 'example-listing.test', capturedAt: now.toISOString() },
    { url: 'https://jobs.lever.co/acme/2', source: 'example-listing.test', capturedAt: now.toISOString() },
  ]);
  const second = mergeCaptured(first.captured, ['https://jobs.lever.co/acme/2#apply', 'https://jobs.lever.co/acme/3'], { source: 'example-listing.test', now });
  assert.deepEqual(second.added.map((e) => e.url), ['https://jobs.lever.co/acme/3']);
  assert.equal(second.captured.length, 3);
});

test('urlsInText finds plain and JSON-escaped URLs in page source', () => {
  const source = String.raw`<a href="https://jobs.lever.co/acme/1?a=1&amp;b=2">x</a>
    {"apply_url":"https:\/\/boards.greenhouse.io\/acme\/jobs\/123?gh_src=x","u":"https://jobs.ashbyhq.com/acme/abc","n":"see \"https://example.com/p\"."}`;
  assert.deepEqual(urlsInText(source), [
    'https://jobs.lever.co/acme/1?a=1&b=2',
    'https://boards.greenhouse.io/acme/jobs/123?gh_src=x',
    'https://jobs.ashbyhq.com/acme/abc',
    'https://example.com/p',
  ]);
});

test('urlsInText keeps a closing paren that belongs to the URL but drops one from prose', () => {
  assert.deepEqual(
    urlsInText('{"u":"https://jobs.workable.com/view/abc/data-engineer-at-everypay-(skroutz)"} (see https://a.test/p).'),
    ['https://jobs.workable.com/view/abc/data-engineer-at-everypay-(skroutz)', 'https://a.test/p'],
  );
});

test('externalHosts lists where outside links go, most common first', () => {
  const hosts = externalHosts(['https://a.test/x', 'https://b.test/1', 'https://b.test/2', 'https://c.test/', 'mailto:x@y.z'], 'https://a.test/page');
  assert.deepEqual(hosts, ['b.test (2)', 'c.test (1)']);
});

test('gemini and ollama providers build the right request and read the reply', async () => {
  let call;
  const geminiFetch = async (url, init) => {
    call = { url, init };
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Java, Go' }] } }] }) };
  };
  assert.equal(await gemini.complete({ system: 's', user: 'u', config: { model: 'm1' }, fetchImpl: geminiFetch, env: { GEMINI_API_KEY: 'k' } }), 'Java, Go');
  assert.match(call.url, /models\/m1:generateContent$/);
  assert.equal(call.init.headers['x-goog-api-key'], 'k');
  assert.equal(JSON.parse(call.init.body).systemInstruction.parts[0].text, 's');
  await assert.rejects(gemini.complete({ system: 's', user: 'u', config: { model: 'm1' }, env: {} }), /GEMINI_API_KEY/);

  const ollamaFetch = async (url, init) => {
    call = { url, init };
    return { ok: true, json: async () => ({ message: { content: 'Java, Go' } }) };
  };
  assert.equal(await ollama.complete({ system: 's', user: 'u', config: { model: 'm2' }, fetchImpl: ollamaFetch }), 'Java, Go');
  assert.equal(call.url, 'http://localhost:11434/api/chat');
  assert.equal(JSON.parse(call.init.body).model, 'm2');
});

test('extractKeywords sends the project prompt as system text and rejects non-keyword output', async () => {
  const config = loadConfig();
  let seen;
  const complete = async (args) => {
    seen = args;
    return 'Java, Docker, Kubernetes';
  };
  const result = await extractKeywords({ posting: { title: 'SDE', text: 'body' }, config, complete });
  assert.deepEqual(result.keywords, ['Java', 'Docker', 'Kubernetes']);
  assert.match(seen.system, /You extract resume keywords/);
  assert.equal(seen.user, 'Job title: SDE\n\nbody');
  await assert.rejects(extractKeywords({ posting: { text: 'x' }, config, complete: async () => 'Sorry, I cannot help.' }), /did not return a keyword line/);
});

test('processJob writes the folder: résumé copy, keywords.txt, job.json; reruns are deduped', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-apply-'));
  const config = testConfig(dir);
  const base = {
    config,
    bigTech: loadBigTech(config),
    posting: { url: 'https://boards.greenhouse.io/acme/jobs/1', source: 'json-ld', title: 'Senior Software Engineer', company: 'Acme', location: 'Austin, TX', text: POSTING },
    complete: async () => 'Java, Docker, Kubernetes, Terraform, PostgreSQL',
    now: new Date('2026-11-02T12:00:00'),
  };

  const first = await processJob(base);
  assert.match(first.dir, /2026-11-02_acme_senior-software-engineer_[0-9a-f]{8}$/);
  assert.ok(existsSync(join(first.dir, 'master.docx')));
  const keywordsTxt = readFileSync(join(first.dir, 'keywords.txt'), 'utf8');
  assert.match(keywordsTxt, /== SKILLS KEYWORDS \(5\) ==\nJava, Docker, Kubernetes, Terraform, PostgreSQL\n/);
  assert.match(keywordsTxt, /Gaps \(2\): Terraform, PostgreSQL/);
  const job = JSON.parse(readFileSync(join(first.dir, 'job.json'), 'utf8'));
  assert.equal(job.status, 'new');
  assert.equal(job.gapCount, 2);

  const again = await processJob(base);
  assert.equal(again.existing, first.dir);
  assert.equal(again.dir, undefined);
});

test('processJob flags big tech as manual_priority but still builds the folder', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-apply-'));
  const config = testConfig(dir);
  const { dir: out, job } = await processJob({
    config,
    bigTech: loadBigTech(config),
    posting: { url: 'https://x.test/j/9', title: 'SDE', company: 'Amazon Web Services', text: POSTING },
    keywordsOverride: 'Java, Docker, Kubernetes',
  });
  assert.equal(job.status, 'manual_priority');
  assert.deepEqual(job.flags, ['big-tech']);
  assert.ok(existsSync(join(out, 'keywords.txt')));
  assert.equal(job.provider, 'manual');
});

test('processJob asks for company/title instead of guessing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-apply-'));
  const config = testConfig(dir);
  await assert.rejects(processJob({ config, bigTech: [], posting: { text: POSTING }, keywordsOverride: 'a, b, c' }), /--company and --title/);
});

test('readDocxText extracts paragraph text', () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-apply-'));
  assert.equal(readDocxText(makeDocx(dir, 'One\nTwo & Three')).trim(), 'One\nTwo & Three');
  assert.throws(() => readDocxText(resolve(dir, 'x.pdf')), /needs a \.docx/);
});
