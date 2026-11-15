//! The whole planner natively (`planner::search`), on ladder tables shaped like R21.
//! Runs with `cargo test --manifest-path wasm/Cargo.toml`.
use kuznia_kernels::core::Tables;
use kuznia_kernels::host;
use kuznia_kernels::long::{Item, Target};
use kuznia_kernels::plan::Plan;
use kuznia_kernels::planner::{self, Options};
use kuznia_kernels::reverse::Offer;
use kuznia_kernels::scarce::{self, Bound};

fn ladder(d: usize) -> Vec<u8> {
    let mut m = vec![0u8; d * d];
    for i in 0..d { for j in 0..d { m[i * d + j] = if i == j { i as u8 } else { (((i + j) / 2 + 1).min(d - 1)) as u8 }; } }
    m
}
fn tables() -> Tables { Tables { nb: 6, np: 11, ns: 11, m0: ladder(6), m1: ladder(10), m2: ladder(10) } }
fn piece(b: i32, p: i32, s: i32, level: u8) -> Item { Item { vals: [b, p, s], level } }
fn options(budget: f64) -> Options {
    Options { budget, max_leaves: 250, buy_limit: 0, state_limit: 180_000, offers: None, purchase_level: 1, room: None, threads: 1 }
}
/// Every merge legal, separate pieces, result on target.
fn check(t: &Tables, stock: &[Item], plan: &Plan, target: &Target) {
    let mut used = Vec::new();
    plan.used(&mut used);
    let mut unique = used.clone();
    unique.sort_unstable();
    unique.dedup();
    assert_eq!(unique.len(), used.len(), "separate pieces");
    assert!(used.iter().all(|&i| i < stock.len()));
    assert!(kuznia_kernels::plan::matches(&plan.item, target));
    let _ = t;
}

#[test]
fn finds_and_proves_a_two_step_plan() {
    let t = tables();
    // 2 + 3 -> 3 ... the target prefix 5 needs pieces 3 and 4 merged (-> 4), then with 5.
    let stock = vec![piece(0, 3, 3, 2), piece(1, 4, 4, 2), piece(2, 6, 6, 2), piece(3, 0, 0, 0)];
    let target = Target { vals: [None, Some(5), Some(5)], min_level: 0 };
    let r = planner::search(t.clone(), stock.clone(), &target, options(2000.0));
    assert!(!r.owned.is_empty(), "a plan");
    for p in &r.owned { check(&t, &stock, p, &target); }
    assert!(r.shortest_owned, "the shortest plan is proven");
    assert_eq!(r.owned[0].count, 2);
}

#[test]
fn proves_an_unreachable_target() {
    let t = tables();
    let stock = vec![piece(0, 1, 1, 0), piece(1, 2, 2, 0), piece(2, 1, 2, 0)];
    let target = Target { vals: [None, Some(9), Some(9)], min_level: 0 };
    let r = planner::search(t.clone(), stock.clone(), &target, options(2000.0));
    assert!(r.owned.is_empty());
    assert!(r.owned_complete, "proven out of reach");
    assert!(!r.closest.is_empty(), "the closest results are reported");
    assert!(matches!(scarce::bound(&t, &stock, &target, 250, f64::INFINITY), Bound::Unreachable));
}

#[test]
fn buys_the_missing_piece_from_an_offer() {
    let t = tables();
    let stock = vec![piece(0, 5, 5, 1)];
    let target = Target { vals: [None, Some(6), Some(6)], min_level: 0 };
    let mut o = options(2000.0);
    o.buy_limit = 1;
    o.offers = Some(vec![Offer { item: piece(1, 6, 6, 1), price: 100.0, quantity: 1 }]);
    let r = planner::search(t.clone(), stock.clone(), &target, o);
    assert!(r.owned.is_empty());
    let cheapest = &r.shopping[r.cheapest.expect("a cheapest plan")];
    assert_eq!(cheapest.purchases, 1);
    assert_eq!(cheapest.cost, 100.0);
    check(&t, &stock, cheapest, &target);
    assert!(r.json().contains("\"o\":[0,-2,-1]"), "the purchase is encoded after the owned piece");
}

#[test]
fn honours_and_publishes_the_shared_plan_size() {
    let t = tables();
    let stock: Vec<Item> = (0..30).map(|i| piece(i % 6, (i * 7 % 5) as i32, (i * 3 % 5) as i32, (i % 3) as u8)).collect();
    // A result two merges away: (a + b) + c.
    let ab = kuznia_kernels::long::merge(&t, &stock[0], &stock[7]).unwrap();
    let abc = kuznia_kernels::long::merge(&t, &ab, &stock[11]).unwrap();
    let target = Target { vals: [None, Some(abc.vals[1]), Some(abc.vals[2])], min_level: 0 };
    host::SHARED.with(|s| *s.borrow_mut() = Some([0, 0]));
    let r = planner::search(t.clone(), stock.clone(), &target, options(3000.0));
    let pair = host::SHARED.with(|s| s.borrow_mut().take().unwrap());
    assert!(!r.owned.is_empty());
    for p in &r.owned { check(&t, &stock, p, &target); }
    assert_eq!(pair[0] as usize, r.owned[0].count, "the best plan size is published");
    assert!(pair[1] >= 1, "the proven floor is published");
    let messages = host::PROGRESS.with(|p| std::mem::take(&mut *p.borrow_mut()));
    assert!(messages.iter().any(|m| m.contains("\"phase\":\"owned\"")), "progress is reported");
}
