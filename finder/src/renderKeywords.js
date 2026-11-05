const EXTRA_LABELS = {
  years: 'Years of experience',
  education: 'Education',
  certifications: 'Certifications / licenses',
  clearance: 'Clearance',
  citizenship: 'Citizenship / work authorization',
  workModel: 'Remote / on-site / relocation',
  salary: 'Salary',
  schedule: 'Schedule / contract type',
};

// The first section is exactly the prompt's one-line output, so it can be copied as is.
export function renderKeywordsTxt({ job, keywords, extras, coverage, resumeNote }) {
  const lines = [
    `${job.title} — ${job.company}`,
    `URL: ${job.url ?? 'n/a (pasted text)'}`,
    `Location: ${job.location ?? 'n/a'}`,
    `Extracted: ${job.createdAt} with ${job.provider}${job.model ? ` (${job.model})` : ''}`,
    '',
    `== SKILLS KEYWORDS (${keywords.length}) ==`,
    keywords.join(', '),
    '',
    '== REQUIREMENTS & DETAILS (pattern-matched from the posting, for reference) ==',
  ];
  for (const [category, label] of Object.entries(EXTRA_LABELS)) {
    const hits = extras[category] ?? [];
    lines.push(`${label}:`, ...(hits.length ? hits.map((h) => `  - ${h}`) : ['  (none found)']));
  }
  lines.push('', '== KEYWORD COVERAGE vs MASTER RÉSUMÉ (informational; never blocks an application) ==');
  if (coverage) {
    lines.push(
      `Covered (${coverage.covered.length}): ${coverage.covered.join(', ') || '(none)'}`,
      `Gaps (${coverage.gaps.length}): ${coverage.gaps.join(', ') || '(none)'}`,
    );
  } else {
    lines.push(resumeNote);
  }
  return `${lines.join('\n')}\n`;
}
