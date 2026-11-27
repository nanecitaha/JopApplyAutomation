// The question before Submit (`cli.js fill --submit --confirm-submit`, the live Workday tests' --submit): true only
// when "submit" is typed after the question for this posting is shown. Anything typed before it (meant for another
// posting, or typed early) is read and thrown away first, so it can never send this one.
import { createInterface } from 'node:readline';

export function askToSubmit({ input = process.stdin, output = process.stderr, label, drainMs = 300 }) {
  return new Promise((done) => {
    const rl = createInterface({ input, terminal: false });
    let asking = false;
    let settled = false;
    const finish = (answer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rl.close();
      done(answer);
    };
    rl.on('line', (line) => { if (asking) finish(line.trim() === 'submit'); });
    rl.on('close', () => finish(false));
    const timer = setTimeout(() => {
      asking = true;
      output.write(`\n${label} is on Review. Type submit to send it, anything else to leave it: `);
    }, drainMs);
  });
}
