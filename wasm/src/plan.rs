//! Plans of the planner: trees of real merges over owned pieces and purchases, with the
//! fields the page shows (result, ingredients, purchases, cost), and their JSON form.

use crate::core::Tables;
use crate::long::{merge as forge, Item, Target};
use std::fmt::Write as _;
use std::rc::Rc;

/// A leaf: an owned piece (index into the stock) or a purchase. `offer` is the index of
/// the offer it comes from, or -1 for a purchase from the catalogue (no offer, no price).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Leaf {
    Own(usize),
    Buy { offer: i32, price: Option<f64> },
}

pub enum Body {
    Leaf(Leaf),
    Merge(Plan, Plan),
}

/// A plan node. Clones share the tree, and `same` tells whether two are the very same plan.
#[derive(Clone)]
pub struct Plan {
    pub item: Item,
    pub count: usize,
    pub purchases: usize,
    pub cost: f64,
    pub body: Rc<Body>,
}

/// What identifies a piece in a category: (base, prefix, suffix, level).
pub type Sig = (i32, i32, i32, u8);
pub fn sig(x: &Item) -> Sig { (x.vals[0], x.vals[1], x.vals[2], x.level) }

impl Plan {
    pub fn own(stock: &[Item], i: usize) -> Plan {
        Plan { item: stock[i], count: 1, purchases: 0, cost: 0.0, body: Rc::new(Body::Leaf(Leaf::Own(i))) }
    }
    pub fn buy(item: Item, offer: i32, price: Option<f64>) -> Plan {
        Plan { item, count: 1, purchases: 1, cost: price.unwrap_or(0.0), body: Rc::new(Body::Leaf(Leaf::Buy { offer, price })) }
    }
    /// The real merge of two plans, `None` when the forge refuses it (or both are one piece).
    pub fn join(t: &Tables, a: &Plan, b: &Plan) -> Option<Plan> {
        if let (Body::Leaf(Leaf::Own(x)), Body::Leaf(Leaf::Own(y))) = (&*a.body, &*b.body) {
            if x == y { return None; }
        }
        let item = forge(t, &a.item, &b.item)?;
        Some(Plan {
            item, count: a.count + b.count, purchases: a.purchases + b.purchases, cost: a.cost + b.cost,
            body: Rc::new(Body::Merge(a.clone(), b.clone())),
        })
    }
    pub fn same(&self, other: &Plan) -> bool { Rc::ptr_eq(&self.body, &other.body) }
    pub fn leaf(&self) -> Option<Leaf> { if let Body::Leaf(l) = &*self.body { Some(*l) } else { None } }
    /// Owned pieces used, in tree order.
    pub fn used(&self, out: &mut Vec<usize>) {
        match &*self.body {
            Body::Leaf(Leaf::Own(i)) => out.push(*i),
            Body::Leaf(_) => {}
            Body::Merge(a, b) => { a.used(out); b.used(out); }
        }
    }
    /// Leaves (pieces and purchases), in tree order.
    pub fn leaves<'a>(&'a self, out: &mut Vec<&'a Plan>) {
        match &*self.body {
            Body::Leaf(_) => out.push(self),
            Body::Merge(a, b) => { a.leaves(out); b.leaves(out); }
        }
    }
    /// The same recipe: the same ingredient types giving the same result.
    pub fn recipe_key(&self) -> (Vec<Sig>, [i32; 3]) {
        let mut leaves = Vec::new();
        self.leaves(&mut leaves);
        let mut sigs: Vec<Sig> = leaves.iter().map(|x| sig(&x.item)).collect();
        sigs.sort_unstable();
        (sigs, self.item.vals)
    }
    /// Purchases grouped by type and price: ((signature, price bits), quantity).
    pub fn basket(&self) -> Vec<((Sig, Option<u64>), usize)> {
        let mut leaves = Vec::new();
        self.leaves(&mut leaves);
        let mut out: Vec<((Sig, Option<u64>), usize)> = Vec::new();
        for x in leaves {
            if let Some(Leaf::Buy { price, .. }) = x.leaf() {
                let key = (sig(&x.item), price.map(f64::to_bits));
                if let Some(e) = out.iter_mut().find(|e| e.0 == key) { e.1 += 1; } else { out.push((key, 1)); }
            }
        }
        out
    }
    pub fn basket_key(&self) -> Vec<((Sig, Option<u64>), usize)> {
        let mut b = self.basket();
        b.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        b
    }
    /// `{"o":[post-order],"b":[[offer,base,prefix,suffix,level,price]...]}`: a leaf >= 0 is a
    /// stock index, -1 merges the two values before it, -2 - k is purchase k of `b`
    /// (price -1 = catalogue).
    pub fn json(&self, out: &mut String) {
        let mut order = Vec::new();
        let mut buys = Vec::new();
        fn walk(p: &Plan, order: &mut Vec<i64>, buys: &mut Vec<(i32, Item, f64)>) {
            match &*p.body {
                Body::Leaf(Leaf::Own(i)) => order.push(*i as i64),
                Body::Leaf(Leaf::Buy { offer, price }) => {
                    order.push(-2 - buys.len() as i64);
                    buys.push((*offer, p.item, price.unwrap_or(-1.0)));
                }
                Body::Merge(a, b) => { walk(a, order, buys); walk(b, order, buys); order.push(-1); }
            }
        }
        walk(self, &mut order, &mut buys);
        out.push_str("{\"o\":[");
        for (i, v) in order.iter().enumerate() {
            if i > 0 { out.push(','); }
            let _ = write!(out, "{v}");
        }
        out.push_str("],\"b\":[");
        for (i, (offer, item, price)) in buys.iter().enumerate() {
            if i > 0 { out.push(','); }
            let _ = write!(out, "[{},{},{},{},{},{}]", offer, item.vals[0], item.vals[1], item.vals[2], item.level, num(*price));
        }
        out.push_str("]}");
    }
}

/// A number for JSON (no NaN or infinities there).
pub fn num(v: f64) -> String {
    if v.is_finite() { if v == v.trunc() && v.abs() < 9e15 { format!("{}", v as i64) } else { format!("{v}") } } else { "null".into() }
}

pub fn plans_json(out: &mut String, plans: &[Plan]) {
    out.push('[');
    for (i, p) in plans.iter().enumerate() {
        if i > 0 { out.push(','); }
        p.json(out);
    }
    out.push(']');
}

pub fn opt_json(out: &mut String, plan: Option<&Plan>) {
    match plan { Some(p) => p.json(out), None => out.push_str("null") }
}

pub fn matches(item: &Item, target: &Target) -> bool { crate::long::matches(item, target) }

/// The gap between a result and the target, as `distance` in engine.js.
pub fn distance(t: &Tables, item: &Item, target: &Target) -> i64 {
    let mut sum = (target.min_level as i64 - item.level as i64).max(0);
    for i in 0..3 {
        let Some(want) = target.vals[i] else { continue };
        let value = item.vals[i];
        if value == want { continue; }
        if want == -1 { sum += 1; }
        else if value == -1 { sum += if i == 1 { t.np as i64 - 1 } else { t.ns as i64 - 1 }; }
        else { sum += (value - want).abs() as i64; }
    }
    sum
}

/// Vocabulary sizes per axis (base, prefix, suffix).
pub fn vocab(t: &Tables, axis: usize) -> usize { [t.nb, t.np - 1, t.ns - 1][axis] }
