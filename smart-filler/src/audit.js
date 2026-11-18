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
    const { answer, status, reason } = response?.[id] || {};
    return { id, question, answer, status, reason };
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
        catch (error) { counts.aiErrors++; emit('ai.error', { id, step, kind }); throw error; }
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
      for (const { question, kind, status, source, answer, saved, options, reason, review } of fields) {
        if (['failed', 'unknown', 'refused'].includes(status) || review) counts.fieldFailures++;
        emit('field.outcome', { step, field: { question, kind, status, source, answer, saved, options, reason } });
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
