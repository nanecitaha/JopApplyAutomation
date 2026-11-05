function normalize(s) {
  return ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
}

// `aliases` match as whole words inside the company name ("Apple" does not match "Pineapple Labs").
// `exact` is for common words ("Ring", "Nest") that only count when they are the entire company name.
export function matchBigTech(company, list) {
  if (!company) return null;
  const name = normalize(company);
  for (const entry of list) {
    const alias = entry.aliases.find((a) => name.includes(normalize(a))) ?? entry.exact?.find((a) => name === normalize(a));
    if (alias) return { company: entry.name, alias };
  }
  return null;
}
