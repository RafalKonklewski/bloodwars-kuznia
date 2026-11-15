//! The joint relaxation (`core::closure`) as the planner uses it: built from pieces with a
//! time allowance, and read as the fewest ingredients for a partly specified result.

use crate::core::{closure, Closure, Tables};
use crate::host::now;
use crate::long::Item;

pub fn triple(t: &Tables, vals: [i32; 3]) -> usize {
    (((vals[2] + 1) as usize * t.np) + (vals[1] + 1) as usize) * t.nb + vals[0] as usize
}

/// Relaxed table over (base, prefix, suffix, level) of `items`, levels above `top` folded.
/// A build that runs out of `allowance` ms stays usable (see `cost`).
pub fn build(t: &Tables, items: &[Item], top: usize, cap: usize, allowance: f64) -> Closure {
    let width = top + 1;
    let end = now() + allowance;
    let codes: Vec<u32> = items.iter().map(|x| (triple(t, x.vals) * width + (x.level as usize).min(top)) as u32).collect();
    closure(t, &codes, top, cap, || now() > end)
}

pub fn unpack(t: &Tables, tt: usize) -> [i32; 3] {
    [(tt % t.nb) as i32, ((tt / t.nb) % t.np) as i32 - 1, (tt / (t.nb * t.np)) as i32 - 1]
}

pub fn fits(t: &Tables, tt: usize, vals: &[Option<i32>; 3]) -> bool {
    let v = unpack(t, tt);
    (0..3).all(|k| vals[k].map_or(true, |x| x == v[k]))
}

/// Fewest ingredients for a result with these axes (None = any) and at least level `low`.
/// Everything not reached by an unfinished build costs at least `exact + 1`.
pub fn cost(t: &Tables, cl: &Closure, vals: &[Option<i32>; 3], low: i64) -> f64 {
    let top = cl.top;
    let width = top + 1;
    let level = low.clamp(0, top as i64) as usize;
    let unknown = if cl.full { f64::INFINITY } else { cl.exact as f64 + 1.0 };
    if let [Some(a), Some(b), Some(c)] = *vals {
        let value = cl.best[triple(t, [a, b, c]) * width + level];
        return if value != 255 && (value as f64) < unknown { value as f64 } else { unknown };
    }
    let mut least = unknown;
    for &tt in &cl.known {
        if fits(t, tt as usize, vals) {
            let value = cl.best[tt as usize * width + level];
            if value != 255 && (value as f64) < least { least = value as f64; }
        }
    }
    least
}
