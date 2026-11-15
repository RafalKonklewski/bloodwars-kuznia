// Runs the Rust planner (dist/kernels.wasm) on the 105 body armours from the tests. Usage: node wasm/bench.cjs [budget ms] [target]
//   node wasm/bench.cjs 15000 "[null,15,16]"
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const budget = process.argv[2] || '15000';
const target = process.argv[3] || '[null,15,16]';

if (process.env.KZ_BENCH_CHILD) {
  const fs = require('node:fs');
  require('../dist/data.js');
  const F = require('../dist/engine.js');
  F.init(globalThis.FORGE_DATA);
  const P = require('../dist/planner.js');
  const source = fs.readFileSync(path.join(__dirname, '../tests/engine.test.cjs'), 'utf8');
  const names = JSON.parse(source.match(/const armor = (\[.*?\])\.map/)[1]);
  const armor = names.map((name, i) => F.parseItem(name, null, `armor-${i}`));
  const goal = { slot: 'klata', vals: JSON.parse(target), legendary: false, minLevel: 0 };
  const r = P.searchPlans(armor, goal, { buyLimit: 0, budget: Number(budget) });
  console.log(JSON.stringify({ kernels: 'wasm', best: r.owned[0]?.count ?? null, shortest: r.shortestOwned, provenUpTo: r.ownedThrough, states: r.states, seconds: +(r.elapsed / 1000).toFixed(1) }));
} else {
  {
    const out = execFileSync(process.execPath, [__filename, budget, target], { env: { ...process.env, KZ_BENCH_CHILD: '1' } });
    const r = JSON.parse(out);
    console.log(`${r.kernels.padEnd(4)} plan: ${r.best ?? '—'} sztuk${r.shortest ? ' (najkrótszy)' : ''}, wykluczone plany do ${r.provenUpTo} łączeń, stany ${r.states}, ${r.seconds} s`);
  }
}
