"""Which location goes on the tailored resume.

A job you can do in person (hybrid or on-site) gets its own city, so the resume looks local. A job that is only remote
keeps your home location. When a job offers both, in-person wins: "Virginia - Remote, Maryland - Hybrid" uses Maryland.
Only the site's own work-mode label and location text are used; nothing is guessed from the description.
"""
import re

STATES = {
    'alabama': 'AL', 'alaska': 'AK', 'arizona': 'AZ', 'arkansas': 'AR', 'california': 'CA', 'colorado': 'CO',
    'connecticut': 'CT', 'delaware': 'DE', 'district of columbia': 'DC', 'florida': 'FL', 'georgia': 'GA', 'hawaii': 'HI',
    'idaho': 'ID', 'illinois': 'IL', 'indiana': 'IN', 'iowa': 'IA', 'kansas': 'KS', 'kentucky': 'KY', 'louisiana': 'LA',
    'maine': 'ME', 'maryland': 'MD', 'massachusetts': 'MA', 'michigan': 'MI', 'minnesota': 'MN', 'mississippi': 'MS',
    'missouri': 'MO', 'montana': 'MT', 'nebraska': 'NE', 'nevada': 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ',
    'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', 'ohio': 'OH', 'oklahoma': 'OK',
    'oregon': 'OR', 'pennsylvania': 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD',
    'tennessee': 'TN', 'texas': 'TX', 'utah': 'UT', 'vermont': 'VT', 'virginia': 'VA', 'washington': 'WA',
    'west virginia': 'WV', 'wisconsin': 'WI', 'wyoming': 'WY', 'puerto rico': 'PR',
}
CODES = set(STATES.values())

# Big tech hubs that job sites often list without a state.
CITIES = {
    'new york': 'NY', 'new york city': 'NY', 'nyc': 'NY', 'brooklyn': 'NY', 'manhattan': 'NY', 'san francisco': 'CA',
    'los angeles': 'CA', 'la': 'CA', 'san jose': 'CA', 'san diego': 'CA', 'palo alto': 'CA', 'mountain view': 'CA',
    'sunnyvale': 'CA', 'santa clara': 'CA', 'menlo park': 'CA', 'redwood city': 'CA', 'san mateo': 'CA', 'irvine': 'CA',
    'oakland': 'CA', 'seattle': 'WA', 'bellevue': 'WA', 'redmond': 'WA', 'chicago': 'IL', 'boston': 'MA',
    'cambridge': 'MA', 'austin': 'TX', 'dallas': 'TX', 'houston': 'TX', 'atlanta': 'GA', 'denver': 'CO', 'boulder': 'CO',
    'philadelphia': 'PA', 'pittsburgh': 'PA', 'washington': 'DC', 'washington dc': 'DC', 'washington d.c': 'DC',
    'miami': 'FL', 'phoenix': 'AZ', 'salt lake city': 'UT', 'minneapolis': 'MN', 'detroit': 'MI', 'portland': 'OR',
    'raleigh': 'NC', 'charlotte': 'NC', 'nashville': 'TN', 'baltimore': 'MD', 'arlington': 'VA', 'reston': 'VA',
}

# Words that make an answer a statement about where you live.
RESIDENCE = re.compile(r"\b(residents?|residen(ce|cy)|reside|live in|living in|based in|located in|home state)\b", re.I)


def residency_conflict(answer, location):
    """The place an answer says you live in when it isn't this application's state, else None.

    "I am a California resident" conflicts with "Renton, WA": the form says the applicant is in Washington. Any answer
    about where you live that names another state or a known city elsewhere counts, negated or not ("not a California
    resident" is also left for you): it's a statement the person makes, so only a plain match is let through."""
    text = str(answer or '')
    code = (location or '').rsplit(',', 1)[-1].strip().upper()
    if code not in CODES or not RESIDENCE.search(text):
        return None
    low = text.lower()
    for name, other in list(STATES.items()) + list(CITIES.items()):
        # A word that names this state ("Washington" for WA, though it is also D.C.'s city) is never a conflict.
        if other == code or STATES.get(name) == code or (name.startswith('washington') and code == 'DC'):
            continue
        if re.search(r'(?<![a-z])' + re.escape(name) + r'(?![a-z])', low):
            return name.title()
    return None


IN_PERSON = re.compile(r'\b(hybrid|on-?site|in[- ]office|in[- ]person)\b', re.I)
REMOTE = re.compile(r'\b(remote|anywhere|virtual|distributed|telework|work from home|wfh)\b', re.I)
COUNTRY = re.compile(r'^(united states( of america)?|usa?|u\.s\.a?\.?|us)$', re.I)


def _segments(location):
    """One entry per place. Places are split on ";" or "|", and lists like "Virginia - Remote, Maryland - Hybrid"
    (each place tagged with its own mode) are split on the commas between tagged places."""
    parts = []
    for chunk in re.split(r'\s*[;|]\s*|\s+or\s+|\s+/\s+', location or ''):
        if re.search(r'-\s*(remote|hybrid|on-?site)\s*,', chunk, re.I):
            parts += re.split(r'(?<=remote|hybrid|n-site|onsite)\s*,\s*', chunk, flags=re.I)
        else:
            parts.append(chunk)
    return [p.strip() for p in parts if p.strip()]


def _city_state(place):
    """"San Francisco, California, United States" -> "San Francisco, CA". Returns "" unless both a city and a state are
    known, so office names like "Betterment HQ" or "Chicago Office" never end up on a resume."""
    text = re.sub(r'\([^)]*\)', ' ', place)                                    # "(On-site)", "(WYZ, MN, ...)"
    text = re.sub(r'\b(hybrid|on-?site|in[- ]office|in[- ]person|remote)\b\s*[-:]?\s*', ' ', text, flags=re.I)
    text = re.sub(r'^\s*(us|usa)\s+', '', text, flags=re.I)                     # "US VA Herndon"
    m = re.match(r'^\s*([A-Z]{2})\s*[- ]\s*([A-Za-z .\'-]+?)\s*$', text)       # "IL-Bloomington", "WA - Seattle"
    if m and m.group(1) in CODES:
        return f'{m.group(2).strip()}, {m.group(1)}'
    text = re.sub(r'\s+-\s*.*$', '', text)                                     # "Wayzata - Non-Investment", "DC - TS/SCI"
    text = re.sub(r'\b\d{5}(-\d{4})?\b', ' ', text)                            # ZIP codes
    pieces = [p.strip(' .-') for p in text.split(',') if p.strip(' .-')]
    pieces = [re.sub(r'\s+(united states( of america)?|usa?)$', '', p, flags=re.I) for p in pieces]   # "CA United States"
    pieces = [p for p in pieces if not COUNTRY.match(p) and not re.search(r'\d', p)]   # street lines like "135 W 26th Street"
    if len(pieces) == 1:                                                       # "Boston Massachusetts"
        words = pieces[0].split()
        for n in (2, 1):
            if len(words) > n and ' '.join(words[-n:]).lower() in STATES:
                pieces = [' '.join(words[:-n]), ' '.join(words[-n:])]
                break
    is_state = lambda p: p.lower() in STATES or (len(p) == 2 and p.upper() in CODES)
    city, state = None, None
    for i, p in enumerate(pieces):
        # "New York, New York" and "Washington, DC": a state name followed by another state is the city.
        if is_state(p) and (city is not None or len(p) == 2 or not any(is_state(q) for q in pieces[i + 1:])):
            state = state or STATES.get(p.lower(), p.upper())
            if city:
                break
        elif city is None:
            city = p
    if state and not city and len(pieces) == 1 and pieces[0].lower() == 'new york':   # "New York" alone means the city
        city = 'New York'
    city = {'nyc': 'New York', 'new york city': 'New York', 'la': 'Los Angeles'}.get((city or '').lower(), city)
    if city and not state:
        state = CITIES.get(city.lower().rstrip('.'))
        if state == 'DC':
            city = 'Washington'
    if not city or not state or not re.fullmatch(r"[A-Za-z .'-]{2,40}", city) or re.search(r'\b(office|hq|headquarters|location|area|valley|metro|greater)\b', city, re.I):
        return ''
    return f'{city}, {state}'


def form_location(city_state):
    """"Arlington, VA" -> "Arlington, Virginia, United States", the way location pickers on job forms list places."""
    city, _, code = (city_state or '').rpartition(', ')
    name = next((n for n, c in STATES.items() if c == code), None)
    if not city or not name:
        return city_state or ''
    return f"{city}, {name.title().replace(' Of ', ' of ')}, United States"


def job_location(job, home):
    """For one job: where the resume says you are, whether that's the job's city, why, and the same place in form wording."""
    location, reason = resume_location(job['workplace'] if job else 'unknown', job['location'] if job else '', home)
    in_person = reason in ('hybrid job', 'onsite job', 'in-person option listed')
    return {'location': location, 'reason': reason, 'inPerson': in_person, 'formLocation': form_location(location) if in_person else ''}


def resume_location(workplace, location, home):
    """The location for the resume header, and why. `home` is used for remote-only jobs and anything unclear."""
    segments = _segments(location)
    tagged_in_person = [s for s in segments if IN_PERSON.search(s)]
    others = [s for s in segments if not IN_PERSON.search(s)]
    if workplace in ('hybrid', 'onsite'):
        # The site says in-person, so any city listed counts, even next to the word "Remote".
        candidates = tagged_in_person + others
    else:
        # Remote or unknown: only a place the site itself tags as hybrid/on-site counts.
        candidates = tagged_in_person
    if not candidates:
        reason = 'remote job' if workplace == 'remote' else 'no in-person location listed'
        return home, reason
    best = next((text for text in map(_city_state, candidates) if text), None)
    if not best:
        return home, 'location not readable'
    return best, f'{workplace} job' if workplace in ('hybrid', 'onsite') else 'in-person option listed'
