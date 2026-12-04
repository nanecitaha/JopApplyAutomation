// "Wait for me" (docs/no-stop-filler.md, work/20261203-wait-for-human): the engine's waitForHuman hook for a Workday
// fill in this Chrome. Each stop brings the tab and window to the front (focus) and asks the panel (ask kind 'wait')
// with a fresh deadline waitMinutes ahead. Resolves to { outcome: 'continued' | 'skipped' | 'timed_out' | 'closed', note? }.
// stop.stopped or a closed page ends the wait as 'closed'. now and sleep are for tests.
export function waitHook({ ask, waitMinutes, focus = null, stop = { stopped: false }, isClosed = () => false, say = () => {},
  now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  if (!ask || !(waitMinutes > 0)) return null;
  return async (reason) => {
    const deadline = now() + waitMinutes * 60000;
    await Promise.resolve().then(() => focus?.()).catch(() => {});
    say(`Waiting for you (${waitMinutes} min): ${reason}`);
    let answer;
    const prompt = new AbortController();
    ask({ kind: 'wait', text: reason, deadline, signal: prompt.signal }).then((a) => { answer = a; }, () => { answer = null; });
    try {
      while (answer === undefined) {
        if (stop.stopped || isClosed()) return { outcome: 'closed' };
        if (now() >= deadline) break;
        await sleep(500);
      }
    } finally {
      prompt.abort();
    }
    if (answer?.done) { say('Going on…'); return { outcome: 'continued' }; }
    if (answer === null && now() < deadline - 1000) { say('Skipped: this job is left for you.'); return { outcome: 'skipped' }; }
    say(`Nobody answered in ${waitMinutes} minutes: this job is left for you.`);
    return { outcome: 'timed_out', note: `(nobody answered in ${waitMinutes} minutes)` };
  };
}
