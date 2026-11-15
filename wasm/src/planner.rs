//! The whole planner run (formerly `searchPlans` in planner.js): a quick first pass, the
//! exact search from the armory, long plans built from the target (`long.rs`), the narrow
//! search, proofs that nothing shorter exists, other combinations, purchases and the
//! closest results. Partial results go to the page as they come (`Ctx::tell`).

use crate::ctx::Ctx;
use crate::forward::{self, Options as Fwd};
use crate::host::now;
use crate::long::{self, Hooks, Item, Target, Tree};
use crate::plan::{distance, matches, opt_json, plans_json, sig, num, Plan, Sig};
use crate::quick::{self, QuickOptions};
use crate::reverse::{shortest, Config, Limits, Offer, Reverse};
use crate::scarce::{self, Bound};
use crate::table;
use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;

pub struct Options {
    pub budget: f64,
    pub max_leaves: usize,
    pub buy_limit: usize,
    pub state_limit: usize,
    /// `None`: purchases from the catalogue (no offers given).
    pub offers: Option<Vec<Offer>>,
    pub purchase_level: u8,
    pub room: Option<usize>,
    pub threads: u32,
}

pub struct Alternative { pub plan: Plan, pub spared: Item, pub extra: i64 }

pub struct Answer {
    pub owned: Vec<Plan>,
    pub alternatives: Vec<Alternative>,
    pub shopping: Vec<Plan>,
    pub closest: Vec<Plan>,
    pub closest_prefix: Option<Plan>,
    pub closest_suffix: Option<Plan>,
    pub shortest_owned: bool,
    pub owned_complete: bool,
    pub owned_through: i64,
    pub shopping_complete: bool,
    pub cheapest: Option<usize>,
    pub cheapest_certified: bool,
    pub eligible: usize,
    pub offers: usize,
    pub catalogue: bool,
    pub states: usize,
    pub max_merges: usize,
    pub elapsed: f64,
}

/// Bound of a long search: none, the best plan of any thread, or that plus one.
#[derive(Clone, Copy, PartialEq)]
enum LongBound { Any, Shared, SharedPlusOne }

struct LongRun { deadline: f64, max_leaves: usize, seed: u32, step: u32, bound: LongBound, floor: usize, publish: bool, share: bool }

impl LongRun {
    fn new(deadline: f64, max_leaves: usize) -> LongRun {
        LongRun { deadline, max_leaves, seed: 1, step: 1, bound: LongBound::Any, floor: 0, publish: false, share: false }
    }
}

struct Main {
    ctx: Ctx,
    target: Target,
    owned: Vec<Plan>,
    closest: Vec<Plan>,
    owned_through: i64,
    shared_plans_key: Option<(Vec<(Vec<Sig>, [i32; 3])>, i64)>,
    shared_nearest_key: Option<Vec<Option<(Sig, usize)>>>,
    settled_neighbors: HashSet<([Option<i32>; 3], u8)>,
    owned_reverse: Option<Reverse>,
    max_leaves: usize,
    max_merges: usize,
    room: usize,
    state_limit: usize,
    table_time: f64,
}

/// Plans with the same recipe once (the higher level kept), shortest first.
fn ranked(plans: Vec<Plan>) -> Vec<Plan> {
    let mut index: HashMap<(Vec<Sig>, [i32; 3]), usize> = HashMap::new();
    let mut out: Vec<Plan> = Vec::new();
    for plan in plans {
        match index.get(&plan.recipe_key()) {
            Some(&i) => { if plan.item.level > out[i].item.level { out[i] = plan; } }
            None => { index.insert(plan.recipe_key(), out.len()); out.push(plan); }
        }
    }
    out.sort_by(|a, b| a.count.cmp(&b.count).then(b.item.level.cmp(&a.item.level)));
    out
}

struct Nearest { closest: Vec<Plan>, prefix: Option<Plan>, suffix: Option<Plan> }

struct Hook<'a> { m: &'a mut Main, run: &'a LongRun, idx: &'a [usize], target: Target, plans: Vec<Plan> }

impl Hooks for Hook<'_> {
    fn now(&mut self) -> f64 { now() }
    fn bound(&mut self) -> usize {
        let b = match self.run.bound { LongBound::Any => f64::INFINITY, LongBound::Shared => self.m.ctx.shared_bound(), LongBound::SharedPlusOne => self.m.ctx.shared_bound() + 1.0 };
        if b.is_finite() && b > 0.0 { b as usize } else { usize::MAX }
    }
    // Polled often by the search: also the moment to report progress.
    fn floor(&mut self) -> usize { self.m.ctx.report(now(), false); self.run.floor }
    fn plan(&mut self, order: &[i32]) { self.take(order); }
}

impl Hook<'_> {
    /// A plan from the long search, checked on the tables like every other plan.
    fn take(&mut self, order: &[i32]) {
        let Some(tree) = Tree::from_postorder(order) else { return };
        let Some(plan) = self.m.plan_of(&tree, self.idx) else { return };
        if !matches(&plan.item, &self.target) || self.plans.iter().any(|x| x.count <= plan.count) { return; }
        if self.run.publish { self.m.ctx.publish(plan.count); }
        if self.run.share { self.m.share_plans(std::slice::from_ref(&plan)); }
        self.plans.push(plan);
    }
}

impl Main {
    fn plan_of(&self, tree: &Tree, idx: &[usize]) -> Option<Plan> {
        let mut used = HashSet::new();
        fn walk(m: &Main, tree: &Tree, idx: &[usize], used: &mut HashSet<usize>) -> Option<Plan> {
            match tree {
                Tree::Leaf(i) => { let s = *idx.get(*i)?; if !used.insert(s) { return None; } Some(Plan::own(&m.ctx.stock, s)) }
                Tree::Merge(a, b) => { let a = walk(m, a, idx, used)?; let b = walk(m, b, idx, used)?; Plan::join(&m.ctx.t, &a, &b) }
            }
        }
        walk(self, tree, idx, &mut used)
    }

    /// Long plans from real pieces (`long::search`) over the stock entries `idx`.
    /// Returns every better plan it found, shortest first.
    fn long_search(&mut self, idx: &[usize], target: &Target, run: &LongRun) -> Vec<Plan> {
        if idx.is_empty() { return Vec::new(); }
        let items: Vec<Item> = idx.iter().map(|&i| self.ctx.stock[i]).collect();
        let tables = self.ctx.t.clone();
        let o = long::Options { deadline: run.deadline, seed: run.seed, step: run.step, max_leaves: run.max_leaves.clamp(1, 250), ..long::Options::default() };
        let mut hook = Hook { m: self, run, idx, target: *target, plans: Vec::new() };
        let last = long::search(&tables, &items, target, &o, &mut hook);
        if let Some(tree) = last {
            let mut order = Vec::new();
            tree.postorder(&mut order);
            hook.take(&order);
        }
        let mut plans = hook.plans;
        plans.sort_by_key(|p| p.count);
        plans
    }

    fn all(&self) -> Vec<usize> { (0..self.ctx.stock.len()).collect() }

    fn share_plans(&mut self, extra: &[Plan]) {
        let mut list = extra.to_vec();
        list.extend(self.owned.iter().cloned());
        let mut best = ranked(list);
        best.truncate(6);
        let key = (best.iter().map(|p| p.recipe_key()).collect::<Vec<_>>(), self.owned_through);
        if best.is_empty() || self.shared_plans_key.as_ref() == Some(&key) { return; }
        self.shared_plans_key = Some(key);
        let mut s = String::from("\"plans\":");
        plans_json(&mut s, &best);
        let _ = write!(s, ",\"through\":{}", self.owned_through);
        self.ctx.tell(&s);
    }

    /// Closest results: one per distinct item, nearest first.
    fn rank_nearest(&self) -> Nearest {
        let t = &self.ctx.t;
        let mut sorted = self.closest.clone();
        sorted.sort_by(|a, b| distance(t, &a.item, &self.target).cmp(&distance(t, &b.item, &self.target)).then(a.count.cmp(&b.count)).then(b.item.level.cmp(&a.item.level)));
        let mut seen = HashSet::new();
        let nearest: Vec<Plan> = sorted.into_iter().filter(|p| seen.insert(p.item.vals)).collect();
        let pick = |k: usize| self.target.vals[k].and_then(|v| nearest.iter().find(|x| x.item.vals[k] == v).cloned());
        Nearest { prefix: pick(1), suffix: pick(2), closest: nearest.iter().take(9).cloned().collect() }
    }

    fn share_nearest(&mut self) {
        if !self.owned.is_empty() { return; }
        let n = self.rank_nearest();
        let key: Vec<Option<(Sig, usize)>> = n.closest.iter().map(Some).chain([n.prefix.as_ref(), n.suffix.as_ref()])
            .map(|x| x.map(|p| (sig(&p.item), p.count))).collect();
        if n.closest.is_empty() || self.shared_nearest_key.as_ref() == Some(&key) { return; }
        self.shared_nearest_key = Some(key);
        let mut s = String::from("\"nearest\":");
        nearest_json(&mut s, &n);
        let _ = write!(s, ",\"through\":{}", self.owned_through);
        self.ctx.tell(&s);
    }

    fn announce(&mut self, phase: &'static str) {
        // Every phase starts from what is proven so far; helpers may stop on it.
        self.ctx.publish_floor(self.owned_through + 2);
        self.share_plans(&[]);
        self.ctx.phase = Some(phase);
        self.ctx.report(now(), true);
    }

    fn reverse(&mut self) -> &mut Reverse {
        if self.owned_reverse.is_none() {
            let r = Reverse::new(&self.ctx, &self.target, Config { offers: Vec::new(), catalogue: false, purchase_level: 1, max_leaves: self.max_leaves, max_buys: 0, table_time: self.table_time });
            self.owned_reverse = Some(r);
        }
        self.owned_reverse.as_mut().unwrap()
    }

    fn reverse_find(&mut self, target: &Target, l: &Limits) -> (Option<Plan>, bool) {
        self.reverse();
        let mut r = self.owned_reverse.take().unwrap();
        let answer = r.find(&mut self.ctx, target, l);
        self.owned_reverse = Some(r);
        answer
    }

    fn reverse_lower_bound(&mut self, target: &Target) -> f64 {
        self.reverse();
        let mut r = self.owned_reverse.take().unwrap();
        let v = r.lower_bound(&self.ctx, target);
        self.owned_reverse = Some(r);
        v
    }

    /// Targets one step away (or with an axis left free), nearest first: every result the
    /// relaxation can reach, projected onto the axes the target fixes, plus the target with
    /// one axis left free. Each is then checked by the exact search.
    fn nearby_goals(&mut self, end: f64) -> Vec<(([Option<i32>; 3], u8), Target)> {
        let target = self.target;
        let free: Vec<Target> = neighbors(&self.ctx.t, &target).into_iter().filter(|g| (0..3).any(|i| g.vals[i].is_none() && target.vals[i].is_some())).collect();
        let top = (target.min_level as usize).min(17);
        let cap = self.max_leaves.min(self.ctx.stock.len()).min(250);
        let mut ring: Vec<Target> = Vec::new();
        if cap >= 1 {
            let table = table::build(&self.ctx.t, &self.ctx.stock, top, cap, ((end - now()) / 4.0).min(1500.0).max(1.0));
            let mut goals: Vec<(Target, i64, i32)> = Vec::new();
            let mut index: HashMap<([Option<i32>; 3], u8), usize> = HashMap::new();
            for i in 0..table.base.len() {
                let full = [table.base[i], table.prefix[i], table.suffix[i]];
                let vals = [0, 1, 2].map(|k| target.vals[k].map(|_| full[k]));
                let goal = Target { vals, min_level: target.min_level.min(table.level[i] as u8) };
                let gap = distance(&self.ctx.t, &Item { vals: full, level: table.level[i] as u8 }, &target);
                if gap == 0 { continue; }
                let key = (vals, goal.min_level);
                match index.get(&key) {
                    Some(&k) => { if table.cost[i] < goals[k].2 { goals[k] = (goal, gap, table.cost[i]); } }
                    None => { index.insert(key, goals.len()); goals.push((goal, gap, table.cost[i])); }
                }
            }
            // The relaxation reuses pieces freely, so it calls almost everything near the
            // target reachable. The tries are spread over the distances: the cheapest goal
            // at each distance first, then the next.
            goals.sort_by(|a, b| a.1.cmp(&b.1).then(a.2.cmp(&b.2)));
            let mut by_gap: Vec<(i64, Vec<Target>)> = Vec::new();
            for (goal, gap, _) in goals {
                match by_gap.last_mut() { Some((g, list)) if *g == gap => list.push(goal), _ => by_gap.push((gap, vec![goal])) }
            }
            by_gap.truncate(12);
            let mut round = 0;
            while ring.len() < 20 && by_gap.iter().any(|(_, l)| l.len() > round) {
                for (_, list) in &by_gap { if round < list.len() && ring.len() < 20 { ring.push(list[round]); } }
                round += 1;
            }
        }
        let mut ordered: Vec<Target> = ring.iter().take(4).copied().collect();
        ordered.extend(free);
        ordered.extend(ring.iter().skip(4).copied());
        // One per key, at the position of its first appearance, keeping the last value.
        let mut out: Vec<(([Option<i32>; 3], u8), Target)> = Vec::new();
        for goal in ordered {
            let key = (goal.vals, goal.min_level);
            match out.iter_mut().find(|x| x.0 == key) { Some(x) => x.1 = goal, None => out.push((key, goal)) }
        }
        out.retain(|(key, _)| !self.settled_neighbors.contains(key));
        out
    }

    /// Plans for nearby targets. A neighbour is done once solved or proven out of reach;
    /// otherwise a later pass tries it with more time. Returns true when one of them
    /// turned out to match the target itself.
    fn nearby_pass(&mut self, end: f64, owned_complete: &mut bool) {
        let goals = self.nearby_goals(end);
        let count = goals.len();
        for (i, (key, neighbor)) in goals.into_iter().enumerate() {
            let remaining = end - now();
            if remaining <= 0.0 { break; }
            let deadline = now() + remaining / (count - i) as f64;
            // Short plans come from the exact search; long ones (dozens of merges) only from
            // building down from the goal, so that gets the rest of the slice.
            let mut o = Fwd::new(self.max_leaves, now() + (deadline - now()) * 0.4);
            o.limit = 1;
            o.table_time = self.table_time.min(remaining / 4.0);
            o.room = self.room.min(400_000);
            let answer = forward::search(&mut self.ctx, &neighbor, &o);
            let mut plan = answer.plans.first().cloned();
            if plan.is_none() && !answer.complete && now() < deadline {
                let all = self.all();
                plan = self.long_search(&all, &neighbor, &LongRun::new(deadline, self.max_leaves)).into_iter().next();
            }
            if plan.is_none() && !answer.complete && now() < deadline
                && self.ctx.states < self.state_limit && self.reverse_lower_bound(&neighbor) <= self.max_merges as f64 {
                plan = self.reverse_find(&neighbor, &Limits::new(self.max_merges, deadline, self.state_limit)).0;
            }
            if plan.is_some() || answer.complete { self.settled_neighbors.insert(key); }
            let Some(plan) = plan else { continue };
            if matches(&plan.item, &self.target) {
                self.owned.push(plan);
                *owned_complete = false;
                self.share_plans(&[]);
                return;
            }
            self.closest.push(plan);
            self.share_nearest();
        }
    }
}

/// The target one step away on each fixed axis, or with an affix left free.
fn neighbors(t: &crate::core::Tables, target: &Target) -> Vec<Target> {
    let mut out = Vec::new();
    for i in 0..3 {
        let Some(value) = target.vals[i] else { continue };
        let count = crate::plan::vocab(t, i) as i32;
        let candidates: Vec<i32> = if value < 0 { vec![0, 1] } else { vec![value - 1, value + 1, value - 2, value + 2] };
        for c in candidates {
            if c >= 0 && c < count { let mut vals = target.vals; vals[i] = Some(c); out.push(Target { vals, ..*target }); }
        }
        if i > 0 { let mut vals = target.vals; vals[i] = None; out.push(Target { vals, ..*target }); }
    }
    out
}

fn nearest_json(s: &mut String, n: &Nearest) {
    s.push_str("{\"closest\":");
    plans_json(s, &n.closest);
    s.push_str(",\"closestPrefix\":");
    opt_json(s, n.prefix.as_ref());
    s.push_str(",\"closestSuffix\":");
    opt_json(s, n.suffix.as_ref());
    s.push('}');
}

/// The cheapest of each basket, fewest purchases first.
fn shopping_plans(plans: &[Plan]) -> Vec<Plan> {
    let mut keys = Vec::new();
    let mut out: Vec<Plan> = Vec::new();
    for plan in plans {
        let key = plan.basket_key();
        match keys.iter().position(|k| *k == key) {
            Some(i) => {
                let prev: &Plan = &out[i];
                if plan.count < prev.count || (plan.count == prev.count && plan.item.level > prev.item.level) { out[i] = plan.clone(); }
            }
            None => { keys.push(key); out.push(plan.clone()); }
        }
    }
    out.sort_by(|a, b| a.purchases.cmp(&b.purchases).then(a.count.cmp(&b.count)).then(a.cost.partial_cmp(&b.cost).unwrap()).then(b.item.level.cmp(&a.item.level)));
    out
}

pub fn search(tables: crate::core::Tables, stock: Vec<Item>, target: &Target, o: Options) -> Answer {
    let mut ctx = Ctx::new(tables, stock);
    let started = ctx.started;
    let budget = o.budget;
    // Up to the whole armory: long ladders can use a hundred pieces and more.
    let max_leaves = o.max_leaves.clamp(2, 250);
    let max_merges = max_leaves - 1;
    let buy_limit = o.buy_limit.min(3);
    let state_limit = o.state_limit;
    let catalogue = o.offers.is_none();
    let purchase_level = o.purchase_level;
    let offers = if buy_limit > 0 { o.offers.clone().unwrap_or_default() } else { Vec::new() };
    let stock_len = ctx.stock.len();
    let seed = quick::search(&ctx.t, &ctx.stock, target, &QuickOptions {
        max_leaves: max_leaves.min(if max_leaves <= 5 { 5 } else { 4 }),
        budget: (budget * 0.16).min(420.0).max(1.0),
        state_limit: (state_limit / 4).min(12000).max(1),
        include_nearby: true, shopping: catalogue && buy_limit > 0,
        shopping_budget: Some((budget * 0.10).min(180.0).max(1.0)), purchase_level,
    });
    ctx.states = seed.states;
    // States held at once by the bottom-up search, roughly 350 bytes each.
    let room = o.room.unwrap_or(if state_limit < 1000 { 0 } else if budget <= 2000.0 { 150_000 } else if budget <= 15000.0 { 400_000 } else { 1_500_000 });
    let table_time = (budget * 0.15).min(1500.0).max(300.0);
    let mut m = Main {
        ctx, target: *target, owned: seed.owned.clone(), closest: seed.closest.clone(), owned_through: seed.completed_leaves as i64 - 1,
        shared_plans_key: None, shared_nearest_key: None, settled_neighbors: HashSet::new(), owned_reverse: None,
        max_leaves, max_merges, room, state_limit, table_time,
    };
    let mut shopping: Vec<Plan> = seed.shopping.clone();
    let owned_end = started + budget * if buy_limit > 0 { 0.72 } else { 0.83 };
    let owned_states = (state_limit as f64 * if buy_limit > 0 { 0.54 } else { 0.83 }) as usize;
    let mut shortest_owned = !m.owned.is_empty();
    let mut owned_complete = shortest_owned || m.owned_through >= max_merges as i64;
    let mut alternatives: Vec<Alternative> = Vec::new();
    let rust_long = true;
    let publish_best = |m: &Main| if let Some(p) = m.owned.first() { m.ctx.publish(p.count); };

    // What the quick first pass already found is the first preview.
    if !m.owned.is_empty() { m.share_plans(&[]); } else { m.share_nearest(); }
    if stock_len > 0 {
        m.announce("owned");
        // Bottom-up over real pieces first: exact, and it returns every shortest variant.
        let mut f = Fwd::new(max_leaves, if owned_complete { owned_end } else { started + (owned_end - started) * if rust_long { 0.25 } else { 0.4 } });
        f.limit = 12; f.extra = 2; f.table_time = table_time; f.room = room.min(400_000); f.cache = true;
        f.extra_deadline = Some(owned_end.min(now() + budget * 0.15));
        f.shared_bound = true; f.inclusive = true; f.on_through = true;
        let forward = forward::search(&mut m.ctx, target, &f);
        let mut all = forward.plans.clone();
        all.extend(m.owned.drain(..));
        m.owned = ranked(all);
        publish_best(&m);
        if forward.proven || forward.complete {
            shortest_owned = !m.owned.is_empty();
            owned_complete = true;
            m.owned_through = m.owned.first().map_or(max_merges as i64, |p| p.count as i64 - 2);
        } else {
            m.owned_through = m.owned_through.max((max_merges as i64).min(forward.through as i64 - 1));
        }
    }
    if m.owned.is_empty() && stock_len > 0 && budget >= 15000.0 && m.ctx.shared_bound() == f64::INFINITY {
        // No plan yet and a long search ahead: a look at the nearest reachable results
        // first, so the page can show them while the search goes on.
        m.announce("nearby");
        let end = now() + if owned_complete { (budget * 0.3).min(60_000.0) } else { (budget * 0.06).min(20_000.0) };
        m.nearby_pass(end, &mut owned_complete);
    }
    if !owned_complete && stock_len > 0 {
        // Long plans, up to the whole armory: build from the target down, reserving real
        // pieces and re-planning on what is left. Fast, but it does not prove the plan is
        // the shortest; the exact search below may still shorten it.
        m.announce("build");
        let mut run = LongRun::new(started + (owned_end - started) * if rust_long { 0.55 } else { 0.62 }, m.owned.first().map_or(max_leaves, |p| p.count - 1));
        // Plans as short as a helper's still count: this thread needs one of its own for
        // the variants, which only it computes.
        run.bound = LongBound::SharedPlusOne;
        run.floor = (m.owned_through + 2).max(0) as usize;
        run.publish = true; run.share = true;
        let all = m.all();
        let plans = m.long_search(&all, target, &run);
        if !plans.is_empty() { let mut list = plans; list.extend(m.owned.drain(..)); m.owned = ranked(list); }
    }
    // The best plan held by any thread: this one's, or a helper's.
    let best_known = |m: &Main| (m.owned.first().map_or(f64::INFINITY, |p| p.count as f64)).min(m.ctx.shared_bound());
    if !owned_complete && best_known(&m) > (m.owned_through + 2) as f64 && stock_len > 0 {
        // Plans of medium length in a varied category: keep only a few ways of making each
        // intermediate result. Reaches 8+ merges quickly but gives up the proof that nothing
        // shorter exists beyond what the exact pass has excluded.
        m.announce("deep");
        let deep_end = started + (owned_end - started) * if rust_long { 0.8 } else { 0.93 };
        let longest = (max_leaves as f64).min(best_known(&m) - 1.0);
        for beam in [16, 128] {
            if now() >= deep_end || longest < (m.owned_through + 2) as f64 { break; }
            let mut f = Fwd::new(longest as usize, deep_end);
            f.limit = 6; f.beam = beam; f.from = (m.owned_through + 2).max(0) as usize; f.table_time = table_time; f.room = room.min(600_000);
            f.cache = true; f.shared_bound = true;
            let answer = forward::search(&mut m.ctx, target, &f);
            if !answer.plans.is_empty() {
                let mut list = answer.plans;
                list.extend(m.owned.drain(..));
                m.owned = ranked(list);
                publish_best(&m);
                break;
            }
        }
    }
    if !owned_complete && best_known(&m) == f64::INFINITY && stock_len > 0 {
        // Nothing found: a cheap proof that nothing can be. With each strong piece usable
        // once, how many ingredients could the prefix and suffix possibly need?
        match scarce::bound(&m.ctx.t, &m.ctx.stock, target, max_leaves, now() + (budget * 0.15).max(700.0)) {
            Bound::Unreachable => { owned_complete = true; m.owned_through = max_merges as i64; }
            Bound::Least(b) => m.owned_through = m.owned_through.max(b as i64 - 2),
            _ => {}
        }
    }
    if !owned_complete && best_known(&m) == f64::INFINITY {
        // Deep ladders built from many copies of a few types suit the search from the target.
        // It is weak on varied stock, so it only gets a slice of a long limit.
        let deadline = owned_end.min(now() + (budget * 0.2).max(600.0));
        m.reverse();
        let mut r = m.owned_reverse.take().unwrap();
        let answer = shortest(&mut m.ctx, &mut r, target, max_merges, &Limits::new(max_merges, deadline, owned_states), m.owned_through, None);
        m.owned_reverse = Some(r);
        if let Some(p) = &answer.plan {
            let mut list = vec![p.clone()];
            list.extend(m.owned.drain(..));
            m.owned = ranked(list);
            publish_best(&m);
        }
        m.owned_through = m.owned_through.max(answer.through);
        shortest_owned = answer.plan.is_some() && answer.complete;
        owned_complete = answer.complete;
    }
    // Proven only for a plan this thread holds; for a helper's plan the page compares
    // `ownedThrough` with it, since a proof that nothing shorter exists is the same.
    let settle = |m: &mut Main, best: f64, shortest_owned: &mut bool| {
        m.owned_through = m.owned_through.max(best as i64 - 2);
        if m.owned.first().is_some_and(|p| p.count as f64 == best) { *shortest_owned = true; }
    };
    let proven_best = |m: &Main| (m.owned_through + 2) as f64 >= best_known(m);
    if best_known(&m) < f64::INFINITY && !shortest_owned && !proven_best(&m) {
        // The single-use bound may already show that nothing shorter exists.
        let best = best_known(&m);
        match scarce::bound(&m.ctx.t, &m.ctx.stock, target, best as usize, now() + (budget * 0.1).max(500.0)) {
            Bound::Least(b) if b as f64 >= best => settle(&mut m, best, &mut shortest_owned),
            Bound::Unreachable => settle(&mut m, best, &mut shortest_owned),
            Bound::Least(b) => m.owned_through = m.owned_through.max(b as i64 - 2),
            _ => {}
        }
    }
    if best_known(&m) < f64::INFINITY && !shortest_owned && !proven_best(&m) && now() < started + (owned_end - started) * 0.9 {
        // A plan from the narrow search or a helper sets an upper bound. The time left goes
        // to the exact search below it: it either finds a shorter plan or proves there is none.
        m.announce("proof");
        let best = best_known(&m);
        let mut f = Fwd::new(best as usize - 1, started + (owned_end - started) * 0.9);
        f.limit = 6; f.from = (m.owned_through + 2).max(0) as usize; f.table_time = table_time; f.room = room; f.cache = true;
        f.shared_bound = true; f.on_through = true;
        let answer = forward::search(&mut m.ctx, target, &f);
        if !answer.plans.is_empty() {
            let mut list = answer.plans;
            list.extend(m.owned.drain(..));
            m.owned = ranked(list);
            publish_best(&m);
            shortest_owned = answer.proven;
            if answer.proven { m.owned_through = m.owned[0].count as i64 - 2; }
        } else if answer.complete { settle(&mut m, best, &mut shortest_owned); }
        else if answer.bounded { m.owned_through = m.owned_through.max(answer.through as i64 - 1); }
        else { m.owned_through = m.owned_through.max((best as i64 - 2).min(answer.through as i64 - 1)); }
    }
    // Every shorter size may already be excluded by the earlier passes.
    if m.owned.first().is_some_and(|p| p.count as i64 <= m.owned_through + 2) { shortest_owned = true; }
    if !shortest_owned && !proven_best(&m) && !(owned_complete && m.owned.is_empty()) && stock_len > 0 && budget >= 1_800_000.0 {
        // Long limits: the exact passes stop at their memory caps long before the deadline,
        // so the time left goes to more restarts. Seeds skip those of helper threads.
        m.announce("build");
        let step = o.threads.max(1);
        let mut run = LongRun::new(started + (owned_end - started) * 0.9, m.owned.first().map_or(max_leaves, |p| p.count - 1));
        run.step = step;
        run.seed = 1 + step.wrapping_mul(1_000_000);
        run.bound = LongBound::Shared;
        run.floor = (m.owned_through + 2).max(0) as usize;
        run.publish = true;
        let all = m.all();
        let plans = m.long_search(&all, target, &run);
        if !plans.is_empty() { let mut list = plans; list.extend(m.owned.drain(..)); m.owned = ranked(list); }
    }
    m.ctx.publish_floor(m.owned_through + 2);
    if m.owned.first().is_some_and(|p| p.count > 1) {
        // Other combinations: the shortest plan that leaves each ingredient type untouched.
        m.announce("variants");
        let best = m.owned[0].clone();
        let mut known: HashSet<(Vec<Sig>, [i32; 3])> = m.owned.iter().map(|p| p.recipe_key()).collect();
        let strength = |x: &Item| x.level as i64 * 100 + x.vals[1] as i64 + x.vals[2] as i64;
        let mut leaves = Vec::new();
        best.leaves(&mut leaves);
        let mut types: Vec<Item> = Vec::new();
        for x in leaves { if !types.iter().any(|y| sig(y) == sig(&x.item)) { types.push(x.item); } }
        types.sort_by(|a, b| strength(b).cmp(&strength(a)));
        types.truncate(8);
        let variants_end = (started + budget * if buy_limit > 0 { 0.8 } else { 0.97 }).min(now() + budget * 0.3);
        let n = types.len();
        for (i, spared) in types.into_iter().enumerate() {
            let remaining = variants_end - now();
            if remaining <= 0.0 { break; }
            let avoid = sig(&spared);
            let deadline = now() + remaining / (n - i) as f64;
            // Long plans are out of reach of the exact search; they are rebuilt without the piece.
            let plans = if best.count > 12 {
                let idx: Vec<usize> = (0..stock_len).filter(|&k| sig(&m.ctx.stock[k]) != avoid).collect();
                m.long_search(&idx, target, &LongRun::new(deadline, max_leaves))
            } else {
                let mut f = Fwd::new(max_leaves, deadline);
                f.limit = 1; f.avoid = Some(avoid); f.table_time = table_time; f.room = room.min(400_000);
                forward::search(&mut m.ctx, target, &f).plans
            };
            let Some(plan) = plans.into_iter().next() else { continue };
            if !known.insert(plan.recipe_key()) { continue; }
            let extra = plan.count as i64 - best.count as i64;
            alternatives.push(Alternative { plan, spared, extra });
        }
        alternatives.sort_by(|a, b| a.plan.count.cmp(&b.plan.count).then(b.plan.item.level.cmp(&a.plan.item.level)));
    }
    let mut shopping_complete = true;
    let mut cheapest: Option<Plan> = None;
    let mut cheapest_certified = false;
    let market_end = started + budget * if m.owned.is_empty() { 0.88 } else { 1.0 };
    if buy_limit > 0 && stock_len > 0 && (catalogue || !offers.is_empty()) {
        m.announce("shopping");
        let mut reverse = Reverse::new(&m.ctx, target, Config { offers: offers.clone(), catalogue, purchase_level, max_leaves, max_buys: buy_limit, table_time: 120.0 });
        let state_end = (state_limit as f64 * if m.owned.is_empty() { 0.9 } else { 1.0 }) as usize;
        for buys in 1..=buy_limit {
            let left = (buy_limit - buys + 1 + (!catalogue) as usize) as f64;
            let deadline = now() + (market_end - now()).max(0.0) / left;
            let initial = shopping.iter().find(|x| x.purchases == buys).cloned();
            let l = Limits { merges: max_merges, min_buys: buys, buy_limit: buys, max_price: f64::INFINITY, deadline, state_end: (state_limit as f64 * if m.owned.is_empty() { 0.9 } else { 1.0 }) as usize };
            let answer = shortest(&mut m.ctx, &mut reverse, target, max_merges, &l, 0, initial.clone());
            if let Some(p) = &answer.plan { if initial.as_ref().map_or(true, |i| !i.same(p)) { shopping.push(p.clone()); } }
            shopping_complete &= answer.complete;
        }
        if !catalogue {
            for p in &shopping { if cheapest.as_ref().map_or(true, |c| p.cost < c.cost) { cheapest = Some(p.clone()); } }
            loop {
                if cheapest.as_ref().is_some_and(|c| c.cost == 0.0) { cheapest_certified = true; break; }
                let max_price = cheapest.as_ref().map_or(f64::INFINITY, |c| c.cost - 1.0);
                let l = Limits { merges: max_merges, min_buys: 1, buy_limit, max_price, deadline: market_end, state_end };
                let (plan, complete) = reverse.find(&mut m.ctx, target, &l);
                let Some(plan) = plan else {
                    cheapest_certified = cheapest.is_some() && complete;
                    shopping_complete &= complete;
                    break;
                };
                cheapest = Some(plan.clone());
                shopping.push(plan);
            }
            if let Some(c) = cheapest.clone() {
                let l = Limits { merges: max_merges, min_buys: 1, buy_limit, max_price: c.cost, deadline: market_end, state_end };
                let shortened = shortest(&mut m.ctx, &mut reverse, target, max_merges, &l, 0, Some(c.clone()));
                if let Some(p) = shortened.plan { if !p.same(&c) { shopping.push(p.clone()); cheapest = Some(p); } }
            }
        }
    }
    // Similar results are shown only when no thread found the target.
    if best_known(&m) == f64::INFINITY && max_merges > 1 && stock_len > 0 && now() < started + budget {
        m.announce("nearby");
        m.nearby_pass(started + budget, &mut owned_complete);
    }
    let nearest = m.rank_nearest();
    let mut best_shopping = shopping_plans(&shopping);
    best_shopping.truncate(18);
    let mut cheapest_index = None;
    if let Some(c) = &cheapest {
        cheapest_index = best_shopping.iter().position(|x| x.same(c));
        if cheapest_index.is_none() {
            let key = c.basket_key();
            cheapest_index = best_shopping.iter().position(|x| x.basket_key() == key);
            if cheapest_index.is_none() { best_shopping.push(c.clone()); cheapest_index = Some(best_shopping.len() - 1); }
        }
    }
    let mut owned = m.owned.clone();
    owned.truncate(18);
    Answer {
        owned, alternatives, shopping: best_shopping, closest: nearest.closest, closest_prefix: nearest.prefix, closest_suffix: nearest.suffix,
        shortest_owned, owned_complete, owned_through: m.owned_through, shopping_complete,
        cheapest: cheapest_index, cheapest_certified, eligible: stock_len, offers: offers.len(), catalogue,
        states: m.ctx.states + m.ctx.built, max_merges, elapsed: now() - started,
    }
}

impl Answer {
    pub fn json(&self) -> String {
        let mut s = String::from("{\"owned\":");
        plans_json(&mut s, &self.owned);
        s.push_str(",\"alternatives\":[");
        for (i, a) in self.alternatives.iter().enumerate() {
            if i > 0 { s.push(','); }
            s.push_str("{\"plan\":");
            a.plan.json(&mut s);
            let _ = write!(s, ",\"spared\":[{},{},{},{}],\"extra\":{}}}", a.spared.vals[0], a.spared.vals[1], a.spared.vals[2], a.spared.level, a.extra);
        }
        s.push_str("],\"shopping\":");
        plans_json(&mut s, &self.shopping);
        s.push_str(",\"closest\":");
        plans_json(&mut s, &self.closest);
        s.push_str(",\"closestPrefix\":");
        opt_json(&mut s, self.closest_prefix.as_ref());
        s.push_str(",\"closestSuffix\":");
        opt_json(&mut s, self.closest_suffix.as_ref());
        let _ = write!(s, ",\"shortestOwned\":{},\"ownedComplete\":{},\"ownedThrough\":{},\"shoppingComplete\":{},\"cheapest\":{},\"cheapestCertified\":{},\"eligible\":{},\"offers\":{},\"catalogue\":{},\"states\":{},\"maxMerges\":{},\"elapsed\":{}}}",
            self.shortest_owned, self.owned_complete, self.owned_through, self.shopping_complete,
            self.cheapest.map_or(-1, |c| c as i64), self.cheapest_certified, self.eligible, self.offers, self.catalogue, self.states, self.max_merges, num(self.elapsed));
        s
    }
}
