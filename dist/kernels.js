(function (root) {
  'use strict';
  // The planner in Rust (wasm/src) compiled to WebAssembly: dist/kernels.wasm, and the same
  // bytes embedded in dist/kernels-bin.js for a page opened without a server.
  // This file only moves data in and out of linear memory. Each worker loads its own
  // instance; threads share nothing but the `sharedBest` pair (SharedArrayBuffer).
  const K = { ready: false, enabled: true, error: null };
  let x = null, lastClosure = 0, closures = 0;
  const slotCache = new WeakMap();
  const now = () => performance.now();
  const text = new TextDecoder();

  function attach(exports) {
    x = exports;
    K.ready = true;
    K.error = null;
    return K;
  }
  // Callbacks of the running `kz_long` (bounds shared with other threads, better plans)
  // and of the running `kz_search` (shared pair, partial results).
  let hooks = null, run = null;
  const env = {
    kz_now: now,
    kz_bound: () => { const v = hooks ? hooks.bound() : Infinity; return Number.isFinite(v) && v > 0 ? Math.min(v, 2147483647) : 0; },
    kz_floor: () => { const v = hooks ? hooks.floor() : 0; return Number.isFinite(v) && v > 0 ? Math.min(v, 2147483647) : 0; },
    kz_plan: (ptr, len) => { if (hooks) hooks.plan(new Int32Array(x.memory.buffer, ptr, len).slice()); },
    // [0] ingredients of the best plan any thread holds (0 = none), [1] the fewest a plan
    // can still have. 0 reads [0]; 1 lowers [0]; 2 raises [1].
    kz_shared: (op, value) => {
      const shared = run && run.shared;
      if (!shared) return 0;
      if (op === 0) return Atomics.load(shared, 0);
      if (op === 1) {
        for (let v = Atomics.load(shared, 0); v === 0 || value < v; v = Atomics.load(shared, 0)) {
          if (Atomics.compareExchange(shared, 0, v, value) === v) break;
        }
      } else if (shared.length > 1) {
        for (let v = Atomics.load(shared, 1); value > v; v = Atomics.load(shared, 1)) {
          if (Atomics.compareExchange(shared, 1, v, value) === v) break;
        }
      }
      return 0;
    },
    kz_progress: (ptr, len) => { if (run && run.progress) run.progress(JSON.parse(text.decode(new Uint8Array(x.memory.buffer, ptr, len)))); }
  };
  K.env = env;
  const imports = () => ({ env });
  const embedded = () => {
    const b64 = root.FORGE_WASM;
    if (typeof b64 !== 'string') return null;
    const raw = atob(b64), bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  };
  // In a worker or page: the embedded bytes when present, otherwise fetched. Never
  // rejects; check `ready` afterwards.
  let loading = null;
  K.load = (url = 'kernels.wasm') => loading ||= (async () => {
    if (K.ready) return K;
    try {
      if (typeof WebAssembly === 'undefined') throw new Error('WebAssembly niedostępne');
      let bytes = embedded();
      if (!bytes) {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        bytes = await response.arrayBuffer();
      }
      const { instance } = await WebAssembly.instantiate(bytes, imports());
      attach(instance.exports);
    } catch (error) { K.error = error; loading = null; }
    return K;
  })();
  // Node (tests): synchronous load from a file, if it exists.
  K.loadFile = file => {
    try {
      const bytes = require('node:fs').readFileSync(file);
      attach(new WebAssembly.Instance(new WebAssembly.Module(bytes), imports()).exports);
    } catch (error) { K.error = error; }
    return K;
  };
  // Tests may plug in an object with the same exports (and `memory`).
  K.attach = attach;
  K.detach = () => { const old = x; x = null; K.ready = false; return old; };
  K.active = () => K.ready && K.enabled;

  const u8 = () => new Uint8Array(x.memory.buffer);
  function put(bytes) {
    const ptr = x.kz_alloc(bytes.byteLength);
    u8().set(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), ptr);
    return ptr;
  }
  const flat = (matrix, d) => {
    const out = new Uint8Array(d * d);
    for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) out[i * d + j] = matrix[i][j];
    return out;
  };
  function setTables(blocks, nb, np, ns) {
    let cached = slotCache.get(blocks);
    if (!cached) {
      cached = [flat(blocks.name.matrix, nb), np > 1 ? flat(blocks.prefix.matrix, np - 1) : new Uint8Array(0), ns > 1 ? flat(blocks.suffix.matrix, ns - 1) : new Uint8Array(0)];
      slotCache.set(blocks, cached);
    }
    const ptrs = cached.map(put);
    x.kz_tables(nb, np, ns, ...ptrs);
    cached.forEach((m, i) => x.kz_free(ptrs[i], m.byteLength));
  }
  // The tables of a category, as the Rust side indexes them.
  const sizes = blocks => [blocks.name.vocab.length, (blocks.prefix?.vocab.length || 0) + 1, (blocks.suffix?.vocab.length || 0) + 1];
  K.useTables = blocks => { const [nb, np, ns] = sizes(blocks); setTables(blocks, nb, np, ns); };
  const copyField = (field, Type) => {
    const len = x.kz_closure_len(field), ptr = x.kz_closure_ptr(field);
    return new Type(x.memory.buffer, ptr, len).slice();
  };

  // The relaxation table (wasm/src/core.rs `closure`). `codes`: Uint32Array of
  // triple * width + level. Returns null when the module is not loaded.
  K.closure = (blocks, nb, np, ns, codes, top, cap, deadline) => {
    if (!K.active()) return null;
    setTables(blocks, nb, np, ns);
    const ptr = put(codes);
    const ok = x.kz_closure(ptr, codes.length, top, cap, deadline);
    x.kz_free(ptr, codes.byteLength);
    if (!ok) return null;
    lastClosure = ++closures;
    return {
      id: lastClosure,
      best: copyField(0, Uint8Array),
      entries: { base: copyField(1, Int32Array), prefix: copyField(2, Int32Array), suffix: copyField(3, Int32Array), level: copyField(4, Int32Array), cost: copyField(5, Int32Array), triple: copyField(6, Int32Array) },
      known: copyField(7, Int32Array),
      exact: x.kz_closure_exact(), full: !!x.kz_closure_full()
    };
  };
  // Distances to the target over the table returned by the latest `closure`.
  // Returns the `awayBest` array, false when the deadline passed, or null when the
  // table is not the latest one.
  K.away = (id, hit, top, depth, deadline) => {
    if (!K.active() || id !== lastClosure) return null;
    const ptr = put(hit);
    const ok = x.kz_away(ptr, top, depth, deadline);
    x.kz_free(ptr, hit.byteLength);
    if (ok === 2) return null;
    if (!ok) return false;
    return new Uint8Array(x.memory.buffer, x.kz_away_ptr(), x.kz_away_len()).slice();
  };

  // Long plans (wasm/src/long.rs): builder from the target, repaired subtree by subtree.
  K.hasLong = () => K.active() && typeof x.kz_long === 'function';
  const ANY = -2147483648;
  // `items`: the pieces (vals, level); `target`: { vals (null = any), minLevel }.
  // Options: deadline (performance.now() ms), seed, step, maxLeaves, and callbacks
  // bound() (only plans with fewer pieces are wanted), floor() (fewest possible pieces),
  // plan(order) (each better plan as it is found). Returns the best plan as a post-order
  // Int32Array (leaf = index into `items`, -1 = merge of the two before it), or null.
  K.long = (blocks, nb, np, ns, items, target, { deadline, seed = 1, step = 1, maxLeaves = 250, bound = () => Infinity, floor = () => 0, plan = null } = {}) => {
    if (!K.hasLong() || !items.length) return null;
    setTables(blocks, nb, np, ns);
    const flatItems = new Int32Array(items.length * 4);
    items.forEach((item, i) => { flatItems.set(item.vals, i * 4); flatItems[i * 4 + 3] = item.level; });
    const ptr = put(flatItems);
    const axis = v => v == null ? ANY : v;
    const previous = hooks;
    hooks = { bound, floor, plan: order => plan?.(order) };
    let len = 0;
    try {
      len = x.kz_long(ptr, items.length, axis(target.vals[0]), axis(target.vals[1]), axis(target.vals[2]), Math.max(0, target.minLevel || 0), Math.max(1, Math.min(250, maxLeaves)), seed >>> 0, step >>> 0, deadline);
    } finally {
      hooks = previous;
      x.kz_free(ptr, flatItems.byteLength);
    }
    return len ? new Int32Array(x.memory.buffer, x.kz_long_ptr(), len).slice() : null;
  };

  // The whole planner (wasm/src/planner.rs, quick.rs, scarce.rs). Inputs are flat f64
  // arrays (see `kz_search`, `kz_quick`, `kz_scarce` in lib.rs); answers are JSON.
  K.hasPlanner = () => K.active() && typeof x.kz_search === 'function';
  const pieces = items => items.flatMap(item => [item.vals[0], item.vals[1], item.vals[2], item.level]);
  const goal = target => [...target.vals.map(v => v == null ? NaN : v), Math.max(0, target.minLevel || 0)];
  function call(name, blocks, values, context = null) {
    if (!K.hasPlanner()) throw new Error(`Planer w Rust/WebAssembly nie jest wczytany${K.error ? ` (${K.error.message})` : ''}.`);
    K.useTables(blocks);
    const input = Float64Array.from(values);
    const ptr = put(input);
    const previous = run;
    run = context;
    try {
      const len = x[name](ptr, input.length);
      return len;
    } finally {
      run = previous;
      x.kz_free(ptr, input.byteLength);
    }
  }
  const answer = len => JSON.parse(text.decode(new Uint8Array(x.memory.buffer, x.kz_out_ptr(), len)));
  // `stock`: pieces of the target's category; `offers`: [{ item, price, quantity }] or
  // null for purchases from the catalogue. `shared`: Int32Array pair or null;
  // `progress(message)`: partial results (plans as encoded by the Rust side).
  K.search = (blocks, stock, offers, target, o, { shared = null, progress = null } = {}) => {
    const values = [o.budget, o.maxLeaves, o.buyLimit, o.stateLimit, offers ? 0 : 1, o.purchaseLevel, o.room ?? -1, o.threads || 1, ...goal(target), stock.length, (offers || []).length,
      ...pieces(stock), ...(offers || []).flatMap(x => [x.item.vals[0], x.item.vals[1], x.item.vals[2], x.item.level, x.price, x.quantity])];
    return answer(call('kz_search', blocks, values, { shared, progress }));
  };
  K.quick = (blocks, stock, target, o) => {
    const values = [o.maxLeaves, o.budget, o.stateLimit, +!!o.includeNearby, +!!o.shopping, o.shoppingBudget ?? NaN, o.purchaseLevel, ...goal(target), stock.length, ...pieces(stock)];
    return answer(call('kz_quick', blocks, values));
  };
  K.scarce = (blocks, stock, target, limit, deadline) => call('kz_scarce', blocks, [limit, deadline, ...goal(target), stock.length, ...pieces(stock)]);

  root.ForgeKernels = K;
  if (typeof module !== 'undefined') {
    module.exports = K;
    // Node: the compiled module next to this file (KZ_KERNELS=0 leaves it unloaded).
    const file = require('node:path').join(__dirname, 'kernels.wasm');
    if (process.env.KZ_KERNELS !== '0' && require('node:fs').existsSync(file)) K.loadFile(file);
  }
})(globalThis);
