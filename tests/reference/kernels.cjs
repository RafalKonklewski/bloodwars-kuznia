// Test oracle: the JavaScript versions of the relaxation table (`closure`) and the
// distances to the target (`awayTable`) the planner used before it moved to Rust.
// tests/kernels.test.cjs compares wasm/src/core.rs with them, and the stand-in module
// in tests/mock-kernels.cjs computes with them.
const F = require('../../dist/engine.js');
const K = require('../../dist/kernels.js');
const now = () => performance.now();

  // Joint relaxation over (base, prefix, suffix, level): the fewest ingredients that
  // could give each result if every owned type could be reused without limit.
  // It never overestimates, so the exact searches may prune with it. Levels above
  // `top` are folded together. A build that runs out of time stays usable:
  // everything not reached yet costs at least `exact + 1`.
  function closure(slot, items, top, cap, allowance, useKernel = false) {
    const b = F.tables[slot].blocks, M0 = b.name.matrix, M1 = b.prefix?.matrix, M2 = b.suffix?.matrix;
    const nb = b.name.vocab.length, np = (b.prefix?.vocab.length || 0) + 1, ns = (b.suffix?.vocab.length || 0) + 1;
    const width = top + 1;
    const triple = (base, pre, suf) => ((suf + 1) * np + pre + 1) * nb + base;
    const end = now() + allowance;
    // The same table from the Rust kernel (wasm/src/core.rs), when asked for.
    const native = useKernel ? K.closure(b, nb, np, ns, Uint32Array.from(items, x => triple(...x.vals) * width + Math.min(x.level, top)), top, cap, end) : null;
    if (useKernel && !native) throw new Error('kernel not loaded');
    if (native) {
      const { base: dB, prefix: dP, suffix: dS, level: dL, cost: dC, triple: dT } = native.entries;
      return finishClosure(native.best, native.known, native.exact, native.full, { dB, dP, dS, dL, dC, dT }, native.id);
    }
    const best = new Uint8Array(nb * np * ns * width).fill(255);
    // Tentative costs: a result is queued again only when its cost improves, so each
    // bucket holds a code at most once instead of once per pair that gives it.
    const tent = new Uint8Array(best.length).fill(255);
    const buckets = Array.from({ length: cap + 2 }, () => []);
    for (const x of items) {
      const code = triple(...x.vals) * width + Math.min(x.level, top);
      if (tent[code] > 1) { tent[code] = 1; buckets[1].push(code); }
    }
    // Finalized results in order of cost. A result is listed unless a cheaper or
    // equally cheap one has the same parts and at least the same level.
    const dB = [], dP = [], dS = [], dL = [], dC = [], dT = [], known = [], listed = new Uint8Array(nb * np * ns);
    let exact = 0, full = true;
    build: for (let c = 1; c <= cap; c++) {
      const bucket = buckets[c];
      for (let q = 0; q < bucket.length; q++) {
        if ((q & 15) === 0 && now() > end) { full = false; break build; }
        const code = bucket[q];
        if (best[code] <= c) continue;
        const t = Math.floor(code / width), L = code % width;
        for (let l = L; l >= 0 && best[t * width + l] > c; l--) best[t * width + l] = c;
        if (!listed[t]) { listed[t] = 1; known.push(t); }
        const base = t % nb, pre = Math.floor(t / nb) % np - 1, suf = Math.floor(t / (nb * np)) - 1;
        dB.push(base); dP.push(pre); dS.push(suf); dL.push(L); dC.push(c); dT.push(t);
        // Entries are settled in order of cost, so once a partner is too expensive
        // every later one is too.
        for (let i = 0; i < dB.length; i++) {
          const cost = c + dC[i];
          if (cost > cap) break;
          const level = Math.min(top, Math.min(L, dL[i]) + (base === dB[i] ? 1 : 0));
          const next = triple(M0[base][dB[i]], pre < 0 || dP[i] < 0 ? -1 : M1[pre][dP[i]], suf < 0 || dS[i] < 0 ? -1 : M2[suf][dS[i]]) * width + level;
          if (best[next] > cost && tent[next] > cost) { tent[next] = cost; buckets[cost].push(next); }
        }
      }
      exact = c;
    }
    return finishClosure(best, known, exact, full, { dB, dP, dS, dL, dC, dT }, 0);

    function finishClosure(best, known, exact, full, { dB, dP, dS, dL, dC, dT }, native) {
      const unknown = full ? Infinity : exact + 1;
      const fits = (t, vals) => (vals[0] == null || t % nb === vals[0]) &&
        (vals[1] == null || Math.floor(t / nb) % np - 1 === vals[1]) &&
        (vals[2] == null || Math.floor(t / (nb * np)) - 1 === vals[2]);
      function cost(vals, low) {
        const level = Math.min(Math.max(low, 0), top);
        if (vals[0] != null && vals[1] != null && vals[2] != null) {
          const value = best[triple(vals[0], vals[1], vals[2]) * width + level];
          return value !== 255 && value < unknown ? value : unknown;
        }
        let least = unknown;
        for (const t of known) if (fits(t, vals)) {
          const value = best[t * width + level];
          if (value !== 255 && value < least) least = value;
        }
        return least;
      }
      return { cost, fits, triple, best, known, width, nb, np, ns, M0, M1, M2, exact, full, native, entries: { base: dB, prefix: dP, suffix: dS, level: dL, cost: dC, triple: dT } };
    }
  }

  // Relaxed distance from each result of `table` to the target: the ingredients still
  // to add (`hits` marks results that already match). Indexed like `table.best`.
  // Returns null when the deadline passes.
  function awayTable(table, hits, top, depth, deadline) {
    if (table.native) {
      const answer = K.away(table.native, hits, top, depth, deadline);
      if (answer) return answer;
      if (answer === false) return null;
    }
    const { width, nb, np, M0, M1, M2, entries } = table, total = entries.cost.length;
    const away = new Uint8Array(total).fill(255), awayBest = new Uint8Array(table.best.length).fill(255);
    const settle = (i, value) => {
      away[i] = value;
      for (let l = entries.level[i], t = entries.triple[i] * width; l >= 0; l--) if (awayBest[t + l] > value) awayBest[t + l] = value;
    };
    for (let i = 0; i < total; i++) if (hits[i]) settle(i, 0);
    for (let changed = true; changed;) {
      changed = false;
      for (let i = total - 1; i >= 0; i--) {
        if ((i & 63) === 0 && now() > deadline) return null;
        const base = entries.base[i], pre = entries.prefix[i], suf = entries.suffix[i], level = entries.level[i], cost = entries.cost[i];
        const rowB = M0[base], rowP = pre < 0 ? null : M1[pre], rowS = suf < 0 ? null : M2[suf];
        const { base: eB, prefix: eP, suffix: eS, level: eL, cost: eC } = entries;
        let value = away[i];
        for (let j = 0; j < total; j++) {
          const other = eC[j];
          if (cost + other > depth || other >= value) break;
          const pj = eP[j], sj = eS[j], bj = eB[j];
          const merged = Math.min(top, Math.min(level, eL[j]) + (base === bj ? 1 : 0));
          const next = awayBest[(((rowS === null || sj < 0 ? 0 : rowS[sj] + 1) * np + (rowP === null || pj < 0 ? 0 : rowP[pj] + 1)) * nb + rowB[bj]) * width + merged];
          if (next + other < value) value = next + other;
        }
        if (value < away[i]) { settle(i, value); changed = true; }
      }
    }
    return awayBest;
  }

module.exports = { closure, awayTable };
