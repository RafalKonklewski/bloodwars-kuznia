const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('../dist/data.js');
const F = require('../dist/engine.js');
const P = require('../dist/planner.js');
const K = require('../dist/kernels.js');
const Ref = require('./reference/kernels.cjs');
const { mockExports } = require('./mock-kernels.cjs');
F.init(globalThis.FORGE_DATA);

const compiled = fs.existsSync(path.resolve(__dirname, '../dist/kernels.wasm')) && K.ready;

// Deterministic stocks for slots with and without prefixes and suffixes.
function stock(slot, count, seed) {
  const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const b = F.tables[slot].blocks, size = key => b[key]?.vocab.length || 0;
  return Array.from({ length: count }, () => ({
    slot, legendary: false, level: (random() * 18) | 0,
    vals: [(random() * size('name')) | 0, size('prefix') ? ((random() * (size('prefix') + 1)) | 0) - 1 : -1, size('suffix') ? ((random() * (size('suffix') + 1)) | 0) - 1 : -1]
  }));
}
const cases = [];
let seed = 7;
for (const slot of ['glowa', 'klata', 'pierscienie', 'spodnie', 'dystansowa', 'palna1h']) {
  for (const [count, top, cap] of [[8, 17, 8], [40, 0, 11], [40, 3, 6], [90, 0, 7]]) cases.push({ slot, items: stock(slot, count, seed += 11), top, cap });
}

function tables(kernel) {
  {
    return cases.map(({ slot, items, top, cap }) => {
      const table = Ref.closure(slot, items, top, cap, 1e7, kernel);
      // Targets: results with an odd triple, at least level 1 when levels are kept.
      const hits = Uint8Array.from(table.entries.triple, (t, i) => t % 2 && table.entries.level[i] >= Math.min(1, top) ? 1 : 0);
      const depth = table.full ? cap : table.exact;
      const away = Ref.awayTable(table, hits, top, depth, performance.now() + 1e7);
      const plain = a => Array.from(a);
      return { native: table.native, best: plain(table.best), known: plain(table.known), exact: table.exact, full: table.full,
        entries: Object.fromEntries(Object.entries(table.entries).map(([k, v]) => [k, plain(v)])), away: plain(away) };
    });
  }
}
function compare(label) {
  const reference = tables(false), kernel = tables(true);
  reference.forEach((expected, i) => {
    const got = kernel[i], name = `${label} ${cases[i].slot} #${i}`;
    assert.ok(got.native > 0, `${name}: kernel not used`);
    assert.equal(expected.native, 0);
    for (const key of ['best', 'known', 'exact', 'full', 'entries', 'away']) assert.deepEqual(got[key], expected[key], `${name}: ${key}`);
  });
}

test('the kernel glue moves tables through linear memory unchanged (stand-in module)', () => {
  const real = K.detach();
  const mock = mockExports();
  K.attach(mock);
  try {
    compare('mock');
    assert.ok(mock.stats.grows > 0, 'linear memory grew at least once');
  } finally {
    K.detach();
    if (real) K.attach(real);
  }
});

test('the compiled Rust kernels give the same tables as the JavaScript reference', { skip: compiled ? false : 'dist/kernels.wasm not built (see wasm/README.md)' }, () => {
  compare('wasm');
});

test('a deadline in the kernel leaves an incomplete table, as in JavaScript', { skip: compiled ? false : 'dist/kernels.wasm not built' }, () => {
  const items = stock('klata', 105, 3);
  const table = Ref.closure('klata', items, 17, 60, 1, true);
  assert.ok(table.native > 0);
  assert.equal(table.full, false);
  assert.ok(table.exact < 60);
});

test('the long search goes through linear memory and its plans are checked (stand-in module)', () => {
  const Builder = require('./reference/builder.cjs');
  const real = K.detach();
  const mock = mockExports();
  K.attach(mock);
  try {
    const pieces = stock('glowa', 60, 21).map((x, i) => ({ ...x, id: `g${i}`, level: x.level % 6 })).filter(x => x.vals[1] >= 0 && x.vals[2] >= 0);
    const target = { slot: 'glowa', legendary: false, vals: [null, 8, 8], minLevel: 0 };
    const heard = [];
    const answer = P.longSearch(pieces, target, { deadline: performance.now() + 2000, seed: 3, step: 2, bound: () => 40, floor: () => 2, onPlan: plan => heard.push(plan.count) });
    assert.ok(answer, 'the kernel path is used');
    const plan = answer.plans[0];
    assert.ok(plan && F.matches(plan, target));
    assert.equal(new Set(plan.used).size, plan.used.length, 'separate pieces');
    assert.deepEqual(heard, [plan.count], 'the plan was reported once');
    const call = mock.stats.longCalls[0];
    assert.deepEqual(call.target.vals, [null, 8, 8], 'any base passes as ANY');
    assert.equal(call.n, pieces.length);
    assert.deepEqual([call.seed, call.step, call.bound, call.floor], [3, 2, 40, 2]);
    // The same plan as builder.js gives directly.
    const direct = Builder.constructiveSearch(pieces, target, { deadline: performance.now() + 2000, seed: 3 }).plans[0];
    assert.equal(plan.count, direct.count);
    // A post-order that reuses a piece or misses the target is refused.
    assert.equal(P.fromPostorder(pieces, [0, 0, -1], target), null);
    assert.equal(P.fromPostorder(pieces, [0], { ...target, vals: [null, 18, 18] }), null);
    // Without kz_long the long search reports that it is unavailable.
    delete mock.kz_long;
    assert.equal(K.hasLong(), false);
    assert.equal(P.longSearch(pieces, target, { deadline: performance.now() + 100 }), null);
  } finally {
    K.detach();
    if (real) K.attach(real);
  }
});
