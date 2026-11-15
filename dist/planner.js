(function (root) {
  'use strict';
  // The planner runs in Rust (wasm/src/planner.rs and the modules it uses), through
  // kernels.js. This file only prepares the inputs, turns the plans the Rust side returns
  // (post-order over the stock) into the objects the page shows, and checks each of them
  // on the R21 tables. Text parsing of offers and the purchase summary stay here.
  const F = root.Forge || require('./engine.js');
  const Kernels = root.ForgeKernels || require('./kernels.js');
  const blocksOf = slot => F.tables[slot].blocks;

  function parseOffers(text) {
    const offers = [], rejected = [];
    String(text).split(/\r?\n/).forEach((line, i) => {
      if (!line.trim()) return;
      try {
        const [name, priceText, quantityText = '1', ...extra] = line.split(line.includes('|') ? '|' : '\t').map(x => x.trim());
        const digits = (priceText || '').replace(/\s/g, '');
        const price = Number(digits), quantity = Number(quantityText);
        if (extra.length || !/^\d+$/.test(digits) || price > 1e12 || !/^\d+$/.test(quantityText) || quantity < 1 || quantity > 999) {
          throw new Error('Wpisz nazwę, całkowitą cenę za sztukę i opcjonalnie liczbę sztuk (1–999).');
        }
        const item = F.parseItem(name);
        if (item.level > 17) throw new Error('Ten poziom jakości jest poza zakresem łączeń.');
        offers.push({ item, price, quantity });
      } catch (error) {
        rejected.push({ line: i + 1, text: line, reason: error.message });
      }
    });
    return { offers, rejected };
  }

  // A plan from the Rust side: `o` is the post-order (leaf >= 0 = index into `stock`,
  // -1 = merge of the two values before it, -2 - k = purchase k of `b`), `b` the
  // purchases as [offer (-1 = catalogue), base, prefix, suffix, level, price].
  // Every merge is redone with the R21 tables; a plan that fails them is an error.
  function decode(encoded, stock, offers, target) {
    const stack = [];
    for (const value of encoded.o) {
      if (value >= 0) {
        const item = stock[value];
        stack.push({ ...item, count: 1, used: [item.id], purchases: 0, cost: 0 });
      } else if (value === -1) {
        const right = stack.pop(), left = stack.pop();
        const item = left && right && F.merge(left, right);
        if (!item) throw new Error('Nie udało się potwierdzić receptury z tabel R21.');
        stack.push({ ...item, children: [left, right], count: left.count + right.count, used: [...left.used, ...right.used], purchases: left.purchases + right.purchases, cost: left.cost + right.cost });
      } else {
        const [offer, base, prefix, suffix, level, price] = encoded.b[-2 - value];
        const item = offer >= 0
          ? { ...offers[offer].item, id: '', purchase: true, price: offers[offer].price }
          : { slot: target.slot, vals: [base, prefix, suffix], level, legendary: target.legendary, purchase: true };
        stack.push({ ...item, count: 1, used: [], purchases: 1, cost: offer >= 0 ? price : 0 });
      }
    }
    if (stack.length !== 1) throw new Error('Uszkodzony plan z planera.');
    return stack[0];
  }
  const decodePlan = (encoded, stock, offers, target) => {
    const plan = decode(encoded, stock, offers, target);
    if (!F.matches(plan, target)) throw new Error('Wynik receptury nie spełnia wybranego celu.');
    return plan;
  };
  const decodeNearest = (n, stock, target) => n && {
    closest: n.closest.map(p => decode(p, stock, [], target)),
    closestPrefix: n.closestPrefix && decode(n.closestPrefix, stock, [], target),
    closestSuffix: n.closestSuffix && decode(n.closestSuffix, stock, [], target)
  };

  const compatibleWith = target => item => item.slot === target.slot && item.legendary === target.legendary && item.level <= 17;

  // The whole planner. Options: budget (ms), maxLeaves, buyLimit, stateLimit, offers (an
  // array, or absent for the catalogue), purchaseLevel, room, threads, sharedBest
  // (Int32Array pair shared with helper threads). `progress` hears partial results.
  function searchPlans(inventory, target, options = {}, progress = () => {}) {
    const compatible = compatibleWith(target);
    const stock = [...new Map(inventory.filter(x => !x.protected && compatible(x)).map(x => [x.id, x])).values()];
    const catalogue = !Array.isArray(options.offers);
    const buyLimit = Math.min(3, Math.max(0, options.buyLimit ?? 1));
    const offers = buyLimit && !catalogue ? options.offers.filter(x => compatible(x.item)) : [];
    const o = {
      budget: options.budget ?? 2000, maxLeaves: options.maxLeaves ?? 250, buyLimit, stateLimit: options.stateLimit ?? 180000,
      purchaseLevel: options.purchaseLevel ?? 1, room: options.room, threads: options.threads || 1
    };
    const onProgress = message => {
      if (message.plans) message.plans = message.plans.map(p => decodePlan(p, stock, offers, target));
      if (message.nearest) message.nearest = decodeNearest(message.nearest, stock, target);
      progress(message);
    };
    const r = Kernels.search(blocksOf(target.slot), stock, catalogue ? null : offers, target, o, { shared: options.sharedBest || null, progress: onProgress });
    const plan = p => decodePlan(p, stock, offers, target);
    const shopping = r.shopping.map(plan);
    return {
      owned: r.owned.map(plan),
      alternatives: r.alternatives.map(a => ({ plan: plan(a.plan), spared: { slot: target.slot, vals: a.spared.slice(0, 3), level: a.spared[3], legendary: target.legendary }, extra: a.extra })),
      shopping, ...decodeNearest({ closest: r.closest, closestPrefix: r.closestPrefix, closestSuffix: r.closestSuffix }, stock, target),
      shortestOwned: r.shortestOwned, ownedComplete: r.ownedComplete, ownedThrough: r.ownedThrough, shoppingComplete: r.shoppingComplete,
      cheapest: r.cheapest >= 0 ? shopping[r.cheapest] : null, cheapestCertified: r.cheapestCertified,
      eligible: r.eligible, offers: r.offers, catalogue: r.catalogue, states: r.states, maxMerges: r.maxMerges, elapsed: r.elapsed
    };
  }

  // The quick first pass alone (every tree of up to five pieces), as `Forge.searchPlans`.
  function quickSearch(inventory, target, options = {}) {
    const keepNearby = !!options.includeNearby, compatible = compatibleWith(target);
    const stock = inventory.filter(a => !a.protected && compatible(a));
    const r = Kernels.quick(blocksOf(target.slot), stock, target, {
      maxLeaves: options.maxLeaves || 4, budget: options.budget || 7000, stateLimit: options.stateLimit || 75000,
      includeNearby: keepNearby, shopping: !!options.shopping, shoppingBudget: options.shoppingBudget, purchaseLevel: options.purchaseLevel ?? 1
    });
    return {
      ...r,
      owned: r.owned.map(p => decodePlan(p, stock, [], target)),
      shopping: r.shopping.map(p => decodePlan(p, stock, [], target)),
      closest: r.closest.map(p => decode(p, stock, [], target))
    };
  }

  // Count-aware lower bound on prefix and suffix together: the fewest ingredients it
  // allows, Infinity when even it cannot reach the target, or null.
  function scarceBound(stock, target, limit, deadline) {
    const value = Kernels.scarce(blocksOf(target.slot), stock, target, limit, deadline);
    return value === -2 ? Infinity : value < 0 ? null : value;
  }

  // A plan from the post-order of the Rust long search (leaf = index into `stock`,
  // -1 = merge of the two before it), checked on the R21 tables like every other plan.
  function fromPostorder(stock, order, target) {
    const stack = [], used = new Set();
    for (const value of order) {
      if (value >= 0) {
        const item = stock[value];
        if (!item || used.has(item.id)) return null;
        used.add(item.id);
        stack.push({ ...item, count: 1, used: [item.id], purchases: 0, cost: 0 });
        continue;
      }
      const right = stack.pop(), left = stack.pop();
      const item = left && right && F.merge(left, right);
      if (!item) return null;
      stack.push({ ...item, children: [left, right], count: left.count + right.count, used: [...left.used, ...right.used], purchases: 0, cost: 0 });
    }
    return stack.length === 1 && F.matches(stack[0], target) ? stack[0] : null;
  }

  // Long plans alone (wasm/src/long.rs), for the helper threads: the target-down builder
  // with short restarts, every plan repaired by solving its subtrees exactly, and rebuilds
  // of parts of the best plan. Runs until the deadline or until `floor` reaches the size
  // limit. Returns { plans } (shortest first), or null without the module.
  function longSearch(stock, target, { deadline, maxLeaves = 250, seed = 1, step = 1, bound = () => Infinity, floor = () => 0, onPlan = null } = {}) {
    if (!Kernels.hasLong() || !stock.length) return null;
    const b = blocksOf(target.slot);
    const nb = b.name.vocab.length, np = (b.prefix?.vocab.length || 0) + 1, ns = (b.suffix?.vocab.length || 0) + 1;
    const plans = [];
    const take = order => {
      const plan = fromPostorder(stock, order, target);
      if (plan && !plans.some(x => x.count <= plan.count)) { plans.push(plan); onPlan?.(plan); }
    };
    const last = Kernels.long(b, nb, np, ns, stock, target, { deadline, seed, step, maxLeaves, bound, floor, plan: take });
    if (last) take(last);
    return { plans: plans.sort((a, b) => a.count - b.count) };
  }

  function purchaseSummary(plan) {
    const byItem = new Map();
    for (const item of F.leaves(plan)) {
      if (!item.purchase) continue;
      const key = `${F.signature(item)}:${item.price ?? ''}`;
      if (!byItem.has(key)) byItem.set(key, { item, quantity: 0 });
      byItem.get(key).quantity++;
    }
    return [...byItem.values()];
  }

  const api = { searchPlans, quickSearch, parseOffers, purchaseSummary, scarceBound, longSearch, fromPostorder, decode, kernels: Kernels };
  root.ForgePlanner = api;
  if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
