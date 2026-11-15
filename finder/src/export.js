import { createHash } from 'node:crypto';
import { platformName } from './boards.js';
import { uidOf } from './shared/scoped.js';

const parse = (json, fallback) => (json ? JSON.parse(json) : fallback);

// The job record in the agreed shape. salary, employmentType and techStack are empty until something fills them (Stage 3).
// jobId is a sha1 of platform + board + posting id: it stays the same whichever URL form a job was found through.
// The jobs in this person's list, with their own status.
export function exportRecords(db) {
  const rows = db
    .prepare(
      `SELECT j.*, u.status, u.manual_only, d.description, d.tech_stack, d.salary, d.employment_type FROM user_jobs u JOIN jobs j ON j.url = u.url
       LEFT JOIN job_details d ON d.url = j.url WHERE u.user_id = ? ORDER BY j.first_seen, j.rowid`,
    )
    .all(uidOf(db));
  return rows.map((r) => {
    const platform = platformName(r.ats);
    return {
      jobId: createHash('sha1').update(`${platform}|${r.board}|${r.posting_id}`).digest('hex'),
      platform,
      company: r.company ?? r.board,
      title: r.title,
      location: r.location,
      workplace: r.workplace,
      postingUrl: r.url,
      applyUrl: r.apply_url,
      jdText: r.description ?? null,
      techStack: parse(r.tech_stack, []),
      salary: parse(r.salary, null),
      employmentType: r.employment_type ?? null,
      postedAt: r.posted_at,
      firstSeenAt: r.first_seen,
      lastSeenAt: r.last_seen,
      isOpen: r.closed_at == null,
      manualOnly: Boolean(r.manual_only),
      status: r.status,
    };
  });
}

export const toJsonl = (records) => records.map((record) => JSON.stringify(record)).join('\n') + (records.length ? '\n' : '');
