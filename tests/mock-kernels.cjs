// Test helper: a stand-in for kernels.wasm with the same exports as the Rust module.
// It works on a real WebAssembly.Memory with a bump allocator but computes with the
// JavaScript reference (tests/reference), so it exercises the copies in and out of
// linear memory in dist/kernels.js for closure, away and long without the compiled module.
require('../dist/data.js');
const F = require('../dist/engine.js');
F.init(globalThis.FORGE_DATA);
const K = require('../dist/kernels.js');
const Ref = require('./reference/kernels.cjs');
const Builder = require('./reference/builder.cjs');

function mockExports() {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 65536 });
  let top = 1024, tables = null, last = null, away = null, long = null;
  const stats = { closures: 0, aways: 0, grows: 0, longs: 0, longCalls: [] };
  const u8 = () => new Uint8Array(memory.buffer);
  function alloc(len) {
    len = Math.max(1, len);
    if (top + len + 8 > memory.buffer.byteLength) {
      memory.grow(Math.ceil((top + len + 8 - memory.buffer.byteLength) / 65536) + 1);
      stats.grows++;
    }
    const p = top;
    top += (len + 7) & ~7;
    return p;
  }
  const store = typed => {
    const bytes = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);
    const p = alloc(bytes.length);
    u8().set(bytes, p);
    return p;
  };
  const mat = (p, d) => Array.from({ length: d }, (_, i) => Array.from(u8().subarray(p + i * d, p + i * d + d)));
  return {
    memory, stats,
    kz_alloc: alloc,
    // The arena is reset at every closure; freed blocks are simply left behind.
    kz_free: () => {},
    kz_tables(nb, np, ns, m0, m1, m2) {
      tables = { nb, np, ns, blocks: { name: { vocab: Array(nb).fill('x'), matrix: mat(m0, nb) } } };
      if (np > 1) tables.blocks.prefix = { vocab: Array(np - 1).fill('x'), matrix: mat(m1, np - 1) };
      if (ns > 1) tables.blocks.suffix = { vocab: Array(ns - 1).fill('x'), matrix: mat(m2, ns - 1) };
    },
    kz_closure(ptr, n, level, cap, deadline) {
      const { nb, np } = tables, width = level + 1;
      const codes = new Uint32Array(memory.buffer.slice(ptr, ptr + 4 * n));
      F.tables.__mock = { blocks: tables.blocks };
      const items = Array.from(codes, c => {
        const t = Math.floor(c / width);
        return { vals: [t % nb, Math.floor(t / nb) % np - 1, Math.floor(t / (nb * np)) - 1], level: c % width };
      });
      try { last = Ref.closure('__mock', items, level, cap, deadline - performance.now()); } finally { delete F.tables.__mock; }
      top = 1024;
      const e = last.entries, fields = [e.base, e.prefix, e.suffix, e.level, e.cost, e.triple, last.known];
      last.ptrs = [store(last.best), ...fields.map(a => store(Int32Array.from(a)))];
      last.lens = [last.best.length, ...fields.map(a => a.length)];
      stats.closures++;
      return 1;
    },
    kz_closure_ptr: f => last.ptrs[f],
    kz_closure_len: f => last.lens[f],
    kz_closure_exact: () => last.exact,
    kz_closure_full: () => +last.full,
    kz_away(ptr, level, depth, deadline) {
      const hits = new Uint8Array(memory.buffer.slice(ptr, ptr + last.entries.cost.length));
      const result = Ref.awayTable({ ...last, native: 0 }, hits, level, depth, deadline);
      if (!result) return 0;
      away = { ptr: store(result), len: result.length };
      stats.aways++;
      return 1;
    },
    kz_away_ptr: () => away.ptr,
    kz_away_len: () => away.len,
    // The long search, here with builder.js: reads the pieces and the target from linear
    // memory, reports the plan through the page's kz_plan and leaves it for kz_long_ptr.
    kz_long(ptr, n, base, prefix, suffix, minLevel, maxLeaves, seed, step, deadline) {
      const raw = new Int32Array(memory.buffer.slice(ptr, ptr + 16 * n));
      const items = Array.from({ length: n }, (_, i) => ({ id: `m${i}`, slot: '__mock', legendary: false, vals: [raw[4 * i], raw[4 * i + 1], raw[4 * i + 2]], level: raw[4 * i + 3] }));
      const axis = v => v === -2147483648 ? null : v;
      const target = { slot: '__mock', legendary: false, vals: [axis(base), axis(prefix), axis(suffix)], minLevel };
      stats.longs++;
      stats.longCalls.push({ target, n, maxLeaves, seed, step, bound: K.env.kz_bound(), floor: K.env.kz_floor() });
      F.tables.__mock = { blocks: tables.blocks };
      let plan;
      try { plan = Builder.constructiveSearch(items, target, { maxLeaves, deadline, seed }).plans[0]; } finally { delete F.tables.__mock; }
      if (!plan) return 0;
      const index = new Map(items.map((x, i) => [x.id, i])), order = [];
      const walk = node => { if (!node.children) order.push(index.get(node.id)); else { node.children.forEach(walk); order.push(-1); } };
      walk(plan);
      long = store(Int32Array.from(order));
      K.env.kz_plan(long, order.length);
      return order.length;
    },
    kz_long_ptr: () => long,
  };
}
module.exports = { mockExports };

