export const HEADERS = { 'user-agent': 'auto-apply/0.1 (personal job search tool)' };

export class HttpError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export class RateLimitError extends Error {
  constructor(url) {
    super(`Rate limited (HTTP 429) by ${new URL(url).hostname}`);
  }
}

export async function fetchJson(url, fetchImpl = fetch) {
  const res = await fetchImpl(url, { headers: HEADERS, signal: AbortSignal.timeout(30_000) });
  if (res.status === 429) throw new RateLimitError(url);
  if (!res.ok) throw new HttpError(`HTTP ${res.status} from ${new URL(url).hostname}`, res.status);
  return res.json();
}
