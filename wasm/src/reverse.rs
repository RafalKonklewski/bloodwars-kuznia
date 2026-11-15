//! Search from the target down (formerly `reverseSearch` in planner.js): the goal is split
//! into the pairs of goals the tables allow, until every open goal is an owned piece, an
//! offer or a purchase from the catalogue. Bounds from per-axis relaxations and from the
//! joint table of owned pieces prune it; dead states are remembered.

use crate::core::Closure;
use crate::ctx::Ctx;
use crate::host::now;
use crate::long::{Item, Target};
use crate::plan::{matches, sig, Plan, Sig};
use crate::table;
use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::rc::Rc;

const INF: f64 = f64::INFINITY;
type Pair = (Option<i32>, Option<i32>);

#[derive(Clone, Copy, Debug)]
pub struct Offer { pub item: Item, pub price: f64, pub quantity: usize }

pub struct Config {
    pub offers: Vec<Offer>,
    pub catalogue: bool,
    pub purchase_level: u8,
    pub max_leaves: usize,
    pub max_buys: usize,
    pub table_time: f64,
}

struct Projection { values: Vec<i32>, all_pairs: Vec<(i32, i32, i32)>, by_result: HashMap<i32, Vec<Pair>>, unconstrained: Vec<Pair> }

impl Projection {
    fn new(size: usize, matrix: &[u8], affix: bool) -> Projection {
        let mut values: Vec<i32> = (0..size as i32).collect();
        if affix { values.insert(0, -1); }
        let mut by_result: HashMap<i32, Vec<Pair>> = values.iter().map(|&v| (v, Vec::new())).collect();
        let mut all_pairs = Vec::new();
        for &a in &values { for &b in &values {
            let output = if a < 0 || b < 0 { -1 } else { matrix[a as usize * size + b as usize] as i32 };
            if a <= b { all_pairs.push((a, b, output)); }
            if output != -1 { by_result.get_mut(&output).unwrap().push((Some(a), Some(b))); }
        }}
        if affix { by_result.insert(-1, vec![(Some(-1), None), (None, Some(-1))]); }
        let unconstrained = if affix { vec![(None, None)] } else { all_pairs.iter().map(|&(a, b, _)| (Some(a), Some(b))).collect() };
        Projection { values, all_pairs, by_result, unconstrained }
    }
    fn inverse(&self, result: Option<i32>) -> &[Pair] {
        match result { None => &self.unconstrained, Some(r) => self.by_result.get(&r).map_or(&[][..], |v| v) }
    }
}

/// A relaxation for one axis: every seed reusable, other axes ignored.
struct Least { costs: Vec<f64>, best: f64 }
impl Least {
    fn new(p: &Projection, seeds: &[(i32, f64)]) -> Least {
        let mut costs = vec![INF; p.values.len() + 1];
        for &(value, cost) in seeds { let k = (value + 1) as usize; costs[k] = costs[k].min(cost); }
        let mut changed = true;
        while changed {
            changed = false;
            for &(a, b, output) in &p.all_pairs {
                let sum = costs[(a + 1) as usize] + costs[(b + 1) as usize];
                if sum < costs[(output + 1) as usize] { costs[(output + 1) as usize] = sum; changed = true; }
            }
        }
        let best = costs.iter().copied().fold(INF, f64::min);
        Least { costs, best }
    }
    fn get(&self, value: Option<i32>) -> f64 {
        match value { None => self.best, Some(v) => self.costs.get((v + 1) as usize).copied().unwrap_or(INF) }
    }
}

struct Group { item: Item, price: f64, entries: Vec<usize>, left: usize }

fn group_stock(entries: &[(Item, f64, usize, usize)], key: impl Fn(&Item, f64) -> (Sig, u64), limit: usize) -> Vec<Group> {
    let mut index: HashMap<(Sig, u64), usize> = HashMap::new();
    let mut out: Vec<Group> = Vec::new();
    for &(item, price, quantity, id) in entries {
        let g = *index.entry(key(&item, price)).or_insert_with(|| { out.push(Group { item, price, entries: Vec::new(), left: 0 }); out.len() - 1 });
        out[g].left = (out[g].left + quantity).min(limit);
        out[g].entries.push(id);
    }
    out
}

struct Goal {
    id: usize,
    vals: [Option<i32>; 3],
    low: i64,
    high: i64,
    own: f64,
    leaves: f64,
    buys: f64,
    price: f64,
    owned: Vec<usize>,
    market: Vec<usize>,
    from_catalogue: bool,
}

struct Recipe { left: usize, right: usize, leaves: f64, buys: f64, price: f64 }

#[derive(Clone, Copy, Debug, PartialEq)]
enum What { Own(usize), Buy { offer: i32, item: Item, price: Option<f64> } }

#[derive(Clone, Copy)]
struct Node { kids: Option<(usize, usize)>, what: Option<What> }

pub struct Limits {
    pub merges: usize,
    pub min_buys: usize,
    pub buy_limit: usize,
    pub max_price: f64,
    pub deadline: f64,
    pub state_end: usize,
}

impl Limits {
    pub fn new(merges: usize, deadline: f64, state_end: usize) -> Limits {
        Limits { merges, min_buys: 0, buy_limit: 0, max_price: INF, deadline, state_end }
    }
}

struct Find {
    dead: HashSet<u128>,
    interrupted: bool,
    calls: u32,
    owned_left: usize,
    nodes: Vec<Node>,
    deadline: f64,
    state_end: usize,
    buy_limit: i64,
    min_buys: i64,
}

pub struct Reverse {
    axes: [Projection; 3],
    owned: Vec<Group>,
    market: Vec<Group>,
    market_size: usize,
    possible_leaves: f64,
    floor: f64,
    ceiling: f64,
    free_quality: bool,
    goals: Vec<Goal>,
    goal_index: HashMap<([Option<i32>; 3], i64, i64), usize>,
    recipe_cache: HashMap<usize, Rc<Vec<Recipe>>>,
    cached_recipes: usize,
    least_leaves: [Least; 3],
    least_buys: [Least; 3],
    least_price: [Least; 3],
    shopping: bool,
    level_cap: usize,
    own_cap: usize,
    own_tables: [Option<Rc<Closure>>; 4],
    table_time: f64,
    catalogue: bool,
    purchase_level: u8,
    max_buys: f64,
    stock_len: usize,
    first_offer: Vec<i32>,
}

impl Reverse {
    pub fn new(ctx: &Ctx, target: &Target, c: Config) -> Reverse {
        let t = &ctx.t;
        let axes = [
            Projection::new(t.nb, &t.m0, false),
            Projection::new(t.np - 1, &t.m1, true),
            Projection::new(t.ns - 1, &t.m2, true),
        ];
        let stock = &ctx.stock;
        let owned_entries: Vec<(Item, f64, usize, usize)> = stock.iter().enumerate().map(|(i, x)| (*x, 0.0, 1, i)).collect();
        let owned = group_stock(&owned_entries, |x, _| (sig(x), 0), c.max_leaves);
        let offer_entries: Vec<(Item, f64, usize, usize)> = c.offers.iter().enumerate().map(|(i, o)| (o.item, o.price, o.quantity, i)).collect();
        let mut market = group_stock(&offer_entries, |x, p| (sig(x), p.to_bits()), c.max_buys);
        market.sort_by(|a, b| a.price.partial_cmp(&b.price).unwrap());
        let first_offer = market.iter().map(|g| g.entries[0] as i32).collect();
        let market_size: usize = market.iter().map(|g| g.left).sum();
        let possible_leaves = c.max_leaves.min(stock.len() + if c.catalogue { c.max_buys } else { c.max_buys.min(market_size) }) as f64;
        let mut levels: Vec<f64> = stock.iter().map(|x| x.level as f64).chain(c.offers.iter().map(|o| o.item.level as f64)).collect();
        if c.catalogue { levels.push(c.purchase_level as f64); }
        let floor = levels.iter().copied().fold(INF, f64::min);
        let ceiling = levels.iter().copied().fold(-INF, f64::max);
        let free_quality = possible_leaves < 1.0 || ceiling + possible_leaves.log2().floor() <= 17.0;
        let seed = |p: &Projection, i: usize, owned_cost: f64, offer_cost: &dyn Fn(f64) -> f64| -> Vec<(i32, f64)> {
            let mut s: Vec<(i32, f64)> = owned.iter().map(|g| (g.item.vals[i], owned_cost)).collect();
            s.extend(market.iter().map(|g| (g.item.vals[i], offer_cost(g.price))));
            if c.catalogue { s.extend(p.values.iter().map(|&v| (v, offer_cost(0.0)))); }
            s
        };
        let make = |owned_cost: f64, offer_cost: &dyn Fn(f64) -> f64| -> [Least; 3] {
            [0, 1, 2].map(|i| Least::new(&axes[i], &seed(&axes[i], i, owned_cost, offer_cost)))
        };
        let least_leaves = make(1.0, &|_| 1.0);
        let least_buys = make(0.0, &|_| 1.0);
        let least_price = make(0.0, &|p| p);
        Reverse {
            axes, owned, market, market_size, possible_leaves, floor, ceiling, free_quality,
            goals: Vec::new(), goal_index: HashMap::new(), recipe_cache: HashMap::new(), cached_recipes: 0,
            least_leaves, least_buys, least_price,
            shopping: c.max_buys > 0, level_cap: (target.min_level as usize).min(17), own_cap: c.max_leaves.min(stock.len()),
            own_tables: [None, None, None, None], table_time: c.table_time, catalogue: c.catalogue, purchase_level: c.purchase_level,
            max_buys: c.max_buys as f64, stock_len: stock.len(), first_offer,
        }
    }

    /// Owned-only joint bound. A goal that names an affix can only use items that carry
    /// it, so each requirement mask gets its own (smaller) table, built on demand.
    fn own_cost(&mut self, ctx: &Ctx, vals: &[Option<i32>; 3], low: i64) -> f64 {
        let mask = (vals[1].is_some_and(|v| v >= 0) as usize) | ((vals[2].is_some_and(|v| v >= 0) as usize) << 1);
        if self.own_tables[mask].is_none() {
            let items: Vec<Item> = self.owned.iter().map(|g| g.item)
                .filter(|x| (mask & 1 == 0 || x.vals[1] >= 0) && (mask & 2 == 0 || x.vals[2] >= 0)).collect();
            self.own_tables[mask] = Some(Rc::new(table::build(&ctx.t, &items, self.level_cap, self.own_cap, self.table_time)));
        }
        table::cost(&ctx.t, self.own_tables[mask].as_ref().unwrap(), vals, low)
    }

    fn goal(&mut self, ctx: &Ctx, vals: [Option<i32>; 3], low: i64, high: i64) -> usize {
        if let Some(&g) = self.goal_index.get(&(vals, low, high)) { return g; }
        let accepts = |item: &Item| (item.level as i64) >= low && (item.level as i64) <= high && (0..3).all(|i| vals[i].map_or(true, |v| item.vals[i] == v));
        let quality_bound = if (high as f64) < self.floor || low > high { INF } else { 2f64.powf((low as f64 - self.ceiling).max(0.0)) };
        let available: Vec<usize> = (0..self.owned.len()).filter(|&g| accepts(&self.owned[g].item)).collect();
        let listed: Vec<usize> = (0..self.market.len()).filter(|&g| accepts(&self.market[g].item)).collect();
        let pl = self.purchase_level as i64;
        let from_catalogue = self.catalogue && pl >= low && pl <= high;
        let own = if quality_bound == INF { INF } else { self.own_cost(ctx, &vals, low) };
        let mut leaves = quality_bound
            .max(if !available.is_empty() || !listed.is_empty() || from_catalogue { 1.0 } else { 2.0 })
            .max(if self.shopping { 1.0 } else { own });
        let mut buys = if own == INF { 1.0 } else { 0.0 };
        let mut price: f64 = -INF;
        for i in 0..3 {
            leaves = leaves.max(self.least_leaves[i].get(vals[i]));
            buys = f64::max(buys, self.least_buys[i].get(vals[i]));
            price = price.max(self.least_price[i].get(vals[i]));
        }
        let id = self.goals.len();
        let own = if own < leaves { leaves } else { own };
        self.goals.push(Goal { id, vals, low, high, own, leaves, buys, price, owned: available, market: listed, from_catalogue });
        self.goal_index.insert((vals, low, high), id);
        id
    }

    fn root_goal(&mut self, ctx: &Ctx, wanted: &Target) -> usize { self.goal(ctx, wanted.vals, wanted.min_level as i64, 17) }

    pub fn lower_bound(&mut self, ctx: &Ctx, wanted: &Target) -> f64 {
        let g = self.root_goal(ctx, wanted);
        self.goals[g].leaves - 1.0
    }

    fn stop(&self, ctx: &mut Ctx, f: &mut Find) -> bool {
        let time = now();
        ctx.report(time, false);
        f.interrupted |= time >= f.deadline || ctx.states >= f.state_end;
        f.interrupted
    }

    fn recipes(&mut self, ctx: &mut Ctx, f: &mut Find, wanted: usize) -> Rc<Vec<Recipe>> {
        if let Some(r) = self.recipe_cache.get(&wanted) { return r.clone(); }
        let mut result = Vec::new();
        let mut seen = HashSet::new();
        let (w_vals, w_low, w_high) = (self.goals[wanted].vals, self.goals[wanted].low, self.goals[wanted].high);
        let quality_ignored = self.free_quality && w_low == 0 && w_high == 17;
        let bases: Vec<Pair> = if quality_ignored && w_vals[0].is_none() { vec![(None, None)] } else { self.axes[0].inverse(w_vals[0]).to_vec() };
        let prefixes = self.axes[1].inverse(w_vals[1]).to_vec();
        let suffixes = self.axes[2].inverse(w_vals[2]).to_vec();
        let mut attempts = 0u32;
        for &(a, b) in &bases {
            if let (Some(x), Some(y)) = (a, b) { if x > y { continue; } }
            let bonus = (a == b) as i64;
            let low = (w_low - bonus).max(0);
            let high = (w_high - bonus).min(16);
            if !quality_ignored && low > high { continue; }
            // At least one child supplies the minimum level, and two level 17 items are illegal.
            let windows: Vec<(i64, i64, i64, i64)> = if quality_ignored { vec![(0, 17, 0, 17)] } else { vec![(low, high, low, 17), (high + 1, 17, low, high)] };
            for &(ap, bp) in &prefixes { for &(as_, bs) in &suffixes { for &(al, ah, bl, bh) in &windows {
                attempts += 1;
                if (attempts & 127) == 0 && self.stop(ctx, f) { return Rc::new(result); }
                let left = self.goal(ctx, [a, ap, as_], al, ah);
                let right = self.goal(ctx, [b, bp, bs], bl, bh);
                let leaves = self.goals[left].leaves + self.goals[right].leaves;
                let buys = self.goals[left].buys + self.goals[right].buys;
                if leaves > self.possible_leaves || buys > self.max_buys { continue; }
                if !seen.insert((left.min(right), left.max(right))) { continue; }
                result.push(Recipe { left, right, leaves, buys, price: self.goals[left].price + self.goals[right].price });
            }}}
        }
        result.sort_by(|a, b| a.leaves.partial_cmp(&b.leaves).unwrap().then(a.buys.partial_cmp(&b.buys).unwrap()).then(a.price.partial_cmp(&b.price).unwrap_or(std::cmp::Ordering::Equal)));
        let result = Rc::new(result);
        if self.cached_recipes + result.len() < 40000 {
            self.cached_recipes += result.len();
            self.recipe_cache.insert(wanted, result.clone());
        }
        result
    }

    fn order(&self, needs: &mut [(usize, usize)]) {
        needs.sort_by(|x, y| {
            let (a, b) = (&self.goals[x.0], &self.goals[y.0]);
            b.leaves.partial_cmp(&a.leaves).unwrap().then(a.owned.len().cmp(&b.owned.len())).then(a.id.cmp(&b.id))
        });
    }

    fn key(&self, needs: &[(usize, usize)], remaining: i64, buys: i64, money: f64) -> u128 {
        let mut h1 = DefaultHasher::new();
        let mut h2 = DefaultHasher::new();
        2u8.hash(&mut h2);
        for h in [&mut h1, &mut h2] {
            for n in needs { n.0.hash(h); }
            usize::MAX.hash(h);
            remaining.hash(h);
            for g in &self.owned { g.left.hash(h); }
            for g in &self.market { g.left.hash(h); }
            buys.hash(h);
            money.to_bits().hash(h);
        }
        ((h1.finish() as u128) << 64) | h2.finish() as u128
    }

    fn visit(&mut self, ctx: &mut Ctx, f: &mut Find, needs: &[(usize, usize)], remaining: i64, buys: i64, money: f64) -> bool {
        f.calls = f.calls.wrapping_add(1);
        if f.interrupted || ((f.calls & 63) == 0 && self.stop(ctx, f)) { return false; }
        if needs.is_empty() { return f.buy_limit - buys >= f.min_buys && f.owned_left < self.stock_len; }
        let open = needs.len() as i64;
        if open > f.owned_left as i64 + buys || f.buy_limit - buys + open + remaining < f.min_buys { return false; }
        let remaining = remaining.min(f.owned_left as i64 + buys - open);
        let (mut minimum_merges, mut minimum_buys, mut minimum_price) = (0.0, 0.0, 0.0);
        for &(g, _) in needs {
            let goal = &self.goals[g];
            minimum_merges += goal.leaves - 1.0;
            minimum_buys += goal.buys;
            minimum_price += goal.price;
        }
        if self.shopping {
            // Only `buys` of the open goals can contain a purchase. Every other one has to
            // come from owned stock alone, where the joint bound applies.
            let (mut forced, mut total) = (0i64, 0.0);
            let mut savings = Vec::new();
            for &(g, _) in needs {
                let goal = &self.goals[g];
                if goal.own == INF { forced += 1; total += goal.leaves - 1.0; }
                else { total += goal.own - 1.0; if goal.own > goal.leaves { savings.push(goal.own - goal.leaves); } }
            }
            if forced > buys { return false; }
            if !savings.is_empty() && buys > forced {
                savings.sort_by(|a, b| b.partial_cmp(a).unwrap());
                for s in savings.iter().take((buys - forced) as usize) { total -= s; }
            }
            if total > remaining as f64 { return false; }
        }
        if minimum_merges > remaining as f64 || minimum_buys > buys as f64 || minimum_price > money { return false; }
        let key = self.key(needs, remaining, buys, money);
        if f.dead.contains(&key) { return false; }
        if ctx.states >= f.state_end { f.interrupted = true; return false; }
        ctx.states += 1;
        let (goal, node) = needs[0];
        let rest = &needs[1..];
        f.nodes[node].kids = None;
        for k in 0..self.goals[goal].owned.len() {
            let g = self.goals[goal].owned[k];
            if self.owned[g].left == 0 { continue; }
            self.owned[g].left -= 1;
            f.nodes[node].what = Some(What::Own(self.owned[g].entries[self.owned[g].left]));
            f.owned_left -= 1;
            let found = self.visit(ctx, f, rest, remaining, buys, money);
            f.owned_left += 1;
            self.owned[g].left += 1;
            if found { return true; }
            if f.interrupted { return false; }
        }
        if buys > 0 && node != 0 {
            for k in 0..self.goals[goal].market.len() {
                let g = self.goals[goal].market[k];
                if self.market[g].left == 0 || self.market[g].price > money { continue; }
                self.market[g].left -= 1;
                let price = self.market[g].price;
                f.nodes[node].what = Some(What::Buy { offer: self.first_offer[g], item: self.market[g].item, price: Some(price) });
                let found = self.visit(ctx, f, rest, remaining, buys - 1, money - price);
                self.market[g].left += 1;
                if found { return true; }
                if f.interrupted { return false; }
            }
            if self.goals[goal].from_catalogue {
                let v = self.goals[goal].vals;
                let item = Item { vals: [v[0].unwrap_or(0), v[1].unwrap_or(-1), v[2].unwrap_or(-1)], level: self.purchase_level };
                f.nodes[node].what = Some(What::Buy { offer: -1, item, price: None });
                if self.visit(ctx, f, rest, remaining, buys - 1, money) { return true; }
            }
        }
        if remaining > 0 {
            let recipes = self.recipes(ctx, f, goal);
            let goal_leaves = self.goals[goal].leaves;
            let goal_buys = self.goals[goal].buys;
            let goal_price = self.goals[goal].price;
            let mut tried = 0u32;
            for pair in recipes.iter() {
                tried += 1;
                if f.interrupted || ((tried & 127) == 0 && self.stop(ctx, f)) { return false; }
                if pair.leaves - goal_leaves + minimum_merges > remaining as f64
                    || pair.buys - goal_buys + minimum_buys > buys as f64
                    || pair.price - goal_price + minimum_price > money { continue; }
                let mark = f.nodes.len();
                f.nodes.push(Node { kids: None, what: None });
                f.nodes.push(Node { kids: None, what: None });
                f.nodes[node].kids = Some((mark, mark + 1));
                let mut next: Vec<(usize, usize)> = Vec::with_capacity(rest.len() + 2);
                next.extend_from_slice(rest);
                next.push((pair.left, mark));
                next.push((pair.right, mark + 1));
                self.order(&mut next);
                if self.visit(ctx, f, &next, remaining - 1, buys, money) { return true; }
                f.nodes.truncate(mark);
            }
        }
        // A longer time budget should not grow the cache beyond the previous search limit.
        if !f.interrupted && f.dead.len() < 700_000 { f.dead.insert(key); }
        false
    }

    fn rebuild(&self, ctx: &Ctx, f: &Find, node: usize) -> Plan {
        let n = f.nodes[node];
        if let Some((a, b)) = n.kids {
            let left = self.rebuild(ctx, f, a);
            let right = self.rebuild(ctx, f, b);
            return Plan::join(&ctx.t, &left, &right).expect("Nie udało się potwierdzić receptury z tabel R21.");
        }
        match n.what.expect("leaf") {
            What::Own(i) => Plan::own(&ctx.stock, i),
            What::Buy { offer, item, price } => Plan::buy(item, offer, price),
        }
    }

    /// The plan with at most `merges` merges and between `min_buys` and `buy_limit`
    /// purchases costing at most `max_price`. Returns (plan, complete): without a plan,
    /// `complete` means none exists within the limits.
    pub fn find(&mut self, ctx: &mut Ctx, wanted: &Target, l: &Limits) -> (Option<Plan>, bool) {
        let goal_node = self.root_goal(ctx, wanted);
        let cheapest_offer = if self.catalogue { 0.0 } else { self.market.first().map_or(INF, |g| g.price) };
        let merges = (l.merges as f64).min((self.stock_len + l.buy_limit) as f64 - 1.0).min(self.possible_leaves - 1.0);
        let mut f = Find {
            dead: HashSet::new(), interrupted: false, calls: 0, owned_left: self.stock_len, nodes: vec![Node { kids: None, what: None }],
            deadline: l.deadline, state_end: l.state_end, buy_limit: l.buy_limit as i64, min_buys: l.min_buys as i64,
        };
        let g = &self.goals[goal_node];
        if g.leaves - 1.0 > merges || g.buys > l.buy_limit as f64 || g.price > l.max_price || self.stock_len == 0
            || (l.min_buys > 0 && (l.min_buys as f64 * cheapest_offer > l.max_price || (!self.catalogue && l.min_buys > self.market_size))) {
            return (None, true);
        }
        if self.stop(ctx, &mut f) || !self.visit(ctx, &mut f, &[(goal_node, 0)], merges as i64, l.buy_limit as i64, l.max_price) {
            return (None, !f.interrupted);
        }
        let plan = self.rebuild(ctx, &f, 0);
        assert!(matches(&plan.item, wanted), "Wynik receptury nie spełnia wybranego celu.");
        (Some(plan), true)
    }
}

pub struct Shortest { pub plan: Option<Plan>, pub complete: bool, pub through: i64 }

/// The shortest plan within `maximum` merges, by halving the limit between a proven
/// `through` and the best plan so far.
pub fn shortest(ctx: &mut Ctx, reverse: &mut Reverse, target: &Target, maximum: usize, limits: &Limits, through: i64, initial: Option<Plan>) -> Shortest {
    let maximum_i = maximum as i64;
    let bound = reverse.lower_bound(ctx, target) - 1.0;
    let mut through = through.max(if bound.is_finite() { (bound as i64).min(maximum_i) } else { maximum_i });
    let mut plan = initial;
    let quick = (through + 1).max(2);
    if plan.is_none() && quick < maximum_i && quick <= 3 {
        let time = now();
        let l = Limits { merges: quick as usize, deadline: time + (limits.deadline - time) * 0.22, ..*limits };
        let (p, complete) = reverse.find(ctx, target, &l);
        if complete && p.is_none() { through = quick; }
        plan = p;
    }
    if plan.is_none() && through < maximum_i {
        let (p, complete) = reverse.find(ctx, target, &Limits { merges: maximum, ..*limits });
        match p {
            None => return Shortest { plan: None, complete, through: if complete { maximum_i } else { through } },
            Some(p) => plan = Some(p),
        }
    }
    let Some(mut best) = plan else { return Shortest { plan: None, complete: true, through: maximum_i } };
    while through < best.count as i64 - 2 {
        let mid = (through + best.count as i64 - 1).div_euclid(2);
        let (p, complete) = reverse.find(ctx, target, &Limits { merges: mid as usize, ..*limits });
        if !complete { return Shortest { plan: Some(best), complete: false, through }; }
        match p { Some(p) => best = p, None => through = mid }
    }
    Shortest { plan: Some(best), complete: true, through }
}

impl Clone for Limits {
    fn clone(&self) -> Self { *self }
}
impl Copy for Limits {}
