//! State shared by the passes of one planner run: the category's tables, the stock, the
//! progress meter and the memory shared with other threads.

use crate::core::{Closure, Tables};
use crate::host;
use crate::long::Item;
use crate::plan::num;
use std::collections::HashMap;
use std::rc::Rc;

/// The relaxed table of one stage of the exact search and the distances to the target.
pub struct Prep {
    pub table: Rc<Closure>,
    pub depth: usize,
    pub least: usize,
    pub away: Option<Rc<Vec<u8>>>,
}

pub struct Ctx {
    pub t: Tables,
    pub stock: Vec<Item>,
    pub phase: Option<&'static str>,
    pub started: f64,
    last_update: f64,
    /// States of the search from the target (held to the state limit).
    pub states: usize,
    /// Results assembled bottom-up (with their own memory cap).
    pub built: usize,
    /// Stages of the exact search over the whole stock, by (reach, top, cap).
    pub memo: HashMap<(usize, usize, usize), Rc<Prep>>,
    /// Whether progress is wanted at all (the quick API sends none).
    pub quiet: bool,
}

impl Ctx {
    pub fn new(t: Tables, stock: Vec<Item>) -> Ctx {
        let started = host::now();
        Ctx { t, stock, phase: None, started, last_update: started, states: 0, built: 0, memo: HashMap::new(), quiet: false }
    }
    fn head(&self, time: f64) -> String {
        let phase = self.phase.map_or("null".to_string(), |p| format!("\"{p}\""));
        format!("{{\"phase\":{phase},\"states\":{},\"elapsed\":{}", self.states + self.built, num(time - self.started))
    }
    /// The phase and the states so far, at most every two seconds unless forced.
    pub fn report(&mut self, time: f64, force: bool) {
        if self.quiet || (!force && time - self.last_update < 2000.0) { return; }
        self.last_update = time;
        let mut s = self.head(time);
        s.push('}');
        host::progress(&s);
    }
    /// A partial result: `extra` is a list of JSON fields (`"plans":[...],...`).
    pub fn tell(&mut self, extra: &str) {
        if self.quiet { return; }
        let mut s = self.head(host::now());
        if !extra.is_empty() { s.push(','); s.push_str(extra); }
        s.push('}');
        host::progress(&s);
    }
    /// The ingredients of the best plan any thread holds (infinity when none).
    pub fn shared_bound(&self) -> f64 {
        let v = host::shared(0, 0);
        if v > 0 { v as f64 } else { f64::INFINITY }
    }
    pub fn publish(&self, count: usize) { host::shared(1, count.min(i32::MAX as usize) as i32); }
    pub fn publish_floor(&self, leaves: i64) { host::shared(2, leaves.clamp(0, i32::MAX as i64) as i32); }
    /// A size excluded by the exact search: other threads may stop at it.
    pub fn on_through(&mut self, through: usize) {
        self.publish_floor(through as i64 + 1);
        self.tell(&format!("\"through\":{}", through as i64 - 1));
    }
}
