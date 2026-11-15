(function (root) {
  'use strict';
  const F = root.Forge || require('../../dist/engine.js');
  const now = () => performance.now();
  const INF = 65535;

  // Long plans, up to the whole armory. Instead of keeping every combination of real
  // pieces (which grows ~100x per merge), the plan is built from the target down:
  //  1. Axes the target does not care about are dropped, so a type is often just
  //     (prefix, suffix) - a few hundred values instead of thousands.
  //  2. A relaxed table (every remaining piece reusable) gives the fewest ingredients
  //     for every type; it is cheap, because the type space is small.
  //  3. The best split of the goal is chosen from that table, the larger half is built
  //     first and its pieces are reserved; the table is then recomputed on what is left
  //     and the other half is chosen to fit the half that was really made.
  //  4. A dead end undoes the last choice; restarts with noise try other branches.
  // Every plan is checked against the real tables and uses separate pieces. The search
  // does not prove that a plan is the shortest one.
  // `floor` is the fewest ingredients a plan can still have, as proven by the exact
  // search in another thread: once the size limit drops below it, nothing is left to find.
  function constructiveSearch(stock, target, { maxLeaves = Infinity, deadline, attempts = Infinity, patience = 12, giveUp = 48, seed = 1, noiseBase = 0, bound = () => Infinity, floor = () => 0, onPlan = null } = {}, meter = null) {
    const out = { plans: [], tried: 0, timedOut: false };
    const blocks = F.tables[target.slot].blocks;
    const wants = k => target.vals[k] != null && target.vals[k] >= 0;
    const usable = stock.filter(x => x.level <= 17 && (!wants(1) || x.vals[1] >= 0) && (!wants(2) || x.vals[2] >= 0));
    if (!usable.length) return out;
    const wanted = Math.min(17, Math.max(0, target.minLevel || 0)), W = wanted + 1, top = wanted;

    // Compact axes. The base only matters when the target names it or a level is wanted.
    const axes = [0, 1, 2].map(k => {
      const want = target.vals[k];
      const block = k === 0 ? blocks.name : blocks[k === 1 ? 'prefix' : 'suffix'];
      if (k === 0 && want == null && W === 1 || k > 0 && (!block || want == null)) return { d: 1, map: () => 0, M: [[0]], goal: null };
      if (k > 0 && want === -1) return { d: 2, map: v => v < 0 ? 1 : 0, M: [[0, 1], [1, 1]], goal: 1 };
      return { d: block.vocab.length, map: v => v, M: block.matrix, goal: want };
    });
    const [A0, A1, A2] = axes, d0 = A0.d, d1 = A1.d, d2 = A2.d, T = d0 * d1 * d2;
    const M0 = A0.M, M1 = A1.M, M2 = A2.M, bonus = W > 1;
    const type = (b, p, s) => (s * d1 + p) * d0 + b;
    const tb = t => t % d0, tp = t => Math.floor(t / d0) % d1, ts = t => Math.floor(t / (d0 * d1));
    // pre[k][a][r]: values b with M[a][b] === r.
    const pre = axes.map(({ d, M }) => Array.from({ length: d }, (_, a) => {
      const rows = Array.from({ length: d }, () => []);
      for (let b = 0; b < d; b++) rows[M[a][b]].push(b);
      return rows;
    }));

    // Pieces grouped by compact type and level; each group is a stack of real items.
    const byKey = new Map();
    for (const item of usable) {
      const t = type(A0.map(item.vals[0]), A1.map(item.vals[1]), A2.map(item.vals[2]));
      const code = t * W + Math.min(item.level, top);
      if (!byKey.has(code)) byKey.set(code, { code, t, level: code % W, entries: [] });
      byKey.get(code).entries.push(item);
    }
    const groups = [...byKey.values()];
    // Stronger items of a group stay on top of the stack longest.
    for (const g of groups) g.entries.sort((a, b) => b.level - a.level || String(a.id).localeCompare(String(b.id)));
    const counts = groups.map(g => g.entries.length);
    let remaining = usable.length;
    const cap = Math.min(maxLeaves, usable.length);

    let rnd = seed >>> 0 || 1;
    const random = () => ((rnd = (rnd * 1664525 + 1013904223) >>> 0) / 4294967296);
    let noise = 0, discrepancies = 0, timeout = false, ticks = 0, ceiling = Infinity, settled = false;
    const expired = () => {
      if ((++ticks & 31) === 0) {
        const time = now();
        meter?.report?.(time);
        if (time >= deadline) timeout = true;
        // Proven elsewhere that nothing within the current limit exists.
        if (ceiling < floor()) settled = timeout = true;
      }
      return timeout;
    };

    // Relaxed fewest ingredients per (type, level >= l) from the pieces still free.
    // Stops once a type accepted by `goal` is settled: every part of its recipe is cheaper.
    // The result stays valid until a piece is taken or returned, so it is cached.
    const size = T * W, best = new Uint16Array(size), tent = new Uint16Array(size);
    const eB = new Int32Array(size), eP = new Int32Array(size), eS = new Int32Array(size), eL = new Int32Array(size), eC = new Int32Array(size);
    const flat = (M, d) => Int32Array.from(M.flat ? M.flat() : [].concat(...M)).subarray(0, d * d);
    const F0 = flat(M0, d0), F1 = flat(M1, d1), F2 = flat(M2, d2), stride = d0 * W, strideS = d1 * stride;
    const buckets = [], listed = new Uint8Array(T);
    let version = 0, cache = null;
    const reachedIn = (goal, known, upto) => {
      let least = INF;
      for (const t of known) {
        const b = tb(t);
        if (goal.sets[0].includes(b) && goal.sets[1].includes(tp(t)) && goal.sets[2].includes(ts(t))) {
          const c = best[t * W + goal.levelFor(b)];
          if (c < least) least = c;
        }
      }
      return least <= upto ? least : INF;
    };
    function relax(goal, limit) {
      if (cache && cache.version === version) {
        const hit = reachedIn(goal, cache.known, cache.upto);
        if (hit !== INF) return { known: cache.known, reached: hit };
        if (cache.upto >= Math.min(limit, cache.limit) && cache.complete && limit <= cache.limit) return { known: cache.known, reached: INF };
      }
      best.fill(INF); tent.fill(INF); listed.fill(0);
      for (let c = 0; c <= limit + 1; c++) (buckets[c] ||= []).length = 0;
      groups.forEach((g, i) => { if (counts[i] && tent[g.code] > 1) { tent[g.code] = 1; buckets[1].push(g.code); } });
      let n = 0, reached = INF, upto = 0;
      const known = [];
      for (let c = 1; c <= limit && c <= reached; c++) {
        const bucket = buckets[c];
        for (let q = 0; q < bucket.length; q++) {
          const code = bucket[q];
          if (best[code] <= c) continue;
          const t = (code / W) | 0, L = code % W, base = t * W;
          for (let l = L; l >= 0 && best[base + l] > c; l--) best[base + l] = c;
          if (!listed[t]) { listed[t] = 1; known.push(t); }
          const b = t % d0, p = ((t / d0) | 0) % d1, s = (t / (d0 * d1)) | 0;
          if (reached === INF && goal.sets[0].includes(b) && goal.sets[1].includes(p) && goal.sets[2].includes(s) && L >= goal.levelFor(b)) reached = c;
          eB[n] = b; eP[n] = p; eS[n] = s; eL[n] = L; eC[n] = c; n++;
          const rb = b * d0, rp = p * d1, rs = s * d2, room = Math.min(limit, reached) - c;
          // Entries are settled in order of cost, so the pairs that still fit come first.
          for (let i = 0; i < n; i++) {
            const other = eC[i];
            if (other > room) break;
            const ub = eB[i], li = eL[i];
            let level = (L < li ? L : li) + (bonus && b === ub ? 1 : 0);
            if (level > top) level = top;
            const next = F2[rs + eS[i]] * strideS + F1[rp + eP[i]] * stride + F0[rb + ub] * W + level, cost = c + other;
            if (tent[next] > cost && best[next] > cost) { tent[next] = cost; buckets[cost].push(next); }
          }
        }
        upto = c;
        if ((c & 3) === 0 && expired()) return null;
      }
      cache = { version, known, upto, limit, complete: reached === INF };
      return { known, reached };
    }
    function accepts(goal, t, L) {
      const b = tb(t);
      return goal.sets[0].includes(b) && goal.sets[1].includes(tp(t)) && goal.sets[2].includes(ts(t)) && L >= goal.levelFor(b);
    }

    // Options for a goal: a free piece that already fits, or a split into two types.
    function options(goal, known) {
      const list = [];
      groups.forEach((g, i) => {
        if (counts[i] && accepts(goal, g.t, g.level)) list.push({ leaf: i, cost: 1, order: 1 - 1e-6 * counts[i] });
      });
      const seen = new Set();
      for (const ta of known) {
        const a0 = tb(ta), a1 = tp(ta), a2 = ts(ta);
        const B1 = [], B2 = [];
        for (const r of goal.sets[1]) B1.push(...pre[1][a1][r]);
        for (const r of goal.sets[2]) B2.push(...pre[2][a2][r]);
        if (!B1.length || !B2.length) continue;
        for (const r0 of goal.sets[0]) for (const b0 of pre[0][a0][r0]) {
          const need = Math.max(0, goal.levelFor(r0) - (bonus && a0 === b0 ? 1 : 0));
          const ca = best[ta * W + need];
          if (ca === INF) continue;
          for (const b1 of B1) for (const b2 of B2) {
            const u = type(b0, b1, b2), cb = best[u * W + need];
            if (cb === INF) continue;
            const key = (ta < u ? ta * T + u : u * T + ta) * W + need;
            if (seen.has(key)) continue;
            seen.add(key);
            list.push({ a: ta, b: u, need, ca, cb, cost: ca + cb, order: ca + cb + (noise ? random() * noise : 0) });
          }
        }
      }
      return list.sort((x, y) => x.order - y.order);
    }

    const exact = (t, need) => ({ sets: [[tb(t)], [tp(t)], [ts(t)]], levelFor: () => need });
    // The goal for the second half, given the first half as actually made.
    function partner(goal, made) {
      const x0 = made.b, x1 = made.p, x2 = made.s, lx = made.level;
      const sets = [[], [], []], needs = new Map();
      for (const r0 of goal.sets[0]) for (const b0 of pre[0][x0][r0]) {
        const need = Math.max(0, goal.levelFor(r0) - (bonus && x0 === b0 ? 1 : 0));
        if (lx < need) continue;
        if (!needs.has(b0)) { needs.set(b0, need); sets[0].push(b0); }
        else needs.set(b0, Math.min(needs.get(b0), need));
      }
      for (const r of goal.sets[1]) sets[1].push(...pre[1][x1][r]);
      for (const r of goal.sets[2]) sets[2].push(...pre[2][x2][r]);
      if (!sets[0].length || !sets[1].length || !sets[2].length) return null;
      return { sets, levelFor: b0 => needs.get(b0) };
    }

    const take = i => { const item = groups[i].entries[--counts[i]]; remaining--; version++; return item; };
    const undo = node => { for (const i of node.taken) { counts[i]++; remaining++; } version++; };
    const describe = item => {
      const t = type(A0.map(item.vals[0]), A1.map(item.vals[1]), A2.map(item.vals[2]));
      return { b: tb(t), p: tp(t), s: ts(t), level: Math.min(item.level, top) };
    };

    // Builds something accepted by `goal` from at most `budget` free pieces.
    // `hint` is the cost the parent expects; the table is first built only that deep.
    // Below the root a part that suddenly needs far more than expected is a dead end.
    function build(goal, budget, hint, isRoot = false) {
      if (budget < 1 || expired()) return null;
      const most = Math.min(budget, remaining, isRoot ? Infinity : hint * 2 + 2);
      let relaxed, depth = Math.max(1, Math.min(most, hint));
      for (;;) {
        relaxed = relax(goal, depth);
        if (!relaxed || relaxed.reached !== INF || depth >= most) break;
        depth = Math.min(most, depth * 2);
      }
      if (!relaxed || relaxed.reached === INF) return null;
      const list = options(goal, relaxed.known);
      let tried = 0;
      for (const option of list) {
        if (timeout) return null;
        if (option.cost > budget) break;
        if (tried++ && --discrepancies < 0) return null;
        if (option.leaf != null) {
          const item = take(option.leaf);
          return { item, taken: [option.leaf], leaves: 1, made: describe(item) };
        }
        // The more expensive half first: it is the one most likely to run short.
        const [first, reserve, firstCost] = option.ca >= option.cb ? [option.a, option.cb, option.ca] : [option.b, option.ca, option.cb];
        const left = build(exact(first, option.need), budget - reserve, firstCost);
        if (!left) continue;
        const goal2 = partner(goal, left.made);
        const right = goal2 && build(goal2, budget - left.leaves, reserve);
        if (!right) { undo(left); continue; }
        const item = F.merge(left.item, right.item);
        const made = item && describe(item);
        if (!item || !accepts(goal, type(made.b, made.p, made.s), made.level)) { undo(right); undo(left); continue; }
        return { item, left, right, taken: [...left.taken, ...right.taken], leaves: left.leaves + right.leaves, made };
      }
      return null;
    }

    function toPlan(node) {
      if (!node.left) return { ...node.item, count: 1, used: [node.item.id], purchases: 0, cost: 0 };
      const left = toPlan(node.left), right = toPlan(node.right), item = F.merge(left, right);
      if (!item) throw new Error('Nie udało się potwierdzić receptury z tabel R21.');
      return { ...item, children: [left, right], count: left.count + right.count, used: [...left.used, ...right.used], purchases: 0, cost: 0 };
    }

    const root = { sets: [A0.goal == null ? [...Array(d0).keys()] : [A0.goal], [A1.goal ?? 0], [A2.goal ?? 0]], levelFor: () => wanted };
    let limit = cap, quiet = 0;
    const found = new Set();
    for (let attempt = 0; attempt < attempts && !timeout; attempt++) {
      // `bound` carries the best plan found by any thread; only shorter ones matter.
      limit = Math.min(limit, bound() - 1);
      if (limit < 1 || limit < floor()) { settled = true; break; }
      ceiling = limit;
      noise = attempt ? Math.min(3, 0.5 + attempt * 0.25) : noiseBase;
      discrepancies = 40 + attempt * 40;
      out.tried++;
      const node = build(root, limit, 8, true);
      if (!node) { if (!timeout && ++quiet >= (out.plans.length ? patience : giveUp)) break; continue; }
      undo(node);
      const plan = toPlan(node);
      if (!F.matches(plan, target) || new Set(plan.used).size !== plan.used.length) throw new Error('Wynik receptury nie spełnia wybranego celu.');
      const key = [...plan.used].sort().join(',');
      if (!found.has(key)) {
        if (!out.plans.some(x => x.count <= plan.count)) onPlan?.(plan);
        found.add(key); out.plans.push(plan); quiet = 0;
      } else quiet++;
      // Later attempts look for something shorter.
      limit = Math.min(limit, plan.count - 1);
      if (quiet >= patience) break;
    }
    out.timedOut = timeout && !settled;
    out.settled = settled;
    out.plans.sort((a, b) => a.count - b.count || b.level - a.level);
    return out;
  }

  // Restarts with fresh seeds until the deadline, for long limits and helper threads.
  // Threads use seeds seed, seed + step, ... so they never repeat each other's runs.
  // Stops at the deadline or once `floor` shows that no shorter plan exists.
  function searchUntil(stock, target, { deadline, seed = 1, step = 1, maxLeaves = Infinity, bound = () => Infinity, floor = () => 0, onPlan = null } = {}, meter = null) {
    let best = Infinity, runs = 0, settled = false;
    const plans = [];
    while (now() < deadline) {
      const limit = Math.min(maxLeaves, best - 1, bound() - 1);
      if (limit < 1 || limit < floor()) { settled = true; break; }
      const answer = constructiveSearch(stock, target, {
        maxLeaves: limit, deadline, seed, noiseBase: 0.3 + (runs % 5) * 0.4,
        bound: () => Math.min(best, bound()), floor,
        onPlan: plan => { if (plan.count < best) { best = plan.count; onPlan?.(plan); } }
      }, meter);
      plans.push(...answer.plans);
      seed += step; runs++;
      if (answer.settled) { settled = true; break; }
      if (answer.timedOut) break;
    }
    plans.sort((a, b) => a.count - b.count || b.level - a.level);
    return { plans, runs, settled };
  }

  const api = { constructiveSearch, searchUntil };
  root.ForgeBuilder = api;
  if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
