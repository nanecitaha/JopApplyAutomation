// ---- Why an AI call failed (Starr, Nov 18: every failure read "The AI could not be reached") -------------------------
// A failed call keeps a category, a code and whether another try can help. Never the raw error: exception text can hold
// personal details or request data. A server refusal keeps its message only when it is one of the server's own fixed
// ones (server/ai.py raises them); anything else is "server_refused" with no text.
const SERVER_CODES = {
  'Invalid field request.': 'invalid_request', 'Invalid field evidence.': 'invalid_request', 'Invalid choice request.': 'invalid_request',
  'Invalid navigation controls.': 'invalid_request', 'Field evidence too large.': 'too_large', 'Navigation evidence too large.': 'too_large',
  'Private field cannot be repaired.': 'private_field', 'Private field cannot be operated.': 'private_field', 'Private field cannot be read.': 'private_field',
  'Invalid repair response.': 'invalid_ai_reply', 'Invalid repair action.': 'invalid_ai_reply', 'Invalid navigation response.': 'invalid_ai_reply',
  'Invalid choice response.': 'invalid_ai_reply', 'The AI is rate limited right now.': 'rate_limited', 'Could not reach the AI service.': 'ai_service_unreachable',
  'No Anthropic API key found. Add it to private/.env.': 'no_api_key', 'The Anthropic API key is missing or invalid. Add it to private/.env.': 'no_api_key',
};
const SAY = {
  limit: 'the AI call limit for this job was reached', timeout: 'the AI request timed out', network: 'the server could not be reached',
  http: 'the server answered with an error', refused: 'the server refused the request', invalid: 'the server sent an answer the filler could not read',
  unknown: 'the AI service did not answer',
};
export class AiCallError extends Error {
  constructor(category, code = category, retry = false, said = '') {
    super(said || SAY[category] || SAY.unknown);
    this.name = 'AiCallError';
    Object.assign(this, { category, code, retry });
  }
}
// A server's { ok: false, message } as an AiCallError: its fixed message is kept, any other text is not.
export function refusal(message) {
  const text = String(message || '');
  const http = /^The AI returned an error \((\d{3})\)\.$/.exec(text);
  if (http) return new AiCallError('refused', `ai_http_${http[1]}`, Number(http[1]) >= 500 || http[1] === '429', `the AI service answered with an error (${http[1]})`);
  const code = SERVER_CODES[text];
  if (!code) return new AiCallError('refused', 'server_refused', false);
  return new AiCallError('refused', code, ['rate_limited', 'ai_service_unreachable'].includes(code), `the server refused it: ${text.replace(/\.$/, '')}`);
}
// { category, code, retry, message } for any thrown value; only AiCallError's own fields are trusted.
export function aiErrorOf(error) {
  if (error instanceof AiCallError || error?.name === 'AiCallError') return { category: error.category, code: error.code, retry: !!error.retry, message: error.message };
  return { category: 'unknown', code: 'unknown', retry: false, message: SAY.unknown };
}

const privateField = /social security|\bssn\b|passport|national id|password|credential|credit card|bank account|routing number|date of birth|driver.?s license/i;

function safe(value) {
  if (typeof value === 'string') {
    return value.replace(/<\/?[a-z][^>]*>/gi, '[markup removed]')
      .replace(/\b(?:sk-[\w-]{8,}|Bearer\s+[\w.+/-]+|(?:password|api[_ -]?key|token)\s*[:=]\s*[^\s,;]+)/gi, '[redacted]')
      .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[redacted]').slice(0, 2000);
  }
  if (Array.isArray(value)) return value.map(safe);
  if (!value || typeof value !== 'object') return value;
  const restricted = privateField.test(String(value.question || value.label || ''));
  return Object.fromEntries(Object.entries(value).filter(([key]) =>
    !/password|credential|secret|token|html|cookie/i.test(key)
    && (!restricted || ['question', 'label', 'kind', 'id', 'status', 'code'].includes(key)))
    .map(([key, item]) => [key, safe(item)]));
}

function requestOf(kind, payload) {
  const field = ({ id, target, question, kind, action, value, original, options, error, constraints, controls, history, facts, section }) =>
    ({ id, target, question, kind, action, value, original, options, error, constraints, controls, history, facts, section });
  return kind === 'answer' ? payload.map(field) : field(payload);
}

function responseOf(kind, response, payload) {
  if (kind === 'answer') return payload.map(({ id, question }) => {
    const { answer, status, reason, basis } = response?.[id] || {};
    return { id, question, answer, status, reason, basis };
  });
  if (kind === 'choice') return { options: response?.options?.map(({ label, claims }) => ({
    label, claims: claims?.map(({ quote, kind, topic, value, fact }) => ({ quote, kind, topic, value, fact })),
  })) };
  if (kind === 'agent') return { question: payload.question, steps: (response?.steps || []).map(({ action, ref, key, ms }) => ({ action, ref, key, ms })), reason: response?.reason };
  const { action, target, value, reason } = response || {};
  return { question: payload.question, action, target, value, reason };
}

export function runAudit(write = () => {}) {
  let sequence = 0;
  let call = 0;
  const counts = { pagesRecorded: 0, fieldFailures: 0, fillAttempts: 0, fillRetries: 0, aiCalls: 0, aiErrors: 0, retries: 0, repairsVerified: 0, navigationRecoveries: 0 };
  const attempted = new Set();
  const emit = (type, details = {}) => write(safe({ sequence: ++sequence, at: new Date().toISOString(), type, ...details }));
  return {
    emit,
    wrap(kind, fn, page) {
      if (!fn) return null;
      return async (payload) => {
        const id = ++call;
        const step = page();
        const key = JSON.stringify([step, kind, payload.question, payload.target, Array.isArray(payload) && payload.map((f) => f.id)]);
        const retry = attempted.has(key);
        attempted.add(key);
        counts.aiCalls++;
        if (retry) counts.retries++;
        emit('ai.request', { id, step, kind, retry, request: requestOf(kind, payload) });
        let response;
        try { response = await fn(payload); }
        catch (error) { counts.aiErrors++; const { category, code, retry } = aiErrorOf(error); emit('ai.error', { id, step, kind, category, code, retry }); throw error; }
        try { emit('ai.response', { id, step, kind, response: responseOf(kind, response, payload) }); }
        catch { emit('ai.response', { id, step, kind, status: 'unrecognized response shape' }); }
        return response;
      };
    },
    fill(step, field) {
      if (field.outcome === 'started') {
        counts.fillAttempts++;
        if (field.attempt > 1) counts.fillRetries++;
      }
      emit('fill.attempt', { step, field });
    },
    recordPage(step, fields) {
      counts.pagesRecorded++;
      for (const { question, kind, status, source, answer, saved, options, reason, review, basis } of fields) {
        if (['failed', 'unknown', 'refused'].includes(status) || review) counts.fieldFailures++;
        emit('field.outcome', { step, field: { question, kind, status, source, answer, saved, options, reason, basis } });
      }
      emit('page.recorded', { step });
    },
    repair(step, question, attempt) {
      if (attempt.verified) counts.repairsVerified++;
      emit('repair.outcome', { step, field: { question, ...attempt } });
    },
    navigation(step, outcome, control) {
      if (outcome === 'advanced') counts.navigationRecoveries++;
      emit('navigation.outcome', { step, outcome, control });
    },
    finish(status, reason, blockers) {
      const summary = { ...counts, finalBlockers: blockers.length, status };
      emit('run.finished', { summary, reason, blockers });
      return summary;
    },
  };
}
