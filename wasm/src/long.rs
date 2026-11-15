//! Long plans built from real pieces (dozens of merges), for targets the exact
//! bottom-up search cannot reach.
//!
//! 1. A target-down builder (a port of `dist/builder.js`): a relaxed table (every free
//!    piece reusable) prices every type, the goal is split along it, the costlier half
//!    is built first and its pieces are reserved, the other half is chosen to fit what
//!    was really made. Many short restarts with different seeds, because most attempts
//!    hit a dead end and a successful one takes a fraction of a second.
//! 2. Repair of every plan found: each subtree of up to `repair` pieces is solved again
//!    exactly, from the free pieces plus its own, for any result that still keeps the
//!    whole plan on target. A shorter subtree replaces the old one; this repeats until
//!    no subtree can be shortened.
//!
//! Every plan is checked against the real tables (including the level rules) and uses
//! separate pieces. The search does not prove that a plan is the shortest one.

// `map_or(true, ..)` keeps older toolchains working; the indexed loops mirror builder.js.
#![allow(clippy::unnecessary_map_or, clippy::needless_range_loop, clippy::type_complexity, clippy::explicit_counter_loop, clippy::manual_is_multiple_of)]

use crate::core::Tables;
use std::collections::{HashMap, HashSet};

const INF: u16 = u16::MAX;
const DISC: u32 = 40;
const GIVE_UP: usize = 4;
const SLACK: usize = 4;

/// Most pieces in one subtree solved exactly by the repair.
pub const MAX_REPAIR: usize = 16;

/// A real piece: base, prefix, suffix (-1 = none) and level 0..=17.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Item {
    pub vals: [i32; 3],
    pub level: u8,
}

/// The wanted result: `None` on an axis means any value; `Some(-1)` means no affix.
#[derive(Clone, Copy, Debug)]
pub struct Target {
    pub vals: [Option<i32>; 3],
    pub min_level: u8,
}

/// A plan: leaves are indexes into the item list.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Tree {
    Leaf(usize),
    Merge(Box<Tree>, Box<Tree>),
}

impl Tree {
    pub fn leaves(&self) -> usize {
        match self { Tree::Leaf(_) => 1, Tree::Merge(a, b) => a.leaves() + b.leaves() }
    }
    pub fn items(&self, out: &mut Vec<usize>) {
        match self { Tree::Leaf(i) => out.push(*i), Tree::Merge(a, b) => { a.items(out); b.items(out); } }
    }
    /// Post-order: a leaf is its item index, a merge is -1 (it joins the two values before it).
    pub fn postorder(&self, out: &mut Vec<i32>) {
        match self {
            Tree::Leaf(i) => out.push(*i as i32),
            Tree::Merge(a, b) => { a.postorder(out); b.postorder(out); out.push(-1); }
        }
    }
    pub fn from_postorder(order: &[i32]) -> Option<Tree> {
        let mut stack = Vec::new();
        for &x in order {
            if x >= 0 { stack.push(Tree::Leaf(x as usize)); continue; }
            let b = stack.pop()?;
            let a = stack.pop()?;
            stack.push(Tree::Merge(Box::new(a), Box::new(b)));
        }
        if stack.len() == 1 { stack.pop() } else { None }
    }
}

/// What the search needs from its caller: a clock, the best plan size known to any
/// thread, the fewest pieces a plan can still have, and news of every better plan.
pub trait Hooks {
    fn now(&mut self) -> f64;
    /// Only plans with fewer pieces than this are wanted (`usize::MAX`: any). Usually the
    /// best plan held by any thread.
    fn bound(&mut self) -> usize { usize::MAX }
    /// Fewest pieces a plan can still have, as proven elsewhere.
    fn floor(&mut self) -> usize { 0 }
    /// A plan shorter than every earlier one of this search (post-order, see `Tree`).
    fn plan(&mut self, _postorder: &[i32]) {}
    /// Statistics for benchmarks: a finished step (`run`, `move`, `repair`), its time in
    /// milliseconds and whether it gave something.
    fn note(&mut self, _what: &'static str, _ms: f64, _ok: bool) {}
}

#[derive(Clone, Copy, Debug)]
pub struct Options {
    pub deadline: f64,
    pub seed: u32,
    /// Seeds used are seed, seed + step, ...: threads with different seeds never repeat.
    pub step: u32,
    pub max_leaves: usize,
    /// Largest subtree solved exactly by the repair (0 = no repair).
    pub repair: usize,
    /// Every `fresh`-th step is a fresh builder run; the others rebuild a part of the
    /// current plan.
    pub fresh: u32,
    /// Share of moves that accept a part as long as the old one (a walk along equal plans).
    pub plateau: f64,
    /// Largest part rebuilt by a move, as a share of the plan.
    pub part: f64,
    /// Moves without progress before returning to the best plan.
    pub reset: u32,
}

impl Default for Options {
    fn default() -> Self { Options { deadline: f64::INFINITY, seed: 1, step: 1, max_leaves: usize::MAX, repair: 12, fresh: 4, plateau: 0.5, part: 0.5, reset: 200 } }
}

// ---------------------------------------------------------------- real rules

/// The forge: `None` when the pair cannot be merged (two capped items, level above 17).
pub fn merge(t: &Tables, a: &Item, b: &Item) -> Option<Item> {
    if a.level > 17 || b.level > 17 || (a.level == 17 && b.level == 17) { return None; }
    let base = t.m0[a.vals[0] as usize * t.nb + b.vals[0] as usize] as i32;
    let pre = if a.vals[1] < 0 || b.vals[1] < 0 || t.np < 2 { -1 } else { t.m1[a.vals[1] as usize * (t.np - 1) + b.vals[1] as usize] as i32 };
    let suf = if a.vals[2] < 0 || b.vals[2] < 0 || t.ns < 2 { -1 } else { t.m2[a.vals[2] as usize * (t.ns - 1) + b.vals[2] as usize] as i32 };
    Some(Item { vals: [base, pre, suf], level: a.level.min(b.level) + (a.vals[0] == b.vals[0]) as u8 })
}

pub fn matches(item: &Item, target: &Target) -> bool {
    item.level >= target.min_level && (0..3).all(|k| target.vals[k].map_or(true, |v| v == item.vals[k]))
}

/// The real result of a plan, `None` when a merge is illegal.
pub fn evaluate(t: &Tables, items: &[Item], tree: &Tree) -> Option<Item> {
    match tree {
        Tree::Leaf(i) => items.get(*i).copied(),
        Tree::Merge(a, b) => merge(t, &evaluate(t, items, a)?, &evaluate(t, items, b)?),
    }
}

/// A valid plan: legal merges, separate pieces, and a result on target.
pub fn valid(t: &Tables, items: &[Item], target: &Target, tree: &Tree) -> bool {
    let mut used = Vec::new();
    tree.items(&mut used);
    let unique: HashSet<usize> = used.iter().copied().collect();
    unique.len() == used.len() && evaluate(t, items, tree).is_some_and(|x| matches(&x, target))
}

// ---------------------------------------------------------------- compact space

/// One axis with only the distinctions the target cares about.
struct Axis {
    d: usize,
    /// raw value + 1 -> compact value (`usize::MAX`: the piece is useless).
    map: Vec<usize>,
    /// d×d merge table.
    m: Vec<usize>,
    goal: Option<usize>,
}

/// Types (base, prefix, suffix) on compact axes, levels folded above `top`.
/// A code is `type * w + level`.
struct Space {
    ax: [Axis; 3],
    d0: usize,
    d1: usize,
    w: usize,
    top: usize,
    bonus: bool,
    types: usize,
}

impl Space {
    fn new(t: &Tables, target: &Target) -> Option<Space> {
        let top = target.min_level.min(17) as usize;
        let full = |d: usize, m: &[u8], affix: bool| {
            let mut map = vec![usize::MAX; d + 1];
            for v in 0..d { map[v + 1] = v; }
            if !affix { map.remove(0); }
            (map, m.iter().map(|&x| x as usize).collect::<Vec<_>>())
        };
        // Base axis: only needed when the target names a base or a level is wanted.
        let a0 = if target.vals[0].is_none() && top == 0 {
            Axis { d: 1, map: vec![0; t.nb], m: vec![0], goal: None }
        } else {
            let (map, m) = full(t.nb, &t.m0, false);
            let goal = match target.vals[0] { Some(v) if v >= 0 && (v as usize) < t.nb => Some(v as usize), None => None, _ => return None };
            Axis { d: t.nb, map, m, goal }
        };
        let affix = |k: usize, n: usize, m: &[u8]| -> Option<Axis> {
            let vocab = n - 1;
            Some(match target.vals[k] {
                None => Axis { d: 1, map: vec![0; vocab + 1], m: vec![0], goal: None },
                // "No affix": has one (0) or none (1); none wins every merge.
                Some(-1) => Axis { d: 2, map: (0..=vocab).map(|v| if v == 0 { 1 } else { 0 }).collect(), m: vec![0, 1, 1, 1], goal: Some(1) },
                Some(v) if v >= 0 && (v as usize) < vocab => { let (map, m) = full(vocab, m, true); Axis { d: vocab, map, m, goal: Some(v as usize) } }
                _ => return None,
            })
        };
        let a1 = affix(1, t.np, &t.m1)?;
        let a2 = affix(2, t.ns, &t.m2)?;
        let (d0, d1, d2) = (a0.d, a1.d, a2.d);
        Some(Space { d0, d1, w: top + 1, top, bonus: top > 0, types: d0 * d1 * d2, ax: [a0, a1, a2] })
    }
    #[inline(always)]
    fn typ(&self, b: usize, p: usize, s: usize) -> usize { (s * self.d1 + p) * self.d0 + b }
    #[inline(always)]
    fn split(&self, t: usize) -> (usize, usize, usize) { (t % self.d0, (t / self.d0) % self.d1, t / (self.d0 * self.d1)) }
    /// Compact code of a piece, `None` when the target cannot use it.
    fn code(&self, x: &Item) -> Option<usize> {
        if x.level > 17 { return None; }
        let mut v = [0usize; 3];
        for k in 0..3 {
            let raw = (x.vals[k] + if k == 0 { 0 } else { 1 }) as usize;
            v[k] = *self.ax[k].map.get(raw)?;
            if v[k] == usize::MAX { return None; }
        }
        Some(self.typ(v[0], v[1], v[2]) * self.w + (x.level as usize).min(self.top))
    }
    #[inline(always)]
    fn join(&self, k: usize, a: usize, b: usize) -> usize { self.ax[k].m[a * self.ax[k].d + b] }
    #[inline(always)]
    fn merge_code(&self, x: usize, y: usize) -> usize {
        let (tx, lx, ty, ly) = (x / self.w, x % self.w, y / self.w, y % self.w);
        let (bx, px, sx) = self.split(tx);
        let (by, py, sy) = self.split(ty);
        let level = (lx.min(ly) + (self.bonus && bx == by) as usize).min(self.top);
        self.typ(self.join(0, bx, by), self.join(1, px, py), self.join(2, sx, sy)) * self.w + level
    }
    fn size(&self) -> usize { self.types * self.w }
    /// Every code on target (levels are "at least").
    fn root_accepts(&self, code: usize) -> bool {
        let (b, p, s) = self.split(code / self.w);
        let level = code % self.w;
        level >= self.top && [b, p, s].iter().enumerate().all(|(k, &v)| self.ax[k].goal.map_or(true, |g| g == v))
    }
}

// ---------------------------------------------------------------- builder

/// A goal as sets of acceptable compact values and the level needed for each base.
#[derive(Clone)]
struct Goal {
    sets: [Vec<usize>; 3],
    has: [Vec<bool>; 3],
    need: Vec<usize>,
}

impl Goal {
    fn new(sp: &Space, sets: [Vec<usize>; 3], need: Vec<usize>) -> Goal {
        let dims = [sp.ax[0].d, sp.ax[1].d, sp.ax[2].d];
        let mut has = [vec![false; dims[0]], vec![false; dims[1]], vec![false; dims[2]]];
        let mut clean: [Vec<usize>; 3] = Default::default();
        for k in 0..3 { for &v in &sets[k] { if !has[k][v] { has[k][v] = true; clean[k].push(v); } } }
        Goal { sets: clean, has, need }
    }
    #[inline(always)]
    fn accepts(&self, sp: &Space, t: usize, level: usize) -> bool {
        let (b, p, s) = sp.split(t);
        self.has[0][b] && self.has[1][p] && self.has[2][s] && level >= self.need[b]
    }
}

struct Group {
    code: usize,
    t: usize,
    level: usize,
    entries: Vec<usize>,
}

enum Choice {
    Leaf(usize),
    Pair { a: usize, b: usize, need: usize, ca: usize, cb: usize },
}
struct Opt { choice: Choice, cost: usize, order: f64 }

struct Built {
    item: Item,
    made: usize,
    taken: Vec<usize>,
    leaves: usize,
    tree: Tree,
}

struct Cache { version: u64, known: Vec<usize>, upto: usize, limit: usize, complete: bool }

struct Builder<'a> {
    t: &'a Tables,
    sp: &'a Space,
    items: &'a [Item],
    pre: [Vec<Vec<Vec<usize>>>; 3],
    groups: Vec<Group>,
    counts: Vec<usize>,
    remaining: usize,
    best: Vec<u16>,
    tent: Vec<u16>,
    buckets: Vec<Vec<u32>>,
    listed: Vec<bool>,
    entries: Vec<(usize, usize, usize, usize, usize)>,
    version: u64,
    cache: Option<Cache>,
    rnd: u32,
    noise: f64,
    discrepancies: i64,
    timeout: bool,
    settled: bool,
    ticks: u32,
    ceiling: usize,
    deadline: f64,
    /// The second half of a split may cost up to `slack` times its estimate (plus `slack`).
    slack: usize,
}

impl<'a> Builder<'a> {
    fn new(t: &'a Tables, sp: &'a Space, items: &'a [Item], usable: &[(usize, usize)]) -> Self {
        let pre = std::array::from_fn(|k| {
            let d = sp.ax[k].d;
            (0..d).map(|a| {
                let mut rows = vec![Vec::new(); d];
                for b in 0..d { rows[sp.join(k, a, b)].push(b); }
                rows
            }).collect()
        });
        let mut by_code: HashMap<usize, usize> = HashMap::new();
        let mut groups: Vec<Group> = Vec::new();
        for &(i, code) in usable {
            let g = *by_code.entry(code).or_insert_with(|| { groups.push(Group { code, t: code / sp.w, level: code % sp.w, entries: Vec::new() }); groups.len() - 1 });
            groups[g].entries.push(i);
        }
        // Stronger items of a group stay on top of the stack longest.
        for g in &mut groups { g.entries.sort_by(|&a, &b| items[b].level.cmp(&items[a].level).then(a.cmp(&b))); }
        let counts = groups.iter().map(|g| g.entries.len()).collect();
        let size = sp.size();
        Builder {
            t, sp, items, pre, groups, counts, remaining: usable.len(),
            best: vec![INF; size], tent: vec![INF; size], buckets: Vec::new(), listed: vec![false; sp.types],
            entries: Vec::new(), version: 0, cache: None, rnd: 1, noise: 0.0, discrepancies: 0,
            timeout: false, settled: false, ticks: 0, ceiling: usize::MAX, deadline: f64::INFINITY, slack: SLACK,
        }
    }

    fn random(&mut self) -> f64 {
        self.rnd = self.rnd.wrapping_mul(1664525).wrapping_add(1013904223);
        self.rnd as f64 / 4294967296.0
    }

    fn expired<H: Hooks>(&mut self, h: &mut H) -> bool {
        self.ticks = self.ticks.wrapping_add(1);
        if self.ticks & 31 == 0 {
            if h.now() >= self.deadline { self.timeout = true; }
            // Proven elsewhere that nothing within the current limit exists.
            if self.ceiling < h.floor() { self.settled = true; self.timeout = true; }
        }
        self.timeout
    }

    fn reached_in(&self, goal: &Goal, known: &[usize], upto: usize) -> u16 {
        let mut least = INF;
        for &t in known {
            let (b, p, s) = self.sp.split(t);
            if goal.has[0][b] && goal.has[1][p] && goal.has[2][s] {
                let c = self.best[t * self.sp.w + goal.need[b]];
                if c < least { least = c; }
            }
        }
        if (least as usize) <= upto { least } else { INF }
    }

    /// Relaxed fewest pieces per (type, level >= l) from the pieces still free. Stops once a
    /// type accepted by `goal` is settled. Valid until a piece is taken or returned (cached).
    /// `None` when time is up.
    fn relax<H: Hooks>(&mut self, h: &mut H, goal: &Goal, limit: usize) -> Option<u16> {
        if let Some(c) = &self.cache {
            if c.version == self.version {
                let hit = self.reached_in(goal, &c.known, c.upto);
                if hit != INF { return Some(hit); }
                if c.upto >= limit.min(c.limit) && c.complete && limit <= c.limit { return Some(INF); }
            }
        }
        let sp = self.sp;
        let w = sp.w;
        self.best.fill(INF);
        self.tent.fill(INF);
        self.listed.fill(false);
        if self.buckets.len() < limit + 2 { self.buckets.resize(limit + 2, Vec::new()); }
        for b in self.buckets.iter_mut() { b.clear(); }
        for (i, g) in self.groups.iter().enumerate() {
            if self.counts[i] > 0 && self.tent[g.code] > 1 { self.tent[g.code] = 1; self.buckets[1].push(g.code as u32); }
        }
        self.entries.clear();
        let mut reached = INF;
        let mut upto = 0;
        let mut known = Vec::new();
        let mut c = 1;
        while c <= limit && c <= reached as usize {
            let bucket = std::mem::take(&mut self.buckets[c]);
            for (q, &code) in bucket.iter().enumerate() {
                if q & 63 == 63 && self.expired(h) { return None; }
                let code = code as usize;
                if self.best[code] as usize <= c { continue; }
                let t = code / w;
                let level = code % w;
                let mut l = level as isize;
                while l >= 0 && self.best[t * w + l as usize] as usize > c { self.best[t * w + l as usize] = c as u16; l -= 1; }
                if !self.listed[t] { self.listed[t] = true; known.push(t); }
                let (b, p, s) = sp.split(t);
                if reached == INF && goal.accepts(sp, t, level) { reached = c as u16; }
                self.entries.push((b, p, s, level, c));
                let room = limit.min(reached as usize) as isize - c as isize;
                for i in 0..self.entries.len() {
                    let (ub, up, us, ul, other) = self.entries[i];
                    if other as isize > room { break; }
                    let lv = (level.min(ul) + (sp.bonus && b == ub) as usize).min(sp.top);
                    let next = sp.typ(sp.join(0, b, ub), sp.join(1, p, up), sp.join(2, s, us)) * w + lv;
                    let cost = (c + other) as u16;
                    if self.tent[next] > cost && self.best[next] > cost { self.tent[next] = cost; self.buckets[cost as usize].push(next as u32); }
                }
            }
            self.buckets[c] = bucket;
            upto = c;
            if c & 3 == 0 && self.expired(h) { return None; }
            c += 1;
        }
        self.cache = Some(Cache { version: self.version, known, upto, limit, complete: reached == INF });
        Some(reached)
    }

    /// A free piece that already fits, or a split into two types, cheapest first.
    fn options<H: Hooks>(&mut self, h: &mut H, goal: &Goal) -> Vec<Opt> {
        let sp = self.sp;
        let w = sp.w;
        let mut list = Vec::new();
        for (i, g) in self.groups.iter().enumerate() {
            if self.counts[i] > 0 && goal.accepts(sp, g.t, g.level) {
                list.push(Opt { choice: Choice::Leaf(i), cost: 1, order: 1.0 - 1e-6 * self.counts[i] as f64 });
            }
        }
        let known = self.cache.as_ref().map(|c| c.known.clone()).unwrap_or_default();
        let mut seen = HashSet::new();
        let (mut b1s, mut b2s) = (Vec::new(), Vec::new());
        for (n, ta) in known.into_iter().enumerate() {
            if n & 255 == 255 && self.expired(h) { break; }
            let (a0, a1, a2) = sp.split(ta);
            b1s.clear();
            b2s.clear();
            for &r in &goal.sets[1] { b1s.extend_from_slice(&self.pre[1][a1][r]); }
            for &r in &goal.sets[2] { b2s.extend_from_slice(&self.pre[2][a2][r]); }
            if b1s.is_empty() || b2s.is_empty() { continue; }
            for &r0 in &goal.sets[0] {
                for bi in 0..self.pre[0][a0][r0].len() {
                    let b0 = self.pre[0][a0][r0][bi];
                    let need = goal.need[r0].saturating_sub((sp.bonus && a0 == b0) as usize);
                    let ca = self.best[ta * w + need];
                    if ca == INF { continue; }
                    for &b1 in &b1s {
                        for &b2 in &b2s {
                            let u = sp.typ(b0, b1, b2);
                            let cb = self.best[u * w + need];
                            if cb == INF { continue; }
                            let key = (ta.min(u) * sp.types + ta.max(u)) * w + need;
                            if !seen.insert(key) { continue; }
                            let cost = ca as usize + cb as usize;
                            let order = cost as f64 + if self.noise > 0.0 { self.random() * self.noise } else { 0.0 };
                            list.push(Opt { choice: Choice::Pair { a: ta, b: u, need, ca: ca as usize, cb: cb as usize }, cost, order });
                        }
                    }
                }
            }
        }
        list.sort_by(|x, y| x.order.partial_cmp(&y.order).unwrap_or(std::cmp::Ordering::Equal));
        list
    }

    fn exact(&self, t: usize, need: usize) -> Goal {
        let (b, p, s) = self.sp.split(t);
        let mut needs = vec![0; self.sp.ax[0].d];
        needs[b] = need;
        Goal::new(self.sp, [vec![b], vec![p], vec![s]], needs)
    }

    /// The goal for the second half, given the first half as actually made.
    fn partner(&self, goal: &Goal, made: usize) -> Option<Goal> {
        let sp = self.sp;
        let (x0, x1, x2) = sp.split(made / sp.w);
        let lx = made % sp.w;
        let mut needs = vec![usize::MAX; sp.ax[0].d];
        let mut s0 = Vec::new();
        for &r0 in &goal.sets[0] {
            for &b0 in &self.pre[0][x0][r0] {
                let need = goal.need[r0].saturating_sub((sp.bonus && x0 == b0) as usize);
                if lx < need { continue; }
                if needs[b0] == usize::MAX { s0.push(b0); }
                needs[b0] = needs[b0].min(need);
            }
        }
        let s1: Vec<usize> = goal.sets[1].iter().flat_map(|&r| self.pre[1][x1][r].iter().copied()).collect();
        let s2: Vec<usize> = goal.sets[2].iter().flat_map(|&r| self.pre[2][x2][r].iter().copied()).collect();
        if s0.is_empty() || s1.is_empty() || s2.is_empty() { return None; }
        Some(Goal::new(sp, [s0, s1, s2], needs))
    }

    fn take(&mut self, g: usize) -> usize {
        self.counts[g] -= 1;
        self.remaining -= 1;
        self.version += 1;
        self.groups[g].entries[self.counts[g]]
    }
    fn undo(&mut self, taken: &[usize]) {
        for &g in taken { self.counts[g] += 1; self.remaining += 1; }
        self.version += 1;
    }

    /// Builds something accepted by `goal` from at most `budget` free pieces. `hint` is the
    /// cost the parent expects; below the root a part needing far more is a dead end.
    fn build<H: Hooks>(&mut self, h: &mut H, goal: &Goal, budget: usize, hint: usize, root: bool, slack: usize) -> Option<Built> {
        if budget < 1 || self.expired(h) { return None; }
        let most = budget.min(self.remaining).min(if root { usize::MAX } else { hint * slack + slack });
        let mut depth = most.min(hint).max(1);
        let reached = loop {
            let r = self.relax(h, goal, depth)?;
            if r != INF || depth >= most { break r; }
            depth = most.min(depth * 2);
        };
        if reached == INF { return None; }
        let list = self.options(h, goal);
        let mut tried = 0;
        for opt in list {
            if self.timeout { return None; }
            if opt.cost > budget { break; }
            if tried > 0 {
                self.discrepancies -= 1;
                if self.discrepancies < 0 { return None; }
            }
            tried += 1;
            match opt.choice {
                Choice::Leaf(g) => {
                    let i = self.take(g);
                    let item = self.items[i];
                    return Some(Built { item, made: self.groups[g].code, taken: vec![g], leaves: 1, tree: Tree::Leaf(i) });
                }
                Choice::Pair { a, b, need, ca, cb } => {
                    // The more expensive half first: it is the one most likely to run short.
                    let (first, reserve, first_cost) = if ca >= cb { (a, cb, ca) } else { (b, ca, cb) };
                    let g1 = self.exact(first, need);
                    let Some(left) = self.build(h, &g1, budget.saturating_sub(reserve), first_cost, false, 2) else { continue };
                    let right = match self.partner(goal, left.made) {
                        Some(g2) => self.build(h, &g2, budget - left.leaves, reserve, false, self.slack),
                        None => None,
                    };
                    let Some(right) = right else { self.undo(&left.taken); continue };
                    let item = merge(self.t, &left.item, &right.item);
                    let made = item.and_then(|x| self.sp.code(&x));
                    match (item, made) {
                        (Some(item), Some(made)) if goal.accepts(self.sp, made / self.sp.w, made % self.sp.w) => {
                            let mut taken = left.taken;
                            taken.extend_from_slice(&right.taken);
                            return Some(Built { item, made, taken, leaves: left.leaves + right.leaves, tree: Tree::Merge(Box::new(left.tree), Box::new(right.tree)) });
                        }
                        _ => { self.undo(&right.taken); self.undo(&left.taken); continue; }
                    }
                }
            }
        }
        None
    }

    fn root_goal(&self) -> Goal {
        let sp = self.sp;
        let set = |k: usize| sp.ax[k].goal.map(|g| vec![g]).unwrap_or_else(|| (0..sp.ax[k].d).collect());
        Goal::new(sp, [set(0), set(1), set(2)], vec![sp.top; sp.ax[0].d])
    }

    /// One run: attempt after attempt with growing noise, each looking for something
    /// shorter than the last. Returns the plans of this run, shortest first.
    #[allow(clippy::too_many_arguments)]
    fn run<H: Hooks>(&mut self, h: &mut H, mut limit: usize, seed: u32, noise_base: f64, patience: usize, give_up: usize, deadline: f64) -> Vec<Tree> {
        self.rnd = if seed == 0 { 1 } else { seed };
        self.deadline = deadline;
        self.timeout = false;
        let root = self.root_goal();
        let mut plans: Vec<Tree> = Vec::new();
        let mut quiet = 0;
        for attempt in 0.. {
            limit = limit.min(h.bound().saturating_sub(1));
            if limit < 1 || limit < h.floor() { self.settled = true; break; }
            self.ceiling = limit;
            self.noise = if attempt > 0 { (0.5 + attempt as f64 * 0.25).min(3.0) } else { noise_base };
            self.discrepancies = (DISC as i64) * (1 + attempt as i64);
            match self.build(h, &root, limit, 8, true, 2) {
                None => {
                    if self.timeout { break; }
                    quiet += 1;
                    if quiet >= if plans.is_empty() { give_up } else { patience } { break; }
                }
                Some(node) => {
                    self.undo(&node.taken);
                    limit = limit.min(node.leaves - 1);
                    if plans.contains(&node.tree) { quiet += 1; } else { plans.push(node.tree); quiet = 0; }
                    if quiet >= patience { break; }
                }
            }
        }
        plans.sort_by_key(|p| p.leaves());
        plans
    }
}

// ---------------------------------------------------------------- exact subtree solver

/// Fewest pieces for any code in `req`, from the given free pieces, with at most `limit`
/// pieces. Bottom-up over real pieces, pruned by relaxed distances to `req`.
struct Exact<'a> {
    sp: &'a Space,
}

#[derive(Clone, Copy)]
struct St {
    code: u32,
    used: [u16; MAX_REPAIR],
    n: u8,
    left: u32,
    right: u32,
    group: u16,
}

enum Solved { Found(Tree), None, Unknown }

impl<'a> Exact<'a> {
    #[allow(clippy::too_many_arguments)]
    fn solve<H: Hooks>(&self, h: &mut H, free: &[(usize, usize)], req: &[bool], limit: usize, deadline: f64, room: usize) -> Solved {
        let sp = self.sp;
        let w = sp.w;
        let limit = limit.min(MAX_REPAIR).min(free.len());
        if limit == 0 { return Solved::None; }
        // Pieces grouped by code; `left[g]` pieces of group g.
        let mut by_code: HashMap<usize, usize> = HashMap::new();
        let mut groups: Vec<(usize, Vec<usize>)> = Vec::new();
        for &(i, code) in free {
            let g = *by_code.entry(code).or_insert_with(|| { groups.push((code, Vec::new())); groups.len() - 1 });
            groups[g].1.push(i);
        }
        if groups.len() >= u16::MAX as usize { return Solved::Unknown; }
        for (code, list) in &groups {
            if req[*code] { return Solved::Found(Tree::Leaf(list[0])); }
        }
        if limit == 1 { return Solved::None; }
        // Relaxation up to `limit` (pieces reusable), then distances to `req`.
        let size = sp.size();
        let mut best = vec![255u8; size];
        let mut tent = vec![255u8; size];
        let mut buckets: Vec<Vec<u32>> = vec![Vec::new(); limit + 2];
        for (code, _) in &groups { if tent[*code] > 1 { tent[*code] = 1; buckets[1].push(*code as u32); } }
        let mut ent: Vec<(usize, usize)> = Vec::new(); // (code, cost)
        for c in 1..=limit {
            let bucket = std::mem::take(&mut buckets[c]);
            for (q, &code) in bucket.iter().enumerate() {
                if q & 63 == 63 && h.now() > deadline { return Solved::Unknown; }
                let code = code as usize;
                if best[code] as usize <= c { continue; }
                let t = code / w;
                let mut l = (code % w) as isize;
                while l >= 0 && best[t * w + l as usize] as usize > c { best[t * w + l as usize] = c as u8; l -= 1; }
                ent.push((code, c));
                for i in 0..ent.len() {
                    let (other, oc) = ent[i];
                    let cost = c + oc;
                    if cost > limit { break; }
                    let next = sp.merge_code(code, other);
                    if best[next] as usize > cost && tent[next] as usize > cost { tent[next] = cost as u8; buckets[cost].push(next as u32); }
                }
            }
            if h.now() > deadline { return Solved::Unknown; }
        }
        let mut away = vec![255u8; ent.len()];
        let mut away_best = vec![255u8; size];
        let settle = |away: &mut [u8], away_best: &mut [u8], i: usize, v: u8| {
            away[i] = v;
            let (code, _) = ent[i];
            let t = code / w;
            for l in 0..=(code % w) { let k = t * w + l; if away_best[k] > v { away_best[k] = v; } }
        };
        let mut any = false;
        for i in 0..ent.len() { if req[ent[i].0] { settle(&mut away, &mut away_best, i, 0); any = true; } }
        if !any { return Solved::None; }
        let mut changed = true;
        while changed {
            changed = false;
            for i in (0..ent.len()).rev() {
                if i & 63 == 0 && h.now() > deadline { return Solved::Unknown; }
                let (code, cost) = ent[i];
                let mut value = away[i] as usize;
                if cost >= limit || value == 0 { continue; }
                for &(other, oc) in &ent {
                    if cost + oc > limit || oc >= value { break; }
                    let next = away_best[sp.merge_code(code, other)] as usize;
                    if next != 255 && next + oc < value { value = next + oc; }
                }
                if value < away[i] as usize { settle(&mut away, &mut away_best, i, value as u8); changed = true; }
            }
            if h.now() > deadline { return Solved::Unknown; }
        }
        let fine = |code: usize, n: usize| { let a = away_best[code]; a != 255 && a as usize + n <= limit };

        // Layers by size: code -> states. A state lists the groups it uses (sorted).
        let counts: Vec<usize> = groups.iter().map(|g| g.1.len()).collect();
        let mut states: Vec<St> = Vec::new();
        let mut layers: Vec<(Vec<u32>, HashMap<u32, Vec<u32>>)> = vec![(Vec::new(), HashMap::new()); limit + 1];
        let mut seen: HashMap<u32, (HashSet<[u16; MAX_REPAIR]>, Vec<(u8, [u16; MAX_REPAIR])>)> = HashMap::new();
        // Returns the new state index when it is kept.
        let mut put = |states: &mut Vec<St>, layers: &mut Vec<(Vec<u32>, HashMap<u32, Vec<u32>>)>, st: St| -> bool {
            let entry = seen.entry(st.code).or_insert_with(|| (HashSet::new(), Vec::new()));
            if !entry.0.insert(st.used) { return false; }
            // A result already made from a subset of these pieces adds nothing.
            for (n, small) in &entry.1 { if subset(&small[..*n as usize], &st.used[..st.n as usize]) { return false; } }
            if entry.1.len() < 24 { entry.1.push((st.n, st.used)); }
            let idx = states.len() as u32;
            states.push(st);
            let (order, map) = &mut layers[st.n as usize];
            map.entry(st.code).or_insert_with(|| { order.push(st.code); Vec::new() }).push(idx);
            true
        };
        for (g, (code, _)) in groups.iter().enumerate() {
            if !fine(*code, 1) { continue; }
            let mut used = [u16::MAX; MAX_REPAIR];
            used[0] = g as u16;
            put(&mut states, &mut layers, St { code: *code as u32, used, n: 1, left: u32::MAX, right: u32::MAX, group: g as u16 });
        }
        let mut ticks = 0u32;
        let mut merged = [u16::MAX; MAX_REPAIR];
        for n in 2..=limit {
            for i in 1..=n / 2 {
                let j = n - i;
                let codes_a = layers[i].0.clone();
                let codes_b = layers[j].0.clone();
                for &ca in &codes_a {
                    for &cb in &codes_b {
                        if i == j && cb < ca { continue; }
                        let code = sp.merge_code(ca as usize, cb as usize);
                        if !fine(code, n) { continue; }
                        let sa = layers[i].1[&ca].clone();
                        let sb = layers[j].1[&cb].clone();
                        let same = i == j && ca == cb;
                        for (x, &ia) in sa.iter().enumerate() {
                            let start = if same { x } else { 0 };
                            for &ib in &sb[start..] {
                                ticks = ticks.wrapping_add(1);
                                if ticks & 1023 == 0 && h.now() > deadline { return Solved::Unknown; }
                                let (a, b) = (states[ia as usize], states[ib as usize]);
                                if !union(&a.used[..a.n as usize], &b.used[..b.n as usize], &counts, &mut merged) { continue; }
                                let st = St { code: code as u32, used: merged, n: n as u8, left: ia, right: ib, group: u16::MAX };
                                if put(&mut states, &mut layers, st) && req[code] {
                                    let mut taken = vec![0usize; groups.len()];
                                    return Solved::Found(rebuild(&states, states.len() - 1, &groups, &mut taken));
                                }
                                if states.len() > room { return Solved::Unknown; }
                            }
                        }
                    }
                }
            }
        }
        Solved::None
    }
}

/// `a` ⊆ `b` as multisets (both sorted).
fn subset(a: &[u16], b: &[u16]) -> bool {
    let mut j = 0;
    for &x in a {
        while j < b.len() && b[j] < x { j += 1; }
        if j == b.len() || b[j] != x { return false; }
        j += 1;
    }
    true
}

/// Sorted union of two multisets into `out`; false when a group is used more often than
/// it has pieces.
fn union(a: &[u16], b: &[u16], counts: &[usize], out: &mut [u16; MAX_REPAIR]) -> bool {
    if a.len() + b.len() > MAX_REPAIR { return false; }
    let (mut i, mut j, mut k) = (0, 0, 0);
    let mut run = 0usize;
    let mut last = u16::MAX;
    while i < a.len() || j < b.len() {
        let x = if j == b.len() || (i < a.len() && a[i] <= b[j]) { i += 1; a[i - 1] } else { j += 1; b[j - 1] };
        if x == last { run += 1; } else { run = 1; last = x; }
        if run > counts[x as usize] { return false; }
        out[k] = x;
        k += 1;
    }
    for slot in out.iter_mut().skip(k) { *slot = u16::MAX; }
    true
}

fn rebuild(states: &[St], i: usize, groups: &[(usize, Vec<usize>)], taken: &mut [usize]) -> Tree {
    let s = states[i];
    if s.left == u32::MAX {
        let g = s.group as usize;
        let item = groups[g].1[taken[g]];
        taken[g] += 1;
        return Tree::Leaf(item);
    }
    let a = rebuild(states, s.left as usize, groups, taken);
    let b = rebuild(states, s.right as usize, groups, taken);
    Tree::Merge(Box::new(a), Box::new(b))
}

// ---------------------------------------------------------------- repair

/// A plan laid out in pre-order with parents before children.
struct Laid {
    kids: Vec<Option<(usize, usize)>>,
    leaf: Vec<usize>,
    code: Vec<usize>,
    leaves: Vec<usize>,
    items: Vec<Vec<usize>>,
}

fn lay(sp: &Space, t: &Tables, items: &[Item], tree: &Tree) -> Option<Laid> {
    let mut l = Laid { kids: Vec::new(), leaf: Vec::new(), code: Vec::new(), leaves: Vec::new(), items: Vec::new() };
    fn walk(sp: &Space, t: &Tables, items: &[Item], tree: &Tree, l: &mut Laid) -> Option<(usize, Item)> {
        let me = l.kids.len();
        l.kids.push(None); l.leaf.push(usize::MAX); l.code.push(0); l.leaves.push(0); l.items.push(Vec::new());
        let item = match tree {
            Tree::Leaf(i) => { l.leaf[me] = *i; l.leaves[me] = 1; l.items[me] = vec![*i]; *items.get(*i)? }
            Tree::Merge(a, b) => {
                let (ia, xa) = walk(sp, t, items, a, l)?;
                let (ib, xb) = walk(sp, t, items, b, l)?;
                l.kids[me] = Some((ia, ib));
                l.leaves[me] = l.leaves[ia] + l.leaves[ib];
                let mut own = l.items[ia].clone();
                own.extend_from_slice(&l.items[ib]);
                l.items[me] = own;
                merge(t, &xa, &xb)?
            }
        };
        l.code[me] = sp.code(&item)?;
        Some((me, item))
    }
    walk(sp, t, items, tree, &mut l)?;
    Some(l)
}

fn rebuild_with(l: &Laid, node: usize, at: usize, with: &Tree) -> Tree {
    if node == at { return with.clone(); }
    match l.kids[node] {
        None => Tree::Leaf(l.leaf[node]),
        Some((a, b)) => Tree::Merge(Box::new(rebuild_with(l, a, at, with)), Box::new(rebuild_with(l, b, at, with))),
    }
}

fn fingerprint(req: &[bool], free: &[(usize, usize)], limit: usize) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325 ^ limit as u64;
    let mut mix = |x: u64| { h ^= x; h = h.wrapping_mul(0x100000001b3); };
    for (i, &r) in req.iter().enumerate() { if r { mix(i as u64); } }
    mix(u64::MAX);
    for &(i, _) in free { mix(i as u64); }
    h
}

#[allow(clippy::too_many_arguments)]
/// Returns the plan and whether it is proven shortest (the whole plan fitted the exact
/// solver, which found nothing shorter in the whole armory).
fn repair<H: Hooks>(h: &mut H, t: &Tables, sp: &Space, items: &[Item], usable: &[(usize, usize)], target: &Target, mut tree: Tree, k: usize, deadline: f64, tried: &mut HashSet<u64>) -> (Tree, bool) {
    let mut proven = false;
    let k = k.min(MAX_REPAIR + 1);
    'improve: loop {
        if h.now() >= deadline { break; }
        let Some(l) = lay(sp, t, items, &tree) else { break };
        let size = sp.size();
        // What each node may become without taking the plan off target, from the root down.
        let mut req: Vec<Option<Vec<bool>>> = vec![None; l.kids.len()];
        req[0] = Some((0..size).map(|c| sp.root_accepts(c)).collect());
        for v in 0..l.kids.len() {
            let Some((a, b)) = l.kids[v] else { continue };
            let parent = req[v].take().unwrap_or_default();
            for (child, sib) in [(a, b), (b, a)] {
                if l.leaves[child] < 2 { continue; }
                let sc = l.code[sib];
                req[child] = Some((0..size).map(|x| parent[sp.merge_code(x, sc)]).collect());
            }
            if l.leaves[v] <= k { req[v] = Some(parent); }
        }
        let mut in_plan = vec![false; items.len()];
        for &i in &l.items[0] { in_plan[i] = true; }
        let mut candidates: Vec<usize> = (0..l.kids.len()).filter(|&v| l.leaves[v] >= 2 && l.leaves[v] <= k && req[v].is_some()).collect();
        candidates.sort_by(|&a, &b| l.leaves[b].cmp(&l.leaves[a]).then(a.cmp(&b)));
        let exact = Exact { sp };
        for (n, &v) in candidates.iter().enumerate() {
            let now = h.now();
            if now >= deadline { break 'improve; }
            let own: HashSet<usize> = l.items[v].iter().copied().collect();
            let free: Vec<(usize, usize)> = usable.iter().copied().filter(|(i, _)| !in_plan[*i] || own.contains(i)).collect();
            let r = req[v].as_ref().unwrap();
            let key = fingerprint(r, &free, l.leaves[v]);
            if v != 0 && !tried.insert(key) { continue; }
            // A share of the time left, more for larger subtrees.
            let slice = ((deadline - now) / (candidates.len() - n) as f64 * 3.0).clamp(5.0, 400.0);
            match exact.solve(h, &free, r, l.leaves[v] - 1, (now + slice).min(deadline), 400_000) {
                Solved::Found(sub) => {
                    let next = rebuild_with(&l, 0, v, &sub);
                    if next.leaves() < tree.leaves() && valid(t, items, target, &next) {
                        tree = next;
                        continue 'improve;
                    }
                }
                Solved::None => if v == 0 { proven = true; },
                Solved::Unknown => {}
            }
        }
        break;
    }
    (tree, proven)
}

// ---------------------------------------------------------------- rebuilding a part

/// The goal of every node of a laid-out plan: what it may become while the whole plan stays
/// on target. Axes merge independently, so each goal is again a product of sets (the
/// builder's `partner`), with the level needed per base.
fn goals(b: &Builder, l: &Laid) -> Vec<Option<Goal>> {
    let mut out: Vec<Option<Goal>> = vec![None; l.kids.len()];
    out[0] = Some(b.root_goal());
    for v in 0..l.kids.len() {
        let Some((x, y)) = l.kids[v] else { continue };
        let Some(g) = out[v].clone() else { continue };
        out[x] = b.partner(&g, l.code[y]);
        out[y] = b.partner(&g, l.code[x]);
    }
    out
}

/// Builds the part `v` of the plan again from the free pieces and its own, aiming for at
/// most `limit` pieces. Returns the new whole plan when one is found.
#[allow(clippy::too_many_arguments)]
fn rebuild_part<H: Hooks>(h: &mut H, t: &Tables, sp: &Space, items: &[Item], usable: &[(usize, usize)], l: &Laid, v: usize, goal: &Goal, limit: usize, seed: u32, deadline: f64) -> Option<Tree> {
    let mut in_plan = vec![false; items.len()];
    for &i in &l.items[0] { in_plan[i] = true; }
    for &i in &l.items[v] { in_plan[i] = false; }
    let free: Vec<(usize, usize)> = usable.iter().copied().filter(|(i, _)| !in_plan[*i]).collect();
    let mut part = Builder::new(t, sp, items, &free);
    part.rnd = seed.max(1);
    part.deadline = deadline;
    for attempt in 0..3 {
        if part.timeout { break; }
        part.noise = 0.5 + attempt as f64 * 0.5 + part.random();
        part.discrepancies = 30 + attempt as i64 * 30;
        part.ceiling = usize::MAX;
        if let Some(node) = part.build(h, goal, limit, l.leaves[v].min(limit), true, 2) {
            return Some(rebuild_with(l, 0, v, &node.tree));
        }
    }
    None
}

// ---------------------------------------------------------------- search

/// Long-plan search until the deadline (or until nothing shorter than `bound` can exist).
/// Returns the shortest plan found.
pub fn search<H: Hooks>(t: &Tables, items: &[Item], target: &Target, o: &Options, h: &mut H) -> Option<Tree> {
    let sp = Space::new(t, target)?;
    let usable: Vec<(usize, usize)> = items.iter().enumerate().filter_map(|(i, x)| sp.code(x).map(|c| (i, c))).collect();
    if usable.is_empty() { return None; }
    let mut builder = Builder::new(t, &sp, items, &usable);
    // Out of reach even with every piece reusable: nothing to build.
    let root = builder.root_goal();
    builder.deadline = o.deadline;
    if builder.relax(h, &root, o.max_leaves.min(usable.len()).min(254)) == Some(INF) { return None; }
    let mut proven = false;
    let mut best: Option<Tree> = None;
    let mut best_n = usize::MAX;
    // The plan the moves start from: the best one, or an equally long neighbour of it.
    let mut current: Option<Tree> = None;
    let mut seed = o.seed.max(1);
    let mut tried = HashSet::new();
    let mut runs = 0u32;
    let mut rnd = seed.wrapping_mul(2654435761) | 1;
    let mut random = move || { rnd = rnd.wrapping_mul(1664525).wrapping_add(1013904223); rnd as f64 / 4294967296.0 };
    let mut out = Vec::new();
    let mut stale = 0u32;
    let mut offer = |plan: Tree, best: &mut Option<Tree>, best_n: &mut usize, current: &mut Option<Tree>, h: &mut H| -> bool {
        let n = plan.leaves();
        if !valid(t, items, target, &plan) { return false; }
        if current.as_ref().map_or(true, |c| n <= c.leaves()) { *current = Some(plan.clone()); }
        if n >= *best_n || n >= h.bound() { return false; }
        *best_n = n;
        out.clear();
        plan.postorder(&mut out);
        h.plan(&out);
        *best = Some(plan);
        true
    };
    loop {
        let now = h.now();
        if now >= o.deadline { break; }
        let limit = o.max_leaves.min(best_n.saturating_sub(1)).min(h.bound().saturating_sub(1)).min(usable.len());
        if limit < 1 || limit < h.floor() { break; }
        seed = seed.wrapping_add(o.step.max(1));
        runs += 1;
        // Mostly moves around the current plan once there is one; now and then a fresh run.
        if let Some(plan) = current.clone().filter(|_| runs % o.fresh.max(1) != 0) {
            let Some(l) = lay(&sp, t, items, &plan) else { current = None; continue };
            let goal = goals(&builder, &l);
            let n = l.leaves[0];
            // A part of the plan, at most half of it, larger parts less often.
            let parts: Vec<usize> = (1..l.kids.len()).filter(|&v| l.leaves[v] >= 2 && (l.leaves[v] as f64) <= (n as f64 * o.part).max(2.0) && goal[v].is_some()).collect();
            if parts.is_empty() { current = None; continue; }
            let v = parts[(random() * parts.len() as f64) as usize];
            // A shorter part, or (to move along a plateau) one as long.
            let want = if random() < o.plateau { l.leaves[v] } else { l.leaves[v] - 1 };
            let part_deadline = (now + 250.0).min(o.deadline);
            if let Some(next) = rebuild_part(h, t, &sp, items, &usable, &l, v, goal[v].as_ref().unwrap(), want, seed, part_deadline) {
                let until = (h.now() + 300.0).min(o.deadline);
                let (next, proof) = if o.repair >= 2 && next.leaves() < n { repair(h, t, &sp, items, &usable, target, next, o.repair, until, &mut tried) } else { (next, false) };
                proven |= proof;
                let spent = h.now() - now;
                h.note("move", spent, next.leaves() < n);
                h.note(if want < l.leaves[v] { "move-short-found" } else { "move-equal-found" }, 0.0, next.leaves() < n);
                if next.leaves() < n { stale = 0; } else { stale += 1; }
                if next.leaves() <= n { current = None; offer(next, &mut best, &mut best_n, &mut current, h); }
                if proven { break; }
            } else { let spent = h.now() - now; h.note("move", spent, false); h.note(if want < l.leaves[v] { "move-short-none" } else { "move-equal-none" }, 0.0, false); stale += 1; }
            if stale > o.reset { current = best.clone(); stale = 0; }
            continue;
        }
        // Short runs: a dead end is given up quickly and the next seed tried.
        // The first run starts without noise and is patient, as builder.js does: it usually
        // gives a first plan within a fraction of a second. Later runs are short.
        let first = best.is_none() && runs == 1;
        let noise_base = if first { 0.0 } else { 0.3 + (runs % 5) as f64 * 0.4 };
        let plans = builder.run(h, limit, seed, noise_base, 3, if first { 12 } else { GIVE_UP }, o.deadline);
        let spent = h.now() - now;
        h.note("run", spent, !plans.is_empty());
        if builder.settled { break; }
        if let Some(plan) = plans.into_iter().next() {
            let (before, start) = (plan.leaves(), h.now());
            let (plan, proof) = if o.repair >= 2 { repair(h, t, &sp, items, &usable, target, plan, o.repair, o.deadline, &mut tried) } else { (plan, false) };
            let spent = h.now() - start;
            h.note("repair", spent, plan.leaves() < before);
            if best.is_none() || plan.leaves() < best_n { current = None; }
            offer(plan, &mut best, &mut best_n, &mut current, h);
            if proof { break; }
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ladder(d: usize) -> Vec<u8> {
        let mut m = vec![0u8; d * d];
        // The R21 shape: two neighbours give one higher, identity on the diagonal.
        for i in 0..d { for j in 0..d { m[i * d + j] = if i == j { i as u8 } else { ((i + j + 3) / 2).min(d - 1) as u8 }; } }
        m
    }

    #[test]
    fn postorder_round_trip() {
        let t = Tree::Merge(Box::new(Tree::Leaf(3)), Box::new(Tree::Merge(Box::new(Tree::Leaf(0)), Box::new(Tree::Leaf(7)))));
        let mut v = Vec::new();
        t.postorder(&mut v);
        assert_eq!(v, vec![3, 0, 7, -1, -1]);
        assert_eq!(Tree::from_postorder(&v), Some(t));
    }

    #[test]
    fn multiset_helpers() {
        assert!(subset(&[1, 3], &[1, 2, 3]));
        assert!(!subset(&[1, 1], &[1, 2]));
        let mut out = [u16::MAX; MAX_REPAIR];
        assert!(union(&[0, 2], &[1, 2], &[1, 1, 2], &mut out));
        assert_eq!(&out[..4], &[0, 1, 2, 2]);
        assert!(!union(&[0], &[0], &[1], &mut out));
    }

    #[test]
    fn ladder_plan_is_valid_and_repaired() {
        let (nb, np, ns) = (4usize, 11usize, 11usize);
        let t = Tables { nb, np, ns, m0: ladder(nb), m1: ladder(np - 1), m2: ladder(ns - 1) };
        let mut seed = 9u32;
        let mut rnd = |n: usize| { seed = seed.wrapping_mul(1664525).wrapping_add(1013904223); (seed >> 8) as usize % n };
        let items: Vec<Item> = (0..40).map(|_| Item { vals: [rnd(nb) as i32, rnd(4) as i32, rnd(4) as i32], level: rnd(4) as u8 }).collect();
        let target = Target { vals: [None, Some(6), Some(6)], min_level: 0 };
        let o = Options { deadline: f64::INFINITY, ..Default::default() };
        struct Limited(u32);
        impl Hooks for Limited { fn now(&mut self) -> f64 { self.0 += 1; self.0 as f64 } }
        let plan = search(&t, &items, &target, &Options { deadline: 200_000.0, ..o }, &mut Limited(0)).expect("a plan");
        assert!(valid(&t, &items, &target, &plan));
    }
}
