// Classifies a job's location string as 'us', 'global' (remote anywhere), 'non_us' or 'unknown'.
// Pattern-based, so it errs toward 'unknown' rather than guessing; nothing is deleted on that basis.
const STATE_CODES = 'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC'.split(' ');
// Codes like IN, OR and ME are also words, so a state code only counts after a comma ("Austin, TX").
const US_STATE_CODE = new RegExp(`,\\s*(${STATE_CODES.join('|')})\\b`);

const words = (list) => new RegExp(`\\b(${list.join('|')})\\b`);
const US_PLACES = words([
  'alabama', 'alaska', 'arizona', 'arkansas', 'california', 'colorado', 'connecticut', 'delaware', 'florida', 'hawaii', 'idaho', 'illinois', 'indiana',
  'iowa', 'kansas', 'kentucky', 'louisiana', 'maine', 'maryland', 'massachusetts', 'michigan', 'minnesota', 'mississippi', 'missouri', 'montana',
  'nebraska', 'nevada', 'new hampshire', 'new jersey', 'new_mexico', 'new york', 'north carolina', 'north dakota', 'ohio', 'oklahoma', 'oregon',
  'pennsylvania', 'rhode island', 'south carolina', 'south dakota', 'tennessee', 'texas', 'utah', 'vermont', 'virginia', 'west virginia', 'wisconsin',
  'wyoming', 'san francisco', 'nyc', 'seattle', 'austin', 'boston', 'chicago', 'los angeles', 'denver', 'atlanta', 'dallas', 'houston', 'miami',
  'san diego', 'san jose', 'palo alto', 'mountain view', 'sunnyvale', 'menlo park', 'redwood city', 'portland', 'philadelphia', 'phoenix', 'minneapolis',
  'salt lake city', 'raleigh', 'charlotte', 'nashville', 'pittsburgh', 'detroit', 'washington dc', 'bay area', 'silicon valley', 'brooklyn',
]);
const NON_US = words([
  'germany', 'france', 'spain', 'portugal', 'italy', 'netherlands', 'belgium', 'sweden', 'norway', 'denmark', 'finland', 'poland', 'estonia', 'latvia',
  'lithuania', 'ukraine', 'romania', 'bulgaria', 'greece', 'turkey', 'turkiye', 'israel', 'uk', 'united kingdom', 'england', 'scotland', 'wales',
  'ireland', 'canada', 'mexico', 'brazil', 'argentina', 'colombia', 'chile', 'peru', 'india', 'pakistan', 'bangladesh', 'singapore', 'japan', 'korea',
  'china', 'hong kong', 'taiwan', 'australia', 'new zealand', 'uae', 'united arab emirates', 'saudi arabia', 'egypt', 'nigeria', 'kenya', 'south africa',
  'philippines', 'vietnam', 'indonesia', 'thailand', 'malaysia', 'czechia', 'czech republic', 'austria', 'switzerland', 'hungary', 'serbia', 'croatia',
  'slovenia', 'slovakia', 'cyprus', 'malta', 'luxembourg', 'iceland', 'kazakhstan', 'europe', 'european', 'emea', 'apac', 'latam',
  'asia', 'berlin', 'london', 'paris', 'madrid', 'barcelona', 'lisbon', 'amsterdam', 'dublin', 'stockholm', 'helsinki', 'warsaw', 'tallinn', 'riga',
  'vilnius', 'kyiv', 'prague', 'vienna', 'zurich', 'munich', 'tel aviv', 'toronto', 'vancouver', 'montreal', 'ontario', 'bangalore', 'bengaluru',
  'mumbai', 'delhi', 'hyderabad', 'sydney', 'melbourne', 'tokyo', 'seoul', 'dubai', 'athens', 'istanbul', 'nur-sultan', 'astana', 'lagos', 'nairobi',
  'cape town', 'sao paulo', 'mexico city', 'buenos aires', 'bogota', 'manchester', 'edinburgh', 'copenhagen', 'oslo', 'brussels', 'milan', 'rome',
]);
const GLOBAL = words(['worldwide', 'global', 'globally', 'anywhere', 'international']);
// Remote roles open to "the Americas" accept US residents, so they count as US.
const AMERICAS = words(['north america', 'americas', 'amer']);

function classifySegment(segment) {
  // "New Mexico" is a US state, but the word "mexico" alone is the country.
  const lower = segment.toLowerCase().replace(/new mexico/g, 'new_mexico');
  if (/\b(united states|usa|u\.s\.a?)\b/.test(lower) || /\bUS\b/.test(segment) || AMERICAS.test(lower)) return 'us';
  if (NON_US.test(lower)) return 'non_us';
  if (US_STATE_CODE.test(segment) || US_PLACES.test(lower)) return 'us';
  if (GLOBAL.test(lower)) return 'global';
  return 'unknown';
}

// A job listed in several places counts as US if any of them is, so "London or New York" is eligible.
export function classifyLocation(location, { country } = {}) {
  const segments = String(location ?? '').split(/[;|]|\s+or\s+|\s+\/\s+/i).map((s) => s.trim()).filter(Boolean);
  if (country === 'US') segments.push('United States');
  const classes = segments.map(classifySegment);
  for (const region of ['us', 'global', 'non_us']) if (classes.includes(region)) return region;
  return country && country !== 'US' ? 'non_us' : 'unknown';
}
