import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formUrl, listJobs } from '../src/adapters.js';
import { boardId, boardLabel, boardOf, boardsFromUrls, platformName, postingIdOf } from '../src/boards.js';
import { loadBigTech, loadConfig } from '../src/config.js';
import { listBoards, openDb, queryJobs, recordPoll, setStatus } from '../src/db.js';
import { discover, formatDiscovery, importBoards } from '../src/discover.js';
import { classifyLocation } from '../src/location.js';
import { workplaceFrom, workplaceFromLocation } from '../src/workplace.js';
import { openTestDb } from './helpers.js';

const bigTech = loadBigTech(loadConfig());
const NOW = new Date('2026-11-02T12:00:00Z');

const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
const html = (company) => ({ ok: true, status: 200, text: async () => `<html><script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'x', description: `<p>${'About the role. '.repeat(30)}</p>`, hiringOrganization: { name: company } })}</script></html>` });

const GREENHOUSE = { jobs: [{ id: 111, title: 'Senior Software Engineer', company_name: 'Wolt - English', location: { name: 'Remote, Berlin' }, first_published: '2026-10-20T00:00:00Z', updated_at: '2026-10-25T00:00:00Z', content: '&lt;p&gt;Build &lt;b&gt;things&lt;/b&gt;&lt;/p&gt;' }] };
const LEVER = [
  { id: 'abc', text: 'QA Automation Engineer', hostedUrl: 'https://jobs.eu.lever.co/coinspaid/abc', applyUrl: 'https://jobs.eu.lever.co/coinspaid/abc/apply', categories: { location: 'Remote' }, country: 'US', workplaceType: 'remote', createdAt: Date.parse('2026-01-01T00:00:00Z'), descriptionPlain: 'About the role', lists: [{ text: 'Requirements', content: '<li>Selenium</li><li>Java</li>' }], additionalPlain: 'Perks' },
];
const ASHBY = { jobs: [
  { id: 'u1', title: 'Account Executive', jobUrl: 'https://jobs.ashbyhq.com/supabase/u1', applyUrl: 'https://jobs.ashbyhq.com/supabase/u1/application', location: 'Remote', secondaryLocations: [{ location: 'New York, NY' }], isListed: true, workplaceType: 'Hybrid', publishedAt: '2026-10-01T00:00:00Z', descriptionPlain: 'Sell' },
  { id: 'u2', title: 'Hidden Role', jobUrl: 'https://jobs.ashbyhq.com/supabase/u2', isListed: false },
  { id: 'u3', title: 'Remote Role', jobUrl: 'https://jobs.ashbyhq.com/supabase/u3', isListed: true, isRemote: true, location: 'Anywhere' },
] };

test('boardOf derives the company board from job URLs, including Lever EU, and ignores other hosts', () => {
  assert.deepEqual(boardOf('https://job-boards.greenhouse.io/wolt/jobs/1'), { ats: 'greenhouse', region: '', slug: 'wolt' });
  assert.deepEqual(boardOf('https://jobs.eu.lever.co/coinspaid/abc'), { ats: 'lever', region: 'eu', slug: 'coinspaid' });
  assert.deepEqual(boardOf('https://jobs.ashbyhq.com/ruby-labs/uuid'), { ats: 'ashby', region: '', slug: 'ruby-labs' });
  assert.equal(boardOf('https://boards.greenhouse.io/embed/job_app?token=1'), null);
  assert.equal(boardOf('https://jobs.workable.com/view/x/y'), null);
  assert.equal(boardLabel({ ats: 'lever', region: 'eu', slug: 'coinspaid' }), 'lever/eu:coinspaid');
  assert.equal(boardId({ region: 'eu', slug: 'x' }), 'eu:x');
});

test('boardsFromUrls dedupes boards and counts links on ATSs without an adapter', () => {
  const { boards, unsupported } = boardsFromUrls([
    'https://jobs.ashbyhq.com/a/1', 'https://jobs.ashbyhq.com/a/2', 'https://jobs.lever.co/b/3',
    'https://jobs.workable.com/view/x/y', 'https://apply.workable.com/c/j/1', 'https://example.com/careers/9',
  ]);
  assert.deepEqual(boards.map(boardLabel), ['ashby/a', 'lever/b']);
  assert.deepEqual(unsupported, { workable: 2, other: 1 });
});

test('platform names are capitalized for records and posting ids come from the URL', () => {
  assert.deepEqual(['greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workable'].map(platformName), ['Greenhouse', 'Lever', 'Ashby', 'SmartRecruiters', 'Workable']);
  assert.equal(platformName('somethingnew'), 'Somethingnew');
  assert.equal(postingIdOf('https://job-boards.greenhouse.io/wolt/jobs/8337510'), '8337510');
  assert.equal(postingIdOf('https://jobs.lever.co/toptal/b7b34aa0-ff60-4b22-b2d3-4e03e7b2d090'), 'b7b34aa0-ff60-4b22-b2d3-4e03e7b2d090');
  assert.equal(postingIdOf('https://jobs.ashbyhq.com/supabase/85f4d148-4602-4139-802a-962705133892/'), '85f4d148-4602-4139-802a-962705133892');
});

test('workplace comes only from the site\'s own label', () => {
  assert.deepEqual(['Remote', 'Hybrid', 'In person', 'On-site', 'OnSite', 'remote', 'unspecified', '', null].map(workplaceFrom), ['remote', 'hybrid', 'onsite', 'onsite', 'onsite', 'remote', 'unknown', 'unknown', 'unknown']);
  assert.equal(workplaceFromLocation('Remote, United States'), 'remote');
  assert.equal(workplaceFromLocation('Berlin, Germany'), 'unknown');
});

test('adapters normalize Greenhouse, Lever (EU host) and Ashby (unlisted dropped, secondary locations joined)', async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    return json(url.includes('greenhouse') ? GREENHOUSE : url.includes('lever') ? LEVER : ASHBY);
  };
  const [gh] = await listJobs({ ats: 'greenhouse', region: '', slug: 'wolt' }, fetchImpl);
  assert.deepEqual({ url: gh.url, company: gh.company, text: gh.text, workplace: gh.workplace }, { url: 'https://job-boards.greenhouse.io/wolt/jobs/111', company: 'Wolt - English', text: 'Build things', workplace: 'remote' });

  const [lv] = await listJobs({ ats: 'lever', region: 'eu', slug: 'coinspaid' }, fetchImpl);
  assert.ok(seen.some((u) => u.startsWith('https://api.eu.lever.co/v0/postings/coinspaid')));
  assert.deepEqual({ title: lv.title, workplace: lv.workplace, postedAt: lv.postedAt, board: lv.board, country: lv.country }, { title: 'QA Automation Engineer', workplace: 'remote', postedAt: '2026-01-01T00:00:00.000Z', board: 'eu:coinspaid', country: 'US' });
  assert.match(lv.text, /About the role\n\nRequirements\n\* Selenium\n\* Java\n\nPerks/);

  const ashby = await listJobs({ ats: 'ashby', region: '', slug: 'supabase' }, fetchImpl);
  assert.deepEqual(ashby.map((j) => [j.title, j.workplace]), [['Account Executive', 'hybrid'], ['Remote Role', 'remote']]);
  assert.equal(ashby[0].location, 'Remote; New York, NY');
});

test('formUrl points Lever and Ashby postings at their application form, and leaves everything else alone', () => {
  assert.equal(formUrl('lever', 'https://jobs.lever.co/acme/1a2b'), 'https://jobs.lever.co/acme/1a2b/apply');
  assert.equal(formUrl('lever', 'https://jobs.lever.co/acme/1a2b/'), 'https://jobs.lever.co/acme/1a2b/apply');
  assert.equal(formUrl('lever', 'https://jobs.lever.co/acme/1a2b/apply'), 'https://jobs.lever.co/acme/1a2b/apply');
  assert.equal(formUrl('ashby', 'https://jobs.ashbyhq.com/acme/1a2b?utm_source=x'), 'https://jobs.ashbyhq.com/acme/1a2b/application?utm_source=x');
  assert.equal(formUrl('ashby', 'https://jobs.ashbyhq.com/acme/1a2b/application'), 'https://jobs.ashbyhq.com/acme/1a2b/application');
  assert.equal(formUrl('ashby', 'https://jobs.ashbyhq.com/acme'), 'https://jobs.ashbyhq.com/acme');
  assert.equal(formUrl('greenhouse', 'https://job-boards.greenhouse.io/acme/jobs/1'), 'https://job-boards.greenhouse.io/acme/jobs/1');
  assert.equal(formUrl('lever', null), null);
});

test('classifyLocation labels real-world location strings as us / global / non_us / unknown', () => {
  const cases = {
    'Remote, United States': 'us', 'Remote - US': 'us', 'US-Remote': 'us', 'Austin, TX': 'us', 'New York, NY or Remote': 'us', 'San Francisco': 'us',
    'New Mexico': 'us', 'London or New York': 'us', 'Remote, AMER': 'us', 'Remote - North America': 'us',
    'Berlin, Germany; London, England': 'non_us', 'Remote - European Region': 'non_us', 'Nur-Sultan, Kazakhstan': 'non_us', 'Toronto, ON': 'non_us', 'Mexico City': 'non_us',
    'Remote - Worldwide': 'global', 'Remote, Global': 'global', Remote: 'unknown', Hybrid: 'unknown', '': 'unknown',
  };
  for (const [location, expected] of Object.entries(cases)) assert.equal(classifyLocation(location), expected, location);
  assert.equal(classifyLocation(null), 'unknown');
  assert.equal(classifyLocation('Remote', { country: 'US' }), 'us');
  assert.equal(classifyLocation('Remote', { country: 'CA' }), 'non_us');
  assert.equal(classifyLocation('Remote, Global', { country: 'CA' }), 'global');
});

const job = (id, extra = {}) => ({
  url: `https://jobs.ashbyhq.com/openai/${id}`, applyUrl: `https://jobs.ashbyhq.com/openai/${id}/application`, externalId: id, slug: 'openai', board: 'openai', ats: 'ashby',
  company: null, title: 'Software Engineer', location: 'San Francisco, CA', workplace: 'hybrid', postedAt: '2026-10-30T00:00:00Z', updatedAt: null, text: 'desc', ...extra,
});

test('recordPoll logs every job as New, flags special-care companies as manualOnly, and tracks closed and reopened jobs', async () => {
  const db = await openTestDb(':memory:');
  importBoards(db, ['https://jobs.ashbyhq.com/openai/1'], NOW);
  const board = listBoards(db)[0];

  assert.deepEqual(recordPoll(db, board, [job('a'), job('b', { title: 'Hotel Manager' })], { now: NOW, bigTech }), { total: 2, added: 2, closed: 0 });
  const rows = db.prepare('SELECT status, manual_only, workplace, region, posting_id FROM my_jobs ORDER BY url').all().map((r) => ({ ...r }));
  assert.deepEqual(rows, [
    { status: 'New', manual_only: 1, workplace: 'hybrid', region: 'us', posting_id: 'a' },
    { status: 'New', manual_only: 1, workplace: 'hybrid', region: 'us', posting_id: 'b' },
  ]);

  assert.deepEqual(recordPoll(db, board, [job('a')], { now: new Date('2026-11-03T12:00:00Z'), bigTech }), { total: 1, added: 0, closed: 1 });
  assert.equal(queryJobs(db).length, 1);
  recordPoll(db, board, [job('a'), job('b')], { now: new Date('2026-11-04T12:00:00Z'), bigTech });
  assert.equal(queryJobs(db).length, 2);
  assert.equal(listBoards(db)[0].last_status, 'ok');
});

test('a job you set to Applied stays Applied no matter how often discovery sees it again', async () => {
  const db = await openTestDb(':memory:');
  importBoards(db, ['https://jobs.lever.co/toptal/1'], NOW);
  const board = listBoards(db)[0];
  const lever = (extra = {}) => ({ ...job('1'), ats: 'lever', board: 'toptal', slug: 'toptal', url: 'https://jobs.lever.co/toptal/1', ...extra });

  recordPoll(db, board, [lever()], { now: NOW, bigTech });
  assert.equal(setStatus(db, 'https://jobs.lever.co/toptal/1', 'applied'), 'Applied');

  recordPoll(db, board, [lever({ title: 'Renamed role' })], { now: new Date('2026-11-03T12:00:00Z'), bigTech });
  recordPoll(db, board, [], { now: new Date('2026-11-04T12:00:00Z'), bigTech }); // job disappears
  recordPoll(db, board, [lever()], { now: new Date('2026-11-05T12:00:00Z'), bigTech }); // and comes back
  const row = db.prepare('SELECT status, title, closed_at FROM my_jobs').get();
  assert.deepEqual({ ...row }, { status: 'Applied', title: 'Software Engineer', closed_at: null });
});

test('discover logs every job (no filtering), keeps going after a failing board and stops politely on a rate limit', async () => {
  const db = await openTestDb(':memory:');
  importBoards(db, ['https://jobs.ashbyhq.com/a-ok/1', 'https://jobs.ashbyhq.com/b-gone/1', 'https://jobs.ashbyhq.com/c-limited/1', 'https://jobs.ashbyhq.com/d-never/1'], NOW);
  const fetchImpl = async (url) => {
    if (url.endsWith('/b-gone')) return json({}, 404);
    if (url.endsWith('/c-limited')) return json({}, 429);
    if (url.includes('api.ashbyhq.com')) return json({ jobs: [{ id: 'x', title: 'Hotel Manager', jobUrl: 'https://jobs.ashbyhq.com/a-ok/x', isListed: true }] });
    return html('A OK Inc');
  };
  const outcome = await discover({ db, bigTech, fetchImpl, sleep: async () => {}, now: () => NOW });
  assert.equal(outcome.stoppedEarly, true);
  assert.equal(outcome.skipped, 1);
  const byBoard = Object.fromEntries(outcome.results.map((r) => [r.board, r]));
  assert.equal(byBoard['ashby/a-ok'].added, 1); // a "Hotel Manager" is logged too: the URL, not the app, decides relevance
  assert.match(byBoard['ashby/b-gone'].error, /HTTP 404/);
  assert.match(byBoard['ashby/c-limited'].error, /Rate limited/);
  assert.match(formatDiscovery(outcome), /Stopped early after a rate limit; 1 boards were not polled/);
  assert.match(listBoards(db).find((b) => b.slug === 'b-gone').last_status, /^error: HTTP 404/);
  assert.equal(outcome.names, null); // company lookups are skipped after a rate limit
});

test('discover looks up each unnamed company once, then remembers it; --board limits the run', async () => {
  const db = await openTestDb(':memory:');
  importBoards(db, ['https://jobs.ashbyhq.com/a/1', 'https://jobs.ashbyhq.com/b/1'], NOW);
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes('api.ashbyhq.com/posting-api/job-board/a')) return json({ jobs: [{ id: '1', title: 'SDET', jobUrl: 'https://jobs.ashbyhq.com/a/1', isListed: true }, { id: '2', title: 'QA', jobUrl: 'https://jobs.ashbyhq.com/a/2', isListed: true }] });
    return html('Alpha Corp');
  };
  const first = await discover({ db, bigTech, only: 'ashby/a', fetchImpl, sleep: async () => {}, now: () => NOW });
  assert.deepEqual(first.names.resolved, ['ashby/a = Alpha Corp']);
  assert.deepEqual(db.prepare('SELECT company FROM my_jobs ORDER BY url').all().map((r) => r.company), ['Alpha Corp', 'Alpha Corp']);
  assert.equal(calls.filter((u) => u.includes('/a/')).length, 1); // one page fetch for two jobs
  assert.ok(!calls.some((u) => u.includes('job-board/b')));

  calls.length = 0;
  await discover({ db, bigTech, only: 'ashby/a', fetchImpl, sleep: async () => {}, now: () => NOW });
  assert.equal(calls.filter((u) => u.includes('jobs.ashbyhq.com')).length, 0); // remembered: no page fetch this time
});
