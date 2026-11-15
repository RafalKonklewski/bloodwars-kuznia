//! Exact bottom-up search over the physical stock (formerly `forwardSearch` in planner.js).
//!
//! Every kept state is a result that can really be made, together with the pieces it
//! consumes, so weak items merged into an intermediate and that intermediate merged with
//! stronger items are all covered. The ingredient budget grows one at a time; a state
//! survives only if the relaxed distance from it to the target still fits in the budget.
//! `bound` gives the ingredients of the best plan known to any thread: only shorter plans
//! are searched (with `inclusive`, also plans as short), and the search stops once nothing
//! is left. Each size excluded exactly is reported, so other threads can stop early.

use crate::core::away;
use crate::ctx::{Ctx, Prep};
use crate::host::now;
use crate::long::{Item, Target};
use crate::plan::{matches, sig, Plan, Sig};
use crate::table::{self, triple};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

pub struct Options {
    pub max_leaves: usize,
    pub deadline: f64,
    pub room: usize,
    pub avoid: Option<Sig>,
    pub limit: usize,
    pub extra: usize,
    pub extra_deadline: Option<f64>,
    pub table_time: f64,
    pub beam: usize,
    pub from: usize,
    /// Reuse stages over the whole stock (`ctx.memo`).
    pub cache: bool,
    /// Only plans shorter than the best one of any thread (`ctx.shared_bound`).
    pub shared_bound: bool,
    pub inclusive: bool,
    /// Report every excluded size (`ctx.on_through`).
    pub on_through: bool,
}

impl Options {
    pub fn new(max_leaves: usize, deadline: f64) -> Options {
        Options {
            max_leaves, deadline, room: 250_000, avoid: None, limit: 12, extra: 0, extra_deadline: None, table_time: 150.0,
            beam: 0, from: 0, cache: false, shared_bound: false, inclusive: false, on_through: false,
        }
    }
}

#[derive(Default)]
pub struct Outcome {
    pub plans: Vec<Plan>,
    pub complete: bool,
    pub through: usize,
    pub proven: bool,
    pub bounded: bool,
}

struct Group { item: Item, entries: Vec<usize>, word: usize, unit: u32 }

struct State { left: u32, right: u32, group: u32, n: u16 }
const NONE: u32 = u32::MAX;

struct Bucket { code: usize, base: usize, pre: i32, suf: i32, level: usize, states: Vec<u32> }

#[derive(Default)]
struct Layer { buckets: Vec<Bucket>, index: HashMap<usize, usize> }

#[derive(Default)]
struct Seen { count: usize, small: Vec<u32> }

struct Search<'a> {
    ctx: &'a mut Ctx,
    o: &'a Options,
    target: &'a Target,
    out: Outcome,
    groups: Vec<Group>,
    words: usize,
    bias: Vec<u32>,
    guard: Vec<u32>,
    interrupted: bool,
    ticks: u32,
    lossy: bool,
    floor_size: usize,
    bounding: bool,
    deadline: f64,
    /// Plans kept so far: the pieces they use (to skip supersets) and their key.
    kept: Vec<Vec<u32>>,
    // Per round.
    states: Vec<State>,
    pool: Vec<u32>,
}

impl<'a> Search<'a> {
    fn ceiling(&self) -> f64 {
        let b = if self.o.shared_bound { self.ctx.shared_bound() } else { f64::INFINITY };
        b - if self.o.inclusive { 0.0 } else { 1.0 }
    }
    fn excluded(&mut self, value: usize) {
        if value > self.out.through {
            self.out.through = value;
            if self.o.on_through { self.ctx.on_through(value); }
        }
    }
    fn stop(&mut self) -> bool {
        let time = now();
        self.ctx.report(time, false);
        if self.bounding && self.floor_size > 0 && self.ceiling() < self.floor_size as f64 { self.out.bounded = true; self.interrupted = true; }
        self.interrupted |= time >= self.deadline;
        self.interrupted
    }
    fn within(&self, smaller: &[u32], usage: &[u32]) -> bool {
        (0..self.words).all(|k| ((usage[k] | self.guard[k]).wrapping_sub(smaller[k]) & self.guard[k]) == self.guard[k])
    }
    fn usage(&self, s: u32) -> &[u32] { &self.pool[s as usize * self.words..(s as usize + 1) * self.words] }

    fn rebuild(&self, s: u32) -> Plan {
        let mut taken = vec![0usize; self.groups.len()];
        fn visit(me: &Search, s: u32, taken: &mut [usize]) -> Plan {
            let st = &me.states[s as usize];
            if st.left == NONE {
                let g = st.group as usize;
                let i = me.groups[g].entries[taken[g]];
                taken[g] += 1;
                return Plan::own(&me.ctx.stock, i);
            }
            let left = visit(me, st.left, taken);
            let right = visit(me, st.right, taken);
            Plan::join(&me.ctx.t, &left, &right).expect("Nie udało się potwierdzić receptury z tabel R21.")
        }
        let plan = visit(self, s, &mut taken);
        assert!(matches(&plan.item, self.target), "Wynik receptury nie spełnia wybranego celu.");
        plan
    }

    fn collect(&mut self, found: &[u32], size: usize) {
        let fresh: Vec<u32> = found.iter().copied()
            .filter(|&s| self.states[s as usize].n as usize == size && !self.kept.iter().any(|k| self.within(k, self.usage(s))))
            .collect();
        for s in fresh {
            if self.kept.len() >= self.o.limit { break; }
            let usage = self.usage(s).to_vec();
            if self.kept.iter().any(|k| *k == usage) { continue; }
            self.kept.push(usage);
            let plan = self.rebuild(s);
            self.out.plans.push(plan);
        }
    }

    /// Every result of at most `budget` pieces whose distance to the target still fits.
    /// Returns the states that match the target.
    fn round(&mut self, prep: &Prep, top: usize, free: bool, wanted: usize, budget: usize) -> Vec<u32> {
        let o = self.o;
        let t = self.ctx.t.clone();
        let away_best = prep.away.as_ref().expect("distances").clone();
        let width = top + 1;
        let (nb, np) = (t.nb, t.np);
        let target_vals = self.target.vals;
        let hit = |tt: usize, level: usize| level >= wanted && table::fits(&t, tt, &target_vals);
        let fine = |code: usize, used: usize| away_best[code] as usize + used <= budget;
        self.states.clear();
        self.pool.clear();
        self.lossy = false;
        let mut layers: Vec<Layer> = vec![Layer::default(), Layer::default()];
        let mut seen: HashMap<usize, Seen> = HashMap::new();
        let mut all: HashSet<Vec<u32>> = HashSet::new();
        let mut found: Vec<u32> = Vec::new();
        let mut held = 0usize;
        if o.room < 1 { self.interrupted = true; return found; }
        // Adds a state; returns false when it was not kept.
        macro_rules! put {
            ($layer:expr, $n:expr, $code:expr, $usage:expr, $left:expr, $right:expr, $group:expr) => {{
                let code: usize = $code;
                let usage: Vec<u32> = $usage;
                let entry = seen.entry(code).or_default();
                let mut keep = true;
                // Beam mode keeps a few ways of making each result: much faster on long
                // plans, but it can no longer prove that a shorter one does not exist.
                if o.beam > 0 && entry.count >= o.beam { self.lossy = true; keep = false; }
                let mut key = Vec::new();
                if keep {
                    key.reserve(self.words + 1);
                    key.push(code as u32);
                    key.extend_from_slice(&usage);
                    if all.contains(&key) { keep = false; }
                }
                // A result that already exists from a subset of these pieces adds nothing.
                if keep {
                    for &small in &entry.small {
                        let s = &self.pool[small as usize * self.words..(small as usize + 1) * self.words];
                        if (0..self.words).all(|k| ((usage[k] | self.guard[k]).wrapping_sub(s[k]) & self.guard[k]) == self.guard[k]) { keep = false; break; }
                    }
                }
                if keep {
                    all.insert(key);
                    let id = self.states.len() as u32;
                    self.states.push(State { left: $left, right: $right, group: $group, n: $n as u16 });
                    self.pool.extend_from_slice(&usage);
                    entry.count += 1;
                    if entry.small.len() < 24 { entry.small.push(id); }
                    let layer: &mut Layer = $layer;
                    let b = match layer.index.get(&code) {
                        Some(&b) => b,
                        None => {
                            let tt = code / width;
                            let v = table::unpack(&t, tt);
                            layer.buckets.push(Bucket { code, base: v[0] as usize, pre: v[1], suf: v[2], level: code % width, states: Vec::new() });
                            layer.index.insert(code, layer.buckets.len() - 1);
                            layer.buckets.len() - 1
                        }
                    };
                    layer.buckets[b].states.push(id);
                    if hit(code / width, code % width) { found.push(id); }
                    self.ctx.built += 1;
                    held += 1;
                    if held >= o.room { self.interrupted = true; }
                }
                keep
            }};
        }
        let mut first = Layer::default();
        for g in 0..self.groups.len() {
            let item = self.groups[g].item;
            let code = triple(&t, item.vals) * width + (item.level as usize).min(top);
            if !fine(code, 1) { continue; }
            let mut usage = vec![0u32; self.words];
            usage[self.groups[g].word] = self.groups[g].unit;
            put!(&mut first, 1, code, usage, NONE, NONE, g as u32);
        }
        layers[1] = first;
        for n in 2..=budget {
            let mut cur = Layer::default();
            for i in 1..=n / 2 {
                let j = n - i;
                for ai in 0..layers[i].buckets.len() {
                    for bi in 0..layers[j].buckets.len() {
                        let (a, b) = (&layers[i].buckets[ai], &layers[j].buckets[bi]);
                        if i == j && b.code < a.code { continue; }
                        self.ticks = self.ticks.wrapping_add(1);
                        if (self.ticks & 255) == 0 && self.stop() { return found; }
                        if !free && a.level == 17 && b.level == 17 { continue; }
                        let level = (a.level.min(b.level) + (a.base == b.base) as usize).min(top);
                        let base = t.m0[a.base * nb + b.base] as i32;
                        let pre = if a.pre < 0 || b.pre < 0 { -1 } else { t.m1[a.pre as usize * (np - 1) + b.pre as usize] as i32 };
                        let suf = if a.suf < 0 || b.suf < 0 { -1 } else { t.m2[a.suf as usize * (t.ns - 1) + b.suf as usize] as i32 };
                        let code = triple(&t, [base, pre, suf]) * width + level;
                        if !fine(code, n) { continue; }
                        if o.beam > 0 && seen.get(&code).is_some_and(|m| m.count >= o.beam) { self.lossy = true; continue; }
                        let same = i == j && ai == bi;
                        let (sa, sb) = (&layers[i].buckets[ai].states, &layers[j].buckets[bi].states);
                        for x in 0..sa.len() {
                            let left = sa[x];
                            for &right in &sb[if same { x } else { 0 }..] {
                                let (p, r) = (left as usize * self.words, right as usize * self.words);
                                let mut clash = 0u32;
                                for k in 0..self.words { clash |= (self.pool[p + k] + self.pool[r + k] + self.bias[k]) & self.guard[k]; }
                                if clash != 0 { continue; }
                                self.ticks = self.ticks.wrapping_add(1);
                                if self.interrupted || ((self.ticks & 255) == 0 && self.stop()) { return found; }
                                let usage: Vec<u32> = (0..self.words).map(|k| self.pool[p + k] + self.pool[r + k]).collect();
                                put!(&mut cur, n, code, usage, left, right, NONE);
                                if o.beam > 0 && seen.get(&code).is_some_and(|m| m.count >= o.beam) { break; }
                            }
                        }
                    }
                }
            }
            layers.push(cur);
        }
        found
    }
}

pub fn search(ctx: &mut Ctx, target: &Target, o: &Options) -> Outcome {
    let stock = ctx.stock.clone();
    let mut s = Search {
        ctx, o, target, out: Outcome { complete: true, ..Default::default() }, groups: Vec::new(), words: 1, bias: vec![0], guard: vec![0],
        interrupted: false, ticks: 0, lossy: false, floor_size: 0, bounding: true, deadline: o.deadline, kept: Vec::new(), states: Vec::new(), pool: Vec::new(),
    };
    let wants = |k: usize| target.vals[k].is_some_and(|v| v >= 0);
    let usable: Vec<usize> = (0..stock.len()).filter(|&i| {
        let x = &stock[i];
        (!wants(1) || x.vals[1] >= 0) && (!wants(2) || x.vals[2] >= 0) && o.avoid.map_or(true, |a| sig(x) != a)
    }).collect();
    let ceiling_of = |s: &Search| s.ceiling();
    let cap_f = (o.max_leaves.min(usable.len()) as f64).min(ceiling_of(&s));
    if cap_f < 1.0 {
        if ceiling_of(&s) < o.max_leaves.min(usable.len()) as f64 { s.out.complete = false; s.out.bounded = true; }
        else { s.excluded(o.max_leaves); }
        return s.out;
    }
    let cap = cap_f as usize;
    let wanted = (target.min_level as usize).min(17);
    let ceiling = usable.iter().map(|&i| stock[i].level as usize).max().unwrap_or(0);
    // Without two capped items in reach, only "at least the wanted level" matters.
    let free = ceiling + (usize::BITS - 1 - cap.leading_zeros()) as usize <= 17;
    let top = if free { wanted } else { 17 };
    // Identical pieces grouped, each group's count limited to `cap`.
    let mut index: HashMap<Sig, usize> = HashMap::new();
    let mut counts: Vec<usize> = Vec::new();
    for &i in &usable {
        let g = *index.entry(sig(&stock[i])).or_insert_with(|| { s.groups.push(Group { item: stock[i], entries: Vec::new(), word: 0, unit: 0 }); counts.push(0); s.groups.len() - 1 });
        s.groups[g].entries.push(i);
        counts[g] = (counts[g] + 1).min(cap);
    }
    // Usage counters packed into 30-bit words, with a spare bit per type to catch overflow.
    let mut offset = 0u32;
    for g in 0..s.groups.len() {
        let left = counts[g] as u32;
        let bits = 32 - left.leading_zeros();
        if offset + bits + 1 > 30 { s.bias.push(0); s.guard.push(0); offset = 0; }
        let word = s.bias.len() - 1;
        s.groups[g].word = word;
        s.groups[g].unit = 1 << offset;
        s.bias[word] += ((1u32 << bits) - 1 - left) << offset;
        s.guard[word] += 1 << (offset + bits);
        offset += bits + 1;
    }
    s.words = s.bias.len();
    let group_items: Vec<Item> = s.groups.iter().map(|g| g.item).collect();
    let mut gaps = false;

    // The relaxed table is built to a shallow depth first: most targets need only a few
    // ingredients, and the table grows quickly with depth.
    let mut stages: Vec<usize> = Vec::new();
    for r in [cap.min(4), cap.min(11), cap] { if !stages.contains(&r) { stages.push(r); } }
    for reach in stages {
        if reach <= s.out.through { continue; }
        // Each stage costs a fresh table, so the narrow search goes straight to a deep one.
        if o.beam > 0 && reach < o.from.max(cap.min(11)) && reach != cap { continue; }
        let memo = o.cache && o.avoid.is_none();
        let key = (reach, top, cap);
        let prep = match memo.then(|| s.ctx.memo.get(&key).cloned()).flatten() {
            Some(p) => p,
            None => {
                let allowance = o.table_time.min(s.deadline - now()).max(1.0);
                let table = table::build(&s.ctx.t, &group_items, top, reach, allowance);
                let total = table.cost.len();
                let depth = if table.full { reach } else { table.exact as usize };
                let hits: Vec<u8> = (0..total).map(|i| (table.level[i] as usize >= wanted && table::fits(&s.ctx.t, table.triple[i] as usize, &target.vals)) as u8).collect();
                let least = (0..total).filter(|&i| hits[i] != 0).map(|i| table.cost[i] as usize).min().unwrap_or(usize::MAX);
                let mut prep = Prep { table: Rc::new(table), depth, least, away: None };
                if least <= depth {
                    let deadline = s.deadline;
                    match away(&s.ctx.t, &prep.table, &hits, top, depth, || now() > deadline) {
                        Some(a) => prep.away = Some(Rc::new(a)),
                        None => { s.out.complete = false; return s.out; }
                    }
                }
                let prep = Rc::new(prep);
                if memo && prep.table.full { s.ctx.memo.insert(key, prep.clone()); }
                prep
            }
        };
        let (depth, least) = (prep.depth, prep.least);
        if least > depth {
            s.excluded(depth);
            if !prep.table.full { s.out.complete = false; return s.out; }
            continue;
        }
        s.excluded(least - 1);
        let mut size = least.max(s.out.through + 1).max(o.from);
        let mut exact = o.beam == 0;
        let mut hit_size = None;
        while size <= depth {
            // A plan this short is already known elsewhere: every shorter size has been
            // excluded, which is all this search can add.
            let ceiling_now = (depth as f64).min(s.ceiling());
            if size as f64 > ceiling_now { s.out.complete = false; s.out.bounded = true; return s.out; }
            // The narrow search looks a few sizes ahead in one pass.
            let reach = if o.beam > 0 { ((size + 3) as f64).min(ceiling_now) as usize } else { size };
            s.floor_size = size;
            let found = s.round(&prep, top, free, wanted, reach);
            if s.interrupted { s.out.complete = false; return s.out; }
            if !found.is_empty() {
                let smallest = found.iter().map(|&x| s.states[x as usize].n as usize).min().unwrap();
                s.collect(&found, smallest);
                hit_size = Some(smallest);
                break;
            }
            if s.lossy { exact = false; }
            if exact { s.excluded(size); }
            size = reach + 1;
        }
        if let (Some(size), false) = (hit_size, s.out.plans.is_empty()) {
            s.out.proven = exact;
            // Longer variants that are not a shorter plan with something added.
            if let Some(d) = o.extra_deadline { s.deadline = d; }
            s.bounding = false;
            let mut more = 1;
            while more <= o.extra && size + more <= depth && s.out.plans.len() < o.limit && !s.interrupted {
                let found = s.round(&prep, top, free, wanted, size + more);
                if s.interrupted { break; }
                s.collect(&found, size + more);
                more += 1;
            }
            return s.out;
        }
        if !prep.table.full { s.out.complete = false; return s.out; }
        if !exact { gaps = true; }
    }
    if gaps { s.out.complete = false; }
    else if cap < o.max_leaves.min(usable.len()) {
        // The size limit came from a plan held by another thread.
        s.excluded(cap);
        s.out.complete = false;
        s.out.bounded = true;
    } else { s.excluded(o.max_leaves); }
    s.out
}
