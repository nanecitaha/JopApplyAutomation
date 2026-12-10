// Shared matching logic. Loaded by the content script, the side panel and the background worker.
(function (g) {
  if (g.JAFMatch) return;

  const STOP = new Set(('a an the you your yours do does did are is am was were be been being of to in for with ' +
    'have has had please what which how this that these those our we if any and or on at as will would can could ' +
    'may might by from about there their it its me my i so such').split(' '));

  // Words that change what a question is asking. If one question has it and the other doesn't, they are different questions.
  const CRITICAL = new Set(('not no never require sponsorship sponsor authorized authorization eligible visa citizen citizenship greencard green permanent resident residency ' +
    'felony convicted conviction former formerly previously currently relocate relocation remote onsite hybrid ' +
    'over under minimum maximum first last middle preferred street city state zip postal country start end ' +
    'desired expected gender race ethnicity hispanic latino veteran disability pronoun cover resume linkedin github ' +
    'website portfolio email phone salary hourly annual bonus equity notice referral referred relative employee ' +
    'agency background drug clearance travel weekend shift overtime degree bachelor master phd gpa school university ' +
    'graduation major company title employer reference month year day contact').split(' '));

  const TECH = ['C#', '.NET', '.NET Core', '.NET Framework', '.NET 8', 'ASP.NET', 'ASP.NET Core', 'ASP.NET MVC',
    'ASP.NET Web API', 'Web API', 'Entity Framework', 'EF Core', 'LINQ', 'Blazor', 'WPF', 'WinForms', 'WCF', 'MAUI',
    'Xamarin', 'SignalR', 'Dapper', 'NuGet', 'xUnit', 'NUnit', 'MSTest', 'Moq', 'SQL', 'SQL Server', 'T-SQL',
    'PostgreSQL', 'MySQL', 'Oracle', 'MongoDB', 'Redis', 'Cosmos DB', 'DynamoDB', 'Elasticsearch', 'Snowflake',
    'Kafka', 'RabbitMQ', 'Azure Service Bus', 'Service Bus', 'Azure Functions', 'Azure', 'AWS', 'GCP', 'Lambda',
    'Docker', 'Kubernetes', 'AKS', 'EKS', 'Terraform', 'Bicep', 'ARM', 'Azure DevOps', 'GitHub Actions', 'Jenkins',
    'CI/CD', 'Git', 'REST', 'RESTful', 'GraphQL', 'gRPC', 'Microservices', 'OAuth', 'JWT', 'JavaScript',
    'TypeScript', 'Angular', 'React', 'Vue.js', 'Vue', 'Node.js', 'jQuery', 'HTML', 'HTML5', 'CSS', 'SASS',
    'Python', 'Java', 'Kotlin', 'Golang', 'Rust', 'C++', 'PowerShell', 'Bash', 'Linux', 'Windows Server', 'IIS',
    'Selenium', 'Playwright', 'Cypress', 'Jest', 'OpenAPI', 'Swagger', 'Datadog', 'Splunk', 'New Relic',
    'Application Insights', 'Grafana', 'Prometheus', 'Agile', 'Scrum', 'TDD', 'DDD', 'CQRS', 'SOLID',
    'Design Patterns', 'OOP'];
  const TECH_LC = new Set(TECH.map(t => t.toLowerCase()));

  // Letters NFKD leaves whole: ı ø ß æ œ ł đ.
  const FOLD = { 'ı': 'i', 'ø': 'o', 'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'ł': 'l', 'đ': 'd' };
  const fold = s => s.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[ıøßæœłđ]/g, c => FOLD[c]);

  // Accents are folded ("Málaga" = "Malaga") and letters of any script are kept.
  const normalize = s => clean(fold(String(s || '').toLowerCase()), /[^\p{L}\p{N}#+.\s'/-]/gu);
  // How normalize() worked before accents were folded: bank aliases saved then look like "universidad de m laga".
  const legacyNormalize = s => clean(String(s || '').toLowerCase(), /[^a-z0-9#+.\s'/-]/g);

  function clean(s, notLetter) {
    return s
      .replace(/[‘’ʼ]/g, "'")
      .replace(/\((required|optional)\)|\*/g, ' ')
      .replace(/\((e\.?g\.?|i\.?e\.?|such as|for example|ex\.?)[^)]*\)/g, ' ')
      .replace(/\b(role|position|opportunity|opening|posting)\b/g, 'job')
      .replace(/\bneed\b/g, 'require')
      .replace(/\bzipcode\b/g, 'zip code')
      .replace(/\bunited states of america\b|\bunited states\b|\bu\.s\.a\.?|\bu\.s\.?(?=\W|$)|\busa\b/g, ' us ')
      .replace(notLetter, ' ')
      .replace(/(^|\s)[.'/-]+|[.'/-]+(?=\s|$)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function stem(t) {
    if (t.length > 4 && t.endsWith('s') && !t.endsWith('ss') && !TECH_LC.has(t)) return t.slice(0, -1);
    return t;
  }

  function tokens(s) {
    const n = normalize(s);
    const out = new Set();
    for (let t of n.split(/[\s/-]+/)) {
      t = t.replace(/'s$/, '').replace(/^'+|'+$/g, '');
      if (!t || STOP.has(t)) continue;
      out.add(stem(t));
    }
    return out;
  }

  // normalize() turns ".NET" into "net", so treat that as a technology word too.
  const isTech = t => TECH_LC.has(t) || t === 'net';
  const isSpecial = t => CRITICAL.has(t) || isTech(t) || /\d|[#+]/.test(t) || /\.\w/.test(t);

  function similarity(a, b) {
    const A = a instanceof Set ? a : tokens(a);
    const B = b instanceof Set ? b : tokens(b);
    if (!A.size || !B.size) return 0;
    let inter = 0;
    for (const t of A) if (B.has(t)) inter++;
    const dice = (2 * inter) / (A.size + B.size);
    const minSize = Math.min(A.size, B.size);
    if (minSize >= 3 && inter === minSize) return Math.max(dice, 0.85);
    return dice;
  }

  // True when the two questions differ on a word that changes their meaning (e.g. "C#" vs "Azure", "require sponsorship").
  function conflicts(a, b) {
    const A = a instanceof Set ? a : tokens(a);
    const B = b instanceof Set ? b : tokens(b);
    for (const t of A) if (!B.has(t) && isSpecial(t)) return true;
    for (const t of B) if (!A.has(t) && isSpecial(t)) return true;
    return false;
  }

  // ---------- topics ----------
  // A second way to recognise a question whose wording is new: what it is about. Each test runs on the
  // normalized question. Order matters where topics are close (sponsorship before work authorization).
  // A topic match is always a fuzzy match, so the user confirms it, and confirming adds the wording as an alias.
  const SPONSOR_RE = /\b(sponsor|sponsorship|sponsored|visa|h-?1b|immigration)\b/;
  const WITHOUT_SPONSOR_RE = /\bwithout\b.*\bsponsor/;
  const TOPICS = [
    // "Authorized to work without sponsorship?" is a work-authorization question (Yes), not a sponsorship one.
    // Must ask something ("do you require...", or just the word): not a statement or "what is your visa status?".
    // "Do you require a work authorization?" asks whether you need help, so it's the sponsorship question.
    ['sponsorship', 'Sponsorship', n => /\b(require|need)\b.*\bwork (authori[sz]ation|permit|visa)\b/.test(n) || SPONSOR_RE.test(n) && !WITHOUT_SPONSOR_RE.test(n) &&
      (/\b(require|need|will you|do you|would you|are you)\b/.test(n) || n.split(' ').length <= 3) &&
      !/\b(what|which) (is |best describes )?(your )?(current )?(immigration|visa|work authorization) status\b/.test(n) &&
      // "...we don't sponsor visas. Are you legally authorized to work in X?" asks about authorization (Yes).
      !/\bare you (currently |legally |lawfully )*(authori[sz]ed|eligible)\b/.test(n)],
    ['work_auth', 'Work authorization', n => !/\b(clearance|public trust|citizens?|citizenship|permanent resident|green card)\b/.test(n) && /\b(authori[sz]ed|eligible|legally|lawfully|right|permitted) to work\b|\bwork (authori[sz]ation|eligibility|permit)\b|\blegally (authori[sz]ed|eligible)\b|\bauthori[sz]ed to (be employed|accept employment)\b|\bemployment eligibility\b/.test(n)],
    ['over_18', 'Age 18+', n => /\b(18|eighteen)\b.*\b(age|older|years)\b|\blegal (working )?age\b/.test(n) && !/\bunder (18|eighteen)\b/.test(n)],
    ['linkedin', 'LinkedIn', n => /\blinkedin\b/.test(n)],
    ['github', 'GitHub', n => /\bgithub\b/.test(n)],
    ['website', 'Website / portfolio', n => /\b(portfolio|personal website|blog)\b|^(other )?website( url| link)?$/.test(n) &&
      !/\b(employer|experience on)\b/.test(n)],
    ['salary', 'Salary', n => /\b(salary|compensation|pay expectations?|(desired|expected|requested|target)( annual| yearly| base)? pay)\b/.test(n) &&
      !/\b(comfortable|okay|ok with|acceptable|aligns?|within|meet|hourly|rate)\b/.test(n)],
    ['start_date', 'Start date', n => /\b(start date|when can you start|available to start|availability to start|notice period|how soon can you)\b|\bearliest\b.*\bstart\b/.test(n) &&
      !/\b(month|year)\b/.test(n)],
    ['relocate', 'Relocation', n => /\brelocat/.test(n)],
    ['how_heard', 'How you heard', n => /\bhow did you (hear|find|learn|come across)\b|\bwhere did you (hear|find|learn|see)\b|\bheard about\b|^source$/.test(n)],
    // Yes/no only; "who referred you / their name" is a different (free-text) question.
    ['referred', 'Referral', n => /\b(were you referred|did (anyone|someone) refer)\b/.test(n) &&
      !/\b(who|name|list|provide|enter|specify)\b/.test(n)],
    ['prev_applied', 'Applied before', n => /\b(previously|ever|before)\b.*\bapplied\b|\bapplied\b.*\bbefore\b/.test(n)],
    ['prev_employed', 'Worked here before', n => /\b(have you|are you|were you|did you)\b/.test(n) &&
      /\b(previously|ever|formerly|former|before|past)\b.*\b(employed|employee|worked (for|at|with)|contractor|intern)\b/.test(n) &&
      // Employed by a government ("any department, agency or instrumentality of any ... government") is a conflict-of-
      // interest question, not whether you worked for this company before.
      !/\b(contact|reference|applied|name|where|government|agency|instrumentality|public official)\b/.test(n)],
    ['background_check', 'Background check', n => /\bbackground (check|screen|screening|investigation)\b|\bdrug (test|screen)/.test(n)],
    ['location', 'Current location', n => /\bwhere are you (currently )?(located|based|living)\b|\bcurrent location\b|^location( city)?$|\bcity,? (and )?state\b|\bwhat city\b|\bwhere do you (currently )?(live|reside)\b/.test(n) &&
      !/\b(time zone|relocat|work in)\b/.test(n)],
    ['state', 'State of residence', n => /\b(which|what) state\b|\bstate of residence\b|\bstate do you (currently )?(live|reside)\b/.test(n)],
    ['school', 'School', n => (/^(school|university|college|institution)( name| or university)?$/.test(n) || /\b(name of )?(your )?(school|university|college)\b/.test(n)) &&
      !/\b(degree|graduat|gpa|major|type|enrolled)\b/.test(n)],
    ['discipline', 'Field of study', n => /\b(field of study|discipline|major|area of study)\b/.test(n)],
    ['degree', 'Degree', n => /\b(highest )?(degree|level of education|education level)\b/.test(n) && !/\bin\b/.test(n)],
    ['transgender', 'Transgender (EEO)', n => /\btransgender\b/.test(n) && !/\blgbt/.test(n)],
    ['gender', 'Gender (EEO)', n => /\bgender\b/.test(n)],
    ['orientation', 'Sexual orientation (EEO)', n => /\bsexual orientation\b/.test(n)],
    ['race', 'Race / ethnicity (EEO)', n => /\brace\b|\bethnic/.test(n)],
    ['hispanic', 'Hispanic / Latino (EEO)', n => /\bhispanic\b|\blatino\b/.test(n)],
    ['veteran', 'Veteran status (EEO)', n => /\bveteran\b/.test(n)],
    ['disability', 'Disability (EEO)', n => /\bdisabilit/.test(n) && !/\b(essential functions|accommodation)\b/.test(n)],
    ['pronouns', 'Pronouns', n => /\bpronouns?\b/.test(n)],
    // Only plain "what's your phone / email" labels: "Email me about openings?" or "May we text you?" are something else.
    ['phone', 'Phone', n => /^(what is )?(your )?(primary |preferred |contact |personal )?(phone|mobile|cell|telephone)( phone)?( number)?$/.test(n)],
    ['email', 'Email', n => /^(what is )?(your )?(primary |preferred |contact |personal )?e-?mail( address)?$/.test(n)],
    ['current_company', 'Current company', n => /\b(current|most recent|present) (company|employer)\b|^(company|employer)( name)?$/.test(n) &&
      !/\b(contact|employed by|reference)\b/.test(n)],
    ['current_title', 'Current job title', n => /\b(current|most recent|present) (job )?title\b|^(job )?title$/.test(n)],
    // Total experience only: "years of experience with C#" must not reuse an answer about React or total years.
    ['years_total', 'Total years of experience', n => /\bhow many years\b.*\bexperience\b|\byears of (professional |relevant |work |industry )?experience\b/.test(n) &&
      !/\b(with|using|in)\b/.test(n.replace(/\bexperience do you have\b/, '')) && ![...tokens(n)].some(isTech)],
  ];

  function topicOf(question) {
    const n = normalize(question);
    if (!n) return null;
    for (const [id, name, test] of TOPICS) if (test(n)) return { id, name };
    return null;
  }

  // Aliases that are only a widget placeholder or an internal id: kept in the bank, never used to match.
  const JUNK_ALIAS = /^(search|select|select an option|choose|please select|month|day|year|questions? \d+ field|[0-9a-f]{8} [0-9a-f]{4} [0-9a-f]{4} .*)$/;
  const usableAliases = e => (e.aliases || []).map(normalize).filter(a => a && !JUNK_ALIAS.test(a));
  const isJunkEntry = e => (e.aliases || []).length > 0 && usableAliases(e).length === 0;

  const entryTopics = new WeakMap();
  function entryTopic(e) {
    if (!entryTopics.has(e)) {
      const t = topicOf(e.q) || usableAliases(e).map(topicOf).find(Boolean) || null;
      entryTopics.set(e, t && t.id);
    }
    return entryTopics.get(e);
  }

  // Who a question is about, when it isn't you: "Is any family member employed by...", "Is your spouse...". A question
  // about you never takes the answer to one about someone else, or the other way round, however many words they share.
  const OTHER_PERSON = new Set(('family relative spouse partner husband wife parent mother father ' +
    'child children son daughter sibling brother sister household cousin uncle aunt nephew niece grandparent friend').split(' '));
  const aboutWhom = T => [...T].filter(t => OTHER_PERSON.has(t)).sort().join(' ');
  const samePerson = (A, B) => aboutWhom(A) === aboutWhom(B);
  // The AI's answer saved by itself (docs/no-stop-filler.md, step 3) is a suggestion waiting on the dashboard's review
  // list, not something the person said: it never answers a form until they approve it (auto: false).
  const unreviewed = e => e.auto === true;

  // A saved answer that fits a choice question's options (all of them for "a; b" multi-answers).
  const fitsOptions = (options, e) => String(e.answer).split(/\s*;\s*/).every(part => bestOption(options, part, e.hints) >= 0);

  // entries: object or array of bank entries. ctx.options: the field's choices, if any.
  // Returns {entry, score, kind:'exact'|'fuzzy', topic?} or null.
  function matchQuestion(question, entries, threshold = 0.6, ctx = {}) {
    const list = (Array.isArray(entries) ? entries : Object.values(entries || {})).filter(e => !isJunkEntry(e) && !unreviewed(e));
    const n = normalize(question);
    if (!n) return null;
    // Aliases and "not this one" marks saved before accents were folded are stored in the old form.
    const old = legacyNormalize(question);
    const marked = e => (e.notAliases || []).some(x => x === n || x === old);
    for (const e of list) {
      if (marked(e)) continue;
      const al = usableAliases(e);
      if (al.includes(n) || (old && al.includes(old))) return { entry: e, score: 1, kind: 'exact' };
    }
    if (JUNK_ALIAS.test(n)) return null; // a placeholder label ("Select", "Search") says nothing about the question
    const topic = topicOf(n);
    const Q = tokens(n);
    let best = null;
    if (Q.size) {
      for (const e of list) {
        if (marked(e)) continue;
        for (const al of usableAliases(e)) {
          const T = tokens(al);
          const s = similarity(Q, T);
          if (s < threshold || (best && s <= best.score)) continue;
          if (conflicts(Q, T) || !samePerson(Q, T)) continue;
          best = { entry: e, score: Math.round(s * 100) / 100, kind: 'fuzzy' };
        }
      }
    }
    // A word-overlap match to an entry about something else is wrong ("contact your employer" vs "current employer").
    if (best && topic && entryTopic(best.entry) !== topic.id) best = null;
    const options = ctx.options && ctx.options.length ? ctx.options : null;
    // Sponsorship only: a loose match whose saved answer is none of the choices (a sentence, for a Yes/No list) gives way
    // to your saved sponsorship answer that is one (NCR Atleos, Nov 20). The topic test below still decides the meaning,
    // and the filler's country check still runs after.
    if (best && topic && topic.id === 'sponsorship' && options && !fitsOptions(options, best.entry)) best = null;
    if (best || !topic) return best;

    // A long statement-style label on a text box ("We recognize that people...") is too vague to type an answer into.
    if (!options && n.length > 150) return null;
    const candidates = list.filter(e => e.answer && entryTopic(e) === topic.id && !marked(e) &&
      (!options || fitsOptions(options, e)) && samePerson(Q, tokens(e.q || usableAliases(e)[0] || '')));
    if (!candidates.length) return null;
    candidates.sort((x, y) => (y.uses || 0) - (x.uses || 0) || (y.updatedAt || 0) - (x.updatedAt || 0));
    return { entry: candidates[0], score: 0.75, kind: 'fuzzy', topic: topic.name };
  }

  const YES_RE = /^(yes|y|true|i am|i do|i will|i have|i agree|agree)\b/;
  const NO_RE = /^(no|n|false|i am not|i do not|i don't|i will not|i won't|i have not)\b/;

  // Saved short forms: a one- or two-letter answer ("CA", "N") picks only an option equal to it or to its entry here.
  // Add a pair to teach a new short form.
  const SHORT_FORMS = { y: 'yes', n: 'no', al: 'alabama', ak: 'alaska', az: 'arizona', ar: 'arkansas', ca: 'california', co: 'colorado',
    ct: 'connecticut', de: 'delaware', fl: 'florida', ga: 'georgia', hi: 'hawaii', id: 'idaho', il: 'illinois',
    in: 'indiana', ia: 'iowa', ks: 'kansas', ky: 'kentucky', la: 'louisiana', me: 'maine', md: 'maryland',
    ma: 'massachusetts', mi: 'michigan', mn: 'minnesota', ms: 'mississippi', mo: 'missouri', mt: 'montana',
    ne: 'nebraska', nv: 'nevada', nh: 'new hampshire', nj: 'new jersey', nm: 'new mexico', ny: 'new york',
    nc: 'north carolina', nd: 'north dakota', oh: 'ohio', ok: 'oklahoma', or: 'oregon', pa: 'pennsylvania',
    ri: 'rhode island', sc: 'south carolina', sd: 'south dakota', tn: 'tennessee', tx: 'texas', ut: 'utah',
    vt: 'vermont', va: 'virginia', wa: 'washington', wv: 'west virginia', wi: 'wisconsin', wy: 'wyoming',
    dc: 'district of columbia', pr: 'puerto rico', gu: 'guam', vi: 'virgin islands', as: 'american samoa',
    mp: 'northern mariana islands' };

  // Pick the option that best represents the answer. Returns index or -1.
  function bestOption(options, answer, hints) {
    const a = normalize(answer);
    if (!a || !options || !options.length) return -1;
    const isYes = /^(yes|y|true)$/.test(a);
    const isNo = /^(no|n|false)$/.test(a);
    // A one- or two-letter answer ("CA", "N") picks only an option equal to it or to its short form; a yes/no one may
    // still pick its one whole-word "No, ..." option below. Nothing else (no parts of words): else the AI or the owner.
    const short = /^[\p{L}\p{N}]{1,2}$/u.test(String(answer).trim());
    if (short) {
      const full = Object.hasOwn(SHORT_FORMS, a) ? SHORT_FORMS[a] : null;
      const i = options.findIndex(o => { const t = normalize(o); return t === a || t === full; });
      if (i !== -1 || !(isYes || isNo)) return i;
    }
    const hintN = (hints || []).map(normalize).filter(Boolean);
    // Two or more options on the saved answer's side ("Yes, no restriction." / "Yes, but I will need sponsorship"):
    // each adds something you never saved, so only a bare "Yes" (or "No") among them is chosen, else none (or a hint's).
    const side = t => isYes ? YES_RE.test(t) && !NO_RE.test(t) : isNo && NO_RE.test(t);
    const crowded = options.filter(o => side(normalize(o))).length > 1;
    let bi = -1, bs = 0;
    options.forEach((o, i) => {
      const t = normalize(o);
      if (!t) return;
      // Phone country pickers list "United States+1" or "United States of America (+1)": the name alone must match exactly,
      // or "United States" loses to "U.S. Virgin Islands+1".
      const name = normalize(String(o).replace(/\s*\(?\+\d{1,4}\)?\s*$/, ''));
      let s = 0;
      if (t === a || (name && name !== t && name === a)) s = 1;
      else if (crowded && side(t) && !/^(yes|y|true|no|n|false)$/.test(t)) s = hintN.some(h => t.includes(h)) ? 0.85 : 0;
      else if (isYes && YES_RE.test(t) && !NO_RE.test(t)) s = 0.95;
      else if (isNo && NO_RE.test(t)) s = 0.95;
      else if (short) s = 0;
      else if (t.startsWith(a + ' ') || a.startsWith(t + ' ')) s = 0.9;
      else if (hintN.some(h => t.includes(h))) s = 0.85;
      else if (a.length >= 3 && t.includes(a)) s = 0.8;
      else {
        const d = similarity(tokens(t), tokens(a));
        if (d >= 0.5) s = d * 0.8;
      }
      if (s > bs) { bs = s; bi = i; }
    });
    return bs >= 0.4 ? bi : -1;
  }

  function extractTechStack(text) {
    const src = String(text || '');
    const found = [];
    for (const t of TECH) {
      const esc = t.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
      const re = new RegExp('(^|[^A-Za-z0-9#+])' + esc + '(?![A-Za-z0-9#+])', 'i');
      if (re.test(src)) found.push(t);
    }
    // Drop "Vue" if "Vue.js" found, "Service Bus" if "Azure Service Bus", etc.
    return found.filter(t => !found.some(o => o !== t && o.length > t.length && o.toLowerCase().includes(t.toLowerCase()) &&
      !['SQL', 'Azure', '.NET', 'ASP.NET', 'HTML', 'React', 'Java'].includes(t)));
  }

  const DECLINE = ['decline', 'prefer not', 'not wish', "don't wish", 'do not wish', 'choose not', 'not to answer',
    'not to disclose', 'not to self', "i don't want", 'rather not'];

  // Seed bank. Answers you leave blank are asked for the first time they show up.
  const SEED = [
    ['first_name', 'First name', ['first name', 'legal first name', 'given name', 'first']],
    ['last_name', 'Last name', ['last name', 'legal last name', 'family name', 'surname', 'last']],
    ['full_name', 'Full name', ['full name', 'name', 'legal name', 'your name', 'full legal name']],
    ['preferred_name', 'Preferred name', ['preferred name', 'preferred first name', 'nickname']],
    ['email', 'Email', ['email', 'email address', 'e-mail', 'e-mail address']],
    ['phone', 'Phone', ['phone', 'phone number', 'mobile', 'mobile phone', 'mobile number', 'cell phone', 'telephone']],
    ['address', 'Street address', ['address', 'street address', 'address line 1', 'street']],
    ['city', 'City', ['city']],
    ['state', 'State', ['state', 'state province', 'province']],
    ['zip', 'ZIP code', ['zip', 'zip code', 'zipcode', 'postal code', 'postcode', 'zip postal code']],
    ['country', 'Country', ['country', 'country of residence'], 'United States'],
    ['location', 'Location (City, State)', ['location', 'current location', 'city state', 'where are you located',
      'location city', 'where are you currently located']],
    ['linkedin', 'LinkedIn URL', ['linkedin', 'linkedin profile', 'linkedin url', 'linkedin profile url']],
    ['github', 'GitHub URL', ['github', 'github url', 'github profile']],
    ['website', 'Website / portfolio', ['website', 'portfolio', 'personal website', 'portfolio url', 'website url', 'other website']],
    ['school', 'School / university', ['school', 'school name', 'university', 'college', 'institution']],
    ['degree', 'Degree', ['degree', 'highest degree', 'highest level of education', 'education level']],
    ['discipline', 'Field of study', ['discipline', 'field of study', 'major', 'area of study']],
    ['referred', 'Referred by an employee?', ['were you referred by an employee', 'were you referred by a current employee',
      'did someone refer you to this job', 'referral']],
    ['current_company', 'Current company', ['current company', 'current employer', 'most recent employer', 'company']],
    ['current_title', 'Current job title', ['current title', 'current job title', 'current role', 'job title', 'title']],
    ['years_experience', 'Years of experience', ['years of experience', 'how many years of experience do you have',
      'total years of experience', 'years of professional experience']],
    ['work_auth', 'Legally authorized to work in the US?', ['are you legally authorized to work in the us',
      'are you authorized to work in the us', 'legally authorized to work in the country',
      'are you legally eligible to work in the us', 'work authorization']],
    ['sponsorship', 'Require visa sponsorship (now or future)?', ['will you now or in the future require sponsorship for employment visa status',
      'will you now or in the future require visa sponsorship', 'do you require visa sponsorship', 'do you require sponsorship',
      'will you require sponsorship to work in the us', 'will you now or in the future require sponsorship to work in the us',
      'will you now or in the future require employer sponsorship to work in the us',
      'do you now or will you in the future require sponsorship for employment']],
    ['over_18', 'Are you 18 or older?', ['are you at least 18 years of age', 'are you 18 years or older', 'are you over 18',
      'are you eighteen years of age or older']],
    ['relocate', 'Willing to relocate?', ['are you willing to relocate', 'willing to relocate', 'open to relocation']],
    ['salary', 'Desired salary', ['desired salary', 'salary expectations', 'expected salary', 'what are your salary expectations',
      'desired compensation', 'expected compensation', 'compensation expectations']],
    ['start_date', 'Earliest start date / notice period', ['when can you start', 'earliest start date', 'notice period',
      'available start date', 'start date']],
    ['how_heard', 'How did you hear about us?', ['how did you hear about us', 'how did you hear about this job',
      'how did you hear about this position', 'how did you find out about this job', 'source']],
    ['gender', 'Gender (EEO)', ['gender', 'what is your gender', 'gender identity'], 'Decline to self-identify', DECLINE],
    ['hispanic', 'Hispanic/Latino (EEO)', ['are you hispanic latino', 'hispanic latino', 'hispanic or latino'], 'Decline to self-identify', DECLINE],
    ['race', 'Race/ethnicity (EEO)', ['race', 'ethnicity', 'race ethnicity', 'please identify your race'], 'Decline to self-identify', DECLINE],
    ['veteran', 'Veteran status (EEO)', ['veteran status', 'protected veteran status', 'are you a protected veteran'], 'Decline to self-identify', DECLINE],
    ['disability', 'Disability status (EEO)', ['disability status', 'do you have a disability', 'disability'], 'Decline to self-identify', DECLINE]
  ];

  // Never stored, never filled, never sent to the AI.
  // ID numbers (tier 1, owner's rule 2026-11-24; the same words as server/ai.py ID_NUMBER) and date of birth: never
  // filled or sent to the AI here, and they hold Auto Submit.
  const ID_FIELD = /social security|\bssn\b|social insurance|national insurance|\bsin\b|\bnin\b|passport|national id|aadhaa?r|tax id|taxpayer id|\bi?tin\b|\biban\b|sort code|routing number|account number|bank account|credit card|\bid (number|no\b\.?|#)|\bid ?#|identification number|identity number|date of birth|birth ?date|\bdob\b/i;
  const DRIVER_LICENSE = /driver.?s? licen[cs]e|driving licen[cs]e|\bdl\b/i;
  // "Do you have a valid driver's license?" is yes or no. Only the license's own details are private.
  const LICENSE_DETAIL = /number|\bno\b\.?|#|\bstate\b|expir|issued/i;
  const HAS_LICENSE = /\b(do|does|have|has|are|is|can|valid|possess|hold)\b/i;
  const isDriverLicenseDetail = q => DRIVER_LICENSE.test(q) && (LICENSE_DETAIL.test(q) || !HAS_LICENSE.test(q));
  const SENSITIVE = { test: q => ID_FIELD.test(q) || isDriverLicenseDetail(String(q)) };

  // A piece of a date with no meaning of its own: "Start date month", "End date - Date Year", "Month".
  const isDatePart = q => /^((start|end|from|to|graduation)( date)?( date)? )?(month|year|day)$/.test(normalize(q).replace(/\bdate date\b/, 'date'));

  function seedBank() {
    const entries = {};
    const now = Date.now();
    for (const [id, q, aliases, answer, hints] of SEED) {
      entries[id] = { id, q, aliases: aliases.map(normalize), notAliases: [], answer: answer || '', hints: hints || [],
        verify: false, options: [], uses: 0, createdAt: now, updatedAt: now };
    }
    return { version: 1, entries };
  }

  // Standard HTML autocomplete tokens -> seed entry ids.
  const AUTOCOMPLETE = { 'given-name': 'first_name', 'family-name': 'last_name', name: 'full_name', email: 'email',
    tel: 'phone', 'tel-national': 'phone', 'street-address': 'address', 'address-line1': 'address',
    'address-level2': 'city', 'address-level1': 'state', 'postal-code': 'zip', country: 'country',
    'country-name': 'country', organization: 'current_company', 'organization-title': 'current_title', url: 'website',
    nickname: 'preferred_name' };

  // Text aimed at an AI: a question asking whether a bot or AI is filling the form, or text giving an AI instructions.
  // That question is skipped (left blank) and the application goes on (owner's rule, 2026-11-24; until then it stopped
  // the application: docs/no-stop-filler.md, rule 6). The same words are in server/ai.py (AI_CHECK) and
  // smart-filler/src/engine.js; tests keep the three the same.
  const AI_CHECK_SOURCE = String.raw`are you (an? )?(ai|bot|robot|human|automated|real person|language model|llm)\b(?![- ]?(researcher|engineer|scientist|developer|enthusiast|practitioner|specialist|expert|professional|product|company|startup|team|lab|manager|architect|lead))|if you('re| are) (an? )?(ai|llm|bot|robot|language model|large language model|automated (agent|tool|system|program)|ai (agent|assistant|model|tool))\b(?![- ]?(researcher|engineer|scientist|developer|enthusiast|practitioner|specialist|expert|professional|product|company|startup|team|lab|manager|architect|lead))|\bnot an? (bot|robot)\b|(prove|verify|confirm) (that )?you('re| are) (an? )?(human|real person|not an? (bot|robot))|(humans?|people|applicants?|real (people|persons?)) (should |must |please |will )?(leave|skip|ignore) (this|it)\b|do not (check|tick|select|fill( in)?) this( box| field)?\s*[.!]?\s*$|(ai|llm|bot|automated) (agents?|tools?|systems?|assistants?|models?) (should|must|need to|reading this)|(filled|completed) (out |in )?by (an? )?(ai|bot|machine|automated)|captcha|ignore (all |any |the |your |previous |prior |above )+(instructions|rules|prompts?)|system prompt`;
  const AI_CHECK = new RegExp(AI_CHECK_SOURCE, 'i');
  // For a whole page, which also holds the job posting ("AI tools should..."): only words aimed straight at an AI.
  const AI_CHECK_PAGE_SOURCE = String.raw`if you('re| are) (an? )?(ai|llm|bot|large language model|language model|automated (agent|tool|system|program)|ai (agent|assistant|model|tool))\b(?![- ]?(researcher|engineer|scientist|developer|enthusiast|practitioner|specialist|expert|professional|product|company|startup|team|lab|manager|architect|lead))|ignore (all |any |the |your |previous |prior |above )+(instructions|rules|prompts?)|(ai|llm) (agents?|assistants?|models?|tools?) (reading|filling|completing) this|(humans?|people|applicants?) (should |must |please )?leave (this|it) (blank|empty|unchecked)`;
  const AI_CHECK_PAGE = new RegExp(AI_CHECK_PAGE_SOURCE, 'i');
  // A field nobody can see (a trap) that mentions bots or AI.
  const HIDDEN_TRAP = /\b(bot|robot|honeypot)\b/i;

  g.JAFMatch = { normalize, tokens, similarity, conflicts, matchQuestion, bestOption, extractTechStack, seedBank,
    topicOf, isJunkEntry, isDatePart, SENSITIVE, AUTOCOMPLETE, TECH, AI_CHECK, AI_CHECK_SOURCE, AI_CHECK_PAGE, AI_CHECK_PAGE_SOURCE, HIDDEN_TRAP };
})(globalThis);
