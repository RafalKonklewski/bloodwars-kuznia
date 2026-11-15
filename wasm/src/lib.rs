//! Kuźnia planner kernels for WebAssembly (no wasm-bindgen, no dependencies).
//!
//! The JS side (`dist/kernels.js`) writes inputs into linear memory obtained from
//! `kz_alloc`, calls a kernel and copies the results out. One state per instance:
//! every Web Worker loads its own instance, so there is no sharing between threads.
//! `kz_away` works on the result of the most recent `kz_closure`.
//! `kz_long` (long plans, `long.rs`) uses the tables of the last `kz_tables`.

pub mod core;
pub mod ctx;
pub mod forward;
pub mod host;
pub mod long;
pub mod plan;
pub mod planner;
pub mod quick;
pub mod reverse;
pub mod scarce;
pub mod table;

use crate::core::{Closure, Tables};
use crate::long::{Hooks, Item, Options, Target};
use std::cell::RefCell;

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
extern "C" {
    /// Only plans with fewer pieces are wanted (0 = any): the best plan of any thread.
    fn kz_bound() -> i32;
    /// Fewest pieces a plan can still have, proven by the exact search (0 = unknown).
    fn kz_floor() -> i32;
    /// A better plan of `kz_long`, in post-order (`len` i32 values at `ptr`), read at once.
    fn kz_plan(ptr: *const i32, len: usize);
}

use crate::host::now;

struct State {
    tables: Option<Tables>,
    closure: Closure,
    away: Vec<u8>,
    long: Vec<i32>,
    out: Vec<u8>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::new(State { tables: None, closure: Closure::default(), away: Vec::new(), long: Vec::new(), out: Vec::new() });
}

/// The page's side of `kz_long`: clock, shared bounds and news of better plans.
struct Page;

#[cfg(target_arch = "wasm32")]
impl Hooks for Page {
    fn now(&mut self) -> f64 { now() }
    fn bound(&mut self) -> usize { let v = unsafe { kz_bound() }; if v > 0 { v as usize } else { usize::MAX } }
    fn floor(&mut self) -> usize { unsafe { kz_floor() }.max(0) as usize }
    fn plan(&mut self, order: &[i32]) { unsafe { kz_plan(order.as_ptr(), order.len()) } }
}

// Natively (tests) there is no page: no other threads and nobody to tell.
#[cfg(not(target_arch = "wasm32"))]
impl Hooks for Page {
    fn now(&mut self) -> f64 { now() }
}

/// Any value on an axis of the `kz_long` target.
pub const ANY: i32 = i32::MIN;

unsafe fn bytes<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if len == 0 { &[] } else { std::slice::from_raw_parts(ptr, len) }
}

// Buffers handed to JS are 8-byte aligned: `kz_closure` reads its input as u32.
fn layout(len: usize) -> std::alloc::Layout {
    std::alloc::Layout::from_size_align(len.max(1), 8).expect("buffer too large")
}

#[no_mangle]
pub extern "C" fn kz_alloc(len: usize) -> *mut u8 {
    // SAFETY: the layout has a non-zero size.
    let p = unsafe { std::alloc::alloc(layout(len)) };
    if p.is_null() { std::alloc::handle_alloc_error(layout(len)); }
    p
}

/// # Safety
/// `ptr`/`len` must come from `kz_alloc`, and the buffer must not be used afterwards.
#[no_mangle]
pub unsafe extern "C" fn kz_free(ptr: *mut u8, len: usize) {
    std::alloc::dealloc(ptr, layout(len));
}

/// Merge tables of one slot: `m0` is nb×nb, `m1` (np-1)², `m2` (ns-1)², row-major bytes.
///
/// # Safety
/// The pointers must address that many readable bytes.
#[no_mangle]
pub unsafe extern "C" fn kz_tables(nb: usize, np: usize, ns: usize, m0: *const u8, m1: *const u8, m2: *const u8) {
    let t = Tables {
        nb, np, ns,
        m0: bytes(m0, nb * nb).to_vec(),
        m1: bytes(m1, (np - 1) * (np - 1)).to_vec(),
        m2: bytes(m2, (ns - 1) * (ns - 1)).to_vec(),
    };
    STATE.with(|s| s.borrow_mut().tables = Some(t));
}

/// `items`: `n` u32 codes. Gives up once `performance.now() > deadline`.
///
/// # Safety
/// `items` must address `n` u32 values; `kz_tables` must have been called.
#[no_mangle]
pub unsafe extern "C" fn kz_closure(items: *const u32, n: usize, top: usize, cap: usize, deadline: f64) -> u32 {
    debug_assert!((items as usize) & 3 == 0);
    let codes = if n == 0 { &[][..] } else { std::slice::from_raw_parts(items, n) };
    STATE.with(|s| {
        let mut s = s.borrow_mut();
        let Some(t) = s.tables.as_ref() else { return 0 };
        let result = core::closure(t, codes, top, cap, || now() > deadline);
        s.closure = result;
        1
    })
}

fn field_ptr_len(c: &Closure, field: u32) -> (*const u8, usize) {
    let v: &Vec<i32> = match field {
        0 => return (c.best.as_ptr(), c.best.len()),
        1 => &c.base, 2 => &c.prefix, 3 => &c.suffix, 4 => &c.level,
        5 => &c.cost, 6 => &c.triple, 7 => &c.known,
        _ => return (std::ptr::null(), 0),
    };
    (v.as_ptr() as *const u8, v.len())
}

/// Field of the last closure: 0 best (u8), 1 base, 2 prefix, 3 suffix, 4 level,
/// 5 cost, 6 triple, 7 known (i32 each). Length in elements.
#[no_mangle]
pub extern "C" fn kz_closure_ptr(field: u32) -> *const u8 { STATE.with(|s| field_ptr_len(&s.borrow().closure, field).0) }
#[no_mangle]
pub extern "C" fn kz_closure_len(field: u32) -> usize { STATE.with(|s| field_ptr_len(&s.borrow().closure, field).1) }
#[no_mangle]
pub extern "C" fn kz_closure_exact() -> u32 { STATE.with(|s| s.borrow().closure.exact) }
#[no_mangle]
pub extern "C" fn kz_closure_full() -> u32 { STATE.with(|s| s.borrow().closure.full as u32) }

/// Distances to the target over the last closure. `hit`: one byte per entry.
/// Returns 1 when done, 0 when the deadline passed (JS then reports an incomplete search),
/// 2 when `top` differs from the last closure (JS then computes the table itself).
///
/// # Safety
/// `hit` must address as many bytes as the last closure has entries.
#[no_mangle]
pub unsafe extern "C" fn kz_away(hit: *const u8, top: usize, depth: usize, deadline: f64) -> u32 {
    STATE.with(|s| {
        let mut s = s.borrow_mut();
        let State { tables, closure, away, .. } = &mut *s;
        let Some(t) = tables.as_ref() else { return 0 };
        if top != closure.top { return 2; }
        let flags = bytes(hit, closure.cost.len());
        match core::away(t, closure, flags, top, depth, || now() > deadline) {
            Some(v) => { *away = v; 1 }
            None => 0,
        }
    })
}
#[no_mangle]
pub extern "C" fn kz_away_ptr() -> *const u8 { STATE.with(|s| s.borrow().away.as_ptr()) }
#[no_mangle]
pub extern "C" fn kz_away_len() -> usize { STATE.with(|s| s.borrow().away.len()) }

/// Long plans from real pieces (`long::search`) until `deadline`. `items`: `n` × 4 i32
/// (base, prefix, suffix, level); target axes use `ANY` for "any value" and -1 for "none".
/// Returns the number of post-order values of the best plan (0 = none found), read with
/// `kz_long_ptr`. Every better plan is also passed to the page's `kz_plan` as it is found.
///
/// # Safety
/// `items` must address `4 * n` i32 values; `kz_tables` must have been called.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn kz_long(items: *const i32, n: usize, base: i32, prefix: i32, suffix: i32, min_level: u32, max_leaves: usize, seed: u32, step: u32, deadline: f64) -> usize {
    let raw = if n == 0 { &[][..] } else { std::slice::from_raw_parts(items, 4 * n) };
    let list: Vec<Item> = raw.chunks_exact(4).map(|x| Item { vals: [x[0], x[1], x[2]], level: x[3].clamp(0, 255) as u8 }).collect();
    let axis = |v: i32| if v == ANY { None } else { Some(v) };
    let target = Target { vals: [axis(base), axis(prefix), axis(suffix)], min_level: min_level.min(255) as u8 };
    // No borrow of the state is held during the search: the page is called back meanwhile.
    let Some(tables) = STATE.with(|s| s.borrow().tables.clone()) else { return 0 };
    let o = Options { deadline, seed, step, max_leaves, ..Options::default() };
    let best = long::search(&tables, &list, &target, &o, &mut Page);
    let mut order = Vec::new();
    if let Some(plan) = best { plan.postorder(&mut order); }
    let len = order.len();
    STATE.with(|s| s.borrow_mut().long = order);
    len
}
#[no_mangle]
pub extern "C" fn kz_long_ptr() -> *const i32 { STATE.with(|s| s.borrow().long.as_ptr()) }

// ---------------------------------------------------------------- the whole planner

fn axis(v: f64) -> Option<i32> { if v.is_nan() { None } else { Some(v as i32) } }
fn level(v: f64) -> u8 { v.clamp(0.0, 255.0) as u8 }
fn items(raw: &[f64], n: usize) -> Vec<Item> {
    raw[..4 * n].chunks_exact(4).map(|x| Item { vals: [x[0] as i32, x[1] as i32, x[2] as i32], level: level(x[3]) }).collect()
}
fn tables() -> Option<Tables> { STATE.with(|s| s.borrow().tables.clone()) }
fn answer(json: String) -> usize {
    let len = json.len();
    STATE.with(|s| s.borrow_mut().out = json.into_bytes());
    len
}
unsafe fn floats<'a>(ptr: *const f64, n: usize) -> &'a [f64] {
    if n == 0 { &[] } else { std::slice::from_raw_parts(ptr, n) }
}

/// The whole planner run (`planner::search`) on the tables of the last `kz_tables`.
/// `input` (f64): budget, maxLeaves, buyLimit, stateLimit, catalogue (0/1), purchaseLevel,
/// room (-1 = default), threads, target base, prefix, suffix (NaN = any), minLevel,
/// stock count, offer count, then 4 values per piece (base, prefix, suffix, level) and 6
/// per offer (base, prefix, suffix, level, price, quantity). Partial results go to the
/// page's `kz_progress`, the shared plan size through `kz_shared`. Returns the length of
/// the JSON answer, read at `kz_out_ptr`.
///
/// # Safety
/// `input` must address `n` f64 values; `kz_tables` must have been called.
#[no_mangle]
pub unsafe extern "C" fn kz_search(input: *const f64, n: usize) -> usize {
    let v = floats(input, n);
    let Some(t) = tables() else { return 0 };
    let (stock_n, offer_n) = (v[12] as usize, v[13] as usize);
    let stock = items(&v[14..], stock_n);
    let raw = &v[14 + 4 * stock_n..];
    let offers: Vec<reverse::Offer> = (0..offer_n).map(|i| {
        let x = &raw[6 * i..6 * i + 6];
        reverse::Offer { item: Item { vals: [x[0] as i32, x[1] as i32, x[2] as i32], level: level(x[3]) }, price: x[4], quantity: x[5] as usize }
    }).collect();
    let target = Target { vals: [axis(v[8]), axis(v[9]), axis(v[10])], min_level: level(v[11]) };
    let o = planner::Options {
        budget: v[0], max_leaves: v[1] as usize, buy_limit: v[2] as usize, state_limit: v[3] as usize,
        offers: if v[4] != 0.0 { None } else { Some(offers) }, purchase_level: level(v[5]),
        room: if v[6] < 0.0 { None } else { Some(v[6] as usize) }, threads: v[7] as u32,
    };
    answer(planner::search(t, stock, &target, o).json())
}

/// The quick first pass alone (`quick::search`). `input` (f64): maxLeaves, budget,
/// stateLimit, includeNearby, shopping, shoppingBudget (NaN = none), purchaseLevel,
/// target base, prefix, suffix, minLevel, stock count, then 4 values per piece.
///
/// # Safety
/// As `kz_search`.
#[no_mangle]
pub unsafe extern "C" fn kz_quick(input: *const f64, n: usize) -> usize {
    let v = floats(input, n);
    let Some(t) = tables() else { return 0 };
    let stock = items(&v[12..], v[11] as usize);
    let target = Target { vals: [axis(v[7]), axis(v[8]), axis(v[9])], min_level: level(v[10]) };
    let o = quick::QuickOptions {
        max_leaves: v[0] as usize, budget: v[1], state_limit: v[2] as usize, include_nearby: v[3] != 0.0, shopping: v[4] != 0.0,
        shopping_budget: if v[5].is_nan() { None } else { Some(v[5]) }, purchase_level: level(v[6]),
    };
    let r = quick::search(&t, &stock, &target, &o);
    let mut s = String::from("{\"owned\":");
    plan::plans_json(&mut s, &r.owned);
    s.push_str(",\"shopping\":");
    plan::plans_json(&mut s, &r.shopping);
    s.push_str(",\"closest\":");
    plan::plans_json(&mut s, &r.closest);
    s.push_str(&format!(",\"complete\":{},\"shoppingComplete\":{},\"reason\":\"{}\",\"completedLeaves\":{},\"states\":{},\"examined\":{},\"eligible\":{},\"maxLeaves\":{},\"elapsed\":{}}}",
        r.complete, r.shopping_complete, r.reason, r.completed_leaves, r.states, r.examined, r.eligible, r.max_leaves, plan::num(r.elapsed)));
    answer(s)
}

/// The single-use bound (`scarce::bound`). `input` (f64): limit, deadline, target base,
/// prefix, suffix, minLevel, stock count, then 4 values per piece. Returns the fewest
/// ingredients it allows, -2 for unreachable, -1 when it does not apply or ran out of time.
///
/// # Safety
/// As `kz_search`.
#[no_mangle]
pub unsafe extern "C" fn kz_scarce(input: *const f64, n: usize) -> i32 {
    let v = floats(input, n);
    let Some(t) = tables() else { return -1 };
    let stock = items(&v[7..], v[6] as usize);
    let target = Target { vals: [axis(v[2]), axis(v[3]), axis(v[4])], min_level: level(v[5]) };
    match scarce::bound(&t, &stock, &target, v[0] as usize, v[1]) {
        scarce::Bound::Least(c) => c as i32,
        scarce::Bound::Unreachable => -2,
        _ => -1,
    }
}

#[no_mangle]
pub extern "C" fn kz_out_ptr() -> *const u8 { STATE.with(|s| s.borrow().out.as_ptr()) }
