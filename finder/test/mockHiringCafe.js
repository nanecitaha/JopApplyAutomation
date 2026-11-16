// Pretend HiringCafe pages for tests (docs/hiringcafe-crawler.md). Built like the real ones the scraper reads: result
// cards marked data-quick-job-card, each carrying its job on a React-style fiber (__reactFiber$...), a "Page [ ] of N"
// form (Talent Agent) or a "Next page" link (Classic) that swaps the cards without a reload, and job pages whose
// description is in __NEXT_DATA__. Every hiring.cafe request in a test is answered here; none is sent.

export const HC_SEARCH = 'https://hiring.cafe/ai-search/test-search';
export const HC_CLASSIC = 'https://hiring.cafe/classic?searchState=test';
export const HC_CHECK = 'https://hiring.cafe/classic?searchState=check';
export const PER_PAGE = 25;
export const TOTAL = 70;

// Job n: odd ones apply on Greenhouse, even ones on Lever; every 10th has no apply link (it's skipped).
export function hcJob(n) {
  return {
    apply_url: n % 10 === 0 ? '' : n % 2 ? `https://job-boards.greenhouse.io/cafe${n}/jobs/${1000 + n}` : `https://jobs.lever.co/cafe${n}/lv-${n}`,
    job_information: { title: `Cafe Engineer ${n}` },
    v5_processed_job_data: { company_name: `Cafe Co ${n}`, workplace_type: n % 3 ? 'Remote' : 'Hybrid', formatted_workplace_location: 'Austin, TX',
      role_activities: ['Build things'], technical_tools: ['C#', '.NET'] },
  };
}

function searchPage({ classic = false } = {}) {
  const jobs = Array.from({ length: TOTAL }, (_, i) => hcJob(i + 1));
  const area = classic ? 'job-results' : 'jobs-content';
  const pager = classic
    ? '<nav aria-label="Pagination"><a aria-current="page">1</a><a href="#" aria-label="Next page" id="next">›</a></nav>'
    : '<form data-testid="pagination-goto-form">Page <input value="1"> of <span id="total"></span><button>Go</button></form>';
  return `<!doctype html><meta charset=utf-8><title>HiringCafe</title><body>
<div data-testid="${area}"><div id="grid"></div></div>${pager}
<script>
const JOBS = ${JSON.stringify(jobs)};
const PER = ${PER_PAGE};
const pages = Math.ceil(JOBS.length / PER);
let page = 1;
function draw() {
  const grid = document.getElementById('grid');
  grid.innerHTML = '';
  JOBS.slice((page - 1) * PER, page * PER).forEach((job, i) => {
    const n = (page - 1) * PER + i + 1;
    const card = document.createElement('div');
    card.setAttribute('data-quick-job-card', '');
    card.innerHTML = '<a href="/job/cafe-' + n + '">' + job.job_information.title + '</a><p>' + job.v5_processed_job_data.company_name + '</p>';
    // React keeps the job on the fiber of the component above the card.
    card['__reactFiber$test'] = { memoizedProps: { className: 'card' }, return: { memoizedProps: { job } } };
    grid.appendChild(card);
  });
  const input = document.querySelector('form input');
  if (input) { input.value = String(page); document.getElementById('total').textContent = pages; }
  const next = document.getElementById('next');
  if (next) { if (page >= pages) next.setAttribute('aria-disabled', 'true'); document.querySelector('[aria-current]').textContent = page; }
}
const form = document.querySelector('form');
if (form) form.addEventListener('submit', (e) => { e.preventDefault(); const n = parseInt(form.querySelector('input').value, 10); setTimeout(() => { page = n; draw(); }, 200); });
const next = document.getElementById('next');
if (next) next.addEventListener('click', (e) => { e.preventDefault(); if (page < pages) setTimeout(() => { page++; draw(); }, 200); });
draw();
</script></body>`;
}

const jobPage = (n) => `<!doctype html><meta charset=utf-8><title>Cafe Engineer ${n}</title><body><h1>Cafe Engineer ${n}</h1>
<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { job: { job_information: {
  description: `<h2>About Cafe Co ${n}</h2><p>We brew reliable C# and .NET services.</p><ul><li>Ship APIs</li><li>Review code</li></ul>` } } } } })}</script></body>`;

// Cloudflare's check page, as a person would see it.
const checkPage = '<!doctype html><title>Just a moment...</title><body><h1>hiring.cafe</h1><p>Verify you are human by completing the action below.</p></body>';

// For context.route('https://hiring.cafe/**', ...): answers every request. seen lists the paths asked for.
export function hiringCafeRoute(seen = []) {
  return (route) => {
    const url = new URL(route.request().url());
    seen.push(url.pathname + url.search);
    if (url.searchParams.get('searchState') === 'check') return route.fulfill({ contentType: 'text/html', body: checkPage });
    const job = /^\/job\/cafe-(\d+)$/.exec(url.pathname);
    if (job) return route.fulfill({ contentType: 'text/html', body: jobPage(Number(job[1])) });
    if (url.pathname.startsWith('/ai-search/')) return route.fulfill({ contentType: 'text/html', body: searchPage() });
    if (url.pathname === '/classic') return route.fulfill({ contentType: 'text/html', body: searchPage({ classic: true }) });
    return route.fulfill({ status: 404, contentType: 'text/html', body: 'not here' });
  };
}
