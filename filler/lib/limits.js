// Time limits for one application (docs/no-stop-filler.md, step 6). Loaded by the side panel.
// The job is parked (needs_human) when nothing has moved for 90 seconds, or after 8 minutes in all. Never once Submit
// is being pressed: an application that may have been sent is never cut off.
(function (g) {
  const LIMITS = { quietMs: 90 * 1000, totalMs: 8 * 60 * 1000 };

  function newWatch(now = Date.now()) {
    return { started: now, last: now, submitting: false, reason: null, stop: { stopped: false } };
  }

  // Why this application should stop now, or null.
  function tripReason(w, now = Date.now(), limits = LIMITS) {
    if (!w || w.submitting || w.reason) return null;
    if (now - w.started >= limits.totalMs) return `Took longer than ${Math.round(limits.totalMs / 60000)} minutes, so it was stopped before Submit.`;
    if (now - w.last >= limits.quietMs) return `Nothing moved for ${Math.round(limits.quietMs / 1000)} seconds, so it was stopped before Submit.`;
    return null;
  }

  // "Wait for me" on (docs/no-stop-filler.md): the minutes the person set are added to both limits. 0, or not a
  // number, gives the plain limits.
  function limitsFor(waitMinutes) {
    const m = Number(waitMinutes);
    if (!Number.isFinite(m) || m <= 0) return LIMITS;
    return { quietMs: LIMITS.quietMs + m * 60000, totalMs: LIMITS.totalMs + m * 60000 };
  }

  const clamp = (v, min, max, fallback) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  // The pause between Auto jobs, in seconds (5 to 60), and the "Wait for me" minutes (1 to 30).
  const clampPause = (seconds) => clamp(seconds, 5, 60, 15);
  const clampWaitMinutes = (minutes) => clamp(minutes, 1, 30, 5);

  g.JAFLimits = { LIMITS, newWatch, tripReason, limitsFor, clampPause, clampWaitMinutes };
})(globalThis);
