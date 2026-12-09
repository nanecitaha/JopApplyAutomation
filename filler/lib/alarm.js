// The alarm for a wait on the person (work/20261208-wait-for-me-sound): a short beep made by the browser itself (Web
// Audio, no sound file), rung at once and then every JAFAlarm.every ms until stopAlarm(). Its state is on the panel's
// <body>: data-alarm 'on' | 'off', data-alarm-beeps (beeps rung by the current or last alarm), data-alarm-blocked '1'
// when Chrome would not play it. A refused sound never throws: the wait goes on silently and #alarmNote says so.
(() => {
  let ctx = null;
  let timer = null;
  let out = null; // the current alarm's gain node: disconnecting it silences a beep that is playing
  let gen = 0; // which alarm is current: a beep from a stopped one makes no sound
  const body = () => document.body;

  const blocked = () => {
    body().dataset.alarmBlocked = '1';
    const note = document.getElementById('alarmNote');
    if (note) { note.textContent = 'The alarm sound could not play in this Chrome.'; note.hidden = false; }
  };

  // Makes or wakes the audio context. Resolves to it when it can play, otherwise null.
  const audio = async () => {
    try {
      ctx ??= new window.AudioContext();
      if (ctx.state !== 'running') await ctx.resume();
      return ctx.state === 'running' ? ctx : null;
    } catch {
      return null;
    }
  };

  const beep = async () => {
    const mine = gen;
    body().dataset.alarmBeeps = String(Number(body().dataset.alarmBeeps || 0) + 1);
    const ac = await audio();
    if (!ac) return blocked();
    if (mine !== gen) return; // stopped while waking
    try {
      if (!out) { out = ac.createGain(); out.connect(ac.destination); }
      const t = ac.currentTime;
      // Two rising tones, about 1.2 seconds in all.
      [[880, 0], [1320, 0.3], [880, 0.6], [1320, 0.9]].forEach(([hz, at]) => {
        const osc = ac.createOscillator();
        const g = ac.createGain();
        osc.type = 'square';
        osc.frequency.value = hz;
        g.gain.setValueAtTime(0.0001, t + at);
        g.gain.exponentialRampToValueAtTime(0.25, t + at + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.28);
        osc.connect(g).connect(out);
        osc.start(t + at);
        osc.stop(t + at + 0.3);
      });
    } catch {
      blocked();
    }
  };

  const stopAlarm = () => {
    gen += 1;
    clearInterval(timer);
    timer = null;
    try { out?.disconnect(); } catch { /* already gone */ }
    out = null;
    body().dataset.alarm = 'off';
  };

  const startAlarm = () => {
    stopAlarm();
    body().dataset.alarm = 'on';
    body().dataset.alarmBeeps = '0';
    timer = setInterval(beep, window.JAFAlarm.every);
    beep();
  };

  window.JAFAlarm = { every: 30000, startAlarm, stopAlarm, unlock: () => { audio(); } };
  body().dataset.alarm = 'off';
})();
