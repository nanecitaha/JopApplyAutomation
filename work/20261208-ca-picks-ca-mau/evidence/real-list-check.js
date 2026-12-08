const [lib, file] = process.argv.slice(2);
require(lib); const M = globalThis.JAFMatch;
const opts = require(file);
for (const a of ['CA','NY','TX','WA','California']) { const i = M.bestOption(opts, a, []); console.log(a.padEnd(10), '->', JSON.stringify(opts[i] ?? null)); }
