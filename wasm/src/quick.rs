//! The quick first pass (formerly `searchPlans` in engine.js): every tree of up to five
//! separate pieces, layer by layer, with an optional purchase added as the last merge.

use crate::core::Tables;
use crate::host::now;
use crate::long::{Item, Target};
use crate::plan::{distance, matches, sig, Leaf, Plan, Sig};
use std::collections::HashSet;

pub struct QuickOptions {
    pub max_leaves: usize,
    pub budget: f64,
    pub state_limit: usize,
    pub include_nearby: bool,
    pub shopping: bool,
    pub shopping_budget: Option<f64>,
    pub purchase_level: u8,
}

pub struct QuickResult {
    pub owned: Vec<Plan>,
    pub shopping: Vec<Plan>,
    pub closest: Vec<Plan>,
    pub complete: bool,
    pub shopping_complete: bool,
    pub reason: &'static str,
    pub completed_leaves: usize,
    pub states: usize,
    pub examined: usize,
    pub eligible: usize,
    pub max_leaves: usize,
    pub elapsed: f64,
}

struct Entry { node: Plan, mask: Vec<u16> }

fn disjoint(a: &[u16], b: &[u16]) -> bool { a.iter().all(|x| !b.contains(x)) }

/// `stock`: pieces of the target's category, not protected. Leaves of the plans index it.
pub fn search(t: &Tables, stock: &[Item], target: &Target, o: &QuickOptions) -> QuickResult {
    let max_leaves = o.max_leaves.clamp(2, 5);
    let start = now();
    let mut found = Vec::new();
    let mut layers: Vec<Vec<Entry>> = (0..=max_leaves).map(|_| Vec::new()).collect();
    let (mut states, mut examined, mut complete, mut reason, mut completed_leaves) = (0usize, 0usize, true, "", 1usize);
    let keep_nearby = o.include_nearby;
    let mut nearby: Vec<Plan> = Vec::new();
    let mut nearby_seen: HashSet<Sig> = HashSet::new();
    let wants = |k: usize| target.vals[k].is_some_and(|v| v >= 0);
    let eligible: Vec<usize> = (0..stock.len()).filter(|&i| {
        let a = &stock[i];
        a.level <= 17 && (keep_nearby || ((!wants(1) || a.vals[1] >= 0) && (!wants(2) || a.vals[2] >= 0)))
    }).collect();
    let mut record = |node: &Plan, found: &mut Vec<Plan>| {
        if matches(&node.item, target) { found.push(node.clone()); }
        else if keep_nearby && nearby_seen.insert(sig(&node.item)) { nearby.push(node.clone()); }
    };
    for (i, &s) in eligible.iter().enumerate() {
        let node = Plan::own(stock, s);
        record(&node, &mut found);
        layers[1].push(Entry { node, mask: vec![i as u16] });
    }
    let expired = |states: usize| now() - start > o.budget || states >= o.state_limit;
    'outer: for size in 2..=max_leaves {
        let mut unique: HashSet<(Vec<u16>, [i32; 3], u8)> = HashSet::new();
        let mut layer = Vec::new();
        for left_size in 1..=size / 2 {
            let right_size = size - left_size;
            let (left, right) = (&layers[left_size], &layers[right_size]);
            for i in 0..left.len() {
                let from = if left_size == right_size { i + 1 } else { 0 };
                for j in from..right.len() {
                    examined += 1;
                    if (examined & 2047) == 0 && expired(states) {
                        complete = false;
                        reason = if states >= o.state_limit { "limit-states" } else { "limit-time" };
                        layers[size] = layer;
                        break 'outer;
                    }
                    let (a, b) = (&left[i], &right[j]);
                    if !disjoint(&a.mask, &b.mask) { continue; }
                    let Some(node) = Plan::join(t, &a.node, &b.node) else { continue };
                    let mut mask = [a.mask.as_slice(), b.mask.as_slice()].concat();
                    mask.sort_unstable();
                    if !unique.insert((mask.clone(), node.item.vals, node.item.level)) { continue; }
                    states += 1;
                    record(&node, &mut found);
                    layer.push(Entry { node, mask });
                    if states >= o.state_limit {
                        complete = false;
                        reason = "limit-states";
                        layers[size] = layer;
                        break 'outer;
                    }
                }
            }
        }
        layers[size] = layer;
        completed_leaves = size;
    }
    let mut shopping = Vec::new();
    let mut shopping_complete = !o.shopping;
    let shopping_deadline = match o.shopping_budget { None => start + o.budget, Some(b) => now() + b };
    if o.shopping && now() < shopping_deadline {
        // Each component solved in reverse for a purchase added as the final merge.
        shopping_complete = true;
        'shop: for size in 1..max_leaves {
            for entry in &layers[size] {
                if now() >= shopping_deadline { shopping_complete = false; break 'shop; }
                let node = &entry.node;
                let mut choices: [Vec<i32>; 3] = Default::default();
                for k in 0..3 {
                    let size_k = [t.nb, t.np - 1, t.ns - 1][k];
                    let mut indexes: Vec<i32> = (0..size_k as i32).collect();
                    if k > 0 { indexes.insert(0, -1); }
                    choices[k] = indexes.into_iter().filter(|&i| {
                        let actual = match k {
                            0 => t.m0[node.item.vals[0] as usize * t.nb + i as usize] as i32,
                            1 => if node.item.vals[1] < 0 || i < 0 { -1 } else { t.m1[node.item.vals[1] as usize * (t.np - 1) + i as usize] as i32 },
                            _ => if node.item.vals[2] < 0 || i < 0 { -1 } else { t.m2[node.item.vals[2] as usize * (t.ns - 1) + i as usize] as i32 },
                        };
                        target.vals[k].map_or(true, |v| v == actual)
                    }).collect();
                }
                for &base in &choices[0] { for &pre in &choices[1] { for &suf in &choices[2] {
                    examined += 1;
                    if (examined & 255) == 0 && now() >= shopping_deadline { shopping_complete = false; break 'shop; }
                    let purchase = Plan::buy(Item { vals: [base, pre, suf], level: o.purchase_level }, -1, None);
                    if let Some(result) = Plan::join(t, node, &purchase) {
                        if matches(&result.item, target) { shopping.push(result); }
                    }
                    if shopping.len() >= 6000 { shopping_complete = false; break 'shop; }
                }}}
            }
        }
    }
    let dedup = |list: Vec<Plan>| -> Vec<Plan> {
        let mut seen = HashSet::new();
        let mut out: Vec<Plan> = list.into_iter().filter(|p| {
            let mut used = Vec::new();
            p.used(&mut used);
            used.sort_unstable();
            let bought = if p.purchases > 0 { purchase_sig(p) } else { None };
            seen.insert((used, bought, sig(&p.item)))
        }).collect();
        out.sort_by(|a, b| a.count.cmp(&b.count).then(b.item.level.cmp(&a.item.level)));
        out.truncate(120);
        out
    };
    let mut closest: Vec<(i64, Plan)> = nearby.into_iter().map(|n| (distance(t, &n.item, target), n)).collect();
    closest.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.count.cmp(&b.1.count)).then(b.1.item.level.cmp(&a.1.item.level)));
    closest.truncate(24);
    QuickResult {
        owned: dedup(found), shopping: dedup(shopping), closest: closest.into_iter().map(|x| x.1).collect(),
        complete, shopping_complete, reason, completed_leaves, states, examined, eligible: eligible.len(), max_leaves,
        elapsed: now() - start,
    }
}

/// The purchase added last (the second child of the root).
fn purchase_sig(p: &Plan) -> Option<Sig> {
    if let crate::plan::Body::Merge(_, b) = &*p.body {
        if let Some(Leaf::Buy { .. }) = b.leaf() { return Some(sig(&b.item)); }
    }
    None
}
